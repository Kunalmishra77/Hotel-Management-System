"use client";

/**
 * "Undo check-out — guest still staying" (spec 03 FR-UC-1). Shown for a stay
 * checked out in the last 24 hours. Asks once inline (no browser dialog), then
 * returns the same booking and bill to In-house.
 */
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { undoCheckOut } from "../undo-checkout-action";

export function UndoCheckOutButton({ reservationId }: { reservationId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [asking, setAsking] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function confirm() {
    setErr(null);
    start(async () => {
      const res = await undoCheckOut({ reservationId });
      if (res.ok) { setAsking(false); router.refresh(); }
      else setErr(res.error?.message ?? "Could not undo the check-out.");
    });
  }

  if (!asking) {
    return (
      <Button size="sm" variant="outline" onClick={() => setAsking(true)} data-testid="undo-checkout">
        <Undo2 /> Undo check-out
      </Button>
    );
  }
  return (
    <div className="flex w-full flex-col gap-2 rounded-md border border-border bg-muted/40 p-3 text-sm sm:w-auto" role="group" aria-label="Undo check-out">
      <p>The guest goes back to In-house on the same booking and bill, and the room is marked Occupied. To keep them longer, use <span className="font-medium">Extend stay</span> next.</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={confirm} disabled={pending} data-testid="undo-checkout-confirm">
          {pending ? "Undoing…" : "Yes, guest is still staying"}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => { setAsking(false); setErr(null); }} disabled={pending}>Keep checked out</Button>
      </div>
      {err && <p className="text-xs text-destructive" role="alert">{err}</p>}
    </div>
  );
}
