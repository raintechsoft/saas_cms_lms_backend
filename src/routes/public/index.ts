import { Gender } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../../lib/errors.js";
import { rateLimit } from "../../middleware/rate-limit.middleware.js";
import {
  receiveWhatsAppWebhookController,
  verifyWhatsAppWebhookController,
} from "../../modules/erp/whatsapp-gateway.controller.js";
import {
  getPublicAdmissionForm,
  submitPublicAdmission,
} from "../../modules/students/admissions.service.js";
import { getPublicSite, getPublicSitePage } from "../../modules/erp/website-public.service.js";

const slugParams = z.object({ slug: z.string().trim().min(1).max(80) });
const sitePageParams = slugParams.extend({ pageSlug: z.string().trim().min(1).max(200) });
const admissionBody = z.object({
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().max(100).nullable().optional(),
  gender: z.nativeEnum(Gender).nullable().optional(),
  dateOfBirth: z.coerce.date().nullable().optional(),
  mobile: z.string().trim().max(30).nullable().optional(),
  email: z.string().email().nullable().optional().or(z.literal("").transform(() => null)),
  fatherName: z.string().trim().max(100).nullable().optional(),
  motherName: z.string().trim().max(100).nullable().optional(),
  guardianPhone: z.string().trim().max(30).nullable().optional(),
  currentAddress: z.string().trim().max(1000).nullable().optional(),
  classSectionId: z.string().min(1).nullable().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
});

export const publicRouter = Router();

publicRouter.get("/whatsapp/webhook", asyncHandler(verifyWhatsAppWebhookController));
publicRouter.post("/whatsapp/webhook", asyncHandler(receiveWhatsAppWebhookController));

publicRouter.get(
  "/tenants/:slug/admission",
  asyncHandler(async (req, res) => {
    const { slug } = slugParams.parse(req.params);
    res.json({ data: await getPublicAdmissionForm(slug) });
  }),
);

publicRouter.get(
  "/tenants/:slug/site",
  rateLimit({ name: "public-site", windowMs: 60 * 1000, max: 120 }),
  asyncHandler(async (req, res) => {
    const { slug } = slugParams.parse(req.params);
    res.json({ data: await getPublicSite(slug) });
  }),
);

publicRouter.get(
  "/tenants/:slug/site/pages/:pageSlug",
  rateLimit({ name: "public-site-page", windowMs: 60 * 1000, max: 240 }),
  asyncHandler(async (req, res) => {
    const { slug, pageSlug } = sitePageParams.parse(req.params);
    res.json({ data: await getPublicSitePage(slug, pageSlug) });
  }),
);

publicRouter.post(
  "/tenants/:slug/admission",
  rateLimit({ name: "public-admission", windowMs: 60 * 60 * 1000, max: 10 }),
  asyncHandler(async (req, res) => {
    const { slug } = slugParams.parse(req.params);
    const body = admissionBody.parse(req.body);
    const data = await submitPublicAdmission(slug, body);
    res.status(201).json({ data });
  }),
);
