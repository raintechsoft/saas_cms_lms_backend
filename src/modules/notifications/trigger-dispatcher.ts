import {
  EnrollmentStatus,
  NoticeAudience,
  NotificationType,
  Prisma,
  StaffStatus,
  UserStatus,
  type NotificationTrigger,
  type NotificationTriggerLogStatus,
} from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { sendMail } from "../../lib/mail.js";
import { sendSms } from "../../lib/sms.js";
import { sendWhatsApp } from "../../lib/whatsapp.js";
import { sendPushToUser } from "./notifications.service.js";

export type TriggerChannel = "push" | "email" | "sms" | "whatsapp";
export type TriggerVars = Record<string, string | number | null | undefined>;

export type TriggerAudience = {
  /** Students the event is about; reaches the student and/or their parents per trigger settings. */
  studentIds?: string[];
  /** Staff users the event is about (leave, payroll). */
  staffUserIds?: string[];
  /** Every active student of the school (holiday, announcement). */
  allStudents?: boolean;
  /** Every active staff member. */
  allStaff?: boolean;
  /** Raw contacts for people without a student/staff record (online admission applicants). */
  contacts?: Array<{ name?: string; email?: string | null; phone?: string | null; vars?: TriggerVars }>;
};

export type FireTriggerInput = {
  audience: TriggerAudience;
  /** Shared variables for every recipient. */
  vars?: TriggerVars;
  /** Extra variables per student id (amount, status, marks…). */
  studentVars?: Record<string, TriggerVars>;
  /** Extra variables per staff user id. */
  staffVars?: Record<string, TriggerVars>;
  /** User recorded as the author of in-app notifications. */
  actorUserId?: string | null;
  /** Restrict channels further (e.g. homework reminder mode = EMAIL only). */
  channelFilter?: Partial<Record<TriggerChannel, boolean>>;
  /** Short description stored with the delivery log. */
  detail?: string;
  /** Internal: already deferred once for quiet hours. */
  skipQuietHours?: boolean;
};

const MAX_SMS_PER_EVENT = 2000;
const QUIET_START_HOUR = 21;
const QUIET_END_HOUR = 7;

const MODULE_NOTIFICATION_TYPE: Record<string, NotificationType> = {
  FEES: NotificationType.FEE_RECEIPT,
  ACADEMICS: NotificationType.HOMEWORK,
  EXAMINATIONS: NotificationType.EXAM,
};

const VARIABLE_ALIASES: Record<string, string> = {
  adm_no: "admission_no",
  admission_number: "admission_no",
  student: "student_name",
  parent: "parent_name",
  school: "school_name",
  staff: "staff_name",
  class_name: "class",
  section_name: "section",
};

function normalizeVarKey(raw: string) {
  const key = raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  return VARIABLE_ALIASES[key] ?? key;
}

/** Fills `{{student_name}}` and `{{Student Name}}` style placeholders; unknown ones become blank. */
export function renderTemplate(template: string, vars: TriggerVars) {
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(vars)) {
    if (value === null || value === undefined) continue;
    normalized[normalizeVarKey(key)] = String(value);
  }
  return template
    .replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_match, key: string) => normalized[normalizeVarKey(key)] ?? "")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

function fullName(first?: string | null, last?: string | null) {
  return [first, last].filter(Boolean).join(" ").trim();
}

function cleanPhone(value: string | null | undefined) {
  const phone = value?.replace(/[^\d+]/g, "") ?? "";
  return phone.replace(/\D/g, "").length >= 10 ? phone : null;
}

function cleanEmail(value: string | null | undefined) {
  const email = value?.trim().toLowerCase() ?? "";
  return email.includes("@") ? email : null;
}

function formatDate(date: Date, timeZone: string) {
  return date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone });
}

function formatTime(date: Date, timeZone: string) {
  return date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true, timeZone });
}

export function hourInTimeZone(date: Date, timeZone: string) {
  const hour = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone }).format(date);
  return Number(hour);
}

