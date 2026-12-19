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
    "customers.read",
    "support.read",
    "notifications.read",
    "global.search",
  ],
  verification_officer: [
    "admin.access",
    "overview.read",
    "businesses.read",
    "verification.read",
    "notifications.read",
    "global.search",
  ],
  finance_manager: [
    "admin.access",
    "overview.read",
    "subscriptions.read",
    "finance.read",
    "notifications.read",
    "global.search",
  ],
  analyst: [
    "admin.access",
    "overview.read",
    "businesses.read",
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
