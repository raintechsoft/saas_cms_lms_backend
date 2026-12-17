import { TransportBoardingEvent, TransportDriverStatus, TransportVehicleStatus } from "@prisma/client";
import type { Request, Response } from "express";
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { sendStoredDocument } from "../../lib/uploads.js";
import {
  attachDriverFile,
  attachVehicleDocument,
  deleteFleetDriver,
  deleteFleetVehicle,
  findDriverFile,
  findVehicleDocument,
  listFleetDrivers,
  listFleetVehicles,
  saveFleetDriver,
  saveFleetVehicle,
} from "./fleet.service.js";
import { getRouteBoarding, markBoarding, unmarkBoarding } from "./boarding.service.js";
import {
  assignStudentToRoute,
  createTransportRoute,
  deleteTransportRoute,
  listRouteStudents,
  listTransportAssignmentLogs,
  listTransportRoutes,
  normalizeStops,
  updateTransportRoute,
} from "./transport.service.js";

const idParams = z.object({ id: z.string().min(1) });

const stopSchema = z.object({
  name: z.string().trim().min(1).max(120),
  location: z.string().trim().max(200).nullable().optional(),
  sequence: z.coerce.number().int().min(0).optional(),
  fare: z.coerce.number().min(0).nullable().optional(),
  pickupTime: z.string().trim().max(20).nullable().optional(),
  dropTime: z.string().trim().max(20).nullable().optional(),
});

const routeBody = z.object({
  name: z.string().trim().min(1).max(120),
  code: z.string().trim().max(40).nullable().optional(),
  attendantName: z.string().trim().max(120).nullable().optional(),
  color: z.string().trim().max(20).nullable().optional(),
  stops: z.array(stopSchema).nullable().optional(),
  fareAmount: z.coerce.number().min(0).nullable().optional(),
  isActive: z.boolean().optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
});

const assignBody = z.object({
  studentId: z.string().min(1),
  routeId: z.string().min(1).nullable(),
  stopName: z.string().trim().max(120).nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
});

const logsQuery = z.object({
  studentId: z.string().min(1).optional(),
  routeId: z.string().min(1).optional(),
  take: z.coerce.number().int().positive().max(200).optional(),
});

export async function listTransportRoutesController(req: Request, res: Response) {
  res.json({ data: await listTransportRoutes(req.auth!.tenantId!) });
}

export async function createTransportRouteController(req: Request, res: Response) {
  const body = routeBody.parse(req.body);
  res.status(201).json({
    data: await createTransportRoute(req.auth!.tenantId!, {
      ...body,
      stops: body.stops ? normalizeStops(body.stops) : body.stops,
    }),
  });
}

export async function updateTransportRouteController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  const body = routeBody.partial().parse(req.body);
  if (body.name !== undefined && !body.name.trim()) {
    throw new AppError(400, "Route name is required", "TRANSPORT_ROUTE_NAME_REQUIRED");
  }
  res.json({
    data: await updateTransportRoute(req.auth!.tenantId!, id, {
      ...body,
      stops: body.stops !== undefined ? normalizeStops(body.stops) : undefined,
    }),
  });
}

export async function deleteTransportRouteController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  await deleteTransportRoute(req.auth!.tenantId!, id);
  res.status(204).send();
}

export async function listRouteStudentsController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  res.json({ data: await listRouteStudents(req.auth!.tenantId!, id) });
}

export async function listTransportLogsController(req: Request, res: Response) {
  const query = logsQuery.parse(req.query);
  res.json({
    data: await listTransportAssignmentLogs(req.auth!.tenantId!, query),
  });
}

const optionalDate = z.preprocess(
  (value) => (value === "" || value === undefined ? null : value),
  z.coerce.date().nullable(),
);

