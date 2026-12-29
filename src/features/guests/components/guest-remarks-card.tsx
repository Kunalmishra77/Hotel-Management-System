"use client";
/**
 * Staff-only remarks + tag on a guest (spec 04 FR-20, client 29 Dec 2026).
 * Shown on the guest profile and on every booking of that guest, so reception
 * knows how to treat a returning guest. Never visible to the guest.
 */
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Lock, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { addGuestRemark, setGuestStaffTag, strikeGuestRemark } from "../remark-actions";
import { STAFF_TAGS, STAFF_TAG_LABEL, isWarningTag, type StaffTag } from "../domain/staff-tag";
import type { GuestRemarksView } from "../queries";

const TAG_STYLE: Record<StaffTag, string> = {
  VIP: "border-amber-400 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200",
  REGULAR: "border-emerald-400 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200",
  CAUTION: "border-orange-500 bg-orange-50 text-orange-900 dark:bg-orange-950/40 dark:text-orange-200",
  DO_NOT_BOOK: "border-red-500 bg-red-50 text-red-900 dark:bg-red-950/40 dark:text-red-200",
};

const when = (d: Date) =>
  new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });

export function GuestRemarksCard({
  guestId,
  reservationId,
  view,
  canManage,
}: {
  guestId: string;
  reservationId?: string;
  view: GuestRemarksView;
  canManage: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const live = view.remarks.filter((r) => !r.struck);

  const run = (fn: () => Promise<{ ok: boolean; error?: { message: string } }>, after?: () => void) => {
    setError(null);
    start(async () => {
      const res = await fn();
      if (!res.ok) return setError(res.error?.message ?? "Could not save");
      after?.();
      router.refresh();
    });
  };

  return (
    <Card className="space-y-3 p-4" data-testid="guest-remarks">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold">
          <Lock className="size-3.5 text-muted-foreground" aria-hidden /> Staff remarks
        </h2>
        <span className="text-xs text-muted-foreground">Only staff can see this</span>
      </div>

      {view.staffTag ? (
        <div className={`flex items-center gap-2 rounded-md border px-3 py-2 text-sm font-medium ${TAG_STYLE[view.staffTag]}`} data-testid="guest-staff-tag">
          {isWarningTag(view.staffTag) ? <AlertTriangle className="size-4" aria-hidden /> : <Star className="size-4" aria-hidden />}
          {STAFF_TAG_LABEL[view.staffTag]}
        </div>
      ) : null}

      {canManage ? (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Guest tag">
          {STAFF_TAGS.map((t) => (
            <Button
              key={t}
              type="button"
              size="sm"
              variant={view.staffTag === t ? "default" : "outline"}
              disabled={pending}
              aria-pressed={view.staffTag === t}
              onClick={() => run(() => setGuestStaffTag({ guestId, tag: view.staffTag === t ? null : t }))}
              data-testid={`guest-tag-${t}`}
            >
              {STAFF_TAG_LABEL[t]}
            </Button>
          ))}
        </div>
      ) : null}

      {live.length === 0 ? (
        <p className="text-sm text-muted-foreground">No remarks yet.</p>
      ) : (
        <ul className="space-y-2">
          {view.remarks.map((r) => (
            <li key={r.id} className="rounded-md border p-2.5 text-sm" data-testid="guest-remark">
              <p className={r.struck ? "text-muted-foreground line-through" : "whitespace-pre-wrap"}>{r.body}</p>
              <div className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>{r.createdByName} · {when(r.createdAt)}{r.struck ? " · struck out" : ""}</span>
                {canManage && !r.struck ? (
                  <button type="button" className="min-h-touch px-2 underline" disabled={pending} onClick={() => run(() => strikeGuestRemark({ remarkId: r.id }))}>
                    Strike out
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      {canManage ? (
        <div className="space-y-2">
          <Textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="How was the guest? What did they need? Anything the next shift should know…"
            maxLength={1000}
            rows={3}
            data-testid="guest-remark-input"
          />
          <Button
            type="button"
            size="sm"
            disabled={pending || body.trim().length < 3}
            onClick={() => run(() => addGuestRemark({ guestId, reservationId, body }), () => setBody(""))}
            data-testid="guest-remark-add"
          >
            Add remark
          </Button>
        </div>
      ) : null}
      {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
    </Card>
  );
}
