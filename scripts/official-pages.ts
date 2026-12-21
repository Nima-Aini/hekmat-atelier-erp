import {createHash,randomUUID} from "node:crypto";
import {lstat,readFile,link,realpath,writeFile,unlink} from "node:fs/promises";
import {join} from "node:path";

// Executed by the unprivileged slot, never as the coordinator.
const hashes=["3c51ccb58ffdbf34259162c42ff9b20f58f82351ba51bb31bc12e66566dc84d9","35979479fa4f22bc69f1098e156eda42f4844a24db2c5c791d2f6e7f1cb8cec7"];
export async function provisionPages(dir:string, source="/opt/hekmat/official-v1"){
  if(await realpath(dir)!==dir)throw Error("template path");
  async function page(file:string,i:number){
    const s=await lstat(file);
    if(!s.isFile()||s.size>2500000)throw Error("template file");
    const bytes=await readFile(file);
    if(createHash("sha256").update(bytes).digest("hex")!==hashes[i])throw Error("template identity");
    return bytes;
  }
  const copies: Array<[string,Buffer,number]>=[];
  for(const [i,name] of ["1.jpg","2.jpg"].entries()){
    const dest=join(dir,name);
    try{await page(dest,i)}catch(e){
      if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;
      copies.push([dest,await page(join(source,name),i),i]);
    }
  }
  for(const [dest,bytes,i] of copies){
    const tmp=join(dir,"."+randomUUID());
    await writeFile(tmp,bytes,{flag:"wx",mode:0o600,flush:true});
    try {await link(tmp,dest)}catch(e){if((e as NodeJS.ErrnoException).code!=="EEXIST")throw e}
    finally{await unlink(tmp)}
    await page(dest,i);
  }
}
