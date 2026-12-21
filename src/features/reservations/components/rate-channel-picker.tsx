"use client";

/**
 * "Which nights is this rate for?" — shown when a stay's nights were sold through
 * more than one channel (e.g. night 1 on MakeMyTrip, then extended direct). Shared
 * by the booking page's Edit room rate and the folio's Fix room rate (03 FR-RT-1).
 */
import { BOOKING_SOURCE_LABEL } from "@/lib/constants/company";
import { ALL_CHANNELS, type StayChannel } from "../domain/stay-channels";

const fmt = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const label = (s: string) => (BOOKING_SOURCE_LABEL as Record<string, string>)[s] ?? s;

export function RateChannelPicker({ channels, value, onChange, name }: { channels: StayChannel[]; value: string; onChange: (v: string) => void; name: string }) {
  if (channels.length < 2) return null;
  return (
    <fieldset className="space-y-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm" data-testid="rate-channel">
      <legend className="px-1 font-medium">Which nights is this rate for?</legend>
      {channels.map((c) => (
        <label key={c.source} className="flex min-h-11 items-center gap-2">
          <input type="radio" name={name} checked={value === c.source} onChange={() => onChange(c.source)} data-testid={`rate-channel-${c.source}`} />
          <span>Only {label(c.source)} nights ({c.nights.map(fmt).join(", ")})</span>
        </label>
      ))}
      <label className="flex min-h-11 items-center gap-2">
        <input type="radio" name={name} checked={value === ALL_CHANNELS} onChange={() => onChange(ALL_CHANNELS)} data-testid="rate-channel-ALL" />
        <span>All nights, including the online booking&apos;s</span>
      </label>
    </fieldset>
  );
}
