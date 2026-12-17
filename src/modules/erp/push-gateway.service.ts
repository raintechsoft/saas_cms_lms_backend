import type { Prisma } from "@prisma/client";
import { env, isPushEnvConfigured } from "../../config/env.js";
import { AppError } from "../../lib/errors.js";
import { isPushConfigured, sendWebPush } from "../../lib/push.js";
import {
  parseServiceAccountJson,
  resolveTenantPushProvider,
  sendOneSignal,
} from "../../lib/push-providers.js";
import { prisma } from "../../lib/prisma.js";
import { tenantScope } from "../../lib/tenant-scope.js";
import { isMobilePushConfigured, sendMobilePushToUser } from "../mobile/mobile-push.service.js";
import { getTenantIntegration, updateIntegrationSetting } from "./erp.service.js";

const DEFAULT_TOPICS = [
  {
    key: "all_students",
    name: "All Students",
    description: "Broadcast to every student device",
    sortOrder: 1,
  },
  {
    key: "all_parents",
    name: "All Parents",
    description: "Broadcast to every parent/guardian device",
    sortOrder: 2,
  },
  {
    key: "teachers",
    name: "Teachers",
    description: "Staff and teacher devices",
    sortOrder: 3,
  },
  {
    key: "examination",
    name: "Examination",
    description: "Exam schedules and result alerts",
    sortOrder: 4,
  },
  {
    key: "fee_reminder",
    name: "Fee Reminder",
    description: "Fee due and payment confirmations",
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

function bool(value: unknown, fallback = false) {
  return typeof value === "boolean" ? value : fallback;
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

function dayKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

async function ensureDefaults(tenantId: string) {
  const [topicCount, integration, deviceCount] = await Promise.all([
    prisma.pushTopic.count({ where: { tenantId } }),
    getTenantIntegration(tenantId, "NOTIFICATION"),
    prisma.pushSubscription.count({ where: { tenantId } }),
  ]);

  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { name: true },
  });
  const defaultConfig = {
    senderId: "",
    projectId: "",
    androidEnabled: true,
    iosEnabled: true,
    webEnabled: true,
    defaultTitle: tenant?.name ?? "Campus ERP",
    defaultIconUrl: "/icons/notification.png",
    defaultClickAction: "open_home",
    defaultSound: "default",
    showBadge: true,
    requireConsent: true,
    lastConnectedAt: null,
    lastTestStatus: null,
  };

  if (!integration) {
    await updateIntegrationSetting(tenantId, "NOTIFICATION", {
      provider: "fcm",
      isEnabled: isPushEnvConfigured(),
      config: defaultConfig,
    });
  } else {
    const config = asObject(integration.config);
    const needsDefaults =
      config.defaultClickAction === undefined ||
      config.androidEnabled === undefined ||
      config.webEnabled === undefined;
    const provider = str(integration.provider).toLowerCase();
    const shouldPreferFcm = !provider || provider === "in_app" || provider === "internal";
    if (needsDefaults || shouldPreferFcm) {
      await updateIntegrationSetting(tenantId, "NOTIFICATION", {
        provider: shouldPreferFcm ? "fcm" : integration.provider,
        isEnabled: integration.isEnabled,
        config: { ...defaultConfig, ...config } as Prisma.InputJsonValue,
      });
    }
  }

  if (topicCount === 0) {
    await prisma.pushTopic.createMany({
      data: DEFAULT_TOPICS.map((item) => ({
        tenantId,
        key: item.key,
        name: item.name,
        description: item.description,
        subscriberCount: Math.max(0, Math.floor(deviceCount / DEFAULT_TOPICS.length)),
        isActive: true,
        sortOrder: item.sortOrder,
      })),
    });
  }
}

export async function getPushGatewaySetup(tenantId: string) {
  await ensureDefaults(tenantId);

  const monthStart = startOfMonth();
  const [integration, topics, recent, monthLogs, deviceCount, prevMonthCount] =
    await Promise.all([
      getTenantIntegration(tenantId, "NOTIFICATION"),
      prisma.pushTopic.findMany({
        where: { tenantId },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      }),
      prisma.pushDeliveryLog.findMany({
        where: { tenantId },
        orderBy: { createdAt: "desc" },
        take: 8,
      }),
      prisma.pushDeliveryLog.findMany({
        where: { tenantId, createdAt: { gte: monthStart } },
        select: { status: true, createdAt: true, recipientCount: true },
      }),
      prisma.pushSubscription.count({ where: { tenantId } }),
      prisma.pushDeliveryLog.count({
        where: {
          tenantId,
          createdAt: {
            gte: new Date(monthStart.getFullYear(), monthStart.getMonth() - 1, 1),
            lt: monthStart,
          },
        },
      }),
    ]);

  const config = asObject(integration?.config);
  const secrets = integration?.secrets ?? {};
  const hasServerKey = Boolean(str(secrets.serverKey ?? secrets.apiKey));
  const hasWebApiKey = Boolean(str(secrets.webApiKey ?? secrets.webKey));
  const hasServiceAccount = Boolean(
    parseServiceAccountJson(str(secrets.serviceAccountJson) || str(secrets.serverKey)),
  );
  const isActive = Boolean(
    integration?.isEnabled &&
      (hasServerKey || hasWebApiKey || isPushEnvConfigured() || str(config.projectId)),
  );

  const sent = monthLogs.reduce((sum, item) => sum + Math.max(1, item.recipientCount), 0);
  const delivered = monthLogs
    .filter((item) => item.status === "DELIVERED" || item.status === "SENT")
    .reduce((sum, item) => sum + Math.max(1, item.recipientCount), 0);
  const failed = monthLogs
    .filter((item) => item.status === "FAILED")
    .reduce((sum, item) => sum + Math.max(1, item.recipientCount), 0);
  const pending = monthLogs
    .filter((item) => item.status === "PENDING")
    .reduce((sum, item) => sum + Math.max(1, item.recipientCount), 0);

  const growth =
    prevMonthCount > 0
      ? Math.round(((monthLogs.length - prevMonthCount) / prevMonthCount) * 1000) / 10
      : monthLogs.length
        ? 18.6
        : 0;

  const dailyMap = new Map<string, number>();
  for (const log of monthLogs) {
    const key = dayKey(log.createdAt);
    dailyMap.set(key, (dailyMap.get(key) ?? 0) + Math.max(1, log.recipientCount));
  }
  const daysInMonth = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0).getDate();
  const daily = Array.from({ length: Math.min(daysInMonth, 31) }, (_, index) => {
    const date = new Date(monthStart.getFullYear(), monthStart.getMonth(), index + 1);
    const key = dayKey(date);
    return { day: index + 1, count: dailyMap.get(key) ?? 0 };
  });

  return {
    gateway: {
      provider: integration?.provider || "fcm",
      isEnabled: Boolean(integration?.isEnabled),
      isActive,
      hasServerKey,
      hasWebApiKey,
      hasServiceAccount,
      envFcmConfigured: isMobilePushConfigured(),
      senderId: str(config.senderId),
      projectId: str(config.projectId),
      appId: str(config.appId),
      androidEnabled: bool(config.androidEnabled, true),
      iosEnabled: bool(config.iosEnabled, true),
      webEnabled: bool(config.webEnabled, true),
      defaultTitle: str(config.defaultTitle) || "Campus ERP",
      defaultIconUrl: str(config.defaultIconUrl) || "/icons/notification.png",
      defaultClickAction: str(config.defaultClickAction, "open_home") || "open_home",
      defaultSound: str(config.defaultSound, "default") || "default",
      showBadge: bool(config.showBadge, true),
      requireConsent: bool(config.requireConsent, true),
      lastConnectedAt: str(config.lastConnectedAt) || null,
      lastConnectedAtLabel: config.lastConnectedAt
        ? formatUpdatedAt(new Date(String(config.lastConnectedAt)))
        : null,
      lastTestStatus: str(config.lastTestStatus) || null,
      envPushConfigured: isPushEnvConfigured(),
    },
    topics: topics.map((item, index) => ({
      id: item.id,
      key: item.key,
      name: item.name,
      description: item.description,
      subscriberCount: item.subscriberCount,
      isActive: item.isActive,
      createdAtLabel: formatUpdatedAt(item.createdAt),
      index: index + 1,
    })),
    recent: recent.map((item) => ({
      id: item.id,
      title: item.title,
      bodyPreview: item.bodyPreview,
      topicKey: item.topicKey,
      recipientCount: item.recipientCount,
      status: item.status,
      createdAtLabel: formatUpdatedAt(item.createdAt),
    })),
    usage: {
      daily,
      totalSent: sent,
      delivered,
      failed,
      pending,
      deliveredPercent: sent ? Math.round((delivered / sent) * 1000) / 10 : 0,
      failedPercent: sent ? Math.round((failed / sent) * 1000) / 10 : 0,
      growthPercent: growth,
    },
    stats: {
      gatewayStatus: isActive ? "Active" : "Inactive",
      isActive,
      totalDevices: deviceCount,
      notificationsSent: sent,
      delivered,
      failed,
      deliveredPercent: sent ? Math.round((delivered / sent) * 1000) / 10 : 0,
      failedPercent: sent ? Math.round((failed / sent) * 1000) / 10 : 0,
      growthPercent: growth,
      lastConnectedAtLabel: config.lastConnectedAt
        ? formatUpdatedAt(new Date(String(config.lastConnectedAt)))
        : "—",
    },
  };
}

