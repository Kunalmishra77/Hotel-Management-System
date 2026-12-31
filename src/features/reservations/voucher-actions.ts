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
import { readVoucherPdf, voucherBytes } from "./voucher-pdf";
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

const OTA_LABEL = { MAKEMYTRIP: "MakeMyTrip", GOIBIBO: "Goibibo", AGODA: "Agoda", EXPEDIA: "Expedia", BOOKING_COM: "Booking.com", AIRBNB: "Airbnb" } as const;
const rupees = z.coerce.number().finite().multipleOf(0.01).nonnegative().max(10_000_000);
const manualSchema = z
  .object({
    reservationId: z.string().min(1).max(40),
    source: z.enum(["MAKEMYTRIP", "GOIBIBO", "AGODA", "EXPEDIA", "BOOKING_COM", "AIRBNB"]),
    channelRef: z.string().trim().min(3).max(40).regex(/^[A-Za-z0-9-]+$/, "Booking ID: letters, digits and dashes only."),
    grossRupees: rupees.refine((n) => n > 0, "Enter the total the guest paid."),
    taxRupees: rupees,
  })
  .refine((v) => v.taxRupees < v.grossRupees, { message: "GST must be less than the total.", path: ["taxRupees"] });

/**
 * Any OTA's invoice / voucher (Agoda, Expedia, Booking.com, Airbnb — and an MMT
 * PDF the reader can't parse): the PDF is attached as-is and staff type its two
 * figures — the total the guest paid (incl. GST) and the GST in it. The bill is
 * then matched to it exactly like an MMT voucher (06 FR-VM-1, client 31 Dec 2026).
 */
export async function attachOtaVoucherManual(formData: FormData): Promise<Result<{ id: string; channelRef: string }>> {
  return toResult(async () => {
    const data = manualSchema.parse({
      reservationId: formData.get("reservationId"),
      source: formData.get("source"),
      channelRef: formData.get("channelRef"),
      grossRupees: formData.get("grossRupees"),
      taxRupees: formData.get("taxRupees"),
    });
    const user = await requireUser();
    const bytes = await voucherBytes(formData.get("file"));
    // Rupees → paise via integer string math (no float drift).
    const paise = (n: number) => Math.round(Number(n.toFixed(2)) * 100);
    const grossPaise = paise(data.grossRupees);
    const taxPaise = paise(data.taxRupees);
    const row = await attachVoucherCore(user, data.reservationId, bytes, {
      source: data.source,
      channelRef: data.channelRef,
      bookedVia: OTA_LABEL[data.source],
      grossPaise,
      roomChargesPaise: grossPaise - taxPaise,
      taxPaise,
      deductions: null,
      payablePaise: null,
      customer: null,
    });
    revalidatePath(`/bookings/${data.reservationId}`);
    revalidatePath(`/bookings/${data.reservationId}/folio`);
    return { id: row.id, channelRef: data.channelRef };
  });
}
