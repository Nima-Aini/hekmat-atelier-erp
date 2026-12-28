import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";
import { ApiError, apiError, assertUuid } from "@/lib/apiError";
import { canExportPhones, exportPermission } from "@/lib/customerPhones";
import { requirePermission } from "@/services/access";
import { collectPhones, customerWhere, filters } from "@/services/studio/phoneExport";

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
let collecting = false;

export async function POST(request: Request) {
  try {
    const actor = await requirePermission(exportPermission);
    if (!canExportPhones(actor)) throw new ApiError(403, "فقط مدیر آتلیه به خروجی شماره‌ها دسترسی دارد.");
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json") throw new ApiError(415, "درخواست نامعتبر است.");
    const body = await request.json().catch(() => null);
    if (!body || Object.keys(body).some(k => !["action","filters","after","revision"].includes(k))) throw new ApiError(400, "درخواست نامعتبر است.");
    const f = filters(body.filters);
    if (body.action === "select") {
      const after = body.after;
      if (after != null) assertUuid(after);
      const { rows } = await db.transaction(tx => tx.execute<{ id: string; name: string; code: string }>(sql`
        select c.id,c.name,c.code from customers c where ${customerWhere(f)}
        ${after ? sql`and c.id > ${after}::uuid` : sql``} order by c.id limit 41`));
      return Response.json({ rows: rows.slice(0,40), more: rows.length > 40 }, { headers });
    }
    if (!["preview","download"].includes(body.action)) throw new ApiError(400, "عملیات نامعتبر است.");
    if (collecting) throw new ApiError(429, "خروجی دیگری در حال آماده‌سازی است. دوباره تلاش کنید.");
    collecting = true;
    const file = await collectPhones(f, request.signal).finally(() => { collecting = false; });
    const counts = file.counts;
    const workspace = process.env.ATELIER_WORKSPACE_ID || "standalone";
    const hash = createHash("sha256").update(JSON.stringify([workspace, actor.employeeId, f, counts]));
    for (const chunk of file.chunks()) hash.update(chunk);
    const revision = hash.digest("hex");
    if (body.action === "preview") return Response.json({ counts, revision }, { headers });
    if (body.revision !== revision || !counts.exported) throw new ApiError(409, "پیش‌نمایش تازه بگیرید و تعداد شماره‌ها را بررسی کنید.");
    await db.insert(auditLogs).values({
      action: "EXPORT_CUSTOMER_PHONES", entityType: "customers", actorEmployeeId: actor.employeeId,
      userId: actor.employeeId, userName: actor.employeeName,
      details: { workspace, counts, category: f.category, period: f.period, basis: f.basis, range: f.range,
        choice: f.choice, selectedCount: f.selected.length, nameSearch: !!f.name, phoneSearch: !!f.phone,
        serviceFilter: !!f.service, packageFilter: !!f.pack, eventFilter: !!f.event },
    });
    return new Response(file.stream(), { headers: { ...headers, "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": 'attachment; filename="group-send.txt"' } });
  } catch (error) { return apiError(error, "دریافت شماره مشتریان"); }
}
