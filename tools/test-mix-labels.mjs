// Synthetic WIP only. No Firebase, printers or field-PC credentials.
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import {makeMixPlan, labelRow, labelCsv, checkMixLot, requestMixLabel, verifyRequest} from "../src/mixLabels.mjs";
import integration from "./apply-mix-labels.cjs";
import {prepare, makeSamples} from "./mix-labels/agent.mjs";

const w = { id:"W1", mixLot:"MIX-261216-315", type:"234 BL3", height:25, qty:96, singleWeight:628, currentStep:"step1" };
const plan = makeMixPlan(w, 61.09088);
const source = integration.applyMixLabels(fs.readFileSync(new URL("../src/App.js", import.meta.url),"utf8"));
assert.equal(integration.applyMixLabels(source), source);
const part = (a,b) => {
  const start = source.indexOf(a), end = source.indexOf(b, start+1);
  assert(start >= 0 && end > start, a);
  return source.slice(start, end);
};
const logic = [
  part("const normalizeProductType =", "const getProductSKU ="),
  part("const DEFAULT_MASTER_SETTINGS =", "const PROCESS_STEPS ="),
  part("const includesShrinkageSpecimen =", "const getExperimentalLabel ="),
  part("const warehouseBOM =", "const mixSlot ="),
  "this.kg = w => Object.values(warehouseBOM(DEFAULT_MASTER_SETTINGS,w.type,w.singleWeight,w.qty,w)).reduce((a,b)=>a+b,0);"
].join("\n");
const calc = {cloneDeep:structuredClone};
vm.runInNewContext(logic,calc);
test("real warehouse BOM and mixing handoff give identical rows including specimen allowance",()=>{
  for(const item of [w, {...w,isExperimental:true}, {...w,isExperimental:true,includeShrinkageSpecimen:true}, {...w,type:"BL3"}]){
    const weight = calc.kg(item);
    const first = makeMixPlan(item,weight);
    const second = makeMixPlan({...item,currentStep:"step2",weight:weight.toFixed(3)});
    assert.deepEqual(first,second);
    assert.equal(first.weight,item.isExperimental && !item.includeShrinkageSpecimen ? "60.288":"61.091");
    assert.equal(first.product,item.type==="BL3"?"3:45":"2:34");
  }
});
test("one row per 15 kg bin and one per twenty units with complete lot totals",()=>{
  assert.deepEqual(plan.counts,{bin:5,tray:5});
  assert.equal(plan.batches,"4+1통");
  assert.equal(labelRow(plan,"bin",1).BIN_KG,"15.000");
  assert.equal(labelRow(plan,"bin",5).BIN_KG,"1.091");
  assert.equal(labelRow(plan,"bin",5).TOTAL_KG,"61.091");
  assert.equal(labelRow(plan,"tray",1).TRAY_QTY,20);
  assert.equal(labelRow(plan,"tray",5).TRAY_QTY,16);
  assert.equal(labelRow(plan,"tray",5).TOTAL_QTY,96);
  for(const kind of ["bin","tray"]){
    const csv=labelCsv(plan,kind);
    assert.equal(csv.charCodeAt(0),0xfeff);
    assert.equal(csv.split("\r\n").length,6);
    assert.doesNotMatch(csv,/GTIN|UDI|SHRINKAGE|MFG_DATE|packLot/);
    for (const line of csv.split("\r\n").slice(1)) {
      for (const v of [w.mixLot,"2:34","BL3","25T"]) assert.ok(line.includes(v));
    }
  }
});
test("exact boundaries, partial bins, rounded BOM and independent stock counts",()=>{
  for(const [weight,qty,bins,trays] of [[0.001,1,1,1],[14.999,20,1,1],[15,21,1,2],[15.0001,40,1,2],
    [15.001,60,2,3],[59.9999,80,4,4],[60,81,4,5],[60.001,100,5,5],[84.12,121,6,7]]){
    const p=makeMixPlan({...w,qty},weight);
    assert.deepEqual(p.counts,{bin:bins,tray:trays});
    assert.equal(Array.from({length:bins},(_,i)=>Math.round(Number(labelRow(p,"bin",i+1).BIN_KG)*1000)).reduce((a,b)=>a+b),p.grams);
    assert.equal(Array.from({length:trays},(_,i)=>labelRow(p,"tray",i+1).TRAY_QTY).reduce((a,b)=>a+b),qty);
  }
  assert.equal(makeMixPlan(w,60).batches,"4통");
  assert.equal(makeMixPlan(w,6).batches,"0+1통");
});
test("bad job, stale process, missing weights and invalid positions never print",()=>{
  for (const delta of [{qty:0},{qty:1.5},{qty:Infinity},{height:""},{singleWeight:0},{type:""},{mixLot:"F261216201"},
    {mixLot:"MIX-TEST-001"},{currentStep:"step3"},{currentStep:"step2",weight:0}]) assert.throws(()=>makeMixPlan({...w,...delta},20));
  for (const weight of [NaN,Infinity,0,-1]) assert.throws(()=>makeMixPlan(w,weight));
  for(const index of [0,6,1.25]) assert.throws(()=>labelRow(plan,"tray",index));
});
const clock = (delta=0)=>({toMillis:()=>1000000+delta});
const ref = (name,id)=>({id,path:name+"/"+id});
function setup(){
  const records = new Map([["wipList/W1",w],["print-queue/foo",{status:"pending",quantity:30}]]);
  const tx = {get: async r=>({data:()=>records.get(r.path),readTime:clock()}),
    set:(r,obj)=>records.set(r.path,obj),update:(r,obj)=>records.set(r.path,{...records.get(r.path),...obj})};
  const root = {collection:name=>({doc:id=>ref(name,id)})};
  const db = {runTransaction:fn=>fn(tx)};
  const args=kind=>({wipRef:ref("wipList","W1"),slotRef:ref("mixLabelQueue",kind),kind,lot:w,plan,
    requestId:"unit-"+kind,now:clock(),weightOf:async()=>calc.kg(w)});
  const get = kind=>records.get("mixLabelQueue/"+kind);
  return {records,root,db,tx,args,get};
}
test("queue claims, reprints and read-only downloads do not touch WIP or UDI",async()=>{
  const {records,tx,args,get} = setup();
  await checkMixLot(tx,args("bin")); assert.equal(records.size,2);
  await requestMixLabel(tx,args("bin"));
  assert.equal(get("tray"),undefined);
  await assert.rejects(requestMixLabel(tx,args("bin")));
  await requestMixLabel(tx,args("tray"));
  assert.equal(get("tray").status,"pending");
  assert.equal(get("bin").count,5);
  const ready={...get("bin"),status:"ready"};
  records.set("mixLabelQueue/bin",ready);
  await assert.rejects(requestMixLabel(tx,args("bin")));
  await requestMixLabel(tx,{...args("bin"),previous:ready,requestId:"repeat"});
  assert.equal(get("bin").requestId,"repeat");
  assert.equal(get("tray").requestId,"unit-tray");
  assert.deepEqual(records.get("print-queue/foo"),{status:"pending",quantity:30});
  assert.deepEqual(records.get("wipList/W1"),w);
});
test("changed quantity, BOM, step or deleted WIP are rejected, including at PC",async()=>{
  const {records,tx,args,get}=setup();
  await assert.rejects(requestMixLabel(tx,{...args("bin"),weightOf:async()=>61.2}));
  await requestMixLabel(tx,args("bin"));
  const job=get("bin");
  const handoff={...w,currentStep:"step2",weight:"61.091"};
  assert.deepEqual(verifyRequest(job,"bin",handoff),plan);
  for(const data of [undefined,{...w,qty:85},{...w,type:"345 B1"},{...w,height:30},{...w,currentStep:"step3"},{...handoff,weight:"61.200"}]){
    records.set("wipList/W1",data);
    await assert.rejects(requestMixLabel(tx,args("tray")));
    assert.throws(()=>verifyRequest(job,"bin",data));
  }
  assert.throws(()=>verifyRequest({...job,requestId:"../bad"},"bin",w));
  assert.throws(()=>verifyRequest({...job,count:6},"bin",w));
  assert.throws(()=>verifyRequest(job,"tray",w));
  assert.equal(get("tray"),undefined);
});
test("PC creates separate stable CSVs and archives, ignores duplicate/cancelled/expired jobs",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"mix-test-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {records,tx,db,root,args,get}=setup();
  const run=kind=>prepare(db,root,kind,dir,clock);
  const read=name=>fs.readFileSync(path.join(dir,name),"utf8");
  fs.writeFileSync(path.join(dir,"test_label.csv"),"unchanged");
  makeSamples(dir);
  const sample=read("mix_tray.csv"); assert.match(sample,/MIX-TEST/);
  await requestMixLabel(tx,args("bin"));
  await run("bin"); await run("bin");
  assert.equal(read("mix_bin.csv"), labelCsv(plan,"bin"));
  assert.equal(get("bin").status,"ready");
  assert.equal(read("mix_tray.csv"),sample);
  await requestMixLabel(tx,args("tray"));
  const job=get("tray");
  for(const patch of [{status:"cancelled"},{status:"processing",startedAt:clock()},{requestedAt:clock(-601000)}]){
    records.set("mixLabelQueue/tray",{...job,...patch});await run("tray");
    assert.equal(read("mix_tray.csv"),sample);
  }
  assert.equal(get("tray").status,"error");
  records.set("mixLabelQueue/tray",job);
  await run("tray"); makeSamples(dir);
  assert.equal(read("mix_tray.csv"),labelCsv(plan,"tray"));
  assert.equal(read("test_label.csv"),"unchanged");
  assert.equal(fs.readdirSync(path.join(dir,"history")).length,2);
});
