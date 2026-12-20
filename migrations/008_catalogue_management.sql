DO $$
DECLARE
  missing_tables text[];
BEGIN
  SELECT array_agg(required.table_name)
  INTO missing_tables
  FROM unnest(ARRAY[
    'business_products', 'business_services', 'business_reviews',
    'business_workspaces', 'business_locations_phase4', 'companies',
    'product_variants', 'platform_admin_audit_logs'
  ]) AS required(table_name)
  WHERE to_regclass('public.' || required.table_name) IS NULL;
  IF missing_tables IS NOT NULL THEN
    RAISE EXCEPTION 'Catalogue migration requires existing platform tables: %',
      array_to_string(missing_tables, ', ');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.platform_admin_catalog_categories (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  category_type text NOT NULL CHECK (category_type IN ('business', 'product', 'service')),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 160),
  slug text NOT NULL CHECK (char_length(btrim(slug)) BETWEEN 2 AND 180),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  icon text NOT NULL DEFAULT '' CHECK (char_length(icon) <= 80),
  seo_title text NOT NULL DEFAULT '' CHECK (char_length(seo_title) <= 180),
  seo_description text NOT NULL DEFAULT '' CHECK (char_length(seo_description) <= 320),
  parent_id bigint REFERENCES public.platform_admin_catalog_categories(id) ON DELETE RESTRICT,
  sort_order integer NOT NULL DEFAULT 0,
  visible boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  merged_into_id bigint REFERENCES public.platform_admin_catalog_categories(id) ON DELETE RESTRICT,
  attribute_version integer NOT NULL DEFAULT 0 CHECK (attribute_version >= 0),
  created_by text,
  updated_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (category_type, slug),
  CHECK (parent_id IS NULL OR parent_id <> id),
  CHECK (merged_into_id IS NULL OR merged_into_id <> id)
);
CREATE UNIQUE INDEX IF NOT EXISTS platform_admin_catalog_categories_name_uidx
  ON public.platform_admin_catalog_categories(category_type, lower(name));
CREATE INDEX IF NOT EXISTS platform_admin_catalog_categories_parent_idx
  ON public.platform_admin_catalog_categories(category_type, parent_id, sort_order, name);

CREATE TABLE IF NOT EXISTS public.platform_admin_catalog_category_redirects (
  category_type text NOT NULL CHECK (category_type IN ('business', 'product', 'service')),
  old_slug text NOT NULL CHECK (char_length(btrim(old_slug)) BETWEEN 2 AND 180),
  target_category_id bigint NOT NULL REFERENCES public.platform_admin_catalog_categories(id) ON DELETE RESTRICT,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (category_type, old_slug)
);

CREATE TABLE IF NOT EXISTS public.platform_admin_catalog_category_attribute_versions (
  category_id bigint NOT NULL REFERENCES public.platform_admin_catalog_categories(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  attributes jsonb NOT NULL CHECK (jsonb_typeof(attributes) = 'array'),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (category_id, version)
);

CREATE TABLE IF NOT EXISTS public.platform_admin_catalog_brands (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 160),
  slug text NOT NULL UNIQUE CHECK (char_length(btrim(slug)) BETWEEN 2 AND 180),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  merged_into_id bigint REFERENCES public.platform_admin_catalog_brands(id) ON DELETE RESTRICT,
  created_by text,
  updated_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (merged_into_id IS NULL OR merged_into_id <> id)
);
CREATE UNIQUE INDEX IF NOT EXISTS platform_admin_catalog_brands_name_uidx
  ON public.platform_admin_catalog_brands(lower(name));

ALTER TABLE public.business_products
  ADD COLUMN IF NOT EXISTS admin_listing_status text NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS admin_listing_reason text,
  ADD COLUMN IF NOT EXISTS admin_listing_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS admin_listing_updated_by text,
  ADD COLUMN IF NOT EXISTS admin_category_id bigint,
  ADD COLUMN IF NOT EXISTS brand_id bigint;
