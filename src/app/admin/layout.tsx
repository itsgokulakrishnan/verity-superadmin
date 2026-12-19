import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AdminShell } from "@/components/admin/admin-shell";
import { AdminAccessError, getAdminIdentity } from "@/lib/admin/auth";
import { permissionsForRole } from "@/lib/admin/permissions";

export const dynamic = "force-dynamic";

export default async function AdminLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const requestHeaders = await headers();
  const request = new Request("http://admin.internal", {
    headers: new Headers(requestHeaders),
  });

  try {
    const admin = await getAdminIdentity(request);
    if (!admin) redirect("/login");
    return (
      <AdminShell
        admin={admin}
        permissions={permissionsForRole(admin.role)}
      >
        {children}
      </AdminShell>
    );
  } catch (error) {
    if (error instanceof AdminAccessError && error.status === 403) {
      redirect("/login?reason=unauthorized");
    }
    throw error;
  }
}
