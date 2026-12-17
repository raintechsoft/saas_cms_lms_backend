import type { WhatsAppDeliveryStatus } from "@prisma/client";
import { env } from "../config/env.js";
import { AppError } from "./errors.js";
import { prisma } from "./prisma.js";
import { getTenantIntegration } from "../modules/erp/erp.service.js";

const META_GRAPH_VERSION = "v19.0";

function str(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function pick(...values: unknown[]) {
  for (const value of values) {
    const s = str(value);
    if (s) return s;
  }
  return "";
}

/** E.164 with "+" (defaults to +91 for bare 10-digit numbers). */
export function normalizeWhatsAppNumber(raw: string) {
  let value = raw.trim().replace(/^whatsapp:/i, "").replace(/[\s()-]/g, "");
  if (!value) return "";
  if (value.startsWith("00")) value = `+${value.slice(2)}`;
  if (value.startsWith("+")) return value;
  if (/^\d{10}$/.test(value)) return `+91${value}`;
  return `+${value}`;
}

export type MetaWhatsAppCredentials = {
  provider: "meta";
  accessToken: string;
  phoneNumberId: string;
  templateName: string;
  languageCode: string;
};

export type TwilioWhatsAppCredentials = {
  provider: "twilio";
  accountSid: string;
  authToken: string;
  from: string;
  messagingServiceSid: string;
};

export type WhatsAppCredentials = MetaWhatsAppCredentials | TwilioWhatsAppCredentials;

export async function resolveWhatsAppCredentials(
  tenantId: string,
): Promise<WhatsAppCredentials | null> {
  const integration = await getTenantIntegration(tenantId, "WHATSAPP");
  if (!integration?.isEnabled) return null;
  const config = (integration.config ?? {}) as Record<string, unknown>;
  const secrets = integration.secrets ?? {};
  const provider = str(integration.provider).toLowerCase() || "meta";

  if (provider === "twilio") {
    const accountSid = pick(secrets.accountSid, config.accountSid, secrets.sid, config.sid);
    const authToken = pick(secrets.authToken, secrets.accessToken, secrets.token, secrets.apiKey);
    const fromRaw = pick(config.from, config.fromNumber, config.phoneNumber, config.senderId);
    const messagingServiceSid = pick(config.messagingServiceSid, secrets.messagingServiceSid);
    if (!accountSid || !authToken || (!fromRaw && !messagingServiceSid)) return null;
    const from = fromRaw ? `whatsapp:${normalizeWhatsAppNumber(fromRaw)}` : "";
    return { provider: "twilio", accountSid, authToken, from, messagingServiceSid };
  }

  const accessToken = pick(secrets.accessToken, secrets.token);
  const phoneNumberId = pick(config.phoneNumberId);
  if (!accessToken || !phoneNumberId) return null;
  return {
    provider: "meta",
    accessToken,
    phoneNumberId,
    templateName: pick(config.templateName),
    languageCode: pick(config.languageCode, config.templateLanguage, config.defaultLanguage) || "en",
  };
}

export async function isTenantWhatsAppConfigured(tenantId: string) {
  return (await resolveWhatsAppCredentials(tenantId)) !== null;
}

export type ProviderRequest = { url: string; init: RequestInit };

export function buildMetaWhatsAppRequest(
  creds: MetaWhatsAppCredentials,
  to: string,
  body: string,
): ProviderRequest {
  const recipient = normalizeWhatsAppNumber(to).replace(/\D/g, "");
  const payload = creds.templateName
    ? {
        messaging_product: "whatsapp",
        to: recipient,
        type: "template",
        template: {
          name: creds.templateName,
          language: { code: creds.languageCode },
          components: [{ type: "body", parameters: [{ type: "text", text: body }] }],
        },
      }
    : {
        messaging_product: "whatsapp",
        to: recipient,
        type: "text",
        text: { preview_url: false, body },
      };
  return {
    url: `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(creds.phoneNumberId)}/messages`,
    init: {
      method: "POST",
      headers: {
        Authorization: `Bearer ${creds.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
  };
}

export function buildTwilioWhatsAppRequest(
  creds: TwilioWhatsAppCredentials,
  to: string,
  body: string,
): ProviderRequest {
  const form = new URLSearchParams();
  form.set("To", `whatsapp:${normalizeWhatsAppNumber(to)}`);
  if (creds.messagingServiceSid) form.set("MessagingServiceSid", creds.messagingServiceSid);
  else form.set("From", creds.from);
  form.set("Body", body);
  return {
    url: `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(creds.accountSid)}/Messages.json`,
    init: {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${creds.accountSid}:${creds.authToken}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    },
  };
}

function extractError(payload: unknown, status: number) {
  if (payload && typeof payload === "object") {
    const p = payload as Record<string, unknown>;
    const err = p.error;
    if (err && typeof err === "object") {
      const message = str((err as Record<string, unknown>).message);
      if (message) return message;
    }
    const message = pick(p.message, p.error);
    if (message) return message;
  }
  return `HTTP ${status}`;
}

/** Low-level provider call (no logging). Returns an error string on failure. */
export async function dispatchWhatsApp(
  creds: WhatsAppCredentials,
  to: string,
  body: string,
): Promise<{ ok: boolean; error: string }> {
  const request =
    creds.provider === "twilio"
      ? buildTwilioWhatsAppRequest(creds, to, body)
      : buildMetaWhatsAppRequest(creds, to, body);
  try {
    const response = await fetch(request.url, request.init);
    const text = await response.text();
    let payload: unknown = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = text;
    }
    if (!response.ok) return { ok: false, error: extractError(payload, response.status) };
    return { ok: true, error: "" };
  } catch (cause) {
    return { ok: false, error: cause instanceof Error ? cause.message : "Network error" };
  }
}

async function logWhatsAppDelivery(input: {
  tenantId: string;
  toNumber: string;
  body: string;
  status: WhatsAppDeliveryStatus;
  category: string;
  errorMessage?: string;
  chargePaise?: number;
}) {
  await prisma.whatsAppDeliveryLog
    .create({
      data: {
        tenantId: input.tenantId,
        toNumber: input.toNumber,
        bodyPreview: input.body.slice(0, 160),
        status: input.status,
        category: input.category,
        errorMessage: input.errorMessage?.slice(0, 500) ?? null,
        chargePaise: input.chargePaise ?? null,
      },
    })
    .catch(() => undefined);
}

export async function sendWhatsApp(input: {
  tenantId: string;
  to: string;
  body: string;
  category?: string;
}): Promise<{ delivered: boolean }> {
  const to = normalizeWhatsAppNumber(input.to);
  const body = input.body.trim();
  const category = input.category ?? "GENERAL";

  if (!to || to.replace(/\D/g, "").length < 8) {
    throw new AppError(400, "WhatsApp recipient number is invalid", "WHATSAPP_INVALID_TO");
  }
  if (!body) {
    throw new AppError(400, "WhatsApp message body is empty", "WHATSAPP_EMPTY_BODY");
  }

  const creds = await resolveWhatsAppCredentials(input.tenantId);
  if (!creds) {
    await logWhatsAppDelivery({
      tenantId: input.tenantId,
      toNumber: to,
      body,
      status: "SKIPPED",
      category,
      errorMessage: "WhatsApp not configured",
    });
    if (env.NODE_ENV === "production") {
      throw new AppError(503, "WhatsApp delivery is not configured", "WHATSAPP_NOT_CONFIGURED");
    }
    console.info(`[whatsapp] Not configured for tenant — delivery skipped (to ${to})`);
    return { delivered: false };
  }

  const { error: errorMessage } = await dispatchWhatsApp(creds, to, body);

  if (errorMessage) {
    console.error(`[whatsapp] ${creds.provider} failed to=${to}: ${errorMessage}`);
    await logWhatsAppDelivery({
      tenantId: input.tenantId,
      toNumber: to,
      body,
      status: "FAILED",
      category,
      errorMessage: `${creds.provider}: ${errorMessage}`,
      chargePaise: 0,
    });
    throw new AppError(502, `Failed to send WhatsApp message: ${errorMessage}`, "WHATSAPP_SEND_FAILED");
  }

  await logWhatsAppDelivery({
    tenantId: input.tenantId,
    toNumber: to,
    body,
    status: "SENT",
    category,
    chargePaise: 65,
  });
  console.info(`[whatsapp] Sent to ${to} via ${creds.provider}`);
  return { delivered: true };
}
