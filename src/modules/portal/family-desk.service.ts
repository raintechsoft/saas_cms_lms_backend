import { EnrollmentStatus, SupportTicketStatus, TestSeriesStatus } from "@prisma/client";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import { tenantScope } from "../../lib/tenant-scope.js";
import { assertAccessibleStudent, type PortalViewer } from "./portal-access.js";

function personName(person: { firstName: string; lastName?: string | null }) {
  return `${person.firstName} ${person.lastName ?? ""}`.trim();
}

async function classContext(tenantId: string, studentId: string) {
  const enrollment = await prisma.studentEnrollment.findFirst({
    where: tenantScope(tenantId, { studentId, status: EnrollmentStatus.ACTIVE }),
    orderBy: [{ academicSession: { isCurrent: "desc" } }, { enrolledAt: "desc" }],
    include: {
      classSection: {
        include: {
          classTeacher: { select: { id: true, firstName: true, lastName: true } },
          academicClass: { select: { id: true, name: true } },
          subjects: {
            include: {
              subject: { select: { name: true } },
              teacher: { select: { id: true, firstName: true, lastName: true } },
            },
          },
        },
      },
    },
  });
  return enrollment;
}

function teachersOf(enrollment: NonNullable<Awaited<ReturnType<typeof classContext>>>) {
  const people = new Map<string, { id: string; name: string; subject: string }>();
  const classTeacher = enrollment.classSection.classTeacher;
  if (classTeacher) {
    people.set(classTeacher.id, { id: classTeacher.id, name: personName(classTeacher), subject: "Class teacher" });
  }
  for (const row of enrollment.classSection.subjects) {
    if (!row.teacher) continue;
    const existing = people.get(row.teacher.id);
    const subject = row.subject.name;
    if (existing && existing.subject !== "Class teacher") existing.subject = `${existing.subject}, ${subject}`;
    else if (!existing) people.set(row.teacher.id, { id: row.teacher.id, name: personName(row.teacher), subject });
  }
  return [...people.values()];
}

async function assertFamilyStudent(tenantId: string, viewer: PortalViewer, studentId: string) {
  if (viewer.roles.includes("STUDENT") || viewer.roles.includes("PARENT")) {
    return assertAccessibleStudent(tenantId, viewer, studentId);
  }
  const student = await prisma.student.findFirst({ where: tenantScope(tenantId, { id: studentId }) });
  if (!student) throw new AppError(404, "Student not found", "STUDENT_NOT_FOUND");
  return null;
}

export async function listMessageTeachers(tenantId: string, viewer: PortalViewer, studentId: string) {
  await assertFamilyStudent(tenantId, viewer, studentId);
  const enrollment = await classContext(tenantId, studentId);
  return enrollment ? teachersOf(enrollment) : [];
}

export async function listMessageThreads(tenantId: string, viewer: PortalViewer, studentId?: string) {
  const where = viewer.roles.includes("STUDENT") || viewer.roles.includes("PARENT")
    ? {
        tenantId,
        studentId: studentId ?? undefined,
        student: viewer.roles.includes("STUDENT")
          ? { userId: viewer.userId }
          : { guardians: { some: { userId: viewer.userId } } },
      }
    : tenantScope(tenantId, viewer.roles.includes("INSTITUTION_ADMIN") ? {} : { staffUserId: viewer.userId });

  const threads = await prisma.parentThread.findMany({
    where,
    orderBy: { updatedAt: "desc" },
    take: 50,
    include: {
      student: { select: { id: true, firstName: true, lastName: true } },
      staff: { select: { id: true, firstName: true, lastName: true } },
      messages: { orderBy: { createdAt: "asc" }, include: { sender: { select: { id: true, firstName: true, lastName: true } } } },
    },
  });
  return threads.map((thread) => ({
    id: thread.id,
    subject: thread.subject,
    student: { id: thread.student.id, name: personName(thread.student) },
    staff: { id: thread.staff.id, name: personName(thread.staff) },
    updatedAt: thread.updatedAt,
    messages: thread.messages.map((message) => ({
      id: message.id,
      body: message.body,
      createdAt: message.createdAt,
      mine: message.senderUserId === viewer.userId,
      senderName: personName(message.sender),
    })),
  }));
}

