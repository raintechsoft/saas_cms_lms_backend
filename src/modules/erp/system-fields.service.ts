import { CustomFieldTarget } from "@prisma/client";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import { tenantScope } from "../../lib/tenant-scope.js";

export type SystemFieldType =
  | "TEXT"
  | "NUMBER"
  | "DATE"
  | "SELECT"
  | "EMAIL"
  | "PHONE"
  | "FILE"
  | "BOOLEAN";

type CatalogField = {
  key: string;
  name: string;
  module: string;
  target: CustomFieldTarget;
  fieldType: SystemFieldType;
  required: boolean;
  unique: boolean;
  description: string;
  /** Core / system-generated fields: always enabled, required flag cannot be changed. */
  locked?: boolean;
  /** Request body property that carries this field on create/update. */
  inputKey?: string;
  /** False when the value is uploaded separately, so only the form can enforce it. */
  serverEnforced?: boolean;
};

const CATALOG: CatalogField[] = [
  { key: "student_id", name: "Student ID", module: "Students", target: "STUDENT", fieldType: "TEXT", required: true, unique: true, locked: true, description: "Unique system identifier for each student record." },
  { key: "admission_number", name: "Admission Number", module: "Students", target: "STUDENT", fieldType: "TEXT", required: true, unique: true, locked: true, inputKey: "admissionNumber", description: "Official admission number (entered or auto-generated)." },
  { key: "first_name", name: "First Name", module: "Students", target: "STUDENT", fieldType: "TEXT", required: true, unique: false, locked: true, inputKey: "firstName", description: "Student first / given name." },
  { key: "last_name", name: "Last Name", module: "Students", target: "STUDENT", fieldType: "TEXT", required: false, unique: false, inputKey: "lastName", description: "Student surname / family name." },
  { key: "roll_number", name: "Roll Number", module: "Students", target: "STUDENT", fieldType: "TEXT", required: false, unique: false, inputKey: "rollNumber", description: "Class-wise roll number assigned at admission." },
  { key: "gender", name: "Gender", module: "Students", target: "STUDENT", fieldType: "SELECT", required: true, unique: false, inputKey: "gender", description: "Student gender selection." },
  { key: "date_of_birth", name: "Date of Birth", module: "Students", target: "STUDENT", fieldType: "DATE", required: true, unique: false, inputKey: "dateOfBirth", description: "Student date of birth used for age and records." },
  { key: "blood_group", name: "Blood Group", module: "Students", target: "STUDENT", fieldType: "SELECT", required: false, unique: false, inputKey: "bloodGroup", description: "Medical blood group information." },
  { key: "category", name: "Category", module: "Students", target: "STUDENT", fieldType: "SELECT", required: false, unique: false, inputKey: "categoryId", description: "Student category (General, OBC, ...)." },
  { key: "house", name: "House", module: "Students", target: "STUDENT", fieldType: "SELECT", required: false, unique: false, inputKey: "houseId", description: "School house assignment." },
  { key: "religion", name: "Religion", module: "Students", target: "STUDENT", fieldType: "TEXT", required: false, unique: false, inputKey: "religion", description: "Religion of the student." },
  { key: "caste", name: "Caste", module: "Students", target: "STUDENT", fieldType: "TEXT", required: false, unique: false, inputKey: "caste", description: "Caste of the student." },
  { key: "nationality", name: "Nationality", module: "Students", target: "STUDENT", fieldType: "TEXT", required: false, unique: false, inputKey: "nationality", description: "Nationality of the student." },
  { key: "email", name: "Email", module: "Students", target: "STUDENT", fieldType: "EMAIL", required: false, unique: true, inputKey: "email", description: "Student email; becomes the portal login when provided." },
  { key: "phone", name: "Mobile Number", module: "Students", target: "STUDENT", fieldType: "PHONE", required: false, unique: false, inputKey: "mobile", description: "Primary student contact number." },
  { key: "address", name: "Current Address", module: "Students", target: "STUDENT", fieldType: "TEXT", required: false, unique: false, inputKey: "currentAddress", description: "Residential address of the student." },
  { key: "permanent_address", name: "Permanent Address", module: "Students", target: "STUDENT", fieldType: "TEXT", required: false, unique: false, inputKey: "permanentAddress", description: "Permanent address of the student." },
  { key: "father_name", name: "Father Name", module: "Students", target: "STUDENT", fieldType: "TEXT", required: false, unique: false, inputKey: "fatherName", description: "Father or primary male guardian name." },
  { key: "father_phone", name: "Father Phone", module: "Students", target: "STUDENT", fieldType: "PHONE", required: false, unique: false, inputKey: "fatherPhone", description: "Father contact number." },
  { key: "mother_name", name: "Mother Name", module: "Students", target: "STUDENT", fieldType: "TEXT", required: false, unique: false, inputKey: "motherName", description: "Mother or primary female guardian name." },
  { key: "mother_phone", name: "Mother Phone", module: "Students", target: "STUDENT", fieldType: "PHONE", required: false, unique: false, inputKey: "motherPhone", description: "Mother contact number." },
  { key: "guardian_phone", name: "Guardian Phone", module: "Students", target: "STUDENT", fieldType: "PHONE", required: false, unique: false, inputKey: "guardianPhone", description: "Guardian contact number (when guardian differs from parents)." },
  { key: "class", name: "Class", module: "Students", target: "STUDENT", fieldType: "SELECT", required: true, unique: false, locked: true, inputKey: "classSectionId", description: "Current academic class of the student." },
  { key: "section", name: "Section", module: "Students", target: "STUDENT", fieldType: "SELECT", required: true, unique: false, locked: true, inputKey: "classSectionId", description: "Current section within the class." },
  { key: "admission_date", name: "Admission Date", module: "Students", target: "STUDENT", fieldType: "DATE", required: true, unique: false, locked: true, inputKey: "admissionDate", description: "Date the student was admitted." },
  { key: "academic_session", name: "Academic Session", module: "Students", target: "STUDENT", fieldType: "SELECT", required: true, unique: false, locked: true, description: "Active academic session for enrollment." },
  { key: "photo", name: "Photo", module: "Students", target: "STUDENT", fieldType: "FILE", required: false, unique: false, inputKey: "photoUrl", serverEnforced: false, description: "Student profile photograph (enforced on the admission form)." },
  { key: "student_status", name: "Status", module: "Students", target: "STUDENT", fieldType: "SELECT", required: true, unique: false, locked: true, description: "Enrollment status such as Active or Alumni." },
  { key: "employee_id", name: "Employee ID", module: "Staff", target: "STAFF", fieldType: "TEXT", required: true, unique: true, locked: true, inputKey: "employeeNumber", description: "Unique employee number (entered or auto-generated)." },
  { key: "staff_name", name: "Staff Name", module: "Staff", target: "STAFF", fieldType: "TEXT", required: true, unique: false, locked: true, description: "Full name of the staff member." },
  { key: "designation", name: "Designation", module: "Staff", target: "STAFF", fieldType: "SELECT", required: true, unique: false, inputKey: "designationId", description: "Job designation / title." },
  { key: "department", name: "Department", module: "Staff", target: "STAFF", fieldType: "SELECT", required: false, unique: false, inputKey: "departmentId", description: "Department assignment for the staff." },
  { key: "joining_date", name: "Joining Date", module: "Staff", target: "STAFF", fieldType: "DATE", required: true, unique: false, locked: true, inputKey: "joiningDate", description: "Date the staff member joined." },
  { key: "basic_salary", name: "Basic Salary", module: "Staff", target: "STAFF", fieldType: "NUMBER", required: true, unique: false, locked: true, inputKey: "basicSalary", description: "Basic salary amount used in payroll." },
  { key: "gender", name: "Gender", module: "Staff", target: "STAFF", fieldType: "SELECT", required: false, unique: false, inputKey: "gender", description: "Staff gender." },
  { key: "date_of_birth", name: "Date of Birth", module: "Staff", target: "STAFF", fieldType: "DATE", required: false, unique: false, inputKey: "dateOfBirth", description: "Staff date of birth." },
  { key: "phone", name: "Phone", module: "Staff", target: "STAFF", fieldType: "PHONE", required: false, unique: false, inputKey: "phone", description: "Primary staff contact number." },
  { key: "emergency_contact", name: "Emergency Contact", module: "Staff", target: "STAFF", fieldType: "PHONE", required: false, unique: false, inputKey: "emergencyContact", description: "Emergency contact number." },
  { key: "address", name: "Current Address", module: "Staff", target: "STAFF", fieldType: "TEXT", required: false, unique: false, inputKey: "address", description: "Residential address of the staff member." },
  { key: "epf_number", name: "EPF Number", module: "Staff", target: "STAFF", fieldType: "TEXT", required: false, unique: false, inputKey: "epfNumber", description: "Employee provident fund number." },
  { key: "bank_account", name: "Bank Account", module: "Staff", target: "STAFF", fieldType: "TEXT", required: false, unique: false, inputKey: "bankAccountNumber", description: "Bank account number for salary credit." },
  { key: "application_number", name: "Application Number", module: "Admission", target: "ADMISSION", fieldType: "TEXT", required: true, unique: true, locked: true, description: "Online admission application reference." },
  { key: "applied_class", name: "Applied Class", module: "Admission", target: "ADMISSION", fieldType: "SELECT", required: false, unique: false, locked: true, description: "Class the applicant is applying for." },
  { key: "fee_invoice_number", name: "Fee Invoice Number", module: "Fees", target: "STUDENT", fieldType: "TEXT", required: true, unique: true, locked: true, description: "System-generated fee invoice reference." },
  { key: "payment_mode", name: "Payment Mode", module: "Fees", target: "STUDENT", fieldType: "SELECT", required: true, unique: false, locked: true, description: "Mode of fee payment such as cash or online." },
  { key: "receipt_number", name: "Receipt Number", module: "Fees", target: "STUDENT", fieldType: "TEXT", required: true, unique: true, locked: true, description: "Receipt number issued after payment." },
  { key: "attendance_date", name: "Attendance Date", module: "Attendance", target: "STUDENT", fieldType: "DATE", required: true, unique: false, locked: true, description: "Date for which attendance is marked." },
];

