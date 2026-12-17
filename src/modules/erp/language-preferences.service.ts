import { prisma } from "../../lib/prisma.js";

/**
 * Languages a tenant has enabled plus its default (working) language.
 * Readable by every authenticated tenant user (staff, students, parents) so the
 * client can pick the UI language; falls back to English when nothing is configured.
 */
export async function getEffectiveLanguages(tenantId: string) {
  const rows = await prisma.tenantLanguage.findMany({
    where: { tenantId, isEnabled: true },
    select: { code: true, name: true, isDefault: true },
    orderBy: [{ isDefault: "desc" }, { name: "asc" }],
  });

  const languages = rows.map((row) => ({ code: row.code.toLowerCase(), name: row.name }));
  if (!languages.some((row) => row.code === "en")) {
    languages.push({ code: "en", name: "English" });
  }
  const defaultCode = rows.find((row) => row.isDefault)?.code.toLowerCase() ?? "en";

  return { defaultCode, languages };
}
