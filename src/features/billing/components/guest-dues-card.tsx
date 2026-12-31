"use client";

/**
 * Guest → "Payments & dues" (06 FR-GD-1/2, client 31 Dec 2026). One line of
 * totals (billed · paid · due), one line per stay, and Take payment: the amount
 * fills the oldest due stay first, the preview shows which stays it clears, and
 * once everything is paid the due reads ₹0.
 */
import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatINR } from "@/lib/utils";
import { PAYMENT_MODE_LABEL } from "@/lib/constants/company";
import { allocateGuestPayment } from "../domain/guest-dues";
import { recordGuestPayment } from "../guest-dues-actions";
import type { GuestDues } from "../guest-dues-queries";

const P = { showPaise: true };
const MODES = ["CASH", "UPI", "CREDIT_CARD", "DEBIT_CARD", "BANK_TRANSFER", "ONLINE"] as const;
const day = (d: Date) => new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const toPaise = (s: string) => (s.trim() === "" || Number.isNaN(Number(s)) ? 0 : Math.round(Number(Number(s).toFixed(2)) * 100));
const todayLocal = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

export function GuestDuesCard({ guestId, dues, canPay }: { guestId: string; dues: GuestDues; canPay: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [amount, setAmount] = useState(dues.duePaise > 0 ? (dues.duePaise / 100).toFixed(2) : "");
  const [mode, setMode] = useState<(typeof MODES)[number]>("UPI");
  const [date, setDate] = useState(todayLocal());
  const [reference, setReference] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // Oldest due first — the same order the server fills them in.
  const dueRows = useMemo(
    () => [...dues.stays].filter((s) => s.duePaise > 0).sort((a, b) => new Date(a.checkInDate).getTime() - new Date(b.checkInDate).getTime())
      .map((s) => ({ reservationId: s.reservationId, folioId: s.reservationId, duePaise: s.duePaise })),
    [dues.stays],
  );
  const codeOf = new Map(dues.stays.map((s) => [s.reservationId, s.code]));
  const amountPaise = toPaise(amount);
  const preview = amountPaise > 0 ? allocateGuestPayment(dueRows, amountPaise) : null;

  const submit = () => {
    setError(null);
    setDone(null);
    start(async () => {
      const res = await recordGuestPayment({ guestId, amountPaise, mode, receivedOn: date, ...(reference.trim() ? { reference: reference.trim() } : {}) });
      if (!res.ok) { setError(res.error.message); return; }
      const parts = res.data.paid.map((p) => `${p.code} ${formatINR(p.amountPaise, P)}`).join(", ");
      setDone(`Payment recorded: ${parts}. ${res.data.remainingDuePaise > 0 ? `${formatINR(res.data.remainingDuePaise, P)} still due.` : "Everything is paid."}`);
      setAmount("");
      setReference("");
      router.refresh();
    });
  };

  return (
    <section className="space-y-3 rounded-xl border bg-card p-4" data-testid="guest-dues-card">
      <h2 className="flex items-center gap-2 text-base font-semibold [&_svg]:size-4 [&_svg]:text-primary"><Wallet /> Payments &amp; dues</h2>

      <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm tabular-nums" data-testid="guest-dues-summary">
        <span>Billed <b>{formatINR(dues.chargedPaise, P)}</b></span>
        <span>Paid <b>{formatINR(dues.paidPaise, P)}</b></span>
        {dues.duePaise > 0 ? (
          <span className="text-amber-700 dark:text-amber-400">Due <b>{formatINR(dues.duePaise, P)}</b></span>
        ) : (
          <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 [&_svg]:size-4"><CheckCircle2 /> Due <b>₹0</b> · all paid</span>
        )}
      </p>

      {dues.stays.length ? (
        <ul className="divide-y rounded-md border text-sm">
          {dues.stays.map((s) => (
            <li key={s.reservationId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 tabular-nums">
              <span className="min-w-0">
                <Link href={`/bookings/${s.reservationId}/folio`} className="font-mono font-medium text-primary underline-offset-4 hover:underline">{s.code}</Link>
                <span className="text-muted-foreground"> · {day(s.checkInDate)}–{day(s.checkOutDate)} · {s.propertyName}</span>
              </span>
              <span className="text-right">
                <span className="text-muted-foreground">{formatINR(s.chargedPaise, P)} · paid {formatINR(s.paidPaise, P)} · </span>
                {s.duePaise > 0 ? <b className="text-amber-700 dark:text-amber-400">due {formatINR(s.duePaise, P)}</b> : <span className="text-emerald-700 dark:text-emerald-400">paid</span>}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No stays billed yet.</p>
      )}

      {canPay && dues.duePaise > 0 ? (
        <div className="space-y-2 rounded-md border bg-muted/30 p-3" data-testid="guest-dues-pay">
          <p className="text-sm font-medium">Take payment</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1 text-sm">Amount (₹)
              <input value={amount} onChange={(e) => setAmount(e.target.value)} type="number" step="0.01" min="0" inputMode="decimal" className="min-h-11 rounded-md border bg-background px-2 tabular-nums" />
            </label>
            <label className="grid gap-1 text-sm">Mode
              <select value={mode} onChange={(e) => setMode(e.target.value as (typeof MODES)[number])} className="min-h-11 rounded-md border bg-background px-2">
                {MODES.map((m) => <option key={m} value={m}>{PAYMENT_MODE_LABEL[m] ?? m}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-sm">Payment date
              <input value={date} onChange={(e) => setDate(e.target.value)} type="date" max={todayLocal()} className="min-h-11 rounded-md border bg-background px-2" />
            </label>
            <label className="grid gap-1 text-sm">Reference (optional)
              <input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} className="min-h-11 rounded-md border bg-background px-2" autoComplete="off" />
            </label>
          </div>
          {preview ? (
            "error" in preview ? (
              <p className="text-sm text-destructive">{preview.error}</p>
            ) : (
              <p className="text-sm text-muted-foreground" data-testid="guest-dues-preview">
                Fills {preview.map((a) => `${codeOf.get(a.reservationId) ?? ""} ${formatINR(a.amountPaise, P)}`).join(", ")}
                {" · "}{dues.duePaise - amountPaise > 0 ? `${formatINR(dues.duePaise - amountPaise, P)} still due` : "nothing left due"}
              </p>
            )
          ) : null}
          <Button type="button" onClick={submit} disabled={pending || !preview || "error" in preview} className="min-h-11" data-testid="guest-dues-submit">
            {pending ? "Saving…" : `Take payment${amountPaise > 0 ? ` ${formatINR(amountPaise, P)}` : ""}`}
          </Button>
        </div>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {done ? <p className="text-sm text-emerald-700 dark:text-emerald-400">{done}</p> : null}
    </section>
  );
}
