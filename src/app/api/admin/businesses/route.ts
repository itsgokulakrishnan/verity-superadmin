import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { normalizeBusinessDomain, normalizeBusinessSlug, validBusinessEmail } from "@/lib/admin/business-domain";
import { businessDirectoryFilter, businessDirectoryPage } from "@/lib/admin/business-directory";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "businesses.read");
    const canReadGstin = admin.role === "super_admin" || admin.role === "verification_officer";
    const { values, where } = businessDirectoryFilter(request.nextUrl.searchParams, canReadGstin);
    const { page, pageSize } = businessDirectoryPage(request.nextUrl.searchParams);
    const pool = getPool();
    const [countResult, businesses, categories] = await Promise.all([
      pool.query<{ total: string }>(
        `SELECT count(*)::text AS total
         FROM public.companies c
         LEFT JOIN public.business_workspaces w ON w.id = c.workspace_id
         WHERE ${where}`,
        values,
      ),
      pool.query<{
        id: number;
        slug: string;
        name: string;
        domain: string;
        category: string;
        city: string;
        location: string;
        rating: string;
        review_count: number;
        claimed: boolean;
        verified: boolean;
        listing_status: string;
        account_status: string;
        created_at: Date | null;
        workspace_id: string | null;
        assigned_admin_user_id: string | null;
        priority: string | null;
        possible_duplicate_count: string;
      }>(
        `SELECT c.id, c.slug, c.name, c.domain, c.category, c.city, c.location,
                c.rating::text, c.review_count, c.claimed,
                (c.verified AND (c.verification_expires_at IS NULL OR c.verification_expires_at > now())) AS verified,
                c.listing_status,
                COALESCE(w.status, CASE WHEN c.claimed THEN 'claimed' ELSE 'unclaimed' END) AS account_status,
                c.created_at, c.workspace_id::text, assignment.assigned_admin_user_id,
                assignment.priority,
                (SELECT count(*)::text FROM public.companies possible
                 WHERE possible.id <> c.id AND possible.is_sample = false
                   AND possible.listing_status <> 'merged'
                   AND (
                     (c.domain <> '' AND lower(possible.domain) = lower(c.domain))
                     OR lower(possible.name) = lower(c.name)
                   )) AS possible_duplicate_count
         FROM public.companies c
         LEFT JOIN public.business_workspaces w ON w.id = c.workspace_id
         LEFT JOIN public.platform_admin_business_assignments assignment ON assignment.company_id = c.id
         WHERE ${where}
         ORDER BY
           CASE WHEN assignment.priority = 'urgent' THEN 0
                WHEN assignment.priority = 'high' THEN 1 ELSE 2 END,
           c.created_at DESC NULLS LAST, c.id DESC
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, pageSize, (page - 1) * pageSize],
      ),
      pool.query<{ name: string }>(
        `SELECT name FROM public.platform_admin_business_categories
         WHERE status = 'active' ORDER BY name`,
      ),
    ]);
    await recordAdminAction(admin, "business.directory.read", "business_directory", {
      page,
      resultCount: businesses.rowCount ?? 0,
    });
    const total = Number(countResult.rows[0]?.total ?? 0);
    return NextResponse.json(
      {
        businesses: businesses.rows.map((row) => ({
          id: String(row.id),
          slug: row.slug,
          name: row.name,
          website: row.domain,
          category: row.category,
          city: row.city,
          location: row.location,
          rating: Number(row.rating),
          reviewCount: row.review_count,
          claimed: row.claimed,
          verified: row.verified,
          listingStatus: row.listing_status,
          accountStatus: row.account_status,
          createdAt: row.created_at?.toISOString() ?? null,
          workspaceId: row.workspace_id,
          assignedAdminUserId: row.assigned_admin_user_id,
          priority: row.priority ?? "normal",
          possibleDuplicateCount: Number(row.possible_duplicate_count),
        })),
        categories: categories.rows.map((row) => row.name),
        pagination: { page, pageSize, total, pageCount: Math.ceil(total / pageSize) },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return jsonError(error, "Unable to load the business directory.");
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "businesses.listings.manage");
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return NextResponse.json({ error: "Business details are required." }, { status: 400 });
    }
    const data = body as Record<string, unknown>;
    const name = typeof data.name === "string" ? data.name.trim() : "";
    const website = typeof data.website === "string" ? data.website.trim() : "";
    const domain = normalizeBusinessDomain(website);
    const category = typeof data.category === "string" ? data.category.trim() : "";
    const city = typeof data.city === "string" ? data.city.trim() : "";
    const location = typeof data.location === "string" ? data.location.trim() : city;
    const email = typeof data.businessEmail === "string" ? data.businessEmail.trim().toLowerCase() : "";
    const gstin = typeof data.gstin === "string" ? data.gstin.trim().toUpperCase() : "";
    const description = typeof data.description === "string" ? data.description.trim() : "";
    const reason = typeof data.reason === "string" ? data.reason.trim() : "";
    const allowDuplicate = data.allowDuplicate === true;
    if (name.length < 2 || name.length > 160 || website.length > 500 || (website && !domain)
        || category.length < 2 || category.length > 160 || city.length > 120 || location.length > 200
        || (email && !validBusinessEmail(email)) || description.length > 5000
        || (gstin && !/^[0-9A-Z]{15}$/.test(gstin))
        || (allowDuplicate && reason.length < 5)) {
      return NextResponse.json({ error: "Check required business fields, website, email, GSTIN, and reason." }, { status: 400 });
    }

    client = await getPool().connect();
    await client.query("BEGIN");
    const duplicates = await client.query<{ id: number; slug: string; name: string }>(
      `SELECT id, slug, name FROM public.companies
       WHERE is_sample = false AND listing_status <> 'merged'
         AND ((lower(name) = lower($1)) OR ($2 <> '' AND lower(domain) = lower($2)))
       ORDER BY id LIMIT 5 FOR UPDATE`,
      [name, domain ?? ""],
    );
    if (duplicates.rowCount && !allowDuplicate) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "Possible duplicate businesses were found. Review them before creating another listing.", duplicates: duplicates.rows },
        { status: 409 },
      );
    }

    const categoryResult = await client.query(
      `SELECT 1 FROM public.platform_admin_business_categories
       WHERE lower(name) = lower($1) AND status = 'active'`,
      [category],
    );
    if (!categoryResult.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Choose an active business category." }, { status: 400 });
    }

    let company;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const suffix = attempt === 0 ? "" : `-${randomUUID().slice(0, 6)}`;
      const slug = `${normalizeBusinessSlug(name).slice(0, 80 - suffix.length)}${suffix}`;
      const inserted = await client.query(
        `INSERT INTO public.companies
           (name, slug, domain, category, location, city, rating, review_count,
            claimed, verified, is_sample, mark, description, business_email,
            gstin, listing_status, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, 0, 0, false, false, false, $7, $8, $9, $10, 'published', now(), now())
         ON CONFLICT (slug) DO NOTHING
         RETURNING id, slug, name`,
        [name, slug, domain ?? "", category, location, city, name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase(), description, email || null, gstin || null],
      );
      if (inserted.rowCount) {
        company = inserted.rows[0];
        break;
      }
    }
    if (!company) throw new Error("Unable to allocate a unique business slug.");
    await recordAdminAction(
      admin,
      "business.listing.created",
      "business",
      {
        companyId: company.id,
        slug: company.slug,
        reason: allowDuplicate ? reason : "Manual business listing created.",
      },
      client,
    );
    await client.query("COMMIT");
    return NextResponse.json({ business: { ...company, claimed: false, verified: false } }, { status: 201 });
  } catch (error) {
    try {
      if (client) await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("Business listing rollback failed:", rollbackError);
    }
    return jsonError(error, "Unable to create the business listing.");
  } finally {
    client?.release();
  }
}
