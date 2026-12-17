import {
  type AdmissionType,
  CustomFieldTarget,
  EnrollmentStatus,
  FeeAssignmentStatus,
  type Gender,
  type Prisma,
  type StudentStatus,
  TenantType,
} from "@prisma/client";
import bcrypt from "bcryptjs";
import path from "node:path";
import { randomInt } from "node:crypto";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import { ensureTenantRoles } from "../../lib/tenant-bootstrap.js";
import { tenantScope } from "../../lib/tenant-scope.js";
import { persistAvatarUpload } from "../../lib/uploads.js";
import {
  listActiveCustomFields,
  prepareCustomFieldValues,
  throwIfMissingRequired,
} from "../erp/custom-field-values.js";
import {
  findMissingRequiredSystemFields,
  getFormFieldConfig,
} from "../erp/system-fields.service.js";

interface StudentInput {
  admissionNumber?: string;
  firstName: string;
  lastName?: string | null;
  gender?: Gender | null;
  dateOfBirth?: Date | null;
  categoryId?: string | null;
  houseId?: string | null;
  religion?: string | null;
  caste?: string | null;
  mobile?: string | null;
  email?: string | null;
  admissionDate: Date;
  photoUrl?: string | null;
  bloodGroup?: string | null;
  height?: number | null;
  weight?: number | null;
  currentAddress?: string | null;
  permanentAddress?: string | null;
  fatherName?: string | null;
  fatherPhone?: string | null;
  fatherEmail?: string | null;
  fatherOccupation?: string | null;
  motherName?: string | null;
  motherPhone?: string | null;
  motherEmail?: string | null;
  motherOccupation?: string | null;
  guardianName?: string | null;
  guardianRelation?: string | null;
  guardianPhone?: string | null;
  guardianEmail?: string | null;
  guardianOccupation?: string | null;
  nationality?: string | null;
  admissionType?: AdmissionType;
  rteEnabled?: boolean;
  rteSchemeName?: string | null;
  rteCertificateNo?: string | null;
  transportOptIn?: boolean;
  transportRoute?: string | null;
  hostelOptIn?: boolean;
  hostelRoom?: string | null;
  additionalNotes?: string | null;
  classSectionId: string;
  rollNumber?: string | null;
  customFields?: Record<string, unknown>;
}

interface UpdateStudentInput extends Omit<Partial<StudentInput>, "classSectionId" | "rollNumber"> {
  status?: StudentStatus;
  disabledReason?: string | null;
}

const studentInclude = {
  category: true,
  house: true,
  enrollments: {
    include: {
      academicSession: true,
      classSection: {
        include: { academicClass: true, section: true },
      },
    },
    orderBy: { enrolledAt: "desc" as const },
  },
} as const;

export async function getStudentSetup(tenantId: string) {
  const [categories, houses, disableReasons, currentSession, classSections, fieldConfig] = await Promise.all([
    prisma.studentCategory.findMany({
      where: tenantScope(tenantId, {}),
      orderBy: { name: "asc" },
    }),
    prisma.studentHouse.findMany({
      where: tenantScope(tenantId, {}),
      orderBy: { name: "asc" },
    }),
    prisma.disableReason.findMany({
      where: tenantScope(tenantId, {}),
      orderBy: { name: "asc" },
    }),
    prisma.academicSession.findFirst({
      where: tenantScope(tenantId, { isCurrent: true }),
    }),
    prisma.classSection.findMany({
      where: tenantScope(tenantId, { academicSession: { isCurrent: true } }),
      include: { academicClass: true, section: true },
      orderBy: [
        { academicClass: { sortOrder: "asc" } },
        { section: { name: "asc" } },
      ],
    }),
    getFormFieldConfig(tenantId, CustomFieldTarget.STUDENT),
  ]);
  return { categories, houses, disableReasons, currentSession, classSections, fieldConfig };
}

