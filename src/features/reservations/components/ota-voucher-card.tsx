"use client";

/**
 * Folio → "OTA voucher" (03 FR-OV-5/6, client 29 Dec 2026). Reception uploads the
 * MakeMyTrip / Goibibo voucher PDF; the stay then shows the voucher's own figures —
 * what the guest paid the OTA, what the OTA keeps (commission, GST on it, TCS,
 * TDS) and what it pays the property — and, for a MyBiz booking, the company the
 * GST bill is raised to. Money rows only reach users with report:view-financial
 * (the query blanks them otherwise).
 *
 * "Match bill to voucher" (06 FR-VM-1, client 31 Dec 2026): when the stay bills
 * even a paisa different from the voucher, the OTA nights are re-priced to the
 * voucher. It runs by itself right after a voucher is uploaded (for users who may
 * change charges) and is also a button. The action comes from the page (billing
 * owns it), so this module never imports billing.
 *
 * Any OTA (client, 31 Dec 2026): Agoda / Expedia / Booking.com / Airbnb invoices
 * (and an MMT PDF that can't be read) are attached with their two figures typed —
 * total paid incl. GST + the GST — then matched the same way.
 */
import { Fragment, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatINR } from "@/lib/utils";
import { attachOtaVoucher, attachOtaVoucherManual } from "../voucher-actions";
import type { OtaVoucherView } from "../queries";

type MatchResult = { changed: boolean; topUpPaise: number; billedGrossPaise: number; bills: { number: string; revision: number; totalPaise: number }[] };
type MatchAction = (input: { reservationId: string }) => Promise<{ ok: true; data: MatchResult } | { ok: false; error: { message: string } }>;

const P = { showPaise: true };
const LABEL: Record<string, string> = { MAKEMYTRIP: "MakeMyTrip", GOIBIBO: "Goibibo", AGODA: "Agoda", EXPEDIA: "Expedia", BOOKING_COM: "Booking.com", AIRBNB: "Airbnb" };
/** Channels whose voucher PDF is read automatically (the Go-MMT layout). */
const AUTO_READ = new Set(["MAKEMYTRIP", "GOIBIBO"]);
const day = (d: Date) => new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

