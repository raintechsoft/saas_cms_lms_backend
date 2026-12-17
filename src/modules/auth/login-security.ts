import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { AuthVerificationPurpose, UserStatus, type Prisma, type TenantSessionLoginPolicy, type TenantTwoFactorSetting } from "@prisma/client";
import { env } from "../../config/env.js";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import { createAuthVerification, consumeAuthVerification, generateOtpCode } from "../../lib/auth-codes.js";
import { isMailConfigured, sendMail } from "../../lib/mail.js";
import { sendSms } from "../../lib/sms.js";
import type { LoginClient } from "./login-sessions.js";

const POLICY_TTL_MS = 30_000;
const policyCache = new Map<string, { policy: TenantSessionLoginPolicy | null; at: number }>();
const twoFactorCache = new Map<string, { setting: TenantTwoFactorSetting | null; at: number }>();

/** A tenant's saved login policy; tenants that never saved the page keep the old open behaviour. */
export async function getLoginPolicy(tenantId: string | null | undefined) {
  if (!tenantId) return null;
  const cached = policyCache.get(tenantId);
  if (cached && Date.now() - cached.at < POLICY_TTL_MS) return cached.policy;
  const policy = await prisma.tenantSessionLoginPolicy.findUnique({ where: { tenantId } });
  policyCache.set(tenantId, { policy, at: Date.now() });
  return policy;
}

export async function getTwoFactorSetting(tenantId: string | null | undefined) {
  if (!tenantId) return null;
  const cached = twoFactorCache.get(tenantId);
  if (cached && Date.now() - cached.at < POLICY_TTL_MS) return cached.setting;
  const setting = await prisma.tenantTwoFactorSetting.findUnique({ where: { tenantId } });
  twoFactorCache.set(tenantId, { setting, at: Date.now() });
  return setting;
}

export function forgetSecurityPolicyCache(tenantId: string) {
  policyCache.delete(tenantId);
  twoFactorCache.delete(tenantId);
}

// ---------------------------------------------------------------- IP rules

function parseIpList(value: string | null | undefined) {
  return (value ?? "")
    .split(/[\s,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function ipv4ToInt(ip: string) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

export function ipMatches(ip: string, rule: string) {
  const clean = ip.replace(/^::ffff:/, "");
  if (rule === clean) return true;
  if (rule.includes("*")) {
    const pattern = new RegExp(`^${rule.replace(/\./g, "\\.").replace(/\*/g, "\\d{1,3}")}$`);
    return pattern.test(clean);
  }
  if (rule.includes("/")) {
    const [base, bitsRaw] = rule.split("/");
    const bits = Number(bitsRaw);
    const ipInt = ipv4ToInt(clean);
    const baseInt = ipv4ToInt(base ?? "");
    if (ipInt === null || baseInt === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (ipInt & mask) === (baseInt & mask);
  }
  return false;
}

function isLoopback(ip: string) {
  const clean = ip.replace(/^::ffff:/, "");
  return clean === "127.0.0.1" || clean === "::1";
}

export function assertIpAllowed(policy: TenantSessionLoginPolicy | null, ip: string | null | undefined) {
  if (!policy || !ip) return;
  const blocked = parseIpList(policy.blockedIpAddresses);
  if (blocked.some((rule) => ipMatches(ip, rule))) {
    throw new AppError(403, "Sign-in from this network is blocked by your school", "IP_BLOCKED");
  }
  const allowed = parseIpList(policy.allowedIpAddresses);
  if (policy.restrictToAllowedIps && allowed.length && !isLoopback(ip) && !allowed.some((rule) => ipMatches(ip, rule))) {
    throw new AppError(403, "Sign-in is only allowed from the school's approved networks", "IP_NOT_ALLOWED");
  }
}

// ---------------------------------------------------------------- lockout + activity log

type SecurityUser = {
  id: string;
  tenantId: string | null;
  email: string;
  firstName: string;
  lastName: string | null;
  failedLoginCount: number;
  lockedUntil: Date | null;
};

export function assertNotLocked(user: SecurityUser) {
  if (user.lockedUntil && user.lockedUntil > new Date()) {
    const minutes = Math.max(1, Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60_000));
    throw new AppError(
      423,
      `Too many failed attempts. This account is locked for ${minutes} more minute${minutes === 1 ? "" : "s"}.`,
      "ACCOUNT_LOCKED",
    );
  }
}

function deviceLabel(userAgent: string | null | undefined) {
  const ua = userAgent ?? "";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}

export async function writeLoginActivity(
  user: { id: string; tenantId: string | null; firstName: string; lastName: string | null; email: string },
  status: "SUCCESS" | "FAILED",
  client?: LoginClient,
) {
  if (!user.tenantId) return;
  await prisma.loginActivityLog
    .create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        userName: `${user.firstName} ${user.lastName ?? ""}`.trim() || user.email,
        status,
        ipAddress: client?.ip?.replace(/^::ffff:/, "") || "—",
        location: "—",
        deviceLabel: deviceLabel(client?.userAgent),
      },
    })
    .catch(() => undefined);
}

