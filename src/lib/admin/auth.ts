import "server-only";
import type { NextRequest } from "next/server";
import type { Pool, PoolClient } from "pg";
import { getPool } from "@/lib/admin/db";
import {
  hasAdminPermission,
  isAdminRole,
  type AdminPermission,
  type AdminRole,
} from "@/lib/admin/permissions";

export interface AdminIdentity {
  id: string;
  email: string;
  name: string;
  role: AdminRole;
}

export class AdminAccessError extends Error {
  constructor(
    message: string,
    public readonly status: 401 | 403 | 503 | 502 = 401,
  ) {
    super(message);
    this.name = "AdminAccessError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function authOrigin(): string {
  const configuredOrigin = process.env.ADMIN_APP_URL;
  if (!configuredOrigin && process.env.NODE_ENV === "production") {
    throw new AdminAccessError("Admin origin is not configured.", 503);
  }
  return new URL(configuredOrigin || "http://localhost:3000").origin;
}

export async function getAdminIdentity(
  request: NextRequest | Request,
): Promise<AdminIdentity | null> {
  const cookie = request.headers.get("cookie");
  if (!cookie) return null;

  const baseUrl = process.env.NEON_AUTH_BASE_URL?.replace(/\/+$/, "");
  if (!baseUrl) {
    throw new AdminAccessError("Neon Auth is not configured.", 503);
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${baseUrl}/get-session`, {
      headers: {
        accept: "application/json",
        cookie,
        origin: authOrigin(),
      },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new AdminAccessError("Unable to verify the admin sign-in session.", 502);
  }
  if (!upstream.ok) {
    throw new AdminAccessError("Unable to verify the admin sign-in session.", 502);
  }

  let session: unknown;
  try {
    session = await upstream.json();
  } catch {
    throw new AdminAccessError("Neon Auth returned an invalid session response.", 502);
  }
  if (!isRecord(session) || !isRecord(session.user)) {
    return null;
  }

  const user = session.user;
  if (typeof user.id !== "string" || !user.id) return null;
  if (typeof user.email !== "string") {
    throw new AdminAccessError("Neon Auth returned an incomplete user profile.", 502);
  }

  const membership = await getPool().query(
    `SELECT role, status
     FROM platform_admin_memberships
     WHERE user_id = $1
     LIMIT 1`,
    [user.id],
  );
  const row = membership.rows[0] as { role: string; status: string } | undefined;
  if (!row || row.status !== "active" || !isAdminRole(row.role)) {
    throw new AdminAccessError("This account does not have active admin access.", 403);
  }

  return {
    id: user.id,
    email: user.email,
    name: typeof user.name === "string" ? user.name : user.email,
    role: row.role,
  };
}

export async function requireAdminPermission(
  request: NextRequest | Request,
  permission: AdminPermission,
): Promise<AdminIdentity> {
  const identity = await getAdminIdentity(request);
  if (!identity) {
    throw new AdminAccessError("Sign in with an authorized admin account.", 401);
  }
  if (!hasAdminPermission(identity.role, permission)) {
    throw new AdminAccessError("You do not have permission to access this resource.", 403);
  }
  return identity;
}

export async function recordAdminAction(
  identity: AdminIdentity,
  action: string,
  resource: string,
  metadata: Record<string, string | number | boolean | null> = {},
  executor: Pool | PoolClient = getPool(),
): Promise<void> {
  await executor.query(
    `INSERT INTO platform_admin_audit_logs
      (actor_user_id, action, resource, metadata)
     VALUES ($1, $2, $3, $4::jsonb)`,
    [identity.id, action, resource, JSON.stringify(metadata)],
  );
}
