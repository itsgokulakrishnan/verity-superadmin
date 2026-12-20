import type { AdminPermission } from "@/lib/admin/permissions";

export interface AdminModule {
  label: string;
  href: string;
  permission: AdminPermission;
  group: string;
}

export const MODULES: readonly AdminModule[] = [
  { label: "Businesses", href: "/admin/businesses", permission: "businesses.read", group: "Platform" },
  { label: "Customers", href: "/admin/customers", permission: "customers.read", group: "Platform" },
  { label: "Reviews", href: "/admin/reviews", permission: "reviews.read", group: "Platform" },
  { label: "Moderation", href: "/admin/moderation", permission: "moderation.read", group: "Trust & Safety" },
  { label: "Moderation Analytics", href: "/admin/moderation/analytics", permission: "moderation.analytics.read", group: "Trust & Safety" },
  { label: "Verification", href: "/admin/verification", permission: "verification.read", group: "Trust & Safety" },
  { label: "Disputes & Appeals", href: "/admin/disputes", permission: "cases.read", group: "Trust & Safety" },
  { label: "Products & Services", href: "/admin/products", permission: "products.read", group: "Platform" },
  { label: "Categories", href: "/admin/categories", permission: "categories.read", group: "Platform" },
  { label: "Trust & Safety", href: "/admin/trust", permission: "trust.read", group: "Trust & Safety" },
  { label: "Subscriptions", href: "/admin/subscriptions", permission: "subscriptions.read", group: "Finance" },
  { label: "Finance", href: "/admin/finance", permission: "finance.analytics.read", group: "Finance" },
  { label: "Support", href: "/admin/support", permission: "support.read", group: "Operations" },
  { label: "Content Management", href: "/admin/content", permission: "content.read", group: "Operations" },
  { label: "Notifications", href: "/admin/notifications", permission: "notifications.read", group: "Operations" },
  { label: "Platform Analytics", href: "/admin/analytics", permission: "analytics.read", group: "Operations" },
  { label: "Admin Team", href: "/admin/team", permission: "admins.manage", group: "Governance" },
  { label: "Audit Logs", href: "/admin/audit", permission: "audit.read", group: "Governance" },
  { label: "System Settings", href: "/admin/settings", permission: "system.manage", group: "Governance" },
  { label: "System Health", href: "/admin/health", permission: "system.health.read", group: "Governance" },
];
