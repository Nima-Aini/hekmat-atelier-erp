import { officialInputs, persianDigits, type OfficialValues } from "./officialContract";

// Measured against the original 1451×2048 two-page template, not redrawn terms.
type Slot = readonly [key: string, left: number, top: number, width: number, lines?: number];
const page1: Slot[] = [
  ["serial",112,150,168], ["license",112,188,168], ["contractDate",112,228,168],
  ["studioName",848,561,225], ["studioManager",547,561,210], ["studioContact",87,561,328],
  ["customerName",594,604,329], ["customerAddress",87,604,426], ["customerMobile",838,648,444],
  ["eventDay",929,774,187], ["eventDate",781,775,142], ["eventType",500,774,178], ["eventStart",354,774,129], ["eventEnd",207,774,94],
  ["weddingDay",929,820,163], ["weddingDate",781,821,142], ["weddingType",500,820,178], ["weddingStart",354,820,129], ["weddingEnd",207,820,94],
  ["eventVenue",88,862,993], ["relativeAddress",704,908,423], ["relativeLandline",375,908,240], ["relativeMobile",89,908,201],
  ["videoEvent",91,957,790], ["cameraFormat",821,1013,367], ["cameraCount",466,1013,198], ["outputFormat",89,1013,291],
  ["extras",89,1060,1095,3], ["videoNumber",151,1181,261],
  ["photoOrder",88,1244,721], ["photoDetails",89,1291,1249,2], ["photoNumber",151,1348,275],
  ["videoWords",484,1399,282], ["videoNumber",154,1399,257], ["photoWords",484,1462,282], ["photoNumber",154,1462,257],
  ["totalWords",484,1517,574], ["totalNumber",154,1517,257],
  ["firstWords",665,1587,220], ["firstNumber",487,1587,101], ["firstMethod",243,1587,135], ["firstDate",89,1587,115],
  ["secondWords",646,1641,210], ["secondNumber",470,1641,97], ["secondMethod",238,1641,125], ["secondDate",89,1641,115],
  ["balanceWords",830,1690,283], ["balanceNumber",545,1690,190], ["balanceReference",236,1690,137], ["balanceDate",88,1690,108],
  ["overtimeNumber",139,1779,1130],
];
const page2: Slot[] = [
  // The original artwork prints ۱۳ and the dividers below this closing-date line.
  ["contractDate2",607,1510,139], ["deliveryDate",994,1751,246], ["deliveryDetails",115,1797,1232,2],
];
const ticks = [
  ["photo",1026,699], ["video",881,699],
  ["videoWoman",1051,972], ["videoMan",988,972], ["photoWoman",1081,1256], ["photoMan",1016,1256],
] as const;
const safe = (s: string) => s.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
const box = (x:number,y:number,w:number,h:number) => `--x:${x};--y:${y};--w:${w};--h:${h}`;
const slotLabels: Record<string, string> = {
  ...Object.fromEntries(officialInputs),
  license: "شماره پروانه کسب", contractDate: "تاریخ قرارداد", contractDate2: "تاریخ قرارداد",
  studioName: "نام آتلیه", studioContact: "نشانی و شماره تماس آتلیه",
  customerName: "نام مشتری", customerAddress: "آدرس مشتری", customerMobile: "شماره تماس مشتری",
  eventDay: "روز مراسم", eventDate: "تاریخ مراسم", eventStart: "شروع مراسم", eventVenue: "محل مراسم",
  weddingDay: "روز عروسی", deliveryDate: "تاریخ تعهد تحویل", serial: "شمارهٔ رسمی",
  total: "مبلغ قرارداد", first: "پیش‌پرداخت اول", second: "پیش‌پرداخت دوم", balance: "مانده قرارداد",
  photo: "مبلغ عکاسی", video: "مبلغ تصویربرداری", overtime: "هزینه اضافه‌کاری",
  firstDate: "تاریخ پیش‌پرداخت اول", secondDate: "تاریخ پیش‌پرداخت دوم", balanceDate: "تاریخ مانده",
};
const editableOptionalSlots = new Set(["customerAddress", "relativeAddress", "extras", "deliveryDetails"]);
const fitScript = `
const paper=[...document.querySelectorAll('.paper')], slots=[...document.querySelectorAll('.slot')];
function fit(el){let size=24;const minimum=el.matches('[data-money]')?11:15;el.style.setProperty('--f',String(size));while(size>minimum&&(el.scrollWidth>el.clientWidth+1||el.scrollHeight>el.clientHeight+1)){el.style.setProperty('--f',String(--size));}
const bad=el.scrollWidth>el.clientWidth+1||el.scrollHeight>el.clientHeight+1;el.classList.toggle('over',bad);return bad;}
function check(){const problems=slots.filter(fit); const labels=[...new Set(problems.map(el=>el.getAttribute('aria-label')))];const guidance=document.body.dataset.readOnly?' برای اصلاح، نسخهٔ ثبت‌شده را در سامانه بررسی کنید.':' متن اختیاری را می‌توانید در همین پیش‌نمایش کوتاه یا خالی کنید. برای سایر موارد، نسخهٔ ثبت‌شده را بررسی کنید.';const text=labels.length?'متن این فیلدها در قالب جا نمی‌شود: '+labels.join('، ')+'.'+guidance:'';document.querySelector('#warning').textContent=text;return !problems.length;}
function scale(){let width=window.innerWidth-24;let ratio=Math.min(1,width/1451);for(const p of paper){p.parentElement.style.width=1451*ratio+'px';p.parentElement.style.height=2048*ratio+'px';p.style.transform='scale('+ratio+')';}}
function download(){if(!check())return;const root=document.documentElement.cloneNode(true);const blob=new Blob(['<!doctype html>',root.outerHTML],{type:'text/html;charset=utf-8'});const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download=document.body.dataset.filename;link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);}
for(const id of ['print','pdf'])document.querySelector('#'+id).onclick=()=>{if(check())window.print();};
const downloadButton=document.querySelector('#download');if(downloadButton)downloadButton.onclick=download;
document.addEventListener('input',e=>{if(e.target.matches('.slot'))check();});
for(const el of slots)if(el.isContentEditable)el.addEventListener('paste',e=>{e.preventDefault();document.execCommand('insertText',false,e.clipboardData.getData('text/plain'));});
window.addEventListener('resize',scale);window.addEventListener('beforeprint',check);scale();document.fonts.ready.then(check);
`;

