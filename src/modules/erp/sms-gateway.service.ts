import type { Prisma, SmsTemplateType } from "@prisma/client";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import { resolveSmsCredentials, sendSms, type SmsCredentials } from "../../lib/sms.js";
import { tenantScope } from "../../lib/tenant-scope.js";
import { getTenantIntegration, updateIntegrationSetting } from "./erp.service.js";

const DEFAULT_TEMPLATES: Array<{
  name: string;
  type: SmsTemplateType;
  body: string;
  isDefault?: boolean;
  sortOrder: number;
}> = [
  {
    name: "Fee Reminder",
    type: "TRANSACTIONAL",
    body: "Dear {student_name}, fee of {amount} is due on {due_date}. Pay online to avoid late fee. - {school_name}",
    isDefault: true,
    sortOrder: 1,
  },
  {
    name: "Attendance Alert",
    type: "ALERT",
    body: "Dear Parent, {student_name} is marked {status} on {date}. - {school_name}",
    isDefault: true,
    sortOrder: 2,
  },
  {
    name: "Admission Confirmation",
    type: "TRANSACTIONAL",
    body: "Congratulations {student_name}! Your admission to {school_name} is confirmed. Admission No: {admission_no}",
    sortOrder: 3,
  },
  {
    name: "Exam Schedule",
    type: "ALERT",
    body: "Dear {student_name}, {exam_name} starts on {start_date}. Please check the timetable. - {school_name}",
    sortOrder: 4,
  },
  {
    name: "General Notice",
    type: "PROMOTIONAL",
    body: "Dear Parent/Student, {message}. - {school_name}",
    sortOrder: 5,
  },
];

function asObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function str(value: unknown, fallback = "") {
  return typeof value === "string" ? value.trim() : fallback;
}

function num(value: unknown, fallback = 0) {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function startOfDay(date = new Date()) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

function startOfMonth(date = new Date()) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function formatUpdatedAt(value: Date) {
  return value.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

async function ensureTemplates(tenantId: string) {
  const count = await prisma.smsTemplate.count({ where: { tenantId } });
  if (count > 0) return;
  await prisma.smsTemplate.createMany({
    data: DEFAULT_TEMPLATES.map((item) => ({
      tenantId,
      name: item.name,
      type: item.type,
      body: item.body,
      isDefault: item.isDefault ?? false,
      isActive: true,
      sortOrder: item.sortOrder,
    })),
  });
}

export type SmsGatewayInput = {
  provider?: string | null;
  isEnabled: boolean;
  gatewayName?: string;
  senderId?: string;
  country?: string;
  route?: string;
  templateId?: string;
  balanceCredits?: number;
  /** Twilio Account SID (not secret). */
  accountSid?: string;
  /** Twilio Messaging Service SID (alternative to a From number). */
  messagingServiceSid?: string;
  authKey?: string;
  apiSecret?: string;
};

export async function getSmsGatewaySetup(tenantId: string) {
  await ensureTemplates(tenantId);

  const monthStart = startOfMonth();
  const [integration, templates, recent, todayCount, monthLogs] = await Promise.all([
    getTenantIntegration(tenantId, "SMS"),
    prisma.smsTemplate.findMany({
      where: { tenantId },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    }),
    prisma.smsDeliveryLog.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: 8,
    }),
    prisma.smsDeliveryLog.count({
      where: { tenantId, status: "SUCCESS", createdAt: { gte: startOfDay() } },
    }),
    prisma.smsDeliveryLog.findMany({
      where: { tenantId, status: "SUCCESS", createdAt: { gte: monthStart } },
      select: { category: true },
    }),
  ]);

  const config = asObject(integration?.config);
  const provider = integration?.provider || "msg91";
  const gatewayName = str(config.gatewayName) || `${provider.toUpperCase()} Primary`;
  const balanceCredits = num(config.balanceCredits, 0);
  const monthCount = monthLogs.length;

  let promotional = 0;
  let transactional = 0;
  let others = 0;
  for (const log of monthLogs) {
    const cat = (log.category ?? "").toUpperCase();
    if (cat === "PROMOTIONAL") promotional += 1;
    else if (cat === "TRANSACTIONAL" || cat === "OTP" || cat === "ALERT") transactional += 1;
    else others += 1;
  }
  const usageTotal = promotional + transactional + others || 1;

  return {
    gateway: {
      provider,
      isEnabled: Boolean(integration?.isEnabled),
      hasSecrets: Boolean(integration?.encryptedSecrets || integration?.secrets),
      gatewayName,
      senderId: str(config.senderId),
      country: str(config.country, "91") || "91",
      route: str(config.route, "4") || "4",
      templateId: str(config.templateId),
      accountSid: str(config.accountSid),
      messagingServiceSid: str(config.messagingServiceSid),
      balanceCredits,
      lastTestStatus: str(config.lastTestStatus) || null,
      lastTestedAt: str(config.lastTestedAt) || null,
      updatedAt: integration?.updatedAt?.toISOString() ?? null,
    },
    providers: [
      { key: "msg91", label: "MSG91" },
      { key: "twilio", label: "Twilio" },
      { key: "textlocal", label: "Textlocal" },
    ],
    templates: templates.map((item, index) => ({
      id: item.id,
      name: item.name,
      type: item.type,
      body: item.body,
      providerCode: item.providerCode,
      isDefault: item.isDefault,
      isActive: item.isActive,
      sortOrder: item.sortOrder,
      updatedAtLabel: formatUpdatedAt(item.updatedAt),
      index: index + 1,
    })),
    recentActivity: recent.map((item) => ({
      id: item.id,
      toNumber: item.toNumber,
      bodyPreview: item.bodyPreview,
      status: item.status,
      provider: item.provider,
      category: item.category,
      errorMessage: item.errorMessage,
      createdAtLabel: formatUpdatedAt(item.createdAt),
    })),
    usage: {
      promotional,
      transactional,
      others,
      breakdown: [
        {
          key: "promotional",
          label: "Promotional",
          count: promotional,
          percent: Math.round((promotional / usageTotal) * 1000) / 10,
        },
        {
          key: "transactional",
          label: "Transactional",
          count: transactional,
          percent: Math.round((transactional / usageTotal) * 1000) / 10,
        },
        {
          key: "others",
          label: "Others",
          count: others,
          percent: Math.round((others / usageTotal) * 1000) / 10,
        },
      ],
    },
    stats: {
      activeGateway: integration?.isEnabled ? gatewayName : "Not configured",
      isActive: Boolean(integration?.isEnabled),
      todaySent: todayCount,
      monthlyUsage: monthCount,
      smsBalance: balanceCredits,
      templateCount: templates.length,
    },
  };
}