export async function openMessageThread(
  tenantId: string,
  viewer: PortalViewer,
  input: { studentId: string; staffUserId: string; subject: string; body: string },
) {
  await assertFamilyStudent(tenantId, viewer, input.studentId);
  const enrollment = await classContext(tenantId, input.studentId);
  const allowed = enrollment ? teachersOf(enrollment).some((teacher) => teacher.id === input.staffUserId) : false;
  if (!allowed && !viewer.roles.includes("INSTITUTION_ADMIN")) {
    throw new AppError(400, "Choose one of this student's teachers", "TEACHER_NOT_LINKED");
  }
  const thread = await prisma.parentThread.create({
    data: {
      tenantId,
      studentId: input.studentId,
      staffUserId: input.staffUserId,
      subject: input.subject.trim(),
      messages: { create: { senderUserId: viewer.userId, body: input.body.trim() } },
    },
    select: { id: true },
  });
  return { id: thread.id };
}

export async function replyMessageThread(tenantId: string, viewer: PortalViewer, threadId: string, body: string) {
  const thread = await prisma.parentThread.findFirst({
    where: { id: threadId, tenantId },
    include: { student: { select: { userId: true, guardians: { select: { userId: true } } } } },
  });
  if (!thread) throw new AppError(404, "Conversation not found", "THREAD_NOT_FOUND");
  const familyIds = [thread.student.userId, ...thread.student.guardians.map((guardian) => guardian.userId)].filter(Boolean);
  const staffOk = thread.staffUserId === viewer.userId || viewer.roles.includes("INSTITUTION_ADMIN");
  if (!staffOk && !familyIds.includes(viewer.userId)) {
    throw new AppError(403, "You can't reply in this conversation", "THREAD_FORBIDDEN");
  }
  await prisma.parentThreadMessage.create({ data: { threadId, senderUserId: viewer.userId, body: body.trim() } });
  await prisma.parentThread.update({ where: { id: threadId }, data: { updatedAt: new Date() } });
  return { sent: true };
}

export async function listSupportTickets(tenantId: string, viewer: PortalViewer, studentId?: string) {
  const family = viewer.roles.includes("STUDENT") || viewer.roles.includes("PARENT");
  const tickets = await prisma.supportTicket.findMany({
    where: family
      ? {
          tenantId,
          ...(studentId ? { studentId } : {}),
          student: viewer.roles.includes("STUDENT")
            ? { userId: viewer.userId }
            : { guardians: { some: { userId: viewer.userId } } },
        }
      : tenantScope(tenantId, {}),
    orderBy: { createdAt: "desc" },
    take: 80,
    include: { student: { select: { firstName: true, lastName: true } } },
  });
  return tickets.map((ticket) => ({
    id: ticket.id,
    studentName: personName(ticket.student),
    category: ticket.category,
    subject: ticket.subject,
    body: ticket.body,
    status: ticket.status,
    reply: ticket.reply,
    createdAt: ticket.createdAt,
    repliedAt: ticket.repliedAt,
  }));
}

export async function openSupportTicket(
  tenantId: string,
  viewer: PortalViewer,
  input: { studentId: string; category: string; subject: string; body: string },
) {
  await assertFamilyStudent(tenantId, viewer, input.studentId);
  const ticket = await prisma.supportTicket.create({
    data: {
      tenantId,
      studentId: input.studentId,
      openedById: viewer.userId,
      category: input.category.trim(),
      subject: input.subject.trim(),
      body: input.body.trim(),
    },
    select: { id: true },
  });
  return ticket;
}

export async function replySupportTicket(
  tenantId: string,
  userId: string,
  ticketId: string,
  input: { reply: string; status?: SupportTicketStatus },
) {
  const ticket = await prisma.supportTicket.findFirst({ where: tenantScope(tenantId, { id: ticketId }) });
  if (!ticket) throw new AppError(404, "Ticket not found", "TICKET_NOT_FOUND");
  await prisma.supportTicket.update({
    where: { id: ticketId },
    data: {
      reply: input.reply.trim(),
      status: input.status ?? SupportTicketStatus.RESOLVED,
      repliedById: userId,
      repliedAt: new Date(),
    },
  });
  return { updated: true };
}

