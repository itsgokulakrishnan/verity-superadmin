import { NextRequest, NextResponse } from "next/server";
import {
  isAllowedAuthEndpoint,
  isSameOriginMutation,
} from "@/lib/admin/auth-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function proxy(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const path = (await context.params).path.join("/");
  const method = request.method.toUpperCase();
  if (!process.env.ADMIN_APP_URL && process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "Admin origin is not configured." }, { status: 503 });
  }
  const canonicalOrigin = new URL(
    process.env.ADMIN_APP_URL || "http://localhost:3000",
  ).origin;

  if (!isAllowedAuthEndpoint(path, method)) {
    return NextResponse.json({ error: "Authentication endpoint is not available." }, { status: 404 });
  }
  if (method === "POST" && !isSameOriginMutation(request.headers.get("origin"), canonicalOrigin)) {
    return NextResponse.json({ error: "Cross-origin authentication request rejected." }, { status: 403 });
  }

  const authBaseUrl = process.env.NEON_AUTH_BASE_URL?.replace(/\/+$/, "");
  if (!authBaseUrl) {
    return NextResponse.json({ error: "Neon Auth is not configured." }, { status: 503 });
  }

  let body: string | undefined;
  if (method === "POST") {
    body = await request.text();
    if (body.length > 16 * 1024) {
      return NextResponse.json({ error: "Authentication request is too large." }, { status: 413 });
    }
  }

  const upstreamUrl = new URL(`${authBaseUrl}/${path}`);
  const verifier = method === "GET"
    ? request.nextUrl.searchParams.get("neon_auth_session_verifier")
    : null;
  if (verifier) {
    if (verifier.length > 4096) {
      return NextResponse.json({ error: "Authentication verifier is invalid." }, { status: 400 });
    }
    upstreamUrl.searchParams.set("neon_auth_session_verifier", verifier);
  }

  let upstream: Response;
  try {
    upstream = await fetch(upstreamUrl, {
      method,
      headers: {
        accept: request.headers.get("accept") || "application/json",
        ...(request.headers.get("content-type")
          ? { "content-type": request.headers.get("content-type")! }
          : {}),
        ...(request.headers.get("cookie")
          ? { cookie: request.headers.get("cookie")! }
          : {}),
        origin: canonicalOrigin,
      },
      body,
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    return NextResponse.json({ error: "Unable to contact the authentication service." }, { status: 502 });
  }

  const headers = new Headers({
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  const contentType = upstream.headers.get("content-type");
  if (contentType) headers.set("Content-Type", contentType);
  const cookies = upstream.headers.getSetCookie?.() ?? [];
  for (const cookie of cookies) {
    headers.append(
      "Set-Cookie",
      cookie.replace(/;\s*Domain=[^;]+/i, "").replace(/;\s*Path=[^;]+/i, "; Path=/"),
    );
  }

  const responseBody = [204, 205, 304].includes(upstream.status)
    ? null
    : await upstream.arrayBuffer();
  return new Response(responseBody, {
    status: upstream.status,
    headers,
  });
}

export const GET = proxy;
export const POST = proxy;
