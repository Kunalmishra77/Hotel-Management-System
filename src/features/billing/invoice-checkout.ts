/**
 * Bills at check-out — 06 (auto-issue) + FR-RV-7 (advance bill auto-revise).
 * NOT a "use server" module: only the check-out / move / transfer / backfill
 * actions call it, after their own authorization.
 */
import { requireUser } from "@/lib/auth";
import { hasPermission } from "@/lib/permissions";
import { logger } from "@/lib/logger";
import { billParts, type PartContext } from "./domain/bill-parts";
import { autoRevisionReason, billsToRevise } from "./domain/advance-bill";
import { billLines } from "./invoice-issue";
import { generateInvoice } from "./invoice-actions";
import { issueRevision } from "./invoice-revise-core";
import { billingDb } from "./internal";

/**
 * Auto-issue the GST tax invoice for a reservation's folio at check-out.
 *
 * Room-nights are posted at check-out, so this is the correct moment to raise the
 * statutory invoice — previously it was only ever created by the manual folio
 * button, so a checked-out + paid stay left no invoice in the register (the
 * reported "billing not appearing" bug). Best-effort + idempotent: never throws
 * (check-out must not depend on it), skips folios that are empty, and no-ops when
 * the caller lacks `invoice:generate` — the manual button stays the fallback.
 *
 * An advance bill issued mid-stay that no longer matches the folio (food or an
 * extra night added after it) gets its next revision here — same number, same
 * bill-to, the stay's final lines (06 FR-RV-7, client 29 Dec 2026).
 */
export async function autoIssueInvoiceOnCheckout(reservationId: string, opts: { renderPdf?: boolean } = {}): Promise<void> {
  try {
    const user = await requireUser();
    const folio = await billingDb(user).folio.findFirst({
      where: { reservationId },
      select: {
        id: true,
        lines: {
          select: {
            id: true, reversalOfId: true, businessDate: true,
            type: true, description: true, quantity: true, unitPaise: true, hsnSac: true, taxRateBps: true,
            amountPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true, placeOfSupplyState: true,
          },
          orderBy: { createdAt: "asc" },
        },
        payments: { select: { mode: true, reference: true, amountPaise: true, isRefund: true } },
        invoices: {
          where: { supersededById: null },
          select: { id: true, type: true, cancelsInvoiceId: true, billPart: true, totalPaise: true, customerName: true, customerGstin: true, customerAddress: true, customerState: true, customerPhone: true, guestName: true },
        },
        reservation: { select: { source: true, extensions: { select: { fromDate: true, toDate: true, source: true } }, guest: { select: { fullName: true, gstNumber: true } }, corporate: { select: { name: true, gstin: true, address: true, state: true } } } },
      },
    });
    if (!folio || folio.lines.length === 0) return;
    if (!hasPermission(user, "invoice:generate")) return;
    const credited = new Set(folio.invoices.filter((i) => i.cancelsInvoiceId).map((i) => i.cancelsInvoiceId));
    const live = folio.invoices.filter((i) => i.type === "TAX_INVOICE" && !credited.has(i.id));
    const ctx: PartContext = { bookingSource: folio.reservation?.source ?? null, extensions: folio.reservation?.extensions ?? [] };
    // Never a ₹0 or negative bill (a discount alone is not a bill — client, 23 Nov 2026).
    const parts = billParts(folio.lines, folio.payments, ctx).filter((p) => p.lineIds.length > 0 && p.chargesPaise > 0);

    // 1) An advance bill that the stay has outgrown → its next revision (FR-RV-7).
    const current = parts.flatMap((p) => {
      try {
        return [{ part: p.part, totalPaise: Number(billLines(folio, p.part).totalPaise) }];
      } catch {
        return []; // e.g. only a discount on this part — nothing to bill
      }
    });
    const revisions = billsToRevise(live.map((i) => ({ id: i.id, billPart: i.billPart, totalPaise: Number(i.totalPaise) })), current);
    for (const r of revisions) {
      const inv = live.find((i) => i.id === r.invoiceId);
      if (!inv) continue;
      try {
        await issueRevision(user, {
          invoiceId: inv.id,
          customerName: inv.customerName,
          customerGstin: inv.customerGstin ?? undefined,
          customerAddress: inv.customerAddress ?? undefined,
          customerState: inv.customerState ?? undefined,
          customerPhone: inv.customerPhone ?? undefined,
          guestName: inv.guestName ?? undefined,
          reason: autoRevisionReason(r),
        }, { permission: "invoice:generate", action: "invoice:revise" });
      } catch (e) {
        logger.error("billing.auto_revise_failed", { invoiceId: inv.id, reason: e instanceof Error ? e.message : "unknown" });
      }
    }

    // 2) A bill not issued yet → issue it. An older whole-stay bill covers every part.
    if (live.some((i) => i.billPart === null)) return;
    const guest = folio.reservation?.guest;
    // A stay on company credit is billed to the company, naming the guest (23 Nov 2026).
    const company = folio.reservation?.corporate;
    const billTo = company
      ? { customerName: company.name, customerGstin: company.gstin ?? undefined, customerAddress: company.address ?? undefined, customerState: company.state ?? undefined, guestName: guest?.fullName }
      : { customerName: guest?.fullName ?? "Guest", customerGstin: guest?.gstNumber ?? undefined };
    // One invoice per bill (an OTA's nights / the direct bill), each best-effort.
    for (const p of parts) {
      if (live.some((i) => i.billPart === p.part)) continue;
      await generateInvoice({
        folioId: folio.id,
        ...billTo,
        billPart: p.part,
      }, { renderPdf: opts.renderPdf !== false });
    }
  } catch (e) {
    // Non-fatal — the manual "Generate GST invoice" action remains the fallback.
    logger.error("billing.auto_issue_failed", { reservationId, reason: e instanceof Error ? e.message : "unknown" });
  }
}
