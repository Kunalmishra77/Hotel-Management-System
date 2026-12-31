/**
 * Attach an OTA voucher PDF to a booking — 03 FR-OV-4..6 (client, 29 Dec 2026).
 * NOT a "use server" module: shared by `attachOtaVoucher` (folio) and the New
 * booking form (attach right after the booking is created).
 *
 * Guards: the voucher must be for THIS stay — same channel (the booking's or one
 * of its extensions'), and the same OTA booking id when the booking has one. A
 * booking without an id takes the voucher's (unless another live booking has it).
 * The PDF goes to encrypted storage first, then the row + event + audit in one
 * transaction. Insert-only: a re-upload adds a newer record.
 */
import { randomUUID } from "node:crypto";
import { writeAudit } from "@/lib/audit";
import { emitEvent } from "@/lib/events";
import { can } from "@/lib/permissions";
import { resolveStorageAdapter } from "@/lib/storage";
import { DomainError, ErrorCode, NotFoundError } from "@/lib/errors";
import type { SessionClaims } from "@/lib/auth/claims";
import { reservationDb, withReservationContext } from "./internal";
import type { BookingSource } from "@prisma/client";
import type { OtaVoucher } from "./domain/ota-voucher";

const LABEL: Record<string, string> = { MAKEMYTRIP: "MakeMyTrip", GOIBIBO: "Goibibo", AGODA: "Agoda", EXPEDIA: "Expedia", BOOKING_COM: "Booking.com", AIRBNB: "Airbnb" };

/** What is stored for a voucher: read from a Go-MMT PDF, or typed from any OTA's invoice (client, 31 Dec 2026). */
export type VoucherRecordInput = Pick<OtaVoucher, "channelRef" | "bookedVia" | "grossPaise" | "roomChargesPaise" | "taxPaise" | "deductions" | "payablePaise" | "customer"> & { source: BookingSource };

function refuse(msg: string): never {
  throw new DomainError(ErrorCode.VALIDATION_FAILED, msg, { publicMessage: msg });
}

export async function attachVoucherCore(
  user: SessionClaims,
  reservationId: string,
  bytes: Buffer,
  v: VoucherRecordInput,
): Promise<{ id: string }> {
  const r = await reservationDb(user).reservation.findFirst({
    where: { id: reservationId },
    select: { id: true, propertyId: true, code: true, source: true, channelRef: true, extensions: { select: { source: true } } },
  });
  if (!r) throw new NotFoundError("Booking not found.");
  if (!can(user, "reservation:modify", r.propertyId) && !can(user, "reservation:create", r.propertyId)) {
    throw new DomainError(ErrorCode.FORBIDDEN, "You can't change this booking.", { publicMessage: "You can't change this booking." });
  }

  const channels = new Set<string>([r.source, ...r.extensions.map((e) => e.source)]);
  if (!channels.has(v.source)) {
    refuse(`This is a ${LABEL[v.source] ?? v.source} voucher, but ${r.code} has no ${LABEL[v.source] ?? v.source} nights. Check you picked the right booking.`);
  }
  if (r.channelRef && r.channelRef !== v.channelRef) {
    refuse(`This voucher is for ${v.channelRef}, but ${r.code} is ${r.channelRef}. Check you picked the right booking.`);
  }
  if (!r.channelRef) {
    const other = await reservationDb(user).reservation.findFirst({
      where: { propertyId: r.propertyId, channelRef: v.channelRef, id: { not: r.id }, status: { notIn: ["CANCELLED", "NO_SHOW"] } },
      select: { code: true },
    });
    if (other) refuse(`${v.channelRef} is already on booking ${other.code}. Attach the voucher there.`);
  }

  const key = `ota-vouchers/${r.propertyId}/${randomUUID()}.pdf`;
  const stored = await resolveStorageAdapter().put(key, bytes, { contentType: "application/pdf" });
  const d = v.deductions;

  return withReservationContext(user, () =>
    reservationDb(user).$transaction(async (tx) => {
      const row = await tx.otaVoucherRecord.create({
        data: {
          propertyId: r.propertyId,
          reservationId: r.id,
          source: v.source,
          channelRef: v.channelRef,
          bookedVia: v.bookedVia,
          grossPaise: BigInt(v.grossPaise),
          roomChargesPaise: BigInt(v.roomChargesPaise),
          taxPaise: BigInt(v.taxPaise),
          commissionPaise: d ? BigInt(d.commissionPaise) : null,
          gstOnCommissionPaise: d ? BigInt(d.gstOnCommissionPaise) : null,
          tcsPaise: d ? BigInt(d.tcsPaise) : null,
          tdsPaise: d ? BigInt(d.tdsPaise) : null,
          payablePaise: v.payablePaise === null ? null : BigInt(v.payablePaise),
          customerName: v.customer?.name ?? null,
          customerAddress: v.customer?.address ?? null,
          customerGstin: v.customer?.gstin ?? null,
          pdfObjectKey: stored.key,
          pdfChecksum: stored.checksum,
          uploadedById: user.userId,
        },
        select: { id: true },
      });
      if (!r.channelRef) await tx.reservation.update({ where: { id: r.id }, data: { channelRef: v.channelRef } });
      await emitEvent(tx, {
        type: "OtaVoucherAttached",
        aggregateId: r.id,
        propertyId: r.propertyId,
        payload: { reservationId: r.id, voucherId: row.id, source: v.source, channelRef: v.channelRef },
      });
      await writeAudit(tx, {
        action: "reservation:modify",
        entityType: "OtaVoucherRecord",
        entityId: row.id,
        propertyId: r.propertyId,
        reason: `OTA voucher ${v.channelRef} attached to ${r.code}`,
        after: {
          reservationId: r.id, source: v.source, channelRef: v.channelRef, grossPaise: v.grossPaise,
          payablePaise: v.payablePaise, customerGstin: v.customer?.gstin ?? null, channelRefSet: !r.channelRef,
        },
      });
      return row;
    }),
  );
}