export async function listPtmSlots(tenantId: string, viewer: PortalViewer, studentId?: string) {
  const staffFilter = viewer.roles.includes("STUDENT") || viewer.roles.includes("PARENT") ? null : viewer.userId;
  let teacherIds: string[] | null = null;
  if (studentId && (viewer.roles.includes("STUDENT") || viewer.roles.includes("PARENT"))) {
    await assertFamilyStudent(tenantId, viewer, studentId);
    const enrollment = await classContext(tenantId, studentId);
    teacherIds = enrollment ? teachersOf(enrollment).map((teacher) => teacher.id) : [];
  }
  const slots = await prisma.ptmSlot.findMany({
    where: {
      tenantId,
      startsAt: { gte: new Date(Date.now() - 60 * 60_000) },
      ...(staffFilter && !viewer.roles.includes("INSTITUTION_ADMIN") ? { staffUserId: staffFilter } : {}),
      ...(teacherIds ? { staffUserId: { in: teacherIds } } : {}),
    },
    orderBy: { startsAt: "asc" },
    take: 80,
    include: {
      staff: { select: { id: true, firstName: true, lastName: true } },
      booking: { include: { student: { select: { id: true, firstName: true, lastName: true } } } },
    },
  });
  return slots.map((slot) => ({
    id: slot.id,
    startsAt: slot.startsAt,
    durationMinutes: slot.durationMinutes,
    teacherName: personName(slot.staff),
    booking: slot.booking
      ? { id: slot.booking.id, studentId: slot.booking.studentId, studentName: personName(slot.booking.student) }
      : null,
  }));
}

export async function createPtmSlot(tenantId: string, userId: string, input: { startsAt: Date; durationMinutes: number }) {
  if (input.startsAt.getTime() < Date.now() - 5 * 60_000) {
    throw new AppError(400, "Choose a time that hasn't already passed", "PTM_IN_PAST");
  }
  return prisma.ptmSlot.create({
    data: { tenantId, staffUserId: userId, startsAt: input.startsAt, durationMinutes: input.durationMinutes },
    select: { id: true, startsAt: true, durationMinutes: true },
  });
}

export async function bookPtmSlot(tenantId: string, viewer: PortalViewer, slotId: string, studentId: string) {
  await assertFamilyStudent(tenantId, viewer, studentId);
  const slot = await prisma.ptmSlot.findFirst({
    where: { id: slotId, tenantId },
    include: { booking: true },
  });
  if (!slot) throw new AppError(404, "That meeting slot is no longer available", "PTM_NOT_FOUND");
  if (slot.booking) throw new AppError(409, "That slot was just booked", "PTM_TAKEN");
  if (slot.startsAt.getTime() < Date.now()) throw new AppError(400, "That slot has already started", "PTM_IN_PAST");
  const enrollment = await classContext(tenantId, studentId);
  if (!enrollment || !teachersOf(enrollment).some((teacher) => teacher.id === slot.staffUserId)) {
    throw new AppError(403, "This teacher doesn't teach the selected child", "PTM_FORBIDDEN");
  }
  const booking = await prisma.ptmBooking.create({
    data: { tenantId, slotId, studentId, bookedById: viewer.userId },
    select: { id: true },
  });
  return booking;
}

export async function cancelPtmBooking(tenantId: string, viewer: PortalViewer, bookingId: string) {
  const booking = await prisma.ptmBooking.findFirst({
    where: { id: bookingId, tenantId },
    include: { slot: true },
  });
  if (!booking) throw new AppError(404, "Booking not found", "PTM_NOT_FOUND");
  const owns =
    booking.bookedById === viewer.userId ||
    booking.slot.staffUserId === viewer.userId ||
    viewer.roles.includes("INSTITUTION_ADMIN");
  if (!owns) throw new AppError(403, "You can't cancel this booking", "PTM_FORBIDDEN");
  await prisma.ptmBooking.delete({ where: { id: bookingId } });
  return { cancelled: true };
}