export async function listStudents(
  tenantId: string,
  query: {
    search?: string;
    status?: StudentStatus;
    classSectionId?: string;
    multiClass?: boolean;
    page: number;
    limit: number;
  },
) {
  let multiClassIds: string[] | undefined;
  if (query.multiClass) {
    const groups = await prisma.studentEnrollment.groupBy({
      by: ["studentId", "academicSessionId"],
      where: { tenantId, status: EnrollmentStatus.ACTIVE },
      having: { studentId: { _count: { gt: 1 } } },
    });
    multiClassIds = [...new Set(groups.map((row) => row.studentId))];
  }
  const where = tenantScope(tenantId, {
    status: query.status,
    ...(multiClassIds ? { id: { in: multiClassIds } } : {}),
    enrollments: query.classSectionId
      ? { some: { classSectionId: query.classSectionId, status: EnrollmentStatus.ACTIVE } }
      : undefined,
    OR: query.search
      ? [
          { admissionNumber: { contains: query.search, mode: "insensitive" as const } },
          { firstName: { contains: query.search, mode: "insensitive" as const } },
          { lastName: { contains: query.search, mode: "insensitive" as const } },
          { email: { contains: query.search, mode: "insensitive" as const } },
          { mobile: { contains: query.search } },
        ]
      : undefined,
  });
  const [items, total] = await Promise.all([
    prisma.student.findMany({
      where,
      include: studentInclude,
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.student.count({ where }),
  ]);
  return { items, total, page: query.page, limit: query.limit };
}

async function validateStudentReferences(
  tenantId: string,
  input: { categoryId?: string | null; houseId?: string | null },
) {
  const [category, house] = await Promise.all([
    input.categoryId
      ? prisma.studentCategory.findFirst({
          where: tenantScope(tenantId, { id: input.categoryId }),
        })
      : Promise.resolve(true),
    input.houseId
      ? prisma.studentHouse.findFirst({
          where: tenantScope(tenantId, { id: input.houseId }),
        })
      : Promise.resolve(true),
  ]);
  if (!category || !house) {
    throw new AppError(400, "Category or house is invalid", "INVALID_STUDENT_REFERENCE");
  }
}

function normalizeLoginEmail(value?: string | null) {
  const email = value?.trim().toLowerCase();
  return email && email.includes("@") ? email : null;
}

function generateTempPassword(prefix: "Stu" | "Par") {
  return `${prefix}@${randomInt(100000, 999999)}`;
}

async function resolveTenantRoleId(
  tx: Prisma.TransactionClient,
  tenantId: string,
  code: "STUDENT" | "PARENT",
) {
  let role = await tx.role.findFirst({
    where: { tenantId, code },
    select: { id: true },
  });
  if (!role) {
    await ensureTenantRoles(tenantId, tx);
    role = await tx.role.findFirst({
      where: { tenantId, code },
      select: { id: true },
    });
  }
  if (!role) {
    throw new AppError(500, `${code} role is missing for this institute`, "ROLE_MISSING");
  }
  return role.id;
}

export type PortalCredential = {
  email: string;
  password: string;
  role: "STUDENT" | "PARENT";
  relation?: string | null;
  created: boolean;
};

/** `lenient` (accepted online admissions) skips required-field checks and drops invalid custom values. */
export async function createStudent(
  tenantId: string,
  input: StudentInput,
  options: { lenient?: boolean } = {},
) {
  const [missingSystem, preparedCustom] = await Promise.all([
    options.lenient
      ? Promise.resolve([] as string[])
      : findMissingRequiredSystemFields(
          tenantId,
          CustomFieldTarget.STUDENT,
          input as unknown as Record<string, unknown>,
          "create",
        ),
    prepareCustomFieldValues(tenantId, CustomFieldTarget.STUDENT, input.customFields, {
      mode: "create",
      lenient: options.lenient,
    }),
  ]);
  throwIfMissingRequired([...missingSystem, ...preparedCustom.missing]);
  await validateStudentReferences(tenantId, input);
  const classSection = await prisma.classSection.findFirst({
    where: tenantScope(tenantId, { id: input.classSectionId }),
  });
  if (!classSection) {
    throw new AppError(400, "Class section is invalid", "INVALID_CLASS_SECTION");
  }

  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { slug: true },
  });
  if (!tenant) throw new AppError(404, "Tenant not found", "TENANT_NOT_FOUND");

  return prisma.$transaction(async (tx) => {
    let admissionNumber = input.admissionNumber?.trim();
    if (!admissionNumber) {
      const currentSetting = await tx.tenantSetting.findUnique({ where: { tenantId } });
      if (!currentSetting?.autoAdmissionNumber) {
        throw new AppError(
          400,
          "Admission number is required unless auto numbering is enabled",
          "ADMISSION_NUMBER_REQUIRED",
        );
      }
      const setting = await tx.tenantSetting.update({
        where: { tenantId },
        data: { nextAdmissionNumber: { increment: 1 } },
      });
      const sequence = setting.nextAdmissionNumber - 1;
      const digits = Math.max(1, setting.admissionNumberDigits ?? 5);
      admissionNumber = `${setting.admissionPrefix ?? ""}${String(sequence).padStart(digits, "0")}`;
    }

    const studentEmail =
      normalizeLoginEmail(input.email) ??
      `stu.${admissionNumber.toLowerCase().replace(/[^a-z0-9]+/g, "")}@${tenant.slug}.local`;

    const fatherEmail = normalizeLoginEmail(input.fatherEmail);
    const motherEmail = normalizeLoginEmail(input.motherEmail);
    const guardianEmail = normalizeLoginEmail(input.guardianEmail);
    const parentEmailCandidate = fatherEmail ?? motherEmail ?? guardianEmail;
    const parentEmail =
      parentEmailCandidate && parentEmailCandidate !== studentEmail ? parentEmailCandidate : null;
    const parentRelation = fatherEmail
      ? "Father"
      : motherEmail
        ? "Mother"
        : input.guardianRelation?.trim() || "Guardian";
    const parentFullName = (
      (fatherEmail && input.fatherName) ||
      (motherEmail && input.motherName) ||
      input.guardianName ||
      "Parent Account"
    ).trim();
    const parentFirstName = parentFullName.split(/\s+/)[0] || "Parent";
    const parentLastName = parentFullName.split(/\s+/).slice(1).join(" ") || "Account";

    const credentials: PortalCredential[] = [];
    const studentPassword = generateTempPassword("Stu");
    const studentRoleId = await resolveTenantRoleId(tx, tenantId, "STUDENT");

    const existingStudentUser = await tx.user.findFirst({
      where: tenantScope(tenantId, { email: studentEmail }),
      select: { id: true },
    });
    if (existingStudentUser) {
      throw new AppError(
        409,
        `Student login email already exists: ${studentEmail}`,
        "STUDENT_LOGIN_EXISTS",
      );
    }

    const studentUser = await tx.user.create({
      data: {
        tenantId,
        email: studentEmail,
        passwordHash: await bcrypt.hash(studentPassword, 12),
        firstName: input.firstName.trim(),
        lastName: input.lastName?.trim() || "Student",
        phone: input.mobile?.trim() || null,
        roles: {
          create: [{ roleId: studentRoleId, tenantId }],
        },
      },
      select: { id: true, email: true },
    });
    credentials.push({
      email: studentUser.email,
      password: studentPassword,
      role: "STUDENT",
      created: true,
    });

    let parentUserId: string | null = null;
    if (parentEmail) {
      const parentRoleId = await resolveTenantRoleId(tx, tenantId, "PARENT");
      const existingParent = await tx.user.findFirst({
        where: tenantScope(tenantId, { email: parentEmail }),
        select: {
          id: true,
          email: true,
          roles: { include: { role: { select: { code: true } } } },
        },
      });

      if (existingParent) {
        const isParent = existingParent.roles.some((item) => item.role.code === "PARENT");
        if (!isParent) {
          throw new AppError(
            409,
            `Parent email is already used by a non-parent account: ${parentEmail}`,
            "PARENT_EMAIL_CONFLICT",
          );
        }
        parentUserId = existingParent.id;
        credentials.push({
          email: existingParent.email,
          password: "(existing account — use current password)",
          role: "PARENT",
          relation: parentRelation,
          created: false,
        });
      } else {
        const parentPassword = generateTempPassword("Par");
        const parentUser = await tx.user.create({
          data: {
            tenantId,
            email: parentEmail,
            passwordHash: await bcrypt.hash(parentPassword, 12),
            firstName: parentFirstName,
            lastName: parentLastName,
            phone:
              (fatherEmail && input.fatherPhone) ||
              (motherEmail && input.motherPhone) ||
              input.guardianPhone ||
              null,
            roles: {
              create: [{ roleId: parentRoleId, tenantId }],
            },
          },
          select: { id: true, email: true },
        });
        parentUserId = parentUser.id;
        credentials.push({
          email: parentUser.email,
          password: parentPassword,
          role: "PARENT",
          relation: parentRelation,
          created: true,
        });
      }
    }

    const student = await tx.student.create({
      data: {
        tenantId,
        userId: studentUser.id,
        admissionNumber,
        firstName: input.firstName,
        lastName: input.lastName,
        gender: input.gender,
        dateOfBirth: input.dateOfBirth,
        categoryId: input.categoryId,
        houseId: input.houseId,
        religion: input.religion,
        caste: input.caste,
        mobile: input.mobile,
        email: normalizeLoginEmail(input.email) ?? studentEmail,
        admissionDate: input.admissionDate,
        photoUrl: input.photoUrl,
        bloodGroup: input.bloodGroup,
        height: input.height,
        weight: input.weight,
        currentAddress: input.currentAddress,
        permanentAddress: input.permanentAddress,
        fatherName: input.fatherName,
        fatherPhone: input.fatherPhone,
        fatherEmail: input.fatherEmail,
        fatherOccupation: input.fatherOccupation,
        motherName: input.motherName,
        motherPhone: input.motherPhone,
        motherEmail: input.motherEmail,
        motherOccupation: input.motherOccupation,
        guardianName: input.guardianName,
        guardianRelation: input.guardianRelation,
        guardianPhone: input.guardianPhone,
        guardianEmail: input.guardianEmail,
        guardianOccupation: input.guardianOccupation,
        nationality: input.nationality,
        admissionType: input.admissionType,
        rteEnabled: input.rteEnabled,
        rteSchemeName: input.rteSchemeName,
        rteCertificateNo: input.rteCertificateNo,
        transportOptIn: input.transportOptIn,
        transportRoute: input.transportRoute,
        hostelOptIn: input.hostelOptIn,
        hostelRoom: input.hostelRoom,
        additionalNotes: input.additionalNotes,
        customFields: preparedCustom.values,
        enrollments: {
          create: {
            tenantId,
            academicSessionId: classSection.academicSessionId,
            classSectionId: classSection.id,
            rollNumber: input.rollNumber,
          },
        },
        ...(parentUserId
          ? {
              guardians: {
                create: {
                  tenantId,
                  userId: parentUserId,
                  relation: parentRelation,
                  isPrimary: true,
                },
              },
            }
          : {}),
      },
      include: studentInclude,
    });

    return { ...student, credentials };
  });
}

