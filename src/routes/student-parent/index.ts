import { Router } from "express";
import { asyncHandler } from "../../lib/errors.js";
import {
  authenticate,
  requireTenant,
} from "../../middleware/auth.middleware.js";
import { avatarUpload, documentUpload } from "../../lib/uploads.js";
import {
  createPortalLeaveController,
  getPortalAttendanceController,
  getPortalDocumentsController,
  downloadPortalDocumentController,
  getPortalGeneratedDocumentController,
  getPortalFeesController,
  getPortalHomeworkController,
  getPortalLeavesController,
  getPortalLiveClassesController,
  getPortalNcertResourcesController,
  getPortalNcertResourceController,
  getPortalAcademicCalendarController,
  getPortalOverviewController,
  getPortalTimetableController,
  listPortalNoticesController,
  listPortalTeachersController,
  listPortalOnlineAttemptsController,
  listPortalOnlineExamsController,
  getPortalOnlineAttemptController,
  getPortalOnlineExamPaperController,
  startPortalOnlineAttemptController,
  submitPortalOnlineAttemptController,
  submitPortalHomeworkController,
  submitPortalTeacherRatingController,
  updatePortalStudentProfileController,
  uploadPortalDocumentController,
  uploadPortalStudentPhotoController,
} from "../../modules/portal/portal.controller.js";
import {
  confirmPortalOnlineOrderController,
  createPortalOnlineOrderController,
  getOnlinePaymentConfigController,
  getPortalOnlineOrderController,
} from "../../modules/fees/online-payments.controller.js";
import {
  getUnreadCountController,
  listNotificationsController,
  markAllReadController,
  markReadController,
} from "../../modules/notifications/notifications.controller.js";
import { portalFeatureGate } from "../../modules/portal/portal-features.js";
import {
  getPortalLibraryController,
  joinPortalLibraryController,
  reservePortalBookController,
} from "../../modules/portal/portal-library.controller.js";
import {
  bookPtmSlotController,
  cancelPtmBookingController,
  getPortalTestPaperController,
  listMessageTeachersController,
  listMessageThreadsController,
  listPortalTestSeriesController,
  listPtmSlotsController,
  listSupportTicketsController,
  openMessageThreadController,
  openSupportTicketController,
  replyMessageThreadController,
  submitPortalTestPaperController,
} from "../../modules/portal/family-desk.controller.js";

export const portalRouter = Router();

