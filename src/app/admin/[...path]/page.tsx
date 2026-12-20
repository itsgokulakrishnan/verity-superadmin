import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { AdminAccessError, getAdminIdentity } from "@/lib/admin/auth";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { MODULES } from "@/lib/admin/navigation";
import { BusinessManagement } from "@/components/admin/business-management";
import { CustomerManagement } from "@/components/admin/customer-management";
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