export async function updateStudent(tenantId: string, id: string, input: UpdateStudentInput) {
  const student = await prisma.student.findFirst({ where: tenantScope(tenantId, { id }) });
  if (!student) throw new AppError(404, "Student not found", "STUDENT_NOT_FOUND");
  const { customFields: customInput, ...fields } = input;
  const [missingSystem, preparedCustom] = await Promise.all([
    findMissingRequiredSystemFields(
      tenantId,
      CustomFieldTarget.STUDENT,
      fields as Record<string, unknown>,
      "update",
    ),
    prepareCustomFieldValues(tenantId, CustomFieldTarget.STUDENT, customInput, {
      mode: "update",
      existing: student.customFields,
    }),
  ]);
  throwIfMissingRequired([...missingSystem, ...preparedCustom.missing]);
  await validateStudentReferences(tenantId, input);
  if (input.status === "DISABLED" && !input.disabledReason?.trim()) {
    throw new AppError(400, "Disable reason is required", "DISABLE_REASON_REQUIRED");
  }

  const normalizedEmail =
    input.email === undefined ? undefined : input.email?.trim().toLowerCase() || null;

  if (normalizedEmail && student.userId) {
    const conflict = await prisma.user.findFirst({
      where: tenantScope(tenantId, {
        email: normalizedEmail,
        id: { not: student.userId },
      }),
      select: { id: true },
    });
    if (conflict) {
      throw new AppError(
        409,
        `Login email already in use: ${normalizedEmail}`,
        "STUDENT_LOGIN_EXISTS",
      );
    }
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.student.update({
      where: { id },
      data: {
        ...fields,
        email: normalizedEmail,
        disabledReason: input.status === "ACTIVE" ? null : input.disabledReason,
        ...(preparedCustom.values ? { customFields: preparedCustom.values } : {}),
      },
      include: studentInclude,
    });

    if (student.userId) {
      await tx.user.update({
        where: { id: student.userId },
        data: {
          ...(input.firstName !== undefined ? { firstName: input.firstName.trim() } : {}),
          ...(input.lastName !== undefined ? { lastName: input.lastName?.trim() || "" } : {}),
          ...(input.mobile !== undefined ? { phone: input.mobile?.trim() || null } : {}),
          ...(normalizedEmail ? { email: normalizedEmail } : {}),
        },
      });
    }

    return updated;
  });
}

