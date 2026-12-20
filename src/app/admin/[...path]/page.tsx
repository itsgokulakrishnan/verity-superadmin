import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { AdminAccessError, getAdminIdentity } from "@/lib/admin/auth";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { MODULES } from "@/lib/admin/navigation";
import { BusinessManagement } from "@/components/admin/business-management";
import { CustomerManagement } from "@/components/admin/customer-management";
import { DisputeManagement } from "@/components/admin/dispute-management";
import { CatalogManagement } from "@/components/admin/catalog-management";
import { TrustSafetyManagement } from "@/components/admin/trust-safety-management";
import { SubscriptionManagement } from "@/components/admin/subscription-management";
import { FinanceManagement } from "@/components/admin/finance-management";
import { SupportManagement } from "@/components/admin/support-management";
import { ContentManagement } from "@/components/admin/content-management";
import { NotificationManagement } from "@/components/admin/notification-management";
import { PlatformAnalytics } from "@/components/admin/platform-analytics";
import {
  ModerationAnalytics,
  ModerationManagement,
  ModerationPolicyManagement,
  ReviewManagement,
} from "@/components/admin/review-management";

export const dynamic = "force-dynamic";

export default async function AdminModulePage({
  params,
}: {
  params: Promise<{ path: string[] }>;
}) {
  const { path } = await params;
  const adminModule = MODULES.find((item) => item.href === `/admin/${path.join("/")}`)
    ?? MODULES.find((item) => item.href === `/admin/${path[0]}`);
  if (!adminModule) notFound();

  const requestHeaders = await headers();
  const request = new Request("http://admin.internal", {
    headers: new Headers(requestHeaders),
  });
  let admin;
  try {
    admin = await getAdminIdentity(request);
  } catch (error) {
    if (error instanceof AdminAccessError && error.status === 403) notFound();
    throw error;
  }
  if (!admin || !hasAdminPermission(admin.role, adminModule.permission)) {
    notFound();
  }

  if (path[0] === "businesses") {
    return (
      <BusinessManagement
        slug={path[1]}
        canManageListings={hasAdminPermission(admin.role, "businesses.listings.manage")}
        canManageAccounts={hasAdminPermission(admin.role, "businesses.account.manage")}
        canManageNotes={hasAdminPermission(admin.role, "businesses.notes.manage")}
        canAssign={hasAdminPermission(admin.role, "businesses.assign")}
        canMerge={hasAdminPermission(admin.role, "businesses.merge")}
        canExport={hasAdminPermission(admin.role, "businesses.export")}
        canManageClaims={hasAdminPermission(admin.role, "businesses.claims.manage")}
        canManageVerification={hasAdminPermission(admin.role, "businesses.verification.manage")}
        canReadEvidence={hasAdminPermission(admin.role, "businesses.evidence.read")}
        canReviewEvidence={hasAdminPermission(admin.role, "businesses.evidence.review")}
        canManageCategories={hasAdminPermission(admin.role, "businesses.categories.manage")}
      />
    );
  }

  if (path[0] === "customers") {
    return (
      <CustomerManagement
        keyId={path[1]}
        canExport={hasAdminPermission(admin.role, "customers.export")}
        canManageNotes={hasAdminPermission(admin.role, "customers.notes.manage")}
        canManagePrivacy={hasAdminPermission(admin.role, "customers.privacy.manage")}
        canInvestigate={hasAdminPermission(admin.role, "reviewers.investigate")}
      />
    );
  }

  if (path[0] === "reviews") {
    return (
      <ReviewManagement
        reviewRef={path[1] && path[2] ? { source: path[1], id: path[2] } : undefined}
        canExport={hasAdminPermission(admin.role, "reviews.export")}
      />
    );
  }

  if (path[0] === "moderation") {
    if (path[1] === "analytics") return <ModerationAnalytics />;
    if (path[1] === "policies") return <ModerationPolicyManagement />;
    return <ModerationManagement />;
  }

  if (path[0] === "disputes") {
    return (
      <DisputeManagement
        currentAdminUserId={admin.id}
        canReadDisputes={hasAdminPermission(admin.role, "disputes.read")}
        canManageDisputes={hasAdminPermission(admin.role, "disputes.manage")}
        canReadAppeals={hasAdminPermission(admin.role, "appeals.read")}
        canReviewModerationAppeals={hasAdminPermission(admin.role, "appeals.moderation.review")}
        canReviewVerificationAppeals={hasAdminPermission(admin.role, "appeals.business_verification.review")}
        canReviewAccountAppeals={hasAdminPermission(admin.role, "appeals.business_account.review")}
        canReadCustomerIssues={hasAdminPermission(admin.role, "customer_issues.read")}
        canManageCustomerIssues={hasAdminPermission(admin.role, "customer_issues.manage")}
      />
    );
  }

  if (path[0] === "products" || path[0] === "categories") {
    return (
      <CatalogManagement
        initialTab={path[0] === "categories" ? "categories" : "product"}
        currentAdminUserId={admin.id}
        canExport={hasAdminPermission(admin.role, "products.export")}
        canManageListings={hasAdminPermission(admin.role, "products.listings.manage")}
        canMerge={hasAdminPermission(admin.role, "products.merge")}
        canManageBrands={hasAdminPermission(admin.role, "products.brands.manage")}
        canManageCategories={hasAdminPermission(admin.role, "categories.manage")}
        canReadReports={hasAdminPermission(admin.role, "catalog.reports.read")}
        canManageReports={hasAdminPermission(admin.role, "catalog.reports.manage")}
      />
    );
  }

  if (path[0] === "trust") {
    return (
      <TrustSafetyManagement
        canManageInvestigations={hasAdminPermission(admin.role, "trust.investigations.manage")}
        canReadSensitive={hasAdminPermission(admin.role, "trust.sensitive.read")}
        canManageRules={hasAdminPermission(admin.role, "trust.rules.manage")}
        canReadVerification={hasAdminPermission(admin.role, "trust.verification.read")}
        canReadTransparency={hasAdminPermission(admin.role, "trust.transparency.read")}
        canManageTransparency={hasAdminPermission(admin.role, "trust.transparency.manage")}
      />
    );
  }

  if (path[0] === "subscriptions") {
    return (
      <SubscriptionManagement
        canManage={hasAdminPermission(admin.role, "subscriptions.manage")}
        canRequestAdjustments={hasAdminPermission(admin.role, "finance.adjustments.request")}
        canApproveAdjustments={hasAdminPermission(admin.role, "finance.adjustments.approve")}
      />
    );
  }

  if (path[0] === "finance") {
    return (
      <FinanceManagement
        canReadFinance={hasAdminPermission(admin.role, "finance.read")}
        canManageProfiles={hasAdminPermission(admin.role, "finance.billing_details.manage")}
        canManageTax={hasAdminPermission(admin.role, "finance.tax.manage")}
        canManagePromotions={hasAdminPermission(admin.role, "finance.promotions.manage")}
        canRequestAdjustments={hasAdminPermission(admin.role, "finance.adjustments.request")}
        canApproveAdjustments={hasAdminPermission(admin.role, "finance.adjustments.approve")}
        canExport={hasAdminPermission(admin.role, "finance.export")}
      />
    );
  }

  if (path[0] === "support") {
    return (
      <SupportManagement
        currentAdminUserId={admin.id}
        canReadAnalytics={hasAdminPermission(admin.role, "support.analytics.read")}
        canManage={hasAdminPermission(admin.role, "support.manage")}
        canReply={hasAdminPermission(admin.role, "support.reply")}
        canAddNotes={hasAdminPermission(admin.role, "support.note")}
        canAssign={hasAdminPermission(admin.role, "support.assign")}
        canEscalate={hasAdminPermission(admin.role, "support.escalate")}
        canManageTemplates={hasAdminPermission(admin.role, "support.templates.manage")}
        canManageSla={hasAdminPermission(admin.role, "support.sla.manage")}
        canReadFeedback={hasAdminPermission(admin.role, "support.feedback.read")}
        canReadPii={hasAdminPermission(admin.role, "support.pii.read")}
      />
    );
  }

  if (path[0] === "content") {
    return (
      <ContentManagement
        canEdit={hasAdminPermission(admin.role, "content.edit")}
        canPublish={hasAdminPermission(admin.role, "content.publish")}
        canApprove={hasAdminPermission(admin.role, "content.approve")}
        canManageSettings={hasAdminPermission(admin.role, "content.settings.manage")}
        canReadMedia={hasAdminPermission(admin.role, "content.media.read")}
        canReadAnalytics={hasAdminPermission(admin.role, "content.analytics.read")}
      />
    );
  }

  if (path[0] === "notifications") {
    return (
      <NotificationManagement
        canReadAnalytics={hasAdminPermission(admin.role, "notifications.analytics.read")}
        canManageTemplates={hasAdminPermission(admin.role, "notifications.templates.manage")}
        canManageCampaigns={hasAdminPermission(admin.role, "notifications.campaigns.manage")}
      />
    );
  }

  if (path[0] === "analytics") {
    const rangeEnd = new Date().toISOString().slice(0, 10);
    const rangeStart = new Date(
      Date.parse(`${rangeEnd}T00:00:00.000Z`) - 29 * 86400000,
    ).toISOString().slice(0, 10);
    return (
      <PlatformAnalytics
        canExport={hasAdminPermission(admin.role, "analytics.export")}
        canReadReports={hasAdminPermission(admin.role, "analytics.reports.read")}
        canManageReports={hasAdminPermission(admin.role, "analytics.reports.manage")}
        canReadFinance={hasAdminPermission(admin.role, "finance.analytics.read")}
        canExportFinance={hasAdminPermission(admin.role, "finance.export")}
        initialRange={{ from: rangeStart, to: rangeEnd }}
      />
    );
  }

  return (
    <section className="module-placeholder">
      <p className="eyebrow">Admin workspace</p>
      <h1>{adminModule.label}</h1>
      <p>
        This module is intentionally not implemented in the foundation phase.
        Its navigation entry is ready; workflow screens and actions will be
        delivered in separate phases.
      </p>
      <div className="placeholder-note">
        No records or actions are being simulated here.
      </div>
    </section>
  );
}
