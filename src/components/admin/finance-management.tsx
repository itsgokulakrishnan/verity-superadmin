"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

type Tab = "overview" | "records" | "profiles" | "tax" | "promotions" | "adjustments";
type FinancialAmount = { currency: string; [key: string]: string };
type FinanceOverview = {
  period: { from: string; to: string };
  recurring: (FinancialAmount & { mrr_minor: string; arr_minor: string; active_paid_subscriptions: number })[];
  recorded: (FinancialAmount & {
    invoiced_minor: string;
    open_invoices_minor: string;
    credits_minor: string;
    net_invoiced_minor: string;
    collected_minor: string;
    refunded_minor: string;
    net_collected_minor: string;
    outstanding_minor: string;
    invoice_count: number;
    failed_payment_count: number;
    refund_count: number;
  })[];
  byPlan: { plan_code: string; plan_name: string; currency: string; active_subscriptions: number; mrr_minor: string }[];
  subscriptionActivity: {
    new_paid_subscriptions: number;
    active_trials: number;
    past_due_subscriptions: number;
    cancelled_subscriptions: number;
  };
  churn: {
    paid_subscriptions_at_period_start: number;
    paid_cancellations: number;
    churn_rate_percent: string | null;
    tracking_started_at: string | null;
  };
  trends: { week: string; currency: string; net_collected_minor: string }[];
};
type BillingRecord = {
  id: string;
  workspace_id: string;
  business_name: string;
  kind: string;
  invoice_reference: string | null;
  amount_minor: string | null;
  currency: string | null;
  status: string;
  subtotal_minor: string | null;
  tax_minor: string | null;
  refund_minor: string | null;
  billing_period_start: string | null;
  billing_period_end: string | null;
  provider_reference: string | null;
  created_at: string;
};
type BillingProfile = {
  workspace_id: string;
  business_name: string;
  billing_name: string;
  billing_email: string;
  billing_phone: string;
  address: Record<string, string>;
  gstin: string | null;
  tax_exempt: boolean;
  updated_at: string;
};
type TaxRule = {
  id: string;
  country_code: string;
  region_code: string;
  tax_name: string;
  tax_rate_bps: number;
  is_inclusive: boolean;
  status: string;
  effective_from: string;
  effective_to: string | null;
};
type Promotion = {
  id: string;
  code: string;
  name: string;
  description: string;
  discount_type: string;
  discount_value: number;
  currency: string;
  eligible_plan_codes: string[];
  starts_at: string;
  ends_at: string;
  max_redemptions: number | null;
  status: string;
  redemption_count: number;
};
type PromotionRedemption = {
  id: string;
  promotion_code: string;
  workspace_id: string;
  business_name: string;
  amount_minor: string;
  currency: string;
  redeemed_at: string;
};
type Adjustment = {
  id: string;
  workspace_id: string;
  business_name: string;
  adjustment_type: string;
  proposed_change: Record<string, unknown>;
  reason: string;
  status: string;
  requested_by: string;
  created_at: string;
};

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

function money(minor: string | number | null | undefined, currency = "INR"): string {
  const value = Number(minor);
  return Number.isFinite(value)
    ? new Intl.NumberFormat("en-IN", { style: "currency", currency }).format(value / 100)
    : "—";
}

function dateLabel(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "—" : date.toLocaleString();
}