export async function addEnrollment(
  tenantId: string,
  studentId: string,
  input: { classSectionId: string; rollNumber?: string | null },
) {
  const [student, classSection, tenant] = await Promise.all([
    prisma.student.findFirst({ where: tenantScope(tenantId, { id: studentId }) }),
    prisma.classSection.findFirst({
      where: tenantScope(tenantId, { id: input.classSectionId }),
    }),
    prisma.tenant.findUnique({ where: { id: tenantId } }),
  ]);
  if (!student || !classSection) {
    throw new AppError(404, "Student or class section not found", "ENROLLMENT_REFERENCE");
  }
  if (tenant?.type !== TenantType.COACHING_CENTER) {
    const existing = await prisma.studentEnrollment.findFirst({
      where: tenantScope(tenantId, {
        studentId,
        academicSessionId: classSection.academicSessionId,
        status: EnrollmentStatus.ACTIVE,
      }),
    });
    if (existing) {
      throw new AppError(
        409,
        "Only coaching centers can enroll a student in multiple classes per session",
        "MULTI_CLASS_NOT_ALLOWED",
      );
    }
  }
  const include = {
    academicSession: true,
    classSection: { include: { academicClass: true, section: true } },
  } as const;
  const previous = await prisma.studentEnrollment.findFirst({
    where: tenantScope(tenantId, { studentId, classSectionId: classSection.id }),
  });
  if (previous) {
    if (previous.status === EnrollmentStatus.ACTIVE) {
      throw new AppError(409, "Student is already enrolled in this class section", "ALREADY_ENROLLED");
    }
    return prisma.studentEnrollment.update({
      where: { id: previous.id },
      data: { status: EnrollmentStatus.ACTIVE, rollNumber: input.rollNumber ?? previous.rollNumber },
      include,
    });
  }
  return prisma.studentEnrollment.create({
    data: {
      tenantId,
      studentId,
      academicSessionId: classSection.academicSessionId,
      classSectionId: classSection.id,
      rollNumber: input.rollNumber,
    },
    include,
  });
}

