import { EnrollmentStatus } from "@prisma/client";
import { AppError, asyncHandler } from "../../lib/errors.js";
import { isManualEnableModuleKey } from "../../lib/module-keys.js";
import { prisma } from "../../lib/prisma.js";
import type { StudentPortalPermissionKey } from "../erp/student-access-settings.service.js";

export const PORTAL_FEATURES = [
  "profile",
  "profileEdit",
  "attendance",
  "leave",
  "timetable",
  "exams",
  "fees",
  "onlinePayments",
  "homework",
  "documents",
  "ncert",
  "notices",
  "liveClasses",
  "onlineExams",
  "academicCalendar",
  "library",
  "support",
  "testSeries",
  "transport",
  "hostel",
  "teachers",
] as const;

export type PortalFeature = (typeof PORTAL_FEATURES)[number];

/**
 * Module switches (Modules settings → Student / Parent columns) apply to both portals.
 * Student Access feature permissions apply to student logins only.
 */
const FEATURE_RULES: Record<PortalFeature, { moduleKey?: string; permission?: StudentPortalPermissionKey }> = {
  profile: { permission: "VIEW_PROFILE" },
  profileEdit: { permission: "UPDATE_PROFILE" },
  attendance: { moduleKey: "attendance", permission: "VIEW_ATTENDANCE" },
  leave: { moduleKey: "attendance", permission: "APPLY_LEAVE" },
  timetable: { moduleKey: "timetable", permission: "VIEW_TIMETABLE" },
  exams: { moduleKey: "examinations", permission: "VIEW_EXAM_RESULTS" },
  fees: { moduleKey: "fees", permission: "VIEW_FEES" },
  onlinePayments: { moduleKey: "fees", permission: "ONLINE_PAYMENTS" },
  homework: { moduleKey: "homework", permission: "VIEW_HOMEWORK" },
  documents: { moduleKey: "documents" },
  ncert: { moduleKey: "ncertLibrary", permission: "DOWNLOAD_STUDY_MATERIAL" },
  notices: { moduleKey: "notices", permission: "VIEW_NOTICES" },
  liveClasses: { moduleKey: "liveClasses" },
  onlineExams: { moduleKey: "onlineExam" },
  academicCalendar: { moduleKey: "academicCalendar" },
  library: { moduleKey: "library", permission: "VIEW_LIBRARY" },
  support: { permission: "RAISE_SUPPORT_TICKET" },
  testSeries: { moduleKey: "testSeries" },
  transport: { moduleKey: "transport", permission: "BOOK_TRANSPORT" },
  hostel: { moduleKey: "hostel", permission: "VIEW_HOSTEL" },
  teachers: {},
};

export interface PortalAccess {
  role: "STUDENT" | "PARENT";
  features: Record<PortalFeature, boolean>;
  profileEdit: { allowed: boolean; from: string | null; to: string | null; reason: string | null };
}

const CACHE_TTL_MS = 30_000;
const cache = new Map<string, { at: number; value: PortalAccess }>();

export function forgetPortalAccessCache(tenantId?: string) {
  if (!tenantId) {
    cache.clear();
    return;
  }
  for (const key of cache.keys()) if (key.startsWith(`${tenantId}:`)) cache.delete(key);
}

function dateKey(value: Date) {
  return value.toISOString().slice(0, 10);
}

