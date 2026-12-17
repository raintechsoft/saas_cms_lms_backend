import type {
  NotificationTriggerModule,
  NotificationTriggerPriority,
  NotificationTriggerSendTiming,
} from "@prisma/client";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import { tenantScope } from "../../lib/tenant-scope.js";
import { fireTrigger, sendTriggerTest } from "../notifications/trigger-dispatcher.js";

type SeedTrigger = {
  key: string;
  name: string;
  description: string;
  module: NotificationTriggerModule;
  eventKey: string;
  eventLabel: string;
  priority?: NotificationTriggerPriority;
  sendTiming?: NotificationTriggerSendTiming;
  channelWhatsapp?: boolean;
  channelEmail?: boolean;
  channelPush?: boolean;
  channelSms?: boolean;
  recipientStudent?: boolean;
  recipientParent?: boolean;
  recipientStaff?: boolean;
  isActive?: boolean;
  isScheduledToday?: boolean;
};

const DEFAULT_TRIGGERS: SeedTrigger[] = [
  // Admission (8)
  {
    key: "admission_confirmation",
    name: "Admission Confirmation",
    description: "Notify when admission is approved",
    module: "ADMISSION",
    eventKey: "admission_approved",
    eventLabel: "On Admission Approved",
    priority: "HIGH",
    channelSms: true,
  },
  {
    key: "admission_rejected",
    name: "Admission Rejected",
    description: "Notify when application is rejected",
    module: "ADMISSION",
    eventKey: "admission_rejected",
    eventLabel: "On Admission Rejected",
    priority: "MEDIUM",
    recipientStudent: false,
  },
  {
    key: "admission_document_request",
    name: "Document Request",
    description: "Ask for pending admission documents",
    module: "ADMISSION",
    eventKey: "docs_requested",
    eventLabel: "On Documents Requested",
  },
  {
    key: "admission_fee_pending",
    name: "Admission Fee Pending",
    description: "Remind unpaid admission fee",
    module: "ADMISSION",
    eventKey: "admission_fee_due",
    eventLabel: "On Fee Pending",
    priority: "HIGH",
    channelSms: true,
  },
  {
    key: "admission_interview",
    name: "Interview Scheduled",
    description: "Share interview slot details",
    module: "ADMISSION",
    eventKey: "interview_scheduled",
    eventLabel: "On Interview Scheduled",
    sendTiming: "SCHEDULED",
    isScheduledToday: true,
  },
  {
    key: "admission_waitlist",
    name: "Waitlist Update",
    description: "Update waitlisted applicants",
    module: "ADMISSION",
    eventKey: "waitlist_updated",
    eventLabel: "On Waitlist Change",
    isActive: false,
  },
  {
    key: "admission_offer_letter",
    name: "Offer Letter Issued",
    description: "Send digital offer letter",
    module: "ADMISSION",
    eventKey: "offer_issued",
    eventLabel: "On Offer Issued",
    priority: "HIGH",
  },
  {
    key: "admission_enrollment_complete",
    name: "Enrollment Complete",
    description: "Welcome after enrollment",
    module: "ADMISSION",
    eventKey: "enrollment_complete",
    eventLabel: "On Enrollment Complete",
    channelPush: true,
  },
  // Fees (10)
  {
    key: "fee_due_reminder",
    name: "Fee Due Reminder",
    description: "Remind before fee due date",
    module: "FEES",
    eventKey: "fee_due_soon",
    eventLabel: "3 Days Before Due Date",
    priority: "HIGH",
    channelSms: true,
    sendTiming: "SCHEDULED",
    isScheduledToday: true,
  },
  {
    key: "fee_overdue",
    name: "Fee Overdue Alert",
    description: "Alert after due date passes",
    module: "FEES",
    eventKey: "fee_overdue",
    eventLabel: "On Fee Overdue",
    priority: "HIGH",
    channelSms: true,
  },
  {
    key: "fee_payment_success",
    name: "Payment Success",
    description: "Confirm successful payment",
    module: "FEES",
    eventKey: "payment_success",
    eventLabel: "On Payment Success",
  },
  {
    key: "fee_payment_failed",
    name: "Payment Failed",
    description: "Notify failed online payment",
    module: "FEES",
    eventKey: "payment_failed",
    eventLabel: "On Payment Failed",
    priority: "HIGH",
  },
  {
    key: "fee_receipt_generated",
    name: "Receipt Generated",
    description: "Share fee receipt link",
    module: "FEES",
    eventKey: "receipt_generated",
    eventLabel: "On Receipt Generated",
    channelWhatsapp: true,
    channelPush: false,
  },
  {
    key: "fee_concession_approved",
    name: "Concession Approved",
    description: "Notify concession approval",
    module: "FEES",
    eventKey: "concession_approved",
    eventLabel: "On Concession Approved",
    recipientStaff: true,
  },
  {
    key: "fee_installment_due",
    name: "Installment Due",
    description: "Upcoming installment reminder",
    module: "FEES",
    eventKey: "installment_due",
    eventLabel: "2 Days Before Installment",
    sendTiming: "SCHEDULED",
    isScheduledToday: true,
  },
  {
    key: "fee_partial_payment",
    name: "Partial Payment Received",
    description: "Acknowledge partial payment",
    module: "FEES",
    eventKey: "partial_payment",
    eventLabel: "On Partial Payment",
  },
  {
    key: "fee_defaulter_list",
    name: "Defaulter List Alert",
    description: "Daily defaulter digest for staff",
    module: "FEES",
    eventKey: "defaulter_digest",
    eventLabel: "Daily at 9 AM",
    recipientStudent: false,
    recipientParent: false,
    recipientStaff: true,
    sendTiming: "SCHEDULED",
    isScheduledToday: true,
  },
  {
    key: "fee_refund_processed",
    name: "Refund Processed",
    description: "Confirm refund completion",
    module: "FEES",
    eventKey: "refund_processed",
    eventLabel: "On Refund Processed",
    isActive: false,
  },
  // Academics (9)
  {
    key: "timetable_updated",
    name: "Timetable Updated",
    description: "Notify timetable changes",
    module: "ACADEMICS",
    eventKey: "timetable_updated",
    eventLabel: "On Timetable Update",
  },
  {
    key: "homework_assigned",
    name: "Homework Assigned",
    description: "New homework notification",
    module: "ACADEMICS",
    eventKey: "homework_assigned",
    eventLabel: "On Homework Assigned",
    channelPush: true,
  },
  {
    key: "homework_due",
    name: "Homework Due Reminder",
    description: "Remind before homework due",
    module: "ACADEMICS",
    eventKey: "homework_due",
    eventLabel: "1 Day Before Due",
    sendTiming: "SCHEDULED",
  },
  {
    key: "class_cancelled",
    name: "Class Cancelled",
    description: "Notify cancelled class",
    module: "ACADEMICS",
    eventKey: "class_cancelled",
    eventLabel: "On Class Cancelled",
    priority: "HIGH",
    channelSms: true,
  },
  {
    key: "substitution_assigned",
    name: "Substitution Assigned",
    description: "Staff substitution alert",
    module: "ACADEMICS",
    eventKey: "substitution",
    eventLabel: "On Substitution Assigned",
    recipientStudent: false,
    recipientParent: false,
    recipientStaff: true,
  },
  {
    key: "syllabus_published",
    name: "Syllabus Published",
    description: "New syllabus available",
    module: "ACADEMICS",
    eventKey: "syllabus_published",
    eventLabel: "On Syllabus Publish",
  },
  {
    key: "live_class_starting",
    name: "Live Class Starting",
    description: "Join reminder for live class",
    module: "ACADEMICS",
    eventKey: "live_class_soon",
    eventLabel: "15 Min Before Start",
    sendTiming: "SCHEDULED",
    isScheduledToday: true,
  },
  {
    key: "assignment_graded",
    name: "Assignment Graded",
    description: "Notify when marks are published",
    module: "ACADEMICS",
    eventKey: "assignment_graded",
    eventLabel: "On Assignment Graded",
  },
  {
    key: "academic_calendar_update",
    name: "Calendar Update",
    description: "Academic calendar change",
    module: "ACADEMICS",
    eventKey: "calendar_updated",
    eventLabel: "On Calendar Update",
    isActive: false,
  },
  // Examinations (8)
  {
    key: "exam_schedule_published",
    name: "Exam Schedule Published",
    description: "Share exam timetable",
    module: "EXAMINATIONS",
    eventKey: "exam_schedule",
    eventLabel: "On Schedule Published",
    priority: "HIGH",
  },
  {
    key: "admit_card_ready",
    name: "Admit Card Ready",
    description: "Admit card download link",
    module: "EXAMINATIONS",
    eventKey: "admit_card_ready",
    eventLabel: "On Admit Card Ready",
    channelWhatsapp: true,
  },
  {
    key: "exam_reminder",
    name: "Exam Reminder",
    description: "Day-before exam reminder",
    module: "EXAMINATIONS",
    eventKey: "exam_tomorrow",
    eventLabel: "1 Day Before Exam",
    sendTiming: "SCHEDULED",
    isScheduledToday: true,
  },
  {
    key: "result_published",
    name: "Result Published",
    description: "Notify when results go live",
    module: "EXAMINATIONS",
    eventKey: "result_published",
    eventLabel: "On Result Published",
    priority: "HIGH",
    channelSms: true,
  },
  {
    key: "revaluation_update",
    name: "Revaluation Update",
    description: "Revaluation status change",
    module: "EXAMINATIONS",
    eventKey: "revaluation_update",
    eventLabel: "On Revaluation Update",
  },
  {
    key: "marksheet_available",
    name: "Marksheet Available",
    description: "Digital marksheet ready",
    module: "EXAMINATIONS",
    eventKey: "marksheet_ready",
    eventLabel: "On Marksheet Ready",
  },
  {
    key: "exam_hall_ticket",
    name: "Hall Ticket Issued",
    description: "Hall ticket notification",
    module: "EXAMINATIONS",
    eventKey: "hall_ticket",
    eventLabel: "On Hall Ticket Issued",
  },
  {
    key: "exam_cancelled",
    name: "Exam Cancelled",
    description: "Urgent exam cancellation",
    module: "EXAMINATIONS",
    eventKey: "exam_cancelled",
    eventLabel: "On Exam Cancelled",
    priority: "HIGH",
    channelSms: true,
    isActive: false,
  },
  // Attendance (5)
  {
    key: "student_absent",
    name: "Student Absent Alert",
    description: "Notify parents on absence",
    module: "ATTENDANCE",
    eventKey: "student_absent",
    eventLabel: "On Marked Absent",
    priority: "HIGH",
    channelSms: true,
    recipientStudent: false,
  },
  {
    key: "late_arrival",
    name: "Late Arrival",
    description: "Notify late check-in",
    module: "ATTENDANCE",
    eventKey: "late_arrival",
    eventLabel: "On Late Arrival",
  },
  {
    key: "attendance_summary",
    name: "Weekly Attendance Summary",
    description: "Weekly attendance digest",
    module: "ATTENDANCE",
    eventKey: "attendance_weekly",
    eventLabel: "Every Monday 8 AM",
    sendTiming: "SCHEDULED",
  },
  {
    key: "low_attendance_warning",
    name: "Low Attendance Warning",
    description: "Alert when attendance drops",
    module: "ATTENDANCE",
    eventKey: "low_attendance",
    eventLabel: "Below 75% Threshold",
    priority: "HIGH",
  },
  {
    key: "staff_absent",
    name: "Staff Absent Alert",
    description: "Notify HR of staff absence",
    module: "ATTENDANCE",
    eventKey: "staff_absent",
    eventLabel: "On Staff Absent",
    recipientStudent: false,
    recipientParent: false,
    recipientStaff: true,
    isActive: false,
  },
  // HR (5)
  {
    key: "leave_approved",
    name: "Leave Approved",
    description: "Staff leave approval notice",
    module: "HR",
    eventKey: "leave_approved",
    eventLabel: "On Leave Approved",
    recipientStudent: false,
    recipientParent: false,
    recipientStaff: true,
  },
  {
    key: "leave_rejected",
    name: "Leave Rejected",
    description: "Staff leave rejection notice",
    module: "HR",
    eventKey: "leave_rejected",
    eventLabel: "On Leave Rejected",
    recipientStudent: false,
    recipientParent: false,
    recipientStaff: true,
  },
  {
    key: "payroll_processed",
    name: "Payroll Processed",
    description: "Salary processed confirmation",
    module: "HR",
    eventKey: "payroll_processed",
    eventLabel: "On Payroll Processed",
    recipientStudent: false,
    recipientParent: false,
    recipientStaff: true,
    priority: "HIGH",
  },
  {
    key: "staff_announcement",
    name: "Staff Announcement",
    description: "Broadcast HR announcements",
    module: "HR",
    eventKey: "staff_announcement",
    eventLabel: "On Announcement Publish",
    recipientStudent: false,
    recipientParent: false,
    recipientStaff: true,
  },
  {
    key: "appraisal_reminder",
    name: "Appraisal Reminder",
    description: "Upcoming appraisal cycle",
    module: "HR",
    eventKey: "appraisal_reminder",
    eventLabel: "7 Days Before Cycle",
    recipientStudent: false,
    recipientParent: false,
    recipientStaff: true,
    sendTiming: "SCHEDULED",
    isActive: false,
  },
  // General (3)
  {
    key: "school_announcement",
    name: "School Announcement",
    description: "General campus announcements",
    module: "GENERAL",
    eventKey: "announcement",
    eventLabel: "On Announcement Publish",
    recipientStaff: true,
  },
  {
    key: "holiday_notice",
    name: "Holiday Notice",
    description: "Notify declared holidays",
    module: "GENERAL",
    eventKey: "holiday_declared",
    eventLabel: "On Holiday Declared",
    recipientStaff: true,
  },
  {
    key: "emergency_alert",
    name: "Emergency Alert",
    description: "Critical campus emergency",
    module: "GENERAL",
    eventKey: "emergency",
    eventLabel: "On Emergency Raised",
    priority: "HIGH",
    channelSms: true,
    recipientStaff: true,
    sendTiming: "IMMEDIATELY",
  },
  // Added with the trigger engine
  {
    key: "admission_received",
    name: "Application Received",
    description: "Acknowledge an online admission application",
    module: "ADMISSION",
    eventKey: "admission_received",
    eventLabel: "On Online Application Submitted",
    recipientStudent: false,
    channelPush: false,
  },
  {
    key: "student_leave_approved",
    name: "Student Leave Approved",
    description: "Tell parents a leave request was approved",
    module: "ATTENDANCE",
    eventKey: "student_leave_approved",
    eventLabel: "On Student Leave Approved",
  },
  {
    key: "student_leave_rejected",
    name: "Student Leave Rejected",
    description: "Tell parents a leave request was rejected",
    module: "ATTENDANCE",
    eventKey: "student_leave_rejected",
    eventLabel: "On Student Leave Rejected",
  },
  {
    key: "library_overdue",
    name: "Library Book Overdue",
    description: "Remind when a borrowed book is overdue",
    module: "GENERAL",
    eventKey: "library_overdue",
    eventLabel: "Daily, when a loan is overdue",
    sendTiming: "SCHEDULED",
    channelWhatsapp: false,
  },
  {
    key: "library_due_reminder",
    name: "Library Return Reminder",
    description: "Remind a day before a library book is due",
    module: "GENERAL",
    eventKey: "library_due_soon",
    eventLabel: "1 Day Before Due",
    sendTiming: "SCHEDULED",
    channelWhatsapp: false,
    channelEmail: false,
  },
  {
    key: "transport_pickup_drop",
    name: "Transport Pickup / Drop",
    description: "Tell parents when the child boards or leaves the school bus",
    module: "GENERAL",
    eventKey: "transport_pickup_drop",
    eventLabel: "On Bus Pickup / Drop Marked",
    recipientStudent: false,
    channelEmail: false,
    channelWhatsapp: false,
  },
];

