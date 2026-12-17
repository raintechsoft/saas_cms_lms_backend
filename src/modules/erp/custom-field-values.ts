import { CustomFieldType, type CustomField, type CustomFieldTarget, type Prisma } from "@prisma/client";
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import { tenantScope } from "../../lib/tenant-scope.js";

export type CustomFieldValue = string | number | boolean | null;
export type CustomFieldValues = Record<string, CustomFieldValue>;

/** Keys starting with this prefix are reserved for system data (e.g. `_admission`). */
export const RESERVED_CUSTOM_FIELD_PREFIX = "_";

export const customFieldValuesSchema = z.record(
  z.string().trim().min(1).max(100),
  z.union([z.string().max(5000), z.number(), z.boolean(), z.null()]),
);

type FieldDef = Pick<CustomField, "key" | "label" | "type" | "options" | "isRequired">;

export function listActiveCustomFields(tenantId: string, target: CustomFieldTarget) {
  return prisma.customField.findMany({
    where: tenantScope(tenantId, { target, isActive: true }),
    orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
  });
}

function optionList(field: FieldDef) {
  return Array.isArray(field.options) ? field.options.map((item) => String(item)) : [];
}

const TRUE_WORDS = new Set(["true", "yes", "y", "1", "on"]);
const FALSE_WORDS = new Set(["false", "no", "n", "0", "off"]);

/** Returns the normalized value, `null` for empty, or throws a descriptive message. */
export function normalizeCustomFieldValue(field: FieldDef, raw: unknown): CustomFieldValue {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "string" && !raw.trim()) return null;
  switch (field.type) {
    case CustomFieldType.TEXT:
    case CustomFieldType.TEXTAREA: {
      if (typeof raw !== "string" && typeof raw !== "number") throw new Error(`${field.label} must be text`);
      const text = String(raw).trim();
      const max = field.type === CustomFieldType.TEXT ? 500 : 5000;
      if (text.length > max) throw new Error(`${field.label} must be at most ${max} characters`);
      return text;
    }
    case CustomFieldType.NUMBER: {
      const value = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : NaN;
      if (!Number.isFinite(value)) throw new Error(`${field.label} must be a number`);
      return value;
    }
    case CustomFieldType.DATE: {
      if (typeof raw !== "string") throw new Error(`${field.label} must be a date`);
      const text = raw.trim().slice(0, 10);
      const parsed = new Date(`${text}T00:00:00Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(parsed.getTime())) {
        throw new Error(`${field.label} must be a date (YYYY-MM-DD)`);
      }
      return text;
    }
    case CustomFieldType.SELECT: {
      const text = String(raw).trim();
      const options = optionList(field);
      const match = options.find((item) => item.toLowerCase() === text.toLowerCase());
      if (!match) throw new Error(`${field.label} must be one of: ${options.join(", ")}`);
      return match;
    }
    case CustomFieldType.CHECKBOX: {
      if (typeof raw === "boolean") return raw;
      const text = String(raw).trim().toLowerCase();
      if (TRUE_WORDS.has(text)) return true;
      if (FALSE_WORDS.has(text)) return false;
      throw new Error(`${field.label} must be yes or no`);
    }
    default:
      return null;
  }
}

function existingObject(value: Prisma.JsonValue | null | undefined): Record<string, Prisma.JsonValue> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? { ...(value as Record<string, Prisma.JsonValue>) }
    : {};
}

/**
 * Validates submitted custom values against the tenant's active fields and merges them over
 * `existing`. Unknown / inactive / reserved keys are dropped. `lenient` drops invalid values
 * instead of failing and skips required checks (used for applicant-provided data).
 */
export async function prepareCustomFieldValues(
  tenantId: string,
  target: CustomFieldTarget,
  input: Record<string, unknown> | undefined,
  options: {
    mode: "create" | "update";
    existing?: Prisma.JsonValue | null;
    lenient?: boolean;
    fields?: FieldDef[];
  },
): Promise<{ values: Prisma.InputJsonObject | undefined; missing: string[] }> {
  if (options.mode === "update" && input === undefined) return { values: undefined, missing: [] };
  const fields = options.fields ?? (await listActiveCustomFields(tenantId, target));
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const merged = existingObject(options.existing);

  for (const [key, raw] of Object.entries(input ?? {})) {
    if (key.startsWith(RESERVED_CUSTOM_FIELD_PREFIX)) continue;
    const field = byKey.get(key);
    if (!field) continue;
    let value: CustomFieldValue;
    try {
      value = normalizeCustomFieldValue(field, raw);
    } catch (cause) {
      if (options.lenient) continue;
      throw new AppError(400, cause instanceof Error ? cause.message : "Invalid value", "CUSTOM_FIELD_INVALID");
    }
    if (value === null) delete merged[key];
    else merged[key] = value;
  }

  const missing: string[] = [];
  if (!options.lenient) {
    for (const field of fields) {
      if (!field.isRequired) continue;
      if (options.mode === "update" && !(input && field.key in input)) continue;
      const value = merged[field.key];
      if (value === undefined || value === null || value === "") missing.push(field.label);
    }
  }

  if (input === undefined && options.existing === undefined && !Object.keys(merged).length) {
    return { values: undefined, missing };
  }
  return { values: merged as Prisma.InputJsonObject, missing };
}

export function throwIfMissingRequired(missing: string[]) {
  if (!missing.length) return;
  throw new AppError(
    400,
    `Missing required field${missing.length === 1 ? "" : "s"}: ${missing.join(", ")}`,
    "REQUIRED_FIELDS_MISSING",
  );
}
