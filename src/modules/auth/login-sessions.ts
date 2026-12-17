import type { Request } from "express";
import jwt, { type SignOptions } from "jsonwebtoken";
import { env } from "../../config/env.js";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import { getLoginPolicy } from "./login-security.js";

export interface LoginClient {
  ip?: string | null;
  userAgent?: string | null;
}

const SESSION_CHECK_TTL_MS = 30_000;
const ACTIVITY_TOUCH_MS = 5 * 60_000;
const MAX_CHECK_ENTRIES = 10_000;

const checked = new Map<string, { valid: boolean; checkedAt: number }>();
let tokenLifetimeMs: number | undefined;

export function accessTokenLifetimeMs() {
  if (tokenLifetimeMs === undefined) {
    const probe = jwt.decode(
      jwt.sign({}, "lifetime-probe", { expiresIn: env.JWT_EXPIRES_IN as SignOptions["expiresIn"] }),
    ) as jwt.JwtPayload;
    tokenLifetimeMs = ((probe.exp ?? 0) - (probe.iat ?? 0)) * 1000;
  }
  return tokenLifetimeMs;
}

export function requestClient(req: Request): LoginClient {
  return {
    ip: req.ip ?? req.socket.remoteAddress ?? null,
    userAgent: req.get("user-agent") ?? null,
  };
}

function describeDevice(userAgent: string | null | undefined, channel: "WEB" | "APP") {
  if (channel === "APP") return "Mobile app";
  const ua = userAgent ?? "";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\//.test(ua)
      ? "Opera"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Firefox\//.test(ua)
          ? "Firefox"
          : /Safari\//.test(ua)
            ? "Safari"
            : "Browser";
  const os = /Windows/.test(ua)
    ? "Windows"
    : /Android/.test(ua)
      ? "Android"
      : /iPhone|iPad/.test(ua)
        ? "iOS"
        : /Mac OS X/.test(ua)
          ? "macOS"
          : /Linux/.test(ua)
            ? "Linux"
            : null;
  return os ? `${browser} on ${os}` : browser;
}

function roleLabel(codes: string[]) {
  const code = codes[0];
  if (!code) return "User";
  return code
    .toLowerCase()
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export async function createLoginSession(
  user: {
    id: string;
    tenantId: string | null;
    email: string;
    firstName: string;
    lastName: string | null;
  },
  roleCodes: string[],
  channel: "WEB" | "APP",
  client?: LoginClient,
): Promise<string | undefined> {
  if (!user.tenantId) return undefined;
  const now = new Date();
  const session = await prisma.userLoginSession.create({
    data: {
      tenantId: user.tenantId,
      userId: user.id,
      userName: `${user.firstName} ${user.lastName ?? ""}`.trim() || user.email,
      userEmail: user.email,
      roleLabel: roleLabel(roleCodes),
      deviceLabel: describeDevice(client?.userAgent, channel),
      ipAddress: client?.ip?.replace(/^::ffff:/, "") || "—",
      location: "—",
      lastActiveAt: now,
    },
    select: { id: true },
  });
  return session.id;
}

/** Rejects tokens whose login session was terminated; refreshes last-active periodically. */
export async function assertLoginSessionActive(sessionId: string) {
  const now = Date.now();
  const entry = checked.get(sessionId);
  if (entry && now - entry.checkedAt < SESSION_CHECK_TTL_MS) {
    if (!entry.valid) throw sessionRevoked();
    return;
  }

  const row = await prisma.userLoginSession.findUnique({
    where: { id: sessionId },
    select: { lastActiveAt: true, tenantId: true, deviceLabel: true },
  });
  if (checked.size >= MAX_CHECK_ENTRIES) checked.clear();
  checked.set(sessionId, { valid: Boolean(row), checkedAt: now });
  if (!row) throw sessionRevoked();

  // Mobile app sessions stay signed in; the idle timeout is for browser sessions.
  const policy = row.deviceLabel === "Mobile app" ? null : await getLoginPolicy(row.tenantId);
  const timeoutMs = policy && policy.sessionTimeoutMinutes > 0 ? policy.sessionTimeoutMinutes * 60_000 : 0;
  if (timeoutMs && now - row.lastActiveAt.getTime() > timeoutMs) {
    await endLoginSession(sessionId);
    throw new AppError(401, "You were signed out after a period of inactivity", "SESSION_TIMEOUT");
  }
  const touchMs = timeoutMs ? Math.min(ACTIVITY_TOUCH_MS, Math.max(30_000, timeoutMs / 3)) : ACTIVITY_TOUCH_MS;
  if (now - row.lastActiveAt.getTime() > touchMs) {
    void prisma.userLoginSession
      .update({ where: { id: sessionId }, data: { lastActiveAt: new Date(now) } })
      .catch(() => undefined);
  }
}

export function forgetLoginSessions(sessionIds: string[]) {
  for (const id of sessionIds) {
    checked.set(id, { valid: false, checkedAt: Date.now() });
  }
}

export async function endOtherUserSessions(userId: string, keepSessionId?: string | null) {
  const where = { userId, ...(keepSessionId ? { id: { not: keepSessionId } } : {}) };
  const rows = await prisma.userLoginSession.findMany({ where, select: { id: true } });
  if (!rows.length) return;
  await prisma.userLoginSession.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
  forgetLoginSessions(rows.map((row) => row.id));
}

export async function endLoginSession(sessionId: string) {
  await prisma.userLoginSession.deleteMany({ where: { id: sessionId } });
  forgetLoginSessions([sessionId]);
}

function sessionRevoked() {
  return new AppError(401, "This session has been signed out", "SESSION_REVOKED");
}
