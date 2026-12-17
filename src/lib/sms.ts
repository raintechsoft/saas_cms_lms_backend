import { env, isMsg91EnvConfigured } from "../config/env.js";
import { AppError } from "./errors.js";
import { getTenantIntegration } from "../modules/erp/erp.service.js";
import { logSmsDelivery } from "../modules/erp/sms-gateway.service.js";

function asString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function pick(...values: unknown[]) {
  for (const value of values) {
    const s = asString(value);
    if (s) return s;
  }
  return "";
}

/** Normalize to E.164 (+91XXXXXXXXXX) for storage/display. */
export function normalizeSmsNumber(raw: string) {
  let value = raw.trim().replace(/[\s()-]/g, "");
  if (!value) return "";
  if (value.startsWith("00")) value = `+${value.slice(2)}`;
  if (value.startsWith("+")) return value;
  if (/^91\d{10}$/.test(value)) return `+${value}`;
  if (/^\d{10}$/.test(value)) return `+91${value}`;
  return value.startsWith("+") ? value : `+${value}`;
}

/** MSG91 expects digits with country code, no "+". */
export function toMsg91Mobile(raw: string) {
  const e164 = normalizeSmsNumber(raw);
  return e164.replace(/^\+/, "");
}

export type Msg91Credentials = {
  provider: "msg91";
  authKey: string;
  senderId: string;
  templateId: string;
  source: "env" | "erp";
};

export type TwilioSmsCredentials = {
  provider: "twilio";
  accountSid: string;
  authToken: string;
  from: string;
  messagingServiceSid: string;
  source: "erp";
};

export type TextlocalCredentials = {
  provider: "textlocal";
  apiKey: string;
  sender: string;
  source: "erp";
};

export type SmsCredentials = Msg91Credentials | TwilioSmsCredentials | TextlocalCredentials;

const MESSAGING_SERVICE_SID = /^MG[0-9a-f]{32}$/i;

function envMsg91(): Msg91Credentials | null {
  return isMsg91EnvConfigured()
    ? {
        provider: "msg91",
        authKey: env.MSG91_AUTH_KEY!,
        senderId: env.MSG91_SENDER_ID!,
        templateId: env.MSG91_TEMPLATE_ID ?? "",
        source: "env",
      }
    : null;
}

export async function resolveSmsCredentials(tenantId: string): Promise<SmsCredentials | null> {
  const integration = await getTenantIntegration(tenantId, "SMS");
  if (integration?.isEnabled) {
    const config = (integration.config ?? {}) as Record<string, unknown>;
    const secrets = integration.secrets ?? {};
    const provider = asString(integration.provider).toLowerCase() || "msg91";

    if (provider === "twilio") {
      let accountSid = pick(config.accountSid, secrets.accountSid, config.sid, secrets.sid);
      let authToken = pick(secrets.authToken, secrets.apiSecret, secrets.authKey, secrets.token);
      if (!accountSid && /^AC/i.test(asString(secrets.authKey)) && asString(secrets.apiSecret)) {
        accountSid = asString(secrets.authKey);
        authToken = asString(secrets.apiSecret);
      }
      const sender = pick(config.from, config.fromNumber, config.senderId, config.sender);
      const messagingServiceSid =
        pick(config.messagingServiceSid, secrets.messagingServiceSid) ||
        (MESSAGING_SERVICE_SID.test(sender) ? sender : "");
      const from = messagingServiceSid && sender === messagingServiceSid ? "" : sender;
      if (accountSid && authToken && (from || messagingServiceSid)) {
        return {
          provider: "twilio",
          accountSid,
          authToken,
          from: from && /^\+?\d{6,15}$/.test(from) ? normalizeSmsNumber(from) : from,
          messagingServiceSid,
          source: "erp",
        };
      }
      console.warn("[sms] ERP SMS provider is Twilio but Account SID / Auth Token / From are incomplete.");
    } else if (provider === "textlocal") {
      const apiKey = pick(secrets.apiKey, secrets.apikey, secrets.authKey, secrets.apiSecret);
      const sender = pick(config.senderId, config.sender, secrets.sender);
      if (apiKey && sender) {
        return { provider: "textlocal", apiKey, sender, source: "erp" };
      }
      console.warn("[sms] ERP SMS provider is Textlocal but API key / sender are incomplete.");
    } else {
      const authKey = pick(
        secrets.authKey,
        secrets.authkey,
        secrets.apiKey,
        config.authKey,
        config.authkey,
      );
      const senderId = pick(config.senderId, config.sender, secrets.senderId, secrets.sender).toUpperCase();
      const templateId = pick(
        config.templateId,
        config.flowId,
        config.template_id,
        config.flow_id,
        secrets.templateId,
      );
      if (authKey.length >= 16 && senderId.length >= 3) {
        return { provider: "msg91", authKey, senderId, templateId, source: "erp" };
      }
      if (authKey || senderId || templateId) {
        console.warn(
          "[sms] ERP SMS is enabled but MSG91 credentials look invalid. Falling back to .env if set.",
        );
      }
    }
  }

  return envMsg91();
}

