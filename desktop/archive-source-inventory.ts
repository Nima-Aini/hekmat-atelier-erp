import type { PoolClient } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { issuedContractStatuses } from "../src/lib/officialContract";
import { requiresWorkspaceBootstrap } from "../src/lib/workspaceBinding";

type Reference = { id: string; serial: string; revision: string };
type SourceResult = { hasContract: boolean; templateVersions: Array<string | null> };

export async function inspectSources(
  client: Pick<PoolClient, "query">,
  references: Reference[],
  hasApprovedTemplate: (version: string) => Promise<boolean>,
) {
  const counts = { references: references.length, missingContracts: 0, missingSnapshots: 0, missingTemplates: 0, matchingSources: 0 };
  if (!references.length) return counts;
  if (references.length > 2000) throw new Error("Too many archive source references");
  const templates = new Map<string, boolean>();
  for (let offset = 0; offset < references.length; offset += 100) {
    const batch = references.slice(offset, offset + 100);
    const { rows } = await client.query<SourceResult>(`
      SELECT c.id IS NOT NULL AS "hasContract",
        ARRAY(
          SELECT DISTINCT candidate.snapshot->>'templateVersion'
          FROM (
            SELECT c.official_snapshot AS snapshot WHERE c.official_serial = archive.serial
            UNION ALL
            SELECT snapshot.value
            FROM audit_logs a
            CROSS JOIN LATERAL (VALUES (a.details->'previousSnapshot'), (a.details->'nextSnapshot')) AS snapshot(value)
            WHERE a.entity_type = 'studio_contract' AND a.entity_id = c.id
              AND a.action = 'ATELIER_OFFICIAL_PRESENTATION_CORRECTED'
              AND a.details->>'schema' = 'atelier-official-revision-v1'
              AND a.details->>'serial' = archive.serial
          ) candidate
          WHERE jsonb_typeof(candidate.snapshot) = 'object'
            AND encode(sha256(convert_to(candidate.snapshot::text, 'UTF8')), 'hex') = archive.revision
        ) AS "templateVersions"
      FROM jsonb_to_recordset($1::jsonb) AS archive(id uuid, serial text, revision text)
      LEFT JOIN studio_contracts c ON c.id = archive.id
    `, [JSON.stringify(batch)]);
    if (rows.length !== batch.length) throw new Error("Incomplete source inventory");
    for (const row of rows) {
      if (!row.hasContract) counts.missingContracts++;
      else if (!row.templateVersions.length) counts.missingSnapshots++;
      else {
        let matched = false;
        for (const version of row.templateVersions) {
          if (!version) continue;
          if (!templates.has(version)) templates.set(version, await hasApprovedTemplate(version));
          if (templates.get(version)) matched = true;
        }
        if (matched) counts.matchingSources++;
        else counts.missingTemplates++;
      }
    }
  }
  return counts;
}

type IssuedSourceGroup = {
  status: "missingSerial" | "missingSnapshot" | "invalidSnapshot" | "candidate";
  version: string | null;
  documents: number;
};

export async function inspectIssuedContractSources(
  client: Pick<PoolClient, "query">,
  hasApprovedTemplate: (version: string) => Promise<boolean>,
) {
  const { rows } = await client.query<IssuedSourceGroup>(`
    WITH classified AS (
      SELECT CASE
        WHEN official_serial IS NULL THEN 'missingSerial'
        WHEN official_snapshot IS NULL THEN 'missingSnapshot'
        WHEN official_serial !~ '^[0-9]{4}$' THEN 'invalidSnapshot'
        WHEN jsonb_typeof(official_snapshot) <> 'object' OR octet_length(official_snapshot::text) > 131072 THEN 'invalidSnapshot'
        WHEN (SELECT count(*) FROM jsonb_object_keys(official_snapshot)) NOT BETWEEN 1 AND 100 THEN 'invalidSnapshot'
        WHEN EXISTS (
          SELECT 1 FROM jsonb_each(official_snapshot) AS field(key, value)
          WHERE key !~ '^[A-Za-z][A-Za-z0-9]{0,63}$' OR jsonb_typeof(value) <> 'string' OR length(value #>> '{}') > 8192
        ) THEN 'invalidSnapshot'
        ELSE 'candidate'
      END AS status, official_snapshot->>'templateVersion' AS version
      FROM studio_contracts WHERE status = ANY($1::text[])
    )
    SELECT status, CASE WHEN status = 'candidate' AND version ~ '^[a-z0-9][a-z0-9-]{0,39}$' THEN version END AS version,
      count(*)::int AS documents
    FROM classified GROUP BY 1, 2
  `, [issuedContractStatuses]);
  const counts = { issued: 0, missingSerial: 0, missingSnapshot: 0, invalidSnapshot: 0, missingTemplate: 0, matchingSources: 0 };
  for (const row of rows) {
    counts.issued += row.documents;
    if (row.status !== "candidate") counts[row.status] += row.documents;
    else if (row.version && await hasApprovedTemplate(row.version)) counts.matchingSources += row.documents;
    else counts.missingTemplate += row.documents;
  }
  return counts;
}

export async function assessBoundArchiveSources(tenant: string, references: Reference[]) {
  if (process.env.PLATFORM_CONTROL_ONLY === "true") {
    throw new Error("Archive source assessment requires an isolated PostgreSQL atelier");
  }
  const { activeDatabaseDriver, pool } = await import("../src/db");
  if (activeDatabaseDriver !== "postgres") throw new Error("Archive source assessment requires an isolated PostgreSQL atelier");
  const { readOfficialTemplate } = await import("../src/services/studio/officialTemplate");
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL statement_timeout = '5s'");
    const bound = await requiresWorkspaceBootstrap(client, activeDatabaseDriver);
    if (!bound || tenant !== `ws-${process.env.ATELIER_WORKSPACE_ID?.trim()}`) {
      throw new Error("Archive source assessment requires a matching tenant binding");
    }
    const snapshot = drizzle(client);
    const templates = new Map<string, boolean>();
    const hasApprovedTemplate = async (version: string) => {
      if (!templates.has(version)) {
        templates.set(version, await readOfficialTemplate(snapshot, version).then(() => true).catch(() => false));
      }
      return templates.get(version) === true;
    };
    const legacy = await inspectSources(client, references, hasApprovedTemplate);
    const issued = await inspectIssuedContractSources(client, hasApprovedTemplate);
    await client.query("COMMIT");
    return { ...legacy, issued };
  } catch {
    await client.query("ROLLBACK").catch(() => undefined);
    throw new Error("Could not verify the archive source inventory for this atelier");
  } finally {
    client.release();
    await pool.end();
  }
}
