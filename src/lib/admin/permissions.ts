export const ADMIN_ROLES = [
  "super_admin",
  "moderator",
  "support_agent",
  "verification_officer",
  "finance_manager",
  "analyst",
] as const;

export type AdminRole = (typeof ADMIN_ROLES)[number];

export const ADMIN_PERMISSIONS = [
  "admin.access",
  "overview.read",
  "businesses.read",
  "businesses.listings.manage",
  "businesses.listings.review",
  "businesses.categories.manage",
  "businesses.claims.manage",
  "businesses.verification.manage",
  "businesses.account.manage",
  "businesses.assign",
  "businesses.notes.read",
  "businesses.notes.manage",
  "businesses.export",
  "businesses.merge",
  "businesses.gstin.read",
  "businesses.contacts.read",
  "businesses.evidence.read",
  "businesses.evidence.review",
  "finance.evidence.read",
  "businesses.claims.read",
  "customers.read",
  "reviews.read",
  "moderation.read",
  "verification.read",
  "disputes.read",
  "products.read",
  "categories.read",
  "trust.read",
  "subscriptions.read",
  "finance.read",
  "support.read",
  "content.read",
  "notifications.read",
  "analytics.read",
  "admins.manage",
  "audit.read",
  "system.manage",
  "system.health.read",
  "global.search",
] as const;

export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

const permissionMap: Record<AdminRole, readonly AdminPermission[]> = {
  super_admin: ADMIN_PERMISSIONS,
  moderator: [
    "admin.access",
    "overview.read",
    "businesses.read",
    "reviews.read",
    "moderation.read",
    "disputes.read",
    "trust.read",
    "notifications.read",
    "global.search",
  ],
  support_agent: [
    "admin.access",
    "overview.read",
    "businesses.read",
    "businesses.listings.review",
    "businesses.notes.read",
    "businesses.notes.manage",
    "businesses.contacts.read",
    "businesses.claims.read",
    "customers.read",
    "support.read",
    "notifications.read",
    "global.search",
  ],
  verification_officer: [
    "admin.access",
    "overview.read",
    "businesses.read",
    "businesses.claims.manage",
    "businesses.claims.read",
    "businesses.verification.manage",
    "businesses.assign",
    "businesses.notes.read",
    "businesses.notes.manage",
    "businesses.gstin.read",
    "businesses.contacts.read",
    "businesses.evidence.read",
    "businesses.evidence.review",
    "verification.read",
    "notifications.read",
    "global.search",
  ],
  finance_manager: [
    "admin.access",
    "overview.read",
    "subscriptions.read",
    "finance.read",
    "finance.evidence.read",
    "notifications.read",
    "global.search",
  ],
  analyst: [
    "admin.access",
    "overview.read",
    "businesses.read",
    "businesses.export",
    "reviews.read",
    "analytics.read",
    "notifications.read",
    "global.search",
  ],
};

export function hasAdminPermission(
  role: AdminRole,
  permission: AdminPermission,
): boolean {
  return permissionMap[role].includes(permission);
}

export function permissionsForRole(role: AdminRole): readonly AdminPermission[] {
  return permissionMap[role];
}

export function isAdminRole(value: string): value is AdminRole {
  return ADMIN_ROLES.includes(value as AdminRole);
}
