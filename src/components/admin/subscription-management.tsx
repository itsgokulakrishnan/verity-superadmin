"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

type Tab = "plans" | "subscriptions" | "usage" | "adjustments" | "history";
type Plan = {
  id: string;
  code: string;
  name: string;
  description: string;
  status: string;
  publication_status: string;
  version: number;
  billing_cycles: string[];
  currency: string;
  monthly_amount_minor: string;
  annual_amount_minor: string;
  trial_days: number;
  entitlements: Record<string, number | boolean>;
  created_at: string;
  published_at: string | null;
  subscriber_count: number;
};
type Subscription = {
  id: string;
  workspace_id: string;
  business_name: string;
  workspace_slug: string;
  plan_code: string;
  plan_name: string | null;
  plan_version: number | null;
  currency: string | null;
  monthly_amount_minor: string | null;
  annual_amount_minor: string | null;
  status: string;
  display_status: string;
  billing_cycle: string;
  current_period_end: string | null;
  trial_ends_at: string | null;
  grace_ends_at: string | null;
  cancel_at_period_end: boolean;
  cancellation_effective_at: string | null;
  provider_subscription_ref: string | null;
  scheduled_plan_code: string | null;
  scheduled_effective_at: string | null;
  is_complimentary: boolean;
  complimentary_until: string | null;
  current_monthly_invitation_usage: number;
  monthly_invitation_limit: string;
  created_at: string;
};
type Adjustment = {
  id: string;
  workspace_id: string;
  workspace_name: string;
  adjustment_type: string;
  proposed_change: Record<string, unknown>;
  reason: string;
  status: string;
  requested_by: string;
  decided_by: string | null;
  created_at: string;
};
type Usage = {
  workspace_id: string;
  business_name: string;
  subscription_id: string;
  plan_code: string;
  plan_name: string | null;
  status: string;
  feature_key: string;
  used: number;
  latest_period_end: string | null;
};
type History = {
  id: string;
  entity_type: string;
  entity_id: string;
  workspace_id: string | null;
  actor_admin_user_id: string;
  action: string;
  reason: string;
  created_at: string;
};
type PlanDraft = {
  id?: string;
  code: string;
  name: string;
  description: string;
  billingCycles: string[];
  monthlyRupees: string;
  annualRupees: string;
  trialDays: string;
  entitlements: Record<string, number | boolean>;
  reason: string;
};

const FEATURES: { key: string; label: string; boolean?: boolean }[] = [
  { key: "monthly_review_invitations", label: "Monthly review invitations" },
  { key: "locations", label: "Business locations" },
  { key: "team_members", label: "Team members" },
  { key: "products", label: "Products" },
  { key: "services", label: "Services" },
  { key: "widgets", label: "Website widgets" },
  { key: "campaigns", label: "Review campaigns" },
  { key: "automations", label: "Automation workflows" },
  { key: "report_exports", label: "Report exports" },
  { key: "advanced_analytics", label: "Advanced analytics", boolean: true },
  { key: "integrations", label: "Third-party integrations", boolean: true },
];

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
  return Number.isNaN(date.valueOf()) ? "—" : date.toLocaleDateString();
}

function Status({ value }: { value: string }) {
  return <span className={`trust-status status-${value.replaceAll("_", "-")}`}>{value.replaceAll("_", " ")}</span>;
}

function blankDraft(plan?: Plan): PlanDraft {
  return {
    id: plan?.id,
    code: plan?.code ?? "",
    name: plan?.name ?? "",
    description: plan?.description ?? "",
    billingCycles: plan?.billing_cycles ?? ["monthly"],
    monthlyRupees: plan ? (Number(plan.monthly_amount_minor) / 100).toFixed(2) : "0.00",
    annualRupees: plan ? (Number(plan.annual_amount_minor) / 100).toFixed(2) : "0.00",
    trialDays: String(plan?.trial_days ?? 0),
    entitlements: plan?.entitlements ?? Object.fromEntries(FEATURES.map(({ key, boolean }) => [key, boolean ? false : -1])),
    reason: "",
  };
}

