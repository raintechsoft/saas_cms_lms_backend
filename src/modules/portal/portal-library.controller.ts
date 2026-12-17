import type { Request, Response } from "express";
import { LibraryLoanStatus, LibraryReservationStatus } from "@prisma/client";
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import { assertAccessibleStudent } from "./portal-access.js";

const params = z.object({ studentId: z.string().min(1) });

/** Books currently with the child plus recent returns. */
export async function getPortalLibraryController(req: Request, res: Response) {
  const { studentId } = params.parse(req.params);
  const tenantId = req.auth!.tenantId!;
  await assertAccessibleStudent(tenantId, { userId: req.auth!.userId, roles: req.auth!.roles }, studentId);

  const [settings, membership, reservations, catalog, loans] = await Promise.all([
    prisma.tenantLibrarySetting.findUnique({
      where: { tenantId },
      select: { enableReservations: true, showAvailabilityToStudents: true, allowMemberSelfRegistration: true },
    }),
    prisma.libraryMembership.findUnique({ where: { tenantId_studentId: { tenantId, studentId } } }),
    prisma.libraryReservation.findMany({
      where: { tenantId, studentId, status: LibraryReservationStatus.PENDING },
      include: { book: { select: { title: true } } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.libraryBook.findMany({
      where: { tenantId, isActive: true },
      orderBy: { title: "asc" },
      take: 80,
      select: { id: true, title: true, author: true, availableCopies: true, totalCopies: true },
    }),
    prisma.libraryLoan.findMany({
      where: { tenantId, studentId },
      orderBy: { issuedAt: "desc" },
      take: 50,
      include: { book: { select: { id: true, title: true, author: true, accessionNo: true } } },
    }),
  ]);
  const now = Date.now();
  const rows = loans.map((loan) => ({
    id: loan.id,
    book: loan.book,
    issuedAt: loan.issuedAt,
    dueAt: loan.dueAt,
    returnedAt: loan.returnedAt,
    status: loan.status,
    isOverdue: !loan.returnedAt && loan.dueAt.getTime() < now,
    fineAmount: loan.fineAmount ? Number(loan.fineAmount) : 0,
  }));
  const showCatalog = Boolean(settings?.showAvailabilityToStudents);
  res.json({
    data: {
      current: rows.filter((row) => row.status === LibraryLoanStatus.ISSUED),
      history: rows.filter((row) => row.status !== LibraryLoanStatus.ISSUED),
      member: Boolean(membership),
      canJoin: Boolean(settings?.allowMemberSelfRegistration) && !membership,
      canReserve: Boolean(settings?.enableReservations),
      catalog: showCatalog ? catalog : [],
      reservations: reservations.map((row) => ({ id: row.id, bookId: row.bookId, title: row.book.title, createdAt: row.createdAt })),
    },
  });
}

export async function joinPortalLibraryController(req: Request, res: Response) {
  const { studentId } = params.parse(req.params);
  const tenantId = req.auth!.tenantId!;
  await assertAccessibleStudent(tenantId, { userId: req.auth!.userId, roles: req.auth!.roles }, studentId);
  const settings = await prisma.tenantLibrarySetting.findUnique({ where: { tenantId } });
  if (!settings?.allowMemberSelfRegistration) {
    throw new AppError(403, "The library is not open for self registration", "LIBRARY_JOIN_CLOSED");
  }
  await prisma.libraryMembership.upsert({
    where: { tenantId_studentId: { tenantId, studentId } },
    create: { tenantId, studentId },
    update: {},
  });
  res.status(201).json({ data: { member: true } });
}

export async function reservePortalBookController(req: Request, res: Response) {
  const { studentId } = params.parse(req.params);
  const { bookId } = z.object({ bookId: z.string().min(1) }).parse(req.body);
  const tenantId = req.auth!.tenantId!;
  await assertAccessibleStudent(tenantId, { userId: req.auth!.userId, roles: req.auth!.roles }, studentId);
  const settings = await prisma.tenantLibrarySetting.findUnique({ where: { tenantId } });
  if (!settings?.enableReservations) {
    throw new AppError(403, "Book reservations are turned off", "LIBRARY_RESERVE_OFF");
  }
  const book = await prisma.libraryBook.findFirst({ where: { id: bookId, tenantId, isActive: true } });
  if (!book) throw new AppError(404, "Book not found", "BOOK_NOT_FOUND");
  if (book.availableCopies > 0) {
    throw new AppError(400, "This book is on the shelf. Ask the library to issue it.", "BOOK_AVAILABLE");
  }
  const existing = await prisma.libraryReservation.findFirst({
    where: { tenantId, bookId, studentId, status: LibraryReservationStatus.PENDING },
  });
  if (existing) throw new AppError(409, "You already reserved this book", "ALREADY_RESERVED");
  const row = await prisma.libraryReservation.create({ data: { tenantId, bookId, studentId }, select: { id: true } });
  res.status(201).json({ data: row });
}

export async function listLibraryReservationsController(req: Request, res: Response) {
  const rows = await prisma.libraryReservation.findMany({
    where: { tenantId: req.auth!.tenantId!, status: LibraryReservationStatus.PENDING },
    orderBy: { createdAt: "asc" },
    take: 100,
    include: {
      book: { select: { title: true } },
      student: { select: { firstName: true, lastName: true, admissionNumber: true } },
    },
  });
  res.json({
    data: rows.map((row) => ({
      id: row.id,
      title: row.book.title,
      studentName: `${row.student.firstName} ${row.student.lastName ?? ""}`.trim(),
      admissionNumber: row.student.admissionNumber,
      createdAt: row.createdAt,
    })),
  });
}

export async function fulfillLibraryReservationController(req: Request, res: Response) {
  const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
  const row = await prisma.libraryReservation.findFirst({ where: { id, tenantId: req.auth!.tenantId! } });
  if (!row) throw new AppError(404, "Reservation not found", "RESERVATION_NOT_FOUND");
  await prisma.libraryReservation.update({ where: { id }, data: { status: LibraryReservationStatus.FULFILLED } });
  res.json({ data: { fulfilled: true } });
}