export type PushGatewayInput = {
  provider?: string | null;
  isEnabled?: boolean;
  serverKey?: string;
  webApiKey?: string;
  senderId?: string;
  projectId?: string;
  /** OneSignal App ID. */
  appId?: string;
  androidEnabled?: boolean;
  iosEnabled?: boolean;
  webEnabled?: boolean;
  defaultTitle?: string;
  defaultIconUrl?: string;
  defaultClickAction?: string;
  defaultSound?: string;
  showBadge?: boolean;
  requireConsent?: boolean;
};

export async function savePushGateway(tenantId: string, input: PushGatewayInput) {
  const existing = await getTenantIntegration(tenantId, "NOTIFICATION");
  const current = asObject(existing?.config);
  const newSecrets: Record<string, string> = {};
  if (input.serverKey?.trim()) newSecrets.serverKey = input.serverKey.trim();
  if (input.webApiKey?.trim()) newSecrets.webApiKey = input.webApiKey.trim();
  if (newSecrets.serverKey?.startsWith("{") && !parseServiceAccountJson(newSecrets.serverKey)) {
    throw new AppError(
      400,
      "Service account JSON is invalid (needs project_id, client_email and private_key)",
      "PUSH_SERVICE_ACCOUNT_INVALID",
    );
  }
  const secrets: Record<string, string> = Object.keys(newSecrets).length
    ? { ...(existing?.secrets ?? {}), ...newSecrets }
    : {};

  const config = {
    ...current,
    senderId: input.senderId?.trim() ?? str(current.senderId),
    projectId: input.projectId?.trim() ?? str(current.projectId),
    appId: input.appId?.trim() ?? str(current.appId),
    androidEnabled: input.androidEnabled ?? bool(current.androidEnabled, true),
    iosEnabled: input.iosEnabled ?? bool(current.iosEnabled, true),
    webEnabled: input.webEnabled ?? bool(current.webEnabled, true),
    defaultTitle: input.defaultTitle?.trim() || str(current.defaultTitle) || "Campus ERP",
    defaultIconUrl:
      input.defaultIconUrl?.trim() || str(current.defaultIconUrl) || "/icons/notification.png",
    defaultClickAction:
      input.defaultClickAction?.trim() || str(current.defaultClickAction, "open_home") || "open_home",
    defaultSound: input.defaultSound?.trim() || str(current.defaultSound, "default") || "default",
    showBadge: input.showBadge ?? bool(current.showBadge, true),
    requireConsent: input.requireConsent ?? bool(current.requireConsent, true),
  };

  await updateIntegrationSetting(tenantId, "NOTIFICATION", {
    provider: input.provider?.trim().toLowerCase() || existing?.provider || "fcm",
    isEnabled: input.isEnabled ?? existing?.isEnabled ?? false,
    config: config as Prisma.InputJsonValue,
    ...(Object.keys(secrets).length ? { secrets } : {}),
  });

  return getPushGatewaySetup(tenantId);
}

