import { NextRequest, NextResponse } from "next/server";
import { AdminAccessError, requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { getPool } from "@/lib/admin/db";
import { existingTables } from "@/lib/admin/schema";
import { csvCell } from "@/lib/admin/business-domain";
import { customerDateFilter, maskEmail, maskPhone, parseCustomerPage } from "@/lib/admin/customer-directory";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SORT_COLUMNS: Record<string, string> = {
  created: "customer.created_at",
  activity: "last_activity",
  reviews: "review_count",
  name: "customer.name",
};

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "customers.read");
    const isCsv = request.nextUrl.searchParams.get("format") === "csv";
    if (isCsv) await requireAdminPermission(request, "customers.export");
    const canReadPii = await hasPiiAccess(request);
    const pool = getPool();
    const tables = await existingTables(["business_customers", "business_reviews", "business_customer_interactions", "business_orders", "purchase_verifications"]);
    if (!tables.has("business_customers")) {
      return NextResponse.json({ error: "Customer source records are unavailable; apply the business customer schema before using this directory." }, { status: 503 });
    }

    const params = request.nextUrl.searchParams;
    const values: unknown[] = [];
    const clauses = ["true"];
    const add = (clause: (placeholder: string) => string, value: unknown) => {
      values.push(value);
      clauses.push(clause(`$${values.length}`));
    };
    const query = params.get("q")?.trim().slice(0, 120) ?? "";
    if (query) {
      values.push(`%${query}%`);
      const like = `$${values.length}`;
      values.push(query);
      const exact = `$${values.length}`;
      clauses.push(`(
        customer.name ILIKE ${like}
        OR customer.id::text = ${exact}
        OR customer.workspace_id::text = ${exact}
        OR (customer.workspace_id::text || ':' || customer.id::text) = ${exact}
        ${canReadPii ? `OR customer.email ILIKE ${like} OR customer.phone ILIKE ${like}` : ""}
      )`);
    }
    const status = params.get("status");
    if (status === "active") clauses.push("customer.erased_at IS NULL");
    if (status === "erased") clauses.push("customer.erased_at IS NOT NULL");
    for (const [parameter, operator] of [["from", ">="], ["to", "<"]] as const) {
      const date = customerDateFilter(params, parameter);
      if (date) {
        add(
          (placeholder) => `customer.created_at ${operator} ${placeholder}::date${parameter === "to" ? " + interval '1 day'" : ""}`,
          date,
        );
      }
    }
    const reviewActivity = params.get("reviewActivity");
    if (reviewActivity === "active") clauses.push("COALESCE(reviews.review_count, 0) > 0");
    if (reviewActivity === "none") clauses.push("COALESCE(reviews.review_count, 0) = 0");
    const verification = params.get("verification");
    if (verification === "verified") clauses.push("COALESCE(purchases.verified_purchase_count, 0) > 0");
    if (verification === "unverified") clauses.push("COALESCE(purchases.verified_purchase_count, 0) = 0 AND COALESCE(purchases.purchase_count, 0) > 0");
    if (verification === "none") clauses.push("COALESCE(purchases.purchase_count, 0) = 0");

    const page = parseCustomerPage(params.get("page"), 1);
    const pageSize = Math.min(100, parseCustomerPage(params.get("pageSize"), 25));
    const orderBy = SORT_COLUMNS[params.get("sort") || ""] || SORT_COLUMNS.activity;
    const direction = params.get("direction") === "asc" ? "ASC" : "DESC";
    const reviewJoin = tables.has("business_reviews")
      ? `LEFT JOIN LATERAL (
           SELECT count(*)::int AS review_count, max(created_at) AS last_review_at
           FROM business_reviews review
           WHERE review.workspace_id = customer.workspace_id AND review.customer_id = customer.id
         ) reviews ON true`
      : "LEFT JOIN LATERAL (SELECT 0::int AS review_count, NULL::timestamptz AS last_review_at) reviews ON true";
    const interactionJoin = tables.has("business_customer_interactions")
      ? `LEFT JOIN LATERAL (
           SELECT max(created_at) AS last_interaction_at
           FROM business_customer_interactions interaction
           WHERE interaction.workspace_id = customer.workspace_id AND interaction.customer_id = customer.id
         ) interactions ON true`
      : "LEFT JOIN LATERAL (SELECT NULL::timestamptz AS last_interaction_at) interactions ON true";
    const purchaseJoin = tables.has("business_orders") && tables.has("purchase_verifications")
      ? `LEFT JOIN LATERAL (
           SELECT count(DISTINCT verification.id)::int AS purchase_count,
                  count(DISTINCT verification.id) FILTER (WHERE verification.status = 'verified')::int AS verified_purchase_count,
                  max(verification.updated_at) AS last_purchase_at
           FROM business_orders customer_order
           LEFT JOIN purchase_verifications verification
             ON verification.workspace_id = customer_order.workspace_id
            AND verification.order_id = customer_order.id
           WHERE customer_order.workspace_id = customer.workspace_id
             AND customer_order.customer_id = customer.id
         ) purchases ON true`
      : "LEFT JOIN LATERAL (SELECT 0::int AS purchase_count, 0::int AS verified_purchase_count, NULL::timestamptz AS last_purchase_at) purchases ON true";
    const from = `FROM business_customers customer
      JOIN business_workspaces workspace ON workspace.id = customer.workspace_id
      ${reviewJoin} ${interactionJoin} ${purchaseJoin}`;
    const where = clauses.join(" AND ");
    const [count, records] = await Promise.all([
      pool.query<{ total: string }>(`SELECT count(*)::text AS total ${from} WHERE ${where}`, values),
      pool.query<{
        id: string; workspace_id: string; workspace_name: string; name: string | null;
        email: string | null; phone: string | null; created_at: Date; updated_at: Date;
        erased_at: Date | null; consent_status: string; source: string;
        review_count: number; last_review_at: Date | null; last_interaction_at: Date | null;
        purchase_count: number; verified_purchase_count: number; last_purchase_at: Date | null;
      }>(
        `SELECT customer.id::text, customer.workspace_id::text, workspace.name AS workspace_name,
                customer.name, customer.email, customer.phone, customer.created_at, customer.updated_at,
                customer.erased_at, customer.consent_status, customer.source,
                COALESCE(reviews.review_count, 0)::int AS review_count, reviews.last_review_at,
                interactions.last_interaction_at,
                COALESCE(purchases.purchase_count, 0)::int AS purchase_count,
                COALESCE(purchases.verified_purchase_count, 0)::int AS verified_purchase_count,
                purchases.last_purchase_at,
                GREATEST(customer.created_at, customer.updated_at, reviews.last_review_at,
                         interactions.last_interaction_at, purchases.last_purchase_at) AS last_activity
         ${from}
         WHERE ${where}
         ORDER BY ${orderBy} ${direction} NULLS LAST, customer.workspace_id, customer.id
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, isCsv ? 10000 : pageSize, isCsv ? 0 : (page - 1) * pageSize],
      ),
    ]);
    const total = Number(count.rows[0]?.total ?? 0);
    if (isCsv && total > 10000) {
      return NextResponse.json({ error: "Narrow your filters to export 10,000 or fewer customer records at a time." }, { status: 413 });
    }
    await recordAdminAction(admin, isCsv ? "customer.directory.export" : "customer.directory.read", "customer_directory", {
      page,
      resultCount: records.rowCount ?? 0,
      piiVisible: canReadPii,
    });

    if (isCsv) {
      const lines = [
        ["Customer record ID", "Workspace", "Customer name", "Email", "Mobile", "Created", "Last activity", "Review count", "Purchase verifications", "Verified purchases", "Consent", "Record status"].map(csvCell).join(","),
        ...records.rows.map((row) => [
          `${row.workspace_id}:${row.id}`, row.workspace_name, row.name, canReadPii ? row.email : maskEmail(row.email),
          canReadPii ? row.phone : maskPhone(row.phone), row.created_at.toISOString(),
          latestActivity(row)?.toISOString() ?? "", row.review_count, row.purchase_count,
          row.verified_purchase_count, row.consent_status, row.erased_at ? "erased" : "active",
        ].map(csvCell).join(",")),
      ];
      return new NextResponse(`\uFEFF${lines.join("\r\n")}`, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="verity-customer-records.csv"',
          "Cache-Control": "no-store",
        },
      });
    }

    return NextResponse.json({
      customers: records.rows.map((row) => ({
        id: `${row.workspace_id}:${row.id}`,
        name: row.name || "Unnamed customer",
        email: canReadPii ? row.email : maskEmail(row.email),
        phone: canReadPii ? row.phone : maskPhone(row.phone),
        workspace: row.workspace_name,
        workspaceId: row.workspace_id,
        createdAt: row.created_at.toISOString(),
        lastActivity: latestActivity(row)?.toISOString() ?? null,
        reviewCount: row.review_count,
        purchaseCount: row.purchase_count,
        verifiedPurchaseCount: row.verified_purchase_count,
        consentStatus: row.consent_status,
        status: row.erased_at ? "erased" : "active",
      })),
      pagination: { page, pageSize, total, pageCount: Math.ceil(total / pageSize) },
      privacy: { piiVisible: canReadPii },
      sourceNote: "These are business-workspace customer records, not unique consumer accounts.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load customer records.");
  }
}

async function hasPiiAccess(request: NextRequest): Promise<boolean> {
  try {
    await requireAdminPermission(request, "customers.pii.read");
    return true;
  } catch (error) {
    if (error instanceof AdminAccessError && error.status === 403) return false;
    throw error;
  }
}

function latestActivity(row: {
  created_at: Date; updated_at: Date; last_review_at: Date | null;
  last_interaction_at: Date | null; last_purchase_at: Date | null;
}): Date {
  return [row.created_at, row.updated_at, row.last_review_at, row.last_interaction_at, row.last_purchase_at]
    .filter((value): value is Date => value instanceof Date)
    .reduce((latest, value) => value > latest ? value : latest);
}
