// Re-send the bill emails that failed while the old SMTP mailbox was rejected
// (client 29 Dec 2026). Run INSIDE the app container after the SMTP fix is live:
//   node scripts/resend-failed-bills.mjs            -> dry run (prints the plan)
//   CONFIRM=YES node scripts/resend-failed-bills.mjs -> queues the re-sends
//
// What it does, per failed EMAIL of INVOICE_SHARE / CHECKOUT_THANKYOU in the
// last DAYS (default 60):
//   - skips it if that address later got the same message successfully;
//   - collapses duplicates (same address + template + body) to one re-send;
//   - finds the guest's live DIRECT bill (INVOICE_SHARE: the number in the body;
//     CHECKOUT_THANKYOU: the bill issued around that checkout) and attaches it;
//   - queues a NEW MessageLog + MessageQueued event (the old FAILED row stays as
//     history) and writes an audit row. The worker sends it like any message.
// Old rows are never edited. Nothing is printed beyond masked addresses.
import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();
const APPLY = process.env.CONFIRM === "YES";
const DAYS = Number(process.env.DAYS ?? 60);
const KEYS = ["INVOICE_SHARE", "CHECKOUT_THANKYOU"];
const DAY = 86_400_000;
// Default: only re-send emails that carry a bill PDF. A weeks-late text-only
// "thank you" helps nobody; INCLUDE_TEXT_ONLY=YES sends those too.
const TEXT_ONLY = process.env.INCLUDE_TEXT_ONLY === "YES";
// TEST_TO=<hotel mailbox>: send ONLY the first planned bill, to that address, to
// check the PDF arrives before mailing guests. The guest's failed row is untouched.
const TEST_TO = process.env.TEST_TO || null;

const mask = (a) => {
  const [u, d] = String(a).split("@");
  return d ? `${u.slice(0, 2)}***@${d}` : "***";
};
const isGuestBill = (part) => part === null || part === "DIRECT";

async function liveBillByNumber(propertyId, body) {
  const since = new Date(Date.now() - (DAYS + 120) * DAY);
  const invs = await db.invoice.findMany({
    where: { propertyId, type: "TAX_INVOICE", supersededById: null, issuedAt: { gte: since } },
    select: { id: true, number: true, billPart: true },
  });
  // Longest number first so "…-85" never matches inside "…-853".
  invs.sort((a, b) => b.number.length - a.number.length);
  return (
    invs.find((i) => {
      if (!isGuestBill(i.billPart)) return false;
      const at = body.indexOf(i.number);
      if (at < 0) return false;
      const next = body[at + i.number.length];
      return !next || !/[0-9A-Za-z]/.test(next);
    }) ?? null
  );
}

async function liveBillForCheckout(guestId, sentAt) {
  if (!guestId) return null;
  const invs = await db.invoice.findMany({
    where: {
      type: "TAX_INVOICE",
      supersededById: null,
      folio: { reservation: { guestId } },
      issuedAt: { gte: new Date(sentAt.getTime() - 3 * DAY), lte: new Date(sentAt.getTime() + 3 * DAY) },
    },
    select: { id: true, number: true, billPart: true, issuedAt: true },
    orderBy: { issuedAt: "desc" },
  });
  return invs.find((i) => isGuestBill(i.billPart)) ?? null;
}