/** Starter messages using the variables each event supplies. */
const DEFAULT_MESSAGES: Record<string, { subject: string; body: string }> = {
  admission_confirmation: {
    subject: "Admission confirmed – {{student_name}}",
    body: "Dear {{parent_name}},\n\nWe are happy to confirm the admission of {{student_name}} to {{class}}. Admission number: {{admission_no}}.\n\n— {{school_name}}",
  },
  admission_rejected: {
    subject: "Update on your admission application",
    body: "Dear {{name}},\n\nThank you for applying to {{school_name}}. We are unable to offer admission for {{student_name}} at this time.{{reason}}\n\n— {{school_name}}",
  },
  admission_received: {
    subject: "Application received – {{student_name}}",
    body: "Dear {{name}},\n\nWe have received the admission application for {{student_name}} ({{class}}). Reference: {{reference_no}}. We will contact you soon.\n\n— {{school_name}}",
  },
  admission_enrollment_complete: {
    subject: "Welcome to {{school_name}}",
    body: "Dear {{name}},\n\n{{student_name}} is now enrolled in {{class_section}} (Admission No. {{admission_no}}). Welcome to {{school_name}}!",
  },
  fee_due_reminder: {
    subject: "Fee due on {{due_date}}",
    body: "Dear {{parent_name}},\n\nA fee of {{amount}} for {{student_name}} ({{class_section}}) is due on {{due_date}}. Please pay on time to avoid a late fine.\n\n— {{school_name}}",
  },
  fee_overdue: {
    subject: "Fee overdue – {{student_name}}",
    body: "Dear {{parent_name}},\n\nThe fee of {{amount}} for {{student_name}} was due on {{due_date}} and is still pending. Please pay at the earliest.\n\n— {{school_name}}",
  },
  fee_payment_success: {
    subject: "Payment received – {{amount}}",
    body: "Dear {{parent_name}},\n\nWe received {{amount}} for {{student_name}} on {{date}}. Receipt No: {{receipt_no}}. Balance this session: {{balance}}.\n\n— {{school_name}}",
  },
  fee_payment_failed: {
    subject: "Online payment failed",
    body: "Dear {{parent_name}},\n\nYour online payment of {{amount}} for {{student_name}} could not be completed. No money has been taken by the school. Please try again.\n\n— {{school_name}}",
  },
  fee_receipt_generated: {
    subject: "Fee receipt {{receipt_no}}",
    body: "Dear {{parent_name}},\n\nReceipt {{receipt_no}} for {{amount}} has been generated for {{student_name}}. You can view it in the parent app.\n\n— {{school_name}}",
  },
  fee_partial_payment: {
    subject: "Part payment received",
    body: "Dear {{parent_name}},\n\nWe received a part payment of {{amount}} for {{student_name}}. Remaining balance: {{balance}}.\n\n— {{school_name}}",
  },
  homework_assigned: {
    subject: "New homework: {{homework_title}}",
    body: "{{subject}} homework for {{class_section}}: {{homework_title}}. Submit by {{due_date}}.\n\n— {{school_name}}",
  },
  homework_due: {
    subject: "Homework due {{due_date}}",
    body: "Reminder: {{subject}} homework \"{{homework_title}}\" for {{student_name}} is due on {{due_date}}.\n\n— {{school_name}}",
  },
  assignment_graded: {
    subject: "Homework checked: {{homework_title}}",
    body: "{{student_name}}'s homework \"{{homework_title}}\" has been checked. Status: {{status}}. {{marks}}\n{{review}}\n\n— {{school_name}}",
  },
  exam_schedule_published: {
    subject: "Exam schedule: {{exam_name}}",
    body: "The schedule for {{exam_name}} ({{class_section}}) is published. First exam: {{exam_date}}. Check the app for the full timetable.\n\n— {{school_name}}",
  },
  exam_reminder: {
    subject: "Exam tomorrow: {{subject}}",
    body: "Reminder: {{student_name}} has the {{subject}} exam ({{exam_name}}) tomorrow, {{exam_date}} at {{exam_time}}.\n\n— {{school_name}}",
  },
  result_published: {
    subject: "Results published: {{exam_name}}",
    body: "Dear {{parent_name}},\n\nResults for {{exam_name}} are published. {{student_name}} scored {{percentage}} ({{grade}}). View details in the app.\n\n— {{school_name}}",
  },
  student_absent: {
    subject: "{{student_name}} was absent today",
    body: "Dear {{parent_name}},\n\n{{student_name}} ({{class_section}}) was marked absent on {{attendance_date}}. Please contact the class teacher if this is unexpected.\n\n— {{school_name}}",
  },
  late_arrival: {
    subject: "{{student_name}} arrived late",
    body: "Dear {{parent_name}},\n\n{{student_name}} ({{class_section}}) arrived late on {{attendance_date}}{{in_time}}.\n\n— {{school_name}}",
  },
  attendance_summary: {
    subject: "Weekly attendance – {{student_name}}",
    body: "Dear {{parent_name}},\n\nLast week {{student_name}} was present {{present_days}} of {{total_days}} days ({{percentage}}).\n\n— {{school_name}}",
  },
  low_attendance_warning: {
    subject: "Low attendance – {{student_name}}",
    body: "Dear {{parent_name}},\n\n{{student_name}}'s attendance this session is {{percentage}}, below the required {{threshold}}. Please ensure regular attendance.\n\n— {{school_name}}",
  },
  staff_absent: {
    subject: "Staff absent: {{staff_name}}",
    body: "{{staff_name}} is marked absent on {{attendance_date}}.\n\n— {{school_name}}",
  },
  student_leave_approved: {
    subject: "Leave approved – {{student_name}}",
    body: "Dear {{parent_name}},\n\nThe leave request for {{student_name}} from {{from_date}} to {{to_date}} has been approved.\n\n— {{school_name}}",
  },
  student_leave_rejected: {
    subject: "Leave not approved – {{student_name}}",
    body: "Dear {{parent_name}},\n\nThe leave request for {{student_name}} from {{from_date}} to {{to_date}} was not approved.{{reason}}\n\n— {{school_name}}",
  },
  leave_approved: {
    subject: "Your leave is approved",
    body: "Dear {{staff_name}},\n\nYour {{leave_type}} from {{from_date}} to {{to_date}} has been approved.\n\n— {{school_name}}",
  },
  leave_rejected: {
    subject: "Your leave was not approved",
    body: "Dear {{staff_name}},\n\nYour {{leave_type}} from {{from_date}} to {{to_date}} was not approved.{{reason}}\n\n— {{school_name}}",
  },
  payroll_processed: {
    subject: "Salary paid for {{month}}",
    body: "Dear {{staff_name}},\n\nYour salary for {{month}} has been paid. Net pay: {{net_pay}}. You can view the payslip under My Leave & Payslips.\n\n— {{school_name}}",
  },
  school_announcement: {
    subject: "{{title}}",
    body: "{{message}}\n\n— {{school_name}}",
  },
  staff_announcement: {
    subject: "{{title}}",
    body: "{{message}}\n\n— {{school_name}}",
  },
  holiday_notice: {
    subject: "Holiday: {{holiday_name}}",
    body: "Dear {{name}},\n\nThe school will remain closed for {{holiday_name}} from {{from_date}} to {{to_date}}.\n\n— {{school_name}}",
  },
  emergency_alert: {
    subject: "URGENT: {{title}}",
    body: "{{message}}\n\n— {{school_name}}",
  },
  library_due_reminder: {
    subject: "Library book due tomorrow",
    body: "Dear {{name}},\n\n\"{{book_title}}\" borrowed by {{student_name}} is due back on {{due_date}}.\n\n— {{school_name}}",
  },
  transport_pickup_drop: {
    subject: "{{student_name}} – bus {{event}}",
    body: "Dear {{parent_name}},\n\n{{student_name}} was marked {{event}} on route {{route}} at {{time}}.\n\n— {{school_name}}",
  },
  library_overdue: {
    subject: "Library book overdue",
    body: "Dear {{name}},\n\n\"{{book_title}}\" borrowed by {{student_name}} was due on {{due_date}} ({{days_overdue}} days overdue). Please return it to the library.\n\n— {{school_name}}",
  },
};

