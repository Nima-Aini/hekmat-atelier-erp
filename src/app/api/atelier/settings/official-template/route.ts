import { NextResponse } from "next/server";
import { officialPageUploadLimit } from "@/lib/officialReadiness";
import { ApiError, apiError } from "@/lib/apiError";
import { requirePermission } from "@/services/access";
import { readOfficialReadiness, saveOfficialTemplate, saveOfficialTemplatePage } from "@/services/studio/officialTemplate";

const headers = { "Cache-Control":"private, no-store" };

async function boundedBody(req: Request,max: number) {
  const declared=Number(req.headers.get("content-length"));
  if(declared>max) throw new ApiError(413,"حجم این فایل برای سرور زیاد است.");
  const reader=req.body?.getReader();
  if(!reader) throw new ApiError(422,"فایل دریافت نشد.");
  const chunks: Uint8Array[]=[];let size=0;
  try {
    while(true){
      const {done,value}=await reader.read();if(done)break;
      size+=value.length;
      if(size>max){await reader.cancel();throw new ApiError(413,"حجم این فایل برای سرور زیاد است.");}
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
  if(!size) throw new ApiError(422,"فایل دریافت نشد.");
  return Buffer.concat(chunks,size);
}

export async function GET() {
  try {
    await requirePermission("admin.settings");
    return NextResponse.json({success:true,...await readOfficialReadiness()},{headers});
  } catch(e) { return apiError(e,"وضعیت قالب رسمی"); }
}

export async function POST(req: Request) {
  try {
    const actor=await requirePermission("admin.settings");
    const page = new URL(req.url).searchParams.get("page");
    if (page === "1" || page === "2") {
      if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "image/jpeg") {
        throw new ApiError(415, "فایل اصلی صفحه را با فرمت JPEG انتخاب کنید.");
      }
      const bytes=await boundedBody(req,officialPageUploadLimit);
      if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
        throw new ApiError(422, "فایل JPEG این صفحه ناقص یا خراب است.");
      }
      await saveOfficialTemplatePage(actor,page === "1" ? 1 : 2,bytes);
    } else {
      // Retain compatibility for existing internal admin clients, but the settings UI sends one page at a time.
      const contentType=req.headers.get("content-type") || "";
      if(!contentType.startsWith("multipart/form-data;")) throw new ApiError(422,"شمارهٔ صفحهٔ قالب را مشخص کنید.");
      const body=await new Response(new Uint8Array(await boundedBody(req,2_500_000)),{headers:{"content-type":contentType}}).formData();
      const [a,b]=["first","second"].map(key=>body.get(key));
      if(!(a instanceof File)||!(b instanceof File))throw new ApiError(422,"هر دو صفحهٔ JPEG را به ترتیب انتخاب کنید.");
      await saveOfficialTemplate(actor,[Buffer.from(await a.arrayBuffer()),Buffer.from(await b.arrayBuffer())]);
    }
    return NextResponse.json({success:true,...await readOfficialReadiness()},{headers});
  } catch(e) { return apiError(e,"نصب قالب رسمی"); }
}
