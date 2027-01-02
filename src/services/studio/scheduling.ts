import { and, eq, gt, inArray, lt, ne, sql } from "drizzle-orm";
import { equipmentReservations, studioCalendarEvents, studioEquipment, studioPlanningPersonnel, studioReservations } from "@/db/schema";
import { ApiError, assertUuid } from "@/lib/apiError";
import type { Transaction } from "@/services/product";

const ACTIVE_RESERVATION_STATUSES = ["reserved", "checked_out"];
const ACTIVE_EVENT_STATUSES = ["tentative", "scheduled", "confirmed", "postponed"];

export async function lockScheduleResources(tx: Transaction, equipmentIds: string[] = [], personnelIds: string[] = []) {
  const keys = [
    ...equipmentIds.map((id) => `equipment:${id}`),
    ...personnelIds.map((id) => `personnel:${id}`),
  ].sort();
  for (const key of keys) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
  }
}

export async function assertEquipmentScheduleAvailable(
  tx: Transaction,
  equipmentId: string,
  start: Date,
  end: Date,
  excludeReservationId?: string,
) {
  assertUuid(equipmentId);
  const [equipment] = await tx.select().from(studioEquipment).where(eq(studioEquipment.id, equipmentId)).for("update");
  if (!equipment) throw new ApiError(404, "تجهیز یافت نشد.");
  if (equipment.currentHealthStatus !== "healthy" || equipment.locationType === "maintenance") throw new ApiError(409, "تجهیز خراب یا در تعمیر است؛ ابتدا وضعیت سلامت آن را بررسی کنید.", "EQUIPMENT_NOT_HEALTHY");
  const filters = [
    eq(equipmentReservations.equipmentId, equipmentId),
    inArray(equipmentReservations.status, ACTIVE_RESERVATION_STATUSES),
    lt(equipmentReservations.reservedFrom, end),
    gt(equipmentReservations.reservedTo, start),
  ];
  if (excludeReservationId) filters.push(ne(equipmentReservations.id, excludeReservationId));
  const [conflict] = await tx.select({ id: equipmentReservations.id }).from(equipmentReservations).where(and(...filters)).limit(1);
  if (conflict) { console.warn("scheduling.equipment_conflict", { equipmentId, conflictId: conflict.id }); throw new ApiError(409, "تداخل زمانی! تجهیز در بازه انتخاب‌شده قبلاً رزرو شده است.", "EQUIPMENT_ALREADY_RESERVED"); }
}

export async function assertPersonnelScheduleAvailable(
  tx: Transaction,
  personnelId: string,
  start: Date,
  end: Date,
  excludeEventId?: string,
  excludeReservationId?: string,
  excludeStudioReservationId?: string,
) {
  assertUuid(personnelId);
  const eventFilters = [
    inArray(studioCalendarEvents.status, ACTIVE_EVENT_STATUSES),
    lt(studioCalendarEvents.startTime, end),
    gt(studioCalendarEvents.endTime, start),
    sql`${studioCalendarEvents.assignedPersonnelIds} @> ${JSON.stringify([personnelId])}::jsonb`,
  ];
  if (excludeEventId) eventFilters.push(ne(studioCalendarEvents.id, excludeEventId));
  const [eventConflict] = await tx.select({ id: studioCalendarEvents.id }).from(studioCalendarEvents).where(and(...eventFilters)).limit(1);
  const reservationFilters = [
    eq(equipmentReservations.assignedPersonnelId, personnelId),
    inArray(equipmentReservations.status, ACTIVE_RESERVATION_STATUSES),
    lt(equipmentReservations.reservedFrom, end),
    gt(equipmentReservations.reservedTo, start),
  ];
  if (excludeReservationId) reservationFilters.push(ne(equipmentReservations.id, excludeReservationId));
  const [reservationConflict] = await tx
    .select({ id: equipmentReservations.id })
    .from(equipmentReservations)
    .where(and(...reservationFilters))
    .limit(1);
  await assertPersonnelReservationAvailable(tx, personnelId, start, end, excludeStudioReservationId);
  if (eventConflict || reservationConflict) { console.warn("scheduling.personnel_conflict", { personnelId, eventId: eventConflict?.id || null, reservationId: reservationConflict?.id || null }); throw new ApiError(409, "پرسنل در بازه انتخاب‌شده برنامه فعال دیگری دارد.", "PERSONNEL_SCHEDULE_CONFLICT"); }
}


export async function assertPersonnelReservationAvailable(tx: Transaction, personnelId: string, start: Date, end: Date, excludedId?: string) {
  const [reservation] = await tx.select({ id: studioReservations.id }).from(studioReservations).where(and(
    eq(studioReservations.assignedPersonnelId, personnelId), sql`${studioReservations.status} NOT IN ('cancelled', 'converted')`,
    lt(studioReservations.reservedAt, end), gt(studioReservations.reservedUntil, start),
    excludedId ? ne(studioReservations.id, excludedId) : undefined,
  )).limit(1);
  if (reservation) throw new ApiError(409, "پرسنل در این بازه به رزرو دیگری اختصاص دارد.", "PERSONNEL_SCHEDULE_CONFLICT");
}

export async function assertReservationResources(tx: Transaction, personnelId: string | null, equipmentIds: string[], start: Date, end: Date, studioReservationId?: string) {
  for (const equipmentId of equipmentIds) {
    const [existing] = studioReservationId ? await tx.select({ id: equipmentReservations.id }).from(equipmentReservations)
      .where(and(eq(equipmentReservations.studioReservationId, studioReservationId), eq(equipmentReservations.equipmentId, equipmentId))).limit(1) : [];
    await assertEquipmentScheduleAvailable(tx, equipmentId, start, end, existing?.id);
  }
  if (!personnelId) return;
  await assertPersonnelScheduleAvailable(tx, personnelId, start, end, undefined, undefined, studioReservationId);
  const [plan] = await tx.select({ id: studioPlanningPersonnel.id }).from(studioPlanningPersonnel).where(and(
    eq(studioPlanningPersonnel.personnelId, personnelId), eq(studioPlanningPersonnel.status, "active"),
    lt(studioPlanningPersonnel.startsAt, end), gt(studioPlanningPersonnel.endsAt, start),
  )).limit(1);
  if (plan) throw new ApiError(409, "پرسنل در این بازه به برنامهٔ دیگری اختصاص دارد.", "PERSONNEL_SCHEDULE_CONFLICT");
}