export function isSmsConfigured() {
  return isMsg91EnvConfigured();
}

export async function isTenantSmsConfigured(tenantId: string): Promise<boolean> {
  return (await resolveSmsCredentials(tenantId)) !== null;
}

type ProviderResult = { ok: boolean; status: number; text: string };

async function sendViaFlow(input: {
  authKey: string;
  senderId: string;
  templateId: string;
  mobile: string;
  body: string;
}): Promise<ProviderResult> {
  const response = await fetch("https://control.msg91.com/api/v5/flow/", {
    method: "POST",
    headers: {
      authkey: input.authKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      template_id: input.templateId,
      sender: input.senderId,
      short_url: "0",
      recipients: [
        {
          mobiles: input.mobile,
          // Common DLT template placeholders — map message body into VAR1
          VAR1: input.body,
          var: input.body,
        },
      ],
    }),
  });
  const text = await response.text();
  return { ok: response.ok, status: response.status, text };
}

async function sendViaHttp(input: {
  authKey: string;
  senderId: string;
  mobile: string;
  body: string;
}): Promise<ProviderResult> {
  const url = new URL("https://api.msg91.com/api/sendhttp.php");
  url.searchParams.set("authkey", input.authKey);
  url.searchParams.set("mobiles", input.mobile);
  url.searchParams.set("message", input.body);
  url.searchParams.set("sender", input.senderId);
  url.searchParams.set("route", "4");
  url.searchParams.set("country", "91");

  const response = await fetch(url, { method: "GET" });
  const text = await response.text();
  // sendhttp returns a request id (digits) on success, or an error string
  const ok = response.ok && /^\d+$/.test(text.trim());
  return { ok, status: response.status, text };
}

