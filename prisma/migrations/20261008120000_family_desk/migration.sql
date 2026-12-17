DO $$ BEGIN
  CREATE TYPE "SupportTicketStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'RESOLVED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "LibraryReservationStatus" AS ENUM ('PENDING', 'CANCELLED', 'FULFILLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "parent_threads" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "student_id" TEXT NOT NULL,
  "staff_user_id" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "parent_threads_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "parent_threads_tenant_id_student_id_updated_at_idx" ON "parent_threads"("tenant_id", "student_id", "updated_at");
CREATE INDEX IF NOT EXISTS "parent_threads_tenant_id_staff_user_id_updated_at_idx" ON "parent_threads"("tenant_id", "staff_user_id", "updated_at");

CREATE TABLE IF NOT EXISTS "parent_thread_messages" (
  "id" TEXT NOT NULL,
  "thread_id" TEXT NOT NULL,
  "sender_user_id" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "parent_thread_messages_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "parent_thread_messages_thread_id_created_at_idx" ON "parent_thread_messages"("thread_id", "created_at");

CREATE TABLE IF NOT EXISTS "support_tickets" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "student_id" TEXT NOT NULL,
  "opened_by_id" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "status" "SupportTicketStatus" NOT NULL DEFAULT 'OPEN',
  "reply" TEXT,
  "replied_by_id" TEXT,
  "replied_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "support_tickets_tenant_id_status_created_at_idx" ON "support_tickets"("tenant_id", "status", "created_at");
CREATE INDEX IF NOT EXISTS "support_tickets_tenant_id_student_id_idx" ON "support_tickets"("tenant_id", "student_id");

CREATE TABLE IF NOT EXISTS "ptm_slots" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "staff_user_id" TEXT NOT NULL,
  "starts_at" TIMESTAMP(3) NOT NULL,
  "duration_minutes" INTEGER NOT NULL DEFAULT 20,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ptm_slots_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ptm_slots_tenant_id_staff_user_id_starts_at_idx" ON "ptm_slots"("tenant_id", "staff_user_id", "starts_at");

CREATE TABLE IF NOT EXISTS "ptm_bookings" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "slot_id" TEXT NOT NULL,
  "student_id" TEXT NOT NULL,
  "booked_by_id" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ptm_bookings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ptm_bookings_slot_id_key" ON "ptm_bookings"("slot_id");
CREATE INDEX IF NOT EXISTS "ptm_bookings_tenant_id_student_id_idx" ON "ptm_bookings"("tenant_id", "student_id");

CREATE TABLE IF NOT EXISTS "library_reservations" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "book_id" TEXT NOT NULL,
  "student_id" TEXT NOT NULL,
  "status" "LibraryReservationStatus" NOT NULL DEFAULT 'PENDING',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "library_reservations_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "library_reservations_tenant_id_student_id_status_idx" ON "library_reservations"("tenant_id", "student_id", "status");
CREATE INDEX IF NOT EXISTS "library_reservations_tenant_id_book_id_status_idx" ON "library_reservations"("tenant_id", "book_id", "status");

CREATE TABLE IF NOT EXISTS "library_memberships" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "student_id" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "library_memberships_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "library_memberships_student_id_key" ON "library_memberships"("student_id");
CREATE UNIQUE INDEX IF NOT EXISTS "library_memberships_tenant_id_student_id_key" ON "library_memberships"("tenant_id", "student_id");

CREATE TABLE IF NOT EXISTS "test_series_attempts" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "paper_id" TEXT NOT NULL,
  "student_id" TEXT NOT NULL,
  "answers" JSONB NOT NULL,
  "score" DECIMAL(8,2) NOT NULL,
  "max_score" DECIMAL(8,2) NOT NULL,
  "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "test_series_attempts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "test_series_attempts_paper_id_student_id_key" ON "test_series_attempts"("paper_id", "student_id");
CREATE INDEX IF NOT EXISTS "test_series_attempts_tenant_id_student_id_idx" ON "test_series_attempts"("tenant_id", "student_id");

DO $$ BEGIN
  ALTER TABLE "parent_threads" ADD CONSTRAINT "parent_threads_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "parent_threads" ADD CONSTRAINT "parent_threads_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "parent_threads" ADD CONSTRAINT "parent_threads_staff_user_id_fkey" FOREIGN KEY ("staff_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "parent_thread_messages" ADD CONSTRAINT "parent_thread_messages_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "parent_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "parent_thread_messages" ADD CONSTRAINT "parent_thread_messages_sender_user_id_fkey" FOREIGN KEY ("sender_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_opened_by_id_fkey" FOREIGN KEY ("opened_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_replied_by_id_fkey" FOREIGN KEY ("replied_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "ptm_slots" ADD CONSTRAINT "ptm_slots_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "ptm_slots" ADD CONSTRAINT "ptm_slots_staff_user_id_fkey" FOREIGN KEY ("staff_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "ptm_bookings" ADD CONSTRAINT "ptm_bookings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "ptm_bookings" ADD CONSTRAINT "ptm_bookings_slot_id_fkey" FOREIGN KEY ("slot_id") REFERENCES "ptm_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "ptm_bookings" ADD CONSTRAINT "ptm_bookings_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "ptm_bookings" ADD CONSTRAINT "ptm_bookings_booked_by_id_fkey" FOREIGN KEY ("booked_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "library_reservations" ADD CONSTRAINT "library_reservations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "library_reservations" ADD CONSTRAINT "library_reservations_book_id_fkey" FOREIGN KEY ("book_id") REFERENCES "library_books"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "library_reservations" ADD CONSTRAINT "library_reservations_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "library_memberships" ADD CONSTRAINT "library_memberships_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "library_memberships" ADD CONSTRAINT "library_memberships_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "test_series_attempts" ADD CONSTRAINT "test_series_attempts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'test_series_papers') THEN
    ALTER TABLE "test_series_attempts" ADD CONSTRAINT "test_series_attempts_paper_id_fkey" FOREIGN KEY ("paper_id") REFERENCES "test_series_papers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "test_series_attempts" ADD CONSTRAINT "test_series_attempts_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
