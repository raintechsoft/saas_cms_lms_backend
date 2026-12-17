/**
 * Fills demo-school with walkthrough data across CMS + LMS modules.
 * Safe to re-run. Requires `npm run db:seed` first.
 *
 * Usage: npx tsx prisma/seed-demo-school-rich.ts
 */
import "dotenv/config";
import bcrypt from "bcryptjs";
import {
  PrismaClient,
  type AttendanceStatus,
  type Gender,
  type StudentStatus,
  type Weekday,
} from "@prisma/client";

const prisma = new PrismaClient();
const PASSWORD = "ChangeMe123!";
const HASH_ROUNDS = 10;

function d(iso: string) {
  return new Date(`${iso}T00:00:00.000Z`);
}

async function ensureCategory(tenantId: string, name: string) {
  return prisma.studentCategory.upsert({
    where: { tenantId_name: { tenantId, name } },
    update: {},
    create: { tenantId, name },
  });
}

async function ensureHouse(tenantId: string, name: string) {
  return prisma.studentHouse.upsert({
    where: { tenantId_name: { tenantId, name } },
    update: {},
    create: { tenantId, name },
  });
}

async function ensureClassSection(
  tenantId: string,
  sessionId: string,
  className: string,
  sectionName: string,
  classTeacherId?: string,
) {
  const sortOrder = Number(className.replace(/\D/g, "")) || 0;
  const academicClass = await prisma.academicClass.upsert({
    where: { tenantId_name: { tenantId, name: className } },
    update: { code: String(sortOrder || className), sortOrder },
    create: { tenantId, name: className, code: String(sortOrder || className), sortOrder },
  });
  const section = await prisma.section.upsert({
    where: { tenantId_name: { tenantId, name: sectionName } },
    update: {},
    create: { tenantId, name: sectionName },
  });
  return prisma.classSection.upsert({
    where: {
      tenantId_academicSessionId_classId_sectionId: {
        tenantId,
        academicSessionId: sessionId,
        classId: academicClass.id,
        sectionId: section.id,
      },
    },
    update: classTeacherId ? { classTeacherId } : {},
    create: {
      tenantId,
      academicSessionId: sessionId,
      classId: academicClass.id,
      sectionId: section.id,
      classTeacherId,
      roomNo: `${sortOrder}${sectionName}`,
      capacity: 40,
    },
    include: { academicClass: true, section: true },
  });
}

async function ensureSubject(tenantId: string, name: string, code: string) {
  return prisma.subject.upsert({
    where: { tenantId_name: { tenantId, name } },
    update: { code },
    create: { tenantId, name, code },
  });
}

async function ensureClassSubject(
  tenantId: string,
  classSectionId: string,
  subjectId: string,
  teacherId: string,
) {
  return prisma.classSubject.upsert({
    where: {
      tenantId_classSectionId_subjectId: { tenantId, classSectionId, subjectId },
    },
    update: { teacherId },
    create: { tenantId, classSectionId, subjectId, teacherId },
  });
}

async function ensureRole(tenantId: string, code: string, name: string) {
  return prisma.role.upsert({
    where: { tenantId_code: { tenantId, code } },
    update: { name },
    create: { tenantId, code, name, isSystem: true },
  });
}

async function ensureStaffUser(opts: {
  tenantId: string;
  email: string;
  firstName: string;
  lastName: string;
  roleId: string;
  departmentId: string;
  designationId: string;
  employeeNumber: string;
  phone: string;
  salary: number;
  joiningDate: string;
}) {
  const passwordHash = await bcrypt.hash(PASSWORD, HASH_ROUNDS);
  const user = await prisma.user.upsert({
    where: { tenantId_email: { tenantId: opts.tenantId, email: opts.email } },
    update: { firstName: opts.firstName, lastName: opts.lastName, status: "ACTIVE", passwordHash },
    create: {
      tenantId: opts.tenantId,
      email: opts.email,
      firstName: opts.firstName,
      lastName: opts.lastName,
      passwordHash,
      phone: opts.phone,
    },
  });
  await prisma.userRole.upsert({
    where: { userId_roleId: { userId: user.id, roleId: opts.roleId } },
    update: { tenantId: opts.tenantId },
    create: { userId: user.id, roleId: opts.roleId, tenantId: opts.tenantId },
  });
  const staff = await prisma.staffProfile.upsert({
    where: { userId: user.id },
    update: {
      departmentId: opts.departmentId,
      designationId: opts.designationId,
      basicSalary: opts.salary,
      phone: opts.phone,
      status: "ACTIVE",
    },
    create: {
      tenantId: opts.tenantId,
      userId: user.id,
      employeeNumber: opts.employeeNumber,
      departmentId: opts.departmentId,
      designationId: opts.designationId,
      joiningDate: d(opts.joiningDate),
      phone: opts.phone,
      basicSalary: opts.salary,
      gender: "Female",
      workLocation: "Main campus",
      contractType: "Permanent",
    },
  });
  return { user, staff };
}

const EXTRA_STUDENTS: Array<{
  admissionNumber: string;
  firstName: string;
  lastName: string;
  gender: Gender;
  status: StudentStatus;
  className: string;
  sectionName: string;
  rollNumber: string;
  categoryName: string;
  houseName: string;
  dob: string;
  fatherName: string;
  motherName: string;
  transport?: boolean;
  hostel?: boolean;
}> = [
  { admissionNumber: "DEMO-201", firstName: "Ishaan", lastName: "Reddy", gender: "MALE", status: "ACTIVE", className: "Class 10", sectionName: "A", rollNumber: "2", categoryName: "General", houseName: "Blue House", dob: "2011-03-14", fatherName: "Suresh Reddy", motherName: "Kavitha Reddy", transport: true },
  { admissionNumber: "DEMO-202", firstName: "Diya", lastName: "Nair", gender: "FEMALE", status: "ACTIVE", className: "Class 10", sectionName: "A", rollNumber: "3", categoryName: "General", houseName: "White House", dob: "2011-07-22", fatherName: "Arun Nair", motherName: "Lakshmi Nair" },
  { admissionNumber: "DEMO-203", firstName: "Rohan", lastName: "Gupta", gender: "MALE", status: "ACTIVE", className: "Class 10", sectionName: "B", rollNumber: "4", categoryName: "General", houseName: "Green House", dob: "2011-01-09", fatherName: "Amit Gupta", motherName: "Pooja Gupta", transport: true },
  { admissionNumber: "DEMO-204", firstName: "Anvi", lastName: "Joshi", gender: "FEMALE", status: "ACTIVE", className: "Class 10", sectionName: "B", rollNumber: "5", categoryName: "Reserved", houseName: "Red House", dob: "2011-11-02", fatherName: "Nikhil Joshi", motherName: "Sneha Joshi", hostel: true },
  { admissionNumber: "DEMO-205", firstName: "Vivaan", lastName: "Das", gender: "MALE", status: "ACTIVE", className: "Class 9", sectionName: "A", rollNumber: "1", categoryName: "General", houseName: "Blue House", dob: "2012-05-18", fatherName: "Pranab Das", motherName: "Rina Das", transport: true },
  { admissionNumber: "DEMO-206", firstName: "Meera", lastName: "Iyer", gender: "FEMALE", status: "ACTIVE", className: "Class 9", sectionName: "A", rollNumber: "2", categoryName: "General", houseName: "White House", dob: "2012-09-27", fatherName: "Karthik Iyer", motherName: "Anjali Iyer" },
  { admissionNumber: "DEMO-207", firstName: "Arjun", lastName: "Pillai", gender: "MALE", status: "ACTIVE", className: "Class 9", sectionName: "B", rollNumber: "3", categoryName: "General", houseName: "Green House", dob: "2012-02-11", fatherName: "Manoj Pillai", motherName: "Divya Pillai" },
  { admissionNumber: "DEMO-208", firstName: "Sana", lastName: "Sheikh", gender: "FEMALE", status: "ACTIVE", className: "Class 8", sectionName: "A", rollNumber: "1", categoryName: "Reserved", houseName: "Red House", dob: "2013-06-04", fatherName: "Farhan Sheikh", motherName: "Nazia Sheikh", transport: true },
  { admissionNumber: "DEMO-209", firstName: "Kabir", lastName: "Malhotra", gender: "MALE", status: "ACTIVE", className: "Class 8", sectionName: "A", rollNumber: "2", categoryName: "General", houseName: "Blue House", dob: "2013-12-19", fatherName: "Rohit Malhotra", motherName: "Tanya Malhotra" },
  { admissionNumber: "DEMO-210", firstName: "Aisha", lastName: "Fernandes", gender: "FEMALE", status: "ACTIVE", className: "Class 11", sectionName: "A", rollNumber: "6", categoryName: "General", houseName: "White House", dob: "2010-04-08", fatherName: "Joseph Fernandes", motherName: "Maria Fernandes", hostel: true },
  { admissionNumber: "DEMO-211", firstName: "Dev", lastName: "Choudhary", gender: "MALE", status: "ACTIVE", className: "Class 12", sectionName: "A", rollNumber: "7", categoryName: "General", houseName: "Green House", dob: "2009-08-30", fatherName: "Rakesh Choudhary", motherName: "Sunita Choudhary" },
  { admissionNumber: "DEMO-212", firstName: "Nisha", lastName: "Balan", gender: "FEMALE", status: "DISABLED", className: "Class 10", sectionName: "A", rollNumber: "8", categoryName: "General", houseName: "Red House", dob: "2011-10-16", fatherName: "Gopal Balan", motherName: "Remya Balan" },
];