export async function saveSmsGateway(tenantId: string, input: SmsGatewayInput) {
  const existing = await getTenantIntegration(tenantId, "SMS");
  const currentConfig = asObject(existing?.config);
  const provider = input.provider?.trim().toLowerCase() || existing?.provider || "msg91";
  const rawSender = (input.senderId ?? str(currentConfig.senderId)).trim();

  const config = {
    ...currentConfig,
    gatewayName: input.gatewayName?.trim() || str(currentConfig.gatewayName) || "Primary Gateway",
    // Twilio From numbers / Messaging Service SIDs are case-sensitive.
    senderId: provider === "twilio" ? rawSender : rawSender.toUpperCase(),
    country: input.country?.trim() || str(currentConfig.country, "91") || "91",
    route: input.route?.trim() || str(currentConfig.route, "4") || "4",
    templateId: input.templateId?.trim() ?? str(currentConfig.templateId),
    accountSid: input.accountSid?.trim() ?? str(currentConfig.accountSid),
    messagingServiceSid: input.messagingServiceSid?.trim() ?? str(currentConfig.messagingServiceSid),
    balanceCredits:
      input.balanceCredits !== undefined
        ? input.balanceCredits
        : num(currentConfig.balanceCredits, 0),
  };

  const newSecrets: Record<string, string> = {};
  if (input.authKey?.trim()) newSecrets.authKey = input.authKey.trim();
  if (input.apiSecret?.trim()) newSecrets.apiSecret = input.apiSecret.trim();
  const mergedSecrets = { ...(existing?.secrets ?? {}), ...newSecrets };

  if (input.isEnabled) {
    const hasKey = Boolean(mergedSecrets.authKey || mergedSecrets.apiKey || mergedSecrets.authToken);
    if (provider === "twilio") {
      const hasSid = Boolean(config.accountSid || mergedSecrets.accountSid);
      const hasFrom = Boolean(config.senderId || config.messagingServiceSid);
      if (!hasSid || !hasKey || !hasFrom) {
        throw new AppError(
          400,
          "Twilio needs Account SID, Auth Token and a From number (or Messaging Service SID)",
          "SMS_GATEWAY_INCOMPLETE",
        );
      }
    } else if (config.senderId.length < 3 || !hasKey) {
      throw new AppError(
        400,
        provider === "textlocal"
          ? "Textlocal needs an API Key and Sender name to activate the gateway"
          : "Sender ID and Auth Key are required to activate the gateway",
        "SMS_GATEWAY_INCOMPLETE",
      );
    }
  }

  await updateIntegrationSetting(tenantId, "SMS", {
    provider,
    isEnabled: input.isEnabled,
    config: config as Prisma.InputJsonValue,
    ...(Object.keys(newSecrets).length ? { secrets: mergedSecrets } : {}),
  });

  return getSmsGatewaySetup(tenantId);
}

