/**
 * GST tax invoice — Tally-style layout matching the client's reference format.
 *
 * Full-border grid: company (legal-entity) header + invoice/stay meta box, then
 * the consignee, a description table (room stay consolidated to one line with
 * qty = nights, plus each extra charge), amount-in-words, a CGST/SGST summary
 * grouped by HSN·rate, and the declaration + signatory. Amounts render in INR
 * (the default PDF font can't draw the ₹ glyph). All figures come from the
 * folio/invoice in paise; this only formats them.
 */
import { Document, Page, Text, View, Image, StyleSheet, renderToBuffer } from "@react-pdf/renderer";
import React from "react";
import { amountInWords } from "./domain/words";
import { COMPANY_INFO, COMPANY_BANK } from "@/lib/constants/company";
import { PAYMENT_QR_DATA_URI } from "./assets/payment-qr";

export type InvoicePdfLine = {
  type: string; // ROOM, FOOD, LAUNDRY, …
  description: string;
  hsnSac: string | null;
  quantity: number;
  unitPaise: number;
  amountPaise: number; // taxable
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxRateBps: number;
};

export type InvoicePdfData = {
  number: string;
  /** A credit note prints as "CREDIT NOTE" and names the invoice it cancels. */
  documentType?: "TAX_INVOICE" | "CREDIT_NOTE";
  againstNumber?: string | null;
  issuedAt: Date;
  branch: { name: string; addressLine1: string | null; city: string | null; state: string | null; pincode: string | null };
  checkInDate: Date | null;
  checkOutDate: Date | null;
  bookingSource: string | null;
  paymentMethods: string | null;
  /** Every payment that paid this bill, oldest first (FR-8b). Refunds are negative. */
  payments?: { receivedAt: Date; mode: string; reference: string | null; amountPaise: number; isRefund: boolean }[];
  /** Stay on company credit: what is still due is payable by the company. */
  companyCredit?: boolean;
  customerName: string;
  customerGstin: string | null;
  /** Bill-to address (+ state) — required on a B2B invoice (Rule 46). */
  customerAddress?: string | null;
  /** Company bill: the guest who stayed, printed under the company. */
  guestName?: string | null;
  customerEmail: string | null;
  customerMobile: string | null;
  placeOfSupply: string;
  /** e.g. "Stay of Guest Mr Suresh Sharma in Room GF-1 at Hauz Khas D-1/17, New Delhi". */
  stayLabel: string;
  lines: InvoicePdfLine[];
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
};

const INK = "#111827";
const MUTED = "#4b5563";
const BORDER = "#000000";

/** OTA-sourced booking? Drives the "(MakeMyTrip)" consignee tag (client MMT sample).
 *  `bookingSource` is already the human label (BOOKING_SOURCE_LABEL). */
const OTA_LABELS = new Set(["MakeMyTrip", "Booking.com", "Agoda", "Goibibo", "Expedia", "Airbnb"]);
function isOtaSource(bookingSource: string | null): boolean {
  return bookingSource !== null && OTA_LABELS.has(bookingSource);
}

