import type {
  Prisma,
  TransportFeeCollectionMode,
  TransportFeeType,
  TransportVehicleStatus,
  TransportWindowUnit,
} from "@prisma/client";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import { tenantScope } from "../../lib/tenant-scope.js";
import {
  createTransportRoute,
  deleteTransportRoute,
  listTransportRoutes,
  normalizeStops,
  updateTransportRoute,
  type TransportRouteInput,
} from "../transport/transport.service.js";
import { deleteFleetVehicle, saveFleetVehicle } from "../transport/fleet.service.js";

async function ensureSettings(tenantId: string) {
  const existing = await prisma.tenantTransportSetting.findUnique({ where: { tenantId } });
  if (existing) return existing;
  return prisma.tenantTransportSetting.create({ data: { tenantId } });
}

function mapSettings(row: {
  moduleEnabled: boolean;
  pickupWindowValue: string;
  pickupWindowUnit: TransportWindowUnit;
  dropWindowValue: string;
  dropWindowUnit: TransportWindowUnit;
  allowParentTracking: boolean;
  feeType: TransportFeeType;
  feeCollectionMode: TransportFeeCollectionMode;
  feeDueDay: number;
  lateFeeAmount: { toString(): string } | number;
  markAttendanceOnPickup: boolean;
  markAttendanceOnDrop: boolean;
  notifyParentOnPickupDrop: boolean;
}) {
  return {
    moduleEnabled: row.moduleEnabled,
    pickupWindowValue: row.pickupWindowValue,
    pickupWindowUnit: row.pickupWindowUnit,
    dropWindowValue: row.dropWindowValue,
    dropWindowUnit: row.dropWindowUnit,
    allowParentTracking: row.allowParentTracking,
    feeType: row.feeType,
    feeCollectionMode: row.feeCollectionMode,
    feeDueDay: row.feeDueDay,
    lateFeeAmount: Number(row.lateFeeAmount),
    markAttendanceOnPickup: row.markAttendanceOnPickup,
    markAttendanceOnDrop: row.markAttendanceOnDrop,
    notifyParentOnPickupDrop: row.notifyParentOnPickupDrop,
  };
}

export async function getTransportSettingsSetup(tenantId: string) {
  const settings = await ensureSettings(tenantId);

  const [routes, vehicles, studentsOnTransport, staff] = await Promise.all([
    listTransportRoutes(tenantId),
    prisma.transportVehicle.findMany({
      where: { tenantId },
      orderBy: { registrationNo: "asc" },
      include: { route: { select: { id: true, name: true, code: true } } },
    }),
    prisma.student.count({
      where: { tenantId, transportOptIn: true },
    }),
    prisma.staffProfile.findMany({
      where: { tenantId, status: "ACTIVE" },
      take: 50,
      orderBy: { employeeNumber: "asc" },
      select: {
        id: true,
        employeeNumber: true,
        user: { select: { firstName: true, lastName: true } },
      },
    }),
  ]);

  const totalStops = routes.reduce(
    (sum, route) => sum + (Array.isArray(route.stops) ? route.stops.length : 0),
    0,
  );

  return {
    settings: mapSettings(settings),
    routes: routes.map((route, index) => ({
      id: route.id,
      name: route.name,
      code: route.code,
      displayLabel: `Route - ${String(index + 1).padStart(2, "0")}`,
      color: route.color || "#10B981",
      driverName: route.driverName,
      attendantName: route.attendantName,
      vehicleNumber: route.vehicleNumber,
      isActive: route.isActive,
      studentCount: route._count?.students ?? 0,
      stops: normalizeStops(route.stops).map((stop, stopIndex) => ({
        sequence: stop.sequence ?? stopIndex + 1,
        name: stop.name,
        location: stop.location || "—",
        pickupTime: stop.pickupTime || "—",
        dropTime: stop.dropTime || "—",
        fare: stop.fare,
      })),
    })),
    vehicles: vehicles.map((v) => ({
      id: v.id,
      registrationNo: v.registrationNo,
      label: v.label || v.vehicleType,
      vehicleType: v.vehicleType,
      capacity: v.capacity,
      status: v.status,
      statusLabel:
        v.status === "ACTIVE"
          ? "Active"
          : v.status === "MAINTENANCE"
            ? "Maintenance"
            : "Inactive",
      routeId: v.routeId,
      routeName: v.route?.name || null,
    })),
    staffOptions: staff.map((s) => ({
      id: s.id,
      label: `${s.user.firstName} ${s.user.lastName}`.trim() || s.employeeNumber,
    })),
    stats: {
      totalStudents: studentsOnTransport,
      totalStudentsDisplay: studentsOnTransport,
      totalRoutes: routes.filter((r) => r.isActive).length,
      totalStops,
      totalVehicles: vehicles.length,
    },
    note: "Transport fee and attendance will be applied based on the above configuration.",
  };
}

