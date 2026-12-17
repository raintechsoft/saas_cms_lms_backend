import { CustomFieldTarget } from "@prisma/client";
import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { tenantScope } from "../../lib/tenant-scope.js";
import { getFormFieldConfig, getSystemFieldsSetup } from "./system-fields.service.js";

const customFieldListQuery = z.object({
  target: z.nativeEnum(CustomFieldTarget).optional(),
});

export async function getSystemFieldsSetupController(req: Request, res: Response) {
  res.json({ data: await getSystemFieldsSetup(req.auth!.tenantId!) });
}

export async function listCustomFieldsController(req: Request, res: Response) {
  const { target } = customFieldListQuery.parse(req.query);
  res.json({
    data: await prisma.customField.findMany({
      where: tenantScope(req.auth!.tenantId!, target ? { target } : {}),
      orderBy: [{ target: "asc" }, { sortOrder: "asc" }, { label: "asc" }],
    }),
  });
}

export async function getStaffFormFieldsController(req: Request, res: Response) {
  res.json({ data: await getFormFieldConfig(req.auth!.tenantId!, CustomFieldTarget.STAFF) });
}
