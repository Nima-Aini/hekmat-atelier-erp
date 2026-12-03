import { officialInputs, persianDigits, type OfficialValues } from "./officialContract";

// Measured against the original 1451×2048 two-page template, not redrawn terms.
type Slot = readonly [key: string, left: number, top: number, width: number, lines?: number];
const page1: Slot[] = [
  ["serial",430,152,145], ["license",430,191,145], ["contractDate",430,229,145],
  ["studioName",848,559,225], ["studioManager",547,559,210], ["studioContact",87,559,328],
  ["customerName",594,604,329], ["customerAddress",87,604,426], ["customerMobile",838,645,444],
  ["eventDay",929,766,187], ["eventDate",781,766,142], ["eventType",551,766,145], ["eventStart",354,766,129], ["eventEnd",207,766,94],
  ["weddingDay",929,808,163], ["weddingDate",781,808,142], ["weddingType",551,808,145], ["weddingStart",354,808,129], ["weddingEnd",207,808,94],
  ["eventVenue",88,851,985], ["relativeAddress",704,895,423], ["relativeLandline",375,895,256], ["relativeMobile",89,895,201],
  ["videoEvent",91,941,790], ["cameraFormat",821,1009,367], ["cameraCount",488,1009,196], ["outputFormat",89,1009,291],
  ["extras",89,1050,1095,3], ["videoNumber",151,1182,261],
  ["photoOrder",88,1242,721], ["photoDetails",89,1294,1249,2], ["photoNumber",151,1354,275],
  ["videoWords",484,1403,282], ["videoNumber",154,1403,257], ["photoWords",484,1451,282], ["photoNumber",154,1451,257],
  ["totalWords",484,1500,574], ["totalNumber",154,1500,257],
  ["firstWords",665,1583,220], ["firstNumber",487,1583,101], ["firstMethod",243,1583,135], ["firstDate",89,1589,115],
  ["secondWords",646,1634,210], ["secondNumber",470,1634,97], ["secondMethod",238,1634,125], ["secondDate",89,1638,115],
  ["balanceWords",830,1689,283], ["balanceNumber",545,1689,190], ["balanceReference",236,1689,137], ["balanceDate",88,1689,108],
  ["overtimeNumber",139,1791,1130],
];
const page2: Slot[] = [
  ["contractDate2",600,1528,142], ["deliveryDate",994,1756,246], ["deliveryDetails",115,1802,1232,2],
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
function check(){const problems=slots.filter(fit); const labels=[...new Set(problems.map(el=>el.getAttribute('aria-label')))];const text=labels.length?'متن این فیلدها در قالب جا نمی‌شود: '+labels.join('، ')+'. متن اختیاری را می‌توانید در همین پیش‌نمایش کوتاه یا خالی کنید. برای سایر موارد، نسخهٔ ثبت‌شده را بررسی کنید.':'';document.querySelector('#warning').textContent=text;return !problems.length;}
function scale(){let width=window.innerWidth-24;let ratio=Math.min(1,width/1451);for(const p of paper){p.parentElement.style.width=1451*ratio+'px';p.parentElement.style.height=2048*ratio+'px';p.style.transform='scale('+ratio+')';}}
function download(){if(!check())return;const root=document.documentElement.cloneNode(true);const blob=new Blob(['<!doctype html>',root.outerHTML],{type:'text/html;charset=utf-8'});const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download=document.body.dataset.filename;link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);}
for(const id of ['print','pdf'])document.querySelector('#'+id).onclick=()=>{if(check())window.print();};
document.querySelector('#download').onclick=download;
document.addEventListener('input',e=>{if(e.target.matches('.slot'))check();});
for(const el of slots)if(el.isContentEditable)el.addEventListener('paste',e=>{e.preventDefault();document.execCommand('insertText',false,e.clipboardData.getData('text/plain'));});
window.addEventListener('resize',scale);window.addEventListener('beforeprint',check);scale();document.fonts.ready.then(check);
`;

export function renderOfficialContract(snapshot: OfficialValues, serial: string, images: readonly [string, string], contractId?: string) {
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
  const page = (i: 0|1, slots: Slot[]) => `<div class="frame"><section class="paper" aria-label="صفحه ${i+1}"><img src="data:image/jpeg;base64,${images[i]}" alt="" />
