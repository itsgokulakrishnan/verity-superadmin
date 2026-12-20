"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  BarChart3,
  Bell,
  Building2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  CreditCard,
  FileClock,
  FileText,
  Grid2X2,
  LayoutDashboard,
  Menu,
  Package,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Star,
  Tags,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { GlobalSearch } from "@/components/admin/global-search";
import { MODULES } from "@/lib/admin/navigation";
import type { AdminIdentity } from "@/lib/admin/auth";
import type { AdminPermission } from "@/lib/admin/permissions";

const iconByHref: Record<string, typeof LayoutDashboard> = {
  "/admin": LayoutDashboard,
  "/admin/businesses": Building2,
  "/admin/customers": Users,
  "/admin/reviews": Star,
  "/admin/moderation": ShieldAlert,
  "/admin/verification": ShieldCheck,
  "/admin/disputes": CircleHelp,
  "/admin/products": Package,
  "/admin/categories": Tags,
  "/admin/trust": Shield,
  "/admin/subscriptions": CreditCard,
  "/admin/finance": Wallet,
  "/admin/support": CircleHelp,
  "/admin/content": FileText,
  "/admin/notifications": Bell,
  "/admin/analytics": BarChart3,
  "/admin/team": Users,
  "/admin/audit": FileClock,
  "/admin/settings": Settings,
  "/admin/health": Activity,
};

const roleLabels: Record<AdminIdentity["role"], string> = {
  super_admin: "Super Admin",
  moderator: "Moderator",
  support_agent: "Support Agent",
  verification_officer: "Verification Officer",
  finance_manager: "Finance Manager",
  analyst: "Analyst",
};

interface AdminShellProps {
  admin: AdminIdentity;
  permissions: readonly AdminPermission[];
  children: ReactNode;
  preview?: boolean;
}

