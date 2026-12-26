import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import ts from "typescript";
const source=readFileSync(new URL("../src/hooks/unpaidCount.ts",import.meta.url),"utf8");
const mod={exports:{}};
runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module:mod,exports:mod.exports});
const {createUnpaidCountReader,UNPAID_COUNT_QUERY}=mod.exports;
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(){
 let token="A";const requests=[],published=[];
 const reader=createUnpaidCountReader({token:()=>token,read:()=>new Promise((resolve,reject)=>requests.push({resolve,reject})),publish:value=>published.push({...value})});
 return {reader,requests,published,setToken:v=>token=v,last:()=>published.at(-1)};
}
test("unfiltered server count, not the page length, is persistent until a successful confirmation",async()=>{
 assert.equal(UNPAID_COUNT_QUERY,"?offset=0&limit=1&settlement_status=outstanding&settlement_status=partially_paid");
 const f=fixture();let read=f.reader.refresh();f.requests[0].resolve({total:73,items:[]});await read;
 assert.deepEqual(f.last(),{count:73,stale:false});
 read=f.reader.refresh();f.requests[1].reject(new Error("offline"));await read;
 assert.deepEqual(f.last(),{count:73,stale:true});
 read=f.reader.refresh();f.requests[2].resolve({total:-1});await read;
 assert.deepEqual(f.last(),{count:73,stale:true});
 read=f.reader.refresh();f.requests[3].resolve({total:0});await read;
 assert.deepEqual(f.last(),{count:0,stale:false});
});
test("coalesced invalidation disregards superseded response and only latest verified result clears",async()=>{
 const f=fixture();const read=f.reader.refresh();await f.reader.refresh();await f.reader.refresh();
 f.requests[0].resolve({total:0});await read;await tick();
 assert.deepEqual(f.last(),{count:null,stale:true});assert.equal(f.requests.length,2);
 f.requests[1].resolve({total:2});await tick();assert.deepEqual(f.last(),{count:2,stale:false});
 f.reader.markStale();assert.deepEqual(f.last(),{count:2,stale:true});
});
test("auth switch and disposal prevent old-account responses",async()=>{
 const f=fixture();const read=f.reader.refresh();f.setToken("B");f.reader.reset();
 f.requests[0].resolve({total:77});await read;await tick();
 assert.deepEqual(f.last(),{count:null,stale:true});assert.equal(f.requests.length,2);
 f.requests[1].resolve({total:1});await tick();assert.deepEqual(f.last(),{count:1,stale:false});
 const pending=f.reader.refresh();f.reader.dispose();f.requests[2].resolve({total:0});await pending;
 assert.deepEqual(f.last(),{count:1,stale:false});
});

test("offline event after an account switch cannot publish prior owner's count",async()=>{
 const f=fixture();const read=f.reader.refresh();f.requests[0].resolve({total:91});await read;
 f.setToken("B");f.reader.markStale();assert.deepEqual(f.last(),{count:null,stale:true});
});
