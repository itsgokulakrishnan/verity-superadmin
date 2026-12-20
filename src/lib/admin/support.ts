export const SUPPORT_STATUSES = [
  "open",
  "assigned",
  "in_progress",
  "awaiting_response",
  "resolved",
  "closed",
] as const;

export const SUPPORT_PRIORITIES = ["low", "normal", "high", "urgent"] as const;

export const SUPPORT_CATEGORIES = [
  "account_login",
  "business_listing_claim",
  "reviews_moderation",
  "verification",
  "subscription_billing",
  "products_services",
  "integrations_technical",
  "privacy_deletion",
  "general",
] as const;

export type SupportStatus = (typeof SUPPORT_STATUSES)[number];
export type SupportPriority = (typeof SUPPORT_PRIORITIES)[number];
export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number];

export const SUPPORT_CATEGORY_LABELS: Record<SupportCategory, string> = {
  account_login: "Account and login",
  business_listing_claim: "Business listing and ownership claims",
  reviews_moderation: "Reviews and moderation",
  verification: "Verification",
  subscription_billing: "Subscription and billing",
  products_services: "Products and services",
  integrations_technical: "Integrations and technical issues",
  privacy_deletion: "Privacy and account deletion",
  general: "General enquiries",
};

export function isSupportStatus(value: string): value is SupportStatus {
  return SUPPORT_STATUSES.includes(value as SupportStatus);
}

export function isSupportPriority(value: string): value is SupportPriority {
  return SUPPORT_PRIORITIES.includes(value as SupportPriority);
}

export function isSupportCategory(value: string): value is SupportCategory {
  return SUPPORT_CATEGORIES.includes(value as SupportCategory);
}

export function normalizeSupportTags(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 12) return null;
  const tags = value.map((tag) =>
    typeof tag === "string" ? tag.trim().toLowerCase() : "",
  );
  if (
    tags.some((tag) => !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(tag)) ||
    new Set(tags).size !== tags.length
  ) {
    return null;
  }
  return tags;
}
