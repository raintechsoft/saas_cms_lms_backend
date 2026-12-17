import type { Prisma } from "@prisma/client";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import { tenantScope } from "../../lib/tenant-scope.js";
import { accessTokenLifetimeMs, forgetLoginSessions } from "../auth/login-sessions.js";
import { forgetSecurityPolicyCache } from "../auth/login-security.js";

function formatRelative(date: Date) {
  const diffMs = Date.now() - date.getTime();
  const mins = Math.max(0, Math.floor(diffMs / 60_000));
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins} min${mins === 1 ? "" : "s"} ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

function formatTimeLabel(date: Date) {
  return date.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

async function ensurePolicy(tenantId: string) {
  const existing = await prisma.tenantSessionLoginPolicy.findUnique({ where: { tenantId } });
  if (existing) return existing;
  return prisma.tenantSessionLoginPolicy.create({ data: { tenantId } });
}

export async function getSessionLoginPolicySetup(
  tenantId: string,
  currentSessionId?: string | null,
) {
  const policy = await ensurePolicy(tenantId);

  const [sessions, logins] = await Promise.all([
    prisma.userLoginSession.findMany({
      where: { tenantId, createdAt: { gte: new Date(Date.now() - accessTokenLifetimeMs()) } },
      orderBy: { lastActiveAt: "desc" },
      take: 20,
    }),
    prisma.auditLog.findMany({
      where: { tenantId, action: "LOGIN" },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: {
        id: true,
        createdAt: true,
        metadata: true,
        user: { select: { firstName: true, lastName: true, email: true } },
      },
    }),
  ]);
  const activity = logins.map((row) => {
    const channel =
      row.metadata && typeof row.metadata === "object" && "channel" in row.metadata
        ? String((row.metadata as Record<string, unknown>).channel)
        : "WEB";
    return {
      id: row.id,
      userName: `${row.user.firstName} ${row.user.lastName ?? ""}`.trim() || row.user.email,
      status: "SUCCESS" as const,
      ipAddress: "—",
      location: "—",
      deviceLabel: channel === "APP" ? "Mobile app" : "Web browser",
      createdAt: row.createdAt,
    };
  });

  return {
    policy: {
      sessionTimeoutMinutes: policy.sessionTimeoutMinutes,
      warningBeforeLogoutMinutes: policy.warningBeforeLogoutMinutes,
      forceLogoutOtherDevices: policy.forceLogoutOtherDevices,
      rememberMeEnabled: policy.rememberMeEnabled,
      autoLogoutOnBrowserClose: policy.autoLogoutOnBrowserClose,
      maxLoginAttempts: policy.maxLoginAttempts,
      lockoutDurationMinutes: policy.lockoutDurationMinutes,
      lockAccountAfterMaxAttempts: policy.lockAccountAfterMaxAttempts,
      notifyAdminOnLock: policy.notifyAdminOnLock,
      captchaOnLogin: policy.captchaOnLogin,
      minPasswordLength: policy.minPasswordLength,
      requireUppercase: policy.requireUppercase,
      requireLowercase: policy.requireLowercase,
      requireNumbers: policy.requireNumbers,
      requireSpecialChars: policy.requireSpecialChars,
      passwordExpiryDays: policy.passwordExpiryDays,
      preventPasswordReuseLast: policy.preventPasswordReuseLast,
      allowedIpAddresses: policy.allowedIpAddresses || "",
      blockedIpAddresses: policy.blockedIpAddresses || "",
      restrictToAllowedIps: policy.restrictToAllowedIps,
    },
    activeSessions: sessions.map((row) => ({
      id: row.id,
      userName: row.userName,
      userEmail: row.userEmail,
      roleLabel: row.roleLabel,
      deviceLabel: row.deviceLabel,
      ipAddress: row.ipAddress,
      location: row.location,
      lastActiveLabel: formatRelative(row.lastActiveAt),
      isCurrent: row.id === currentSessionId,
    })),
    loginActivity: activity.map((row) => ({
      id: row.id,
      userName: row.userName,
      status: row.status,
      statusLabel: row.status === "SUCCESS" ? "Success" : "Failed",
      ipAddress: row.ipAddress,
      location: row.location,
      deviceLabel: row.deviceLabel,
      timeLabel: formatTimeLabel(row.createdAt),
    })),
    bestPractices: [
      "Use strong passwords with mixed characters.",
      "Enable Two-Factor Authentication for admin accounts.",
      "Review active sessions regularly and terminate unknown devices.",
      "Keep lockout and timeout settings strict for staff portals.",
      "Do not share login credentials across users.",
    ],
  };
}

export type SaveSessionLoginPolicyInput = {
  sessionTimeoutMinutes?: number;
  warningBeforeLogoutMinutes?: number;
  forceLogoutOtherDevices?: boolean;
  rememberMeEnabled?: boolean;
  autoLogoutOnBrowserClose?: boolean;
  maxLoginAttempts?: number;
  lockoutDurationMinutes?: number;
  lockAccountAfterMaxAttempts?: boolean;
  notifyAdminOnLock?: boolean;
  captchaOnLogin?: boolean;
  minPasswordLength?: number;
  requireUppercase?: boolean;
  requireLowercase?: boolean;
  requireNumbers?: boolean;
  requireSpecialChars?: boolean;
  passwordExpiryDays?: number;
  preventPasswordReuseLast?: number;
  allowedIpAddresses?: string | null;
  blockedIpAddresses?: string | null;
  restrictToAllowedIps?: boolean;
};

export async function saveSessionLoginPolicy(
  tenantId: string,
  input: SaveSessionLoginPolicyInput,
  currentSessionId?: string | null,
) {
  await ensurePolicy(tenantId);

  if (input.sessionTimeoutMinutes != null && (input.sessionTimeoutMinutes < 1 || input.sessionTimeoutMinutes > 1440)) {
    throw new AppError(400, "Session timeout must be between 1 and 1440 minutes", "SESSION_TIMEOUT_INVALID");
  }
  if (
    input.warningBeforeLogoutMinutes != null &&
    (input.warningBeforeLogoutMinutes < 0 || input.warningBeforeLogoutMinutes > 120)
  ) {
    throw new AppError(400, "Warning minutes must be between 0 and 120", "SESSION_WARNING_INVALID");
  }
  if (input.maxLoginAttempts != null && (input.maxLoginAttempts < 1 || input.maxLoginAttempts > 20)) {
    throw new AppError(400, "Max login attempts must be between 1 and 20", "LOGIN_ATTEMPTS_INVALID");
  }
  if (input.minPasswordLength != null && (input.minPasswordLength < 6 || input.minPasswordLength > 64)) {
    throw new AppError(400, "Minimum password length must be between 6 and 64", "PASSWORD_LENGTH_INVALID");
  }

  const data: Prisma.TenantSessionLoginPolicyUpdateInput = {};
  const assign = <K extends keyof SaveSessionLoginPolicyInput>(key: K) => {
    if (input[key] !== undefined) {
      (data as Record<string, unknown>)[key as string] = input[key];
    }
  };

  assign("sessionTimeoutMinutes");
  assign("warningBeforeLogoutMinutes");
  assign("forceLogoutOtherDevices");
  assign("rememberMeEnabled");
  assign("autoLogoutOnBrowserClose");
  assign("maxLoginAttempts");
  assign("lockoutDurationMinutes");
  assign("lockAccountAfterMaxAttempts");
  assign("notifyAdminOnLock");
  assign("captchaOnLogin");
  assign("minPasswordLength");
  assign("requireUppercase");
  assign("requireLowercase");
  assign("requireNumbers");
  assign("requireSpecialChars");
  assign("passwordExpiryDays");
  assign("preventPasswordReuseLast");
  assign("restrictToAllowedIps");
  if (input.allowedIpAddresses !== undefined) {
    data.allowedIpAddresses = input.allowedIpAddresses?.trim() || null;
  }
  if (input.blockedIpAddresses !== undefined) {
    data.blockedIpAddresses = input.blockedIpAddresses?.trim() || null;
  }

  await prisma.tenantSessionLoginPolicy.update({ where: { tenantId }, data });
  forgetSecurityPolicyCache(tenantId);
  return getSessionLoginPolicySetup(tenantId, currentSessionId);
}

export async function terminateLoginSession(
  tenantId: string,
  id: string,
  currentSessionId?: string | null,
) {
  if (id === currentSessionId) {
    throw new AppError(400, "Use sign out to end your own session", "CURRENT_SESSION");
  }
  const result = await prisma.userLoginSession.deleteMany({
    where: tenantScope(tenantId, { id }),
  });
  if (!result.count) throw new AppError(404, "Session not found", "SESSION_NOT_FOUND");
  forgetLoginSessions([id]);
  return getSessionLoginPolicySetup(tenantId, currentSessionId);
}

export async function terminateOtherLoginSessions(
  tenantId: string,
  currentSessionId?: string | null,
) {
  const rows = await prisma.userLoginSession.findMany({
    where: { tenantId, ...(currentSessionId ? { id: { not: currentSessionId } } : {}) },
    select: { id: true },
  });
  const ids = rows.map((row) => row.id);
  if (ids.length) {
    await prisma.userLoginSession.deleteMany({ where: { id: { in: ids } } });
    forgetLoginSessions(ids);
  }
  return getSessionLoginPolicySetup(tenantId, currentSessionId);
}