const PROVIDER_LABELS: Record<string, string> = {
  msg91: "MSG91",
  twilio: "Twilio",
  textlocal: "Textlocal",
};

const REQUIRED_FIELDS: Record<string, string> = {
  msg91: "Auth Key (16+ chars) and Sender ID (3+ chars)",
  twilio: "Account SID, Auth Token and From number / Messaging Service SID",
  textlocal: "API Key and Sender name",
};

/** Provider credential check without sending a message. Returns balance when the provider exposes it. */
async function checkSmsCredentials(
  creds: SmsCredentials,
): Promise<{ ok: boolean; detail: string; balance?: number }> {
  if (creds.provider === "twilio") {
    const response = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(creds.accountSid)}.json`,
      {
        headers: {
          Authorization: `Basic ${Buffer.from(`${creds.accountSid}:${creds.authToken}`).toString("base64")}`,
        },
      },
    );
    const payload = (await response.json().catch(() => ({}))) as {
      status?: string;
      message?: string;
      friendly_name?: string;
    };
    if (!response.ok) {
      return { ok: false, detail: payload.message || `HTTP ${response.status}` };
    }
    const active = !payload.status || payload.status === "active";
    return {
      ok: active,
      detail: active
        ? `Twilio account "${payload.friendly_name ?? creds.accountSid}" is active`
        : `Twilio account status is ${payload.status}`,
    };
  }

  if (creds.provider === "textlocal") {
    const form = new URLSearchParams({ apikey: creds.apiKey });
    const response = await fetch("https://api.textlocal.in/balance/", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    const payload = (await response.json().catch(() => ({}))) as {
      status?: string;
      balance?: { sms?: number };
      errors?: Array<{ message?: string }>;
    };
    if (!response.ok || payload.status !== "success") {
      return {
        ok: false,
        detail: payload.errors?.map((e) => e.message).filter(Boolean).join("; ") || `HTTP ${response.status}`,
      };
    }
    const balance = Number(payload.balance?.sms);
    return {
      ok: true,
      detail: "Textlocal credentials verified",
      ...(Number.isFinite(balance) ? { balance } : {}),
    };
  }

  const response = await fetch(
    `https://control.msg91.com/api/balance.php?authkey=${encodeURIComponent(creds.authKey)}&type=4`,
  );
  const text = (await response.text()).trim();
  const ok = response.ok && !/invalid|error|disabled/i.test(text);
  const balance = Number(text);
  return {
    ok,
    detail: ok ? "MSG91 credentials verified" : text,
    ...(Number.isFinite(balance) ? { balance } : {}),
  };
}

export async function testSmsGateway(
  tenantId: string,
  input: { to?: string; message?: string } = {},
) {
  const integration = await getTenantIntegration(tenantId, "SMS");
  if (!integration?.isEnabled) {
    throw new AppError(400, "Enable and save the gateway before testing", "SMS_GATEWAY_DISABLED");
  }
  const config = asObject(integration.config);
  const provider = str(integration.provider).toLowerCase() || "msg91";
  const label = PROVIDER_LABELS[provider] ?? provider;

  const creds = await resolveSmsCredentials(tenantId);
  if (!creds || creds.source !== "erp" || creds.provider !== provider) {
    throw new AppError(
      400,
      `${label} credentials look incomplete. Required: ${REQUIRED_FIELDS[provider] ?? "API credentials"}`,
      "SMS_GATEWAY_INVALID",
    );
  }

  let ok = false;
  let detail = "";
  let balance: number | undefined;
  const to = input.to?.trim();
  try {
    if (to) {
      const body =
        input.message?.trim() ||
        `Test SMS from ${str(config.gatewayName) || label}. Your SMS gateway is working.`;
      const result = await sendSms({ tenantId, to, body, category: "TEST" });
      ok = result.delivered;
      detail = ok ? `Test SMS sent to ${to} via ${label}` : "SMS delivery was skipped";
    } else {
      const check = await checkSmsCredentials(creds);
      ok = check.ok;
      detail = check.detail;
      balance = check.balance;
    }
  } catch (cause) {
    ok = false;
    detail = cause instanceof Error ? cause.message : "Connection failed";
  }

  await updateIntegrationSetting(tenantId, "SMS", {
    provider: integration.provider,
    isEnabled: integration.isEnabled,
    config: {
      ...config,
      ...(balance !== undefined ? { balanceCredits: balance } : {}),
      lastTestStatus: ok ? "SUCCESS" : "FAILED",
      lastTestedAt: new Date().toISOString(),
    } as Prisma.InputJsonValue,
  });

  if (!ok) {
    throw new AppError(502, `SMS gateway test failed: ${detail || "unknown error"}`, "SMS_TEST_FAILED");
  }

  const setup = await getSmsGatewaySetup(tenantId);
  return { ...setup, testResult: { sent: Boolean(to), message: detail } };
}

