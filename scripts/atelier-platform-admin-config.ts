import { randomBytes } from "node:crypto";
import { open } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { hashWorkspacePassword } from "../src/lib/platformAccounts";
import { assertPrivateDirectory } from "../src/lib/atelierProvisioning";

async function createCredentials() {
  const [username, file, ...extra] = process.argv.slice(2);
  if (!username || !/^[a-zA-Z0-9._-]{3,80}$/.test(username) || !file || !isAbsolute(file) || extra.length || process.stdin.isTTY) {
    throw new Error("Supply an administrator username and absolute private output path. Read the password through a non-echoing local prompt piped to stdin.");
  }
  const output = resolve(file);
  const checkout = resolve(process.cwd());
  const parent = dirname(output);
  if (parent === checkout || parent.startsWith(checkout + (process.platform === "win32" ? "\\" : "/"))) {
    throw new Error("Keep platform credentials outside the checkout.");
  }
  await assertPrivateDirectory(parent);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > 1025) throw new Error("The password is too long.");
    chunks.push(bytes);
  }
  const password = Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
  if (password.length < 16 || /[\r\n\x00]/.test(password)) throw new Error("Use a single-line password of at least 16 characters.");
  const content = [
    "PLATFORM_ADMIN_USERNAME=" + username,
    "PLATFORM_ADMIN_PASSWORD_HASH=" + hashWorkspacePassword(password),
    "PLATFORM_SESSION_SECRET=" + randomBytes(32).toString("hex"),
    "",
  ].join("\n");
  const handle = await open(output, "wx", 0o600);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally { await handle.close(); }
  console.info("Platform administrator configuration created without enabling the panel.");
}

createCredentials().catch(error => {
  console.error(error instanceof Error && !("code" in error) ? error.message : "Could not safely create the platform administrator configuration.");
  process.exitCode = 1;
});
