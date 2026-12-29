/**
 * Invoice PDF rendering + storage (plain module — NOT "use server", so it can be
 * imported by both the invoice action and the download route).
 *
 * Rendering a @react-pdf document is CPU-heavy and blocks Node's single thread,
 * so the go-live bulk import does NOT render inline (that stalled the next
 * request and bounced staff to the login screen). Instead the invoice ROW is
 * created immediately and the PDF is rendered lazily — on first download
 * (`ensureInvoicePdf`) — which happens rarely and one at a time.
 */
import { db } from "@/lib/db";
import { resolveStorageAdapter } from "@/lib/storage";
import { decryptOptional } from "@/lib/crypto/encryption";
import { BOOKING_SOURCE_LABEL, PAYMENT_MODE_LABEL } from "@/lib/constants/company";
import { renderInvoicePdf } from "./invoice-pdf";
import { DIRECT_PART, partOfSource, assignParts, billParts, type PartContext } from "./domain/bill-parts";
import { billPaymentRows } from "./domain/bill-payments";

type PdfMeta = {
  number: string;
  issuedAt: Date;
  customerName: string;
  customerGstin?: string | null;
  customerAddress?: string | null;
  customerState?: string | null;
  customerPhone?: string | null;
  guestName?: string | null;
  placeOfSupply: string;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  documentType?: "TAX_INVOICE" | "CREDIT_NOTE";
  againstNumber?: string | null;
  /** The bill this invoice covers (bill-parts.ts); null/undefined = the whole folio. */
  billPart?: string | null;
};

/** Credit notes are stored under their own key so a copy rendered before the
 *  credit-note title existed (it said "TAX INVOICE") is re-rendered once. */
const pdfKey = (invoiceId: string, type?: string, stamp?: string) =>
  `invoices/${invoiceId}${type === "CREDIT_NOTE" ? "-cn" : ""}${stamp && type !== "CREDIT_NOTE" ? `-p${stamp}` : ""}.pdf`;

/**
 * A short fingerprint of the folio's payments. A tax invoice prints its
 * "Payments received" table (FR-8b), so a payment taken AFTER the bill (an
 * advance bill, a company that pays later) must re-render the stored PDF: the
 * stamp is part of the storage key, and a changed stamp misses the cache.
 */
async function paymentStamp(folioId: string): Promise<string> {
  const ps = await db.unscoped().payment.findMany({ where: { folioId }, select: { id: true, amountPaise: true, isRefund: true, mode: true, receivedAt: true } });
  let h = 0;
  for (const x of ps.map((p) => `${p.id}:${p.amountPaise}:${p.isRefund}:${p.mode}:${p.receivedAt.getTime()}`).sort()) {
    for (let i = 0; i < x.length; i++) h = (Math.imul(h, 31) + x.charCodeAt(i)) | 0;
  }
  return `${ps.length}${(h >>> 0).toString(36)}`;
}

/**
 * Render the styled GST invoice to storage and set `pdfObjectKey` (the only column
 * the invoice_immutable trigger permits to change). Best-effort — a failure leaves
 * a valid invoice with a null key, retried on the next download.
 */
export async function attachInvoicePdf(invoiceId: string, folioId: string, meta: PdfMeta): Promise<string | null> {
  try {
    const bytes = await renderInvoiceBytes(invoiceId, folioId, meta);
    if (!bytes) return null;
    const key = pdfKey(invoiceId, meta.documentType, await paymentStamp(folioId));
    await resolveStorageAdapter().put(key, bytes, { contentType: "application/pdf" });
    await db.unscoped().invoice.update({ where: { id: invoiceId }, data: { pdfObjectKey: key } });
    return key;
  } catch {
    // Non-fatal: the invoice is valid; the render is retried on the next download.
    return null;
  }
}