/** Events the system raises on its own; other triggers can still be sent with "Send now". */
const AUTOMATIC_EVENTS = new Set([
  "admission_approved",
  "admission_rejected",
  "admission_received",
  "enrollment_complete",
  "fee_due_soon",
  "fee_overdue",
  "payment_success",
  "payment_failed",
  "receipt_generated",
  "partial_payment",
  "homework_assigned",
  "homework_due",
  "assignment_graded",
  "exam_schedule",
  "exam_tomorrow",
  "result_published",
  "student_absent",
  "late_arrival",
  "attendance_weekly",
  "low_attendance",
  "student_leave_approved",
  "student_leave_rejected",
  "leave_approved",
  "leave_rejected",
  "payroll_processed",
  "announcement",
  "holiday_declared",
  "emergency",
  "library_overdue",
  "library_due_soon",
  "transport_pickup_drop",
]);

const TEMPLATE_VARIABLES = [
  "name",
  "student_name",
  "parent_name",
  "staff_name",
  "admission_no",
  "class",
  "section",
  "class_section",
  "roll_no",
  "school_name",
  "date",
  "time",
  "amount",
  "balance",
  "due_date",
  "receipt_no",
  "homework_title",
  "subject",
  "exam_name",
  "exam_date",
  "percentage",
  "grade",
  "status",
  "marks",
  "from_date",
  "to_date",
  "leave_type",
  "month",
  "net_pay",
  "holiday_name",
  "title",
  "message",
  "reason",
];

