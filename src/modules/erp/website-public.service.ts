import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";

const MAINTENANCE_MESSAGE =
  "Our website is undergoing scheduled maintenance. Please check back soon.";

const HEX_COLOR = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const ANALYTICS_ID = /^(G-[A-Z0-9]{4,20}|UA-\d{4,12}-\d{1,4})$/;

function asObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function color(value: unknown, fallback: string) {
  const raw = str(value);
  return raw && HEX_COLOR.test(raw) ? raw : fallback;
}

/** Only absolute http(s) links are rendered as social/external links. */
function safeExternalUrl(value: unknown): string | null {
  const raw = str(value);
  if (!raw) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw.replace(/^\/+/, "")}`;
  try {
    const url = new URL(withScheme);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function normalizePageSlug(input: string) {
  const raw = input.trim().toLowerCase().replace(/^\/+|\/+$/g, "");
  return raw ? `/${raw}` : "/";
}

/** Public URLs drop the leading slash; the homepage is the empty string. */
function publicSlug(slug: string) {
  return slug.replace(/^\/+/, "");
}

async function findActiveTenant(tenantSlug: string) {
  const tenant = await prisma.tenant.findUnique({
    where: { slug: tenantSlug.toLowerCase() },
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      branding: true,
      setting: { select: { address: true, phone: true, email: true, onlineAdmission: true } },
      websiteSetting: true,
    },
  });
  if (!tenant || tenant.status !== "ACTIVE") {
    throw new AppError(404, "School website not found", "SITE_NOT_FOUND");
  }
  return tenant;
}

type ActiveTenant = Awaited<ReturnType<typeof findActiveTenant>>;

function buildSchool(tenant: ActiveTenant) {
  const branding = asObject(tenant.branding);
  const site = tenant.websiteSetting;
  return {
    slug: tenant.slug,
    name:
      str(branding.brandName) ?? str(branding.frontDisplayName) ?? str(branding.logoText) ?? tenant.name,
    legalName: tenant.name,
    tagline: str(branding.tagline),
    logoUrl: str(branding.logoUrl),
    faviconUrl: str(branding.faviconUrl),
    primaryColor: color(branding.primaryColor, "#5B21B6"),
    secondaryColor: color(branding.secondaryColor, "#EEF2FF"),
    accentColor: color(branding.accentColor, "#F59E0B"),
    establishedYear: str(branding.establishedYear),
    affiliation: str(branding.affiliation),
    address: str(tenant.setting?.address),
    phone: str(site?.contactPhone) ?? str(tenant.setting?.phone),
    email: str(site?.contactEmail) ?? str(tenant.setting?.email),
    admissionUrl: tenant.setting?.onlineAdmission ? `/admit/${tenant.slug}` : null,
  };
}

function buildSettings(tenant: ActiveTenant) {
  const site = tenant.websiteSetting;
  const analyticsId = str(site?.googleAnalyticsId);
  return {
    siteTitle: str(site?.siteTitle),
    siteTagline: str(site?.siteTagline),
    defaultSeoTitle: str(site?.defaultSeoTitle),
    defaultSeoDescription: str(site?.defaultSeoDesc),
    socialLinks: {
      facebook: safeExternalUrl(site?.socialFacebook),
      instagram: safeExternalUrl(site?.socialInstagram),
      youtube: safeExternalUrl(site?.socialYoutube),
    },
    googleAnalyticsId: analyticsId && ANALYTICS_ID.test(analyticsId) ? analyticsId : null,
  };
}

function maintenancePayload(tenant: ActiveTenant) {
  const school = buildSchool(tenant);
  return {
    maintenance: true as const,
    message: MAINTENANCE_MESSAGE,
    school,
    settings: {
      siteTitle: str(tenant.websiteSetting?.siteTitle),
      siteTagline: str(tenant.websiteSetting?.siteTagline),
    },
  };
}

function serializePage(page: {
  title: string;
  slug: string;
  excerpt: string | null;
  content: string | null;
  seoTitle: string | null;
  seoDescription: string | null;
  publishedAt: Date | null;
  updatedAt: Date;
}) {
  return {
    title: page.title,
    slug: publicSlug(page.slug),
    excerpt: page.excerpt,
    content: page.content,
    seoTitle: page.seoTitle,
    seoDescription: page.seoDescription,
    publishedAt: page.publishedAt,
    updatedAt: page.updatedAt,
  };
}

const PAGE_SELECT = {
  id: true,
  title: true,
  slug: true,
  excerpt: true,
  content: true,
  seoTitle: true,
  seoDescription: true,
  publishedAt: true,
  updatedAt: true,
  sortOrder: true,
} as const;

type MenuLink =
  | { label: string; type: "page"; pageSlug: string }
  | { label: string; type: "external"; href: string }
  | { label: string; type: "path"; href: string };

export async function getPublicSite(tenantSlug: string) {
  const tenant = await findActiveTenant(tenantSlug);
  if (tenant.websiteSetting?.maintenanceMode) return maintenancePayload(tenant);

  const [publishedPages, draftSlugs, menus, banners] = await Promise.all([
    prisma.websitePage.findMany({
      where: { tenantId: tenant.id, status: "PUBLISHED" },
      select: PAGE_SELECT,
      orderBy: [{ sortOrder: "asc" }, { title: "asc" }],
    }),
    prisma.websitePage.findMany({
      where: { tenantId: tenant.id, status: { not: "PUBLISHED" } },
      select: { id: true, slug: true },
    }),
    prisma.websiteMenu.findMany({
      where: { tenantId: tenant.id, isActive: true },
      select: {
        key: true,
        name: true,
        items: {
          where: { isActive: true },
          select: { label: true, url: true, pageId: true },
          orderBy: { sortOrder: "asc" },
        },
      },
      orderBy: { sortOrder: "asc" },
    }),
    prisma.websiteBanner.findMany({
      where: { tenantId: tenant.id, isActive: true },
      select: { title: true, subtitle: true, imageUrl: true, linkUrl: true },
      orderBy: { sortOrder: "asc" },
    }),
  ]);

  const publishedById = new Map(publishedPages.map((page) => [page.id, page]));
  const publishedBySlug = new Map(publishedPages.map((page) => [page.slug, page]));
  const draftIds = new Set(draftSlugs.map((page) => page.id));
  const draftSlugSet = new Set(draftSlugs.map((page) => page.slug));

  function resolveLink(label: string, url: string | null, pageId: string | null): MenuLink | null {
    if (pageId) {
      const page = publishedById.get(pageId);
      if (page) return { label, type: "page", pageSlug: publicSlug(page.slug) };
      if (draftIds.has(pageId)) return null;
    }
    const raw = url?.trim();
    if (!raw) return null;
    if (/^(https?:|mailto:|tel:)/i.test(raw)) {
      return /^https?:/i.test(raw) ? { label, type: "external", href: raw } : { label, type: "path", href: raw };
    }
    if (raw.startsWith("/")) {
      const slug = normalizePageSlug(raw);
      const page = publishedBySlug.get(slug);
      if (page) return { label, type: "page", pageSlug: publicSlug(page.slug) };
      if (draftSlugSet.has(slug)) return null;
      return { label, type: "path", href: raw };
    }
    return null;
  }

  const homepageId = tenant.websiteSetting?.homepagePageId;
  const homepage =
    (homepageId ? publishedById.get(homepageId) : undefined) ?? publishedBySlug.get("/") ?? null;

  return {
    maintenance: false as const,
    school: buildSchool(tenant),
    settings: buildSettings(tenant),
    menus: menus.map((menu) => ({
      key: menu.key,
      name: menu.name,
      items: menu.items
        .map((item) => resolveLink(item.label, item.url, item.pageId))
        .filter((item): item is MenuLink => item !== null),
    })),
    banners: banners.map((banner) => {
      const link = banner.linkUrl ? resolveLink(banner.title, banner.linkUrl, null) : null;
      return {
        title: banner.title,
        subtitle: banner.subtitle,
        imageUrl: banner.imageUrl,
        link,
      };
    }),
    homepage: homepage ? serializePage(homepage) : null,
    highlights: publishedPages
      .filter((page) => page.id !== homepage?.id)
      .slice(0, 6)
      .map((page) => ({ title: page.title, slug: publicSlug(page.slug), excerpt: page.excerpt })),
  };
}

export async function getPublicSitePage(tenantSlug: string, pageSlug: string) {
  const tenant = await findActiveTenant(tenantSlug);
  if (tenant.websiteSetting?.maintenanceMode) return maintenancePayload(tenant);

  const page = await prisma.websitePage.findFirst({
    where: { tenantId: tenant.id, slug: normalizePageSlug(pageSlug), status: "PUBLISHED" },
    select: PAGE_SELECT,
  });
  if (!page) throw new AppError(404, "Page not found", "PAGE_NOT_FOUND");

  return { maintenance: false as const, page: serializePage(page) };
}
