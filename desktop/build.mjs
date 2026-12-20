import { build } from "esbuild";
import { createPackage } from "@electron/asar";
import { flipFuses, FuseVersion, FuseV1Options as F } from "@electron/fuses";
import { NtExecutable, NtExecutableResource, Resource, Data } from "resedit";
import { createPublicKey, createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { resolve, join } from "node:path";
import {
  cp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
  access,
} from "node:fs/promises";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { generate } from "./demo.mjs";
const src = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(src, "..");
const out = resolve(process.argv[2] || "build/hekmat");
const legacy = process.argv.includes("--win7"),
  arch = process.argv.includes("--ia32") ? "ia32" : "x64";
if (!legacy && arch === "ia32") throw Error("x86 requires --win7");
const version = legacy ? "22.3.27" : "45.7.0";
const expected = legacy
  ? arch === "x64"
    ? "ad723ed7dad32f9459f7a9de1fd6d718cf713c4809c2431503bea62ce8f786e6"
    : "1119ac7112590cb9c10a8c9b0bb5be65c0e11648a4f1311e6b7a5a00e497c2ce"
  : "911cf1d9f6f0af55971f53a3e316b5c22706eaba6c54095f976446932c3cfd82";
const app = join(out, "app"),
  ui = join(app, "ui"),
  win = join(out, "win");
const demo = join(out, "demo"),
  modules = join(src, "node_modules");
const sha = (b) => createHash("sha256").update(b).digest("hex");
const write = (path, data) => writeFile(join(app, path), data);
const copy = (from, to) => cp(from, join(app, to), { recursive: true });
for (const folder of [app, win])
  if (
    await access(folder).then(
      () => true,
      () => false,
    )
  )
    throw Error(
      "Use a fresh output directory without app or win staging folders.",
    );
await mkdir(ui, { recursive: true });
let trust = process.env.HEKMAT_PUBLIC_KEY;
if (!trust) {
  if (!process.argv.includes("--demo"))
    throw Error("Supply HEKMAT_PUBLIC_KEY or --demo");
  trust = join(demo, "trust.pem");
  if (
    !(await access(trust).then(
      () => true,
      () => false,
    ))
  )
    await generate(demo);
}
const pem = await readFile(trust, "utf8");
const pin = sha(createPublicKey(pem).export({ format: "der", type: "spki" }));
const common = process.argv.includes("--common");
const demoBuild = process.argv.includes("--demo") || common;
if (
  !demoBuild &&
  (pin !== process.env.HEKMAT_OFFLINE_FINGERPRINT ||
    pin === "6dab5520d81e909d33ee17034b3ec56ea29107e6d4d46e39b30c9e6eff5ee604")
)
  throw Error("Operational public key fingerprint mismatch");
const profile = common ? "platform" : demoBuild ? "offline" : "offline-" + pin;
if (
  !pem.startsWith("-----BEGIN PUBLIC KEY-----") ||
  createPublicKey(pem).asymmetricKeyType !== "ed25519"
)
  throw Error("Ed25519 public key required");
await write(
  "trust.pem",
  createPublicKey(pem).export({ format: "pem", type: "spki" }),
);
await write(
  "package.json",
  JSON.stringify({
    name: "hekmat-atelier-offline",
    productName: "HEKMAT Atelier Desktop",
    version: "0.4.0",
    main: "main.cjs",
  }),
);
const bundle = {
  bundle: true,
  minify: true,
  legalComments: "eof",
  absWorkingDir: root,
  tsconfig: "tsconfig.json",
};
await build({
  ...bundle,
  define: { HEKMAT_PROFILE: JSON.stringify(profile) },
  entryPoints: ["desktop/main.mjs"],
  outfile: join(app, "main.cjs"),
  platform: "node",
  target: legacy ? "node16" : "node22",
  external: ["electron"],
});
await build({
  ...bundle,
  entryPoints: { app: "desktop/view.jsx" },
  outdir: ui,
  splitting: true,
  format: "esm",
  jsx: "automatic",
  target: legacy ? "chrome108" : "chrome140",
  inject: legacy ? [join(modules, "core-js/stable/index.js")] : [],
  alias: legacy
    ? { "pdfjs-dist": join(modules, "pdfjs-dist/legacy/build/pdf.mjs") }
    : {},
  define: { "process.env.NODE_ENV": '"production"' },
});
await copy(join(src, "preload.js"), "preload.cjs");
await copy(join(src, "index.html"), "ui/index.html");
await copy(join(root, "public/atelier/headers"), "ui");
const pdf = join(modules, "pdfjs-dist"),
  fonts = join(modules, "@fontsource/vazirmatn");
if (legacy)
  await build({
    entryPoints: [join(pdf, "legacy/build/pdf.worker.mjs")],
    inject: [join(modules, "core-js/stable/index.js")],
    bundle: true,
    external: ["node:*"],
    target: "chrome108",
    format: "esm",
    outfile: join(ui, "pdf.worker.mjs"),
    minify: true,
  });
else await copy(join(pdf, "build/pdf.worker.min.mjs"), "ui/pdf.worker.mjs");
await copy(join(pdf, "standard_fonts"), "ui/fonts");
await copy(join(pdf, "cmaps"), "ui/cmaps");
await copy(join(pdf, "LICENSE"), "PDFJS-LICENSE.txt");
await copy(join(fonts, "LICENSE"), "VAZIRMATN-LICENSE.txt");
let fontCSS = "";
for (const weight of [400, 700, 900]) {
  for (const part of ["arabic", "latin", "latin-ext"]) {
    const file = "vazirmatn-" + part + "-" + weight + "-normal.woff2";
    await copy(join(fonts, "files", file), "ui/" + file);
  }
  fontCSS += (await readFile(join(fonts, weight + ".css"), "utf8")).replace(
    /src: url\(\.\/files\/([^)]*)\).*?;/gs,
    "src:url('./$1') format('woff2');",
  );
}
const globals = join(root, "src/app/globals.css");
const css = await postcss([tailwind({ base: root, optimize: true })]).process(
  await readFile(globals, "utf8"),
  { from: globals },
);
await write(
  "ui/app.css",
  fontCSS + css.css + (await readFile(join(src, "style.css"), "utf8")),
);
const paths = (await readdir(ui, { recursive: true, withFileTypes: true }))
  .filter((e) => e.isFile())
  .map((e) =>
    join(e.parentPath, e.name)
      .slice(ui.length + 1)
      .replaceAll("\\", "/"),
  );