export async function recordFailedLogin(user: SecurityUser, client?: LoginClient) {
  await writeLoginActivity(user, "FAILED", client);
  const policy = await getLoginPolicy(user.tenantId);
  if (!policy || !policy.lockAccountAfterMaxAttempts || policy.maxLoginAttempts <= 0) {
    await prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: { increment: 1 } } }).catch(() => undefined);
    return;
  }
  const attempts = user.failedLoginCount + 1;
  if (attempts < policy.maxLoginAttempts) {
    await prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: attempts } });
    const left = policy.maxLoginAttempts - attempts;
    if (left <= 2) {
      throw new AppError(
        401,
        `Invalid credentials. ${left} attempt${left === 1 ? "" : "s"} left before the account is locked.`,
        "INVALID_CREDENTIALS",
      );
    }
    return;
  }

  const lockedUntil = new Date(Date.now() + Math.max(1, policy.lockoutDurationMinutes) * 60_000);
  await prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil } });
  if (policy.notifyAdminOnLock && user.tenantId) {
    void notifyAdminsOfLock(user, lockedUntil, client);
  }
  throw new AppError(
    423,
    `Too many failed attempts. This account is locked for ${policy.lockoutDurationMinutes} minutes.`,
    "ACCOUNT_LOCKED",
  );
}

async function notifyAdminsOfLock(user: SecurityUser, lockedUntil: Date, client?: LoginClient) {
  const admins = await prisma.user.findMany({
    where: {
      tenantId: user.tenantId,
      status: UserStatus.ACTIVE,
      id: { not: user.id },
      roles: { some: { role: { code: "INSTITUTION_ADMIN" } } },
    },
    select: { email: true },
  });
  const name = `${user.firstName} ${user.lastName ?? ""}`.trim();
  for (const admin of admins) {
    await sendMail({
      to: admin.email,
      subject: `Account locked: ${name || user.email}`,
      text: [
        `The account ${user.email} (${name}) was locked after repeated failed sign-in attempts.`,
        `Locked until: ${lockedUntil.toLocaleString("en-GB")}`,
        `Last attempt from IP: ${client?.ip?.replace(/^::ffff:/, "") ?? "unknown"}`,
        "",
        "You can unlock it earlier from Users & Access by resetting the password.",
      ].join("\n"),
      tenantId: user.tenantId ?? undefined,
      category: "SECURITY",
    }).catch(() => undefined);
  }
}

export async function recordSuccessfulLogin(user: SecurityUser, client?: LoginClient) {
  await writeLoginActivity(user, "SUCCESS", client);
  if (user.failedLoginCount || user.lockedUntil) {
    await prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null } }).catch(() => undefined);
  }
}

// ---------------------------------------------------------------- password rules

const DEFAULT_MIN_LENGTH = 8;

export function describePasswordRules(policy: TenantSessionLoginPolicy | null) {
  return {
    minLength: policy?.minPasswordLength ?? DEFAULT_MIN_LENGTH,
    requireUppercase: policy?.requireUppercase ?? false,
    requireLowercase: policy?.requireLowercase ?? false,
    requireNumbers: policy?.requireNumbers ?? false,
    requireSpecialChars: policy?.requireSpecialChars ?? false,
    preventReuseLast: policy?.preventPasswordReuseLast ?? 0,
    expiryDays: policy?.passwordExpiryDays ?? 0,
  };
}

