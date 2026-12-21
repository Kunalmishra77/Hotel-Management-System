/**
 * Sheikh Zeeshan (BK-PRACNUA7, HKD17, 16→19 Dec 2026). Night 1 was prepaid on
 * MakeMyTrip (₹2,904.36 + GST = ₹3,049.58); nights 2–3 were extended Direct. On
 * 21 Dec "Fix room rate" at ₹2,500 re-priced ALL three nights, so the MMT night
 * dropped to ₹2,625 and the folio showed ₹-424.58. Puts the MMT night back to the
 * price MMT collected (FR-RT-1 channel scope) and re-issues the guest's Direct
 * bill (same number, next revision) at the agreed 2 × ₹2,625 = ₹5,250.
 * Uses the app's own actions as the owner. Run inside the app container:
 *   npx tsx --require ./scripts/lib/as-user-hook.cjs scripts/fix-zeeshan-mmt-night.ts             (dry-run)
 *   CONFIRM=YES npx tsx --require ./scripts/lib/as-user-hook.cjs scripts/fix-zeeshan-mmt-night.ts (apply)
 */
import { PrismaClient } from "@prisma/client";
import { assembleClaims } from "../src/lib/auth/claims";
import { billParts } from "../src/features/billing";
import { setRoomRate } from "../src/features/reservations/move-actions";
import { reviseInvoice } from "../src/features/billing/invoice-revise-actions";

const APPLY = process.env.CONFIRM === "YES";
const MMT_RATE = 290_436;
const prisma = new PrismaClient({ datasources: { db: { url: process.env.DIRECT_URL ?? process.env.DATABASE_URL } } });
const inr = (p: number | bigint) => `₹${(Number(p) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`;

async function load() {
  const r = await prisma.reservation.findFirstOrThrow({
    where: { code: "BK-PRACNUA7" },
    select: { id: true, source: true, ratePaise: true, extensions: { select: { fromDate: true, toDate: true, source: true } }, folio: { select: { id: true, lines: true, payments: true, invoices: { where: { type: "TAX_INVOICE", supersededById: null } } } } },
  });
  const f = r.folio!;
  const parts = billParts(f.lines, f.payments, { bookingSource: r.source, extensions: r.extensions });
  for (const p of parts) console.log(`  ${p.label}: bill ${inr(p.chargesPaise)} · paid ${inr(p.paidPaise)} · balance ${inr(p.balancePaise)}`);
  for (const i of f.invoices) console.log(`  invoice ${i.number} rev ${i.revision} (${i.billPart}) ${inr(i.totalPaise)}`);
  console.log(`  booking rate ${inr(r.ratePaise)}`);
  return { r, f, parts };
}

async function main() {
  const owner = await prisma.user.findFirstOrThrow({ where: { email: "woodpecker.sunil@gmail.com" }, select: { id: true } });
  const claims = await assembleClaims(prisma, owner.id);
  if (!claims) throw new Error("owner has no claims");
  (globalThis as { __SCRIPT_CLAIMS?: unknown }).__SCRIPT_CLAIMS = { ...claims, activePropertyId: null };

  console.log("BEFORE");
  const { r, parts } = await load();
  if (!APPLY) { console.log(`\nWould set the MakeMyTrip night to ${inr(MMT_RATE)} + GST and revise the Direct bill.\nDRY RUN — nothing written.`); return; }
  if (parts.find((p) => p.part === "MAKEMYTRIP")?.chargesPaise !== 304_958) {
    const res = await setRoomRate({ reservationId: r.id, newRatePaise: MMT_RATE, gstMode: "exclusive", channel: "MAKEMYTRIP" });
    // revalidatePath has no request here; the money is already committed by then.
    if (!res.ok) console.log(`  setRoomRate returned: ${res.error.message}`);
  }
  console.log("AFTER RATE");
  const mid = await load();
  if (mid.parts.some((p) => p.balancePaise !== 0)) throw new Error("bills are not settled — stopping before the invoice");
  const direct = mid.f.invoices.find((i) => i.billPart === "DIRECT")!;
  if (Number(direct.totalPaise) !== 525_000) {
    const inv = await reviseInvoice({ invoiceId: direct.id, customerName: direct.customerName, reason: "Direct nights agreed at ₹2,500 + GST (client, 21 Dec 2026)" });
    if (!inv.ok) throw new Error(inv.error.message);
  }
  console.log("FINAL");
  await load();
}
main().catch((e) => { console.error("Failed:", e.message); process.exitCode = 1; }).finally(() => prisma.$disconnect());
