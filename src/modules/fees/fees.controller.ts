import {
  DiscountType,
  FeeFineType,
  FeeInvoiceStatus,
  PaymentMode,
} from "@prisma/client";
import type { Request, Response } from "express";
import { z } from "zod";
import {
  assignFeeMaster,
  carryForwardPreviousDues,
  carryForwardPreviousDuesBatch,
  collectPayment,
  createFeeInvoice,
  createFeeDiscount,
  createFeeGroup,
  createFeeMaster,
  createCustomFee,
  createFeeType,
  createReceiptBook,
  deleteFeeDiscount,
  deleteFeeGroup,
  deleteFeeMaster,
  deleteFeeType,
  deleteReceiptBook,
  getFeeInvoice,
  getFeePayment,
  getFeeSettings,
  getFeeSetup,
  getFeeSummary,
  updateFeeSettings,
  listFeeInvoices,
  listFeeMasterAssignCandidates,
  listStudentFees,
  reorderFeeMasters,
  revertPayment,
  searchPayments,
  setFeeInvoiceStatus,
  setCustomFeeActive,
  updateAssignmentDiscount,
  updateFeeDiscount,
  updateFeeGroup,
  updateFeeMaster,
  updateFeeType,
  updateReceiptBook,
} from "./fees.service.js";
import {
  getFeeReminderStats,
  runFeeRemindersNow,
  sendStudentFeeReminder,
  updateFeeReminder,
} from "./fee-reminders.service.js";