/** Render the styled GST invoice PDF to bytes (no storage). */
async function renderInvoiceBytes(invoiceId: string, folioId: string, meta: PdfMeta): Promise<Buffer | null> {
  {
    const folio = await db.unscoped().folio.findFirst({
      where: { id: folioId },
      select: {
        propertyId: true,
        lines: {
          select: { id: true, reversalOfId: true, type: true, description: true, hsnSac: true, quantity: true, unitPaise: true, amountPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true, taxRateBps: true, businessDate: true },
          orderBy: { createdAt: "asc" },
        },
        payments: { select: { id: true, mode: true, reference: true, amountPaise: true, isRefund: true, receivedAt: true }, orderBy: { receivedAt: "asc" } },
        reservation: {
          select: {
            checkInDate: true, checkOutDate: true, source: true, corporateId: true,
            extensions: { select: { fromDate: true, toDate: true, source: true } },
            allocations: { select: { room: { select: { number: true } } } },
            guest: { select: { mobile: true, email: true } },
          },
        },
      },
    });
    if (!folio) return null;
    // Prefer the invoice's FROZEN line snapshot (so the PDF matches its own totals
    // and can never go stale); fall back to the live folio for pre-snapshot invoices.
    const snapLines = await db.unscoped().invoiceLine.findMany({
      where: { invoiceId },
      orderBy: { sortOrder: "asc" },
      select: { type: true, description: true, hsnSac: true, quantity: true, unitPaise: true, amountPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true, taxRateBps: true },
    });
    // Fallback (pre-snapshot invoices): hide reversed pairs so the live-folio PDF
    // is also clean (a reversed line + its REVERSAL cancel out).
    const reversedIds = new Set(folio.lines.filter((l) => l.reversalOfId).map((l) => l.reversalOfId));
    const activeFolioLines = folio.lines.filter((l) => l.type !== "REVERSAL" && !reversedIds.has(l.id));
    const lineSource = snapLines.length > 0 ? snapLines : activeFolioLines;
    const property = await db.unscoped().property.findFirst({
      where: { id: folio.propertyId },
      select: { name: true, addressLine1: true, city: true, state: true, pincode: true },
    });
    if (!property) return null;

    const rooms = folio.reservation?.allocations.map((a) => a.room.number).filter(Boolean).join(", ") ?? "";
    // A company bill names the guest who stayed; a manual bill (no stay) has no stay line.
    const stayGuest = meta.guestName || meta.customerName;
    const stayLabel = !folio.reservation ? "" : `Stay of Guest ${stayGuest}${rooms ? ` in Room ${rooms}` : ""} at ${property.name}${property.city ? `, ${property.city}` : ""}`;
    // A part invoice (one bill of a split stay) shows ITS channel, ITS payment
    // modes and the dates of ITS nights — the direct bill handed to the guest
    // never mentions the OTA nights or the OTA's money.
    const part = meta.billPart ?? null;
    const ctx: PartContext = { bookingSource: folio.reservation?.source ?? null, extensions: folio.reservation?.extensions ?? [] };
    const assigned = assignParts(folio.lines, ctx);
    const partLines = part ? folio.lines.filter((l) => assigned.get(l.id) === part) : folio.lines;
    const ownSource = folio.reservation?.source ?? null;
    const source = !part ? ownSource : part === DIRECT_PART ? (ownSource && partOfSource(ownSource) === DIRECT_PART ? ownSource : "DIRECT") : part;
    const partModes = part
      ? (billParts(folio.lines, folio.payments, ctx).find((b) => b.part === part)?.paymentModes ?? [])
      : folio.payments.filter((p) => !p.isRefund).map((p) => p.mode);
    const modes = [...new Set(partModes.map((m) => PAYMENT_MODE_LABEL[m] ?? m))];
    // Every payment that paid THIS bill, with its date and mode (FR-8b).
    const partBill = part ? billParts(folio.lines, folio.payments, ctx).find((b) => b.part === part) : null;
    const payRows = billPaymentRows(folio.payments, part ? (partBill?.allocations ?? []) : null);
    // A stay on company credit: what's still due is payable by the company (23 Nov 2026).
    if (folio.reservation?.corporateId) {
      const all = billParts(folio.lines, folio.payments, ctx);
      const due = part ? (all.find((b) => b.part === part)?.balancePaise ?? 0) : all.reduce((n, b) => n + b.balancePaise, 0);
      if (due > 0) modes.push("Credit (payable by company)");
    }
    // Nights on this bill: first → last + 1. A bill with no room night (food only) keeps the stay dates.
    const reversedNights = new Set(partLines.filter((l) => l.reversalOfId).map((l) => l.reversalOfId));
    const nights = partLines.filter((l) => l.type === "ROOM" && !reversedNights.has(l.id)).map((l) => l.businessDate.getTime()).sort((a, b) => a - b);
    const stayFrom = part && nights.length ? new Date(nights[0]!) : (folio.reservation?.checkInDate ?? null);
    const stayTo = part && nights.length ? new Date(nights.at(-1)! + 86_400_000) : (folio.reservation?.checkOutDate ?? null);
    // Guest contact for the consignee block (stored encrypted; shown to the guest on their own bill).
    const customerMobile = meta.customerPhone || decryptOptional(folio.reservation?.guest?.mobile ?? null);
    const customerEmail = decryptOptional(folio.reservation?.guest?.email ?? null);

    return renderInvoicePdf({
      number: meta.number,
      documentType: meta.documentType ?? "TAX_INVOICE",
      againstNumber: meta.againstNumber ?? null,
      issuedAt: meta.issuedAt,
      branch: property,
      checkInDate: stayFrom,
      checkOutDate: stayTo,
      bookingSource: source ? (BOOKING_SOURCE_LABEL[source] ?? source) : null,
      paymentMethods: modes.length > 0 ? modes.join(", ") : null,
      payments: payRows.map((r) => ({
        receivedAt: r.receivedAt,
        mode: PAYMENT_MODE_LABEL[r.mode] ?? r.mode,
        reference: r.reference,
        amountPaise: r.amountPaise,
        isRefund: r.isRefund,
      })),
      companyCredit: !!folio.reservation?.corporateId,
      customerName: meta.customerName,
      customerGstin: meta.customerGstin ?? null,
      customerAddress: [meta.customerAddress, meta.customerState].filter(Boolean).join(", ") || null,
      guestName: meta.guestName && meta.guestName !== meta.customerName ? meta.guestName : null,
      customerEmail,
      customerMobile,
      placeOfSupply: meta.placeOfSupply,
      stayLabel,
      lines: lineSource.map((l) => ({
        type: String(l.type),
        description: l.description,
        hsnSac: l.hsnSac,
        quantity: l.quantity,
        unitPaise: l.unitPaise,
        amountPaise: Number(l.amountPaise),
        cgstPaise: l.cgstPaise,
        sgstPaise: l.sgstPaise,
        igstPaise: l.igstPaise,
        taxRateBps: l.taxRateBps,
      })),
      taxablePaise: meta.taxablePaise,
      cgstPaise: meta.cgstPaise,
      sgstPaise: meta.sgstPaise,
      igstPaise: meta.igstPaise,
      totalPaise: meta.totalPaise,
    });
  }
}

