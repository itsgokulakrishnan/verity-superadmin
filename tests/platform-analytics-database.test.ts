import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import { csvCell } from "../src/lib/admin/business-domain";
import { hasAdminPermission } from "../src/lib/admin/permissions";
import {
  flattenAnalytics,
  getPlatformAnalytics,
} from "../src/lib/admin/platform-analytics";
import {
  assertDevelopmentDatabaseBranch,
  getDevelopmentDatabaseConnections,
} from "../scripts/development-database-target.mjs";

const expectedHost = "ep-sweet-rice-bebkkoz6.c-9.us-east-2.aws.neon.tech";
const expectedBranchId = "br-falling-frog-be8oqcyu";

test("analytics permissions separate reads, report management, and exports", () => {
  assert.equal(hasAdminPermission("analyst", "analytics.read"), true);
  assert.equal(hasAdminPermission("analyst", "analytics.reports.read"), true);
  assert.equal(hasAdminPermission("analyst", "analytics.reports.manage"), true);
  assert.equal(hasAdminPermission("analyst", "analytics.export"), true);
  assert.equal(hasAdminPermission("support_agent", "analytics.read"), false);
  assert.equal(hasAdminPermission("support_agent", "analytics.reports.read"), false);
  assert.equal(hasAdminPermission("finance_manager", "analytics.export"), false);
});

test("analytics CSV values are escaped against spreadsheet formula execution", () => {
  assert.equal(csvCell("=HYPERLINK(\"https://example.test\")"), "\"'=HYPERLINK(\"\"https://example.test\"\")\"");
  assert.equal(csvCell("  +2"), "\"'  +2\"");
});

