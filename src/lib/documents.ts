import type { Prisma, PrivateDocument } from "@prisma/client";
import { NextResponse } from "next/server";
import type { SessionUser } from "./auth";
import { docUrl, validDocumentId } from "./document-storage";
import { prisma } from "./prisma";
import { hasPermission } from "./rbac";
import { tokensMatch } from "./booking-manage";

export type DocumentKind = "expense" | "payment" | "asset" | "task";
export class RecordError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message);
  }
}
export type Tx = Prisma.TransactionClient;

export async function canSubmitPayment(
  tx: Pick<Tx, "booking">,
  id: string,
  user: SessionUser | null,
  token?: string | null
) {
  const booking = await tx.booking.findUnique({
    where: { id },
    select: { requestedById: true, manageToken: true, source: true }
  });
  return (
    !!booking &&
    (Boolean(user && (hasPermission(user.role, "finance:edit") || booking.requestedById === user.id)) ||
      (booking.source === "EXTERNAL_PUBLIC" && !!token && tokensMatch(booking.manageToken, token)))
  );
}

// Bind once inside the parent write transaction; copying a URL to another record never grants access.
export async function writeAttached<T extends { id: string }>(options: {
  kind: DocumentKind;
  url?: string;
  user: SessionUser | null;
  bookingId?: string;
  write: (tx: Tx) => Promise<T>;
  response: (record: T) => NextResponse;
}) {
  const { kind, url, user, bookingId } = options;
  try {
    const record = await prisma.$transaction(async (tx) => {
      const row = await options.write(tx);
      if (!url) return row;
      const id = url.slice("/api/documents/".length);
      if (!validDocumentId(id) || url !== docUrl(id))
        throw new RecordError("Upload a private document instead of pasting a URL.", 400);
      const doc = await tx.privateDocument.findUnique({ where: { id } });
      if (doc?.kind === kind && doc.recordId === row.id) return row;
      const claimable =
        doc &&
        !doc.recordId &&
        (doc.bookingId
          ? kind === "payment" && doc.bookingId === bookingId
          : !!user && doc.ownerId === user.id);
      if (
        !claimable ||
        !(
          await tx.privateDocument.updateMany({
            where: { id, recordId: null },
            data: { kind, recordId: row.id }
          })
        ).count
      )
        throw new RecordError("Document is unavailable for this record.", 403);
      return row;
    });
    return options.response(record);
  } catch (e) {
    if (e instanceof RecordError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}

export async function canReadDocument(doc: PrivateDocument, user: SessionUser | null, token?: string) {
  const id = doc.recordId;
  if (!id)
    return doc.bookingId
      ? canSubmitPayment(prisma, doc.bookingId, user, token)
      : !!user && doc.ownerId === user.id;
  const url = docUrl(doc.id);
  const finance = !!user && hasPermission(user.role, "finance:view");
  if (doc.kind === "expense")
    return finance && !!(await prisma.expense.count({ where: { id, invoiceFileUrl: url } }));
  if (doc.kind === "asset")
    return (
      !!user &&
      hasPermission(user.role, "maintenance:view") &&
      !!(await prisma.asset.count({ where: { id, warrantyFileUrl: url } }))
    );
  if (doc.kind === "task")
    return (
      !!user &&
      hasPermission(user.role, "maintenance:view") &&
      !!(await prisma.maintenanceTask.count({
        where: {
          id,
          invoiceFileUrl: url,
          ...(finance ? {} : { OR: [{ createdById: user.id }, { assignedToId: user.id }] })
        }
      }))
    );
  if (doc.kind === "payment") {
    const payment = await prisma.payment.findFirst({
      where: { id, proofFileUrl: url },
      select: { bookingId: true }
    });
    return (
      !!payment &&
      (finance || (!!payment.bookingId && (await canSubmitPayment(prisma, payment.bookingId, user, token))))
    );
  }
  return false;
}
