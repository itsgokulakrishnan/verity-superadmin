import { createInterface } from "node:readline";
import { Pool } from "pg";
import {
  assertDevelopmentAuthBaseUrl,
  assertDevelopmentDatabaseBranch,
  getDevelopmentDatabaseConnections,
} from "./development-database-target.mjs";

function getLocalAppOrigin(value) {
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

function promptHidden(label) {
  return new Promise((resolve, reject) => {
    let value = "";
    const wasRaw = process.stdin.isRaw;

    const finish = (error) => {
      process.stdin.off("data", onData);
      process.stdin.setRawMode(wasRaw);
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value);
    };

    const onData = (chunk) => {
      for (const character of chunk.toString()) {
        if (character === "\u0003" || character === "\u0004") {
          finish(new Error("Account setup cancelled."));
          return;
        }
        if (character === "\r" || character === "\n") {
          finish();
          return;
        }
        if (character === "\u007f" || character === "\b") {
          const characters = Array.from(value);
          if (characters.length) {
            characters.pop();
            value = characters.join("");
            process.stdout.write("\b \b");
          }
          continue;
        }
        if (!/[\u0000-\u001f\u007f]/.test(character)) {
          value += character;
          process.stdout.write("*");
        }
      }
    };

    process.stdout.write(label);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", onData);
  });
}

async function promptCredentials() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Run this setup command in a private interactive terminal.");
  }

  const readline = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  let email;
  try {
    email = (await new Promise((resolve) => {
      readline.question("Admin test-account email: ", resolve);
    })).trim();
  } finally {
    readline.close();
  }

  if (!email) throw new Error("An email address is required.");
  const password = await promptHidden("Password (minimum 12 characters): ");
  if (password.length < 12) {
    throw new Error("Use a password with at least 12 characters.");
  }
  const confirmation = await promptHidden("Confirm password: ");
  if (password !== confirmation) {
    throw new Error("The passwords did not match.");
  }
  return { email, password };
}

function cookieHeader(response) {
  const cookies = response.headers.getSetCookie?.() ?? [];
  const pairs = cookies
    .map((cookie) => cookie.split(";", 1)[0])
    .filter(Boolean);
  if (!pairs.length) throw new Error("Authentication did not return a session cookie.");
  return pairs.join("; ");
}

async function readJson(response, message) {
  try {
    return await response.json();
  } catch {
    throw new Error(message);
  }
}

