"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ClipboardCheck,
  FileCheck2,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";

type Tab = "overview" | "investigations" | "rules" | "transparency";
type Rule = {
  rule_key: string;
  title: string;
  description: string;
  enabled: boolean;
  severity: "low" | "medium" | "high";
  thresholds: Record<string, number>;
  data_source: string;
  unavailable_reason: string | null;
  manual_review_required: boolean;
  version: number;
};
type Signal = {
  fingerprint: string;
  ruleKey: string;
  title: string;
  severity: "low" | "medium" | "high";
  subjectType: "review" | "business" | "customer";
  subjectKey: string;
  source: "consumer" | "business" | null;
  reviewId: string | null;
  businessName: string | null;
  reason: string;
  supportingCount: number;
  createdAt: string;
  reviewStatus: "unreviewed" | "investigating" | "false_positive" | "resolved";
  reviewReason: string | null;
};
type Investigation = {
  id: string;
  kind: "review" | "entity";
  review_source?: string;
  review_id?: string;
  subject_type?: string;
  subject_label?: string | null;
  workspace_id?: string | null;
  company_slug?: string | null;
  customer_id?: string | null;
  status: string;
  priority: string;
  assigned_admin_user_id: string | null;
  due_at: string | null;
  created_at: string;
  summary: string;
};
type DashboardData = {
  metrics: Record<string, number>;
  verification: {
    business: { status: string; total: number; expired: number }[];
    purchase: { status: string; total: number }[];
    evidenceStorageReady: boolean;
    evidenceApprovalsEnabled: boolean;
    note: string;
  } | null;
  transparency: {
    publishedReviews: number;
    verifiedReviews: number;
    verifiedShare: number | null;
    moderationDecisions: { action: string; total: number; last_30_days: number }[];
    appeals: { appeal_type: string; status: string; total: number }[];
    latestWeeklyReports: { week: string; reports: number }[];
    reportPublication: string;
  } | null;
  rules: Rule[];
  signals: Signal[];
  trends: { weeklyReports: { week: string; reports: number }[] };
  recentActivity: { action: string; actor_user_id: string | null; created_at: string }[];
  capabilities: {
    manageInvestigations: boolean;
    manageRules: boolean;
    readTransparency: boolean;
    manageTransparency: boolean;
    readVerification: boolean;
    sensitive: boolean;
  };
};
type TimelineEntry = {
  id: string;
  actor_user_id: string | null;
  event_type: string;
  note: string;
  changes: Record<string, unknown>;
  created_at: string;
};
type RuleVersion = {
  rule_key: string;
  version: number;
  enabled: boolean;
  severity: string;
  changed_by: string;
  change_reason: string;
  created_at: string;
};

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

function formatDate(value: string | null | undefined): string {
  if (!value) return "Not set";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "Not set" : date.toLocaleString();
}

function StatusPill({ value }: { value: string }) {
  return <span className={`trust-status status-${value.replaceAll("_", "-")}`}>{value.replaceAll("_", " ")}</span>;
}

function metricValue(value: unknown): string {
  const number = Number(value);
  return Number.isFinite(number) ? new Intl.NumberFormat().format(number) : "—";
}

