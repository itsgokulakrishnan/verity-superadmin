"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { createAuthClient } from "@neon/auth/next";
import { ArrowRight, ShieldCheck } from "lucide-react";

const authClient = createAuthClient();

export function LoginForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [mode, setMode] = useState<"signin" | "forgot" | "reset" | "verify">("signin");
  const [resetToken, setResetToken] = useState("");
  const [verificationCode, setVerificationCode] = useState("");
  const [verificationSent, setVerificationSent] = useState(false);
  const emailInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [messageKind, setMessageKind] = useState<"error" | "info" | "success">("error");
  const [reason, setReason] = useState("");

  function showMessage(text: string, kind: "error" | "info" | "success" = "error") {
    setMessage(text);
    setMessageKind(kind);
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("token")) {
      setResetToken(params.get("token") || "");
      setMode("reset");
    }
    if (params.get("reason") === "unauthorized") {
      setReason("This account does not have active admin access.");
    }
    if (params.get("authCallback") === "1") {
      void verifyAdminAccess();
    }
  }, []);

  async function verifyAdminAccess() {
    setBusy(true);
    setMessage("");
    try {
      const authSession = await authClient.getSession();
      if (!authSession.data?.user) {
        throw new Error("Unable to verify the sign-in session.");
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
      setMessage(error instanceof Error ? error.message : "Unable to verify admin access.");
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      if (mode === "forgot") {
        const result = await authClient.requestPasswordReset({
          email,
          redirectTo: `${window.location.origin}/login`,
        });
        if (result.error) throw new Error(result.error.message || "Unable to request a password reset.");
        setMessage("If an account exists for that address, password reset instructions have been sent.");
        return;
      }
      if (mode === "reset") {
        if (!resetToken) throw new Error("This password reset link is invalid or has expired.");
        if (newPassword.length < 12) throw new Error("Use a password with at least 12 characters.");
        if (newPassword !== confirmPassword) throw new Error("The passwords do not match.");
        const result = await authClient.resetPassword({ newPassword, token: resetToken });
        if (result.error) throw new Error(result.error.message || "Unable to reset the password.");
        setMode("signin");
        setResetToken("");
        setNewPassword("");
        setConfirmPassword("");
        showMessage("Password updated. Sign in with your new password.", "success");
        return;
      }

      if (mode === "verify") {
        if (!verificationSent) {
          throw new Error("Request a verification code first.");
        }
        if (!/^[0-9]{6}$/.test(verificationCode)) {
          throw new Error("Enter the six-digit verification code.");
        }
        const verification = await fetch("/api/auth/email-otp/verify-email", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          cache: "no-store",
          signal: AbortSignal.timeout(15000),
          body: JSON.stringify({ email, otp: verificationCode }),
        });
        if (!verification.ok) {
          throw new Error(`Email verification failed (HTTP ${verification.status}). Check the code and try again.`);
        }
        setMode("signin");
        setPassword("");
        setVerificationCode("");
        setVerificationSent(false);
        showMessage("Email verified. Sign in with your password.", "success");
        return;
      }

      const signIn = await authClient.signIn.email({ email, password, rememberMe: true });
      if (signIn.error) {
        const errorMessage = signIn.error.message || "Unable to sign in.";
        if (/email verification required|email not verified/i.test(errorMessage)) {
          setMode("verify");
          setPassword("");
          setVerificationSent(false);
          setVerificationCode("");
          showMessage("Email verification is required. Request a code to continue.", "info");
          return;
        }
        throw new Error(errorMessage);
      }

      await verifyAdminAccess();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to sign in.");
    } finally {
      setBusy(false);
    }
  }

  async function sendVerificationCode() {
    if (!emailInput.current?.reportValidity()) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/auth/email-otp/send-verification-otp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({ email, type: "email-verification" }),
      });
      if (!response.ok) {
        throw new Error(`Unable to send a verification code (HTTP ${response.status}).`);
      }
      setVerificationSent(true);
      showMessage("A verification code was requested. Check your inbox and spam folder.", "success");
    } catch (error) {
      showMessage(error instanceof Error ? error.message : "Unable to send a verification code.");
    } finally {
      setBusy(false);
    }
  }

  async function signOutNonAdmin() {
    try {
      const response = await authClient.signOut();
      if (response.error) throw new Error(response.error.message || "Unable to sign out. Please try again.");
      setReason("");
      setMessage("You have been signed out.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to sign out.");
    }
  }

  async function signInWithGoogle() {
    setBusy(true);
    setMessage("");
    try {
      const result = await authClient.signIn.social({
        provider: "google",
        callbackURL: `${window.location.origin}/login?authCallback=1`,
        requestSignUp: false,
      });
      if (result.error) throw new Error(result.error.message || "Google sign-in could not be started.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Google sign-in could not be started.");
      setBusy(false);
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
          <h1 id="login-title">
            {mode === "forgot" ? "Reset your password" : mode === "reset" ? "Choose a new password" : mode === "verify" ? "Verify your email" : "Sign in to Super Admin"}
          </h1>
          <p>{mode === "verify" ? "Confirm your email address to continue signing in." : "Use your existing VERITY account with an assigned admin role."}</p>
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
          <div className={`notice notice-${messageKind}`} role={messageKind === "error" ? "alert" : "status"}>
            {message}
          </div>
        )}
        <form className="login-form" onSubmit={submit}>
          <label htmlFor="admin-email">Email address</label>
          <input
            id="admin-email"
            ref={emailInput}
            autoComplete="username"
            autoCapitalize="none"
            inputMode="email"
            type="email"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              if (mode === "verify") {
                setVerificationSent(false);
                setVerificationCode("");
                setMessage("");
              }
            }}
            required
            disabled={mode === "reset"}
          />
          {mode === "signin" && (
            <>
              <label htmlFor="admin-password">Password</label>
              <input
                id="admin-password"
                autoComplete="current-password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </>
          )}
          {mode === "reset" && (
            <>
              <label htmlFor="admin-new-password">New password</label>
              <input id="admin-new-password" type="password" autoComplete="new-password" minLength={12} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required />
              <label htmlFor="admin-confirm-password">Confirm new password</label>
              <input id="admin-confirm-password" type="password" autoComplete="new-password" minLength={12} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} required />
            </>
          )}
          {mode === "verify" && verificationSent && (
            <>
              <label htmlFor="admin-verification-code">Six-digit email verification code</label>
              <input
                id="admin-verification-code"
                autoComplete="one-time-code"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                value={verificationCode}
                onChange={(event) => setVerificationCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                required
              />
            </>
          )}
          {mode === "verify" && !verificationSent ? (
            <button type="button" className="button button-primary login-submit" onClick={sendVerificationCode} disabled={busy}>
              {busy ? "Please wait…" : "Send verification code"}
            </button>
          ) : (
            <button type="submit" className="button button-primary login-submit" disabled={busy}>
              {busy ? "Please wait…" : mode === "forgot" ? "Send reset instructions" : mode === "reset" ? "Update password" : mode === "verify" ? "Verify email" : "Sign in securely"}
              {!busy && <ArrowRight size={16} aria-hidden="true" />}
            </button>
          )}
          {mode === "signin" && (
            <>
              <button type="button" className="text-button" onClick={() => { setMode("forgot"); setMessage(""); }}>Forgot password?</button>
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  setMode("verify");
                  setVerificationSent(false);
                  setVerificationCode("");
                  showMessage("Request a code to verify your email address.", "info");
                }}
              >
                Verify email
              </button>
            </>
          )}
          {mode === "verify" && verificationSent && (
            <button type="button" className="text-button" onClick={sendVerificationCode} disabled={busy}>
              Resend code
            </button>
          )}
          {mode !== "signin" && <button type="button" className="text-button" onClick={() => { setMode("signin"); setMessage(""); }}>Back to sign in</button>}
        </form>
        {mode === "signin" && (
          <button type="button" className="button button-secondary login-submit" onClick={signInWithGoogle} disabled={busy}>
            {busy ? "Please wait…" : "Continue with Google"}
          </button>
        )}
        <p className="login-footnote">
          Admin access is provisioned internally. Google sign-in never grants an admin role; there is no public admin registration.
        </p>
      </section>
    </main>
  );
}
