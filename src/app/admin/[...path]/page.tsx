import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { AdminAccessError, getAdminIdentity } from "@/lib/admin/auth";
import { hasAdminPermission } from "@/lib/admin/permissions";
import { MODULES } from "@/lib/admin/navigation";

export const dynamic = "force-dynamic";

export default async function AdminModulePage({
  params,
}: {
  params: Promise<{ path: string[] }>;
}) {
  const { path } = await params;
  const module = MODULES.find((item) => item.href === `/admin/${path[0]}`);
  if (!module) notFound();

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
  if (!admin || !hasAdminPermission(admin.role, module.permission)) {
    notFound();
  }

  return (
    <section className="module-placeholder">
      <p className="eyebrow">Admin workspace</p>
      <h1>{module.label}</h1>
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
