import assert from "node:assert/strict";
import test from "node:test";
import {
  hasAdminPermission,
  isActiveAdminMembership,
  isAdminRole,
} from "../src/lib/admin/permissions";
import {
  isAllowedAuthEndpoint,
  isSameOriginMutation,
} from "../src/lib/admin/auth-proxy";
import {
  csvCell,
  normalizeBusinessDomain,
  validCalendarDate,
} from "../src/lib/admin/business-domain";
import {
  customerKeyParts,
  customerDateFilter,
  maskEmail,
  maskPhone,
  parseCustomerPage,
} from "../src/lib/admin/customer-directory";

test("admin role validation accepts only provisioned roles", () => {
  for (const role of [
    "super_admin",
    "moderator",
    "support_agent",
    "verification_officer",
    "finance_manager",
    "analyst",
  ]) {
    assert.equal(isAdminRole(role), true);
  }
  assert.equal(isAdminRole("customer"), false);
  assert.equal(isAdminRole("business_owner"), false);
  assert.equal(isAdminRole(""), false);
});

test("only active administrative memberships authorize accounts", () => {
  assert.equal(isActiveAdminMembership({ role: "super_admin", status: "active" }), true);
  assert.equal(isActiveAdminMembership(undefined), false);
  assert.equal(isActiveAdminMembership({ role: "customer", status: "active" }), false);
  assert.equal(isActiveAdminMembership({ role: "business_owner", status: "active" }), false);
  assert.equal(isActiveAdminMembership({ role: "super_admin", status: "suspended" }), false);
});

test("role permissions prevent cross-domain access", () => {
  assert.equal(hasAdminPermission("super_admin", "admins.manage"), true);
  assert.equal(hasAdminPermission("moderator", "moderation.read"), true);
  assert.equal(hasAdminPermission("moderator", "reviews.moderate"), true);
  assert.equal(hasAdminPermission("moderator", "moderation.notes.manage"), true);
  assert.equal(hasAdminPermission("moderator", "moderation.policy.manage"), false);
  assert.equal(hasAdminPermission("analyst", "reviews.export"), true);
  assert.equal(hasAdminPermission("analyst", "reviews.moderate"), false);
  assert.equal(hasAdminPermission("support_agent", "moderation.read"), false);
  assert.equal(hasAdminPermission("moderator", "finance.read"), false);
  assert.equal(hasAdminPermission("support_agent", "customers.read"), true);
  assert.equal(hasAdminPermission("support_agent", "customers.pii.read"), true);
  assert.equal(hasAdminPermission("support_agent", "customers.privacy.manage"), true);
  assert.equal(hasAdminPermission("support_agent", "customers.export"), false);
  assert.equal(hasAdminPermission("support_agent", "reviewers.investigate"), false);
  assert.equal(hasAdminPermission("analyst", "customers.read"), true);
  assert.equal(hasAdminPermission("analyst", "customers.export"), true);
  assert.equal(hasAdminPermission("analyst", "customers.pii.read"), false);
  assert.equal(hasAdminPermission("moderator", "reviewers.investigate"), true);
  assert.equal(hasAdminPermission("support_agent", "admins.manage"), false);
  assert.equal(hasAdminPermission("verification_officer", "verification.read"), true);
  assert.equal(hasAdminPermission("verification_officer", "finance.read"), false);
  assert.equal(hasAdminPermission("finance_manager", "finance.read"), true);
  assert.equal(hasAdminPermission("finance_manager", "customers.read"), false);
  assert.equal(hasAdminPermission("analyst", "analytics.read"), true);
  assert.equal(hasAdminPermission("analyst", "admins.manage"), false);
  assert.equal(hasAdminPermission("analyst", "businesses.export"), true);
  assert.equal(hasAdminPermission("super_admin", "trust.rules.manage"), true);
  assert.equal(hasAdminPermission("moderator", "trust.investigations.manage"), true);
  assert.equal(hasAdminPermission("moderator", "trust.rules.manage"), false);
  assert.equal(hasAdminPermission("analyst", "trust.transparency.read"), true);
  assert.equal(hasAdminPermission("analyst", "trust.sensitive.read"), false);
  assert.equal(hasAdminPermission("finance_manager", "subscriptions.manage"), true);
  assert.equal(hasAdminPermission("finance_manager", "finance.adjustments.approve"), true);
  assert.equal(hasAdminPermission("finance_manager", "finance.promotions.manage"), true);
  assert.equal(hasAdminPermission("finance_manager", "finance.tax.manage"), true);
  assert.equal(hasAdminPermission("analyst", "finance.analytics.read"), true);
  assert.equal(hasAdminPermission("analyst", "finance.read"), false);
  assert.equal(hasAdminPermission("analyst", "finance.export"), false);
  assert.equal(hasAdminPermission("moderator", "subscriptions.manage"), false);
  assert.equal(hasAdminPermission("support_agent", "finance.billing_details.read"), false);
  assert.equal(hasAdminPermission("verification_officer", "trust.verification.read"), true);
  assert.equal(hasAdminPermission("support_agent", "trust.read"), false);
  assert.equal(hasAdminPermission("analyst", "businesses.account.manage"), false);
  assert.equal(hasAdminPermission("moderator", "businesses.account.manage"), false);
  assert.equal(hasAdminPermission("support_agent", "businesses.listings.review"), true);
  assert.equal(hasAdminPermission("support_agent", "businesses.categories.manage"), false);
  assert.equal(hasAdminPermission("super_admin", "businesses.categories.manage"), true);
  assert.equal(hasAdminPermission("verification_officer", "businesses.claims.manage"), true);
  assert.equal(hasAdminPermission("verification_officer", "businesses.verification.manage"), true);
  assert.equal(hasAdminPermission("verification_officer", "businesses.gstin.read"), true);
  assert.equal(hasAdminPermission("verification_officer", "businesses.evidence.read"), true);
  assert.equal(hasAdminPermission("verification_officer", "businesses.evidence.review"), true);
  assert.equal(hasAdminPermission("finance_manager", "finance.evidence.read"), true);
  assert.equal(hasAdminPermission("finance_manager", "businesses.evidence.read"), false);
  assert.equal(hasAdminPermission("analyst", "businesses.evidence.read"), false);
  assert.equal(hasAdminPermission("verification_officer", "businesses.merge"), false);
  assert.equal(hasAdminPermission("support_agent", "businesses.contacts.read"), true);
  assert.equal(hasAdminPermission("analyst", "businesses.contacts.read"), false);
  assert.equal(hasAdminPermission("verification_officer", "businesses.export"), false);
  assert.equal(hasAdminPermission("moderator", "cases.read"), true);
  assert.equal(hasAdminPermission("support_agent", "cases.read"), true);
  assert.equal(hasAdminPermission("support_agent", "disputes.read"), false);
  assert.equal(hasAdminPermission("moderator", "disputes.manage"), true);
  assert.equal(hasAdminPermission("moderator", "appeals.moderation.review"), true);
  assert.equal(hasAdminPermission("moderator", "appeals.business_account.review"), false);
  assert.equal(hasAdminPermission("verification_officer", "appeals.business_verification.review"), true);
  assert.equal(hasAdminPermission("verification_officer", "appeals.moderation.review"), false);
  assert.equal(hasAdminPermission("support_agent", "customer_issues.read"), true);
  assert.equal(hasAdminPermission("support_agent", "customer_issues.manage"), true);
  assert.equal(hasAdminPermission("super_admin", "appeals.business_account.review"), true);
  assert.equal(hasAdminPermission("analyst", "customer_issues.read"), false);
});

