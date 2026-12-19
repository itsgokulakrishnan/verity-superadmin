import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { jsonError } from "@/lib/admin/http";
import { normalizeBusinessDomain, normalizeBusinessSlug } from "@/lib/admin/business-domain";
import { getPool } from "@/lib/admin/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "businesses.listings.review");
    const status = request.nextUrl.searchParams.get("status");
    const allowed = ["pending", "under_review", "information_requested", "approved", "rejected"];
    if (status && status !== "all" && !allowed.includes(status)) {
      return NextResponse.json({ error: "Invalid request status filter." }, { status: 400 });
    }
    const values: string[] = [];
    const where = status && status !== "all" ? `WHERE request.status = $${values.push(status)}` : "";
    const result = await getPool().query(
      `SELECT request.id, request.business_name, request.website, request.normalized_domain,
              request.category, request.location, request.contact_email, request.requester_name,
              request.request_details, request.possible_duplicate_company_id,
              possible.name AS possible_duplicate_name, request.status, request.decision_reason,
              request.decided_by, request.decided_at, request.accepted_company_id,
              accepted.name AS accepted_company_name, request.created_at, request.updated_at
       FROM public.company_listing_requests request
       LEFT JOIN public.companies possible ON possible.id = request.possible_duplicate_company_id
       LEFT JOIN public.companies accepted ON accepted.id = request.accepted_company_id
       ${where}
       ORDER BY CASE WHEN request.status IN ('pending', 'under_review', 'information_requested') THEN 0 ELSE 1 END,
                request.created_at DESC
       LIMIT 250`,
      values,
    );
    await recordAdminAction(admin, "business.listing_requests.read", "business_listing_requests", {
      resultCount: result.rowCount ?? 0,
    });
    return NextResponse.json({ requests: result.rows }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load listing requests.");
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "businesses.listings.review");
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return NextResponse.json({ error: "A listing request decision is required." }, { status: 400 });
    }
    const data = body as Record<string, unknown>;
    const requestId = typeof data.requestId === "string" || typeof data.requestId === "number"
      ? String(data.requestId)
      : "";
    const status = typeof data.status === "string" ? data.status : "";
    const reason = typeof data.reason === "string" ? data.reason.trim() : "";
    const informationRequested = typeof data.informationRequested === "string"
      ? data.informationRequested.trim()
      : "";
    const acceptedId = typeof data.acceptedCompanyId === "string" || typeof data.acceptedCompanyId === "number"
      ? String(data.acceptedCompanyId)
      : "";
    if (!/^\d+$/.test(requestId) ||
        !["under_review", "approved", "rejected", "information_requested"].includes(status) ||
        reason.length < 5 || reason.length > 2000 ||
        (status === "information_requested" && (informationRequested.length < 5 || informationRequested.length > 2000)) ||
        (acceptedId && !/^\d+$/.test(acceptedId))) {
      return NextResponse.json({ error: "Provide a valid request, decision, and reason." }, { status: 400 });
    }

    client = await getPool().connect();
    await client.query("BEGIN");
    const locked = await client.query(
      `SELECT * FROM public.company_listing_requests WHERE id = $1 FOR UPDATE`,
      [requestId],
    );
    if (!locked.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Listing request not found." }, { status: 404 });
    }
    const listingRequest = locked.rows[0];
    if (["approved", "rejected"].includes(listingRequest.status)) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "This listing request already has a final decision." }, { status: 409 });
    }
    let companyId: number | null = null;
    if (status === "approved") {
      if (acceptedId) {
        const existing = await client.query(
          `SELECT id FROM public.companies WHERE id = $1 AND is_sample = false
           AND listing_status <> 'merged' FOR UPDATE`,
          [acceptedId],
        );
        if (!existing.rowCount) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "The selected business listing was not found." }, { status: 404 });
        }
        companyId = existing.rows[0].id;
      } else {
        const domain = normalizeBusinessDomain(listingRequest.website || listingRequest.normalized_domain);
        const category = String(listingRequest.category || "").trim();
        if (!category) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "Add a category before approving this request." }, { status: 400 });
        }
        const categoryResult = await client.query(
          `SELECT 1 FROM public.platform_admin_business_categories
           WHERE lower(name) = lower($1) AND status = 'active'`,
          [category],
        );
        if (!categoryResult.rowCount) {
          await client.query("ROLLBACK");
          return NextResponse.json({ error: "The requested category is not active." }, { status: 400 });
        }
        const duplicates = await client.query(
          `SELECT id, slug, name FROM public.companies
           WHERE is_sample = false AND listing_status <> 'merged'
             AND (lower(name) = lower($1) OR ($2 <> '' AND lower(domain) = lower($2)))
           ORDER BY id LIMIT 5 FOR UPDATE`,
          [listingRequest.business_name, domain ?? ""],
        );
        if (duplicates.rowCount) {
          await client.query("ROLLBACK");
          return NextResponse.json(
            { error: "Possible duplicate businesses need review; link this request to a canonical listing instead.", duplicates: duplicates.rows },
            { status: 409 },
          );
        }
        let inserted;
        const slugBase = normalizeBusinessSlug(listingRequest.business_name);
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const suffix = attempt ? `-${randomUUID().slice(0, 6)}` : "";
          const slug = `${slugBase.slice(0, 80 - suffix.length)}${suffix}`;
          inserted = await client.query(
            `INSERT INTO public.companies
               (name, slug, domain, category, location, city, rating, review_count,
                claimed, verified, is_sample, mark, description, listing_status, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, 0, 0, false, false, false, $7, '', 'published', now(), now())
             ON CONFLICT (slug) DO NOTHING RETURNING id`,
            [
              listingRequest.business_name, slug, domain ?? "", category, listingRequest.location,
              listingRequest.location, listingRequest.business_name.split(/\s+/).slice(0, 2)
                .map((part: string) => part[0]).join("").toUpperCase(),
            ],
          );
          if (inserted.rowCount) break;
        }
        if (!inserted?.rowCount) throw new Error("Unable to allocate a unique business slug.");
        companyId = inserted.rows[0].id;
      }
    }

    const previousStatus = listingRequest.status;
    await client.query(
      `UPDATE public.company_listing_requests
       SET status = $1, decision_reason = $2, decided_by = $3, decided_at = now(),
           accepted_company_id = $4, updated_at = now()
       WHERE id = $5`,
      [status, reason, admin.id, companyId, requestId],
    );
    await client.query(
      `INSERT INTO public.company_listing_request_history
         (request_id, actor_user_id, event_type, from_status, to_status, reason, company_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [requestId, admin.id, status, previousStatus, status, status === "information_requested" ? informationRequested : reason, companyId],
    );
    await recordAdminAction(admin, "business.listing_request.decided", "business_listing_request", {
      requestId: Number(requestId),
      status,
      companyId,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json({ updated: true, status, companyId });
  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Listing request rollback failed:", rollbackError);
      }
    }
    return jsonError(error, "Unable to decide the listing request.");
  } finally {
    client?.release();
  }
}
