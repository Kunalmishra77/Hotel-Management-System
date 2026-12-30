"use server";

/**
 * "Correct bill" — specs/06 FR-RV-1 (client, 22 Nov 2026: one customer, one bill
 * number however many times it is corrected).
 *
 * Issues the next REVISION of the same invoice number from the folio's current
 * lines and the corrected bill-to, keeping the original issue date (the GST
 * amendment model), and marks the previous revision superseded. Nothing is
 * deleted or edited; registers and reports show only the current revision.
 * Elevated like a void (`invoice:void`, with a reason) and audited.
 */
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { toResult, type Result } from "@/lib/result";
import { issueRevision, type ReviseResult } from "./invoice-revise-core";
import { billToFields } from "./schema";

const reviseInvoiceSchema = z.object({
  invoiceId: z.string().min(1),
  customerName: z.string().trim().min(1).max(200),
  customerGstin: z.string().trim().max(20).optional().transform((v) => (v ? v.toUpperCase() : undefined)),
  ...billToFields,
  /** New bill number (the series number only, e.g. 853) — FR-RV-4. Empty = keep. */
  seq: z.coerce.number().int().positive().max(999_999).optional(),
  /** New bill date (yyyy-mm-dd, property-local) — FR-RV-4. Empty = keep. */
  issuedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  reason: z.string().trim().min(1).max(300),
});

export async function reviseInvoice(input: unknown): Promise<Result<ReviseResult>> {
  return toResult(async () => {
    const data = reviseInvoiceSchema.parse(input);
    const user = await requireUser();
    return issueRevision(user, data, { permission: "invoice:void", action: "invoice:revise" });
  });
}
