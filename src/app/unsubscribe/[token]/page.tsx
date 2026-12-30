import type { Metadata } from "next";
import { guestIdFromUnsubscribeToken } from "@/features/communications/unsubscribe";
import { UnsubscribeConfirm } from "./unsubscribe-confirm";

export const metadata: Metadata = { title: "Unsubscribe", robots: { index: false } };

/**
 * 12 FR-36 — PUBLIC email unsubscribe. Opening the link only shows a button (mail
 * scanners pre-open links; they must not unsubscribe anyone). Confirming opts the
 * guest out of offers by email; booking and bill emails continue.
 */
export default async function UnsubscribePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const valid = guestIdFromUnsubscribeToken(token) !== null;
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 p-6">
      <h1 className="text-xl font-semibold">Woodpecker Apartments &amp; Suites</h1>
      {valid ? (
        <UnsubscribeConfirm token={token} />
      ) : (
        <p className="text-sm text-muted-foreground">This unsubscribe link is not valid. If you keep getting emails you do not want, reply to one of them and we will remove you.</p>
      )}
    </main>
  );
}