/**
 * Return the stored PDF key for an invoice, rendering + storing it on the fly if it
 * has none yet (the lazy path for imports that skipped the inline render).
 */
export async function ensureInvoicePdf(invoiceId: string): Promise<string | null> {
  const loaded = await loadInvoiceMeta(invoiceId);
  if (!loaded) return null;
  const { inv, meta } = loaded;
  if (inv.pdfObjectKey && inv.pdfObjectKey === pdfKey(inv.id, inv.type, await paymentStamp(inv.folioId))) return inv.pdfObjectKey;
  return attachInvoicePdf(inv.id, inv.folioId, meta);
}

/**
 * The bill PDF as bytes for an email attachment (06 FR-8c) — rendered fresh in
 * memory, never written to storage, so the messaging worker needs no access to
 * the app's file store. Null when the invoice is missing or the render fails.
 */
export async function invoicePdfForEmail(invoiceId: string): Promise<{ filename: string; content: Buffer } | null> {
  const loaded = await loadInvoiceMeta(invoiceId);
  if (!loaded) return null;
  const content = await renderInvoiceBytes(loaded.inv.id, loaded.inv.folioId, loaded.meta);
  if (!content) return null;
  return { filename: `Bill-${loaded.inv.number.replace(/[^A-Za-z0-9._-]+/g, "-")}.pdf`, content };
}

async function loadInvoiceMeta(invoiceId: string) {
  const inv = await db.unscoped().invoice.findFirst({
    where: { id: invoiceId },
    select: {
      id: true, folioId: true, pdfObjectKey: true, number: true, issuedAt: true, type: true, cancelsInvoiceId: true, billPart: true,
      customerName: true, customerGstin: true, placeOfSupply: true,
      customerAddress: true, customerState: true, customerPhone: true, guestName: true,
      taxableValuePaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true, totalPaise: true,
    },
  });
  if (!inv) return null;
  const against = inv.cancelsInvoiceId
    ? await db.unscoped().invoice.findFirst({ where: { id: inv.cancelsInvoiceId }, select: { number: true } })
    : null;
  const meta: PdfMeta = {
    number: inv.number,
    documentType: inv.type === "CREDIT_NOTE" ? "CREDIT_NOTE" : "TAX_INVOICE",
    againstNumber: against?.number ?? null,
    issuedAt: inv.issuedAt,
    customerName: inv.customerName,
    customerGstin: inv.customerGstin,
    customerAddress: inv.customerAddress,
    customerState: inv.customerState,
    customerPhone: inv.customerPhone,
    guestName: inv.guestName,
    placeOfSupply: inv.placeOfSupply,
    taxablePaise: Number(inv.taxableValuePaise),
    cgstPaise: inv.cgstPaise,
    sgstPaise: inv.sgstPaise,
    igstPaise: inv.igstPaise,
    totalPaise: Number(inv.totalPaise),
    billPart: inv.billPart,
  };
  return { inv, meta };
}
