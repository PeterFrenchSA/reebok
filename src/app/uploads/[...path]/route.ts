// Legacy URLs are permanently retired, including for authenticated users.
export function GET() {
  return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
}