type ResolvedSystemField = CatalogField & { isEnabled: boolean; isRequired: boolean };

async function resolveCatalog(tenantId: string, target?: CustomFieldTarget) {
  const overrides = await prisma.systemFieldSetting.findMany({
    where: tenantScope(tenantId, target ? { target } : {}),
  });
  const overrideMap = new Map(overrides.map((row) => [`${row.target}:${row.fieldKey}`, row]));
  return CATALOG.filter((item) => !target || item.target === target).map(
    (item): ResolvedSystemField => {
      if (item.locked) return { ...item, isEnabled: true, isRequired: item.required };
      const override = overrideMap.get(`${item.target}:${item.key}`);
      const isEnabled = override?.isEnabled ?? true;
      return { ...item, isEnabled, isRequired: isEnabled && (override?.isRequired ?? item.required) };
    },
  );
}

export async function getSystemFieldsSetup(tenantId: string) {
  const resolved = await resolveCatalog(tenantId);
  const fields = resolved.map((item, index) => ({
    id: `${item.target}:${item.key}`,
    index: index + 1,
    key: item.key,
    name: item.name,
    module: item.module,
    target: item.target,
    fieldType: item.fieldType,
    required: item.isRequired,
    defaultRequired: item.required,
    isEnabled: item.isEnabled,
    unique: item.unique,
    status: item.isEnabled ? "ACTIVE" : "INACTIVE",
    description: item.description,
    locked: Boolean(item.locked),
    readOnly: Boolean(item.locked),
    inUse: item.isEnabled,
  }));

  return {
    fields,
    modules: [...new Set(CATALOG.map((item) => item.module))],
    fieldTypes: [...new Set(CATALOG.map((item) => item.fieldType))],
    stats: {
      total: fields.length,
      inUse: fields.filter((item) => item.inUse).length,
      required: fields.filter((item) => item.required).length,
      readOnly: fields.filter((item) => item.readOnly).length,
    },
  };
}

