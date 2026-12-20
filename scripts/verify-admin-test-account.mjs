import { Pool } from "pg";
import {
  assertDevelopmentAuthBaseUrl,
  assertDevelopmentDatabaseBranch,
  getDevelopmentDatabaseConnections,
  getLocalAdminOrigin,
} from "./development-database-target.mjs";
import {
  assertPrivateTerminal,
  promptHidden,
  promptLine,
} from "./private-prompt.mjs";

async function responseCode(response) {
  try {
    const body = await response.json();
    return typeof body?.code === "string" ? body.code.slice(0, 80) : null;
  } catch {
    return null;
  }
}

async function run() {
  const { directConnectionString } = getDevelopmentDatabaseConnections();
  const authBaseUrl = assertDevelopmentAuthBaseUrl(process.env.NEON_AUTH_BASE_URL);
  const appOrigin = getLocalAdminOrigin(process.env.ADMIN_APP_URL);
  const pool = new Pool({
    connectionString: directConnectionString,
    application_name: "verity-admin-test-account-verification",
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000,
    max: 1,
  });
  let otp = "";

  try {
    await assertDevelopmentDatabaseBranch(pool);
    const authHealth = await fetch(
      `${authBaseUrl.href.replace(/\/+$/, "")}/get-session`,
      {
        headers: { accept: "application/json", origin: appOrigin },
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!authHealth.ok) {
      throw new Error(`The development Neon Auth service returned HTTP ${authHealth.status}.`);
    }

    assertPrivateTerminal();
    const email = (await promptLine("Super Admin test-account email: ")).trim();
    if (!email) throw new Error("An email address is required.");

    const account = await pool.query(
      `SELECT u.email, u."emailVerified"
       FROM neon_auth."user" u
       JOIN platform_admin_memberships m ON m.user_id = u.id::text
       WHERE lower(u.email) = lower($1)
         AND m.role = 'super_admin'
         AND m.status = 'active'
         AND EXISTS (
           SELECT 1
           FROM platform_admin_audit_logs l
           WHERE l.actor_user_id = u.id::text
             AND l.action = 'admin.test_account.provisioned'
         )
       LIMIT 1`,
      [email],
    );
    if (!account.rowCount) {
      throw new Error("No active development Super Admin test account matched that email.");
    }
    if (account.rows[0].emailVerified) {
      console.log("The development Super Admin account is already email-verified.");
      return;
    }

    const authUrl = authBaseUrl.href.replace(/\/+$/, "");
    const resend = await fetch(`${authUrl}/email-otp/send-verification-otp`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        origin: appOrigin,
      },
      body: JSON.stringify({
        email: account.rows[0].email,
        type: "email-verification",
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    if (!resend.ok) {
      const code = await responseCode(resend);
      throw new Error(
        `Neon Auth could not send a verification email (HTTP ${resend.status}${code ? `, ${code}` : ""}).`,
      );
    }

    otp = await promptHidden("Enter the 6-digit email verification code: ");
    if (!/^\d{6}$/.test(otp)) {
      throw new Error("The verification code must be six digits.");
    }

    const verification = await fetch(`${authUrl}/email-otp/verify-email`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        origin: appOrigin,
      },
      body: JSON.stringify({ email: account.rows[0].email, otp }),
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    if (!verification.ok) {
      const code = await responseCode(verification);
      throw new Error(
        `Neon Auth rejected the verification code (HTTP ${verification.status}${code ? `, ${code}` : ""}).`,
      );
    }

    const verified = await pool.query(
      `SELECT "emailVerified"
       FROM neon_auth."user"
       WHERE lower(email) = lower($1)
       LIMIT 1`,
      [email],
    );
    if (verified.rows[0]?.emailVerified !== true) {
      throw new Error("Neon Auth accepted the request but the account is not verified yet.");
    }

    console.log("The development Super Admin account is email-verified. Sign in at the local admin login page.");
  } finally {
    otp = "";
    await pool.end();
  }
}

await run();