portalRouter.use(authenticate, requireTenant, portalFeatureGate);
portalRouter.get("/overview", asyncHandler(getPortalOverviewController));
portalRouter.get("/children/:studentId/library", asyncHandler(getPortalLibraryController));
portalRouter.post("/children/:studentId/library/join", asyncHandler(joinPortalLibraryController));
portalRouter.post("/children/:studentId/library/reservations", asyncHandler(reservePortalBookController));
portalRouter.get("/messages/teachers", asyncHandler(listMessageTeachersController));
portalRouter.get("/messages", asyncHandler(listMessageThreadsController));
portalRouter.post("/messages", asyncHandler(openMessageThreadController));
portalRouter.post("/messages/:id/reply", asyncHandler(replyMessageThreadController));
portalRouter.get("/tickets", asyncHandler(listSupportTicketsController));
portalRouter.post("/tickets", asyncHandler(openSupportTicketController));
portalRouter.get("/children/:studentId/tickets", asyncHandler(listSupportTicketsController));
portalRouter.get("/ptm", asyncHandler(listPtmSlotsController));
portalRouter.post("/ptm/:id/book", asyncHandler(bookPtmSlotController));
portalRouter.delete("/ptm/bookings/:id", asyncHandler(cancelPtmBookingController));
portalRouter.get("/children/:studentId/test-series", asyncHandler(listPortalTestSeriesController));
portalRouter.get("/children/:studentId/test-series/:paperId", asyncHandler(getPortalTestPaperController));
portalRouter.post("/children/:studentId/test-series/:paperId/submit", asyncHandler(submitPortalTestPaperController));
portalRouter.get("/notices", asyncHandler(listPortalNoticesController));
portalRouter.get("/notifications", asyncHandler(listNotificationsController));
portalRouter.get("/notifications/unread-count", asyncHandler(getUnreadCountController));
portalRouter.put("/notifications/read-all", asyncHandler(markAllReadController));
portalRouter.put("/notifications/:id/read", asyncHandler(markReadController));
portalRouter.get("/children/:studentId/attendance", asyncHandler(getPortalAttendanceController));
portalRouter.get("/children/:studentId/leaves", asyncHandler(getPortalLeavesController));
portalRouter.post("/children/:studentId/leaves", asyncHandler(createPortalLeaveController));
portalRouter.get("/children/:studentId/fees", asyncHandler(getPortalFeesController));
portalRouter.get("/fees/online/config", asyncHandler(getOnlinePaymentConfigController));
portalRouter.post(
  "/children/:studentId/fees/online/orders",
  asyncHandler(createPortalOnlineOrderController),
);
portalRouter.get("/fees/online/orders/:id", asyncHandler(getPortalOnlineOrderController));
portalRouter.post(
  "/fees/online/orders/:id/confirm",
  asyncHandler(confirmPortalOnlineOrderController),
);
portalRouter.get("/children/:studentId/documents", asyncHandler(getPortalDocumentsController));
portalRouter.get(
  "/children/:studentId/documents/:documentId/file",
  asyncHandler(downloadPortalDocumentController),
);
portalRouter.get(
  "/children/:studentId/documents/generated/:documentId",
  asyncHandler(getPortalGeneratedDocumentController),
);
portalRouter.post(
  "/children/:studentId/documents",
  documentUpload.single("file"),
  asyncHandler(uploadPortalDocumentController),
);
portalRouter.get("/children/:studentId/timetable", asyncHandler(getPortalTimetableController));
portalRouter.get("/children/:studentId/live-classes", asyncHandler(getPortalLiveClassesController));
portalRouter.get("/children/:studentId/ncert-content", asyncHandler(getPortalNcertResourcesController));
portalRouter.get(
  "/children/:studentId/ncert-content/:resourceId",
  asyncHandler(getPortalNcertResourceController),
);
portalRouter.get(
  "/children/:studentId/academic-calendar",
  asyncHandler(getPortalAcademicCalendarController),
);
portalRouter.get("/children/:studentId/homework", asyncHandler(getPortalHomeworkController));
portalRouter.get(
  "/children/:studentId/online-exams/attempts",
  asyncHandler(listPortalOnlineAttemptsController),
);
portalRouter.get(
  "/children/:studentId/online-exams/attempts/:attemptId",
  asyncHandler(getPortalOnlineAttemptController),
);
portalRouter.post(
  "/children/:studentId/online-exams/attempts/:attemptId/submit",
  asyncHandler(submitPortalOnlineAttemptController),
);
portalRouter.get(
  "/children/:studentId/online-exams",
  asyncHandler(listPortalOnlineExamsController),
);
portalRouter.get(
  "/children/:studentId/online-exams/:examId",
  asyncHandler(getPortalOnlineExamPaperController),
);
portalRouter.post(
  "/children/:studentId/online-exams/:examId/attempts",
  asyncHandler(startPortalOnlineAttemptController),
);
portalRouter.get("/children/:studentId/teachers", asyncHandler(listPortalTeachersController));
portalRouter.post(
  "/children/:studentId/teachers/:staffId/ratings",
  asyncHandler(submitPortalTeacherRatingController),
);
portalRouter.put(
  "/children/:studentId/profile",
  asyncHandler(updatePortalStudentProfileController),
);
portalRouter.post(
  "/children/:studentId/profile/photo",
  (req, res, next) => {
    avatarUpload.single("avatar")(req, res, (error) => {
      if (!error) {
        next();
        return;
      }
      if (error instanceof Error && error.message === "Only image files are allowed") {
        res.status(400).json({
          error: { code: "INVALID_FILE_TYPE", message: error.message },
        });
        return;
      }
      if (typeof error === "object" && error && "code" in error && (error as { code: string }).code === "LIMIT_FILE_SIZE") {
        res.status(400).json({
          error: { code: "FILE_TOO_LARGE", message: "Image must be 3MB or smaller" },
        });
        return;
      }
      next(error);
    });
  },
  asyncHandler(uploadPortalStudentPhotoController),
);
portalRouter.post("/homework/:id/submissions", asyncHandler(submitPortalHomeworkController));