export function OtaVoucherCard({
  reservationId,
  voucher,
  canAttach,
  billedGrossPaise,
  matchAction,
  otaSources,
  channelRef,
}: {
  reservationId: string;
  voucher: OtaVoucherView | null;
  canAttach: boolean;
  /** What this stay bills for the voucher's OTA nights (incl. GST), when known. */
  billedGrossPaise: number | null;
  /** Billing's matchBillToVoucher, when the user may change charges; else null. */
  matchAction: MatchAction | null;
  /** The OTA channels on this stay (booking + extensions). */
  otaSources: string[];
  /** The stay's OTA booking id, when known (prefills the typed form). */
  channelRef: string | null;
}) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const firstSource = otaSources[0] ?? "MAKEMYTRIP";
  // Typed figures: the default for an OTA whose PDF isn't read automatically.
  const [manual, setManual] = useState(!AUTO_READ.has(firstSource));
  const [src, setSrc] = useState(firstSource);
  const [ref, setRef] = useState(channelRef ?? "");
  const [gross, setGross] = useState("");
  const [tax, setTax] = useState("");

  const describe = (r: MatchResult): string => {
    if (!r.changed) return "The bill already matches the voucher.";
    const bills = r.bills.map((b) => `${b.number}${b.revision > 0 ? ` (revision ${b.revision})` : ""} = ${formatINR(b.totalPaise, P)}`).join(", ");
    return `Bill matched to the voucher: ${formatINR(r.billedGrossPaise, P)}.${r.topUpPaise ? ` ${formatINR(r.topUpPaise, P)} added to the online payment (the voucher amount).` : ""}${bills ? ` Bill: ${bills}.` : " The bill is made with these figures at check-out."}`;
  };

  const match = async (): Promise<string | null> => {
    if (!matchAction) return null;
    const res = await matchAction({ reservationId });
    if (!res.ok) { setError(res.error.message); return null; }
    return describe(res.data);
  };

  const upload = () => {
    const file = fileRef.current?.files?.[0];
    if (!file) { setError("Choose the voucher PDF first."); return; }
    const fd = new FormData();
    fd.set("reservationId", reservationId);
    fd.set("file", file);
    if (manual) {
      fd.set("source", src);
      fd.set("channelRef", ref);
      fd.set("grossRupees", gross);
      fd.set("taxRupees", tax || "0");
    }
    setError(null);
    setDone(null);
    start(async () => {
      const res = manual ? await attachOtaVoucherManual(fd) : await attachOtaVoucher(fd);
      if (!res.ok) {
        setError(manual ? res.error.message : `${res.error.message} You can type the voucher's figures instead.`);
        if (!manual) setManual(true);
        return;
      }
      if (fileRef.current) fileRef.current.value = "";
      // The bill follows the voucher right away (client: "uploaded, but billing didn't change").
      const matched = await match();
      setDone(`Voucher ${res.data.channelRef} attached.${matched ? ` ${matched}` : ""}`);
      router.refresh();
    });
  };

  const label = voucher ? (LABEL[voucher.source] ?? voucher.source) : "OTA";
  const d = voucher?.deductions ?? null;
  const rows: [string, number][] = d
    ? [
        ["Commission", d.commissionPaise],
        ["GST on commission", d.gstOnCommissionPaise],
        ["TCS (credited to you later)", d.tcsPaise],
        ["TDS (credited to you later)", d.tdsPaise],
      ]
    : [];
  // Even a paisa counts: the bill must equal the voucher's gross (client, 31 Dec 2026).
  const mismatch = !!voucher && billedGrossPaise !== null && billedGrossPaise > 0 && billedGrossPaise !== voucher.grossPaise;
  const runMatch = () => {
    setError(null);
    setDone(null);
    start(async () => {
      const msg = await match();
      if (msg) { setDone(msg); router.refresh(); }
    });
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-6">
      <section className="space-y-3 rounded-xl border bg-card p-4" data-testid="ota-voucher-card">
        <h2 className="flex items-center gap-2 text-base font-semibold [&_svg]:size-4 [&_svg]:text-primary"><FileText /> OTA voucher</h2>

        {voucher ? (
          <>
            <p className="text-sm">
              {label} <span className="font-mono">{voucher.channelRef}</span>
              {voucher.bookedVia && voucher.bookedVia !== label ? ` · booked via ${voucher.bookedVia}` : ""}
              {" · "}uploaded {day(voucher.uploadedAt)}{" · "}
              <a href={`/api/ota-vouchers/${voucher.id}`} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline underline-offset-4">View PDF</a>
            </p>
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm tabular-nums">
              <dt>Guest paid {label} (room {formatINR(voucher.roomChargesPaise, P)} + GST {formatINR(voucher.taxPaise, P)})</dt>
              <dd className="text-right">{formatINR(voucher.grossPaise, P)}</dd>
              {rows.map(([k, v]) => (
                <Fragment key={k}><dt className="text-muted-foreground">{k}</dt><dd className="text-right text-muted-foreground">−{formatINR(v, P)}</dd></Fragment>
              ))}
              {voucher.payablePaise !== null ? (
                <><dt className="border-t pt-1 font-semibold">{label} pays you (as per voucher)</dt><dd className="border-t pt-1 text-right font-semibold" data-testid="ota-voucher-payable">{formatINR(voucher.payablePaise, P)}</dd></>
              ) : null}
            </dl>
            {mismatch ? (
              <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
                This stay bills {formatINR(billedGrossPaise, P)} for the {label} nights, but the voucher says {formatINR(voucher.grossPaise, P)}.{" "}
                {matchAction ? <>Press <b>Match bill to voucher</b> — the {label} nights are re-priced to the voucher and the bill is updated (same bill number).</> : <>Ask a manager to match the bill to the voucher.</>}
              </p>
            ) : null}
            {voucher.customer ? (
              <div className="rounded-md border bg-muted/40 p-3 text-sm" data-testid="ota-voucher-customer">
                <p className="font-medium">GST bill to (from the voucher)</p>
                <p>{voucher.customer.name}{voucher.customer.gstin ? <> · GSTIN <span className="font-mono">{voucher.customer.gstin}</span></> : null}</p>
                {voucher.customer.address ? <p className="text-muted-foreground">{voucher.customer.address}</p> : null}
                <p className="mt-1 text-xs text-muted-foreground">The {label} bill for this stay is made out to this company when you generate it — you can still change it on the form.</p>
              </div>
            ) : null}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Upload the OTA&apos;s voucher / invoice PDF from the booking email. The bill is then matched to it to the paisa. A MakeMyTrip / Goibibo voucher is read by itself; for any other OTA, type its total and GST.</p>
        )}

        {mismatch && matchAction ? (
          <Button type="button" onClick={runMatch} disabled={pending} className="min-h-11" data-testid="ota-voucher-match">
            {pending ? "Matching…" : "Match bill to voucher"}
          </Button>
        ) : null}
        {canAttach && manual ? (
          <div className="grid gap-2 sm:grid-cols-2" data-testid="ota-voucher-manual">
            {otaSources.length > 1 ? (
              <label className="grid gap-1 text-sm">OTA
                <select value={src} onChange={(e) => setSrc(e.target.value)} className="min-h-11 rounded-md border bg-background px-2">
                  {otaSources.map((s) => <option key={s} value={s}>{LABEL[s] ?? s}</option>)}
                </select>
              </label>
            ) : null}
            <label className="grid gap-1 text-sm">Booking ID (as on the voucher)
              <input value={ref} onChange={(e) => setRef(e.target.value)} className="min-h-11 rounded-md border bg-background px-2 font-mono" autoComplete="off" />
            </label>
            <label className="grid gap-1 text-sm">Total the guest paid, incl. GST (₹)
              <input value={gross} onChange={(e) => setGross(e.target.value)} type="number" step="0.01" min="0" inputMode="decimal" className="min-h-11 rounded-md border bg-background px-2 tabular-nums" />
            </label>
            <label className="grid gap-1 text-sm">GST in that total (₹)
              <input value={tax} onChange={(e) => setTax(e.target.value)} type="number" step="0.01" min="0" inputMode="decimal" className="min-h-11 rounded-md border bg-background px-2 tabular-nums" />
            </label>
          </div>
        ) : null}
        {canAttach ? (
          <div className="flex flex-wrap items-center gap-2">
            <input ref={fileRef} type="file" accept="application/pdf,.pdf" className="max-w-full text-sm file:mr-2 file:min-h-11 file:rounded-md file:border file:bg-background file:px-3" data-testid="ota-voucher-file" aria-label="Voucher PDF" />
            <Button type="button" variant="outline" onClick={upload} disabled={pending} data-testid="ota-voucher-attach">
              {pending ? "Reading…" : voucher ? "Replace voucher" : "Attach voucher"}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setManual((m) => !m)} disabled={pending} className="min-h-11 text-sm">
              {manual ? "Read the PDF instead" : "Type the figures"}
            </Button>
          </div>
        ) : null}
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        {done ? <p className="text-sm text-emerald-700 dark:text-emerald-400">{done}</p> : null}
      </section>
    </div>
  );
}