export function AdminShell({ admin, permissions, children, preview = false }: AdminShellProps) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [accountError, setAccountError] = useState("");
  const permissionSet = useMemo(() => new Set(permissions), [permissions]);

  const groups = useMemo(() => {
    const all = [
      {
        label: "Workspace",
        items: [
          { label: "Overview", href: "/admin", permission: "overview.read" as const },
          ...MODULES.filter((item) => item.group === "Platform").slice(0, 3),
        ],
      },
      {
        label: "Trust & Safety",
        items: MODULES.filter((item) => item.group === "Trust & Safety"),
      },
      {
        label: "Platform",
        items: MODULES.filter((item) => item.group === "Platform").slice(3),
      },
      {
        label: "Finance & Operations",
        items: MODULES.filter((item) => ["Finance", "Operations"].includes(item.group)),
      },
      {
        label: "Governance",
        items: MODULES.filter((item) => item.group === "Governance"),
      },
    ];
    return all
      .map((group) => ({
        ...group,
        items: group.items.filter((item) => permissionSet.has(item.permission)),
      }))
      .filter((group) => group.items.length > 0);
  }, [permissionSet]);

  const activeLabel =
    pathname === "/admin" || preview
      ? "Overview"
      : MODULES.find((item) => pathname.startsWith(item.href))?.label || "Admin";

  async function signOut() {
    setAccountError("");
    try {
      const response = await fetch("/api/auth/sign-out", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: "{}",
      });
      if (!response.ok) throw new Error("Unable to sign out. Please try again.");
      window.location.assign("/login");
    } catch (error) {
      setAccountError(error instanceof Error ? error.message : "Unable to sign out.");
    }
  }

  return (
    <div className={`admin-shell${collapsed ? " sidebar-collapsed" : ""}${mobileOpen ? " mobile-sidebar-open" : ""}`}>
      {mobileOpen && (
        <button
          className="mobile-backdrop"
          type="button"
          aria-label="Close navigation"
          onClick={() => setMobileOpen(false)}
        />
      )}
      <aside className="sidebar" aria-label="Admin navigation">
        <div className="sidebar-brand">
          <Link className="brand-link" href={preview ? "/preview" : "/admin"} aria-label="VERITY Super Admin home">
            <span className="brand-mark" aria-hidden="true">
              <ShieldCheck size={18} strokeWidth={2.2} />
            </span>
            <span className="brand-copy">
              <span className="brand-wordmark">VERITY</span>
              <span className="brand-admin">SUPER ADMIN</span>
            </span>
          </Link>
          <button
            type="button"
            className="icon-button sidebar-mobile-close"
            aria-label="Close navigation"
            onClick={() => setMobileOpen(false)}
          >
            <X size={18} />
          </button>
        </div>
        <nav className="sidebar-nav" aria-label="Platform administration">
          {groups.map((group) => (
            <div className="nav-group" key={group.label}>
              <p className="nav-group-title">{group.label}</p>
              {group.items.map((item) => {
                const Icon = iconByHref[item.href] || Grid2X2;
                const active = preview
                  ? item.href === "/admin"
                  : item.href === "/admin"
                    ? pathname === "/admin"
                    : pathname === item.href || pathname.startsWith(`${item.href}/`);
                return (
                  <Link
                    className={`nav-link${active ? " active" : ""}`}
                    href={preview ? "/preview" : item.href}
                    key={item.href}
                    aria-current={active ? "page" : undefined}
                    title={collapsed ? item.label : undefined}
                    onClick={() => setMobileOpen(false)}
                  >
                    <Icon size={17} strokeWidth={1.8} aria-hidden="true" />
                    <span className="nav-link-label">{item.label}</span>
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="sidebar-footer">
          <span className="environment-dot" aria-hidden="true" />
          <span className="environment-label">{preview ? "Local preview" : "Protected workspace"}</span>
        </div>
      </aside>

      <div className="main-column">
        <header className="topbar">
          <div className="topbar-leading">
            <button
              type="button"
              className="icon-button mobile-menu-button"
              aria-label="Open navigation"
              onClick={() => setMobileOpen(true)}
            >
              <Menu size={19} />
            </button>
            <button
              type="button"
              className="icon-button collapse-button"
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              onClick={() => setCollapsed((value) => !value)}
            >
              {collapsed ? <ChevronRight size={17} /> : <ChevronLeft size={17} />}
            </button>
            <div className="breadcrumbs" aria-label="Breadcrumb">
              <span>VERITY</span>
              <span className="breadcrumb-separator">/</span>
              <span>Admin</span>
              <span className="breadcrumb-separator">/</span>
              <strong>{activeLabel}</strong>
            </div>
          </div>
          <div className="topbar-actions">
            {preview ? (
              <>
                <span className="preview-mode-chip">PREVIEW · READ ONLY</span>
                <span className="preview-topbar-user">Local preview</span>
              </>
            ) : (
              <>
                <GlobalSearch />
                <div className="popover-anchor">
                  <button
                    type="button"
                    className={`icon-button topbar-notification${notificationsOpen ? " selected" : ""}`}
                    aria-label="Notifications"
                    aria-expanded={notificationsOpen}
                    onClick={() => {
                      setNotificationsOpen((open) => !open);
                      setAccountOpen(false);
                    }}
                  >
                    <Bell size={18} />
                  </button>
                  {notificationsOpen && (
                    <section className="popover notification-popover" aria-label="Notifications">
                      <div className="popover-heading">
                        <strong>Notifications</strong>
                        <span className="popover-muted">Admin</span>
                      </div>
                      <div className="popover-empty">
                        <Bell size={20} aria-hidden="true" />
                        <strong>No admin notifications</strong>
                        <span>
                          Notification delivery is not configured in this foundation phase.
                        </span>
                      </div>
                    </section>
                  )}
                </div>
                <div className="popover-anchor">
                  <button
                    type="button"
                    className="account-trigger"
                    aria-expanded={accountOpen}
                    onClick={() => {
                      setAccountOpen((open) => !open);
                      setNotificationsOpen(false);
                    }}
                  >
                    <span className="avatar" aria-hidden="true">
                      {(admin.name || admin.email).slice(0, 1).toUpperCase()}
                    </span>
                    <span className="account-copy">
                      <strong>{admin.name || admin.email}</strong>
                      <small>{roleLabels[admin.role]}</small>
                    </span>
                    <ChevronDown size={15} aria-hidden="true" />
                  </button>
                  {accountOpen && (
                    <div className="popover account-popover">
                      <div className="account-menu-identity">
                        <strong>{admin.name || "Admin account"}</strong>
                        <span>{admin.email}</span>
                        <small>{roleLabels[admin.role]}</small>
                      </div>
                      {accountError && <p className="account-menu-error" role="alert">{accountError}</p>}
                      <button type="button" className="account-menu-action" onClick={() => void signOut()}>
                        Sign out
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </header>
        <main className="main-content">{children}</main>
      </div>
    </div>
  );
}
