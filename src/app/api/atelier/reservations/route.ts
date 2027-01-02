import { NextRequest, NextResponse } from "next/server";
import { ApiError, apiError } from "@/lib/apiError";
import { db } from "@/db";
import { studioPersonnel } from "@/db/schema";
import { canAccessPermission, requireAnyPermission, requirePermission } from "@/services/access";
import {
  listReservations,
  saveReservation,
} from "@/services/studio/finalWorkflow";
export async function GET(req: NextRequest) {
  try {
    const actor = await requireAnyPermission(["studio.reservations.view", "studio.reservations.manage", "studio.view"]);
    const params = new URL(req.url).searchParams;
    const page = Math.max(1, Number(params.get("page") || "1") || 1);
    const requestedSize = Math.max(1, Number(params.get("pageSize") || "100") || 100);
    const pageSize = Math.min(requestedSize, 200);
    const date = (key: string) => {
      const value = params.get(key);
      if (!value) return undefined;
      const parsed = new Date(value);
      if (Number.isNaN(parsed.getTime())) throw new ApiError(400, "تاریخ فیلتر رزرو معتبر نیست.");
      return parsed;
    };
    const scope = params.get("scope");
    const rows = await listReservations(false, actor, {
      search: params.get("search")?.trim() || undefined,
      status: params.get("status") || undefined,
      from: date("from"),
      to: date("to"),
      scope: scope === "mine" || scope === "shared" ? scope : "all",
      personnelId: params.get("personnel") || undefined,
      ownerEmployeeId: params.get("owner") || undefined,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });
    const canReadLinkedVisit = params.get("status") === "converted" && (
      await canAccessPermission(actor, "studio.daily_visits.view") ||
      await canAccessPermission(actor, "studio.daily_visits.manage") ||
      await canAccessPermission(actor, "studio.view")
    );
    return NextResponse.json({
      success: true,
      reservations: canReadLinkedVisit ? rows : rows.map(({ convertedVisitId: _visitId, ...row }) => row),
      page,
      pageSize,
      hasMore: rows.hasMore,
      total: rows.total,
      canManagePermissions: actor.permissions.has("*"),
      personnelOptions: await db.select({ id: studioPersonnel.id, fullName: studioPersonnel.fullName, employeeId: studioPersonnel.employeeId, status: studioPersonnel.status }).from(studioPersonnel),
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return apiError(error, "دریافت رزروها");
  }
}
export async function POST(req: NextRequest) {
  try {
    const actor = await requirePermission("studio.reservations.create");
    return NextResponse.json(
      {
        success: true,
        reservation: await saveReservation(actor, await req.json()),
      },
      { status: 201 },
    );
  } catch (error) {
    return apiError(error, "ثبت رزرو");
  }
}
