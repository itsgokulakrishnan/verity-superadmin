import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";

const expectedHost = "ep-sweet-rice-bebkkoz6.c-9.us-east-2.aws.neon.tech";
const expectedBranchId = "br-falling-frog-be8oqcyu";

test("catalogue synchronization, merge history, category versions, and visibility", {
  skip: process.env.CATALOGUE_INTEGRATION !== "1",
}, async () => {
  const connectionString = process.env.DATABASE_URL_UNPOOLED;
  assert.ok(connectionString, "DATABASE_URL_UNPOOLED is required");
  assert.equal(new URL(connectionString).hostname, expectedHost, "Only the authorized development endpoint may be used");

  const pool = new Pool({ connectionString, max: 1 });
  const client = await pool.connect();
  const suffix = `${Date.now()}-${process.pid}`;
  try {
    const identity = await client.query(
      `SELECT current_database() AS database, current_setting('neon.branch_id', true) AS branch_id`,
    );
    assert.equal(identity.rows[0].database, "neondb");
    assert.equal(identity.rows[0].branch_id, expectedBranchId);
    await client.query("BEGIN");

    const workspaceIds: string[] = [];
    for (const label of ["source", "canonical"]) {
      const workspace = await client.query(
        `INSERT INTO public.business_workspaces (owner_user_id, name, slug)
         VALUES ($1, $2, $3) RETURNING id`,
        [`catalogue-${label}-${suffix}`, `Catalogue ${label} test`, `catalogue-${label}-${suffix}`],
      );
      workspaceIds.push(String(workspace.rows[0].id));
      await client.query(
        `INSERT INTO public.companies
           (name, slug, domain, category, location, city, mark, description, workspace_id, is_sample, listing_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, false, 'published')`,
        [
          `Catalogue ${label} business ${suffix}`,
          `catalogue-${label}-${suffix}`,
          `catalogue-${label}-${suffix}.example.test`,
          "Catalogue tests",
          "Test location",
          "Test city",
          "CT",
          "Temporary catalogue integration fixture.",
          workspaceIds[label === "source" ? 0 : 1],
        ],
      );
    }

    const parent = await client.query(
      `INSERT INTO public.platform_admin_catalog_categories
         (category_type, name, slug, created_by)
       VALUES ('product', $1, $2, 'catalogue-integration-test') RETURNING id`,
      [`Test products ${suffix}`, `test-products-${suffix}`],
    );
    const child = await client.query(
      `INSERT INTO public.platform_admin_catalog_categories
         (category_type, name, slug, parent_id, created_by)
       VALUES ('product', $1, $2, $3, 'catalogue-integration-test') RETURNING id`,
      [`Test subcategory ${suffix}`, `test-subcategory-${suffix}`, parent.rows[0].id],
    );
    await client.query(
      `INSERT INTO public.platform_admin_catalog_category_attribute_versions
         (category_id, version, attributes, created_by)
       VALUES ($1, 1, '["Quality","Durability"]'::jsonb, 'catalogue-integration-test')`,
      [child.rows[0].id],
    );
    await client.query(
      "UPDATE public.platform_admin_catalog_categories SET attribute_version = 1 WHERE id = $1",
      [child.rows[0].id],
    );
    const hierarchy = await client.query(
      "SELECT parent_id FROM public.platform_admin_catalog_categories WHERE id = $1",
      [child.rows[0].id],
    );
    assert.equal(String(hierarchy.rows[0].parent_id), String(parent.rows[0].id));

    await client.query("SAVEPOINT immutable_attribute_history");
    await assert.rejects(
      client.query(
        `UPDATE public.platform_admin_catalog_category_attribute_versions
         SET attributes = '["changed"]'::jsonb WHERE category_id = $1 AND version = 1`,
        [child.rows[0].id],
      ),
      /append-only/i,
    );
    await client.query("ROLLBACK TO SAVEPOINT immutable_attribute_history");

    const brand = await client.query(
      `INSERT INTO public.platform_admin_catalog_brands (name, slug, created_by)
       VALUES ($1, $2, 'catalogue-integration-test') RETURNING id`,
      [`Test brand ${suffix}`, `test-brand-${suffix}`],
    );
    const source = await client.query(
      `INSERT INTO public.business_products
         (workspace_id, name, brand, model, category, status, admin_category_id, brand_id)
       VALUES ($1, $2, $3, 'model-x', $4, 'active', $5, $6) RETURNING id`,
      [workspaceIds[0], `Test product ${suffix}`, `Test brand ${suffix}`, `Test products ${suffix}`, child.rows[0].id, brand.rows[0].id],
    );
    const canonical = await client.query(
      `INSERT INTO public.business_products
         (workspace_id, name, brand, model, category, status, admin_category_id, brand_id)
       VALUES ($1, $2, $3, 'model-x', $4, 'active', $5, $6) RETURNING id`,
      [workspaceIds[1], `Test product ${suffix}`, `Test brand ${suffix}`, `Test products ${suffix}`, child.rows[0].id, brand.rows[0].id],
    );
    await client.query(
      `INSERT INTO public.business_reviews (workspace_id, product_id, rating, title, body, status)
       VALUES ($1, $2, 5, 'Source review', 'Source review stays attached to its original listing.', 'published'),
              ($3, $4, 3, 'Canonical review', 'Canonical listing review.', 'published')`,
      [workspaceIds[0], source.rows[0].id, workspaceIds[1], canonical.rows[0].id],
    );
    await client.query(
      `INSERT INTO public.platform_admin_catalog_listing_merges
         (listing_type, source_workspace_id, source_listing_id, canonical_workspace_id,
          canonical_listing_id, reason, actor_user_id)
       VALUES ('product', $1, $2, $3, $4, 'Duplicate catalogue test link', 'catalogue-integration-test')`,
      [workspaceIds[0], source.rows[0].id, workspaceIds[1], canonical.rows[0].id],
    );

    const publicCanonical = await client.query(
      `SELECT product.id,
              count(review.id)::int AS review_count,
              round(avg(review.rating)::numeric, 2) AS average_rating
       FROM public.business_products product
       JOIN public.business_workspaces workspace ON workspace.id = product.workspace_id AND workspace.status = 'active'
       JOIN public.companies company ON company.workspace_id = workspace.id
         AND company.listing_status = 'published' AND company.is_sample = false
       LEFT JOIN public.business_reviews review
         ON ((review.workspace_id = product.workspace_id AND review.product_id = product.id)
           OR EXISTS (
             SELECT 1 FROM public.platform_admin_catalog_listing_merges merge
             WHERE merge.status = 'active' AND merge.listing_type = 'product'
               AND merge.canonical_workspace_id = product.workspace_id AND merge.canonical_listing_id = product.id
               AND merge.source_workspace_id = review.workspace_id AND merge.source_listing_id = review.product_id
           ))
         AND review.status = 'published' AND review.moderation_status = 'published'
       WHERE product.id = $1 AND product.status = 'active' AND product.admin_listing_status = 'approved'
         AND NOT EXISTS (
           SELECT 1 FROM public.platform_admin_catalog_listing_merges merge
           WHERE merge.status = 'active' AND merge.listing_type = 'product'
             AND merge.source_workspace_id = product.workspace_id AND merge.source_listing_id = product.id
         )
       GROUP BY product.id`,
      [canonical.rows[0].id],
    );
    assert.equal(publicCanonical.rowCount, 1);
    assert.equal(publicCanonical.rows[0].review_count, 2);
    assert.equal(Number(publicCanonical.rows[0].average_rating), 4);
    await client.query(
      "UPDATE public.business_products SET admin_listing_status = 'restricted' WHERE id = $1",
      [canonical.rows[0].id],
    );
    const restrictedVisibility = await client.query(
      `SELECT count(*)::int AS visible_count FROM public.business_products
       WHERE id = $1 AND status = 'active' AND admin_listing_status = 'approved'`,
      [canonical.rows[0].id],
    );
    const retainedReviews = await client.query(
      `SELECT count(*)::int AS review_count FROM public.business_reviews
       WHERE (workspace_id = $1 AND product_id = $2) OR (workspace_id = $3 AND product_id = $4)`,
      [workspaceIds[0], source.rows[0].id, workspaceIds[1], canonical.rows[0].id],
    );
    assert.equal(restrictedVisibility.rows[0].visible_count, 0);
    assert.equal(retainedReviews.rows[0].review_count, 2);
    await client.query(
      "UPDATE public.business_products SET admin_listing_status = 'approved' WHERE id = $1",
      [canonical.rows[0].id],
    );

    const sourceVisibility = await client.query(
      `SELECT count(*)::int AS visible_count FROM public.business_products
       WHERE id = $1 AND admin_listing_status = 'approved'
         AND NOT EXISTS (
           SELECT 1 FROM public.platform_admin_catalog_listing_merges merge
           WHERE merge.status = 'active' AND merge.listing_type = 'product'
             AND merge.source_workspace_id = business_products.workspace_id
             AND merge.source_listing_id = business_products.id
         )`,
      [source.rows[0].id],
    );
    assert.equal(sourceVisibility.rows[0].visible_count, 0);

    const serviceCategory = await client.query(
      `INSERT INTO public.platform_admin_catalog_categories
         (category_type, name, slug, created_by)
       VALUES ('service', $1, $2, 'catalogue-integration-test') RETURNING id`,
      [`Test services ${suffix}`, `test-services-${suffix}`],
    );
    const sourceService = await client.query(
      `INSERT INTO public.business_services
         (workspace_id, name, description, category, status, admin_category_id)
       VALUES ($1, $2, 'Temporary service fixture.', $3, 'active', $4) RETURNING id`,
      [workspaceIds[0], `Test service ${suffix}`, `Test services ${suffix}`, serviceCategory.rows[0].id],
    );
    const canonicalService = await client.query(
      `INSERT INTO public.business_services
         (workspace_id, name, description, category, status, admin_category_id)
       VALUES ($1, $2, 'Temporary service fixture.', $3, 'active', $4) RETURNING id`,
      [workspaceIds[1], `Test service ${suffix}`, `Test services ${suffix}`, serviceCategory.rows[0].id],
    );
    await client.query(
      `INSERT INTO public.business_reviews (workspace_id, service_id, rating, title, body, status)
       VALUES ($1, $2, 4, 'Source service review', 'Source service review remains attached.', 'published'),
              ($3, $4, 2, 'Canonical service review', 'Canonical service review.', 'published')`,
      [workspaceIds[0], sourceService.rows[0].id, workspaceIds[1], canonicalService.rows[0].id],
    );
    await client.query(
      `INSERT INTO public.platform_admin_catalog_listing_merges
         (listing_type, source_workspace_id, source_listing_id, canonical_workspace_id,
          canonical_listing_id, reason, actor_user_id)
       VALUES ('service', $1, $2, $3, $4, 'Duplicate service test link', 'catalogue-integration-test')`,
      [workspaceIds[0], sourceService.rows[0].id, workspaceIds[1], canonicalService.rows[0].id],
    );
    const publicService = await client.query(
      `SELECT count(review.id)::int AS review_count,
              round(avg(review.rating)::numeric, 2) AS average_rating
       FROM public.business_services service
       JOIN public.business_workspaces workspace ON workspace.id = service.workspace_id AND workspace.status = 'active'
       JOIN public.companies company ON company.workspace_id = workspace.id
         AND company.listing_status = 'published' AND company.is_sample = false
       LEFT JOIN public.business_reviews review
         ON ((review.workspace_id = service.workspace_id AND review.service_id = service.id)
           OR EXISTS (
             SELECT 1 FROM public.platform_admin_catalog_listing_merges merge
             WHERE merge.status = 'active' AND merge.listing_type = 'service'
               AND merge.canonical_workspace_id = service.workspace_id AND merge.canonical_listing_id = service.id
               AND merge.source_workspace_id = review.workspace_id AND merge.source_listing_id = review.service_id
           ))
         AND review.status = 'published' AND review.moderation_status = 'published'
       WHERE service.id = $1 AND service.status = 'active' AND service.admin_listing_status = 'approved'
         AND NOT EXISTS (
           SELECT 1 FROM public.platform_admin_catalog_listing_merges merge
           WHERE merge.status = 'active' AND merge.listing_type = 'service'
             AND merge.source_workspace_id = service.workspace_id AND merge.source_listing_id = service.id
         )`,
      [canonicalService.rows[0].id],
    );
    assert.equal(publicService.rows[0].review_count, 2);
    assert.equal(Number(publicService.rows[0].average_rating), 3);

    await client.query(
      `INSERT INTO public.platform_admin_catalog_category_redirects
         (category_type, old_slug, target_category_id, created_by)
       VALUES ('product', $1, $2, 'catalogue-integration-test')`,
      [`old-products-${suffix}`, parent.rows[0].id],
    );
    const redirected = await client.query(
      `SELECT category.name FROM public.platform_admin_catalog_category_redirects redirect
       JOIN public.platform_admin_catalog_categories category ON category.id = redirect.target_category_id
       WHERE redirect.category_type = 'product' AND redirect.old_slug = $1`,
      [`old-products-${suffix}`],
    );
    assert.equal(redirected.rows[0].name, `Test products ${suffix}`);

    await client.query("ROLLBACK");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
});
