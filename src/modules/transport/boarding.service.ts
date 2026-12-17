import {
  AttendanceStatus,
  AttendanceType,
  EnrollmentStatus,
  TransportBoardingEvent,
} from "@prisma/client";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import { tenantScope } from "../../lib/tenant-scope.js";
import { fireTrigger } from "../notifications/trigger-dispatcher.js";

const EVENT_LABEL: Record<TransportBoardingEvent, string> = {
  PICKUP: "picked up",
  DROP: "dropped",
};

function dateOnly(value: Date) {
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
}

async function loadSettings(tenantId: string) {
  const [transport, tenantSetting] = await Promise.all([
    prisma.tenantTransportSetting.findUnique({ where: { tenantId } }),
    prisma.tenantSetting.findUnique({ where: { tenantId }, select: { attendanceType: true, timezone: true } }),
  ]);
  const periodWise = tenantSetting?.attendanceType === AttendanceType.PERIOD_WISE;
  return {
    markAttendanceOnPickup: transport?.markAttendanceOnPickup ?? true,
    markAttendanceOnDrop: transport?.markAttendanceOnDrop ?? true,
    notifyParentOnPickupDrop: transport?.notifyParentOnPickupDrop ?? true,
    periodWiseAttendance: periodWise,
    timeZone: tenantSetting?.timezone || "Asia/Kolkata",
  };
}

function clockTime(date: Date, timeZone: string) {
  try {
    return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone }).format(date);
  } catch {
    return date.toISOString().slice(11, 16);
  }
}

export async function getRouteBoarding(tenantId: string, routeId: string, date: Date) {
  const route = await prisma.transportRoute.findFirst({
    where: tenantScope(tenantId, { id: routeId }),
    select: { id: true, name: true, vehicleNumber: true },
  });
  if (!route) throw new AppError(404, "Transport route not found", "TRANSPORT_ROUTE_NOT_FOUND");
  const day = dateOnly(date);
  const [students, logs, settings] = await Promise.all([
    prisma.student.findMany({
      where: tenantScope(tenantId, { transportRouteId: routeId }),
      select: {
        id: true,
        admissionNumber: true,
        firstName: true,
        lastName: true,
        transportStopName: true,
        enrollments: {
          where: { status: EnrollmentStatus.ACTIVE, academicSession: { isCurrent: true } },
          select: { classSection: { select: { academicClass: { select: { name: true } }, section: { select: { name: true } } } } },
          take: 1,
        },
      },
      orderBy: [{ transportStopName: "asc" }, { firstName: "asc" }],
    }),
    prisma.transportBoardingLog.findMany({
      where: tenantScope(tenantId, { boardingDate: day, student: { transportRouteId: routeId } }),
      select: { studentId: true, event: true, markedAt: true },
    }),
    loadSettings(tenantId),
  ]);
  const byStudent = new Map<string, { pickupAt: Date | null; dropAt: Date | null }>();
  for (const log of logs) {
    const row = byStudent.get(log.studentId) ?? { pickupAt: null, dropAt: null };
    if (log.event === TransportBoardingEvent.PICKUP) row.pickupAt = log.markedAt;
    else row.dropAt = log.markedAt;
    byStudent.set(log.studentId, row);
  }
  return {
    route,
    date: day.toISOString().slice(0, 10),
    settings,
    students: students.map((student) => {
      const section = student.enrollments[0]?.classSection;
      return {
        id: student.id,
        admissionNumber: student.admissionNumber,
        name: [student.firstName, student.lastName].filter(Boolean).join(" "),
        stopName: student.transportStopName,
        classLabel: section ? `${section.academicClass.name} - ${section.section.name}` : null,
        pickupAt: byStudent.get(student.id)?.pickupAt ?? null,
        dropAt: byStudent.get(student.id)?.dropAt ?? null,
      };
    }),
  };
}

