import { ExamResultDisplayType, PassStatus, type ExamResultType } from "@prisma/client";
import { getExamDisplayType } from "./exams.service.js";
import { createGradeBandResolver, gradeFor } from "./grade-resolver.js";

export type PortalExamSubjectResult = {
  subject: string;
  marksObtained: number;
  maximumMarks: number;
  percentage: number;
  isAbsent: boolean;
  examDate: string | null;
  grade: string | null;
  gradePoint: number | null;
};

export type PortalExamResult = {
  examId: string;
  examName: string;
  groupName: string;
  examDate: string | null;
  publishedAt: string | null;
  displayType: ExamResultDisplayType;
  maximumMarks: number;
  obtainedMarks: number;
  percentage: number;
  grade: string | null;
  gradePoint: number | null;
  gradeRemarks: string | null;
  passStatus: PassStatus;
  subjectCount: number;
  subjects: PortalExamSubjectResult[];
};

type PortalExamStudentRow = {
  examId: string;
  exam?: {
    name?: string | null;
    startDate?: Date | string | null;
    publishedAt?: Date | string | null;
    examGroup?: { name?: string | null; resultType?: ExamResultType | null } | null;
  } | null;
  marks?: Array<{
    marksObtained: unknown;
    isAbsent: boolean;
    schedule?: {
      maximumMarks?: unknown;
      minimumMarks?: unknown;
      examDate?: Date | string | null;
      classSubject?: { subject?: { name?: string | null } | null } | null;
    } | null;
  }> | null;
};

function toIso(value: Date | string | null | undefined) {
  return value ? new Date(value).toISOString() : null;
}

function percentOf(obtained: number, maximum: number) {
  return maximum ? (obtained / maximum) * 100 : 0;
}

/**
 * Portal (student / parent) view of published exam results. Grades come from the class's
 * grading scale; subject rows are omitted when the tenant shows OVERALL results only.
 */
export async function mapPortalExamResults(
  tenantId: string,
  classId: string | null,
  examStudents: PortalExamStudentRow[],
): Promise<PortalExamResult[]> {
  if (!examStudents.length) return [];
  const displayType = await getExamDisplayType(tenantId);
  const resolvers = new Map<string, ReturnType<typeof createGradeBandResolver>>();
  const bandsFor = async (resultType: ExamResultType | null | undefined) => {
    const key = resultType ?? "";
    let resolver = resolvers.get(key);
    if (!resolver) {
      resolver = createGradeBandResolver(tenantId, { resultType: resultType ?? null });
      resolvers.set(key, resolver);
    }
    return (await resolver(classId)).bands;
  };

  const results: PortalExamResult[] = [];
  for (const examStudent of examStudents) {
    const marks = examStudent.marks ?? [];
    const bands = await bandsFor(examStudent.exam?.examGroup?.resultType);
    const maximumMarks = marks.reduce(
      (sum, mark) => sum + Number(mark.schedule?.maximumMarks ?? 0),
      0,
    );
    const obtainedMarks = marks.reduce((sum, mark) => sum + Number(mark.marksObtained ?? 0), 0);
    const percentage = percentOf(obtainedMarks, maximumMarks);
    const overall = gradeFor(percentage, bands);
    const subjectFailed = marks.some(
      (mark) =>
        mark.isAbsent || Number(mark.marksObtained) < Number(mark.schedule?.minimumMarks ?? 0),
    );
    const dates = marks
      .map((mark) => new Date(mark.schedule?.examDate ?? NaN).getTime())
      .filter((value) => Number.isFinite(value));
    const examDate =
      dates.length > 0
        ? new Date(Math.max(...dates)).toISOString()
        : (toIso(examStudent.exam?.startDate) ?? toIso(examStudent.exam?.publishedAt));
    const subjects =
      displayType === ExamResultDisplayType.OVERALL
        ? []
        : marks.map((mark) => {
            const marksObtained = Number(mark.marksObtained);
            const subjectMax = Number(mark.schedule?.maximumMarks ?? 0);
            const subjectPercent = percentOf(marksObtained, subjectMax);
            const subjectGrade = gradeFor(subjectPercent, bands);
            return {
              subject: mark.schedule?.classSubject?.subject?.name ?? "Subject",
              marksObtained,
              maximumMarks: subjectMax,
              percentage: Number(subjectPercent.toFixed(2)),
              isAbsent: mark.isAbsent,
              examDate: toIso(mark.schedule?.examDate),
              grade: subjectGrade?.grade ?? null,
              gradePoint: subjectGrade?.gradePoint ?? null,
            };
          });
    results.push({
      examId: examStudent.examId,
      examName: examStudent.exam?.name ?? "Exam",
      groupName: examStudent.exam?.examGroup?.name ?? "Exam",
      examDate,
      publishedAt: toIso(examStudent.exam?.publishedAt),
      displayType,
      maximumMarks,
      obtainedMarks,
      percentage: Number(percentage.toFixed(2)),
      grade: overall?.grade ?? null,
      gradePoint: overall?.gradePoint ?? null,
      gradeRemarks: overall?.remarks ?? null,
      passStatus: subjectFailed || overall?.isFail ? PassStatus.FAIL : PassStatus.PASS,
      subjectCount: marks.length,
      subjects,
    });
  }
  return results;
}
