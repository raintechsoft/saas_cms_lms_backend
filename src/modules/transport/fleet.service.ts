import {
  Prisma,
  TransportDriverStatus,
  TransportVehicleStatus,
} from "@prisma/client";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import { tenantScope } from "../../lib/tenant-scope.js";
import { persistDocumentUpload } from "../../lib/uploads.js";

export type FleetVehicleInput = {
  registrationNo: string;
  label?: string | null;
  vehicleType?: string;
  capacity?: number;
  status?: TransportVehicleStatus;
  routeId?: string | null;
  insuranceExpiry?: Date | null;
  notes?: string | null;
};

export type FleetDriverInput = {
  name: string;
  phone?: string | null;
  licenseNumber?: string | null;
  licenseExpiry?: Date | null;
  status?: TransportDriverStatus;
  vehicleId?: string | null;
  notes?: string | null;
};

const vehicleInclude = {
  route: { select: { id: true, name: true, code: true } },
  drivers: {
    select: { id: true, name: true, phone: true, status: true },
    orderBy: { name: "asc" as const },
  },
} satisfies Prisma.TransportVehicleInclude;

const driverInclude = {
  vehicle: {
    select: {
      id: true,
      registrationNo: true,
      vehicleType: true,
      route: { select: { id: true, name: true } },
    },
  },
} satisfies Prisma.TransportDriverInclude;

function presentVehicle(
  vehicle: Prisma.TransportVehicleGetPayload<{ include: typeof vehicleInclude }>,
) {
  const { registrationDocUrl, ...rest } = vehicle;
  return { ...rest, hasRegistrationDoc: Boolean(registrationDocUrl) };
}

function presentDriver(
  driver: Prisma.TransportDriverGetPayload<{ include: typeof driverInclude }>,
) {
  const { photoUrl, documentUrl, ...rest } = driver;
  return { ...rest, hasPhoto: Boolean(photoUrl), hasDocument: Boolean(documentUrl) };
}

/**
 * Route rows keep denormalised vehicle/driver columns because the parent portal and
 * route lists read them; they are always derived from the fleet tables.
 */
export async function syncRouteFleetFields(tenantId: string, routeIds: Array<string | null | undefined>) {
  const ids = [...new Set(routeIds.filter((id): id is string => Boolean(id)))];
  for (const routeId of ids) {
    const vehicles = await prisma.transportVehicle.findMany({
      where: tenantScope(tenantId, {
        routeId,
        status: { not: TransportVehicleStatus.INACTIVE },
      }),
      orderBy: { registrationNo: "asc" },
      select: {
        registrationNo: true,
        drivers: {
          where: { status: { not: TransportDriverStatus.INACTIVE } },
          orderBy: { name: "asc" },
          select: { name: true, phone: true },
        },
      },
    });
    const drivers = vehicles.flatMap((vehicle) => vehicle.drivers);
    await prisma.transportRoute.updateMany({
      where: tenantScope(tenantId, { id: routeId }),
      data: {
        vehicleNumber: vehicles.map((vehicle) => vehicle.registrationNo).join(", ") || null,
        driverName: drivers.map((driver) => driver.name).join(", ") || null,
        driverPhone: drivers.find((driver) => driver.phone)?.phone ?? null,
      },
    });
  }
}

async function assertRoute(tenantId: string, routeId: string | null | undefined) {
  if (!routeId) return;
  const route = await prisma.transportRoute.findFirst({
    where: tenantScope(tenantId, { id: routeId }),
    select: { id: true },
  });
  if (!route) throw new AppError(400, "Route is invalid", "VEHICLE_ROUTE_INVALID");
}

async function assertVehicle(tenantId: string, vehicleId: string | null | undefined) {
  if (!vehicleId) return null;
  const vehicle = await prisma.transportVehicle.findFirst({
    where: tenantScope(tenantId, { id: vehicleId }),
    select: { id: true, routeId: true },
  });
  if (!vehicle) throw new AppError(400, "Vehicle is invalid", "DRIVER_VEHICLE_INVALID");
  return vehicle;
}

function duplicateRegistration(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    throw new AppError(409, "A vehicle with this registration number already exists", "VEHICLE_EXISTS");
  }
  throw error;
}

