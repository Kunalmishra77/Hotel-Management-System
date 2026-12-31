"use server";

/**
 * Guest → Take payment across stays — 06 FR-GD-2 (client, 31 Dec 2026).
 * zod → requireUser → (inside one transaction) re-read the guest's balances,
 * allocate oldest-first → authorize payment:record per property → one Payment
 * per stay under one settlementBatchId → PaymentReceived + audit per folio.
 * Balances are read inside the transaction so two cashiers can't overpay a stay.
 */
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { authorize } from "@/lib/permissions";
import { writeAudit } from "@/lib/audit";
import { emitEvent } from "@/lib/events";
import { DomainError, ErrorCode } from "@/lib/errors";
import { toResult, type Result } from "@/lib/result";
import { allocateGuestPayment, dueRows } from "./domain/guest-dues";
import { resolveReceivedAt } from "./domain/payment-date";
import { billingDb, withBillingContext } from "./internal";
import { loadGuestFolios } from "./guest-dues-queries";

const schema = z.object({
  guestId: z.string().min(1).max(40),
  amountPaise: z.number().int().positive(),
  mode: z.enum(["CASH", "CREDIT_CARD", "DEBIT_CARD", "UPI", "BANK_TRANSFER", "ONLINE"]),
  reference: z.string().trim().max(100).optional(),
  receivedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export type GuestPaymentResult = { paid: { code: string; amountPaise: number }[]; remainingDuePaise: number };

const fail = (msg: string): never => {
  throw new DomainError(ErrorCode.VALIDATION_FAILED, msg, { publicMessage: msg });
};

export async function recordGuestPayment(input: unknown): Promise<Result<GuestPaymentResult>> {
  return toResult(async () => {
    const data = schema.parse(input);
    const user = await requireUser();
    const when = resolveReceivedAt(data.receivedOn);
    if (!when.ok) fail(when.message);
    const receivedAt = when.ok ? when.receivedAt : undefined;
    const client = billingDb(user);
    const batchId = randomUUID();

    const result = await withBillingContext(user, () =>
      client.$transaction(async (tx) => {
        const folios = await loadGuestFolios(tx, data.guestId);
        const rows = dueRows(folios.map((f) => f.due));
        const plan = allocateGuestPayment(rows, data.amountPaise);
        if ("error" in plan) return fail(plan.error);
        const byFolio = new Map(folios.map((f) => [f.folioId, f]));
        for (const a of plan) authorize(user, "payment:record", byFolio.get(a.folioId)!.propertyId);
        for (const a of plan) {
          const f = byFolio.get(a.folioId)!;
          await tx.payment.create({
            data: {
              propertyId: f.propertyId, folioId: a.folioId, mode: data.mode, amountPaise: BigInt(a.amountPaise),
              reference: data.reference ?? null, settlementBatchId: batchId, isRefund: false, receivedById: user.userId,
              ...(receivedAt ? { receivedAt } : {}),
            },
          });
          await emitEvent(tx, {
            type: "PaymentReceived", aggregateId: a.folioId, propertyId: f.propertyId,
            payload: { folioId: a.folioId, settlementBatchId: batchId, tenders: [{ mode: data.mode, amountPaise: a.amountPaise }], guestPayment: true },
          });
          await writeAudit(tx, {
            action: "payment:record", entityType: "Folio", entityId: a.folioId, propertyId: f.propertyId,
            reason: `Guest payment across stays (${f.r.code})`,
            after: { settlementBatchId: batchId, totalPaise: a.amountPaise, guestTotalPaise: data.amountPaise, ...(receivedAt ? { backDatedTo: data.receivedOn } : {}) },
          });
        }
        const due = rows.reduce((s, r) => s + r.duePaise, 0);
        return {
          paid: plan.map((a) => ({ code: byFolio.get(a.folioId)!.r.code, amountPaise: a.amountPaise })),
          remainingDuePaise: due - data.amountPaise,
          reservationIds: plan.map((a) => a.reservationId),
        };
      }),
    );
    revalidatePath(`/guests/${data.guestId}`);
    for (const id of result.reservationIds) revalidatePath(`/bookings/${id}/folio`);
    return { paid: result.paid, remainingDuePaise: result.remainingDuePaise };
  });
}
