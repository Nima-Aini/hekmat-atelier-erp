import { sql } from "drizzle-orm";
import type { db } from "@/db";
export const id = "017_official_contract";
export const statements = [
  "CREATE TABLE IF NOT EXISTS atelier_official_templates (id text PRIMARY KEY, first_page text NOT NULL, second_page text NOT NULL, created_at timestamp NOT NULL DEFAULT now())",
  "ALTER TABLE studio_contracts ADD COLUMN IF NOT EXISTS official_details jsonb",
  "ALTER TABLE studio_contracts ADD COLUMN IF NOT EXISTS official_snapshot jsonb",
  "ALTER TABLE studio_contracts ADD COLUMN IF NOT EXISTS official_serial text CHECK (official_serial IS NULL OR (official_serial ~ '^[0-9]{4}$' AND (official_snapshot IS NOT NULL AND approved_at IS NOT NULL)))",
  "CREATE UNIQUE INDEX IF NOT EXISTS uq_studio_contracts_official_serial ON studio_contracts (official_serial) WHERE official_serial IS NOT NULL",
  "CREATE TABLE IF NOT EXISTS atelier_official_serial_history (serial text PRIMARY KEY CHECK (serial ~ '^[0-9]{4}$'), contract_id uuid NOT NULL, created_at timestamp NOT NULL DEFAULT now())",
];
export async function up(tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) {
  for (const statement of statements) await tx.execute(sql.raw(statement));
}
