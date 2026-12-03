import { NextResponse } from "next/server";
import { ApiError, apiError } from "@/lib/apiError";
import { requirePermission } from "@/services/access";
import { readOfficialTemplate, saveOfficialTemplate } from "@/services/studio/officialTemplate";

export async function GET() {
  try {
    await requirePermission("admin.settings");
    const installed = await readOfficialTemplate().then(()=>true).catch(()=>false);
    return NextResponse.json({success:true,installed},{headers:{"Cache-Control":"private, no-store"}});
  } catch(e) { return apiError(e,"وضعیت قالب رسمی"); }
}
export async function POST(req: Request) {
  try {
    const actor=await requirePermission("admin.settings");
    const size = Number(req.headers.get("content-length"));
    if (!(size > 0 && size <= 3_000_000)) throw new ApiError(413,"حجم درخواست نصب قالب معتبر نیست.");
    const body=await req.formData();
    const [a,b]=["first","second"].map(key=>body.get(key));
    if (!(a instanceof File) || !(b instanceof File) || a.size + b.size > 2_500_000) throw new ApiError(422,"هر دو صفحهٔ JPEG را به ترتیب انتخاب کنید.");
    const [one,two] = await Promise.all([a.arrayBuffer(),b.arrayBuffer()]);
    const result=await saveOfficialTemplate(actor,[Buffer.from(one),Buffer.from(two)]);
    return NextResponse.json({success:true,...result});
  } catch(e) { return apiError(e,"نصب قالب رسمی"); }
}
