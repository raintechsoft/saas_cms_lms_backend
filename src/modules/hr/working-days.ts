import { HolidayKind, HolidayStatus } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";

export function dayKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

export function eachDate(fromDate: Date, toDate: Date) {
  const days: Date[] = [];
  const cur = new Date(Date.UTC(fromDate.getUTCFullYear(), fromDate.getUTCMonth(), fromDate.getUTCDate()));
  const end = new Date(Date.UTC(toDate.getUTCFullYear(), toDate.getUTCMonth(), toDate.getUTCDate()));
  while (cur <= end) {
    days.push(new Date(cur));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return days;
}

/**
 * Weekly offs (Holiday Settings) plus mandatory holidays between the dates, as YYYY-MM-DD keys.
 * Holidays marked "repeats annually" match on month and day in every year.
 */
export async function nonWorkingDays(tenantId: string, fromDate: Date, toDate: Date) {
  const [setting, holidays] = await Promise.all([
    prisma.tenantHolidaySetting.findUnique({ where: { tenantId } }),
    prisma.holiday.findMany({
      where: { tenantId, status: HolidayStatus.ACTIVE, kind: HolidayKind.MANDATORY },
      select: { startDate: true, endDate: true, repeatsAnnually: true },
    }),
  ]);
  const sundayOff = setting?.sundayIsHoliday ?? true;
  const saturdayOff = setting?.saturdayIsHoliday ?? false;

  const fixed = new Set<string>();
  const annual = new Set<string>();
  for (const holiday of holidays) {
    for (const day of eachDate(holiday.startDate, holiday.endDate)) {
      if (holiday.repeatsAnnually) annual.add(dayKey(day).slice(5));
      else fixed.add(dayKey(day));
    }
  }

  const result = new Set<string>();
  for (const day of eachDate(fromDate, toDate)) {
    const key = dayKey(day);
    const weekday = day.getUTCDay();
    if (
      (sundayOff && weekday === 0) ||
      (saturdayOff && weekday === 6) ||
      fixed.has(key) ||
      annual.has(key.slice(5))
    ) {
      result.add(key);
    }
  }
  return result;
}

export async function workingDaysBetween(tenantId: string, fromDate: Date, toDate: Date) {
  const off = await nonWorkingDays(tenantId, fromDate, toDate);
  return eachDate(fromDate, toDate).filter((day) => !off.has(dayKey(day)));
}
