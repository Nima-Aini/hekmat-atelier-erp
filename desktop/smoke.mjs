import { _electron as electron } from "playwright-core";
import { resolve, join } from "node:path";
import { mkdtemp, writeFile, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { demoPassword } from "./demo.mjs";
const build = resolve(process.argv[2]);
const artifacts = join(build, "checks");
await mkdir(artifacts, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), "atelier-test-"));
const local = "Only-Local-Test-1405";
let instance, page;
const external = new Set();
async function start() {
  const t = performance.now();
  instance = await electron.launch({
    executablePath: process.env.ELECTRON_TEST_BINARY,
    args: [
      "--user-data-dir=" + profile,
      "--disable-gpu",
      join(build, "app"),
      "--synthetic",
    ],
    timeout: 18000,
  });
  if (process.platform === "linux" && process.env.TEST_STORAGE === "mock") {
    await instance.evaluate(() => {
      const storage = process.mainModule.require("electron").safeStorage;
      storage.encryptString = (v) => Buffer.from(v);
      storage.decryptString = (b) => b.toString();
    });
    console.log("Linux test double for platform storage");
  }
  page = await instance.firstWindow({ timeout: 15000 });
  page.setDefaultTimeout(18000);
  page.on("pageerror", (err) => console.error(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") console.error(msg.text().slice(0, 200));
  });
  page.on("request", (r) => {
    if (/^https?:|^wss?:/.test(r.url())) external.add(r.url());
  });
  await page.locator("form").waitFor();
  console.log("form ms", Math.round(performance.now() - t));
}
const button = (name) => page.getByRole("button", { name, exact: true });
const shot = (name) =>
  page.screenshot({ path: join(artifacts, name + ".png") });