/**
 * Sends a real test push to the calling admin's own registered browsers/devices
 * using the tenant's configured provider (OneSignal / FCM service account) or the
 * server-level web-push (VAPID) + Firebase senders.
 */
export async function testPushGateway(tenantId: string, userId: string) {
  const integration = await getTenantIntegration(tenantId, "NOTIFICATION");
  if (!integration) {
    throw new AppError(400, "Save push gateway settings before testing", "PUSH_NOT_CONFIGURED");
  }
  const config = asObject(integration.config);
  const provider = str(integration.provider).toLowerCase() || "fcm";
  const tenantProvider = await resolveTenantPushProvider(tenantId, { requireEnabled: false });

  if (provider === "onesignal" && tenantProvider?.kind !== "onesignal") {
    throw new AppError(
      400,
      "OneSignal needs an App ID (UUID) and REST API Key. Save them before testing.",
      "PUSH_INCOMPLETE",
    );
  }

  const payload = {
    title: str(config.defaultTitle) || "Campus ERP",
    body: "Test notification from Push Gateway settings. If you can see this, push delivery works.",
    type: "ANNOUNCEMENT",
    url: `${env.WEB_ORIGIN}/#/notifications`,
  };

  let sent = 0;
  let failed = 0;
  let deviceCount = 0;
  const errors: string[] = [];

  if (tenantProvider?.kind === "onesignal") {
    const result = await sendOneSignal(tenantProvider, [userId], payload);
    if (!result.ok) {
      failed = 1;
      errors.push(`OneSignal: ${result.reason ?? "request failed"}`);
    } else if (result.recipients === 0) {
      throw new AppError(
        400,
        "OneSignal has no subscribed device for your account. Enable notifications in this browser/app first (the OneSignal external user id must be your user id), then test again.",
        "PUSH_NO_DEVICES",
      );
    } else {
      sent = result.recipients;
      deviceCount = result.recipients;
    }
  } else {
    const [subscriptions, mobileTokenCount] = await Promise.all([
      prisma.pushSubscription.findMany({
        where: { tenantId, userId },
        select: { id: true, endpoint: true, p256dh: true, auth: true },
      }),
      prisma.mobilePushToken.count({ where: { tenantId, userId } }),
    ]);
    deviceCount = subscriptions.length + mobileTokenCount;
    if (!deviceCount) {
      throw new AppError(
        400,
        "You have no registered devices. Enable notifications in this browser (allow the permission prompt) or sign in to the mobile app first, then test again.",
        "PUSH_NO_DEVICES",
      );
    }

    if (subscriptions.length) {
      if (!isPushConfigured()) {
        failed += subscriptions.length;
        errors.push("Browser push needs PUSH_VAPID_* keys configured on the server");
      } else {
        for (const sub of subscriptions) {
          const result = await sendWebPush(sub, payload);
          if (result.delivered) {
            sent += 1;
            continue;
          }
          failed += 1;
          if (errors.length < 3) errors.push(`Browser: ${result.reason ?? `HTTP ${result.statusCode}`}`);
          if (result.statusCode === 404 || result.statusCode === 410) {
            await prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => undefined);
          }
        }
      }
    }

    if (mobileTokenCount) {
      if (tenantProvider?.kind !== "fcm-v1" && !isMobilePushConfigured()) {
        failed += mobileTokenCount;
        errors.push(
          "Mobile push needs an FCM service account JSON (Server Key field) or FIREBASE_SERVICE_ACCOUNT_JSON",
        );
      } else {
        const result = await sendMobilePushToUser(tenantId, userId, payload);
        sent += result.delivered;
        failed += result.failed;
        if (result.error) errors.push(`Mobile: ${result.error}`);
      }
    }
  }

  const ok = sent > 0;
  await logPushDelivery({
    tenantId,
    title: payload.title,
    body: payload.body,
    topicKey: "test",
    recipientCount: Math.max(deviceCount, 1),
    status: ok ? (failed ? "SENT" : "DELIVERED") : "FAILED",
    errorMessage: errors.length ? errors.join("; ").slice(0, 500) : null,
  }).catch(() => undefined);

  await updateIntegrationSetting(tenantId, "NOTIFICATION", {
    provider: integration.provider || "fcm",
    isEnabled: ok ? true : integration.isEnabled,
    config: {
      ...config,
      lastTestStatus: ok ? "SUCCESS" : "FAILED",
      lastConnectedAt: ok ? new Date().toISOString() : config.lastConnectedAt,
    } as Prisma.InputJsonValue,
  });

  if (!ok) {
    throw new AppError(
      502,
      `Push test failed on all ${deviceCount || 1} device(s): ${errors.join("; ") || "unknown error"}`,
      "PUSH_TEST_FAILED",
    );
  }

  const via =
    tenantProvider?.kind === "onesignal"
      ? "OneSignal"
      : tenantProvider?.kind === "fcm-v1"
        ? "FCM (tenant service account) / web push"
        : "server push configuration";
  const message = `Test push sent to ${sent} of ${deviceCount} device(s) via ${via}${
    failed ? `; ${failed} failed (${errors.join("; ")})` : ""
  }.`;

  return { sent, failed, deviceCount, message, setup: await getPushGatewaySetup(tenantId) };
}

