import type { Request, Response } from "express";
import { SupportTicketStatus } from "@prisma/client";
import { z } from "zod";
import {
  bookPtmSlot,
  cancelPtmBooking,
  createPtmSlot,
  getPortalTestPaper,
  listMessageTeachers,
  listMessageThreads,
  listPortalTestSeries,
  listPtmSlots,
  listSupportTickets,
  openMessageThread,
  openSupportTicket,
  replyMessageThread,
  replySupportTicket,
  submitPortalTestPaper,
} from "./family-desk.service.js";

function viewer(req: Request) {
  return { userId: req.auth!.userId, roles: req.auth!.roles };
}

const studentQuery = z.object({ studentId: z.string().min(1).optional() });
const threadBody = z.object({
  studentId: z.string().min(1),
  staffUserId: z.string().min(1),
  subject: z.string().trim().min(2).max(120),
  body: z.string().trim().min(1).max(4000),
});
const replyBody = z.object({ body: z.string().trim().min(1).max(4000) });
const ticketBody = z.object({
  studentId: z.string().min(1),
  category: z.string().trim().min(2).max(40),
  subject: z.string().trim().min(2).max(160),
  body: z.string().trim().min(1).max(4000),
});
const ticketReplyBody = z.object({
  reply: z.string().trim().min(1).max(4000),
  status: z.nativeEnum(SupportTicketStatus).optional(),
});
const slotBody = z.object({
  startsAt: z.coerce.date(),
  durationMinutes: z.coerce.number().int().min(5).max(120).default(20),
});
const bookBody = z.object({ studentId: z.string().min(1) });
const answersBody = z.object({
  answers: z.array(z.object({ questionId: z.string().min(1), optionId: z.string().min(1) })).max(200),
});

export async function listMessageThreadsController(req: Request, res: Response) {
  const { studentId } = studentQuery.parse(req.query);
  res.json({ data: await listMessageThreads(req.auth!.tenantId!, viewer(req), studentId) });
}

export async function listMessageTeachersController(req: Request, res: Response) {
  const { studentId } = z.object({ studentId: z.string().min(1) }).parse(req.query);
  res.json({ data: await listMessageTeachers(req.auth!.tenantId!, viewer(req), studentId) });
}

export async function openMessageThreadController(req: Request, res: Response) {
  res.status(201).json({ data: await openMessageThread(req.auth!.tenantId!, viewer(req), threadBody.parse(req.body)) });
}

export async function replyMessageThreadController(req: Request, res: Response) {
  const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
  const { body } = replyBody.parse(req.body);
  res.json({ data: await replyMessageThread(req.auth!.tenantId!, viewer(req), id, body) });
}

export async function listSupportTicketsController(req: Request, res: Response) {
  const { studentId } = studentQuery.parse(req.query);
  res.json({ data: await listSupportTickets(req.auth!.tenantId!, viewer(req), studentId) });
}

export async function openSupportTicketController(req: Request, res: Response) {
  res.status(201).json({ data: await openSupportTicket(req.auth!.tenantId!, viewer(req), ticketBody.parse(req.body)) });
}

export async function replySupportTicketController(req: Request, res: Response) {
  const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
  res.json({ data: await replySupportTicket(req.auth!.tenantId!, req.auth!.userId, id, ticketReplyBody.parse(req.body)) });
}

export async function listPtmSlotsController(req: Request, res: Response) {
  const { studentId } = studentQuery.parse(req.query);
  res.json({ data: await listPtmSlots(req.auth!.tenantId!, viewer(req), studentId) });
}

export async function createPtmSlotController(req: Request, res: Response) {
  res.status(201).json({ data: await createPtmSlot(req.auth!.tenantId!, req.auth!.userId, slotBody.parse(req.body)) });
}

export async function bookPtmSlotController(req: Request, res: Response) {
  const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
  const { studentId } = bookBody.parse(req.body);
  res.status(201).json({ data: await bookPtmSlot(req.auth!.tenantId!, viewer(req), id, studentId) });
}

export async function cancelPtmBookingController(req: Request, res: Response) {
  const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
  res.json({ data: await cancelPtmBooking(req.auth!.tenantId!, viewer(req), id) });
}

export async function listPortalTestSeriesController(req: Request, res: Response) {
  const { studentId } = z.object({ studentId: z.string().min(1) }).parse(req.params);
  res.json({ data: await listPortalTestSeries(req.auth!.tenantId!, viewer(req), studentId) });
}

export async function getPortalTestPaperController(req: Request, res: Response) {
  const { studentId, paperId } = z.object({ studentId: z.string().min(1), paperId: z.string().min(1) }).parse(req.params);
  res.json({ data: await getPortalTestPaper(req.auth!.tenantId!, viewer(req), studentId, paperId) });
}

export async function submitPortalTestPaperController(req: Request, res: Response) {
  const { studentId, paperId } = z.object({ studentId: z.string().min(1), paperId: z.string().min(1) }).parse(req.params);
  const { answers } = answersBody.parse(req.body);
  res.json({ data: await submitPortalTestPaper(req.auth!.tenantId!, viewer(req), studentId, paperId, answers) });
}
