import { PassStatus, type ExamResultType } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { tenantScope } from "../../lib/tenant-scope.js";

export type GradeBandSource = "CLASS_SCALE" | "DEFAULT_SCALE" | "EXAM_GRADE" | "NONE";

export type GradeBand = {
  grade: string;
  fromPercent: number;
  toPercent: number;
  gradePoint: number | null;
  gradeName: string | null;
  remarks: string | null;
  isFail: boolean;
};

export type GradeBandSet = {
  source: GradeBandSource;
  scaleId: string | null;
  scaleName: string | null;
  bands: GradeBand[];
};

export type ResolvedGrade = {
  grade: string;
  gradePoint: number | null;
  remarks: string | null;
  isFail: boolean;
};

function sortBands(bands: GradeBand[]) {
  return [...bands].sort((a, b) => b.fromPercent - a.fromPercent);
}

async function scaleBands(tenantId: string, scaleId: string) {
  const grades = await prisma.gradingScaleGrade.findMany({
    where: tenantScope(tenantId, { scaleId }),
    orderBy: { fromPercent: "desc" },
  });
  return grades.map<GradeBand>((row) => ({
    grade: row.grade,
    fromPercent: Number(row.fromPercent),
    toPercent: Number(row.toPercent),
    gradePoint: Number(row.gradePoint),
    gradeName: row.gradeName,
    remarks: row.remarks,
    isFail: row.isFail,
  }));
}

/**
 * Grade bands for a class: class-assigned active GradingScale, else the tenant's active
 * default GradingScale, else legacy ExamGrade rows (filtered by result type when known).
 */
export async function resolveGradeBands(
  tenantId: string,
  classId: string | null | undefined,
  options: { resultType?: ExamResultType | null } = {},
): Promise<GradeBandSet> {
  if (classId) {
    const assignment = await prisma.gradingScaleClass.findFirst({
      where: tenantScope(tenantId, { classId, scale: { isActive: true } }),
      include: { scale: { select: { id: true, name: true } } },
    });
    if (assignment) {
      const bands = await scaleBands(tenantId, assignment.scale.id);
      if (bands.length) {
        return {
          source: "CLASS_SCALE",
          scaleId: assignment.scale.id,
          scaleName: assignment.scale.name,
          bands: sortBands(bands),
        };
      }
    }
  }

  const defaultScale = await prisma.gradingScale.findFirst({
    where: tenantScope(tenantId, { isDefault: true, isActive: true }),
    select: { id: true, name: true },
  });
  if (defaultScale) {
    const bands = await scaleBands(tenantId, defaultScale.id);
    if (bands.length) {
      return {
        source: "DEFAULT_SCALE",
        scaleId: defaultScale.id,
        scaleName: defaultScale.name,
        bands: sortBands(bands),
      };
    }
  }

  let resultType = options.resultType ?? null;
  if (!resultType) {
    const setting = await prisma.tenantSetting.findUnique({
      where: { tenantId },
      select: { examResultType: true },
    });
    resultType = setting?.examResultType ?? null;
  }
  const examGrades = await prisma.examGrade.findMany({
    where: tenantScope(tenantId, resultType ? { resultType } : {}),
    orderBy: { minPercent: "desc" },
  });
  const bands = examGrades.map<GradeBand>((row) => ({
    grade: row.name,
    fromPercent: Number(row.minPercent),
    toPercent: Number(row.maxPercent),
    gradePoint: row.gradePoint != null ? Number(row.gradePoint) : null,
    gradeName: null,
    remarks: row.description,
    isFail: row.passStatus === PassStatus.FAIL,
  }));
  return {
    source: bands.length ? "EXAM_GRADE" : "NONE",
    scaleId: null,
    scaleName: null,
    bands: sortBands(bands),
  };
}

/** Memoises band lookups per class for bulk result computations. */
export function createGradeBandResolver(
  tenantId: string,
  options: { resultType?: ExamResultType | null } = {},
) {
  const cache = new Map<string, Promise<GradeBandSet>>();
  return (classId: string | null | undefined) => {
    const key = classId ?? "";
    let pending = cache.get(key);
    if (!pending) {
      pending = resolveGradeBands(tenantId, classId, options);
      cache.set(key, pending);
    }
    return pending;
  };
}

/**
 * Gap-safe lookup: the band with the highest fromPercent <= percent (rounded to 2dp),
 * so a value between bands (e.g. 89.5 with 80-89 / 90-100) takes the lower band.
 */
export function gradeFor(percent: number, bands: GradeBand[]): ResolvedGrade | null {
  if (!Number.isFinite(percent) || !bands.length) return null;
  const value = Math.round(percent * 100) / 100;
  let match: GradeBand | null = null;
  for (const band of bands) {
    if (band.fromPercent <= value && (!match || band.fromPercent > match.fromPercent)) {
      match = band;
    }
  }
  if (!match) return null;
  return {
    grade: match.grade,
    gradePoint: match.gradePoint,
    remarks: match.remarks ?? match.gradeName,
    isFail: match.isFail,
  };
}

export type BandIssue = { type: "GAP" | "OVERLAP"; from: number; to: number; message: string };

/** Overlaps and uncovered ranges in 0–100 (bands are inclusive, 2dp precision). */
export function analyzeBands(bands: Array<Pick<GradeBand, "grade" | "fromPercent" | "toPercent">>) {
  const issues: BandIssue[] = [];
  const sorted = [...bands].sort((a, b) => a.fromPercent - b.fromPercent);
  let cursor = 0;
  let previous: (typeof sorted)[number] | null = null;
  for (const band of sorted) {
    if (previous && band.fromPercent <= previous.toPercent) {
      issues.push({
        type: "OVERLAP",
        from: band.fromPercent,
        to: Math.min(previous.toPercent, band.toPercent),
        message: `${previous.grade} and ${band.grade} overlap`,
      });
    } else if (band.fromPercent - cursor > 0.01 + 1e-9 || (!previous && band.fromPercent > 0)) {
      issues.push({
        type: "GAP",
        from: previous ? previous.toPercent : 0,
        to: band.fromPercent,
        message: previous
          ? `Scores between ${previous.toPercent} and ${band.fromPercent} fall into ${previous.grade}`
          : `Scores below ${band.fromPercent} have no grade`,
      });
    }
    cursor = Math.max(cursor, band.toPercent);
    previous = !previous || band.toPercent >= previous.toPercent ? band : previous;
  }
  if (sorted.length && cursor < 100) {
    issues.push({
      type: "GAP",
      from: cursor,
      to: 100,
      message: `Scores above ${cursor} fall into ${previous?.grade ?? "the top band"}`,
    });
  }
  return issues;
}