async function choose(name, first = false) {
  await instance.evaluate(
    ({ dialog }, file) => {
      dialog ??= process.mainModule.require("electron").dialog;
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [file],
      });
    },
    join(build, "demo", name + ".hekmat"),
  );
  await page.locator(".pick").click();
  await page.getByText(name + ".hekmat", { exact: true }).waitFor();
  await page.locator('[name="package"]').fill(demoPassword);
  if (first) {
    await page.locator('[name="local"]').fill(local);
    await page.locator('[name="again"]').fill(local);
  }
  await page.locator('[type="submit"]').click();
}
try {
  await start();
  await shot("welcome");
  const t = performance.now();
  await choose("admin", true);
  await page.locator("aside").waitFor();
  console.log("import including input ms", Math.round(performance.now() - t));
  await stopViewer();
  await start();
  await page.locator('[name="local"]').fill(local);
  await page.locator('[type="submit"]').click();
  await page.locator("aside").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await shot("dashboard");
  console.log(
    "resident KiB",
    await instance.evaluate(({ app }) =>
      (app ?? process.mainModule.require("electron").app)
        .getAppMetrics()
        .reduce((sum, m) => sum + m.memory.workingSetSize, 0),
    ),
  );
  if (process.env.CHECK_LAYOUT) {
    for (const [width, height] of [
      [1024, 768],
      [1280, 720],
      [1366, 768],
      [1920, 1080],
    ]) {
      for (const factor of [1, 1.25, 1.5]) {
        await page.setViewportSize({
          width: Math.floor(width / factor),
          height: Math.floor(height / factor),
        });
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        );
        console.log(width, factor, overflow);
        assert(overflow <= 0);
        if (factor === 1.5) await shot("dashboard-" + width);
      }
    }
    await page.setViewportSize({ width: 1366, height: 768 });
  }
  await button("مشتریان").click();
  const query = performance.now();
  await page.getByRole("searchbox").fill("نوری");
  await page.locator("tbody tr").first().waitFor();
  assert.equal(await page.locator("tbody tr").count(), 1);
  console.log("search ms", Math.round(performance.now() - query));
  await shot("customers");
  await page.getByText("مینا نوری", { exact: true }).click();
  await shot("customer");
  await button("بازگشت").click();
  await button("قراردادها").click();
  await page.getByRole("button", { name: /^تأییدشده ·/ }).click();
  assert.equal(await page.locator("tbody tr").count(), 4);
  await shot("contracts");
  await page.getByText("۱۱۰۱", { exact: true }).click();
  await shot("details");
  await button("مشاهده و چاپ سند").click();
  await page.getByText("۱ از ۲", { exact: true }).waitFor();
  console.log(
    "PDF working set KiB",
    await instance.evaluate(({ app }) =>
      (app ?? process.mainModule.require("electron").app)
        .getAppMetrics()
        .reduce((s, v) => s + v.memory.workingSetSize, 0),
    ),
  );
  await shot("pdf-first");
  await button("بعدی").click();
  await button("بزرگ‌تر").click();
  await shot("pdf");
  const saved = join(profile, "original.pdf");
  await instance.evaluate(({ dialog }, path) => {
    dialog ??= process.mainModule.require("electron").dialog;
    dialog.showMessageBox = async () => ({ response: 1 });
    dialog.showSaveDialog = async () => ({ filePath: path, canceled: false });
  }, saved);
  await button("ذخیره فایل PDF اصلی").click();
  await page.getByText("فایل اصلی ذخیره شد.").waitFor();
  if (process.env.EXPECT_PDF)
    assert.deepEqual(
      await readFile(saved),
      await readFile(process.env.EXPECT_PDF),
    );
  await page.emulateMedia({ media: "print" });
  assert.equal(await page.locator(".paper canvas:visible").count(), 2);
  const printed = await instance.evaluate(async ({ BrowserWindow }) =>
    (
      await (
        BrowserWindow ?? process.mainModule.require("electron").BrowserWindow
      )
        .getAllWindows()[0]
        .webContents.printToPDF({
          pageSize: "A3",
          margins: { top: 0, bottom: 0, right: 0, left: 0 },
          printBackground: true,
        })
    ).toString("base64"),
  );
  await writeFile(
    join(artifacts, "print-check.pdf"),
    Buffer.from(printed, "base64"),
  );
  await page.emulateMedia({ media: "screen" });
  await page.locator(".tools button").first().click();
  await button("مالی و گزارش‌ها").click();
  await shot("finance");
  await button("تقویم").click();
  await button("ماه بعد").click();
  await button("ماه قبل").click();
  await shot("calendar");
  await button("تنظیمات دستگاه").click();
  await button("فعال‌سازی تم روشن").click();
  await page.locator('html[data-theme="light"]').waitFor();
  await button("داشبورد").click();
  await shot("light");
  await button("دریافت بستهٔ جدید").click();
  if (process.env.EXPECT_PDF) {
    await page.locator('[name="keep"]').check();
    await choose("refresh");
    await page.locator(".metrics").waitFor();
    const selector = page
      .locator("label:has(select)")
      .filter({ hasText: "بایگانی فعال" })
      .locator("select");
    assert.equal(await selector.locator("option").count(), 2);
    await selector.selectOption({ index: 1 });
    await shot("archive");
    await selector.selectOption({ index: 0 });
    await button("مشتریان").click();
    await page.getByRole("searchbox").fill("تهران");
    await page.getByText("مینا نوری", { exact: true }).waitFor();
    await button("دریافت بستهٔ جدید").click();
  } else {
    await choose("structured");
    await page.locator(".metrics").waitFor();
    await button("قراردادها").click();
    await page.getByText("۱۱۰۱", { exact: true }).click();
    const opening = instance.waitForEvent("window");
    await page.getByRole("button", { name: /^مشاهده و چاپ نسخهٔ تاریخی/ }).click();
    const preview = await opening;
    preview.on("request", r => { if (/^https?:|^wss?:/.test(r.url())) external.add(r.url()); });
    await preview.getByText("مشتری نسخهٔ تاریخی ساختگی", { exact: true }).waitFor();
    assert.match(preview.url(), /^hekmat:\/\/print\//);
    assert.equal(await preview.locator(".paper").count(), 2);
    assert.equal(await preview.locator("[contenteditable], a[href]").count(), 0);
    assert.equal(await preview.evaluate(() => typeof window.viewer), "undefined");
    const officialPdf = await instance.evaluate(async ({ BrowserWindow }, url) => {
      const windows = (BrowserWindow ?? process.mainModule.require("electron").BrowserWindow).getAllWindows();
      const preview = windows.find(window => window.webContents.getURL() === url);
      if (!preview) throw new Error("Missing structured preview window");
      try {
        return (await preview.webContents.printToPDF({ pageSize: "A3", preferCSSPageSize: true, printBackground: true })).toString("base64");
      } finally { preview.close(); }
    }, preview.url());
    assert.equal([...Buffer.from(officialPdf, "base64").toString("latin1").matchAll(/\/Type\s*\/Page\b/g)].length, 2);
    await button("دریافت بستهٔ جدید").click();
  }
  await choose("secretary");
  await page.getByRole("alert").waitFor();
  assert.match(await page.getByRole("alert").textContent(), /دیگری/);
  await button("بازگشت").click();
  await button("دریافت بستهٔ جدید").click();
  await choose("other-atelier");
  await page.getByRole("alert").waitFor();
  assert.match(await page.getByRole("alert").textContent(), /دیگری/);
  await button("بازگشت").click();
  await button("مالی و گزارش‌ها").waitFor();
  await button("دریافت بستهٔ جدید").click();
  await choose("reduced-access");
  await page.locator(".metrics").waitFor();
  assert.equal(await button("مالی و گزارش‌ها").count(), 0);
  await button("قفل برنامه").click();
  await page.locator('input[name="local"]').waitFor();
  assert.equal(await page.locator("aside").count(), 0);
  assert.equal(external.size, 0);
  console.log(
    "UI checks passed, observed external page requests",
    external.size,
  );
} catch (error) {
  console.error(error);
  if (page) {
    console.error((await page.locator("body").innerText()).slice(0, 550));
    await shot("failure");
  }
  process.exitCode = 1;
} finally {
  if (instance) await stopViewer();
}
async function stopViewer() {
  if (!process.env.LEGACY_TEST) return instance.close();
  const proc = instance.process();
  const exit = new Promise((resolve) => proc.once("exit", resolve));
  await instance.evaluate(() => {
    const app = process.mainModule.require("electron").app;
    setTimeout(() => app.quit(), 100);
  });
  await exit;
}
