import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Pool, type PoolClient } from "pg";
import {
  assertDevelopmentDatabaseBranch,
  getDevelopmentDatabaseConnections,
} from "../scripts/development-database-target.mjs";

type Snapshot = {
  id: string;
  content_kind: string;
  slug: string;
  audience: string;
  title: string;
  summary: string;
  body_markdown: string;
  visible: boolean;
  status: string;
  revision_number: number;
  approved_revision: number | null;
  scheduled_at: string | null;
  effective_at: string | null;
  expires_at: string | null;
  sort_order: number;
};

async function loadPublicSnapshots(client: PoolClient): Promise<Snapshot[]> {
  const result = await client.query(
    `SELECT CASE
       WHEN scheduled_snapshot IS NOT NULL AND scheduled_at <= now()
         THEN scheduled_snapshot
       ELSE published_snapshot
     END AS snapshot
     FROM public.platform_admin_cms_content content
     WHERE (published_snapshot IS NOT NULL
         AND (published_snapshot->>'scheduled_at' IS NULL
           OR NULLIF(published_snapshot->>'scheduled_at', '')::timestamptz <= now()))
       OR (scheduled_snapshot IS NOT NULL
         AND NULLIF(scheduled_snapshot->>'scheduled_at', '')::timestamptz <= now())
     ORDER BY content.id`,
  );
  return result.rows.map((row) => row.snapshot as Snapshot);
}

function forAudience(items: Snapshot[], audience: string): Snapshot[] {
  const now = Date.now();
  return items.filter((item) =>
    item && item.visible === true && (item.audience === audience || item.audience === "all") &&
    ["published", "scheduled"].includes(item.status) &&
    (!item.effective_at || new Date(item.effective_at).getTime() <= now) &&
    (!item.expires_at || new Date(item.expires_at).getTime() > now) &&
    (item.content_kind !== "policy" || item.approved_revision === item.revision_number),
  );
}

async function createContent(
  client: PoolClient,
  kind: "page" | "help_article" | "policy",
  slug: string,
  audience: "consumer" | "business" | "all",
  title: string,
): Promise<Snapshot> {
  const result = await client.query(
    `INSERT INTO public.platform_admin_cms_content
       (content_kind, slug, audience, title, summary, body_markdown, author_user_id, editor_user_id)
     VALUES ($1, $2, $3, $4, 'test summary', '## Safe content', 'cms-integration-test', 'cms-integration-test')
     RETURNING id::text, content_kind, slug, audience, title, summary, body_markdown,
       visible, status, revision_number, approved_revision, scheduled_at,
       effective_at, expires_at, sort_order`,
    [kind, slug, audience, title],
  );
  return result.rows[0] as Snapshot;
}