/** Next 07:00 in the tenant's time zone. */
function nextQuietHoursEnd(now: Date, timeZone: string) {
  for (let i = 1; i <= 24 * 60; i += 15) {
    const candidate = new Date(now.getTime() + i * 60_000);
    if (hourInTimeZone(candidate, timeZone) === QUIET_END_HOUR) {
      candidate.setSeconds(0, 0);
      return candidate;
    }
  }
  return new Date(now.getTime() + 8 * 3600_000);
}

type Recipient = {
  kind: "student" | "parent" | "staff" | "contact";
  name: string;
  userIds: string[];
  emails: string[];
  phones: string[];
  vars: TriggerVars;
};

type TenantContext = { name: string; timeZone: string; actorUserId: string | null };

async function loadTenantContext(tenantId: string, actorUserId?: string | null): Promise<TenantContext> {
  const [tenant, setting] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }),
    prisma.tenantSetting.findUnique({ where: { tenantId }, select: { timezone: true } }),
  ]);
  let actor = actorUserId ?? null;
  if (!actor) {
    const admin = await prisma.user.findFirst({
      where: {
        tenantId,
        status: UserStatus.ACTIVE,
        roles: { some: { role: { code: "INSTITUTION_ADMIN" } } },
      },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    actor = admin?.id ?? null;
  }
  return { name: tenant?.name ?? "School", timeZone: setting?.timezone || "Asia/Kolkata", actorUserId: actor };
}

const studentSelect = {
  id: true,
  firstName: true,
  lastName: true,
  admissionNumber: true,
  mobile: true,
  email: true,
  fatherName: true,
  fatherPhone: true,
  fatherEmail: true,
  motherName: true,
  motherPhone: true,
  motherEmail: true,
  guardianName: true,
  guardianPhone: true,
  guardianEmail: true,
  user: { select: { id: true, status: true, email: true } },
  guardians: {
    select: { userId: true, isPrimary: true, user: { select: { status: true, email: true, firstName: true, lastName: true } } },
  },
  enrollments: {
    where: { status: EnrollmentStatus.ACTIVE },
    take: 1,
    select: {
      rollNumber: true,
      classSection: {
        select: {
          id: true,
          classTeacherId: true,
          academicClass: { select: { name: true } },
          section: { select: { name: true } },
        },
      },
    },
  },
} satisfies Prisma.StudentSelect;

type StudentRow = Prisma.StudentGetPayload<{ select: typeof studentSelect }>;

function studentBaseVars(student: StudentRow): TriggerVars {
  const enrollment = student.enrollments[0];
  const className = enrollment?.classSection.academicClass.name ?? "";
  const sectionName = enrollment?.classSection.section.name ?? "";
  return {
    student_name: fullName(student.firstName, student.lastName),
    first_name: student.firstName,
    admission_no: student.admissionNumber,
    class: className,
    section: sectionName,
    class_section: [className, sectionName].filter(Boolean).join(" - "),
    roll_no: enrollment?.rollNumber ?? "",
    parent_name: student.guardianName || student.fatherName || student.motherName || "Parent",
  };
}

async function resolveRecipients(
  tenantId: string,
  trigger: NotificationTrigger,
  input: FireTriggerInput,
): Promise<Recipient[]> {
  const recipients: Recipient[] = [];
  const { audience } = input;

  const wantsStudentSide = trigger.recipientStudent || trigger.recipientParent;
  if (wantsStudentSide && (audience.studentIds?.length || audience.allStudents)) {
    const students = await prisma.student.findMany({
      where: {
        tenantId,
        ...(audience.allStudents
          ? { enrollments: { some: { status: EnrollmentStatus.ACTIVE } } }
          : { id: { in: [...new Set(audience.studentIds)] } }),
      },
      select: studentSelect,
    });

    for (const student of students) {
      const base = { ...studentBaseVars(student), ...(input.studentVars?.[student.id] ?? {}) };
      if (trigger.recipientStudent) {
        const userActive = student.user?.status === UserStatus.ACTIVE;
        recipients.push({
          kind: "student",
          name: String(base.student_name),
          userIds: userActive && student.user ? [student.user.id] : [],
          emails: [cleanEmail(student.email) ?? cleanEmail(student.user?.email)].filter((e): e is string => Boolean(e)),
          phones: [cleanPhone(student.mobile)].filter((p): p is string => Boolean(p)),
          vars: { ...base, name: base.student_name },
        });
      }
      if (trigger.recipientParent) {
        const activeGuardians = student.guardians.filter((g) => g.user.status === UserStatus.ACTIVE);
        const emails = new Set<string>();
        for (const value of [student.guardianEmail, student.fatherEmail, student.motherEmail, ...activeGuardians.map((g) => g.user.email)]) {
          const email = cleanEmail(value);
          if (email) emails.add(email);
        }
        // Texts go to one primary number per family to keep SMS cost predictable.
        const primaryPhone =
          cleanPhone(student.guardianPhone) ?? cleanPhone(student.fatherPhone) ?? cleanPhone(student.motherPhone);
        recipients.push({
          kind: "parent",
          name: String(base.parent_name),
          userIds: activeGuardians.map((g) => g.userId),
          emails: [...emails],
          phones: primaryPhone ? [primaryPhone] : [],
          vars: { ...base, name: base.parent_name },
        });
      }
    }

    if (trigger.recipientStaff && !audience.allStudents) {
      const teacherIds = [
        ...new Set(students.map((s) => s.enrollments[0]?.classSection.classTeacherId).filter((id): id is string => Boolean(id))),
      ];
      if (teacherIds.length) {
        const firstStudent = students[0];
        const sharedVars = firstStudent ? { ...studentBaseVars(firstStudent), ...(input.studentVars?.[firstStudent.id] ?? {}) } : {};
        recipients.push(...(await staffRecipients(tenantId, teacherIds, input, students.length === 1 ? sharedVars : {})));
      }
    }
  }

  if (trigger.recipientStaff && (audience.staffUserIds?.length || audience.allStaff)) {
    let userIds = audience.staffUserIds ?? [];
    if (audience.allStaff) {
      const staff = await prisma.staffProfile.findMany({
        where: { tenantId, status: StaffStatus.ACTIVE },
        select: { userId: true },
      });
      userIds = staff.map((s) => s.userId);
    }
    recipients.push(...(await staffRecipients(tenantId, userIds, input, {})));
  }

  for (const contact of audience.contacts ?? []) {
    const email = cleanEmail(contact.email);
    const phone = cleanPhone(contact.phone);
    if (!email && !phone) continue;
    recipients.push({
      kind: "contact",
      name: contact.name ?? "",
      userIds: [],
      emails: email ? [email] : [],
      phones: phone ? [phone] : [],
      vars: { name: contact.name ?? "", ...(contact.vars ?? {}) },
    });
  }

  return recipients;
}

async function staffRecipients(
  tenantId: string,
  userIds: string[],
  input: FireTriggerInput,
  extraVars: TriggerVars,
): Promise<Recipient[]> {
  if (!userIds.length) return [];
  const users = await prisma.user.findMany({
    where: { tenantId, id: { in: [...new Set(userIds)] }, status: UserStatus.ACTIVE },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      staffProfile: { select: { phone: true, employeeNumber: true } },
    },
  });
  return users.map((user) => {
    const name = fullName(user.firstName, user.lastName);
    const phone = cleanPhone(user.staffProfile?.phone) ?? cleanPhone(user.phone);
    const email = cleanEmail(user.email);
    return {
      kind: "staff" as const,
      name,
      userIds: [user.id],
      emails: email ? [email] : [],
      phones: phone ? [phone] : [],
      vars: {
        ...extraVars,
        name,
        staff_name: name,
        employee_no: user.staffProfile?.employeeNumber ?? "",
        ...(input.staffVars?.[user.id] ?? {}),
      },
    };
  });
}