export async function listFleetVehicles(tenantId: string) {
  const rows = await prisma.transportVehicle.findMany({
    where: tenantScope(tenantId, {}),
    orderBy: { registrationNo: "asc" },
    include: vehicleInclude,
  });
  return rows.map(presentVehicle);
}

export async function saveFleetVehicle(
  tenantId: string,
  input: Partial<FleetVehicleInput>,
  id?: string,
) {
  const registrationNo = input.registrationNo?.trim();
  if (!id && !registrationNo) {
    throw new AppError(400, "Registration number is required", "VEHICLE_REG_REQUIRED");
  }
  await assertRoute(tenantId, input.routeId);

  let previousRouteId: string | null = null;
  let vehicleId = id;
  try {
    if (id) {
      const existing = await prisma.transportVehicle.findFirst({
        where: tenantScope(tenantId, { id }),
      });
      if (!existing) throw new AppError(404, "Vehicle not found", "VEHICLE_NOT_FOUND");
      previousRouteId = existing.routeId;
      await prisma.transportVehicle.update({
        where: { id },
        data: {
          ...(registrationNo ? { registrationNo } : {}),
          ...(input.label !== undefined ? { label: input.label?.trim() || null } : {}),
          ...(input.vehicleType !== undefined ? { vehicleType: input.vehicleType.trim() || "Bus" } : {}),
          ...(input.capacity !== undefined ? { capacity: Math.max(1, input.capacity) } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.routeId !== undefined ? { routeId: input.routeId || null } : {}),
          ...(input.insuranceExpiry !== undefined ? { insuranceExpiry: input.insuranceExpiry } : {}),
          ...(input.notes !== undefined ? { notes: input.notes?.trim() || null } : {}),
        },
      });
    } else {
      const created = await prisma.transportVehicle.create({
        data: {
          tenantId,
          registrationNo: registrationNo!,
          label: input.label?.trim() || null,
          vehicleType: input.vehicleType?.trim() || "Bus",
          capacity: Math.max(1, input.capacity ?? 40),
          status: input.status ?? TransportVehicleStatus.ACTIVE,
          routeId: input.routeId || null,
          insuranceExpiry: input.insuranceExpiry ?? null,
          notes: input.notes?.trim() || null,
        },
      });
      vehicleId = created.id;
    }
  } catch (error) {
    duplicateRegistration(error);
  }

  const vehicle = await prisma.transportVehicle.findFirstOrThrow({
    where: { id: vehicleId },
    include: vehicleInclude,
  });
  await syncRouteFleetFields(tenantId, [previousRouteId, vehicle.routeId]);
  return presentVehicle(vehicle);
}

export async function deleteFleetVehicle(tenantId: string, id: string) {
  const existing = await prisma.transportVehicle.findFirst({
    where: tenantScope(tenantId, { id }),
    select: { id: true, routeId: true },
  });
  if (!existing) throw new AppError(404, "Vehicle not found", "VEHICLE_NOT_FOUND");
  await prisma.transportVehicle.delete({ where: { id } });
  await syncRouteFleetFields(tenantId, [existing.routeId]);
}

export async function attachVehicleDocument(tenantId: string, id: string, file: Express.Multer.File) {
  const existing = await prisma.transportVehicle.findFirst({
    where: tenantScope(tenantId, { id }),
    select: { id: true },
  });
  if (!existing) throw new AppError(404, "Vehicle not found", "VEHICLE_NOT_FOUND");
  const url = await persistDocumentUpload(file, { private: true });
  const vehicle = await prisma.transportVehicle.update({
    where: { id },
    data: { registrationDocUrl: url, registrationDocName: file.originalname.slice(0, 200) },
    include: vehicleInclude,
  });
  return presentVehicle(vehicle);
}

export async function findVehicleDocument(tenantId: string, id: string) {
  const vehicle = await prisma.transportVehicle.findFirst({
    where: tenantScope(tenantId, { id }),
    select: { registrationDocUrl: true, registrationDocName: true },
  });
  if (!vehicle?.registrationDocUrl) {
    throw new AppError(404, "No registration document uploaded", "FILE_NOT_FOUND");
  }
  return { url: vehicle.registrationDocUrl, name: vehicle.registrationDocName };
}

