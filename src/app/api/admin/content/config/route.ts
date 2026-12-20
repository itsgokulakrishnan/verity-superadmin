import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { recordAdminAction, requireAdminPermission } from "@/lib/admin/auth";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { jsonError } from "@/lib/admin/http";
import { safeCmsPath } from "@/lib/admin/cms";
import { CmsValidationError } from "@/lib/admin/cms-input";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, label: string, maximum: number, required = false): string {
  if (typeof value !== "string") throw new CmsValidationError(`${label} must be text.`);
  const result = value.trim();
  if (required && !result) throw new CmsValidationError(`${label} is required.`);
  if (result.length > maximum) throw new CmsValidationError(`${label} must be ${maximum} characters or fewer.`);
  return result;
}

function integer(value: unknown, label: string, fallback = 0): number {
  const result = Number(value ?? fallback);
  if (!Number.isInteger(result) || Math.abs(result) > 100_000) {
    throw new CmsValidationError(`${label} must be a whole number between -100,000 and 100,000.`);
  }
  return result;
}

async function validateRedirectChain(
  client: PoolClient,
  source: string,
  destination: string,
  id: string | null,
): Promise<void> {
  const rows = await client.query(
    `SELECT id::text,
            COALESCE(published_snapshot->>'source_path', source_path) AS source_path,
            COALESCE(published_snapshot->>'destination_path', destination_path) AS destination_path
     FROM public.platform_admin_cms_redirects
     WHERE (published_snapshot IS NOT NULL OR status = 'published')
       AND ($1::text IS NULL OR id::text <> $1)`,
    [id],
  );
  const redirects = new Map<string, string>(rows.rows.map((row) => [row.source_path as string, row.destination_path as string]));
  redirects.set(source, destination);
  const seen = new Set<string>();
  let path = source;
  for (let depth = 0; depth < 20; depth += 1) {
    if (seen.has(path)) throw new CmsValidationError("This redirect would create a redirect loop.");
    seen.add(path);
    const next = redirects.get(path);
    if (!next) return;
    path = next;
  }
  throw new CmsValidationError("Redirect chains must resolve within 20 steps.");
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "content.read");
    const pool = getPool();
    const [categories, navigation, redirects] = await Promise.all([
      pool.query(
        `SELECT category.id::text, category.content_kind, category.audience,
                category.name, category.slug, category.parent_id::text,
                parent.name AS parent_name, category.sort_order, category.active
         FROM public.platform_admin_cms_categories category
         LEFT JOIN public.platform_admin_cms_categories parent ON parent.id = category.parent_id
         ORDER BY category.content_kind, category.sort_order, category.name`,
      ),
      pool.query(
        `SELECT id::text, location, audience, group_label, label, href,
                sort_order, visible, status, created_by, updated_by, updated_at
         FROM public.platform_admin_cms_navigation_links
         ORDER BY location, audience, sort_order, id`,
      ),
      pool.query(
        `SELECT id::text, source_path, destination_path, status_code, status,
                created_by, updated_by, created_at, updated_at
         FROM public.platform_admin_cms_redirects
         ORDER BY updated_at DESC, id DESC`,
      ),
    ]);
    const media = hasAdminPermission(admin.role, "content.media.read")
      ? await pool.query(
          `SELECT media.id::text AS media_id, media.public_url,
                  media.media_type, media.content_type, media.scan_status,
                  reference.id::text AS reference_id, reference.alt_text,
                  reference.content_id::text, content.title AS content_title
           FROM public.platform_public_review_media media
           LEFT JOIN public.platform_admin_cms_media_references reference
             ON reference.media_source = 'platform_public_review_media'
            AND reference.media_id = media.id::text
           LEFT JOIN public.platform_admin_cms_content content ON content.id = reference.content_id
           WHERE media.status = 'published' AND media.scan_status = 'clean'
             AND media.media_type = 'image' AND media.public_url LIKE 'https://%'
           ORDER BY media.created_at DESC, media.id
           LIMIT 100`,
        )
      : { rows: [] as never[] };
    await recordAdminAction(admin, "content.configuration.read", "cms_configuration");
    return NextResponse.json({
      categories: categories.rows,
      navigation: navigation.rows,
      redirects: redirects.rows,
      approvedMedia: media.rows,
      uploadsEnabled: false,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load CMS configuration.");
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  let client: PoolClient | undefined;
  try {
    const admin = await requireAdminPermission(request, "content.settings.manage");
    const body: unknown = await request.json();
    if (!isRecord(body) || typeof body.resource !== "string" || typeof body.action !== "string") {
      return NextResponse.json({ error: "Choose a valid configuration action." }, { status: 400 });
    }
    if (!["category", "navigation", "redirect", "media-reference"].includes(body.resource)) {
      return NextResponse.json({ error: "Choose a supported configuration type." }, { status: 400 });
    }
    const pool = getPool();
    client = await pool.connect();
    await client.query("BEGIN");
    let response: Record<string, unknown>;
    let auditAction: string;

    if (body.resource === "category") {
      const id = typeof body.id === "string" && /^\d+$/.test(body.id) ? body.id : null;
      const action = body.action;
      if (action === "archive") {
        if (!id) throw new CmsValidationError("Choose a valid category.");
        const result = await client.query(
          `UPDATE public.platform_admin_cms_categories
           SET active = false, updated_by = $2, updated_at = now()
           WHERE id = $1 RETURNING id::text, name, active`,
          [id, admin.id],
        );
        if (!result.rowCount) throw new CmsValidationError("Category not found.");
        response = { category: result.rows[0] };
        auditAction = "content.category.archived";
      } else if (action === "save") {
        const contentKind = body.contentKind;
        if (contentKind !== "help_article" && contentKind !== "policy") {
          throw new CmsValidationError("Choose a supported category content type.");
        }
        const audience = body.audience;
        if (audience !== "consumer" && audience !== "business" && audience !== "all") {
          throw new CmsValidationError("Choose a supported category audience.");
        }
        const name = text(body.name, "Category name", 100, true);
        const slug = text(body.slug, "Category slug", 100, true);
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
          throw new CmsValidationError("Use a lowercase category slug with letters, numbers, and hyphens.");
        }
        const parentId = body.parentId ? String(body.parentId) : null;
        if (parentId && !/^\d+$/.test(parentId)) {
          throw new CmsValidationError("Choose a valid parent category.");
        }
        if (parentId) {
          const parent = await client.query(
            `SELECT 1 FROM public.platform_admin_cms_categories
             WHERE id = $1 AND content_kind = $2 AND active = true
               AND (audience = $3 OR audience = 'all')`,
            [parentId, contentKind, audience],
          );
          if (!parent.rowCount) {
            throw new CmsValidationError("The parent category must be active and compatible with the content type and audience.");
          }
          if (id) {
            const cycle = await client.query(
              `WITH RECURSIVE parent_chain(id, parent_id) AS (
                 SELECT id, parent_id FROM public.platform_admin_cms_categories WHERE id = $1
                 UNION
                 SELECT parent.id, parent.parent_id
                 FROM public.platform_admin_cms_categories parent
                 JOIN parent_chain chain ON parent.id = chain.parent_id
               )
               SELECT 1 FROM parent_chain WHERE id = $2 LIMIT 1`,
              [parentId, id],
            );
            if (cycle.rowCount) {
              throw new CmsValidationError("A category cannot be its own parent or a descendant of itself.");
            }
          }
        }
        const sortOrder = integer(body.sortOrder, "Category order");
        const result = id
          ? await client.query(
              `UPDATE public.platform_admin_cms_categories
               SET content_kind = $2, audience = $3, name = $4, slug = $5,
                   parent_id = $6, sort_order = $7, active = true,
                   updated_by = $8, updated_at = now()
               WHERE id = $1 RETURNING id::text, content_kind, audience, name,
                 slug, parent_id::text, sort_order, active`,
              [id, contentKind, audience, name, slug, parentId, sortOrder, admin.id],
            )
          : await client.query(
              `INSERT INTO public.platform_admin_cms_categories
                (content_kind, audience, name, slug, parent_id, sort_order, created_by, updated_by)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
               RETURNING id::text, content_kind, audience, name, slug, parent_id::text, sort_order, active`,
              [contentKind, audience, name, slug, parentId, sortOrder, admin.id],
            );
        if (id && !result.rowCount) throw new CmsValidationError("Category not found.");
        response = { category: result.rows[0] };
        auditAction = id ? "content.category.updated" : "content.category.created";
      } else {
        throw new CmsValidationError("Choose a supported category action.");
      }
    } else if (body.resource === "navigation") {
      if (body.action !== "save") throw new CmsValidationError("Choose a supported navigation action.");
      const id = typeof body.id === "string" && /^\d+$/.test(body.id) ? body.id : null;
      const location = body.location;
      if (location !== "header" && location !== "footer") {
        throw new CmsValidationError("Choose header or footer navigation.");
      }
      const audience = body.audience;
      if (audience !== "consumer" && audience !== "business" && audience !== "all") {
        throw new CmsValidationError("Choose a supported navigation audience.");
      }
      const groupLabel = text(body.groupLabel ?? "", "Navigation group", 80);
      const label = text(body.label, "Navigation label", 100, true);
      const href = text(body.href, "Navigation path", 500, true);
      if (!safeCmsPath(href)) throw new CmsValidationError("Navigation links must use safe same-site paths.");
      const sortOrder = integer(body.sortOrder, "Navigation order");
      const visible = body.visible !== false;
      const status = body.status;
      if (status !== "draft" && status !== "published" && status !== "archived") {
        throw new CmsValidationError("Choose a valid navigation status.");
      }
      if (status === "published") {
        await requireAdminPermission(request, "content.publish");
      }
      const result = id
        ? await client.query(
            `UPDATE public.platform_admin_cms_navigation_links
             SET location = $2, audience = $3, group_label = $4, label = $5,
                 href = $6, sort_order = $7, visible = $8, status = $9,
                 updated_by = $10, updated_at = now()
             WHERE id = $1 RETURNING id::text, location, audience, group_label,
               label, href, sort_order, visible, status`,
            [id, location, audience, groupLabel, label, href, sortOrder, visible, status, admin.id],
          )
        : await client.query(
            `INSERT INTO public.platform_admin_cms_navigation_links
              (location, audience, group_label, label, href, sort_order, visible, status, created_by, updated_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
             RETURNING id::text, location, audience, group_label, label, href, sort_order, visible, status`,
            [location, audience, groupLabel, label, href, sortOrder, visible, status, admin.id],
          );
      if (id && !result.rowCount) throw new CmsValidationError("Navigation item not found.");
      const navigationId = id || String(result.rows[0].id);
      if (status === "published") {
        await client.query(
          `UPDATE public.platform_admin_cms_navigation_links
           SET published_snapshot = jsonb_build_object(
             'id', id::text, 'location', location, 'audience', audience,
             'group_label', group_label, 'label', label, 'href', href,
             'sort_order', sort_order, 'visible', visible, 'status', status
           )
           WHERE id = $1`,
          [navigationId],
        );
      } else if (status === "archived") {
        await client.query(
          `UPDATE public.platform_admin_cms_navigation_links
           SET published_snapshot = NULL WHERE id = $1`,
          [navigationId],
        );
      }
      response = { navigationItem: result.rows[0] };
      auditAction = id ? "content.navigation.updated" : "content.navigation.created";
    } else if (body.resource === "redirect") {
      if (body.action !== "save") throw new CmsValidationError("Choose a supported redirect action.");
      const id = typeof body.id === "string" && /^\d+$/.test(body.id) ? body.id : null;
      const sourcePath = text(body.sourcePath, "Source path", 500, true);
      const destinationPath = text(body.destinationPath, "Destination path", 500, true);
      if (!safeCmsPath(sourcePath) || !safeCmsPath(destinationPath) || sourcePath === destinationPath) {
        throw new CmsValidationError("Redirects must use distinct, safe same-site paths.");
      }
      const statusCode = Number(body.statusCode ?? 301);
      if (statusCode !== 301 && statusCode !== 302) {
        throw new CmsValidationError("Choose a 301 or 302 redirect.");
      }
      const status = body.status;
      if (status !== "draft" && status !== "published" && status !== "archived") {
        throw new CmsValidationError("Choose a valid redirect status.");
      }
      if (status === "published") {
        await requireAdminPermission(request, "content.publish");
        const conflictingPath = await client.query(
          `SELECT 1 FROM public.platform_admin_cms_content
           WHERE canonical_path = $1 AND status <> 'archived'`,
          [sourcePath],
        );
        if (conflictingPath.rowCount) {
          throw new CmsValidationError("This path is already used as a canonical page URL.");
        }
      }
      await validateRedirectChain(client, sourcePath, destinationPath, id);
      const result = id
        ? await client.query(
            `UPDATE public.platform_admin_cms_redirects
             SET source_path = $2, destination_path = $3, status_code = $4,
                 status = $5, updated_by = $6, updated_at = now()
             WHERE id = $1 RETURNING id::text, source_path, destination_path, status_code, status`,
            [id, sourcePath, destinationPath, statusCode, status, admin.id],
          )
        : await client.query(
            `INSERT INTO public.platform_admin_cms_redirects
              (source_path, destination_path, status_code, status, created_by, updated_by)
             VALUES ($1, $2, $3, $4, $5, $5)
             RETURNING id::text, source_path, destination_path, status_code, status`,
            [sourcePath, destinationPath, statusCode, status, admin.id],
          );
      if (id && !result.rowCount) throw new CmsValidationError("Redirect not found.");
      const redirectId = id || String(result.rows[0].id);
      if (status === "published") {
        await client.query(
          `UPDATE public.platform_admin_cms_redirects
           SET published_snapshot = jsonb_build_object(
             'id', id::text, 'source_path', source_path,
             'destination_path', destination_path, 'status_code', status_code,
             'status', status
           )
           WHERE id = $1`,
          [redirectId],
        );
      } else if (status === "archived") {
        await client.query(
          `UPDATE public.platform_admin_cms_redirects
           SET published_snapshot = NULL WHERE id = $1`,
          [redirectId],
        );
      }
      response = { redirect: result.rows[0] };
      auditAction = id ? "content.redirect.updated" : "content.redirect.created";
    } else {
      const id = typeof body.contentId === "string" && /^\d+$/.test(body.contentId)
        ? body.contentId
        : null;
      const source = body.mediaSource;
      const mediaId = typeof body.mediaId === "string" ? body.mediaId.trim() : "";
      if (!id || source !== "platform_public_review_media" || !mediaId) {
        throw new CmsValidationError("Choose an eligible public media asset and content item.");
      }
      const content = await client.query(
        `SELECT 1 FROM public.platform_admin_cms_content WHERE id = $1 AND status <> 'archived'`,
        [id],
      );
      if (!content.rowCount) throw new CmsValidationError("CMS content item not found.");
      if (body.action === "remove") {
        const referenceId = typeof body.referenceId === "string" && /^\d+$/.test(body.referenceId)
          ? body.referenceId
          : null;
        if (!referenceId) throw new CmsValidationError("Choose a valid media reference.");
        await client.query(
          `DELETE FROM public.platform_admin_cms_media_references
           WHERE id = $1 AND content_id = $2`,
          [referenceId, id],
        );
        response = { removed: true };
        auditAction = "content.media_reference.removed";
      } else if (body.action === "reference") {
        const asset = await client.query(
          `SELECT id::text
           FROM public.platform_public_review_media
           WHERE id::text = $1 AND status = 'published' AND scan_status = 'clean'
             AND media_type = 'image' AND public_url LIKE 'https://%'`,
          [mediaId],
        );
        if (!asset.rowCount) {
          throw new CmsValidationError("This media asset is not an approved, scanned public image.");
        }
        const altText = text(body.altText, "Alternative text", 250, true);
        const result = await client.query(
          `INSERT INTO public.platform_admin_cms_media_references
            (content_id, media_source, media_id, alt_text, created_by)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id::text, content_id::text, media_source, media_id, alt_text, created_at`,
          [id, source, mediaId, altText, admin.id],
        );
        response = { mediaReference: result.rows[0] };
        auditAction = "content.media_reference.created";
      } else {
        throw new CmsValidationError("Choose reference or remove for media actions.");
      }
    }

    await recordAdminAction(admin, auditAction, `cms_${String(body.resource)}`, {
      resourceId: typeof body.id === "string" ? body.id : null,
      contentId: typeof body.contentId === "string" ? body.contentId : null,
    }, client);
    await client.query("COMMIT");
    return NextResponse.json(response, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    if (error instanceof CmsValidationError || error instanceof SyntaxError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      return NextResponse.json({ error: "This value already exists. Choose a unique slug, path, or link." }, { status: 409 });
    }
    return jsonError(error, "Unable to update CMS configuration.");
  } finally {
    client?.release();
  }
}
