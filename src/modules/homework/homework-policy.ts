import {
  HomeworkDueDateBehavior,
  HomeworkLatePenaltyType,
  HomeworkSubmissionStartMode,
} from "@prisma/client";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";

/** Request bodies cap data-URL attachments at ~30M characters (≈22 MB of file). */
export const HOMEWORK_UPLOAD_HARD_CAP_MB = 20;
const DEFAULT_FILE_TYPES = ["PDF", "DOC", "DOCX", "JPG", "PNG"];
const DEFAULT_TIMEZONE = "Asia/Kolkata";

const FILE_TYPE_MIME: Record<string, string[]> = {
  PDF: ["application/pdf"],
  DOC: ["application/msword"],
  DOCX: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  XLS: ["application/vnd.ms-excel"],
  XLSX: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  PPT: ["application/vnd.ms-powerpoint"],
  PPTX: ["application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ODT: ["application/vnd.oasis.opendocument.text"],
  RTF: ["application/rtf", "text/rtf"],
  TXT: ["text/plain"],
  CSV: ["text/csv"],
  JPG: ["image/jpeg"],
  JPEG: ["image/jpeg"],
  PNG: ["image/png"],
  GIF: ["image/gif"],
  WEBP: ["image/webp"],
  HEIC: ["image/heic"],
  ZIP: ["application/zip", "application/x-zip-compressed"],
  MP3: ["audio/mpeg"],
  MP4: ["video/mp4"],
};

/** Roles that may always create homework, regardless of `allowTeachersAssign`. */
const NON_STAFF_ROLES = ["STUDENT", "PARENT"];
const ASSIGN_OVERRIDE_PERMISSIONS = ["settings.manage", "erp.manage"];

export interface HomeworkPolicy {
  allowTeachersAssign: boolean;
  allowAttachments: boolean;
  allowOnlineSubmission: boolean;
  allowLateSubmission: boolean;
  latePenaltyValue: number;
  latePenaltyType: HomeworkLatePenaltyType;
  allowPortalView: boolean;
  submissionStartsFrom: HomeworkSubmissionStartMode;
  dueDateBehavior: HomeworkDueDateBehavior;
  graceDays: number;
  /** Effective limit: the tenant setting capped by HOMEWORK_UPLOAD_HARD_CAP_MB. */
  maxFileSizeMb: number;
  allowedFileTypes: string[];
  timezone: string;
}

export async function getHomeworkPolicy(tenantId: string): Promise<HomeworkPolicy> {
  const [row, tenantSetting] = await Promise.all([
    prisma.tenantHomeworkSetting.findUnique({ where: { tenantId } }),
    prisma.tenantSetting.findUnique({ where: { tenantId }, select: { timezone: true } }),
  ]);
  const allowedFileTypes = row?.allowedFileTypes.length
    ? row.allowedFileTypes.map((type) => type.trim().toUpperCase().replace(/^\./, ""))
    : DEFAULT_FILE_TYPES;
  return {
    allowTeachersAssign: row?.allowTeachersAssign ?? true,
    allowAttachments: row?.allowAttachments ?? true,
    allowOnlineSubmission: row?.allowOnlineSubmission ?? true,
    allowLateSubmission: row?.allowLateSubmission ?? false,
    latePenaltyValue: Number(row?.latePenaltyValue ?? 10),
    latePenaltyType: row?.latePenaltyType ?? HomeworkLatePenaltyType.PERCENT_MARKS,
    allowPortalView: row?.allowPortalView ?? true,
    submissionStartsFrom:
      row?.submissionStartsFrom ?? HomeworkSubmissionStartMode.ASSIGNMENT_DATETIME,
    dueDateBehavior: row?.dueDateBehavior ?? HomeworkDueDateBehavior.BLOCK,
    graceDays: Math.max(0, row?.graceDays ?? 0),
    maxFileSizeMb: Math.min(Math.max(1, row?.maxFileSizeMb ?? 10), HOMEWORK_UPLOAD_HARD_CAP_MB),
    allowedFileTypes,
    timezone: tenantSetting?.timezone || DEFAULT_TIMEZONE,
  };
}

/** Policy fields the staff and portal UIs need to render hints and hide inputs. */
export function clientHomeworkPolicy(policy: HomeworkPolicy, now = new Date()) {
  return {
    allowTeachersAssign: policy.allowTeachersAssign,
    allowAttachments: policy.allowAttachments,
    allowOnlineSubmission: policy.allowOnlineSubmission,
    allowLateSubmission: policy.allowLateSubmission,
    latePenaltyValue: policy.latePenaltyValue,
    latePenaltyType: policy.latePenaltyType,
    allowPortalView: policy.allowPortalView,
    submissionStartsFrom: policy.submissionStartsFrom,
    dueDateBehavior: policy.dueDateBehavior,
    effectiveDueDateBehavior: effectiveDueBehavior(policy),
    graceDays: policy.graceDays,
    maxFileSizeMb: policy.maxFileSizeMb,
    allowedFileTypes: policy.allowedFileTypes,
    today: dateKeyInZone(now, policy.timezone),
  };
}

export type ClientHomeworkPolicy = ReturnType<typeof clientHomeworkPolicy>;

/** True when the user's only staff role is TEACHER (no admin/staff/custom role or settings permission). */
export function isTeacherOnly(roles: string[], permissions: string[] = []) {
  if (!roles.includes("TEACHER")) return false;
  if (permissions.some((permission) => ASSIGN_OVERRIDE_PERMISSIONS.includes(permission))) {
    return false;
  }
  return roles.every((role) => role === "TEACHER" || NON_STAFF_ROLES.includes(role));
}

export function canAssignHomework(
  policy: HomeworkPolicy,
  roles: string[],
  permissions: string[] = [],
) {
  return policy.allowTeachersAssign || !isTeacherOnly(roles, permissions);
}

export function assertHomeworkAttachment(
  policy: HomeworkPolicy,
  attachmentUrl: string | null | undefined,
  context: "homework" | "submission",
) {
  if (!attachmentUrl) return;
  if (!policy.allowAttachments) {
    throw new AppError(
      400,
      context === "homework"
        ? "Attachments are disabled for homework"
        : "Attachments are disabled for homework submissions",
      "HOMEWORK_ATTACHMENTS_DISABLED",
    );
  }
  // External links can't be inspected; only uploaded files (data URLs) are size/type checked.
  if (!attachmentUrl.startsWith("data:")) return;
  const match = /^data:([^;,]*)((?:;[^,]*)?),/.exec(attachmentUrl.slice(0, 1024));
  if (!match) throw new AppError(400, "Attachment file is malformed", "HOMEWORK_FILE_INVALID");
  const mime = match[1].trim().toLowerCase();
  const isBase64 = /;base64$/i.test(match[2]);
  const payloadLength = attachmentUrl.length - match[0].length;
  const padding = attachmentUrl.endsWith("==") ? 2 : attachmentUrl.endsWith("=") ? 1 : 0;
  const bytes = isBase64 ? Math.floor((payloadLength * 3) / 4) - padding : payloadLength;
  if (bytes > policy.maxFileSizeMb * 1024 * 1024) {
    throw new AppError(
      400,
      `File must be ${policy.maxFileSizeMb} MB or smaller`,
      "HOMEWORK_FILE_TOO_LARGE",
    );
  }
  if (!isAllowedMime(mime, policy.allowedFileTypes)) {
    throw new AppError(
      400,
      `File type is not allowed. Allowed types: ${policy.allowedFileTypes.join(", ")}`,
      "HOMEWORK_FILE_TYPE_NOT_ALLOWED",
    );
  }
}

function isAllowedMime(mime: string, allowedTypes: string[]) {
  if (!mime) return false;
  return allowedTypes.some((type) => {
    const known = FILE_TYPE_MIME[type];
    if (known) return known.includes(mime);
    return mime.split("/")[1] === type.toLowerCase();
  });
}

/** YYYY-MM-DD of `date` in the tenant timezone. */
export function dateKeyInZone(date: Date, timeZone: string) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/** `@db.Date` columns are stored at UTC midnight. */
function dateKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

function addDays(key: string, days: number) {
  const date = new Date(`${key}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return dateKey(date);
}

function diffDays(later: string, earlier: string) {
  return Math.round((Date.parse(later) - Date.parse(earlier)) / 86_400_000);
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

/** BLOCK + "Allow late submission" behaves as ALLOW_WITH_PENALTY. */
export function effectiveDueBehavior(policy: HomeworkPolicy) {
  return policy.dueDateBehavior === HomeworkDueDateBehavior.BLOCK && policy.allowLateSubmission
    ? HomeworkDueDateBehavior.ALLOW_WITH_PENALTY
    : policy.dueDateBehavior;
}

/**
 * Penalty in marks. PERCENT_MARKS needs the homework's maxMarks; without it no
 * penalty can be expressed in marks and null is returned.
 */
export function computeLatePenalty(policy: HomeworkPolicy, maxMarks: number | null) {
  const value = policy.latePenaltyValue;
  if (!(value > 0)) return null;
  if (policy.latePenaltyType === HomeworkLatePenaltyType.FIXED_MARKS) {
    return round2(maxMarks === null ? value : Math.min(value, maxMarks));
  }
  if (maxMarks === null) return null;
  return round2(Math.min(maxMarks, (maxMarks * value) / 100));
}

export function finalMarks(
  marks: number | { toString(): string } | null | undefined,
  latePenalty: number | { toString(): string } | null | undefined,
) {
  if (marks === null || marks === undefined) return null;
  return Math.max(0, round2(Number(marks) - Number(latePenalty ?? 0)));
}

export type SubmissionWindowState = "NOT_OPEN" | "OPEN" | "GRACE" | "LATE" | "CLOSED";

/**
 * Where "today" (tenant timezone) falls in a homework's submission window:
 * opensOn = homeworkDate (or the next day), dueOn = submissionDate,
 * graceUntil = dueOn + graceDays, then the due-date behaviour applies.
 */
export function describeSubmissionWindow(
  policy: HomeworkPolicy,
  homework: { homeworkDate: Date; submissionDate: Date; maxMarks?: unknown },
  now = new Date(),
) {
  const today = dateKeyInZone(now, policy.timezone);
  const assignedOn = dateKey(homework.homeworkDate);
  const opensOn =
    policy.submissionStartsFrom === HomeworkSubmissionStartMode.NEXT_DAY
      ? addDays(assignedOn, 1)
      : assignedOn;
  const dueOn = dateKey(homework.submissionDate);
  const graceUntil = policy.graceDays > 0 ? addDays(dueOn, policy.graceDays) : null;
  const behavior = effectiveDueBehavior(policy);
  const maxMarks =
    homework.maxMarks === null || homework.maxMarks === undefined
      ? null
      : Number(homework.maxMarks);
  const lastDay = graceUntil ?? dueOn;

  let state: SubmissionWindowState;
  if (today < opensOn) state = "NOT_OPEN";
  else if (today <= dueOn) state = "OPEN";
  else if (diffDays(today, dueOn) <= policy.graceDays) state = "GRACE";
  else if (behavior === HomeworkDueDateBehavior.BLOCK) state = "CLOSED";
  else state = "LATE";

  return {
    today,
    opensOn,
    dueOn,
    graceUntil,
    /** Last accepted day when late work is blocked; null when late work is accepted. */
    closesOn: behavior === HomeworkDueDateBehavior.BLOCK ? lastDay : null,
    state,
    acceptsSubmissions: state !== "NOT_OPEN" && state !== "CLOSED",
    isLate: state === "GRACE" || state === "LATE",
    latePenalty:
      state === "LATE" && behavior === HomeworkDueDateBehavior.ALLOW_WITH_PENALTY
        ? computeLatePenalty(policy, maxMarks)
        : null,
  };
}

export type SubmissionWindow = ReturnType<typeof describeSubmissionWindow>;

/** Throws when the window rejects a submission; otherwise returns late flags to persist. */
export function assertSubmissionWindow(
  policy: HomeworkPolicy,
  homework: { homeworkDate: Date; submissionDate: Date; maxMarks?: unknown },
  now = new Date(),
) {
  const window = describeSubmissionWindow(policy, homework, now);
  if (window.state === "NOT_OPEN") {
    throw new AppError(
      409,
      `Submissions for this homework open on ${window.opensOn}`,
      "HOMEWORK_SUBMISSION_NOT_OPEN",
    );
  }
  if (window.state === "CLOSED") {
    throw new AppError(
      409,
      `The submission deadline (${window.closesOn}) has passed; late submissions are not accepted`,
      "HOMEWORK_SUBMISSION_CLOSED",
    );
  }
  return window;
}