export type SmsTemplateInput = {
  name: string;
  type?: SmsTemplateType;
  body: string;
  providerCode?: string | null;
  isDefault?: boolean;
  isActive?: boolean;
};

export async function upsertSmsTemplate(
  tenantId: string,
  input: SmsTemplateInput & { id?: string },
) {
  const name = input.name.trim();
  const body = input.body.trim();
  if (!name || !body) {
    throw new AppError(400, "Template name and body are required", "SMS_TEMPLATE_INVALID");
  }

  if (input.isDefault) {
    await prisma.smsTemplate.updateMany({
      where: { tenantId, isDefault: true },
      data: { isDefault: false },
    });
  }

  if (input.id) {
    const found = await prisma.smsTemplate.findFirst({
      where: tenantScope(tenantId, { id: input.id }),
    });
    if (!found) throw new AppError(404, "Template not found", "SMS_TEMPLATE_NOT_FOUND");
    await prisma.smsTemplate.update({
      where: { id: input.id },
      data: {
        name,
        body,
        type: input.type ?? found.type,
        providerCode: input.providerCode?.trim() || null,
        isDefault: input.isDefault ?? found.isDefault,
        isActive: input.isActive ?? found.isActive,
      },
    });
  } else {
    const exists = await prisma.smsTemplate.findFirst({
      where: tenantScope(tenantId, { name }),
    });
    if (exists) throw new AppError(409, "Template name already exists", "SMS_TEMPLATE_EXISTS");
    const maxSort = await prisma.smsTemplate.aggregate({
      where: { tenantId },
      _max: { sortOrder: true },
    });
    await prisma.smsTemplate.create({
      data: {
        tenantId,
        name,
        body,
        type: input.type ?? "GENERAL",
        providerCode: input.providerCode?.trim() || null,
        isDefault: input.isDefault ?? false,
        isActive: input.isActive ?? true,
        sortOrder: (maxSort._max.sortOrder ?? 0) + 1,
      },
    });
  }

  return getSmsGatewaySetup(tenantId);
}

export async function cloneSmsTemplate(tenantId: string, id: string) {
  const found = await prisma.smsTemplate.findFirst({
    where: tenantScope(tenantId, { id }),
  });
  if (!found) throw new AppError(404, "Template not found", "SMS_TEMPLATE_NOT_FOUND");

  let name = `${found.name} Copy`;
  let suffix = 2;
  while (await prisma.smsTemplate.findFirst({ where: tenantScope(tenantId, { name }) })) {
    name = `${found.name} Copy ${suffix}`;
    suffix += 1;
  }

  const maxSort = await prisma.smsTemplate.aggregate({
    where: { tenantId },
    _max: { sortOrder: true },
  });

  await prisma.smsTemplate.create({
    data: {
      tenantId,
      name,
      type: found.type,
      body: found.body,
      providerCode: found.providerCode,
      isDefault: false,
      isActive: found.isActive,
      sortOrder: (maxSort._max.sortOrder ?? 0) + 1,
    },
  });

  return getSmsGatewaySetup(tenantId);
}

export async function deleteSmsTemplate(tenantId: string, id: string) {
  const found = await prisma.smsTemplate.findFirst({
    where: tenantScope(tenantId, { id }),
  });
  if (!found) throw new AppError(404, "Template not found", "SMS_TEMPLATE_NOT_FOUND");
  await prisma.smsTemplate.delete({ where: { id } });
  return getSmsGatewaySetup(tenantId);
}

export async function logSmsDelivery(input: {
  tenantId: string;
  toNumber: string;
  body: string;
  status: "SUCCESS" | "FAILED" | "SKIPPED";
  provider?: string | null;
  category?: string | null;
  errorMessage?: string | null;
}) {
  await prisma.smsDeliveryLog.create({
    data: {
      tenantId: input.tenantId,
      toNumber: input.toNumber,
      bodyPreview: input.body.slice(0, 160),
      status: input.status,
      provider: input.provider ?? null,
      category: input.category ?? null,
      errorMessage: input.errorMessage ?? null,
    },
  });
}
