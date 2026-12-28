import test from "node:test";
import assert from "node:assert/strict";
import {fresh} from "../../src/lib/offlineProof.mjs";
const binding={id:"test-a",generation:"a".repeat(32),slot:1,fingerprint:"b".repeat(64)};
const boot="12345678-1234-1234-1234-123456789012",time=Date.now(),h=3600000;
const receipt={...binding,boot,verifiedAt:time,sha256:"c".repeat(64)};
test("retry before expiration without extending maximum age",()=>{
 assert(fresh(receipt,binding,boot,time,time+30*h-1,30));
 assert(!fresh(receipt,binding,boot,time,time+30*h,30));
 assert(fresh(receipt,binding,boot,time,time+36*h-1));
 assert(!fresh(receipt,binding,boot,time,time+36*h,48));
});
test("reject replay, wrong tenant, boot, slot, generation, fingerprint, metadata and touch",()=>{
 for(const delta of [{id:"test-b"},{slot:2},{boot:""},{generation:"b".repeat(32)},{fingerprint:"a".repeat(64)},{verifiedAt:time+1},{sha256:""}])
   assert(!fresh({...receipt,...delta},binding,boot,time,time));
 assert(!fresh(receipt,binding,boot,time+10000,time+10000));
 assert(!fresh(boot,binding,boot,time,time));
});
