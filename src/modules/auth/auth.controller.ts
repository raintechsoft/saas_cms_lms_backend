import type { Request, Response } from "express";
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { persistAvatarUpload } from "../../lib/uploads.js";
import {
  changePassword,
  confirmTotpSetup,
  deleteOwnAccount,
  disableTotp,
  forgotPassword,
  getAuthPublicConfig,
  getCurrentUser,
  getLoginCaptcha,
  getPublicLoginPolicy,
  getTwoFactorStatus,
  login,
  resendTwoFactorCode,
  startTotpSetup,
  verifyTwoFactorLogin,
  loginWithGoogle,
  loginWithMsg91Otp,
  requestLoginOtp,
  requestPhoneLoginOtp,
  resetPassword,
  updateOwnAvatar,
  updateOwnProfile,
  verifyLoginOtp,
  verifyPhoneLoginOtp,
} from "./auth.service.js";
import { endLoginSession, requestClient } from "./login-sessions.js";

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(200),
  tenantSlug: z.string().min(2).max(100).optional(),
  channel: z.enum(["WEB", "APP"]).optional(),
  captchaToken: z.string().max(500).optional(),
  captchaAnswer: z.string().max(20).optional(),
  deviceToken: z.string().max(2000).optional(),
});

const twoFactorMethod = z.enum(["email", "sms", "totp", "backup"]);

const twoFactorVerifySchema = z.object({
  challengeToken: z.string().min(20).max(2000),
  code: z.string().trim().min(4).max(16),
  method: twoFactorMethod.optional(),
  rememberDevice: z.boolean().optional(),
});

const twoFactorResendSchema = z.object({
  challengeToken: z.string().min(20).max(2000),
  method: twoFactorMethod.optional(),
});

const totpCodeSchema = z.object({ code: z.string().trim().min(6).max(8) });
const totpDisableSchema = z.object({ password: z.string().max(200).optional() });
const loginPolicyQuery = z.object({ tenantSlug: z.string().min(2).max(100).optional() });

const tenantScopedSchema = z.object({
  email: z.string().email(),
  tenantSlug: z.string().min(2).max(100).optional(),
  channel: z.enum(["WEB", "APP"]).optional(),
});

const verifyOtpSchema = tenantScopedSchema.extend({
  code: z.string().min(4).max(64),
});

const phoneScopedSchema = z.object({
  phone: z.string().trim().min(8).max(30),
  tenantSlug: z.string().min(2).max(100).optional(),
  channel: z.enum(["WEB", "APP"]).optional(),
});

const verifyPhoneOtpSchema = phoneScopedSchema.extend({
  code: z.string().min(4).max(64),
});

const resetPasswordSchema = z.object({
  email: z.string().email(),
  token: z.string().min(16),
  password: z.string().min(4).max(200),
  tenantSlug: z.string().min(2).max(100).optional(),
});

const googleLoginSchema = z.object({
  idToken: z.string().min(20),
  tenantSlug: z.string().min(2).max(100).optional(),
  channel: z.enum(["WEB", "APP"]).optional(),
});

const msg91OtpLoginSchema = z.object({
  accessToken: z.string().min(20),
  tenantSlug: z.string().min(2).max(100).optional(),
  channel: z.enum(["WEB", "APP"]).optional(),
});

const profileUpdateSchema = z.object({
  firstName: z.string().trim().min(1).max(80).optional(),
  lastName: z.string().trim().min(1).max(80).optional(),
  phone: z.string().trim().max(30).nullable().optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(200).optional(),
  newPassword: z.string().min(4).max(200),
});

const deleteAccountSchema = z.object({
  password: z.string().min(1).max(200),
});

export async function loginController(req: Request, res: Response) {
  const input = loginSchema.parse(req.body);
  const result = await login({ ...input, client: requestClient(req) });
  res.json({ data: result });
}

export async function verifyTwoFactorController(req: Request, res: Response) {
  const input = twoFactorVerifySchema.parse(req.body);
  res.json({ data: await verifyTwoFactorLogin({ ...input, client: requestClient(req) }) });
}

export async function resendTwoFactorController(req: Request, res: Response) {
  const input = twoFactorResendSchema.parse(req.body);
  res.json({ data: await resendTwoFactorCode(input) });
}

