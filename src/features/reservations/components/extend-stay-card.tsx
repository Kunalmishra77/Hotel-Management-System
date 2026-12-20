"use client";

/**
 * Extend a current (in-house) or confirmed stay to a later check-out date, with
 * an OPTIONAL new nightly rate for the added nights. Calls `extendStay`, which
 * stretches the same room's allocation and bills the extra nights.
 *
 * The rate belongs here because an extension is routinely agreed at a different
 * tariff, and the alternative — extend, then "Edit room rate" — re-prices the
 * WHOLE stay and destroys the rate already agreed for the earlier nights.
 * Leaving the rate blank keeps the booking's current rate.
 *
 * Who pays for the added nights: "Pay at hotel" (default) leaves them due —
 * collect with Take payment. "Already paid" covers the guest who re-booked the
 * extra nights on an OTA (e.g. Agoda with their coupons) or paid now: the
 * amount is recorded on the bill with its mode and channel, so nothing shows due.
 *
 * "Extra nights booked via" (client, 6 Nov 2026): the added nights' own channel —
 * typically Direct when an OTA guest extends at the desk. Saved per extension so
 * revenue-by-source credits those nights to it, not to the booking's first channel.
 *
 * Room booked by someone else after check-out (client, 20 Dec 2026): the card
 * checks the new date as it is picked, names the booking(s) holding the room
 * (with links), and offers the free rooms so the extra nights go into another
 * room in one step — before, Extend refused and Move refused too.
 */
