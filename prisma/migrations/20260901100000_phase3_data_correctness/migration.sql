-- Paid leave is recorded as ON_LEAVE so payroll does not deduct it.
ALTER TYPE "StaffAttendanceStatus" ADD VALUE IF NOT EXISTS 'ON_LEAVE';

-- Inventory items with stock history are archived instead of hard-deleted.
ALTER TABLE "inventory_items" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMP(3);

-- Balances moved to a later session are tracked on the source assignment.
ALTER TABLE "student_fee_assignments" ADD COLUMN IF NOT EXISTS "carried_out_amount" DECIMAL(12,2) NOT NULL DEFAULT 0;
ALTER TABLE "student_fee_assignments" ADD COLUMN IF NOT EXISTS "carried_out_at" TIMESTAMP(3);
