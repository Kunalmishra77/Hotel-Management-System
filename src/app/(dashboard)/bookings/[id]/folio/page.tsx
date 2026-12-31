import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { requirePermission } from "@/lib/auth/guard";
import { db } from "@/lib/db";
import { getOtaVoucher, getReservation, listStayExtensions } from "@/features/reservations/queries";
import { OtaVoucherCard } from "@/features/reservations/components/ota-voucher-card";
import { stateFromGstin } from "@/lib/gstin";
import { can, hasPermission } from "@/lib/permissions";
import { stayChannels } from "@/features/reservations/domain/stay-channels";
import { getFolio, otaNightsGrossPaise } from "@/features/billing/queries";
import { matchBillToVoucher } from "@/features/billing/voucher-match-actions";
import { getCompanyCredit } from "@/features/reservations/company-credit";
import { listActiveAddOns } from "@/features/add-ons/queries";
import { FolioScreen } from "@/features/billing/components/folio-screen";
import { CreateBillButton } from "@/features/billing/components/create-bill-button";
import { Button } from "@/components/ui/button";
import { otaPayoutForStay } from "@/features/reports/ota-payout";
import { OtaPayoutCard } from "@/features/reports/components/ota-payout-card";

export const metadata: Metadata = { title: "Folio" };

/** 06 T-26 — the folio for a reservation (AC-2). */
export default async function FolioPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission("folio:view");
  const { id } = await params;
  const reservation = await getReservation(user, id);
  if (!reservation) notFound();

  const folioRow = await db
    .scoped(user)
    .folio.findFirst({ where: { reservationId: id }, select: { id: true, propertyId: true } });
  if (!folioRow) {
    return (
      <div className="mx-auto w-full max-w-2xl space-y-4 p-4">
        <h1 className="text-xl font-semibold">Folio</h1>
        <p className="text-sm text-muted-foreground">
          No bill yet for this stay. If it was saved as history only (no rate) but you need to add
          charges the guest already paid for — e.g. food — create the bill, then add the charges.
        </p>
        {hasPermission(user, "folio:charge") ? <CreateBillButton reservationId={id} /> : null}
        <Button asChild variant="outline">
          <Link href={`/bookings/${id}`}>Back to booking</Link>
        </Button>
      </div>
    );
  }

  const folio = await getFolio(user, folioRow.id);
  if (!folio) notFound();
  const [addOns, company, payouts, extensions, voucher] = await Promise.all([
    listActiveAddOns(folioRow.propertyId),
    getCompanyCredit(user, id),
    // What the OTA remits after its commission — owner/accounts only (financial).
    hasPermission(user, "report:view-financial") ? otaPayoutForStay(user, id) : Promise.resolve([]),
    listStayExtensions(user, id),
    getOtaVoucher(user, id),
  ]);
  // The voucher card shows on a stay with any OTA nights (client, 31 Dec 2026), or once a voucher is attached.
  const VOUCHER_CHANNELS = new Set(["MAKEMYTRIP", "GOIBIBO", "AGODA", "EXPEDIA", "BOOKING_COM", "AIRBNB"]);
  const otaSources = [...new Set([reservation.source, ...extensions.map((e) => e.source)])].filter((s) => VOUCHER_CHANNELS.has(s));
  const voucherStay = !!voucher || otaSources.length > 0;
  const canAttachVoucher = can(user, "reservation:modify", folioRow.propertyId) || can(user, "reservation:create", folioRow.propertyId);
  // Everyone who sees the bill sees whether it matches the voucher (06 FR-VM-1).
  const billedGrossPaise = voucher ? await otaNightsGrossPaise(user, id, voucher.source) : null;
  const canMatchVoucher = can(user, "folio:charge", folioRow.propertyId);
  return (
    <>
      <FolioScreen
        folio={folio}
        guestName={reservation.guestName}
        reservationId={id}
        company={company}
        rateChannels={stayChannels(reservation.source, extensions, reservation.checkInDate, reservation.checkOutDate)}
        otaCustomer={voucher?.customer ? {
          source: voucher.source, name: voucher.customer.name, gstin: voucher.customer.gstin,
          address: voucher.customer.address, state: voucher.customer.gstin ? stateFromGstin(voucher.customer.gstin) : null,
        } : null}
        addOns={addOns.map((a) => ({ id: a.id, name: a.name, pricePaise: a.pricePaise }))}
        stay={{
          code: reservation.code,
          status: reservation.status,
          checkInDate: reservation.checkInDate.toISOString().slice(0, 10),
          checkOutDate: reservation.checkOutDate.toISOString().slice(0, 10),
          nights: reservation.nights,
          // A split stay / mid-stay move shows each room with its dates.
          rooms:
            reservation.roomPlan.length > 1
              ? reservation.roomPlan
                  .map(
                    (p) =>
                      `${p.number} (${p.from.slice(8)}/${p.from.slice(5, 7)}→${p.to.slice(8)}/${p.to.slice(5, 7)})`,
                  )
                  .join(", ")
              : reservation.roomNumbers.join(", "),
          source: reservation.source,
          bookedOn: reservation.bookedOn,
          ratePaise: reservation.ratePaise,
          checkInAt: reservation.checkInAt ? reservation.checkInAt.toISOString() : null,
          arrivalGuaranteed: reservation.arrivalGuaranteed,
        }}
      />
      {voucherStay ? <OtaVoucherCard reservationId={id} voucher={voucher} canAttach={canAttachVoucher} billedGrossPaise={billedGrossPaise} matchAction={canMatchVoucher ? matchBillToVoucher : null} otaSources={otaSources} channelRef={voucher?.channelRef ?? null} /> : null}
      <OtaPayoutCard payouts={payouts} />
    </>
  );
}
