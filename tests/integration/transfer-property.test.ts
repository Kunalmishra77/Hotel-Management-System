/**
 * Transfer on the check-in day (client, 7 Dec 2026 — Satyam Sahay BK-QBJJQOH1):
 * the guest arrived at one property in the morning and is moved to another the
 * same day. Zero nights were spent at the origin, so the SAME booking moves —
 * same code, same folio, the advance stays, and the stay is re-billed once at the
 * destination (no second booking, no second bill). A blank rate keeps the rate.
 */
import { vi } from "vitest";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "@/lib/db/client";
import type { SessionClaims } from "@/lib/auth/claims";

const authMock = vi.hoisted(() => ({ current: null as SessionClaims | null }));
vi.mock("@/lib/auth", () => ({
  requireUser: async () => {
    if (!authMock.current) throw new Error("no test user set");
    return authMock.current;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

import { PROP_A_ID, PROP_B_ID, GUEST_MEHTA_ID, USER_ADMIN_ID } from "../../prisma/seed/fixtures";
import { resetRoomsA } from "../../prisma/seed/01-property";
import { assembleClaims } from "@/lib/auth/claims";
import { createReservation } from "@/features/reservations/actions";
import { checkIn } from "@/features/reservations/lifecycle-actions";
import { transferToProperty } from "@/features/reservations/transfer-actions";
import { searchAvailability } from "@/features/reservations/availability-action";
import { recordPayment } from "@/features/billing/payment-actions";
import { getFolio } from "@/features/billing/queries";
import { swapRooms } from "@/features/reservations/swap-actions";

const prisma = createPrismaClient();
const created: string[] = [];

async function actAs(userId: string): Promise<SessionClaims> {
  const c = await assembleClaims(prisma, userId);
  if (!c) throw new Error("no claims");
  authMock.current = c;
  return c;
}
const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

afterEach(async () => {
  if (created.length) {
    const rooms = await prisma.roomAllocation.findMany({ where: { reservationId: { in: created } }, select: { roomId: true } });
    await prisma.roomAllocation.deleteMany({ where: { reservationId: { in: created } } });
    await prisma.reservation.updateMany({ where: { id: { in: created } }, data: { status: "CHECKED_OUT" } });
    await prisma.room.updateMany({ where: { id: { in: rooms.map((r) => r.roomId) } }, data: { status: "VACANT" } });
    created.length = 0;
  }
  await resetRoomsA(prisma);
});
// The minimal seed has no rooms at property B — give the test its own.
const ROOM_B_ID = "room_wwf_transfer_test";
beforeAll(async () => {
  const cat = await prisma.roomCategory.upsert({
    where: { propertyId_name: { propertyId: PROP_B_ID, name: "Transfer test" } },
    update: {}, create: { propertyId: PROP_B_ID, name: "Transfer test", baseRatePaise: 350_000, gstBps: 500 },
  });
  await prisma.room.upsert({
    where: { id: ROOM_B_ID }, update: { status: "VACANT", isActive: true },
    create: { id: ROOM_B_ID, propertyId: PROP_B_ID, categoryId: cat.id, number: "TT-1" },
  });
});
afterAll(async () => {
  await prisma.room.updateMany({ where: { id: ROOM_B_ID }, data: { isActive: false, status: "VACANT" } });
  await prisma.$disconnect();
});

describe("transfer to another property on the check-in day", () => {
  it("moves the same booking + folio, keeps the advance and the rate, bills the stay once at the destination", async () => {
    await actAs(USER_ADMIN_ID);
    const [checkInDate, checkOutDate] = [day(0), day(2)];
    const freeA = await searchAvailability({ propertyId: PROP_A_ID, checkInDate, checkOutDate });
    if (!freeA.ok || !freeA.data.rooms[0]) throw new Error("no free room at A for the test");
    const roomA = freeA.data.rooms[0];
    const roomB = { id: ROOM_B_ID };

    const res = await createReservation({
      propertyId: PROP_A_ID, guestId: GUEST_MEHTA_ID, source: "DIRECT", adults: 1, children: 0,
      checkInDate, checkOutDate, ratePaise: 247_619, roomIds: [roomA.id],
    });
    if (!res.ok) throw new Error(res.error.message);
    created.push(res.data.id);
    const { id: folioId } = await prisma.folio.findFirstOrThrow({ where: { reservationId: res.data.id }, select: { id: true } });
    expect((await recordPayment({ folioId, tenders: [{ mode: "UPI", amountPaise: 110_000 }] })).ok).toBe(true);
    const ci = await checkIn({ reservationId: res.data.id });
    if (!ci.ok) throw new Error(ci.error.message);

    // Rate left blank → the current rate is kept.
    const t = await transferToProperty({
      reservationId: res.data.id, toPropertyId: PROP_B_ID, toRoomId: roomB.id,
      transferDate: checkInDate, newCheckOutDate: checkOutDate, gstMode: "inclusive",
    });
    if (!t.ok) throw new Error(t.error.message);
    expect(t.data.newId).toBe(res.data.id); // no second booking

    const r = await prisma.reservation.findUniqueOrThrow({
      where: { id: res.data.id },
      select: { propertyId: true, status: true, ratePaise: true, allocations: { select: { roomId: true } } },
    });
    expect(r).toMatchObject({ propertyId: PROP_B_ID, status: "IN_HOUSE", ratePaise: 247_619 });
    expect(r.allocations.map((a) => a.roomId)).toEqual([roomB.id]);
    expect(await prisma.reservation.count({ where: { transferredFromId: res.data.id } })).toBe(0);
    expect((await prisma.room.findUniqueOrThrow({ where: { id: roomA.id } })).status).toBe("HOUSEKEEPING");
    expect((await prisma.room.findUniqueOrThrow({ where: { id: roomB.id } })).status).toBe("OCCUPIED");

    // Same folio, now at the destination: 2 nights billed once, the advance still on it.
    const folio = await getFolio(await actAs(USER_ADMIN_ID), folioId);
    expect((await prisma.folio.findUniqueOrThrow({ where: { id: folioId } })).propertyId).toBe(PROP_B_ID);
    const nightTotal = 247_619 + 2 * 6_190; // ₹2,476.19 + 5% GST
    expect(folio?.balancePaise).toBe(2 * nightTotal - 110_000);
  });


  it("swaps an in-house guest (check-in day) with a not-arrived booking at ANOTHER property — both bookings + bills move", async () => {
    await actAs(USER_ADMIN_ID);
    const [ci, co] = [day(0), day(3)];
    const freeA = await searchAvailability({ propertyId: PROP_A_ID, checkInDate: ci, checkOutDate: co });
    if (!freeA.ok || !freeA.data.rooms[0]) throw new Error("no free room at A for the test");
    const roomA = freeA.data.rooms[0];
    const a = await createReservation({ propertyId: PROP_A_ID, guestId: GUEST_MEHTA_ID, source: "DIRECT", adults: 1, children: 0, checkInDate: ci, checkOutDate: co, ratePaise: 247_619, roomIds: [roomA.id] });
    if (!a.ok) throw new Error(a.error.message);
    created.push(a.data.id);
    const b = await createReservation({ propertyId: PROP_B_ID, guestId: GUEST_MEHTA_ID, source: "MAKEMYTRIP", adults: 1, children: 0, checkInDate: ci, checkOutDate: day(1), ratePaise: 257_900, roomIds: [ROOM_B_ID] });
    if (!b.ok) throw new Error(b.error.message);
    created.push(b.data.id);
    const ok = await checkIn({ reservationId: a.data.id });
    if (!ok.ok) throw new Error(ok.error.message);

    const res = await swapRooms({ reservationId: a.data.id, otherReservationId: b.data.id });
    if (!res.ok) throw new Error(res.error.message);

    const ra = await prisma.reservation.findUniqueOrThrow({ where: { id: a.data.id }, select: { propertyId: true, status: true, folio: { select: { propertyId: true } }, allocations: { select: { roomId: true } } } });
    const rb = await prisma.reservation.findUniqueOrThrow({ where: { id: b.data.id }, select: { propertyId: true, allocations: { select: { roomId: true } } } });
    expect(ra).toMatchObject({ propertyId: PROP_B_ID, status: "IN_HOUSE", folio: { propertyId: PROP_B_ID } });
    expect(ra.allocations.map((x) => x.roomId)).toEqual([ROOM_B_ID]);
    expect(rb.propertyId).toBe(PROP_A_ID);
    expect(rb.allocations.map((x) => x.roomId)).toEqual([roomA.id]);
    expect((await prisma.room.findUniqueOrThrow({ where: { id: ROOM_B_ID } })).status).toBe("OCCUPIED");
  });

  it("relocate before check-in keeps the booked rate when no new rate is typed (client, 9 Dec 2026)", async () => {
    await actAs(USER_ADMIN_ID);
    const [ci, co] = [day(1), day(3)];
    const freeA = await searchAvailability({ propertyId: PROP_A_ID, checkInDate: ci, checkOutDate: co });
    if (!freeA.ok || !freeA.data.rooms[0]) throw new Error("no free room at A for the test");
    const res = await createReservation({ propertyId: PROP_A_ID, guestId: GUEST_MEHTA_ID, source: "MAKEMYTRIP", adults: 1, children: 0, checkInDate: ci, checkOutDate: co, ratePaise: 245_621, roomIds: [freeA.data.rooms[0].id] });
    if (!res.ok) throw new Error(res.error.message);
    created.push(res.data.id);
    const { relocateBeforeCheckIn } = await import("@/features/reservations/transfer-actions");
    const m = await relocateBeforeCheckIn({ reservationId: res.data.id, toPropertyId: PROP_B_ID, toRoomId: ROOM_B_ID });
    if (!m.ok) throw new Error(m.error.message);
    const r = await prisma.reservation.findUniqueOrThrow({ where: { id: res.data.id }, select: { propertyId: true, ratePaise: true } });
    expect(r).toEqual({ propertyId: PROP_B_ID, ratePaise: 245_621 });
  });

  it("swaps two IN-HOUSE guests in the same property from today — rooms swap, rates + bills unchanged", async () => {
    await actAs(USER_ADMIN_ID);
    const [ci, co] = [day(0), day(2)];
    const freeA = await searchAvailability({ propertyId: PROP_A_ID, checkInDate: ci, checkOutDate: co });
    if (!freeA.ok || (freeA.data.rooms.length ?? 0) < 2) throw new Error("need two free rooms at A");
    const [r1, r2] = freeA.data.rooms;
    const mk = async (roomId: string, ratePaise: number) => {
      const x = await createReservation({ propertyId: PROP_A_ID, guestId: GUEST_MEHTA_ID, source: "DIRECT", adults: 1, children: 0, checkInDate: ci, checkOutDate: co, ratePaise, roomIds: [roomId] });
      if (!x.ok) throw new Error(x.error.message);
      created.push(x.data.id);
      const c = await checkIn({ reservationId: x.data.id });
      if (!c.ok) throw new Error(c.error.message);
      return x.data.id;
    };
    const a = await mk(r1!.id, 200_000);
    const b = await mk(r2!.id, 300_000);
    const res = await swapRooms({ reservationId: a, otherReservationId: b });
    if (!res.ok) throw new Error(res.error.message);
    const rooms = async (id: string) => (await prisma.roomAllocation.findMany({ where: { reservationId: id, endDate: new Date(`${co}T00:00:00Z`) }, select: { roomId: true } })).map((x) => x.roomId);
    expect(await rooms(a)).toEqual([r2!.id]);
    expect(await rooms(b)).toEqual([r1!.id]);
    const rates = await prisma.reservation.findMany({ where: { id: { in: [a, b] } }, select: { id: true, ratePaise: true, status: true } });
    expect(rates.find((x) => x.id === a)).toMatchObject({ ratePaise: 200_000, status: "IN_HOUSE" });
    expect(rates.find((x) => x.id === b)).toMatchObject({ ratePaise: 300_000, status: "IN_HOUSE" });
    for (const id of [r1!.id, r2!.id]) expect((await prisma.room.findUniqueOrThrow({ where: { id } })).status).toBe("OCCUPIED");
  });
});
