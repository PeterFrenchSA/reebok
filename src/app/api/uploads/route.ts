import { boundedBody, BodyTooLarge } from "@/lib/bounded-body";
import { createHash, randomBytes } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { docUrl, MAX_BYTES, MIME, privateRoot } from "@/lib/document-storage";
import { canSubmitPayment } from "@/lib/documents";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, rateLimitKey, rateLimitResponse } from "@/lib/rate-limit";
import { rejectForeignWrite } from "@/lib/write-origin";

export async function POST(req: NextRequest) {
  const origin = rejectForeignWrite(req);
  if (origin) return origin;
  const user = await getSessionUser(req);
  const bookingId = req.headers.get("x-booking-reference");
  const token = req.headers.get("authorization")?.match(/^Bearer (.{1,256})$/)?.[1];
  const limit = checkRateLimit({
    namespace: "documents:upload",
    key: rateLimitKey(req, user?.id),
    limit: 25,
    windowMs: 15 * 60000
  });
  if (!limit.ok) return rateLimitResponse(limit);
  if (!user && (!bookingId || !token))
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  if (bookingId && !(await canSubmitPayment(prisma, bookingId, user, token)))
    return NextResponse.json({ error: "Booking unavailable." }, { status: 403 });
  let form: FormData;
  try {
    const body = await boundedBody(req, MAX_BYTES + 65536);
    form = await new Response(body, {
      headers: { "content-type": req.headers.get("content-type") ?? "" }
    }).formData();
  } catch (e) {
    return NextResponse.json(
      { error: "Invalid upload or file exceeds 10 MB." },
      { status: e instanceof BodyTooLarge ? 413 : 400 }
    );
  }
  const file = form.get("file");
  if (!(file instanceof File) || !file.size || file.size > MAX_BYTES)
    return NextResponse.json({ error: "Choose a document of 1 byte to 10 MB." }, { status: 400 });
  const filename = path
    .basename(file.name)
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .slice(-180);
  const types = MIME[path.extname(filename).toLowerCase()];
  if (!types || (file.type && !types.includes(file.type)))
    return NextResponse.json({ error: "Unsupported document type." }, { status: 400 });
  const id = randomBytes(16).toString("hex");
  const dest = path.join(await privateRoot(), id);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await writeFile(dest, bytes, { flag: "wx", mode: 0o600 });
  try {
    await prisma.privateDocument.create({ data: { id, filename, sha256, ownerId: user?.id, bookingId } });
  } catch (error) {
    await unlink(dest);
    throw error;
  }
  return NextResponse.json({ url: docUrl(id), name: filename, size: file.size, contentType: types[0] });
}