export async function updateSystemFieldSetting(
  tenantId: string,
  fieldKey: string,
  input: { target: CustomFieldTarget; isEnabled: boolean; isRequired: boolean },
) {
  const item = CATALOG.find((row) => row.target === input.target && row.key === fieldKey);
  if (!item) throw new AppError(404, "System field not found", "SYSTEM_FIELD_NOT_FOUND");
  if (item.locked) {
    throw new AppError(400, `${item.name} is a core field and cannot be changed`, "SYSTEM_FIELD_LOCKED");
  }
  const data = {
    label: item.name,
    isEnabled: input.isEnabled,
    isRequired: input.isEnabled && input.isRequired,
  };
  await prisma.systemFieldSetting.upsert({
    where: { tenantId_target_fieldKey: { tenantId, target: input.target, fieldKey } },
    create: { tenantId, target: input.target, fieldKey, ...data },
    update: data,
  });
  return getSystemFieldsSetup(tenantId);
}

/** System field flags + active custom fields that drive the student / staff forms. */
export async function getFormFieldConfig(tenantId: string, target: CustomFieldTarget) {
  const [resolved, customFields] = await Promise.all([
    resolveCatalog(tenantId, target),
    prisma.customField.findMany({
      where: tenantScope(tenantId, { target, isActive: true }),
      orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
      select: { id: true, key: true, label: true, type: true, options: true, isRequired: true, sortOrder: true },
    }),
  ]);
  return {
    systemFields: resolved
      .filter((item) => item.inputKey)
      .map((item) => ({
        key: item.key,
        inputKey: item.inputKey!,
        label: item.name,
        isEnabled: item.isEnabled,
        isRequired: item.isRequired,
        locked: Boolean(item.locked),
      })),
    customFields,
  };
}

function isBlank(value: unknown) {
  return value === undefined || value === null || (typeof value === "string" && !value.trim());
}

/**
 * Labels of tenant-required system fields missing from `input`. On update only keys present
 * in the payload are checked, so partial updates are not blocked by untouched fields.
 */
export async function findMissingRequiredSystemFields(
  tenantId: string,
  target: CustomFieldTarget,
  input: Record<string, unknown>,
  mode: "create" | "update",
) {
  const resolved = await resolveCatalog(tenantId, target);
  const missing: string[] = [];
  for (const item of resolved) {
    if (item.locked || !item.inputKey || item.serverEnforced === false || !item.isRequired) continue;
    if (mode === "update" && !(item.inputKey in input && input[item.inputKey] !== undefined)) continue;
    if (isBlank(input[item.inputKey])) missing.push(item.name);
  }
  return missing;
}
