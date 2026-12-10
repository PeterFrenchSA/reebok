import { NextResponse } from "next/server";

// Runs before static-file serving, including old files accidentally left in public/uploads.
export function middleware() {
  return new NextResponse("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
}
export const config = { matcher: "/uploads/:path*" };
