import { AdjustmentType } from "@prisma/client";

export interface PayrollRules {
  salaryCalculationMethod: string;
  roundingOff: string;
  pfScheme: string;
  esiApplicability: string;
  professionalTax: string;
  allowNegativeSalary: boolean;
}

export interface PayLine {
  name: string;
  type: AdjustmentType;
  amount: number;
}

/** Statutory limits used when the matching setting is enabled. */
const PF_RATE = 0.12;
const PF_WAGE_CEILING = 15_000;
const ESI_RATE = 0.0075;
const ESI_GROSS_LIMIT = 21_000;
const PT_STATE_DEFAULT = 200;
const PT_THRESHOLD = 15_000;

const STATUTORY_CODES = new Set(["BASIC", "PF", "ESI", "PT", "IT"]);

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

export function applyRounding(value: number, mode: string) {
  if (mode === "ROUND_UP") return Math.ceil(value);
  if (mode === "ROUND_DOWN") return Math.floor(value);
  if (mode === "NONE") return round2(value);
  return Math.round(value);
}

/** Days the monthly basic is divided by to get the per-day rate. */
export function salaryDivisor(rules: PayrollRules, calendarDays: number, workingDays: number) {
  if (rules.salaryCalculationMethod === "WORKING_DAYS") return Math.max(1, workingDays);
  if (rules.salaryCalculationMethod === "FIXED_DAYS_30") return 30;
  return calendarDays;
}

function hasLine(lines: PayLine[], ...names: string[]) {
  return lines.some((line) =>
    names.some((name) => line.name.toLowerCase().includes(name.toLowerCase())),
  );
}

/**
 * Builds the payslip lines: the staff member's own adjustments, then school-wide pay
 * components with a default amount, then PF / ESI / professional tax per Payroll Settings.
 * A component or statutory line is skipped when the staff member already has one with that name.
 */
export function buildPayLines(input: {
  basicSalary: number;
  adjustments: PayLine[];
  components: Array<{ name: string; shortCode: string | null; type: AdjustmentType; defaultAmount: number }>;
  rules: PayrollRules;
}) {
  const lines: PayLine[] = input.adjustments.map((item) => ({ ...item, amount: round2(item.amount) }));

  for (const component of input.components) {
    if (component.defaultAmount <= 0) continue;
    if (component.shortCode && STATUTORY_CODES.has(component.shortCode)) continue;
    if (hasLine(lines, component.name)) continue;
    lines.push({ name: component.name, type: component.type, amount: round2(component.defaultAmount) });
  }

  const earnings = lines
    .filter((line) => line.type === AdjustmentType.EARNING)
    .reduce((sum, line) => sum + line.amount, 0);
  const gross = input.basicSalary + earnings;

  if (input.rules.pfScheme !== "NONE" && input.basicSalary > 0 && !hasLine(lines, "provident fund", "PF")) {
    lines.push({
      name: "Provident Fund (Employee 12%)",
      type: AdjustmentType.DEDUCTION,
      amount: round2(Math.min(input.basicSalary, PF_WAGE_CEILING) * PF_RATE),
    });
  }
  if (input.rules.esiApplicability === "APPLICABLE" && gross > 0 && gross <= ESI_GROSS_LIMIT && !hasLine(lines, "ESI")) {
    lines.push({
      name: "ESI (Employee 0.75%)",
      type: AdjustmentType.DEDUCTION,
      amount: round2(gross * ESI_RATE),
    });
  }
  if (input.rules.professionalTax !== "NOT_APPLICABLE" && !hasLine(lines, "professional tax")) {
    const fixed = input.components.find((component) => component.shortCode === "PT")?.defaultAmount ?? 0;
    const amount =
      input.rules.professionalTax === "FIXED"
        ? fixed
        : gross >= PT_THRESHOLD
          ? fixed > 0
            ? fixed
            : PT_STATE_DEFAULT
          : 0;
    if (amount > 0) {
      lines.push({ name: "Professional Tax", type: AdjustmentType.DEDUCTION, amount: round2(amount) });
    }
  }

  return { lines, gross: round2(gross) };
}

export function computeNet(input: {
  gross: number;
  lines: PayLine[];
  attendanceDeduction: number;
  rules: PayrollRules;
}) {
  const deductions = input.lines
    .filter((line) => line.type === AdjustmentType.DEDUCTION)
    .reduce((sum, line) => sum + line.amount, 0);
  const net = applyRounding(input.gross - deductions - input.attendanceDeduction, input.rules.roundingOff);
  return input.rules.allowNegativeSalary ? net : Math.max(0, net);
}