test("CMS published snapshots, revisions, scheduling, feedback, and policy acceptance use database records", {
  skip: process.env.CONTENT_INTEGRATION !== "1",
}, async () => {
  const { directConnectionString } = getDevelopmentDatabaseConnections(process.env);
  const pool = new Pool({ connectionString: directConnectionString, max: 1 });
  const token = randomUUID().replaceAll("-", "");
  const slug = (kind: string) => `cms-test-${kind}-${token}`;
  let client: PoolClient | undefined;

  try {
    await assertDevelopmentDatabaseBranch(pool);
    client = await pool.connect();
    await client.query("BEGIN");

    const businessArticle = await createContent(
      client, "help_article", slug("business"), "business", "Business help article",
    );
    const consumerArticle = await createContent(
      client, "help_article", slug("consumer"), "consumer", "Consumer help article",
    );
    const policy = await createContent(
      client, "policy", slug("policy"), "business", "Business privacy policy",
    );
    for (const item of [businessArticle, consumerArticle, policy]) {
      await client.query(
        `INSERT INTO public.platform_admin_cms_revisions
           (content_id, revision_number, change_type, snapshot, editor_user_id)
         VALUES ($1, 1, 'created', $2::jsonb, 'cms-integration-test')`,
        [item.id, JSON.stringify(item)],
      );
    }

    let items = await loadPublicSnapshots(client);
    assert.equal(items.some((item) => item.id === businessArticle.id), false, "draft content must stay private");
    assert.equal(items.some((item) => item.id === policy.id), false, "unpublished policies must stay private");

    await client.query(
      `UPDATE public.platform_admin_cms_content
       SET status = 'published', published_at = now(),
           published_snapshot = jsonb_build_object(
             'id', id::text, 'content_kind', content_kind, 'slug', slug, 'audience', audience,
             'title', title, 'summary', summary, 'body_markdown', body_markdown,
             'visible', visible, 'status', 'published', 'revision_number', revision_number,
             'approved_revision', approved_revision, 'scheduled_at', NULL,
             'effective_at', effective_at, 'expires_at', expires_at, 'sort_order', sort_order
           )
       WHERE id IN ($1, $2)`,
      [businessArticle.id, consumerArticle.id],
    );
    await client.query(
      `UPDATE public.platform_admin_cms_content
       SET approved_revision = revision_number, approved_by = 'cms-integration-test',
           approved_at = now(), status = 'published', published_at = now(),
           published_snapshot = jsonb_build_object(
             'id', id::text, 'content_kind', content_kind, 'slug', slug, 'audience', audience,
             'title', title, 'summary', summary, 'body_markdown', body_markdown,
             'visible', visible, 'status', 'published', 'revision_number', revision_number,
             'approved_revision', revision_number, 'scheduled_at', NULL,
             'effective_at', effective_at, 'expires_at', expires_at, 'sort_order', sort_order
           )
       WHERE id = $1`,
      [policy.id],
    );

    items = await loadPublicSnapshots(client);
    const businessView = forAudience(items, "business");
    const consumerView = forAudience(items, "consumer");
    assert.equal(businessView.some((item) => item.id === businessArticle.id), true);
    assert.equal(businessView.some((item) => item.id === consumerArticle.id), false);
    assert.equal(consumerView.some((item) => item.id === consumerArticle.id), true);
    assert.equal(businessView.some((item) => item.id === policy.id), true);

    await client.query(
      `UPDATE public.platform_admin_cms_content
       SET title = 'Unpublished edit', status = 'draft', revision_number = 2,
           approved_revision = NULL, approved_by = NULL, approved_at = NULL,
           editor_user_id = 'cms-integration-test'
       WHERE id = $1`,
      [policy.id],
    );
    await client.query(
      `INSERT INTO public.platform_admin_cms_revisions
         (content_id, revision_number, change_type, snapshot, editor_user_id)
       VALUES ($1, 2, 'edited', jsonb_build_object('title', 'Unpublished edit'), 'cms-integration-test')`,
      [policy.id],
    );
    items = await loadPublicSnapshots(client);
    const livePolicy = forAudience(items, "business").find((item) => item.id === policy.id);
    assert.equal(livePolicy?.title, "Business privacy policy", "draft edits must not replace the live policy");
    assert.equal(livePolicy?.revision_number, 1);
    const revisions = await client.query(
      "SELECT revision_number FROM public.platform_admin_cms_revisions WHERE content_id = $1 ORDER BY revision_number",
      [policy.id],
    );
    assert.deepEqual(revisions.rows.map((row) => row.revision_number), [1, 2]);
    const restored = await client.query(
      `UPDATE public.platform_admin_cms_content content
       SET title = revision.snapshot->>'title',
           summary = revision.snapshot->>'summary',
           body_markdown = revision.snapshot->>'body_markdown',
           revision_number = 3, status = 'draft', approved_revision = NULL,
           approved_by = NULL, approved_at = NULL
       FROM public.platform_admin_cms_revisions revision
       WHERE content.id = $1 AND revision.content_id = content.id
         AND revision.revision_number = 1
       RETURNING content.title, content.revision_number`,
      [policy.id],
    );
    assert.deepEqual(restored.rows[0], { title: "Business privacy policy", revision_number: 3 });
    await client.query(
      `INSERT INTO public.platform_admin_cms_revisions
         (content_id, revision_number, change_type, snapshot, editor_user_id)
      VALUES ($1, 3, 'restored', jsonb_build_object('title', $2::text), 'cms-integration-test')`,
      [policy.id, restored.rows[0].title],
    );
    const restoredHistory = await client.query(
      "SELECT revision_number, change_type FROM public.platform_admin_cms_revisions WHERE content_id = $1 ORDER BY revision_number",
      [policy.id],
    );
    assert.deepEqual(
      restoredHistory.rows.map((row) => [row.revision_number, row.change_type]),
      [[1, "created"], [2, "edited"], [3, "restored"]],
    );
    assert.equal(
      forAudience(await loadPublicSnapshots(client), "business").find((item) => item.id === policy.id)?.title,
      "Business privacy policy",
      "restoring a draft must not change its currently published snapshot",
    );

    const scheduled = await createContent(
      client, "page", slug("scheduled"), "business", "Scheduled page",
    );
    await client.query(
      `UPDATE public.platform_admin_cms_content
       SET status = 'scheduled', scheduled_at = now() + interval '1 day',
           scheduled_snapshot = jsonb_build_object(
             'id', id::text, 'content_kind', content_kind, 'slug', slug, 'audience', audience,
             'title', title, 'summary', summary, 'body_markdown', body_markdown,
             'visible', visible, 'status', 'scheduled', 'revision_number', revision_number,
             'approved_revision', approved_revision,
             'scheduled_at', scheduled_at, 'effective_at', effective_at, 'expires_at', expires_at,
             'sort_order', sort_order
           )
       WHERE id = $1`,
      [scheduled.id],
    );
    assert.equal(forAudience(await loadPublicSnapshots(client), "business").some(
      (item) => item.id === scheduled.id,
    ), false, "future scheduled content must not be public");
    await client.query(
      "UPDATE public.platform_admin_cms_content SET scheduled_at = now() - interval '1 minute', scheduled_snapshot = jsonb_set(scheduled_snapshot, '{scheduled_at}', to_jsonb((now() - interval '1 minute')::text)) WHERE id = $1",
      [scheduled.id],
    );
    assert.equal(forAudience(await loadPublicSnapshots(client), "business").some(
      (item) => item.id === scheduled.id,
    ), true, "due scheduled content must be public");

    const feedback = await client.query(
      `INSERT INTO public.platform_admin_cms_feedback (content_id, helpful)
       VALUES ($1, true) RETURNING id`,
      [businessArticle.id],
    );
    assert.ok(feedback.rows[0].id);
    const feedbackCount = await client.query(
      "SELECT count(*)::int AS total, count(*) FILTER (WHERE helpful)::int AS helpful FROM public.platform_admin_cms_feedback WHERE content_id = $1",
      [businessArticle.id],
    );
    assert.deepEqual(feedbackCount.rows[0], { total: 1, helpful: 1 });

    const workspace = await client.query(
      `INSERT INTO public.business_workspaces (owner_user_id, name, slug)
       VALUES ('cms-integration-test', 'CMS integration workspace', $1)
       RETURNING id::text`,
      [slug("workspace")],
    );
    const workspaceId = workspace.rows[0].id as string;
    const acceptance = await client.query(
      `INSERT INTO public.platform_admin_cms_policy_acceptances
         (content_id, workspace_id, user_id, policy_revision)
       VALUES ($1, $2, 'cms-integration-test', 1)
       ON CONFLICT (content_id, workspace_id, user_id, policy_revision) DO NOTHING
       RETURNING id`,
      [policy.id, workspaceId],
    );
    const duplicateAcceptance = await client.query(
      `INSERT INTO public.platform_admin_cms_policy_acceptances
         (content_id, workspace_id, user_id, policy_revision)
       VALUES ($1, $2, 'cms-integration-test', 1)
       ON CONFLICT (content_id, workspace_id, user_id, policy_revision) DO NOTHING
       RETURNING id`,
      [policy.id, workspaceId],
    );
    assert.equal(acceptance.rowCount, 1);
    assert.equal(duplicateAcceptance.rowCount, 0, "policy acceptance must be idempotent per revision and user");

    const navigation = await client.query(
      `INSERT INTO public.platform_admin_cms_navigation_links
         (location, audience, label, href, status, created_by, updated_by, published_snapshot)
       VALUES ('footer', 'all', 'Published help link', $1, 'published',
         'cms-integration-test', 'cms-integration-test',
         jsonb_build_object('location', 'footer', 'audience', 'all',
           'group_label', 'Help', 'label', 'Published help link', 'href', $1::text,
           'sort_order', 1, 'visible', true, 'status', 'published'))
       RETURNING id`,
      [`/help/${slug("nav")}`],
    );
    await client.query(
      `UPDATE public.platform_admin_cms_navigation_links
       SET label = 'Unpublished navigation edit', href = $2, status = 'draft'
       WHERE id = $1`,
      [navigation.rows[0].id, `/page/${slug("nav-edit")}`],
    );
    const liveNavigation = await client.query(
      `SELECT COALESCE(published_snapshot, jsonb_build_object(
         'location', location, 'audience', audience, 'label', label,
         'href', href, 'visible', visible, 'status', status
       )) AS link
       FROM public.platform_admin_cms_navigation_links
       WHERE id = $1 AND (published_snapshot IS NOT NULL OR status = 'published')`,
      [navigation.rows[0].id],
    );
    assert.equal(liveNavigation.rows[0].link.label, "Published help link");
    assert.equal(liveNavigation.rows[0].link.href, `/help/${slug("nav")}`);

    const redirect = await client.query(
      `INSERT INTO public.platform_admin_cms_redirects
         (source_path, destination_path, status, created_by, updated_by, published_snapshot)
       VALUES ($1, $2, 'published', 'cms-integration-test', 'cms-integration-test',
         jsonb_build_object('source_path', $1::text, 'destination_path', $2::text,
           'status_code', 301, 'status', 'published'))
       RETURNING id`,
      [`/${slug("old-url")}`, `/page/${slug("new-url")}`],
    );
    await client.query(
      `UPDATE public.platform_admin_cms_redirects
       SET destination_path = $2, status = 'draft' WHERE id = $1`,
      [redirect.rows[0].id, `/page/${slug("unpublished-url")}`],
    );
    const liveRedirect = await client.query(
      `SELECT COALESCE(published_snapshot->>'destination_path', destination_path) AS destination_path
       FROM public.platform_admin_cms_redirects
       WHERE id = $1 AND (published_snapshot IS NOT NULL OR status = 'published')
         AND COALESCE(published_snapshot->>'status', status) = 'published'`,
      [redirect.rows[0].id],
    );
    assert.equal(liveRedirect.rows[0].destination_path, `/page/${slug("new-url")}`);
  } finally {
    if (client) {
      await client.query("ROLLBACK");
      client.release();
    }
    await pool.end();
  }
});