const idParams = z.object({ id: z.string().min(1) });
const feeHeadKind = z.enum(["MANDATORY", "ONE_TIME", "OPTIONAL", "REFUNDABLE"]);
const feeTypeBody = z.object({
  name: z.string().trim().min(1).max(100),
  code: z.string().trim().max(30).nullable().optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  kind: feeHeadKind.optional(),
  applicableTo: z.string().trim().min(1).max(120).optional(),
  gstApplicable: z.boolean().optional(),
  defaultAmount: z.coerce.number().min(0).max(10_000_000).optional(),
  isActive: z.boolean().optional(),
});
const feeTypeUpdateBody = feeTypeBody.partial();
const feeGroupBody = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(1000).nullable().optional(),
  feeTypeIds: z.array(z.string().min(1)).max(200).default([]),
  isActive: z.boolean().optional(),
});
const feeGroupUpdateBody = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  feeTypeIds: z.array(z.string().min(1)).max(200).optional(),
  isActive: z.boolean().optional(),
});
const discountBody = z.object({
  name: z.string().trim().min(1).max(100),
  code: z.string().trim().max(30).nullable().optional(),
  category: z.string().trim().max(50).nullable().optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  type: z.nativeEnum(DiscountType),
  value: z.coerce.number().positive(),
});
const discountUpdateBody = discountBody.partial().extend({
  isActive: z.boolean().optional(),
});
const receiptBookBody = z.object({
  name: z.string().trim().min(1).max(100),
  prefix: z.string().trim().min(1).max(20),
  nextNumber: z.coerce.number().int().min(1).max(999999).default(1),
  isDefault: z.boolean().default(false),
});
const receiptBookUpdateBody = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  prefix: z.string().trim().min(1).max(20).optional(),
  nextNumber: z.coerce.number().int().min(1).max(999999).optional(),
  isDefault: z.boolean().optional(),
});
const feeMasterBody = z.object({
  academicSessionId: z.string().min(1),
  classSectionId: z.string().min(1).nullable().optional(),
  feeGroupId: z.string().min(1),
  feeTypeId: z.string().min(1),
  amount: z.coerce.number().positive(),
  dueDate: z.coerce.date().optional(),
  fineType: z.nativeEnum(FeeFineType).default(FeeFineType.NONE),
  fineValue: z.coerce.number().min(0).default(0),
  graceDays: z.coerce.number().int().min(0).max(365).default(0),
  isCustom: z.boolean().default(false),
  fineRanges: z
    .array(
      z.object({
        startDate: z.coerce.date(),
        endDate: z.coerce.date().nullable().optional(),
        amount: z.coerce.number().min(0),
        perDay: z.boolean().optional().default(false),
      }),
    )
    .max(20)
    .optional(),
});
const feeMasterUpdateBody = feeMasterBody.partial();
const customFeeBody = z.object({
  name: z.string().trim().min(1).max(100),
  amount: z.coerce.number().positive(),
  description: z.string().trim().max(1000).nullable().optional(),
  target: z.enum(["ALL", "INDIVIDUAL", "CLASS"]),
  classSectionId: z.string().min(1).nullable().optional(),
  academicSessionId: z.string().min(1).optional(),
  dueDate: z.coerce.date().optional(),
});
const customFeeActiveBody = z.object({
  isActive: z.boolean(),
});
const assignmentBody = z.object({
  enrollmentIds: z.array(z.string().min(1)).optional(),
});
const reorderMastersBody = z.object({
  orderedIds: z.array(z.string().min(1)).min(1),
});
const discountAssignmentBody = z.object({
  discountId: z.string().min(1).nullable(),
});
const studentFeeQuery = z.object({
  sessionId: z.string().min(1).optional(),
  asOf: z.coerce.date().optional(),
});
const paymentBody = z.object({
  studentId: z.string().min(1),
  academicSessionId: z.string().min(1),
  receiptBookId: z.string().min(1).optional(),
  paymentDate: z.coerce.date(),
  paymentMode: z.nativeEnum(PaymentMode),
  note: z.string().trim().max(1000).nullable().optional(),
  items: z.array(z.object({
    assignmentId: z.string().min(1),
    amount: z.coerce.number().positive(),
    discountAmount: z.coerce.number().min(0).optional(),
    fineAmount: z.coerce.number().min(0).optional(),
  })).min(1),
});
const paymentSearchQuery = z.object({ query: z.string().trim().max(100).optional() });
const invoiceBody = z.object({
  studentId: z.string().min(1),
  academicSessionId: z.string().min(1),
  dueDate: z.coerce.date().optional(),
  assignmentIds: z.array(z.string().min(1)).min(1).max(100),
  note: z.string().trim().max(1000).nullable().optional(),
});
const invoiceQuery = z.object({
  academicSessionId: z.string().min(1).optional(),
  status: z.nativeEnum(FeeInvoiceStatus).optional(),
  query: z.string().trim().max(100).optional(),
});
const invoiceStatusBody = z.object({ status: z.nativeEnum(FeeInvoiceStatus) });
const revertBody = z.object({ reason: z.string().trim().min(3).max(1000) });
const summaryQuery = z.object({
  sessionId: z.string().min(1),
  asOf: z.coerce.date().optional(),
});
const reminderStepBody = z.object({
  id: z.string().optional(),
  days: z.coerce.number().int().min(0).max(90),
  when: z.enum(["before", "after"]),
  notice: z.string().trim().min(1).max(120),
  email: z.boolean(),
  sms: z.boolean(),
});
const reminderBody = z.object({
  autoReminder: z.boolean(),
  reminderDaysBefore: z.coerce.number().int().min(0).max(90).optional().default(3),
  reminderDaysAfter: z.coerce.number().int().min(0).max(90).optional().default(1),
  reminderEmailEnabled: z.boolean().optional(),
  reminderSmsEnabled: z.boolean().optional(),
  reminderExecutionTime: z.string().trim().optional(),
  reminderSkipWeekends: z.boolean().optional(),
  reminderMinBalance: z.boolean().optional(),
  reminderSteps: z.array(reminderStepBody).min(1).max(10).optional(),
});
const reminderRunBody = z.object({
  sessionId: z.string().min(1).optional(),
});
const studentReminderBody = z.object({
  studentId: z.string().min(1),
  sessionId: z.string().min(1).optional(),
});
const carryForwardBody = z.object({
  fromSessionId: z.string().min(1),
  targetEnrollmentId: z.string().min(1),
  dueDate: z.coerce.date(),
  asOf: z.coerce.date().optional(),
  amount: z.coerce.number().positive().optional(),
});
const carryForwardBatchBody = z.object({
  fromSessionId: z.string().min(1),
  toSessionId: z.string().min(1),
  dueDate: z.coerce.date(),
  items: z
    .array(
      z.object({
        studentId: z.string().min(1),
        amount: z.coerce.number().positive().optional(),
      }),
    )
    .min(1)
    .max(1000),
});

export async function getFeeSetupController(req: Request, res: Response) {
  res.json({ data: await getFeeSetup(req.auth!.tenantId!) });
}