function legacyBody(description: string) {
  return `Hello {{name}},\n\n${description}.\n\n— {{school_name}}`;
}

const MODULE_LABEL: Record<NotificationTriggerModule, string> = {
  ADMISSION: "Admissions",
  FEES: "Fees",
  ACADEMICS: "Academics",
  EXAMINATIONS: "Examinations",
  ATTENDANCE: "Attendance",
  HR: "HR",
  GENERAL: "General",
};

const EVENT_OPTIONS: Array<{ module: NotificationTriggerModule; key: string; label: string; automatic: boolean }> = [
  ...new Map(
    DEFAULT_TRIGGERS.map((item) => [
      item.eventKey,
      { module: item.module, key: item.eventKey, label: item.eventLabel, automatic: AUTOMATIC_EVENTS.has(item.eventKey) },
    ]),
  ).values(),
];

function startOfDay(date = new Date()) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function startOfWeek(date = new Date()) {
  const day = date.getDay();
  const diff = day === 0 ? 6 : day - 1;
  const start = startOfDay(date);
  start.setDate(start.getDate() - diff);
  return start;
}

function formatLabel(date: Date) {
  return date.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

function recipientsLabel(row: {
  recipientStudent: boolean;
  recipientParent: boolean;
  recipientStaff: boolean;
}) {
  const parts: string[] = [];
  if (row.recipientStudent) parts.push("Student");
  if (row.recipientParent) parts.push("Parent");
  if (row.recipientStaff) parts.push("Staff");
  return parts.join(", ") || "—";
}

function mapTrigger(
  row: {
    id: string;
    key: string;
    name: string;
    description: string | null;
    module: NotificationTriggerModule;
    eventKey: string;
    eventLabel: string;
    priority: NotificationTriggerPriority;
    sendTiming: NotificationTriggerSendTiming;
    channelWhatsapp: boolean;
    channelEmail: boolean;
    channelPush: boolean;
    channelSms: boolean;
    recipientStudent: boolean;
    recipientParent: boolean;
    recipientStaff: boolean;
    messageSubject: string | null;
    messageBody: string | null;
    isActive: boolean;
    isScheduledToday: boolean;
    weekSentCount: number;
    sortOrder: number;
    updatedAt: Date;
  },
  index: number,
) {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    module: row.module,
    moduleLabel: MODULE_LABEL[row.module],
    eventKey: row.eventKey,
    eventLabel: row.eventLabel,
    priority: row.priority,
    sendTiming: row.sendTiming,
    channels: {
      whatsapp: row.channelWhatsapp,
      email: row.channelEmail,
      push: row.channelPush,
      sms: row.channelSms,
    },
    recipients: {
      student: row.recipientStudent,
      parent: row.recipientParent,
      staff: row.recipientStaff,
    },
    recipientsLabel: recipientsLabel(row),
    messageSubject: row.messageSubject || "",
    messageBody: row.messageBody || "",
    isActive: row.isActive,
    isScheduledToday: row.isScheduledToday,
    weekSentCount: row.weekSentCount,
    sortOrder: row.sortOrder,
    updatedAtLabel: formatLabel(row.updatedAt),
    index: index + 1,
  };
}