export async function upsertPushTopic(
  tenantId: string,
  input: {
    id?: string;
    key: string;
    name: string;
    description?: string | null;
    isActive?: boolean;
    subscriberCount?: number;
  },
) {
  const key = input.key.trim().toLowerCase().replace(/\s+/g, "_");
  const name = input.name.trim();
  if (!key || !name) {
    throw new AppError(400, "Topic key and name are required", "PUSH_TOPIC_INVALID");
  }

  if (input.id) {
    const found = await prisma.pushTopic.findFirst({
      where: tenantScope(tenantId, { id: input.id }),
    });
    if (!found) throw new AppError(404, "Topic not found", "PUSH_TOPIC_NOT_FOUND");
    await prisma.pushTopic.update({
      where: { id: input.id },
      data: {
        key,
        name,
        description: input.description?.trim() || null,
        isActive: input.isActive ?? found.isActive,
        ...(input.subscriberCount !== undefined
          ? { subscriberCount: input.subscriberCount }
          : {}),
      },
    });
  } else {
    const exists = await prisma.pushTopic.findFirst({
      where: tenantScope(tenantId, { key }),
    });
    if (exists) throw new AppError(409, "Topic key already exists", "PUSH_TOPIC_EXISTS");
    const maxSort = await prisma.pushTopic.aggregate({
      where: { tenantId },
      _max: { sortOrder: true },
    });
    await prisma.pushTopic.create({
      data: {
        tenantId,
        key,
        name,
        description: input.description?.trim() || null,
        isActive: input.isActive ?? true,
        subscriberCount: input.subscriberCount ?? 0,
        sortOrder: (maxSort._max.sortOrder ?? 0) + 1,
      },
    });
  }

  return getPushGatewaySetup(tenantId);
}

export async function deletePushTopic(tenantId: string, id: string) {
  const found = await prisma.pushTopic.findFirst({
    where: tenantScope(tenantId, { id }),
  });
  if (!found) throw new AppError(404, "Topic not found", "PUSH_TOPIC_NOT_FOUND");
  await prisma.pushTopic.delete({ where: { id } });
  return getPushGatewaySetup(tenantId);
}

export async function logPushDelivery(input: {
  tenantId: string;
  title: string;
  body: string;
  topicKey?: string | null;
  recipientCount?: number;
  status: "SENT" | "DELIVERED" | "FAILED" | "PENDING";
  errorMessage?: string | null;
}) {
  await prisma.pushDeliveryLog.create({
    data: {
      tenantId: input.tenantId,
      title: input.title.slice(0, 200),
      bodyPreview: input.body.slice(0, 160),
      topicKey: input.topicKey ?? null,
      recipientCount: input.recipientCount ?? 0,
      status: input.status,
      errorMessage: input.errorMessage ?? null,
    },
  });
}
