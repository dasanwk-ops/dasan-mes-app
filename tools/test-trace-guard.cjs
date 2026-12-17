// Offline handler tests. No SDK initialization or network clients.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const vm = require("node:vm");
const path = require("node:path");
const fs = require("node:fs");
const read = name => fs.readFileSync(path.join(__dirname,"..","src",name),"utf8").replace(/\r\n/g,"\n");
const app = read("App.js");
function section(a,b) {
  const i=app.indexOf(a), j=app.indexOf(b,i);
  assert.ok(i>=0 && j>i,a);
  return app.slice(i,j);
}
const program = new vm.Script([
  read("fullyDefectiveClosure.js").replaceAll("export const ","const "),
  section("const ensureWipUnlinked =","const SyncInput ="),
  section("  const WIP_STEPS =","  const handleSyncGoogleSheet ="),
  section("  const handleSaveWip =","  // Administrator-only quality closure"),
  section("  const handleDeleteWip =","  const handleSaveInv ="),
  section("  const traceStages =","\n  return ("),
  "Object.assign(this,{handleSaveEdit,handleSaveWip,handleDelete,handleDeleteWip});"
].join("\n"));
const W = "wipList/mock";
const copy = value => JSON.parse(JSON.stringify(value));
async function edit(where,patch,extra={},base={},remove=false,conflict=null) {
  const original = {id:"mock",currentStep:"step5_shrink",qty:24,mixLot:"MIX-SIM",details:"Original", ...base};
  const state = {[W]:copy(original),...copy(extra)};
  const errors=[], confirmations=[], committed=[];
  const noop=()=>{};
  const c=vm.createContext({
    db:{},ctx:{showToast:(message,t)=>{if(t==="error")errors.push(message);},showConfirm:(msg,fn)=>confirmations.push(fn)},
    editData:{...copy(original),correctionReason:"실물 대조",...patch},wipList:[original],results:[],
    getKST:()=>"2099-06-01 08:30:00",getCurrentProcessLabel:k=>k,getPowderWeightKg:(_,qty)=>qty*0.6,
    setEditingId:noop,setEditData:noop,setResults:noop,
    getDocRef:(col,id)=>col+"/"+id,
    runTransaction:async (_,cb)=>{
      for(let i=0;i<2;i++) {
        const pending=[];
        const value=await cb({
          get:async key=>{
            assert.equal(pending.length,0);
            return {exists:()=>Object.hasOwn(state,key),data:()=>copy(state[key])};
          },
          update:(k,v)=>pending.push([k,{...state[k],...copy(v)}]),
          delete:k=>pending.push([k,null]),
        });
        if(i===0 && conflict){Object.assign(state,copy(conflict));continue;}
        for(const [k,v] of pending) {
          assert.equal(k,W);committed.push(k);
          if(v===null)delete state[k];else state[k]=v;
        }
        return value;
      }
    }
  });
  program.runInContext(c);
  const target={collection:"wipList",data:original};
  if(where==="dashboard") await (remove?c.handleDeleteWip(original.id):c.handleSaveWip(original));
  else await (remove?c.handleDelete(target):c.handleSaveEdit(target));
  for(const fn of confirmations) await fn();
  return {errors,committed,state,original};
}
const slot={wipId:"mock",qty:24};
const active={slotData:{L2:slot}};
const queued={"equipment/shrinkDesks":{1:{slotData:{},queue:[active]}}};
const links={
  running:{"equipment/furnaces":{2:{isHeating:true,...active}}},
  zero:{"equipment/furnaces":{1:{slotData:{L6:{...slot,qty:0}}}}},
  lab:{"equipment/furnaces":{lab:{slotData:{SINGLE:slot}}}},
  active:{"equipment/shrinkDesks":{1:{step:2,...active}}},
  queued,
  drying:{"equipment/dryingRoom":{completionData:{mock:{defects:1}}}},
};
function blocked(result,pattern) {
  assert.deepEqual(result.state[W],result.original);
  assert.equal(result.committed.length,0);
  assert.match(result.errors.at(-1),pattern);
}
for(const where of ["dashboard","tracking"]) {
  for(const [name,extra] of Object.entries(links)) {
    test(where+" blocks rollback, count changes, and stale deletion for "+name,async()=>{
      for(const patch of [{qty:23},{currentStep:"step5"}]) blocked(await edit(where,patch,extra),/배정|측정대|건조실/);
      blocked(await edit(where,{},extra,{currentStep:"step1"},true),/배정|측정대|건조실/);
    });
  }
  test(where+" rechecks equipment after contention",async()=>{
    blocked(await edit(where,{qty:25},{},{},false,queued),/대기열/);
  });
  test(where+" blocks forward jump and duplicate mixing, including legacy records",async()=>{
    blocked(await edit(where,{currentStep:"step6"}),/이전/);
    for(const prior of [{mixCompletion:true},{mixConsumption:[{lot:"RAW"}]},{details:"[배합완료]"}]) {
      blocked(await edit(where,{currentStep:"step2"},{},{currentStep:"step3",...prior}),/배합 완료/);
    }
  });
  test(where+" permits unlinked corrections with preserved history, no changes to other trays",async()=>{
    const other={"equipment/shrinkDesks":{1:{slotData:{L2:{...slot,wipId:"other"}}}}};
    const result=await edit(where,{qty:23,currentStep:"step6"},other,{currentStep:"step7"});
    assert.deepEqual(result.errors,[]);
    assert.equal(result.state[W].currentStep,"step6");
    assert.equal(result.state[W].qty,23);
    assert.equal(result.state[W].lastQtyCorrection.reason,"실물 대조");
    assert.match(result.state[W].details,/^Original\n.*실물 대조/);
    assert.deepEqual(result.state["equipment/shrinkDesks"],other["equipment/shrinkDesks"]);
  });
}
test("tracking can append a note while preserving the linked record and its history",async()=>{
  const result=await edit("tracking",{details:"Erase me"},queued);
  assert.deepEqual(result.errors,[]);
  assert.match(result.state[W].details,/^Original\n.*관리자 추가기록.*실물 대조/);
  assert.equal(result.state[W].qty,24);
  assert.deepEqual(result.state["equipment/shrinkDesks"],queued["equipment/shrinkDesks"]);
});