export async function listPortalTestSeries(tenantId: string, viewer: PortalViewer, studentId: string) {
  await assertFamilyStudent(tenantId, viewer, studentId);
  const enrollment = await classContext(tenantId, studentId);
  const classId = enrollment?.classSection.academicClass.id;
  const series = await prisma.testSeries.findMany({
    where: {
      tenantId,
      status: TestSeriesStatus.PUBLISHED,
      ...(classId ? { OR: [{ classId }, { classId: null }] } : { classId: null }),
    },
    orderBy: { name: "asc" },
    include: {
      subject: { select: { name: true } },
      papers: {
        where: { status: TestSeriesStatus.PUBLISHED },
        orderBy: { sortOrder: "asc" },
        include: { attempts: { where: { studentId }, select: { score: true, maxScore: true, submittedAt: true } } },
      },
    },
  });
  return series.map((item) => ({
    id: item.id,
    name: item.name,
    description: item.description,
    subject: item.subject?.name ?? null,
    papers: item.papers.map((paper) => ({
      id: paper.id,
      title: paper.title,
      durationMinutes: paper.durationMinutes,
      attempt: paper.attempts[0]
        ? { score: Number(paper.attempts[0].score), maxScore: Number(paper.attempts[0].maxScore), submittedAt: paper.attempts[0].submittedAt }
        : null,
    })),
  }));
}

export async function getPortalTestPaper(tenantId: string, viewer: PortalViewer, studentId: string, paperId: string) {
  await assertFamilyStudent(tenantId, viewer, studentId);
  const paper = await prisma.testSeriesPaper.findFirst({
    where: { id: paperId, tenantId, status: TestSeriesStatus.PUBLISHED, series: { status: TestSeriesStatus.PUBLISHED } },
    include: {
      questions: {
        orderBy: { sortOrder: "asc" },
        include: { question: { include: { options: { orderBy: { sortOrder: "asc" } } } } },
      },
      attempts: { where: { studentId } },
    },
  });
  if (!paper) throw new AppError(404, "This paper is not published", "PAPER_NOT_FOUND");
  const attempt = paper.attempts[0];
  return {
    id: paper.id,
    title: paper.title,
    instructions: paper.instructions,
    durationMinutes: paper.durationMinutes,
    submitted: attempt
      ? { score: Number(attempt.score), maxScore: Number(attempt.maxScore), submittedAt: attempt.submittedAt }
      : null,
    questions: paper.questions.map((link) => ({
      id: link.questionId,
      text: link.question.questionText,
      marks: Number(link.marks),
      options: link.question.options.map((option) => ({
        id: option.id,
        text: option.optionText,
        correct: attempt ? option.isCorrect : undefined,
      })),
    })),
  };
}

export async function submitPortalTestPaper(
  tenantId: string,
  viewer: PortalViewer,
  studentId: string,
  paperId: string,
  answers: Array<{ questionId: string; optionId: string }>,
) {
  if (!viewer.roles.includes("STUDENT")) {
    throw new AppError(403, "Only the student can submit a test", "TEST_STUDENT_ONLY");
  }
  await assertFamilyStudent(tenantId, viewer, studentId);
  const paper = await prisma.testSeriesPaper.findFirst({
    where: { id: paperId, tenantId, status: TestSeriesStatus.PUBLISHED },
    include: {
      questions: { include: { question: { include: { options: true } } } },
    },
  });
  if (!paper) throw new AppError(404, "This paper is not published", "PAPER_NOT_FOUND");
  const existing = await prisma.testSeriesAttempt.findUnique({ where: { paperId_studentId: { paperId, studentId } } });
  if (existing) throw new AppError(409, "This paper was already submitted", "TEST_ALREADY_SUBMITTED");
  const chosen = new Map(answers.map((answer) => [answer.questionId, answer.optionId]));
  let score = 0;
  let maxScore = 0;
  for (const link of paper.questions) {
    const marks = Number(link.marks);
    maxScore += marks;
    const optionId = chosen.get(link.questionId);
    const option = link.question.options.find((item) => item.id === optionId);
    if (option?.isCorrect) score += marks;
  }
  const attempt = await prisma.testSeriesAttempt.create({
    data: { tenantId, paperId, studentId, answers, score, maxScore },
    select: { score: true, maxScore: true, submittedAt: true },
  });
  return { score: Number(attempt.score), maxScore: Number(attempt.maxScore), submittedAt: attempt.submittedAt };
}
