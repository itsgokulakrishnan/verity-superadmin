import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { recordAdminAction, requireAdminPermission } from "@/lib/admin/auth";
import { jsonError } from "@/lib/admin/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ListingType = "product" | "service";
type CategoryType = ListingType | "business";

function listingType(value: string | null): ListingType | null {
  return value === "product" || value === "service" ? value : null;
}

function categoryType(value: unknown): CategoryType | null {
  return value === "product" || value === "service" || value === "business" ? value : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const result = value.trim();
  return result.length <= max ? result : null;
}

function positiveId(value: unknown): string | null {
  const result = typeof value === "string" || typeof value === "number" ? String(value) : "";
  return /^\d{1,18}$/.test(result) && BigInt(result) > 0n ? result : null;
}

function slug(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 170);
}

function csvCell(value: unknown): string {
  let cell = value === null || value === undefined ? "" : String(value);
  if (/^[\s]*[=+\-@]/.test(cell)) cell = `'${cell}`;
  return /[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
}

async function bodyJson(request: NextRequest): Promise<Record<string, unknown> | null> {
  try {
    return record(await request.json());
  } catch {
    return null;
  }
}

async function audit(
  client: PoolClient,
  admin: Awaited<ReturnType<typeof requireAdminPermission>>,
  action: string,
  resourceType: string,
  resourceId: string,
  reason: string,
  changes: Record<string, unknown>,
): Promise<void> {
  await client.query(
    `INSERT INTO public.platform_admin_catalog_audit_events
       (actor_user_id, action, resource_type, resource_id, reason, changes)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [admin.id, action, resourceType, resourceId, reason, JSON.stringify(changes)],
  );
  await recordAdminAction(admin, action, resourceType, { resourceId, reason }, client);
}

async function inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

const listingTable = (type: ListingType) => type === "product" ? "business_products" : "business_services";
const reviewColumn = (type: ListingType) => type === "product" ? "product_id" : "service_id";

async function getDirectory(request: NextRequest): Promise<NextResponse> {
  const params = request.nextUrl.searchParams;
  const type = listingType(params.get("type"));
  if (!type) return NextResponse.json({ error: "Select product or service listings." }, { status: 400 });
  const exporting = params.get("export") === "csv";
  await requireAdminPermission(request, exporting ? "products.export" : "products.read");
  const page = Math.max(1, Math.min(10000, Number(params.get("page")) || 1));
  const pageSize = exporting ? 10000 : Math.max(1, Math.min(100, Number(params.get("pageSize")) || 25));
  const offset = (page - 1) * pageSize;
  const query = (params.get("q") || "").trim().slice(0, 120);
  const status = params.get("status") || "";
  const city = (params.get("city") || "").trim().slice(0, 100);
  const rawCategoryId = params.get("categoryId");
  const rawBrandId = type === "product" ? params.get("brandId") : null;
  const categoryId = positiveId(rawCategoryId);
  const brandId = positiveId(rawBrandId);
  if (status && !["approved", "restricted", "archived"].includes(status)) {
    return NextResponse.json({ error: "Invalid administrative listing status." }, { status: 400 });
  }
  if ((rawCategoryId && !categoryId) || (rawBrandId && !brandId)) {
    return NextResponse.json({ error: "Invalid category or brand filter." }, { status: 400 });
  }

  const table = listingTable(type);
  const textSearch = type === "product"
    ? `(item.name ILIKE $1 OR COALESCE(item.brand,'') ILIKE $1 OR COALESCE(item.model,'') ILIKE $1 OR COALESCE(item.sku,'') ILIKE $1 OR COALESCE(item.category,'') ILIKE $1 OR COALESCE(company.name, workspace.name) ILIKE $1)`
    : `(item.name ILIKE $1 OR COALESCE(item.category,'') ILIKE $1 OR COALESCE(company.name, workspace.name) ILIKE $1)`;
  const values: (string | number)[] = [`%${query}%`];
  const clauses = [textSearch];
  if (status) {
    values.push(status);
    clauses.push(`item.admin_listing_status = $${values.length}`);
  }
  if (categoryId) {
    values.push(categoryId);
    clauses.push(`item.admin_category_id = $${values.length}`);
  }
  if (brandId) {
    values.push(brandId);
    clauses.push(`item.brand_id = $${values.length}`);
  }
  if (city) {
    values.push(`%${city}%`);
    clauses.push(`(company.city ILIKE $${values.length} OR company.location ILIKE $${values.length})`);
  }
  values.push(pageSize, offset);
  const result = await getPool().query(
    `SELECT item.id, item.workspace_id, item.name, item.description, item.status AS business_status,
            item.admin_listing_status, item.admin_listing_reason, item.created_at, item.updated_at,
            item.category, category.name AS admin_category_name,
            ${type === "product" ? "item.brand, brand.name AS canonical_brand, item.model, item.sku, item.indicative_price, item.currency, item.availability, item.public_slug" : "item.indicative_price, item.currency, item.public_slug"},
            COALESCE(company.name, workspace.name) AS business_name,
            company.slug AS business_slug, company.listing_status AS business_listing_status,
            company.city, company.location,
            COALESCE(reviews.review_count, 0)::int AS review_count,
            reviews.average_rating,
            COALESCE(locations.location_count, 0)::int AS location_count
            ${type === "product" ? ", COALESCE(variants.variant_count, 0)::int AS variant_count" : ""}
            , count(*) OVER()::int AS total_count
     FROM public.${table} item
     JOIN public.business_workspaces workspace ON workspace.id = item.workspace_id
     LEFT JOIN LATERAL (
       SELECT c.name, c.slug, c.listing_status, c.city, c.location
       FROM public.companies c WHERE c.workspace_id = workspace.id
       ORDER BY c.id LIMIT 1
     ) company ON true
     LEFT JOIN public.platform_admin_catalog_categories category
       ON category.id = item.admin_category_id
     ${type === "product" ? "LEFT JOIN public.platform_admin_catalog_brands brand ON brand.id = item.brand_id" : ""}
     LEFT JOIN LATERAL (
       SELECT count(*)::int AS review_count,
              round(avg(r.rating)::numeric, 2) AS average_rating
       FROM public.business_reviews r
       WHERE r.workspace_id = item.workspace_id
         AND r.${reviewColumn(type)} = item.id
         AND r.status = 'published'
         AND COALESCE(r.moderation_status, 'published') = 'published'
     ) reviews ON true
     LEFT JOIN LATERAL (
       SELECT count(*)::int AS location_count
       FROM public.${type === "product" ? "product_locations" : "service_locations"} listing_location
       WHERE listing_location.workspace_id = item.workspace_id
         AND listing_location.${type === "product" ? "product_id" : "service_id"} = item.id
     ) locations ON true
     ${type === "product" ? `LEFT JOIN LATERAL (
       SELECT count(*)::int AS variant_count FROM public.product_variants variant
       WHERE variant.product_id = item.id
     ) variants ON true` : ""}
     WHERE ${clauses.join(" AND ")}
     ORDER BY item.created_at DESC, item.id DESC
     LIMIT $${values.length - 1} OFFSET $${values.length}`,
    values,
  );
  const total = result.rows.length ? Number(result.rows[0].total_count) : 0;
  const listings = result.rows.map(({ total_count, ...row }) => {
    void total_count;
    return row;
  });
  if (exporting) {
    const columns = ["id", "business_name", "name", "brand", "model", "sku", "category", "admin_listing_status", "business_status", "average_rating", "review_count", "created_at"];
    const csv = [columns.join(","), ...listings.map((row) => columns.map((column) => csvCell((row as Record<string, unknown>)[column])).join(","))].join("\r\n");
    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="verity-${type}-catalog.csv"`,
        "Cache-Control": "no-store",
      },
    });
  }
  return NextResponse.json({
    listings,
    pagination: { page, pageSize, total, pageCount: Math.max(1, Math.ceil(total / pageSize)) },
  }, { headers: { "Cache-Control": "no-store" } });
}

