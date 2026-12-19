"use client";

import { FormEvent, useEffect, useState } from "react";
import { ArrowRight, ShieldCheck } from "lucide-react";

export function LoginForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [reason, setReason] = useState("");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("reason") === "unauthorized") {
      setReason("This account does not have active admin access.");
    }
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const signIn = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ email, password, rememberMe: true }),
      });
      if (!signIn.ok) {
        const result = await signIn.json().catch(() => ({}));
        throw new Error(result.message || result.error || "Unable to sign in.");
      }

      const session = await fetch("/api/admin/session", {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (session.status === 403) {
        setReason("This account does not have active admin access.");
        return;
      }
      if (!session.ok) {
        const result = await session.json().catch(() => ({}));
        throw new Error(result.error || "Unable to verify admin access.");
      }
      window.location.assign("/admin");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to sign in.");
    } finally {
      setBusy(false);
    }
  }

  async function signOutNonAdmin() {
    try {
      const response = await fetch("/api/auth/sign-out", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: "{}",
      });
      if (!response.ok) throw new Error("Unable to sign out. Please try again.");
      setReason("");
      setMessage("You have been signed out.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to sign out.");
    }
  }

  return (
    <main className="login-page">
      <section className="login-card" aria-labelledby="login-title">
        <div className="login-brand">
          <span className="brand-mark" aria-hidden="true">
            <ShieldCheck size={19} strokeWidth={2.2} />
          </span>
          <span className="brand-wordmark">VERITY</span>
          <span className="brand-divider" aria-hidden="true" />
          <span className="brand-admin">ADMIN</span>
        </div>
        <div className="login-heading">
          <p className="eyebrow">Protected workspace</p>
          <h1 id="login-title">Sign in to Super Admin</h1>
          <p>Use your existing VERITY account with an assigned admin role.</p>
        </div>
        {reason && (
          <div className="notice notice-error" role="alert">
            <span>{reason}</span>
            <button type="button" className="text-button" onClick={signOutNonAdmin}>
              Sign out
            </button>
          </div>
        )}
        {message && (
          <div className="notice notice-error" role="alert">
            {message}
          </div>
        )}
        <form className="login-form" onSubmit={submit}>
          <label htmlFor="admin-email">Email address</label>
          <input
            id="admin-email"
            autoComplete="username"
            autoCapitalize="none"
            inputMode="email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
          <label htmlFor="admin-password">Password</label>
          <input
            id="admin-password"
            autoComplete="current-password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
          />
          <button type="submit" className="button button-primary login-submit" disabled={busy}>
            {busy ? "Verifying access…" : "Sign in securely"}
            {!busy && <ArrowRight size={16} aria-hidden="true" />}
          </button>
        </form>
        <p className="login-footnote">
          Admin access is provisioned internally. There is no public registration.
        </p>
      </section>
    </main>
  );
}