const offlinePolicy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'";

export function renderOfflineOfficialContract(snapshot: OfficialValues, serial: string, images: readonly [string, string]) {
  if (snapshot.templateVersion !== "fardis-v1" || !/^\d{4}$/.test(serial) || images.length !== 2 ||
    [...images].some(image => typeof image !== "string" || image.length > 3_333_336 ||
      image.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image))) {
    throw new Error("Unsupported structured official print data");
  }
  return renderContract(snapshot, serial, images, true);
}

export function renderOfficialContract(snapshot: OfficialValues, serial: string, images: readonly [string, string], contractId?: string) {
  return renderContract(snapshot, serial, images, false, contractId);
}

function renderContract(snapshot: OfficialValues, serial: string, images: readonly [string, string], readOnly: boolean, contractId?: string) {
  const values: OfficialValues = {
    ...snapshot, serial, contractDate2:snapshot.contractDate,
    balanceReference: snapshot.balanceReference ?? "",
  };
  const enabled = {
    photo: Boolean(snapshot.photoStaff || snapshot.photoOrder || snapshot.photoDetails || snapshot.photoNumber),
    video: Boolean(snapshot.videoStaff || snapshot.videoEvent || snapshot.cameraFormat || snapshot.videoNumber),
    videoWoman: snapshot.videoStaff === "خانم", videoMan: snapshot.videoStaff === "آقا",
    photoWoman: snapshot.photoStaff === "خانم", photoMan: snapshot.photoStaff === "آقا",
  };
  // Page 1 already prints "14" and both dividers. Fill the three blank
  // cells without covering any of the original artwork.
  const ceremonyDate = (key: string, top: number, value: string) => {
    const date = /^۱۴([۰-۹]{2})[/-]([۰-۹]{2})[/-]([۰-۹]{2})$/.exec(value);
    if (!date) return null;
    const cells = [[799, 36], [850, 35], [895, 43]] as const;
    return `<span class="ceremony-date" data-field="${key}" aria-label="${safe(value)}">${cells.map(([left,width], index) =>
      `<span class="slot date-part" aria-hidden="true" style="${box(left,top,width,36)}">${date[index+1]}</span>`
    ).join("")}</span>`;
  };
  const page = (i: 0|1, slots: Slot[]) => `<div class="frame"><section class="paper" aria-label="صفحه ${i+1}"><img src="data:image/jpeg;base64,${images[i]}" alt="" />
${i===0 ? ticks.filter(([key])=>enabled[key]).map(([,x,y])=>`<span class="tick" style="${box(x,y,24,24)}">✓</span>`).join("") : ""}
${slots.map(([key,x,y,w,lines=1])=>((key==="eventDate"||key==="weddingDate") ? ceremonyDate(key,y,persianDigits(values[key] ?? "")) : null) ?? `<span data-field="${key}" ${/(Number|Words)$/.test(key) ? "data-money" : ""} aria-label="${safe(slotLabels[key] ?? slotLabels[key.replace(/Number$|Words$/, "")] ?? key)}" class="slot${lines>1?" multi":""}" ${!readOnly&&editableOptionalSlots.has(key)&&values[key]?'contenteditable="plaintext-only" tabindex="0"':''} style="${box(x,(key==="eventDate"||key==="weddingDate") ? y-22 : y,w,lines===1?36:lines*39)}">${safe(persianDigits(values[key] ?? ""))}</span>`).join("")}</section></div>`;
  return `<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8">${readOnly ? `<meta http-equiv="Content-Security-Policy" content="${offlinePolicy}">` : ""}<meta name="viewport" content="width=device-width, initial-scale=1"><title>چاپ قرارداد رسمی ${safe(persianDigits(serial))}</title>
<style>@page{size:A3 portrait;margin:0}*{box-sizing:border-box}body{margin:0;color:#141729;background:#e8ebee;font-family:Tahoma,'Noto Sans Arabic',Arial,sans-serif}.toolbar{background:#fff;margin:12px auto;padding:10px;display:flex;flex-wrap:wrap;gap:12px;align-items:center;width:min(96vw,1000px)}button{cursor:pointer;padding:7px}.frame{position:relative;margin:12px auto}.paper{position:absolute;width:1451px;height:2048px;top:0;left:0;transform-origin:top left;overflow:hidden}.paper img{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}.slot{position:absolute;color:#112348;font-weight:600;white-space:nowrap;line-height:calc(36 * var(--u));overflow:hidden;text-align:right;padding-inline:calc(3 * var(--u));font-size:calc(var(--f,24) * var(--u))}.slot.multi{white-space:pre-wrap;overflow-wrap:anywhere;line-height:calc(39 * var(--u))}.slot[contenteditable]:focus{background:#eff7ff;outline:2px solid #536988}.slot.over{outline:2px solid #b71325}.paper{--u:1px;--v:1px}.slot,.tick{position:absolute;left:calc(var(--x)*var(--u));top:calc(var(--y)*var(--v));width:calc(var(--w)*var(--u));height:calc(var(--h)*var(--v))}.slot[data-field="serial"]{color:#b00020}.slot.date-part{text-align:center}.slot[data-field="contractDate2"]{text-align:center}.tick{font-size:calc(24 * var(--u));line-height:calc(24 * var(--v));text-align:center;color:#14264c}
@media print{body{background:white;-webkit-print-color-adjust:exact;print-color-adjust:exact}.toolbar{display:none!important}.frame{width:297mm!important;height:420mm!important;overflow:hidden;margin:0;break-inside:avoid;break-after:page}.frame:last-child{break-after:auto}.paper{transform:none!important;width:297mm;height:420mm;--u:calc(297mm / 1451);--v:calc(420mm / 2048)}.slot{outline:none!important}}
</style><body ${readOnly ? 'data-read-only="true"' : `data-filename="hekmat-contract-${safe(serial)}-editable.html"`}><div class="toolbar"><button id="print" type="button">چاپ قرارداد رسمی A3</button><button id="pdf" type="button">ذخیره PDF</button><span>برای PDF، گزینهٔ ذخیره به‌صورت PDF را در پنجرهٔ چاپ انتخاب کنید.</span>${readOnly ? "" : '<button id="download" type="button">ذخیرهٔ نسخهٔ قابل ویرایش</button><span>می‌توانید نشانی‌ها و توضیحات اختیاری را برای همین چاپ کوتاه یا خالی کنید.</span>'}${!readOnly && snapshot.printWarnings && contractId ? `<a href="/finance?contract=${encodeURIComponent(contractId)}" target="_blank" rel="noopener noreferrer">مشاهدهٔ برنامهٔ واقعی پرداخت</a>` : ""}${snapshot.printWarnings ? `<p role="status">${safe(snapshot.printWarnings).replace(/\n/g, "<br>")}</p>` : ""}<strong id="warning" role="alert"></strong></div>
${page(0,page1)}${page(1,page2)}<script>${fitScript}</script></body></html>`;
}
