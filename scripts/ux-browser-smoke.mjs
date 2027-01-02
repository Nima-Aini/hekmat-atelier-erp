import assert from "node:assert/strict";
import { Pool } from "pg";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
const require = createRequire(import.meta.url);
const { chromium, request: playwrightRequest } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const base = process.env.UX_BASE_URL || "http://127.0.0.1:3310";
if (!['127.0.0.1', 'localhost'].includes(new URL(base).hostname) || process.env.UX_DISPOSABLE_DATABASE !== "true") throw new Error("Browser mutation checks require an explicitly disposable local database.");
if (!process.env.UX_ADMIN_USERNAME || !process.env.UX_ADMIN_PASSWORD) throw new Error("Explicit disposable administrator credentials are required.");
const databaseUrl = new URL(process.env.DATABASE_URL || "postgresql://localhost/");
assert.ok(["localhost", "127.0.0.1"].includes(databaseUrl.hostname) && /^\/atelier_ux(?:_[a-z0-9]+)?$/.test(databaseUrl.pathname), "Browser evidence requires a named disposable loopback database.");
const auditPool = new Pool({ connectionString: databaseUrl.toString(), options: "-c timezone=UTC" });
const browser = await chromium.launch({ executablePath: process.env.UX_CHROMIUM_PATH, headless: true, args: ["--no-sandbox", ...(process.env.UX_SINGLE_PROCESS === "true" ? ["--single-process", "--no-zygote", "--disable-dev-shm-usage", "--disable-gpu", "--disable-software-rasterizer"] : [])] });

const liveGemini = Boolean(process.env.GEMINI_API_KEY);
const geminiCalls = [];
let fixture;
if (!liveGemini) {
 fixture = createServer(async (request, response) => {
  try {
   if (request.method === "GET") {
    const url = new URL(request.url, "http://127.0.0.1:3311");
    assert.equal(url.pathname, "/v1beta/models");
    const next = url.searchParams.has("pageToken");
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({
     models: [{ name: next ? "models/gemini-2-test-flash" : "models/gemini-1-test-flash-lite", supportedGenerationMethods: ["generateContent"] }],
     ...(next ? {} : { nextPageToken: "fixture-next" }),
    }));
    return;
   }
   let body = "";
   for await (const chunk of request) body += chunk;
   const data = JSON.parse(body);
   const schema = data.generationConfig?.responseJsonSchema;
   assert.equal(data.generationConfig?.responseMimeType, "application/json");
   assert.equal(schema?.additionalProperties, false);
   const prompt = JSON.parse(data.contents[0].parts[0].text);
   if (schema.properties.intent && schema.properties.fields) {
    geminiCalls.push("draft_interpretation");
    response.writeHead(200, {"content-type":"application/json"});
    response.end(JSON.stringify({candidates:[{content:{role:"model",parts:[{text:JSON.stringify({intent:"related_read",fields:[]})}]},finishReason:"STOP"}]}));
    return;
   }
   const userText = prompt.history.findLast(message => message.role === "user").content;
   const stage = schema.properties.operation ? "intent" : "details";
   geminiCalls.push(stage);
   const analytical = userText.includes("تحلیلی");
   const nameChange = userText.includes("نام مشتری");
   const malformed = stage === "details" && nameChange && geminiCalls.filter(call => call === "details").length === 1;
   const result = stage === "intent"
    ? { operation: analytical ? "none" : "customer_update", reply: "پاسخ دستیار" }
    : { reply: "پیشنهاد ویرایش مشتری", parameters: {
       targetRef: "09120000666",
       input: malformed ? [{ name: "نام جدید تست" }] : nameChange ? { name: "نام جدید تست" } : { mobile: "09120000667" },
      } };
   response.writeHead(200, { "content-type": "application/json" });
   response.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify(result) }] }, finishReason: "STOP" }] }));
  } catch {
   response.writeHead(400).end();
  }
 });
 await new Promise((resolve, reject) => fixture.once("error", reject).listen(3311, "127.0.0.1", resolve));
}

async function verifySectionRendering(page, theme) {
 const paths = ["contracts", "customers", "reservations", "calendar", "personnel", "equipment", "finance", "ai", "settings"];
 for (const route of paths) {
  await page.goto(`${base}/${route}`);
  await page.locator(".app-main").getByRole("heading").first().waitFor();
  for (const width of [360, 390, 768, 1440]) {
   await page.setViewportSize({ width, height: 900 });
   assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
   assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, `Page overflow in /${route} in ${theme} at ${width}px`);
   if (width === 390 || width === 1440) await page.screenshot({ path: `/tmp/atelier-${route}-${theme}-${width}.png` });
  }
 }
}

async function verifyOverviewTheme(page, theme) {
 await page.goto(base);
 await page.locator(".overview-page").waitFor();
 for (const width of [360, 390, 768, 1440]) {
  await page.setViewportSize({ width, height: 900 });
  const colors = await page.locator(".overview-page").evaluate(el => {
   const channel = value => {
    const normalized = value / 255;
    return normalized <= .04045 ? normalized / 12.92 : ((normalized + .055) / 1.055) ** 2.4;
   };
   const luminance = color => {
    const [red, green, blue] = color.match(/[\d.]+/g).slice(0, 3).map(Number).map(channel);
    return .2126 * red + .7152 * green + .0722 * blue;
   };
   const text = luminance(getComputedStyle(el).color);
   const background = luminance(getComputedStyle(document.body).backgroundColor);
   return {
    contrast: (Math.max(text, background) + .05) / (Math.min(text, background) + .05),
    theme: document.documentElement.dataset.theme,
   };
  });
  assert.equal(colors.theme, theme);
  assert.ok(colors.contrast >= 4.5, `Overview text contrast ${colors.contrast} in ${theme} at ${width}px`);
  await page.screenshot({ path: `/tmp/atelier-overview-${theme}-${width}.png`, fullPage: true });
 }
}

