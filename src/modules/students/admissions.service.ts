import {
  CustomFieldTarget,
  OnlineAdmissionStatus,
  type Gender,
  type Prisma,
} from "@prisma/client";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import { tenantScope } from "../../lib/tenant-scope.js";
import { listActiveCustomFields } from "../erp/custom-field-values.js";
import { createStudent } from "./students.service.js";
import { queueTrigger } from "../notifications/trigger-dispatcher.js";

function asJson(value: unknown): Prisma.InputJsonValue | undefined {
  if (value === undefined || value === null) return undefined;
  return value as Prisma.InputJsonValue;
}

export async function getPublicAdmissionForm(tenantSlug: string) {
  const tenant = await prisma.tenant.findUnique({
    where: { slug: tenantSlug.toLowerCase() },
    include: { setting: true },
  });
  if (!tenant || tenant.status !== "ACTIVE") {
    throw new AppError(404, "Institution not found", "TENANT_NOT_FOUND");
  }
  if (!tenant.setting?.onlineAdmission) {
    throw new AppError(403, "Online admission is disabled for this institution", "ADMISSION_DISABLED");
  }
  const [currentSession, classSections, customFields] = await Promise.all([
    prisma.academicSession.findFirst({
      where: tenantScope(tenant.id, { isCurrent: true }),
    }),
    prisma.classSection.findMany({
      where: tenantScope(tenant.id, { academicSession: { isCurrent: true } }),
      include: { academicClass: true, section: true },
      orderBy: [{ academicClass: { sortOrder: "asc" } }, { section: { name: "asc" } }],
    }),
    prisma.customField.findMany({
      where: tenantScope(tenant.id, { target: CustomFieldTarget.ADMISSION, isActive: true }),
      orderBy: { sortOrder: "asc" },
    }),
  ]);
  let admissionFeeType: { id: string; name: string } | null = null;
  if (tenant.setting.onlineAdmissionRequirePayment && tenant.setting.onlineAdmissionFeeTypeId) {
    admissionFeeType = await prisma.feeType.findFirst({
      where: tenantScope(tenant.id, {
        id: tenant.setting.onlineAdmissionFeeTypeId,
        isActive: true,
      }),
      select: { id: true, name: true },
    });
  }

  return {
    tenant: {
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      branding: tenant.branding,
      type: tenant.type,
    },
    currentSession,
    classSections: classSections.map((item) => ({
      id: item.id,
      label: `${item.academicClass.name} - ${item.section.name}`,
    })),
    customFields: customFields.map((field) => ({
      key: field.key,
      label: field.label,
      type: field.type,
      options: field.options,
      isRequired: field.isRequired,
    })),
    payment: {
      required: Boolean(tenant.setting.onlineAdmissionRequirePayment),
      feeType: admissionFeeType,
    },
  };
}

export async function submitPublicAdmission(
  tenantSlug: string,
  input: {
    firstName: string;
    lastName?: string | null;
    gender?: Gender | null;
    dateOfBirth?: Date | null;
    mobile?: string | null;
    email?: string | null;
    fatherName?: string | null;
    motherName?: string | null;
    guardianPhone?: string | null;
    currentAddress?: string | null;
    classSectionId?: string | null;
    payload?: Record<string, unknown>;
  },
) {
  const form = await getPublicAdmissionForm(tenantSlug);
  if (input.classSectionId && !form.classSections.some((item) => item.id === input.classSectionId)) {
    throw new AppError(400, "Invalid preferred class", "INVALID_CLASS_SECTION");
  }
  const application = await prisma.onlineAdmissionApplication.create({
    data: {
      tenantId: form.tenant.id,
      academicSessionId: form.currentSession?.id ?? null,
      classSectionId: input.classSectionId ?? null,
      firstName: input.firstName.trim(),
      lastName: input.lastName?.trim() || null,
      gender: input.gender ?? null,
      dateOfBirth: input.dateOfBirth ?? null,
      mobile: input.mobile?.trim() || null,
      email: input.email?.trim().toLowerCase() || null,
      fatherName: input.fatherName?.trim() || null,
      motherName: input.motherName?.trim() || null,
      guardianPhone: input.guardianPhone?.trim() || null,
      currentAddress: input.currentAddress?.trim() || null,
      payload: asJson(input.payload),
    },
  });
  const classLabel = form.classSections.find((item) => item.id === application.classSectionId)?.label ?? "";
  queueTrigger(form.tenant.id, "admission_received", {
    audience: { contacts: [applicantContact(application)] },
    vars: { class: classLabel, class_section: classLabel },
    detail: `Online admission: ${application.firstName}`,
  });
  return application;
}

function applicantContact(application: {
  firstName: string;
  lastName: string | null;
  fatherName: string | null;
  email: string | null;
  mobile: string | null;
  guardianPhone: string | null;
}) {
  const studentName = [application.firstName, application.lastName].filter(Boolean).join(" ");
  return {
    name: application.fatherName || studentName,
    email: application.email,
    phone: application.guardianPhone || application.mobile,
    vars: { student_name: studentName, first_name: application.firstName, parent_name: application.fatherName ?? "" },
  };
}

