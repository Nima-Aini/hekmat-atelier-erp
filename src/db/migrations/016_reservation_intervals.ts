import { sql } from "drizzle-orm";
import type { db } from "@/db";

export const id = "016_reservation_intervals";
export const statements = [
  "ALTER TABLE studio_reservations ADD COLUMN IF NOT EXISTS reserved_until timestamp CHECK (reserved_until > reserved_at)",
  "ALTER TABLE equipment_reservations ADD COLUMN IF NOT EXISTS studio_reservation_id uuid REFERENCES studio_reservations(id) ON DELETE CASCADE",
  "CREATE INDEX IF NOT EXISTS idx_equipment_studio_reservation ON equipment_reservations(studio_reservation_id)",
];
export async function up(tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) {
  for (const statement of statements) await tx.execute(sql.raw(statement));
}
