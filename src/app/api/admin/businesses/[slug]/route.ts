import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { requireAdminPermission, recordAdminAction } from "@/lib/admin/auth";
import { normalizeBusinessDomain, validBusinessEmail } from "@/lib/admin/business-domain";
import { jsonError } from "@/lib/admin/http";
import { existingTables } from "@/lib/admin/schema";
import { hasAdminPermission } from "@/lib/admin/permissions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface BusinessRow {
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
  business_email: string | null;
  gstin: string | null;
  description: string;
  created_at: Date | null;
  updated_at: Date | null;
  claimed_at: Date | null;
  verified_at: Date | null;
  verification_expires_at: Date | null;
  workspace_id: string | null;
  workspace_name: string | null;
  workspace_slug: string | null;
  account_status: string | null;
  owner_user_id: string | null;
  profile_name: string | null;
  profile_description: string | null;
  profile_category: string | null;
  public_email: string | null;
  public_phone: string | null;
  address: Record<string, unknown> | null;
  assigned_admin_user_id: string | null;
  priority: string | null;
  merged_into_slug: string | null;
}

async function loadCompany(identifier: string): Promise<BusinessRow | null> {
  const result = await getPool().query<BusinessRow>(
    `SELECT c.id, c.slug, c.name, c.domain, c.category, c.city, c.location,
            c.rating::text, c.review_count, c.claimed,
            (c.verified AND (c.verification_expires_at IS NULL OR c.verification_expires_at > now())) AS verified,
            c.listing_status, c.business_email, c.gstin, c.description, c.created_at,
            c.updated_at, c.claimed_at, c.verified_at, c.verification_expires_at,
            c.workspace_id::text, w.name AS workspace_name, w.slug AS workspace_slug,
            w.status AS account_status, w.owner_user_id,
            p.business_name AS profile_name, p.description AS profile_description,
            p.category AS profile_category, p.public_email, p.public_phone, p.address,
            assignment.assigned_admin_user_id, assignment.priority,
            merged.slug AS merged_into_slug
     FROM public.companies c
     LEFT JOIN public.business_workspaces w ON w.id = c.workspace_id
     LEFT JOIN public.business_profiles p ON p.workspace_id = c.workspace_id
     LEFT JOIN public.platform_admin_business_assignments assignment ON assignment.company_id = c.id
     LEFT JOIN public.companies merged ON merged.id = c.merged_into_company_id
     WHERE c.is_sample = false
       AND (c.slug = $1 OR c.id::text = $1 OR w.id::text = $1)
     ORDER BY CASE WHEN c.slug = $1 THEN 0 ELSE 1 END
     LIMIT 1`,
    [identifier],
  );
  return result.rows[0] ?? null;
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> },
): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "businesses.read");
    const { slug } = await context.params;
    const company = await loadCompany(slug);
    if (!company) return NextResponse.json({ error: "Business listing not found." }, { status: 404 });

    const tables = await existingTables([
      "workspace_memberships",       "business_locations_phase4", "business_products",
      "business_services", "business_reviews", "review_responses", "reviews",
      "business_claims", "business_claim_history", "business_verifications",
      "business_verification_history", "business_verification_evidence",
      "workspace_subscriptions", "billing_records_phase8", "review_disputes",
      "business_support_requests", "audit_logs", "platform_admin_business_notes",
      "platform_admin_business_assignments", "business_account_appeals",
      "business_account_appeal_history", "subscription_plans",
      "platform_admin_workspace_restrictions", "platform_evidence_objects",
    ]);
    const pool = getPool();
    const workspaceId = company.workspace_id;
    const canReadEvidence = hasAdminPermission(admin.role, "businesses.evidence.read");
    const evidence = canReadEvidence && tables.has("platform_evidence_objects")
      ? await pool.query(
          `SELECT evidence.id, evidence.evidence_kind, evidence.file_name,
                  evidence.media_type, evidence.byte_size, evidence.scan_status,
                  evidence.storage_status, evidence.reviewed_by, evidence.reviewed_at,
                  evidence.uploaded_at, evidence.retention_expires_at
           FROM public.platform_evidence_objects evidence
           WHERE (evidence.workspace_id = $1
              OR evidence.business_claim_id IN (
                SELECT claim.id FROM public.business_claims claim WHERE claim.company_id = $2
              ))
           ORDER BY evidence.uploaded_at DESC, evidence.id DESC LIMIT 100`,
          [workspaceId, company.id],
        )
      : { rows: [] };
    const restrictions = workspaceId &&
      tables.has("platform_admin_workspace_restrictions") &&
      hasAdminPermission(admin.role, "businesses.account.manage")
      ? await pool.query(
          `SELECT id, permission, reason, imposed_by, expires_at, created_at
           FROM public.platform_admin_workspace_restrictions
           WHERE workspace_id = $1 AND revoked_at IS NULL
             AND (expires_at IS NULL OR expires_at > now())
           ORDER BY created_at DESC`,
          [workspaceId],
        )
      : { rows: [] };
    const [members, locations, products, services, consumerReviews, businessReviews,
      verificationRows, claims, claimHistory, verificationHistory, disputes, support, notes, activity, appeals,
      subscription, billing] = await Promise.all([
      workspaceId && tables.has("workspace_memberships")
        ? pool.query(
            `SELECT user_id, role, status, created_at
             FROM public.workspace_memberships
             WHERE workspace_id = $1 ORDER BY role, created_at, id`,
            [workspaceId],
          )
        : Promise.resolve({ rows: [] }),
      workspaceId && tables.has("business_locations_phase4")
        ? pool.query(
            `SELECT id, name, address, status, created_at, updated_at
             FROM public.business_locations_phase4
             WHERE workspace_id = $1 ORDER BY status, name`,
            [workspaceId],
          )
        : Promise.resolve({ rows: [] }),
      workspaceId && tables.has("business_products")
        ? pool.query(
            `SELECT id, name, status, created_at, updated_at
             FROM public.business_products
             WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 100`,
            [workspaceId],
          )
        : Promise.resolve({ rows: [] }),
      workspaceId && tables.has("business_services")
        ? pool.query(
            `SELECT id, name, status, created_at, updated_at
             FROM public.business_services
             WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 100`,
            [workspaceId],
          )
        : Promise.resolve({ rows: [] }),
      tables.has("reviews")
        ? pool.query(
            `SELECT id, rating, title, verification_status, created_at
             FROM public.reviews WHERE company_slug = $1
             ORDER BY created_at DESC, id DESC LIMIT 50`,
            [company.slug],
          )
        : Promise.resolve({ rows: [] }),
      workspaceId && tables.has("business_reviews")
        ? pool.query(
            `SELECT br.id, br.rating, br.title, br.status, br.created_at,
                    rr.body AS official_response, rr.published_at AS response_published_at
             FROM public.business_reviews br
             LEFT JOIN LATERAL (
               SELECT body, published_at FROM public.review_responses response
               WHERE response.workspace_id = br.workspace_id
                 AND response.business_review_id = br.id AND response.status = 'published'
               ORDER BY response.published_at DESC NULLS LAST, response.id DESC LIMIT 1
             ) rr ON true
             WHERE br.workspace_id = $1
             ORDER BY br.created_at DESC, br.id DESC LIMIT 50`,
            [workspaceId],
          )
        : Promise.resolve({ rows: [] }),
      workspaceId && tables.has("business_verifications") &&
        hasAdminPermission(admin.role, "businesses.verification.manage")
        ? pool.query(
            `SELECT verification.id, verification.method, verification.status,
                    verification.rejection_reason, verification.decision_reason,
                    verification.information_requested, verification.assigned_admin_user_id,
                    verification.created_at, verification.updated_at,
                    verification.reviewed_at, verification.expires_at,
                    (SELECT count(*)::int FROM public.business_verification_evidence evidence
                     WHERE evidence.verification_id = verification.id) AS evidence_count
             FROM public.business_verifications verification
             WHERE verification.workspace_id = $1
             ORDER BY verification.created_at DESC, verification.id DESC LIMIT 100`,
            [workspaceId],
          )
        : Promise.resolve({ rows: [] }),
      tables.has("business_claims") &&
        hasAdminPermission(admin.role, "businesses.claims.manage")
        ? pool.query(
            `SELECT claim.id, claim.status, claim.claimant_name,
                    claim.business_relationship, claim.decision_reason,
                    claim.information_requested, claim.assigned_admin_user_id,
                    claim.created_at, claim.updated_at
             FROM public.business_claims claim
             WHERE claim.company_id = $1
             ORDER BY claim.created_at DESC, claim.id DESC LIMIT 100`,
            [company.id],
          )
        : Promise.resolve({ rows: [] }),
      tables.has("business_claim_history") &&
        hasAdminPermission(admin.role, "businesses.claims.manage")
        ? pool.query(
            `SELECT history.claim_id, history.event_type, history.from_status,
                    history.to_status, history.reason, history.actor_user_id, history.created_at
             FROM public.business_claim_history history
             JOIN public.business_claims claim ON claim.id = history.claim_id
             WHERE claim.company_id = $1
             ORDER BY history.created_at DESC LIMIT 100`,
            [company.id],
          )
        : Promise.resolve({ rows: [] }),
      tables.has("business_verification_history") &&
        hasAdminPermission(admin.role, "businesses.verification.manage")
        ? pool.query(
            `SELECT history.verification_id, history.event_type, history.from_status,
                    history.to_status, history.reason, history.actor_user_id, history.created_at
             FROM public.business_verification_history history
             JOIN public.business_verifications verification ON verification.id = history.verification_id
             WHERE verification.workspace_id = $1
             ORDER BY history.created_at DESC LIMIT 100`,
            [workspaceId],
          )
        : Promise.resolve({ rows: [] }),
      workspaceId && tables.has("review_disputes") &&
        hasAdminPermission(admin.role, "disputes.read")
        ? pool.query(
            `SELECT id, reason, status, created_at, updated_at
             FROM public.review_disputes
             WHERE workspace_id = $1
               AND status IN ('submitted', 'under_review', 'appeal_submitted')
             ORDER BY created_at DESC LIMIT 50`,
            [workspaceId],
          )
        : Promise.resolve({ rows: [] }),
      workspaceId && tables.has("business_support_requests") &&
        hasAdminPermission(admin.role, "support.read")
        ? pool.query(
            `SELECT id, topic, subject, created_at
             FROM public.business_support_requests WHERE workspace_id = $1
             ORDER BY created_at DESC LIMIT 50`,
            [workspaceId],
          )
        : Promise.resolve({ rows: [] }),
      hasAdminPermission(admin.role, "businesses.notes.read") && tables.has("platform_admin_business_notes")
        ? pool.query(
            `SELECT id, author_user_id, body, created_at
             FROM public.platform_admin_business_notes WHERE company_id = $1
             ORDER BY created_at DESC, id DESC LIMIT 100`,
            [company.id],
          )
        : Promise.resolve({ rows: [] }),
      (workspaceId && tables.has("audit_logs")) || tables.has("platform_admin_audit_logs")
        ? pool.query(
            `SELECT id::text, action, resource, actor_user_id, created_at
             FROM (
               SELECT id, action, resource, actor_user_id, created_at
               FROM public.platform_admin_audit_logs
               WHERE metadata->>'companyId' = $1 OR metadata->>'workspaceId' = $3
                  OR resource_id = $1
                  OR (resource = 'business' AND resource_id = $2)
               UNION ALL
               SELECT id, action, resource, actor_user_id, created_at
                       FROM public.audit_logs
                       WHERE workspace_id = $3
             ) events
             ORDER BY created_at DESC, id DESC LIMIT 100`,
            [String(company.id), company.slug, workspaceId],
          )
        : Promise.resolve({ rows: [] }),
      workspaceId && tables.has("business_account_appeals") &&
        hasAdminPermission(admin.role, "businesses.account.manage")
        ? pool.query(
            `SELECT id, requester_user_id, reason, status, assigned_admin_user_id,
                    decision_reason, created_at, updated_at, reviewed_at
             FROM public.business_account_appeals
             WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 50`,
            [workspaceId],
          )
        : Promise.resolve({ rows: [] }),
      workspaceId && tables.has("workspace_subscriptions") &&
        (hasAdminPermission(admin.role, "subscriptions.read") || hasAdminPermission(admin.role, "finance.read"))
        ? pool.query(
            `SELECT s.status, s.plan_code, s.billing_cycle, s.current_period_end,
                    p.name AS plan_name
             FROM public.workspace_subscriptions s
             LEFT JOIN public.subscription_plans p ON p.id = s.plan_id
             WHERE s.workspace_id = $1 LIMIT 1`,
            [workspaceId],
          )
        : Promise.resolve({ rows: [] }),
      workspaceId && tables.has("billing_records_phase8") &&
        hasAdminPermission(admin.role, "finance.read")
        ? pool.query(
            `SELECT id, kind, amount_minor, currency, status, provider_reference, created_at
             FROM public.billing_records_phase8 WHERE workspace_id = $1
             ORDER BY created_at DESC LIMIT 50`,
            [workspaceId],
          )
        : Promise.resolve({ rows: [] }),
    ]);
    const canReadGstin = hasAdminPermission(admin.role, "businesses.gstin.read");
    const publicBase = process.env.PUBLIC_APP_URL?.replace(/\/+$/, "");
    const businessBase = process.env.BUSINESS_APP_URL?.replace(/\/+$/, "");
    await recordAdminAction(admin, "business.details.read", "business", {
      companyId: company.id,
      gstinVisible: canReadGstin,
    });
    return NextResponse.json(
      {
        business: {
          id: String(company.id),
          slug: company.slug,
          name: company.name,
          website: company.domain,
          category: company.category,
          city: company.city,
          location: company.location,
          rating: Number(company.rating),
          reviewCount: company.review_count,
          claimed: company.claimed,
          verified: company.verified,
          listingStatus: company.listing_status,
          accountStatus: company.account_status ?? "unclaimed",
          businessEmail: hasAdminPermission(admin.role, "businesses.contacts.read") ? company.business_email : null,
          gstin: canReadGstin ? company.gstin : null,
          description: company.description,
          createdAt: company.created_at?.toISOString() ?? null,
          updatedAt: company.updated_at?.toISOString() ?? null,
          claimedAt: company.claimed_at?.toISOString() ?? null,
          verifiedAt: company.verified_at?.toISOString() ?? null,
          verificationExpiresAt: company.verification_expires_at?.toISOString() ?? null,
          workspaceId,
          workspaceName: company.workspace_name,
          workspaceSlug: company.workspace_slug,
          ownerUserId: company.owner_user_id,
          publicProfile: {
            businessName: company.profile_name,
            description: company.profile_description,
            category: company.profile_category,
            publicEmail: company.public_email,
            publicPhone: company.public_phone,
            address: company.address,
          },
          assignedAdminUserId: company.assigned_admin_user_id,
          priority: company.priority ?? "normal",
          mergedIntoSlug: company.merged_into_slug,
          publicProfileUrl: publicBase ? `${publicBase}/company/${encodeURIComponent(company.slug)}` : null,
          businessDashboardUrl: businessBase ? `${businessBase}/screens/business_profile_overview.html` : null,
        },
        team: members.rows,
        locations: locations.rows,
        products: products.rows,
        services: services.rows,
        reviews: [...consumerReviews.rows, ...businessReviews.rows].sort((a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
        ),
        verificationRequests: verificationRows.rows,
        claims: claims.rows,
        claimHistory: claimHistory.rows,
        verificationHistory: verificationHistory.rows,
        disputes: disputes.rows,
        supportRequests: support.rows,
        notes: notes.rows,
        activity: activity.rows,
        appeals: appeals.rows,
        restrictions: restrictions.rows,
        evidence: evidence.rows,
        subscription: subscription.rows[0] ?? null,
        billing: billing.rows,
        evidenceStorageAvailable: process.env.VERITY_EVIDENCE_STORAGE_READY === "true",
        privateEvidenceNote: "Private evidence storage is not configured; document contents and object keys are not exposed.",
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return jsonError(error, "Unable to load business details.");
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> },
): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "businesses.listings.manage");
    const { slug } = await context.params;
    const identifier = slug;
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return NextResponse.json({ error: "Business changes are required." }, { status: 400 });
    }
    const data = body as Record<string, unknown>;
    const name = typeof data.name === "string" ? data.name.trim() : "";
    const website = typeof data.website === "string" ? data.website.trim() : "";
    const domain = website ? normalizeBusinessDomain(website) : "";
    const category = typeof data.category === "string" ? data.category.trim() : "";
    const city = typeof data.city === "string" ? data.city.trim() : "";
    const location = typeof data.location === "string" ? data.location.trim() : "";
    const businessEmail = typeof data.businessEmail === "string" ? data.businessEmail.trim().toLowerCase() : "";
    const description = typeof data.description === "string" ? data.description.trim() : "";
    const reason = typeof data.reason === "string" ? data.reason.trim() : "";
    if (name.length < 2 || name.length > 160 || (website && !domain) || category.length < 2 || category.length > 160
        || city.length > 120 || location.length > 200
        || (businessEmail && !validBusinessEmail(businessEmail))
        || description.length > 5000 || reason.length < 5) {
      return NextResponse.json({ error: "Provide valid business details and a correction reason." }, { status: 400 });
    }
    client = await getPool().connect();
    await client.query("BEGIN");
    const existing = await client.query<BusinessRow>(
      `SELECT c.id, c.slug, c.workspace_id::text, w.name AS workspace_name
       FROM public.companies c
       LEFT JOIN public.business_workspaces w ON w.id = c.workspace_id
       WHERE c.is_sample = false AND (c.slug = $1 OR c.id::text = $1 OR w.id::text = $1)
       LIMIT 1 FOR UPDATE OF c`,
      [identifier],
    );
    if (!existing.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Business listing not found." }, { status: 404 });
    }
    const company = existing.rows[0];
    const categoryExists = await client.query(
      `SELECT 1 FROM public.platform_admin_business_categories
       WHERE lower(name) = lower($1) AND status = 'active'`,
      [category],
    );
    if (!categoryExists.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Choose an active business category." }, { status: 400 });
    }
    await client.query(
      `UPDATE public.companies
       SET name = $1, domain = $2, category = $3, city = $4, location = $5,
           business_email = NULLIF($6, ''), description = $7, updated_at = now()
       WHERE id = $8`,
      [name, domain, category, city, location, businessEmail, description, company.id],
    );
    if (company.workspace_id) {
      await client.query(
        `UPDATE public.business_workspaces SET name = $1, updated_at = now() WHERE id = $2`,
        [name, company.workspace_id],
      );
      await client.query(
        `INSERT INTO public.business_profiles
           (workspace_id, business_name, description, category, website, address, updated_at)
         VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, now())
         ON CONFLICT (workspace_id) DO UPDATE SET
           business_name = EXCLUDED.business_name, description = EXCLUDED.description,
           category = EXCLUDED.category, website = EXCLUDED.website,
           updated_at = now()`,
        [company.workspace_id, name, description, category, website],
      );
    }
    await recordAdminAction(
      admin,
      "business.profile.corrected",
      "business",
      {
        companyId: company.id,
        reason,
        changedFields: ["name", "website", "category", "city", "location", "businessEmail", "description"].join(","),
      },
      client,
    );
    await client.query("COMMIT");
    return NextResponse.json({ updated: true, slug: company.slug });
  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Business profile rollback failed:", rollbackError);
      }
    }
    return jsonError(error, "Unable to correct business information.");
  } finally {
    client?.release();
  }
}
