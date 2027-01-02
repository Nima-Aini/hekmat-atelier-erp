import { sql } from "drizzle-orm";
import type { db } from "@/db";

export const id = "020_reservation_conversion_links";

export async function up(tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) {
  await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
  await tx.execute(sql`SET LOCAL statement_timeout = '30s'`);
  await tx.execute(sql`ALTER TABLE studio_reservations
    ADD COLUMN IF NOT EXISTS converted_visit_id uuid REFERENCES studio_daily_visits(id) ON DELETE RESTRICT`);
  await tx.execute(sql`ALTER TABLE studio_reservations
    DROP CONSTRAINT IF EXISTS studio_reservations_status_check,
    DROP CONSTRAINT IF EXISTS studio_reservations_conversion_link_check,
    ADD CONSTRAINT studio_reservations_status_check
      CHECK (status IN ('pending', 'completed', 'cancelled', 'converted')),
    ADD CONSTRAINT studio_reservations_conversion_link_check
      CHECK ((status = 'converted') = (converted_visit_id IS NOT NULL))`);
  await tx.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_studio_reservations_converted_visit
    ON studio_reservations(converted_visit_id) WHERE converted_visit_id IS NOT NULL`);
}