const vehicleBody = z.object({
  registrationNo: z.string().trim().min(1).max(40),
  label: z.string().trim().max(120).nullable().optional(),
  vehicleType: z.string().trim().max(40).optional(),
  capacity: z.coerce.number().int().min(1).max(500).optional(),
  status: z.nativeEnum(TransportVehicleStatus).optional(),
  routeId: z.string().min(1).nullable().optional(),
  insuranceExpiry: optionalDate.optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

const driverBody = z.object({
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().max(30).nullable().optional(),
  licenseNumber: z.string().trim().max(60).nullable().optional(),
  licenseExpiry: optionalDate.optional(),
  status: z.nativeEnum(TransportDriverStatus).optional(),
  vehicleId: z.string().min(1).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

const driverFileParams = z.object({
  id: z.string().min(1),
  kind: z.enum(["photo", "document"]),
});

export async function listFleetVehiclesController(req: Request, res: Response) {
  res.json({ data: await listFleetVehicles(req.auth!.tenantId!) });
}

export async function createFleetVehicleController(req: Request, res: Response) {
  res.status(201).json({
    data: await saveFleetVehicle(req.auth!.tenantId!, vehicleBody.parse(req.body)),
  });
}

export async function updateFleetVehicleController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  res.json({
    data: await saveFleetVehicle(req.auth!.tenantId!, vehicleBody.partial().parse(req.body), id),
  });
}

export async function deleteFleetVehicleController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  await deleteFleetVehicle(req.auth!.tenantId!, id);
  res.status(204).send();
}

export async function uploadVehicleDocumentController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  if (!req.file) throw new AppError(400, "Document file is required", "FILE_REQUIRED");
  res.json({ data: await attachVehicleDocument(req.auth!.tenantId!, id, req.file) });
}

export async function downloadVehicleDocumentController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  const file = await findVehicleDocument(req.auth!.tenantId!, id);
  await sendStoredDocument(res, file.url, { downloadName: file.name ?? undefined });
}

export async function listFleetDriversController(req: Request, res: Response) {
  res.json({ data: await listFleetDrivers(req.auth!.tenantId!) });
}

export async function createFleetDriverController(req: Request, res: Response) {
  res.status(201).json({
    data: await saveFleetDriver(req.auth!.tenantId!, driverBody.parse(req.body)),
  });
}

export async function updateFleetDriverController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  res.json({
    data: await saveFleetDriver(req.auth!.tenantId!, driverBody.partial().parse(req.body), id),
  });
}

export async function deleteFleetDriverController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  await deleteFleetDriver(req.auth!.tenantId!, id);
  res.status(204).send();
}

export async function uploadDriverFileController(req: Request, res: Response) {
  const { id, kind } = driverFileParams.parse(req.params);
  if (!req.file) throw new AppError(400, "File is required", "FILE_REQUIRED");
  res.json({ data: await attachDriverFile(req.auth!.tenantId!, id, kind, req.file) });
}

export async function downloadDriverFileController(req: Request, res: Response) {
  const { id, kind } = driverFileParams.parse(req.params);
  const file = await findDriverFile(req.auth!.tenantId!, id, kind);
  await sendStoredDocument(res, file.url, { downloadName: file.name ?? undefined });
}

const boardingQuery = z.object({
  routeId: z.string().min(1),
  date: z.coerce.date(),
});

const boardingBody = z.object({
  routeId: z.string().min(1),
  date: z.coerce.date(),
  event: z.nativeEnum(TransportBoardingEvent),
  studentIds: z.array(z.string().min(1)).min(1).max(500),
});

const unmarkBoardingBody = z.object({
  routeId: z.string().min(1),
  date: z.coerce.date(),
  event: z.nativeEnum(TransportBoardingEvent),
  studentId: z.string().min(1),
});

export async function getRouteBoardingController(req: Request, res: Response) {
  const query = boardingQuery.parse(req.query);
  res.json({ data: await getRouteBoarding(req.auth!.tenantId!, query.routeId, query.date) });
}

export async function markBoardingController(req: Request, res: Response) {
  res.json({ data: await markBoarding(req.auth!.tenantId!, req.auth!.userId, boardingBody.parse(req.body)) });
}

export async function unmarkBoardingController(req: Request, res: Response) {
  await unmarkBoarding(req.auth!.tenantId!, unmarkBoardingBody.parse(req.body));
  res.status(204).send();
}

export async function assignTransportStudentController(req: Request, res: Response) {
  const body = assignBody.parse(req.body);
  res.json({
    data: await assignStudentToRoute(req.auth!.tenantId!, body.studentId, body.routeId, {
      stopName: body.stopName,
      note: body.note,
      assignedById: req.auth!.userId,
    }),
  });
}