try {
 const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
 const errors = []; page.on("pageerror", error => errors.push(error.message));
 await page.goto(`${base}/contracts`); await page.waitForURL(/employee-login/);
 await page.getByPlaceholder("نام کاربری یا شماره همراه").fill(process.env.UX_ADMIN_USERNAME);
 await page.locator('input[type="password"]').fill(process.env.UX_ADMIN_PASSWORD);
 await page.getByRole("button", { name: "ورود به حساب کاربری" }).click();
 await page.waitForURL(`${base}/contracts`);
 await page.goto(`${base}/appearance`);
 await Promise.all([page.waitForResponse(response => response.url().includes("/api/me/appearance") && response.request().method() === "PUT" && response.ok()), page.getByLabel("حالت نمایش").selectOption("light")]);
 await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
 await Promise.all([page.waitForResponse(response => response.url().includes("/api/me/appearance") && response.request().method() === "PUT" && response.ok()), page.getByRole("button", { name: "رنگ #1d4ed8", exact: true }).click()]);
 await page.reload(); await page.getByLabel("حالت نمایش").waitFor();
 assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
 assert.equal(await page.locator("html").evaluate(el => el.style.getPropertyValue("--accent")), "#1d4ed8");
 await verifyOverviewTheme(page, "light");
 await verifySectionRendering(page, "light");
 await page.goto(`${base}/settings`);
 await page.getByRole("button", {name:"تنظیمات قرارداد",exact:true}).click();
 const customerFieldsSettings = page.locator("summary").filter({hasText:"مدیریت فیلدهای پرونده مشتری"});
 await customerFieldsSettings.click();
 await page.getByRole("button", {name:"ذخیرهٔ فیلدهای مشتری",exact:true}).waitFor();
 await customerFieldsSettings.scrollIntoViewIfNeeded();
 await page.screenshot({path:"/tmp/atelier-contract-customer-settings.png"});
 await page.goto(`${base}/contracts`);
 await page.getByRole("button", {name:"قرارداد جدید",exact:true}).click();
 const newContractDialog = page.locator(".app-modal");
 const projectType = newContractDialog.locator("select").first();
 await projectType.locator('option[value]:not([value=""])').first().waitFor({state:"attached"});
 await projectType.selectOption({index:1});
 await newContractDialog.getByRole("heading", {name:"اطلاعات پرونده مشتری",exact:true}).waitFor();
 await newContractDialog.getByLabel("شماره تماس دوم", {exact:true}).waitFor();
 assert.equal(await newContractDialog.getByLabel("ایمیل", {exact:true}).count(), 0);
 const officialFields = page.locator("summary").filter({hasText:"اطلاعات تکمیلی چاپ رسمی"});
 await officialFields.click();
 await page.screenshot({path:"/tmp/atelier-new-contract-form.png"});
 // Opt into the optional fields exercised by the profile and lookup regression below.
 await page.goto(`${base}/settings`);
 await page.getByRole("button", {name:"تنظیمات قرارداد",exact:true}).click();
 await customerFieldsSettings.click();
 for (const label of ["ایمیل","یادداشت مشتری","یادداشت آتلیه","شهر"]) {
   const row = page.getByRole("button", {name:`انتقال ${label} به بالا`,exact:true}).locator("..");
   await row.getByRole("checkbox",{name:"نمایش در فرم",exact:true}).check();
 }
 const savedLayout = page.waitForResponse(r => r.url().endsWith("/api/atelier/settings") && r.request().method() === "PUT");
 await page.getByRole("button", {name:"ذخیرهٔ فیلدهای مشتری",exact:true}).click();
 assert.equal((await (await savedLayout).json()).success, true);
 const settings = await (await page.request.get(`${base}/api/atelier/settings`)).json();
 assert.equal(settings.success, true, settings.error || "Settings request failed");
 // Use a fresh database before the broader application fixtures add customers.
 {
 const groundedNames = ["مینا احمدی", "سارا محمدی", "نیما کریمی", "پریسا نوری", "امیر شریفی"];
 await page.goto(`${base}/ai`);
 let captureContractDialogue = false;
 const askGrounded = async message => {
  const request = page.waitForResponse(response => response.url().endsWith("/api/ai") && response.request().postDataJSON().action === "chat");
  await page.getByLabel("پرسش از دستیار").fill(message);
  await page.getByRole("button", { name: "ارسال", exact: true }).click();
  const response = await request;
  const body = await response.json();
  assert.ok(response.ok(), JSON.stringify(body));
  if (captureContractDialogue) {
   console.log("AI_CONTRACT_BROWSER_DIALOGUE", JSON.stringify({
    user: message, reply: body.reply, preview: Boolean(body.confirmation),
    summary: body.draft?.summary, comparison: body.confirmation?.comparison,
   }));
  }
  return body;
 };
 const confirmGrounded = async proposal => {
  const request = page.waitForResponse(response => response.url().endsWith("/api/ai") && response.request().postDataJSON().action === "execute_action");
  await page.getByRole("button", { name: "تأیید و اعمال تغییرات", exact: true }).click();
  const response = await request;
  const body = await response.json();
  assert.ok(response.ok(), JSON.stringify(body));
  assert.equal(response.request().postDataJSON().confirmationId, proposal.confirmationId);
  assert.equal(body.outcome.verified, true);
  await page.getByRole("button", { name: "تأیید و اعمال تغییرات", exact: true }).waitFor({ state: "hidden" });
  const audit = await auditPool.query("SELECT action FROM audit_logs WHERE entity_type='ai_operation' AND entity_id=$1", [proposal.confirmationId]);
  assert.deepEqual(audit.rows.map(row => row.action).sort(), ["AI_OPERATION_PREPARED", "AI_OPERATION_STARTED", "AI_OPERATION_SUCCEEDED"]);
  const replay = await page.request.post(`${base}/api/ai`, { data: { action: "execute_action", confirmationId: proposal.confirmationId, confirmed: true } });
  assert.equal((await replay.json()).code, "AI_CONFIRMATION_ALREADY_EXECUTED");
  return body.result;
 };
 for (let i = 0; i < groundedNames.length - 1; i++) {
  const created = await page.request.post(`${base}/api/studio/customers`, { data: { name: groundedNames[i], mobile: `0912555133${i}` } });
  assert.equal(created.status(), 201, await created.text());
 }
 assert.match((await askGrounded("مشتری جدید ثبت کن")).draft.reply, /نام مشتری/);
 assert.match((await askGrounded(groundedNames[4])).draft.reply, /شماره همراه/);
 await page.reload();
 await page.getByText("شماره همراه مشتری چیست؟", { exact: true }).waitFor();
 const newCustomer = (await askGrounded("09125551334")).confirmation;
 assert.ok(newCustomer?.comparison.some(row => row.after === groundedNames[4]));
 assert.equal((await auditPool.query("SELECT count(*)::int AS count FROM studio_customers")).rows[0].count, 4);
 await confirmGrounded(newCustomer);
 await auditPool.query("INSERT INTO studio_leads(name,mobile) VALUES ('سرنخ مصنوعی شمارش','09125551897')");
 const count = await askGrounded("چند مشتری داریم؟");
 assert.match(count.reply, /۵ مشتری/);
 const missing = await askGrounded("مشتری با نام کاملاً‌ناموجود را پیدا کن");
 assert.equal(missing.business.table.total, 0);
 assert.match((await askGrounded("چند مشتری داریم؟")).reply, /۵ مشتری/);
 const list = await askGrounded("اسم مشتری‌ها رو بگو");
 assert.equal(list.business.table.total, 5);
 assert.deepEqual(list.business.table.rows.flat().sort(), [...groundedNames].sort());
 assert.doesNotMatch(JSON.stringify(list.business), /[a-z0-9]{8}(?:-[a-z0-9]{4}){3}-[a-z0-9]{12}/i);
 await page.getByRole("cell", { name: groundedNames[0], exact: true }).waitFor();
 const partial = await askGrounded("مشتری با نام احمدی را پیدا کن");
 assert.deepEqual(partial.business.table.rows, [[groundedNames[0]]]);
 await askGrounded("شماره تماس احمدی رو تغییر بده");
 const mobileEdit = (await askGrounded("۰۹۱۲۵۵۵۱۳۳۵")).confirmation;
 assert.deepEqual(mobileEdit.comparison, [{ field: "شماره همراه", before: "09125551330", after: "09125551335" }]);
 await confirmGrounded(mobileEdit);
 const edited = await auditPool.query("SELECT mobile FROM customers WHERE name=$1", [groundedNames[0]]);
 assert.equal(edited.rows[0].mobile, "09125551335");
 const profile = await askGrounded("پرونده مشتری احمدی");
 assert.match(profile.reply, /مینا احمدی/);
 assert.equal(profile.business.metrics.find(metric => metric.label === "شماره همراه").value, "09125551335");
 const financial = await askGrounded("وضعیت مالی این ماه را تحلیل کن");
 assert.ok(financial.business.period && financial.business.metrics.some(metric => metric.label === "خالص جریان وجه نقد"));
 const emptyDebtors = await askGrounded("مشتریانی که بدهی دارند را نمایش بده.");
 assert.equal(emptyDebtors.business.table.total, 0);
 await askGrounded("رزرو جدید ثبت کن");
 await askGrounded("محمدی");
 await askGrounded("۱۴۱۵/۰۳/۲۱ ساعت ۱۶:۳۰");
 const reservationProposal = (await askGrounded("رزرو آزمایشی دستیار")).confirmation;
 assert.ok(reservationProposal?.comparison.some(row => row.after === groundedNames[1]));
 assert.equal((await auditPool.query("SELECT count(*)::int AS count FROM studio_reservations WHERE title=$1", ["رزرو آزمایشی دستیار"])).rows[0].count, 0);
 const reservationSaved = await confirmGrounded(reservationProposal);
 await askGrounded("رزرو جدید ثبت کن");
 await askGrounded("محمدی");
 await askGrounded("۱۴۱۵/۰۳/۲۱ ساعت ۱۶:۳۰");
 const conflict = await askGrounded("رزرو متداخل آزمایشی");
 assert.match(conflict.reply, /رزرو فعال/);
 await page.getByRole("button", { name: "لغو پیش‌نویس", exact: true }).click();
 await page.getByRole("button", { name: "لغو پیش‌نویس", exact: true }).waitFor({ state: "hidden" });
 assert.equal((await auditPool.query("SELECT count(*)::int AS count FROM studio_reservations WHERE id=$1", [reservationSaved.reservation.id])).rows[0].count, 1);
 const changedSlot = (await askGrounded("زمان رزرو رزرو آزمایشی دستیار را به ۱۴۱۵/۰۳/۲۱ ساعت ۱۸:۳۰ تغییر بده")).confirmation;
 assert.ok(changedSlot?.comparison.some(row => row.field === "تاریخ و ساعت رزرو"));
 const rescheduled = await confirmGrounded(changedSlot);
 assert.notEqual(rescheduled.reservation.reservedAt, reservationSaved.reservation.reservedAt);
 const syntheticPackage = "پکیج آزمایشی دستیار";
 const syntheticService = "خدمت آزمایشی دستیار";
 const syntheticType = "نوع قرارداد آزمایشی دستیار";
 await auditPool.query("INSERT INTO studio_catalog(kind,name,job_type,base_price) VALUES ('package',$1,'portrait',432100),('service',$2,'portrait',37000)", [syntheticPackage, syntheticService]);
 await auditPool.query("INSERT INTO studio_project_types(code,title,field_schema) VALUES ('ai_ux_detail',$1,$2::jsonb)", [syntheticType,
  JSON.stringify([{key:"testVenue", label:"نام سالن", type:"text", required:true}])]);
 await askGrounded("قرارداد جدید ثبت کن");
 await askGrounded("احمدی");
 await askGrounded(syntheticType);
 await askGrounded("۱۴۱۵/۰۳/۲۳ ساعت ۱۷:۰۰");
 const needsVenue = await askGrounded(`${syntheticPackage}، ${syntheticService}`);
 assert.match(needsVenue.reply, /نام سالن/);
 const contractProposal = (await askGrounded("سالن آزمایشی دستیار")).confirmation;
 assert.ok(contractProposal?.comparison.some(row => row.field === "مبلغ کل" && row.after.replace(/[^۰-۹]/g, "") === "۴۶۹۱۰۰"));
 assert.ok(contractProposal?.comparison.some(row => row.field === "نام سالن" && row.after === "سالن آزمایشی دستیار"));
 assert.equal((await auditPool.query("SELECT count(*)::int AS count FROM studio_contracts")).rows[0].count, 0);
 const contractSaved = await confirmGrounded(contractProposal);
 assert.equal(contractSaved.contract.status, "draft");
 assert.equal(Number(contractSaved.contract.totalAmount), 469100);
 assert.equal(contractSaved.contract.items.length, 2);
 assert.equal(contractSaved.contract.typeMetadata.testVenue, "سالن آزمایشی دستیار");
 const approval = (await askGrounded(`پیش‌قرارداد ${contractSaved.contract.contractNumber} را تأیید کن`)).confirmation;
 assert.equal(approval.requiredPhrase, "تأیید عملیات");
 assert.equal((await auditPool.query("SELECT invoice_id FROM studio_contracts WHERE id=$1", [contractSaved.contract.id])).rows[0].invoice_id, null);
 await page.getByLabel(/برای تأیید عبارت/).fill(approval.requiredPhrase);
 const approved = await confirmGrounded(approval);
 assert.equal(approved.contract.status, "signed");
 assert.ok(approved.contract.invoiceId);
 const debtors = await askGrounded("مشتریانی که بدهی دارند را نمایش بده.");
 assert.equal(debtors.business.table.total, 1);
 assert.equal(debtors.business.table.rows[0][0], groundedNames[0]);
 assert.match(debtors.business.table.rows[0][2], /۴۶۹/);
 await page.getByRole("cell", { name: groundedNames[0], exact: true }).last().waitFor();
 await page.screenshot({ path: "/tmp/atelier-grounded-debtors.png" });
 const contractList = await askGrounded("فهرست قراردادها را نمایش بده");
 assert.equal(contractList.business.table.rows[0][0], contractSaved.contract.contractNumber);
 const reservationCount = await askGrounded("چند رزرو داریم؟");
 assert.match(reservationCount.reply, /۱ رکورد/);
 const financeAccount = await page.request.post(`${base}/api/accounts`, {
  data: { name: "صندوق آزمایش گزارش بازه‌ای", code: "AI-PERIOD", type: "cash", balance: 0 },
 });
 assert.ok(financeAccount.ok(), await financeAccount.text());
 const reportAccountId = (await financeAccount.json()).account.id;
 for (const [paidAt, amount] of [["2012-09-10T12:00:00Z", 12000], ["2012-10-10T12:00:00Z", 34000]]) {
  const deposit = await page.request.post(`${base}/api/atelier/finance/receipts`, {
   data: { sourceType: "manual", accountId: reportAccountId, title: "دریافت مصنوعی آزمون بازه", amount, paidAt, paymentMethod: "cash", idempotencyKey: crypto.randomUUID() },
  });
  assert.ok(deposit.ok(), await deposit.text());
 }
 const todayReport = await askGrounded("وضعیت مالی این ماه را تحلیل کن");
 const currentCash = result => Number(Array.from(result.business.metrics.find(metric => metric.label === "وجه دریافت‌شده").value)
  .filter(char => /[۰-۹]/.test(char)).map(char => "۰۱۲۳۴۵۶۷۸۹".indexOf(char)).join(""));
 const now = new Date();
 for (const [paidAt, amount] of [[new Date(now.getTime() - 70 * 86400000).toISOString(), 88000], [now.toISOString(), 77000]]) {
  const deposit = await page.request.post(`${base}/api/atelier/finance/receipts`, {
   data: { sourceType: "manual", accountId: reportAccountId, title: "دریافت مصنوعی آزمون ماه شمسی", amount, paidAt, paymentMethod: "cash", idempotencyKey: crypto.randomUUID() },
  });
  assert.ok(deposit.ok(), await deposit.text());
  if (amount === 88000) {
   await auditPool.query("UPDATE invoices SET due_date=now()-interval '10 days' WHERE id=$1",[approved.contract.invoiceId]);
   // Seeded starting receipts may already be dated this month. Temporarily age
   // just those fixture receipts while checking the zero-current-month scenario.
   const recent=(await auditPool.query("SELECT id,payment_date::text AS original FROM payments WHERE payment_date>=now()-interval '31 days'")).rows;
   try {
    await auditPool.query("UPDATE payments SET payment_date=payment_date-interval '60 days' WHERE id=ANY($1::uuid[])",[recent.map(row=>row.id)]);
    const zeroMonth=await askGrounded("وضعیت مالی این ماه را تحلیل کن");
    assert.equal(currentCash(zeroMonth),0);
    const suggestions=await askGrounded("با توجه به اطلاعات واقعی آتلیه برای افزایش سود چه پیشنهادی داری؟");
    assert.ok(suggestions.business.recommendations.some(row=>row.includes(contractSaved.contract.contractNumber)));
    assert.ok(suggestions.business.metrics.some(row=>row.label==="وصول ثبت‌شده در دوره" && /۸۸/.test(row.value)));
   } finally {
    for (const row of recent) await auditPool.query("UPDATE payments SET payment_date=$2::timestamp WHERE id=$1",[row.id,row.original]);
   }
  }
 }
 const updatedMonth = await askGrounded("وضعیت مالی این ماه را تحلیل کن");
 assert.equal(currentCash(updatedMonth) - currentCash(todayReport), 77000);
 const report = await askGrounded("گزارش مالی از 2012/09/01 تا 2012/09/30");
 const canonicalReport = await page.request.get(`${base}/api/atelier/finance?reportFrom=2012-09-01&reportTo=2012-09-30`);
 assert.ok(canonicalReport.ok(), await canonicalReport.text());
 const canonicalTotals = (await canonicalReport.json()).data.reports.totals;
 assert.equal(canonicalTotals.collected, 12000);
 assert.match(report.business.metrics.find(metric => metric.label === "وجه دریافت‌شده").value, /۱۲[٬,]۰۰۰/);
 for (let i = 0; i < 22; i++) {
  const created = await page.request.post(`${base}/api/studio/customers`, { data: { name: `مشتری آزمون صفحه‌بندی ${i}`, mobile: `091255519${String(i).padStart(2, "0")}` } });
  assert.ok(created.ok(), await created.text());
 }
 const largeList = await askGrounded("فهرست همه مشتری‌ها");
 assert.equal(largeList.business.table.total, 27);
 assert.equal(largeList.business.table.rows.length, 25);
 const continuation = page.waitForResponse(response => response.url().endsWith("/api/ai") && response.request().postDataJSON().action === "business_page");
 await page.getByRole("button", { name: "نمایش بیشتر", exact: true }).click();
 const more = await continuation;
 assert.ok(more.ok(), await more.text());
 const remaining = (await more.json()).business.table;
 assert.equal(remaining.rows.length, 2);
 assert.equal(remaining.total, 27);
 assert.equal(new Set([...largeList.business.table.rows, ...remaining.rows].flat()).size, 27);
 const duplicateFixture = await page.request.post(`${base}/api/studio/customers`, {
  data: { name: groundedNames[1], mobile: "09125551999" },
 });
 assert.ok(duplicateFixture.ok(), await duplicateFixture.text());
 await askGrounded("رزرو جدید ثبت کن");
 const ambiguous = await askGrounded("برای سارا محمدی، ۱۴۱۵/۰۳/۲۲ ساعت ۴ عصر");
 assert.equal(ambiguous.draft.choices.length, 2);
 const choiceResponse = page.waitForResponse(response => response.url().endsWith("/api/ai") && response.request().postDataJSON().action === "draft_choice");
 await page.getByRole("button", { name: /سارا محمدی پایان شماره ۳۳۳۱|سارا محمدی پایان شماره 1331/ }).click();
 const choice = await (await choiceResponse).json();
 assert.ok(choice.draft.summary.some(row=>row.value==="سارا محمدی"));
 const selected=(await askGrounded("رزرو آزمایشی انتخاب مشتری")).confirmation;
 assert.ok(selected?.comparison.some(row => row.after === "09125551331"));
 await page.getByRole("button", { name: "لغو", exact: true }).click();
 await page.getByRole("button", { name: "تأیید و اعمال تغییرات", exact: true }).waitFor({ state: "hidden" });
 assert.equal((await auditPool.query("SELECT count(*)::int AS count FROM studio_reservations WHERE title=$1", ["رزرو آزمایشی انتخاب مشتری"])).rows[0].count, 0);
 await askGrounded("پرسنل جدید ثبت کن");
 await askGrounded("همکار آزمایشی دستیار");
 await askGrounded("09125559876");
 const personnelProposal = (await askGrounded("عکاس")).confirmation;
 assert.ok(personnelProposal?.comparison.some(row => row.after === "عکاس"));
 const staff = await confirmGrounded(personnelProposal);
 assert.equal(staff.personnel.employeeId, null);
 await askGrounded("تجهیز جدید ثبت کن");
 await askGrounded("دوربین آزمایشی دستیار");
 const equipmentProposal = (await askGrounded("دوربین")).confirmation;
 assert.ok(equipmentProposal?.comparison.some(row => row.after === "دوربین"));
 const equipment = await confirmGrounded(equipmentProposal);
 assert.equal(equipment.equipment.title, "دوربین آزمایشی دستیار");
 await askGrounded("تخصیص تجهیز ثبت کن");
 await askGrounded(contractSaved.contract.contractNumber);
 await askGrounded(syntheticService);
 await askGrounded(equipment.equipment.title);
 await askGrounded("۱۴۱۵/۰۳/۲۳ ساعت ۱۷:۰۰");
 const equipmentAssignment = (await askGrounded("۱۴۱۵/۰۳/۲۳ ساعت ۱۸:۰۰")).confirmation;
 assert.ok(equipmentAssignment?.comparison.some(row => row.field === "تجهیز" && row.after === equipment.equipment.title));
 const assignedEquipment = await confirmGrounded(equipmentAssignment);
 assert.equal(assignedEquipment.reservation.equipmentId, equipment.equipment.id);
 await askGrounded("تخصیص پرسنل ثبت کن");
 await askGrounded(contractSaved.contract.contractNumber);
 await askGrounded(syntheticService);
 await askGrounded(staff.personnel.fullName);
 await askGrounded("۱۴۱۵/۰۳/۲۳ ساعت ۱۷:۰۰");
 await askGrounded("۱۴۱۵/۰۳/۲۳ ساعت ۱۸:۰۰");
 const personnelAssignment = (await askGrounded("۲۵۰۰۰")).confirmation;
 assert.ok(personnelAssignment?.comparison.some(row => row.field === "تعهد دستمزد"));
 await page.getByLabel(/برای تأیید عبارت/).fill(personnelAssignment.requiredPhrase);
 const assignedPersonnel = await confirmGrounded(personnelAssignment);
 assert.equal(assignedPersonnel.assignment.personnelId, staff.personnel.id);
 for (const [resource, value, code] of [
  ["personnelRef", staff.personnel.fullName, "PERSONNEL_SCHEDULE_CONFLICT"],
  ["equipmentRefs", equipment.equipment.title, "EQUIPMENT_ALREADY_RESERVED"],
 ]) {
  const conflict = await page.request.post(`${base}/api/ai`, {
   data: { action: "prepare_operation", operation: "reservation_create", parameters: { input: {
    title: "رزرو متداخل با آفیش پروژه", customerRef: groundedNames[0], date: "۱۴۱۵/۰۳/۲۳ ساعت ۱۷:۳۰", duration: "30", [resource]: value,
   } } },
  });
  assert.equal((await conflict.json()).code, code);
 }
 assert.equal((await auditPool.query("SELECT count(*)::int count FROM studio_reservations WHERE title=$1", ["رزرو متداخل با آفیش پروژه"])).rows[0].count, 0);
 const equipmentReport = await askGrounded("گزارش استفاده تجهیزات از ۱۴۱۵/۰۳/۲۳ تا ۱۴۱۵/۰۳/۲۴");
 assert.ok(equipmentReport.business.table.rows.some(row => row[0] === equipment.equipment.title && row[2] === "۶۰"));
 const staffReport = await askGrounded("بار کاری پرسنل از ۱۴۱۵/۰۳/۲۳ تا ۱۴۱۵/۰۳/۲۴");
 assert.ok(staffReport.business.table.rows.some(row => row[0] === staff.personnel.fullName && row[2] === "۶۰"));
 const contractReceipt = await page.request.post(`${base}/api/atelier/finance/receipts`, {
  data: { sourceType: "contract", sourceId: contractSaved.contract.id, accountId: reportAccountId, amount: 5000, paymentMethod: "cash", idempotencyKey: crypto.randomUUID() },
 });
 assert.ok(contractReceipt.ok(), await contractReceipt.text());
 const beforeRefund = await auditPool.query("SELECT balance FROM accounts WHERE id=$1", [reportAccountId]);
 const cancelContract = (await askGrounded(`قرارداد ${contractSaved.contract.contractNumber} را باطل کن. دلیل: ابطال آزمایشی در پایگاه موقت`)).confirmation;
 assert.equal(cancelContract.requiredPhrase, "تأیید عملیات");
 assert.ok(cancelContract.comparison.some(row => row.field === "مانده فاکتور"));
 assert.match(cancelContract.comparison.find(row => row.field === "برگشت حسابداری دریافت‌ها").after, /۵[٬,]۰۰۰/);
 await page.getByLabel(/برای تأیید عبارت/).fill(cancelContract.requiredPhrase);
 await confirmGrounded(cancelContract);
 assert.equal((await auditPool.query("SELECT status FROM studio_contracts WHERE id=$1", [contractSaved.contract.id])).rows[0].status, "cancelled");
 const afterRefund = await auditPool.query("SELECT balance FROM accounts WHERE id=$1", [reportAccountId]);
 assert.equal(Number(beforeRefund.rows[0].balance) - Number(afterRefund.rows[0].balance), 5000);
 const visitTitle = "آیتم مراجعه آزمایشی دستیار";
 await auditPool.query("INSERT INTO studio_daily_visit_titles(title,mode,default_price) VALUES ($1,'simple',35000)", [visitTitle]);
 await askGrounded("مراجعه جدید ثبت کن");
 await askGrounded("کریمی");
 await askGrounded("۱۴۱۵/۰۳/۲۴ ساعت ۱۴:۰۰");
 const visitProposal = (await askGrounded(visitTitle)).confirmation;
 assert.ok(visitProposal?.comparison.some(row => row.field === "مبلغ فاکتور" && /۳۵[٬,]۰۰۰/.test(row.after)));
 assert.equal((await auditPool.query("SELECT count(*)::int AS count FROM studio_daily_visits WHERE title=$1", [visitTitle])).rows[0].count, 0);
 await page.getByLabel(/برای تأیید عبارت/).fill(visitProposal.requiredPhrase);
 const visit = await confirmGrounded(visitProposal);
 assert.equal(visit.visit.invoiceId !== null, true);
 assert.equal(Number(visit.visit.paidAmount), 0);
 await askGrounded("رویداد جدید ثبت کن");
 await askGrounded("جلسه آزمایشی دستیار");
 await askGrounded("۱۴۱۵/۰۳/۲۵ ساعت ۱۲:۰۰");
 await askGrounded("۱۴۱۵/۰۳/۲۵ ساعت ۱۳:۰۰");
 const eventProposal = (await askGrounded("مشاوره")).confirmation;
 assert.ok(eventProposal?.comparison.some(row => row.field === "نوع" && row.after === "مشاوره"));
 assert.equal((await auditPool.query("SELECT count(*)::int AS count FROM studio_calendar_events WHERE title=$1", ["جلسه آزمایشی دستیار"])).rows[0].count, 0);
 const calendar = await confirmGrounded(eventProposal);
 assert.equal(calendar.event.title, "جلسه آزمایشی دستیار");
 const eventList = await askGrounded("رویدادهای تقویم را نمایش بده");
 assert.ok(eventList.business.table.rows.some(row => row[0] === calendar.event.title));
 async function financeContract(discountText) {
  await askGrounded(`یه قرارداد جدید برای ${groundedNames[0]} ثبت کن، مبلغش ۳۰ میلیون تومان باشه، ${discountText}، ۱۰ میلیون بیعانه و سه قسط`);
  await askGrounded(syntheticType);
  await askGrounded("۱۴۱۵/۰۴/۲۳ ساعت ۱۷:۰۰");
  await askGrounded("سالن آزمایشی مالی");
  await askGrounded("بسته عکاسی دستی");
  const proposed = (await askGrounded("۱۴۱۵/۰۵/۰۱، ۱۴۱۵/۰۶/۰۱، ۱۴۱۵/۰۷/۰۱")).confirmation;
  assert.ok(proposed?.comparison.some(row => row.field === "وجه دریافتی"));
  const created = await confirmGrounded(proposed);
  assert.equal(Number(created.contract.depositAmount), 0);
  assert.equal(created.contract.invoiceId, null);
  return created.contract;
 }
 const expectedContract = await financeContract("۲ میلیون تخفیف بده");
 assert.equal(Number(expectedContract.totalAmount), 28000000);
 const expectedApproval = (await askGrounded(`پیش‌قرارداد ${expectedContract.contractNumber} را تأیید کن`)).confirmation;
 await page.getByLabel(/برای تأیید عبارت/).fill(expectedApproval.requiredPhrase);
 const noReceipt = await confirmGrounded(expectedApproval);
 const checkSchedule = async (contractId, invoiceId, paid, remaining) => {
  const values = (await auditPool.query("SELECT paid_amount,balance_due,grand_total FROM invoices WHERE id=$1", [invoiceId])).rows[0];
  assert.equal(Number(values.paid_amount), paid);
  assert.equal(Number(values.balance_due), remaining);
  assert.equal(Number(values.grand_total), paid + remaining);
  const schedule = (await auditPool.query("SELECT count(*)::int AS count, sum(amount) total FROM studio_installments WHERE contract_id=$1", [contractId])).rows[0];
  assert.equal(schedule.count, 3);
  assert.equal(Number(schedule.total), remaining);
 };
 await checkSchedule(expectedContract.id, noReceipt.contract.invoiceId, 0, 28000000);
 const explicitContract = await financeContract("۱۰ درصد تخفیف بده");
 assert.equal(Number(explicitContract.totalAmount), 27000000);
 const beforeExplicit = Number((await auditPool.query("SELECT balance FROM accounts WHERE id=$1", [reportAccountId])).rows[0].balance);
 const explicitReceipt = (await askGrounded(`پیش‌قرارداد ${explicitContract.contractNumber} را تأیید کن؛ دریافت بیعانه: ۱۰ میلیون تومان؛ حساب: AI-PERIOD؛ روش: cash`)).confirmation;
 assert.equal(Number((await auditPool.query("SELECT balance FROM accounts WHERE id=$1", [reportAccountId])).rows[0].balance), beforeExplicit);
 await page.getByLabel(/برای تأیید عبارت/).fill(explicitReceipt.requiredPhrase);
 const withDeposit = await confirmGrounded(explicitReceipt);
 await checkSchedule(explicitContract.id, withDeposit.contract.invoiceId, 10000000, 17000000);
 assert.equal(Number((await auditPool.query("SELECT balance FROM accounts WHERE id=$1", [reportAccountId])).rows[0].balance) - beforeExplicit, 10000000);
 const staleInstallment = await page.request.post(`${base}/api/ai`, { data: {
  action: "prepare_operation", operation: "installment_pay", parameters: { targetRef: explicitContract.contractNumber,
   input: { installmentRef: "قسط 1", amount: 1000000, accountRef: "AI-PERIOD", paymentMethod: "cash" } },
 } });
 assert.ok(staleInstallment.ok(), await staleInstallment.text());
 const staleInstallmentId = (await staleInstallment.json()).confirmation.confirmationId;
 const installmentReceipt = (await askGrounded(`دریافت قسط ۱؛ قرارداد: ${explicitContract.contractNumber}؛ مبلغ: ۱ میلیون؛ حساب: AI-PERIOD؛ روش: cash`)).confirmation;
 assert.ok(installmentReceipt);
 await page.getByLabel(/برای تأیید عبارت/).fill(installmentReceipt.requiredPhrase);
 await confirmGrounded(installmentReceipt);
 const rejectedInstallment = await page.request.post(`${base}/api/ai`, { data: {
  action: "execute_action", confirmationId: staleInstallmentId, confirmed: true, phrase: "تأیید عملیات",
 } });
 assert.equal(rejectedInstallment.status(), 409);
 assert.equal((await rejectedInstallment.json()).code, "AI_RECORD_REVISION_CHANGED");
 assert.equal(Number((await auditPool.query("SELECT balance_due FROM invoices WHERE id=$1", [withDeposit.contract.invoiceId])).rows[0].balance_due), 16000000);
 const monthly = await askGrounded("این ماه نسبت به ماه قبل چقدر بهتر بودیم؟");
 assert.ok(monthly.business.table.rows.some(row => row[0] === "وجه دریافت‌شده"));
 const profits = await askGrounded("کدوم قراردادها بیشترین سود رو داشتن؟");
 assert.ok(profits.business.table.columns.includes("سود برآوردی"));
 const aging = await askGrounded("کدوم مشتری‌ها بدهی سررسید گذشته دارن؟");
 assert.ok(aging.business.metrics.some(row => row.label === "بیش از ۹۰ روز"));
 const repeatCustomers = await askGrounded("مشتری تکراری این ماه");
 assert.ok(repeatCustomers.business.table.rows.some(row => row[0] === groundedNames[0] && row[1] === "۲"));
 const pricing = await askGrounded("برای افزایش درآمد این ماه چه پیشنهادی داری؟");
 assert.ok(pricing.business.table.rows.some(row => row[0] === "بسته عکاسی دستی" && row[1] === "۲"));
 const trend = await askGrounded("روند دریافتی از 2012/09/01 تا 2012/10/31");
 assert.equal(trend.business.table.rows.length, 2);
 const upcoming = await askGrounded("برای هفته آینده چه مشکلات مالی یا کاری داریم؟");
 assert.ok(upcoming.business.period && upcoming.business.metrics.some(row => row.label === "روزهای دارای بار سنگین قرارداد"));
 await askGrounded("نیاز به اجاره تجهیز ثبت کن");
 await askGrounded(explicitContract.contractNumber);
 await askGrounded("بسته عکاسی دستی");
 await askGrounded("نور اجاره‌ای آزمایشی");
 await askGrounded("اجاره‌دهنده آزمایشی");
 await askGrounded("۱۴۱۵/۰۴/۲۳ ساعت ۱۷:۰۰");
 await askGrounded("۱۴۱۵/۰۴/۲۳ ساعت ۱۹:۰۰");
 const rentalProposal = (await askGrounded("۱ میلیون تومان")).confirmation;
 assert.ok(rentalProposal?.comparison.some(row => row.field === "هزینه برآوردی"));
 const rentalCount = async () => (await auditPool.query("SELECT count(*)::int count FROM rental_equipment WHERE item_title='نور اجاره‌ای آزمایشی'")).rows[0].count;
 assert.equal(await rentalCount(), 0);
 await page.getByLabel(/برای تأیید عبارت/).fill(rentalProposal.requiredPhrase);
 const rentalCreated = await confirmGrounded(rentalProposal);
 assert.equal(rentalCreated.rental.status, "planned");
 assert.equal(await rentalCount(), 1);



 await askGrounded("رزرو جدید ثبت کن");
 await askGrounded(groundedNames[0]);
 await askGrounded("۱۴۱۵/۰۴/۲۳ ساعت ۱۴:۰۰");
 await askGrounded("اصلاح مدت: ۶۰");
 await askGrounded(`اصلاح پرسنل: ${staff.personnel.fullName}`);
 await askGrounded(`اصلاح تجهیزات: ${equipment.equipment.title}`);
 await askGrounded(`اصلاح مدیران: ${staff.personnel.fullName}`);
 const interval = (await askGrounded("رزرو بازه‌ای آزمایشی")).confirmation;
 assert.ok(interval?.comparison.some(row => row.field === "پایان رزرو"));
 const intervalSaved = await confirmGrounded(interval);
 const allocated = (await auditPool.query("SELECT count(*)::int count FROM equipment_reservations WHERE studio_reservation_id=$1", [intervalSaved.reservation.id])).rows[0];
 assert.equal(allocated.count,1);
 await askGrounded("رزرو جدید ثبت کن");
 await askGrounded(groundedNames[0]);
 await askGrounded("۱۴۱۵/۰۴/۲۳ ساعت ۱۴:۳۰");
 const alternative = (await askGrounded("رزرو زمان جایگزین")).draft;
 assert.ok(alternative?.choices.length > 0);
 const optionResponse = page.waitForResponse(response => response.url().endsWith("/api/ai") && response.request().postDataJSON().action === "draft_choice");
 await page.getByRole("button", { name: alternative.choices[0].label, exact: true }).click();
 const option = await (await optionResponse).json();
 assert.ok(option.confirmation);
 await confirmGrounded(option.confirmation);
 const availableReads = await (await page.request.post(`${base}/api/ai`, { data: { action: "operations" } })).json();
 const readReferences = {
  customer_read: { targetRef: groundedNames[0] },
  contract_read: { targetRef: expectedContract.contractNumber },
  reservation_read: { targetRef: intervalSaved.reservation.title },
  personnel_read: { targetRef: staff.personnel.fullName },
  equipment_read: { targetRef: equipment.equipment.title },
 };
 const readOperations = availableReads.operations.filter(row => !row.mutation);
 assert.equal(readOperations.length, 18);
 for (const { operation } of readOperations) {
  const response = await page.request.post(`${base}/api/ai`, { data: {
   action: "business_view", kind: "view", operation, parameters: readReferences[operation] || {}, question: "",
  } });
  const result = await response.json();
  assert.ok(response.ok(), `${operation}: ${JSON.stringify(result)}`);
  assert.ok(result.business?.asOf && result.business?.source && (result.business.table || result.business.metrics?.length), operation);
  assert.doesNotMatch(JSON.stringify({rows: result.business.table?.rows, metrics: result.business.metrics}), /[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/i, operation);
 }
 // Reproduce reported conversational sequences without replaying business mutations.
 await askGrounded("مشتری جدید ثبت کن");
 await askGrounded("بهار عمادی");
 const emadi = await confirmGrounded((await askGrounded("09125559881")).confirmation);
 const lookup = await askGrounded("شماره آقای عمادی را تغییر بده");
 assert.match(lookup.draft.reply,/مشتری پیدا شد/);
 const mobileProposal = (await askGrounded("شماره جدیدش اینه ۰۹۱۲۵۵۵۹۸۸۲")).confirmation;
 assert.ok(mobileProposal.comparison.some(row=>row.before==="09125559881" && row.after==="09125559882"));
 await confirmGrounded(mobileProposal);
 const openEdit = await askGrounded("شماره تماس یک مشتری رو تغییر بده.");
 assert.match(openEdit.draft.reply,/مشتری/);
 const firstPhone = await askGrounded("09125559883");
 assert.ok(firstPhone.draft.summary.some(row=>row.value==="09125559883"));
 const editByName = (await askGrounded("عمادی")).confirmation;
 await confirmGrounded(editByName);
 assert.equal((await auditPool.query("SELECT mobile FROM customers WHERE name=$1",[emadi.customer.name])).rows[0].mobile,"09125559883");
 captureContractDialogue = true;
 const generic=await askGrounded("شهر محل سکونت عمادی رو تغییر بده");
 assert.equal(generic.draft.label,"ویرایش مشتری");
 assert.match(generic.draft.reply,/شهر/);
 const cityEdit=(await askGrounded("شیراز")).confirmation;
 assert.ok(cityEdit?.comparison.some(row=>row.field==="شهر" && row.after==="شیراز"));
 await confirmGrounded(cityEdit);
 const notesDraft=await askGrounded("یادداشت عمادی رو تغییر بده");
 assert.match(notesDraft.draft.reply,/یادداشت/);
 const notesEdit=(await askGrounded("یادداشت آزمایشی مرورگر")).confirmation;
 assert.ok(notesEdit?.comparison.some(row=>row.field==="یادداشت مشتری" && row.after==="یادداشت آزمایشی مرورگر"));
 await confirmGrounded(notesEdit);
 const notes=(await auditPool.query("SELECT c.notes,s.notes AS studio_notes FROM customers c JOIN studio_customers s ON s.customer_id=c.id WHERE c.name=$1",[emadi.customer.name])).rows[0];
 assert.equal(notes.notes,"یادداشت آزمایشی مرورگر");
 assert.equal(notes.studio_notes,null);
 captureContractDialogue = false;
 const editedProfile=await askGrounded("پرونده مشتری عمادی");
 assert.match(editedProfile.reply,/عمادی/);
 assert.equal((await auditPool.query("SELECT city FROM customers WHERE name=$1",[emadi.customer.name])).rows[0].city,"شیراز");

 await askGrounded("یه قرارداد جدید با تخفیف، بیعانه و سه قسط ثبت کن.");
 await askGrounded("عمادی");
 await askGrounded(syntheticType);
 const startedContract = (await askGrounded("۱۴۱۵/۰۳/۲۳ ساعت ۱۷:۳۰")).draft;
 const questionAboutDraft=await askGrounded("آیا می‌توانی بگویی کدام اطلاعات همین پیش‌نویس هنوز وارد نشده است؟");
 assert.ok(!questionAboutDraft.confirmation);
 const unchangedDraft=(await (await page.request.post(`${base}/api/ai`,{data:{action:"draft_status"}})).json()).draft;
 assert.equal(unchangedDraft.id,startedContract.id);
 assert.equal(unchangedDraft.revision,startedContract.revision);
 const catalogWithDraft = await askGrounded("پکیج چیا داریم؟");
 assert.equal(catalogWithDraft.draft.id,startedContract.id);
 assert.ok(catalogWithDraft.business.table.rows.some(row=>row[0]===syntheticPackage));
 const invalidItem = await askGrounded("پکیج کاملا ناموجود");
 assert.equal(invalidItem.draft.id,startedContract.id);
 assert.ok(invalidItem.draft.choices.some(row=>row.label===syntheticPackage));
 await askGrounded("آزمایشی دستیار");
 // Package and service titles both contain the generic phrase; use the actual package option.
 const confirmedCatalog = await askGrounded("پکیج آزمایشی");
 assert.equal(confirmedCatalog.draft.id,startedContract.id);
 await askGrounded("سالن گفتگوی آزمایشی");
 await askGrounded("۱۰۰۰ تومان");
 await askGrounded("۲۰۰۰ تومان");
 const monthlyPlan = (await askGrounded("هر ماه همین روز")).confirmation;
 assert.ok(monthlyPlan?.comparison.some(row=>/^قسط 3 /u.test(row.field)));
 const planned = await confirmGrounded(monthlyPlan);
 assert.equal(Number(planned.contract.totalAmount),431100);
 assert.equal(planned.contract.typeMetadata.__paymentPlan.dueDates.length,3);
 await askGrounded("قرارداد جدید ثبت کن");
 const suspended = (await askGrounded("عمادی")).draft;
 const reservationDraft = (await askGrounded("یه رزرو جدید برای فردا ساعت ۱۷:۳۰ ثبت کن.")).draft;
 assert.notEqual(reservationDraft.id,suspended.id);
 assert.ok(reservationDraft.summary.some(row=>row.label==="تاریخ و ساعت"));
 await askGrounded("عمادی");
 const naturalReservation=(await askGrounded("جلسه کاری عمادی")).confirmation;
 assert.ok(naturalReservation);
 const reserved=await confirmGrounded(naturalReservation);
 assert.equal(new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Tehran",hour:"2-digit",minute:"2-digit"}).format(new Date(reserved.reservation.reservedAt)),"17:30");
 const resumed=(await askGrounded("برگرد به قرارداد قبلی")).draft;
 assert.equal(resumed.id,suspended.id);
 assert.ok(resumed.summary.some(row=>row.value==="بهار عمادی"));
 await page.getByRole("button",{name:"گفتگوی جدید"}).click();
 await page.getByRole("button",{name:"لغو پیش‌نویس",exact:true}).waitFor({state:"hidden"});
 await page.reload();
 await page.getByLabel("پرسش از دستیار").waitFor();
 const nextWeek=await askGrounded("رزروهای هفته آینده رو بگو");
 assert.ok(nextWeek.business.period && !nextWeek.draft);
 const splitStart=(await askGrounded("رزرو جدید ثبت کن")).draft;
 const splitDay=(await askGrounded("جلسهٔ تصویربرداری - عمادی - پس فردا")).draft;
 assert.match(splitDay.reply,/ساعت/);
 const staleDraft=await page.request.post(`${base}/api/ai`,{data:{
  action:"chat",messages:[{role:"user",content:"۱۸"}],draftId:splitStart.id,draftRevision:splitStart.revision,
 }});
 assert.equal(staleDraft.status(),409);
 assert.equal((await staleDraft.json()).code,"AI_DRAFT_STALE");
 const splitPreview=(await askGrounded("۱۵")).confirmation;
 const splitReserved=await confirmGrounded(splitPreview);
 assert.equal(new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Tehran",hour:"2-digit",minute:"2-digit"}).format(new Date(splitReserved.reservation.reservedAt)),"15:00");
 await askGrounded("یه رزرو جدید برای فردا ساعت ۱۵ الی ۱۶ ثبت کن");
 await askGrounded("عمادی");
 const timed=(await askGrounded("رزرو با بازهٔ یک‌ساعته")).confirmation;
 assert.ok(timed?.comparison.some(row=>row.field==="پایان رزرو"));
 const timedSaved=await confirmGrounded(timed);
 const actualInterval=(await auditPool.query("SELECT extract(epoch from reserved_until-reserved_at)/60 AS minutes FROM studio_reservations WHERE id=$1",[timedSaved.reservation.id])).rows[0];
 assert.equal(Number(actualInterval.minutes),60);
 const lossExpense=await page.request.post(`${base}/api/atelier/finance/expenses`,{data:{
  title:"هزینهٔ آزمایشی رتبه‌بندی زیان",category:"general",amount:31000000,paid:false,
  studioProjectId:explicitContract.studioProjectId,idempotencyKey:crypto.randomUUID(),
 }});
 assert.ok(lossExpense.ok(),await lossExpense.text());
 const extremes=await askGrounded("کدوم پروژه‌ها بیشترین سود و زیان رو داشتن؟");
 assert.ok(extremes.business.table.rows.some(row=>row[0]===noReceipt.contract.contractNumber));
 assert.ok(extremes.business.table.rows.some(row=>row[0]===explicitContract.contractNumber && /[−-]/u.test(row[4])));


 // Settings creates packages with base_price=0 and service IDs in specifications.
 const serviceIds=(await auditPool.query("INSERT INTO studio_catalog(kind,name,job_type,base_price) VALUES ('service','نور آزمون نقره','portrait',8000000),('service','تصویربرداری آزمون نقره','portrait',12000000) RETURNING id")).rows.map(row=>row.id);
 const bundle=(await auditPool.query("INSERT INTO studio_catalog(kind,name,job_type,base_price,specifications) VALUES ('package','پکیج نقره‌ای رگرسیون','portrait',0,$1::jsonb) RETURNING id,base_price",[JSON.stringify({itemIds:serviceIds})])).rows[0];
 assert.equal(Number(bundle.base_price),0);
 await auditPool.query("INSERT INTO studio_catalog(kind,name,job_type,base_price,active) VALUES ('package','پکیج قیمت صفر رگرسیون','portrait',0,true),('package','پکیج نقره‌ای مشابه رگرسیون','portrait',30000000,true),('package','پکیج غیرفعال رگرسیون','portrait',20000000,false)");
 captureContractDialogue = true;
 const outsideCatalog=await askGrounded("پکیج چیا داریم؟");
 assert.ok(outsideCatalog.business.table.rows.some(row=>row[0]==="پکیج نقره‌ای رگرسیون" && row[1].replace(/[^۰-۹]/g,"")==="۲۰۰۰۰۰۰۰"));
 assert.ok(!outsideCatalog.business.table.rows.some(row=>row[0]==="پکیج غیرفعال رگرسیون"));
 const nestedStart=(await askGrounded("یه قرارداد جدید با تخفیف، بیعانه و سه قسط ثبت کن.")).draft;
 await askGrounded("مشتری جدید میخوام بزنم");
 await askGrounded("مشتری آزمایشی نقره");
 const customerPreview=(await askGrounded("09125559884")).confirmation;
 assert.ok(customerPreview);
 assert.equal((await auditPool.query("SELECT count(*)::int n FROM customers WHERE mobile='09125559884'")).rows[0].n,0);
 await confirmGrounded(customerPreview);
 const resumedContract=(await (await page.request.post(`${base}/api/ai`,{data:{action:"draft_status"}})).json()).draft;
 assert.equal(resumedContract.id,nestedStart.id);
 assert.ok(resumedContract.summary.some(row=>row.label==="مشتری" && row.value==="مشتری آزمایشی نقره"));
 const types=await askGrounded("نمیدونم");
 assert.ok(types.business.table.rows.some(row=>row[0]===syntheticType));
 await askGrounded(syntheticType);
 await askGrounded("۱۴۱۵/۰۳/۲۴ ساعت ۱۷:۳۰");
 const zero=await askGrounded("پکیج قیمت صفر رگرسیون");
 assert.ok(!zero.confirmation);
 assert.match(zero.reply,/صفر/);
 const example=await askGrounded("در وسط ثبت قرارداد بپرس: پکیج چیا داریم؟");
 assert.match(example.reply,/مثال/);
 assert.ok(!example.confirmation);
 const ambiguousPackage=await askGrounded("پکیج نقره‌ای");
 assert.ok(ambiguousPackage.draft.choices.some(row=>row.id===bundle.id));
 const selectedBundle=await askGrounded("پکیج نقره‌ای رگرسیون");
 assert.ok(selectedBundle.draft.summary.some(row=>row.label==="جمع اقلام" && row.value.replace(/[^۰-۹]/g,"")==="۲۰۰۰۰۰۰۰"));
 await askGrounded("سالن رگرسیون نقره");
 const pct=await askGrounded("۱۰ درصد");
 assert.ok(pct.draft.summary.some(row=>row.label==="مبلغ تخفیف" && row.value.replace(/[^۰-۹]/g,"")==="۲۰۰۰۰۰۰"));
 const fixed=await askGrounded("تخفیف یک میلیون تومان");
 assert.ok(!fixed.draft.summary.some(row=>row.label==="درصد تخفیف"));
 const cleared=await askGrounded("تخفیف رو بردار");
 assert.ok(cleared.draft.summary.some(row=>row.label==="مبلغ تخفیف" && row.value.replace(/[^۰-۹]/g,"")==="۰"));
 await askGrounded("تخفیف ۱۰ درصد");
 const fullDeposit=await askGrounded("۱۸ میلیون تومان");
 assert.match(fullDeposit.reply,/برای این تعداد قسط کافی نیست/);
 assert.ok(!fullDeposit.confirmation);
 await askGrounded("بیعانه نمیخواد");
 await askGrounded("سه قسط رو دو قسط کن");
 await askGrounded("دو قسط رو سه قسط کن");
 await askGrounded("بیعانه ۲ میلیون تومان باشه");
 const silverPreview=(await askGrounded("هر ماه همین روز")).confirmation;
 assert.ok(silverPreview);
 assert.ok(silverPreview.comparison.some(row=>row.field==="مانده پس از دریافت بیعانهٔ موردانتظار" && row.after.replace(/[^۰-۹]/g,"")==="۱۶۰۰۰۰۰۰"));
 const installmentCents = silverPreview.comparison.filter(row=>row.field.includes("(پیشنهادی)")).reduce((sum,row)=>{
  const amount = row.after.split(" · ").at(-1).replace(/[^۰-۹٫]/g,"").replace(/[۰-۹]/g,d=>"۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace("٫",".");
  return sum + Math.round(Number(amount) * 100);
 },0);
 assert.equal(installmentCents,1600000000);
 const silver=await confirmGrounded(silverPreview);
 assert.equal(Number(silver.contract.totalAmount),18000000);
 assert.equal(Number(silver.contract.discountAmount),2000000);
 assert.equal(silver.contract.invoiceId,null);
 const silverApproval=(await askGrounded(`پیش‌قرارداد ${silver.contract.contractNumber} را تأیید کن`)).confirmation;
 await page.getByLabel(/برای تأیید عبارت/).fill(silverApproval.requiredPhrase);
 const approvedSilver=await confirmGrounded(silverApproval);
 await checkSchedule(silver.contract.id,approvedSilver.contract.invoiceId,0,18000000);
 const deposit=await page.request.post(`${base}/api/atelier/finance/receipts`,{data:{
   sourceType:"contract",sourceId:silver.contract.id,accountId:reportAccountId,
   amount:2000000,paymentMethod:"cash",idempotencyKey:crypto.randomUUID(),
 }});
 assert.ok(deposit.ok(),await deposit.text());
 const afterDeposit=(await auditPool.query("SELECT paid_amount,balance_due FROM invoices WHERE id=$1",[approvedSilver.contract.invoiceId])).rows[0];
 assert.equal(Number(afterDeposit.paid_amount),2000000);
 assert.equal(Number(afterDeposit.balance_due),16000000);
 const exactDraft=(await askGrounded("یه قرارداد جدید برای مشتری آزمایشی نقره ثبت کن")).draft;
 await askGrounded(syntheticType);
 await page.getByRole("button",{name:"گفتگوی جدید"}).click();
 await page.getByRole("button",{name:"لغو پیش‌نویس",exact:true}).waitFor({state:"hidden"});
 const contractOptions=await askGrounded("برگرد به قرارداد قبلی");
 assert.ok(contractOptions.resumeChoices.some(row=>row.id===exactDraft.id));
 const exactOption=contractOptions.resumeChoices.find(row=>row.id===exactDraft.id);
 await page.getByRole("button",{name:exactOption.label,exact:true}).click();
 await page.getByRole("button",{name:"لغو پیش‌نویس",exact:true}).waitFor();
 const selectedOld=(await (await page.request.post(`${base}/api/ai`,{data:{action:"draft_status"}})).json()).draft;
 assert.equal(selectedOld.id,exactDraft.id);
 assert.ok(selectedOld.summary.some(row=>row.value===syntheticType));
 await page.getByRole("button",{name:"لغو پیش‌نویس",exact:true}).click();
 await page.getByRole("button",{name:"لغو پیش‌نویس",exact:true}).waitFor({state:"hidden"});

 captureContractDialogue = false;
 console.log("AI_CONTRACT_CATALOG_REGRESSION=passed");
 console.log("AI_CONVERSATION_REGRESSION=passed");
 console.log("AI_GROUNDED_BROWSER=passed");
 }
 const response = await page.request.post(`${base}/api/atelier/contracts`, { data: { idempotencyKey: crypto.randomUUID(), projectTypeId: settings.projectTypes[0].id, customerName: "تست مرورگر", mobile: "09120000666", programDate: "2035-06-20T20:30:00Z", items: [{ title: "تست", unitPrice: 10000 }] } });
 const body = await response.json(); assert.equal(body.success, true, JSON.stringify(body));
 const id = body.contract.id;
 await page.goto(`${base}/contracts/${id}`);
 const time = page.getByRole("button", { name: "ساعت", exact: true }); await time.waitFor();
 assert.equal(await time.textContent().then(v => v.trim()), "00:00");
 await time.click(); await page.getByLabel("ساعت - ساعت", { exact: true }).selectOption("12"); await page.getByLabel("ساعت - دقیقه", { exact: true }).selectOption("34");
 await page.getByRole("button", { name: "تأیید", exact: true }).click();
 const editEnd = page.getByRole("checkbox", { name: "تاریخ و ساعت پایان برنامه را تعیین می‌کنم", exact: true });
 await editEnd.check();
 const endClock = page.getByRole("button", { name: "ساعت پایان برنامه", exact: true });
 await endClock.click();
 await page.getByLabel("ساعت پایان برنامه - ساعت", { exact: true }).selectOption("18");
 await page.getByRole("button", { name: "تأیید", exact: true }).click();
 await page.getByRole("button", { name: "ذخیره قرارداد", exact: true }).click();
 await page.waitForURL(`${base}/contracts`);
 const savedSchedule = await page.request.get(`${base}/api/atelier/contracts/${id}`);
 assert.ok(savedSchedule.ok(), await savedSchedule.text());
 const distinctSchedule = (await savedSchedule.json()).contract;
 assert.equal(Date.parse(distinctSchedule.programEndDate) - Date.parse(distinctSchedule.programDate), 6 * 3_600_000);
 const staleSchedule = await page.request.put(`${base}/api/atelier/contracts/${id}`, { data: {
  expectedRevision: body.contract.updatedAt, notes: "ویرایش قدیمی نباید ثبت شود",
 } });
 assert.equal(staleSchedule.status(), 409);

 await page.goto(`${base}/contracts/${id}`); await time.waitFor(); assert.equal((await time.textContent()).trim(), "12:34");
 await page.reload(); await time.waitFor(); assert.equal((await time.textContent()).trim(), "12:34");
 await page.getByRole("button", { name: "بستن", exact: true }).first().click();
 await page.waitForURL(`${base}/contracts`);
 await page.getByRole("button", { name: /^مشتریان/ }).first().click(); await page.waitForURL(`${base}/customers`); await page.goBack(); await page.waitForURL(`${base}/contracts`); assert.equal(new URL(page.url()).pathname, "/contracts"); await page.goForward(); await page.waitForURL(`${base}/customers`); assert.equal(new URL(page.url()).pathname, "/customers");
 {
   await page.getByRole("button",{name:"دریافت شماره مشتریان",exact:true}).click();
   const exportDialog = page.getByRole("dialog",{name:"دریافت شماره مشتریان"});
   await exportDialog.getByRole("textbox",{name:"شماره تماس",exact:true}).fill("۰۹۱۲۰۰۰۰۶۶۶");
   await exportDialog.getByRole("button",{name:"پیش‌نمایش",exact:true}).click();
   const download = page.waitForEvent("download");
   await exportDialog.getByRole("button",{name:"دانلود فایل متنی",exact:true}).click();
   const file = await download;
   assert.equal(file.suggestedFilename(),"group-send.txt");
   const {readFile} = await import("node:fs/promises");
   assert.deepEqual(await readFile(await file.path()),Buffer.from("09120000666","ascii"));
   assert.equal(body.contract.status, "draft");
   const [directoryResponse] = await Promise.all([
     page.waitForResponse(r => new URL(r.url()).pathname === "/api/atelier/customers" && r.request().method() === "GET"),
     page.reload(),
   ]);
   assert.equal(directoryResponse.status(), 200);
   const directory = await directoryResponse.json();
   assert.equal(directory.success, true);
   const matches = directory.customers.filter(row => row.id === body.contract.customer.studioCustomerId);
   assert.equal(matches.length, 1, "Draft customer missing or duplicated after TXT download");
   assert.equal(matches[0].name, "تست مرورگر");
   assert.equal(matches[0].mobile, "09120000666");
 }
 const viewDraftCustomer = page.getByRole("button", { name: "مشاهده مشتری تست مرورگر", exact: true });
 await viewDraftCustomer.waitFor({ state: "visible" });
 await viewDraftCustomer.click();
 await page.waitForURL(`${base}/customers/${body.contract.customer.studioCustomerId}`);
 await page.getByRole("button", { name: "ویرایش اطلاعات مشتری", exact: true }).click();
 await page.getByLabel("شماره تماس دوم", { exact: true }).fill("۰۲۱-۲۲۲۲۳۳۳۳");
 await page.getByLabel("ایمیل", { exact: true }).fill("ux-customer@example.com");
 await page.getByLabel("یادداشت مشتری", { exact: true }).fill("یادداشت پرونده");
 await page.getByLabel("یادداشت آتلیه", { exact: true }).fill("یادداشت داخلی");
 const customerSaved = page.waitForResponse(response => response.url().includes("/api/atelier/customers/") && response.request().method() === "PUT" && response.ok());
 await page.getByRole("button", { name: "ذخیره", exact: true }).click();
 await customerSaved;
 await page.reload();
 for (const value of ["ux-customer@example.com", "یادداشت پرونده", "یادداشت داخلی"]) {
  await page.getByText(value, { exact: true }).waitFor();
 }

 const customerId = new URL(page.url()).pathname.split("/").at(-1);
 await page.goto(`${base}/customers`);
 await viewDraftCustomer.waitFor({ state: "visible" });
 await page.getByText("02122223333", { exact: true }).waitFor();
 const directoryLookup = page.getByPlaceholder("جستجوی نام یا شماره تماس", { exact: true });
 await directoryLookup.fill("۰۲۱-۲۲۲۲۳۳۳۴");
 await viewDraftCustomer.waitFor({ state: "hidden" });
 await directoryLookup.fill("۰۲۱-۲۲۲۲۳۳۳۳");
 await viewDraftCustomer.click();
 await page.waitForURL(`${base}/customers/${customerId}`);
 const ai = (action, data) => page.request.post(`${base}/api/ai`, { data: { action, ...data } });
 const propose = city => ai("prepare_operation", { operation: "customer_update", parameters: { targetId: customerId, input: { city } } });
 const customerCity = async () => (await (await page.request.get(`${base}/api/atelier/customers/${customerId}`)).json()).profile.customer.city;
 const beforeCity = await customerCity();
 const abandoned = (await (await propose("تهران")).json()).confirmation;
 assert.deepEqual(abandoned.comparison, [{ field: "شهر", before: beforeCity, after: "تهران" }]);
 assert.equal(await customerCity(), beforeCity);
 assert.equal((await ai("cancel_action", { confirmationId: abandoned.id })).status(), 200);
 assert.equal((await ai("execute_action", { confirmationId: abandoned.id, confirmed: true })).status(), 409);
 assert.equal(await customerCity(), beforeCity);

 const expired = (await (await propose("اصفهان")).json()).confirmation;
 await auditPool.query("UPDATE atelier_ai_actions SET expires_at = now() - interval '1 second' WHERE id=$1", [expired.confirmationId]);
 assert.equal((await (await ai("operation_status", { confirmationId: expired.confirmationId })).json()).status, "expired");
 assert.equal((await (await ai("execute_action", { confirmationId: expired.confirmationId, confirmed: true })).json()).code, "AI_CONFIRMATION_EXPIRED");
 assert.equal(await customerCity(), beforeCity);
 const unauthenticated = await playwrightRequest.newContext();
 try {
  const response = await unauthenticated.post(`${base}/api/ai`, {
   data: { action: "operation_status", confirmationId: expired.confirmationId }, maxRedirects: 0,
  });
  assert.ok([401, 403, 307, 308].includes(response.status()), `Anonymous status endpoint returned ${response.status()}`);
 } finally { await unauthenticated.dispose(); }

 const stale = (await (await propose("تبریز")).json()).confirmation;
 const competingChange = await page.request.put(`${base}/api/atelier/customers/${customerId}`, { data: { city: "کرج" } });
 assert.equal(competingChange.status(), 200);
 assert.equal((await ai("execute_action", { confirmationId: stale.id, confirmed: true })).status(), 409);
 assert.equal(await customerCity(), "کرج");

 const ready = (await (await propose("شیراز")).json()).confirmation;
 assert.equal((await ai("execute_action", { confirmationId: ready.id, confirmed: true })).status(), 200);
 assert.equal(await customerCity(), "شیراز");
 assert.equal((await ai("execute_action", { confirmationId: ready.id, confirmed: true })).status(), 409);

 const contractProposed = await ai("prepare_operation", { operation: "contract_update", parameters: { targetId: id, input: { notes: "یادداشت تأییدشده قرارداد" } } });
 assert.equal(contractProposed.status(), 200, await contractProposed.text());
 const contractEdit = (await contractProposed.json()).confirmation;
 assert.equal(contractEdit.comparison[0].after, "یادداشت تأییدشده قرارداد");
 assert.equal((await ai("execute_action", { confirmationId: contractEdit.id, confirmed: true })).status(), 200);

 const reservationResponse = await page.request.post(`${base}/api/atelier/reservations`, { data: {
  title: "رزرو تست مرورگر", date: "2036-06-20T20:30:00.000Z", customerName: "تست مرورگر", mobile: "09120000666",
 } });
 assert.ok(reservationResponse.ok(), await reservationResponse.text());
 const reservationId = (await reservationResponse.json()).reservation.id;
 const reservationProposed = await ai("prepare_operation", { operation: "reservation_update", parameters: { targetRef: "تست مرورگر", targetDate: "2036-06-21", input: { title: "رزرو اصلاح‌شده" } } });
 assert.equal(reservationProposed.status(), 200, await reservationProposed.text());
 const reservationEdit = (await reservationProposed.json()).confirmation;
 assert.equal(reservationEdit.targetId, reservationId);
 assert.deepEqual(reservationEdit.comparison, [{ field: "عنوان رزرو", before: "رزرو تست مرورگر", after: "رزرو اصلاح‌شده" }]);
 assert.equal((await ai("execute_action", { confirmationId: reservationEdit.id, confirmed: true })).status(), 200);
 const reservationRead = await (await page.request.get(`${base}/api/atelier/reservations/${reservationId}`)).json();
 assert.equal(reservationRead.reservation.title, "رزرو اصلاح‌شده");

 const reservationSearch = new URLSearchParams({ query: JSON.stringify(reservationRead.reservation.title) });
 await page.goto(`${base}/reservations?${reservationSearch}`);
 const reservationCard = page.locator("article").filter({ has: page.getByRole("heading", { name: reservationRead.reservation.title, exact: true }) });
 await reservationCard.getByRole("button", { name: "انتقال به مراجعه روزانه" }).click();
 const conversion = page.waitForResponse(response => response.url().endsWith(`/api/atelier/reservations/${reservationId}`) && response.request().method() === "PUT");
 await page.getByRole("dialog").getByRole("button", { name: "ذخیره", exact: true }).click();
 const conversionResponse = await conversion;
 assert.ok(conversionResponse.ok(), await conversionResponse.text());
 const convertedVisit = (await conversionResponse.json()).reservation;
 assert.ok(convertedVisit.id);
 await reservationCard.waitFor({ state: "hidden" });
 const history = page.getByRole("combobox", { name: "وضعیت رزرو" });
 await history.selectOption("converted");
 await reservationCard.getByText("تبدیل‌شده", { exact: true }).waitFor();
 assert.equal(await reservationCard.getByRole("button", { name: /ویرایش|حذف|انتقال/ }).count(), 0);
 await reservationCard.getByRole("button", { name: "نمایش", exact: true }).click();
 const historyDialog = page.getByRole("dialog", { name: "جزئیات رزرو" });
 await historyDialog.getByText("زمان تبدیل", { exact: true }).waitFor();
 const historyResponse = await page.request.get(`${base}/api/atelier/reservations?status=converted&search=${encodeURIComponent(reservationRead.reservation.title)}`);
 assert.ok(historyResponse.ok(), await historyResponse.text());
 assert.deepEqual((await historyResponse.json()).reservations.map(row => [row.id, row.convertedVisitId]), [[reservationId, convertedVisit.id]]);



 // Reproduce the old downstream error independently of the confirmation UUID.
 const paymentInput = { sourceType: "manual", title: "دریافت تست دستیار", amount: 1000 };
 const oldHandler = await page.request.post(`${base}/api/atelier/finance/receipts`, { data: paymentInput });
 assert.equal(oldHandler.status(), 400);
 assert.equal((await oldHandler.json()).error, "شناسه ارسالی معتبر نیست.");
 const missingAccount = await ai("prepare_operation", { operation: "receipt_create", parameters: { input: paymentInput } });
 assert.equal(missingAccount.status(), 422);
 assert.equal((await missingAccount.json()).code, "AI_INFORMATION_REQUIRED");
 assert.ok(missingAccount.headers()["x-ai-request-id"]);
 const invalidConfirmation = await ai("execute_action", { confirmationId: "CTR-invalid", confirmed: true });
 assert.equal((await invalidConfirmation.json()).code, "AI_CONFIRMATION_ID_INVALID");

 const createAccount = await page.request.post(`${base}/api/accounts`, {
  data: { name: "صندوق تست دستیار", code: "AI-UX-CASH", type: "cash", balance: 10000 },
 });
 assert.ok(createAccount.ok(), await createAccount.text());
 const account = (await createAccount.json()).account;
 const financeProposal = await ai("prepare_operation", { operation: "receipt_create", parameters: { input: { ...paymentInput, accountRef: account.code } } });
 assert.equal(financeProposal.status(), 200, await financeProposal.text());
 const receipt = (await financeProposal.json()).confirmation;
 assert.equal(receipt.parameters.input.accountId, account.id);
 assert.equal((await ai("execute_action", { confirmationId: receipt.confirmationId, confirmed: true })).status(), 400);
 const postReceipt = () => ai("execute_action", { confirmationId: receipt.confirmationId, confirmed: true, phrase: receipt.requiredPhrase });
 assert.equal((await postReceipt()).status(), 200);
 assert.equal((await postReceipt()).status(), 409);
 const expenseProposal = await ai("prepare_operation", { operation: "expense_create", parameters: { input: {
  title: "هزینه تست دستیار", amount: 250, category: "general", paid: true, accountRef: account.code,
 } } });
 assert.ok(expenseProposal.ok(), await expenseProposal.text());
 const expense = (await expenseProposal.json()).confirmation;
 const postedExpense = await ai("execute_action", { confirmationId: expense.confirmationId, confirmed: true, phrase: expense.requiredPhrase });
 assert.ok(postedExpense.ok(), await postedExpense.text());
 const afterFinance = (await (await page.request.get(`${base}/api/atelier/finance`)).json()).data;
 assert.equal(Number(afterFinance.accounts.find(row => row.id === account.id).balance), 10750);

 for (const resource of [
  { operation: "personnel_update", path: "personnel", label: "پرسنل تست دستیار", input: { fullName: "پرسنل تست دستیار", mobile: "09120000668" }, field: "notes" },
  { operation: "equipment_update", path: "equipment", label: "تجهیز تست دستیار", input: { title: "تجهیز تست دستیار", category: "camera" }, field: "notes" },
 ]) {
  const created = await page.request.post(`${base}/api/studio/${resource.path}`, { data: resource.input });
  assert.ok(created.ok(), await created.text());
  const record = (await created.json())[resource.path];
  const prepared = await ai("prepare_operation", { operation: resource.operation, parameters: { targetRef: resource.label, input: { [resource.field]: "یادداشت ویرایش‌شده" } } });
  assert.ok(prepared.ok(), await prepared.text());
  const change = (await prepared.json()).confirmation;
  assert.equal(change.targetId, record.id);
  assert.equal(change.comparison[0].after, "یادداشت ویرایش‌شده");
  const saved = await ai("execute_action", { confirmationId: change.confirmationId, confirmed: true });
  assert.ok(saved.ok(), await saved.text());
  const read = await (await page.request.get(`${base}/api/studio/${resource.path}/${record.id}`)).json();
  assert.equal(read[resource.path][resource.field], "یادداشت ویرایش‌شده");
  if (resource.path === "personnel") {
   const payroll = await page.request.post(`${base}/api/studio/personnel/${record.id}/salary`, {
    data: { salaryType: "per_project", rateAmount: 300, unitsCount: 1 },
   });
   assert.ok(payroll.ok(), await payroll.text());
   const salary = (await payroll.json()).salaryRecord;
   const payment = await ai("prepare_operation", { operation: "wage_pay", parameters: {
    targetRef: resource.label, params: { salaryId: salary.id }, input: { accountRef: account.code, amount: 300 },
   } });
   assert.ok(payment.ok(), await payment.text());
   const wage = (await payment.json()).confirmation;
   const paid = await ai("execute_action", { confirmationId: wage.confirmationId, confirmed: true, phrase: wage.requiredPhrase });
   assert.ok(paid.ok(), await paid.text());
   const wageFinance = (await (await page.request.get(`${base}/api/atelier/finance`)).json()).data;
   assert.equal(Number(wageFinance.accounts.find(row => row.id === account.id).balance), 10450);
  }
 }

 // Run chat through the actual browser, AI route, SDK and database. Only the
 // provider transport is substituted when a dedicated Gemini test key is absent.
 const profileNow = async () => (await (await page.request.get(`${base}/api/atelier/customers/${customerId}`)).json()).profile;
 const original = (await profileNow()).customer;
 const serviceTitle = "پیگیری آزمایشی مشتری";
 assert.equal((await profileNow()).schedule.some(item => item.title === serviceTitle), false);
 const taskProposal = await ai("prepare_operation", { operation: "customer_task_create", parameters: {
  targetRef: original.mobile, input: { title: serviceTitle, date: "2035-06-21T11:00:00+03:30" },
 } });
 assert.ok(taskProposal.ok(), await taskProposal.text());
 const task = (await taskProposal.json()).confirmation;
 assert.equal(task.comparison[0].after, serviceTitle);
 assert.equal((await profileNow()).schedule.some(item => item.title === serviceTitle), false);
 const taskDone = await ai("execute_action", { confirmationId: task.confirmationId, confirmed: true });
 assert.ok(taskDone.ok(), await taskDone.text());
 assert.equal((await profileNow()).schedule.some(item => item.title === serviceTitle), true);

 const readSettings = async () => (await (await page.request.get(`${base}/api/atelier/settings`)).json()).config;
 const configBefore = await readSettings();
 const settingProposal = await ai("prepare_operation", { operation: "settings_update", parameters: { input: { address: "نشانی آزمایشی آتلیه" } } });
 assert.ok(settingProposal.ok(), await settingProposal.text());
 const settingChange = (await settingProposal.json()).confirmation;
 assert.deepEqual(await readSettings(), configBefore);
 assert.equal(settingChange.comparison[0].after, "نشانی آزمایشی آتلیه");
 const settingDone = await ai("execute_action", { confirmationId: settingChange.confirmationId, confirmed: true });
 assert.ok(settingDone.ok(), await settingDone.text());
 const configAfter = await readSettings();
 assert.equal(configAfter.identity.address, "نشانی آزمایشی آتلیه");
 assert.deepEqual({ ...configAfter, identity: undefined }, { ...configBefore, identity: undefined });

 const duplicate = await page.request.post(`${base}/api/atelier/contracts`, { data: {
  idempotencyKey: crypto.randomUUID(), projectTypeId: settings.projectTypes[0].id,
  customerName: original.name, mobile: "09120000669", programDate: "2035-06-25T20:30:00Z",
  items: [{ title: "رکورد هم‌نام آزمایشی", unitPrice: 10000 }],
 } });
 assert.ok(duplicate.ok(), await duplicate.text());
 const ambiguous = await ai("prepare_operation", { operation: "customer_update", parameters: { targetRef: original.name, input: { city: "یزد" } } });
 assert.equal(ambiguous.status(), 409);
 assert.equal((await ambiguous.json()).code, "AI_RECORD_AMBIGUOUS");

 const providerStatus = page.waitForResponse(response => response.url().endsWith("/api/ai") && response.request().postDataJSON().action === "provider_status");
 await page.goto(`${base}/ai`);
 const providerResponse = await providerStatus;
 assert.ok(providerResponse.ok(), await providerResponse.text());
 const provider = (await providerResponse.json()).provider;
 assert.equal(provider.configured, true);
 assert.ok(["unverified", "connected", "authentication_failed", "temporarily_unavailable"].includes(provider.connection));
 const ask = async message => {
  const pending = page.waitForResponse(response => response.url().endsWith("/api/ai") && response.request().postDataJSON().action === "chat", { timeout: 85000 });
  await page.getByLabel("پرسش از دستیار").fill(message);
  await page.getByRole("button", { name: "ارسال", exact: true }).click();
  const answer = await pending;
  assert.ok(answer.ok(), await answer.text());
  return answer.json();
 };
 await page.route("**/api/ai", async route => {
  await route.fulfill({ status: 504, contentType: "text/html", body: "<html><h1>Private upstream details</h1></html>" });
 }, { times: 1 });
 await page.getByLabel("پرسش از دستیار").fill("آزمون قطعی درگاه");
 await page.getByRole("button", { name: "ارسال", exact: true }).click();
 await page.getByText(/سامانه موقتاً در دسترس نیست/).waitFor();
 assert.equal(await page.getByText(/Unexpected token|Private upstream details/).count(), 0);
 const analysis = await ask("یک پاسخ تحلیلی مختصر بر اساس آمار خلاصه بده. هیچ تغییری انجام نده.");
 assert.ok(analysis.reply);
 assert.equal(analysis.confirmation, undefined);
 const confirm = page.getByRole("button", { name: "تأیید و اعمال تغییرات", exact: true });
 for (const [field, value, message] of [
  ["name", "نام جدید تست", "برای مشتری با شماره 09120000666 فقط نام مشتری را دقیقاً به «نام جدید تست» تغییر بده."],
  ["mobile", "09120000667", "شماره همراه مشتری با شماره فعلی 09120000666 را به 09120000667 تغییر بده. فقط شماره همراه."],
 ]) {
  const customerBefore = (await profileNow()).customer;
  const prior = customerBefore[field];
  const { confirmation, reply, modelUsed } = await ask(message);
  assert.ok(confirmation, `Expected a proposal for the synthetic ${field} change from ${modelUsed}: ${reply}`);
  await confirm.waitFor();
  assert.equal(confirmation.targetId, customerId);
  assert.notEqual(confirmation.confirmationId, customerId);
  assert.deepEqual(confirmation.comparison.map(change => change.field), [field === "name" ? "نام مشتری" : "شماره همراه"]);
  assert.equal(confirmation.comparison[0].before, prior);
  assert.equal(confirmation.comparison[0].after, value);
  assert.equal((await profileNow()).customer[field], prior);
  await page.screenshot({ path: `/tmp/atelier-ai-confirmation-${field}.png` });
  const sent = page.waitForResponse(response => response.url().endsWith("/api/ai") && response.request().postDataJSON().action === "execute_action");
  if (field === "mobile") {
   await page.route("**/api/ai", async route => {
    const actual = await route.fetch();
    assert.ok(actual.ok());
    assert.equal((await actual.json()).outcome?.verified, true);
    await route.fulfill({ status: 502, contentType: "text/html", body: "<html>upstream closed</html>" });
   }, { times: 1 });
  }
  await confirm.click();
  const executed = await sent;
  assert.equal(executed.request().postDataJSON().confirmationId, confirmation.confirmationId);
  if (field === "mobile") {
   assert.equal(executed.status(), 502);
   const check = page.getByRole("button", { name: "استعلام وضعیت عملیات" });
   await check.waitFor();
   assert.equal(await confirm.isDisabled(), true);
   const checked = page.waitForResponse(response => response.url().endsWith("/api/ai") && response.request().postDataJSON().action === "operation_status");
   await check.click();
   const status = await checked;
   assert.equal(status.request().postDataJSON().confirmationId, confirmation.confirmationId);
   assert.equal((await status.json()).status, "verified");
  } else {
   assert.ok(executed.ok(), await executed.text());
   assert.equal((await executed.json()).outcome?.verified, true);
  }
  const customerAfter = (await profileNow()).customer;
  assert.equal(customerAfter[field], value);
  assert.equal(customerAfter.email, customerBefore.email);
  assert.equal(customerAfter[field === "name" ? "mobile" : "name"], customerBefore[field === "name" ? "mobile" : "name"]);
  const audit = await auditPool.query(
   "SELECT action FROM audit_logs WHERE entity_type='ai_operation' AND entity_id=$1",
   [confirmation.confirmationId],
  );
  assert.deepEqual(audit.rows.map(row => row.action).sort(), ["AI_OPERATION_PREPARED", "AI_OPERATION_STARTED", "AI_OPERATION_SUCCEEDED"]);
  const replay = await ai("execute_action", { confirmationId: confirmation.confirmationId, confirmed: true });
  assert.equal((await replay.json()).code, "AI_CONFIRMATION_ALREADY_EXECUTED");
  await confirm.waitFor({ state: "hidden" });
 }
 if (!liveGemini) assert.deepEqual(geminiCalls, ["draft_interpretation", "intent", "intent", "details", "details", "intent", "details"]);
 console.log(liveGemini ? "AI_BROWSER_PROVIDER=live_gemini" : "AI_BROWSER_PROVIDER=local_sdk_transport_fixture");

 await page.goto(`${base}/contracts`);
 await page.getByRole("button", { name: "قرارداد جدید", exact: true }).click();
 const dialog = page.locator(".app-modal");
 await dialog.locator("select").first().selectOption(settings.projectTypes[0].id);
 await dialog.getByLabel("شماره تماس اول", { exact: false }).fill("09120000667");
 const lookup = page.waitForResponse(response => response.url().includes("/api/studio/customers?search=09120000667"));
 await dialog.getByRole("button", { name: "بارگذاری پرونده با شماره تماس" }).click();
 const listing = await lookup;
 assert.ok(listing.ok(), await listing.text());
 assert.ok((await listing.json()).customers.some(customer => customer.id === customerId && customer.mobile === "09120000667"));
 await page.waitForFunction(() => Array.from(document.querySelectorAll(".app-modal input")).some(input => input.value === "ux-customer@example.com"));

 await page.goto(`${base}/finance`);
 await page.getByRole("heading", { name: "مالی و گزارش‌ها", exact: true }).waitFor();
 const recordReceipt = page.getByRole("button", { name: "ثبت دریافت", exact: true });
 await recordReceipt.waitFor();
 assert.equal(await recordReceipt.count(), 1);
 await recordReceipt.click();
 await page.getByLabel("نوع دریافت", { exact: true }).selectOption("manual");
 await page.getByText("مشخصات دریافت آزاد", { exact: true }).waitFor();

 await page.goto(`${base}/settings`);
 await page.getByRole("button", { name: "مدیریت سیستم", exact: true }).click();
 await page.getByRole("button", { name: "پشتیبان‌گیری", exact: true }).click();
 for (const name of ["ایجاد و دریافت نسخه پشتیبان", "بازیابی از فایل", "تاریخچه پشتیبان‌گیری و بازیابی"]) {
  await page.getByRole("heading", { name, exact: true }).waitFor();
 }
 await page.locator('input[type="file"]').setInputFiles({ name: "invalid.txt", mimeType: "text/plain", buffer: Buffer.from("invalid format") });
 await page.getByRole("alert").filter({ hasText: "یک فایل .dump" }).waitFor();

 await page.setViewportSize({ width: 390, height: 844 });
 await page.goto(`${base}/contracts/${id}`); await time.waitFor(); await time.click();
 assert.equal(await page.getByLabel("ساعت - ساعت", { exact: true }).isVisible(), true);
 assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
 await page.screenshot({ path: "/tmp/atelier-mobile-verified.png", fullPage: true });
 await page.goto(`${base}/appearance`); await Promise.all([page.waitForResponse(response => response.url().includes("/api/me/appearance") && response.request().method() === "PUT" && response.ok()), page.getByLabel("حالت نمایش").selectOption("dark")]);
 await page.reload(); assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
 await verifyOverviewTheme(page, "dark");
 await verifySectionRendering(page, "dark");

 const lifecycleDraft = await page.request.post(`${base}/api/atelier/contracts`, { data: {
  idempotencyKey: randomUUID(), projectTypeId: settings.projectTypes[0].id,
  customerName: "مشتری ساختگی گردش سند", mobile: "09120000668",
  programDate: "2035-06-22T09:00:00Z", items: [{ title: "خدمت ساختگی گردش سند", unitPrice: 10000 }],
 } });
 const lifecycleDraftBody = await lifecycleDraft.json();
 assert.ok(lifecycleDraft.ok(), JSON.stringify(lifecycleDraftBody));
 const lifecycleId = lifecycleDraftBody.contract.id;
 const lifecycleApproval = await page.request.post(`${base}/api/atelier/contracts/${lifecycleId}/approve`);
 const lifecycleApprovalBody = await lifecycleApproval.json();
 assert.ok(lifecycleApproval.ok(), JSON.stringify(lifecycleApprovalBody));
 assert.equal(lifecycleApprovalBody.contract.status, "signed");
 assert.ok(lifecycleApprovalBody.contract.invoiceId);
 const { rows: [priorOfficial] } = await auditPool.query(
  "SELECT contract_number,status,official_serial,official_snapshot FROM studio_contracts WHERE id=$1", [lifecycleId],
 );
 assert.ok(priorOfficial, "The synthetic contract used for lifecycle verification must exist");
 const amendmentPath = `/api/atelier/contracts/${lifecycleId}/amendment`;
 const unconfirmed = await page.request.post(`${base}${amendmentPath}`, { data: { action: "apply" } });
 assert.equal(unconfirmed.status(), 422);
 await page.goto(`${base}/contracts?status=%22approved%22`);
 const amendCard = page.locator("article").filter({ hasText: priorOfficial.contract_number });
 const contractSearch = page.getByPlaceholder("جستجو در قراردادها", { exact: true });
 await contractSearch.fill("۰۹۱۲۰۰۰۰۶۶۸");
 const contractSort = page.getByRole("combobox", { name: "مرتب‌سازی قراردادها", exact: true });
 const sortedContracts = page.waitForResponse(response => {
  const url = new URL(response.url());
  return url.pathname === "/api/atelier/contracts" && url.searchParams.get("sort") === "date_asc" &&
   url.searchParams.get("search") === "۰۹۱۲۰۰۰۰۶۶۸";
 });
 await contractSort.selectOption("date_asc");
 const sortedResponse = await sortedContracts;
 assert.ok(sortedResponse.ok(), await sortedResponse.text());
 const sortedBody = await sortedResponse.json();
 assert.equal(sortedBody.total, 1);
 assert.deepEqual(sortedBody.contracts.map(row => row.id), [lifecycleId]);
 await page.getByText("۱ قرارداد", { exact: true }).waitFor();

 await amendCard.getByRole("button", { name: "ویرایش قرارداد تأییدشده", exact: true }).click();
 const amendmentDialog = page.getByRole("dialog", { name: "ویرایش قرارداد تأییدشده", exact: true });
 await amendmentDialog.getByLabel("تعداد ردیف 1", { exact: true }).fill("۲");
 await amendmentDialog.getByLabel("قیمت واحد ردیف 1", { exact: true }).fill("۶۰۰۰");
 await amendmentDialog.getByLabel("دلیل اصلاح", { exact: true }).fill("آزمون ساختگی اصلاح قرارداد");
 await amendmentDialog.getByRole("button", { name: "پیش‌نمایش اصلاحیه", exact: true }).click();
 await amendmentDialog.getByText("مبلغ جدید", { exact: true }).waitFor();
 const submitAmendment = amendmentDialog.getByRole("button", { name: "ثبت اصلاحیه", exact: true });
 assert.ok(await submitAmendment.isDisabled(), "Saving an amendment requires explicit confirmation");
 await amendmentDialog.getByRole("checkbox", { name: "جزئیات اصلاحیه را خواندم و تأیید می‌کنم.", exact: true }).check();
 const savedAmendment = page.waitForResponse(response => response.url().endsWith(amendmentPath) && response.request().method() === "POST");
 await submitAmendment.click();
 const amendmentResult = await savedAmendment;
 assert.ok(amendmentResult.ok(), await amendmentResult.text());
 await amendmentDialog.waitFor({ state: "hidden" });
 const { rows: [amendedContract] } = await auditPool.query(
  "SELECT c.status,c.invoice_id,c.total_amount,i.grand_total,i.paid_amount FROM studio_contracts c JOIN invoices i ON i.id=c.invoice_id WHERE c.id=$1", [lifecycleId],
 );
 assert.deepEqual(amendedContract, {
  status: "signed", invoice_id: lifecycleApprovalBody.contract.invoiceId,
  total_amount: "12000.00", grand_total: "12000.00", paid_amount: "0.00",
 });
 await amendCard.getByRole("button", { name: "سوابق اصلاح قرارداد", exact: true }).click();
 const amendmentHistory = page.getByRole("dialog", { name: "سوابق اصلاح قرارداد", exact: true });
 await amendmentHistory.getByText("آزمون ساختگی اصلاح قرارداد", { exact: true }).waitFor();
 await amendmentHistory.getByText("اقلام فاکتور قبل و بعد", { exact: true }).click();
 assert.equal(await amendmentHistory.getByText("خدمت ساختگی گردش سند", { exact: false }).count(), 2);
 await amendmentHistory.getByRole("button", { name: "بستن", exact: true }).click();


 const historicalId = randomUUID();
 try {
  await auditPool.query(`
   INSERT INTO audit_logs (id,entity_type,entity_id,action,details)
   VALUES ($1,'studio_contract',$2,'ATELIER_OFFICIAL_PRESENTATION_CORRECTED',$3::jsonb)
  `, [historicalId,lifecycleId,JSON.stringify({
   schema:"atelier-official-revision-v1",serial:"9529",
   nextSnapshot:{templateVersion:"fardis-v1",customerName:"نسخهٔ تاریخی ساختگی"},
  })]);
  for (const [status, caption] of [["in_progress", "در حال اجرا"], ["completed", "تکمیل‌شده"]]) {
   const stateUpdate = await auditPool.query("UPDATE studio_contracts SET status=$2,official_serial=$3,official_snapshot=$4::jsonb WHERE id=$1", [
    lifecycleId,status,"9531",JSON.stringify({ templateVersion:"fardis-v1",customerName:"مشتری ساختگی گردش سند" }),
   ]);
   assert.equal(stateUpdate.rowCount, 1);
   await page.goto(`${base}/contracts?status=%22approved%22`);
   const card = page.locator("article").filter({ hasText: priorOfficial.contract_number });
   await card.getByText(caption, { exact: true }).waitFor();
   assert.equal(await card.getByRole("link", { name: "چاپ قرارداد رسمی A3" }).getAttribute("href"),
    `/api/atelier/contracts/${lifecycleId}/official`);
   assert.equal(await card.getByRole("button", { name: "اصلاح سریال رسمی" }).count(),0);
   await card.getByRole("button", { name: "تاریخچهٔ سند رسمی", exact: true }).click();
   const history = page.getByRole("dialog", { name: "تاریخچهٔ سند رسمی" });
   const revision = history.getByRole("link", { name: "مشاهده و چاپ نسخه" });
   await revision.waitFor();
   assert.equal(await revision.getAttribute("href"), `/api/atelier/contracts/${lifecycleId}/official?revision=${historicalId}`);
   await history.getByRole("button", { name: "بستن" }).click();
  }
 } finally {
  await auditPool.query("DELETE FROM audit_logs WHERE id=$1", [historicalId]);
  await auditPool.query("UPDATE studio_contracts SET status=$2,official_serial=$3,official_snapshot=$4::jsonb WHERE id=$1", [
   lifecycleId,priorOfficial.status,priorOfficial.official_serial,
   priorOfficial.official_snapshot == null ? null : JSON.stringify(priorOfficial.official_snapshot),
  ]);
 }

 const previousBrowserSession = await playwrightRequest.newContext({ storageState: await page.context().storageState() });
 try {
  const updatedPassword = `رمز مرورگر ساختگی ${randomUUID()}`;
  await page.goto(`${base}/settings`);
  await page.getByRole("button", { name: "امنیت حساب کاربری", exact: true }).click();
  const currentPassword = page.getByLabel("رمز عبور فعلی", { exact: true });
  const newPassword = page.getByLabel("رمز عبور جدید", { exact: true });
  const confirmation = page.getByLabel("تکرار رمز عبور جدید", { exact: true });
  await currentPassword.fill(process.env.UX_ADMIN_PASSWORD);
  await newPassword.fill(updatedPassword);
  await confirmation.fill(updatedPassword);
  await page.getByRole("button", { name: "نمایش رمز عبور جدید", exact: true }).click();
  assert.equal(await newPassword.getAttribute("type"), "text");
  await page.getByRole("button", { name: "نمایش رمز عبور جدید", exact: true }).click();
  assert.equal(await newPassword.getAttribute("type"), "password");
  await page.getByRole("button", { name: "ذخیره رمز عبور جدید", exact: true }).click();
  await page.waitForURL(/employee-login\?passwordChanged=1/);
  await page.getByRole("status").filter({ hasText: "رمز عبور با موفقیت تغییر کرد." }).waitFor();
  assert.equal((await previousBrowserSession.get(`${base}/api/auth/employee-me`)).status(), 401);
  await page.getByPlaceholder("نام کاربری یا شماره همراه").fill(process.env.UX_ADMIN_USERNAME);
  await page.locator('input[type="password"]').fill(updatedPassword);
  await page.getByRole("button", { name: "ورود به حساب کاربری" }).click();
  await page.waitForURL(`${base}/dashboard`);
 } finally {
  await previousBrowserSession.dispose();
 }
 assert.deepEqual(errors, []);
 console.log("UX browser smoke passed: authentication return URL, appearance persistence, contract deep links, time save/refresh, history and 390px mobile picker.");
} finally {
 await browser.close();
 await auditPool.end();
 if (fixture) await new Promise(resolve => fixture.close(resolve));
}
