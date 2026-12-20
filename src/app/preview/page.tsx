import { notFound } from "next/navigation";
import { AdminShell } from "@/components/admin/admin-shell";
import { OverviewDashboard } from "@/components/admin/overview-dashboard";
import { permissionsForRole } from "@/lib/admin/permissions";

export const dynamic = "force-dynamic";

export default function LocalPreviewPage() {
  if (process.env.NODE_ENV !== "development") notFound();

  return (
    <AdminShell
      admin={{
        id: "local-preview",
        email: "preview@localhost",
        name: "Local Preview",
        role: "super_admin",
      }}
      permissions={permissionsForRole("super_admin")}
      preview
    >
      <OverviewDashboard preview />
    </AdminShell>
  );
}