test("catalogue permissions separate read, listing moderation, and taxonomy management", () => {
  assert.equal(hasAdminPermission("super_admin", "products.merge"), true);
  assert.equal(hasAdminPermission("moderator", "products.read"), true);
  assert.equal(hasAdminPermission("moderator", "products.listings.manage"), true);
  assert.equal(hasAdminPermission("moderator", "products.merge"), false);
  assert.equal(hasAdminPermission("moderator", "categories.manage"), false);
  assert.equal(hasAdminPermission("analyst", "products.read"), true);
  assert.equal(hasAdminPermission("analyst", "products.listings.manage"), false);
  assert.equal(hasAdminPermission("analyst", "products.export"), true);
  assert.equal(hasAdminPermission("support_agent", "products.read"), false);
  assert.equal(hasAdminPermission("finance_manager", "categories.read"), false);
});

test("customer identifiers are workspace-scoped and personal data masks safely", () => {
  assert.deepEqual(customerKeyParts("42:9"), { workspaceId: "42", customerId: "9" });
  assert.equal(customerKeyParts("42:9:1"), null);
  assert.equal(customerKeyParts("../9"), null);
  assert.equal(maskEmail("alice@example.com"), "a•••@example.com");
  assert.equal(maskEmail(null), "—");
  assert.equal(maskPhone("+1 (415) 555-0199"), "••••••0199");
  assert.equal(maskPhone("123"), "••••");
  assert.equal(parseCustomerPage("3", 1), 3);
  assert.equal(parseCustomerPage("-1", 1), 1);
  assert.equal(customerDateFilter(new URLSearchParams("from=2026-12-01"), "from"), "2026-12-01");
  assert.equal(customerDateFilter(new URLSearchParams("to=2026-02-30"), "to"), null);
});

test("business data helpers normalize domains and prevent spreadsheet formulas", () => {
  assert.equal(normalizeBusinessDomain("https://www.example.com/contact"), "example.com");
  assert.equal(normalizeBusinessDomain("javascript:alert(1)"), null);
  assert.equal(csvCell("=SUM(A1:A2)"), "\"'=SUM(A1:A2)\"");
  assert.equal(validCalendarDate("2026-02-28"), true);
  assert.equal(validCalendarDate("2026-02-30"), false);
});

test("auth proxy allows only session reads and sign-in/sign-out posts", () => {
  assert.equal(isAllowedAuthEndpoint("get-session", "GET"), true);
  assert.equal(isAllowedAuthEndpoint("get-session", "POST"), false);
  assert.equal(isAllowedAuthEndpoint("sign-in/email", "POST"), true);
  assert.equal(isAllowedAuthEndpoint("sign-in/email", "GET"), false);
  assert.equal(isAllowedAuthEndpoint("sign-out", "POST"), true);
  assert.equal(isAllowedAuthEndpoint("sign-up/email", "POST"), false);
  assert.equal(isAllowedAuthEndpoint("admin/set-role", "POST"), false);
});

test("auth proxy rejects cross-origin and malformed mutation origins", () => {
  assert.equal(isSameOriginMutation("https://admin.example.com", "https://admin.example.com"), true);
  assert.equal(isSameOriginMutation("https://attacker.example", "https://admin.example.com"), false);
  assert.equal(isSameOriginMutation(null, "https://admin.example.com"), false);
  assert.equal(isSameOriginMutation("not a url", "https://admin.example.com"), false);
});