const defaultsChecked = new Set<string>();

/** Seeds missing default triggers and upgrades untouched generic messages to the event-specific ones. */
export async function ensureNotificationTriggerDefaults(tenantId: string) {
  if (defaultsChecked.has(tenantId)) return;
  await ensureDefaults(tenantId);
  defaultsChecked.add(tenantId);
}

async function ensureDefaults(tenantId: string) {
  const existing = await prisma.notificationTrigger.findMany({
    where: { tenantId },
    select: { id: true, key: true, name: true, description: true, messageSubject: true, messageBody: true, sortOrder: true },
  });
  const byKey = new Map(existing.map((row) => [row.key, row]));
  const maxSort = existing.reduce((max, row) => Math.max(max, row.sortOrder), 0);

  for (const item of DEFAULT_TRIGGERS) {
    const row = byKey.get(item.key);
    const message = DEFAULT_MESSAGES[item.key];
    if (!row || !message) continue;
    const untouchedBody = !row.messageBody || row.messageBody === legacyBody(row.description ?? item.description);
    const untouchedSubject = !row.messageSubject || row.messageSubject === row.name;
    if (untouchedBody) {
      await prisma.notificationTrigger.update({
        where: { id: row.id },
        data: { messageBody: message.body, ...(untouchedSubject ? { messageSubject: message.subject } : {}) },
      });
    }
  }

  const missing = DEFAULT_TRIGGERS.filter((item) => !byKey.has(item.key));
  if (!missing.length) return;

  await prisma.notificationTrigger.createMany({
    skipDuplicates: true,
    data: missing.map((item, index) => ({
      tenantId,
      key: item.key,
      name: item.name,
      description: item.description,
      module: item.module,
      eventKey: item.eventKey,
      eventLabel: item.eventLabel,
      priority: item.priority ?? "MEDIUM",
      sendTiming: item.sendTiming ?? "IMMEDIATELY",
      channelWhatsapp: item.channelWhatsapp ?? true,
      channelEmail: item.channelEmail ?? true,
      channelPush: item.channelPush ?? true,
      channelSms: item.channelSms ?? false,
      recipientStudent: item.recipientStudent ?? true,
      recipientParent: item.recipientParent ?? true,
      recipientStaff: item.recipientStaff ?? false,
      messageSubject: DEFAULT_MESSAGES[item.key]?.subject ?? item.name,
      messageBody: DEFAULT_MESSAGES[item.key]?.body ?? legacyBody(item.description),
      isActive: item.isActive ?? true,
      isScheduledToday: item.isScheduledToday ?? false,
      sortOrder: maxSort + index + 1,
    })),
  });
}

