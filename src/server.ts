import { env, isMsg91EnvConfigured, isPushEnvConfigured } from "./config/env.js";
import { isMailConfigured } from "./lib/mail.js";
import { prisma } from "./lib/prisma.js";
import { ensureLocalUploadDirs, getStorageDriver } from "./lib/uploads.js";
import { processScheduledFeeReminders } from "./modules/fees/fee-reminders.service.js";
import { processScheduledPortalInactiveReminders } from "./modules/students/app-download-status.service.js";
import { processScheduledTriggers } from "./modules/notifications/trigger-scheduler.js";
import { app } from "./app.js";

await ensureLocalUploadDirs();

{
  try {
    const dbUrl = new URL(env.DATABASE_URL);
    console.log(`[database] host=${dbUrl.hostname} port=${dbUrl.port || "5432"}`);
    if (/^db\.[a-z0-9]+\.supabase\.co$/i.test(dbUrl.hostname)) {
      console.error(
        "[database] Still using the direct Supabase host. Render cannot reach db.*.supabase.co:5432. Set DATABASE_URL to the pooler URI.",
      );
    }
    if (/^localhost$|^127\.0\.0\.1$/.test(dbUrl.hostname)) {
      console.warn(
        "[database] DATABASE_URL points at localhost. Render cannot reach your PC Postgres — use the Supabase pooler URI.",
      );
    }
  } catch {
    console.warn("[database] DATABASE_URL is not a valid URI");
  }
}

const REMINDER_TICK_MS = 60_000;

const port = Number(process.env.PORT) || env.API_PORT;
const server = app.listen(port, "0.0.0.0", () => {
  console.log(`SaaS CMS LMS API listening on http://localhost:${port}`);
  console.log(
    isMailConfigured()
      ? "[mail] SMTP configured — OTP and password-reset emails will be delivered"
      : "[mail] SMTP not configured — OTP/reset codes log to console in development",
  );
  console.log(
    isMsg91EnvConfigured()
      ? "[sms] MSG91 env configured — fee reminders can send SMS"
      : "[sms] MSG91 env not set — use ERP SMS settings or MSG91_* in .env",
  );
  console.log(
    getStorageDriver() === "s3"
      ? "[storage] Driver=s3 — avatars upload to cloud storage"
      : "[storage] Driver=local — avatars saved under ./uploads/avatars",
  );
  console.log(
    isPushEnvConfigured()
      ? "[push] Web push configured — browsers can receive notifications"
      : "[push] Push env not set — configure PUSH_VAPID_* to enable browser push",
  );
  console.log("[fee-reminders] Scheduler armed (every 60s)");
  console.log("[portal-login-reminders] Scheduler armed (every 60s)");
});

const reminderTimer = setInterval(() => {
  void processScheduledFeeReminders().catch((error) => {
    const message = error instanceof Error ? error.message : "scheduler failed";
    console.error(`[fee-reminders] ${message}`);
  });
  void processScheduledPortalInactiveReminders().catch((error) => {
    const message = error instanceof Error ? error.message : "scheduler failed";
    console.error(`[portal-login-reminders] ${message}`);
  });
  void processScheduledTriggers().catch((error) => {
    const message = error instanceof Error ? error.message : "scheduler failed";
    console.error(`[trigger-scheduler] ${message}`);
  });
}, REMINDER_TICK_MS);
reminderTimer.unref?.();

async function shutdown(signal: string) {
  console.log(`${signal} received; shutting down`);
  clearInterval(reminderTimer);
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
