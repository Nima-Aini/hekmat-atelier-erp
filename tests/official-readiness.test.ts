import { describe, expect, it } from "vitest";
import { describeOfficialReadiness, readOfficialResponse } from "@/lib/officialReadiness";

const config = {
  identity:{name:"آتلیه",address:"فردیس",phone:"02600000000",officialManager:"مدیر",officialLicense:"۱۱۲۲"},
  contract:{officialStart:"۰۰۱۷",officialEnd:"۰۰۱۹"},
};
describe("official print setup verification",()=>{
  it("only reports ready when both pages and all saved settings are verified",()=>{
    expect(describeOfficialReadiness(config,{one:true,two:false},3)).toMatchObject({
      installed:false,ready:false,pages:{one:true,two:false},problems:["صفحهٔ دوم قالب هنوز تأیید نشده است."],
    });
    expect(describeOfficialReadiness(config,{one:true,two:true},3)).toMatchObject({
      installed:true,ready:true,range:{start:"0017",end:"0019"},problems:[],
    });
    expect(describeOfficialReadiness(config,{one:true,two:true},0)).toMatchObject({ready:false,available:0});
    expect(describeOfficialReadiness({...config,contract:{}},{one:true,two:true},null)).toMatchObject({ready:false,range:null});
    expect(describeOfficialReadiness({...config,identity:{name:"آتلیه"}},{one:true,two:true},3)).toMatchObject({ready:false,missingIdentity:["آدرس","تلفن","نام مدیر","شماره پروانه کسب"]});
  });
  it("explains gateway HTML errors and auth failures instead of showing silence or a JSON parse error",async()=>{
    await expect(readOfficialResponse(new Response("<html>nginx</html>",{status:413}))).rejects.toThrow("حجم این عکس");
    await expect(readOfficialResponse(new Response("<html>sign in</html>",{status:401}))).rejects.toThrow("دوباره با حساب مدیر وارد شوید");
    await expect(readOfficialResponse(Response.json({success:false,error:"ترتیب اشتباه است"},{status:422}))).rejects.toThrow("ترتیب اشتباه است");
    await expect(readOfficialResponse(Response.json({success:true,ready:false}))).resolves.toMatchObject({ready:false});
  });
});