const s = StyleSheet.create({
  page: { paddingTop: 24, paddingBottom: 30, paddingHorizontal: 28, fontSize: 8.5, color: INK, fontFamily: "Helvetica", lineHeight: 1.35 },
  title: { textAlign: "center", fontSize: 11, fontFamily: "Helvetica-Bold", letterSpacing: 1, marginBottom: 4 },
  frame: { borderWidth: 1, borderColor: BORDER },
  row: { flexDirection: "row" },
  // Header: company (left) + meta (right)
  headL: { width: "56%", padding: 6, borderRightWidth: 1, borderRightColor: BORDER },
  headR: { width: "44%" },
  legal: { fontSize: 9.5, fontFamily: "Helvetica-Bold" },
  small: { fontSize: 7.8, color: INK, marginTop: 1 },
  metaRow: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: BORDER },
  metaCellL: { width: "45%", padding: 3, borderRightWidth: 1, borderRightColor: BORDER, fontSize: 7.5, color: MUTED },
  metaCellR: { width: "55%", padding: 3, fontSize: 8, fontFamily: "Helvetica-Bold" },
  consignee: { padding: 6, borderTopWidth: 1, borderTopColor: BORDER },
  cLabel: { fontSize: 7, color: MUTED, textTransform: "uppercase", letterSpacing: 0.5 },
  cName: { fontSize: 9.5, fontFamily: "Helvetica-Bold", marginTop: 1 },
  otaTag: { fontSize: 8, fontFamily: "Helvetica", color: MUTED },
  // Description table
  thead: { flexDirection: "row", borderTopWidth: 1, borderColor: BORDER, backgroundColor: "#f3f4f6" },
  trow: { flexDirection: "row", borderTopWidth: 1, borderColor: BORDER },
  th: { fontSize: 7.5, fontFamily: "Helvetica-Bold", padding: 3 },
  td: { fontSize: 8, padding: 3 },
  cSl: { width: "5%", borderRightWidth: 1, borderColor: BORDER, textAlign: "center" },
  cDesc: { width: "43%", borderRightWidth: 1, borderColor: BORDER },
  cHsn: { width: "13%", borderRightWidth: 1, borderColor: BORDER, textAlign: "center" },
  cQty: { width: "9%", borderRightWidth: 1, borderColor: BORDER, textAlign: "right" },
  cRate: { width: "15%", borderRightWidth: 1, borderColor: BORDER, textAlign: "right" },
  cAmt: { width: "15%", textAlign: "right" },
  words: { padding: 6, borderTopWidth: 1, borderColor: BORDER },
  wLabel: { fontSize: 7, color: MUTED },
  wVal: { fontSize: 9, fontFamily: "Helvetica-Bold", marginTop: 1 },
  // Tax summary table
  txHead: { flexDirection: "row", backgroundColor: "#f3f4f6", borderColor: BORDER },
  txRow: { flexDirection: "row", borderTopWidth: 1, borderColor: BORDER },
  txH: { fontSize: 7, fontFamily: "Helvetica-Bold", padding: 3, textAlign: "center" },
  txD: { fontSize: 7.8, padding: 3 },
  txHsn: { width: "28%", borderRightWidth: 1, borderColor: BORDER },
  txTaxable: { width: "16%", borderRightWidth: 1, borderColor: BORDER, textAlign: "right" },
  txQuad: { width: "12%", borderRightWidth: 1, borderColor: BORDER, textAlign: "right" },
  txTotal: { width: "20%", textAlign: "right" },
  bank: { flexDirection: "row", justifyContent: "space-between", borderTopWidth: 1, borderColor: BORDER },
  bankL: { width: "70%", padding: 6, borderRightWidth: 1, borderColor: BORDER },
  bankR: { width: "30%", padding: 6, alignItems: "center", justifyContent: "center" },
  bankHead: { fontSize: 8, fontFamily: "Helvetica-Bold", marginBottom: 2 },
  qr: { width: 74, height: 74, objectFit: "contain" },
  qrCap: { fontSize: 6.5, color: MUTED, marginTop: 2, textAlign: "center" },
  decl: { padding: 6, borderTopWidth: 1, borderColor: BORDER, flexDirection: "row", justifyContent: "space-between" },
  declText: { fontSize: 7.2, color: MUTED },
  noSign: { fontSize: 8, fontFamily: "Helvetica-Bold", marginTop: 4 },
  sign: { width: "40%", alignItems: "flex-end", justifyContent: "space-between" },
  signFor: { fontSize: 8, fontFamily: "Helvetica-Bold", textAlign: "right" },
  signAuth: { fontSize: 7.5, color: MUTED, marginTop: 26 },
  foot: { textAlign: "center", fontSize: 7, color: MUTED, marginTop: 6 },
});

