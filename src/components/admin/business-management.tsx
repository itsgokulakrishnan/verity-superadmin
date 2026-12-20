"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Download, Plus, Search, ShieldCheck } from "lucide-react";

interface BusinessRow {
  id: string;
  slug: string;
  name: string;
  website: string;
  category: string;
  city: string;
  location: string;
  rating: number;
  reviewCount: number;
  claimed: boolean;
  verified: boolean;
  listingStatus: string;
  accountStatus: string;
  createdAt: string | null;
  workspaceId: string | null;
  assignedAdminUserId: string | null;
  priority: string;
  possibleDuplicateCount: number;
}

interface DirectoryResponse {
  businesses: BusinessRow[];
  categories: string[];
  pagination: { page: number; pageSize: number; total: number; pageCount: number };
}

interface BusinessDetails {
  business: BusinessRow & {
    businessEmail: string | null;
    gstin: string | null;
    verificationExpiresAt: string | null;
    description: string;
    workspaceName: string | null;
    ownerUserId: string | null;
    team?: unknown[];
    publicProfileUrl: string | null;
    businessDashboardUrl: string | null;
    publicProfile: Record<string, unknown>;
  };
  team: Record<string, unknown>[];
  locations: Record<string, unknown>[];
  products: Record<string, unknown>[];
  services: Record<string, unknown>[];
  reviews: Record<string, unknown>[];
  verificationRequests: Record<string, unknown>[];
  claims: Record<string, unknown>[];
  claimHistory: Record<string, unknown>[];
  verificationHistory: Record<string, unknown>[];
  disputes: Record<string, unknown>[];
  supportRequests: Record<string, unknown>[];
  notes: Record<string, unknown>[];
  activity: Record<string, unknown>[];
  appeals: Record<string, unknown>[];
  restrictions: Record<string, unknown>[];
  subscription: Record<string, unknown> | null;
  billing: Record<string, unknown>[];
  evidence: Record<string, unknown>[];
  evidenceStorageAvailable: boolean;
  privateEvidenceNote: string;
}

interface Props {
  slug?: string;
  canManageListings: boolean;
  canManageAccounts: boolean;
  canManageNotes: boolean;
  canAssign: boolean;
  canMerge: boolean;
  canExport: boolean;
  canManageClaims: boolean;
  canManageVerification: boolean;
  canReadEvidence: boolean;
  canReviewEvidence: boolean;
  canManageCategories: boolean;
}

async function responseJson<T>(response: Response): Promise<T> {
  const body: unknown = await response.json();
  if (!response.ok) {
    const message = typeof body === "object" && body !== null && "error" in body
      ? String((body as { error: unknown }).error)
      : "The request could not be completed.";
    throw new Error(message);
  }
  return body as T;
}

function Status({ value }: { value: string }) {
  const status = value.replaceAll("_", " ");
  return <span className={`business-status status-${value.replaceAll("_", "-")}`}>{status}</span>;
}

