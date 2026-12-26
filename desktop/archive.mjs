// Run only inside the tenant's trusted job environment. No website session or signing key is needed.
import { chromium } from "playwright-core";
import { pool, activeDatabaseDriver } from "../src/db/index.ts";
import { requiresWorkspaceBootstrap } from "../src/lib/workspaceBinding.ts";
import { renderOfficialContract } from "../src/lib/officialContractPrint.ts";
import { readOfficialTemplate } from "../src/services/studio/officialTemplate.ts";
import { digest } from "../src/lib/offlinePackage.ts";
import {
  readdir,
  statfs,
  readFile,
  mkdir,
  writeFile,
  realpath,
  rename,
  stat,
  link,
  unlink,
} from "node:fs/promises";
import { join, resolve, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";

export async function publish(browser) {
  const root = process.env.HEKMAT_OFFLINE_PDF_ARCHIVE;
  const since = process.env.HEKMAT_ARCHIVE_FROM;
  if (
    activeDatabaseDriver !== "postgres" ||
    process.env.PLATFORM_CONTROL_ONLY === "true" ||
    !root ||
    !isAbsolute(root) ||
    !since ||
    !Number.isFinite(Date.parse(since))
  )
    throw Error();
  const db = await pool.connect();
  try {
    const bound = await requiresWorkspaceBootstrap(db, activeDatabaseDriver);
    const stamp = (
      await db.query(
        "SELECT current_database() AS name,current_user AS role,pg_try_advisory_lock(8138591) locked",
      )
    ).rows[0];
    if (
      !stamp.locked ||
      (!bound &&
        (stamp.name !== process.env.HEKMAT_OFFLINE_LEGACY_DATABASE ||
          stamp.role !== process.env.HEKMAT_OFFLINE_LEGACY_ROLE))
    )
      throw Error();
    const atelier = bound
      ? "ws-" + process.env.ATELIER_WORKSPACE_ID.trim()
      : "legacy";
    const dir = resolve(root, atelier);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if ((await realpath(dir)) !== dir || dir.startsWith(resolve("public")))
      throw Error();
    const path = join(dir, "issued.json");
    let index = [];
    try {
      if ((await realpath(path)) !== path || (await stat(path)).size > 524288)
        throw Error();
      index = JSON.parse(await readFile(path, "utf8"));
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    if (!Array.isArray(index) || index.some((d) => d.atelier !== atelier))
      throw Error();
    const quota = Number(process.env.HEKMAT_ARCHIVE_MIB || 1024) * 1048576;
    if (!Number.isSafeInteger(quota) || quota < 16 * 1048576) throw Error();
    let used = 0;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (!entry.isFile()) throw Error();
      const p = join(dir, entry.name);
      if (/^[a-f0-9-]{36}\.tmp$/.test(entry.name)) {
        await unlink(p);
        continue;
      }
      used += (await stat(p)).size;
    }
    const capacity = async (extra) => {
      const disk = await statfs(dir);
      if (
        used + extra + 1048576 > quota ||
        disk.bavail * disk.bsize < 2147483648 + extra
      )
        throw Error("Archive capacity");
    };
    console.log(JSON.stringify({ used, quota, warning: used >= quota * 0.8 }));
    await capacity(0);
    const templates = (await readOfficialTemplate()).map((b) =>
      b.toString("base64"),
    );
    // Keyset cursor across bounded passes. Do not fetch the whole archive into Node.
    const cursor = join(dir, "scan.json");
    let last = null;
    try {
      if (
        (await realpath(cursor)) !== cursor ||
        (await stat(cursor)).size > 200
      )
        throw Error();
      last = JSON.parse(await readFile(cursor, "utf8"));
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    await db.query("SET statement_timeout='5s'");
    const { rows } = await db.query(
      "SELECT id,official_serial serial,encode(sha256(convert_to(official_snapshot::text,'UTF8')),'hex') revision FROM studio_contracts WHERE status='signed' AND approved_at >= $1 AND official_snapshot IS NOT NULL AND official_serial IS NOT NULL AND ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT 100",
      [new Date(since), last],
    );
    let count = 0,
      next = null;
    for (const { id, serial, revision } of rows) {
      next = id;
      if (
        index.some(
          (d) =>
            d.kind === "official" &&
            d.id === id &&
            d.serial === serial &&
            d.revision === revision,
        )
      )
        continue;
      if (index.length >= 2000) throw Error();
      const {
        rows: [current],
      } = await db.query(
        "SELECT official_snapshot::text content FROM studio_contracts WHERE id=$1 AND status='signed' AND official_serial=$2 AND octet_length(official_snapshot::text)<=1048576",
        [id, serial],
      );
      if (!current) throw Error();
      if (digest(Buffer.from(current.content)) !== revision) continue;
      const snapshot = JSON.parse(current.content);
      if (snapshot.templateVersion !== "fardis-v1") throw Error();
      const page = await browser.newPage({ serviceWorkers: "block" });
      try {
        await page.route("**/*", (route) => route.abort());
        await page.setContent(
          renderOfficialContract(snapshot, serial, templates, id),
          { timeout: 12000 },
        );
        await page.emulateMedia({ media: "print" });
        const ready = await page.evaluate(async () => {
          await document.fonts.ready;
          const imgs = [...document.querySelectorAll(".paper img")];
          await Promise.all(imgs.map((i) => i.decode()));
          return (
            imgs.length === 2 &&
            imgs.every((i) => i.naturalWidth > 1000) &&
            document.querySelectorAll(".paper").length === 2
          );
        });
        if (!ready) throw Error();
        const bytes = await page.pdf({
          preferCSSPageSize: true,
          printBackground: true,
          timeout: 15000,
        });
        if (bytes.length > 8388608 || bytes.length < 150000) throw Error();
        await capacity(bytes.length);
        used += bytes.length;
        const sha256 = digest(bytes),
          file = join(dir, sha256 + ".pdf"),
          temp = join(dir, randomUUID() + ".tmp");
        await writeFile(temp, bytes, { flag: "wx", mode: 0o600 });
        try {
          await link(temp, file);
        } catch (e) {
          if (
            e.code !== "EEXIST" ||
            (await realpath(file)) !== file ||
            digest(await readFile(file)) !== sha256
          )
            throw e;
        } finally {
          await unlink(temp);
        }
        index.push({ kind: "official", id, atelier, serial, revision, sha256 });
        const json = JSON.stringify(index);
        if (Buffer.byteLength(json) > 524288) throw Error();
        await writeFile(temp, json, { flag: "wx", mode: 0o600 });
        await rename(temp, path);
        count++;
        if (count === 5) break;
      } finally {
        await page.close();
      }
    }
    const pending = join(dir, randomUUID() + ".tmp");
    await writeFile(
      pending,
      JSON.stringify(count < 5 && rows.length < 100 ? null : next),
      { flag: "wx", mode: 0o600 },
    );
    await rename(pending, cursor);
    console.log(
      JSON.stringify({
        archived: count,
        used,
        peakKiB: process.resourceUsage().maxRSS,
        cpu: process.cpuUsage(),
      }),
    );
  } finally {
    db.release(true);
  }
}
async function run() {
  if (
    process.env.HEKMAT_ARCHIVE_ENABLED !== "true" ||
    !isAbsolute(process.env.HEKMAT_CHROMIUM || "") ||
    process.env.HEKMAT_OFFLINE_SIGNING_KEY_FILE
  )
    throw Error();
  const browser = await chromium.launch({
    executablePath: process.env.HEKMAT_CHROMIUM,
    chromiumSandbox: true,
    env: { PATH: process.env.PATH, LANG: "C.UTF-8" },
    args: ["--disable-background-networking", "--disable-sync"],
  });
  try {
    await publish(browser);
  } finally {
    await browser.close();
  }
}
if (process.argv[1]?.endsWith("archive.mjs"))
  run()
    .catch(() => {
      console.error(
        "Archive unavailable. Check tenant binding, limits, templates and Chromium sandbox.",
      );
      process.exitCode = 1;
    })
    .finally(() => pool.end());