export function TrustSafetyManagement({
  canManageInvestigations,
  canReadSensitive,
  canManageRules,
  canReadVerification,
  canReadTransparency,
  canManageTransparency,
}: {
  canManageInvestigations: boolean;
  canReadSensitive: boolean;
  canManageRules: boolean;
  canReadVerification: boolean;
  canReadTransparency: boolean;
  canManageTransparency: boolean;
}) {
  const [tab, setTab] = useState<Tab>("overview");
  const [data, setData] = useState<DashboardData | null>(null);
  const [cases, setCases] = useState<Investigation[]>([]);
  const [selected, setSelected] = useState<Investigation | null>(null);
  const [timeline, setTimeline] = useState<TimelineEntry[]>([]);
  const [assignees, setAssignees] = useState<{ user_id: string; role: string }[]>([]);
  const [transparency, setTransparency] = useState<{ reports: Record<string, unknown>[]; currentSnapshot: Record<string, unknown> } | null>(null);
  const [ruleDrafts, setRuleDrafts] = useState<Record<string, Rule>>({});
  const [ruleVersions, setRuleVersions] = useState<RuleVersion[]>([]);
  const [ruleReasons, setRuleReasons] = useState<Record<string, string>>({});
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [priorityFilter, setPriorityFilter] = useState("");
  const [decisionReason, setDecisionReason] = useState("");
  const [signalAction, setSignalAction] = useState<{ signal: Signal; action: "open" | "dismiss" } | null>(null);
  const [signalReason, setSignalReason] = useState("");
  const [caseStatus, setCaseStatus] = useState("");
  const [casePriority, setCasePriority] = useState("");
  const [caseAssignee, setCaseAssignee] = useState("");
  const [caseDueAt, setCaseDueAt] = useState("");
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await responseJson<DashboardData>(await fetch("/api/admin/trust", { cache: "no-store" }));
      setData(result);
      setRuleDrafts(Object.fromEntries(result.rules.map((rule) => [rule.rule_key, rule])));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load trust and safety data.");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadCases = useCallback(async () => {
    try {
      const result = await responseJson<{ investigations: Investigation[] }>(
        await fetch("/api/admin/trust/investigations", { cache: "no-store" }),
      );
      setCases(result.investigations);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load investigations.");
    }
  }, []);

  const loadAssignees = useCallback(async () => {
    try {
      const result = await responseJson<{ assignees: { user_id: string; role: string }[] }>(
        await fetch("/api/admin/casework/assignees", { cache: "no-store" }),
      );
      setAssignees(result.assignees);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load administrator assignments.");
    }
  }, []);

  const loadTransparency = useCallback(async () => {
    try {
      const result = await responseJson<{ reports: Record<string, unknown>[]; currentSnapshot: Record<string, unknown> }>(
        await fetch("/api/admin/trust/transparency", { cache: "no-store" }),
      );
      setTransparency(result);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load transparency report data.");
    }
  }, []);

  const loadRuleVersions = useCallback(async () => {
    try {
      const result = await responseJson<{ rules: Rule[]; versions: RuleVersion[] }>(
        await fetch("/api/admin/trust/rules", { cache: "no-store" }),
      );
      setRuleDrafts(Object.fromEntries(result.rules.map((rule) => [rule.rule_key, rule])));
      setRuleVersions(result.versions);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load trust rule history.");
    }
  }, []);

  useEffect(() => { void loadDashboard(); }, [loadDashboard]);
  useEffect(() => {
    if (tab === "investigations" && canReadSensitive) {
      void loadCases();
      void loadAssignees();
    }
    if (tab === "rules" && canManageRules) void loadRuleVersions();
    if (tab === "transparency" && canReadTransparency) void loadTransparency();
  }, [tab, canReadSensitive, canReadTransparency, canManageRules, loadAssignees, loadCases, loadRuleVersions, loadTransparency]);

  useEffect(() => {
    if (!selected) {
      setTimeline([]);
      return;
    }
    setCaseStatus(selected.status);
    setCasePriority(selected.priority);
    setCaseAssignee(selected.assigned_admin_user_id ?? "");
    setCaseDueAt(selected.due_at ? new Date(selected.due_at).toISOString().slice(0, 10) : "");
    setDecisionReason("");
    const params = new URLSearchParams({ kind: selected.kind, id: selected.id });
    void fetch(`/api/admin/trust/investigations?${params}`, { cache: "no-store" })
      .then(responseJson<{ timeline: TimelineEntry[] }>)
      .then((result) => setTimeline(result.timeline))
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Unable to load investigation history."));
  }, [selected]);

  const visibleSignals = useMemo(() => (data?.signals ?? []).filter((signal) =>
    signal.reviewStatus === "unreviewed" || signal.reviewStatus === "investigating",
  ), [data]);
  const visibleCases = useMemo(() => cases.filter((item) =>
    (!statusFilter || item.status === statusFilter) &&
    (!priorityFilter || item.priority === priorityFilter) &&
    (!search.trim() || `${item.summary} ${item.kind} ${item.subject_type ?? ""} ${item.review_source ?? ""}`
      .toLowerCase().includes(search.trim().toLowerCase())),
  ), [cases, priorityFilter, search, statusFilter]);

  async function submitSignalAction(event: FormEvent) {
    event.preventDefault();
    if (!signalAction) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const payload = {
        operation: signalAction.action === "open" ? "signal.open" : "signal.dismiss",
        fingerprint: signalAction.signal.fingerprint,
        reason: signalReason,
      };
      await responseJson(await fetch("/api/admin/trust/investigations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }));
      setSignalAction(null);
      setSignalReason("");
      setNotice(signalAction.action === "open"
        ? "Investigation opened. No account or content action was taken."
        : "Signal marked as a false positive with the supplied reason.");
      await Promise.all([loadDashboard(), loadCases()]);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update the signal.");
    } finally {
      setSaving(false);
    }
  }

  async function updateInvestigation(event: FormEvent) {
    event.preventDefault();
    if (!selected) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await responseJson(await fetch("/api/admin/trust/investigations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: selected.kind,
          id: selected.id,
          status: caseStatus,
          priority: casePriority,
          assignedAdminUserId: caseAssignee || null,
          dueAt: caseDueAt || null,
          reason: decisionReason,
        }),
      }));
      setNotice("Investigation updated and audit history recorded.");
      await Promise.all([loadCases(), loadDashboard()]);
      const refreshed = cases.find((item) => item.id === selected.id && item.kind === selected.kind);
      if (refreshed) setSelected({ ...refreshed, status: caseStatus, priority: casePriority, assigned_admin_user_id: caseAssignee || null, due_at: caseDueAt || null });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update the investigation.");
    } finally {
      setSaving(false);
    }
  }

  async function addNote(event: FormEvent) {
    event.preventDefault();
    if (!selected || !note.trim()) return;
    setSaving(true);
    setError("");
    try {
      await responseJson(await fetch("/api/admin/trust/investigations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: selected.kind, id: selected.id, operation: "note", reason: note.trim() }),
      }));
      setNote("");
      const params = new URLSearchParams({ kind: selected.kind, id: selected.id });
      const result = await responseJson<{ timeline: TimelineEntry[] }>(
        await fetch(`/api/admin/trust/investigations?${params}`, { cache: "no-store" }),
      );
      setTimeline(result.timeline);
      setNotice("Internal investigation note added.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to add the investigation note.");
    } finally {
      setSaving(false);
    }
  }

  async function saveRule(rule: Rule) {
    const reason = ruleReasons[rule.rule_key]?.trim() ?? "";
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await responseJson(await fetch("/api/admin/trust/rules", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ruleKey: rule.rule_key,
          enabled: rule.enabled,
          severity: rule.severity,
          thresholds: rule.thresholds,
          reason,
        }),
      }));
      setNotice(`${rule.title} updated. The change is versioned and audited.`);
      setRuleReasons((previous) => ({ ...previous, [rule.rule_key]: "" }));
      await Promise.all([loadDashboard(), loadRuleVersions()]);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to save the rule.");
    } finally {
      setSaving(false);
    }
  }

  async function prepareTransparencyDraft() {
    setSaving(true);
    setError("");
    try {
      await responseJson(await fetch("/api/admin/trust/transparency", { method: "POST" }));
      await loadTransparency();
      setNotice("A 90-day transparency report draft was generated from recorded platform data. It has not been published.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to prepare a transparency report.");
    } finally {
      setSaving(false);
    }
  }

  const metricCards = [
    { key: "suspiciousSignals", label: "Unreviewed signals", icon: ShieldAlert },
    { key: "activeInvestigations", label: "Active investigations", icon: ClipboardCheck },
    { key: "openModerationCases", label: "Open moderation cases", icon: AlertTriangle },
    { key: "businessesWithReportedReviews", label: "Businesses with reported reviews", icon: Shield },
    { key: "publishedReviews", label: "Published reviews", icon: FileCheck2 },
    { key: "falsePositiveDismissals", label: "False-positive dismissals", icon: CheckCircle2 },
  ];

  return (
    <section className="trust-module">
      <header className="trust-heading">
        <div>
          <p className="eyebrow">Admin workspace / Trust &amp; Safety</p>
          <h1>Trust &amp; Safety</h1>
          <p>Evidence-led platform oversight. Detection rules create human-review signals only.</p>
        </div>
        <div className="trust-heading-actions">
          <Link className="button button-secondary" href="/admin/moderation">
            Moderation queue <ArrowUpRight size={14} aria-hidden="true" />
          </Link>
          {canReadVerification && (
            <Link className="button button-secondary" href="/admin/verification">
              Verification <ArrowUpRight size={14} aria-hidden="true" />
            </Link>
          )}
          {canManageRules && (
            <Link className="button button-secondary" href="/admin/moderation/policies">
              Trust policy <ArrowUpRight size={14} aria-hidden="true" />
            </Link>
          )}
          <button className="button button-secondary" type="button" onClick={() => void loadDashboard()} disabled={loading}>
            <RefreshCw size={14} aria-hidden="true" /> Refresh
          </button>
        </div>
      </header>

      <nav className="trust-tabs" aria-label="Trust and safety sections">
        {([
          ["overview", "Overview"],
          ...(canReadSensitive ? [["investigations", "Investigations"] as const] : []),
          ...(canManageRules ? [["rules", "Safety rules"] as const] : []),
          ...(canReadTransparency ? [["transparency", "Transparency"] as const] : []),
        ] as const).map(([key, label]) => (
          <button key={key} type="button" className={tab === key ? "active" : ""} onClick={() => setTab(key)}>
            {label}
          </button>
        ))}
      </nav>

      {error && <div className="trust-alert trust-alert-error" role="alert">{error}</div>}
      {notice && <div className="trust-alert trust-alert-success" role="status">{notice}</div>}

      {loading && !data ? (
        <div className="trust-state" role="status">Loading trust and safety records…</div>
      ) : !data ? (
        <div className="trust-state">Trust data is unavailable. Use refresh to retry.</div>
      ) : tab === "overview" ? (
        <div className="trust-content">
          <div className="trust-metrics">
            {metricCards.map(({ key, label, icon: Icon }) => (
              <article className="trust-metric" key={key}>
                <div className="trust-metric-top"><span>{label}</span><Icon size={16} aria-hidden="true" /></div>
                <strong>{metricValue(data.metrics[key])}</strong>
                <small>Recorded database data</small>
              </article>
            ))}
          </div>
          <div className="trust-columns">
            <section className="trust-panel">
              <div className="trust-panel-heading">
                <div><h2>Investigation signals</h2><p>Signals are unconfirmed and never penalize accounts automatically.</p></div>
                <span className="trust-count">{visibleSignals.length}</span>
              </div>
              {!canReadSensitive ? (
                <p className="trust-empty">Individual signals require the sensitive-investigation permission.</p>
              ) : visibleSignals.length ? (
                <div className="trust-signal-list">
                  {visibleSignals.slice(0, 10).map((signal) => (
                    <article className="trust-signal" key={signal.fingerprint}>
                      <div className="trust-signal-main">
                        <div className="trust-signal-title">
                          <strong>{signal.title}</strong>
                          <StatusPill value={signal.severity} />
                          <StatusPill value={signal.reviewStatus} />
                        </div>
                        <p>{signal.reason}</p>
                        <small>{signal.businessName ?? signal.subjectType} · {signal.supportingCount} supporting record(s) · {formatDate(signal.createdAt)}</small>
                      </div>
                      {canManageInvestigations && signal.reviewStatus === "unreviewed" && (
                        <div className="trust-signal-actions">
                          <button type="button" className="button button-primary" onClick={() => setSignalAction({ signal, action: "open" })}>
                            Investigate
                          </button>
                          <button type="button" className="text-button" onClick={() => setSignalAction({ signal, action: "dismiss" })}>
                            False positive
                          </button>
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              ) : (
                <p className="trust-empty">No active rule signals were found in the available records.</p>
              )}
            </section>
            <aside className="trust-panel trust-side-panel">
              <div className="trust-panel-heading">
                <div><h2>Verification oversight</h2><p>Business identity and purchase verification remain separate.</p></div>
                <ShieldCheck size={17} aria-hidden="true" />
              </div>
              {canReadVerification && data.verification ? (
                <>
                  <p className="trust-health">
                    <span className={data.verification.evidenceStorageReady ? "trust-health-dot ready" : "trust-health-dot"} />
                    Secure evidence: {data.verification.evidenceStorageReady ? "health flag enabled" : "not configured"}
                  </p>
                  <p className="trust-note">{data.verification.note}</p>
                  <h3>Business identity requests</h3>
                  <StatusCounts rows={data.verification.business} />
                  <h3>Purchase verification</h3>
                  <StatusCounts rows={data.verification.purchase} />
                  <Link className="trust-inline-link" href="/admin/verification">Open verification queue <ArrowUpRight size={13} /></Link>
                </>
              ) : (
                <p className="trust-empty">Verification metrics are restricted to verification officers and Super Admins.</p>
              )}
            </aside>
          </div>
          <div className="trust-columns">
            <section className="trust-panel">
              <div className="trust-panel-heading">
                <div><h2>Recent investigation activity</h2><p>Administrative events recorded in the shared audit timeline.</p></div>
              </div>
              {data.recentActivity.length ? (
                <ul className="trust-activity">
                  {data.recentActivity.map((item, index) => (
                    <li key={`${item.created_at}-${index}`}>
                      <span>{item.action.replaceAll("_", " ")}</span>
                      <small>{item.actor_user_id ? `Admin ${item.actor_user_id}` : "Administrator"} · {formatDate(item.created_at)}</small>
                    </li>
                  ))}
                </ul>
              ) : <p className="trust-empty">No investigation events recorded.</p>}
            </section>
            <section className="trust-panel">
              <div className="trust-panel-heading">
                <div><h2>Rule coverage</h2><p>Transparent rules using available platform records.</p></div>
                <SlidersHorizontal size={17} aria-hidden="true" />
              </div>
              <div className="trust-rule-summary">
                {data.rules.map((rule) => (
                  <div key={rule.rule_key}>
                    <span>{rule.title}</span>
                    <StatusPill value={rule.enabled ? "enabled" : "disabled"} />
                  </div>
                ))}
              </div>
              <p className="trust-note">No public trust score is calculated. No paid status affects investigation decisions.</p>
            </section>
          </div>
          <section className="trust-panel">
            <div className="trust-panel-heading">
              <div><h2>Reported activity trend</h2><p>Consumer and business review reports recorded over the last 12 weeks.</p></div>
            </div>
            {data.trends.weeklyReports.length ? (
              <div className="trust-trend-list">
                {data.trends.weeklyReports.map((item) => {
                  const highest = Math.max(...data.trends.weeklyReports.map((row) => Number(row.reports)), 1);
                  const width = Math.max(2, Math.round((Number(item.reports) / highest) * 100));
                  return (
                    <div className="trust-trend-row" key={String(item.week)}>
                      <time>{new Date(item.week).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</time>
                      <div className="trust-trend-bar"><span style={{ width: `${width}%` }} /></div>
                      <strong>{metricValue(item.reports)}</strong>
                    </div>
                  );
                })}
              </div>
            ) : <p className="trust-empty">No report records were created in the last 12 weeks.</p>}
          </section>
        </div>
      ) : tab === "investigations" ? (
        <div className="trust-content">
          {!canReadSensitive ? (
            <div className="trust-state">Investigation records require the sensitive-investigation permission.</div>
          ) : (
            <div className="trust-investigation-layout">
              <section className="trust-panel">
                <div className="trust-panel-heading">
                  <div><h2>Investigation queue</h2><p>Review and entity investigations with activity history.</p></div>
                  <button type="button" className="text-button" onClick={() => void loadCases()}>Refresh queue</button>
                </div>
                <div className="trust-filters">
                  <input aria-label="Search investigations" placeholder="Search investigations" value={search} onChange={(event) => setSearch(event.target.value)} />
                  <select aria-label="Filter by status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                    <option value="">All statuses</option>
                    {["open", "investigating", "under_review", "awaiting_information", "escalated"].map((status) => <option key={status} value={status}>{status.replaceAll("_", " ")}</option>)}
                  </select>
                  <select aria-label="Filter by priority" value={priorityFilter} onChange={(event) => setPriorityFilter(event.target.value)}>
                    <option value="">All priorities</option>
                    {["urgent", "high", "normal", "low"].map((priority) => <option key={priority} value={priority}>{priority}</option>)}
                  </select>
                </div>
                {visibleCases.length ? (
                  <div className="trust-case-list">
                    {visibleCases.map((item) => (
                      <button
                        key={`${item.kind}-${item.id}`}
                        className={`trust-case-row${selected?.kind === item.kind && selected.id === item.id ? " selected" : ""}`}
                        type="button"
                        onClick={() => setSelected(item)}
                      >
                        <span className="trust-case-row-top"><strong>{item.kind === "review" ? `${item.review_source} review ${item.review_id}` : `${item.subject_type} investigation`}</strong><StatusPill value={item.priority} /></span>
                        <span>{item.summary}</span>
                        <small><StatusPill value={item.status} /> · Created {formatDate(item.created_at)}</small>
                      </button>
                    ))}
                  </div>
                ) : <p className="trust-empty">No investigations match these filters.</p>}
              </section>
              <section className="trust-panel trust-case-detail">
                {!selected ? (
                  <div className="trust-empty">Select an investigation to review its status and activity.</div>
                ) : (
                  <>
                    <div className="trust-panel-heading">
                      <div><h2>Investigation {selected.id}</h2><p>{selected.kind === "review"
                        ? `${selected.review_source} review ${selected.review_id}`
                        : `${selected.subject_label ?? selected.subject_type} · ${selected.customer_id ? `customer ${selected.customer_id} · ` : ""}${selected.company_slug ?? `workspace ${selected.workspace_id}`}`}</p></div>
                      <StatusPill value={selected.status} />
                    </div>
                    <p className="trust-case-summary">{selected.summary}</p>
                    {canManageInvestigations && (
                      <form className="trust-edit-form" onSubmit={updateInvestigation}>
                        <label>Status
                          <select value={caseStatus} onChange={(event) => setCaseStatus(event.target.value)}>
                            {(selected.kind === "review"
                              ? ["open", "under_review", "awaiting_information", "escalated", "resolved", "dismissed", "closed"]
                              : ["open", "investigating", "awaiting_information", "escalated", "resolved", "dismissed"]
                            ).map((status) => <option key={status} value={status}>{status.replaceAll("_", " ")}</option>)}
                          </select>
                        </label>
                        <label>Priority
                          <select value={casePriority} onChange={(event) => setCasePriority(event.target.value)}>
                            {["low", "normal", "high", "urgent"].map((priority) => <option key={priority} value={priority}>{priority}</option>)}
                          </select>
                        </label>
                        <label>Assigned administrator
                          <select value={caseAssignee} onChange={(event) => setCaseAssignee(event.target.value)}>
                            <option value="">Unassigned</option>
                            {assignees.map((item) => <option key={item.user_id} value={item.user_id}>{item.user_id} · {item.role.replaceAll("_", " ")}</option>)}
                          </select>
                        </label>
                        <label>Resolution deadline
                          <input type="date" value={caseDueAt} onChange={(event) => setCaseDueAt(event.target.value)} />
                        </label>
                        <label className="trust-wide-field">Change reason
                          <textarea value={decisionReason} onChange={(event) => setDecisionReason(event.target.value)} minLength={5} maxLength={5000} required placeholder="Explain status changes or assignment context." />
                        </label>
                        <button className="button button-primary" type="submit" disabled={saving || decisionReason.trim().length < 5}>Save investigation</button>
                      </form>
                    )}
                    {canManageInvestigations && (
                      <form className="trust-note-form" onSubmit={addNote}>
                        <label htmlFor="trust-investigation-note">Internal note</label>
                        <textarea id="trust-investigation-note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={5000} required placeholder="Add a private case note." />
                        <button className="button button-secondary" type="submit" disabled={saving || !note.trim()}>Add note</button>
                      </form>
                    )}
                    <div className="trust-timeline">
                      <h3>Activity timeline</h3>
                      {timeline.length ? timeline.map((entry) => (
                        <article key={entry.id}>
                          <strong>{entry.event_type.replaceAll("_", " ")}</strong>
                          <small>{entry.actor_user_id ? `Admin ${entry.actor_user_id}` : "Administrator"} · {formatDate(entry.created_at)}</small>
                          {entry.note && <p>{entry.note}</p>}
                        </article>
                      )) : <p className="trust-empty">No activity events recorded.</p>}
                    </div>
                  </>
                )}
              </section>
            </div>
          )}
        </div>
      ) : tab === "rules" ? (
        <div className="trust-content">
          {!canManageRules ? (
            <div className="trust-state">Rule configuration is restricted to authorized administrators.</div>
          ) : (
            <div className="trust-rule-list">
              {(Object.values(ruleDrafts) as Rule[]).map((rule) => (
                <article className="trust-panel trust-rule-editor" key={rule.rule_key}>
                  <div className="trust-panel-heading">
                    <div><h2>{rule.title}</h2><p>{rule.description}</p></div>
                    <StatusPill value={`v${rule.version}`} />
                  </div>
                  <p className="trust-rule-source"><strong>Data source:</strong> {rule.data_source}</p>
                  {rule.unavailable_reason && <p className="trust-alert trust-alert-warning">{rule.unavailable_reason}</p>}
                  <div className="trust-edit-form trust-rule-fields">
                    <label className="trust-toggle">
                      <input
                        type="checkbox"
                        checked={rule.enabled}
                        disabled={rule.rule_key === "evidence_reuse" && data?.verification?.evidenceStorageReady !== true}
                        onChange={(event) => setRuleDrafts((previous) => ({ ...previous, [rule.rule_key]: { ...rule, enabled: event.target.checked } }))}
                      />
                      Rule enabled
                    </label>
                    <label>Severity
                      <select value={rule.severity} onChange={(event) => setRuleDrafts((previous) => ({ ...previous, [rule.rule_key]: { ...rule, severity: event.target.value as Rule["severity"] } }))}>
                        {["low", "medium", "high"].map((severity) => <option key={severity} value={severity}>{severity}</option>)}
                      </select>
                    </label>
                    {Object.entries(rule.thresholds).map(([key, value]) => (
                      <label key={key}>{key.replaceAll("_", " ")}
                        <input
                          type="number"
                          step={key.includes("rate") || key.includes("delta") ? "0.1" : "1"}
                          min={key.includes("rate") ? "0.1" : key.includes("delta") ? "0.5" : "1"}
                          max={key.includes("rate") ? "1" : key.includes("delta") ? "4" : "10000"}
                          value={value}
                          onChange={(event) => setRuleDrafts((previous) => ({
                            ...previous,
                            [rule.rule_key]: {
                              ...rule,
                              thresholds: { ...rule.thresholds, [key]: Number(event.target.value) },
                            },
                          }))}
                        />
                      </label>
                    ))}
                    <label className="trust-wide-field">Change reason
                      <input value={ruleReasons[rule.rule_key] ?? ""} onChange={(event) => setRuleReasons((previous) => ({ ...previous, [rule.rule_key]: event.target.value }))} maxLength={1000} placeholder="Required to create a new rule version." />
                    </label>
                  </div>
                  <div className="trust-rule-footer">
                    <span>Manual review is mandatory · Version {rule.version}</span>
                    <button className="button button-primary" type="button" disabled={saving} onClick={() => void saveRule(rule)}>Save version</button>
                  </div>
                </article>
              ))}
              <section className="trust-panel trust-rule-history">
                <div className="trust-panel-heading"><div><h2>Rule version history</h2><p>Every change retains its reason, administrator and timestamp.</p></div></div>
                {ruleVersions.length ? ruleVersions.slice(0, 30).map((version) => (
                  <article key={`${version.rule_key}-${version.version}`}>
                    <strong>{ruleDrafts[version.rule_key]?.title ?? version.rule_key} · v{version.version}</strong>
                    <StatusPill value={version.enabled ? "enabled" : "disabled"} />
                    <p>{version.change_reason}</p>
                    <small>{version.changed_by} · {formatDate(version.created_at)}</small>
                  </article>
                )) : <p className="trust-empty">No rule version history is available.</p>}
              </section>
            </div>
          )}
        </div>
      ) : (
        <div className="trust-content">
          {!canReadTransparency ? (
            <div className="trust-state">Transparency metrics are restricted to authorized administrators.</div>
          ) : (
            <div className="trust-columns">
              <section className="trust-panel">
                <div className="trust-panel-heading">
                  <div><h2>Transparency snapshot</h2><p>Current recorded statistics, not an arbitrary reputation score.</p></div>
                  {canManageTransparency && <button className="button button-primary" type="button" onClick={() => void prepareTransparencyDraft()} disabled={saving}>Prepare 90-day draft</button>}
                </div>
                {transparency ? (
                  <>
                    <div className="trust-transparency-stats">
                      <div><span>Published reviews</span><strong>{metricValue(transparency.currentSnapshot.publishedReviews)}</strong></div>
                      <div><span>Verified reviews</span><strong>{metricValue(transparency.currentSnapshot.verifiedReviews)}</strong></div>
                      <div><span>Moderation decisions</span><strong>{metricValue(((transparency.currentSnapshot.moderationOutcomes as { total: number }[] | undefined) ?? []).reduce((total, item) => total + Number(item.total), 0))}</strong></div>
                    </div>
                    <p className="trust-note">Prepared reports remain internal drafts. Publication requires a separate authorized review process.</p>
                    <h3>Moderation outcomes · last 90 days</h3>
                    <StatusCounts rows={transparency.currentSnapshot.moderationOutcomes as { action: string; total: number }[] ?? []} />
                    <h3>Appeal outcomes · last 90 days</h3>
                    <StatusCounts rows={transparency.currentSnapshot.appealOutcomes as { appeal_type: string; status: string; total: number }[] ?? []} labelKey="status" />
                  </>
                ) : <p className="trust-empty">Loading transparency data…</p>}
              </section>
              <section className="trust-panel">
                <div className="trust-panel-heading"><div><h2>Draft reports</h2><p>Internal, versioned snapshots of actual recorded outcomes.</p></div></div>
                {transparency?.reports.length ? (
                  <ul className="trust-report-list">
                    {transparency.reports.map((report) => (
                      <li key={String(report.id)}>
                        <strong>Draft #{String(report.id)}</strong>
                        <StatusPill value={String(report.status)} />
                        <small>{String(report.period_start)} – {String(report.period_end)} · Created {formatDate(String(report.created_at))}</small>
                      </li>
                    ))}
                  </ul>
                ) : <p className="trust-empty">No transparency report drafts have been prepared.</p>}
              </section>
            </div>
          )}
        </div>
      )}

      {signalAction && (
        <div className="trust-modal-backdrop" role="presentation">
          <section className="trust-modal" role="dialog" aria-modal="true" aria-labelledby="trust-signal-dialog-title">
            <h2 id="trust-signal-dialog-title">{signalAction.action === "open" ? "Open investigation" : "Dismiss as false positive"}</h2>
            <p>{signalAction.signal.title}: {signalAction.signal.reason}</p>
            <form onSubmit={submitSignalAction}>
              {signalAction.action === "dismiss" && (
                <>
                  <label htmlFor="trust-signal-reason">Reason (required)</label>
                  <textarea id="trust-signal-reason" value={signalReason} onChange={(event) => setSignalReason(event.target.value)} minLength={5} maxLength={2000} required />
                  <div className="trust-modal-actions">
                    <button className="button button-secondary" type="button" onClick={() => setSignalAction(null)}>Cancel</button>
                    <button className="button button-primary" type="submit" disabled={saving || signalReason.trim().length < 5}>Confirm dismissal</button>
                  </div>
                </>)
              }
              {signalAction.action === "open" && (
                <>
                  <p className="trust-note">This creates a manual-review case only. It will not restrict an account, alter a rating, or change content visibility.</p>
                  <div className="trust-modal-actions">
                    <button className="button button-secondary" type="button" onClick={() => setSignalAction(null)}>Cancel</button>
                    <button className="button button-primary" type="submit" disabled={saving}>Create investigation</button>
                  </div>
                </>
              )}
            </form>
          </section>
        </div>
      )}
    </section>
  );
}

function StatusCounts({
  rows,
  labelKey = "status",
}: {
  rows: { status?: string; action?: string; appeal_type?: string; total: number; expired?: number }[];
  labelKey?: "status" | "action";
}) {
  if (!rows.length) return <p className="trust-empty">No records in this category.</p>;
  return (
    <ul className="trust-count-list">
      {rows.map((row, index) => {
        const label = labelKey === "action"
          ? row.action ?? "unknown"
          : row.appeal_type ? `${row.appeal_type}: ${row.status ?? "unknown"}` : row.status ?? "unknown";
        return (
          <li key={`${label}-${index}`}>
            <span>{label.replaceAll("_", " ")}</span>
            <strong>{metricValue(row.total)}</strong>
            {row.expired ? <small>{row.expired} expired</small> : null}
          </li>
        );
      })}
    </ul>
  );
}
