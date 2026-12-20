// Run on the offline owner's workstation, never on a web host.
import {readFile,stat} from "node:fs/promises";
import {createPrivateKey,createPublicKey,sign} from "node:crypto";
import {certificate,spki} from "../src/lib/offlineTrust.ts";
import {digest} from "../src/lib/offlinePackage.ts";
const [key,file,atelier,pin]=process.argv.slice(2);
if(process.env.CI || (await stat(key)).mode & 0o077) throw Error("owner-only key required");
const request=JSON.parse(await readFile(file,"utf8"));
const der=spki(createPublicKey(request.publicPem));
if(!/^ws-[a-z][a-z0-9-]{1,39}$/.test(atelier)||request.atelier!==atelier||digest(der)!==pin||request.fingerprint!==pin)throw Error("Check independent fingerprint and atelier");
const root=createPrivateKey(await readFile(key));
const body=Buffer.concat([Buffer.from("HEKROOT1"+atelier),der]);
const cert=Buffer.concat([body,sign(null,body,root)]);
certificate(cert,createPublicKey(root));
console.log(cert.toString("base64"));
