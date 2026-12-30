"use client";

/**
 * New booking → "Upload or paste the OTA voucher" (client, 24 Nov + 29 Dec 2026).
 * Upload: the PDF is read on the server (`readOtaVoucherPdf`) and fills the form;
 * the file stays in the form's `voucherPdf` input, so Confirm saves it on the new
 * booking (03 FR-OV-4). Reception pastes the
 * MakeMyTrip / Goibibo voucher (PDF text or the booking email) and the booking form
 * fills itself: channel, OTA booking id, guest, dates, guests, rate before GST and
 * "Already paid online". Reading is local and pure (`parseOtaVoucher`); nothing is
 * saved until the booking is confirmed as usual.
 */
import { useRef, useState, useTransition } from "react";
import { ClipboardPaste, FileUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatINR } from "@/lib/utils";
import { parseOtaVoucher, type OtaVoucher } from "../domain/ota-voucher";
import { readOtaVoucherPdf } from "../voucher-actions";

const LABEL: Record<OtaVoucher["source"], string> = { MAKEMYTRIP: "MakeMyTrip", GOIBIBO: "Goibibo" };
const P = { showPaise: true };
const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

export function OtaVoucherPaste({ onApply }: { onApply: (v: OtaVoucher) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [read, setRead] = useState<OtaVoucher | null>(null);
  const [fromPdf, setFromPdf] = useState(false);
  const [reading, startReading] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);

  const readPdf = () => {
    const file = fileRef.current?.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.set("file", file);
    setError(null);
    startReading(async () => {
      const r = await readOtaVoucherPdf(fd);
      if (!r.ok) {
        setError(r.error.message); setRead(null); setFromPdf(false);
        // An unreadable file must not ride along with the booking.
        if (fileRef.current) fileRef.current.value = "";
        return;
      }
      setRead(r.data); setFromPdf(true); onApply(r.data);
    });
  };

  const readVoucher = () => {
    const r = parseOtaVoucher(text);
    if (!r.ok) { setError(r.reason); setRead(null); return; }
    setError(null);
    setRead(r.voucher);
    setFromPdf(false);
    if (fileRef.current) fileRef.current.value = "";
    onApply(r.voucher);
  };

  return (
    <Card data-testid="ota-voucher">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base [&_svg]:size-4 [&_svg]:text-primary"><ClipboardPaste /> Online booking? Upload or paste the voucher</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="ota-voucher-pdf" className="flex items-center gap-1.5 text-sm font-medium [&_svg]:size-4"><FileUp /> Voucher PDF</label>
          {/* name="voucherPdf": the booking form posts the file, so Confirm saves it on the booking. */}
          <input
            ref={fileRef} id="ota-voucher-pdf" name="voucherPdf" type="file" accept="application/pdf,.pdf" onChange={readPdf}
            className="max-w-full text-sm file:mr-2 file:min-h-11 file:rounded-md file:border file:bg-background file:px-3"
            data-testid="ota-voucher-pdf"
          />
          {reading ? <span className="text-sm text-muted-foreground">Reading…</span> : null}
        </div>
        {!open ? (
          <Button type="button" variant="ghost" onClick={() => setOpen(true)} data-testid="ota-voucher-open">Or paste the voucher text</Button>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">Open the voucher PDF or the booking email, select all (Ctrl+A), copy and paste it here. The form below fills in — check it, pick the room and the guest, then confirm.</p>
            <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} placeholder="Paste the whole voucher or booking email…" data-testid="ota-voucher-text" />
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={readVoucher} disabled={!text.trim()} data-testid="ota-voucher-read">Fill the booking</Button>
              <Button type="button" variant="ghost" onClick={() => { setOpen(false); setText(""); setError(null); }}>Close</Button>
            </div>
          </>
        )}
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        {read ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md border bg-muted/40 p-3 text-sm" data-testid="ota-voucher-summary">
            <dt className="text-muted-foreground">{LABEL[read.source]} ID</dt><dd className="font-mono">{read.channelRef}{read.pnr ? ` · PNR ${read.pnr}` : ""}</dd>
            <dt className="text-muted-foreground">Guest</dt><dd>{read.guestName ?? "— not on the voucher"}</dd>
            <dt className="text-muted-foreground">Stay</dt><dd>{day(read.checkInDate)} → {day(read.checkOutDate)} · {read.nights} night{read.nights > 1 ? "s" : ""} · {read.adults} adult{read.adults > 1 ? "s" : ""}{read.children ? ` + ${read.children} child` : ""}</dd>
            <dt className="text-muted-foreground">Rate / night</dt><dd>{formatINR(read.ratePaise, P)} + GST</dd>
            <dt className="text-muted-foreground">Voucher total</dt><dd>{formatINR(read.grossPaise, P)} ({read.prepaid ? "paid online" : "guest pays at the hotel"})</dd>
            {read.payablePaise !== null ? (<><dt className="text-muted-foreground">{LABEL[read.source]} pays you</dt><dd>{formatINR(read.payablePaise, P)}</dd></>) : null}
            {read.customer ? (<><dt className="text-muted-foreground">GST bill to</dt><dd>{read.customer.name}{read.customer.gstin ? ` · ${read.customer.gstin}` : ""}</dd></>) : null}
          </dl>
        ) : null}
        {read && fromPdf ? <p className="text-xs text-muted-foreground">The voucher PDF is saved on the booking when you confirm.</p> : null}
      </CardContent>
    </Card>
  );
}