function dateTimeLocal(value: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function Status({ value }: { value: string }) {
  return <span className={`trust-status status-${value.replaceAll("_", "-")}`}>{value.replaceAll("_", " ")}</span>;
}

export function FinanceManagement({
  canReadFinance,
  canManageProfiles,
  canManageTax,
  canManagePromotions,
  canRequestAdjustments,
  canApproveAdjustments,
  canExport,
}: {
  canReadFinance: boolean;
  canManageProfiles: boolean;
  canManageTax: boolean;
  canManagePromotions: boolean;
  canRequestAdjustments: boolean;
  canApproveAdjustments: boolean;
  canExport: boolean;
}) {
  const [tab, setTab] = useState<Tab>("overview");
  const [overview, setOverview] = useState<FinanceOverview | null>(null);
  const [records, setRecords] = useState<BillingRecord[]>([]);
  const [profiles, setProfiles] = useState<BillingProfile[]>([]);
  const [rules, setRules] = useState<TaxRule[]>([]);
  const [promotions, setPromotions] = useState<Promotion[]>([]);
  const [redemptions, setRedemptions] = useState<PromotionRedemption[]>([]);
  const [adjustments, setAdjustments] = useState<Adjustment[]>([]);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [status, setStatus] = useState("");
  const [period, setPeriod] = useState({ from: "", to: "" });
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [selectedProfile, setSelectedProfile] = useState<BillingProfile | null>(null);
  const [promotionDraft, setPromotionDraft] = useState<Promotion | null>(null);
  const [confirmation, setConfirmation] = useState<{
    operation: string;
    id: string;
    decision?: "approve" | "reject";
  } | null>(null);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const [taxDraft, setTaxDraft] = useState({
    countryCode: "IN", regionCode: "", taxName: "", taxRatePercent: "0",
    effectiveFrom: new Date().toISOString().slice(0, 16), effectiveTo: "", isInclusive: false,
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      if (tab === "overview") {
        const params = new URLSearchParams({ view: "overview" });
        if (period.from) params.set("from", period.from);
        if (period.to) params.set("to", period.to);
        setOverview(await requestJson<FinanceOverview>(`/api/admin/finance?${params}`));
      } else if (tab === "records") {
        const params = new URLSearchParams({ view: "records", page: String(page), pageSize: "25" });
        if (query.trim()) params.set("q", query.trim());
        if (kind) params.set("kind", kind);
        if (status) params.set("status", status);
        const result = await requestJson<{ records: BillingRecord[]; pagination: { pageCount: number } }>(
          `/api/admin/finance?${params}`,
        );
        setRecords(result.records);
        setPageCount(result.pagination.pageCount);
      } else if (tab === "profiles") {
        const result = await requestJson<{ profiles: BillingProfile[] }>("/api/admin/finance?view=profiles");
        setProfiles(result.profiles);
      } else if (tab === "tax") {
        const result = await requestJson<{ rules: TaxRule[] }>("/api/admin/finance?view=tax");
        setRules(result.rules);
      } else if (tab === "promotions") {
        const result = await requestJson<{ promotions: Promotion[]; redemptions: PromotionRedemption[] }>("/api/admin/finance?view=promotions");
        setPromotions(result.promotions);
        setRedemptions(result.redemptions);
      } else {
        const result = await requestJson<{ adjustments: Adjustment[] }>("/api/admin/finance?view=adjustments");
        setAdjustments(result.adjustments);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load finance data.");
    } finally {
      setLoading(false);
    }
  }, [kind, page, period.from, period.to, query, status, tab]);

  useEffect(() => { void load(); }, [load, revision]);

  async function submitMutation(payload: Record<string, unknown>): Promise<boolean> {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await requestJson("/api/admin/finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      setNotice("The finance change was recorded.");
      setRevision((value) => value + 1);
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to complete the finance action.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function saveTax(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const rate = Number(taxDraft.taxRatePercent);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100 || !reason.trim()) {
      setError("Enter a tax rate from 0 to 100 and a mandatory reason.");
      return;
    }
    if (await submitMutation({
      operation: "tax.create",
      countryCode: taxDraft.countryCode,
      regionCode: taxDraft.regionCode,
      taxName: taxDraft.taxName,
      taxRateBps: Math.round(rate * 100),
      effectiveFrom: new Date(taxDraft.effectiveFrom).toISOString(),
      effectiveTo: taxDraft.effectiveTo ? new Date(taxDraft.effectiveTo).toISOString() : null,
      isInclusive: taxDraft.isInclusive,
      reason,
    })) setReason("");
  }

  async function savePromotion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!promotionDraft || !reason.trim()) return;
    const eligiblePlanCodes = promotionDraft.eligible_plan_codes || [];
    if (await submitMutation({
      operation: "promotion.save",
      id: promotionDraft.id,
      code: promotionDraft.code,
      name: promotionDraft.name,
      description: promotionDraft.description,
      discountType: promotionDraft.discount_type,
      discountValue: Number(promotionDraft.discount_type === "percentage"
        ? Number(promotionDraft.discount_value) * 100 : promotionDraft.discount_value),
      eligiblePlanCodes,
      startsAt: promotionDraft.starts_at,
      endsAt: promotionDraft.ends_at,
      maxRedemptions: promotionDraft.max_redemptions,
      reason,
    })) {
      setPromotionDraft(null);
      setReason("");
    }
  }

  async function updateProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedProfile || !reason.trim()) return;
    const form = new FormData(event.currentTarget);
    const address = {
      line1: String(form.get("line1") || ""),
      line2: String(form.get("line2") || ""),
      city: String(form.get("city") || ""),
      state: String(form.get("state") || ""),
      postalCode: String(form.get("postalCode") || ""),
      country: String(form.get("country") || ""),
    };
    if (await submitMutation({
      operation: "profile.update",
      workspaceId: selectedProfile.workspace_id,
      billingName: form.get("billingName"),
      billingEmail: form.get("billingEmail"),
      billingPhone: form.get("billingPhone"),
      gstin: form.get("gstin"),
      taxExempt: form.get("taxExempt") === "on",
      address,
      reason,
    })) {
      setSelectedProfile(null);
      setReason("");
    }
  }

  async function decideAdjustment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirmation || !reason.trim()) return;
    const payload = confirmation.operation === "adjustment.decide"
      ? {
        operation: confirmation.operation,
        id: confirmation.id,
        decision: confirmation.decision,
        decisionReason: reason,
        reason,
      }
      : { operation: confirmation.operation, id: confirmation.id, reason };
    if (await submitMutation(payload)) {
      setConfirmation(null);
      setReason("");
    }
  }

  const tabs: { key: Tab; label: string }[] = [
    { key: "overview", label: "Finance overview" },
    ...(canReadFinance ? [
      { key: "records" as const, label: "Invoices & payments" },
      ...(canManageProfiles ? [{ key: "profiles" as const, label: "Billing profiles" }] : []),
      ...(canManageTax ? [{ key: "tax" as const, label: "Tax rules" }] : []),
      ...(canManagePromotions ? [{ key: "promotions" as const, label: "Promotions" }] : []),
      ...(canRequestAdjustments || canApproveAdjustments ? [{ key: "adjustments" as const, label: "Adjustments" }] : []),
    ] : []),
  ];

  return (
    <section className="finance-module">
      <header className="finance-heading">
        <div><p className="eyebrow">Finance / platform</p><h1>Finance management</h1>
          <p>Separate current subscription value, invoiced amounts, and recorded collections. No payment success is simulated.</p></div>
        {tab === "records" && canExport && <a className="button button-primary" href="/api/admin/finance?view=export">Export billing records</a>}
      </header>
      <nav className="finance-tabs" aria-label="Finance sections">
        {tabs.map((item) => <button key={item.key} className={tab === item.key ? "active" : ""} onClick={() => setTab(item.key)}>{item.label}</button>)}
      </nav>
      {error && <div className="trust-alert trust-alert-error" role="alert">{error}</div>}
      {notice && <div className="trust-alert trust-alert-success" role="status">{notice}</div>}
      {loading ? <div className="trust-state">Loading finance records…</div> : null}

      {!loading && tab === "overview" && overview && <>
        <div className="finance-period">
          <label>Recorded period from<input type="date" value={period.from || overview.period.from} onChange={(event) => setPeriod({ ...period, from: event.target.value })} /></label>
          <label>Through<input type="date" value={period.to || overview.period.to} onChange={(event) => setPeriod({ ...period, to: event.target.value })} /></label>
          <button className="button button-quiet" onClick={() => setPeriod({ from: "", to: "" })}>Last 30 days</button>
        </div>
        <div className="finance-metrics">
          <Metric label="Monthly recurring value" rows={overview.recurring} field="mrr_minor" />
          <Metric label="Annual recurring value" rows={overview.recurring} field="arr_minor" />
          <Metric label="Active paid subscriptions" value={overview.recurring.reduce((total, row) => total + row.active_paid_subscriptions, 0)} />
          <Metric label="Recorded net collections" rows={overview.recorded} field="net_collected_minor" />
          <Metric label="Net invoiced" rows={overview.recorded} field="net_invoiced_minor" />
          <Metric label="Open invoices" rows={overview.recorded} field="open_invoices_minor" />
          <Metric label="Pending / failed payments" rows={overview.recorded} field="outstanding_minor" />
          <Metric label="Refunds recorded" rows={overview.recorded} field="refunded_minor" />
          <Metric label="Paid cancellations" value={overview.churn.paid_cancellations} note={overview.churn.churn_rate_percent === null
            ? "Rate unavailable until 30 days of status history exist."
            : `${overview.churn.churn_rate_percent}% of paid subscribers at period start`} />
          <Metric label="New paid subscriptions" value={overview.subscriptionActivity.new_paid_subscriptions} />
          <Metric label="Active trials" value={overview.subscriptionActivity.active_trials} />
        </div>
        {overview.recorded.length === 0 && <p className="finance-empty">No invoice, payment, refund or credit records were recorded in this period.</p>}
        <div className="finance-grid">
          <section className="finance-panel"><div className="finance-panel-heading"><div><h2>Recurring value by plan</h2><p>Current active non-complimentary subscriptions; not collected revenue.</p></div></div>
            {overview.byPlan.length === 0 ? <p className="finance-empty">No active paid subscriptions are recorded.</p> : <div className="business-table-wrap">
              <table className="business-table"><thead><tr><th>Plan</th><th>Active paid</th><th>Monthly equivalent</th></tr></thead><tbody>
                {overview.byPlan.map((row) => <tr key={row.plan_code}><td>{row.plan_name}<small>{row.plan_code}</small></td>
                  <td>{row.active_subscriptions}</td><td>{money(row.mrr_minor, row.currency)}</td></tr>)}
              </tbody></table>
            </div>}
          </section>
          <section className="finance-panel"><div className="finance-panel-heading"><div><h2>Collected revenue trend</h2><p>Completed payments less completed refunds, grouped by recorded week.</p></div></div>
            {overview.trends.length === 0 ? <p className="finance-empty">No completed payment or refund events are recorded.</p> : <div className="business-table-wrap">
              <table className="business-table"><thead><tr><th>Week</th><th>Currency</th><th>Net collected</th></tr></thead><tbody>
                {overview.trends.map((row) => <tr key={`${row.week}-${row.currency}`}><td>{row.week}</td><td>{row.currency}</td><td>{money(row.net_collected_minor, row.currency)}</td></tr>)}
              </tbody></table>
            </div>}
          </section>
        </div>
        <p className="finance-note">Recurring values are contract estimates based on current plan prices. Invoices are billed records; collections and refunds include only completed transaction records. Currency totals are never converted or combined.</p>
        <p className="finance-note">Payment provider integration is not configured in Admin. Checkout, refunds, and webhook-driven activation remain with the existing verified Business billing flow.</p>
      </>}

      {!loading && tab === "records" && <>
        <div className="finance-filters">
          <label>Search<input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder="Business, invoice or provider reference" /></label>
          <label>Record type<select value={kind} onChange={(event) => { setKind(event.target.value); setPage(1); }}><option value="">All</option>{["invoice", "payment", "refund", "credit"].map((item) => <option key={item}>{item}</option>)}</select></label>
          <label>Status<select value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}><option value="">All</option>{["pending", "completed", "failed", "cancelled"].map((item) => <option key={item}>{item}</option>)}</select></label>
        </div>
        {records.length === 0 ? <p className="finance-empty">No billing records match these filters.</p> : <div className="business-table-wrap">
          <table className="business-table"><thead><tr><th>Business</th><th>Record</th><th>Kind</th><th>Amount</th><th>Status</th><th>Period</th><th>Created</th></tr></thead><tbody>
            {records.map((record) => <tr key={record.id}><td>{record.business_name}<small>Workspace {record.workspace_id}</small></td>
              <td>{record.invoice_reference || record.provider_reference || `Record ${record.id}`}</td><td>{record.kind}</td>
              <td>{money(record.amount_minor, record.currency || "INR")}</td><td><Status value={record.status} /></td>
              <td>{record.billing_period_start ? `${dateLabel(record.billing_period_start)} – ${dateLabel(record.billing_period_end)}` : "—"}</td>
              <td>{dateLabel(record.created_at)}</td></tr>)}
          </tbody></table>
        </div>}
        <Pagination page={page} pageCount={pageCount} setPage={setPage} />
        <p className="finance-note">Invoices and credit notes are recorded billing documents. Customer-side payment evidence and private attachments are not exposed in this directory.</p>
      </>}

      {!loading && tab === "profiles" && <>
        {profiles.length === 0 ? <p className="finance-empty">No billing profiles are recorded.</p> : <div className="business-table-wrap">
          <table className="business-table"><thead><tr><th>Business</th><th>Billing name</th><th>Email</th><th>GSTIN</th><th>Tax exempt</th><th>Updated</th><th></th></tr></thead><tbody>
            {profiles.map((profile) => <tr key={profile.workspace_id}><td>{profile.business_name}<small>Workspace {profile.workspace_id}</small></td>
              <td>{profile.billing_name || "—"}</td><td>{profile.billing_email || "—"}</td><td>{profile.gstin || "—"}</td>
              <td>{profile.tax_exempt ? "Yes" : "No"}</td><td>{dateLabel(profile.updated_at)}</td>
              {canManageProfiles && <td><button className="button button-quiet" onClick={() => setSelectedProfile(profile)}>Edit</button></td>}
            </tr>)}
          </tbody></table>
        </div>}
      </>}

      {!loading && tab === "tax" && <>
        {canManageTax && <form className="finance-adjustment-form" onSubmit={saveTax}>
          <div><strong>Add tax rule</strong><small>Configuration only; existing invoices are never recalculated.</small></div>
          <label>Country<input required maxLength={2} value={taxDraft.countryCode} onChange={(event) => setTaxDraft({ ...taxDraft, countryCode: event.target.value.toUpperCase() })} /></label>
          <label>Region code<input maxLength={32} value={taxDraft.regionCode} onChange={(event) => setTaxDraft({ ...taxDraft, regionCode: event.target.value.toUpperCase() })} /></label>
          <label>Tax name<input required minLength={2} maxLength={80} value={taxDraft.taxName} onChange={(event) => setTaxDraft({ ...taxDraft, taxName: event.target.value })} /></label>
          <label>Rate (%)<input type="number" min="0" max="100" step="0.01" value={taxDraft.taxRatePercent} onChange={(event) => setTaxDraft({ ...taxDraft, taxRatePercent: event.target.value })} /></label>
          <label>Effective from<input type="datetime-local" required value={taxDraft.effectiveFrom} onChange={(event) => setTaxDraft({ ...taxDraft, effectiveFrom: event.target.value })} /></label>
          <label>Effective to<input type="datetime-local" value={taxDraft.effectiveTo} onChange={(event) => setTaxDraft({ ...taxDraft, effectiveTo: event.target.value })} /></label>
          <label className="finance-check"><input type="checkbox" checked={taxDraft.isInclusive} onChange={(event) => setTaxDraft({ ...taxDraft, isInclusive: event.target.checked })} /> Tax inclusive</label>
          <label className="finance-wide">Reason<textarea required minLength={5} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
          <button className="button button-primary" disabled={saving}>Save tax rule</button>
        </form>}
        {rules.length === 0 ? <p className="finance-empty">No tax rules are configured.</p> : <div className="business-table-wrap">
          <table className="business-table"><thead><tr><th>Country / region</th><th>Name</th><th>Rate</th><th>Inclusive</th><th>Status</th><th>Effective range</th><th></th></tr></thead><tbody>
            {rules.map((rule) => <tr key={rule.id}><td>{rule.country_code}{rule.region_code ? ` / ${rule.region_code}` : ""}</td>
              <td>{rule.tax_name}</td><td>{(rule.tax_rate_bps / 100).toFixed(2)}%</td><td>{rule.is_inclusive ? "Yes" : "No"}</td>
              <td><Status value={rule.status} /></td><td>{dateLabel(rule.effective_from)} – {dateLabel(rule.effective_to)}</td>
              {canManageTax && rule.status === "active" && <td><button className="button button-quiet" onClick={() => { setConfirmation({ operation: "tax.archive", id: rule.id }); setReason(""); }}>Archive</button></td>}
            </tr>)}
          </tbody></table>
        </div>}
      </>}

      {!loading && tab === "promotions" && <>
        {canManagePromotions && <button className="button button-primary finance-create" onClick={() => setPromotionDraft({
          id: "", code: "", name: "", description: "", discount_type: "percentage",
          discount_value: 10, currency: "INR", eligible_plan_codes: [], starts_at: "",
          ends_at: "", max_redemptions: null, status: "draft", redemption_count: 0,
        })}>Create promotion draft</button>}
        {promotions.length === 0 ? <p className="finance-empty">No promotion records are configured.</p> : <div className="business-table-wrap">
          <table className="business-table"><thead><tr><th>Promotion</th><th>Offer</th><th>Plans</th><th>Validity</th><th>Usage</th><th>Status</th><th>Actions</th></tr></thead><tbody>
            {promotions.map((promo) => <tr key={promo.id}><td><strong>{promo.code}</strong><small>{promo.name}</small></td>
              <td>{promo.discount_type === "percentage" ? `${promo.discount_value / 100}%` : promo.discount_type === "fixed" ? money(promo.discount_value) : `${promo.discount_value} trial days`}</td>
              <td>{promo.eligible_plan_codes.length ? promo.eligible_plan_codes.join(", ") : "All eligible plans"}</td>
              <td>{dateLabel(promo.starts_at)} – {dateLabel(promo.ends_at)}</td>
              <td>{promo.redemption_count}{promo.max_redemptions ? ` / ${promo.max_redemptions}` : ""}</td>
              <td><Status value={promo.status} /></td>
              <td className="finance-actions">
                {canManagePromotions && ["draft", "paused"].includes(promo.status) && <button className="button button-quiet" onClick={() => setPromotionDraft(promo)}>Edit</button>}
                {canManagePromotions && promo.status !== "active" && promo.status !== "archived" && <button className="button button-primary" onClick={() => { setConfirmation({ operation: "promotion.publish", id: promo.id }); setReason(""); }}>Publish</button>}
                {canManagePromotions && promo.status === "active" && <button className="button button-quiet" onClick={() => { setConfirmation({ operation: "promotion.pause", id: promo.id }); setReason(""); }}>Pause</button>}
                {canManagePromotions && ["draft", "paused"].includes(promo.status) && <button className="button button-quiet" onClick={() => { setConfirmation({ operation: "promotion.archive", id: promo.id }); setReason(""); }}>Archive</button>}
              </td>
            </tr>)}
          </tbody></table>
        </div>}
        <section className="finance-panel">
          <div className="finance-panel-heading"><div><h2>Recorded promotion usage</h2><p>Only redemptions attached to a verified provider event appear here.</p></div></div>
          {redemptions.length === 0 ? <p className="finance-empty">No promotion redemptions are recorded.</p> : <div className="business-table-wrap">
            <table className="business-table"><thead><tr><th>Code</th><th>Business</th><th>Discount recorded</th><th>Redeemed</th></tr></thead><tbody>
              {redemptions.map((redemption) => <tr key={redemption.id}><td>{redemption.promotion_code}</td>
                <td>{redemption.business_name}<small>Workspace {redemption.workspace_id}</small></td>
                <td>{money(redemption.amount_minor, redemption.currency)}</td><td>{dateLabel(redemption.redeemed_at)}</td></tr>)}
            </tbody></table>
          </div>}
        </section>
        <p className="finance-note">Promotion redemptions are not simulated. Codes are configuration-only until a verified checkout/provider flow supports their application.</p>
      </>}

      {!loading && tab === "adjustments" && <>
        {adjustments.length === 0 ? <p className="finance-empty">No adjustment requests are recorded.</p> : <div className="business-table-wrap">
          <table className="business-table"><thead><tr><th>Business</th><th>Type</th><th>Proposal</th><th>Request reason</th><th>Status</th><th>Requester</th><th></th></tr></thead><tbody>
            {adjustments.map((item) => <tr key={item.id}><td>{item.business_name}<small>Workspace {item.workspace_id}</small></td>
              <td>{item.adjustment_type.replaceAll("_", " ")}</td><td>{Object.entries(item.proposed_change).map(([key, value]) => `${key}: ${String(value)}`).join(", ")}</td>
              <td>{item.reason}</td><td><Status value={item.status} /></td><td>{item.requested_by}</td>
              {canApproveAdjustments && item.status === "pending" && <td className="finance-actions">
                <button className="button button-primary" onClick={() => { setConfirmation({ operation: "adjustment.decide", id: item.id, decision: "approve" }); setReason(""); }}>Approve</button>
                <button className="button button-quiet" onClick={() => { setConfirmation({ operation: "adjustment.decide", id: item.id, decision: "reject" }); setReason(""); }}>Reject</button>
              </td>}
            </tr>)}
          </tbody></table>
        </div>}
      </>}

      {selectedProfile && <div className="business-dialog-backdrop" role="presentation">
        <section className="business-dialog business-dialog-wide" role="dialog" aria-modal="true" aria-labelledby="profile-title">
          <h2 id="profile-title">Billing profile · {selectedProfile.business_name}</h2>
          <form onSubmit={updateProfile} className="finance-plan-form">
            <label>Billing name<input name="billingName" maxLength={160} defaultValue={selectedProfile.billing_name} /></label>
            <label>Billing email<input name="billingEmail" type="email" maxLength={254} defaultValue={selectedProfile.billing_email} /></label>
            <label>Billing phone<input name="billingPhone" maxLength={40} defaultValue={selectedProfile.billing_phone} /></label>
            <label>GSTIN<input name="gstin" maxLength={15} defaultValue={selectedProfile.gstin || ""} /></label>
            {["line1", "line2", "city", "state", "postalCode", "country"].map((key) =>
              <label key={key}>{key}<input name={key} maxLength={300} defaultValue={selectedProfile.address?.[key] || ""} /></label>)}
            <label className="finance-check"><input type="checkbox" name="taxExempt" defaultChecked={selectedProfile.tax_exempt} /> Tax exempt</label>
            <label className="finance-wide">Reason<textarea required minLength={5} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
            <div className="business-dialog-actions finance-wide"><button type="button" className="button button-quiet" onClick={() => setSelectedProfile(null)}>Cancel</button><button className="button button-primary" disabled={saving}>Save billing profile</button></div>
          </form>
        </section>
      </div>}

      {promotionDraft && <div className="business-dialog-backdrop" role="presentation">
        <section className="business-dialog business-dialog-wide" role="dialog" aria-modal="true" aria-labelledby="promotion-title">
          <h2 id="promotion-title">{promotionDraft.id ? "Edit promotion draft" : "Create promotion draft"}</h2>
          <form onSubmit={savePromotion} className="finance-plan-form">
            <label>Promotion code<input required maxLength={40} pattern="[A-Za-z0-9][A-Za-z0-9_-]{1,39}" value={promotionDraft.code} onChange={(event) => setPromotionDraft({ ...promotionDraft, code: event.target.value.toUpperCase() })} /></label>
            <label>Name<input required minLength={2} maxLength={120} value={promotionDraft.name} onChange={(event) => setPromotionDraft({ ...promotionDraft, name: event.target.value })} /></label>
            <label className="finance-wide">Description<textarea maxLength={1000} value={promotionDraft.description} onChange={(event) => setPromotionDraft({ ...promotionDraft, description: event.target.value })} /></label>
            <label>Discount type<select value={promotionDraft.discount_type} onChange={(event) => setPromotionDraft({ ...promotionDraft, discount_type: event.target.value })}>
              <option value="percentage">Percentage</option><option value="fixed">Fixed INR minor units</option><option value="trial_days">Trial days</option>
            </select></label>
            <label>{promotionDraft.discount_type === "percentage" ? "Percentage (0–100)" : promotionDraft.discount_type === "fixed" ? "Fixed value (INR minor units)" : "Trial days"}
              <input type="number" min="1" max={promotionDraft.discount_type === "percentage" ? 100 : promotionDraft.discount_type === "trial_days" ? 365 : undefined}
                step="1" required value={promotionDraft.discount_type === "percentage" ? Number(promotionDraft.discount_value) / 100 : promotionDraft.discount_value}
                onChange={(event) => setPromotionDraft({ ...promotionDraft, discount_value: Number(event.target.value) * (promotionDraft.discount_type === "percentage" ? 100 : 1) })} /></label>
            <label>Eligible plan codes<input value={promotionDraft.eligible_plan_codes.join(",")} onChange={(event) => setPromotionDraft({ ...promotionDraft, eligible_plan_codes: event.target.value.split(",").map((code) => code.trim().toLowerCase()).filter(Boolean) })} placeholder="Leave blank for all" /></label>
            <label>Maximum redemptions<input type="number" min="1" value={promotionDraft.max_redemptions ?? ""} onChange={(event) => setPromotionDraft({ ...promotionDraft, max_redemptions: event.target.value ? Number(event.target.value) : null })} /></label>
            <label>Starts<input type="datetime-local" required value={dateTimeLocal(promotionDraft.starts_at)} onChange={(event) => setPromotionDraft({ ...promotionDraft, starts_at: event.target.value })} /></label>
            <label>Ends<input type="datetime-local" required value={dateTimeLocal(promotionDraft.ends_at)} onChange={(event) => setPromotionDraft({ ...promotionDraft, ends_at: event.target.value })} /></label>
            <label className="finance-wide">Reason<textarea required minLength={5} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
            <p className="finance-note finance-wide">Promotion rules are not applied to checkout until a verified provider integration is enabled.</p>
            <div className="business-dialog-actions finance-wide"><button type="button" className="button button-quiet" onClick={() => setPromotionDraft(null)}>Cancel</button><button className="button button-primary" disabled={saving}>Save draft</button></div>
          </form>
        </section>
      </div>}

      {confirmation && <div className="business-dialog-backdrop" role="presentation">
        <section className="business-dialog" role="dialog" aria-modal="true" aria-labelledby="finance-action-title">
          <h2 id="finance-action-title">Confirm finance action</h2>
          <form onSubmit={decideAdjustment}>
            <label>Reason<textarea required minLength={5} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
            <div className="business-dialog-actions"><button type="button" className="button button-quiet" onClick={() => setConfirmation(null)}>Cancel</button>
              <button className="button button-primary" disabled={saving}>Confirm</button></div>
          </form>
        </section>
      </div>}
    </section>
  );
}

function Metric({
  label,
  value,
  rows,
  field,
  note,
}: {
  label: string;
  value?: string | number;
  rows?: FinancialAmount[];
  field?: string;
  note?: string;
}) {
  const values = rows?.map((row) => `${money(row[field || ""] ?? null, row.currency)} ${row.currency}`) ?? [];
  return <article className="finance-metric"><span>{label}</span><strong>{rows ? values.length ? values.join(" · ") : "—" : value ?? "—"}</strong>{note && <small>{note}</small>}</article>;
}

function Pagination({ page, pageCount, setPage }: { page: number; pageCount: number; setPage: (page: number) => void }) {
  return <div className="business-pagination"><span>Page {page} of {pageCount}</span><div>
    <button className="button button-quiet" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
    <button className="button button-quiet" disabled={page >= pageCount} onClick={() => setPage(page + 1)}>Next</button>
  </div></div>;
}