async function postJson(url, body, origin, cookie) {
  return fetch(url, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      origin,
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
}

async function run() {
  const { directConnectionString } = getDevelopmentDatabaseConnections();
  const authBaseUrl = assertDevelopmentAuthBaseUrl(process.env.NEON_AUTH_BASE_URL);
  const appOrigin = getLocalAppOrigin(process.env.ADMIN_APP_URL);
  const pool = new Pool({
    connectionString: directConnectionString,
    application_name: "verity-admin-test-account-setup",
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000,
    max: 1,
  });

  let password = "";
  try {
    await assertDevelopmentDatabaseBranch(pool);
    const schema = await pool.query(
      `SELECT to_regclass('public.platform_admin_memberships') AS memberships,
              to_regclass('public.platform_admin_audit_logs') AS audit_logs`,
    );
    if (!schema.rows[0]?.memberships || !schema.rows[0]?.audit_logs) {
      throw new Error("Admin membership and audit tables must exist before account setup.");
    }

    const authHealth = await fetch(`${authBaseUrl.href.replace(/\/+$/, "")}/get-session`, {
      headers: { accept: "application/json", origin: appOrigin },
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    if (!authHealth.ok) {
      throw new Error(`The development Neon Auth service returned HTTP ${authHealth.status}.`);
    }

    const appHealth = await fetch(`${appOrigin}/login`, {
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    if (!appHealth.ok) {
      throw new Error(`The local admin preview returned HTTP ${appHealth.status}. Start it before setup.`);
    }

    const credentials = await promptCredentials();
    password = credentials.password;

    const existing = await pool.query(
      `SELECT id
       FROM neon_auth."user"
       WHERE lower(email) = lower($1)
       LIMIT 1`,
      [credentials.email],
    );
    let userId = existing.rows[0]?.id;

    if (!userId) {
      const signup = await postJson(
        `${authBaseUrl.href.replace(/\/+$/, "")}/sign-up/email`,
        {
          name: "VERITY Super Admin Test",
          email: credentials.email,
          password,
        },
        appOrigin,
      );
      if (!signup.ok) {
        throw new Error(`Neon Auth account creation returned HTTP ${signup.status}.`);
      }
      const signupResult = await readJson(signup, "Neon Auth returned an invalid account-creation response.");
      if (typeof signupResult.user?.id !== "string" || !signupResult.user.id) {
        throw new Error("Neon Auth did not confirm the new account identity.");
      }
      userId = signupResult.user.id;
    }

    const signin = await postJson(
      `${appOrigin}/api/auth/sign-in/email`,
      { email: credentials.email, password, rememberMe: true },
      appOrigin,
    );
    if (!signin.ok) {
      throw new Error(
        `Sign-in returned HTTP ${signin.status}. If email verification is required, verify the account and rerun this command.`,
      );
    }
    const cookie = cookieHeader(signin);

    const sessionResponse = await fetch(`${appOrigin}/api/auth/get-session`, {
      headers: { accept: "application/json", cookie, origin: appOrigin },
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    const session = await readJson(sessionResponse, "The sign-in session response was invalid.");
    if (
      !sessionResponse.ok ||
      session.user?.id !== userId ||
      session.user?.email?.toLowerCase() !== credentials.email.toLowerCase()
    ) {
      throw new Error("Neon Auth did not establish the expected development account session.");
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const inserted = await client.query(
        `INSERT INTO platform_admin_memberships (user_id, role, status, assigned_by)
         SELECT id, 'super_admin', 'active', 'local_test_account_setup'
         FROM neon_auth."user"
         WHERE id = $1 AND lower(email) = lower($2)
         ON CONFLICT (user_id) DO NOTHING
         RETURNING user_id`,
        [userId, credentials.email],
      );
      if (inserted.rowCount) {
        await client.query(
          `INSERT INTO platform_admin_audit_logs
            (actor_user_id, action, resource, resource_id, metadata)
           VALUES ($1, 'admin.test_account.provisioned', 'admin_membership', $1,
                   '{"role":"super_admin","source":"local_private_cli"}'::jsonb)`,
          [userId],
        );
      } else {
        const membership = await client.query(
          `SELECT role, status
           FROM platform_admin_memberships
           WHERE user_id = $1`,
          [userId],
        );
        if (
          membership.rows[0]?.role !== "super_admin" ||
          membership.rows[0]?.status !== "active"
        ) {
          throw new Error("The account already has a different or inactive admin role; no role was changed.");
        }
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    const adminSessionResponse = await fetch(`${appOrigin}/api/admin/session`, {
      headers: { accept: "application/json", cookie, origin: appOrigin },
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    const adminSession = await readJson(adminSessionResponse, "The admin access response was invalid.");
    if (!adminSessionResponse.ok || adminSession.role !== "super_admin") {
      throw new Error(`The protected admin session check returned HTTP ${adminSessionResponse.status}.`);
    }

    const adminPage = await fetch(`${appOrigin}/admin`, {
      headers: { cookie, origin: appOrigin },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
    if (!adminPage.ok) {
      throw new Error(`The protected admin page returned HTTP ${adminPage.status}.`);
    }

    const signout = await postJson(
      `${appOrigin}/api/auth/sign-out`,
      {},
      appOrigin,
      cookie,
    );
    if (!signout.ok) {
      throw new Error(`Sign-out returned HTTP ${signout.status}.`);
    }

    const postLogoutSession = await fetch(`${appOrigin}/api/auth/get-session`, {
      headers: { accept: "application/json", cookie, origin: appOrigin },
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    const loggedOut = await readJson(postLogoutSession, "The post-logout session response was invalid.");
    if (!postLogoutSession.ok || loggedOut.user?.id) {
      throw new Error("Neon Auth still returned an active session after sign-out.");
    }

    const deniedSession = await fetch(`${appOrigin}/api/admin/session`, {
      headers: { accept: "application/json", cookie, origin: appOrigin },
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    if (deniedSession.status !== 401) {
      throw new Error("The protected admin API did not reject the signed-out session.");
    }

    const deniedPage = await fetch(`${appOrigin}/admin`, {
      headers: { cookie, origin: appOrigin },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
    if (
      ![307, 308].includes(deniedPage.status) ||
      deniedPage.headers.get("location") !== "/login"
    ) {
      throw new Error("The protected admin page did not redirect the signed-out session.");
    }

    console.log("Development test account is active as Super Admin.");
    console.log("Passed: email/password sign-in, session lookup, admin API/page access, sign-out, and post-logout denial.");
  } finally {
    password = "";
    await pool.end();
  }
}

await run();
