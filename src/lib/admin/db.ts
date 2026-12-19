import { Pool } from "pg";

declare global {
  // eslint-disable-next-line no-var
  var verityAdminPool: Pool | undefined;
}

export function getPool(): Pool {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not configured.");
  }

  if (!globalThis.verityAdminPool) {
    globalThis.verityAdminPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      application_name: "verity-superadmin",
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30000,
      max: 5,
    });
  }
  return globalThis.verityAdminPool;
}
