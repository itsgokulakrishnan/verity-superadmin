import {
  isCmsAudience,
  isCmsContentKind,
  isCmsSlug,
  safeCmsPath,
  sanitizeCmsMarkdown,
  type CmsContentKind,
} from "@/lib/admin/cms";

export type CmsContentInput = {
  contentKind: CmsContentKind;
  slug: string;
  audience: "consumer" | "business" | "all";
  title: string;
  summary: string;
  bodyMarkdown: string;
  categoryId: number | null;
  surface: string | null;
  placementKey: string | null;
  visible: boolean;
  featured: boolean;
  isFaq: boolean;
  sortOrder: number;
  seoTitle: string;
  seoDescription: string;
  canonicalPath: string | null;
  openGraphTitle: string;
  openGraphDescription: string;
  noIndex: boolean;
  expiresAt: string | null;
  effectiveAt: string | null;
  assignedEditorUserId: string | null;
  editorialNote: string;
};

export class CmsValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CmsValidationError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function shortText(value: unknown, name: string, maximum: number, required = false): string {
  if (typeof value !== "string") throw new CmsValidationError(`${name} must be text.`);
  const result = value.trim();
  if (required && !result) throw new CmsValidationError(`${name} is required.`);
  if (result.length > maximum) throw new CmsValidationError(`${name} must be ${maximum} characters or fewer.`);
  return result;
}

function dateValue(value: unknown, name: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
    throw new CmsValidationError(`${name} must be a valid date and time.`);
  }
  return new Date(value).toISOString();
}

export function parseCmsContentInput(value: unknown): CmsContentInput {
  if (!isRecord(value) || !isCmsContentKind(value.contentKind)) {
    throw new CmsValidationError("Choose a supported content type.");
  }
  if (!isCmsAudience(value.audience)) throw new CmsValidationError("Choose a supported audience.");
  const slug = typeof value.slug === "string" ? value.slug.trim() : "";
  if (!isCmsSlug(slug) || slug.length > 120) {
    throw new CmsValidationError("Use a URL slug of 120 characters or fewer with lowercase letters, numbers, and hyphens.");
  }
  const title = shortText(value.title, "Title", 180, true);
  const summary = shortText(value.summary ?? "", "Summary", 500);
  let bodyMarkdown: string;
  try {
    bodyMarkdown = sanitizeCmsMarkdown(value.bodyMarkdown ?? "");
  } catch (error) {
    throw new CmsValidationError(error instanceof Error ? error.message : "Content is invalid.");
  }
  const categoryId = value.categoryId === null || value.categoryId === undefined || value.categoryId === ""
    ? null
    : Number(value.categoryId);
  if (categoryId !== null && (!Number.isSafeInteger(categoryId) || categoryId < 1)) {
    throw new CmsValidationError("Choose a valid content category.");
  }
  const surface = value.contentKind === "section"
    ? shortText(value.surface, "Page surface", 80, true)
    : null;
  const placementKey = value.contentKind === "section"
    ? shortText(value.placementKey, "Section placement", 80, true)
    : null;
  if (surface && !/^[a-z0-9][a-z0-9/-]*$/.test(surface)) {
    throw new CmsValidationError("Use a valid section surface.");
  }
  if (placementKey && !/^[a-z0-9][a-z0-9-]*$/.test(placementKey)) {
    throw new CmsValidationError("Use a valid section placement.");
  }
  const canonicalPath = value.canonicalPath
    ? shortText(value.canonicalPath, "Canonical path", 500)
    : null;
  if (canonicalPath && !safeCmsPath(canonicalPath)) {
    throw new CmsValidationError("Canonical paths must be unique, same-site paths without query strings.");
  }
  const sortOrder = Number(value.sortOrder ?? 0);
  if (!Number.isInteger(sortOrder) || Math.abs(sortOrder) > 100_000) {
    throw new CmsValidationError("Section order must be a whole number between -100,000 and 100,000.");
  }
  const assignedEditorUserId = value.assignedEditorUserId
    ? shortText(value.assignedEditorUserId, "Assigned editor", 200, true)
    : null;
  for (const key of ["visible", "featured", "isFaq", "noIndex"] as const) {
    if (value[key] !== undefined && typeof value[key] !== "boolean") {
      throw new CmsValidationError(`${key} must be true or false.`);
    }
  }
  return {
    contentKind: value.contentKind,
    slug,
    audience: value.audience,
    title,
    summary,
    bodyMarkdown,
    categoryId,
    surface,
    placementKey,
    visible: value.visible !== false,
    featured: value.featured === true,
    isFaq: value.isFaq === true,
    sortOrder,
    seoTitle: shortText(value.seoTitle ?? "", "SEO title", 180),
    seoDescription: shortText(value.seoDescription ?? "", "SEO description", 320),
    canonicalPath,
    openGraphTitle: shortText(value.openGraphTitle ?? "", "Open Graph title", 180),
    openGraphDescription: shortText(value.openGraphDescription ?? "", "Open Graph description", 320),
    noIndex: value.noIndex === true,
    expiresAt: dateValue(value.expiresAt, "Expiry date"),
    effectiveAt: dateValue(value.effectiveAt, "Effective date"),
    assignedEditorUserId,
    editorialNote: shortText(value.editorialNote ?? "", "Editorial note", 2000),
  };
}