export function BusinessManagement({
  slug,
  canManageListings,
  canManageAccounts,
  canManageNotes,
  canAssign,
  canMerge,
  canExport,
  canManageClaims,
  canManageVerification,
  canReadEvidence,
  canReviewEvidence,
  canManageCategories,
}: Props) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queue = searchParams.get("queue") || "";
  const [query, setQuery] = useState(searchParams.get("q") || "");
  const [filters, setFilters] = useState({
    category: searchParams.get("category") || "",
    location: searchParams.get("location") || "",
    accountStatus: searchParams.get("accountStatus") || "",
    listingStatus: searchParams.get("listingStatus") || "",
    verified: searchParams.get("verified") || "",
    subscription: searchParams.get("subscription") || "",
    from: searchParams.get("from") || "",
    to: searchParams.get("to") || "",
  });
  const [page, setPage] = useState(Number(searchParams.get("page") || 1));
  const [directory, setDirectory] = useState<DirectoryResponse | null>(null);
  const [details, setDetails] = useState<BusinessDetails | null>(null);
  const [queueItems, setQueueItems] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [createForm, setCreateForm] = useState({
    name: "", website: "", category: "", city: "", location: "",
    businessEmail: "", gstin: "", description: "", reason: "",
  });
  const [note, setNote] = useState("");
  const [editForm, setEditForm] = useState({
    name: "", website: "", category: "", city: "", location: "",
    businessEmail: "", description: "", reason: "",
  });

  const filterQuery = useMemo(() => {
    const params = new URLSearchParams();
    if (query.trim()) params.set("q", query.trim());
    for (const [key, value] of Object.entries(filters)) {
      if (value) params.set(key, value);
    }
    params.set("page", String(page));
    params.set("pageSize", "25");
    return params.toString();
  }, [filters, page, query]);

  const loadDirectory = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await responseJson<DirectoryResponse>(
        await fetch(`/api/admin/businesses?${filterQuery}`, { cache: "no-store" }),
      );
      setDirectory(result);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load businesses.");
    } finally {
      setLoading(false);
    }
  }, [filterQuery]);

  const loadDetails = useCallback(async () => {
    if (!slug) return;
    setLoading(true);
    setError("");
    try {
      setDetails(await responseJson<BusinessDetails>(
        await fetch(`/api/admin/businesses/${encodeURIComponent(slug)}`, { cache: "no-store" }),
      ));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load business details.");
    } finally {
      setLoading(false);
    }
  }, [slug]);

  const loadQueue = useCallback(async () => {
    const sources: Record<string, { url: string; key: string }> = {
      requests: { url: "/api/admin/business-listing-requests", key: "requests" },
      claims: { url: "/api/admin/business-claims", key: "claims" },
      verification: { url: "/api/admin/business-verifications", key: "verifications" },
      appeals: { url: "/api/admin/business-appeals", key: "appeals" },
    };
    const source = sources[queue];
    if (!source) {
      setQueueItems([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const result = await responseJson<Record<string, unknown>>(
        await fetch(source.url, { cache: "no-store" }),
      );
      setQueueItems(Array.isArray(result[source.key]) ? result[source.key] as Record<string, unknown>[] : []);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load the review queue.");
    } finally {
      setLoading(false);
    }
  }, [queue]);

  useEffect(() => {
    if (slug) void loadDetails();
    else if (queue) void loadQueue();
    else void loadDirectory();
  }, [loadDetails, loadDirectory, loadQueue, queue, slug]);

  async function createBusiness(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setNotice("");
    try {
      const result = await responseJson<{ business: { slug: string } }>(
        await fetch("/api/admin/businesses", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(createForm),
        }),
      );
      setCreating(false);
      setCreateForm({ name: "", website: "", category: "", city: "", location: "", businessEmail: "", gstin: "", description: "", reason: "" });
      router.push(`/admin/businesses/${encodeURIComponent(result.business.slug)}`);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to create business listing.");
    }
  }

  async function addCategory() {
    const name = window.prompt("Enter the new business category name.");
    if (!name?.trim()) return;
    try {
      await responseJson(
        await fetch("/api/admin/business-categories", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: name.trim() }),
        }),
      );
      await loadDirectory();
      setNotice("Business category added.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to add category.");
    }
  }

  async function manageCategoryStatus() {
    try {
      const { categories } = await responseJson<{
        categories: { id: number; name: string; status: string; business_count: number }[];
      }>(await fetch("/api/admin/business-categories", { cache: "no-store" }));
      if (!categories.length) {
        setNotice("No business categories are available.");
        return;
      }
      const selection = window.prompt(
        `Enter a category ID to archive or restore:\n${categories.map((category) => `${category.id}: ${category.name} (${category.status}, ${category.business_count} businesses)`).join("\n")}`,
      );
      if (!selection || !/^\d+$/.test(selection)) return;
      const category = categories.find((item) => String(item.id) === selection);
      if (!category) {
        setError("That category ID was not found.");
        return;
      }
      const status = category.status === "active" ? "archived" : "active";
      if (!window.confirm(`${status === "archived" ? "Archive" : "Restore"} category “${category.name}”?`)) return;
      const reason = window.prompt("Record a reason for changing this category.");
      if (!reason || reason.trim().length < 5) return;
      await responseJson(await fetch("/api/admin/business-categories", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: category.id, status, reason: reason.trim() }),
      }));
      await loadDirectory();
      setNotice(`Category ${status === "archived" ? "archived" : "restored"}.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update category status.");
    }
  }

  async function takeAction(action: string, values: Record<string, unknown>, confirmation: string) {
    if (!slug || !window.confirm(confirmation)) return;
    const reason = window.prompt("Provide a reason for this sensitive action.");
    if (!reason || reason.trim().length < 5) return;
    setError("");
    setNotice("");
    try {
      await responseJson(
        await fetch(`/api/admin/businesses/${encodeURIComponent(slug)}/actions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, ...values, reason }),
        }),
      );
      setNotice("Business record updated.");
      await loadDetails();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update business.");
    }
  }

  async function addNote(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!note.trim()) return;
    try {
      await responseJson(
        await fetch(`/api/admin/businesses/${encodeURIComponent(slug || "")}/actions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "note",
            note,
            reason: "Internal administrative note.",
          }),
        }),
      );
      setNote("");
      await loadDetails();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to save the note.");
    }
  }

  async function downloadEvidence(evidenceId: string) {
    const popup = window.open("about:blank", "_blank");
    if (!popup) {
      setError("Allow a new tab to open the protected evidence download.");
      return;
    }
    try {
      const { url } = await responseJson<{ url: string }>(
        await fetch(`/api/admin/evidence/${encodeURIComponent(evidenceId)}`, { cache: "no-store" }),
      );
      popup.location.href = url;
    } catch (caught) {
      popup.close();
      setError(caught instanceof Error ? caught.message : "Unable to open protected evidence.");
    }
  }

  async function markEvidenceReviewed(evidenceId: string) {
    const reason = window.prompt("Record why this evidence was reviewed.");
    if (!reason || reason.trim().length < 5) return;
    try {
      await responseJson(
        await fetch(`/api/admin/evidence/${encodeURIComponent(evidenceId)}/review`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: reason.trim() }),
        }),
      );
      setNotice("Evidence review recorded. This does not approve the claim or verification.");
      await loadDetails();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to record the evidence review.");
    }
  }

  async function saveBusiness(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      await responseJson(
        await fetch(`/api/admin/businesses/${encodeURIComponent(slug || "")}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(editForm),
        }),
      );
      setEditing(false);
      setNotice("Business information corrected.");
      await loadDetails();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update business details.");
    }
  }

  async function mergeBusiness() {
    if (!details || !slug) return;
    const targetId = window.prompt("Enter the canonical target business ID.");
    if (!targetId || !/^\d+$/.test(targetId)) return;
    if (!window.confirm(`Merge ${details.business.name} and move its customer reviews to business ID ${targetId}?`)) return;
    const reason = window.prompt("Provide a reason for merging these listings.");
    if (!reason || reason.trim().length < 5) return;
    try {
      const result = await responseJson<{ targetSlug: string }>(
        await fetch("/api/admin/businesses/merge", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sourceId: details.business.id, targetId, reason: reason.trim() }),
        }),
      );
      router.push(`/admin/businesses/${encodeURIComponent(result.targetSlug)}`);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to merge business listings.");
    }
  }

  async function updateAssignment() {
    if (!details || !slug) return;
    const assignedAdminUserId = window.prompt(
      "Enter the active administrator user ID (leave blank to clear assignment).",
      details.business.assignedAdminUserId || "",
    );
    if (assignedAdminUserId === null) return;
    const priority = window.prompt("Set priority: low, normal, high, or urgent.", details.business.priority || "normal");
    if (!priority || !["low", "normal", "high", "urgent"].includes(priority)) return;
    await takeAction(
      "assign",
      { assignedAdminUserId: assignedAdminUserId.trim() || null, priority },
      "Save this assignment and priority?",
    );
  }

  async function reviewQueueItem(
    item: Record<string, unknown>,
    status: string,
    linkDuplicate = false,
  ) {
    if (["approved", "rejected"].includes(status) &&
        !window.confirm(`Confirm ${status} for this business request?`)) return;
    const reason = window.prompt("Record the reason for this decision.");
    if (!reason || reason.trim().length < 5) return;
    const informationRequested = status === "information_requested"
      ? window.prompt("What additional information is required?")
      : null;
    if (status === "information_requested" && (!informationRequested || informationRequested.trim().length < 5)) return;
    let expiresAt: string | null = null;
    if (queue === "verification" && status === "approved") {
      const expiry = window.prompt("Enter the business-identity verification expiry date (YYYY-MM-DD).");
      if (!expiry || !/^\d{4}-\d{2}-\d{2}$/.test(expiry) ||
          Number.isNaN(Date.parse(`${expiry}T00:00:00Z`)) ||
          new Date(`${expiry}T00:00:00Z`).toISOString().slice(0, 10) !== expiry) return;
      expiresAt = new Date(`${expiry}T23:59:59.999Z`).toISOString();
    }
    const assignedAdminUserId = status === "under_review" && ["claims", "verification"].includes(queue)
      ? window.prompt("Enter the active administrator user ID to assign this request.")
      : null;
    if (status === "under_review" && ["claims", "verification"].includes(queue) && !assignedAdminUserId?.trim()) return;
    let url = "/api/admin/business-listing-requests";
    let payload: Record<string, unknown> = {
      requestId: item.id,
      status,
      reason: reason.trim(),
    };
    if (queue === "claims") {
      url = `/api/admin/business-claims/${item.id}`;
      payload = { status, reason: reason.trim() };
    } else if (queue === "verification") {
      url = `/api/admin/business-verifications/${item.id}`;
      payload = { status, reason: reason.trim() };
    } else if (queue === "appeals") {
      url = `/api/admin/business-appeals/${item.id}`;
      payload = { status, reason: reason.trim() };
    }
    if (informationRequested) payload.informationRequested = informationRequested.trim();
    if (assignedAdminUserId) payload.assignedAdminUserId = assignedAdminUserId.trim();
    if (expiresAt) payload.expiresAt = expiresAt;
    if (linkDuplicate && item.possible_duplicate_company_id) {
      payload.acceptedCompanyId = item.possible_duplicate_company_id;
    }
    setError("");
    setNotice("");
    try {
      await responseJson(
        await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
      );
      setNotice("Queue item updated.");
      await loadQueue();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update the queue item.");
    }
  }

  if (slug) {
    if (loading && !details) return <p className="business-loading" role="status">Loading business details…</p>;
    if (error && !details) return <section className="business-state error-state" role="alert">{error}</section>;
    if (!details) return <section className="business-state">Business details are unavailable.</section>;
    const business = details.business;
    return (
      <section className="business-module">
        <Link href="/admin/businesses" className="business-back-link"><ArrowLeft size={16} /> Business directory</Link>
        <div className="business-page-heading">
          <div>
            <p className="eyebrow">Business management</p>
            <h1>{business.name}</h1>
            <p>{business.website || "Website not listed"} · {business.city || "Location not listed"} · ID {business.id}</p>
          </div>
          <div className="business-heading-actions">
            <Status value={business.accountStatus} />
            <Status value={business.listingStatus} />
            {business.verified && <span className="business-verified"><ShieldCheck size={14} /> Identity verified</span>}
            {canManageListings && <button className="button-secondary" onClick={() => {
              setEditForm({
                name: business.name,
                website: business.website || "",
                category: business.category || "",
                city: business.city || "",
                location: business.location || "",
                businessEmail: business.businessEmail || "",
                description: business.description || "",
                reason: "",
              });
              setEditing(true);
            }}>Correct listing</button>}
            {canAssign && <button className="button-secondary" onClick={() => void updateAssignment()}>Assign / priority</button>}
            {canMerge && !business.claimed && !business.workspaceId && <button className="button-secondary" onClick={() => void mergeBusiness()}>Merge duplicate</button>}
          </div>
        </div>
        {error && <div className="business-state error-state" role="alert">{error}</div>}
        {notice && <div className="business-state success-state" role="status">{notice}</div>}
        <div className="business-detail-actions">
          {business.publicProfileUrl && <a className="button-secondary" href={business.publicProfileUrl} target="_blank" rel="noreferrer">Public profile</a>}
          {business.businessDashboardUrl && <a className="button-secondary" href={business.businessDashboardUrl} target="_blank" rel="noreferrer">Business dashboard</a>}
          {canManageListings && <button className="button-secondary" onClick={() => void takeAction("set_visibility", { listingStatus: business.listingStatus === "published" ? "hidden" : "published" }, "Change this listing's public visibility?")}>{business.listingStatus === "published" ? "Hide listing" : "Publish listing"}</button>}
          {canManageListings && business.listingStatus !== "archived" && <button className="button-secondary" onClick={() => void takeAction("set_visibility", { listingStatus: "archived" }, "Archive this public business listing?")}>Archive listing</button>}
          {canManageAccounts && business.workspaceId && <button className="button-danger" onClick={() => void takeAction("set_account_status", { accountStatus: business.accountStatus === "active" ? "suspended" : "active" }, business.accountStatus === "active" ? "Suspend business dashboard access? Public reviews and listing visibility will not change." : "Restore business dashboard access?")}>{business.accountStatus === "active" ? "Suspend account" : "Restore account"}</button>}
          {canManageAccounts && business.workspaceId && business.accountStatus !== "archived" && <button className="button-danger" onClick={() => void takeAction("set_account_status", { accountStatus: "archived" }, "Archive this business account? Public listing visibility and reviews will remain unchanged.")}>Archive account</button>}
        </div>
        {editing && <section className="business-panel">
          <h2>Correct business information</h2>
          <form className="business-edit-form" onSubmit={(event) => void saveBusiness(event)}>
            <label>Business name<input required minLength={2} maxLength={160} value={editForm.name} onChange={(event) => setEditForm({ ...editForm, name: event.target.value })} /></label>
            <label>Website<input maxLength={500} value={editForm.website} onChange={(event) => setEditForm({ ...editForm, website: event.target.value })} /></label>
            <label>Category<input required minLength={2} maxLength={160} value={editForm.category} onChange={(event) => setEditForm({ ...editForm, category: event.target.value })} /></label>
            <label>City<input maxLength={120} value={editForm.city} onChange={(event) => setEditForm({ ...editForm, city: event.target.value })} /></label>
            <label>Location<input maxLength={200} value={editForm.location} onChange={(event) => setEditForm({ ...editForm, location: event.target.value })} /></label>
            <label>Business email<input type="email" maxLength={254} value={editForm.businessEmail} onChange={(event) => setEditForm({ ...editForm, businessEmail: event.target.value })} /></label>
            <label className="business-dialog-wide">Description<textarea maxLength={5000} value={editForm.description} onChange={(event) => setEditForm({ ...editForm, description: event.target.value })} /></label>
            <label className="business-dialog-wide">Correction reason<input required minLength={5} maxLength={2000} value={editForm.reason} onChange={(event) => setEditForm({ ...editForm, reason: event.target.value })} /></label>
            <div className="business-dialog-actions"><button type="button" className="button-secondary" onClick={() => setEditing(false)}>Cancel</button><button type="submit" className="button-primary">Save corrections</button></div>
          </form>
        </section>}
        <div className="business-details-grid">
          <article className="business-panel">
            <h2>Business profile</h2>
            <dl className="business-definition-list">
              <div><dt>Category</dt><dd>{business.category}</dd></div>
              <div><dt>Location</dt><dd>{business.location || business.city || "Not recorded"}</dd></div>
              <div><dt>Rating</dt><dd>{business.rating.toFixed(1)} ({business.reviewCount} reviews)</dd></div>
              <div><dt>Claimed</dt><dd>{business.claimed ? "Yes" : "Unclaimed"}</dd></div>
              <div><dt>Business account</dt><dd>{business.workspaceName || "No linked workspace"}</dd></div>
              <div><dt>Owner user ID</dt><dd>{business.ownerUserId || "Not assigned"}</dd></div>
              {business.businessEmail && <div><dt>Business email</dt><dd>{business.businessEmail}</dd></div>}
              {business.gstin && <div><dt>GSTIN</dt><dd>{business.gstin}</dd></div>}
              <div><dt>Description</dt><dd>{business.description || "No description"}</dd></div>
            </dl>
          </article>
          <article className="business-panel">
            <h2>Listing and verification</h2>
            <p>Listing visibility and account status are managed separately. Suspending an account does not remove customer reviews.</p>
            <p>Public profile: {String(business.publicProfile.businessName || business.name)} · {String(business.publicProfile.publicEmail || "No public email")} · {String(business.publicProfile.publicPhone || "No public phone")}</p>
            <p>Identity status: {business.verified ? "Verified" : "Not verified"}</p>
            <p>Verification expires: {business.verificationExpiresAt || "No expiry recorded"}</p>
            {!details.evidenceStorageAvailable && <p className="business-warning">{details.privateEvidenceNote}</p>}
            <p>Verification requests: {details.verificationRequests.length}</p>
            <p>Ownership claims: {details.claims.length}</p>
            <p>Open disputes: {details.disputes.length}</p>
            <p>Support requests: {details.supportRequests.length}</p>
            <p>Active subscription: {details.subscription ? String(details.subscription.plan_name || details.subscription.plan_code) : "Not recorded"}</p>
            {canManageAccounts && business.workspaceId && <>
              <h2>Account restrictions</h2>
              <SimpleList rows={details.restrictions} fields={["permission", "reason", "expires_at"]} empty="No active account restrictions." />
              <button className="button-secondary" onClick={() => void takeAction("restrict", { restriction: "records.write" }, "Restrict business dashboard edits?")}>Restrict dashboard editing</button>
              {details.restrictions.map((restriction) => <button
                className="button-secondary"
                key={String(restriction.id)}
                onClick={() => void takeAction("restore_restriction", { restriction: restriction.permission }, `Restore ${String(restriction.permission)} access?`)}
              >Restore {String(restriction.permission).replaceAll(".", " ")}</button>)}
            </>}
          </article>
        </div>
        <div className="business-detail-grid">
          <article className="business-panel">
            <h2>Team members ({details.team.length})</h2>
            <SimpleList rows={details.team} fields={["role", "status", "user_id"]} empty="No team members recorded." />
          </article>
          <article className="business-panel">
            <h2>Products and services ({details.products.length + details.services.length})</h2>
            <SimpleList rows={[...details.products, ...details.services]} fields={["name", "status"]} empty="No products or services recorded." />
          </article>
          <article className="business-panel">
            <h2>Locations ({details.locations.length})</h2>
            <SimpleList rows={details.locations} fields={["name", "status"]} empty="No locations recorded." />
          </article>
          <article className="business-panel">
            <h2>Reviews ({details.reviews.length})</h2>
            <SimpleList rows={details.reviews} fields={["rating", "title", "created_at", "official_response"]} empty="No customer reviews recorded." />
          </article>
          <article className="business-panel">
            <h2>Open disputes ({details.disputes.length})</h2>
            <SimpleList rows={details.disputes} fields={["status", "reason", "created_at"]} empty="No open disputes." />
          </article>
          <article className="business-panel">
            <h2>Support requests ({details.supportRequests.length})</h2>
            <SimpleList rows={details.supportRequests} fields={["topic", "subject", "created_at"]} empty="No support requests recorded." />
          </article>
          <article className="business-panel">
            <h2>Subscription billing</h2>
            <p>{details.subscription ? `${String(details.subscription.plan_name || details.subscription.plan_code)} · ${String(details.subscription.status || "status unavailable")}` : "No active subscription recorded."}</p>
            <SimpleList rows={details.billing} fields={["amount_minor", "currency", "status", "created_at"]} empty="No billing transactions recorded." />
          </article>
          <article className="business-panel">
            <h2>Recent activity</h2>
            <SimpleList rows={details.activity} fields={["action", "actor_user_id", "created_at"]} empty="No administrative activity recorded." />
          </article>
          <article className="business-panel">
            <h2>Administrative notes</h2>
            <SimpleList rows={details.notes} fields={["body", "author_user_id", "created_at"]} empty="No notes recorded." />
            {canManageNotes && <form className="business-note-form" onSubmit={(event) => void addNote(event)}>
              <label htmlFor="business-note">Add internal note</label>
              <textarea id="business-note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={5000} required />
              <button className="button-primary" type="submit">Save note</button>
            </form>}
          </article>
          {canManageClaims && <article className="business-panel">
            <h2>Ownership claims</h2>
            <SimpleList rows={details.claims} fields={["status", "claimant_name", "business_relationship", "created_at"]} empty="No claims recorded." />
            <h3>Claim decision history</h3>
            <SimpleList rows={details.claimHistory} fields={["event_type", "from_status", "to_status", "reason", "created_at"]} empty="No claim decisions recorded." />
          </article>}
          {canManageVerification && <article className="business-panel">
            <h2>Identity verification history</h2>
            <SimpleList rows={details.verificationRequests} fields={["method", "status", "decision_reason", "created_at"]} empty="No verification requests recorded." />
            <SimpleList rows={details.verificationHistory} fields={["event_type", "from_status", "to_status", "reason", "created_at"]} empty="No verification decisions recorded." />
          </article>}
          {canReadEvidence && <article className="business-panel">
            <h2>Confidential evidence</h2>
            <p>Evidence is private. Access is permission-checked, logged, and limited to short-lived download links.</p>
            {!details.evidenceStorageAvailable && <p className="business-warning">{details.privateEvidenceNote}</p>}
            {details.evidence.length === 0
              ? <p>No evidence records are available to this role.</p>
              : <ul className="business-evidence-list">{details.evidence.map((item) => {
                const id = String(item.id);
                const clean = item.storage_status === "available" && item.scan_status === "clean";
                const reviewable = ["business_claim", "business_verification"].includes(String(item.evidence_kind));
                return <li key={id}>
                  <div>
                    <strong>{String(item.file_name || "Evidence file")}</strong>
                    <span>{String(item.evidence_kind).replaceAll("_", " ")} · {String(item.media_type)} · {String(item.byte_size)} bytes</span>
                    <span>{String(item.storage_status).replaceAll("_", " ")} · scan {String(item.scan_status)}</span>
                    {Boolean(item.reviewed_at) && <span>Reviewed {String(item.reviewed_at)} by {String(item.reviewed_by)}</span>}
                  </div>
                  <div className="business-evidence-actions">
                    {clean && <button className="button-secondary" onClick={() => void downloadEvidence(id)}>Download securely</button>}
                    {canReviewEvidence && clean && reviewable && !item.reviewed_at &&
                      <button className="button-secondary" onClick={() => void markEvidenceReviewed(id)}>Record review</button>}
                  </div>
                </li>;
              })}</ul>}
          </article>}
          {canManageAccounts && <article className="business-panel">
            <h2>Account appeals ({details.appeals.length})</h2>
            <SimpleList rows={details.appeals} fields={["status", "reason", "decision_reason", "created_at"]} empty="No account appeals recorded." />
          </article>}
        </div>
      </section>
    );
  }

  if (queue) {
    const queueLabel = queue === "requests" ? "Listing requests"
      : queue === "claims" ? "Ownership claims"
        : queue === "appeals" ? "Account appeals"
          : "Business verification";
    return (
      <section className="business-module">
        <div className="business-page-heading">
          <div><p className="eyebrow">Business operations</p><h1>{queueLabel}</h1><p>Review submitted requests and record decisions.</p></div>
          <div className="business-heading-actions">
            <button className="button-secondary" onClick={() => router.push("/admin/businesses")}>Directory</button>
            {canManageListings && <button className="button-secondary" onClick={() => router.push("/admin/businesses?queue=requests")}>Listing requests</button>}
            {canManageClaims && <button className="button-secondary" onClick={() => router.push("/admin/businesses?queue=claims")}>Claims</button>}
            {canManageVerification && <button className="button-secondary" onClick={() => router.push("/admin/businesses?queue=verification")}>Verification</button>}
            {canManageAccounts && <button className="button-secondary" onClick={() => router.push("/admin/businesses?queue=appeals")}>Account appeals</button>}
            {queue === "appeals" && <Link className="button-primary" href="/admin/disputes">Open independent Appeals workflow</Link>}
          </div>
        </div>
        {error && <div className="business-state error-state" role="alert">{error}</div>}
        {notice && <div className="business-state success-state" role="status">{notice}</div>}
        {loading && <p className="business-loading" role="status">Loading queue…</p>}
        {!loading && queueItems.length === 0 && <div className="business-state">No items in this queue.</div>}
        {queueItems.length > 0 && <div className="business-queue">
          {queueItems.map((item, index) => {
            const title = String(item.business_name || item.company_name || item.workspace_name || `Request ${item.id}`);
            const reference = String(item.domain || item.verification_reference || item.normalized_domain || item.website || "");
            const relationship = String(item.business_relationship || item.request_details || item.reason || item.decision_reason || "");
            const status = String(item.status || "pending");
            const hasDuplicate = Boolean(item.possible_duplicate_company_id);
            return <article className="business-panel business-queue-item" key={String(item.id || index)}>
              <div className="business-queue-heading">
                <div><h2>{title}</h2><p>{reference} · {String(item.category || item.method || "Business request")}</p></div>
                <Status value={status} />
              </div>
              <p>{relationship || "No additional details provided."}</p>
              {Boolean(item.claimant_name) && <p>Claimant: {String(item.claimant_name)}{item.claimantEmail ? ` · ${String(item.claimantEmail)}` : ""}</p>}
              {Boolean(item.contact_email) && <p>Requester contact: {String(item.contact_email)}</p>}
              {queue === "verification" && Boolean(item.gstin) && <p>GSTIN: {String(item.gstin)}</p>}
              {!item.evidenceStorageAvailable && queue === "verification" && <p className="business-warning">Evidence contents are not available in this system. Approval is disabled until secure evidence review is configured.</p>}
              {["claims", "verification"].includes(queue) && typeof item.company_slug === "string" &&
                <Link className="button-secondary" href={`/admin/businesses/${encodeURIComponent(item.company_slug)}`}>Open business details and evidence</Link>}
              {queue === "appeals" && <p className="business-warning">Appeal decisions require an independent reviewer assignment. Use the central Appeals workflow; this legacy queue is read-only.</p>}
              {queue !== "appeals" && <div className="business-queue-actions">
                {["claims", "verification"].includes(queue)
                  ? <button className="button-secondary" onClick={() => void reviewQueueItem(item, "under_review")}>{item.assigned_admin_user_id ? "Reassign for review" : "Assign for review"}</button>
                  : status !== "under_review" && <button className="button-secondary" onClick={() => void reviewQueueItem(item, "under_review")}>Assign for review</button>}
                {queue === "claims" && !["disputed", "rejected", "approved"].includes(status) && <button className="button-secondary" onClick={() => void reviewQueueItem(item, "disputed")}>Mark disputed</button>}
                {queue === "claims" && !["rejected", "approved", "withdrawn", "transferred"].includes(status) &&
                  <button className="button-primary" onClick={() => void reviewQueueItem(item, "approved")}>Approve ownership claim</button>}
                {queue === "verification" && ["document", "gstin"].includes(String(item.method)) && !["rejected", "approved", "expired"].includes(status) &&
                  <button className="button-primary" onClick={() => void reviewQueueItem(item, "approved")}>Approve identity verification</button>}
                {status !== "rejected" && status !== "approved" && <button className="button-secondary" onClick={() => void reviewQueueItem(item, "information_requested")}>Request information</button>}
                {status !== "rejected" && status !== "approved" && <button className="button-danger" onClick={() => void reviewQueueItem(item, "rejected")}>Reject</button>}
                {queue === "requests" && status !== "approved" && status !== "rejected" && (
                  hasDuplicate
                    ? <button className="button-primary" onClick={() => void reviewQueueItem(item, "approved", true)}>Link possible duplicate</button>
                    : <button className="button-primary" onClick={() => void reviewQueueItem(item, "approved")}>Approve and publish listing</button>
                )}
                {queue === "appeals" && status !== "approved" && status !== "rejected" && <button className="button-primary" onClick={() => void reviewQueueItem(item, "approved")}>Approve and restore account</button>}
              </div>}
            </article>;
          })}
        </div>}
      </section>
    );
  }

  return (
    <section className="business-module">
      <div className="business-page-heading">
        <div>
          <p className="eyebrow">Platform operations</p>
          <h1>Businesses</h1>
          <p>Search, review and manage business listings across VERITY.</p>
        </div>
        <div className="business-heading-actions">
          {canExport && <a className="button-secondary" href={`/api/admin/businesses/export?${filterQuery}`}><Download size={15} /> Export CSV</a>}
          {canManageCategories && <>
            <button className="button-secondary" onClick={() => void addCategory()}>Add category</button>
            <button className="button-secondary" onClick={() => void manageCategoryStatus()}>Manage categories</button>
          </>}
          {canManageListings && <button className="button-primary" onClick={() => setCreating(true)}><Plus size={16} /> Add business</button>}
        </div>
      </div>
      {error && <div className="business-state error-state" role="alert">{error}</div>}
      {notice && <div className="business-state success-state" role="status">{notice}</div>}
      <div className="business-queue-nav" aria-label="Business workflows">
        {canManageListings && <button className="button-secondary" onClick={() => router.push("/admin/businesses?queue=requests")}>Listing requests</button>}
        {canManageClaims && <button className="button-secondary" onClick={() => router.push("/admin/businesses?queue=claims")}>Ownership claims</button>}
        {canManageVerification && <button className="button-secondary" onClick={() => router.push("/admin/businesses?queue=verification")}>Identity verification</button>}
        {canManageAccounts && <button className="button-secondary" onClick={() => router.push("/admin/businesses?queue=appeals")}>Account appeals</button>}
      </div>
      <form className="business-filters" onSubmit={(event) => { event.preventDefault(); setPage(1); }}>
        <label className="business-search">
          <Search size={16} aria-hidden="true" />
          <span className="visually-hidden">Search businesses</span>
          <input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder="Search name, website, email or ID" />
        </label>
        <select aria-label="Category" value={filters.category} onChange={(event) => { setFilters({ ...filters, category: event.target.value }); setPage(1); }}>
          <option value="">All categories</option>
          {(directory?.categories || []).map((category) => <option key={category}>{category}</option>)}
        </select>
        <input aria-label="Location" value={filters.location} onChange={(event) => { setFilters({ ...filters, location: event.target.value }); setPage(1); }} placeholder="Location" />
        <select aria-label="Account status" value={filters.accountStatus} onChange={(event) => { setFilters({ ...filters, accountStatus: event.target.value }); setPage(1); }}>
          <option value="">All accounts</option><option value="active">Active</option><option value="suspended">Suspended</option><option value="archived">Archived</option><option value="claimed">Claimed</option><option value="unclaimed">Unclaimed</option>
        </select>
        <select aria-label="Listing visibility" value={filters.listingStatus} onChange={(event) => { setFilters({ ...filters, listingStatus: event.target.value }); setPage(1); }}>
          <option value="">All visibility</option><option value="published">Published</option><option value="hidden">Hidden</option><option value="archived">Archived</option>
        </select>
        <select aria-label="Identity verification status" value={filters.verified} onChange={(event) => { setFilters({ ...filters, verified: event.target.value }); setPage(1); }}>
          <option value="">All verification</option><option value="true">Verified</option><option value="false">Not verified</option>
        </select>
        <select aria-label="Subscription status" value={filters.subscription} onChange={(event) => { setFilters({ ...filters, subscription: event.target.value }); setPage(1); }}>
          <option value="">All subscriptions</option><option value="active">Active</option><option value="trialing">Trial</option><option value="past_due">Past due</option><option value="cancelled">Cancelled</option><option value="inactive">Inactive</option>
        </select>
        <label>From <input type="date" value={filters.from} onChange={(event) => setFilters({ ...filters, from: event.target.value })} /></label>
        <label>To <input type="date" value={filters.to} onChange={(event) => setFilters({ ...filters, to: event.target.value })} /></label>
      </form>
      {loading && <p className="business-loading" role="status">Loading business records…</p>}
      {!loading && directory && directory.businesses.length === 0 && <div className="business-state">No businesses match these filters.</div>}
      {directory && directory.businesses.length > 0 && <div className="business-table-wrap">
        <table className="business-table">
          <thead><tr><th>Business</th><th>Category / location</th><th>Rating</th><th>Identity</th><th>Account</th><th>Listing</th><th>Registered</th></tr></thead>
          <tbody>{directory.businesses.map((business) => <tr key={business.id}>
            <td><Link href={`/admin/businesses/${encodeURIComponent(business.slug)}`} className="business-name-link">{business.name}</Link><small>{business.website || "No website"} · ID {business.id}{business.possibleDuplicateCount > 0 ? ` · ${business.possibleDuplicateCount} possible duplicates` : ""}</small></td>
            <td>{business.category}<small>{business.city || business.location || "No location"}</small></td>
            <td>{business.rating.toFixed(1)} · {business.reviewCount} reviews</td>
            <td><Status value={business.verified ? "verified" : "unverified"} /></td>
            <td><Status value={business.accountStatus} /></td>
            <td><Status value={business.listingStatus} /></td>
            <td>{business.createdAt ? new Date(business.createdAt).toLocaleDateString() : "—"}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      {directory && directory.pagination.pageCount > 1 && <div className="business-pagination">
        <span>{directory.pagination.total.toLocaleString()} businesses · Page {page} of {directory.pagination.pageCount}</span>
        <div><button className="button-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><button className="button-secondary" disabled={page >= directory.pagination.pageCount} onClick={() => setPage(page + 1)}>Next</button></div>
      </div>}
      {creating && <div className="business-dialog-backdrop" role="presentation">
        <section className="business-dialog" role="dialog" aria-modal="true" aria-labelledby="create-business-title">
          <h2 id="create-business-title">Create business listing</h2>
          <form onSubmit={(event) => void createBusiness(event)}>
            <label>Business name<input required minLength={2} maxLength={160} value={createForm.name} onChange={(event) => setCreateForm({ ...createForm, name: event.target.value })} /></label>
            <label>Website<input maxLength={500} value={createForm.website} onChange={(event) => setCreateForm({ ...createForm, website: event.target.value })} /></label>
            <label>Category<select required value={createForm.category} onChange={(event) => setCreateForm({ ...createForm, category: event.target.value })}><option value="">Select category</option>{directory?.categories.map((category) => <option key={category}>{category}</option>)}</select></label>
            <label>City<input maxLength={120} value={createForm.city} onChange={(event) => setCreateForm({ ...createForm, city: event.target.value })} /></label>
            <label>Location<input maxLength={200} value={createForm.location} onChange={(event) => setCreateForm({ ...createForm, location: event.target.value })} /></label>
            <label>Business email<input type="email" maxLength={254} value={createForm.businessEmail} onChange={(event) => setCreateForm({ ...createForm, businessEmail: event.target.value })} /></label>
            <label>GSTIN<input maxLength={15} value={createForm.gstin} onChange={(event) => setCreateForm({ ...createForm, gstin: event.target.value })} /></label>
            <label className="business-dialog-wide">Description<textarea maxLength={5000} value={createForm.description} onChange={(event) => setCreateForm({ ...createForm, description: event.target.value })} /></label>
            <label className="business-dialog-wide">Reason for creation<input required minLength={5} maxLength={2000} value={createForm.reason} onChange={(event) => setCreateForm({ ...createForm, reason: event.target.value })} /></label>
            <div className="business-dialog-actions"><button type="button" className="button-secondary" onClick={() => setCreating(false)}>Cancel</button><button className="button-primary" type="submit">Create listing</button></div>
          </form>
        </section>
      </div>}
    </section>
  );
}

function SimpleList({
  rows,
  fields,
  empty,
}: {
  rows: Record<string, unknown>[];
  fields: string[];
  empty: string;
}) {
  if (!rows.length) return <p className="business-empty">{empty}</p>;
  return <ul className="business-simple-list">{rows.slice(0, 10).map((row, index) =>
    <li key={String(row.id || index)}>{fields.map((field) => row[field] ? String(row[field]) : "").filter(Boolean).join(" · ") || "Record"}</li>,
  )}</ul>;
}
