import { Pool } from "pg";

const [email, role] = process.argv.slice(2);
const allowedRoles = new Set([
  "super_admin",
  "moderator",
  "support_agent",
  "verification_officer",
  "finance_manager",
  "analyst",
]);
const connectionString =
  process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;

if (!email || !role || !allowedRoles.has(role)) {
  throw new Error(
    "Usage: npm run admin:grant -- <existing-account-email> <super_admin|moderator|support_agent|verification_officer|finance_manager|analyst>",
  );
}
if (!connectionString) {
  throw new Error("Set DATABASE_URL_UNPOOLED or DATABASE_URL before granting access.");
}

const pool = new Pool({ connectionString, max: 1 });

try {
  const result = await pool.query(
    `INSERT INTO platform_admin_memberships (user_id, role, assigned_by)
     SELECT id, $2, 'cli'
     FROM neon_auth."user"
     WHERE lower(email) = lower($1)
     ON CONFLICT (user_id)
     DO UPDATE SET role = EXCLUDED.role, status = 'active', updated_at = now()
     RETURNING user_id, role`,
    [email, role],
  );
  if (!result.rowCount) {
    throw new Error("No existing Neon Auth account matches that email.");
  }
  console.log(`Granted ${result.rows[0].role} access to existing account ${email}.`);
} finally {
  await pool.end();
}
