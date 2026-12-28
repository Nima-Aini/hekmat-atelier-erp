import { sql } from "drizzle-orm";
import type { db } from "@/db";

export const id = "018_contract_customer_fields";
export const statements = [
  "ALTER TABLE studio_customers ADD COLUMN IF NOT EXISTS contract_field_values jsonb NOT NULL DEFAULT '{}'::jsonb",
];
export async function up(tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) {
  for (const statement of statements) await tx.execute(sql.raw(statement));
}
