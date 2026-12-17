import { Router, type Request } from "express";
import { asyncHandler } from "../../lib/errors.js";
import { authenticate } from "../../middleware/auth.middleware.js";
import { bodyIdentity, rateLimit } from "../../middleware/rate-limit.middleware.js";
import { avatarUpload } from "../../lib/uploads.js";
import {
  authConfigController,
  captchaController,
  changePasswordController,
  loginPolicyController,
  resendTwoFactorController,
  totpConfirmController,
  totpDisableController,
  totpSetupController,
  twoFactorStatusController,
  verifyTwoFactorController,
  deleteAccountController,
  forgotPasswordController,
  googleLoginController,
  loginController,
  logoutController,
  meController,
  msg91OtpLoginController,
  requestOtpController,
  requestPhoneOtpController,
  resetPasswordController,
  updateProfileController,
  uploadAvatarController,
  verifyOtpController,
  verifyPhoneOtpController,
} from "../../modules/auth/auth.controller.js";
import { dashboardController } from "../../modules/dashboard/dashboard.controller.js";

export const authRouter = Router();

const FIFTEEN_MINUTES = 15 * 60 * 1000;
const TEN_MINUTES = 10 * 60 * 1000;

const ipLimit = (name: string, max: number) => rateLimit({ name, windowMs: FIFTEEN_MINUTES, max });
const identityLimit = (name: string, max: number, windowMs = FIFTEEN_MINUTES) =>
  rateLimit({ name, windowMs, max, key: bodyIdentity });

const loginLimits = [ipLimit("login-ip", 30), identityLimit("login-id", 10)];
const otpRequestLimits = [
  ipLimit("otp-request-ip", 20),
  identityLimit("otp-request-id", 5),
];
// A 6-digit code is only safe while guesses per code stay small.
const otpVerifyLimits = [ipLimit("otp-verify-ip", 30), identityLimit("otp-verify-id", 5, TEN_MINUTES)];
const passwordResetLimits = [ipLimit("reset-ip", 10), identityLimit("reset-id", 5)];
const challengeKey = (req: Request) =>
  typeof req.body?.challengeToken === "string" ? req.body.challengeToken.slice(-40) : null;
const twoFactorLimits = [
  ipLimit("2fa-verify-ip", 30),
  rateLimit({ name: "2fa-verify-challenge", windowMs: TEN_MINUTES, max: 5, key: challengeKey }),
];
const twoFactorResendLimit = rateLimit({ name: "2fa-resend", windowMs: TEN_MINUTES, max: 3, key: challengeKey });
const sensitiveAccountLimit = rateLimit({
  name: "account-sensitive",
  windowMs: FIFTEEN_MINUTES,
  max: 10,
  key: (req) => req.auth?.userId ?? null,
});

authRouter.get("/auth/config", asyncHandler(authConfigController));
authRouter.get("/auth/login-policy", asyncHandler(loginPolicyController));
authRouter.get("/auth/captcha", ipLimit("captcha-ip", 60), asyncHandler(captchaController));
authRouter.post("/auth/login", ...loginLimits, asyncHandler(loginController));
authRouter.post("/auth/login/2fa", ...twoFactorLimits, asyncHandler(verifyTwoFactorController));
authRouter.post("/auth/login/2fa/resend", ipLimit("2fa-resend-ip", 20), twoFactorResendLimit, asyncHandler(resendTwoFactorController));
authRouter.get("/auth/2fa", authenticate, asyncHandler(twoFactorStatusController));
authRouter.post("/auth/2fa/totp/setup", authenticate, sensitiveAccountLimit, asyncHandler(totpSetupController));
authRouter.post("/auth/2fa/totp/confirm", authenticate, sensitiveAccountLimit, asyncHandler(totpConfirmController));
authRouter.post("/auth/2fa/totp/disable", authenticate, sensitiveAccountLimit, asyncHandler(totpDisableController));
authRouter.post("/auth/otp/request", ...otpRequestLimits, asyncHandler(requestOtpController));
authRouter.post("/auth/otp/verify", ...otpVerifyLimits, asyncHandler(verifyOtpController));
authRouter.post("/auth/otp/phone/request", ...otpRequestLimits, asyncHandler(requestPhoneOtpController));
authRouter.post("/auth/otp/phone/verify", ...otpVerifyLimits, asyncHandler(verifyPhoneOtpController));
authRouter.post("/auth/otp/msg91", ipLimit("msg91-ip", 30), asyncHandler(msg91OtpLoginController));
authRouter.post("/auth/forgot-password", ...passwordResetLimits, asyncHandler(forgotPasswordController));
authRouter.post("/auth/reset-password", ipLimit("reset-confirm-ip", 10), asyncHandler(resetPasswordController));
authRouter.post("/auth/google", ipLimit("google-ip", 30), asyncHandler(googleLoginController));
authRouter.get("/auth/me", authenticate, asyncHandler(meController));
authRouter.post("/auth/logout", authenticate, asyncHandler(logoutController));
authRouter.put("/auth/profile", authenticate, asyncHandler(updateProfileController));
authRouter.post(
  "/auth/change-password",
  authenticate,
  sensitiveAccountLimit,
  asyncHandler(changePasswordController),
);
authRouter.post(
  "/auth/delete-account",
  authenticate,
  sensitiveAccountLimit,
  asyncHandler(deleteAccountController),
);
authRouter.post(
  "/auth/profile/avatar",
  authenticate,
  (req, res, next) => {
    avatarUpload.single("avatar")(req, res, (error) => {
      if (!error) {
        next();
        return;
      }
      if (error instanceof Error && error.message === "Only image files are allowed") {
        res.status(400).json({
          error: { code: "INVALID_FILE_TYPE", message: error.message },
        });
        return;
      }
      if (typeof error === "object" && error && "code" in error && (error as { code: string }).code === "LIMIT_FILE_SIZE") {
        res.status(400).json({
          error: { code: "FILE_TOO_LARGE", message: "Image must be 3MB or smaller" },
        });
        return;
      }
      next(error);
    });
  },
  asyncHandler(uploadAvatarController),
);
authRouter.get("/dashboard", authenticate, asyncHandler(dashboardController));
