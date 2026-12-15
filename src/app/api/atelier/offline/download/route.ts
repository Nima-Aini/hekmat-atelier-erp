import { exportOptions } from "@/services/offlineExport";
import { open, realpath } from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import { Readable } from "node:stream";
import { createHash } from "node:crypto";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const headers = {
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  };
  try {
    const edition = new URL(request.url).searchParams.get("edition") || "";
    const i = ["Windows10-11-x64", "Windows7-x64", "Windows7-x86"].indexOf(
      edition,
    );
    const dir = process.env.HEKMAT_INSTALLER_DIR || "";
    if (
      i < 0 ||
      !isAbsolute(dir) ||
      !(await exportOptions()).downloads.some(
        (d) => d.edition === edition && d.url.startsWith("/api/"),
      )
    )
      throw Error();
    const name = "Hekmat-Atelier-Setup-" + edition + ".exe",
      path = join(dir, name);
    if ((await realpath(path)) !== path) throw Error();
    const file = await open(path, "r");
    try {
      const meta = await file.stat();
      if (!meta.isFile() || meta.size > 256 * 1024 * 1024 || meta.mode & 0o022)
        throw Error();
      const hash = createHash("sha256");
      for await (const part of file.createReadStream({ autoClose: false }))
        hash.update(part);
      if (hash.digest("hex") !== process.env["HEKMAT_SHA_" + i]) throw Error();
      return new Response(
        Readable.toWeb(file.createReadStream({ start: 0 })) as ReadableStream,
        {
          headers: {
            ...headers,
            "Content-Type": "application/octet-stream",
            "Content-Length": String(meta.size),
            "Content-Disposition": 'attachment; filename="' + name + '"',
          },
        },
      );
    } catch (e) {
      await file.close();
      throw e;
    }
  } catch {
    return new Response(null, { status: 404, headers });
  }
}
