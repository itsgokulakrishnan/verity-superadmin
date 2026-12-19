import assert from "node:assert/strict";
import test from "node:test";
import {
  hasAdminPermission,
  isAdminRole,
} from "../src/lib/admin/permissions";
import {
  isAllowedAuthEndpoint,
  isSameOriginMutation,
} from "../src/lib/admin/auth-proxy";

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

test("role permissions prevent cross-domain access", () => {
  assert.equal(hasAdminPermission("super_admin", "admins.manage"), true);
  assert.equal(hasAdminPermission("moderator", "moderation.read"), true);
  assert.equal(hasAdminPermission("moderator", "finance.read"), false);
  assert.equal(hasAdminPermission("support_agent", "customers.read"), true);
  assert.equal(hasAdminPermission("support_agent", "admins.manage"), false);
  assert.equal(hasAdminPermission("verification_officer", "verification.read"), true);
  assert.equal(hasAdminPermission("verification_officer", "finance.read"), false);
  assert.equal(hasAdminPermission("finance_manager", "finance.read"), true);
  assert.equal(hasAdminPermission("finance_manager", "customers.read"), false);
  assert.equal(hasAdminPermission("analyst", "analytics.read"), true);
  assert.equal(hasAdminPermission("analyst", "admins.manage"), false);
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
