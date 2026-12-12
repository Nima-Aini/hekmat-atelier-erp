import { _electron as electron } from "playwright-core";
import { resolve, join } from "node:path";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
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
    args: ["--user-data-dir=" + profile, "--disable-gpu", join(build, "app")],
    timeout: 18000,
  });
  page = await instance.firstWindow({ timeout: 15000 });
  page.setDefaultTimeout(8500);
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
  await instance.close();
  await start();
  await page.locator('[name="local"]').fill(local);
  await page.locator('[type="submit"]').click();
  await page.locator("aside").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await shot("dashboard");
  console.log(
    "resident KiB",
    await instance.evaluate(({ app }) =>
      app.getAppMetrics().reduce((sum, m) => sum + m.memory.workingSetSize, 0),
    ),
  );
  await button("مشتریان").click();
  const query = performance.now();
  await page.getByRole("searchbox").fill("نوری");
  await page.locator("tbody tr").first().waitFor();
  assert.equal(await page.locator("tbody tr").count(), 1);
  console.log("search ms", Math.round(performance.now() - query));
  await shot("customers");
  await button("قراردادها").click();
  await page.locator("select").selectOption("signed");
  assert.equal(await page.locator("tbody tr").count(), 4);
  await shot("contracts");
  await page.getByText("۱۱۰۱", { exact: true }).click();
  await shot("details");
  await button("مشاهده و چاپ سند").click();
  await page.getByText("۱ از ۲", { exact: true }).waitFor();
  await button("بعدی").click();
  await button("بزرگ‌تر").click();
  await shot("pdf");
  await page.emulateMedia({ media: "print" });
  assert.equal(await page.locator(".paper canvas:visible").count(), 2);
  const printed = await instance.evaluate(async ({ BrowserWindow }) =>
    (
      await BrowserWindow.getAllWindows()[0].webContents.printToPDF({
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
  await button("ورود بستهٔ جدید").click();
  await choose("other-atelier");
  await page.getByRole("alert").waitFor();
  assert.match(await page.getByRole("alert").textContent(), /دیگری/);
  await button("بازگشت").click();
  await button("مالی و گزارش‌ها").waitFor();
  await button("ورود بستهٔ جدید").click();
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
  if (instance) await instance.close();
}
