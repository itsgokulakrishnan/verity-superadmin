import assert from "node:assert/strict";
import test from "node:test";
import { hasAdminPermission } from "../src/lib/admin/permissions";
import {
  NotificationValidationError,
  safeNotificationPath,
  validateNotificationCopy,
} from "../src/lib/admin/notifications";

test("notification permissions separate read, analytics, PII and campaign management", () => {
  assert.equal(hasAdminPermission("super_admin", "notifications.campaigns.manage"), true);
  assert.equal(hasAdminPermission("moderator", "notifications.read"), true);
  assert.equal(hasAdminPermission("moderator", "notifications.campaigns.manage"), false);
  assert.equal(hasAdminPermission("moderator", "notifications.pii.read"), false);
  assert.equal(hasAdminPermission("analyst", "notifications.analytics.read"), true);
  assert.equal(hasAdminPermission("analyst", "notifications.templates.manage"), false);
  assert.equal(hasAdminPermission("support_agent", "notifications.pii.read"), true);
  assert.equal(hasAdminPermission("support_agent", "notifications.campaigns.manage"), false);
});

test("notification paths remain same-platform and reject traversal", () => {
  assert.equal(safeNotificationPath("/account?tab=reviews"), "/account?tab=reviews");
  assert.equal(safeNotificationPath("/admin/support?ticket=42"), "/admin/support?ticket=42");
  for (const unsafe of [
    "https://example.test/redirect",
    "//example.test/path",
    "/account/../admin",
    "/account/%2e%2e/admin",
    "/account\\..\\admin",
    "javascript:alert(1)",
  ]) {
    assert.equal(safeNotificationPath(unsafe), null, unsafe);
  }
});

test("template copy is bounded, plain text, and accepts only supported dynamic variables", () => {
  const copy = validateNotificationCopy({
    name: "Support reply",
    titleTemplate: "VERITY replied to {{accountName}}",
    bodyTemplate: "Open {{actionUrl}}",
    hrefTemplate: "/account",
  });
  assert.deepEqual(copy.variables.sort(), ["accountName", "actionUrl"]);
  assert.throws(
    () => validateNotificationCopy({
      name: "Unsafe variable",
      titleTemplate: "Hello {{email}}",
      bodyTemplate: "Open the notice",
      hrefTemplate: "/account",
    }),
    NotificationValidationError,
  );
  assert.throws(
    () => validateNotificationCopy({
      name: "Unsafe href",
      titleTemplate: "Hello",
      bodyTemplate: "Open the notice",
      hrefTemplate: "/account/{{accountName}}",
    }),
    NotificationValidationError,
  );
  assert.throws(
    () => validateNotificationCopy({
      name: "Invalid link",
      titleTemplate: "Hello",
      bodyTemplate: "Open the notice",
      hrefTemplate: "/account/../admin",
    }),
    NotificationValidationError,
  );
});