${i===0 ? [["eventDate",778,782],["weddingDate",782,823]].filter(([key])=>values[String(key)]).map(([,x,y])=>'<span class="date-mask" style="'+box(Number(x),Number(y),163,24)+'"></span>').join("")+ticks.filter(([key])=>enabled[key]).map(([,x,y])=>`<span class="tick" style="${box(x,y,24,24)}">✓</span>`).join("") : '<span class="date-mask" style="'+box(600,1534,143,25)+'"></span>'}
${slots.map(([key,x,y,w,lines=1])=>`<span data-field="${key}" ${/(Number|Words)$/.test(key) ? "data-money" : ""} aria-label="${safe(slotLabels[key] ?? slotLabels[key.replace(/Number$|Words$/, "")] ?? key)}" class="slot${lines>1?" multi":""}" ${editableOptionalSlots.has(key)&&values[key]?'contenteditable="plaintext-only" tabindex="0"':''} style="${box(x,y-5,w,lines===1?36:lines*39)}">${safe(persianDigits(values[key] ?? ""))}</span>`).join("")}</section></div>`;
  return `<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>چاپ قرارداد رسمی ${safe(persianDigits(serial))}</title>
<style>@page{size:A3 portrait;margin:0}*{box-sizing:border-box}body{margin:0;color:#141729;background:#e8ebee;font-family:Tahoma,'Noto Sans Arabic',Arial,sans-serif}.toolbar{background:#fff;margin:12px auto;padding:10px;display:flex;flex-wrap:wrap;gap:12px;align-items:center;width:min(96vw,1000px)}button{cursor:pointer;padding:7px}.frame{position:relative;margin:12px auto}.paper{position:absolute;width:1451px;height:2048px;top:0;left:0;transform-origin:top left;overflow:hidden}.paper img{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}.slot{position:absolute;color:#112348;font-weight:600;white-space:nowrap;line-height:calc(36 * var(--u));overflow:hidden;text-align:right;padding-inline:calc(3 * var(--u));font-size:calc(var(--f,24) * var(--u))}.slot.multi{white-space:pre-wrap;overflow-wrap:anywhere;line-height:calc(39 * var(--u))}.slot[contenteditable]:focus{background:#eff7ff;outline:2px solid #536988}.slot.over{outline:2px solid #b71325}.paper{--u:1px;--v:1px}.slot,.date-mask,.tick{position:absolute;left:calc(var(--x)*var(--u));top:calc(var(--y)*var(--v));width:calc(var(--w)*var(--u));height:calc(var(--h)*var(--v))}.date-mask{background:#fff}.tick{font-size:calc(24 * var(--u));line-height:calc(24 * var(--v));text-align:center;color:#14264c}
@media print{body{background:white;-webkit-print-color-adjust:exact;print-color-adjust:exact}.toolbar{display:none!important}.frame{width:297mm!important;height:420mm!important;overflow:hidden;margin:0;break-inside:avoid;break-after:page}.frame:last-child{break-after:auto}.paper{transform:none!important;width:297mm;height:420mm;--u:calc(297mm / 1451);--v:calc(420mm / 2048)}.slot{outline:none!important}}
</style><body data-filename="hekmat-contract-${safe(serial)}-editable.html"><div class="toolbar"><button id="print" type="button">چاپ قرارداد رسمی A3</button><button id="pdf" type="button">ذخیره PDF</button><span>برای PDF، گزینهٔ ذخیره به‌صورت PDF را در پنجرهٔ چاپ انتخاب کنید.</span><button id="download" type="button">ذخیرهٔ نسخهٔ قابل ویرایش</button><span>می‌توانید نشانی‌ها و توضیحات اختیاری را برای همین چاپ کوتاه یا خالی کنید.</span>${snapshot.printWarnings && contractId ? `<a href="/finance?contract=${encodeURIComponent(contractId)}" target="_blank" rel="noopener noreferrer">مشاهدهٔ برنامهٔ واقعی پرداخت</a>` : ""}${snapshot.printWarnings ? `<p role="status">${safe(snapshot.printWarnings).replace(/\n/g, "<br>")}</p>` : ""}<strong id="warning" role="alert"></strong></div>
${page(0,page1)}${page(1,page2)}<script>${fitScript}</script></body></html>`;
}