import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { CalendarPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { extendStay } from "../move-actions";
import { formatINR } from "@/lib/utils";
import { PaymentModeSelect } from "@/components/forms/payment-mode-select";
import { SOURCE_OPTIONS, sourceOptionLabel } from "../source-options";
import { getExtensionOptions, type ExtensionOptions } from "../extension-actions";

export function ExtendStayCard({
  reservationId,
  checkOutDate,
  currentRatePaise,
  bookingSource,
}: {
  reservationId: string;
  checkOutDate: string;
  currentRatePaise?: number;
  /** The booking's own channel — an extension on a different one needs its own rate. */
  bookingSource?: string;
}) {
  // Start on the night after the current check-out — "extend today" means the
  // guest leaves tomorrow, and picking the current check-out itself did nothing.
  const nextDay = new Date(Date.parse(`${checkOutDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const [date, setDate] = useState(nextDay);
  const [rate, setRate] = useState("");
  const [gstMode, setGstMode] = useState<"inclusive" | "exclusive">("exclusive");
  const [payment, setPayment] = useState<"due" | "paid">("due");
  const [paidAmount, setPaidAmount] = useState("");
  const [paidMode, setPaidMode] = useState<string>("");
  // Most extensions are agreed at the desk, so Direct is the default channel.
  const [source, setSource] = useState<string>("DIRECT");
  // Is the current room free for the added nights? Re-checked as the date changes.
  const [options, setOptions] = useState<ExtensionOptions | null>(null);
  const [intoRoom, setIntoRoom] = useState("");
  useEffect(() => {
    setOptions(null);
    setIntoRoom("");
    if (!date || date <= checkOutDate) return;
    let live = true;
    void getExtensionOptions({ reservationId, newCheckOutDate: date }).then((res) => {
      if (live && res.ok) setOptions(res.data);
    });
    return () => { live = false; };
  }, [date, checkOutDate, reservationId]);
  const roomBlocked = !!options && !options.currentRoomFree;
  const fmt = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
  // Say WHY the button is off instead of leaving a dead button.
  // A different channel almost always means a different price (OTA night vs a
  // direct offer at the desk) — "same as now" carried the OTA rate onto Anand
  // Agarwal's direct night (17 Nov 2026), so the rate must be typed then.
  const channelChanged = !!bookingSource && source !== bookingSource;
  const blocker = !date
    ? "Pick the new check-out date."
    : channelChanged && !(Number(rate) > 0)
      ? "These nights are on a different channel from the booking — type their nightly rate (and pick GST included / on top)."
    : date <= checkOutDate
      ? `The new check-out must be after the current one (${fmt(checkOutDate)}) — e.g. ${fmt(nextDay)} for one more night.`
      : roomBlocked && options.isGroup
        ? "One of this booking's rooms is taken for those nights. Move that room first, then extend."
      : roomBlocked && options.freeRooms.length === 0
        ? "No room is free for those nights. Free the room (move the other booking) or pick an earlier date."
      : roomBlocked && !intoRoom
        ? "Pick the room the guest moves to for the extra nights."
      : payment === "paid" && !(Number(paidAmount) > 0)
        ? "Enter the amount already paid for the extra nights."
        : payment === "paid" && !paidMode
          ? "Choose how the extra nights were paid."
          : null;
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  function submit() {
    setError(null);
    setDone(null);
    start(async () => {
      const res = await extendStay({
        reservationId,
        newCheckOutDate: date,
        // Blank → keep the booking's current rate.
        ...(rate && Number(rate) > 0 ? { ratePaise: Math.round(Number(rate) * 100), gstMode } : {}),
        source,
        ...(roomBlocked && intoRoom ? { toRoomId: intoRoom } : {}),
        ...(payment === "paid" ? { paid: { amountPaise: Math.round(Number(paidAmount) * 100), mode: paidMode, via: sourceOptionLabel(source) } } : {}),
      });
      if (!res.ok) { setError(res.error.message); return; }
      const movedTo = roomBlocked ? options.freeRooms.find((x) => x.id === intoRoom)?.number : undefined;
      setDone(movedTo ? `${date} (extra nights in room ${movedTo})` : date);
      setRate("");
      setDate(new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10));
      setPayment("due");
      setPaidAmount("");
      setPaidMode("");
      setSource("DIRECT");
    });
  }

  return (
    <Card className="mt-4">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base [&_svg]:size-4 [&_svg]:text-primary">
          <CalendarPlus /> Extend stay
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Guest staying longer than booked? Set the new check-out date — the room is held for the extra nights and the extra nights are billed.
          {typeof currentRatePaise === "number" && (
            <> Current rate: <span className="font-medium text-foreground">{formatINR(currentRatePaise)}/night</span> (pre-tax).</>
          )}
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="extend-date">New check-out date</Label>
            <Input id="extend-date" type="date" min={checkOutDate} value={date} onChange={(e) => setDate(e.target.value)} data-testid="extend-date" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="extend-source">Extra nights booked via</Label>
            <select id="extend-source" value={source} onChange={(e) => setSource(e.target.value)} className="h-10 w-48 rounded-md border border-input bg-background px-3 text-sm" data-testid="extend-source">
              {SOURCE_OPTIONS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="extend-rate">Rate / night for the extra nights (₹)</Label>
            <Input id="extend-rate" type="number" inputMode="decimal" step="0.01" min={0} value={rate} onChange={(e) => setRate(e.target.value)} placeholder="same as now" className="w-52" data-testid="extend-rate" />
          </div>
          <Button type="button" onClick={submit} disabled={pending || !!blocker} data-testid="extend-submit">
            {pending ? "Extending…" : "Extend stay"}
          </Button>
        </div>
        {roomBlocked && (
          <div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm" data-testid="extend-room-blocked">
            <p className="font-medium">Room {options.roomLabel} is not free for the extra nights:</p>
            <ul className="list-disc space-y-0.5 pl-5">
              {options.blockers.map((b, i) => (
                <li key={i}>
                  {b.kind === "booking" ? (
                    <><Link href={`/bookings/${b.reservationId}`} className="font-medium underline">{b.code}</Link> · {b.guestName} · {fmt(b.from)} → {fmt(b.to)}</>
                  ) : (
                    <>Maintenance block · {b.reason} · {fmt(b.from)} → {fmt(b.to)}</>
                  )}
                </li>
              ))}
            </ul>
            {!options.isGroup && options.freeRooms.length > 0 && (
              <div className="space-y-1.5">
                <Label htmlFor="extend-into-room">Give the extra nights in room</Label>
                <select id="extend-into-room" value={intoRoom} onChange={(e) => setIntoRoom(e.target.value)} className="h-11 w-full max-w-xs rounded-md border border-input bg-background px-3 text-sm" data-testid="extend-into-room">
                  <option value="">Choose a free room…</option>
                  {options.freeRooms.map((fr) => <option key={fr.id} value={fr.id}>{fr.number} · {fr.categoryName}</option>)}
                </select>
                <p className="text-xs text-muted-foreground">The guest keeps room {options.roomLabel} until {fmt(checkOutDate)}, then moves to the chosen room. Or open the booking above and move it instead.</p>
              </div>
            )}
          </div>
        )}
        {rate !== "" && Number(rate) > 0 && (
          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input type="radio" name="extend-gst" value="exclusive" checked={gstMode === "exclusive"} onChange={() => setGstMode("exclusive")} data-testid="extend-gst-exclusive" />
              Add GST on top
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="extend-gst" value="inclusive" checked={gstMode === "inclusive"} onChange={() => setGstMode("inclusive")} data-testid="extend-gst-inclusive" />
              Rate includes GST
            </label>
          </div>
        )}
        <div className="space-y-2 rounded-md border p-3" data-testid="extend-payment">
          <p className="text-sm font-medium">Payment for the extra nights</p>
          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input type="radio" name="extend-pay" checked={payment === "due"} onChange={() => setPayment("due")} data-testid="extend-pay-due" />
              Pay at hotel (due — collect with Take payment)
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="extend-pay" checked={payment === "paid"} onChange={() => { setPayment("paid"); if (!paidMode) setPaidMode("ONLINE"); }} data-testid="extend-pay-paid" />
              Already paid (e.g. re-booked on Agoda / paid now)
            </label>
          </div>
          {payment === "paid" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="extend-paid-amount">Amount paid (₹, incl. GST)</Label>
                <Input id="extend-paid-amount" type="number" inputMode="decimal" step="0.01" min={0} value={paidAmount} onChange={(e) => setPaidAmount(e.target.value)} data-testid="extend-paid-amount" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="extend-paid-mode">Paid by</Label>
                <PaymentModeSelect id="extend-paid-mode" value={paidMode} onChange={setPaidMode} required testId="extend-paid-mode" />
              </div>
            </div>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          A new rate applies to the added nights and to the rest of the stay. Nights already billed keep the rate they were agreed at — use “Edit room rate” to change those.
        </p>
        {blocker && !pending && <p className="text-sm text-amber-700 dark:text-amber-400" data-testid="extend-blocker">{blocker}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {done && <p className="rounded-md border border-emerald-600/30 bg-emerald-500/10 p-2 text-sm text-emerald-700 dark:text-emerald-400" data-testid="extend-done">✔ Stay extended to {done}.</p>}
      </CardContent>
    </Card>
  );
}
