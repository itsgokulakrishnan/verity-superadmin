import { NextResponse } from "next/server";
import { AdminAccessError } from "@/lib/admin/auth";

export function jsonError(error: unknown, fallback: string): NextResponse {
  if (error instanceof AdminAccessError) {
    return NextResponse.json(
      { error: error.message },
      { status: error.status, headers: { "Cache-Control": "no-store" } },
    );
  }

  const message = error instanceof Error ? error.message : "Unknown server error.";
  console.error(`[verity-admin] ${fallback}: ${message}`);
  return NextResponse.json(
    { error: fallback },
    { status: 500, headers: { "Cache-Control": "no-store" } },
  );
}
