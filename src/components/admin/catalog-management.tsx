"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

type Tab = "product" | "service" | "categories" | "brands" | "reports";
type Listing = {
  id: number;
  workspace_id: number;
  name: string;
  description?: string | null;
  images?: string[] | null;
  brand?: string | null;
  model?: string | null;
  sku?: string | null;
  category?: string | null;
  admin_category_id?: number | null;
  brand_id?: number | null;
  admin_category_name?: string | null;
  admin_listing_status: string;
  business_status: string;
  business_name: string;
  admin_listing_reason?: string | null;
  business_slug?: string | null;
  average_rating?: number | null;
  review_count: number;
  location_count: number;
  variant_count?: number;
};
type Category = {
  id: number;
  category_type: string;
  name: string;
  slug: string;
  parent_id: number | null;
  status: string;
  merged_into_id?: number | null;
  visible: boolean;
  description: string;
  icon: string;
  seo_title: string;
  seo_description: string;
  sort_order: number;
  experience_attributes?: string[];
  product_count: number;
  service_count: number;
  business_count: number;
};
type Brand = {
  id: number;
  name: string;
  status: string;
  merged_into_id?: number | null;
  product_count: number;
  possible_duplicate_count: number;
};
type Report = {
  id: number;
  listing_type: string;
  listing_id: number;
  workspace_id: number;
  listing_name: string;
  business_name: string;
  report_type: string;
  description: string;
  status: string;
  priority: string;
};
type Details = {
  listing: Listing & Record<string, unknown>;
  reviews: {
    id: number;
    rating: number;
    title: string;
    body: string;
    created_at: string;
    media?: { url: string; type: string }[];
  }[];
  locations: { id: number; name: string }[];
  variants: { id: number; name: string; sku: string | null }[];
  reports: { id: number; report_type: string; description: string; status: string }[];
  merges: { id: number; status: string; reason: string; canonical_listing_id: number }[];
  possibleDuplicates: {
    id: number;
    workspace_id: number;
    name: string;
    brand?: string | null;
    model?: string | null;
    category?: string | null;
    business_name: string;
  }[];
  activity: { action: string; reason: string; actor_user_id: string; created_at: string }[];
};

interface Props {
  initialTab: "product" | "categories";
  currentAdminUserId: string;
  canExport: boolean;
  canManageListings: boolean;
  canMerge: boolean;
  canManageBrands: boolean;
  canManageCategories: boolean;
  canReadReports: boolean;
  canManageReports: boolean;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const body: unknown = await response.json();
  if (!response.ok) {
    const message = typeof body === "object" && body !== null && "error" in body
      ? String((body as { error: unknown }).error) : "The request could not be completed.";
    throw new Error(message);
  }
  return body as T;
}

function Status({ value }: { value: string }) {
  return <span className={`business-status status-${value.replaceAll("_", "-")}`}>{value.replaceAll("_", " ")}</span>;
}

function safeHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