export function SubscriptionManagement({
  canManage,
  canRequestAdjustments,
  canApproveAdjustments,
}: {
  canManage: boolean;
  canRequestAdjustments: boolean;
  canApproveAdjustments: boolean;
}) {
  const [tab, setTab] = useState<Tab>("subscriptions");
  const [plans, setPlans] = useState<Plan[]>([]);
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
  const [usage, setUsage] = useState<Usage[]>([]);
  const [adjustments, setAdjustments] = useState<Adjustment[]>([]);
  const [history, setHistory] = useState<History[]>([]);
  const [historyWorkspaceId, setHistoryWorkspaceId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [draft, setDraft] = useState<PlanDraft | null>(null);
  const [dialog, setDialog] = useState<{ operation: string; id: string; business?: string } | null>(null);
  const [reason, setReason] = useState("");
  const [decision, setDecision] = useState<"approve" | "reject">("approve");
  const [adjustmentDraft, setAdjustmentDraft] = useState({
    workspaceId: "",
    adjustmentType: "trial_extension",
    days: "7",
    planVersionId: "",
    billingRecordId: "",
    amountMinor: "",
    reason: "",
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      if (tab === "plans") {
        const result = await requestJson<{ plans: Plan[] }>("/api/admin/subscriptions?view=plans");
        setPlans(result.plans);
      } else if (tab === "subscriptions") {
        const params = new URLSearchParams({ view: "subscriptions", page: String(page), pageSize: "25" });
        if (query.trim()) params.set("q", query.trim());
        if (statusFilter) params.set("status", statusFilter);
        const result = await requestJson<{ subscriptions: Subscription[]; pagination: { pageCount: number } }>(
          `/api/admin/subscriptions?${params}`,
        );
        setSubscriptions(result.subscriptions);
        setPageCount(result.pagination.pageCount);
      } else if (tab === "usage") {
        const params = new URLSearchParams({ view: "usage", page: String(page), pageSize: "50" });
        if (query.trim()) params.set("q", query.trim());
        const result = await requestJson<{ usage: Usage[]; pagination: { pageCount: number } }>(
          `/api/admin/subscriptions?${params}`,
        );
        setUsage(result.usage);
        setPageCount(result.pagination.pageCount);
      } else if (tab === "adjustments") {
        const [result, planResult] = await Promise.all([
          requestJson<{ adjustments: Adjustment[] }>("/api/admin/subscriptions?view=adjustments"),
          requestJson<{ plans: Plan[] }>("/api/admin/subscriptions?view=plans"),
        ]);
        setAdjustments(result.adjustments);
        setPlans(planResult.plans);
      } else {
        const params = new URLSearchParams({ view: "history" });
        if (historyWorkspaceId) params.set("workspaceId", historyWorkspaceId);
        const result = await requestJson<{ history: History[] }>(`/api/admin/subscriptions?${params}`);
        setHistory(result.history);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load subscription records.");
    } finally {
      setLoading(false);
    }
  }, [historyWorkspaceId, page, query, statusFilter, tab]);

  useEffect(() => { void load(); }, [load, revision]);

  async function submitPlan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const monthly = Math.round(Number(draft.monthlyRupees) * 100);
      const annual = Math.round(Number(draft.annualRupees) * 100);
      if (!Number.isSafeInteger(monthly) || !Number.isSafeInteger(annual) ||
          Number(draft.trialDays) % 1 !== 0 || !draft.reason.trim()) {
        throw new Error("Enter valid INR prices, a whole-number trial, and a reason.");
      }
      const saved = await requestJson<{ plan: Plan }>("/api/admin/subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "plan.save",
          id: draft.id,
          code: draft.code,
          name: draft.name,
          description: draft.description,
          billingCycles: draft.billingCycles,
          monthlyAmountMinor: monthly,
          annualAmountMinor: annual,
          trialDays: Number(draft.trialDays),
          entitlements: draft.entitlements,
          reason: draft.reason,
        }),
      });
      setDraft(null);
      setNotice(`Saved version ${saved.plan.version} as a draft. Existing subscribers remain on their recorded version.`);
      setRevision((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to save the plan draft.");
    } finally {
      setSaving(false);
    }
  }

  async function submitAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dialog) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      if (dialog.operation.startsWith("adjustment.")) {
        await requestJson("/api/admin/finance", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            operation: "adjustment.decide",
            id: dialog.id,
            decision,
            decisionReason: reason,
            reason,
          }),
        });
      } else {
        await requestJson("/api/admin/subscriptions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            operation: dialog.operation,
            id: dialog.id,
            workspaceId: dialog.id,
            reason,
          }),
        });
      }
      setNotice("The requested action was recorded.");
      setDialog(null);
      setReason("");
      setRevision((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to complete the action.");
    } finally {
      setSaving(false);
    }
  }

  async function requestAdjustment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    const proposedChange = adjustmentDraft.adjustmentType === "trial_extension"
      ? { days: Number(adjustmentDraft.days) }
      : adjustmentDraft.adjustmentType === "complimentary_subscription"
        ? { days: Number(adjustmentDraft.days), planVersionId: adjustmentDraft.planVersionId }
        : { billingRecordId: adjustmentDraft.billingRecordId, amountMinor: Number(adjustmentDraft.amountMinor) };
    try {
      await requestJson("/api/admin/finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "adjustment.request",
          workspaceId: adjustmentDraft.workspaceId,
          adjustmentType: adjustmentDraft.adjustmentType,
          proposedChange,
          reason: adjustmentDraft.reason,
        }),
      });
      setAdjustmentDraft((current) => ({ ...current, reason: "" }));
      setNotice("Adjustment request submitted for independent review.");
      setTab("adjustments");
      setRevision((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to submit the adjustment request.");
    } finally {
      setSaving(false);
    }
  }

  const tabs: { key: Tab; label: string }[] = [
    { key: "subscriptions", label: "Business subscriptions" },
    { key: "plans", label: "Plans & versions" },
    { key: "usage", label: "Feature usage" },
    ...(canRequestAdjustments || canApproveAdjustments ? [{ key: "adjustments" as const, label: "Adjustment approvals" }] : []),
    { key: "history", label: "Admin history" },
  ];
  const currentPlans = useMemo(() => plans.filter((plan) => plan.publication_status === "published"), [plans]);

  return (
    <section className="finance-module">
      <header className="finance-heading">
        <div><p className="eyebrow">Finance / subscriptions</p><h1>Subscription management</h1>
          <p>Manage published offers and business subscriptions. Plan terms are versioned; existing subscribers keep their recorded version. Paid plan changes and provider-managed cancellations must be confirmed through the Business billing flow.</p></div>
        {tab === "plans" && canManage && <button className="button button-primary" onClick={() => setDraft(blankDraft())}>Create plan draft</button>}
      </header>
      <nav className="finance-tabs" aria-label="Subscription sections">
        {tabs.map((item) => <button key={item.key} className={tab === item.key ? "active" : ""} onClick={() => { setTab(item.key); setPage(1); }}>
          {item.label}
        </button>)}
      </nav>
      {error && <div className="trust-alert trust-alert-error" role="alert">{error}</div>}
      {notice && <div className="trust-alert trust-alert-success" role="status">{notice}</div>}

      {canRequestAdjustments && <form className="finance-adjustment-form" onSubmit={requestAdjustment}>
        <div><strong>Request a sensitive adjustment</strong><small>Approval must come from a different administrator. Refunds remain unexecuted until a provider confirms them.</small></div>
        <label>Workspace ID<input required value={adjustmentDraft.workspaceId} onChange={(event) => setAdjustmentDraft({ ...adjustmentDraft, workspaceId: event.target.value })} inputMode="numeric" /></label>
        <label>Adjustment<select value={adjustmentDraft.adjustmentType} onChange={(event) => setAdjustmentDraft({ ...adjustmentDraft, adjustmentType: event.target.value })}>
          <option value="trial_extension">Extend active trial</option><option value="complimentary_subscription">Complimentary access</option>
          <option value="credit_note">Credit note</option><option value="refund">Refund approval request</option>
        </select></label>
        {["trial_extension", "complimentary_subscription"].includes(adjustmentDraft.adjustmentType)
          ? <label>Days<input type="number" min="1" max={adjustmentDraft.adjustmentType === "trial_extension" ? 90 : 365} required value={adjustmentDraft.days} onChange={(event) => setAdjustmentDraft({ ...adjustmentDraft, days: event.target.value })} /></label>
          : <><label>Billing record ID<input required inputMode="numeric" value={adjustmentDraft.billingRecordId} onChange={(event) => setAdjustmentDraft({ ...adjustmentDraft, billingRecordId: event.target.value })} /></label>
            <label>Amount (minor INR)<input type="number" min="1" required value={adjustmentDraft.amountMinor} onChange={(event) => setAdjustmentDraft({ ...adjustmentDraft, amountMinor: event.target.value })} /></label></>}
        {adjustmentDraft.adjustmentType === "complimentary_subscription" && <label>Published paid plan
          <select required value={adjustmentDraft.planVersionId} onChange={(event) => setAdjustmentDraft({ ...adjustmentDraft, planVersionId: event.target.value })}>
            <option value="">Select a plan</option>
            {currentPlans.filter((plan) => Number(plan.monthly_amount_minor) > 0 || Number(plan.annual_amount_minor) > 0)
              .map((plan) => <option key={plan.id} value={plan.id}>{plan.name} v{plan.version}</option>)}
          </select></label>}
        <label className="finance-wide">Reason<textarea required minLength={5} maxLength={2000} value={adjustmentDraft.reason} onChange={(event) => setAdjustmentDraft({ ...adjustmentDraft, reason: event.target.value })} /></label>
        <button className="button button-primary" disabled={saving}>Submit for approval</button>
      </form>}

      {loading ? <div className="trust-state">Loading subscription data…</div> : null}
      {!loading && tab === "plans" && <div className="finance-panel">
        <div className="finance-panel-heading"><div><h2>Plan versions</h2><p>Only published versions appear to businesses. Editing a published offer creates a new draft.</p></div></div>
        {plans.length === 0 ? <p className="finance-empty">No subscription plan records are available.</p> : <div className="business-table-wrap">
          <table className="business-table"><thead><tr><th>Plan</th><th>Version</th><th>Publication</th><th>Price (monthly / annual)</th><th>Subscribers</th><th>Features</th><th>Actions</th></tr></thead>
            <tbody>{plans.map((plan) => <tr key={plan.id}>
              <td><strong>{plan.name}</strong><small>{plan.code}</small></td>
              <td>v{plan.version}</td><td><Status value={plan.publication_status} /></td>
              <td>{money(plan.monthly_amount_minor)} / {money(plan.annual_amount_minor)}</td>
              <td>{plan.subscriber_count}</td>
              <td>{Object.keys(plan.entitlements || {}).length} configured</td>
              <td className="finance-actions">
                {canManage && <button className="button button-quiet" onClick={() => setDraft(blankDraft(plan))}>
                  {plan.publication_status === "draft" ? "Edit draft" : "Create next version"}
                </button>}
                {canManage && plan.publication_status === "draft" && <button className="button button-primary" onClick={() => { setDialog({ operation: "plan.publish", id: plan.id }); setReason(""); }}>Publish</button>}
                {canManage && plan.publication_status === "published" && plan.code !== "free" && <button className="button button-danger" onClick={() => { setDialog({ operation: "plan.archive", id: plan.id }); setReason(""); }}>Archive</button>}
              </td>
            </tr>)}</tbody>
          </table>
        </div>}
      </div>}

      {!loading && tab === "subscriptions" && <>
        <div className="finance-filters">
          <label>Search<input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder="Business, workspace ID, plan" /></label>
          <label>Status<select value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value); setPage(1); }}>
            <option value="">All statuses</option>{["active", "trialing", "past_due", "cancelled", "expired", "inactive"].map((item) => <option key={item} value={item}>{item.replaceAll("_", " ")}</option>)}
          </select></label>
        </div>
        {subscriptions.length === 0 ? <p className="finance-empty">No matching subscription records.</p> : <div className="business-table-wrap">
          <table className="business-table"><thead><tr><th>Business</th><th>Plan</th><th>Status</th><th>Cycle</th><th>Current value</th><th>Usage</th><th>Renewal / end</th><th>Actions</th></tr></thead>
            <tbody>{subscriptions.map((subscription) => <tr key={subscription.id}>
              <td><strong>{subscription.business_name}</strong><small>Workspace {subscription.workspace_id} · {subscription.workspace_slug}</small></td>
              <td>{subscription.plan_name ?? subscription.plan_code}<small>v{subscription.plan_version ?? "—"}{subscription.is_complimentary ? " · complimentary" : ""}</small></td>
              <td><Status value={subscription.display_status} />{subscription.cancel_at_period_end && <small>Cancellation scheduled</small>}</td>
              <td>{subscription.billing_cycle}</td>
              <td>{subscription.is_complimentary ? "Complimentary" : money(subscription.billing_cycle === "annual" ? subscription.annual_amount_minor : subscription.monthly_amount_minor, subscription.currency ?? "INR")}</td>
              <td>{subscription.current_monthly_invitation_usage} / {subscription.monthly_invitation_limit}</td>
              <td>{dateLabel(subscription.scheduled_effective_at || subscription.current_period_end)}
                {subscription.complimentary_until && <small>Complimentary through {dateLabel(subscription.complimentary_until)}</small>}</td>
              <td className="finance-actions">{canManage && subscription.display_status !== "expired" && <>
                {!subscription.provider_subscription_ref && !subscription.cancel_at_period_end && <button className="button button-quiet" onClick={() => { setDialog({ operation: "subscription.cancel", id: subscription.workspace_id, business: subscription.business_name }); setReason(""); }}>Schedule cancellation</button>}
                {!subscription.provider_subscription_ref && subscription.plan_code !== "free" && <button className="button button-quiet" onClick={() => { setDialog({ operation: "subscription.schedule_free", id: subscription.workspace_id, business: subscription.business_name }); setReason(""); }}>Downgrade to Free</button>}
              </>}
                {subscription.provider_subscription_ref && <small>Provider-managed; use Business billing flow</small>}
                <button className="button button-quiet" onClick={() => {
                  setHistoryWorkspaceId(subscription.workspace_id);
                  setTab("history");
                }}>History</button>
              </td>
            </tr>)}</tbody>
          </table>
        </div>}
        <Pagination page={page} pageCount={pageCount} setPage={setPage} />
      </>}

      {!loading && tab === "usage" && <div className="finance-panel">
        <div className="finance-panel-heading"><div><h2>Recorded feature usage</h2><p>Usage events and configured limits from the shared Business billing tables.</p></div></div>
        {usage.length === 0 ? <p className="finance-empty">No usage events match this view.</p> : <div className="business-table-wrap">
          <table className="business-table"><thead><tr><th>Business</th><th>Plan</th><th>Feature</th><th>Recorded usage</th><th>Status</th><th>Latest period end</th></tr></thead>
            <tbody>{usage.map((row) => <tr key={`${row.workspace_id}-${row.feature_key}`}><td>{row.business_name}<small>Workspace {row.workspace_id}</small></td>
              <td>{row.plan_name ?? row.plan_code}</td><td>{row.feature_key.replaceAll("_", " ")}</td><td>{row.used}</td><td><Status value={row.status} /></td><td>{dateLabel(row.latest_period_end)}</td></tr>)}</tbody>
          </table>
        </div>}
        <Pagination page={page} pageCount={pageCount} setPage={setPage} />
      </div>}

      {!loading && tab === "adjustments" && <>
        {adjustments.length === 0 ? <p className="finance-empty">No financial adjustment requests are recorded.</p> : <div className="business-table-wrap">
          <table className="business-table"><thead><tr><th>Business</th><th>Request</th><th>Proposal</th><th>Reason</th><th>Status</th><th>Requested</th><th>Decision</th></tr></thead>
            <tbody>{adjustments.map((item) => <tr key={item.id}><td>{item.workspace_name}<small>Workspace {item.workspace_id}</small></td>
              <td>{item.adjustment_type.replaceAll("_", " ")}</td><td>{Object.entries(item.proposed_change).map(([key, value]) => `${key}: ${String(value)}`).join(", ")}</td>
              <td>{item.reason}</td><td><Status value={item.status} /></td><td>{dateLabel(item.created_at)}</td>
              <td>{canApproveAdjustments && item.status === "pending" && <button className="button button-quiet" onClick={() => { setDialog({ operation: "adjustment.decide", id: item.id, business: item.workspace_name }); setDecision("approve"); setReason(""); }}>Review</button>}</td>
            </tr>)}</tbody>
          </table>
        </div>}
      </>}

      {!loading && tab === "history" && <div className="finance-panel">
        <div className="finance-panel-heading"><div><h2>Administrative finance history</h2><p>
          {historyWorkspaceId ? `Subscription and finance actions for workspace ${historyWorkspaceId}.` : "Plan, subscription and adjustment actions with recorded reason."}
        </p></div>{historyWorkspaceId && <button className="button button-quiet" onClick={() => setHistoryWorkspaceId(null)}>Show all history</button>}</div>
        {history.length === 0 ? <p className="finance-empty">No administrative finance changes are recorded.</p> : <div className="business-table-wrap">
          <table className="business-table"><thead><tr><th>Time</th><th>Entity</th><th>Action</th><th>Admin</th><th>Workspace</th><th>Reason</th></tr></thead>
            <tbody>{history.map((item) => <tr key={item.id}><td>{dateLabel(item.created_at)}</td><td>{item.entity_type} {item.entity_id}</td>
              <td>{item.action}</td><td>{item.actor_admin_user_id}</td><td>{item.workspace_id ?? "—"}</td><td>{item.reason}</td></tr>)}</tbody>
          </table>
        </div>}
      </div>}

      {draft && <div className="business-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setDraft(null); }}>
        <section className="business-dialog business-dialog-wide" role="dialog" aria-modal="true" aria-labelledby="plan-dialog-title">
          <h2 id="plan-dialog-title">{draft.id ? "Create or edit plan version" : "Create plan draft"}</h2>
          <form onSubmit={submitPlan} className="finance-plan-form">
            <label>Plan code<input required pattern="[a-z0-9_-]{2,80}" disabled={Boolean(draft.id)} value={draft.code} onChange={(event) => setDraft({ ...draft, code: event.target.value })} /></label>
            <label>Plan name<input required minLength={2} maxLength={160} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
            <label className="finance-wide">Description<textarea maxLength={2000} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} /></label>
            <fieldset className="finance-wide"><legend>Billing cycles</legend>
              {["monthly", "annual"].map((cycle) => <label key={cycle} className="finance-check">
                <input type="checkbox" checked={draft.billingCycles.includes(cycle)} onChange={(event) => setDraft({
                  ...draft, billingCycles: event.target.checked
                    ? [...draft.billingCycles, cycle] : draft.billingCycles.filter((item) => item !== cycle),
                })} />{cycle}</label>)}
            </fieldset>
            <label>Monthly price (₹)<input type="number" min="0" step="0.01" required value={draft.monthlyRupees} onChange={(event) => setDraft({ ...draft, monthlyRupees: event.target.value })} /></label>
            <label>Annual price (₹)<input type="number" min="0" step="0.01" required value={draft.annualRupees} onChange={(event) => setDraft({ ...draft, annualRupees: event.target.value })} /></label>
            <label>Trial days<input type="number" min="0" max="365" required value={draft.trialDays} onChange={(event) => setDraft({ ...draft, trialDays: event.target.value })} /></label>
            <fieldset className="finance-wide finance-entitlements"><legend>Feature entitlements (−1 means unlimited)</legend>
              {FEATURES.map((feature) => <label key={feature.key}>{feature.label}
                {feature.boolean
                  ? <input type="checkbox" checked={draft.entitlements[feature.key] === true} onChange={(event) => setDraft({
                    ...draft, entitlements: { ...draft.entitlements, [feature.key]: event.target.checked },
                  })} />
                  : <input type="number" min="-1" step="1" required value={Number(draft.entitlements[feature.key] ?? -1)} onChange={(event) => setDraft({
                    ...draft, entitlements: { ...draft.entitlements, [feature.key]: Number(event.target.value) },
                  })} />}
              </label>)}
            </fieldset>
            <label className="finance-wide">Reason for this plan change<textarea required minLength={5} maxLength={2000} value={draft.reason} onChange={(event) => setDraft({ ...draft, reason: event.target.value })} /></label>
            <p className="finance-wide finance-note">Prices are stored as INR minor units. Publishing a new version does not rewrite existing subscriptions. Payment-provider references are not configured here.</p>
            <div className="business-dialog-actions finance-wide"><button type="button" className="button button-quiet" onClick={() => setDraft(null)}>Cancel</button><button className="button button-primary" disabled={saving}>{saving ? "Saving…" : "Save draft"}</button></div>
          </form>
        </section>
      </div>}

      {dialog && <div className="business-dialog-backdrop" role="presentation">
        <section className="business-dialog" role="dialog" aria-modal="true" aria-labelledby="subscription-action-title">
          <h2 id="subscription-action-title">{dialog.operation === "adjustment.decide" ? "Review financial adjustment" : dialog.operation.replaceAll(".", " ").replaceAll("_", " ")}</h2>
          {dialog.business && <p>{dialog.business}</p>}
          {dialog.operation === "adjustment.decide" && <label>Decision<select value={decision} onChange={(event) => setDecision(event.target.value as "approve" | "reject")}><option value="approve">Approve</option><option value="reject">Reject</option></select></label>}
          <form onSubmit={submitAction}>
            <label>Mandatory reason<textarea required minLength={5} maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
            {dialog.operation === "plan.publish" && <p className="finance-note">The current published version will be archived. Existing subscriptions remain on their original plan version.</p>}
            {dialog.operation === "adjustment.decide" && <p className="finance-note">Refund approvals remain awaiting provider confirmation and never create a successful payment record.</p>}
            <div className="business-dialog-actions"><button type="button" className="button button-quiet" onClick={() => setDialog(null)}>Cancel</button><button className="button button-primary" disabled={saving}>{saving ? "Saving…" : "Confirm"}</button></div>
          </form>
        </section>
      </div>}
    </section>
  );
}

function Pagination({ page, pageCount, setPage }: { page: number; pageCount: number; setPage: (page: number) => void }) {
  return <div className="business-pagination"><span>Page {page} of {pageCount}</span><div>
    <button className="button button-quiet" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
    <button className="button button-quiet" disabled={page >= pageCount} onClick={() => setPage(page + 1)}>Next</button>
  </div></div>;
}
