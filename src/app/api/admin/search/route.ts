import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { getPool } from "@/lib/admin/db";
import { jsonError } from "@/lib/admin/http";
import { existingTables } from "@/lib/admin/schema";
import { hasAdminPermission } from "@/lib/admin/permissions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface SearchResult {
  id: string;
  label: string;
  type: string;
  href: string;
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "global.search");
    const query = request.nextUrl.searchParams.get("q")?.trim() ?? "";
    if (query.length < 2 || query.length > 80) {
      return NextResponse.json(
        { results: [], error: "Search requires 2 to 80 characters." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const tables = await existingTables([
      "business_workspaces",
      "companies",
      "business_customers",
      "reviews",
      "business_reviews",
      "business_support_requests",
    ]);
    const pattern = `%${query}%`;
    const jobs: Promise<SearchResult[]>[] = [];

    if (hasAdminPermission(admin.role, "businesses.read")) {
      if (tables.has("business_workspaces")) {
        jobs.push(
          getPool()
            .query<{ id: string; name: string }>(
              `SELECT id::text, name FROM public.business_workspaces
               WHERE status <> 'deleted' AND name ILIKE $1
               ORDER BY name LIMIT 5`,
              [pattern],
            )
            .then((result) =>
              result.rows.map((row) => ({
                id: row.id,
                label: row.name,
                type: "Business",
                href: `/admin/businesses/${encodeURIComponent(row.id)}`,
              })),
            ),
        );
      }
      if (tables.has("companies")) {
        jobs.push(
          getPool()
            .query<{ id: string; name: string }>(
              `SELECT slug AS id, name FROM public.companies
               WHERE is_sample = false AND name ILIKE $1
               ORDER BY name LIMIT 5`,
              [pattern],
            )
            .then((result) =>
              result.rows.map((row) => ({
                id: row.id,
                label: row.name,
                type: "Business listing",
                href: `/admin/businesses/${encodeURIComponent(row.id)}`,
              })),
            ),
        );
      }
    }

    if (hasAdminPermission(admin.role, "customers.read") && tables.has("business_customers")) {
      jobs.push(
        getPool()
          .query<{ id: string; workspace_id: string; name: string | null }>(
            `SELECT customer.id::text, customer.workspace_id::text, customer.name
             FROM public.business_customers customer
             JOIN public.business_workspaces workspace ON workspace.id = customer.workspace_id
             WHERE customer.name ILIKE $1 ORDER BY customer.name LIMIT 5`,
            [pattern],
          )
          .then((result) =>
            result.rows.map((row) => ({
              id: `${row.workspace_id}:${row.id}`,
              label: row.name || `Customer record #${row.id}`,
              type: "Customer record",
              href: `/admin/customers/${encodeURIComponent(`${row.workspace_id}:${row.id}`)}`,
            })),
          ),
      );
    }

    if (hasAdminPermission(admin.role, "reviews.read")) {
      if (tables.has("reviews") && tables.has("companies")) {
        jobs.push(
          getPool()
            .query<{ id: string; title: string }>(
              `SELECT r.id::text, r.title FROM public.reviews r
               JOIN public.companies c ON c.slug = r.company_slug
               WHERE c.is_sample = false AND r.title ILIKE $1
               ORDER BY r.created_at DESC LIMIT 5`,
              [pattern],
            )
            .then((result) =>
              result.rows.map((row) => ({
                id: row.id,
                label: row.title || `Review #${row.id}`,
                type: "Review",
                href: `/admin/reviews/${encodeURIComponent(row.id)}`,
              })),
            ),
        );
      }
      if (tables.has("business_reviews")) {
        jobs.push(
          getPool()
            .query<{ id: string; title: string }>(
              `SELECT id::text, title FROM public.business_reviews
               WHERE title ILIKE $1
               ORDER BY created_at DESC LIMIT 5`,
              [pattern],
            )
            .then((result) =>
              result.rows.map((row) => ({
                id: row.id,
                label: row.title || `Review #${row.id}`,
                type: "Review",
                href: `/admin/reviews/${encodeURIComponent(row.id)}`,
              })),
            ),
        );
      }
    }

    if (hasAdminPermission(admin.role, "support.read") && tables.has("business_support_requests")) {
      jobs.push(
        getPool()
          .query<{ id: string; subject: string }>(
            `SELECT id::text, subject FROM public.business_support_requests
             WHERE subject ILIKE $1 ORDER BY created_at DESC LIMIT 5`,
            [pattern],
          )
          .then((result) =>
            result.rows.map((row) => ({
              id: row.id,
              label: row.subject,
              type: "Support request",
              href: `/admin/support/${encodeURIComponent(row.id)}`,
            })),
          ),
      );
    }

    const results = (await Promise.all(jobs)).flat().slice(0, 20);
    await recordAdminAction(admin, "global_search", "search", {
      resultCount: results.length,
    });
    return NextResponse.json(
      {
        results,
        partial: tables.size < 6,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return jsonError(error, "Unable to search platform records.");
  }
}