export async function getNotificationTriggersSetup(tenantId: string) {
  await ensureNotificationTriggerDefaults(tenantId);

  const today = startOfDay();
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const weekStart = startOfWeek();

  const [triggers, todayLogs, yesterdayLogs, weekLogs, recentLogs, templates, pendingJobs] = await Promise.all([
    prisma.notificationTrigger.findMany({
      where: { tenantId },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    }),
    prisma.notificationTriggerLog.findMany({
      where: { tenantId, createdAt: { gte: today } },
      select: { channel: true, recipientCount: true, createdAt: true, triggerId: true },
    }),
    prisma.notificationTriggerLog.findMany({
      where: { tenantId, createdAt: { gte: yesterday, lt: today } },
      select: { recipientCount: true },
    }),
    prisma.notificationTriggerLog.findMany({
      where: { tenantId, createdAt: { gte: weekStart } },
      select: { channel: true, recipientCount: true, createdAt: true, triggerId: true },
    }),
    prisma.notificationTriggerLog.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: 25,
      include: { trigger: { select: { name: true } } },
    }),
    prisma.messageNoticeTemplate.findMany({
      where: { tenantId },
      orderBy: { name: "asc" },
      select: { id: true, name: true, type: true, category: true, subject: true, body: true },
    }),
    prisma.notificationTriggerJob.count({ where: { tenantId, status: "PENDING" } }),
  ]);

  const active = triggers.filter((t) => t.isActive).length;
  const inactive = triggers.length - active;
  const sentToday = todayLogs.reduce((sum, row) => sum + row.recipientCount, 0);
  const sentYesterday = yesterdayLogs.reduce((sum, row) => sum + row.recipientCount, 0);
  const growth =
    sentYesterday > 0 ? Math.round(((sentToday - sentYesterday) / sentYesterday) * 1000) / 10 : 0;

  const weekCountByTrigger = new Map<string, number>();
  for (const row of weekLogs) {
    weekCountByTrigger.set(row.triggerId, (weekCountByTrigger.get(row.triggerId) ?? 0) + row.recipientCount);
  }

  const channelTotals = { whatsapp: 0, email: 0, push: 0, sms: 0 };
  for (const row of weekLogs) {
    const key = row.channel as keyof typeof channelTotals;
    if (key in channelTotals) channelTotals[key] += row.recipientCount;
  }
  const channelSum = Object.values(channelTotals).reduce((a, b) => a + b, 0) || 1;

  const dayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const activity = dayNames.map((label, index) => {
    const dayStart = new Date(weekStart);
    dayStart.setDate(weekStart.getDate() + index);
    const dayEnd = new Date(dayStart);
    dayEnd.setDate(dayStart.getDate() + 1);
    const rows = weekLogs.filter((r) => r.createdAt >= dayStart && r.createdAt < dayEnd);
    return {
      label,
      whatsapp: rows.filter((r) => r.channel === "whatsapp").reduce((s, r) => s + r.recipientCount, 0),
      email: rows.filter((r) => r.channel === "email").reduce((s, r) => s + r.recipientCount, 0),
      push: rows.filter((r) => r.channel === "push").reduce((s, r) => s + r.recipientCount, 0),
      sms: rows.filter((r) => r.channel === "sms").reduce((s, r) => s + r.recipientCount, 0),
    };
  });

  const topTriggers = triggers
    .map((t) => ({ id: t.id, name: t.name, count: weekCountByTrigger.get(t.id) ?? 0 }))
    .filter((t) => t.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  const moduleCounts = (Object.keys(MODULE_LABEL) as NotificationTriggerModule[]).map((module) => ({
    module,
    label: MODULE_LABEL[module],
    count: triggers.filter((t) => t.module === module).length,
  }));

  return {
    stats: {
      totalTriggers: triggers.length,
      active,
      inactive,
      sentToday,
      growthPercent: growth,
      usersReached: sentToday,
      upcomingTriggers:
        pendingJobs + triggers.filter((t) => t.isActive && t.sendTiming === "SCHEDULED" && AUTOMATIC_EVENTS.has(t.eventKey)).length,
      queuedForQuietHours: pendingJobs,
    },
    moduleCounts,
    eventOptions: EVENT_OPTIONS,
    variables: TEMPLATE_VARIABLES,
    templates,
    triggers: triggers.map((row, index) => ({
      ...mapTrigger(row, index),
      automatic: AUTOMATIC_EVENTS.has(row.eventKey),
      weekSentCount: weekCountByTrigger.get(row.id) ?? 0,
    })),
    analytics: {
      activity,
      channelDistribution: [
        {
          key: "whatsapp",
          label: "WhatsApp",
          count: channelTotals.whatsapp,
          percent: Math.round((channelTotals.whatsapp / channelSum) * 1000) / 10,
        },
        {
          key: "email",
          label: "Email",
          count: channelTotals.email,
          percent: Math.round((channelTotals.email / channelSum) * 1000) / 10,
        },
        {
          key: "push",
          label: "Push",
          count: channelTotals.push,
          percent: Math.round((channelTotals.push / channelSum) * 1000) / 10,
        },
        {
          key: "sms",
          label: "SMS",
          count: channelTotals.sms,
          percent: Math.round((channelTotals.sms / channelSum) * 1000) / 10,
        },
      ],
      topTriggers,
    },
    recentLogs: recentLogs.map((row) => ({
      id: row.id,
      triggerName: row.trigger.name,
      channel: row.channel,
      recipientCount: row.recipientCount,
      status: row.status,
      detail: row.detail,
      errorMessage: row.errorMessage,
      createdAtLabel: formatLabel(row.createdAt),
    })),
  };
}

