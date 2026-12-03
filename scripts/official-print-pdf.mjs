import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { renderOfficialContract } from "../src/lib/officialContractPrint.ts";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const browser = await chromium.launch({ executablePath: process.env.UX_CHROMIUM_PATH, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage({ viewport: {width: 390, height: 844} });
  const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRlmAAAAASUVORK5CYII=";
  await page.setContent(renderOfficialContract({
    customerName: "مشتری آزمایشی", contractDate: "۱۴۰۵/۰۹/۱۲",
    printWarnings: "برنامه پرداخت این قرارداد با شرایط پیش‌چاپ‌شده قالب رسمی متفاوت است.",
  }, "0017", [image, image]));
  await page.locator("body").waitFor();
  assert.equal(await page.locator(".paper").count(), 2);
  assert.equal(await page.locator('[data-field="serial"]').textContent(), "۰۰۱۷");
  assert.equal(await page.locator('[data-field="customerAddress"]').textContent(), "");
  assert.equal(await page.locator('[data-field="firstNumber"]').textContent(), "");
  assert.match(await page.getByRole("status").textContent(), /پیش‌چاپ‌شده/);
  const pdf = await page.pdf({ path: "/tmp/atelier-official-A3-sample.pdf", preferCSSPageSize: true, printBackground: true });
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
