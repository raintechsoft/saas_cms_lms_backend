import { AttendanceStatus, EnrollmentStatus, HomeworkStatus, Prisma, TenantStatus } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import {
  fireTrigger,
  hourInTimeZone,
  processTriggerJobs,
  type TriggerChannel,
  type TriggerVars,
} from "./trigger-dispatcher.js";

const DAILY_SCAN_HOUR = 7;
const DAILY_SCAN_MARKER = "__daily_scan";
const LOW_ATTENDANCE_THRESHOLD = 75;
const MIN_RECORDS_FOR_LOW_ATTENDANCE = 10;

function localDayKey(date: Date, timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

function weekdayInTimeZone(date: Date, timeZone: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(date);
}

/** @db.Date columns are stored as UTC midnight. */
function dbDate(dayKey: string, offsetDays = 0) {
  const date = new Date(`${dayKey}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date;
}

function displayDate(date: Date) {
  return date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
}

async function isActive(tenantId: string, eventKey: string) {
  const count = await prisma.notificationTrigger.count({
    where: { tenantId, isActive: true, OR: [{ key: eventKey }, { eventKey }] },
  });
  return count > 0;
}

async function activeStudentIdsBySection(tenantId: string, classSectionIds: string[]) {
  const enrollments = await prisma.studentEnrollment.findMany({
    where: { tenantId, classSectionId: { in: classSectionIds }, status: EnrollmentStatus.ACTIVE },
    select: { id: true, studentId: true, classSectionId: true },
  });
  const map = new Map<string, Array<{ enrollmentId: string; studentId: string }>>();
  for (const row of enrollments) {
    const list = map.get(row.classSectionId) ?? [];
    list.push({ enrollmentId: row.id, studentId: row.studentId });
    map.set(row.classSectionId, list);
  }
  return map;
}

async function scanHomeworkDue(tenantId: string, today: string) {
  if (!(await isActive(tenantId, "homework_due"))) return;
  const settings = await prisma.tenantHomeworkSetting.findUnique({ where: { tenantId } });
  if (settings && (!settings.moduleEnabled || settings.autoReminderMode === "NONE")) return;

  const value = Math.max(0, settings?.reminderBeforeValue ?? 1);
  const unit = settings?.reminderBeforeUnit ?? "DAY_BEFORE";
  const daysAhead = unit === "HOURS" ? Math.floor(value / 24) : unit === "DAY_BEFORE" ? 1 : value;
  const dueDate = dbDate(today, daysAhead);

  const channelFilter: Partial<Record<TriggerChannel, boolean>> = {};
  if (settings?.autoReminderMode === "EMAIL") Object.assign(channelFilter, { sms: false, whatsapp: false });
  if (settings?.autoReminderMode === "SMS") Object.assign(channelFilter, { email: false });

  const homework = await prisma.homework.findMany({
    where: { tenantId, status: HomeworkStatus.PUBLISHED, submissionDate: dueDate, dueReminderSentAt: null },
    select: {
      id: true,
      title: true,
      classSectionId: true,
      submissionDate: true,
      classSubject: { select: { subject: { select: { name: true } } } },
      submissions: { select: { studentEnrollmentId: true } },
    },
  });
  if (!homework.length) return;
  const sections = await activeStudentIdsBySection(tenantId, [...new Set(homework.map((h) => h.classSectionId))]);

  for (const item of homework) {
    const submitted = new Set(item.submissions.map((s) => s.studentEnrollmentId));
    const pending = (sections.get(item.classSectionId) ?? []).filter((row) => !submitted.has(row.enrollmentId));
    if (pending.length) {
      await fireTrigger(tenantId, "homework_due", {
        audience: { studentIds: pending.map((row) => row.studentId) },
        vars: {
          homework_title: item.title,
          subject: item.classSubject.subject.name,
          due_date: displayDate(item.submissionDate),
        },
        channelFilter,
        detail: `Homework due: ${item.title}`,
        skipQuietHours: true,
      });
    }
    await prisma.homework.update({ where: { id: item.id }, data: { dueReminderSentAt: new Date() } });
  }
}

async function scanExamTomorrow(tenantId: string, today: string) {
  if (!(await isActive(tenantId, "exam_tomorrow"))) return;
  const schedules = await prisma.examSchedule.findMany({
    where: { tenantId, examDate: dbDate(today, 1) },
    orderBy: { startTime: "asc" },
    select: {
      classSectionId: true,
      startTime: true,
      examDate: true,
      exam: { select: { name: true } },
      classSubject: { select: { subject: { select: { name: true } } } },
    },
  });
  if (!schedules.length) return;
  const bySection = new Map<string, typeof schedules>();
  for (const row of schedules) {
    bySection.set(row.classSectionId, [...(bySection.get(row.classSectionId) ?? []), row]);
  }
  const sections = await activeStudentIdsBySection(tenantId, [...bySection.keys()]);
  for (const [classSectionId, rows] of bySection) {
    const students = sections.get(classSectionId) ?? [];
    if (!students.length) continue;
    const first = rows[0]!;
    await fireTrigger(tenantId, "exam_tomorrow", {
      audience: { studentIds: students.map((s) => s.studentId) },
      vars: {
        exam_name: first.exam.name,
        subject: rows.map((r) => r.classSubject.subject.name).join(", "),
        exam_date: displayDate(first.examDate),
        exam_time: first.startTime,
      },
      detail: `Exam tomorrow: ${first.exam.name}`,
      skipQuietHours: true,
    });
  }
}

async function scanLibrary(tenantId: string, today: string) {
  const settings = await prisma.tenantLibrarySetting.findUnique({
    where: { tenantId },
    select: { notifyOnOverdue: true, dueDateReminders: true },
  });
  const notifyOverdue = (settings?.notifyOnOverdue ?? true) && (await isActive(tenantId, "library_overdue"));
  const remindDue = (settings?.dueDateReminders ?? true) && (await isActive(tenantId, "library_due_soon"));
  if (!notifyOverdue && !remindDue) return;

  const start = dbDate(today);
  const loans = await prisma.libraryLoan.findMany({
    where: { tenantId, returnedAt: null, dueAt: { lt: dbDate(today, 2) } },
    select: { id: true, studentId: true, dueAt: true, book: { select: { title: true } } },
  });
  const overdueVars: Record<string, TriggerVars> = {};
  const dueSoonVars: Record<string, TriggerVars> = {};
  for (const loan of loans) {
    const days = Math.floor((start.getTime() - Date.UTC(loan.dueAt.getUTCFullYear(), loan.dueAt.getUTCMonth(), loan.dueAt.getUTCDate())) / 86_400_000);
    const vars = { book_title: loan.book.title, due_date: displayDate(loan.dueAt), days_overdue: Math.max(days, 0) };
    // First day overdue, then weekly, so families aren't messaged every day.
    if (notifyOverdue && days >= 1 && (days === 1 || days % 7 === 0)) overdueVars[loan.studentId] = vars;
    if (remindDue && days === -1) dueSoonVars[loan.studentId] = vars;
  }
  if (Object.keys(overdueVars).length) {
    await fireTrigger(tenantId, "library_overdue", {
      audience: { studentIds: Object.keys(overdueVars) },
      studentVars: overdueVars,
      detail: "Library overdue",
      skipQuietHours: true,
    });
  }
  if (Object.keys(dueSoonVars).length) {
    await fireTrigger(tenantId, "library_due_soon", {
      audience: { studentIds: Object.keys(dueSoonVars) },
      studentVars: dueSoonVars,
      detail: "Library due tomorrow",
      skipQuietHours: true,
    });
  }
}

const PRESENT_STATUSES: AttendanceStatus[] = [AttendanceStatus.PRESENT, AttendanceStatus.LATE, AttendanceStatus.HALF_DAY];

async function attendanceTotals(tenantId: string, where: Prisma.AttendanceRecordWhereInput) {
  const rows = await prisma.attendanceRecord.groupBy({
    by: ["studentEnrollmentId", "status"],
    where: { tenantId, periodKey: "DAY", status: { not: AttendanceStatus.HOLIDAY }, ...where },
    _count: { _all: true },
  });
  const totals = new Map<string, { present: number; total: number }>();
  for (const row of rows) {
    const entry = totals.get(row.studentEnrollmentId) ?? { present: 0, total: 0 };
    entry.total += row._count._all;
    if (PRESENT_STATUSES.includes(row.status)) entry.present += row._count._all;
    totals.set(row.studentEnrollmentId, entry);
  }
  const enrollments = await prisma.studentEnrollment.findMany({
    where: { tenantId, id: { in: [...totals.keys()] }, status: EnrollmentStatus.ACTIVE },
    select: { id: true, studentId: true },
  });
  return enrollments.map((e) => ({ studentId: e.studentId, ...totals.get(e.id)! }));
}

async function scanWeeklyAttendance(tenantId: string, today: string) {
  const weekly = await isActive(tenantId, "attendance_weekly");
  const low = await isActive(tenantId, "low_attendance");
  if (!weekly && !low) return;

  if (weekly) {
    const rows = await attendanceTotals(tenantId, {
      attendanceDate: { gte: dbDate(today, -7), lt: dbDate(today) },
    });
    const studentVars: Record<string, TriggerVars> = {};
    for (const row of rows) {
      if (!row.total) continue;
      studentVars[row.studentId] = {
        present_days: row.present,
        total_days: row.total,
        percentage: `${Math.round((row.present / row.total) * 100)}%`,
      };
    }
    if (Object.keys(studentVars).length) {
      await fireTrigger(tenantId, "attendance_weekly", {
        audience: { studentIds: Object.keys(studentVars) },
        studentVars,
        detail: "Weekly attendance summary",
        skipQuietHours: true,
      });
    }
  }

  if (low) {
    const session = await prisma.academicSession.findFirst({ where: { tenantId, isCurrent: true }, select: { id: true } });
    if (!session) return;
    const rows = await attendanceTotals(tenantId, { academicSessionId: session.id });
    const studentVars: Record<string, TriggerVars> = {};
    for (const row of rows) {
      if (row.total < MIN_RECORDS_FOR_LOW_ATTENDANCE) continue;
      const percent = (row.present / row.total) * 100;
      if (percent >= LOW_ATTENDANCE_THRESHOLD) continue;
      studentVars[row.studentId] = {
        percentage: `${Math.round(percent)}%`,
        threshold: `${LOW_ATTENDANCE_THRESHOLD}%`,
        present_days: row.present,
        total_days: row.total,
      };
    }
    if (Object.keys(studentVars).length) {
      await fireTrigger(tenantId, "low_attendance", {
        audience: { studentIds: Object.keys(studentVars) },
        studentVars,
        detail: "Low attendance warning",
        skipQuietHours: true,
      });
    }
  }
}

async function runDailyScans(tenantId: string, today: string, isMonday: boolean) {
  const steps: Array<[string, () => Promise<void>]> = [
    ["homework_due", () => scanHomeworkDue(tenantId, today)],
    ["exam_tomorrow", () => scanExamTomorrow(tenantId, today)],
    ["library", () => scanLibrary(tenantId, today)],
  ];
  if (isMonday) steps.push(["attendance", () => scanWeeklyAttendance(tenantId, today)]);
  for (const [name, step] of steps) {
    try {
      await step();
    } catch (error) {
      console.error(`[trigger-scheduler] ${name} failed for ${tenantId}: ${error instanceof Error ? error.message : error}`);
    }
  }
}

let running = false;

/** Minute tick: deferred deliveries + once-a-day scheduled triggers per tenant (07:00 local). */
export async function processScheduledTriggers() {
  if (running) return;
  running = true;
  try {
    await processTriggerJobs();

    const tenants = await prisma.tenant.findMany({
      where: { status: TenantStatus.ACTIVE },
      select: { id: true, setting: { select: { timezone: true } } },
    });
    const now = new Date();
    for (const tenant of tenants) {
      const timeZone = tenant.setting?.timezone || "Asia/Kolkata";
      if (hourInTimeZone(now, timeZone) < DAILY_SCAN_HOUR) continue;
      const today = localDayKey(now, timeZone);
      const marker = await prisma.notificationTriggerJob.findFirst({
        where: { tenantId: tenant.id, eventKey: DAILY_SCAN_MARKER, payload: { path: ["day"], equals: today } },
        select: { id: true },
      });
      if (marker) continue;
      await prisma.notificationTriggerJob.create({
        data: { tenantId: tenant.id, eventKey: DAILY_SCAN_MARKER, payload: { day: today }, runAt: now, status: "DONE", finishedAt: now },
      });
      await runDailyScans(tenant.id, today, weekdayInTimeZone(now, timeZone) === "Mon");
    }
  } finally {
    running = false;
  }
}
