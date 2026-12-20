export function isAllowedAuthEndpoint(path: string, method: string): boolean {
  if (path === "get-session") return method === "GET";
  return [
    "email-otp/send-verification-otp",
    "email-otp/verify-email",
    "request-password-reset",
    "reset-password",
    "sign-in/email",
    "sign-in/social",
    "sign-out",
  ].includes(path) && method === "POST";
}

export function isSameOriginMutation(
  requestOrigin: string | null,
  canonicalOrigin: string,
): boolean {
  if (!requestOrigin) return false;
  try {
    return new URL(requestOrigin).origin === new URL(canonicalOrigin).origin;
  } catch {
    return false;
  }
}
