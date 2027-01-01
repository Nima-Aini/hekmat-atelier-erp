import { NextResponse } from "next/server";
import { ApiError, apiError } from "@/lib/apiError";
import { jalaliToGregorian } from "@/lib/dateUtils";
import { canAccessPermission, getScopedProjectIds, requirePermission } from "@/services/access";
import { getFinalCalendar } from "@/services/studio/finalInsights";

export async function GET(request: Request) {
  try {
    const actor = await requirePermission("studio.calendar.view");
    const params = new URL(request.url).searchParams;
    let period: { start: Date; end: Date } | undefined;
    if (params.has("year") || params.has("month")) {
      const year = Number(params.get("year"));
      const month = Number(params.get("month"));
      if (!Number.isInteger(year) || year < 1200 || year > 1600 ||
          !Number.isInteger(month) || month < 1 || month > 12) {
        throw new ApiError(400, "ماه تقویم معتبر نیست.");
      }
      period = {
        start: jalaliToGregorian({ year, month, day: 1 }),
        end: jalaliToGregorian({ year: month === 12 ? year + 1 : year, month: month === 12 ? 1 : month + 1, day: 1 }),
      };
    }
    const financeIds = await canAccessPermission(actor, "studio.finance.view") ? await getScopedProjectIds(["studio.finance.view"]) : [];
    return NextResponse.json({
      success: true,
      calendar: await getFinalCalendar(await getScopedProjectIds(["studio.calendar.view"]), financeIds, period),
    });
  } catch (error) {
    return apiError(error, "دریافت تقویم قراردادها");
  }
}