/** Marks attendance from the bus: pickup fills in-time (creating a PRESENT record), drop fills out-time. */
async function markAttendanceFromBus(
  tenantId: string,
  userId: string,
  studentIds: string[],
  day: Date,
  event: TransportBoardingEvent,
  time: string,
) {
  const enrollments = await prisma.studentEnrollment.findMany({
    where: {
      tenantId,
      studentId: { in: studentIds },
      status: EnrollmentStatus.ACTIVE,
      academicSession: { isCurrent: true, startDate: { lte: day }, endDate: { gte: day } },
    },
    select: { id: true, academicSessionId: true, classSectionId: true },
  });
  let created = 0;
  let updated = 0;
  for (const enrollment of enrollments) {
    const key = {
      tenantId_studentEnrollmentId_attendanceDate_periodKey: {
        tenantId,
        studentEnrollmentId: enrollment.id,
        attendanceDate: day,
        periodKey: "DAY",
      },
    };
    const existing = await prisma.attendanceRecord.findUnique({ where: key, select: { id: true, inTime: true, outTime: true } });
    if (existing) {
      const data = event === TransportBoardingEvent.PICKUP
        ? (existing.inTime ? null : { inTime: time })
        : (existing.outTime ? null : { outTime: time });
      if (data) {
        await prisma.attendanceRecord.update({ where: { id: existing.id }, data });
        updated += 1;
      }
      continue;
    }
    await prisma.attendanceRecord.create({
      data: {
        tenantId,
        studentEnrollmentId: enrollment.id,
        academicSessionId: enrollment.academicSessionId,
        classSectionId: enrollment.classSectionId,
        attendanceDate: day,
        periodKey: "DAY",
        status: AttendanceStatus.PRESENT,
        ...(event === TransportBoardingEvent.PICKUP ? { inTime: time } : { outTime: time }),
        note: event === TransportBoardingEvent.PICKUP ? "Marked on bus pickup" : "Marked on bus drop",
        markedById: userId,
      },
    });
    created += 1;
  }
  return { created, updated };
}

export async function markBoarding(
  tenantId: string,
  userId: string,
  input: { routeId: string; date: Date; event: TransportBoardingEvent; studentIds: string[] },
) {
  const route = await prisma.transportRoute.findFirst({
    where: tenantScope(tenantId, { id: input.routeId }),
    select: { id: true, name: true },
  });
  if (!route) throw new AppError(404, "Transport route not found", "TRANSPORT_ROUTE_NOT_FOUND");
  const day = dateOnly(input.date);
  const today = dateOnly(new Date());
  if (day.getTime() > today.getTime()) {
    throw new AppError(400, "Boarding cannot be marked for a future date", "BOARDING_FUTURE_DATE");
  }
  const students = await prisma.student.findMany({
    where: tenantScope(tenantId, { id: { in: [...new Set(input.studentIds)] }, transportRouteId: route.id }),
    select: { id: true },
  });
  if (students.length !== new Set(input.studentIds).size) {
    throw new AppError(400, "Some students are not on this route", "BOARDING_STUDENT_NOT_ON_ROUTE");
  }
  const already = await prisma.transportBoardingLog.findMany({
    where: tenantScope(tenantId, { boardingDate: day, event: input.event, studentId: { in: students.map((s) => s.id) } }),
    select: { studentId: true },
  });
  const alreadyIds = new Set(already.map((row) => row.studentId));
  const fresh = students.map((s) => s.id).filter((id) => !alreadyIds.has(id));
  const now = new Date();
  if (fresh.length) {
    await prisma.transportBoardingLog.createMany({
      data: fresh.map((studentId) => ({
        tenantId,
        studentId,
        transportRouteId: route.id,
        boardingDate: day,
        event: input.event,
        markedAt: now,
        markedById: userId,
      })),
      skipDuplicates: true,
    });
  }

  const settings = await loadSettings(tenantId);
  const time = clockTime(now, settings.timeZone);
  const wantsAttendance = input.event === TransportBoardingEvent.PICKUP
    ? settings.markAttendanceOnPickup
    : settings.markAttendanceOnDrop;
  let attendance: { created: number; updated: number } | null = null;
  if (fresh.length && wantsAttendance && !settings.periodWiseAttendance) {
    attendance = await markAttendanceFromBus(tenantId, userId, fresh, day, input.event, time);
  }

  const isToday = day.getTime() === today.getTime();
  const notify = fresh.length > 0 && settings.notifyParentOnPickupDrop && isToday;
  if (notify) {
    setImmediate(() => {
      void fireTrigger(tenantId, "transport_pickup_drop", {
        audience: { studentIds: fresh },
        vars: { event: EVENT_LABEL[input.event], route: route.name, time, date: time },
        actorUserId: userId,
        detail: `Bus ${EVENT_LABEL[input.event]}: ${route.name}`,
        skipQuietHours: true,
      });
    });
  }

  return {
    marked: fresh.length,
    alreadyMarked: alreadyIds.size,
    attendance,
    attendanceSkipped: wantsAttendance && settings.periodWiseAttendance ? "PERIOD_WISE" : null,
    parentsNotified: notify,
  };
}

export async function unmarkBoarding(
  tenantId: string,
  input: { routeId: string; date: Date; event: TransportBoardingEvent; studentId: string },
) {
  const result = await prisma.transportBoardingLog.deleteMany({
    where: tenantScope(tenantId, {
      studentId: input.studentId,
      boardingDate: dateOnly(input.date),
      event: input.event,
      student: { transportRouteId: input.routeId },
    }),
  });
  if (!result.count) throw new AppError(404, "Boarding entry not found", "BOARDING_NOT_FOUND");
}