export async function listOnlineAdmissions(tenantId: string, status?: OnlineAdmissionStatus) {
  return prisma.onlineAdmissionApplication.findMany({
    where: tenantScope(tenantId, { status }),
    include: {
      classSection: { include: { academicClass: true, section: true } },
      student: { select: { id: true, admissionNumber: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
}

/** Reserved Student.customFields key holding the raw online-admission answers. */
const ADMISSION_ANSWERS_KEY = "_admission";

/**
 * Maps answers of ADMISSION custom fields onto STUDENT custom fields with the same key
 * (or the same label, case-insensitive) and keeps every raw answer with its label.
 */
async function mapAdmissionAnswers(tenantId: string, payload: Prisma.JsonValue | null) {
  const studentValues: Record<string, unknown> = {};
  const raw: Record<string, { label: string; value: string | number | boolean }> = {};
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return { studentValues, raw };
  const [admissionFields, studentFields] = await Promise.all([
    prisma.customField.findMany({
      where: tenantScope(tenantId, { target: CustomFieldTarget.ADMISSION }),
      select: { key: true, label: true },
    }),
    listActiveCustomFields(tenantId, CustomFieldTarget.STUDENT),
  ]);
  const admissionByKey = new Map(admissionFields.map((field) => [field.key, field]));
  const studentByKey = new Map(studentFields.map((field) => [field.key, field]));
  const studentByLabel = new Map(studentFields.map((field) => [field.label.trim().toLowerCase(), field]));
  for (const [key, answer] of Object.entries(payload)) {
    if (answer === null || answer === undefined || answer === "") continue;
    const value =
      typeof answer === "string" || typeof answer === "number" || typeof answer === "boolean"
        ? answer
        : JSON.stringify(answer);
    const label = admissionByKey.get(key)?.label ?? key;
    raw[key] = { label, value };
    const studentField = studentByKey.get(key) ?? studentByLabel.get(label.trim().toLowerCase());
    if (studentField) studentValues[studentField.key] = value;
  }
  return { studentValues, raw };
}

export async function acceptOnlineAdmission(
  tenantId: string,
  applicationId: string,
  reviewerId: string,
  input: { note?: string | null; classSectionId?: string },
) {
  const application = await prisma.onlineAdmissionApplication.findFirst({
    where: tenantScope(tenantId, { id: applicationId }),
  });
  if (!application) throw new AppError(404, "Application not found", "ADMISSION_NOT_FOUND");
  if (application.status !== OnlineAdmissionStatus.PENDING) {
    throw new AppError(409, "Application already reviewed", "ADMISSION_REVIEWED");
  }
  const classSectionId = input.classSectionId ?? application.classSectionId;
  if (!classSectionId) {
    throw new AppError(400, "Class section is required to accept admission", "CLASS_REQUIRED");
  }
  const answers = await mapAdmissionAnswers(tenantId, application.payload);
  const student = await createStudent(
    tenantId,
    {
      firstName: application.firstName,
      lastName: application.lastName,
      gender: application.gender,
      dateOfBirth: application.dateOfBirth,
      mobile: application.mobile,
      email: application.email,
      fatherName: application.fatherName,
      motherName: application.motherName,
      guardianPhone: application.guardianPhone,
      currentAddress: application.currentAddress,
      admissionDate: new Date(),
      classSectionId,
      customFields: answers.studentValues,
    },
    { lenient: true },
  );
  if (Object.keys(answers.raw).length) {
    const current =
      student.customFields && typeof student.customFields === "object" && !Array.isArray(student.customFields)
        ? (student.customFields as Prisma.JsonObject)
        : {};
    await prisma.student.update({
      where: { id: student.id },
      data: {
        customFields: {
          ...current,
          [ADMISSION_ANSWERS_KEY]: {
            applicationId: application.id,
            submittedAt: application.createdAt.toISOString(),
            answers: answers.raw,
          },
        },
      },
    });
  }
  const accepted = await prisma.onlineAdmissionApplication.update({
    where: { id: application.id },
    data: {
      status: OnlineAdmissionStatus.ACCEPTED,
      reviewNote: input.note?.trim() || null,
      reviewedById: reviewerId,
      studentId: student.id,
      classSectionId,
    },
    include: { student: true },
  });
  queueTrigger(tenantId, "admission_approved", {
    audience: { studentIds: [student.id] },
    vars: { status: "Approved", reason: input.note?.trim() || "" },
    actorUserId: reviewerId,
    detail: `Admission approved: ${application.firstName}`,
  });
  return accepted;
}

export async function rejectOnlineAdmission(
  tenantId: string,
  applicationId: string,
  reviewerId: string,
  note?: string | null,
) {
  const application = await prisma.onlineAdmissionApplication.findFirst({
    where: tenantScope(tenantId, { id: applicationId }),
  });
  if (!application) throw new AppError(404, "Application not found", "ADMISSION_NOT_FOUND");
  if (application.status !== OnlineAdmissionStatus.PENDING) {
    throw new AppError(409, "Application already reviewed", "ADMISSION_REVIEWED");
  }
  const rejected = await prisma.onlineAdmissionApplication.update({
    where: { id: application.id },
    data: {
      status: OnlineAdmissionStatus.REJECTED,
      reviewNote: note?.trim() || null,
      reviewedById: reviewerId,
    },
  });
  queueTrigger(tenantId, "admission_rejected", {
    audience: { contacts: [applicantContact(application)] },
    vars: { status: "Not approved", reason: note?.trim() || "" },
    actorUserId: reviewerId,
    detail: `Admission rejected: ${application.firstName}`,
  });
  return rejected;
}