async function main() {
  const tenant = await prisma.tenant.findUnique({ where: { slug: "demo-school" } });
  if (!tenant) throw new Error('Tenant "demo-school" not found. Run npm run db:seed first.');
  const tenantId = tenant.id;

  await prisma.tenant.update({
    where: { id: tenantId },
    data: {
      name: "Greenfield International School",
      branding: { logoText: "Greenfield International School", primaryColor: "#5B21B6" },
    },
  });

  const session = await prisma.academicSession.findFirst({
    where: { tenantId, isCurrent: true },
  });
  if (!session) throw new Error("Current academic session missing");

  const admin = await prisma.user.findFirst({
    where: { tenantId, email: "admin@demo-school.local" },
  });
  if (!admin) throw new Error("demo admin missing");

  const teacherRole = await ensureRole(tenantId, "TEACHER", "Teacher");
  const accountantRole = await ensureRole(tenantId, "ACCOUNTANT", "Accountant");

  const teachingDept = await prisma.department.upsert({
    where: { tenantId_name: { tenantId, name: "Teaching" } },
    update: {},
    create: { tenantId, name: "Teaching" },
  });
  const adminDept = await prisma.department.upsert({
    where: { tenantId_name: { tenantId, name: "Administration" } },
    update: {},
    create: { tenantId, name: "Administration" },
  });
  const accountsDept = await prisma.department.upsert({
    where: { tenantId_name: { tenantId, name: "Accounts" } },
    update: {},
    create: { tenantId, name: "Accounts" },
  });
  const seniorTeacher = await prisma.designation.upsert({
    where: { tenantId_name: { tenantId, name: "Senior Teacher" } },
    update: {},
    create: { tenantId, name: "Senior Teacher" },
  });
  const subjectTeacher = await prisma.designation.upsert({
    where: { tenantId_name: { tenantId, name: "Subject Teacher" } },
    update: {},
    create: { tenantId, name: "Subject Teacher" },
  });
  const accountantDesig = await prisma.designation.upsert({
    where: { tenantId_name: { tenantId, name: "Accountant" } },
    update: {},
    create: { tenantId, name: "Accountant" },
  });
  await prisma.staffLeaveType.upsert({
    where: { tenantId_name: { tenantId, name: "Casual Leave" } },
    update: { annualLimit: 12 },
    create: { tenantId, name: "Casual Leave", annualLimit: 12 },
  });
  await prisma.staffLeaveType.upsert({
    where: { tenantId_name: { tenantId, name: "Sick Leave" } },
    update: { annualLimit: 10 },
    create: { tenantId, name: "Sick Leave", annualLimit: 10 },
  });
  await prisma.disableReason.upsert({
    where: { tenantId_name: { tenantId, name: "Long leave / medical" } },
    update: {},
    create: { tenantId, name: "Long leave / medical" },
  });

  const anita = await prisma.user.findFirst({
    where: { tenantId, email: "teacher@demo-school.local" },
  });
  if (!anita) throw new Error("demo teacher missing");

  const ravi = await ensureStaffUser({
    tenantId,
    email: "science.teacher@demo-school.local",
    firstName: "Ravi",
    lastName: "Menon",
    roleId: teacherRole.id,
    departmentId: teachingDept.id,
    designationId: subjectTeacher.id,
    employeeNumber: "STF-002",
    phone: "+91 92222 22002",
    salary: 42000,
    joiningDate: "2023-06-01",
  });
  const priya = await ensureStaffUser({
    tenantId,
    email: "english.teacher@demo-school.local",
    firstName: "Priya",
    lastName: "Iyer",
    roleId: teacherRole.id,
    departmentId: teachingDept.id,
    designationId: subjectTeacher.id,
    employeeNumber: "STF-003",
    phone: "+91 92222 22003",
    salary: 40000,
    joiningDate: "2022-04-12",
  });
  const deepak = await ensureStaffUser({
    tenantId,
    email: "pe.teacher@demo-school.local",
    firstName: "Deepak",
    lastName: "Verma",
    roleId: teacherRole.id,
    departmentId: teachingDept.id,
    designationId: subjectTeacher.id,
    employeeNumber: "STF-004",
    phone: "+91 92222 22004",
    salary: 35000,
    joiningDate: "2024-01-08",
  });

  const accountantUser = await prisma.user.findFirst({
    where: { tenantId, email: "accountant@demo-school.local" },
  });
  if (accountantUser) {
    await prisma.userRole.upsert({
      where: { userId_roleId: { userId: accountantUser.id, roleId: accountantRole.id } },
      update: { tenantId },
      create: { userId: accountantUser.id, roleId: accountantRole.id, tenantId },
    });
    await prisma.staffProfile.upsert({
      where: { userId: accountantUser.id },
      update: { departmentId: accountsDept.id, designationId: accountantDesig.id, basicSalary: 38000 },
      create: {
        tenantId,
        userId: accountantUser.id,
        employeeNumber: "STF-010",
        departmentId: accountsDept.id,
        designationId: accountantDesig.id,
        joiningDate: d("2021-07-01"),
        phone: "+91 93333 33010",
        basicSalary: 38000,
      },
    });
  }

  await prisma.staffProfile.upsert({
    where: { userId: admin.id },
    update: { departmentId: adminDept.id },
    create: {
      tenantId,
      userId: admin.id,
      employeeNumber: "STF-000",
      departmentId: adminDept.id,
      joiningDate: d("2020-04-01"),
      phone: "+918086136588",
      basicSalary: 75000,
    },
  });

  const class10A = await ensureClassSection(tenantId, session.id, "Class 10", "A", anita.id);
  const class10B = await ensureClassSection(tenantId, session.id, "Class 10", "B", ravi.user.id);
  const class9A = await ensureClassSection(tenantId, session.id, "Class 9", "A", priya.user.id);
  const class9B = await ensureClassSection(tenantId, session.id, "Class 9", "B", priya.user.id);
  const class8A = await ensureClassSection(tenantId, session.id, "Class 8", "A", deepak.user.id);
  const class11A = await ensureClassSection(tenantId, session.id, "Class 11", "A", anita.id);
  const class12A = await ensureClassSection(tenantId, session.id, "Class 12", "A", ravi.user.id);
  await ensureClassSection(tenantId, session.id, "Class 11", "B");
  await ensureClassSection(tenantId, session.id, "Class 12", "B");

  const math = await ensureSubject(tenantId, "Mathematics", "MATH");
  const english = await ensureSubject(tenantId, "English", "ENG");
  const science = await ensureSubject(tenantId, "Science", "SCI");
  const social = await ensureSubject(tenantId, "Social Science", "SST");
  const cs = await ensureSubject(tenantId, "Computer Science", "CS");
  const pe = await ensureSubject(tenantId, "Physical Education", "PE");

  const coreClasses = [class10A, class10B, class9A, class9B, class8A];
  for (const csRow of coreClasses) {
    await ensureClassSubject(tenantId, csRow.id, math.id, anita.id);
    await ensureClassSubject(tenantId, csRow.id, english.id, priya.user.id);
    await ensureClassSubject(tenantId, csRow.id, science.id, ravi.user.id);
    await ensureClassSubject(tenantId, csRow.id, social.id, priya.user.id);
    await ensureClassSubject(tenantId, csRow.id, cs.id, ravi.user.id);
    await ensureClassSubject(tenantId, csRow.id, pe.id, deepak.user.id);
  }
  for (const senior of [class11A, class12A]) {
    await ensureClassSubject(tenantId, senior.id, math.id, anita.id);
    await ensureClassSubject(tenantId, senior.id, english.id, priya.user.id);
    await ensureClassSubject(tenantId, senior.id, science.id, ravi.user.id);
  }

  for (const name of ["General", "Reserved", "OBC", "EWS"]) {
    await ensureCategory(tenantId, name);
  }
  for (const name of ["Blue House", "White House", "Green House", "Red House"]) {
    await ensureHouse(tenantId, name);
  }

  const classByKey = new Map(
    [class10A, class10B, class9A, class9B, class8A, class11A, class12A].map((row) => [
      `${row.academicClass.name}::${row.section.name}`,
      row,
    ]),
  );

  for (const item of EXTRA_STUDENTS) {
    const category = await ensureCategory(tenantId, item.categoryName);
    const house = await ensureHouse(tenantId, item.houseName);
    const csRow =
      classByKey.get(`${item.className}::${item.sectionName}`) ??
      (await ensureClassSection(tenantId, session.id, item.className, item.sectionName));
    const student = await prisma.student.upsert({
      where: {
        tenantId_admissionNumber: { tenantId, admissionNumber: item.admissionNumber },
      },
      update: {
        firstName: item.firstName,
        lastName: item.lastName,
        gender: item.gender,
        status: item.status,
        categoryId: category.id,
        houseId: house.id,
        dateOfBirth: d(item.dob),
        fatherName: item.fatherName,
        motherName: item.motherName,
        guardianName: item.fatherName,
        guardianRelation: "Father",
        currentAddress: "Greenfield Campus Road, Bengaluru",
        nationality: "Indian",
        transportOptIn: Boolean(item.transport),
        hostelOptIn: Boolean(item.hostel),
        disabledReason: item.status === "DISABLED" ? "Long leave / medical" : null,
        email: `${item.firstName.toLowerCase()}.${item.lastName.toLowerCase()}@demo-school.local`,
        mobile: "+91 98" + item.admissionNumber.replace(/\D/g, "").slice(-8).padStart(8, "0"),
      },
      create: {
        tenantId,
        admissionNumber: item.admissionNumber,
        firstName: item.firstName,
        lastName: item.lastName,
        gender: item.gender,
        status: item.status,
        admissionDate: d("2026-04-02"),
        categoryId: category.id,
        houseId: house.id,
        dateOfBirth: d(item.dob),
        fatherName: item.fatherName,
        motherName: item.motherName,
        guardianName: item.fatherName,
        guardianRelation: "Father",
        currentAddress: "Greenfield Campus Road, Bengaluru",
        nationality: "Indian",
        transportOptIn: Boolean(item.transport),
        hostelOptIn: Boolean(item.hostel),
        disabledReason: item.status === "DISABLED" ? "Long leave / medical" : null,
        email: `${item.firstName.toLowerCase()}.${item.lastName.toLowerCase()}@demo-school.local`,
        mobile: "+91 98" + item.admissionNumber.replace(/\D/g, "").slice(-8).padStart(8, "0"),
      },
    });
    await prisma.studentEnrollment.upsert({
      where: {
        tenantId_studentId_academicSessionId_classSectionId: {
          tenantId,
          studentId: student.id,
          academicSessionId: session.id,
          classSectionId: csRow.id,
        },
      },
      update: { rollNumber: item.rollNumber, status: "ACTIVE" },
      create: {
        tenantId,
        studentId: student.id,
        academicSessionId: session.id,
        classSectionId: csRow.id,
        rollNumber: item.rollNumber,
      },
    });
  }

  const monthlyFee = await prisma.feeType.upsert({
    where: { tenantId_name: { tenantId, name: "Monthly Fee" } },
    update: { isActive: true, defaultAmount: 4500 },
    create: { tenantId, name: "Monthly Fee", code: "MONTHLY", defaultAmount: 4500 },
  });
  const examFee = await prisma.feeType.upsert({
    where: { tenantId_name: { tenantId, name: "Exam Fee" } },
    update: { isActive: true, defaultAmount: 800 },
    create: { tenantId, name: "Exam Fee", code: "EXAM", kind: "ONE_TIME", defaultAmount: 800 },
  });
  const transportFee = await prisma.feeType.upsert({
    where: { tenantId_name: { tenantId, name: "Transport Fee" } },
    update: { isActive: true, defaultAmount: 1200 },
    create: { tenantId, name: "Transport Fee", code: "TRANSPORT", kind: "OPTIONAL", defaultAmount: 1200 },
  });
  const standardGroup = await prisma.feeGroup.upsert({
    where: { tenantId_name: { tenantId, name: "Standard Fees" } },
    update: {},
    create: { tenantId, name: "Standard Fees", description: "Tuition and exam charges" },
  });
  for (const type of [monthlyFee, examFee, transportFee]) {
    await prisma.feeGroupItem.upsert({
      where: { feeGroupId_feeTypeId: { feeGroupId: standardGroup.id, feeTypeId: type.id } },
      update: {},
      create: { feeGroupId: standardGroup.id, feeTypeId: type.id },
    });
  }
  await prisma.feeDiscount.upsert({
    where: { tenantId_name: { tenantId, name: "Sibling Discount" } },
    update: { type: "PERCENTAGE", value: 10, isActive: true },
    create: { tenantId, name: "Sibling Discount", type: "PERCENTAGE", value: 10 },
  });
  const receiptBook = await prisma.feeReceiptBook.upsert({
    where: { tenantId_name: { tenantId, name: "Main Receipt Book" } },
    update: { isDefault: true },
    create: { tenantId, name: "Main Receipt Book", prefix: "SCL-R-", isDefault: true },
  });

  const feeDue = d("2026-09-30");
  const feeMasters = [];
  for (const csRow of [class10A, class10B, class9A, class9B, class8A, class11A, class12A]) {
    const master = await prisma.feeMaster.upsert({
      where: {
        tenantId_academicSessionId_classSectionId_feeGroupId_feeTypeId_dueDate: {
          tenantId,
          academicSessionId: session.id,
          classSectionId: csRow.id,
          feeGroupId: standardGroup.id,
          feeTypeId: monthlyFee.id,
          dueDate: feeDue,
        },
      },
      update: { amount: 4500, fineType: "FIXED", fineValue: 100, graceDays: 3 },
      create: {
        tenantId,
        academicSessionId: session.id,
        classSectionId: csRow.id,
        feeGroupId: standardGroup.id,
        feeTypeId: monthlyFee.id,
        amount: 4500,
        dueDate: feeDue,
        fineType: "FIXED",
        fineValue: 100,
        graceDays: 3,
      },
    });
    feeMasters.push(master);
  }

  const enrollments = await prisma.studentEnrollment.findMany({
    where: { tenantId, academicSessionId: session.id, status: "ACTIVE" },
    include: { student: true },
  });
  const assignmentByEnrollment = new Map<string, string>();
  for (const enrollment of enrollments) {
    const master = feeMasters.find((row) => row.classSectionId === enrollment.classSectionId) ?? feeMasters[0];
    const assignment = await prisma.studentFeeAssignment.upsert({
      where: {
        tenantId_studentEnrollmentId_feeMasterId: {
          tenantId,
          studentEnrollmentId: enrollment.id,
          feeMasterId: master.id,
        },
      },
      update: {},
      create: { tenantId, studentEnrollmentId: enrollment.id, feeMasterId: master.id },
    });
    assignmentByEnrollment.set(enrollment.id, assignment.id);
  }

  let receiptNo = 1001;
  let paidCount = 0;
  for (const enrollment of enrollments.slice(0, Math.min(8, enrollments.length))) {
    const assignmentId = assignmentByEnrollment.get(enrollment.id);
    if (!assignmentId) continue;
    const receiptNumber = `SCL-R-${receiptNo}`;
    const paymentId = `DEMO-PAY-${receiptNo}`;
    const existing = await prisma.feePayment.findFirst({
      where: { tenantId, paymentId },
    });
    if (!existing) {
      await prisma.feePayment.create({
        data: {
          tenantId,
          studentId: enrollment.studentId,
          academicSessionId: session.id,
          receiptBookId: receiptBook.id,
          receiptNumber,
          paymentId,
          paymentDate: d("2026-09-12"),
          paymentMode: receiptNo % 2 === 0 ? "UPI" : "CASH",
          amount: 4500,
          note: "September tuition",
          status: "COLLECTED",
          createdById: admin.id,
          items: {
            create: {
              assignmentId,
              baseAmount: 4500,
              paidAmount: 4500,
            },
          },
        },
      });
    }
    receiptNo += 1;
    paidCount += 1;
  }
  await prisma.feeReceiptBook.update({
    where: { id: receiptBook.id },
    data: { nextNumber: receiptNo },
  });

  const attendanceDays = ["2026-09-22", "2026-09-23", "2026-09-24", "2026-09-25", "2026-09-26", "2026-09-29", "2026-09-30"];
  const statuses: AttendanceStatus[] = ["PRESENT", "PRESENT", "LATE", "PRESENT", "ABSENT", "PRESENT", "HALF_DAY"];
  for (const enrollment of enrollments) {
    if (enrollment.student.status !== "ACTIVE") continue;
    for (let i = 0; i < attendanceDays.length; i += 1) {
      const status = enrollment.rollNumber === "3" && i === 4 ? "ABSENT" : statuses[i % statuses.length];
      await prisma.attendanceRecord.upsert({
        where: {
          tenantId_studentEnrollmentId_attendanceDate_periodKey: {
            tenantId,
            studentEnrollmentId: enrollment.id,
            attendanceDate: d(attendanceDays[i]),
            periodKey: "DAY",
          },
        },
        update: { status, markedById: anita.id },
        create: {
          tenantId,
          studentEnrollmentId: enrollment.id,
          academicSessionId: session.id,
          classSectionId: enrollment.classSectionId,
          attendanceDate: d(attendanceDays[i]),
          periodKey: "DAY",
          status,
          inTime: status === "LATE" ? "08:42" : "08:05",
          markedById: anita.id,
        },
      });
    }
  }

  const sampleEnrollment = enrollments.find((row) => row.student.admissionNumber === "SCL-1") ?? enrollments[0];
  if (sampleEnrollment) {
    const existingLeave = await prisma.studentLeave.findFirst({
      where: { tenantId, studentEnrollmentId: sampleEnrollment.id, reason: "Family function" },
    });
    if (!existingLeave) {
      await prisma.studentLeave.create({
        data: {
          tenantId,
          studentEnrollmentId: sampleEnrollment.id,
          academicSessionId: session.id,
          fromDate: d("2026-09-25"),
          toDate: d("2026-09-25"),
          reason: "Family function",
          status: "APPROVED",
          reviewedById: admin.id,
          reviewedAt: new Date("2026-09-24T10:00:00.000Z"),
          reviewNote: "Approved by class teacher",
        },
      });
    }
    const existingPoints = await prisma.attendancePoint.findFirst({
      where: { tenantId, studentEnrollmentId: sampleEnrollment.id, note: "Full week present" },
    });
    if (!existingPoints) {
      await prisma.attendancePoint.create({
        data: {
          tenantId,
          studentEnrollmentId: sampleEnrollment.id,
          academicSessionId: session.id,
          pointDate: d("2026-09-26"),
          points: 5,
          note: "Full week present",
          awardedById: anita.id,
        },
      });
    }
  }

  const examGroup = await prisma.examGroup.upsert({
    where: {
      tenantId_academicSessionId_name: { tenantId, academicSessionId: session.id, name: "Term 1" },
    },
    update: {},
    create: {
      tenantId,
      academicSessionId: session.id,
      name: "Term 1",
      resultType: "SCHOOL_GRADING",
      description: "First term examinations",
    },
  });
  const midTerm = await prisma.exam.upsert({
    where: { tenantId_examGroupId_name: { tenantId, examGroupId: examGroup.id, name: "Mid Term" } },
    update: { status: "PUBLISHED" },
    create: {
      tenantId,
      examGroupId: examGroup.id,
      name: "Mid Term",
      startDate: d("2026-07-20"),
      endDate: d("2026-07-25"),
      status: "PUBLISHED",
      publishedAt: d("2026-07-26"),
    },
  });
  const math10A = await prisma.classSubject.findFirst({
    where: { tenantId, classSectionId: class10A.id, subjectId: math.id },
  });
  const eng10A = await prisma.classSubject.findFirst({
    where: { tenantId, classSectionId: class10A.id, subjectId: english.id },
  });
  const sci10A = await prisma.classSubject.findFirst({
    where: { tenantId, classSectionId: class10A.id, subjectId: science.id },
  });
  const schedules = [];
  if (math10A) {
    schedules.push(
      await prisma.examSchedule.upsert({
        where: {
          tenantId_examId_classSectionId_classSubjectId: {
            tenantId,
            examId: midTerm.id,
            classSectionId: class10A.id,
            classSubjectId: math10A.id,
          },
        },
        update: { maximumMarks: 100, minimumMarks: 40 },
        create: {
          tenantId,
          examId: midTerm.id,
          classSectionId: class10A.id,
          classSubjectId: math10A.id,
          examDate: d("2026-07-20"),
          startTime: "09:00",
          endTime: "12:00",
          room: "101",
          maximumMarks: 100,
          minimumMarks: 40,
        },
      }),
    );
  }
  if (eng10A) {
    schedules.push(
      await prisma.examSchedule.upsert({
        where: {
          tenantId_examId_classSectionId_classSubjectId: {
            tenantId,
            examId: midTerm.id,
            classSectionId: class10A.id,
            classSubjectId: eng10A.id,
          },
        },
        update: { maximumMarks: 80, minimumMarks: 32 },
        create: {
          tenantId,
          examId: midTerm.id,
          classSectionId: class10A.id,
          classSubjectId: eng10A.id,
          examDate: d("2026-07-21"),
          startTime: "09:00",
          endTime: "12:00",
          room: "102",
          maximumMarks: 80,
          minimumMarks: 32,
        },
      }),
    );
  }
  if (sci10A) {
    schedules.push(
      await prisma.examSchedule.upsert({
        where: {
          tenantId_examId_classSectionId_classSubjectId: {
            tenantId,
            examId: midTerm.id,
            classSectionId: class10A.id,
            classSubjectId: sci10A.id,
          },
        },
        update: { maximumMarks: 80, minimumMarks: 32 },
        create: {
          tenantId,
          examId: midTerm.id,
          classSectionId: class10A.id,
          classSubjectId: sci10A.id,
          examDate: d("2026-07-22"),
          startTime: "09:00",
          endTime: "12:00",
          room: "Lab-1",
          maximumMarks: 80,
          minimumMarks: 32,
        },
      }),
    );
  }

  const class10AEnrollments = enrollments.filter((row) => row.classSectionId === class10A.id);
  let markIndex = 0;
  for (const enrollment of class10AEnrollments) {
    const examStudent = await prisma.examStudent.upsert({
      where: {
        tenantId_examId_studentEnrollmentId: {
          tenantId,
          examId: midTerm.id,
          studentEnrollmentId: enrollment.id,
        },
      },
      update: { rollNumber: enrollment.rollNumber },
      create: {
        tenantId,
        examId: midTerm.id,
        studentEnrollmentId: enrollment.id,
        rollNumber: enrollment.rollNumber,
      },
    });
    for (const schedule of schedules) {
      const score = 62 + ((markIndex * 7) % 28);
      await prisma.examMark.upsert({
        where: {
          tenantId_scheduleId_examStudentId: {
            tenantId,
            scheduleId: schedule.id,
            examStudentId: examStudent.id,
          },
        },
        update: { marksObtained: score, isAbsent: false },
        create: {
          tenantId,
          scheduleId: schedule.id,
          examStudentId: examStudent.id,
          marksObtained: score,
          remarks: score >= 80 ? "Excellent" : score >= 70 ? "Good" : "Can improve",
        },
      });
      markIndex += 1;
    }
  }

  const periods = [
    { name: "Period 1", startTime: "09:00", endTime: "09:45", sortOrder: 1 },
    { name: "Period 2", startTime: "09:45", endTime: "10:30", sortOrder: 2 },
    { name: "Break", startTime: "10:30", endTime: "10:45", sortOrder: 3, isBreak: true },
    { name: "Period 3", startTime: "10:45", endTime: "11:30", sortOrder: 4 },
    { name: "Period 4", startTime: "11:30", endTime: "12:15", sortOrder: 5 },
    { name: "Lunch", startTime: "12:15", endTime: "13:00", sortOrder: 6, isBreak: true },
    { name: "Period 5", startTime: "13:00", endTime: "13:45", sortOrder: 7 },
    { name: "Period 6", startTime: "13:45", endTime: "14:30", sortOrder: 8 },
  ];
  for (const period of periods) {
    const existing = await prisma.timetablePeriod.findFirst({
      where: { tenantId, name: period.name },
    });
    if (existing) {
      await prisma.timetablePeriod.update({
        where: { id: existing.id },
        data: { startTime: period.startTime, endTime: period.endTime, sortOrder: period.sortOrder, isBreak: Boolean(period.isBreak) },
      });
    } else {
      await prisma.timetablePeriod.create({
        data: { tenantId, ...period, isBreak: Boolean(period.isBreak) },
      });
    }
  }

  const weekdays: Weekday[] = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"];
  const subjectCycle = [math.id, english.id, science.id, social.id, cs.id];
  const teacherCycle = [anita.id, priya.user.id, ravi.user.id, priya.user.id, ravi.user.id];
  const startTimes = ["09:00", "09:45", "10:45", "11:30", "13:00"];
  const endTimes = ["09:45", "10:30", "11:30", "12:15", "13:45"];
  for (const day of weekdays) {
    for (let i = 0; i < startTimes.length; i += 1) {
      const subjectId = subjectCycle[(weekdays.indexOf(day) + i) % subjectCycle.length];
      const teacherId = teacherCycle[(weekdays.indexOf(day) + i) % teacherCycle.length];
      const classSubject = await prisma.classSubject.findFirst({
        where: { tenantId, classSectionId: class10A.id, subjectId },
      });
      if (!classSubject) continue;
      await prisma.timetableEntry.upsert({
        where: {
          tenantId_classSectionId_weekday_startTime: {
            tenantId,
            classSectionId: class10A.id,
            weekday: day,
            startTime: startTimes[i],
          },
        },
        update: { classSubjectId: classSubject.id, teacherId, endTime: endTimes[i], room: "Room 10-A" },
        create: {
          tenantId,
          academicSessionId: session.id,
          classSectionId: class10A.id,
          classSubjectId: classSubject.id,
          teacherId,
          weekday: day,
          startTime: startTimes[i],
          endTime: endTimes[i],
          room: "Room 10-A",
        },
      });
    }
  }

  async function ensureHomework(title: string, description: string, subjectId: string, teacherId: string, date: string, due: string) {
    const classSubject = await prisma.classSubject.findFirst({
      where: { tenantId, classSectionId: class10A.id, subjectId },
    });
    if (!classSubject) return;
    let homework = await prisma.homework.findFirst({ where: { tenantId, title } });
    const data = {
      academicSessionId: session.id,
      classSectionId: class10A.id,
      classSubjectId: classSubject.id,
      teacherId,
      description,
      homeworkDate: d(date),
      submissionDate: d(due),
      status: "PUBLISHED" as const,
    };
    homework = homework
      ? await prisma.homework.update({ where: { id: homework.id }, data })
      : await prisma.homework.create({ data: { tenantId, title, ...data } });
    for (const enrollment of class10AEnrollments.slice(0, 4)) {
      await prisma.homeworkSubmission.upsert({
        where: {
          tenantId_homeworkId_studentEnrollmentId: {
            tenantId,
            homeworkId: homework.id,
            studentEnrollmentId: enrollment.id,
          },
        },
        update: { status: "EVALUATED", review: "Neat work. Keep practising." },
        create: {
          tenantId,
          homeworkId: homework.id,
          studentEnrollmentId: enrollment.id,
          answerText: "Submitted from student portal.",
          status: "EVALUATED",
          review: "Neat work. Keep practising.",
          evaluatedById: teacherId,
          evaluatedAt: new Date(),
        },
      });
    }
  }
  await ensureHomework(
    "Algebra revision worksheet",
    "Complete questions 1 to 10 and show working for each step.",
    math.id,
    anita.id,
    "2026-09-18",
    "2026-09-22",
  );
  await ensureHomework(
    "Letter to the Principal",
    "Write a formal letter requesting a science exhibition.",
    english.id,
    priya.user.id,
    "2026-09-19",
    "2026-09-24",
  );
  await ensureHomework(
    "Lab report: Acids and bases",
    "Record observations from the litmus test experiment.",
    science.id,
    ravi.user.id,
    "2026-09-20",
    "2026-09-25",
  );

  const route1 = await prisma.transportRoute.upsert({
    where: { tenantId_name: { tenantId, name: "Route 1 — MG Road" } },
    update: { isActive: true, fareAmount: 1200, vehicleNumber: "KA-01-AB-4421" },
    create: {
      tenantId,
      name: "Route 1 — MG Road",
      code: "R1",
      vehicleNumber: "KA-01-AB-4421",
      driverName: "Suresh Kumar",
      driverPhone: "+91 94444 11001",
      fareAmount: 1200,
      stops: [
        { name: "MG Road", time: "07:15" },
        { name: "Indiranagar", time: "07:30" },
        { name: "Campus gate", time: "07:55" },
      ],
    },
  });
  const route2 = await prisma.transportRoute.upsert({
    where: { tenantId_name: { tenantId, name: "Route 2 — Whitefield" } },
    update: { isActive: true, fareAmount: 1400, vehicleNumber: "KA-01-CD-1188" },
    create: {
      tenantId,
      name: "Route 2 — Whitefield",
      code: "R2",
      vehicleNumber: "KA-01-CD-1188",
      driverName: "Anil Rao",
      driverPhone: "+91 94444 11002",
      fareAmount: 1400,
      stops: [
        { name: "ITPL", time: "07:05" },
        { name: "Hoodi", time: "07:25" },
        { name: "Campus gate", time: "07:50" },
      ],
    },
  });
  await prisma.transportVehicle.upsert({
    where: { tenantId_registrationNo: { tenantId, registrationNo: "KA-01-AB-4421" } },
    update: { routeId: route1.id, status: "ACTIVE" },
    create: {
      tenantId,
      registrationNo: "KA-01-AB-4421",
      label: "Bus 1",
      vehicleType: "Bus",
      capacity: 40,
      routeId: route1.id,
    },
  });
  await prisma.transportVehicle.upsert({
    where: { tenantId_registrationNo: { tenantId, registrationNo: "KA-01-CD-1188" } },
    update: { routeId: route2.id, status: "ACTIVE" },
    create: {
      tenantId,
      registrationNo: "KA-01-CD-1188",
      label: "Bus 2",
      vehicleType: "Bus",
      capacity: 36,
      routeId: route2.id,
    },
  });
  await prisma.tenantTransportSetting.upsert({
    where: { tenantId },
    update: { moduleEnabled: true },
    create: { tenantId },
  });
  const transportStudents = await prisma.student.findMany({
    where: { tenantId, transportOptIn: true },
  });
  for (const [index, student] of transportStudents.entries()) {
    const route = index % 2 === 0 ? route1 : route2;
    await prisma.student.update({
      where: { id: student.id },
      data: { transportRouteId: route.id, transportRoute: route.name, transportStopName: index % 2 === 0 ? "MG Road" : "ITPL" },
    });
  }

  const boysBlock = await prisma.hostelBlock.upsert({
    where: { tenantId_name: { tenantId, name: "Boys Hostel A" } },
    update: { isActive: true },
    create: { tenantId, name: "Boys Hostel A", gender: "MALE" },
  });
  const girlsBlock = await prisma.hostelBlock.upsert({
    where: { tenantId_name: { tenantId, name: "Girls Hostel A" } },
    update: { isActive: true },
    create: { tenantId, name: "Girls Hostel A", gender: "FEMALE" },
  });
  const roomB101 = await prisma.hostelRoom.upsert({
    where: { tenantId_blockId_name: { tenantId, blockId: boysBlock.id, name: "B-101" } },
    update: { capacity: 2 },
    create: { tenantId, blockId: boysBlock.id, name: "B-101", capacity: 2 },
  });
  const roomG201 = await prisma.hostelRoom.upsert({
    where: { tenantId_blockId_name: { tenantId, blockId: girlsBlock.id, name: "G-201" } },
    update: { capacity: 2 },
    create: { tenantId, blockId: girlsBlock.id, name: "G-201", capacity: 2 },
  });
  for (const [room, labels] of [
    [roomB101, ["Bed 1", "Bed 2"]],
    [roomG201, ["Bed 1", "Bed 2"]],
  ] as const) {
    for (const label of labels) {
      await prisma.hostelBed.upsert({
        where: { tenantId_roomId_label: { tenantId, roomId: room.id, label } },
        update: { isActive: true },
        create: { tenantId, roomId: room.id, label },
      });
    }
  }
  const hostelStudents = await prisma.student.findMany({ where: { tenantId, hostelOptIn: true } });
  for (const student of hostelStudents) {
    if (student.hostelBedId) continue;
    const room = student.gender === "FEMALE" ? roomG201 : roomB101;
    const bed = await prisma.hostelBed.findFirst({
      where: { tenantId, roomId: room.id, student: null },
      orderBy: { label: "asc" },
    });
    await prisma.student.update({
      where: { id: student.id },
      data: { hostelRoomId: room.id, hostelRoom: room.name, ...(bed ? { hostelBedId: bed.id } : {}) },
    });
  }

  const libText = await prisma.libraryCategory.upsert({
    where: { tenantId_name: { tenantId, name: "Textbooks" } },
    update: {},
    create: { tenantId, name: "Textbooks" },
  });
  const libFiction = await prisma.libraryCategory.upsert({
    where: { tenantId_name: { tenantId, name: "Fiction" } },
    update: {},
    create: { tenantId, name: "Fiction" },
  });
  await prisma.libraryMemberType.upsert({
    where: { tenantId_name: { tenantId, name: "Student" } },
    update: { maxBooks: 3, issuePeriodDays: 14 },
    create: { tenantId, name: "Student", maxBooks: 3, issuePeriodDays: 14, color: "#2563EB" },
  });
  await prisma.libraryMemberType.upsert({
    where: { tenantId_name: { tenantId, name: "Staff" } },
    update: { maxBooks: 8, issuePeriodDays: 21 },
    create: { tenantId, name: "Staff", maxBooks: 8, issuePeriodDays: 21, color: "#059669" },
  });
  await prisma.tenantLibrarySetting.upsert({
    where: { tenantId },
    update: { libraryName: "Greenfield Central Library" },
    create: { tenantId, libraryName: "Greenfield Central Library" },
  });
  const books = [
    { title: "NCERT Mathematics Class 10", author: "NCERT", accessionNo: "LIB-1001", categoryId: libText.id },
    { title: "NCERT Science Class 10", author: "NCERT", accessionNo: "LIB-1002", categoryId: libText.id },
    { title: "Wings of Fire", author: "A.P.J. Abdul Kalam", accessionNo: "LIB-2001", categoryId: libFiction.id },
    { title: "The Hidden Hindu", author: "Akshat Gupta", accessionNo: "LIB-2002", categoryId: libFiction.id },
    { title: "English Grammar in Use", author: "Raymond Murphy", accessionNo: "LIB-1003", categoryId: libText.id },
  ];
  const bookRows = [];
  for (const book of books) {
    bookRows.push(
      await prisma.libraryBook.upsert({
        where: { tenantId_accessionNo: { tenantId, accessionNo: book.accessionNo } },
        update: { title: book.title, author: book.author, availableCopies: 4, totalCopies: 5 },
        create: {
          tenantId,
          ...book,
          publisher: "Demo Press",
          publishedYear: 2024,
          totalCopies: 5,
          availableCopies: 4,
          location: "Shelf A",
        },
      }),
    );
  }
  if (sampleEnrollment && bookRows[0]) {
    const existingLoan = await prisma.libraryLoan.findFirst({
      where: { tenantId, bookId: bookRows[0].id, studentId: sampleEnrollment.studentId, status: "ISSUED" },
    });
    if (!existingLoan) {
      await prisma.libraryLoan.create({
        data: {
          tenantId,
          bookId: bookRows[0].id,
          studentId: sampleEnrollment.studentId,
          issuedAt: new Date("2026-09-20T10:00:00.000Z"),
          dueAt: new Date("2026-10-04T10:00:00.000Z"),
          status: "ISSUED",
          issuedById: admin.id,
        },
      });
      await prisma.libraryBook.update({
        where: { id: bookRows[0].id },
        data: { availableCopies: 3 },
      });
    }
  }

  const invStationery = await prisma.inventoryCategory.upsert({
    where: { tenantId_name: { tenantId, name: "Stationery" } },
    update: {},
    create: { tenantId, name: "Stationery" },
  });
  const invLab = await prisma.inventoryCategory.upsert({
    where: { tenantId_name: { tenantId, name: "Lab equipment" } },
    update: {},
    create: { tenantId, name: "Lab equipment" },
  });
  const notebooks = await prisma.inventoryItem.upsert({
    where: { tenantId_sku: { tenantId, sku: "STN-NB-01" } },
    update: { quantity: 240, reorderLevel: 50 },
    create: { tenantId, categoryId: invStationery.id, name: "Class notebooks", sku: "STN-NB-01", unit: "pcs", quantity: 240, reorderLevel: 50, location: "Store room 1" },
  });
  await prisma.inventoryItem.upsert({
    where: { tenantId_sku: { tenantId, sku: "LAB-MIC-01" } },
    update: { quantity: 12 },
    create: { tenantId, categoryId: invLab.id, name: "Student microscopes", sku: "LAB-MIC-01", unit: "pcs", quantity: 12, reorderLevel: 4, location: "Science lab" },
  });
  const existingMove = await prisma.inventoryMovement.findFirst({
    where: { tenantId, itemId: notebooks.id, note: "Opening stock for demo" },
  });
  if (!existingMove) {
    await prisma.inventoryMovement.create({
      data: {
        tenantId,
        itemId: notebooks.id,
        type: "ADD",
        quantity: 240,
        note: "Opening stock for demo",
        createdById: admin.id,
      },
    });
  }

  const notices = [
    { title: "PTA meeting — 10 October", body: "Parents of Classes 8–12 are invited to the PTA meeting in the auditorium at 10:00 AM.", audience: "PARENTS" as const },
    { title: "Sports day registrations open", body: "House captains must submit participant lists by Friday. Kits will be issued from the PE room.", audience: "STUDENTS" as const },
    { title: "Fee reminder for September", body: "Please clear pending tuition before 5 October to avoid late fine.", audience: "ALL" as const },
  ];
  for (const notice of notices) {
    const existing = await prisma.notice.findFirst({ where: { tenantId, title: notice.title } });
    if (!existing) {
      await prisma.notice.create({
        data: {
          tenantId,
          title: notice.title,
          body: notice.body,
          audience: notice.audience,
          academicSessionId: session.id,
          createdById: admin.id,
        },
      });
    }
  }
  const existingNote = await prisma.notification.findFirst({
    where: { tenantId, title: "Welcome to Greenfield campus" },
  });
  if (!existingNote) {
    await prisma.notification.create({
      data: {
        tenantId,
        title: "Welcome to Greenfield campus",
        body: "This demo school is loaded with sample students, fees, attendance, exams, and LMS content for the client walkthrough.",
        type: "ANNOUNCEMENT",
        audience: "ALL",
        createdById: admin.id,
      },
    });
  }

  async function optionalLms(label: string, work: () => Promise<void>) {
    try {
      await work();
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
      if (code === "P2021") {
        console.warn(`Skipped ${label}: related table is not in this database`);
        return;
      }
      throw error;
    }
  }

  await optionalLms("academic calendar", async () => {
    for (const [title, start, kind] of [
      ["Gandhi Jayanti", "2026-10-02", "HOLIDAY"],
      ["Dussehra", "2026-10-20", "HOLIDAY"],
      ["Term 1 parent meeting", "2026-10-10", "MEETING"],
      ["Science exhibition", "2026-10-16", "ACADEMIC"],
      ["Mid-term exams begin", "2026-07-20", "EXAMINATION"],
    ] as const) {
      const existing = await prisma.academicEvent.findFirst({ where: { tenantId, title } });
      if (!existing) {
        await prisma.academicEvent.create({
          data: {
            tenantId,
            title,
            eventType: kind,
            status: "PUBLISHED",
            startAt: d(start),
            endAt: d(start),
            allDay: true,
            createdById: admin.id,
          },
        });
      }
    }
  });
  for (const title of ["Gandhi Jayanti", "Dussehra", "Diwali break"]) {
    const existing = await prisma.holiday.findFirst({ where: { tenantId, title } });
    if (!existing) {
      const start = title === "Gandhi Jayanti" ? "2026-10-02" : title === "Dussehra" ? "2026-10-20" : "2026-11-08";
      const end = title === "Diwali break" ? "2026-11-12" : start;
      await prisma.holiday.create({
        data: {
          tenantId,
          academicSessionId: session.id,
          title,
          startDate: d(start),
          endDate: d(end),
        },
      });
    }
  }

  await optionalLms("LMS lesson plans, live classes, question bank, online exams", async () => {
  const lesson = await prisma.lessonPlan.findFirst({ where: { tenantId, title: "Linear equations in two variables" } });
  if (!lesson) {
    await prisma.lessonPlan.create({
      data: {
        tenantId,
        title: "Linear equations in two variables",
        topic: "Algebra",
        objectives: "Solve pair of linear equations using substitution and elimination.",
        materials: "Whiteboard, worksheet, graph paper",
        activities: "Worked example, pair practice, exit ticket",
        assessmentNotes: "5-question mini quiz",
        homework: "Exercise 3.2 Q1–Q6",
        subjectId: math.id,
        classId: class10A.academicClass.id,
        plannedDate: d("2026-10-03"),
        durationMinutes: 45,
        status: "PUBLISHED",
        createdById: anita.id,
      },
    });
  }
  const live = await prisma.liveClass.findFirst({ where: { tenantId, title: "Doubt-clearing: Mid-term Maths" } });
  if (!live) {
    await prisma.liveClass.create({
      data: {
        tenantId,
        title: "Doubt-clearing: Mid-term Maths",
        topic: "Revision",
        description: "Open doubt session for Class 10 A before unit test.",
        meetingUrl: "https://meet.google.com/demo-greenfield-maths",
        provider: "meet",
        subjectId: math.id,
        classId: class10A.academicClass.id,
        classSectionId: class10A.id,
        startsAt: new Date("2026-10-03T10:00:00.000Z"),
        endsAt: new Date("2026-10-03T10:45:00.000Z"),
        status: "PUBLISHED",
        hostTeacherId: anita.id,
        createdById: anita.id,
      },
    });
  }
  const ncert = await prisma.ncertResource.findFirst({ where: { tenantId, title: "Class 10 Maths — Chapter 3" } });
  if (!ncert) {
    await prisma.ncertResource.create({
      data: {
        tenantId,
        title: "Class 10 Maths — Chapter 3",
        description: "Pair of linear equations in two variables",
        chapter: "Chapter 3",
        category: "BOOKS",
        resourceType: "LINK",
        resourceUrl: "https://ncert.nic.in/textbook.php?jemh1=3-15",
        subjectId: math.id,
        classId: class10A.academicClass.id,
        status: "PUBLISHED",
        createdById: anita.id,
      },
    });
  }

  const qType = await prisma.questionTypeConfig.upsert({
    where: { tenantId_name: { tenantId, name: "MCQ Single" } },
    update: { isActive: true },
    create: { tenantId, name: "MCQ Single", defaultMarks: 1, sortOrder: 1 },
  });
  const easy = await prisma.difficultyLevelConfig.upsert({
    where: { tenantId_name: { tenantId, name: "Easy" } },
    update: {},
    create: { tenantId, name: "Easy", colorTag: "#22C55E", sortOrder: 1 },
  });
  await prisma.difficultyLevelConfig.upsert({
    where: { tenantId_name: { tenantId, name: "Medium" } },
    update: {},
    create: { tenantId, name: "Medium", colorTag: "#F59E0B", sortOrder: 2 },
  });
  const qCat = await prisma.questionCategory.findFirst({
    where: { tenantId, subjectId: math.id, name: "Algebra" },
  });
  const algebraCat = qCat
    ?? (await prisma.questionCategory.create({
      data: { tenantId, subjectId: math.id, name: "Algebra" },
    }));
  let bankQ = await prisma.question.findFirst({
    where: { tenantId, questionText: "The sum of two numbers is 25. What is their product if one is 10?" },
  });
  if (!bankQ) {
    bankQ = await prisma.question.create({
      data: {
        tenantId,
        subjectId: math.id,
        classId: class10A.academicClass.id,
        categoryId: algebraCat.id,
        questionTypeId: qType.id,
        difficultyLevelId: easy.id,
        status: "PUBLISHED",
        questionText: "The sum of two numbers is 25. What is their product if one is 10?",
        explanation: "Other number is 15, product is 150.",
        marks: 1,
        createdById: anita.id,
        options: {
          create: [
            { optionText: "150", isCorrect: true, sortOrder: 1 },
            { optionText: "250", isCorrect: false, sortOrder: 2 },
            { optionText: "35", isCorrect: false, sortOrder: 3 },
            { optionText: "15", isCorrect: false, sortOrder: 4 },
          ],
        },
      },
    });
  }
  let series = await prisma.testSeries.findFirst({ where: { tenantId, name: "Class 10 Maths warmup" } });
  series ??= await prisma.testSeries.create({
    data: {
      tenantId,
      name: "Class 10 Maths warmup",
      description: "Short practice set for Term 1",
      subjectId: math.id,
      classId: class10A.academicClass.id,
      status: "PUBLISHED",
      createdById: anita.id,
    },
  });
  let paper = await prisma.testSeriesPaper.findFirst({ where: { tenantId, seriesId: series.id, title: "Paper 1" } });
  paper ??= await prisma.testSeriesPaper.create({
    data: {
      tenantId,
      seriesId: series.id,
      title: "Paper 1",
      durationMinutes: 20,
      passMarks: 1,
      status: "PUBLISHED",
    },
  });
  if (bankQ) {
    await prisma.testSeriesPaperQuestion.upsert({
      where: { paperId_questionId: { paperId: paper.id, questionId: bankQ.id } },
      update: { marks: 1 },
      create: { tenantId, paperId: paper.id, questionId: bankQ.id, marks: 1, sortOrder: 1 },
    });
  }

  let onlineExam = await prisma.onlineExam.findFirst({
    where: { tenantId, title: "Class 10 Maths checkpoint" },
  });
  onlineExam ??= await prisma.onlineExam.create({
    data: {
      tenantId,
      academicSessionId: session.id,
      classSectionId: class10A.id,
      title: "Class 10 Maths checkpoint",
      description: "10-minute checkpoint quiz",
      durationMinutes: 15,
      maxAttempts: 1,
      passMarks: 2,
      status: "PUBLISHED",
      startsAt: new Date("2026-09-01T00:00:00.000Z"),
      endsAt: new Date("2026-12-31T00:00:00.000Z"),
      createdById: anita.id,
    },
  });
  const q1 = await prisma.onlineExamQuestion.findFirst({
    where: { tenantId, examId: onlineExam.id, prompt: "2x + 5 = 15. Find x." },
  });
  if (!q1) {
    await prisma.onlineExamQuestion.createMany({
      data: [
        {
          tenantId,
          examId: onlineExam.id,
          type: "MCQ",
          prompt: "2x + 5 = 15. Find x.",
          options: ["4", "5", "10", "15"],
          correctOption: 1,
          marks: 1,
          sortOrder: 1,
        },
        {
          tenantId,
          examId: onlineExam.id,
          type: "MCQ",
          prompt: "HCF of 12 and 18 is",
          options: ["2", "3", "6", "9"],
          correctOption: 2,
          marks: 1,
          sortOrder: 2,
        },
        {
          tenantId,
          examId: onlineExam.id,
          type: "MCQ",
          prompt: "Area of a square of side 8 cm is",
          options: ["16", "32", "64", "128"],
          correctOption: 2,
          marks: 1,
          sortOrder: 3,
        },
      ],
    });
  }
  if (sampleEnrollment) {
    await prisma.onlineExamAttempt.upsert({
      where: {
        tenantId_examId_studentId_attemptNo: {
          tenantId,
          examId: onlineExam.id,
          studentId: sampleEnrollment.studentId,
          attemptNo: 1,
        },
      },
      update: { status: "GRADED", score: 2, maxScore: 3 },
      create: {
        tenantId,
        examId: onlineExam.id,
        studentId: sampleEnrollment.studentId,
        attemptNo: 1,
        status: "GRADED",
        submittedAt: new Date("2026-09-21T08:20:00.000Z"),
        score: 2,
        maxScore: 3,
        gradedById: anita.id,
      },
    });
  }
  });

  for (const app of [
    { firstName: "Riya", lastName: "Kapoor", email: "riya.kapoor.apply@example.com", classSectionId: class8A.id },
    { firstName: "Harsh", lastName: "Mehta", email: "harsh.mehta.apply@example.com", classSectionId: class9A.id },
  ]) {
    const already = await prisma.onlineAdmissionApplication.findFirst({
      where: { tenantId, email: app.email },
    });
    if (!already) {
      await prisma.onlineAdmissionApplication.create({
        data: {
          tenantId,
          academicSessionId: session.id,
          classSectionId: app.classSectionId,
          status: "PENDING",
          firstName: app.firstName,
          lastName: app.lastName,
          gender: app.firstName === "Riya" ? "FEMALE" : "MALE",
          email: app.email,
          mobile: "+91 98989 12121",
          fatherName: `${app.lastName} guardian`,
          currentAddress: "Online admission sample, Bengaluru",
          dateOfBirth: d("2013-01-12"),
        },
      });
    }
  }

  const staffRows = await prisma.staffProfile.findMany({ where: { tenantId, status: "ACTIVE" } });
  for (const staff of staffRows) {
    await prisma.staffAttendance.upsert({
      where: {
        tenantId_staffId_attendanceDate: {
          tenantId,
          staffId: staff.id,
          attendanceDate: d("2026-09-30"),
        },
      },
      update: { status: "PRESENT" },
      create: {
        tenantId,
        staffId: staff.id,
        attendanceDate: d("2026-09-30"),
        status: "PRESENT",
        inTime: "07:50",
        outTime: "15:40",
        markedById: admin.id,
      },
    });
  }

  const totals = {
    students: await prisma.student.count({ where: { tenantId } }),
    enrollments: await prisma.studentEnrollment.count({ where: { tenantId } }),
    staff: await prisma.staffProfile.count({ where: { tenantId } }),
    classes: await prisma.classSection.count({ where: { tenantId } }),
    attendance: await prisma.attendanceRecord.count({ where: { tenantId } }),
    payments: await prisma.feePayment.count({ where: { tenantId } }),
    homework: await prisma.homework.count({ where: { tenantId } }),
    notices: await prisma.notice.count({ where: { tenantId } }),
    books: await prisma.libraryBook.count({ where: { tenantId } }),
  };

  console.log("Rich demo-school data is ready:");
  console.log(totals);
  console.log("");
  console.log("Walkthrough logins (workspace demo-school):");
  console.log("  admin@demo-school.local / 11111111");
  console.log("  teacher@demo-school.local / ChangeMe123!");
  console.log("  science.teacher@demo-school.local / ChangeMe123!");
  console.log("  english.teacher@demo-school.local / ChangeMe123!");
  console.log("  accountant@demo-school.local / ChangeMe123!");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