type ChannelTally = { sent: number; failed: number; skipped: number; errors: Set<string> };

function newTally(): ChannelTally {
  return { sent: 0, failed: 0, skipped: 0, errors: new Set() };
}

async function writeLog(
  tenantId: string,
  triggerId: string,
  channel: TriggerChannel,
  tally: ChannelTally,
  detail?: string,
) {
  if (!tally.sent && !tally.failed && !tally.skipped) return;
  let status: NotificationTriggerLogStatus = "SENT";
  if (!tally.sent && tally.failed) status = "FAILED";
  else if (!tally.sent && !tally.failed) status = "SKIPPED";
  const errorMessage = [...tally.errors].join("; ").slice(0, 500) || null;
  await prisma.notificationTriggerLog
    .create({
      data: {
        tenantId,
        triggerId,
        channel,
        recipientCount: tally.sent,
        status,
        errorMessage,
        detail: [detail, tally.failed ? `${tally.failed} failed` : null, tally.skipped ? `${tally.skipped} skipped` : null]
          .filter(Boolean)
          .join(" · ")
          .slice(0, 500) || null,
      },
    })
    .catch((error) => console.error(`[triggers] log write failed: ${error instanceof Error ? error.message : error}`));
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

async function deliver(
  tenantId: string,
  trigger: NotificationTrigger,
  recipients: Recipient[],
  input: FireTriggerInput,
  ctx: TenantContext,
) {
  const allowed = (channel: TriggerChannel, enabled: boolean) => enabled && input.channelFilter?.[channel] !== false;
  const channels = {
    push: allowed("push", trigger.channelPush),
    email: allowed("email", trigger.channelEmail),
    sms: allowed("sms", trigger.channelSms),
    whatsapp: allowed("whatsapp", trigger.channelWhatsapp),
  };
  const tallies = { push: newTally(), email: newTally(), sms: newTally(), whatsapp: newTally() };
  const now = new Date();
  const shared: TriggerVars = {
    school_name: ctx.name,
    date: formatDate(now, ctx.timeZone),
    time: formatTime(now, ctx.timeZone),
    ...(input.vars ?? {}),
  };
  const subjectTemplate = trigger.messageSubject || trigger.name;
  const bodyTemplate = trigger.messageBody || `${trigger.description ?? trigger.name}\n\n— {{school_name}}`;
  const notificationType = MODULE_NOTIFICATION_TYPE[trigger.module] ?? NotificationType.ANNOUNCEMENT;

  const seenUsers = new Set<string>();
  const seenEmails = new Set<string>();
  const seenPhones = new Set<string>();
  let textBudget = MAX_SMS_PER_EVENT;

  for (const recipient of recipients) {
    const vars = { ...shared, ...recipient.vars };
    const subject = renderTemplate(subjectTemplate, vars) || trigger.name;
    const body = renderTemplate(bodyTemplate, vars);

    if (channels.push) {
      for (const userId of recipient.userIds) {
        if (seenUsers.has(userId)) continue;
        seenUsers.add(userId);
        try {
          if (ctx.actorUserId) {
            await prisma.notification.create({
              data: {
                tenantId,
                createdById: ctx.actorUserId,
                title: subject,
                body,
                type: notificationType,
                audience:
                  recipient.kind === "parent"
                    ? NoticeAudience.PARENTS
                    : recipient.kind === "student"
                      ? NoticeAudience.STUDENTS
                      : NoticeAudience.ALL,
                targetUserId: userId,
              },
            });
          }
          await sendPushToUser(tenantId, userId, { title: subject, body, type: trigger.key });
          tallies.push.sent += 1;
        } catch (error) {
          tallies.push.failed += 1;
          tallies.push.errors.add(errorText(error));
        }
      }
    }

    if (channels.email) {
      for (const to of recipient.emails) {
        if (seenEmails.has(to)) continue;
        seenEmails.add(to);
        try {
          const result = await sendMail({ to, subject, text: body, tenantId, category: `TRIGGER:${trigger.key}` });
          if (result.delivered) tallies.email.sent += 1;
          else tallies.email.skipped += 1;
        } catch (error) {
          tallies.email.failed += 1;
          tallies.email.errors.add(errorText(error));
        }
      }
    }

    for (const channel of ["sms", "whatsapp"] as const) {
      if (!channels[channel]) continue;
      for (const to of recipient.phones) {
        const dedupeKey = `${channel}:${to.replace(/\D/g, "").slice(-10)}`;
        if (seenPhones.has(dedupeKey)) continue;
        seenPhones.add(dedupeKey);
        if (textBudget <= 0) {
          tallies[channel].skipped += 1;
          tallies[channel].errors.add(`Limit of ${MAX_SMS_PER_EVENT} messages per event reached`);
          continue;
        }
        textBudget -= 1;
        try {
          const result =
            channel === "sms"
              ? await sendSms({ tenantId, to, body: body.slice(0, 480), category: `TRIGGER:${trigger.key}` })
              : await sendWhatsApp({ tenantId, to, body, category: `TRIGGER:${trigger.key}` });
          if (result.delivered) tallies[channel].sent += 1;
          else {
            tallies[channel].skipped += 1;
            tallies[channel].errors.add(`${channel === "sms" ? "SMS" : "WhatsApp"} gateway not configured`);
          }
        } catch (error) {
          tallies[channel].failed += 1;
          tallies[channel].errors.add(errorText(error));
        }
      }
    }
  }

  for (const channel of Object.keys(tallies) as TriggerChannel[]) {
    await writeLog(tenantId, trigger.id, channel, tallies[channel], input.detail);
  }
  const totalSent = Object.values(tallies).reduce((sum, t) => sum + t.sent, 0);
  if (totalSent) {
    await prisma.notificationTrigger
      .update({ where: { id: trigger.id }, data: { weekSentCount: { increment: totalSent } } })
      .catch(() => undefined);
  }
  return {
    recipients: recipients.length,
    push: tallies.push.sent,
    email: tallies.email.sent,
    sms: tallies.sms.sent,
    whatsapp: tallies.whatsapp.sent,
    failed: Object.values(tallies).reduce((sum, t) => sum + t.failed, 0),
    skipped: Object.values(tallies).reduce((sum, t) => sum + t.skipped, 0),
    errors: [...new Set(Object.values(tallies).flatMap((t) => [...t.errors]))],
  };
}

export type TriggerDeliveryResult = Awaited<ReturnType<typeof deliver>>;

/**
 * For modules with their own sending loop (fee reminders): the active trigger's wording,
 * plus a logger so deliveries still show in trigger analytics.
 */
export async function loadTriggerTemplate(tenantId: string, eventKey: string) {
  const { ensureNotificationTriggerDefaults } = await import("../erp/notification-triggers.service.js");
  await ensureNotificationTriggerDefaults(tenantId);
  const trigger = await prisma.notificationTrigger.findFirst({
    where: { tenantId, isActive: true, OR: [{ key: eventKey }, { eventKey }] },
    orderBy: { sortOrder: "asc" },
  });
  if (!trigger) return null;
  return {
    triggerId: trigger.id,
    render(vars: TriggerVars) {
      return {
        subject: renderTemplate(trigger.messageSubject || trigger.name, vars) || trigger.name,
        body: renderTemplate(trigger.messageBody || trigger.description || trigger.name, vars),
      };
    },
    async log(channel: TriggerChannel, sent: number, failed: number, detail?: string) {
      await writeLog(tenantId, trigger.id, channel, { sent, failed, skipped: 0, errors: new Set() }, detail);
    },
  };
}

async function findTrigger(tenantId: string, keyOrEvent: string) {
  const { ensureNotificationTriggerDefaults } = await import("../erp/notification-triggers.service.js");
  await ensureNotificationTriggerDefaults(tenantId);
  return prisma.notificationTrigger.findMany({
    where: { tenantId, isActive: true, OR: [{ key: keyOrEvent }, { eventKey: keyOrEvent }] },
  });
}

/**
 * Sends every active trigger bound to an event (or trigger key).
 * Never throws: business actions must not fail because a message could not be sent.
 */
export async function fireTrigger(tenantId: string, eventKey: string, input: FireTriggerInput) {
  try {
    const triggers = await findTrigger(tenantId, eventKey);
    if (!triggers.length) return null;
    const ctx = await loadTenantContext(tenantId, input.actorUserId);
    const results: TriggerDeliveryResult[] = [];
    for (const trigger of triggers) {
      if (
        trigger.sendTiming === "QUIET_HOURS" &&
        !input.skipQuietHours &&
        (() => {
          const hour = hourInTimeZone(new Date(), ctx.timeZone);
          return hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR;
        })()
      ) {
        await prisma.notificationTriggerJob.create({
          data: {
            tenantId,
            eventKey: trigger.key,
            payload: { ...input, skipQuietHours: true } as unknown as Prisma.InputJsonValue,
            runAt: nextQuietHoursEnd(new Date(), ctx.timeZone),
          },
        });
        continue;
      }
      const recipients = await resolveRecipients(tenantId, trigger, input);
      results.push(await deliver(tenantId, trigger, recipients, input, ctx));
    }
    return results;
  } catch (error) {
    console.error(`[triggers] ${eventKey} failed: ${errorText(error)}`);
    return null;
  }
}

/** Fire-and-forget wrapper for request handlers. */
export function queueTrigger(tenantId: string, eventKey: string, input: FireTriggerInput) {
  setImmediate(() => {
    void fireTrigger(tenantId, eventKey, input);
  });
}

const SAMPLE_VARS: TriggerVars = {
  student_name: "Aarav Sharma",
  first_name: "Aarav",
  parent_name: "Rajesh Sharma",
  admission_no: "ADM-1001",
  class: "Class 5",
  section: "A",
  class_section: "Class 5 - A",
  roll_no: "12",
  amount: "₹5,000.00",
  balance: "₹2,000.00",
  due_date: "15 Oct 2026",
  receipt_no: "RCP-0001",
  exam_name: "Term 1 Examination",
  subject: "Mathematics",
  homework_title: "Fractions worksheet",
  status: "Approved",
  marks: "18 / 20",
  leave_type: "Casual Leave",
  from_date: "10 Oct 2026",
  to_date: "11 Oct 2026",
  month: "September 2026",
  net_pay: "₹42,000.00",
  holiday_name: "Diwali",
  percentage: "72%",
  reason: "Sample reason",
};

/** Sends one trigger to the requesting admin with sample values (all enabled channels). */
export async function sendTriggerTest(tenantId: string, triggerId: string, userId: string) {
  const trigger = await prisma.notificationTrigger.findFirst({ where: { tenantId, id: triggerId } });
  if (!trigger) return null;
  const user = await prisma.user.findFirst({
    where: { tenantId, id: userId },
    select: { id: true, firstName: true, lastName: true, email: true, phone: true, staffProfile: { select: { phone: true } } },
  });
  if (!user) return null;
  const ctx = await loadTenantContext(tenantId, userId);
  const name = fullName(user.firstName, user.lastName);
  const phone = cleanPhone(user.staffProfile?.phone) ?? cleanPhone(user.phone);
  const email = cleanEmail(user.email);
  const recipient: Recipient = {
    kind: "staff",
    name,
    userIds: [user.id],
    emails: email ? [email] : [],
    phones: phone ? [phone] : [],
    vars: { ...SAMPLE_VARS, name, staff_name: name },
  };
  const result = await deliver(tenantId, trigger, [recipient], { audience: {}, detail: `Test by ${name}` }, ctx);
  return { ...result, sentTo: { email, phone, name } };
}

/** Runs deferred (quiet hours) deliveries. Called by the minute scheduler. */
export async function processTriggerJobs() {
  const due = await prisma.notificationTriggerJob.findMany({
    where: { status: "PENDING", runAt: { lte: new Date() } },
    orderBy: { runAt: "asc" },
    take: 20,
  });
  for (const job of due) {
    const claimed = await prisma.notificationTriggerJob.updateMany({
      where: { id: job.id, status: "PENDING" },
      data: { status: "RUNNING", attempts: { increment: 1 } },
    });
    if (!claimed.count) continue;
    try {
      const payload = job.payload as unknown as FireTriggerInput;
      await fireTrigger(job.tenantId, job.eventKey, { ...payload, skipQuietHours: true });
      await prisma.notificationTriggerJob.update({
        where: { id: job.id },
        data: { status: "DONE", finishedAt: new Date() },
      });
    } catch (error) {
      await prisma.notificationTriggerJob.update({
        where: { id: job.id },
        data: { status: "FAILED", lastError: errorText(error), finishedAt: new Date() },
      });
    }
  }
}
