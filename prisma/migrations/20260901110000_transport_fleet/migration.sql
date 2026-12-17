-- Vehicles gain insurance + registration document; drivers become their own table.
ALTER TABLE "transport_vehicles" ADD COLUMN IF NOT EXISTS "insurance_expiry" DATE;
ALTER TABLE "transport_vehicles" ADD COLUMN IF NOT EXISTS "registration_doc_url" TEXT;
ALTER TABLE "transport_vehicles" ADD COLUMN IF NOT EXISTS "registration_doc_name" TEXT;

DO $$ BEGIN
  CREATE TYPE "TransportDriverStatus" AS ENUM ('ACTIVE', 'ON_LEAVE', 'INACTIVE');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "transport_drivers" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "phone" TEXT,
  "license_number" TEXT,
  "license_expiry" DATE,
  "status" "TransportDriverStatus" NOT NULL DEFAULT 'ACTIVE',
  "vehicle_id" TEXT,
  "photo_url" TEXT,
  "document_url" TEXT,
  "document_name" TEXT,
  "notes" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "transport_drivers_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "transport_drivers_tenant_id_status_idx" ON "transport_drivers"("tenant_id", "status");
CREATE INDEX IF NOT EXISTS "transport_drivers_tenant_id_vehicle_id_idx" ON "transport_drivers"("tenant_id", "vehicle_id");

DO $$ BEGIN
  ALTER TABLE "transport_drivers" ADD CONSTRAINT "transport_drivers_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "transport_drivers" ADD CONSTRAINT "transport_drivers_vehicle_id_fkey"
    FOREIGN KEY ("vehicle_id") REFERENCES "transport_vehicles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Backfill: the old Vehicles/Drivers tabs stored one vehicle + driver per route in
-- route columns plus a JSON line inside route notes. Move them into the fleet tables.
DO $$
DECLARE
  r RECORD;
  meta JSONB;
  meta_text TEXT;
  veh_id TEXT;
BEGIN
  FOR r IN SELECT * FROM "transport_routes" LOOP
    meta := '{}'::jsonb;
    meta_text := substring(coalesce(r.notes, '') from '__transport_meta__:(\{[^\n]*\})');
    IF meta_text IS NOT NULL THEN
      BEGIN
        meta := meta_text::jsonb;
      EXCEPTION WHEN others THEN
        meta := '{}'::jsonb;
      END;
    END IF;

    veh_id := NULL;
    IF r.vehicle_number IS NOT NULL AND btrim(r.vehicle_number) <> '' THEN
      SELECT "id" INTO veh_id FROM "transport_vehicles"
        WHERE "tenant_id" = r.tenant_id AND lower("registration_no") = lower(btrim(r.vehicle_number))
        LIMIT 1;
      IF veh_id IS NULL THEN
        veh_id := 'tv' || substr(md5(random()::text || clock_timestamp()::text || r.id), 1, 23);
        INSERT INTO "transport_vehicles"
          ("id", "tenant_id", "registration_no", "vehicle_type", "capacity", "status", "route_id", "insurance_expiry", "created_at", "updated_at")
        VALUES (
          veh_id,
          r.tenant_id,
          btrim(r.vehicle_number),
          CASE WHEN meta->>'vehicleType' IN ('Bus', 'Van') THEN meta->>'vehicleType' ELSE 'Bus' END,
          CASE WHEN (meta->>'capacity') ~ '^[0-9]{1,4}$' THEN (meta->>'capacity')::int ELSE 40 END,
          (CASE
            WHEN meta->>'vehicleStatus' IN ('ACTIVE', 'MAINTENANCE', 'INACTIVE') THEN meta->>'vehicleStatus'
            WHEN r.is_active THEN 'ACTIVE'
            ELSE 'INACTIVE'
          END)::"TransportVehicleStatus",
          r.id,
          CASE WHEN (meta->>'insuranceExpiry') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN (meta->>'insuranceExpiry')::date ELSE NULL END,
          now(),
          now()
        );
      ELSE
        UPDATE "transport_vehicles" SET "route_id" = r.id WHERE "id" = veh_id AND "route_id" IS NULL;
      END IF;
    END IF;

    IF r.driver_name IS NOT NULL AND btrim(r.driver_name) <> '' THEN
      INSERT INTO "transport_drivers"
        ("id", "tenant_id", "name", "phone", "license_number", "license_expiry", "status", "vehicle_id", "created_at", "updated_at")
      VALUES (
        'td' || substr(md5(random()::text || clock_timestamp()::text || r.id), 1, 23),
        r.tenant_id,
        btrim(r.driver_name),
        NULLIF(btrim(coalesce(r.driver_phone, '')), ''),
        NULLIF(meta->>'licenseNumber', ''),
        CASE WHEN (meta->>'licenseExpiry') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN (meta->>'licenseExpiry')::date ELSE NULL END,
        (CASE WHEN meta->>'driverStatus' = 'ON_LEAVE' THEN 'ON_LEAVE' ELSE 'ACTIVE' END)::"TransportDriverStatus",
        veh_id,
        now(),
        now()
      );
    END IF;
  END LOOP;

  UPDATE "transport_routes"
    SET "notes" = NULLIF(btrim(regexp_replace("notes", '\n?__transport_meta__:[^\n]*', '', 'g')), '')
    WHERE position('__transport_meta__:' in coalesce("notes", '')) > 0;
END $$;
