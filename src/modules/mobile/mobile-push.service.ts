import { AppError } from "../../lib/errors.js";
import { isFcmConfigured, sendFcm } from "../../lib/fcm.js";
import { prisma } from "../../lib/prisma.js";
import { resolveTenantPushProvider, sendFcmV1 } from "../../lib/push-providers.js";
import { buildPortalPushPayload } from "./portal-alert.format.js";

export type MobilePushPayload = {
  title: string;
  body: string;
  url?: string;
  type?: string;
  screen?: string;
  category?: string;
  referenceId?: string;
  imageUrl?: string;
};

export function isMobilePushConfigured() {
  return isFcmConfigured();
}

export async function registerMobilePushToken(
  tenantId: string,
  userId: string,
  token: string,
  platform = "android",
) {
  const normalizedToken = token.trim();
  const normalizedPlatform = platform.trim().toLowerCase() || "android";
  if (!normalizedToken) {
    throw new AppError(400, "Invalid FCM token", "INVALID_FCM_TOKEN");
  }

  return prisma.mobilePushToken.upsert({
    where: { tenantId_token: { tenantId, token: normalizedToken } },
    create: {
      tenantId,
      userId,
      token: normalizedToken,
      platform: normalizedPlatform,
    },
    update: { userId, platform: normalizedPlatform },
    select: { id: true, platform: true, updatedAt: true },
  });
}

export async function unregisterMobilePushToken(
  tenantId: string,
  userId: string,
  token: string,
) {
  const result = await prisma.mobilePushToken.deleteMany({
    where: { tenantId, userId, token: token.trim() },
  });
  return { removed: result.count };
}

async function sendToTokenRows(
  tenantId: string,
  tokens: Array<{ id: string; token: string }>,
  payload: MobilePushPayload,
): Promise<{ delivered: number; failed: number; error?: string }> {
  if (!tokens.length) return { delivered: 0, failed: 0 };

  const tenantProvider = await resolveTenantPushProvider(tenantId).catch(() => null);
  if (tenantProvider?.kind === "fcm-v1") {
    let delivered = 0;
    let failed = 0;
    let error: string | undefined;
    for (const row of tokens) {
      const result = await sendFcmV1(tenantProvider, row.token, payload);
      if (result.delivered) {
        delivered += 1;
        continue;
      }
      failed += 1;
      error ??= result.reason;
      if (result.invalidToken) {
        await prisma.mobilePushToken.delete({ where: { id: row.id } }).catch(() => undefined);
      }
    }
    return { delivered, failed, ...(error ? { error } : {}) };
  }

  if (!isMobilePushConfigured()) {
    return { delivered: 0, failed: 0 };
  }

  let delivered = 0;
  let failed = 0;
  let error: string | undefined;
  for (const row of tokens) {
    const result = await sendFcm(row.token, payload);
    if (result.delivered) {
      delivered += 1;
      continue;
    }

    failed += 1;
    error ??= result.reason;
    const invalid =
      result.code === "messaging/registration-token-not-registered" ||
      result.code === "messaging/invalid-registration-token";
    if (invalid) {
      await prisma.mobilePushToken.delete({ where: { id: row.id } }).catch(() => undefined);
    }
  }

  return { delivered, failed, ...(error ? { error } : {}) };
}

export async function sendMobilePushToUser(
  tenantId: string,
  userId: string,
  payload: MobilePushPayload,
) {
  const tokens = await prisma.mobilePushToken.findMany({
    where: { tenantId, userId },
    select: { id: true, token: true },
  });

  const result = await sendToTokenRows(tenantId, tokens, payload);
  return { ...result, deviceCount: tokens.length };
}

export async function sendMobilePushToUsers(
  tenantId: string,
  userIds: string[],
  payload: MobilePushPayload,
) {
  if (!userIds.length) return { delivered: 0, failed: 0, deviceCount: 0 };

  const tokens = await prisma.mobilePushToken.findMany({
    where: { tenantId, userId: { in: userIds } },
    select: { id: true, token: true },
  });

  const result = await sendToTokenRows(tenantId, tokens, payload);
  return { ...result, deviceCount: tokens.length };
}

export async function sendMobilePushTestNotification(
  tenantId: string,
  userId: string,
) {
  if (!isMobilePushConfigured()) {
    throw new AppError(
      400,
      "Mobile push is not configured. Add FIREBASE_SERVICE_ACCOUNT_JSON to the backend.",
      "MOBILE_PUSH_NOT_CONFIGURED",
    );
  }

  return sendMobilePushToUser(
    tenantId,
    userId,
    buildPortalPushPayload({
      category: "GENERAL",
      title: "Mobile push enabled",
      body: "This is a test alert from the Student & Parent app.",
      type: "ANNOUNCEMENT",
      screen: "notifications",
    }),
  );
}