test("analytics aggregates real consumer and business records, period filters, and report history", {
  skip: process.env.PLATFORM_ANALYTICS_INTEGRATION !== "1",
}, async () => {
  const { directConnectionString } = getDevelopmentDatabaseConnections(process.env);
  assert.equal(new URL(directConnectionString).hostname, expectedHost);

  const pool = new Pool({ connectionString: directConnectionString, max: 2 });
  await assertDevelopmentDatabaseBranch(pool);
  const client = await pool.connect();
  const suffix = `${Date.now()}-${process.pid}`;
  let inTransaction = false;
  try {
    const identity = await client.query(
      `SELECT current_database() AS database, current_setting('neon.branch_id', true) AS branch_id,
              (now() AT TIME ZONE 'UTC')::date::text AS today`,
    );
    assert.equal(identity.rows[0].database, "neondb");
    assert.equal(identity.rows[0].branch_id, expectedBranchId);
    const today = identity.rows[0].today as string;
    const range = { from: today, to: today };

    await client.query("BEGIN");
    inTransaction = true;
    const before = await getPlatformAnalytics(range, client);

    const workspace = await client.query(
      `INSERT INTO public.business_workspaces (owner_user_id, name, slug)
       VALUES ($1, $2, $3) RETURNING id`,
      [`analytics-test-${suffix}`, `Analytics Test ${suffix}`, `analytics-test-${suffix}`],
    );
    const workspaceId = String(workspace.rows[0].id);
    const userId = `analytics-consumer-${suffix}`;
    const slug = `analytics-company-${suffix}`;
    await client.query(
      `INSERT INTO public.companies
         (name, slug, domain, category, location, city, mark, description,
          workspace_id, is_sample, listing_status)
       VALUES ($1, $2, $3, 'Analytics tests', 'Test location', 'Test city',
               'AT', 'Temporary analytics integration fixture.', $4, false, 'published')`,
      [`Analytics Company ${suffix}`, slug, `${slug}.example.test`, workspaceId],
    );
    await client.query(
      `INSERT INTO public.consumer_user_profiles (user_id, display_name)
       VALUES ($1, 'Analytics Test Consumer')`,
      [userId],
    );
    const product = await client.query(
      `INSERT INTO public.business_products
         (workspace_id, name, status, admin_listing_status)
       VALUES ($1, $2, 'active', 'approved') RETURNING id`,
      [workspaceId, `Analytics test product ${suffix}`],
    );
    const service = await client.query(
      `INSERT INTO public.business_services
         (workspace_id, name, status, admin_listing_status)
       VALUES ($1, $2, 'active', 'approved') RETURNING id`,
      [workspaceId, `Analytics test service ${suffix}`],
    );
    await client.query(
      `INSERT INTO public.reviews
         (company_slug, reviewer_name, rating, title, body, reviewer_user_id,
          verification_status, moderation_status)
       VALUES ($1, 'Analytics Test Consumer', 5, 'Analytics test review',
               'Temporary review for database-backed analytics testing.',
               $2, 'verified', 'published')`,
      [slug, userId],
    );
    const businessReview = await client.query(
      `INSERT INTO public.business_reviews
         (workspace_id, product_id, rating, title, body, category, is_verified, status, moderation_status)
       VALUES ($1, $2, 5, 'Analytics business review',
               'Temporary business review for analytics integration testing.',
               'Analytics tests', true, 'published', 'published')
       RETURNING id`,
      [workspaceId, product.rows[0].id],
    );
    await client.query(
      `INSERT INTO public.review_responses
         (workspace_id, business_review_id, author_user_id, body, status, moderation_status)
       VALUES ($1, $2, $3, 'Analytics test response.', 'published', 'published')`,
      [workspaceId, businessReview.rows[0].id, `analytics-test-${suffix}`],
    );
    await client.query(
      `INSERT INTO public.business_reviews
         (workspace_id, service_id, rating, title, body, category, is_verified, status, moderation_status)
       VALUES ($1, $2, 4, 'Analytics service review',
               'Temporary service review for analytics integration testing.',
               'Analytics tests', true, 'published', 'published')`,
      [workspaceId, service.rows[0].id],
    );

    const after = await getPlatformAnalytics(range, client);
    assert.equal(after.metrics.businesses.registered.value, (before.metrics.businesses.registered.value ?? 0) + 1);
    assert.equal(after.metrics.businesses.active.value, (before.metrics.businesses.active.value ?? 0) + 1);
    assert.equal(after.metrics.customers.registered.value, (before.metrics.customers.registered.value ?? 0) + 1);
    assert.equal(after.metrics.reviews.published.value, (before.metrics.reviews.published.value ?? 0) + 3);
    assert.equal(after.metrics.reviews.newPublished.value, (before.metrics.reviews.newPublished.value ?? 0) + 3);
    assert.equal(after.metrics.reviews.verifiedPublished.value, (before.metrics.reviews.verifiedPublished.value ?? 0) + 3);
    assert.equal(after.metrics.reviews.productPublished.value, (before.metrics.reviews.productPublished.value ?? 0) + 1);
    assert.equal(after.metrics.reviews.servicePublished.value, (before.metrics.reviews.servicePublished.value ?? 0) + 1);
    assert.equal(after.metrics.reviews.respondedBusinessReviews.value, (before.metrics.reviews.respondedBusinessReviews.value ?? 0) + 1);
    assert.equal(after.metrics.catalogue.products.value, (before.metrics.catalogue.products.value ?? 0) + 1);
    assert.equal(after.metrics.catalogue.services.value, (before.metrics.catalogue.services.value ?? 0) + 1);
    assert.equal(after.comparisons.customersNew.current, (before.comparisons.customersNew.current ?? 0) + 1);
    assert.equal(after.comparisons.businessesNew.current, (before.comparisons.businessesNew.current ?? 0) + 1);
    assert.equal(after.comparisons.reviewsNew.current, (before.comparisons.reviewsNew.current ?? 0) + 3);

    const previousDay = new Date(`${today}T00:00:00.000Z`);
    previousDay.setUTCDate(previousDay.getUTCDate() - 1);
    const previousRange = {
      from: previousDay.toISOString().slice(0, 10),
      to: previousDay.toISOString().slice(0, 10),
    };
    const previousData = await getPlatformAnalytics(previousRange, client);
    assert.equal(previousData.metrics.customers.newRegistrations.value, before.comparisons.customersNew.previous);
    assert.equal(previousData.metrics.businesses.newRegistrations.value, before.comparisons.businessesNew.previous);
    assert.equal(previousData.metrics.reviews.newPublished.value, before.comparisons.reviewsNew.previous);

    const reviewReport = flattenAnalytics(after, "reviews");
    assert.ok(reviewReport.some((row) => row.metric === "reviews.published" && row.value === after.metrics.reviews.published.value));
    assert.ok(!reviewReport.some((row) => row.metric.startsWith("customers.")));

    const saved = await client.query(
      `INSERT INTO public.platform_admin_saved_reports
         (admin_user_id, name, report_key, filters)
       VALUES ($1, $2, 'reviews', $3::jsonb)
       ON CONFLICT (admin_user_id, lower(name))
       DO UPDATE SET report_key = EXCLUDED.report_key,
                     filters = EXCLUDED.filters,
                     updated_at = now()
       RETURNING id::text AS id, report_key`,
      [`analytics-admin-${suffix}`, `Review report ${suffix}`, JSON.stringify(range)],
    );
    const overwritten = await client.query(
      `INSERT INTO public.platform_admin_saved_reports
         (admin_user_id, name, report_key, filters)
       VALUES ($1, $2, 'platform', $3::jsonb)
       ON CONFLICT (admin_user_id, lower(name))
       DO UPDATE SET report_key = EXCLUDED.report_key,
                     filters = EXCLUDED.filters,
                     updated_at = now()
       RETURNING id::text AS id, report_key`,
      [`analytics-admin-${suffix}`, `review report ${suffix}`, JSON.stringify(range)],
    );
    await client.query(
      `INSERT INTO public.platform_admin_report_runs
         (admin_user_id, report_key, output_format, record_count, filters)
       VALUES ($1, 'reviews', 'csv', $2, $3::jsonb)`,
      [`analytics-admin-${suffix}`, reviewReport.length, JSON.stringify(range)],
    );
    const history = await client.query(
      `SELECT count(*)::int AS runs
       FROM public.platform_admin_report_runs
       WHERE admin_user_id = $1 AND report_key = 'reviews'`,
      [`analytics-admin-${suffix}`],
    );
    assert.ok(saved.rows[0].id);
    assert.equal(overwritten.rows[0].id, saved.rows[0].id);
    assert.equal(overwritten.rows[0].report_key, "platform");
    assert.equal(history.rows[0].runs, 1);
  } finally {
    if (inTransaction) await client.query("ROLLBACK");
    client.release();
    await pool.end();
  }
});
