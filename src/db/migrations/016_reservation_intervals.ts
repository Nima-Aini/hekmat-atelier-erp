import { sql } from "drizzle-orm";
import type { db } from "@/db";

export const id = "016_reservation_intervals";
export const statements = [
  "ALTER TABLE studio_reservations ADD COLUMN IF NOT EXISTS reserved_until timestamp CHECK (reserved_until > reserved_at)",
];
export async function up(tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) {
  for (const statement of statements) await tx.execute(sql.raw(statement));
}