export async function getPortalAccess(
  tenantId: string,
  viewer: { userId: string; roles: string[] },
): Promise<PortalAccess> {
  const role = viewer.roles.includes("STUDENT") ? "STUDENT" : viewer.roles.includes("PARENT") ? "PARENT" : null;
  if (!role) throw new AppError(403, "Portal is available to students and parents", "PORTAL_FORBIDDEN");

  const key = `${tenantId}:${viewer.userId}:${role}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;

  const [moduleRows, studentSetting] = await Promise.all([
    prisma.tenantModuleSetting.findMany({
      where: { tenantId },
      select: { moduleKey: true, studentEnabled: true, parentEnabled: true },
    }),
    role === "STUDENT"
      ? prisma.tenantStudentAccessSetting.findUnique({ where: { tenantId } })
      : Promise.resolve(null),
  ]);
  const modules = new Map(moduleRows.map((row) => [row.moduleKey, row]));
  const moduleOn = (moduleKey: string) => {
    const row = modules.get(moduleKey);
    if (!row) return !isManualEnableModuleKey(moduleKey);
    return role === "STUDENT" ? row.studentEnabled : row.parentEnabled;
  };

  // Student permissions only bite once the school has saved Student Access settings,
  // and only for the selected classes (no classes selected = every class).
  let permissionsApply = false;
  if (studentSetting) {
    if (!studentSetting.selectedClassIds.length) {
      permissionsApply = true;
    } else {
      const enrollment = await prisma.studentEnrollment.findFirst({
        where: {
          tenantId,
          status: EnrollmentStatus.ACTIVE,
          student: { userId: viewer.userId },
        },
        orderBy: [{ academicSession: { isCurrent: "desc" } }, { enrolledAt: "desc" }],
        select: { classSection: { select: { classId: true } } },
      });
      permissionsApply = Boolean(
        enrollment && studentSetting.selectedClassIds.includes(enrollment.classSection.classId),
      );
    }
  }
  const enabled = new Set(studentSetting?.enabledPermissions ?? []);

  const features = {} as Record<PortalFeature, boolean>;
  for (const feature of PORTAL_FEATURES) {
    const rule = FEATURE_RULES[feature];
    let on = rule.moduleKey ? moduleOn(rule.moduleKey) : true;
    if (on && permissionsApply && rule.permission) on = enabled.has(rule.permission);
    features[feature] = on;
  }
  if (features.onlinePayments && !features.fees) features.onlinePayments = false;

  const profileEdit: PortalAccess["profileEdit"] = {
    allowed: features.profileEdit,
    from: null,
    to: null,
    reason: features.profileEdit ? null : "Profile editing is turned off by your school.",
  };
  if (role === "STUDENT" && studentSetting && features.profileEdit) {
    const from = studentSetting.profileEditFrom;
    const to = studentSetting.profileEditTo;
    profileEdit.from = from ? dateKey(from) : null;
    profileEdit.to = to ? dateKey(to) : null;
    const today = dateKey(new Date());
    if (!studentSetting.allowProfileEditing) {
      profileEdit.allowed = false;
      profileEdit.reason = "Profile editing is turned off by your school.";
    } else if ((profileEdit.from && today < profileEdit.from) || (profileEdit.to && today > profileEdit.to)) {
      profileEdit.allowed = false;
      profileEdit.reason = `Profile editing is open from ${profileEdit.from ?? "now"} to ${profileEdit.to ?? "later"}.`;
    }
  }
  features.profileEdit = profileEdit.allowed;

  const value: PortalAccess = { role, features, profileEdit };
  cache.set(key, { at: Date.now(), value });
  return value;
}

const FEATURE_LABELS: Partial<Record<PortalFeature, string>> = {
  profileEdit: "Profile editing",
  onlinePayments: "Online payments",
  liveClasses: "Live classes",
  onlineExams: "Online exams",
  academicCalendar: "Academic calendar",
  ncert: "Study material",
};

const CHILD = String.raw`^/children/[^/]+`;
const PATH_FEATURES: Array<[RegExp, PortalFeature[]]> = [
  [/^\/notices/, ["notices"]],
  [new RegExp(`${CHILD}/attendance`), ["attendance"]],
  [new RegExp(`${CHILD}/leaves`), ["leave"]],
  [new RegExp(`${CHILD}/fees/online`), ["fees", "onlinePayments"]],
  [/^\/fees\/online\/orders/, ["fees", "onlinePayments"]],
  [new RegExp(`${CHILD}/fees`), ["fees"]],
  [new RegExp(`${CHILD}/documents`), ["documents"]],
  [new RegExp(`${CHILD}/timetable`), ["timetable"]],
  [new RegExp(`${CHILD}/live-classes`), ["liveClasses"]],
  [new RegExp(`${CHILD}/ncert-content`), ["ncert"]],
  [new RegExp(`${CHILD}/academic-calendar`), ["academicCalendar"]],
  [new RegExp(`${CHILD}/homework`), ["homework"]],
  [/^\/homework\//, ["homework"]],
  [new RegExp(`${CHILD}/online-exams`), ["onlineExams"]],
  [new RegExp(`${CHILD}/teachers`), ["teachers"]],
  [new RegExp(`${CHILD}/profile`), ["profileEdit"]],
  [new RegExp(`${CHILD}/library`), ["library"]],
  [new RegExp(`${CHILD}/tickets`), ["support"]],
  [/^\/tickets/, ["support"]],
  [new RegExp(`${CHILD}/test-series`), ["testSeries"]],
];

function assertFeatures(access: PortalAccess, required: PortalFeature[]) {
  const blocked = required.find((feature) => !access.features[feature]);
  if (!blocked) return;
  if (blocked === "profileEdit" && access.profileEdit.reason) {
    throw new AppError(403, access.profileEdit.reason, "PROFILE_EDIT_CLOSED");
  }
  const label = FEATURE_LABELS[blocked] ?? blocked.charAt(0).toUpperCase() + blocked.slice(1);
  throw new AppError(403, `${label} is turned off for your portal by the school`, "PORTAL_FEATURE_DISABLED");
}

/** Router-level gate: maps each portal path to the section it belongs to. */
export const portalFeatureGate = asyncHandler(async (req, _res, next) => {
  const match = PATH_FEATURES.find(([pattern]) => pattern.test(req.path));
  if (!match) return next();
  const access = await getPortalAccess(req.auth!.tenantId!, {
    userId: req.auth!.userId,
    roles: req.auth!.roles,
  });
  assertFeatures(access, match[1]);
  next();
});