async function getDetails(request: NextRequest, type: ListingType, id: string): Promise<NextResponse> {
  await requireAdminPermission(request, "products.read");
  const table = listingTable(type);
  const result = await getPool().query(
    `SELECT item.*, category.name AS admin_category_name,
            ${type === "product" ? "brand.name AS canonical_brand," : ""}
            workspace.name AS workspace_name, company.name AS business_name, company.slug AS business_slug,
            company.listing_status AS business_listing_status, company.city, company.location,
            COALESCE(reviews.review_count, 0)::int AS review_count, reviews.average_rating
     FROM public.${table} item
     JOIN public.business_workspaces workspace ON workspace.id = item.workspace_id
     LEFT JOIN LATERAL (
       SELECT c.name, c.slug, c.listing_status, c.city, c.location FROM public.companies c
       WHERE c.workspace_id = workspace.id ORDER BY c.id LIMIT 1
     ) company ON true
     LEFT JOIN public.platform_admin_catalog_categories category ON category.id = item.admin_category_id
     ${type === "product" ? "LEFT JOIN public.platform_admin_catalog_brands brand ON brand.id = item.brand_id" : ""}
     LEFT JOIN LATERAL (
       SELECT count(*)::int AS review_count, round(avg(r.rating)::numeric, 2) AS average_rating
       FROM public.business_reviews r
       WHERE r.workspace_id = item.workspace_id AND r.${reviewColumn(type)} = item.id
         AND r.status = 'published' AND COALESCE(r.moderation_status, 'published') = 'published'
     ) reviews ON true
     WHERE item.id = $1`,
    [id],
  );
  if (!result.rowCount) return NextResponse.json({ error: "Catalogue listing not found." }, { status: 404 });
  const [reviews, locations, variants, events, reports, merges, possibleDuplicates] = await Promise.all([
    getPool().query(
      `SELECT review.id, review.rating, review.title, review.body, review.is_verified, review.created_at,
              COALESCE((
                SELECT jsonb_agg(jsonb_build_object('url', media.public_url, 'type', media.media_type)
                                 ORDER BY media.created_at)
                FROM public.review_media media
                WHERE media.workspace_id = review.workspace_id AND media.review_id = review.id
                  AND media.visibility = 'public' AND media.public_url LIKE 'https://%'
                  AND media.moderation_status = 'published'
              ), '[]'::jsonb) AS media
       FROM public.business_reviews review
       WHERE review.workspace_id = $1 AND review.${reviewColumn(type)} = $2
         AND review.status = 'published' AND COALESCE(review.moderation_status, 'published') = 'published'
       ORDER BY review.created_at DESC LIMIT 50`,
      [result.rows[0].workspace_id, id],
    ),
    getPool().query(
      `SELECT location.id, location.name
       FROM public.${type === "product" ? "product_locations" : "service_locations"} association
       JOIN public.business_locations_phase4 location
         ON location.workspace_id = association.workspace_id
        AND location.id = association.location_id
       WHERE association.workspace_id = $1
         AND association.${type === "product" ? "product_id" : "service_id"} = $2
       ORDER BY location.name`,
      [result.rows[0].workspace_id, id],
    ),
    type === "product"
      ? getPool().query("SELECT id, name, sku, metadata FROM public.product_variants WHERE product_id = $1 ORDER BY id", [id])
      : Promise.resolve({ rows: [] }),
    getPool().query(
      `SELECT action, reason, changes, actor_user_id, created_at
       FROM public.platform_admin_catalog_audit_events
       WHERE resource_type = $1 AND resource_id = $2
       ORDER BY created_at DESC LIMIT 100`,
      [type, id],
    ),
    getPool().query(
      `SELECT id, report_type, description, status, priority, created_at
       FROM public.platform_admin_catalog_reports
       WHERE listing_type = $1 AND workspace_id = $2 AND listing_id = $3
       ORDER BY created_at DESC LIMIT 100`,
      [type, result.rows[0].workspace_id, id],
    ),
    getPool().query(
      `SELECT id, listing_type, source_workspace_id, source_listing_id,
              canonical_workspace_id, canonical_listing_id, status, reason, created_at
       FROM public.platform_admin_catalog_listing_merges
       WHERE listing_type = $1
         AND ((source_workspace_id = $2 AND source_listing_id = $3)
           OR (canonical_workspace_id = $2 AND canonical_listing_id = $3))
       ORDER BY created_at DESC LIMIT 100`,
      [type, result.rows[0].workspace_id, id],
    ),
    getPool().query(
      `SELECT item.id, item.workspace_id, item.name,
              ${type === "product" ? "item.brand, item.model," : "NULL::text AS brand, NULL::text AS model,"}
              item.category,
              COALESCE(company.name, workspace.name) AS business_name
       FROM public.${table} item
       JOIN public.business_workspaces workspace ON workspace.id = item.workspace_id
       LEFT JOIN LATERAL (
         SELECT name FROM public.companies
         WHERE workspace_id = workspace.id ORDER BY id LIMIT 1
       ) company ON true
       WHERE item.id <> $1 AND item.status = 'active'
         AND item.admin_listing_status = 'approved'
         AND (
           lower(btrim(item.name)) = lower(btrim($2))
           ${type === "product"
             ? "OR (lower(btrim(COALESCE(item.brand,''))) = lower(btrim(COALESCE($3,''))) AND lower(btrim(COALESCE(item.model,''))) = lower(btrim(COALESCE($4,''))) AND COALESCE(item.model,'') <> '')"
             : "OR (lower(btrim(COALESCE(item.category,''))) = lower(btrim(COALESCE($3,''))) AND lower(btrim(COALESCE(item.description,''))) = lower(btrim(COALESCE($4,''))) AND COALESCE(item.description,'') <> '')"}
         )
         AND NOT EXISTS (
           SELECT 1 FROM public.platform_admin_catalog_listing_merges merge
           WHERE merge.status = 'active' AND merge.listing_type = $5
             AND merge.source_workspace_id = item.workspace_id AND merge.source_listing_id = item.id
         )
       ORDER BY item.created_at DESC LIMIT 10`,
      [
        id, result.rows[0].name, result.rows[0].brand || result.rows[0].category,
        result.rows[0].model || result.rows[0].description, type,
      ],
    ),
  ]);
  return NextResponse.json({
    listing: result.rows[0],
    reviews: reviews.rows,
    locations: locations.rows,
    variants: variants.rows,
    reports: reports.rows,
    merges: merges.rows,
    possibleDuplicates: possibleDuplicates.rows,
    activity: events.rows,
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const params = request.nextUrl.searchParams;
    const view = params.get("view") || "list";
    if (view === "details") {
      const type = listingType(params.get("type"));
      const id = positiveId(params.get("id"));
      if (!type || !id) return NextResponse.json({ error: "A valid listing type and ID are required." }, { status: 400 });
      return await getDetails(request, type, id);
    }
    if (view === "categories") {
      await requireAdminPermission(request, "categories.read");
      const result = await getPool().query(
        `SELECT category.*,
          (SELECT count(*)::int FROM public.platform_admin_catalog_categories child
           WHERE child.parent_id = category.id AND child.status = 'active') AS child_count,
          (SELECT count(*)::int FROM public.business_products product
           WHERE category.category_type = 'product' AND product.admin_category_id = category.id) AS product_count,
          (SELECT count(*)::int FROM public.business_services service
           WHERE category.category_type = 'service' AND service.admin_category_id = category.id) AS service_count,
          (SELECT count(*)::int FROM public.companies company
           WHERE category.category_type = 'business' AND lower(company.category) = lower(category.name)) AS business_count,
          version.attributes AS experience_attributes
         FROM public.platform_admin_catalog_categories category
         LEFT JOIN LATERAL (
           SELECT attributes FROM public.platform_admin_catalog_category_attribute_versions
           WHERE category_id = category.id ORDER BY version DESC LIMIT 1
         ) version ON true
         ORDER BY category.category_type, category.parent_id NULLS FIRST, category.sort_order, category.name`,
      );
      return NextResponse.json({ categories: result.rows }, { headers: { "Cache-Control": "no-store" } });
    }
    if (view === "brands") {
      await requireAdminPermission(request, "products.read");
      const result = await getPool().query(
        `SELECT brand.*,
                count(product.id)::int AS product_count,
                (SELECT count(*)::int
                 FROM public.platform_admin_catalog_brands candidate
                 WHERE candidate.id <> brand.id AND candidate.status = 'active'
                   AND candidate.merged_into_id IS NULL
                   AND regexp_replace(lower(brand.name), '[^a-z0-9]', '', 'g') <> ''
                   AND regexp_replace(lower(candidate.name), '[^a-z0-9]', '', 'g') =
                       regexp_replace(lower(brand.name), '[^a-z0-9]', '', 'g')) AS possible_duplicate_count
         FROM public.platform_admin_catalog_brands brand
         LEFT JOIN public.business_products product ON product.brand_id = brand.id
         GROUP BY brand.id ORDER BY brand.status, brand.name`,
      );
      return NextResponse.json({ brands: result.rows }, { headers: { "Cache-Control": "no-store" } });
    }
    if (view === "reports") {
      await requireAdminPermission(request, "catalog.reports.read");
      const status = params.get("status") || "";
      const values: string[] = [];
      const filter = status ? (values.push(status), "WHERE report.status = $1") : "";
      const result = await getPool().query(
        `SELECT report.*, listing.name AS listing_name,
                COALESCE(company.name, workspace.name) AS business_name
         FROM public.platform_admin_catalog_reports report
         JOIN public.business_workspaces workspace ON workspace.id = report.workspace_id
         LEFT JOIN public.business_products product
           ON report.listing_type = 'product' AND product.workspace_id = report.workspace_id AND product.id = report.listing_id
         LEFT JOIN public.business_services service
           ON report.listing_type = 'service' AND service.workspace_id = report.workspace_id AND service.id = report.listing_id
         LEFT JOIN LATERAL (
           SELECT name, slug FROM public.companies company_row
           WHERE company_row.workspace_id = workspace.id ORDER BY id LIMIT 1
         ) company ON true
         CROSS JOIN LATERAL (SELECT COALESCE(product.name, service.name, '[Listing unavailable]') AS name) listing
         ${filter}
         ORDER BY CASE report.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 ELSE 2 END,
                  report.created_at DESC LIMIT 500`,
        values,
      );
      return NextResponse.json({ reports: result.rows }, { headers: { "Cache-Control": "no-store" } });
    }
    if (view === "list") return await getDirectory(request);
    return NextResponse.json({ error: "Unknown catalogue view." }, { status: 400 });
  } catch (error) {
    return jsonError(error, "Unable to load catalogue records.");
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const data = await bodyJson(request);
    if (!data || typeof data.action !== "string") {
      return NextResponse.json({ error: "A valid catalogue action is required." }, { status: 400 });
    }

    if (data.action === "category") {
      const admin = await requireAdminPermission(request, "categories.manage");
      const type = categoryType(data.type);
      const name = text(data.name, 160);
      const description = text(data.description ?? "", 2000);
      const icon = text(data.icon ?? "", 80);
      const seoTitle = text(data.seoTitle ?? "", 180);
      const seoDescription = text(data.seoDescription ?? "", 320);
      const parentId = data.parentId === null || data.parentId === "" ? null : positiveId(data.parentId);
      const sortOrder = data.sortOrder === undefined ? 0 : Number(data.sortOrder);
      const visible = data.visible === undefined ? true : data.visible;
      const attributes = data.attributes === undefined ? [] : data.attributes;
      if (!type || !name || name.length < 2 || description === null || icon === null ||
          seoTitle === null || seoDescription === null || (data.parentId && !parentId) ||
          !Number.isInteger(sortOrder) || Math.abs(sortOrder) > 100000 || typeof visible !== "boolean" ||
          !Array.isArray(attributes) || attributes.length > 12 ||
          attributes.some((value) => typeof value !== "string" || !value.trim() || value.length > 80)) {
        return NextResponse.json({ error: "Category details or experience attributes are invalid." }, { status: 400 });
      }
      const categorySlug = slug(text(data.slug, 180) || name);
      if (categorySlug.length < 2) return NextResponse.json({ error: "A valid category slug is required." }, { status: 400 });
      const result = await inTransaction(async (client) => {
        if (parentId) {
          const parent = await client.query(
            "SELECT id FROM public.platform_admin_catalog_categories WHERE id = $1 AND category_type = $2 AND status = 'active'",
            [parentId, type],
          );
          if (!parent.rowCount) throw Object.assign(new Error("Choose an active parent in the same category type."), { status: 400 });
        }
        const inserted = await client.query(
          `INSERT INTO public.platform_admin_catalog_categories
             (category_type, name, slug, description, icon, seo_title, seo_description,
              parent_id, sort_order, visible, created_by, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)
           RETURNING *`,
          [type, name, categorySlug, description, icon, seoTitle, seoDescription, parentId, sortOrder, visible, admin.id],
        );
        const category = inserted.rows[0];
        if (attributes.length) {
          await client.query(
            `INSERT INTO public.platform_admin_catalog_category_attribute_versions
               (category_id, version, attributes, created_by)
             VALUES ($1, 1, $2::jsonb, $3)`,
            [category.id, JSON.stringify(attributes.map((attribute: string) => attribute.trim())), admin.id],
          );
          await client.query(
            "UPDATE public.platform_admin_catalog_categories SET attribute_version = 1 WHERE id = $1",
            [category.id],
          );
        }
        await audit(client, admin, "catalog.category.created", "category", String(category.id), "", { name, type, slug: categorySlug });
        return category;
      });
      return NextResponse.json({ category: result }, { status: 201 });
    }

    if (data.action === "brand") {
      const admin = await requireAdminPermission(request, "products.brands.manage");
      const name = text(data.name, 160);
      const description = text(data.description ?? "", 2000);
      if (!name || name.length < 2 || description === null) {
        return NextResponse.json({ error: "Provide a brand name and valid description." }, { status: 400 });
      }
      const brandSlug = slug(text(data.slug, 180) || name);
      if (brandSlug.length < 2) return NextResponse.json({ error: "A valid brand slug is required." }, { status: 400 });
      const result = await inTransaction(async (client) => {
        const inserted = await client.query(
          `INSERT INTO public.platform_admin_catalog_brands (name, slug, description, created_by, updated_by)
           VALUES ($1,$2,$3,$4,$4) RETURNING *`,
          [name, brandSlug, description, admin.id],
        );
        await audit(client, admin, "catalog.brand.created", "brand", String(inserted.rows[0].id), "", { name });
        return inserted.rows[0];
      });
      return NextResponse.json({ brand: result }, { status: 201 });
    }

    if (data.action === "merge-listings") {
      const admin = await requireAdminPermission(request, "products.merge");
      const type = listingType(typeof data.type === "string" ? data.type : null);
      const sourceWorkspaceId = positiveId(data.sourceWorkspaceId);
      const sourceId = positiveId(data.sourceId);
      const canonicalWorkspaceId = positiveId(data.canonicalWorkspaceId);
      const canonicalId = positiveId(data.canonicalId);
      const reason = text(data.reason, 2000);
      if (!type || !sourceWorkspaceId || !sourceId || !canonicalWorkspaceId || !canonicalId ||
          sourceId === canonicalId && sourceWorkspaceId === canonicalWorkspaceId ||
          !reason || reason.length < 5) {
        return NextResponse.json({ error: "Select distinct listings and provide a reason of at least five characters." }, { status: 400 });
      }
      const result = await inTransaction(async (client) => {
        const table = listingTable(type);
        const listings = await client.query(
          `SELECT workspace_id, id FROM public.${table}
           WHERE (workspace_id = $1 AND id = $2) OR (workspace_id = $3 AND id = $4)
           FOR UPDATE`,
          [sourceWorkspaceId, sourceId, canonicalWorkspaceId, canonicalId],
        );
        if (listings.rowCount !== 2) throw Object.assign(new Error("Both listings must exist before merging."), { status: 404 });
        const conflicts = await client.query(
          `SELECT 1 FROM public.platform_admin_catalog_listing_merges
           WHERE listing_type = $1 AND status = 'active'
             AND ((source_workspace_id = $2 AND source_listing_id = $3)
               OR (source_workspace_id = $4 AND source_listing_id = $5)
               OR (canonical_workspace_id = $2 AND canonical_listing_id = $3))`,
          [type, sourceWorkspaceId, sourceId, canonicalWorkspaceId, canonicalId],
        );
        if (conflicts.rowCount) throw Object.assign(new Error("A listing is already merged or would create a merge chain."), { status: 409 });
        const inserted = await client.query(
          `INSERT INTO public.platform_admin_catalog_listing_merges
             (listing_type, source_workspace_id, source_listing_id, canonical_workspace_id, canonical_listing_id, reason, actor_user_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [type, sourceWorkspaceId, sourceId, canonicalWorkspaceId, canonicalId, reason, admin.id],
        );
        await audit(client, admin, "catalog.listing.merged", "catalog_merge", String(inserted.rows[0].id), reason, {
          type, sourceWorkspaceId, sourceId, canonicalWorkspaceId, canonicalId,
        });
        return inserted.rows[0];
      });
      return NextResponse.json({ merge: result }, { status: 201 });
    }

    if (data.action === "merge-category") {
      const admin = await requireAdminPermission(request, "categories.manage");
      const sourceId = positiveId(data.sourceId);
      const targetId = positiveId(data.targetId);
      const reason = text(data.reason, 2000);
      if (!sourceId || !targetId || sourceId === targetId || !reason || reason.length < 5) {
        return NextResponse.json({ error: "Select distinct categories and provide a merge reason." }, { status: 400 });
      }
      const merged = await inTransaction(async (client) => {
        const categories = await client.query(
          `SELECT id, category_type, name, status, merged_into_id FROM public.platform_admin_catalog_categories
           WHERE id = ANY($1::bigint[]) FOR UPDATE`,
          [[sourceId, targetId]],
        );
        if (categories.rowCount !== 2 || categories.rows[0].category_type !== categories.rows[1].category_type) {
          throw Object.assign(new Error("Both categories must exist and have the same type."), { status: 400 });
        }
        const source = categories.rows.find((category) => String(category.id) === sourceId);
        const target = categories.rows.find((category) => String(category.id) === targetId);
        if (!source || !target || source.status !== "active" || target.status !== "active" ||
            source.merged_into_id || target.merged_into_id) {
          throw Object.assign(new Error("Both categories must be active before merging."), { status: 409 });
        }
        const descendant = await client.query(
          `WITH RECURSIVE descendants(id) AS (
             SELECT id FROM public.platform_admin_catalog_categories WHERE parent_id = $1
             UNION ALL
             SELECT child.id FROM public.platform_admin_catalog_categories child
             JOIN descendants parent ON child.parent_id = parent.id
           )
           SELECT 1 FROM descendants WHERE id = $2 LIMIT 1`,
          [sourceId, targetId],
        );
        if (descendant.rowCount) throw Object.assign(new Error("A category cannot be merged into one of its descendants."), { status: 409 });
        if (source.category_type === "product") {
          await client.query(
            "UPDATE public.business_products SET admin_category_id = $1, category = $2, updated_at = now() WHERE admin_category_id = $3",
            [targetId, target.name, sourceId],
          );
        } else if (source.category_type === "service") {
          await client.query(
            "UPDATE public.business_services SET admin_category_id = $1, category = $2, updated_at = now() WHERE admin_category_id = $3",
            [targetId, target.name, sourceId],
          );
        } else {
          await client.query(
            "UPDATE public.companies SET category = $1, updated_at = now() WHERE lower(category) = lower($2)",
            [target.name, source.name],
          );
        }
        await client.query(
          "UPDATE public.platform_admin_catalog_categories SET parent_id = $1, updated_at = now(), updated_by = $2 WHERE parent_id = $3",
          [targetId, admin.id, sourceId],
        );
        await client.query(
          `INSERT INTO public.platform_admin_catalog_category_redirects
             (category_type, old_slug, target_category_id, created_by)
           VALUES ($1, (SELECT slug FROM public.platform_admin_catalog_categories WHERE id = $2), $3, $4)
           ON CONFLICT (category_type, old_slug) DO UPDATE
           SET target_category_id = EXCLUDED.target_category_id, created_by = EXCLUDED.created_by`,
          [source.category_type, sourceId, targetId, admin.id],
        );
        await client.query(
          `UPDATE public.platform_admin_catalog_categories
           SET status = 'archived', merged_into_id = $1, updated_at = now(), updated_by = $2
           WHERE id = $3`,
          [targetId, admin.id, sourceId],
        );
        await audit(client, admin, "catalog.category.merged", "category", sourceId, reason, {
          targetId, type: source.category_type,
        });
        return { sourceId, targetId, type: source.category_type };
      });
      return NextResponse.json({ merge: merged });
    }

    if (data.action === "merge-brand") {
      const admin = await requireAdminPermission(request, "products.brands.manage");
      const sourceId = positiveId(data.sourceId);
      const targetId = positiveId(data.targetId);
      const reason = text(data.reason, 2000);
      if (!sourceId || !targetId || sourceId === targetId || !reason || reason.length < 5) {
        return NextResponse.json({ error: "Select distinct brands and provide a merge reason." }, { status: 400 });
      }
      const merged = await inTransaction(async (client) => {
        const brands = await client.query(
          `SELECT id, name, status, merged_into_id FROM public.platform_admin_catalog_brands
           WHERE id = ANY($1::bigint[]) FOR UPDATE`,
          [[sourceId, targetId]],
        );
        const source = brands.rows.find((brand) => String(brand.id) === sourceId);
        const target = brands.rows.find((brand) => String(brand.id) === targetId);
        if (!source || !target || source.status !== "active" || target.status !== "active" ||
            source.merged_into_id || target.merged_into_id) {
          throw Object.assign(new Error("Choose two active brands; the target cannot already be merged."), { status: 409 });
        }
        await client.query(
          "UPDATE public.business_products SET brand_id = $1, brand = $2, updated_at = now() WHERE brand_id = $3",
          [targetId, target.name, sourceId],
        );
        await client.query(
          `UPDATE public.platform_admin_catalog_brands
           SET status = 'archived', merged_into_id = $1, updated_by = $2, updated_at = now()
           WHERE id = $3`,
          [targetId, admin.id, sourceId],
        );
        await audit(client, admin, "catalog.brand.merged", "brand", sourceId, reason, { targetId });
        return { sourceId, targetId };
      });
      return NextResponse.json({ merge: merged });
    }

    return NextResponse.json({ error: "Unsupported catalogue action." }, { status: 400 });
  } catch (error) {
    return jsonError(error, "Unable to save the catalogue change.");
  }
}

export async function PATCH(request: NextRequest): Promise<NextResponse> {
  try {
    const data = await bodyJson(request);
    if (!data || typeof data.action !== "string") {
      return NextResponse.json({ error: "A valid catalogue update is required." }, { status: 400 });
    }

    if (data.action === "listing-status") {
      const admin = await requireAdminPermission(request, "products.listings.manage");
      const type = listingType(typeof data.type === "string" ? data.type : null);
      const id = positiveId(data.id);
      const status = data.status;
      const reason = text(data.reason, 2000);
      if (!type || !id || !["approved", "restricted", "archived"].includes(String(status)) ||
          !reason || reason.length < 5) {
        return NextResponse.json({ error: "A valid status and reason of at least five characters are required." }, { status: 400 });
      }
      const updated = await inTransaction(async (client) => {
        const table = listingTable(type);
        const result = await client.query(
          `UPDATE public.${table}
           SET admin_listing_status = $1, admin_listing_reason = $2,
               admin_listing_updated_at = now(), admin_listing_updated_by = $3,
               updated_at = now()
           WHERE id = $4
           RETURNING id, workspace_id, admin_listing_status`,
          [status, reason, admin.id, id],
        );
        if (!result.rowCount) throw Object.assign(new Error("Catalogue listing not found."), { status: 404 });
        await audit(client, admin, `catalog.${type}.${status}`, type, id, reason, {
          status: result.rows[0].admin_listing_status,
        });
        return result.rows[0];
      });
      return NextResponse.json({ listing: updated });
    }

    if (data.action === "classification") {
      const admin = await requireAdminPermission(request, "products.listings.manage");
      const type = listingType(typeof data.type === "string" ? data.type : null);
      const id = positiveId(data.id);
      const categoryId = data.categoryId === null || data.categoryId === ""
        ? null : positiveId(data.categoryId);
      const brandProvided = Object.hasOwn(data, "brandId");
      const brandId = type === "product" && brandProvided && data.brandId !== null && data.brandId !== ""
        ? positiveId(data.brandId) : null;
      const reason = text(data.reason, 2000);
      if (!type || !id || (data.categoryId !== undefined && data.categoryId !== null && data.categoryId !== "" && !categoryId) ||
          (brandProvided && type === "product" && data.brandId !== null && data.brandId !== "" && !brandId) ||
          !reason || reason.length < 5) {
        return NextResponse.json({ error: "Provide valid classification values and a reason." }, { status: 400 });
      }
      const updated = await inTransaction(async (client) => {
        const table = listingTable(type);
        const current = await client.query(
          `SELECT id, workspace_id, category, ${type === "product" ? "brand" : "NULL::text AS brand"}
           FROM public.${table} WHERE id = $1 FOR UPDATE`,
          [id],
        );
        if (!current.rowCount) throw Object.assign(new Error("Catalogue listing not found."), { status: 404 });
        const categoryProvided = Object.hasOwn(data, "categoryId");
        let categoryName: string | null = null;
        if (categoryId) {
          const category = await client.query(
            "SELECT name FROM public.platform_admin_catalog_categories WHERE id = $1 AND category_type = $2 AND status = 'active'",
            [categoryId, type],
          );
          if (!category.rowCount) throw Object.assign(new Error("Choose an active category for this listing type."), { status: 400 });
          categoryName = category.rows[0].name;
        }
        let brandName: string | null = null;
        if (brandProvided && type === "product" && brandId) {
          const brand = await client.query(
            "SELECT name FROM public.platform_admin_catalog_brands WHERE id = $1 AND status = 'active' AND merged_into_id IS NULL",
            [brandId],
          );
          if (!brand.rowCount) throw Object.assign(new Error("Choose an active canonical brand."), { status: 400 });
          brandName = brand.rows[0].name;
        }
        const result = type === "product"
          ? await client.query(
              `UPDATE public.business_products
               SET admin_category_id = CASE WHEN $1::boolean THEN $2 ELSE admin_category_id END,
                   category = CASE WHEN $1::boolean THEN $3 ELSE category END,
                   brand_id = CASE WHEN $4::boolean THEN $5 ELSE brand_id END,
                   brand = CASE WHEN $4::boolean THEN $6 ELSE brand END,
                   updated_at = now()
               WHERE id = $7 RETURNING id, admin_category_id, brand_id, category, brand`,
              [categoryProvided, categoryId, categoryName, brandProvided, brandId, brandName, id],
            )
          : await client.query(
              `UPDATE public.business_services
               SET admin_category_id = CASE WHEN $1::boolean THEN $2 ELSE admin_category_id END,
                   category = CASE WHEN $1::boolean THEN $3 ELSE category END,
                   updated_at = now()
               WHERE id = $4 RETURNING id, admin_category_id, category`,
              [categoryProvided, categoryId, categoryName, id],
            );
        await audit(client, admin, `catalog.${type}.classified`, type, id, reason, {
          before: current.rows[0], after: result.rows[0],
        });
        return result.rows[0];
      });
      return NextResponse.json({ listing: updated });
    }

    if (data.action === "revert-merge") {
      const admin = await requireAdminPermission(request, "products.merge");
      const id = positiveId(data.id);
      const reason = text(data.reason, 2000);
      if (!id || !reason || reason.length < 5) {
        return NextResponse.json({ error: "Provide a merge ID and reason." }, { status: 400 });
      }
      const reverted = await inTransaction(async (client) => {
        const result = await client.query(
          `UPDATE public.platform_admin_catalog_listing_merges
           SET status = 'reverted', reverted_by = $1, reverted_at = now()
           WHERE id = $2 AND status = 'active'
           RETURNING id, listing_type, source_workspace_id, source_listing_id`,
          [admin.id, id],
        );
        if (!result.rowCount) throw Object.assign(new Error("Active duplicate link not found."), { status: 404 });
        await audit(client, admin, "catalog.listing.merge_reverted", "catalog_merge", id, reason, result.rows[0]);
        return result.rows[0];
      });
      return NextResponse.json({ merge: reverted });
    }

    if (data.action === "report") {
      const admin = await requireAdminPermission(request, "catalog.reports.manage");
      const id = positiveId(data.id);
      const status = data.status;
      const priority = data.priority;
      const assignee = data.assignedAdminUserId === null || data.assignedAdminUserId === ""
        ? null : text(data.assignedAdminUserId, 200);
      const reason = text(data.reason, 2000);
      if (!id || !["open", "investigating", "resolved", "dismissed"].includes(String(status)) ||
          !["low", "normal", "high", "urgent"].includes(String(priority)) ||
          (data.assignedAdminUserId && !assignee) || !reason || reason.length < 5) {
        return NextResponse.json({ error: "Provide a valid report status, priority, assignee, and decision reason." }, { status: 400 });
      }
      const updated = await inTransaction(async (client) => {
        const result = await client.query(
          `UPDATE public.platform_admin_catalog_reports
           SET status = $1, priority = $2, assigned_admin_user_id = $3,
               resolution_reason = CASE WHEN $1 IN ('resolved','dismissed') THEN $4 ELSE NULL END,
               resolved_by = CASE WHEN $1 IN ('resolved','dismissed') THEN $5 ELSE NULL END,
               resolved_at = CASE WHEN $1 IN ('resolved','dismissed') THEN now() ELSE NULL END,
               updated_at = now()
           WHERE id = $6 RETURNING id, status, priority, assigned_admin_user_id`,
          [status, priority, assignee, reason, admin.id, id],
        );
        if (!result.rowCount) throw Object.assign(new Error("Catalogue report not found."), { status: 404 });
        await audit(client, admin, "catalog.report.updated", "catalog_report", id, reason, result.rows[0]);
        return result.rows[0];
      });
      return NextResponse.json({ report: updated });
    }

    if (data.action === "category-status") {
      const admin = await requireAdminPermission(request, "categories.manage");
      const id = positiveId(data.id);
      const status = data.status;
      const reason = text(data.reason, 2000);
      if (!id || !["active", "archived"].includes(String(status)) || !reason || reason.length < 5) {
        return NextResponse.json({ error: "A valid category status and reason are required." }, { status: 400 });
      }
      const updated = await inTransaction(async (client) => {
        const current = await client.query(
          "SELECT merged_into_id FROM public.platform_admin_catalog_categories WHERE id = $1 FOR UPDATE",
          [id],
        );
        if (!current.rowCount) throw Object.assign(new Error("Category not found."), { status: 404 });
        if (status === "active" && current.rows[0].merged_into_id) {
          throw Object.assign(new Error("A merged category cannot be restored; use its canonical category."), { status: 409 });
        }
        if (status === "archived") {
          const usage = await client.query(
            `SELECT
              EXISTS(SELECT 1 FROM public.business_products WHERE admin_category_id = $1) OR
              EXISTS(SELECT 1 FROM public.business_services WHERE admin_category_id = $1) OR
              EXISTS(SELECT 1 FROM public.companies company
                     JOIN public.platform_admin_catalog_categories category
                       ON category.id = $1 AND category.category_type = 'business'
                     WHERE lower(company.category) = lower(category.name)) OR
              EXISTS(SELECT 1 FROM public.platform_admin_catalog_categories WHERE parent_id = $1 AND status = 'active')
              AS in_use`,
            [id],
          );
          if (usage.rows[0].in_use) throw Object.assign(new Error("Reassign listings and child categories before archiving this category."), { status: 409 });
        }
        const result = await client.query(
          `UPDATE public.platform_admin_catalog_categories
           SET status = $1, updated_by = $2, updated_at = now()
           WHERE id = $3 RETURNING id, name, category_type, status`,
          [status, admin.id, id],
        );
        if (!result.rowCount) throw Object.assign(new Error("Category not found."), { status: 404 });
        await audit(client, admin, "catalog.category.status_changed", "category", id, reason, { status });
        return result.rows[0];
      });
      return NextResponse.json({ category: updated });
    }

    if (data.action === "category-update") {
      const admin = await requireAdminPermission(request, "categories.manage");
      const id = positiveId(data.id);
      const reason = text(data.reason, 2000);
      const name = data.name === undefined ? undefined : text(data.name, 160);
      const description = data.description === undefined ? undefined : text(data.description, 2000);
      const icon = data.icon === undefined ? undefined : text(data.icon, 80);
      const seoTitle = data.seoTitle === undefined ? undefined : text(data.seoTitle, 180);
      const seoDescription = data.seoDescription === undefined ? undefined : text(data.seoDescription, 320);
      const parentId = data.parentId === undefined ? undefined
        : data.parentId === null || data.parentId === "" ? null : positiveId(data.parentId);
      const sortOrder = data.sortOrder === undefined ? undefined : Number(data.sortOrder);
      const visible = data.visible === undefined ? undefined : data.visible;
      const attributes = data.attributes;
      if (!id || !reason || reason.length < 5 ||
          (name !== undefined && (!name || name.length < 2)) ||
          description === null || icon === null || seoTitle === null || seoDescription === null ||
          (data.parentId !== undefined && data.parentId !== null && data.parentId !== "" && !parentId) ||
          (sortOrder !== undefined && (!Number.isInteger(sortOrder) || Math.abs(sortOrder) > 100000)) ||
          (visible !== undefined && typeof visible !== "boolean") ||
          (attributes !== undefined && (!Array.isArray(attributes) || attributes.length > 12 ||
            attributes.some((value) => typeof value !== "string" || !value.trim() || value.length > 80)))) {
        return NextResponse.json({ error: "Category details, hierarchy, visibility, ordering, or attributes are invalid." }, { status: 400 });
      }
      const updated = await inTransaction(async (client) => {
        const currentResult = await client.query(
          "SELECT * FROM public.platform_admin_catalog_categories WHERE id = $1 FOR UPDATE",
          [id],
        );
        if (!currentResult.rowCount) throw Object.assign(new Error("Category not found."), { status: 404 });
        const current = currentResult.rows[0];
        const nextName = name ?? current.name;
        const nextSlug = data.slug === undefined ? current.slug : slug(text(data.slug, 180) || nextName);
        const nextParentId = parentId === undefined ? current.parent_id : parentId;
        if (nextSlug.length < 2) throw Object.assign(new Error("A valid category slug is required."), { status: 400 });
        if (nextParentId !== null) {
          const parent = await client.query(
            "SELECT id FROM public.platform_admin_catalog_categories WHERE id = $1 AND category_type = $2 AND status = 'active'",
            [nextParentId, current.category_type],
          );
          if (!parent.rowCount) throw Object.assign(new Error("Choose an active parent in the same category type."), { status: 400 });
          const cycle = await client.query(
            `WITH RECURSIVE descendants(id) AS (
               SELECT id FROM public.platform_admin_catalog_categories WHERE parent_id = $1
               UNION ALL
               SELECT child.id FROM public.platform_admin_catalog_categories child
               JOIN descendants parent ON child.parent_id = parent.id
             )
             SELECT 1 FROM descendants WHERE id = $2 LIMIT 1`,
            [id, nextParentId],
          );
          if (String(nextParentId) === String(id) || cycle.rowCount) {
            throw Object.assign(new Error("Category hierarchy cannot contain a cycle."), { status: 409 });
          }
        }
        const duplicate = await client.query(
          `SELECT 1 FROM public.platform_admin_catalog_categories
           WHERE id <> $1 AND category_type = $2 AND (lower(name) = lower($3) OR slug = $4) LIMIT 1`,
          [id, current.category_type, nextName, nextSlug],
        );
        if (duplicate.rowCount) throw Object.assign(new Error("Another category already uses that name or slug."), { status: 409 });
        const result = await client.query(
          `UPDATE public.platform_admin_catalog_categories
           SET name = $1, slug = $2, description = $3, icon = $4,
               seo_title = $5, seo_description = $6, parent_id = $7,
               sort_order = $8, visible = $9, updated_by = $10, updated_at = now()
           WHERE id = $11 RETURNING *`,
          [
            nextName, nextSlug, description ?? current.description, icon ?? current.icon,
            seoTitle ?? current.seo_title, seoDescription ?? current.seo_description,
            nextParentId, sortOrder ?? current.sort_order, visible ?? current.visible, admin.id, id,
          ],
        );
        if (current.slug !== nextSlug) {
          await client.query(
            `INSERT INTO public.platform_admin_catalog_category_redirects
               (category_type, old_slug, target_category_id, created_by)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (category_type, old_slug) DO UPDATE
             SET target_category_id = EXCLUDED.target_category_id, created_by = EXCLUDED.created_by`,
            [current.category_type, current.slug, id, admin.id],
          );
        }
        if (current.category_type === "product") {
          await client.query(
            "UPDATE public.business_products SET category = $1, updated_at = now() WHERE admin_category_id = $2",
            [nextName, id],
          );
        } else if (current.category_type === "service") {
          await client.query(
            "UPDATE public.business_services SET category = $1, updated_at = now() WHERE admin_category_id = $2",
            [nextName, id],
          );
        } else if (current.name !== nextName) {
          await client.query(
            "UPDATE public.companies SET category = $1, updated_at = now() WHERE lower(category) = lower($2)",
            [nextName, current.name],
          );
        }
        let attributeVersion = Number(current.attribute_version);
        if (attributes !== undefined) {
          const latest = await client.query(
            `SELECT attributes FROM public.platform_admin_catalog_category_attribute_versions
             WHERE category_id = $1 ORDER BY version DESC LIMIT 1`,
            [id],
          );
          const normalizedAttributes = (attributes as string[]).map((attribute) => attribute.trim());
          const unchanged = latest.rowCount &&
            JSON.stringify(latest.rows[0].attributes) === JSON.stringify(normalizedAttributes);
          if (!unchanged) {
            attributeVersion += 1;
            await client.query(
              `INSERT INTO public.platform_admin_catalog_category_attribute_versions
                 (category_id, version, attributes, created_by)
               VALUES ($1, $2, $3::jsonb, $4)`,
              [id, attributeVersion, JSON.stringify(normalizedAttributes), admin.id],
            );
            await client.query(
              "UPDATE public.platform_admin_catalog_categories SET attribute_version = $1 WHERE id = $2",
              [attributeVersion, id],
            );
          }
        }
        await audit(client, admin, "catalog.category.updated", "category", id, reason, {
          before: { ...current, experience_attributes: undefined },
          after: { ...result.rows[0], attribute_version: attributeVersion },
        });
        return { ...result.rows[0], attribute_version: attributeVersion };
      });
      return NextResponse.json({ category: updated });
    }

    if (data.action === "brand-status") {
      const admin = await requireAdminPermission(request, "products.brands.manage");
      const id = positiveId(data.id);
      const status = data.status;
      const reason = text(data.reason, 2000);
      if (!id || !["active", "archived"].includes(String(status)) || !reason || reason.length < 5) {
        return NextResponse.json({ error: "A valid brand status and reason are required." }, { status: 400 });
      }
      const updated = await inTransaction(async (client) => {
        const current = await client.query(
          "SELECT merged_into_id FROM public.platform_admin_catalog_brands WHERE id = $1 FOR UPDATE",
          [id],
        );
        if (!current.rowCount) throw Object.assign(new Error("Brand not found."), { status: 404 });
        if (status === "active" && current.rows[0].merged_into_id) {
          throw Object.assign(new Error("A merged brand cannot be restored; use its canonical brand."), { status: 409 });
        }
        const result = await client.query(
          `UPDATE public.platform_admin_catalog_brands
           SET status = $1, updated_by = $2, updated_at = now()
           WHERE id = $3 RETURNING id, name, status`,
          [status, admin.id, id],
        );
        if (!result.rowCount) throw Object.assign(new Error("Brand not found."), { status: 404 });
        await audit(client, admin, "catalog.brand.status_changed", "brand", id, reason, { status });
        return result.rows[0];
      });
      return NextResponse.json({ brand: updated });
    }

    return NextResponse.json({ error: "Unsupported catalogue update." }, { status: 400 });
  } catch (error) {
    return jsonError(error, "Unable to update the catalogue record.");
  }
}