const money = (paise: number) => (paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** A payment's day in the property's zone (all Woodpecker properties are in India): a 00:30 IST payment is that day, not the UTC day before. */
const fmtPayDay = (d: Date) => new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Asia/Kolkata" });
const fmtDate = (d: Date | null) => (d ? new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" }) : "—");
const pct = (bps: number) => (bps / 100).toFixed(2);

/** Consolidate ROOM lines into one row (qty = nights); keep each extra line. */
function displayLines(lines: InvoicePdfLine[], stayLabel: string): InvoicePdfLine[] {
  // A manual bill (no stay) prints its lines exactly as typed.
  if (!stayLabel) return lines;
  const room = lines.filter((l) => l.type === "ROOM");
  const others = lines.filter((l) => l.type !== "ROOM");
  const out: InvoicePdfLine[] = [];
  if (room.length > 0) {
    const amt = room.reduce((n, l) => n + l.amountPaise, 0);
    out.push({
      type: "ROOM",
      description: stayLabel,
      hsnSac: room[0]!.hsnSac,
      quantity: room.length,
      unitPaise: room[0]!.unitPaise,
      amountPaise: amt,
      cgstPaise: room.reduce((n, l) => n + l.cgstPaise, 0),
      sgstPaise: room.reduce((n, l) => n + l.sgstPaise, 0),
      igstPaise: room.reduce((n, l) => n + l.igstPaise, 0),
      taxRateBps: room[0]!.taxRateBps,
    });
  }
  for (const l of others) out.push(l);
  return out;
}

/** Group by HSN·rate for the CGST/SGST summary table. */
function taxGroups(lines: InvoicePdfLine[]) {
  const map = new Map<string, { hsn: string; bps: number; taxable: number; cgst: number; sgst: number; igst: number }>();
  for (const l of lines) {
    const hsn = l.hsnSac ?? "—";
    const key = `${hsn}|${l.taxRateBps}`;
    const g = map.get(key) ?? { hsn, bps: l.taxRateBps, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    g.taxable += l.amountPaise; g.cgst += l.cgstPaise; g.sgst += l.sgstPaise; g.igst += l.igstPaise;
    map.set(key, g);
  }
  return [...map.values()];
}

function InvoiceDoc({ data }: { data: InvoicePdfData }) {
  const intra = data.igstPaise === 0;
  const disp = displayLines(data.lines, data.stayLabel);
  const groups = taxGroups(disp);
  const branchAddr = [data.branch.addressLine1, data.branch.city, data.branch.state, data.branch.pincode].filter(Boolean).join(", ");
  const isCredit = data.documentType === "CREDIT_NOTE";
  const meta: [string, string][] = [
    [isCredit ? "Credit Note No." : "Invoice No.", data.number],
    ...(isCredit ? ([["Against Invoice", data.againstNumber ?? "—"]] as [string, string][]) : []),
    ["Dated", fmtDate(data.issuedAt)],
    ["Check-in", fmtDate(data.checkInDate)],
    ["Check-out", fmtDate(data.checkOutDate)],
    ["Booking source", data.bookingSource || "—"],
    ["Payment method", data.paymentMethods || "—"],
  ];

  return (
    <Document title={`${isCredit ? "Credit Note" : "Tax Invoice"} ${data.number}`}>
      <Page size="A4" style={s.page} wrap>
        <Text style={s.title}>{isCredit ? "CREDIT NOTE" : "TAX INVOICE"}</Text>

        <View style={s.frame}>
          {/* Header: company + meta */}
          <View style={s.row}>
            <View style={s.headL}>
              <Text style={s.legal}>{COMPANY_INFO.legalName}</Text>
              {COMPANY_INFO.regOfficeLines.map((l, i) => <Text key={i} style={s.small}>{l}</Text>)}
              <Text style={s.small}>GSTIN/UIN: {COMPANY_INFO.gstin}</Text>
              <Text style={s.small}>State Name: {COMPANY_INFO.stateName}, Code: {COMPANY_INFO.stateCode}</Text>
              <Text style={s.small}>CIN: {COMPANY_INFO.cin}</Text>
              <Text style={s.small}>E-Mail: {COMPANY_INFO.email} · Phone/WhatsApp: {COMPANY_INFO.phone}</Text>
              {branchAddr ? <Text style={[s.small, { marginTop: 3, color: MUTED }]}>Branch: {data.branch.name} — {branchAddr}</Text> : null}
            </View>
            <View style={s.headR}>
              {meta.map(([k, v], i) => (
                <View key={i} style={s.metaRow}>
                  <Text style={s.metaCellL}>{k}</Text>
                  <Text style={s.metaCellR}>{v}</Text>
                </View>
              ))}
            </View>
          </View>

          {/* Consignee */}
          <View style={s.consignee}>
            <Text style={s.cLabel}>Consignee (Bill to)</Text>
            <Text style={s.cName}>
              {data.customerName}
              {/* OTA tag next to the consignee, matching the client's MMT sample:
                  "(Make My Trip)". Shown only for OTA-sourced bookings. */}
              {isOtaSource(data.bookingSource) ? <Text style={s.otaTag}>{"  "}({data.bookingSource})</Text> : null}
            </Text>
            {data.customerAddress ? <Text style={s.small}>{data.customerAddress}</Text> : null}
            {data.guestName ? <Text style={s.small}>Guest: {data.guestName}</Text> : null}
            {(data.customerMobile || data.customerEmail) ? (
              <Text style={s.small}>
                {data.customerMobile ? `Mobile: ${data.customerMobile}` : ""}
                {data.customerMobile && data.customerEmail ? "   " : ""}
                {data.customerEmail ? `E-Mail: ${data.customerEmail}` : ""}
              </Text>
            ) : null}
            <Text style={s.small}>
              {data.customerGstin ? `GSTIN: ${data.customerGstin}   ` : ""}Place of supply: {data.placeOfSupply}
              {"   "}{intra ? "(Intra-state · CGST + SGST)" : "(Inter-state · IGST)"}
            </Text>
          </View>

          {/* Description table */}
          <View style={s.thead}>
            <Text style={[s.th, s.cSl]}>Sl</Text>
            <Text style={[s.th, s.cDesc]}>Description of goods / services</Text>
            <Text style={[s.th, s.cHsn]}>HSN/SAC</Text>
            <Text style={[s.th, s.cQty]}>Qty</Text>
            <Text style={[s.th, s.cRate]}>Rate</Text>
            <Text style={[s.th, s.cAmt]}>Amount</Text>
          </View>
          {disp.map((l, i) => (
            <View key={i} style={s.trow} wrap={false}>
              <Text style={[s.td, s.cSl]}>{i + 1}</Text>
              <Text style={[s.td, s.cDesc]}>{l.type === "ROOM" || !data.stayLabel ? l.description : `${l.type.replace(/_/g, " ")}${l.description && l.description !== l.type ? ` — ${l.description}` : ""}`}</Text>
              <Text style={[s.td, s.cHsn]}>{l.hsnSac ?? "—"}</Text>
              <Text style={[s.td, s.cQty]}>{l.quantity}</Text>
              <Text style={[s.td, s.cRate]}>{money(l.unitPaise)}</Text>
              <Text style={[s.td, s.cAmt]}>{money(l.amountPaise)}</Text>
            </View>
          ))}
          {/* Taxable subtotal row */}
          <View style={[s.trow, { backgroundColor: "#f9fafb" }]} wrap={false}>
            <Text style={[s.td, s.cSl]}> </Text>
            <Text style={[s.td, s.cDesc, { fontFamily: "Helvetica-Bold", textAlign: "right" }]}>Taxable value</Text>
            <Text style={[s.td, s.cHsn]}> </Text>
            <Text style={[s.td, s.cQty]}> </Text>
            <Text style={[s.td, s.cRate]}> </Text>
            <Text style={[s.td, s.cAmt, { fontFamily: "Helvetica-Bold" }]}>{money(data.taxablePaise)}</Text>
          </View>

          {/* Amount in words */}
          <View style={s.words}>
            <Text style={s.wLabel}>Amount chargeable (in words)</Text>
            <Text style={s.wVal}>{amountInWords(data.totalPaise)}</Text>
          </View>

          {/* Tax summary */}
          <View style={s.txHead}>
            <Text style={[s.txH, s.txHsn]}>HSN/SAC</Text>
            <Text style={[s.txH, s.txTaxable]}>Taxable Value</Text>
            {intra ? (
              <>
                <Text style={[s.txH, s.txQuad]}>CGST Rate</Text>
                <Text style={[s.txH, s.txQuad]}>CGST Amt</Text>
                <Text style={[s.txH, s.txQuad]}>SGST Rate</Text>
                <Text style={[s.txH, s.txQuad]}>SGST Amt</Text>
              </>
            ) : (
              <>
                <Text style={[s.txH, s.txQuad]}>IGST Rate</Text>
                <Text style={[s.txH, s.txQuad]}>IGST Amt</Text>
                <Text style={[s.txH, s.txQuad]}> </Text>
                <Text style={[s.txH, s.txQuad]}> </Text>
              </>
            )}
            <Text style={[s.txH, s.txTotal]}>Total Tax</Text>
          </View>
          {groups.map((g, i) => (
            <View key={i} style={s.txRow} wrap={false}>
              <Text style={[s.txD, s.txHsn]}>{g.hsn}</Text>
              <Text style={[s.txD, s.txTaxable]}>{money(g.taxable)}</Text>
              {intra ? (
                <>
                  <Text style={[s.txD, s.txQuad]}>{pct(g.bps / 2)}%</Text>
                  <Text style={[s.txD, s.txQuad]}>{money(g.cgst)}</Text>
                  <Text style={[s.txD, s.txQuad]}>{pct(g.bps / 2)}%</Text>
                  <Text style={[s.txD, s.txQuad]}>{money(g.sgst)}</Text>
                </>
              ) : (
                <>
                  <Text style={[s.txD, s.txQuad]}>{pct(g.bps)}%</Text>
                  <Text style={[s.txD, s.txQuad]}>{money(g.igst)}</Text>
                  <Text style={[s.txD, s.txQuad]}> </Text>
                  <Text style={[s.txD, s.txQuad]}> </Text>
                </>
              )}
              <Text style={[s.txD, s.txTotal]}>{money(g.cgst + g.sgst + g.igst)}</Text>
            </View>
          ))}
          <View style={[s.txRow, { backgroundColor: "#f3f4f6" }]} wrap={false}>
            <Text style={[s.txD, s.txHsn, { fontFamily: "Helvetica-Bold" }]}>Total</Text>
            <Text style={[s.txD, s.txTaxable, { fontFamily: "Helvetica-Bold" }]}>{money(data.taxablePaise)}</Text>
            <Text style={[s.txD, s.txQuad]}> </Text>
            <Text style={[s.txD, s.txQuad, { fontFamily: "Helvetica-Bold" }]}>{money(intra ? data.cgstPaise : data.igstPaise)}</Text>
            <Text style={[s.txD, s.txQuad]}> </Text>
            <Text style={[s.txD, s.txQuad, { fontFamily: "Helvetica-Bold" }]}>{intra ? money(data.sgstPaise) : "—"}</Text>
            <Text style={[s.txD, s.txTotal, { fontFamily: "Helvetica-Bold" }]}>{money(data.cgstPaise + data.sgstPaise + data.igstPaise)}</Text>
          </View>

          {/* Grand total */}
          <View style={[s.txRow, { backgroundColor: "#111827" }]} wrap={false}>
            <Text style={[s.txD, { width: "68%", color: "#fff", fontFamily: "Helvetica-Bold", textAlign: "right", paddingRight: 8 }]}>Grand Total (INR)</Text>
            <Text style={[s.txD, s.txTotal, { color: "#fff", fontFamily: "Helvetica-Bold" }]}>{money(data.totalPaise)}</Text>
          </View>

          {/* Payments received — each payment with its date and mode (FR-8b) */}
          {!isCredit && data.payments && data.payments.length > 0 ? (
            <View wrap={false}>
              <View style={s.txHead}>
                <Text style={[s.txH, { width: "18%", textAlign: "left" }]}>Payment date</Text>
                <Text style={[s.txH, { width: "22%", textAlign: "left" }]}>Mode</Text>
                <Text style={[s.txH, { width: "40%", textAlign: "left" }]}>Reference</Text>
                <Text style={[s.txH, { width: "20%" }]}>Amount</Text>
              </View>
              {data.payments.map((p, i) => (
                <View key={i} style={s.txRow}>
                  <Text style={[s.txD, { width: "18%", textAlign: "left" }]}>{fmtPayDay(p.receivedAt)}</Text>
                  <Text style={[s.txD, { width: "22%", textAlign: "left" }]}>{p.isRefund ? `Refund (${p.mode})` : p.mode}</Text>
                  <Text style={[s.txD, { width: "40%", textAlign: "left" }]}>{p.reference ?? "—"}</Text>
                  <Text style={[s.txD, { width: "20%" }]}>{money(p.amountPaise)}</Text>
                </View>
              ))}
              {(() => {
                const received = data.payments.reduce((n, p) => n + p.amountPaise, 0);
                const due = data.totalPaise - received;
                const label = due > 0 ? (data.companyCredit ? "Balance payable by company" : "Balance due") : due < 0 ? "Excess received" : "Balance due";
                return (
                  <>
                    <View style={[s.txRow, { backgroundColor: "#f3f4f6" }]}>
                      <Text style={[s.txD, { width: "80%", textAlign: "right", fontFamily: "Helvetica-Bold", paddingRight: 8 }]}>Total received</Text>
                      <Text style={[s.txD, { width: "20%", fontFamily: "Helvetica-Bold" }]}>{money(received)}</Text>
                    </View>
                    <View style={s.txRow}>
                      <Text style={[s.txD, { width: "80%", textAlign: "right", fontFamily: "Helvetica-Bold", paddingRight: 8 }]}>{label}</Text>
                      <Text style={[s.txD, { width: "20%", fontFamily: "Helvetica-Bold" }]}>{money(Math.abs(due))}</Text>
                    </View>
                  </>
                );
              })()}
            </View>
          ) : null}

          {/* Bank details + payment QR */}
          <View style={s.bank}>
            <View style={s.bankL}>
              <Text style={s.bankHead}>Company&apos;s Bank Details</Text>
              <Text style={s.small}>A/c Holder: {COMPANY_BANK.accountName}</Text>
              <Text style={s.small}>Bank: {COMPANY_BANK.bankName}</Text>
              <Text style={s.small}>A/C No.: {COMPANY_BANK.accountNo}</Text>
              <Text style={s.small}>Branch &amp; IFSC: {COMPANY_BANK.branch} · {COMPANY_BANK.ifsc}</Text>
            </View>
            <View style={s.bankR}>
              {/* eslint-disable-next-line jsx-a11y/alt-text -- @react-pdf Image has no alt */}
              <Image src={PAYMENT_QR_DATA_URI} style={s.qr} />
              <Text style={s.qrCap}>Scan &amp; Pay (UPI / Cards)</Text>
            </View>
          </View>

          {/* Declaration + signatory */}
          <View style={s.decl}>
            <View style={{ width: "58%" }}>
              <Text style={s.declText}>
                Declaration: We declare that this invoice shows the actual price of the particulars described and that all the particulars are true and correct.
              </Text>
              <Text style={s.noSign}>No Signature or Stamp Required.</Text>
            </View>
            <View style={s.sign}>
              <Text style={s.signFor}>for {COMPANY_INFO.legalName}</Text>
              <Text style={s.signAuth}>Authorised Signatory</Text>
            </View>
          </View>
        </View>

        <Text style={s.foot}>This is a computer-generated tax invoice. All amounts are in Indian Rupees (INR).</Text>
        <Text style={s.foot}>It does not require any signature and stamp.</Text>
      </Page>
    </Document>
  );
}

export async function renderInvoicePdf(data: InvoicePdfData): Promise<Buffer> {
  return renderToBuffer(<InvoiceDoc data={data} />);
}