export async function removeEnrollment(tenantId: string, studentId: string, enrollmentId: string) {
  const enrollment = await prisma.studentEnrollment.findFirst({
    where: tenantScope(tenantId, { id: enrollmentId, studentId }),
  });
  if (!enrollment) throw new AppError(404, "Enrollment not found", "ENROLLMENT_NOT_FOUND");
  if (enrollment.status !== EnrollmentStatus.ACTIVE) {
    throw new AppError(409, "Enrollment is not active", "ENROLLMENT_NOT_ACTIVE");
  }
  const otherActive = await prisma.studentEnrollment.count({
    where: tenantScope(tenantId, {
      studentId,
      academicSessionId: enrollment.academicSessionId,
      status: EnrollmentStatus.ACTIVE,
      id: { not: enrollmentId },
    }),
  });
  if (!otherActive) {
    throw new AppError(
      409,
      "This is the student's only class this session; transfer or withdraw the student instead",
      "LAST_ENROLLMENT",
    );
  }
  const [payments, attendance, exams, submissions] = await Promise.all([
    prisma.feePaymentItem.count({ where: { assignment: { studentEnrollmentId: enrollmentId } } }),
    prisma.attendanceRecord.count({ where: { studentEnrollmentId: enrollmentId } }),
    prisma.examStudent.count({ where: { studentEnrollmentId: enrollmentId } }),
    prisma.homeworkSubmission.count({ where: { studentEnrollmentId: enrollmentId } }),
  ]);
  if (payments || attendance || exams || submissions) {
    // History (fees, attendance, marks, submissions) hangs off the enrollment, so keep the row.
    await prisma.$transaction([
      prisma.studentEnrollment.update({
        where: { id: enrollmentId },
        data: { status: EnrollmentStatus.WITHDRAWN },
      }),
      prisma.studentFeeAssignment.updateMany({
        where: {
          tenantId,
          studentEnrollmentId: enrollmentId,
          status: FeeAssignmentStatus.ACTIVE,
          paymentItems: { none: {} },
        },
        data: { status: FeeAssignmentStatus.CANCELLED },
      }),
    ]);
    return { removed: false, withdrawn: true };
  }
  await prisma.studentEnrollment.delete({ where: { id: enrollmentId } });
  return { removed: true, withdrawn: false };
}

export async function deleteStudentMaster(
  tenantId: string,
  resource: "categories" | "houses" | "disable-reasons",
  id: string,
) {
  if (resource === "categories") {
    const result = await prisma.studentCategory.deleteMany({ where: tenantScope(tenantId, { id }) });
    if (!result.count) throw new AppError(404, "Record not found", "RECORD_NOT_FOUND");
    return;
  }
  if (resource === "houses") {
    const result = await prisma.studentHouse.deleteMany({ where: tenantScope(tenantId, { id }) });
    if (!result.count) throw new AppError(404, "Record not found", "RECORD_NOT_FOUND");
    return;
  }
  const result = await prisma.disableReason.deleteMany({ where: tenantScope(tenantId, { id }) });
  if (!result.count) throw new AppError(404, "Record not found", "RECORD_NOT_FOUND");
}

export async function getStudentDetail(tenantId: string, id: string) {
  const student = await prisma.student.findFirst({
    where: tenantScope(tenantId, { id }),
    include: {
      ...studentInclude,
      documents: {
        where: { deletedAt: null },
        include: { folder: true },
        orderBy: { createdAt: "desc" },
        take: 50,
      },
    },
  });
  if (!student) throw new AppError(404, "Student not found", "STUDENT_NOT_FOUND");

  const siblings = student.siblingGroupId
    ? await prisma.student.findMany({
        where: tenantScope(tenantId, {
          siblingGroupId: student.siblingGroupId,
          id: { not: student.id },
        }),
        select: {
          id: true,
          admissionNumber: true,
          firstName: true,
          lastName: true,
          status: true,
        },
        orderBy: { firstName: "asc" },
      })
    : [];

  const currentSession = await prisma.academicSession.findFirst({
    where: tenantScope(tenantId, { isCurrent: true }),
  });
  let fees: unknown = null;
  try {
    const { listStudentFees } = await import("../fees/fees.service.js");
    fees = await listStudentFees(tenantId, id, currentSession?.id);
  } catch {
    fees = null;
  }

  return { ...student, siblings, fees };
}

export async function deleteStudents(tenantId: string, ids: string[]) {
  const unique = [...new Set(ids)];
  const result = await prisma.student.deleteMany({
    where: tenantScope(tenantId, { id: { in: unique } }),
  });
  return { deleted: result.count };
}