await write("assets.json", JSON.stringify(paths));
for (const file of await readdir(app, {
  recursive: true,
  withFileTypes: true,
})) {
  if (!file.isFile()) continue;
  const content = await readFile(join(file.parentPath, file.name));
  if (
    /\.env|\.hekmat$|\.dump$|\.sql$|\.map$/i.test(file.name) ||
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|postgres(?:ql)?:\/\/\S+:\S+@|sk-proj-[\w-]{30,}/.test(
      content.toString(),
    )
  )
    throw Error("Unexpected content in " + file.name);
}
if (process.argv.includes("--ui-only")) process.exit(0);
const runtime = resolve(process.env.ELECTRON_ZIP || join(out, "electron.zip"));
if (
  !(await access(runtime).then(
    () => true,
    () => false,
  ))
) {
  execFileSync("curl", [
    "-fsSL",
    "--retry",
    "3",
    `https://github.com/electron/electron/releases/download/v${version}/electron-v${version}-win32-${arch}.zip`,
    "-o",
    runtime,
  ]);
}
if (sha(await readFile(runtime)) !== expected)
  throw Error("Unexpected Electron archive");
await mkdir(win, { recursive: true });
if (process.platform === "win32")
  execFileSync("tar", ["-xf", runtime, "-C", win]);
else execFileSync("unzip", ["-qo", runtime, "-d", win]);
await rm(join(win, "resources/default_app.asar"), { force: true });
await createPackage(app, join(win, "resources/app.asar"));
const executable = join(win, "Hekmat.exe");
const binary = NtExecutable.from(await readFile(join(win, "electron.exe")), {
  ignoreCert: true,
});
const resources = NtExecutableResource.from(binary);
const icon = Data.IconFile.from(await readFile(join(src, "atelier.ico")));
for (const group of Resource.IconGroupEntry.fromEntries(resources.entries)) {
  Resource.IconGroupEntry.replaceIconsForResource(
    resources.entries,
    group.id,
    group.lang,
    icon.icons.map((item) => item.data),
  );
}
for (const v of Resource.VersionInfo.fromEntries(resources.entries)) {
  v.setFileVersion(0, 4, 0, 0, 1033);
  v.setProductVersion(0, 4, 0, 0, 1033);
  v.setStringValues(
    { lang: 1033, codepage: 1200 },
    {
      ProductName: "HEKMAT Atelier Desktop",
      FileDescription: "حکمت آتلیه — نسخه آفلاین",
      CompanyName: "HEKMAT Atelier",
      OriginalFilename: "Hekmat.exe",
      InternalName: "Hekmat",
    },
  );
  v.outputToResourceEntries(resources.entries);
}
resources.outputResource(binary);
await writeFile(executable, Buffer.from(binary.generate()));
await rm(join(win, "electron.exe"));
await flipFuses(executable, {
  version: FuseVersion.V1,
  [F.RunAsNode]: false,
  [F.EnableNodeOptionsEnvironmentVariable]: false,
  [F.EnableNodeCliInspectArguments]: false,
  [F.OnlyLoadAppFromAsar]: true,
  ...(legacy ? {} : { [F.GrantFileProtocolExtraPrivileges]: false }),
});
const setup =
  "Hekmat-Atelier-Setup-" +
  (legacy ? "Windows7-" : "Windows10-11-") +
  (arch === "ia32" ? "x86" : "x64") +
  ".exe";
const flag = process.platform === "win32" ? "/" : "-";
execFileSync(
  process.env.MAKENSIS || "makensis",
  [
    flag + "V2",
    flag + "DPROFILE=" + profile,
    ...(common ? [flag + "DCOMMON"] : []),
    flag + "DOUT=" + out,
    flag + "DSETUP=" + setup,
    ...(legacy ? [flag + "DLEGACY"] : []),
    ...(arch === "ia32" ? [flag + "DX86"] : []),
    join(src, "setup.nsi"),
  ],
  { stdio: "inherit" },
);
const files = [setup];
if (!process.env.HEKMAT_PUBLIC_KEY)
  for (const file of await readdir(demo))
    if (file.endsWith(".hekmat")) files.push("demo/" + file);
const hashes = [];
for (const name of files)
  hashes.push(sha(await readFile(join(out, name))) + "  " + name);
await writeFile(join(out, "SHA256SUMS.txt"), hashes.join("\n") + "\n");
console.log(hashes.join("\n"));
