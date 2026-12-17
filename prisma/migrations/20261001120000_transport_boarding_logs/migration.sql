-- CreateEnum
CREATE TYPE "TransportBoardingEvent" AS ENUM ('PICKUP', 'DROP');

-- CreateTable
CREATE TABLE "transport_boarding_logs" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "student_id" TEXT NOT NULL,
    "transport_route_id" TEXT,
    "boarding_date" DATE NOT NULL,
    "event" "TransportBoardingEvent" NOT NULL,
    "marked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "marked_by_id" TEXT,

    CONSTRAINT "transport_boarding_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "transport_boarding_logs_tenant_id_student_id_boarding_date__key" ON "transport_boarding_logs"("tenant_id", "student_id", "boarding_date", "event");

-- CreateIndex
CREATE INDEX "transport_boarding_logs_tenant_id_transport_route_id_boardi_idx" ON "transport_boarding_logs"("tenant_id", "transport_route_id", "boarding_date");

-- AddForeignKey
ALTER TABLE "transport_boarding_logs" ADD CONSTRAINT "transport_boarding_logs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_boarding_logs" ADD CONSTRAINT "transport_boarding_logs_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_boarding_logs" ADD CONSTRAINT "transport_boarding_logs_transport_route_id_fkey" FOREIGN KEY ("transport_route_id") REFERENCES "transport_routes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_boarding_logs" ADD CONSTRAINT "transport_boarding_logs_marked_by_id_fkey" FOREIGN KEY ("marked_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
