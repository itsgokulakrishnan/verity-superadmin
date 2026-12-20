export const developmentDatabaseTarget = Object.freeze({
  database: "neondb",
  branchId: "br-falling-frog-be8oqcyu",
  endpointId: "ep-sweet-rice-bebkkoz6",
  directHost: "ep-sweet-rice-bebkkoz6.c-9.us-east-2.aws.neon.tech",
});

export function getLocalAdminOrigin(value) {
  let appUrl;
  try {
    appUrl = new URL(value || "http://localhost:3000");
  } catch {
    throw new Error("ADMIN_APP_URL must be a local development URL.");
  }

  if (
    appUrl.protocol !== "http:" ||
    !["localhost", "127.0.0.1"].includes(appUrl.hostname) ||
    appUrl.username ||
    appUrl.password ||
    appUrl.pathname !== "/" ||
    appUrl.search ||
    appUrl.hash
  ) {
    throw new Error("ADMIN_APP_URL must use localhost or 127.0.0.1 over HTTP.");
  }
  return appUrl.origin;
}

export function getDevelopmentDatabaseConnections(environment = process.env) {
  const directConnectionString = environment.DATABASE_URL_UNPOOLED;
  const pooledConnectionString = environment.DATABASE_URL;
  if (!directConnectionString || !pooledConnectionString) {
    throw new Error("Set both DATABASE_URL_UNPOOLED and DATABASE_URL for development.");
  }

  let directUrl;
  let pooledUrl;
  try {
    directUrl = new URL(directConnectionString);
    pooledUrl = new URL(pooledConnectionString);
  } catch {
    throw new Error("The development database connection URL is invalid.");
  }

  const pooledHost = developmentDatabaseTarget.directHost.replace(
    ".c-9.",
    "-pooler.c-9.",
  );
  const databasePath = `/${developmentDatabaseTarget.database}`;
  if (
    directUrl.hostname !== developmentDatabaseTarget.directHost ||
    directUrl.pathname !== databasePath ||
    pooledUrl.hostname !== pooledHost ||
    pooledUrl.pathname !== databasePath
  ) {
    throw new Error("Database URLs must point to the authorized development branch.");
  }

  return {
    directConnectionString,
    pooledConnectionString,
  };
}

export function assertDevelopmentAuthBaseUrl(value) {
  let authUrl;
  try {
    authUrl = new URL(value);
  } catch {
    throw new Error("NEON_AUTH_BASE_URL is invalid.");
  }

  if (
    authUrl.protocol !== "https:" ||
    !authUrl.hostname.startsWith(`${developmentDatabaseTarget.endpointId}.neonauth.`) ||
    authUrl.pathname !== `/${developmentDatabaseTarget.database}/auth` ||
    authUrl.username ||
    authUrl.password ||
    authUrl.search ||
    authUrl.hash
  ) {
    throw new Error("NEON_AUTH_BASE_URL must belong to the authorized development branch.");
  }

  return authUrl;
}

export async function assertDevelopmentDatabaseBranch(queryable) {
  const result = await queryable.query(
    `SELECT current_database() AS database,
            current_setting('neon.branch_id', true) AS branch_id,
            current_setting('neon.endpoint_id', true) AS endpoint_id`,
  );
  const identity = result.rows[0];
  if (
    identity?.database !== developmentDatabaseTarget.database ||
    identity?.branch_id !== developmentDatabaseTarget.branchId ||
    identity?.endpoint_id !== developmentDatabaseTarget.endpointId
  ) {
    throw new Error("The database connection is not the authorized development branch.");
  }
}
