import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { renderOfficialContract } from "../src/lib/officialContractPrint.ts";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const browser = await chromium.launch({ executablePath: process.env.UX_CHROMIUM_PATH, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage({ viewport: {width: 390, height: 844} });
  const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRlmAAAAASUVORK5CYII=";
  const privateDir = process.env.OFFICIAL_PRINT_FIXTURE_DIR;
  const images = privateDir ? await Promise.all([
    ["001.jpg", "3c51ccb58ffdbf34259162c42ff9b20f58f82351ba51bb31bc12e66566dc84d9"],
    ["002.jpg", "35979479fa4f22bc69f1098e156eda42f4844a24db2c5c791d2f6e7f1cb8cec7"],
  ].map(async ([name, digest]) => {
    const bytes = await readFile(join(privateDir, name));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), digest, name + " digest");
    return bytes.toString("base64");
  })) : [image, image];
  if (privateDir) assert.ok(process.env.OFFICIAL_PRINT_PDF_PATH, "Specify a private output file for the original-template PDF.");
  await page.setContent(renderOfficialContract({
    customerName: "مشتری آزمایشی", contractDate: "۱۴۰۵/۰۹/۱۲",
    printWarnings: "برنامه پرداخت این قرارداد با شرایط پیش‌چاپ‌شده قالب رسمی متفاوت است.",
  }, "0017", images, "test-contract"));
  await page.locator("body").waitFor();
  assert.equal(await page.locator(".paper").count(), 2);
  assert.equal(await page.locator('[data-field="serial"]').textContent(), "۰۰۱۷");
  assert.equal(await page.locator('[data-field="customerAddress"]').textContent(), "");
  assert.equal(await page.locator('[data-field="firstNumber"]').textContent(), "");
  assert.match(await page.getByRole("status").textContent(), /پیش‌چاپ‌شده/);
  assert.equal(await page.locator('[data-field="serial"]').getAttribute("contenteditable"), null);
  assert.equal(await page.locator('[data-field="customerName"]').getAttribute("contenteditable"), null);
  assert.equal(await page.locator('[data-field="firstNumber"]').getAttribute("contenteditable"), null);
  assert.equal(await page.getByRole("link", {name: "مشاهدهٔ برنامهٔ واقعی پرداخت"}).getAttribute("href"), "/finance?contract=test-contract");
  if (privateDir) {
    await page.locator(".paper img").evaluateAll(async images => Promise.all(images.map(image => image.decode())));
    console.log("Both fardis-v1 JPEG SHA-256 digests verified.");
  }
  const pdf = await page.pdf({ path: process.env.OFFICIAL_PRINT_PDF_PATH || "/tmp/atelier-official-A3-sample.pdf", preferCSSPageSize: true, printBackground: true });
  const bytes = pdf.toString("latin1");
  assert.match(bytes, /^%PDF-/);
  assert.equal([...bytes.matchAll(/\/Type\s*\/Page\b/g)].length, 2);
  const boxes = [...bytes.matchAll(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/g)];
  assert.equal(boxes.length, 2);
  for (const [, width, height] of boxes) {
    assert.ok(Math.abs(Number(width) - 297 * 72 / 25.4) < 1, `A3 width: ${width}`);
    assert.ok(Math.abs(Number(height) - 420 * 72 / 25.4) < 1, `A3 height: ${height}`);
  }
  console.log("Official preview produced two A3 portrait PDF pages with blank optional slots.");
} finally {
  await browser.close();
}
