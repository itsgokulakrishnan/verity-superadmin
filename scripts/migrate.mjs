import { readFile, readdir } from "node:fs/promises";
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

const migrationsUrl = new URL("../migrations/", import.meta.url);
const migrationsPath = fileURLToPath(migrationsUrl);
const migrations = (await readdir(migrationsPath))
  .filter((name) => /^\d{3}_[a-z0-9_]+\.sql$/.test(name))
  .sort();
if (!migrations.length) throw new Error("No versioned SQL migrations were found.");
const pool = new Pool({ connectionString, max: 1 });

try {
  await pool.query(
    `CREATE TABLE IF NOT EXISTS platform_admin_schema_migrations (
       version text PRIMARY KEY,
       applied_at timestamptz NOT NULL DEFAULT now()
     )`,
  );
  for (const filename of migrations) {
    const version = filename.replace(/\.sql$/, "");
    const applied = await pool.query(
      "SELECT 1 FROM platform_admin_schema_migrations WHERE version = $1",
      [version],
    );
    if (applied.rowCount) {
      console.log(`${filename} is already applied.`);
      continue;
    }

    const migration = await readFile(new URL(filename, migrationsUrl), "utf8");
    await pool.query("BEGIN");
    try {
      await pool.query(migration);
      await pool.query(
        "INSERT INTO platform_admin_schema_migrations (version) VALUES ($1)",
        [version],
      );
      await pool.query("COMMIT");
      console.log(`Applied ${filename}.`);
    } catch (error) {
      await pool.query("ROLLBACK");
      throw error;
    }
  }
} finally {
  await pool.end();
}