export function CatalogManagement({
  initialTab,
  currentAdminUserId,
  canExport,
  canManageListings,
  canMerge,
  canManageBrands,
  canManageCategories,
  canReadReports,
  canManageReports,
}: Props) {
  const tabs: { key: Tab; label: string }[] = [
    { key: "product", label: "Products" },
    { key: "service", label: "Services" },
    { key: "categories", label: "Categories" },
    { key: "brands", label: "Brands" },
    ...(canReadReports ? [{ key: "reports" as const, label: "Quality reports" }] : []),
  ];
  const [tab, setTab] = useState<Tab>(initialTab);
  const [listings, setListings] = useState<Listing[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [details, setDetails] = useState<Details | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [brandFilter, setBrandFilter] = useState("");
  const [cityFilter, setCityFilter] = useState("");
  const [editingCategoryId, setEditingCategoryId] = useState<number | null>(null);
  const [mergingCategoryId, setMergingCategoryId] = useState<number | null>(null);
  const [mergingBrandId, setMergingBrandId] = useState<number | null>(null);
  const [newCategoryType, setNewCategoryType] = useState("business");
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    setDetails(null);
    try {
      if (tab === "categories") {
        const result = await requestJson<{ categories: Category[] }>("/api/admin/catalog?view=categories");
        setCategories(result.categories);
      } else if (tab === "brands") {
        const result = await requestJson<{ brands: Brand[] }>("/api/admin/catalog?view=brands");
        setBrands(result.brands);
      } else if (tab === "reports") {
        const result = await requestJson<{ reports: Report[] }>("/api/admin/catalog?view=reports");
        setReports(result.reports);
      } else {
        const params = new URLSearchParams({ type: tab, page: String(page), pageSize: "25" });
        if (query.trim()) params.set("q", query.trim());
        if (status) params.set("status", status);
        if (categoryFilter) params.set("categoryId", categoryFilter);
        if (tab === "product" && brandFilter) params.set("brandId", brandFilter);
        if (cityFilter.trim()) params.set("city", cityFilter.trim());
        const [result, categoryResult, brandResult] = await Promise.all([
          requestJson<{ listings: Listing[]; pagination: { pageCount: number } }>(`/api/admin/catalog?${params}`),
          requestJson<{ categories: Category[] }>("/api/admin/catalog?view=categories"),
          tab === "product"
            ? requestJson<{ brands: Brand[] }>("/api/admin/catalog?view=brands")
            : Promise.resolve({ brands: [] as Brand[] }),
        ]);
        setListings(result.listings);
        setPageCount(result.pagination.pageCount);
        setCategories(categoryResult.categories);
        setBrands(brandResult.brands);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load catalogue records.");
    } finally {
      setLoading(false);
    }
  }, [brandFilter, categoryFilter, cityFilter, page, query, status, tab]);

  useEffect(() => { void load(); }, [load, revision]);

  async function loadDetails(item: Listing) {
    setError("");
    try {
      const result = await requestJson<Details>(
        `/api/admin/catalog?view=details&type=${tab}&id=${item.id}`,
      );
      setDetails(result);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load listing details.");
    }
  }

  async function changeListingStatus(item: Listing, nextStatus: string) {
    if (nextStatus === "restricted" || nextStatus === "archived") {
      if (!window.confirm(`${nextStatus === "restricted" ? "Restrict" : "Archive"} "${item.name}"?`)) return;
    }
    const reason = window.prompt("Enter the required administrative reason (at least 5 characters):")?.trim() || "";
    if (reason.length < 5) {
      setError("A reason of at least five characters is required.");
      return;
    }
    try {
      await requestJson("/api/admin/catalog", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "listing-status", type: tab, id: item.id, status: nextStatus, reason }),
      });
      setNotice(`Listing status changed to ${nextStatus}.`);
      setRevision((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to change listing status.");
    }
  }

  async function mergeListing(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!details) return;
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    if (!window.confirm("Link this duplicate to the canonical listing? Review and purchase references remain on their original listing.")) return;
    try {
      await requestJson("/api/admin/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "merge-listings",
          type: tab,
          sourceWorkspaceId: details.listing.workspace_id,
          sourceId: details.listing.id,
          canonicalWorkspaceId: values.canonicalWorkspaceId,
          canonicalId: values.canonicalId,
          reason: values.reason,
        }),
      });
      setNotice("Duplicate link recorded; original listing and its references were preserved.");
      setRevision((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to record duplicate link.");
    }
  }

  async function linkPossibleDuplicate(candidate: Details["possibleDuplicates"][number]) {
    if (!details) return;
    if (!window.confirm(`Link "${candidate.name}" from ${candidate.business_name} as the canonical listing?`)) return;
    const reason = window.prompt("Enter the duplicate decision reason (at least 5 characters):")?.trim() || "";
    if (reason.length < 5) {
      setError("A reason of at least five characters is required.");
      return;
    }
    try {
      await requestJson("/api/admin/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "merge-listings",
          type: tab,
          sourceWorkspaceId: details.listing.workspace_id,
          sourceId: details.listing.id,
          canonicalWorkspaceId: candidate.workspace_id,
          canonicalId: candidate.id,
          reason,
        }),
      });
      setNotice("Duplicate link recorded; the original listing and its references remain intact.");
      setRevision((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to link duplicate.");
    }
  }

  async function revertListingMerge(mergeId: number) {
    if (!window.confirm("Revert this duplicate link? The original listing will become independently visible again if it is otherwise eligible.")) return;
    const reason = window.prompt("Enter the merge-reversal reason (at least 5 characters):")?.trim() || "";
    if (reason.length < 5) {
      setError("A reason of at least five characters is required.");
      return;
    }
    try {
      await requestJson("/api/admin/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "revert-merge", id: mergeId, reason }),
      });
      setNotice("Duplicate link reverted; original listing and review references remain intact.");
      setRevision((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to revert duplicate link.");
    }
  }

  async function createCategory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form).entries());
    try {
      await requestJson("/api/admin/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "category",
          type: values.type,
          name: values.name,
          slug: values.slug,
          description: values.description,
          icon: values.icon,
          seoTitle: values.seoTitle,
          seoDescription: values.seoDescription,
          sortOrder: Number(values.sortOrder || 0),
          visible: values.visible === "true",
          parentId: values.parentId || null,
          attributes: String(values.attributes || "").split(",").map((value) => value.trim()).filter(Boolean),
        }),
      });
      form.reset();
      setNotice("Category created.");
      setRevision((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to create category.");
    }
  }

  async function createBrand(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form).entries());
    try {
      await requestJson("/api/admin/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "brand", name: values.name, slug: values.slug, description: values.description }),
      });
      form.reset();
      setNotice("Brand created.");
      setRevision((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to create brand.");
    }
  }

  async function saveCategory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form).entries());
    try {
      await requestJson("/api/admin/catalog", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "category-update",
          id: editingCategoryId,
          name: values.name,
          slug: values.slug,
          description: values.description,
          icon: values.icon,
          seoTitle: values.seoTitle,
          seoDescription: values.seoDescription,
          parentId: values.parentId || null,
          sortOrder: Number(values.sortOrder),
          visible: values.visible === "true",
          attributes: String(values.attributes || "").split(",").map((value) => value.trim()).filter(Boolean),
          reason: values.reason,
        }),
      });
      setEditingCategoryId(null);
      setNotice("Category and experience-attribute version updated.");
      setRevision((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update category.");
    }
  }

  async function mergeCategory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form).entries());
    if (!window.confirm("Merge this category? Listings and child categories will be reassigned to the target.")) return;
    try {
      await requestJson("/api/admin/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "merge-category", sourceId: mergingCategoryId, targetId: values.targetId, reason: values.reason }),
      });
      setMergingCategoryId(null);
      setNotice("Category merged; its former slug now redirects to the target.");
      setRevision((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to merge categories.");
    }
  }

  async function mergeBrand(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form).entries());
    if (!window.confirm("Merge this product brand? Existing product brand references will be reassigned.")) return;
    try {
      await requestJson("/api/admin/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "merge-brand", sourceId: mergingBrandId, targetId: values.targetId, reason: values.reason }),
      });
      setMergingBrandId(null);
      setNotice("Brand merged.");
      setRevision((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to merge brands.");
    }
  }

  async function updateClassification(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!details) return;
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    try {
      await requestJson("/api/admin/catalog", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "classification",
          type: tab,
          id: details.listing.id,
          categoryId: values.categoryId || null,
          ...(tab === "product" ? { brandId: values.brandId || null } : {}),
          reason: values.reason,
        }),
      });
      setNotice("Listing classification updated.");
      setRevision((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update listing classification.");
    }
  }

  async function changeReport(report: Report, nextStatus: string) {
    const reason = window.prompt("Enter the decision reason (at least 5 characters):")?.trim() || "";
    if (reason.length < 5) {
      setError("A reason of at least five characters is required.");
      return;
    }
    try {
      await requestJson("/api/admin/catalog", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "report",
          id: report.id,
          status: nextStatus,
          priority: report.priority,
          assignedAdminUserId: currentAdminUserId,
          reason,
        }),
      });
      setNotice(`Report marked ${nextStatus}.`);
      setRevision((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update report.");
    }
  }

  async function changeAdministrativeStatus(kind: "category" | "brand", id: number, statusValue: string) {
    const reason = window.prompt("Enter the required administrative reason:")?.trim() || "";
    if (reason.length < 5) {
      setError("A reason of at least five characters is required.");
      return;
    }
    try {
      await requestJson("/api/admin/catalog", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: kind === "category" ? "category-status" : "brand-status",
          id,
          status: statusValue,
          reason,
        }),
      });
      setNotice(`${kind === "category" ? "Category" : "Brand"} updated.`);
      setRevision((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : `Unable to update ${kind}.`);
    }
  }

  return (
    <section className="admin-catalog">
      <header className="module-header">
        <div>
          <p className="eyebrow">Catalogue administration</p>
          <h1>{tab === "categories" ? "Categories" : tab === "brands" ? "Brands" : tab === "reports" ? "Catalogue quality" : `${tab === "product" ? "Products" : "Services"}`}</h1>
          <p>Manage shared listings without changing business ownership, reviews, or purchase references.</p>
        </div>
        {canExport && (tab === "product" || tab === "service") && (
          <a className="button-secondary" href={`/api/admin/catalog?type=${tab}&export=csv`}>Export CSV</a>
        )}
      </header>

      <nav className="admin-tabs" aria-label="Catalogue sections">
        {tabs.map((item) => (
          <button type="button" key={item.key} aria-current={tab === item.key ? "page" : undefined}
            className={tab === item.key ? "active" : ""} onClick={() => { setTab(item.key); setPage(1); }}>
            {item.label}
          </button>
        ))}
      </nav>

      {notice && <p className="notice" role="status">{notice}</p>}
      {error && <p className="error-message" role="alert">{error}</p>}

      {(tab === "product" || tab === "service") && (
        <div className="admin-catalog-layout">
          <section className="admin-panel">
            <form className="admin-filter-row" onSubmit={(event) => { event.preventDefault(); setPage(1); void load(); }}>
              <label>Search listings
                <input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }}
                  placeholder="Name, brand, model, ID, or business" />
              </label>
              <label>Admin status
                <select value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
                  <option value="">All statuses</option>
                  <option value="approved">Approved</option>
                  <option value="restricted">Restricted</option>
                  <option value="archived">Archived</option>
                </select>
              </label>
              <label>Category
                <select value={categoryFilter} onChange={(event) => { setCategoryFilter(event.target.value); setPage(1); }}>
                  <option value="">All categories</option>
                  {categories.filter((item) => item.category_type === tab && item.status === "active")
                    .map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
              {tab === "product" && <label>Brand
                <select value={brandFilter} onChange={(event) => { setBrandFilter(event.target.value); setPage(1); }}>
                  <option value="">All brands</option>
                  {brands.filter((item) => item.status === "active").map((item) =>
                    <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>}
              <label>Business location
                <input value={cityFilter} onChange={(event) => { setCityFilter(event.target.value); setPage(1); }}
                  placeholder="City or location" />
              </label>
              <button type="submit" className="button-secondary">Search</button>
            </form>
            {loading ? <p role="status">Loading catalogue…</p> : listings.length ? (
              <>
                <div className="admin-table-scroll">
                  <table className="admin-table">
                    <thead><tr><th>Listing</th><th>Business</th><th>Category</th><th>Rating</th><th>Statuses</th><th>Actions</th></tr></thead>
                    <tbody>{listings.map((item) => (
                      <tr key={`${tab}-${item.id}`}>
                        <td><button className="text-link" type="button" onClick={() => void loadDetails(item)}>{item.name}</button>
                          <small>ID {item.id} · workspace {item.workspace_id}</small>
                          {item.brand && <small>{item.brand}{item.model ? ` · ${item.model}` : ""}</small>}
                        </td>
                        <td>{item.business_name}<small>{item.business_slug || "No public profile"}</small></td>
                        <td>{item.admin_category_name || item.category || "Unassigned"}</td>
                        <td>{item.review_count ? `${item.average_rating ?? "—"} / 5 · ${item.review_count}` : "No published reviews"}</td>
                        <td><Status value={item.admin_listing_status}/><small>Business: {item.business_status}</small></td>
                        <td>
                          <button type="button" className="text-link" onClick={() => void loadDetails(item)}>Details</button>
                          {canManageListings && <select aria-label={`Set administrative status for ${item.name}`}
                            value="" onChange={(event) => { if (event.target.value) void changeListingStatus(item, event.target.value); }}>
                            <option value="">Action…</option>
                            <option value="approved">Approve / restore</option>
                            <option value="restricted">Restrict</option>
                            <option value="archived">Archive</option>
                          </select>}
                        </td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
                <div className="pagination">
                  <button type="button" className="button-secondary" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>Previous</button>
                  <span>Page {page} of {pageCount}</span>
                  <button type="button" className="button-secondary" disabled={page >= pageCount} onClick={() => setPage((value) => value + 1)}>Next</button>
                </div>
              </>
            ) : <p className="empty-state">No catalogue listings match these filters.</p>}
          </section>
          {details && (
            <aside className="admin-panel catalog-detail" aria-label="Catalogue listing details">
              <h2>{details.listing.name}</h2>
              <p>{details.listing.business_name} · {details.listing.category || "Category unassigned"}</p>
              <p>{details.listing.description || "No description recorded."}</p>
              <p>Business status: {details.listing.business_status}; admin status: {details.listing.admin_listing_status}</p>
              {details.listing.admin_listing_reason && <p>Last administrative reason: {details.listing.admin_listing_reason}</p>}
              {!!details.listing.images?.length && <section><h3>Product media</h3><ul>
                {details.listing.images.map((image, index) => {
                  const url = safeHttpsUrl(image);
                  return url ? <li key={`${url}-${index}`}><a href={url} target="_blank" rel="noreferrer">Open listing media {index + 1}</a></li> : null;
                })}
              </ul></section>}
              {canManageListings && <form className="catalog-merge-form" onSubmit={(event) => void updateClassification(event)}>
                <h3>Classification</h3>
                <label>Category
                  <select name="categoryId" defaultValue={details.listing.admin_category_id || ""}>
                    <option value="">Unassigned</option>
                    {categories.filter((item) => item.category_type === tab && item.status === "active").map((item) =>
                      <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>
                </label>
                {tab === "product" && <label>Product brand
                  <select name="brandId" defaultValue={details.listing.brand_id || ""}>
                    <option value="">Unassigned</option>
                    {brands.filter((item) => item.status === "active").map((brand) =>
                      <option key={brand.id} value={brand.id}>{brand.name}</option>)}
                  </select>
                </label>}
                <label>Administrative reason<textarea name="reason" required minLength={5} maxLength={2000}/></label>
                <button className="button-secondary" type="submit">Save classification</button>
              </form>}
              {!!details.locations.length && <section><h3>Locations</h3><ul>{details.locations.map((location) => <li key={location.id}>{location.name}</li>)}</ul></section>}
              {!!details.variants.length && <section><h3>Variants</h3><ul>{details.variants.map((variant) => <li key={variant.id}>{variant.name}{variant.sku ? ` · ${variant.sku}` : ""}</li>)}</ul></section>}
              <section><h3>Published reviews ({details.reviews.length})</h3>
                {details.reviews.length ? details.reviews.map((review) => <article key={review.id} className="catalog-review">
                  <strong>{review.rating}/5 · {review.title}</strong><p>{review.body}</p>
                  {!!review.media?.length && <ul>{review.media.map((media, index) => {
                    const url = safeHttpsUrl(media.url);
                    return url ? <li key={`${url}-${index}`}><a href={url} target="_blank" rel="noreferrer">Open review media {index + 1}</a></li> : null;
                  })}</ul>}
                </article>) : <p>No published review records.</p>}
              </section>
              {!!details.reports.length && <section><h3>Quality reports</h3>{details.reports.map((report) =>
                <p key={report.id}>{report.report_type.replaceAll("_", " ")} · {report.status}: {report.description}</p>)}</section>}
              {!!details.merges.length && <section><h3>Duplicate history</h3>{details.merges.map((merge) =>
                <p key={merge.id}>{merge.status} · canonical listing {merge.canonical_listing_id} · {merge.reason}
                  {canMerge && merge.status === "active" && <button className="text-link" type="button" onClick={() => void revertListingMerge(merge.id)}>Revert link</button>}
                </p>)}</section>}
              {!!details.possibleDuplicates.length && <section><h3>Possible duplicates</h3>
                {details.possibleDuplicates.map((candidate) => <article key={`${candidate.workspace_id}-${candidate.id}`} className="catalog-review">
                  <strong>{candidate.name}</strong><p>{candidate.business_name} · ID {candidate.id} · {candidate.brand || candidate.category || "Unclassified"}</p>
                  {canMerge && <button className="text-link" type="button" onClick={() => void linkPossibleDuplicate(candidate)}>Link as canonical</button>}
                </article>)}
              </section>}
              {!!details.activity.length && <section><h3>Administrative activity</h3>{details.activity.map((event, index) =>
                <p key={`${event.created_at}-${index}`}>{event.action} · {event.reason || "No reason recorded"} · {new Date(event.created_at).toLocaleString()}</p>)}</section>}
              {canMerge && (tab === "product" || tab === "service") && (
                <form className="catalog-merge-form" onSubmit={(event) => void mergeListing(event)}>
                  <h3>Link duplicate without deleting records</h3>
                  <label>Canonical workspace ID<input name="canonicalWorkspaceId" required inputMode="numeric"/></label>
                  <label>Canonical listing ID<input name="canonicalId" required inputMode="numeric"/></label>
                  <label>Merge reason<textarea name="reason" required minLength={5} maxLength={2000}/></label>
                  <button className="button-secondary" type="submit">Link duplicate</button>
                </form>
              )}
            </aside>
          )}
        </div>
      )}

      {tab === "categories" && (
        <div className="admin-catalog-layout">
          {canManageCategories && <form className="admin-panel catalog-form" onSubmit={(event) => void createCategory(event)}>
            <h2>Create a category</h2>
            <label>Type<select name="type" value={newCategoryType} onChange={(event) => setNewCategoryType(event.target.value)}>
              <option value="business">Business</option><option value="product">Product</option><option value="service">Service</option></select></label>
            <label>Name<input name="name" required minLength={2} maxLength={160}/></label>
            <label>Slug (optional)<input name="slug" maxLength={180}/></label>
            <label>Parent category<select name="parentId"><option value="">No parent</option>{categories.filter((item) => item.status === "active" && item.category_type === newCategoryType).map((item) =>
              <option key={item.id} value={item.id}>{item.category_type}: {item.name}</option>)}</select></label>
            <label>Description<textarea name="description" maxLength={2000}/></label>
            <label>Icon key<input name="icon" maxLength={80}/></label>
            <label>SEO title<input name="seoTitle" maxLength={180}/></label>
            <label>SEO description<textarea name="seoDescription" maxLength={320}/></label>
            <label>Display order<input name="sortOrder" type="number" defaultValue={0}/></label>
            <label>Public visibility<select name="visible" defaultValue="true"><option value="true">Visible</option><option value="false">Hidden</option></select></label>
            <label>Experience attributes (comma-separated)<input name="attributes" placeholder="Quality, Durability, Value" maxLength={1000}/></label>
            <button type="submit" className="button-primary">Create category</button>
          </form>}
          <section className="admin-panel">
            {loading ? <p role="status">Loading categories…</p> : categories.length ? (
              <div className="admin-table-scroll"><table className="admin-table">
                <thead><tr><th>Type</th><th>Category</th><th>Parent</th><th>Listings</th><th>Status</th><th>Action</th></tr></thead>
                <tbody>{categories.map((item) => (
                  <tr key={item.id}><td>{item.category_type}</td><td>{item.name}<small>{item.slug}</small></td>
                    <td>{categories.find((parent) => parent.id === item.parent_id)?.name || "—"}</td>
                    <td>{item.product_count + item.service_count + item.business_count}</td>
                    <td><Status value={item.status}/></td>
                    <td>{item.merged_into_id ? `Merged into #${item.merged_into_id}` : <>
                      {canManageCategories && <button className="text-link" type="button"
                        onClick={() => void changeAdministrativeStatus("category", item.id, item.status === "active" ? "archived" : "active")}>
                        {item.status === "active" ? "Archive" : "Restore"}</button>}
                      {canManageCategories && <button className="text-link" type="button" onClick={() => setEditingCategoryId(item.id)}>Edit</button>}
                      {canManageCategories && item.status === "active" && <button className="text-link" type="button" onClick={() => setMergingCategoryId(item.id)}>Merge</button>}
                    </>}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            ) : <p className="empty-state">No categories have been configured.</p>}
            {editingCategoryId && (() => {
              const category = categories.find((item) => item.id === editingCategoryId);
              if (!category) return null;
              return <form className="catalog-form catalog-editor" onSubmit={(event) => void saveCategory(event)}>
                <h2>Edit {category.category_type} category</h2>
                <label>Name<input name="name" required minLength={2} maxLength={160} defaultValue={category.name}/></label>
                <label>Slug<input name="slug" required minLength={2} maxLength={180} defaultValue={category.slug}/></label>
                <label>Description<textarea name="description" maxLength={2000} defaultValue={category.description}/></label>
                <label>Icon key<input name="icon" maxLength={80} defaultValue={category.icon}/></label>
                <label>SEO title<input name="seoTitle" maxLength={180} defaultValue={category.seo_title}/></label>
                <label>SEO description<textarea name="seoDescription" maxLength={320} defaultValue={category.seo_description}/></label>
                <label>Parent category<select name="parentId" defaultValue={category.parent_id || ""}>
                  <option value="">No parent</option>{categories.filter((item) => item.category_type === category.category_type && item.status === "active" && item.id !== category.id)
                    .map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
                <label>Display order<input name="sortOrder" type="number" defaultValue={category.sort_order}/></label>
                <label>Public visibility<select name="visible" defaultValue={String(category.visible)}><option value="true">Visible</option><option value="false">Hidden</option></select></label>
                <label>Experience attributes<input name="attributes" defaultValue={(category.experience_attributes || []).join(", ")} placeholder="Quality, Durability, Value"/></label>
                <label>Change reason<textarea name="reason" required minLength={5} maxLength={2000}/></label>
                <button className="button-primary" type="submit">Save category</button>
                <button className="button-secondary" type="button" onClick={() => setEditingCategoryId(null)}>Cancel</button>
              </form>;
            })()}
            {mergingCategoryId && <form className="catalog-form catalog-editor" onSubmit={(event) => void mergeCategory(event)}>
              <h2>Merge category</h2>
              <p>Historical category slug will redirect to the target category.</p>
              <label>Merge into<select name="targetId" required defaultValue="">
                <option value="" disabled>Select target</option>
                {categories.filter((item) => item.status === "active" && item.id !== mergingCategoryId &&
                  item.category_type === categories.find((source) => source.id === mergingCategoryId)?.category_type)
                  .map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select></label>
              <label>Reason<textarea name="reason" required minLength={5} maxLength={2000}/></label>
              <button className="button-primary" type="submit">Merge category</button>
              <button className="button-secondary" type="button" onClick={() => setMergingCategoryId(null)}>Cancel</button>
            </form>}
          </section>
        </div>
      )}

      {tab === "brands" && (
        <div className="admin-catalog-layout">
          {canManageBrands && <form className="admin-panel catalog-form" onSubmit={(event) => void createBrand(event)}>
            <h2>Add product brand</h2>
            <label>Name<input name="name" required minLength={2} maxLength={160}/></label>
            <label>Slug (optional)<input name="slug" maxLength={180}/></label>
            <label>Description<textarea name="description" maxLength={2000}/></label>
            <button type="submit" className="button-primary">Add brand</button>
          </form>}
          <section className="admin-panel">
            {loading ? <p role="status">Loading brands…</p> : brands.length ? (
              <div className="admin-table-scroll"><table className="admin-table">
                <thead><tr><th>Brand</th><th>Products</th><th>Possible duplicates</th><th>Status</th><th>Action</th></tr></thead>
                <tbody>{brands.map((brand) => (
                  <tr key={brand.id}><td>{brand.name}</td><td>{brand.product_count}</td>
                    <td>{brand.possible_duplicate_count || "—"}</td><td><Status value={brand.status}/></td>
                    <td>{brand.merged_into_id ? `Merged into #${brand.merged_into_id}` : <>
                      {canManageBrands && <button className="text-link" type="button"
                        onClick={() => void changeAdministrativeStatus("brand", brand.id, brand.status === "active" ? "archived" : "active")}>
                        {brand.status === "active" ? "Archive" : "Restore"}</button>}
                      {canManageBrands && brand.status === "active" && <button className="text-link" type="button" onClick={() => setMergingBrandId(brand.id)}>Merge</button>}
                    </>}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            ) : <p className="empty-state">No brands are recorded.</p>}
            {mergingBrandId && <form className="catalog-form catalog-editor" onSubmit={(event) => void mergeBrand(event)}>
              <h2>Merge product brand</h2>
              <label>Merge into<select name="targetId" required defaultValue="">
                <option value="" disabled>Select target</option>
                {brands.filter((brand) => brand.status === "active" && brand.id !== mergingBrandId)
                  .map((brand) => <option key={brand.id} value={brand.id}>{brand.name}</option>)}
              </select></label>
              <label>Reason<textarea name="reason" required minLength={5} maxLength={2000}/></label>
              <button className="button-primary" type="submit">Merge brand</button>
              <button className="button-secondary" type="button" onClick={() => setMergingBrandId(null)}>Cancel</button>
            </form>}
          </section>
        </div>
      )}

      {tab === "reports" && (
        <section className="admin-panel">
          {loading ? <p role="status">Loading quality reports…</p> : reports.length ? (
            <div className="admin-table-scroll"><table className="admin-table">
              <thead><tr><th>Listing</th><th>Business</th><th>Issue</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>{reports.map((report) => (
                <tr key={report.id}><td>{report.listing_name}<small>{report.listing_type} #{report.listing_id}</small></td>
                  <td>{report.business_name}</td><td>{report.report_type.replaceAll("_", " ")}<small>{report.description}</small></td>
                  <td><Status value={report.status}/></td>
                  <td>{canManageReports && <>
                    <button className="text-link" type="button" onClick={() => void changeReport(report, "investigating")}>Investigate</button>
                    <button className="text-link" type="button" onClick={() => void changeReport(report, "resolved")}>Resolve</button>
                    <button className="text-link" type="button" onClick={() => void changeReport(report, "dismissed")}>Dismiss</button>
                  </>}</td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : <p className="empty-state">No catalogue quality reports.</p>}
        </section>
      )}
    </section>
  );
}
