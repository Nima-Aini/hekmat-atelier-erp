import { platformRoot } from "./platform-root.mjs";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  powerMonitor,
  protocol,
  safeStorage,
  session,
} from "electron";
import { join, basename, extname } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { createPublicKey, randomUUID } from "node:crypto";
import { InvalidPackage } from "../src/lib/offlinePackage.ts";
import { renderActiveOfficialDocument } from "../src/lib/offlineOfficialDocument.ts";
import { Vault } from "./vault.mjs";
const legacy = Number(process.versions.electron.split(".")[0]) === 22;
const home = "hekmat://viewer/index.html";
const root = app.getAppPath();
app.setName("HEKMAT Atelier Desktop");
app.setAppUserModelId("ir.hekmat.atelier.offline");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-component-update");
app.commandLine.appendSwitch("disable-sync");
app.commandLine.appendSwitch("disable-breakpad");
app.commandLine.appendSwitch("disable-http-cache");
app.commandLine.appendSwitch("disable-domain-reliability");
app.commandLine.appendSwitch(
  "disable-features",
  "Translate,MediaRouter,OptimizationHints,AutofillServerCommunication",
);
app.enableSandbox();
protocol.registerSchemesAsPrivileged([
  {
    scheme: "hekmat",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);
const minutes = [2, 5, 10, 15, 30];
const colors = ["#b91c1c", "#245eab", "#16715e", "#81489e"];
let vault,
  win,
  selected,
  busy = false,
  last = Date.now(),
  prefs = { theme: "dark", accent: colors[0], minutes: 10 };
let epoch = 0;
let officialPreview;
function valid(p) {
  return (
    p &&
    minutes.includes(p.minutes) &&
    colors.includes(p.accent) &&
    ["dark", "light"].includes(p.theme)
  );
}
function lock() {
  epoch++;
  selected = null;
  closeOfficialPreview();
  vault.lock();
  if (win && !win.isDestroyed()) win.webContents.reloadIgnoringCache();
}
function closeOfficialPreview() {
  const active = officialPreview;
  officialPreview = undefined;
  if (active && !active.window.isDestroyed()) active.window.destroy();
}
function trusted(event) {
  return (
    win &&
    !win.isDestroyed() &&
    event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame &&
    event.senderFrame.url === home
  );
}
function view() {
  if (!vault.active) return null;
  const { pdfs, officialDocuments, ...s } = vault.active;
  return {
    ...s,
    archives: vault.archives,
    pdfs: pdfs.map(({ kind, id }) => ({ kind, id })),
    officialRevisions: officialDocuments?.documents.map(({ contractId, revision, serial }) => ({ contractId, revision, serial })) ?? [],
  };
}
async function loadJSON(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}
async function start() {
  const common = HEKMAT_PROFILE === "platform";
  const synthetic = common && process.argv.includes("--synthetic");
  const platform = common && !synthetic;
  const folder = join(
    process.platform === "win32"
      ? join(app.getPath("appData"), app.getName())
      : app.getPath("userData"),
    synthetic ? "trial-03" : HEKMAT_PROFILE,
  );
  const prefsPath = join(folder, "preferences.json"),
    attempts = join(folder, "attempts.json");
  const trial = createPublicKey(await readFile(join(root, "trust.pem")));
  const publicKey = platform ? platformRoot() : trial;
  if (process.platform === "win32" && !safeStorage.isEncryptionAvailable())
    throw Error();
  const protection = legacy
    ? {
        encryptStringAsync: async (value) => safeStorage.encryptString(value),
        decryptStringAsync: async (bytes) => ({
          result: safeStorage.decryptString(bytes),
        }),
      }
    : safeStorage;
  vault = new Vault(
    folder,
    protection,
    publicKey,
    platform ? "platform" : !synthetic && HEKMAT_PROFILE !== "offline",
  );
  await vault.init();
  const stored = await loadJSON(prefsPath, null);
  if (valid(stored)) prefs = stored;
  const ses = session.fromPartition("hekmat-isolated", { cache: false });
  const assets = new Set(
    JSON.parse(await readFile(join(root, "assets.json"), "utf8")),
  );
  const mime = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".css": "text/css",
    ".woff2": "font/woff2",
    ".jpg": "image/jpeg",
    ".png": "image/png",
    ".wasm": "application/wasm",
  };
  const serve = async (request) => {
    if (request.method === "GET" && officialPreview?.url === request.url) {
      return {
        statusCode: 200,
        data: officialPreview.html,
        mimeType: mime[".html"],
        headers: {
          "Content-Type": mime[".html"], "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
        },
      };
    }
    const url = new URL(request.url),
      file = url.pathname.slice(1);
    if (
      url.host !== "viewer" ||
      url.search ||
      !assets.has(file) ||
      request.method !== "GET"
    )
      return { statusCode: 404, data: Buffer.alloc(0) };
    return {
      statusCode: 200,
      data: await readFile(join(root, "ui", file)),
      mimeType: mime[extname(file)] || "application/octet-stream",
      headers: {
        "Content-Type": mime[extname(file)] || "application/octet-stream",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy":
          "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' blob: data:; connect-src 'self'; worker-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      },
    };
  };
  if (legacy)
    ses.protocol.registerBufferProtocol("hekmat", (req, callback) => {
      serve(req).then(callback, () => callback({ error: -6 }));
    });
  else
    ses.protocol.handle("hekmat", async (req) => {
      const r = await serve(req);
      return new Response(r.data, { headers: r.headers, status: r.statusCode });
    });
  ses.webRequest.onBeforeRequest((d, cb) =>
    cb({
      cancel:
        !d.url.startsWith("hekmat://viewer/") &&
        !d.url.startsWith("blob:hekmat://viewer/") &&
        !d.url.startsWith("data:") &&
        d.url !== officialPreview?.url,
    }),
  );
  ses.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on("will-download", (e) => e.preventDefault());
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    title: "حکمت آتلیه — نسخه آفلاین",
    width: 1380,
    height: 880,
    minWidth: 620,
    minHeight: 435,
    backgroundColor: "#080809",
    show: false,
    webPreferences: {
      session: ses,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      devTools: false,
      spellcheck: false,
      disableDialogs: true,
      preload: join(root, "preload.cjs"),
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  for (const name of [
    "will-navigate",
    "will-redirect",
    "will-attach-webview",
    "will-frame-navigate",
  ])
    win.webContents.on(name, (e) => e.preventDefault());
  win.webContents.on("before-input-event", (_e, input) => {
    if (input.type === "keyDown") last = Date.now();
  });
  win.webContents.on("render-process-gone", lock);
  win.on("closed", closeOfficialPreview);
  win.once("ready-to-show", () => win.show());
  powerMonitor.on("lock-screen", lock);
  powerMonitor.on("suspend", lock);
  setInterval(() => {
    if (vault.active && Date.now() - last >= prefs.minutes * 60000) lock();
  }, 1500).unref();
  ipcMain.on("activity", (e) => {
    if (trusted(e) && win.isFocused()) last = Date.now();
  });
  ipcMain.on("lock", (e) => {
    if (trusted(e)) lock();
  });
  const methods = {
    state: async () => ({
      prefs,
      exists: await vault.exists(),
      snapshot: view(),
    }),
    choose: async () => {
      const age = epoch;
      selected = null;
      const result = await dialog.showOpenDialog(win, {
        title: "انتخاب بستهٔ حکمت",
        properties: ["openFile", "dontAddToRecent"],
        filters: [{ name: "HEKMAT", extensions: ["hekmat"] }],
      });
      if (result.canceled || age !== epoch) return null;
      const file = result.filePaths[0];
      if (extname(file).toLowerCase() !== ".hekmat" || file.startsWith("\\\\"))
        throw new InvalidPackage("یک بستهٔ محلی معتبر انتخاب کنید.");
      selected = file;
      return basename(selected);
    },
    select: async (id) => {
      closeOfficialPreview();
      await vault.select(id);
      return view();
    },
    import: async (password, local, keep, label) => {
      if (
        !selected ||
        typeof password !== "string" ||
        typeof local !== "string"
      )
        throw new InvalidPackage("بسته و رمز آن را وارد کنید.");
      if (!vault.active && password === local)
        throw new InvalidPackage("برای این دستگاه رمز دیگری انتخاب کنید.");
      closeOfficialPreview();
      await vault.importFile(selected, password, local, keep, label);
      selected = null;
      last = Date.now();
      return view();
    },
    unlock: async (password) => {
      if (vault.active || typeof password !== "string") throw Error();
      const attempt = await loadJSON(attempts, { until: 0, n: 0 });
      if (Date.now() < attempt.until)
        throw new InvalidPackage("چند ثانیه صبر کنید و دوباره تلاش کنید.");
      await writeFile(
        attempts,
        JSON.stringify({
          n: attempt.n + 1,
          until:
            Date.now() + Math.min(60000, 1000 * 2 ** Math.min(6, attempt.n)),
        }),
      );
      await vault.unlock(password);
      last = Date.now();
      await writeFile(attempts, JSON.stringify({ n: 0, until: 0 }));
      return view();
    },
    prefs: async (p) => {
      if (!vault.active || !valid(p)) throw Error();
      prefs = { theme: p.theme, accent: p.accent, minutes: p.minutes };
      await writeFile(prefsPath, JSON.stringify(prefs));
      return prefs;
    },
    erase: async () => {
      if (!vault.active) throw Error();
      const result = await dialog.showMessageBox(win, {
        type: "warning",
        message: "اطلاعات آفلاین این حساب از رایانه پاک شود؟",
        detail:
          "همهٔ بایگانی‌های این حساب پاک می‌شوند. برای بازیابی، فایل بسته و رمز آن لازم است.",
        buttons: ["انصراف", "پاک کردن اطلاعات محلی"],
        defaultId: 0,
        cancelId: 0,
      });
      if (result.response === 1) {
        await vault.erase();
        lock();
      }
    },
    openOfficial: async (contractId, revision) => {
      const html = Buffer.from(renderActiveOfficialDocument(vault.active, contractId, revision));
      closeOfficialPreview();
      const url = `hekmat://print/${randomUUID()}/document.html`;
      const window = new BrowserWindow({
        title: "چاپ نسخهٔ رسمی قرارداد",
        parent: win, modal: true, show: false, width: 900, height: 900,
        webPreferences: {
          session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false,
          webSecurity: true, webviewTag: false, devTools: false,
        },
      });
      officialPreview = { url, html, window };
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      for (const event of ["will-navigate", "will-redirect", "will-attach-webview", "will-frame-navigate"]) {
        window.webContents.on(event, e => e.preventDefault());
      }
      window.on("closed", () => { if (officialPreview?.window === window) officialPreview = undefined; });
      try {
        await window.loadURL(url);
        if (officialPreview?.window !== window || window.isDestroyed()) return false;
        last = Date.now();
        window.show();
        return true;
      } catch (error) {
        if (officialPreview?.window === window) closeOfficialPreview();
        throw error;
      }
    },
    pdf: async (kind, id) => {
      const doc = vault.active?.pdfs.find(
        (d) => d.id === id && d.kind === kind,
      );
      if (!doc) throw Error();
      return Buffer.from(doc.bytes, "base64");
    },
    savePdf: async (kind, id) => {
      const doc = vault.active?.pdfs.find(
        (d) => d.id === id && d.kind === kind,
      );
      if (!doc) throw Error();
      const age = epoch;
      const consent = await dialog.showMessageBox(win, {
        type: "warning",
        message:
          "فایل اصلی خارج از فضای رمزگذاری‌شدهٔ برنامه ذخیره می‌شود. از فایل و نسخه‌های کپی آن محافظت کنید.",
        buttons: ["انصراف", "ذخیره فایل PDF اصلی"],
        defaultId: 0,
        cancelId: 0,
      });
      if (consent.response !== 1 || age !== epoch) return false;
      const { filePath, canceled } = await dialog.showSaveDialog(win, {
        defaultPath: "Hekmat-" + id + ".pdf",
        filters: [{ name: "PDF", extensions: ["pdf"] }],
        properties: ["dontAddToRecent"],
      });
      if (canceled || age !== epoch || !filePath) return false;
      if (
        extname(filePath).toLowerCase() !== ".pdf" ||
        filePath.startsWith("\\\\") ||
        filePath.slice(2).includes(":")
      )
        throw Error();
      await writeFile(filePath, Buffer.from(doc.bytes, "base64"), {
        flag: "wx",
        mode: 0o600,
      });
      return true;
    },
    print: async (kind, id, width, height) => {
      if (
        !vault.active?.pdfs.some((d) => d.id === id && d.kind === kind) ||
        ![width, height].every((x) => Number.isFinite(x) && x >= 40 && x <= 600)
      )
        throw Error();
      const pageSize =
        kind === "official"
          ? "A3"
          : {
              width: Math.round(Math.min(width, height) * 1000),
              height: Math.round(Math.max(width, height) * 1000),
            };
      return new Promise((resolve) =>
        win.webContents.print(
          {
            silent: false,
            printBackground: true,
            margins: { marginType: "none" },
            scaleFactor: 100,
            pageSize,
            landscape: width > height,
          },
          (success) => resolve(success),
        ),
      );
    },
  };
  for (const [name, fn] of Object.entries(methods)) {
    ipcMain.handle("hekmat:" + name, async (e, ...args) => {
      if (
        !trusted(e) ||
        (busy && name !== "state") ||
        args.length !== fn.length
      )
        return { error: "لطفاً کمی صبر کنید." };
      if (name !== "state") busy = true;
      try {
        return { value: await fn(...args) };
      } catch (err) {
        return {
          error:
            err instanceof InvalidPackage
              ? err.message
              : "عملیات کامل نشد. فایل، حساب ویندوز و فضای آزاد را بررسی کنید.",
        };
      } finally {
        if (name !== "state") busy = false;
      }
    });
  }
  await win.loadURL(home);
}
if (process.platform === "win32" && !app.requestSingleInstanceLock())
  app.quit();
else {
  app.on("second-instance", () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app
    .whenReady()
    .then(start)
    .catch(() => {
      dialog.showErrorBox(
        "حکمت آتلیه",
        "راه‌اندازی برنامه کامل نشد. مسیر نصب و دسترسی حساب را بررسی کنید.",
      );
      app.quit();
    });
  app.on("window-all-closed", () => {
    vault?.lock();
    app.quit();
  });
}