export async function assertPasswordAllowed(
  tenantId: string | null | undefined,
  password: string,
  user?: { passwordHash: string | null; passwordHistory: Prisma.JsonValue | null } | null,
) {
  const policy = await getLoginPolicy(tenantId);
  const rules = describePasswordRules(policy);
  const problems: string[] = [];
  if (password.length < rules.minLength) problems.push(`at least ${rules.minLength} characters`);
  if (rules.requireUppercase && !/[A-Z]/.test(password)) problems.push("an uppercase letter");
  if (rules.requireLowercase && !/[a-z]/.test(password)) problems.push("a lowercase letter");
  if (rules.requireNumbers && !/\d/.test(password)) problems.push("a number");
  if (rules.requireSpecialChars && !/[^A-Za-z0-9]/.test(password)) problems.push("a special character");
  if (problems.length) {
    throw new AppError(400, `Password must contain ${problems.join(", ")}.`, "PASSWORD_POLICY");
  }

  if (user && rules.preventReuseLast > 0) {
    const previous = [user.passwordHash, ...historyOf(user.passwordHistory)].filter((h): h is string => Boolean(h));
    for (const hash of previous.slice(0, rules.preventReuseLast)) {
      if (await bcrypt.compare(password, hash)) {
        throw new AppError(
          400,
          `You can't reuse any of your last ${rules.preventReuseLast} passwords.`,
          "PASSWORD_REUSED",
        );
      }
    }
  }
}