const optionalReceiptText = (max: number) => z.string().trim().max(max).nullable().optional();
const receiptConfigBody = z.object({
  headerNote: optionalReceiptText(300),
  footerNote: optionalReceiptText(300),
  termsText: optionalReceiptText(2000),
  showSessionBalance: z.boolean().default(true),
  showCollector: z.boolean().default(true),
  showAmountInWords: z.boolean().default(true),
  showSignatures: z.boolean().default(true),
  signatureLeftLabel: optionalReceiptText(60),
  signatureRightLabel: optionalReceiptText(60),
  copies: z.union([z.literal(1), z.literal(2)]).default(1),
});
const feeSettingsBody = z.object({
  allowDuplicateInvoice: z.boolean().optional(),
  allowCustomFeeReceipt: z.boolean().optional(),
  dueDateWiseFeeOrdering: z.boolean().optional(),
  feesDueDays: z.coerce.number().int().min(1).max(365).optional(),
  receiptConfig: receiptConfigBody.optional(),
});

export async function getFeeSettingsController(req: Request, res: Response) {
  res.json({ data: await getFeeSettings(req.auth!.tenantId!) });
}

export async function updateFeeSettingsController(req: Request, res: Response) {
  res.json({
    data: await updateFeeSettings(req.auth!.tenantId!, feeSettingsBody.parse(req.body)),
  });
}

export async function createFeeTypeController(req: Request, res: Response) {
  res.status(201).json({
    data: await createFeeType(req.auth!.tenantId!, feeTypeBody.parse(req.body)),
  });
}

export async function updateFeeTypeController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  res.json({
    data: await updateFeeType(req.auth!.tenantId!, id, feeTypeUpdateBody.parse(req.body)),
  });
}

export async function deleteFeeTypeController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  const data = await deleteFeeType(req.auth!.tenantId!, id);
  if ("deleted" in data && data.deleted) {
    res.status(204).send();
    return;
  }
  res.json({ data });
}

export async function createFeeGroupController(req: Request, res: Response) {
  res.status(201).json({
    data: await createFeeGroup(req.auth!.tenantId!, feeGroupBody.parse(req.body)),
  });
}

export async function updateFeeGroupController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  res.json({
    data: await updateFeeGroup(req.auth!.tenantId!, id, feeGroupUpdateBody.parse(req.body)),
  });
}

export async function deleteFeeGroupController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  await deleteFeeGroup(req.auth!.tenantId!, id);
  res.status(204).send();
}

export async function createFeeDiscountController(req: Request, res: Response) {
  res.status(201).json({
    data: await createFeeDiscount(req.auth!.tenantId!, discountBody.parse(req.body)),
  });
}

export async function updateFeeDiscountController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  res.json({
    data: await updateFeeDiscount(req.auth!.tenantId!, id, discountUpdateBody.parse(req.body)),
  });
}

export async function deleteFeeDiscountController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  const data = await deleteFeeDiscount(req.auth!.tenantId!, id);
  if ("deleted" in data && data.deleted) {
    res.status(204).send();
    return;
  }
  res.json({ data });
}

export async function createReceiptBookController(req: Request, res: Response) {
  res.status(201).json({
    data: await createReceiptBook(req.auth!.tenantId!, receiptBookBody.parse(req.body)),
  });
}

export async function updateReceiptBookController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  res.json({
    data: await updateReceiptBook(req.auth!.tenantId!, id, receiptBookUpdateBody.parse(req.body)),
  });
}

export async function deleteReceiptBookController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  await deleteReceiptBook(req.auth!.tenantId!, id);
  res.status(204).send();
}

export async function createFeeMasterController(req: Request, res: Response) {
  res.status(201).json({
    data: await createFeeMaster(req.auth!.tenantId!, feeMasterBody.parse(req.body)),
  });
}

export async function createCustomFeeController(req: Request, res: Response) {
  res.status(201).json({
    data: await createCustomFee(req.auth!.tenantId!, customFeeBody.parse(req.body)),
  });
}

export async function setCustomFeeActiveController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  const { isActive } = customFeeActiveBody.parse(req.body);
  res.json({
    data: await setCustomFeeActive(req.auth!.tenantId!, id, isActive),
  });
}

export async function updateFeeMasterController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  res.json({
    data: await updateFeeMaster(req.auth!.tenantId!, id, feeMasterUpdateBody.parse(req.body)),
  });
}

export async function deleteFeeMasterController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  await deleteFeeMaster(req.auth!.tenantId!, id);
  res.status(204).send();
}

export async function assignFeeMasterController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  const { enrollmentIds } = assignmentBody.parse(req.body);
  res.json({ data: await assignFeeMaster(req.auth!.tenantId!, id, enrollmentIds) });
}

export async function listFeeMasterAssignCandidatesController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  res.json({ data: await listFeeMasterAssignCandidates(req.auth!.tenantId!, id) });
}

