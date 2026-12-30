"use server";

/**
 * Public unsubscribe action — 12 FR-36. No session: the signed token IS the
 * credential (it can only opt its own guest out of marketing email). Validated,
 * audited and evented inside `unsubscribeByToken`.
 */
import { z } from "zod";
import { unsubscribeByToken, type UnsubscribeOutcome } from "./unsubscribe";

const tokenSchema = z.string().min(10).max(120);

export async function confirmUnsubscribe(token: string): Promise<UnsubscribeOutcome> {
  const parsed = tokenSchema.safeParse(token);
  if (!parsed.success) return "invalid";
  return unsubscribeByToken(parsed.data);
}
