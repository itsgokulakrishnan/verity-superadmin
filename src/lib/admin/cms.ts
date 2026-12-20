export const CMS_CONTENT_KINDS = [
  "page",
  "section",
  "help_article",
  "policy",
  "announcement",
] as const;

export type CmsContentKind = (typeof CMS_CONTENT_KINDS)[number];
export type CmsAudience = "consumer" | "business" | "all";
export type CmsStatus = "draft" | "published" | "scheduled" | "archived";

const safeSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const rawHtmlTag = /<\/?[a-z][^>]*>|<!--|-->/i;
const markdownLink = /\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g;

export function isCmsContentKind(value: unknown): value is CmsContentKind {
  return typeof value === "string" &&
    CMS_CONTENT_KINDS.includes(value as CmsContentKind);
}

export function isCmsAudience(value: unknown): value is CmsAudience {
  return value === "consumer" || value === "business" || value === "all";
}

export function isCmsSlug(value: unknown): value is string {
  return typeof value === "string" && safeSlug.test(value);
}

export function sanitizeCmsMarkdown(value: unknown): string {
  if (typeof value !== "string") {
    throw new Error("Content must be plain text or supported Markdown.");
  }
  const markdown = value.replace(/\r\n?/g, "\n").trim();
  if (markdown.length > 100_000) {
    throw new Error("Content must be 100,000 characters or fewer.");
  }
  if (rawHtmlTag.test(markdown) || /!\[[^\]]*\]\(/.test(markdown)) {
    throw new Error("HTML and embedded images are not supported in CMS content.");
  }
  for (const match of markdown.matchAll(markdownLink)) {
    const target = match[1];
    if (
      !target ||
      target.startsWith("//") ||
      /[\u0000-\u0020\\]/.test(target) ||
      (!target.startsWith("/") && !target.startsWith("#") && !/^https:\/\//i.test(target))
    ) {
      throw new Error("Links must use a safe internal path, anchor, or HTTPS URL.");
    }
    if (target.startsWith("/") && /\/[.][.]?(?:\/|$)/.test(target)) {
      throw new Error("Links cannot navigate through relative path segments.");
    }
  }
  return markdown;
}

export function safeCmsPath(value: unknown): value is string {
  return typeof value === "string" &&
    value.startsWith("/") &&
    !value.startsWith("//") &&
    !/[?#\s<>]/.test(value) &&
    !/\/[.][.]?(?:\/|$)/.test(value);
}