export async function reorderFeeMastersController(req: Request, res: Response) {
  const { orderedIds } = reorderMastersBody.parse(req.body);
  res.json({ data: await reorderFeeMasters(req.auth!.tenantId!, orderedIds) });
}

export async function updateAssignmentDiscountController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  const { discountId } = discountAssignmentBody.parse(req.body);
  res.json({
    data: await updateAssignmentDiscount(req.auth!.tenantId!, id, discountId),
  });
}

export async function listStudentFeesController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  const { sessionId, asOf } = studentFeeQuery.parse(req.query);
  res.json({
    data: await listStudentFees(req.auth!.tenantId!, id, sessionId, asOf),
  });
}

export async function collectPaymentController(req: Request, res: Response) {
  const data = await collectPayment(
    req.auth!.tenantId!,
    req.auth!.userId,
    paymentBody.parse(req.body),
  );
  res.status(201).json({ data });
}

export async function getFeePaymentController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  res.json({ data: await getFeePayment(req.auth!.tenantId!, id) });
}

export async function searchPaymentsController(req: Request, res: Response) {
  const { query } = paymentSearchQuery.parse(req.query);
  res.json({ data: await searchPayments(req.auth!.tenantId!, query) });
}

export async function createFeeInvoiceController(req: Request, res: Response) {
  res.status(201).json({
    data: await createFeeInvoice(
      req.auth!.tenantId!,
      req.auth!.userId,
      invoiceBody.parse(req.body),
    ),
  });
}

export async function listFeeInvoicesController(req: Request, res: Response) {
  res.json({
    data: await listFeeInvoices(req.auth!.tenantId!, invoiceQuery.parse(req.query)),
  });
}

export async function getFeeInvoiceController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  res.json({ data: await getFeeInvoice(req.auth!.tenantId!, id) });
}

export async function setFeeInvoiceStatusController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  const { status } = invoiceStatusBody.parse(req.body);
  res.json({ data: await setFeeInvoiceStatus(req.auth!.tenantId!, id, status) });
}

export async function revertPaymentController(req: Request, res: Response) {
  const { id } = idParams.parse(req.params);
  const { reason } = revertBody.parse(req.body);
  res.json({ data: await revertPayment(req.auth!.tenantId!, id, reason) });
}

export async function getFeeSummaryController(req: Request, res: Response) {
  const { sessionId, asOf } = summaryQuery.parse(req.query);
  res.json({
    data: await getFeeSummary(req.auth!.tenantId!, sessionId, asOf),
  });
}

export async function updateFeeReminderController(req: Request, res: Response) {
  const body = reminderBody.parse(req.body);
  res.json({
    data: await updateFeeReminder(req.auth!.tenantId!, {
      autoReminder: body.autoReminder,
      reminderDaysBefore: body.reminderDaysBefore,
      reminderDaysAfter: body.reminderDaysAfter,
      reminderEmailEnabled: body.reminderEmailEnabled,
      reminderSmsEnabled: body.reminderSmsEnabled,
      reminderExecutionTime: body.reminderExecutionTime,
      reminderSkipWeekends: body.reminderSkipWeekends,
      reminderMinBalance: body.reminderMinBalance,
      reminderSteps: body.reminderSteps,
    }),
  });
}

export async function runFeeRemindersController(req: Request, res: Response) {
  const { sessionId } = reminderRunBody.parse(req.body ?? {});
  res.json({
    data: await runFeeRemindersNow(req.auth!.tenantId!, req.auth!.userId, sessionId),
  });
}

export async function sendStudentFeeReminderController(req: Request, res: Response) {
  const { studentId, sessionId } = studentReminderBody.parse(req.body);
  res.json({
    data: await sendStudentFeeReminder(
      req.auth!.tenantId!,
      req.auth!.userId,
      studentId,
      sessionId,
    ),
  });
}

export async function getFeeReminderStatsController(req: Request, res: Response) {
  res.json({ data: await getFeeReminderStats(req.auth!.tenantId!) });
}

export async function carryForwardPreviousDuesController(req: Request, res: Response) {
  res.status(201).json({
    data: await carryForwardPreviousDues(
      req.auth!.tenantId!,
      carryForwardBody.parse(req.body),
    ),
  });
}

export async function carryForwardPreviousDuesBatchController(req: Request, res: Response) {
  res.json({
    data: await carryForwardPreviousDuesBatch(
      req.auth!.tenantId!,
      carryForwardBatchBody.parse(req.body),
    ),
  });
}