export type SaveTransportSettingsInput = {
  moduleEnabled?: boolean;
  pickupWindowValue?: string;
  pickupWindowUnit?: TransportWindowUnit;
  dropWindowValue?: string;
  dropWindowUnit?: TransportWindowUnit;
  allowParentTracking?: boolean;
  feeType?: TransportFeeType;
  feeCollectionMode?: TransportFeeCollectionMode;
  feeDueDay?: number;
  lateFeeAmount?: number;
  markAttendanceOnPickup?: boolean;
  markAttendanceOnDrop?: boolean;
  notifyParentOnPickupDrop?: boolean;
};

export async function saveTransportSettings(
  tenantId: string,
  input: SaveTransportSettingsInput,
) {
  await ensureSettings(tenantId);
  if (input.feeDueDay != null && (input.feeDueDay < 1 || input.feeDueDay > 28)) {
    throw new AppError(400, "Fee due day must be between 1 and 28", "FEE_DUE_DAY_INVALID");
  }

  const data: Prisma.TenantTransportSettingUpdateInput = {};
  if (input.moduleEnabled != null) data.moduleEnabled = input.moduleEnabled;
  if (input.pickupWindowValue != null) data.pickupWindowValue = input.pickupWindowValue.trim();
  if (input.pickupWindowUnit != null) data.pickupWindowUnit = input.pickupWindowUnit;
  if (input.dropWindowValue != null) data.dropWindowValue = input.dropWindowValue.trim();
  if (input.dropWindowUnit != null) data.dropWindowUnit = input.dropWindowUnit;
  if (input.allowParentTracking != null) data.allowParentTracking = input.allowParentTracking;
  if (input.feeType != null) data.feeType = input.feeType;
  if (input.feeCollectionMode != null) data.feeCollectionMode = input.feeCollectionMode;
  if (input.feeDueDay != null) data.feeDueDay = input.feeDueDay;
  if (input.lateFeeAmount != null) data.lateFeeAmount = input.lateFeeAmount;
  if (input.markAttendanceOnPickup != null) {
    data.markAttendanceOnPickup = input.markAttendanceOnPickup;
  }
  if (input.markAttendanceOnDrop != null) data.markAttendanceOnDrop = input.markAttendanceOnDrop;
  if (input.notifyParentOnPickupDrop != null) {
    data.notifyParentOnPickupDrop = input.notifyParentOnPickupDrop;
  }

  await prisma.tenantTransportSetting.update({ where: { tenantId }, data });
  return getTransportSettingsSetup(tenantId);
}

export async function upsertTransportSettingsRoute(
  tenantId: string,
  input: TransportRouteInput & { id?: string },
) {
  if (input.id) {
    await updateTransportRoute(tenantId, input.id, input);
  } else {
    await createTransportRoute(tenantId, input);
  }
  return getTransportSettingsSetup(tenantId);
}

export async function deleteTransportSettingsRoute(tenantId: string, id: string) {
  await deleteTransportRoute(tenantId, id);
  return getTransportSettingsSetup(tenantId);
}

export type VehicleInput = {
  registrationNo: string;
  label?: string | null;
  vehicleType?: string;
  capacity?: number;
  status?: TransportVehicleStatus;
  routeId?: string | null;
  notes?: string | null;
};

export async function upsertTransportVehicle(
  tenantId: string,
  input: VehicleInput & { id?: string },
) {
  if (!input.registrationNo.trim()) {
    throw new AppError(400, "Registration number is required", "VEHICLE_REG_REQUIRED");
  }
  const { id, ...rest } = input;
  await saveFleetVehicle(tenantId, rest, id);
  return getTransportSettingsSetup(tenantId);
}

export async function deleteTransportVehicle(tenantId: string, id: string) {
  await deleteFleetVehicle(tenantId, id);
  return getTransportSettingsSetup(tenantId);
}
