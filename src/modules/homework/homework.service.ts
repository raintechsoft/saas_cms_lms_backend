import {
  EnrollmentStatus,
  HomeworkStatus,
  HomeworkSubmissionStatus,
  type Prisma,
} from "@prisma/client";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import { tenantScope } from "../../lib/tenant-scope.js";
import {
  assertHomeworkAttachment,
  assertSubmissionWindow,
  canAssignHomework,
  clientHomeworkPolicy,
  finalMarks,
  getHomeworkPolicy,
  type HomeworkPolicy,
} from "./homework-policy.js";
import { ensureDefaults as ensureHomeworkDefaults } from "./homework-settings.service.js";
import { fireTrigger, queueTrigger } from "../notifications/trigger-dispatcher.js";

const homeworkInclude = {
  academicSession: true,
  classSection: { include: { academicClass: true, section: true } },
  classSubject: { include: { subject: true } },
  teacher: { select: { id: true, firstName: true, lastName: true } },
  homeworkType: { select: { id: true, name: true } },
  _count: { select: { submissions: true } },
} satisfies Prisma.HomeworkInclude;

const workflowStatusSelect = {
  id: true,
  name: true,
  color: true,
  isFinal: true,
} satisfies Prisma.HomeworkWorkflowStatusSelect;

export function assertTeacherMayAssign(
  policy: HomeworkPolicy,
  roles: string[],
  permissions: string[],
) {
  if (!canAssignHomework(policy, roles, permissions)) {
    throw new AppError(
      403,
      "Homework assignment by teachers is disabled for your school. Contact your administrator.",
      "HOMEWORK_TEACHER_ASSIGN_DISABLED",
    );
  }
}

/** Throws unless the type belongs to the tenant and is active (an unchanged existing type is kept). */
async function validateHomeworkType(
  tenantId: string,
  homeworkTypeId: string | null | undefined,
  currentTypeId?: string | null,
) {
  if (!homeworkTypeId || homeworkTypeId === currentTypeId) return;
  const type = await prisma.homeworkType.findFirst({
    where: tenantScope(tenantId, { id: homeworkTypeId, isActive: true }),
    select: { id: true },
  });
  if (!type) {
    throw new AppError(400, "Homework type is invalid or inactive", "INVALID_HOMEWORK_TYPE");
  }
}

function assertSubmissionStart(
  policy: HomeworkPolicy,
  input: { homeworkDate: Date; submissionDate: Date },
) {
  if (
    policy.submissionStartsFrom === "NEXT_DAY" &&
    input.submissionDate.getTime() <= input.homeworkDate.getTime()
  ) {
    throw new AppError(
      400,
      "Submissions start the day after the homework date, so the submission date must be later than the homework date",
      "INVALID_DATE_RANGE",
    );
  }
}

async function requireHomework(tenantId: string, id: string) {
  const homework = await prisma.homework.findFirst({
    where: tenantScope(tenantId, { id }),
    include: homeworkInclude,
  });
  if (!homework) throw new AppError(404, "Homework not found", "HOMEWORK_NOT_FOUND");
  return homework;
}

async function validateHomeworkInput(
  tenantId: string,
  userId: string,
  input: {
    academicSessionId: string;
    classSectionId: string;
    classSubjectId: string;
    homeworkDate: Date;
    submissionDate: Date;
  },
) {
  if (input.submissionDate < input.homeworkDate) {
    throw new AppError(
      400,
      "Submission date must be on or after homework date",
      "INVALID_DATE_RANGE",
    );
  }
  const classSubject = await prisma.classSubject.findFirst({
    where: tenantScope(tenantId, {
      id: input.classSubjectId,
      classSectionId: input.classSectionId,
    }),
    include: { classSection: { include: { academicSession: true } } },
  });
  if (
    !classSubject ||
    classSubject.classSection.academicSessionId !== input.academicSessionId
  ) {
    throw new AppError(400, "Class subject is invalid", "INVALID_CLASS_SUBJECT");
  }
  const session = classSubject.classSection.academicSession;
  if (
    input.homeworkDate < session.startDate ||
    input.submissionDate > session.endDate
  ) {
    throw new AppError(
      400,
      "Homework dates must be within the academic session",
      "DATE_OUTSIDE_SESSION",
    );
  }
  const user = await prisma.user.findFirst({
    where: tenantScope(tenantId, { id: userId }),
    include: { roles: { include: { role: true } } },
  });
  const isAdmin = user?.roles.some(({ role }) =>
    ["INSTITUTION_ADMIN", "STAFF"].includes(role.code),
  );
  if (!isAdmin && classSubject.teacherId !== userId) {
    throw new AppError(
      403,
      "Teachers can create homework only for assigned subjects",
      "SUBJECT_NOT_ASSIGNED",
    );
  }
  return classSubject;
}

