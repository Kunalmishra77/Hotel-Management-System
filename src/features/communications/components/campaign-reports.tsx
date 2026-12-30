/**
 * 12 T-36 — campaign report (FR-37): how each campaign's messages stand now.
 * Presentational; numbers come from `listCampaignReports` (server).
 */
import type { CampaignReport } from "../campaign-queries";

const fmt = (n: number) => n.toLocaleString("en-IN");

function Stat({ label, value, tone }: { label: string; value: number; tone?: "bad" | "good" }) {
  const color = tone === "bad" && value > 0 ? "text-red-600 dark:text-red-400" : tone === "good" && value > 0 ? "text-emerald-700 dark:text-emerald-400" : "";
  return (
    <div className="min-w-[5.5rem]">
      <p className={`text-base font-semibold tabular-nums ${color}`}>{fmt(value)}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

export function CampaignReports({ reports }: { reports: CampaignReport[] }) {
  if (reports.length === 0) return <p className="text-sm text-muted-foreground">No campaigns yet.</p>;
  return (
    <ul className="space-y-3">
      {reports.map((r) => (
        <li key={r.id} className="rounded-md border p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="font-medium">{r.name || r.subject || r.templateKey}</p>
            <p className="text-xs text-muted-foreground">
              {r.channel} · {new Date(r.createdAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })}
            </p>
          </div>
          {r.subject && r.name ? <p className="text-sm text-muted-foreground">Subject: {r.subject}</p> : null}
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
            <Stat label="Recipients" value={r.recipients} />
            <Stat label="Skipped" value={r.skipped} />
            <Stat label={r.scheduledLater > 0 ? `Waiting (${fmt(r.scheduledLater)} later days)` : "Waiting"} value={r.waiting} />
            <Stat label="Sent" value={r.sent} />
            <Stat label="Delivered" value={r.delivered} tone="good" />
            <Stat label="Bounced" value={r.bounced} tone="bad" />
            <Stat label="Spam reports" value={r.spam} tone="bad" />
            <Stat label="Failed" value={r.failed} tone="bad" />
            {r.channel === "EMAIL" ? <Stat label="Unsubscribed" value={r.unsubscribed} /> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}
