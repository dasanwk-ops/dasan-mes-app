// Real warehouse, dialog, handoff and sample view. In-memory Firestore only.
const assert = require("node:assert/strict"), fs=require("node:fs"), path=require("node:path"), vm=require("node:vm");
const {JSDOM}=require("jsdom"), babel=require("@babel/core");
const dom=new JSDOM("<div id='root'></div>",{url:"https://test.invalid/"});
global.window=dom.window; global.document=dom.window.document; global.HTMLElement=dom.window.HTMLElement;
global.IS_REACT_ACT_ENVIRONMENT=true;
Object.defineProperty(global,"navigator",{value:dom.window.navigator,configurable:true});
window.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
window.HTMLDialogElement.prototype.close=function(){this.open=false;};
const React=require("react"), {createRoot}=require("react-dom/client"), {Simulate}=require("react-dom/test-utils");
const act=React.act || require("react-dom/test-utils").act;
const source=name=>fs.readFileSync(path.join(__dirname,"../src",name),"utf8");
const transform=code=>babel.transformSync(code,{babelrc:false,configFile:false,presets:["@babel/preset-react"],
  plugins:["@babel/plugin-transform-modules-commonjs"]}).code;
const app=require("./apply-mix-labels.cjs").applyMixLabels(source("App.js"));
// A sample launch must not initialize the production SDK or mount the live app.
const init = app.slice(app.indexOf("export const isShippingGroupsPreview ="),app.indexOf("const appId =")).replace("export const","const");
const entry = source("index.js").replace(/^import .*;$/gm,"");
const previewBoot = {URLSearchParams,process:{env:{}},document,React,window:{location:{search:"?preview=mix-labels"}},
  MixLabelPreview:()=>null,createRoot:()=>({render:element=>assert.equal(element.type,previewBoot.MixLabelPreview)})};
vm.runInNewContext(init+transform(entry),previewBoot);
const code=app.slice(app.indexOf("const normalizeProductType ="),app.indexOf("const getProductSKU =")) +
  app.slice(app.indexOf("const DEFAULT_MASTER_SETTINGS ="),app.indexOf("const PROCESS_STEPS ="))+
  app.slice(app.indexOf("const includesShrinkageSpecimen ="),app.indexOf("const getPrintableShrinkage ="))+
  app.slice(app.indexOf("const warehouseBOM ="),app.indexOf("function Step3FirstMolding("));
const w={id:"W1",mixLot:"MIX-261216-315",type:"234 BL3",height:"25",qty:96,singleWeight:628,currentStep:"step1"};
const docs={"wipList/W1":w}, watchers={}, writes=[], downloads=[];
const ref=(c,id)=>({id,path:c+"/"+id});
const tx={get:async r=>({data:()=>docs[r.path],exists:()=>!!docs[r.path]}),set:(r,v)=>{
  docs[r.path]=v;writes.push(r.path);watchers[r.path]?.({data:()=>v});
},update:(r,patch)=>tx.set(r,{...docs[r.path],...patch})};
let serial=0;
const root=createRoot(document.getElementById("root"));
const render=async C=>act(async()=>root.render(React.createElement(C)));
const btn=(s,scope=document)=>Array.from(scope.querySelectorAll("button")).find(b=>b.textContent.includes(s));
const click=async b=>{assert.ok(b && !b.disabled);await act(async()=>b.click());};
(async()=>{
  const core=await import("../src/mixLabels.mjs");
  const ui={exports:{},require:n=>n==="./mixLabels.mjs"?core:require(n),window,document,Blob,URL,setTimeout:fn=>fn()};
  window.HTMLAnchorElement.prototype.click=function(){downloads.push(this.download);};
  vm.runInNewContext(transform(source("MixLabelControls.jsx")),ui);
  const ctx={...React,React,...require("lucide-react"),...core,console,db:{},MixLabelControls:ui.exports.default,
    window,document,cloneDeep:structuredClone,getProductLabel:t=>t,getDocRef:ref,getColRef:c=>c,doc:()=>({id:"seq"+ ++serial}),
    onSnapshot:(r,cb)=>{watchers[r.path]=cb;cb({data:()=>docs[r.path]});return ()=>delete watchers[r.path];},
    runTransaction:async(_,cb)=>cb(tx),serverTimestamp:()=>123};
  vm.runInNewContext(transform(code+"\nglobalThis.stock=Step1MaterialWarehouse;globalThis.mixing=Step2Mixing;globalThis.settings=DEFAULT_MASTER_SETTINGS;"),ctx);
  const screen=C=>()=>React.createElement(C,{inventory:[],inventoryHistory:[],wipList:[docs["wipList/W1"]],orderList:[],masterSettings:ctx.settings,ctx:{}});
  await render(screen(ctx.stock));
  assert.ok(btn("배합실 이관"));assert.equal(Object.keys(watchers).length,0);
  await click(btn("라벨 출력"));assert.equal(Object.keys(watchers).length,2);
  await click(document.querySelector('[aria-label="생산 트레이 마지막 장"]'));
  assert.match(document.body.textContent,/총 96개\s+트레이 5\/5\s+16개/);
  await click(btn("CSV 직접 받기"));
  assert.deepEqual(downloads,["MIX-261216-315_mix_bin.csv"]);assert.deepEqual(writes,[]);
  await click(btn("혼합통 5장 출력"));
  assert.deepEqual(writes,["mixLabelQueue/bin"]);assert.ok(btn("혼합통 5장 출력").disabled);
  await click(btn("생산 트레이 5장 출력"));
  assert.deepEqual(writes,["mixLabelQueue/bin","mixLabelQueue/tray"]);
  assert.equal(docs["mixLabelQueue/bin"].weight,"61.091");assert.equal(docs["mixLabelQueue/tray"].count,5);
  window.confirm=()=>true;
  await click(btn("대기 취소"));assert.equal(docs["mixLabelQueue/bin"].status,"cancelled");
  assert.equal(docs["mixLabelQueue/tray"].status,"pending");
  await click(document.querySelector('[aria-label="닫기"]'));assert.equal(Object.keys(watchers).length,0);
  docs["wipList/W1"]={...w,currentStep:"step2",weight:"61.091"};
  docs["mixLabelQueue/bin"].status="ready";
  await render(screen(ctx.mixing));await click(btn("라벨 출력"));
  window.confirm=()=>false;await click(btn("혼합통 5장 재출력"));assert.equal(writes.length,3);
  window.confirm=()=>true;await click(btn("혼합통 5장 재출력"));assert.equal(writes.length,4);
  assert.equal(docs["wipList/W1"].currentStep,"step2");
  await render(ui.exports.MixLabelPreview);assert.equal(Object.keys(watchers).length,0);
  const qty=document.querySelector('input');qty.value="41";await act(async()=>Simulate.change(qty));
  await click(btn("생산 트레이 3장"));assert.match(downloads[1],/^MIX-TEST-001_mix_tray.csv$/);
  assert.equal(writes.length,4);
  await act(async()=>root.unmount());
  console.log("PASS warehouse, transfer, independent request/cancel/reprint, read-only CSV and isolated sample UI");
})().catch(e=>{console.error(e);process.exitCode=1;});