ALTER TABLE public.business_services
  ADD COLUMN IF NOT EXISTS admin_listing_status text NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS admin_listing_reason text,
  ADD COLUMN IF NOT EXISTS admin_listing_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS admin_listing_updated_by text,
  ADD COLUMN IF NOT EXISTS admin_category_id bigint;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.business_products'::regclass AND conname = 'business_products_admin_listing_status_check') THEN
    ALTER TABLE public.business_products ADD CONSTRAINT business_products_admin_listing_status_check
      CHECK (admin_listing_status IN ('approved', 'restricted', 'archived'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.business_services'::regclass AND conname = 'business_services_admin_listing_status_check') THEN
    ALTER TABLE public.business_services ADD CONSTRAINT business_services_admin_listing_status_check
      CHECK (admin_listing_status IN ('approved', 'restricted', 'archived'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.business_products'::regclass AND conname = 'business_products_admin_category_fk') THEN
    ALTER TABLE public.business_products ADD CONSTRAINT business_products_admin_category_fk
      FOREIGN KEY (admin_category_id) REFERENCES public.platform_admin_catalog_categories(id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.business_products'::regclass AND conname = 'business_products_admin_brand_fk') THEN
    ALTER TABLE public.business_products ADD CONSTRAINT business_products_admin_brand_fk
      FOREIGN KEY (brand_id) REFERENCES public.platform_admin_catalog_brands(id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.business_services'::regclass AND conname = 'business_services_admin_category_fk') THEN
    ALTER TABLE public.business_services ADD CONSTRAINT business_services_admin_category_fk
      FOREIGN KEY (admin_category_id) REFERENCES public.platform_admin_catalog_categories(id) ON DELETE RESTRICT;
  END IF;
END $$;

INSERT INTO public.platform_admin_catalog_categories (category_type, name, slug)
SELECT DISTINCT source.category_type, btrim(source.name),
       coalesce(nullif(trim(both '-' FROM regexp_replace(lower(btrim(source.name)), '[^a-z0-9]+', '-', 'g')), ''), 'category')
       || '-' || substr(md5(source.category_type || ':' || lower(btrim(source.name))), 1, 8)
FROM (
  SELECT 'business'::text AS category_type, category AS name FROM public.companies
  WHERE nullif(btrim(category), '') IS NOT NULL
  UNION ALL
  SELECT 'product', category FROM public.business_products WHERE nullif(btrim(category), '') IS NOT NULL
  UNION ALL
  SELECT 'service', category FROM public.business_services WHERE nullif(btrim(category), '') IS NOT NULL
) source
ON CONFLICT (category_type, lower(name)) DO NOTHING;

INSERT INTO public.platform_admin_catalog_brands (name, slug)
SELECT DISTINCT btrim(brand),
       coalesce(nullif(trim(both '-' FROM regexp_replace(lower(btrim(brand)), '[^a-z0-9]+', '-', 'g')), ''), 'brand')
       || '-' || substr(md5(lower(btrim(brand))), 1, 8)
FROM public.business_products
WHERE nullif(btrim(brand), '') IS NOT NULL
ON CONFLICT (lower(name)) DO NOTHING;

UPDATE public.business_products product
SET admin_category_id = category.id
FROM public.platform_admin_catalog_categories category
WHERE category.category_type = 'product' AND lower(category.name) = lower(product.category)
  AND product.admin_category_id IS NULL;
UPDATE public.business_services service
SET admin_category_id = category.id
FROM public.platform_admin_catalog_categories category
WHERE category.category_type = 'service' AND lower(category.name) = lower(service.category)
  AND service.admin_category_id IS NULL;
UPDATE public.business_products product
SET brand_id = brand.id
FROM public.platform_admin_catalog_brands brand
WHERE lower(brand.name) = lower(product.brand) AND product.brand_id IS NULL;

CREATE INDEX IF NOT EXISTS business_products_admin_catalog_idx
  ON public.business_products(admin_listing_status, status, category, created_at DESC);
CREATE INDEX IF NOT EXISTS business_products_admin_brand_idx
  ON public.business_products(brand_id) WHERE brand_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS business_products_admin_category_idx
  ON public.business_products(admin_category_id) WHERE admin_category_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS business_services_admin_catalog_idx
  ON public.business_services(admin_listing_status, status, category, created_at DESC);
CREATE INDEX IF NOT EXISTS business_services_admin_category_idx
  ON public.business_services(admin_category_id) WHERE admin_category_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.platform_admin_catalog_listing_merges (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  listing_type text NOT NULL CHECK (listing_type IN ('product', 'service')),
  source_workspace_id bigint NOT NULL REFERENCES public.business_workspaces(id) ON DELETE RESTRICT,
  source_listing_id bigint NOT NULL,
  canonical_workspace_id bigint NOT NULL REFERENCES public.business_workspaces(id) ON DELETE RESTRICT,
  canonical_listing_id bigint NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reverted')),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 5 AND 2000),
  actor_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reverted_by text,
  reverted_at timestamptz,
  CHECK (source_listing_id <> canonical_listing_id),
  CHECK ((status = 'active' AND reverted_at IS NULL) OR (status = 'reverted' AND reverted_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS platform_admin_catalog_listing_merges_active_source_uidx
  ON public.platform_admin_catalog_listing_merges(listing_type, source_workspace_id, source_listing_id)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS platform_admin_catalog_listing_merges_canonical_idx
  ON public.platform_admin_catalog_listing_merges(listing_type, canonical_workspace_id, canonical_listing_id)
  WHERE status = 'active';

CREATE TABLE IF NOT EXISTS public.platform_admin_catalog_reports (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  listing_type text NOT NULL CHECK (listing_type IN ('product', 'service')),
  workspace_id bigint NOT NULL REFERENCES public.business_workspaces(id) ON DELETE RESTRICT,
  listing_id bigint NOT NULL,
  report_type text NOT NULL CHECK (report_type IN (
    'missing_information', 'incorrect_category', 'duplicate', 'misleading_information',
    'inaccurate_listing', 'other'
  )),
  description text NOT NULL CHECK (char_length(btrim(description)) BETWEEN 10 AND 3000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'investigating', 'resolved', 'dismissed')),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  assigned_admin_user_id text,
  resolution_reason text,
  reported_by text NOT NULL DEFAULT 'consumer_public',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_by text,
  resolved_at timestamptz
);
CREATE INDEX IF NOT EXISTS platform_admin_catalog_reports_queue_idx
  ON public.platform_admin_catalog_reports(status, priority, created_at DESC);
CREATE INDEX IF NOT EXISTS platform_admin_catalog_reports_listing_idx
  ON public.platform_admin_catalog_reports(listing_type, workspace_id, listing_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.platform_admin_catalog_audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_user_id text NOT NULL,
  action text NOT NULL CHECK (char_length(action) BETWEEN 2 AND 100),
  resource_type text NOT NULL CHECK (resource_type IN (
    'product', 'service', 'category', 'brand', 'catalog_report', 'catalog_merge'
  )),
  resource_id text NOT NULL,
  reason text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 2000),
  changes jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(changes) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS platform_admin_catalog_audit_events_resource_idx
  ON public.platform_admin_catalog_audit_events(resource_type, resource_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.platform_admin_catalog_history_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Catalogue history is append-only.';
END;
$$;
DROP TRIGGER IF EXISTS platform_admin_catalog_audit_events_immutable
  ON public.platform_admin_catalog_audit_events;
CREATE TRIGGER platform_admin_catalog_audit_events_immutable
  BEFORE UPDATE OR DELETE ON public.platform_admin_catalog_audit_events
  FOR EACH ROW EXECUTE FUNCTION public.platform_admin_catalog_history_immutable();
DROP TRIGGER IF EXISTS platform_admin_catalog_attribute_versions_immutable
  ON public.platform_admin_catalog_category_attribute_versions;
CREATE TRIGGER platform_admin_catalog_attribute_versions_immutable
  BEFORE UPDATE OR DELETE ON public.platform_admin_catalog_category_attribute_versions
  FOR EACH ROW EXECUTE FUNCTION public.platform_admin_catalog_history_immutable();
