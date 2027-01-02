import { sql } from "drizzle-orm";
import type { db } from "@/db";

export const id = "019_atelier_calendar_paging_indexes";
export const statements = [
  "CREATE INDEX IF NOT EXISTS idx_studio_reservations_time_id ON studio_reservations (reserved_at, id)",
  "CREATE INDEX IF NOT EXISTS idx_studio_contracts_status_program_id ON studio_contracts (status, program_date, id)",
];

export async function up(tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) {
  // Defer this migration if concurrent writes prevent acquiring the index-build locks.
  await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
  await tx.execute(sql`SET LOCAL statement_timeout = '30s'`);
  for (const statement of statements) await tx.execute(sql.raw(statement));
}
