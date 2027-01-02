import { ApiError } from "@/lib/apiError";
import { hasAtelierPermission, hasScopedAtelierPermission } from "@/lib/atelierPermissions";
import { cookies } from "next/headers";
import { db } from "@/db";
import { employeeAccounts, employees, employeeProjectAssignments, roles } from "@/db/schema";
import { eq, and } from "drizzle-orm";
import { verifySessionDetails } from "@/services/employeeAuth";
import { employeePermissionSet } from "@/services/partner";
import type { Transaction } from "@/services/product";

export type EmployeeContext = { employeeId: string; employeeName: string; permissions: Set<string>; roleCode?: string };

export async function canAccessPermission(context: EmployeeContext, permission: string, projectId?: string | null, client: typeof db | Transaction = db) {
  if (context.permissions.has("*")) return true;
  const roleAllows = hasAtelierPermission(context.permissions, permission);
  if (!projectId) return roleAllows;
  const [assignment] = await client
    .select({ permissionSet: employeeProjectAssignments.permissionSet })
    .from(employeeProjectAssignments)
    .where(and(eq(employeeProjectAssignments.employeeId, context.employeeId), eq(employeeProjectAssignments.projectId, projectId), eq(employeeProjectAssignments.status, "active")))
    .limit(1);
  if (!assignment) return false;
  const scoped = (assignment.permissionSet || {}) as Record<string, unknown>;
  return hasScopedAtelierPermission(context.permissions, permission, scoped);
}

export async function getEmployeeContext(client = db): Promise<EmployeeContext | null> {
  try {
    const jar = await cookies();
    const raw = jar.get("employee_session")?.value;
    if (!raw) return null;
    const session = verifySessionDetails(raw);
    if (!session) return null;
    const employeeId = session.employeeId;
    const [row] = await client
      .select({
        accountStatus: employeeAccounts.status,
        roleId: employeeAccounts.roleId,
        employeeStatus: employees.status,
        offboardingStage: employees.offboardingStage,
        employeeName: employees.name,
        sessionInvalidBefore: employeeAccounts.sessionInvalidBefore,
      })
      .from(employeeAccounts)
      .innerJoin(employees, eq(employeeAccounts.employeeId, employees.id))
      .where(eq(employeeAccounts.employeeId, employeeId))
      .limit(1);
    if (!row || row.accountStatus !== "active" || row.employeeStatus !== "active" || (row.offboardingStage && row.offboardingStage !== "active") || (row.sessionInvalidBefore && session.issuedAt <= row.sessionInvalidBefore)) {
      return null;
    }
    const role = row.roleId
      ? (await client.select({ code: roles.code }).from(roles).where(eq(roles.id, row.roleId)).limit(1))[0]
      : null;
    const permissions = new Set((await employeePermissionSet(employeeId, client)).map((p) => p.code));
    return { employeeId, employeeName: row.employeeName, permissions, roleCode: role?.code };
  } catch (err) {
    console.error("getEmployeeContext error:", err);
    return null;
  }
}

export async function getScopedProjectIds(permissions?: string[]) {
  const context = await getEmployeeContext();
  if (!context) throw new ApiError(401, "ابتدا وارد حساب کاربری شوید.");
  if (context.permissions.has("*")) return null;
  const rows = await db.select({ projectId: employeeProjectAssignments.projectId, permissionSet: employeeProjectAssignments.permissionSet }).from(employeeProjectAssignments).where(and(eq(employeeProjectAssignments.employeeId, context.employeeId), eq(employeeProjectAssignments.status, "active")));
  return rows.filter((row) => !permissions || permissions.some((permission) => {
    const scoped = (row.permissionSet || {}) as Record<string, unknown>;
    return hasScopedAtelierPermission(context.permissions, permission, scoped);
  })).map((r) => r.projectId);
}

export async function requirePermission(permission: string, projectId?: string | null) {
  const context = await getEmployeeContext();
  if (!context) {
    throw new ApiError(401, "دسترسی غیرمجاز: لطفاً ابتدا وارد حساب کاربری خود شوید.");
  }
  if (await canAccessPermission(context, permission, projectId)) return context;
  console.warn("authorization.denied", { employeeId: context.employeeId, permission, projectId: projectId || null });
  if (projectId) throw new ApiError(403, "دسترسی شما به این پروژه یا عملیات مجاز نیست.", "PROJECT_SCOPE_FORBIDDEN");
  throw new ApiError(403, `دسترسی موردنیاز برای این عملیات وجود ندارد: ${permission}`, "PERMISSION_REQUIRED");
}

export function assertAIAdministrator(actor: EmployeeContext) {
  if (actor.roleCode !== "admin") {
    throw new ApiError(403, "دستیار هوش مصنوعی فقط برای مدیر سامانه در دسترس است.", "AI_ADMIN_REQUIRED");
  }
}

export async function requireBackupAdministrator() {
  const actor = await getEmployeeContext();
  if (!actor) throw new ApiError(401, "ابتدا وارد حساب کاربری شوید.");
  if (actor.roleCode !== "admin") throw new ApiError(403, "پشتیبان‌گیری و بازیابی فقط برای مدیر سامانه در دسترس است.", "BACKUP_ADMIN_REQUIRED");
  return actor;
}

export async function requireAnyPermission(permissions: string[], projectId?: string | null) {
  const context = await getEmployeeContext();
  if (!context) throw new ApiError(401, "دسترسی غیرمجاز: لطفاً ابتدا وارد حساب کاربری خود شوید.");
  for (const permission of permissions) {
    if (await canAccessPermission(context, permission, projectId)) return context;
  }
  console.warn("authorization.denied", { employeeId: context.employeeId, permissions, projectId: projectId || null });
  throw new ApiError(projectId ? 403 : 403, projectId ? "دسترسی شما به این پروژه یا عملیات مجاز نیست." : "دسترسی مالی موردنیاز وجود ندارد.", projectId ? "PROJECT_SCOPE_FORBIDDEN" : "PERMISSION_REQUIRED");
}
