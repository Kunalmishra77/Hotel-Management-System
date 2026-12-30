"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { confirmUnsubscribe } from "@/features/communications/unsubscribe-actions";

export function UnsubscribeConfirm({ token }: { token: string }) {
  const [done, setDone] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (done) return <p className="text-sm" role="status">{done}</p>;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">Stop receiving offers and news from us by email? You will still get emails about your bookings and bills.</p>
      <Button
        className="w-full"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const r = await confirmUnsubscribe(token);
            setDone(r === "invalid" ? "This unsubscribe link is not valid." : "You are unsubscribed. You will not receive offers from us by email any more.");
          })
        }
      >
        {pending ? "Unsubscribing…" : "Unsubscribe"}
      </Button>
    </div>
  );
}
