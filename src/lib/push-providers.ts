import { createHash } from "node:crypto";
import { JWT } from "google-auth-library";
import { getTenantIntegration } from "../modules/erp/erp.service.js";

export type PushMessage = {
  title: string;
  body: string;
  url?: string;
  type?: string;
  screen?: string;
  category?: string;
  referenceId?: string;
  imageUrl?: string;
};

type ServiceAccount = { project_id: string; client_email: string; private_key: string };

export type TenantPushProvider =
  | { kind: "fcm-v1"; projectId: string; serviceAccount: ServiceAccount }
  | { kind: "onesignal"; appId: string; restApiKey: string };

function str(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function parseServiceAccountJson(raw: string): ServiceAccount | null {
  const text = raw.trim();
  if (!text.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const clientEmail = str(parsed.client_email);
    const privateKey = typeof parsed.private_key === "string" ? parsed.private_key.replace(/\\n/g, "\n") : "";
    const projectId = str(parsed.project_id);
    if (!clientEmail || !privateKey || !projectId) return null;
    return { project_id: projectId, client_email: clientEmail, private_key: privateKey };
  } catch {
    return null;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Per-tenant push credentials from ERP → Push Gateway settings.
 * FCM: Server Key field holding a service-account JSON (or secrets.serviceAccountJson).
 * OneSignal: App ID (config.appId / Project ID field) + REST API key (Server Key field).
 */
export async function resolveTenantPushProvider(
  tenantId: string,
  options: { requireEnabled?: boolean } = {},
): Promise<TenantPushProvider | null> {
  const integration = await getTenantIntegration(tenantId, "NOTIFICATION");
  if (!integration) return null;
  if (options.requireEnabled !== false && !integration.isEnabled) return null;
  const config = (integration.config ?? {}) as Record<string, unknown>;
  const secrets = integration.secrets ?? {};
  const provider = str(integration.provider).toLowerCase();

  if (provider === "onesignal") {
    const appId = [config.appId, config.projectId, config.senderId].map(str).find((v) => UUID.test(v)) ?? "";
    const restApiKey = str(secrets.restApiKey) || str(secrets.serverKey) || str(secrets.apiKey);
    return appId && restApiKey ? { kind: "onesignal", appId, restApiKey } : null;
  }

  const serviceAccount = parseServiceAccountJson(
    str(secrets.serviceAccountJson) || str(secrets.serverKey) || str(secrets.apiKey),
  );
  if (serviceAccount) {
    return {
      kind: "fcm-v1",
      projectId: str(config.projectId) || serviceAccount.project_id,
      serviceAccount,
    };
  }
  return null;
}

const jwtClients = new Map<string, JWT>();

async function getFcmAccessToken(account: ServiceAccount) {
  const key = createHash("sha256")
    .update(`${account.client_email}\n${account.private_key}`)
    .digest("hex");
  let client = jwtClients.get(key);
  if (!client) {
    client = new JWT({
      email: account.client_email,
      key: account.private_key,
      scopes: ["https://www.googleapis.com/auth/firebase.messaging"],
    });
    jwtClients.set(key, client);
  }
  const { token } = await client.getAccessToken();
  if (!token) throw new Error("Unable to obtain Google access token from service account");
  return token;
}

export function buildFcmV1Message(token: string, payload: PushMessage) {
  const data: Record<string, string> = { click_action: "FLUTTER_NOTIFICATION_CLICK" };
  for (const key of ["type", "screen", "category", "referenceId", "url", "imageUrl"] as const) {
    const value = payload[key];
    if (value) data[key] = String(value);
  }
  return {
    message: {
      token,
      notification: {
        title: payload.title,
        body: payload.body,
        ...(payload.imageUrl ? { image: payload.imageUrl } : {}),
      },
      data,
      android: { priority: "HIGH", notification: { channel_id: "portal_alerts" } },
      apns: { payload: { aps: { sound: "default" } } },
      ...(payload.url ? { webpush: { fcm_options: { link: payload.url } } } : {}),
    },
  };
}

/** FCM HTTP v1 send. `invalidToken` is true when the token should be removed. */
export async function sendFcmV1(
  provider: Extract<TenantPushProvider, { kind: "fcm-v1" }>,
  token: string,
  payload: PushMessage,
): Promise<{ delivered: boolean; invalidToken?: boolean; reason?: string }> {
  try {
    const accessToken = await getFcmAccessToken(provider.serviceAccount);
    const response = await fetch(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(provider.projectId)}/messages:send`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(buildFcmV1Message(token, payload)),
      },
    );
    if (response.ok) return { delivered: true };
    const body = (await response.json().catch(() => ({}))) as {
      error?: { message?: string; status?: string; details?: Array<{ errorCode?: string }> };
    };
    const errorCode = body.error?.details?.find((d) => d.errorCode)?.errorCode ?? body.error?.status;
    const invalidToken = response.status === 404 || errorCode === "UNREGISTERED";
    return {
      delivered: false,
      invalidToken,
      reason: body.error?.message || `FCM HTTP ${response.status}`,
    };
  } catch (cause) {
    return { delivered: false, reason: cause instanceof Error ? cause.message : "FCM send failed" };
  }
}

export function buildOneSignalRequest(
  provider: Extract<TenantPushProvider, { kind: "onesignal" }>,
  externalUserIds: string[],
  payload: PushMessage,
) {
  // New-style "os_v2_" keys use the `Key` scheme; legacy REST keys use `Basic`.
  const scheme = provider.restApiKey.startsWith("os_v2_") ? "Key" : "Basic";
  return {
    url: "https://onesignal.com/api/v1/notifications",
    init: {
      method: "POST",
      headers: {
        Authorization: `${scheme} ${provider.restApiKey}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({
        app_id: provider.appId,
        include_external_user_ids: externalUserIds,
        channel_for_external_user_ids: "push",
        headings: { en: payload.title },
        contents: { en: payload.body },
        ...(payload.url ? { url: payload.url } : {}),
        data: {
          ...(payload.type ? { type: payload.type } : {}),
          ...(payload.screen ? { screen: payload.screen } : {}),
          ...(payload.referenceId ? { referenceId: payload.referenceId } : {}),
        },
      }),
    } satisfies RequestInit,
  };
}

export async function sendOneSignal(
  provider: Extract<TenantPushProvider, { kind: "onesignal" }>,
  externalUserIds: string[],
  payload: PushMessage,
): Promise<{ ok: boolean; recipients: number; reason?: string }> {
  const request = buildOneSignalRequest(provider, externalUserIds, payload);
  try {
    const response = await fetch(request.url, request.init);
    const body = (await response.json().catch(() => ({}))) as {
      id?: string;
      recipients?: number;
      errors?: unknown;
    };
    const errors = Array.isArray(body.errors)
      ? body.errors.map(String)
      : body.errors && typeof body.errors === "object"
        ? Object.keys(body.errors as Record<string, unknown>).map((k) => `${k} invalid`)
        : [];
    if (!response.ok) {
      return { ok: false, recipients: 0, reason: errors.join("; ") || `OneSignal HTTP ${response.status}` };
    }
    return {
      ok: true,
      recipients: typeof body.recipients === "number" ? body.recipients : body.id ? 1 : 0,
      ...(errors.length ? { reason: errors.join("; ") } : {}),
    };
  } catch (cause) {
    return { ok: false, recipients: 0, reason: cause instanceof Error ? cause.message : "OneSignal request failed" };
  }
}