async function sendViaTwilio(creds: TwilioSmsCredentials, to: string, body: string): Promise<ProviderResult> {
  const form = new URLSearchParams();
  form.set("To", to);
  if (creds.messagingServiceSid) form.set("MessagingServiceSid", creds.messagingServiceSid);
  else form.set("From", creds.from);
  form.set("Body", body);
  const response = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(creds.accountSid)}/Messages.json`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${creds.accountSid}:${creds.authToken}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    },
  );
  const raw = await response.text();
  let text = raw;
  try {
    const payload = JSON.parse(raw) as { message?: string; code?: number; sid?: string };
    if (!response.ok) text = `${payload.code ?? response.status}: ${payload.message ?? raw}`;
    else text = payload.sid ?? raw;
  } catch {
    // keep raw text
  }
  return { ok: response.ok, status: response.status, text };
}

async function sendViaTextlocal(creds: TextlocalCredentials, mobile: string, body: string): Promise<ProviderResult> {
  const form = new URLSearchParams();
  form.set("apikey", creds.apiKey);
  form.set("numbers", mobile);
  form.set("sender", creds.sender);
  form.set("message", body);
  const response = await fetch("https://api.textlocal.in/send/", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  const raw = await response.text();
  let ok = false;
  let text = raw;
  try {
    const payload = JSON.parse(raw) as {
      status?: string;
      errors?: Array<{ code?: number; message?: string }>;
    };
    ok = response.ok && payload.status === "success";
    if (!ok && payload.errors?.length) {
      text = payload.errors.map((e) => `${e.code ?? ""} ${e.message ?? ""}`.trim()).join("; ");
    }
  } catch {
    ok = false;
  }
  return { ok, status: response.status, text };
}

/** Low-level provider call (no logging). Exported for diagnostics/tests. */
export async function dispatchSms(creds: SmsCredentials, rawTo: string, body: string): Promise<ProviderResult> {
  const e164 = normalizeSmsNumber(rawTo);
  const digits = e164.replace(/^\+/, "");
  if (creds.provider === "twilio") return sendViaTwilio(creds, e164, body);
  if (creds.provider === "textlocal") return sendViaTextlocal(creds, digits, body);
  return creds.templateId
    ? sendViaFlow({ authKey: creds.authKey, senderId: creds.senderId, templateId: creds.templateId, mobile: digits, body })
    : sendViaHttp({ authKey: creds.authKey, senderId: creds.senderId, mobile: digits, body });
}

export async function sendSms(input: {
  tenantId: string;
  to: string;
  body: string;
  category?: string;
}) {
  const to = normalizeSmsNumber(input.to);
  const mobile = toMsg91Mobile(input.to);
  const body = input.body.trim();

  if (!to || !mobile) {
    throw new AppError(400, "SMS phone number is empty", "SMS_INVALID_TO");
  }

  const credentials = await resolveSmsCredentials(input.tenantId);
  if (!credentials) {
    await logSmsDelivery({
      tenantId: input.tenantId,
      toNumber: to,
      body,
      status: "SKIPPED",
      provider: null,
      category: input.category ?? "GENERAL",
      errorMessage: "SMS not configured",
    }).catch(() => undefined);
    if (env.NODE_ENV === "production") {
      throw new AppError(503, "SMS delivery is not configured", "SMS_NOT_CONFIGURED");
    }
    console.info("[sms] SMS not configured (ERP SMS gateway or MSG91_* env) — delivery skipped");
    console.info(`[sms] To: ${to}`);
    console.info(`[sms] Body: ${body}`);
    return { delivered: false as const };
  }

  const { provider, source } = credentials;
  let result: ProviderResult;
  try {
    result = await dispatchSms(credentials, input.to, body);
  } catch (cause) {
    result = {
      ok: false,
      status: 0,
      text: cause instanceof Error ? cause.message : "Network error",
    };
  }

  if (!result.ok) {
    console.error(`[sms] ${provider} failed to=${mobile} source=${source}: ${result.text.slice(0, 300)}`);
    await logSmsDelivery({
      tenantId: input.tenantId,
      toNumber: to,
      body,
      status: "FAILED",
      provider,
      category: input.category ?? "GENERAL",
      errorMessage: result.text.slice(0, 500),
    }).catch(() => undefined);
    const reason = result.text.replace(/\s+/g, " ").trim().slice(0, 200);
    throw new AppError(
      502,
      reason ? `Failed to send SMS via ${provider}: ${reason}` : "Failed to send SMS",
      "SMS_SEND_FAILED",
    );
  }

  await logSmsDelivery({
    tenantId: input.tenantId,
    toNumber: to,
    body,
    status: "SUCCESS",
    provider,
    category: input.category ?? "GENERAL",
  }).catch(() => undefined);

  const mode =
    credentials.provider === "msg91" ? (credentials.templateId ? ", flow" : ", http") : "";
  console.info(`[sms] Delivered to ${mobile} via ${provider} (${source}${mode})`);
  return { delivered: true as const };
}