function admissionKeyFromFilename(originalName: string) {
  const base = path.basename(originalName).trim();
  const allowed = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"]);
  let stem = base;
  let stripped = false;

  // Strip one or more image extensions (handles SCL-1.jpg.jpg from Windows rename).
  for (;;) {
    const ext = path.extname(stem).toLowerCase();
    if (!allowed.has(ext)) break;
    stem = stem.slice(0, stem.length - ext.length).trim();
    stripped = true;
  }

  if (!stripped || !stem) return null;
  return stem;
}

export async function bulkUploadStudentPhotos(
  tenantId: string,
  files: Express.Multer.File[],
  options?: { classSectionId?: string | null },
) {
  if (!files.length) {
    throw new AppError(400, "Select at least one image file", "FILES_REQUIRED");
  }
  if (files.length > 20) {
    throw new AppError(400, "You can upload at most 20 images in one batch", "TOO_MANY_FILES");
  }

  if (options?.classSectionId) {
    const section = await prisma.classSection.findFirst({
      where: tenantScope(tenantId, { id: options.classSectionId }),
      select: { id: true },
    });
    if (!section) {
      throw new AppError(400, "Invalid class section", "INVALID_CLASS_SECTION");
    }
  }

  const results: Array<{
    fileName: string;
    admissionNumber: string | null;
    status: "UPDATED" | "NOT_FOUND" | "INVALID_NAME" | "TOO_LARGE" | "FAILED";
    studentId?: string;
    studentName?: string;
    photoUrl?: string;
    message?: string;
  }> = [];

  for (const file of files) {
    const fileName = file.originalname;
    if (file.size > 500 * 1024) {
      results.push({
        fileName,
        admissionNumber: null,
        status: "TOO_LARGE",
        message: "Image exceeds 500KB limit",
      });
      continue;
    }

    const admissionNumber = admissionKeyFromFilename(fileName);
    if (!admissionNumber) {
      results.push({
        fileName,
        admissionNumber: null,
        status: "INVALID_NAME",
        message: "Use JPG/PNG named as admission number (e.g. 133.jpg)",
      });
      continue;
    }

    const student = await prisma.student.findFirst({
      where: tenantScope(tenantId, {
        admissionNumber: { equals: admissionNumber, mode: "insensitive" as const },
        ...(options?.classSectionId
          ? {
              enrollments: {
                some: {
                  classSectionId: options.classSectionId,
                  status: EnrollmentStatus.ACTIVE,
                },
              },
            }
          : {}),
      }),
      select: {
        id: true,
        firstName: true,
        lastName: true,
        admissionNumber: true,
        userId: true,
      },
    });

    if (!student) {
      results.push({
        fileName,
        admissionNumber,
        status: "NOT_FOUND",
        message: options?.classSectionId
          ? "No matching student in selected class section"
          : "No student found with this admission number",
      });
      continue;
    }

    try {
      const photoUrl = await persistAvatarUpload(file);
      await prisma.student.update({
        where: { id: student.id },
        data: { photoUrl },
      });
      if (student.userId) {
        await prisma.user.update({
          where: { id: student.userId },
          data: { avatarUrl: photoUrl },
        });
      }
      results.push({
        fileName,
        admissionNumber: student.admissionNumber,
        status: "UPDATED",
        studentId: student.id,
        studentName: `${student.firstName} ${student.lastName ?? ""}`.trim(),
        photoUrl,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Upload failed";
      results.push({
        fileName,
        admissionNumber: student.admissionNumber,
        status: "FAILED",
        studentId: student.id,
        message,
      });
    }
  }

  return {
    total: files.length,
    updated: results.filter((item) => item.status === "UPDATED").length,
    failed: results.filter((item) => item.status !== "UPDATED").length,
    results,
  };
}

export async function uploadStudentPhoto(
  tenantId: string,
  studentId: string,
  file: Express.Multer.File | undefined,
) {
  if (!file) throw new AppError(400, "Photo file is required", "FILE_REQUIRED");
  const student = await prisma.student.findFirst({
    where: tenantScope(tenantId, { id: studentId }),
    select: { id: true, userId: true },
  });
  if (!student) throw new AppError(404, "Student not found", "STUDENT_NOT_FOUND");
  const photoUrl = await persistAvatarUpload(file);
  await prisma.student.update({ where: { id: student.id }, data: { photoUrl } });
  if (student.userId) {
    await prisma.user.update({ where: { id: student.userId }, data: { avatarUrl: photoUrl } });
  }
  return { photoUrl };
}

export async function linkSiblings(tenantId: string, studentIds: string[]) {
  const unique = [...new Set(studentIds)];
  if (unique.length < 2) {
    throw new AppError(400, "Select at least two students to link as siblings", "SIBLING_MIN");
  }
  const students = await prisma.student.findMany({
    where: tenantScope(tenantId, { id: { in: unique } }),
    select: { id: true, siblingGroupId: true },
  });
  if (students.length !== unique.length) {
    throw new AppError(404, "One or more students were not found", "STUDENT_NOT_FOUND");
  }
  const existingGroup = students.find((item) => item.siblingGroupId)?.siblingGroupId;
  const siblingGroupId = existingGroup ?? `sib_${Date.now().toString(36)}`;
  await prisma.student.updateMany({
    where: tenantScope(tenantId, { id: { in: unique } }),
    data: { siblingGroupId },
  });
  return prisma.student.findMany({
    where: tenantScope(tenantId, { siblingGroupId }),
    select: { id: true, admissionNumber: true, firstName: true, lastName: true, siblingGroupId: true },
  });
}

export async function detectSiblings(tenantId: string, studentId: string) {
  const student = await prisma.student.findFirst({ where: tenantScope(tenantId, { id: studentId }) });
  if (!student) throw new AppError(404, "Student not found", "STUDENT_NOT_FOUND");
  const phones = [student.fatherPhone, student.motherPhone, student.guardianPhone, student.mobile]
    .map((value) => value?.trim())
    .filter(Boolean) as string[];
  if (!phones.length) return [];
  return prisma.student.findMany({
    where: tenantScope(tenantId, {
      id: { not: studentId },
      OR: [
        { fatherPhone: { in: phones } },
        { motherPhone: { in: phones } },
        { guardianPhone: { in: phones } },
        { mobile: { in: phones } },
      ],
    }),
    select: {
      id: true,
      admissionNumber: true,
      firstName: true,
      lastName: true,
      fatherPhone: true,
      motherPhone: true,
      guardianPhone: true,
      mobile: true,
      siblingGroupId: true,
    },
    take: 25,
  });
}

export async function importStudentsCsv(tenantId: string, csvText: string) {
  const lines = csvText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    throw new AppError(400, "CSV must include a header row and at least one data row", "CSV_EMPTY");
  }
  const headers = splitCsvLine(lines[0]).map(normalizeCsvHeader);
  const hasClassColumns =
    headers.includes("classsectionid") ||
    headers.includes("classsection") ||
    headers.includes("class");
  for (const key of ["firstname", "admissiondate"]) {
    if (!headers.includes(key)) {
      throw new AppError(400, `CSV is missing required column: ${key}`, "CSV_HEADER");
    }
  }
  if (!hasClassColumns) {
    throw new AppError(
      400,
      "CSV needs a class column: either 'class' + 'section' (e.g. Class 5, A) or 'classSectionId'",
      "CSV_HEADER",
    );
  }

  const currentSession = await prisma.academicSession.findFirst({
    where: tenantScope(tenantId, { isCurrent: true }),
    select: { id: true },
  });
  const [classSections, categories, houses] = await Promise.all([
    prisma.classSection.findMany({
      where: tenantScope(tenantId, currentSession ? { academicSessionId: currentSession.id } : {}),
      select: { id: true, academicClass: { select: { name: true } }, section: { select: { name: true } } },
    }),
    prisma.studentCategory.findMany({ where: tenantScope(tenantId, {}), select: { id: true, name: true } }),
    prisma.studentHouse.findMany({ where: tenantScope(tenantId, {}), select: { id: true, name: true } }),
  ]);
  const classKey = (className: string, sectionName: string) =>
    `${normalizeName(className)}|${normalizeName(sectionName)}`;
  const classLookup = new Map(
    classSections.map((cs) => [classKey(cs.academicClass.name, cs.section.name), cs.id]),
  );
  const classIds = new Set(classSections.map((cs) => cs.id));
  const categoryLookup = new Map(categories.map((row) => [normalizeName(row.name), row.id]));
  const houseLookup = new Map(houses.map((row) => [normalizeName(row.name), row.id]));
  const customFieldColumns = (await listActiveCustomFields(tenantId, CustomFieldTarget.STUDENT))
    .map((field) => ({
      key: field.key,
      header: [normalizeCsvHeader(field.key), normalizeCsvHeader(field.label)].find((name) =>
        headers.includes(name),
      ),
    }))
    .filter((item): item is { key: string; header: string } => Boolean(item.header));

  const resolveClassSection = (row: Record<string, string>) => {
    if (row.classsectionid) {
      if (classIds.has(row.classsectionid)) return row.classsectionid;
    }
    let className = row.class;
    let sectionName = row.section;
    if (!className && row.classsection) {
      const match = row.classsection.match(/^(.*?)\s*[-/]\s*([^-/]+)$/);
      if (match) {
        className = match[1];
        sectionName = match[2];
      }
    }
    if (!className) {
      throw new AppError(400, "Class is empty", "CSV_CLASS_MISSING");
    }
    if (!sectionName) {
      const options = classSections.filter(
        (cs) => normalizeName(cs.academicClass.name) === normalizeName(className),
      );
      if (options.length === 1) return options[0].id;
      throw new AppError(
        400,
        options.length
          ? `Class "${className}" has several sections; fill the section column`
          : `Class "${className}" not found in the current session`,
        "CSV_CLASS_NOT_FOUND",
      );
    }
    const id =
      classLookup.get(classKey(className, sectionName)) ??
      classLookup.get(classKey(`Class ${className}`, sectionName)) ??
      classLookup.get(classKey(className.replace(/^class\s+/i, ""), sectionName));
    if (!id) {
      throw new AppError(
        400,
        `Class "${className} - ${sectionName}" not found in the current session`,
        "CSV_CLASS_NOT_FOUND",
      );
    }
    return id;
  };

  const created: string[] = [];
  const errors: Array<{ row: number; message: string }> = [];
  for (let index = 1; index < lines.length; index += 1) {
    const values = splitCsvLine(lines[index]);
    const row: Record<string, string> = {};
    headers.forEach((header, i) => {
      row[header] = values[i]?.trim() ?? "";
    });
    try {
      if (!row.firstname) throw new AppError(400, "First name is empty", "CSV_FIRST_NAME");
      const admissionDate = parseCsvDate(row.admissiondate);
      if (!admissionDate) {
        throw new AppError(400, `Admission date "${row.admissiondate}" is not a valid date`, "CSV_DATE");
      }
      const dateOfBirth = row.dateofbirth ? parseCsvDate(row.dateofbirth) : null;
      if (row.dateofbirth && !dateOfBirth) {
        throw new AppError(400, `Date of birth "${row.dateofbirth}" is not a valid date`, "CSV_DATE");
      }
      const categoryId =
        row.categoryid || (row.category ? categoryLookup.get(normalizeName(row.category)) : undefined);
      if (row.category && !categoryId) {
        throw new AppError(400, `Category "${row.category}" not found`, "CSV_CATEGORY");
      }
      const houseId = row.houseid || (row.house ? houseLookup.get(normalizeName(row.house)) : undefined);
      if (row.house && !houseId) throw new AppError(400, `House "${row.house}" not found`, "CSV_HOUSE");

      const student = await createStudent(tenantId, {
        admissionNumber: row.admissionnumber || row.admissionno || undefined,
        firstName: row.firstname,
        lastName: row.lastname || null,
        mobile: row.mobile || null,
        email: row.email || null,
        gender: parseGender(row.gender),
        dateOfBirth,
        admissionDate,
        classSectionId: resolveClassSection(row),
        rollNumber: row.rollnumber || row.rollno || null,
        fatherName: row.fathername || null,
        fatherPhone: row.fatherphone || null,
        motherName: row.mothername || null,
        motherPhone: row.motherphone || null,
        guardianName: row.guardianname || null,
        guardianPhone: row.guardianphone || null,
        photoUrl: row.photourl || null,
        categoryId: categoryId || null,
        houseId: houseId || null,
        religion: row.religion || null,
        caste: row.caste || null,
        nationality: row.nationality || null,
        bloodGroup: row.bloodgroup || null,
        currentAddress: row.currentaddress || row.address || null,
        permanentAddress: row.permanentaddress || null,
        customFields: Object.fromEntries(
          customFieldColumns.map((column) => [column.key, row[column.header] || null]),
        ),
      });
      created.push(student.id);
    } catch (cause) {
      errors.push({
        row: index + 1,
        message: cause instanceof AppError ? cause.message : "Failed to import row",
      });
    }
  }
  return { created: created.length, errors };
}

function normalizeCsvHeader(header: string) {
  return header.replace(/^\uFEFF/, "").toLowerCase().replace(/[\s_\-.]/g, "");
}

function normalizeName(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Accepts YYYY-MM-DD, DD-MM-YYYY and DD/MM/YYYY (Indian spreadsheets). */
function parseCsvDate(value: string) {
  const text = value.trim();
  let year: number;
  let month: number;
  let day: number;
  let match = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (match) {
    [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else {
    match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
    if (!match) return null;
    [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  return date;
}

function splitCsvLine(line: string) {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (char === "," && !inQuotes) {
      cells.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  cells.push(current);
  return cells;
}

function parseGender(value?: string) {
  const normalized = value?.trim().toUpperCase();
  if (normalized === "MALE" || normalized === "FEMALE" || normalized === "OTHER") return normalized;
  return null;
}

export function createStudentMaster(
  tenantId: string,
  resource: "categories" | "houses" | "disable-reasons",
  name: string,
) {
  if (resource === "categories") return prisma.studentCategory.create({ data: { tenantId, name } });
  if (resource === "houses") return prisma.studentHouse.create({ data: { tenantId, name } });
  return prisma.disableReason.create({ data: { tenantId, name } });
}