export async function captchaController(_req: Request, res: Response) {
  res.json({ data: getLoginCaptcha() });
}

export async function loginPolicyController(req: Request, res: Response) {
  const { tenantSlug } = loginPolicyQuery.parse(req.query);
  res.json({ data: await getPublicLoginPolicy(tenantSlug) });
}

export async function twoFactorStatusController(req: Request, res: Response) {
  res.json({ data: await getTwoFactorStatus(req.auth!.userId, req.auth!.roles) });
}

export async function totpSetupController(req: Request, res: Response) {
  res.json({ data: await startTotpSetup(req.auth!.userId) });
}

export async function totpConfirmController(req: Request, res: Response) {
  const { code } = totpCodeSchema.parse(req.body);
  res.json({ data: await confirmTotpSetup(req.auth!.userId, code) });
}

export async function totpDisableController(req: Request, res: Response) {
  const { password } = totpDisableSchema.parse(req.body);
  res.json({ data: await disableTotp(req.auth!.userId, password) });
}

export async function meController(req: Request, res: Response) {
  const [scheme, token] = req.headers.authorization?.split(" ") ?? [];
  if (scheme !== "Bearer" || !token) {
    res.status(401).json({
      error: { code: "AUTH_REQUIRED", message: "Bearer access token required" },
    });
    return;
  }
  res.json({ data: await getCurrentUser(token) });
}

export async function updateProfileController(req: Request, res: Response) {
  const input = profileUpdateSchema.parse(req.body);
  const data = await updateOwnProfile(req.auth!.userId, input);
  res.json({ data });
}

export async function changePasswordController(req: Request, res: Response) {
  const input = changePasswordSchema.parse(req.body);
  res.json({ data: await changePassword(req.auth!.userId, input, req.auth!.sessionId) });
}

export async function logoutController(req: Request, res: Response) {
  if (req.auth?.sessionId) await endLoginSession(req.auth.sessionId);
  res.json({ data: { message: "Signed out" } });
}

export async function deleteAccountController(req: Request, res: Response) {
  const input = deleteAccountSchema.parse(req.body);
  res.json({ data: await deleteOwnAccount(req.auth!.userId, input) });
}

export async function uploadAvatarController(req: Request, res: Response) {
  const file = req.file;
  if (!file) {
    throw new AppError(400, "Image file is required", "FILE_REQUIRED");
  }
  const avatarUrl = await persistAvatarUpload(file);
  const data = await updateOwnAvatar(req.auth!.userId, avatarUrl);
  res.json({ data });
}

export async function authConfigController(_req: Request, res: Response) {
  res.json({ data: getAuthPublicConfig() });
}

export async function requestOtpController(req: Request, res: Response) {
  const input = tenantScopedSchema.parse(req.body);
  res.json({ data: await requestLoginOtp(input) });
}

export async function verifyOtpController(req: Request, res: Response) {
  const input = verifyOtpSchema.parse(req.body);
  const result = await verifyLoginOtp({ ...input, client: requestClient(req) });
  res.json({ data: result });
}

export async function requestPhoneOtpController(req: Request, res: Response) {
  const input = phoneScopedSchema.parse(req.body);
  res.json({ data: await requestPhoneLoginOtp(input) });
}

export async function verifyPhoneOtpController(req: Request, res: Response) {
  const input = verifyPhoneOtpSchema.parse(req.body);
  const result = await verifyPhoneLoginOtp({ ...input, client: requestClient(req) });
  res.json({ data: result });
}

export async function forgotPasswordController(req: Request, res: Response) {
  const input = tenantScopedSchema.parse(req.body);
  res.json({ data: await forgotPassword(input) });
}

export async function resetPasswordController(req: Request, res: Response) {
  const input = resetPasswordSchema.parse(req.body);
  res.json({ data: await resetPassword(input) });
}

export async function googleLoginController(req: Request, res: Response) {
  const input = googleLoginSchema.parse(req.body);
  const result = await loginWithGoogle({ ...input, client: requestClient(req) });
  res.json({ data: result });
}

export async function msg91OtpLoginController(req: Request, res: Response) {
  const input = msg91OtpLoginSchema.parse(req.body);
  const result = await loginWithMsg91Otp({ ...input, client: requestClient(req) });
  res.json({ data: result });
}
