import path from "node:path";
import { NextRequest } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { canReadDocument } from "@/lib/documents";
import { MIME, privateRoot, readBlob, validDocumentId } from "@/lib/document-storage";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const headers = { "Cache-Control": "private, no-store", Vary: "Cookie, Authorization" };
  const missing = () => new Response("Not found", { status: 404, headers });
  const token = req.headers.get("authorization")?.match(/^Bearer (.{1,256})$/)?.[1];
  const user = await getSessionUser(req);
  if (!validDocumentId(id) || (!user && !token)) return missing();
  const doc = await prisma.privateDocument.findUnique({ where: { id } });
  if (!doc || !(await canReadDocument(doc, user, token))) return missing();
  try {
    const bytes = await readBlob(await privateRoot(), id);
    return new Response(new Uint8Array(bytes), {
      headers: {
        ...headers,
        "Content-Type": MIME[path.extname(doc.filename).toLowerCase()]?.[0] || "application/octet-stream",
        "Content-Disposition": 'attachment; filename="' + doc.filename.replace(/[^A-Za-z0-9._-]/g, "_") + '"',
        "X-Content-Type-Options": "nosniff"
      }
    });
  } catch {
    return missing();
  }
}
