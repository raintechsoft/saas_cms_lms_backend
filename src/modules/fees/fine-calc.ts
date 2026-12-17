import { FeeFineType, type Prisma } from "@prisma/client";

const DAY_MS = 86_400_000;

type Amount = Prisma.Decimal | number | string;

export interface FineRangeLike {
  startDate: Date;
  endDate: Date | null;
  amount: Amount;
  perDay: boolean;
}

function utcDay(date: Date) {
  return Math.floor(date.getTime() / DAY_MS);
}

/**
 * Days are compared as UTC calendar days; nothing is charged on or before dueDate + graceDays.
 *
 * - FIXED: fineValue once overdue.
 * - PERCENTAGE: fineValue % of the base amount once overdue.
 * - PER_DAY: fineValue for every day after dueDate + graceDays.
 * - DATE_RANGE: the latest range that has started applies (flat amount, or amount per day counted
 *   from the range start for per-day ranges). The last range never expires: past its end date a flat
 *   range keeps its amount and a per-day range keeps accruing daily. In a gap between two ranges the
 *   earlier range's fine is held at its end-date value, so the fine never drops while unpaid.
 */
export function calculateFine(
  fineType: FeeFineType,
  fineValue: Amount,
  base: number,
  dueDate: Date,
  graceDays: number,
  asOf: Date,
  ranges: FineRangeLike[] = [],
) {
  const today = utcDay(asOf);
  const lastFreeDay = utcDay(dueDate) + Math.max(0, graceDays);
  if (fineType === FeeFineType.NONE || today <= lastFreeDay) return 0;
  if (fineType === FeeFineType.PERCENTAGE) return (base * Number(fineValue)) / 100;
  if (fineType === FeeFineType.PER_DAY) return (today - lastFreeDay) * Number(fineValue);
  if (fineType === FeeFineType.DATE_RANGE) {
    const sorted = [...ranges].sort((a, b) => a.startDate.getTime() - b.startDate.getTime());
    let index = -1;
    for (let i = 0; i < sorted.length; i += 1) {
      if (utcDay(sorted[i].startDate) <= today) index = i;
    }
    if (index < 0) return 0;
    const range = sorted[index];
    if (!range.perDay) return Number(range.amount);
    const isLast = index === sorted.length - 1;
    const lastChargedDay = range.endDate && !isLast ? Math.min(today, utcDay(range.endDate)) : today;
    const days = Math.max(1, lastChargedDay - utcDay(range.startDate) + 1);
    return days * Number(range.amount);
  }
  return Number(fineValue);
}