export async function getHomeworkSetup(
  tenantId: string,
  query: {
    sessionId?: string;
    classSectionId?: string;
    classSubjectId?: string;
    status?: HomeworkStatus;
    q?: string;
    from?: Date;
    to?: Date;
  },
  viewer?: { userId: string; roles: string[]; permissions?: string[] },
) {
  const [currentSession, policy] = await Promise.all([
    prisma.academicSession.findFirst({
      where: tenantScope(tenantId, { isCurrent: true }),
    }),
    getHomeworkPolicy(tenantId),
    ensureHomeworkDefaults(tenantId),
  ]);
  const portalViewer =
    viewer?.roles.some((role) => role === "STUDENT" || role === "PARENT") &&
    !viewer.roles.some((role) => !["STUDENT", "PARENT"].includes(role));
  const hiddenFromViewer = Boolean(portalViewer && !policy.allowPortalView);
  const sessionId = query.sessionId ?? currentSession?.id;
  const studentEnrollments = viewer?.roles.includes("STUDENT")
    ? await prisma.studentEnrollment.findMany({
          where: tenantScope(tenantId, {
            status: EnrollmentStatus.ACTIVE,
            student: { userId: viewer.userId },
            ...(sessionId ? { academicSessionId: sessionId } : {}),
          }),
          select: { id: true, classSectionId: true, academicSessionId: true },
        })
    : [];
  const studentClassSectionIds = viewer?.roles.includes("STUDENT")
    ? studentEnrollments.map(({ classSectionId }) => classSectionId)
    : null;
  const search = query.q?.trim();
  const homeworkWhere = tenantScope(tenantId, {
    ...(sessionId ? { academicSessionId: sessionId } : {}),
    ...(studentClassSectionIds
      ? { classSectionId: { in: studentClassSectionIds } }
      : query.classSectionId
        ? { classSectionId: query.classSectionId }
        : {}),
    ...(query.classSubjectId ? { classSubjectId: query.classSubjectId } : {}),
    ...(studentClassSectionIds
      ? { status: HomeworkStatus.PUBLISHED }
      : query.status
        ? { status: query.status }
        : {}),
    ...(search
      ? {
          OR: [
            { title: { contains: search, mode: "insensitive" as const } },
            { description: { contains: search, mode: "insensitive" as const } },
            {
              classSubject: {
                subject: { name: { contains: search, mode: "insensitive" as const } },
              },
            },
          ],
        }
      : {}),
    ...(query.from || query.to
      ? {
          homeworkDate: {
            ...(query.from ? { gte: query.from } : {}),
            ...(query.to ? { lte: query.to } : {}),
          },
        }
      : {}),
  });
  const [
    sessions,
    classSections,
    homework,
    homeworkWithAttachment,
    homeworkTypes,
    workflowStatuses,
  ] = await Promise.all([
    prisma.academicSession.findMany({
      where: tenantScope(tenantId, {}),
      orderBy: { startDate: "desc" },
    }),
    prisma.classSection.findMany({
      where: tenantScope(tenantId, {
        ...(sessionId ? { academicSessionId: sessionId } : {}),
        ...(studentClassSectionIds ? { id: { in: studentClassSectionIds } } : {}),
      }),
      include: {
        academicClass: true,
        section: true,
        subjects: { include: { subject: true, teacher: true } },
        _count: {
          select: { enrollments: { where: { status: EnrollmentStatus.ACTIVE } } },
        },
      },
      orderBy: [{ academicClass: { sortOrder: "asc" } }, { section: { name: "asc" } }],
    }),
    prisma.homework.findMany({
      where: homeworkWhere,
      // Attachments can be multi-MB data URLs; the list exposes a flag instead
      // and the full record is fetched via GET /homework/:id when needed.
      omit: { attachmentUrl: true },
      include: {
        ...homeworkInclude,
        ...(studentClassSectionIds
          ? {
              submissions: {
                where: {
                  studentEnrollmentId: {
                    in: studentEnrollments.map(({ id }) => id),
                  },
                },
                select: {
                  id: true,
                  status: true,
                  review: true,
                  attempt: true,
                  marks: true,
                  isLate: true,
                  latePenalty: true,
                  workflowStatus: { select: workflowStatusSelect },
                },
              },
            }
          : {}),
      },
      orderBy: [{ homeworkDate: "desc" }, { createdAt: "desc" }],
    }),
    prisma.homework.findMany({
      where: { ...homeworkWhere, attachmentUrl: { not: null } },
      select: { id: true },
    }),
    prisma.homeworkType.findMany({
      where: tenantScope(tenantId, { isActive: true }),
      select: { id: true, name: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    }),
    prisma.homeworkWorkflowStatus.findMany({
      where: tenantScope(tenantId, { isActive: true }),
      select: workflowStatusSelect,
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    }),
  ]);
  const attachmentIds = new Set(homeworkWithAttachment.map(({ id }) => id));
  return {
    currentSession,
    sessions,
    classSections,
    homework: hiddenFromViewer
      ? []
      : homework.map((item) => ({
          ...item,
          maxMarks: item.maxMarks === null ? null : Number(item.maxMarks),
          hasAttachment: attachmentIds.has(item.id),
        })),
    studentEnrollments,
    settings: clientHomeworkPolicy(policy),
    portalViewHidden: hiddenFromViewer,
    canAssign: viewer ? canAssignHomework(policy, viewer.roles, viewer.permissions) : true,
    homeworkTypes,
    workflowStatuses,
  };
}

export function getHomework(tenantId: string, id: string) {
  return requireHomework(tenantId, id);
}

export async function createHomework(
  tenantId: string,
  userId: string,
  input: {
    academicSessionId: string;
    classSectionId: string;
    classSubjectId: string;
    title: string;
    description: string;
    attachmentUrl?: string | null;
    homeworkDate: Date;
    submissionDate: Date;
    status: HomeworkStatus;
    homeworkTypeId?: string | null;
    maxMarks?: number | null;
  },
) {
  const policy = await getHomeworkPolicy(tenantId);
  assertSubmissionStart(policy, input);
  assertHomeworkAttachment(policy, input.attachmentUrl, "homework");
  await validateHomeworkInput(tenantId, userId, input);
  await validateHomeworkType(tenantId, input.homeworkTypeId);
  const created = await prisma.homework.create({
    data: { tenantId, teacherId: userId, ...input },
    include: homeworkInclude,
  });
  if (created.status === HomeworkStatus.PUBLISHED) queueHomeworkAssigned(tenantId, userId, created);
  return created;
}

export async function updateHomework(
  tenantId: string,
  userId: string,
  id: string,
  input: {
    academicSessionId: string;
    classSectionId: string;
    classSubjectId: string;
    title: string;
    description: string;
    attachmentUrl?: string | null;
    homeworkDate: Date;
    submissionDate: Date;
    status: HomeworkStatus;
    homeworkTypeId?: string | null;
    maxMarks?: number | null;
  },
) {
  const existing = await requireHomeworkOwnerOrAdmin(tenantId, userId, id);
  const policy = await getHomeworkPolicy(tenantId);
  const datesChanged =
    existing.homeworkDate.getTime() !== input.homeworkDate.getTime() ||
    existing.submissionDate.getTime() !== input.submissionDate.getTime();
  if (datesChanged) assertSubmissionStart(policy, input);
  if (input.attachmentUrl !== existing.attachmentUrl) {
    assertHomeworkAttachment(policy, input.attachmentUrl, "homework");
  }
  await validateHomeworkInput(tenantId, userId, input);
  await validateHomeworkType(tenantId, input.homeworkTypeId, existing.homeworkTypeId);
  if (input.maxMarks !== undefined && input.maxMarks !== null) {
    const highest = await prisma.homeworkSubmission.aggregate({
      where: tenantScope(tenantId, { homeworkId: id }),
      _max: { marks: true },
    });
    if (highest._max.marks !== null && Number(highest._max.marks) > input.maxMarks) {
      throw new AppError(
        400,
        `Max marks cannot be lower than an already awarded mark (${Number(highest._max.marks)})`,
        "HOMEWORK_MAX_MARKS_TOO_LOW",
      );
    }
  }
  const updated = await prisma.homework.update({
    where: { id },
    data: input,
    include: homeworkInclude,
  });
  if (existing.status !== HomeworkStatus.PUBLISHED && updated.status === HomeworkStatus.PUBLISHED) {
    queueHomeworkAssigned(tenantId, userId, updated);
  }
  return updated;
}

const displayDate = (date: Date) =>
  date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

function queueHomeworkAssigned(
  tenantId: string,
  userId: string,
  homework: Prisma.HomeworkGetPayload<{ include: typeof homeworkInclude }>,
) {
  setImmediate(() => {
    void (async () => {
      const enrollments = await prisma.studentEnrollment.findMany({
        where: { tenantId, classSectionId: homework.classSectionId, status: EnrollmentStatus.ACTIVE },
        select: { studentId: true },
      });
      if (!enrollments.length) return;
      await fireTrigger(tenantId, "homework_assigned", {
        audience: { studentIds: enrollments.map((row) => row.studentId) },
        vars: {
          homework_title: homework.title,
          subject: homework.classSubject.subject.name,
          due_date: displayDate(homework.submissionDate),
          date: displayDate(homework.homeworkDate),
        },
        actorUserId: userId,
        detail: `Homework assigned: ${homework.title}`,
      });
    })().catch((error) => console.error("[homework] assigned trigger failed", error));
  });
}

async function requireHomeworkOwnerOrAdmin(tenantId: string, userId: string, id: string) {
  const existing = await requireHomework(tenantId, id);
  if (existing.teacherId !== userId) {
    const admin = await prisma.userRole.findFirst({
      where: {
        tenantId,
        userId,
        role: { code: { in: ["INSTITUTION_ADMIN", "STAFF"] } },
      },
    });
    if (!admin) throw new AppError(403, "Homework belongs to another teacher", "FORBIDDEN");
  }
  return existing;
}

export async function deleteHomework(tenantId: string, userId: string, id: string) {
  await requireHomeworkOwnerOrAdmin(tenantId, userId, id);
  const submissions = await prisma.homeworkSubmission.count({
    where: tenantScope(tenantId, { homeworkId: id }),
  });
  if (submissions) {
    throw new AppError(
      409,
      `${submissions} student submission(s) exist; close the homework instead of deleting it`,
      "HOMEWORK_HAS_SUBMISSIONS",
    );
  }
  await prisma.homework.delete({ where: { id } });
}

export async function getHomeworkSubmissions(tenantId: string, homeworkId: string) {
  const homework = await requireHomework(tenantId, homeworkId);
  const roster = await prisma.studentEnrollment.findMany({
    where: tenantScope(tenantId, {
      classSectionId: homework.classSectionId,
      academicSessionId: homework.academicSessionId,
      status: EnrollmentStatus.ACTIVE,
    }),
    include: {
      student: true,
      homeworkSubmissions: {
        where: { homeworkId },
        include: { workflowStatus: { select: workflowStatusSelect } },
      },
    },
    orderBy: [{ rollNumber: "asc" }, { student: { firstName: "asc" } }],
  });
  return {
    homework: {
      ...homework,
      maxMarks: homework.maxMarks === null ? null : Number(homework.maxMarks),
    },
    roster: roster.map((item) => ({
      ...item,
      homeworkSubmissions: item.homeworkSubmissions.map(serializeSubmissionMarks),
    })),
  };
}

/** Decimal marks → numbers, plus finalMarks = marks − latePenalty (floored at 0). */
export function serializeSubmissionMarks<
  T extends {
    marks: Prisma.Decimal | null;
    latePenalty: Prisma.Decimal | null;
  },
>(submission: T) {
  return {
    ...submission,
    marks: submission.marks === null ? null : Number(submission.marks),
    latePenalty: submission.latePenalty === null ? null : Number(submission.latePenalty),
    finalMarks: finalMarks(submission.marks, submission.latePenalty),
  };
}

export async function submitHomework(
  tenantId: string,
  userId: string,
  homeworkId: string,
  input: {
    studentEnrollmentId: string;
    answerText?: string | null;
    attachmentUrl?: string | null;
  },
) {
  const homework = await requireHomework(tenantId, homeworkId);
  if (homework.status !== HomeworkStatus.PUBLISHED) {
    throw new AppError(409, "Homework is not open for submission", "HOMEWORK_NOT_OPEN");
  }
  const enrollment = await prisma.studentEnrollment.findFirst({
    where: tenantScope(tenantId, {
      id: input.studentEnrollmentId,
      classSectionId: homework.classSectionId,
      academicSessionId: homework.academicSessionId,
      status: EnrollmentStatus.ACTIVE,
    }),
  });
  if (!enrollment) throw new AppError(400, "Student enrolment is invalid", "INVALID_ENROLLMENT");
  const submitter = await prisma.user.findFirst({
    where: tenantScope(tenantId, { id: userId }),
    include: { roles: { include: { role: true } } },
  });
  const isStudentSubmitter = Boolean(
    submitter?.roles.some(({ role }) => role.code === "STUDENT"),
  );
  if (
    isStudentSubmitter &&
    !(await prisma.student.count({
      where: tenantScope(tenantId, {
        id: enrollment.studentId,
        userId,
      }),
    }))
  ) {
    throw new AppError(403, "Students can submit only their own homework", "FORBIDDEN");
  }
  const policy = await getHomeworkPolicy(tenantId);
  if (isStudentSubmitter && !policy.allowOnlineSubmission) {
    throw new AppError(
      403,
      "Online homework submission is disabled; submit this homework in class",
      "HOMEWORK_ONLINE_SUBMISSION_DISABLED",
    );
  }
  if (!input.answerText?.trim() && !input.attachmentUrl) {
    throw new AppError(400, "Answer text or attachment is required", "SUBMISSION_REQUIRED");
  }
  assertHomeworkAttachment(policy, input.attachmentUrl, "submission");
  const existing = await prisma.homeworkSubmission.findUnique({
    where: {
      tenantId_homeworkId_studentEnrollmentId: {
        tenantId,
        homeworkId,
        studentEnrollmentId: input.studentEnrollmentId,
      },
    },
  });
  if (existing && existing.status !== HomeworkSubmissionStatus.RESUBMIT_REQUESTED) {
    throw new AppError(
      409,
      "Student can resubmit only after the teacher requests it",
      "RESUBMIT_NOT_REQUESTED",
    );
  }
  // A teacher-requested resubmission is accepted regardless of the due date and
  // keeps the lateness recorded on the first attempt.
  if (existing) {
    return prisma.homeworkSubmission.update({
      where: { id: existing.id },
      data: {
        ...input,
        status: HomeworkSubmissionStatus.SUBMITTED,
        attempt: { increment: 1 },
        submittedAt: new Date(),
        review: null,
        evaluatedById: null,
        evaluatedAt: null,
        marks: null,
        workflowStatusId: null,
      },
      include: { studentEnrollment: { include: { student: true } } },
    });
  }
  const window = assertSubmissionWindow(policy, homework);
  return prisma.homeworkSubmission.create({
    data: {
      tenantId,
      homeworkId,
      ...input,
      isLate: window.isLate,
      latePenalty: window.latePenalty,
    },
    include: { studentEnrollment: { include: { student: true } } },
  });
}

export async function evaluateHomeworkSubmission(
  tenantId: string,
  userId: string,
  submissionId: string,
  input: {
    /** Omitted → COMPLETED when the workflow status is final, otherwise EVALUATED. */
    status?:
      | typeof HomeworkSubmissionStatus.EVALUATED
      | typeof HomeworkSubmissionStatus.COMPLETED
      | typeof HomeworkSubmissionStatus.RESUBMIT_REQUESTED;
    review: string;
    /** undefined keeps the current value; null clears it. */
    marks?: number | null;
    workflowStatusId?: string | null;
  },
) {
  const submission = await prisma.homeworkSubmission.findFirst({
    where: tenantScope(tenantId, { id: submissionId }),
    include: { homework: true },
  });
  if (!submission) {
    throw new AppError(404, "Homework submission not found", "SUBMISSION_NOT_FOUND");
  }
  const canEvaluate =
    submission.homework.teacherId === userId ||
    Boolean(
      await prisma.userRole.findFirst({
        where: {
          tenantId,
          userId,
          role: { code: { in: ["INSTITUTION_ADMIN", "STAFF"] } },
        },
      }),
    );
  if (!canEvaluate) throw new AppError(403, "Submission belongs to another teacher", "FORBIDDEN");

  let workflowStatus: { id: string; isFinal: boolean } | null = null;
  if (input.workflowStatusId) {
    workflowStatus = await prisma.homeworkWorkflowStatus.findFirst({
      where: tenantScope(tenantId, {
        id: input.workflowStatusId,
        // An inactive status that is already on the submission may be kept.
        ...(input.workflowStatusId === submission.workflowStatusId ? {} : { isActive: true }),
      }),
      select: { id: true, isFinal: true },
    });
    if (!workflowStatus) {
      throw new AppError(
        400,
        "Workflow status is invalid or inactive",
        "INVALID_HOMEWORK_WORKFLOW_STATUS",
      );
    }
  }

  // Workflow status mapping: a final workflow status always means COMPLETED;
  // a non-final one keeps the requested submission status (default EVALUATED).
  let status = input.status ?? HomeworkSubmissionStatus.EVALUATED;
  if (workflowStatus?.isFinal) {
    if (status === HomeworkSubmissionStatus.RESUBMIT_REQUESTED) {
      throw new AppError(
        400,
        "A final workflow status cannot be combined with a re-submit request",
        "HOMEWORK_STATUS_CONFLICT",
      );
    }
    status = HomeworkSubmissionStatus.COMPLETED;
  }

  const reviewed = [
    HomeworkSubmissionStatus.COMPLETED,
    HomeworkSubmissionStatus.EVALUATED,
  ] as HomeworkSubmissionStatus[];
  const isSubmitted = submission.status === HomeworkSubmissionStatus.SUBMITTED;
  const isRegrade = reviewed.includes(submission.status) && reviewed.includes(status);
  const canRequestResubmit =
    status === HomeworkSubmissionStatus.RESUBMIT_REQUESTED &&
    (isSubmitted || reviewed.includes(submission.status));
  if (!isSubmitted && !isRegrade && !canRequestResubmit) {
    throw new AppError(
      409,
      "Only submitted or reviewed homework can be evaluated; re-submit can be requested after review",
      "INVALID_SUBMISSION_STATUS",
    );
  }

  if (input.marks !== undefined && input.marks !== null) {
    const maxMarks =
      submission.homework.maxMarks === null ? null : Number(submission.homework.maxMarks);
    if (maxMarks === null) {
      throw new AppError(
        400,
        "Set max marks on the homework before awarding marks",
        "HOMEWORK_MAX_MARKS_REQUIRED",
      );
    }
    if (input.marks < 0 || input.marks > maxMarks) {
      throw new AppError(
        400,
        `Marks must be between 0 and ${maxMarks}`,
        "HOMEWORK_MARKS_OUT_OF_RANGE",
      );
    }
  }

  const evaluated = await prisma.homeworkSubmission.update({
    where: { id: submissionId },
    data: {
      status,
      review: input.review,
      ...(input.marks !== undefined ? { marks: input.marks } : {}),
      ...(input.workflowStatusId !== undefined
        ? { workflowStatusId: input.workflowStatusId }
        : {}),
      evaluatedById: userId,
      evaluatedAt: new Date(),
    },
    include: {
      studentEnrollment: { include: { student: true } },
      homework: true,
      workflowStatus: { select: workflowStatusSelect },
    },
  });
  const maxMarks = evaluated.homework.maxMarks === null ? null : Number(evaluated.homework.maxMarks);
  queueTrigger(tenantId, "assignment_graded", {
    audience: { studentIds: [evaluated.studentEnrollment.studentId] },
    vars: {
      homework_title: evaluated.homework.title,
      marks: evaluated.marks === null ? "" : `${Number(evaluated.marks)}${maxMarks === null ? "" : ` / ${maxMarks}`}`,
      status:
        status === HomeworkSubmissionStatus.RESUBMIT_REQUESTED
          ? "Re-submission requested"
          : evaluated.workflowStatus?.name ?? (status === HomeworkSubmissionStatus.COMPLETED ? "Completed" : "Evaluated"),
      reason: input.review,
    },
    actorUserId: userId,
    detail: `Homework reviewed: ${evaluated.homework.title}`,
  });
  return evaluated;
}

export async function getHomeworkReport(
  tenantId: string,
  query: { sessionId: string; classSectionId?: string; from?: Date; to?: Date },
) {
  const homework = await prisma.homework.findMany({
    where: tenantScope(tenantId, {
      academicSessionId: query.sessionId,
      ...(query.classSectionId ? { classSectionId: query.classSectionId } : {}),
      ...(query.from || query.to
        ? {
            submissionDate: {
              ...(query.from ? { gte: query.from } : {}),
              ...(query.to ? { lte: query.to } : {}),
            },
          }
        : {}),
    }),
    omit: { attachmentUrl: true },
    include: {
      ...homeworkInclude,
      submissions: true,
      classSection: {
        include: {
          academicClass: true,
          section: true,
          enrollments: {
            where: { status: EnrollmentStatus.ACTIVE },
            include: { student: true },
          },
        },
      },
    },
    orderBy: { submissionDate: "desc" },
  });
  return homework.map((item) => {
    const assigned = item.classSection.enrollments.length;
    const submitted = item.submissions.length;
    const completed = item.submissions.filter(({ status }) =>
      [HomeworkSubmissionStatus.COMPLETED, HomeworkSubmissionStatus.EVALUATED].includes(
        status as typeof HomeworkSubmissionStatus.COMPLETED,
      ),
    ).length;
    const resubmitRequested = item.submissions.filter(
      ({ status }) => status === HomeworkSubmissionStatus.RESUBMIT_REQUESTED,
    ).length;
    return {
      homework: item,
      assigned,
      submitted,
      completed,
      resubmitRequested,
      due: Math.max(0, assigned - submitted),
      progressPercent: assigned ? Number(((completed / assigned) * 100).toFixed(2)) : 0,
    };
  });
}

export const HOMEWORK_REPORTS = [
  {
    key: "complete" as const,
    label: "Homework Complete Report",
    description: "Completed vs assigned submissions by homework",
  },
  {
    key: "progress" as const,
    label: "Homework Progress Report",
    description: "Completion progress percentage by assignment",
  },
  {
    key: "due" as const,
    label: "Homework Due Report",
    description: "Students who have not submitted (past due or still pending)",
  },
];

export type HomeworkReportKey = (typeof HOMEWORK_REPORTS)[number]["key"];

export async function runHomeworkNamedReport(
  tenantId: string,
  reportKey: HomeworkReportKey,
  query: { sessionId: string; classSectionId?: string; from?: Date; to?: Date },
) {
  const session = await prisma.academicSession.findFirst({
    where: tenantScope(tenantId, { id: query.sessionId }),
    select: { id: true, name: true },
  });
  if (!session) throw new AppError(400, "Academic session is invalid", "INVALID_SESSION");
  const meta = HOMEWORK_REPORTS.find((item) => item.key === reportKey);
  if (!meta) throw new AppError(404, "Homework report not found", "HOMEWORK_REPORT_NOT_FOUND");

  const rows = await getHomeworkReport(tenantId, query);
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);

  if (reportKey === "complete") {
    return {
      reportKey,
      title: meta.label,
      session,
      summary: {
        assignments: rows.length,
        assigned: rows.reduce((sum, row) => sum + row.assigned, 0),
        completed: rows.reduce((sum, row) => sum + row.completed, 0),
      },
      rows: rows.map((row) => ({
        homeworkId: row.homework.id,
        title: row.homework.title,
        classSection: `${row.homework.classSection.academicClass.name} - ${row.homework.classSection.section.name}`,
        subject: row.homework.classSubject.subject.name,
        homeworkDate: row.homework.homeworkDate,
        submissionDate: row.homework.submissionDate,
        assigned: row.assigned,
        submitted: row.submitted,
        completed: row.completed,
        completionPercent: row.progressPercent,
      })),
    };
  }

  if (reportKey === "progress") {
    return {
      reportKey,
      title: meta.label,
      session,
      summary: {
        assignments: rows.length,
        averageProgress: rows.length
          ? Number(
              (
                rows.reduce((sum, row) => sum + row.progressPercent, 0) / rows.length
              ).toFixed(2),
            )
          : 0,
      },
      rows: rows.map((row) => ({
        homeworkId: row.homework.id,
        title: row.homework.title,
        classSection: `${row.homework.classSection.academicClass.name} - ${row.homework.classSection.section.name}`,
        subject: row.homework.classSubject.subject.name,
        assigned: row.assigned,
        submitted: row.submitted,
        completed: row.completed,
        resubmitRequested: row.resubmitRequested,
        due: row.due,
        progressPercent: row.progressPercent,
      })),
    };
  }

  // due — student-level pending / overdue
  const dueRows: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    const byEnrollment = new Map(
      row.homework.submissions.map((submission) => [submission.studentEnrollmentId, submission]),
    );
    for (const enrollment of row.homework.classSection.enrollments) {
      const submission = byEnrollment.get(enrollment.id);
      const done =
        submission &&
        [HomeworkSubmissionStatus.COMPLETED, HomeworkSubmissionStatus.EVALUATED].includes(
          submission.status as typeof HomeworkSubmissionStatus.COMPLETED,
        );
      if (done) continue;
      const overdue = row.homework.submissionDate < today && !submission;
      const pending = !submission || submission.status === HomeworkSubmissionStatus.SUBMITTED
        || submission.status === HomeworkSubmissionStatus.RESUBMIT_REQUESTED;
      if (!pending && !overdue) continue;
      dueRows.push({
        homeworkId: row.homework.id,
        title: row.homework.title,
        classSection: `${row.homework.classSection.academicClass.name} - ${row.homework.classSection.section.name}`,
        subject: row.homework.classSubject.subject.name,
        submissionDate: row.homework.submissionDate,
        studentName: `${enrollment.student.firstName} ${enrollment.student.lastName ?? ""}`.trim(),
        admissionNumber: enrollment.student.admissionNumber,
        rollNumber: enrollment.rollNumber,
        status: submission?.status ?? "NOT_SUBMITTED",
        overdue: row.homework.submissionDate < today,
      });
    }
  }

  return {
    reportKey,
    title: meta.label,
    session,
    summary: {
      pendingStudents: dueRows.length,
      overdueStudents: dueRows.filter((row) => row.overdue).length,
    },
    rows: dueRows,
  };
}