function historyOf(value: Prisma.JsonValue | null) {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** Fields to store with a new password hash (history for reuse checks, expiry clock, unlock). */
export function passwordUpdateFields(
  newHash: string,
  user: { passwordHash: string | null; passwordHistory: Prisma.JsonValue | null },
) {
  const history = [user.passwordHash, ...historyOf(user.passwordHistory)].filter((h): h is string => Boolean(h)).slice(0, 12);
  return {
    passwordHash: newHash,
    passwordChangedAt: new Date(),
    passwordHistory: history,
    failedLoginCount: 0,
    lockedUntil: null,
  };
}

export async function isPasswordExpired(user: { tenantId: string | null; passwordChangedAt: Date | null; createdAt: Date }) {
  const policy = await getLoginPolicy(user.tenantId);
  if (!policy || policy.passwordExpiryDays <= 0) return false;
  const changed = user.passwordChangedAt ?? user.createdAt;
  return Date.now() - changed.getTime() > policy.passwordExpiryDays * 86_400_000;
}

// ---------------------------------------------------------------- captcha

const CAPTCHA_TTL_MS = 5 * 60_000;

function captchaSignature(answer: string, expires: number) {
  return createHmac("sha256", env.JWT_SECRET).update(`captcha:${answer}:${expires}`).digest("hex");
}

export function createCaptchaChallenge() {
  const a = randomInt(2, 15);
  const b = randomInt(1, 10);
  const expires = Date.now() + CAPTCHA_TTL_MS;
  return { question: `${a} + ${b} = ?`, token: `${expires}.${captchaSignature(String(a + b), expires)}` };
}

export function verifyCaptcha(token: string | undefined, answer: string | undefined) {
  if (!token || !answer) return false;
  const [expiresRaw, signature] = token.split(".");
  const expires = Number(expiresRaw);
  if (!signature || !Number.isFinite(expires) || expires < Date.now()) return false;
  const expected = Buffer.from(captchaSignature(answer.trim(), expires));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

// ---------------------------------------------------------------- TOTP (RFC 6238)

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Encode(buffer: Buffer) {
  let bits = "";
  for (const byte of buffer) bits += byte.toString(2).padStart(8, "0");
  let out = "";
  for (let i = 0; i + 5 <= bits.length; i += 5) out += BASE32[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}

function base32Decode(value: string) {
  const clean = value.replace(/=+$/, "").toUpperCase().replace(/\s/g, "");
  let bits = "";
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) continue;
    bits += index.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

function totpAt(secret: string, counter: number) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac("sha1", base32Decode(secret)).update(buf).digest();
  const offset = hmac[hmac.length - 1]! & 0xf;
  const code = ((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString();
  return code.padStart(6, "0");
}

export function generateTotpSecret() {
  return base32Encode(randomBytes(20));
}

export function verifyTotp(secret: string, code: string) {
  const clean = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(clean)) return false;
  const counter = Math.floor(Date.now() / 30_000);
  return [-1, 0, 1].some((drift) => totpAt(secret, counter + drift) === clean);
}

export function totpUri(secret: string, account: string, issuer: string) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

// ---------------------------------------------------------------- two-factor login

const CHALLENGE_TTL = "10m";

export type TwoFactorUser = {
  id: string;
  tenantId: string | null;
  email: string;
  phone: string | null;
  firstName: string;
  totpSecret: string | null;
  totpEnabledAt: Date | null;
  totpBackupCodes: Prisma.JsonValue | null;
  twoFactorSkips: number;
  createdAt: Date;
  roleCodes: string[];
};

function readRoleList(value: Prisma.JsonValue) {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

export type TwoFactorMethod = "email" | "sms" | "totp" | "backup";

function backupHashes(value: Prisma.JsonValue | null) {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function hashBackupCode(code: string) {
  return createHmac("sha256", env.JWT_SECRET).update(code.replace(/[\s-]/g, "").toUpperCase()).digest("hex");
}

export function generateBackupCodes(count: number) {
  const codes = Array.from({ length: Math.min(Math.max(count, 4), 20) }, () => {
    const raw = randomBytes(5).toString("hex").toUpperCase();
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
  return { codes, hashes: codes.map(hashBackupCode) };
}

/** Second-step methods this user can use right now (backup codes only as a fallback). */
export function availableTwoFactorMethods(setting: TenantTwoFactorSetting, user: TwoFactorUser): TwoFactorMethod[] {
  const methods: TwoFactorMethod[] = [];
  if (setting.methodTotp && user.totpSecret && user.totpEnabledAt) methods.push("totp");
  if (setting.methodSms && user.phone) methods.push("sms");
  if (setting.methodEmail && user.email) methods.push("email");
  if (methods.length && setting.methodBackupCodes && backupHashes(user.totpBackupCodes).length) methods.push("backup");
  return methods;
}

function roleState(setting: TenantTwoFactorSetting, user: TwoFactorUser) {
  const enforced = readRoleList(setting.enforcedRoleCodes);
  const optional = readRoleList(setting.optionalRoleCodes);
  return {
    isEnforced: user.roleCodes.some((code) => enforced.includes(code)),
    optedIn: Boolean(user.totpEnabledAt) && user.roleCodes.some((code) => optional.includes(code)),
  };
}

/** Whether this sign-in needs a second step. Trusted-device tokens skip it when the school allows. */
export async function twoFactorRequirement(user: TwoFactorUser, deviceToken?: string | null) {
  const setting = await getTwoFactorSetting(user.tenantId);
  if (!setting?.enabled) return null;
  const { isEnforced, optedIn } = roleState(setting, user);
  if (!isEnforced && !optedIn) return null;
  if (setting.requireOnNewDevices && deviceToken && verifyTrustedDevice(deviceToken, user.id)) return null;
  const methods = availableTwoFactorMethods(setting, user);
  if (!methods.length) return null;
  return { setting, methods };
}

export interface TwoFactorSetupState {
  required: true;
  /** Grace is over: the user must link a method before using the app. */
  blocking: boolean;
  deadline: string;
  loginsLeft: number | null;
  canUseAuthenticator: boolean;
  canUseSms: boolean;
}

/**
 * Users in an enforced role with no usable method get a grace period
 * (Grace period days / Max sign-ins without 2FA), then must set one up.
 */
export async function twoFactorSetupState(user: TwoFactorUser): Promise<TwoFactorSetupState | null> {
  const setting = await getTwoFactorSetting(user.tenantId);
  if (!setting?.enabled) return null;
  if (!roleState(setting, user).isEnforced) return null;
  if (availableTwoFactorMethods(setting, user).length) return null;
  const canUseAuthenticator = setting.methodTotp;
  const canUseSms = setting.methodSms;
  if (!canUseAuthenticator && !canUseSms) return null;

  const start = Math.max(setting.updatedAt.getTime(), user.createdAt.getTime());
  const deadline = new Date(start + Math.max(0, setting.gracePeriodDays) * 86_400_000);
  const maxSkips = setting.maxAttemptsWithout2fa;
  const loginsLeft = maxSkips > 0 ? Math.max(0, maxSkips - user.twoFactorSkips) : null;
  const blocking = Date.now() > deadline.getTime() || loginsLeft === 0;
  return { required: true, blocking, deadline: deadline.toISOString(), loginsLeft, canUseAuthenticator, canUseSms };
}

function maskEmail(email: string) {
  const [name, domain] = email.split("@");
  if (!name || !domain) return email;
  return `${name.slice(0, 2)}${"•".repeat(Math.max(1, name.length - 2))}@${domain}`;
}

function maskPhone(phone: string) {
  const digits = phone.replace(/\D/g, "");
  return `••••••${digits.slice(-4)}`;
}

export async function startTwoFactorChallenge(
  user: TwoFactorUser,
  requirement: { setting: TenantTwoFactorSetting; methods: TwoFactorMethod[] },
  preferred?: TwoFactorMethod,
  meta?: Record<string, unknown>,
) {
  const method = preferred && requirement.methods.includes(preferred) ? preferred : requirement.methods[0]!;
  let destination: string | null = null;
  let devCode: string | undefined;

  if (method === "email" || method === "sms") {
    const code = generateOtpCode();
    const ttlSeconds = method === "email" ? requirement.setting.emailCodeExpirySeconds : requirement.setting.smsCodeExpirySeconds;
    await createAuthVerification({
      userId: user.id,
      purpose: AuthVerificationPurpose.LOGIN_2FA,
      code,
      ttlMs: Math.max(60, ttlSeconds) * 1000,
    });
    const text = `Your sign-in verification code is ${code}. It expires in ${Math.round(Math.max(60, ttlSeconds) / 60)} minutes.`;
    if (method === "email") {
      destination = maskEmail(user.email);
      const result = await sendMail({
        to: user.email,
        subject: `${code} is your verification code`,
        text: `Hello ${user.firstName},\n\n${text}\n\nIf you did not try to sign in, change your password now.`,
        tenantId: user.tenantId ?? undefined,
        category: "SECURITY",
      }).catch(() => ({ delivered: false as const }));
      if (!result.delivered && env.NODE_ENV === "development" && !isMailConfigured()) devCode = code;
    } else {
      destination = maskPhone(user.phone!);
      const result = await sendSms({ tenantId: user.tenantId!, to: user.phone!, body: text, category: "SECURITY" }).catch(
        () => ({ delivered: false as const }),
      );
      if (!result.delivered && env.NODE_ENV === "development") devCode = code;
    }
  }

  const challengeToken = jwt.sign({ purpose: "2fa", method, ...(meta ?? {}) }, env.JWT_SECRET, {
    subject: user.id,
    expiresIn: CHALLENGE_TTL,
    audience: "saas-cms-lms-2fa",
  });
  return {
    twoFactorRequired: true as const,
    challengeToken,
    method,
    methods: requirement.methods,
    destination,
    rememberDeviceDays: requirement.setting.requireOnNewDevices ? requirement.setting.rememberDeviceDays : 0,
    ...(devCode ? { devCode } : {}),
  };
}

export function readChallenge(token: string) {
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, { audience: "saas-cms-lms-2fa" }) as jwt.JwtPayload;
    if (payload.purpose !== "2fa" || !payload.sub) throw new Error("bad purpose");
    return payload as jwt.JwtPayload & { sub: string; method: TwoFactorMethod; channel?: "WEB" | "APP" };
  } catch {
    throw new AppError(401, "Verification expired. Please sign in again.", "TWO_FACTOR_EXPIRED");
  }
}

export async function verifyTwoFactorCode(
  user: { id: string; totpSecret: string | null; totpEnabledAt: Date | null; totpBackupCodes: Prisma.JsonValue | null },
  method: TwoFactorMethod,
  code: string,
) {
  if (method === "totp") {
    return Boolean(user.totpSecret && user.totpEnabledAt && verifyTotp(user.totpSecret, code));
  }
  if (method === "backup") {
    const hashes = backupHashes(user.totpBackupCodes);
    const hash = hashBackupCode(code);
    if (!hashes.includes(hash)) return false;
    await prisma.user.update({
      where: { id: user.id },
      data: { totpBackupCodes: hashes.filter((item) => item !== hash) },
    });
    return true;
  }
  const verified = await consumeAuthVerification({
    userId: user.id,
    purpose: AuthVerificationPurpose.LOGIN_2FA,
    code: code.trim(),
  });
  return Boolean(verified);
}

export function issueTrustedDevice(userId: string, days: number) {
  if (days <= 0) return null;
  return jwt.sign({ purpose: "trusted-device" }, env.JWT_SECRET, {
    subject: userId,
    expiresIn: `${days}d`,
    audience: "saas-cms-lms-device",
  });
}

export function verifyTrustedDevice(token: string, userId: string) {
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, { audience: "saas-cms-lms-device" }) as jwt.JwtPayload;
    return payload.purpose === "trusted-device" && payload.sub === userId;
  } catch {
    return false;
  }
}
