import { validCalendarDate } from "@/lib/admin/business-domain";

const ACCOUNT_STATUSES = new Set(["active", "suspended", "archived", "unclaimed", "claimed"]);
const LISTING_STATUSES = new Set(["published", "hidden", "archived"]);

export function businessDirectoryFilter(
  params: URLSearchParams,
  canReadGstin: boolean,
): { values: unknown[]; where: string } {
  const values: unknown[] = [];
  const clauses = ["c.is_sample = false", "c.listing_status <> 'merged'"];
  const add = (clause: (placeholder: string) => string, value: unknown) => {
    values.push(value);
    clauses.push(clause(`$${values.length}`));
  };
  const search = params.get("q")?.trim().slice(0, 120) ?? "";
  if (search) {
    values.push(`%${search}%`);
    const pattern = `$${values.length}`;
    values.push(search);
    const exact = `$${values.length}`;
    clauses.push(`(
      c.name ILIKE ${pattern}
      OR c.slug ILIKE ${pattern}
      OR c.domain ILIKE ${pattern}
      OR c.business_email ILIKE ${pattern}
      OR c.id::text = ${exact}
      OR w.id::text = ${exact}
      ${canReadGstin ? `OR c.gstin ILIKE ${pattern}` : ""}
    )`);
  }
  const category = params.get("category")?.trim();
  if (category) add((placeholder) => `c.category = ${placeholder}`, category);
  const location = params.get("location")?.trim();
  if (location) {
    values.push(`%${location}%`);
    clauses.push(`(c.city ILIKE $${values.length} OR c.location ILIKE $${values.length})`);
  }
  const accountStatus = params.get("accountStatus");
  if (accountStatus && ACCOUNT_STATUSES.has(accountStatus)) {
    if (accountStatus === "claimed") clauses.push("c.claimed = true");
    else if (accountStatus === "unclaimed") clauses.push("c.claimed = false");
    else add((placeholder) => `w.status = ${placeholder}`, accountStatus);
  }
  const listingStatus = params.get("listingStatus");
  if (listingStatus && LISTING_STATUSES.has(listingStatus)) {
    add((placeholder) => `c.listing_status = ${placeholder}`, listingStatus);
  }
  for (const [parameter, operator] of [["from", ">="], ["to", "<"]] as const) {
    const date = params.get(parameter);
    if (date && validCalendarDate(date)) {
      add(
        (placeholder) => `c.created_at ${operator} ${placeholder}::date${parameter === "to" ? " + interval '1 day'" : ""}`,
        date,
      );
    }
  }
  const verified = params.get("verified");
  if (verified === "true" || verified === "false") {
    clauses.push(`(c.verified AND (c.verification_expires_at IS NULL OR c.verification_expires_at > now())) = ${verified}`);
  }
  const subscription = params.get("subscription");
  if (subscription && ["active", "trialing", "past_due", "cancelled", "inactive"].includes(subscription)) {
    values.push(subscription);
    clauses.push(`EXISTS (
      SELECT 1 FROM workspace_subscriptions s
      WHERE s.workspace_id = w.id AND s.status = $${values.length}
    )`);
  }
  return { values, where: clauses.join(" AND ") };
}

export function businessDirectoryPage(params: URLSearchParams): {
  page: number;
  pageSize: number;
} {
  const parse = (value: string | null, fallback: number) => {
    if (!value || !/^\d+$/.test(value)) return fallback;
    const result = Number(value);
    return Number.isSafeInteger(result) && result > 0 ? result : fallback;
  };
  return {
    page: parse(params.get("page"), 1),
    pageSize: Math.min(100, parse(params.get("pageSize"), 25)),
  };
}