async function main() {
  const since = new Date(Date.now() - DAYS * DAY);
  const failed = await db.messageLog.findMany({
    where: { channel: "EMAIL", status: "FAILED", templateKey: { in: KEYS }, createdAt: { gte: since } },
    orderBy: { createdAt: "asc" },
  });
  console.log(`${APPLY ? "APPLY" : "DRY RUN"}: ${failed.length} failed bill/thank-you emails since ${since.toISOString().slice(0, 10)}`);

  const seen = new Set();
  const plan = [];
  let skippedLater = 0, skippedDup = 0, skippedNoBody = 0, skippedNoBill = 0;
  for (const row of failed) {
    const later = await db.messageLog.findFirst({
      where: {
        channel: "EMAIL", toAddress: row.toAddress, templateKey: row.templateKey,
        status: { in: ["SENT", "DELIVERED", "READ", "QUEUED"] }, createdAt: { gt: row.createdAt },
      },
      select: { id: true },
    });
    if (later) { skippedLater++; continue; }
    const ev = row.triggeredByEvent
      ? await db.domainEvent.findUnique({ where: { id: row.triggeredByEvent }, select: { orgId: true, payload: true } })
      : null;
    const body = ev ? String(ev.payload?.body ?? "") : "";
    if (!ev || !body) { skippedNoBody++; continue; }
    const key = `${row.toAddress}|${row.templateKey}|${body}`;
    if (seen.has(key)) { skippedDup++; continue; }
    seen.add(key);
    const bill = row.templateKey === "INVOICE_SHARE"
      ? (row.propertyId ? await liveBillByNumber(row.propertyId, body) : null)
      : await liveBillForCheckout(row.guestId, row.createdAt);
    if (!bill && !TEXT_ONLY) { skippedNoBill++; continue; }
    // One bill goes to one address once, whichever template failed.
    if (bill) {
      const billKey = `${row.toAddress}|bill:${bill.id}`;
      if (seen.has(billKey)) { skippedDup++; continue; }
      seen.add(billKey);
    }
    plan.push({ row, orgId: ev.orgId, body, bill });
  }

  for (const p of plan) {
    console.log(
      `  ${p.row.createdAt.toISOString().slice(0, 10)} ${p.row.templateKey.padEnd(17)} ${mask(p.row.toAddress).padEnd(28)} ` +
        `${p.bill ? `attach ${p.bill.number}` : "no bill found - text only"}`,
    );
  }
  console.log(`To re-send: ${plan.length} (with PDF: ${plan.filter((p) => p.bill).length}). ` +
    `Skipped: ${skippedLater} already received later, ${skippedDup} duplicates, ${skippedNoBody} no stored body, ${skippedNoBill} no bill found (text-only, not sent).`);

  if (!APPLY) { console.log("Dry run only. Re-run with CONFIRM=YES to queue."); return; }

  if (TEST_TO) plan.splice(1);
  let queued = 0;
  for (const p of plan) {
    const toAddress = TEST_TO ?? p.row.toAddress;
    await db.$transaction(async (tx) => {
      const log = await tx.messageLog.create({
        data: {
          propertyId: p.row.propertyId, guestId: p.row.guestId, channel: "EMAIL", category: p.row.category,
          templateKey: p.row.templateKey, toAddress, status: "QUEUED",
        },
        select: { id: true },
      });
      const ev = await tx.domainEvent.create({
        data: {
          orgId: p.orgId, propertyId: p.row.propertyId, type: "MessageQueued", aggregateId: log.id,
          payload: {
            messageLogId: log.id, channel: "EMAIL", templateKey: p.row.templateKey, category: p.row.category, body: p.body,
            resendOf: p.row.id, ...(TEST_TO ? { test: true } : {}),
            ...(p.bill ? { attachInvoiceId: p.bill.id } : {}),
          },
        },
        select: { id: true },
      });
      await tx.messageLog.update({ where: { id: log.id }, data: { triggeredByEvent: ev.id } });
      await tx.auditLog.create({
        data: {
          orgId: p.orgId, propertyId: p.row.propertyId, userId: null, action: "communication:send",
          entityType: "MessageLog", entityId: log.id,
          reason: `${TEST_TO ? "TEST copy to hotel mailbox of" : "Re-send of"} failed email ${p.row.id} after SMTP mailbox fix (29 Dec 2026)`,
          after: { channel: "EMAIL", templateKey: p.row.templateKey, status: "QUEUED", attachBill: !!p.bill },
        },
      });
    });
    queued++;
  }
  console.log(`Queued ${queued} re-sends. The worker sends them on its next dispatch run.`);
}

main()
  .catch((e) => { console.error("FAILED:", e?.message ?? e); process.exitCode = 1; })
  .finally(() => db.$disconnect());
