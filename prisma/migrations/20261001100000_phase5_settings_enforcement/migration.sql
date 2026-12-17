-- Phase 5: settings that actually apply (login security, 2FA, trigger jobs, homework rules, grading, custom fields).
ALTER TYPE "AuthVerificationPurpose" ADD VALUE IF NOT EXISTS 'LOGIN_2FA';

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "failed_login_count" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "locked_until" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "password_changed_at" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "password_history" JSONB;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "totp_secret" TEXT;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "totp_enabled_at" TIMESTAMP(3);

ALTER TABLE "online_exams" ADD COLUMN IF NOT EXISTS "results_published_at" TIMESTAMP(3);
ALTER TABLE "tenant_fee_settings" ADD COLUMN IF NOT EXISTS "receipt_config" JSONB;
ALTER TABLE "grading_scale_grades" ADD COLUMN IF NOT EXISTS "is_fail" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "students" ADD COLUMN IF NOT EXISTS "custom_fields" JSONB;
ALTER TABLE "staff_profiles" ADD COLUMN IF NOT EXISTS "custom_fields" JSONB;
ALTER TABLE "notification_trigger_logs" ADD COLUMN IF NOT EXISTS "detail" TEXT;

ALTER TABLE "homework" ADD COLUMN IF NOT EXISTS "homework_type_id" TEXT;
ALTER TABLE "homework" ADD COLUMN IF NOT EXISTS "max_marks" DECIMAL(8,2);
ALTER TABLE "homework" ADD COLUMN IF NOT EXISTS "due_reminder_sent_at" TIMESTAMP(3);
DO $$ BEGIN
  ALTER TABLE "homework" ADD CONSTRAINT "homework_homework_type_id_fkey"
    FOREIGN KEY ("homework_type_id") REFERENCES "homework_types"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "homework_submissions" ADD COLUMN IF NOT EXISTS "workflow_status_id" TEXT;
ALTER TABLE "homework_submissions" ADD COLUMN IF NOT EXISTS "marks" DECIMAL(8,2);
ALTER TABLE "homework_submissions" ADD COLUMN IF NOT EXISTS "is_late" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "homework_submissions" ADD COLUMN IF NOT EXISTS "late_penalty" DECIMAL(8,2);
DO $$ BEGIN
  ALTER TABLE "homework_submissions" ADD CONSTRAINT "homework_submissions_workflow_status_id_fkey"
    FOREIGN KEY ("workflow_status_id") REFERENCES "homework_workflow_statuses"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "notification_trigger_jobs" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "event_key" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "run_at" TIMESTAMP(3) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "last_error" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finished_at" TIMESTAMP(3),
  CONSTRAINT "notification_trigger_jobs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "notification_trigger_jobs_status_run_at_idx" ON "notification_trigger_jobs"("status", "run_at");
CREATE INDEX IF NOT EXISTS "notification_trigger_jobs_tenant_id_created_at_idx" ON "notification_trigger_jobs"("tenant_id", "created_at");
DO $$ BEGIN
  ALTER TABLE "notification_trigger_jobs" ADD CONSTRAINT "notification_trigger_jobs_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Start the password-expiry clock for existing accounts.
UPDATE "users" SET "password_changed_at" = now() WHERE "password_changed_at" IS NULL;