export type NotificationTriggerInput = {
  id?: string;
  name: string;
  description?: string | null;
  module: NotificationTriggerModule;
  eventKey: string;
  eventLabel: string;
  priority?: NotificationTriggerPriority;
  sendTiming?: NotificationTriggerSendTiming;
  channelWhatsapp?: boolean;
  channelEmail?: boolean;
  channelPush?: boolean;
  channelSms?: boolean;
  recipientStudent?: boolean;
  recipientParent?: boolean;
  recipientStaff?: boolean;
  messageSubject?: string | null;
  messageBody?: string | null;
  isActive?: boolean;
  isScheduledToday?: boolean;
};

export async function upsertNotificationTrigger(tenantId: string, input: NotificationTriggerInput) {
  const name = input.name.trim();
  if (!name) throw new AppError(400, "Trigger name is required", "TRIGGER_NAME_REQUIRED");

  const eventKey = input.eventKey.trim();
  const eventLabel = input.eventLabel.trim() || eventKey;
  if (!eventKey) throw new AppError(400, "Event is required", "TRIGGER_EVENT_REQUIRED");

  const data = {
    name,
    description: input.description?.trim() || null,
    module: input.module,
    eventKey,
    eventLabel,
    priority: input.priority ?? "MEDIUM",
    sendTiming: input.sendTiming ?? "IMMEDIATELY",
    channelWhatsapp: input.channelWhatsapp ?? true,
    channelEmail: input.channelEmail ?? true,
    channelPush: input.channelPush ?? true,
    channelSms: input.channelSms ?? false,
    recipientStudent: input.recipientStudent ?? true,
    recipientParent: input.recipientParent ?? true,
    recipientStaff: input.recipientStaff ?? false,
    messageSubject: input.messageSubject?.trim() || name,
    messageBody: input.messageBody?.trim() || null,
    isActive: input.isActive ?? true,
    isScheduledToday: input.isScheduledToday ?? false,
  };

  if (input.id) {
    const found = await prisma.notificationTrigger.findFirst({
      where: tenantScope(tenantId, { id: input.id }),
    });
    if (!found) throw new AppError(404, "Trigger not found", "TRIGGER_NOT_FOUND");
    await prisma.notificationTrigger.update({ where: { id: input.id }, data });
  } else {
    const key = `${input.module.toLowerCase()}_${eventKey}_${Date.now()}`.slice(0, 80);
    const maxSort = await prisma.notificationTrigger.aggregate({
      where: { tenantId },
      _max: { sortOrder: true },
    });
    await prisma.notificationTrigger.create({
      data: {
        tenantId,
        key,
        ...data,
        sortOrder: (maxSort._max.sortOrder ?? 0) + 1,
      },
    });
  }

  return getNotificationTriggersSetup(tenantId);
}

