"use server";

/**
 * OTA voucher PDF upload — 03 FR-OV-4..6 (client, 29 Dec 2026).
 *
 * `readOtaVoucherPdf`: New booking → upload the PDF → the form fills (nothing saved).
 * `attachOtaVoucher`: an existing booking → the PDF and its figures are saved on
 * the stay (what the OTA keeps / pays, the company's GST details).
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { hasPermission } from "@/lib/permissions";
import { DomainError, ErrorCode } from "@/lib/errors";
import { toResult, type Result } from "@/lib/result";
import type { OtaVoucher } from "./domain/ota-voucher";
import { readVoucherPdf } from "./voucher-pdf";
import { attachVoucherCore } from "./voucher-core";

/** Read an uploaded voucher PDF and return its booking fields (no write). */
export async function readOtaVoucherPdf(formData: FormData): Promise<Result<OtaVoucher>> {
  return toResult(async () => {
    const user = await requireUser();
    if (!hasPermission(user, "reservation:create")) {
      throw new DomainError(ErrorCode.FORBIDDEN, "You can't create bookings.", { publicMessage: "You can't create bookings." });
    }
    return (await readVoucherPdf(formData.get("file"))).voucher;
  });
}

const attachSchema = z.object({ reservationId: z.string().min(1).max(40) });

/** Attach a voucher PDF to an existing booking (saves the PDF + its figures). */
export async function attachOtaVoucher(formData: FormData): Promise<Result<{ id: string; channelRef: string }>> {
  return toResult(async () => {
    const { reservationId } = attachSchema.parse({ reservationId: formData.get("reservationId") });
    const user = await requireUser();
    const { bytes, voucher } = await readVoucherPdf(formData.get("file"));
    const row = await attachVoucherCore(user, reservationId, bytes, voucher);
    revalidatePath(`/bookings/${reservationId}`);
    revalidatePath(`/bookings/${reservationId}/folio`);
    return { id: row.id, channelRef: voucher.channelRef };
  });
}
