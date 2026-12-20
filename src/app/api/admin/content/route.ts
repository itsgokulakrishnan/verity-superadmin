import { NextRequest, NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import { recordAdminAction, requireAdminPermission } from "@/lib/admin/auth";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { jsonError } from "@/lib/admin/http";
import {
  CMS_CONTENT_KINDS,
  isCmsContentKind,
} from "@/lib/admin/cms";
import {
  CmsValidationError,
  parseCmsContentInput,
  type CmsContentInput,
} from "@/lib/admin/cms-input";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function validateCategory(client: PoolClient, input: CmsContentInput): Promise<void> {
  if (input.categoryId === null) return;
  const result = await client.query(
    `SELECT 1
     FROM public.platform_admin_cms_categories
     WHERE id = $1 AND active = true AND content_kind = $2
       AND audience IN ('all', $3)`,
    [input.categoryId, input.contentKind, input.audience],
  );
  if (!result.rowCount) throw new CmsValidationError("The selected category is unavailable for this content type.");
}

async function validateEditor(client: PoolClient, editorId: string | null): Promise<void> {
  if (!editorId) return;
  const result = await client.query(
    `SELECT 1 FROM public.platform_admin_memberships
     WHERE user_id = $1 AND status = 'active'`,
    [editorId],
  );
  if (!result.rowCount) throw new CmsValidationError("The assigned editor must be an active admin.");
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "content.read");
    const params = request.nextUrl.searchParams;
    const values: unknown[] = [];
    const clauses: string[] = [];
    const kind = params.get("kind");
    if (kind) {
      if (!isCmsContentKind(kind)) {
        return NextResponse.json({ error: "Choose a valid content type." }, { status: 400 });
      }
      values.push(kind);
      clauses.push(`content.content_kind = $${values.length}`);
    }
    const status = params.get("status");
    if (status) {
      if (!["draft", "published", "scheduled", "archived"].includes(status)) {
        return NextResponse.json({ error: "Choose a valid publication status." }, { status: 400 });
      }
      values.push(status);
      clauses.push(`content.status = $${values.length}`);
    }
    const query = params.get("q")?.trim().slice(0, 120);
    if (query) {
      values.push(`%${query}%`);
      clauses.push(`(content.title ILIKE $${values.length}
        OR content.slug ILIKE $${values.length}
        OR content.summary ILIKE $${values.length})`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const pool = getPool();
    const canReadAnalytics = hasAdminPermission(admin.role, "content.analytics.read");
    const canReadMedia = hasAdminPermission(admin.role, "content.media.read");
    const [items, categories, staff, analytics, media] = await Promise.all([
      pool.query(
        `SELECT content.id::text, content.content_kind, content.slug, content.audience,
                content.title, content.summary, content.category_id::text,
                category.name AS category_name, content.surface, content.placement_key,
                content.status, content.scheduled_at, content.expires_at, content.effective_at,
                content.visible, content.featured, content.is_faq, content.sort_order,
                content.seo_title, content.seo_description, content.canonical_path,
                content.open_graph_title, content.open_graph_description, content.no_index,
                content.revision_number, content.approved_revision, content.approved_by,
                content.approved_at, content.author_user_id, content.assigned_editor_user_id,
                content.editor_user_id, content.editorial_note, content.created_at,
                content.updated_at, content.published_at
         FROM public.platform_admin_cms_content content
         LEFT JOIN public.platform_admin_cms_categories category ON category.id = content.category_id
         ${where}
         ORDER BY content.updated_at DESC, content.id DESC
         LIMIT 200`,
        values,
      ),
      pool.query(
        `SELECT id::text, content_kind, audience, name, slug, parent_id::text, sort_order
         FROM public.platform_admin_cms_categories
         WHERE active = true ORDER BY content_kind, sort_order, name`,
      ),
      pool.query(
        `SELECT user_id, role
         FROM public.platform_admin_memberships
         WHERE status = 'active' ORDER BY role, user_id`,
      ),
      canReadAnalytics
        ? pool.query(
            `SELECT
               count(*)::int AS total,
               count(*) FILTER (WHERE status = 'draft')::int AS drafts,
               count(*) FILTER (WHERE status = 'published')::int AS published,
               count(*) FILTER (WHERE status = 'scheduled')::int AS scheduled,
               count(*) FILTER (WHERE status = 'archived')::int AS archived,
               count(*) FILTER (WHERE content_kind = 'help_article')::int AS help_articles,
               count(*) FILTER (WHERE content_kind = 'policy')::int AS policies,
               count(*) FILTER (WHERE status NOT IN ('archived') AND scheduled_at < now())::int AS past_schedule
             FROM public.platform_admin_cms_content`,
          )
        : Promise.resolve(null),
      canReadMedia
        ? pool.query(
            `SELECT media_source, media_id, public_url, alt_text, content_id::text, created_at
             FROM public.platform_public_review_media media
             LEFT JOIN public.platform_admin_cms_media_references reference
               ON reference.media_source = 'platform_public_review_media'
              AND reference.media_id = media.id::text
             WHERE media.status = 'published' AND media.scan_status = 'clean'
               AND media.media_type = 'image' AND media.public_url LIKE 'https://%'
             ORDER BY reference.created_at DESC NULLS LAST, media.id
             LIMIT 100`,
          )
        : Promise.resolve(null),
    ]);

    await recordAdminAction(admin, "content.directory.read", "cms_content", {
      resultCount: items.rowCount ?? 0,
      kind: kind ?? "all",
    });
    return NextResponse.json({
      items: items.rows,
      categories: categories.rows,
      staff: staff.rows,
      analytics: analytics?.rows[0] ?? null,
      approvedMedia: media?.rows ?? null,
      uploadsEnabled: false,
      supportedContentKinds: CMS_CONTENT_KINDS,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error, "Unable to load CMS content.");
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const admin = await requireAdminPermission(request, "content.edit");
    const input = parseCmsContentInput(await request.json());
    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await validateCategory(client, input);
      await validateEditor(client, input.assignedEditorUserId);
      const created = await client.query(
        `INSERT INTO public.platform_admin_cms_content
          (content_kind, slug, audience, title, summary, body_markdown, category_id,
           surface, placement_key, visible, featured, is_faq, sort_order, seo_title,
           seo_description, canonical_path, open_graph_title, open_graph_description,
           no_index, expires_at, effective_at, author_user_id, assigned_editor_user_id,
           editor_user_id, editorial_note)
         VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
           $16, $17, $18, $19, $20, $21, $22, $23, $22, $24)
         RETURNING *`,
        [
          input.contentKind, input.slug, input.audience, input.title, input.summary,
          input.bodyMarkdown, input.categoryId, input.surface, input.placementKey,
          input.visible, input.featured, input.isFaq, input.sortOrder, input.seoTitle,
          input.seoDescription, input.canonicalPath, input.openGraphTitle,
          input.openGraphDescription, input.noIndex, input.expiresAt, input.effectiveAt,
          admin.id, input.assignedEditorUserId, input.editorialNote,
        ],
      );
      const row = created.rows[0];
      await client.query(
        `INSERT INTO public.platform_admin_cms_revisions
          (content_id, revision_number, change_type, snapshot, editor_user_id, change_note)
         VALUES ($1, 1, 'created', $2::jsonb, $3, $4)`,
        [row.id, JSON.stringify(row), admin.id, input.editorialNote],
      );
      await client.query(
        `INSERT INTO public.platform_admin_cms_events
          (content_id, actor_user_id, event_type, to_status, metadata)
         VALUES ($1, $2, 'created', 'draft', $3::jsonb)`,
        [row.id, admin.id, JSON.stringify({ contentKind: input.contentKind, slug: input.slug })],
      );
      await recordAdminAction(admin, "content.created", "cms_content", {
        contentId: String(row.id),
        contentKind: input.contentKind,
      }, client);
      await client.query("COMMIT");
      return NextResponse.json({ item: row }, { status: 201, headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      await client.query("ROLLBACK");
      if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
        return NextResponse.json({ error: "A content item already uses this slug or section placement." }, { status: 409 });
      }
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    if (error instanceof CmsValidationError || error instanceof SyntaxError) {
      return NextResponse.json({ error: error.message || "Provide a valid JSON content record." }, { status: 400 });
    }
    if (error instanceof Error && error.message !== "Unexpected end of JSON input") {
      return jsonError(error, "Unable to create CMS content.");
    }
    return NextResponse.json({ error: "Provide a valid JSON content record." }, { status: 400 });
  }
}
