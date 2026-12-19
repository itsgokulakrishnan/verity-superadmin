import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";

const connectionString =
  process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("Set DATABASE_URL_UNPOOLED or DATABASE_URL before migrating.");
}

if (connectionString.includes("-pooler") && !process.env.DATABASE_URL_UNPOOLED) {
  throw new Error(
    "Migrations require DATABASE_URL_UNPOOLED (a direct, non-pooled connection).",
  );
}

const migrationUrl = new URL("../migrations/001_admin_foundation.sql", import.meta.url);
const migration = await readFile(fileURLToPath(migrationUrl), "utf8");
const pool = new Pool({ connectionString, max: 1 });

try {
  await pool.query("BEGIN");
  await pool.query(
    `CREATE TABLE IF NOT EXISTS platform_admin_schema_migrations (
       version text PRIMARY KEY,
       applied_at timestamptz NOT NULL DEFAULT now()
     )`,
  );
  const applied = await pool.query(
    "SELECT 1 FROM platform_admin_schema_migrations WHERE version = $1",
    ["001_admin_foundation"],
  );
  if (applied.rowCount) {
    await pool.query("COMMIT");
    console.log("Admin foundation migration is already applied.");
  } else {
    await pool.query(migration);
    await pool.query(
      "INSERT INTO platform_admin_schema_migrations (version) VALUES ($1)",
      ["001_admin_foundation"],
    );
    await pool.query("COMMIT");
    console.log("Applied 001_admin_foundation.sql.");
  }
} catch (error) {
  await pool.query("ROLLBACK");
  throw error;
} finally {
  await pool.end();
}