export async function listFleetDrivers(tenantId: string) {
  const rows = await prisma.transportDriver.findMany({
    where: tenantScope(tenantId, {}),
    orderBy: { name: "asc" },
    include: driverInclude,
  });
  return rows.map(presentDriver);
}

export async function saveFleetDriver(
  tenantId: string,
  input: Partial<FleetDriverInput>,
  id?: string,
) {
  const name = input.name?.trim();
  if (!id && !name) throw new AppError(400, "Driver name is required", "DRIVER_NAME_REQUIRED");
  const vehicle = await assertVehicle(tenantId, input.vehicleId);

  let previousRouteId: string | null = null;
  let driverId = id;
  if (id) {
    const existing = await prisma.transportDriver.findFirst({
      where: tenantScope(tenantId, { id }),
      include: { vehicle: { select: { routeId: true } } },
    });
    if (!existing) throw new AppError(404, "Driver not found", "DRIVER_NOT_FOUND");
    previousRouteId = existing.vehicle?.routeId ?? null;
    await prisma.transportDriver.update({
      where: { id },
      data: {
        ...(name ? { name } : {}),
        ...(input.phone !== undefined ? { phone: input.phone?.trim() || null } : {}),
        ...(input.licenseNumber !== undefined ? { licenseNumber: input.licenseNumber?.trim() || null } : {}),
        ...(input.licenseExpiry !== undefined ? { licenseExpiry: input.licenseExpiry } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.vehicleId !== undefined ? { vehicleId: input.vehicleId || null } : {}),
        ...(input.notes !== undefined ? { notes: input.notes?.trim() || null } : {}),
      },
    });
  } else {
    const created = await prisma.transportDriver.create({
      data: {
        tenantId,
        name: name!,
        phone: input.phone?.trim() || null,
        licenseNumber: input.licenseNumber?.trim() || null,
        licenseExpiry: input.licenseExpiry ?? null,
        status: input.status ?? TransportDriverStatus.ACTIVE,
        vehicleId: input.vehicleId || null,
        notes: input.notes?.trim() || null,
      },
    });
    driverId = created.id;
  }

  const driver = await prisma.transportDriver.findFirstOrThrow({
    where: { id: driverId },
    include: driverInclude,
  });
  await syncRouteFleetFields(tenantId, [previousRouteId, vehicle?.routeId, driver.vehicle?.route?.id]);
  return presentDriver(driver);
}

export async function deleteFleetDriver(tenantId: string, id: string) {
  const existing = await prisma.transportDriver.findFirst({
    where: tenantScope(tenantId, { id }),
    include: { vehicle: { select: { routeId: true } } },
  });
  if (!existing) throw new AppError(404, "Driver not found", "DRIVER_NOT_FOUND");
  await prisma.transportDriver.delete({ where: { id } });
  await syncRouteFleetFields(tenantId, [existing.vehicle?.routeId]);
}

export async function attachDriverFile(
  tenantId: string,
  id: string,
  kind: "photo" | "document",
  file: Express.Multer.File,
) {
  const existing = await prisma.transportDriver.findFirst({
    where: tenantScope(tenantId, { id }),
    select: { id: true },
  });
  if (!existing) throw new AppError(404, "Driver not found", "DRIVER_NOT_FOUND");
  if (kind === "photo" && !file.mimetype.startsWith("image/")) {
    throw new AppError(400, "Driver photo must be an image", "INVALID_FILE_TYPE");
  }
  const url = await persistDocumentUpload(file, { private: true });
  const driver = await prisma.transportDriver.update({
    where: { id },
    data:
      kind === "photo"
        ? { photoUrl: url }
        : { documentUrl: url, documentName: file.originalname.slice(0, 200) },
    include: driverInclude,
  });
  return presentDriver(driver);
}

export async function findDriverFile(tenantId: string, id: string, kind: "photo" | "document") {
  const driver = await prisma.transportDriver.findFirst({
    where: tenantScope(tenantId, { id }),
    select: { photoUrl: true, documentUrl: true, documentName: true, name: true },
  });
  const url = kind === "photo" ? driver?.photoUrl : driver?.documentUrl;
  if (!driver || !url) throw new AppError(404, "File not found", "FILE_NOT_FOUND");
  return { url, name: kind === "photo" ? `${driver.name}-photo` : driver.documentName };
}