export async function toggleNotificationTrigger(tenantId: string, id: string, isActive?: boolean) {
  const found = await prisma.notificationTrigger.findFirst({
    where: tenantScope(tenantId, { id }),
  });
  if (!found) throw new AppError(404, "Trigger not found", "TRIGGER_NOT_FOUND");
  await prisma.notificationTrigger.update({
    where: { id },
    data: { isActive: typeof isActive === "boolean" ? isActive : !found.isActive },
  });
  return getNotificationTriggersSetup(tenantId);
}

export async function deleteNotificationTrigger(tenantId: string, id: string) {
  const found = await prisma.notificationTrigger.findFirst({
    where: tenantScope(tenantId, { id }),
  });
  if (!found) throw new AppError(404, "Trigger not found", "TRIGGER_NOT_FOUND");
  await prisma.notificationTrigger.delete({ where: { id } });
  return getNotificationTriggersSetup(tenantId);
}

function enabledChannels(found: {
  channelWhatsapp: boolean;
  channelEmail: boolean;
  channelPush: boolean;
  channelSms: boolean;
}) {
  return [
    found.channelWhatsapp ? "whatsapp" : null,
    found.channelEmail ? "email" : null,
    found.channelPush ? "push" : null,
    found.channelSms ? "sms" : null,
  ].filter(Boolean) as string[];
}

/** Sends the trigger to the admin who pressed Test, with sample values. */
export async function testNotificationTrigger(tenantId: string, id: string, userId: string) {
  const found = await prisma.notificationTrigger.findFirst({
    where: tenantScope(tenantId, { id }),
  });
  if (!found) throw new AppError(404, "Trigger not found", "TRIGGER_NOT_FOUND");
  if (!enabledChannels(found).length) {
    throw new AppError(400, "Enable at least one channel before testing", "TRIGGER_NO_CHANNEL");
  }

  const result = await sendTriggerTest(tenantId, id, userId);
  if (!result) throw new AppError(404, "Trigger not found", "TRIGGER_NOT_FOUND");
  return result;
}

export type SendTriggerNowInput = {
  target: "ALL_STUDENTS" | "CLASS" | "STUDENT" | "ALL_STAFF";
  classSectionId?: string | null;
  studentId?: string | null;
  vars?: Record<string, string>;
};

/** Manually sends a trigger (any event) to a chosen audience, e.g. for events the system can't detect. */
export async function sendNotificationTriggerNow(
  tenantId: string,
  id: string,
  actorUserId: string,
  input: SendTriggerNowInput,
) {
  const found = await prisma.notificationTrigger.findFirst({ where: tenantScope(tenantId, { id }) });
  if (!found) throw new AppError(404, "Trigger not found", "TRIGGER_NOT_FOUND");
  if (!enabledChannels(found).length) {
    throw new AppError(400, "Enable at least one channel first", "TRIGGER_NO_CHANNEL");
  }

  let studentIds: string[] | undefined;
  if (input.target === "CLASS") {
    if (!input.classSectionId) throw new AppError(400, "Pick a class", "TRIGGER_CLASS_REQUIRED");
    const enrollments = await prisma.studentEnrollment.findMany({
      where: { tenantId, classSectionId: input.classSectionId, status: "ACTIVE" },
      select: { studentId: true },
    });
    studentIds = enrollments.map((e) => e.studentId);
  } else if (input.target === "STUDENT") {
    if (!input.studentId) throw new AppError(400, "Pick a student", "TRIGGER_STUDENT_REQUIRED");
    studentIds = [input.studentId];
  }

  const audience =
    input.target === "ALL_STAFF"
      ? { allStaff: true }
      : input.target === "ALL_STUDENTS"
        ? { allStudents: true }
        : { studentIds };
  if (input.target === "ALL_STAFF" && !found.recipientStaff) {
    throw new AppError(400, "Tick Staff as a recipient on this trigger first", "TRIGGER_NO_STAFF");
  }
  if (input.target !== "ALL_STAFF" && !found.recipientStudent && !found.recipientParent) {
    throw new AppError(400, "Tick Student or Parent as a recipient on this trigger first", "TRIGGER_NO_RECIPIENT");
  }

  const results = await fireTrigger(tenantId, found.key, {
    audience,
    vars: input.vars,
    actorUserId,
    detail: "Sent manually",
    skipQuietHours: true,
  });
  const result = results?.[0];
  if (!result) throw new AppError(400, "This trigger is turned off", "TRIGGER_INACTIVE");
  return result;
}
