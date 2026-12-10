import { canSubmitPayment, RecordError, writeAttached } from "@/lib/documents";
import { rejectForeignWrite } from "@/lib/write-origin";
import { PaymentMethod, PaymentStatus, Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { buildSubscriptionCoverage } from "@/lib/fees";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, rateLimitKey, rateLimitResponse } from "@/lib/rate-limit";
import { hasPermission } from "@/lib/rbac";

const documentUrlSchema = z
  .string()
  .max(2048)
  .refine(
    (value) => value.startsWith("/") || /^https?:\/\//.test(value),
    "Document URL must be absolute or root-relative."
  );

const createPaymentSchema = z.object({
  bookingId: z.string().optional(),
  subscriptionUserId: z.string().optional(),
  amount: z.number().positive(),
  currency: z.string().default("ZAR"),
  method: z.nativeEnum(PaymentMethod),
  status: z.nativeEnum(PaymentStatus).default(PaymentStatus.PENDING),
  reference: z.string().max(120).optional(),
  proofFileUrl: documentUrlSchema.optional(),
  paidAt: z.coerce.date().optional(),
  monthsCovered: z.number().int().positive().max(24).default(1),
  periodStart: z.coerce.date().optional(),
  gatewayProvider: z.string().max(50).optional(),
  gatewayPayload: z.unknown().optional()
});

export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user || !hasPermission(user.role, "finance:view")) {
    return NextResponse.json({ error: "Finance view permission required" }, { status: 403 });
  }

  const payments = await prisma.payment.findMany({
    orderBy: { createdAt: "desc" },
    take: 200,
    include: {
      booking: { select: { id: true, startDate: true, endDate: true } },
      payer: { select: { id: true, name: true, email: true } }
    }
  });

  const visiblePayments = hasPermission(user.role, "finance:edit")
    ? payments
    : payments.map(({ gatewayPayload: _gatewayPayload, ...payment }) => payment);
  return NextResponse.json({ payments: visiblePayments });
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  const origin = rejectForeignWrite(req);
  if (origin) return origin;
  const body = await req.json().catch(() => null);
  const parsed = createPaymentSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const data = parsed.data;
  const canEditFinance = Boolean(user && hasPermission(user.role, "finance:edit"));

  if (Boolean(data.bookingId) === Boolean(data.subscriptionUserId)) {
    return NextResponse.json(
      { error: "Provide exactly one of bookingId and subscriptionUserId" },
      { status: 400 }
    );
  }

  if (!canEditFinance) {
    const rateLimit = checkRateLimit({
      namespace: "payments:create",
      key: rateLimitKey(req, data.bookingId ?? "unknown-booking"),
      limit: 20,
      windowMs: 15 * 60 * 1000
    });
    if (!rateLimit.ok) {
      return rateLimitResponse(rateLimit);
    }
  }

  if (data.subscriptionUserId && !canEditFinance) {
    return NextResponse.json(
      { error: "Only finance administrators can post subscription payments" },
      { status: 403 }
    );
  }

  if (
    !canEditFinance &&
    (data.status !== PaymentStatus.PENDING ||
      data.paidAt ||
      data.gatewayProvider ||
      data.gatewayPayload !== undefined)
  ) {
    return NextResponse.json(
      { error: "Only finance admins can confirm payments or submit gateway payment metadata." },
      { status: 403 }
    );
  }

  const token = req.headers.get("authorization")?.match(/^Bearer (.{1,256})$/)?.[1];
  return writeAttached({
    kind: "payment",
    url: data.proofFileUrl,
    user,
    bookingId: data.bookingId,
    write: async (tx) => {
      if (data.bookingId && !(await canSubmitPayment(tx, data.bookingId, user, token))) {
        throw new RecordError("Booking not found or access denied.", 404);
      }
      const existingSubscription = data.subscriptionUserId
        ? await tx.subscription.findUnique({ where: { userId: data.subscriptionUserId } })
        : null;
      const now = new Date();
      const feeConfig =
        data.subscriptionUserId && !existingSubscription
          ? await tx.feeConfig.findFirst({
              where: {
                isActive: true,
                effectiveFrom: { lte: now },
                OR: [{ effectiveTo: null }, { effectiveTo: { gte: now } }]
              },
              orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }, { id: "desc" }]
            })
          : null;
      if (data.subscriptionUserId && !existingSubscription && !feeConfig) {
        throw new RecordError(
          "Configure this member's subscription or publish a current subscription default in Pricing & Rooms before recording payment.",
          503
        );
      }

      const payment = await tx.payment.create({
        data: {
          bookingId: data.bookingId,
          payerId: user?.id,
          amount: data.amount,
          currency: data.currency,
          method: data.method,
          status: data.status,
          reference: data.reference,
          proofFileUrl: data.proofFileUrl,
          paidAt: data.paidAt,
          monthsCovered: data.monthsCovered,
          periodStart: data.periodStart,
          periodEnd: data.periodStart
            ? buildSubscriptionCoverage(data.periodStart, data.monthsCovered).periodEnd
            : undefined,
          gatewayProvider: data.gatewayProvider,
          gatewayPayload: data.gatewayPayload as Prisma.InputJsonValue | undefined
        }
      });

      if (data.subscriptionUserId) {
        const subscription =
          existingSubscription ??
          (await tx.subscription.create({
            data: {
              userId: data.subscriptionUserId,
              monthlyAmount: feeConfig!.monthlyMemberSubscription,
              reminderEnabled: true,
              arrearsAmount: 0
            }
          }));

        const periodStart = data.periodStart ?? new Date();
        const coverage = buildSubscriptionCoverage(periodStart, data.monthsCovered);

        await tx.subscriptionPayment.create({
          data: {
            subscriptionId: subscription.id,
            paymentId: payment.id,
            periodStart: coverage.periodStart,
            periodEnd: coverage.periodEnd,
            monthsCovered: data.monthsCovered
          }
        });

        if (data.status === PaymentStatus.CONFIRMED) {
          await tx.subscription.update({
            where: { id: subscription.id },
            data: {
              lastPaymentDate: data.paidAt ?? new Date(),
              nextDueDate: new Date(coverage.periodEnd.getTime() + 86400000)
            }
          });
        }
      }

      return payment;
    },
    response: (payment) => NextResponse.json({ payment }, { status: 201 })
  });
}
