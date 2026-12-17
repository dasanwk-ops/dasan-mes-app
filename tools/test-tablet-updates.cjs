"use strict";
// Offline tests only. Run npm run test:tablet to prepare the standard application first.
const root=require('node:path').resolve(__dirname,'..');
const assert=require('node:assert/strict');
const prepared=require('./build-tablet-updates.cjs').prepareSources(root+'/src');
const fixture=((module,__dirname)=>{
"use strict";
// Isolated React integration harness. No installed Firebase module or production credential is used.
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const assert = require("node:assert/strict"), babel = require("@babel/core");
const { JSDOM, VirtualConsole } = require("jsdom");
const { webcrypto } = require("node:crypto");
const fixtureSource = path.resolve(__dirname, "src");
const copy = structuredClone;
const workerPin = "QA-WORKER", masterPin = "QA-ADMIN";

function page(step="step5") {
  const faults=[], messages=[], writes=[], requests=[], authCalls=[], watchers=new Set(), authWatchers=new Set();
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", err=>faults.push(err));
  const dom = new JSDOM("<!doctype html><html><head></head><body><div id='root'></div></body></html>",{
    url:"https://mes-qa.invalid/?step="+step, runScripts:"outside-only", pretendToBeVisual:true, virtualConsole
  });
  const win=dom.window, doc=win.document;
  let currentScript=null;
  Object.defineProperty(doc,"currentScript",{configurable:true,get:()=>currentScript});
  Object.assign(global,{window:win, document:doc, IS_REACT_ACT_ENVIRONMENT:true});
  Object.defineProperty(global,"navigator",{value:win.navigator, configurable:true});
  const React = require("react"), ReactDOM = require("react-dom/client");
  const act=React.act || require("react-dom/test-utils").act;
  const fault=(kind)=>{ throw Error("Synthetic QA blocked "+kind); };
  const guards={
    fetch: async (url,opts={})=>{requests.push([new URL(String(url),win.location.href).pathname,opts.method||"GET"]); return fault("HTTP");},
    XMLHttpRequest:class {constructor(){fault("XHR")}}, WebSocket:class {constructor(){fault("WebSocket")}},
    EventSource:class {constructor(){fault("EventSource")}}, open:()=>fault("popup"), print:()=>fault("print")
  };
  Object.assign(win,guards);
  Object.defineProperty(win.navigator,"sendBeacon",{value:()=>fault("beacon")});
  Object.defineProperty(win,"crypto",{value:webcrypto,configurable:true});
  Object.assign(win,{TextEncoder,TextDecoder});
  win.scrollTo=()=>{};
  const db={qa:true}, app={name:"[DEFAULT]"}, user={uid:"offline-fixture",isAnonymous:true}, auth={currentUser:user};
  const tabletWrites=[];
  const tabletTargets=new Set();
  const firebase={
    app:{initializeApp:()=>app,getApp:()=>app,getApps:()=>[app]},
    auth:{
      getAuth:()=>auth,
      signInAnonymously:async()=>{authCalls.push("synthetic sign in");return {user};},
      onAuthStateChanged:(_,cb)=>{authWatchers.add(cb);queueMicrotask(()=>{if(authWatchers.has(cb))cb(user)});return ()=>authWatchers.delete(cb);}
    }
  };
  const product={type:"234 BL3",height:"25"};
  const records={
    wipList:[
      {id:"heating",currentStep:"step5",mixLot:"MIX-QA-HEAT01",qty:18,...product},
      {id:"waiting",currentStep:"step5",mixLot:"MIX-QA-WAIT02",qty:24,...product},
      {id:"packing",currentStep:"step8",mixLot:"MIX-QA-PACK03",qty:12,...product,shrinkageRate:"20.00",shrinkageStatus:"measured"}
    ],
    equipment:[{id:"furnaces",
      "1":{isHeating:true,temp:"1050",startedAt:"2028-02-29 11:00:00",operator:"QA",memo:"",slotData:{
        L2:{wipId:"heating",mixLot:"MIX-QA-HEAT01",qty:18,...product}
      }},
      "2":{isHeating:false,temp:"1050",operator:"",memo:"",slotData:{}}
    },{id:"dryingRoom",completionData:{},operator:"",temp:"60",humidity:"20"},{id:"settings"}],
    inventory:[],inventoryHistory:[],orderList:[],trialWipList:[],trialOrderList:[],shippingHistory:[]
  };
  const ref=(isDoc,args)=>{
    const parts=[...(args[0]?.path?[args[0].path]:[]),...args.slice(1)];
    if(isDoc&&args.length===1)parts.push("auto-doc");
    return {path:parts.join("/"),id:parts.at(-1),isDoc,firestore:db};
  };
  const deliver=({r,cb},fromCache=false,hasPendingWrites=false)=>{
    const name=r.isDoc?r.path.split("/").at(-2):r.id;
    const meta={fromCache,hasPendingWrites};
    const docs=copy(records[name]||[]).map(row=>({
      id:row.id,metadata:meta,exists:()=>true,data:()=>copy(row)
    }));
    const snap=r.isDoc?docs.find(d=>d.id===r.id)||{metadata:meta,id:r.id,exists:()=>false,data:()=>undefined}
      :{docs,metadata:meta,empty:!docs.length,size:docs.length,docChanges:()=>docs.map(doc=>({doc,type:"modified"})),forEach:fn=>docs.forEach(fn)};
    cb(snap);
  };
  let delayed=false,created=0,stopped=0;
  const blocked=kind=>async()=>{writes.push(kind);return fault(kind)};
  firebase.firestore={
    getFirestore:()=>db,collection:(...args)=>ref(false,args),doc:(...args)=>ref(true,args),
    onSnapshot:(r,...args)=>{
      const [cb,error]=args.filter(f=>typeof f==="function");
      assert.equal(typeof cb,"function");
      const s={r,cb,error};watchers.add(s);created++;
      queueMicrotask(()=>{if(!delayed&&watchers.has(s))deliver(s);});
      return ()=>{if(watchers.delete(s))stopped++;};
    },
    serverTimestamp:()=>1,getDoc:async r=>{let v;deliver({r,cb:x=>{v=x;}});return v;},
    getDocs:async r=>{let v;deliver({r,cb:x=>{v=x;}});return v;},
    waitForPendingWrites:async()=>{},
    ...Object.fromEntries(["addDoc","deleteDoc","updateDoc","runTransaction","writeBatch"].map(k=>[k,blocked(k)])),
    setDoc:async(r,data)=>{
      if(tabletTargets.has(r.path.split("/").at(-2))){tabletWrites.push(copy(data));return;}
      return blocked("setDoc")();
    }
  };
  const quietConsole={...console,debug:()=>{},log:()=>{},info:()=>{},warn:()=>{},error:(...args)=>messages.push(args.map(x=>String(x).slice(0,120)))};
  const jsContext=dom.getInternalVMContext();
  Object.assign(win,{IS_REACT_ACT_ENVIRONMENT:true,console:quietConsole,structuredClone,queueMicrotask});
  const loadGeneration=({env={},index="App.js",modify=(s)=>s,rootDir=fixtureSource,script=null}={})=>{
    rootDir=path.resolve(__dirname,rootDir);
    const cache=new Map();
    const local=(id,folder=rootDir)=>{
      const base=path.resolve(folder,id);
      assert.ok(base.startsWith(rootDir+path.sep));
      const filename=[base,base+".js",base+".jsx",base+".mjs"].find(f=>fs.existsSync(f)&&fs.statSync(f).isFile());
      assert.ok(filename,"Module unavailable "+id);
      if(filename.endsWith(".css"))return {};
      if(cache.has(filename))return cache.get(filename);
      const mod={exports:{}};cache.set(filename,mod.exports);
      let src=prepared.get(path.basename(filename))?.code ?? fs.readFileSync(filename,"utf8");
      src=src.replace(/const PROCESS_PIN\s*=\s*["'][^"']*["']/g,"const PROCESS_PIN = "+JSON.stringify(workerPin))
        .replace(/const MASTER_PIN\s*=\s*["'][^"']*["']/g,"const MASTER_PIN = "+JSON.stringify(masterPin))
        .replace(/const firebaseConfig\s*=\s*\{[\s\S]*?\};/,"const firebaseConfig = {projectId:'qa'};")
        .replace(/https:\/\/script\.google\.com\/[^"'\s]+/g,"https://mes-qa.invalid/sheet");
      src=modify(src,path.basename(filename));
      const code=babel.transformSync(src,{babelrc:false,configFile:false,filename,
        presets:["@babel/preset-react"],plugins:["@babel/plugin-transform-modules-commonjs"]}).code;
      const requireSafe=name=>{
        if(name.startsWith("."))return local(name,path.dirname(filename));
        if(name==="react")return React;
        if(name==="react-dom/client")return ReactDOM;
        if(["react-dom","react/jsx-runtime","lucide-react"].includes(name))return require(name);
        if(name.startsWith("firebase/")&&firebase[name.slice(9)])return firebase[name.slice(9)];
        throw Error("No network or external dependency allowed: "+name);
      };
      const wrapped=vm.runInContext("(function(module,exports,require,process){\n"+code+"\n})",jsContext,{filename:path.basename(filename)});
      wrapped(mod,mod.exports,requireSafe,{env:{NODE_ENV:"production",REACT_APP_PACKAGING_F_LOT:"true",...env}});
      return mod.exports;
    };
    const previousScript=currentScript;
    currentScript=script;
    try{return local(index);}finally{currentScript=previousScript;}
  };
  const all=(selector,el=doc)=>Array.from(el.querySelectorAll(selector));
  const button=(name,el=doc)=>all("button",el).find(b=>b.textContent.trim()===name);
  const click=async el=>{assert(el&&!el.disabled,"Expected enabled target");await act(async()=>{el.click();});};
  const fill=async(el,value)=>{
    assert(el&&!el.disabled,"Expected editable input");
    await act(async()=>{
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value").set.call(el,String(value));
      el.dispatchEvent(new win.Event("input",{bubbles:true}));
      el.dispatchEvent(new win.Event("change",{bubbles:true}));
    });
  };
  const login=async(admin=false)=>{
    await fill(doc.querySelector('input[type="password"]'),admin?masterPin:workerPin);
    await click(doc.querySelector('button[type="submit"]'));
    assert.equal(doc.querySelector('input[type="password"]'),null,"Synthetic login must unlock only the fixture.");
  };
  const openSlot=async()=>{
    const lot=all("div").find(e=>e.textContent==="MIX-QA-WAIT02");
    assert(lot,"Expected an unassigned QA lot");
    await click(lot);
    const free=doc.querySelector('[data-testid="furnace-2"]');
    await click(all("button",free).find(b=>!b.disabled&&b.textContent.includes("+")));
    const input=doc.querySelector('input[type="number"][min="1"][max="24"]');
    assert(input,"Slot quantity dialog should be open");
    await fill(input,13);
    return input;
  };
  const cancelSlot=async()=>{await click(button("취소"));assert(!doc.body.textContent.includes("수량 배정"));};
  const emit=async(name,cache=false,hasPendingWrites=false)=>act(async()=>{for(const s of watchers)if(!name||s.r.id===name)deliver(s,cache,hasPendingWrites);});
  const stats=()=>({subscribed:created,unsubscribed:stopped,active:watchers.size,authListeners:authWatchers.size,signins:authCalls.length,writes:writes.length,tabletReports:tabletWrites.length,requests:requests.length,errors:faults.length+messages.length});
  const assertClean=()=>{assert.equal(writes.length,0,"Unexpected record mutation");assert.equal(requests.length,0,"Unexpected HTTP request");assert.equal(faults.length+messages.length,0,"Unexpected runtime errors");};
  return {win,doc,dom,React,ReactDOM,act,all,button,fill,click,login,openSlot,cancelSlot,emit,stats,assertClean,loadGeneration,
    auth,db,user,records,writes,requests,faults,messages,watchers,tabletWrites,tabletTargets,mockFirestore:firebase.firestore,delay:value=>{delayed=value;},close:()=>win.close()};
}

module.exports={page};

return module.exports;
})({exports:{}},root);
const handoff=((module)=>{
"use strict";
// jsdom simulation only. The actual staged source is transformed in memory; JS/CSS loading, timer,
// version service, authentication, Firestore and tablet reports all remain offline.
const {page}=fixture;
const assert=require("node:assert/strict");
const old="a".repeat(40), fresh="b".repeat(40);
const asset=(ext,hash)=>({path:"/static/"+ext+"/main."+hash+"."+ext,integrity:"sha384-"+hash.repeat(8)});
const release={format:1,version:fresh,js:asset("js","cccccccc"),css:asset("css","dddddddd")};
async function setup(step="step5"){
 const q=page(step),{doc,win,act}=q;
 let now=Date.parse("2028-03-01T10:00:00+09:00"),serial=0,checks=0;
 const timers=new Map(),scripts=[],heads=[];
 win.Date.now=()=>now;
 win.setInterval=(fn,delay)=>{const id=++serial;timers.set(id,{fn,delay});return id;};
 win.clearInterval=id=>timers.delete(id);
 const tick=async(delay,advance=delay)=>{
   now+=advance;
   await act(async()=>{
     for(const [id,item] of [...timers])if(item.delay===delay&&timers.has(id))await item.fn();
   });
 };
 win.fetch=async(url,options)=>{
   if(url!=="/mes-release.json"){q.requests.push("unexpected");throw Error("No outside access");}
   assert.equal(options.cache,"no-store");assert.equal(options.credentials,"omit");
   checks++;return {ok:true,json:async()=>structuredClone(release)};
 };
 const originalAppend=doc.head.append.bind(doc.head);
 doc.head.append=(...els)=>{
   originalAppend(...els);
   for(const el of els){
     if(el.tagName==="LINK")heads.push(el);
     if(el.tagName==="SCRIPT")scripts.push(el);
   }
 };
 q.tabletTargets.add("tabletReleases");
 const generation=(version,script)=>q.loadGeneration({
   rootDir:"src",index:"index.js",env:{REACT_APP_MES_RELEASE:version},script
 });
 const start=async()=>{await act(async()=>{generation(old,null)});await q.login();};
 const stage=async()=>{
   const js=scripts.at(-1),css=heads.at(-1);
   assert(js?.__dasanUpdate&&css,"Expected staged JS/CSS resources");
   assert.equal(js.integrity,release.js.integrity);assert.equal(css.integrity,release.css.integrity);
   assert.equal(css.media,"not all");
   assert.equal(js.__dasanUpdate.session.activeStep,step);
   assert.equal(js.__dasanUpdate.session.isAdmin,false);
   assert.equal(js.__dasanUpdate.session.uid,q.user.uid);
   await act(async()=>{generation(fresh,js);css.onload();js.onload();});
   return js.__dasanUpdate.node;
 };
 const settle=async()=>{for(let n=0;n<4;n++)await tick(200);};
 return {...q,checks:()=>checks,timers,tick,scripts,heads,start,stage,settle};
}
async function scenario(kind){
 const step=kind==="package"?"step8":"step5";
 const q=await setup(step),{doc,tick,act,win}=q;
 try{
   await q.start();
   const root=doc.getElementById("root");
   assert(root.textContent.includes(old.slice(0,7)),"Expected old build");
   const baseline=q.stats();
   assert.equal(baseline.tabletReports,1,"Expected initial synthetic tablet report");
   if(kind==="package"){
     const row=doc.querySelector('[data-testid="package-packing"]');
     const inputs=[row.querySelector('input[placeholder="불량"]'),row.querySelector('input[placeholder="사유"]'),row.querySelector('input[placeholder="작업자"]')];
     for(const [i,x] of ["12","sim defect","sim worker"].entries())await q.fill(inputs[i],x);
     await q.click(q.button("전량 불량 종료",row));
     await tick(60000);await tick(1000);
     assert.equal(q.scripts.length,0);
     await q.click(q.button("취소"));
     await tick(1000,35000);
     assert.equal(q.scripts.length,0,"Unsaved form remains protected after cancelling dialog");
     assert(inputs.every(i=>i.value.length));
     for(const i of inputs)await q.fill(i,"");
   }else{
     assert.match(root.querySelector('[data-testid="furnace-1"]').textContent,/열처리 가동 중/);
     const input=await q.openSlot();
     await tick(60000);await tick(1000);
     assert.equal(q.scripts.length,0,"Should not stage over a dialog");
     assert(root.isConnected&&input.isConnected&&input.value==="13");
     assert.match(root.textContent,/업데이트 대기/);
     await q.cancelSlot();
     await tick(1000,19000);
     assert.equal(q.scripts.length,0,"Quiet interval after cancellation");
   }
   await tick(1000,21000);
   assert.equal(q.scripts.length,1,"Expected staging after quiet elapsed: "+(root.querySelector('[role="status"]')?.textContent||"none"));
   let staged=await q.stage();
   assert(root.isConnected&&!staged.isConnected);
   assert.equal(q.stats().subscribed,baseline.subscribed);
   assert.equal(q.stats().tabletReports,1,"Do not report staged copy as active");
   if(kind==="activity"||kind==="snapshot"||kind==="badManifest"||kind==="loadError"){
     if(kind==="activity")await act(async()=>{doc.dispatchEvent(new win.Event("pointerdown",{bubbles:true}));doc.dispatchEvent(new win.Event("pointerup",{bubbles:true}));});
     if(kind==="snapshot"){q.records.wipList[1].qty=23;await q.emit("wipList");}
     if(kind==="badManifest")release.version="f".repeat(40);
     if(kind==="loadError")await act(async()=>q.scripts.at(-1).onerror());
     await q.settle();
     release.version=fresh;
     assert(root.isConnected&&!staged.isConnected);
     assert.equal(q.stats().authListeners,1,"Discarded staging tree listener leak");
     assert.equal(q.stats().tabletReports,1);
     if(kind==="badManifest"||kind==="loadError")await tick(60000,130000);
     await tick(1000,30000);
     assert.equal(q.scripts.length,2);
     staged=await q.stage();
   }
   await q.settle();
   assert(!root.isConnected&&staged.isConnected&&doc.getElementById("root")===staged,"Handoff incomplete");
   assert(!doc.querySelector('input[type="password"]'));
   assert(staged.textContent.includes(fresh.slice(0,7)));
   if(step==="step5"){
      assert.match(staged.querySelector('[data-testid="furnace-1"]').textContent,/열처리 가동 중/);
      q.records.wipList[1].qty=24;await q.emit("wipList");
      const next=await q.openSlot();assert.equal(next.value,"13");await q.cancelSlot();
   }else{
      assert(doc.querySelector('[data-testid="package-packing"]'));
   }
   const final=q.stats();
   assert.equal(final.authListeners,1);assert.equal(final.signins,baseline.signins);
   assert.equal(final.subscribed,baseline.subscribed);assert.equal(final.active,baseline.active);
   assert.equal(final.unsubscribed,0);assert.equal(final.tabletReports,2);
   assert.deepEqual(q.tabletWrites.map(x=>x.version),[old,fresh]);
   assert.equal(q.timers.size,2);
   q.assertClean();
   console.log("PASS",kind,JSON.stringify({...final,manifestChecks:q.checks(),stages:q.scripts.length}));
 }finally{q.close();}
}
module.exports={setup,scenario};

return module.exports;
})({exports:{}});
const delayed=(()=>{
"use strict";
const assert=require("node:assert/strict");
const {setup}=handoff;
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
async function switchReady(q,old){
 const startStats=q.stats();
 await q.tick(1000,25000);
 assert.equal(q.scripts.length,1,"staging after the save: "+q.all('[role="status"]').map(el=>el.textContent).join(" "));
 const next=await q.stage();
 await q.settle();
 assert(next.isConnected&&!old.isConnected);
 assert.equal(q.stats().active,startStats.active);
 assert.equal(q.stats().subscribed,startStats.subscribed);
 assert.equal(q.stats().authListeners,1);
 assert.equal(q.stats().signins,0);
 assert.equal(q.stats().tabletReports,2);
 q.assertClean();
}
async function offline(q){
 let online=true;
 Object.defineProperty(q.win.navigator,"onLine",{get:()=>online});
 const fetch=q.win.fetch;let deny=true;
 q.win.fetch=(url,opts)=>{if(deny)throw Error("synthetic manifest unavailable");return fetch(url,opts);};
 await q.start();
 const old=q.doc.getElementById("root");
 await q.tick(60000);
 assert.match(old.textContent,/버전 확인 지연/);
 online=false;
 await q.emit("equipment",true);
 await q.tick(60000);await q.tick(1000);
 assert.equal(q.scripts.length,0);
 online=true;deny=false;
 await q.act(async()=>q.win.dispatchEvent(new q.win.Event("online")));
 await q.tick(1000,30000);
 assert.equal(q.checks(),1);assert.equal(q.scripts.length,0,"Cached snapshot must not replace the live screen");
 await q.emit("equipment");
 online=false;
 await q.tick(1000,30000);
 assert.equal(q.scripts.length,0,"Pending version must not switch offline");
 online=true;
 await q.act(async()=>q.win.dispatchEvent(new q.win.Event("online")));
 await switchReady(q,old);
 assert.match(q.doc.querySelector('[data-testid="furnace-1"]').textContent,/열처리 가동 중/);
 return {recovered:true};
}
async function drying(q,rollback=false){
 const original=q.mockFirestore.setDoc;
 const pending=[],commits=[];
 const room=q.records.equipment.find(x=>x.id==="dryingRoom");
 q.mockFirestore.setDoc=async(r,data,opt)=>{
   if(!r.path.endsWith("/equipment/dryingRoom"))return original(r,data,opt);
   const gate=deferred();pending.push(gate);
   assert.equal(opt.merge,true);
   assert.deepEqual(Object.keys(data),["operator"]);
   await gate.promise;
   Object.assign(room,data);commits.push(data.operator);
 };
 await q.start();
 const old=q.doc.getElementById("root"),field=q.doc.querySelector('input[placeholder="성명 입력"]');
 assert(field);
 await q.act(async()=>field.focus());
 await q.fill(field,"QA DRY");
 await q.tick(60000);await q.tick(1000);
 assert.equal(pending.length,0);assert.equal(q.scripts.length,0);
 await q.act(async()=>field.blur());assert.equal(pending.length,1);
 await q.tick(1000,30000);assert.equal(q.scripts.length,0);
 if(rollback){room.operator="QA DRY";await q.emit("equipment",false,true);}
 await q.act(async()=>pending[0].reject(Error("mock rejected write")));
 if(rollback){room.operator="";await q.emit("equipment");}
 await q.tick(1000,30000);
 assert(old.isConnected&&field.value==="QA DRY");assert.equal(q.scripts.length,0,"Rejected save must keep local value");
 await q.act(async()=>{field.focus();field.blur();});
 assert.equal(pending.length,2);
 // Simulate the listener delivering an optimistic local snapshot before the server's write acknowledgement.
 room.operator="QA DRY";await q.emit("equipment",false,true);
 await q.tick(1000,30000);assert.equal(q.scripts.length,0,"In-flight blur write");
 await q.act(async()=>pending[1].resolve());
 await q.emit("equipment");
 await q.tick(1000,19000);assert.equal(q.scripts.length,0);
 await switchReady(q,old);
 assert.equal(q.doc.querySelector('input[placeholder="성명 입력"]').value,"QA DRY");
 assert.deepEqual(commits,["QA DRY"]);
 return {blurWrites:pending.length,commits:commits.length};
}
function transaction(q,collection){
 const gate=deferred(),attempts=[],commits=[];
 q.mockFirestore.runTransaction=async(_,fn)=>{
   let result;
   for(let n=0;n<2;n++){
     const changes=[];
     const push=(op,ref,val)=>changes.push({op,group:ref.path.split("/").at(-2),id:ref.id,val:structuredClone(val)});
     result=await fn({
       get:async r=>{
          assert.equal(changes.length,0);
          const group=r.path.split("/").at(-2);
          const obj=q.records[group]?.find(x=>x.id===r.id);
          return {ref:r,exists:()=>!!obj,data:()=>structuredClone(obj)};
       },
       set:(r,v)=>push("set",r,v),update:(r,v)=>push("update",r,v),delete:r=>push("delete",r,null)
     });
     assert.equal(changes.filter(x=>x.group===collection).length,1);
     attempts.push(changes);
     if(n===0)await gate.promise;
   }
   commits.push(...attempts[1]);
   for(const {op,group,id,val} of commits){
      q.records[group] ||= [];
      if(op==="delete")q.records[group]=q.records[group].filter(x=>x.id!==id);
      if(op==="set")q.records[group].push({...val,id});
      if(op==="update")Object.assign(q.records[group].find(x=>x.id===id),val);
   }
   return result;
 };
 return {gate,attempts,commits};
}
async function printing(q){
 const fetchManifest=q.win.fetch;
 let sheetSignals=0;
 q.win.fetch=async(url,opts)=>{
   if(url==="https://mes-qa.invalid/sheet"&&opts.method==="POST"&&JSON.parse(opts.body).type==="FULL_SYNC"){
     sheetSignals++;
     return {type:"opaque"};
   }
   return fetchManifest(url,opts);
 };
 const pack=q.records.wipList.find(x=>x.id==="packing");
 Object.assign(pack,{heatCompletedAt:"2025-01-01 09:00:00",packLot:"F250101201"});
 const {gate,attempts,commits}=transaction(q,"print-queue");
 await q.start();
 const old=q.doc.getElementById("root");
 const row=q.doc.querySelector('[data-testid="package-packing"]');
 const print=q.all("button",row).find(x=>x.textContent.includes("라벨출력"));
 await q.click(print);
 assert.equal(attempts.length,1,"print should issue one transaction");
 assert(print.disabled);await q.act(async()=>print.click());
 await q.tick(60000);await q.tick(1000);
 assert.equal(q.scripts.length,0);assert.equal(commits.length,0);
 await q.act(async()=>gate.resolve());
 assert.equal(attempts.length,2);
 const requests=commits.filter(c=>c.group==="print-queue");
 assert.equal(requests.length,1);
 assert.equal(requests[0].id,attempts[0].find(c=>c.group==="print-queue").id);
 assert.equal(requests[0].val.quantity,12);
 assert.equal(pack.labelPrintCount,1);assert.equal(pack.labelPrintJobId,requests[0].id);
 await q.emit("wipList");
 assert.equal(q.all('[data-testid="label-copy"]').length,12);
 await q.tick(1000,30000);assert.equal(q.scripts.length,0,"Preview still open");
 await q.click(q.button("미리보기 닫기"));
 await q.tick(1000,30000);
 assert.equal(q.scripts.length,0,"Closing preview must not release a same-tab print still awaiting packaging");
 assert.equal(pack.currentStep,"step8");assert.equal(q.records["print-queue"].length,1);
 q.records["print-queue"][0].status="printed";
 pack.currentStep="done";pack.packagedAt="2026-02-05 10:00:00";
 await q.emit("wipList");
 await switchReady(q,old);
 assert.equal(q.records["print-queue"].length,1);
 assert.equal(q.records["print-queue"][0].status,"printed");
 assert.equal(q.doc.querySelector('[data-testid="package-packing"]'),null);
 assert.equal(sheetSignals,1,"Exactly one simulated sheet refresh follows the external packing event");
 return {attempts:attempts.length,queueJobs:q.records["print-queue"].length,labels:12,sheetSignals};
}
async function shipment(q){
 const item={id:"stock",type:"234 BL3",height:"25",currentStep:"done",mixLot:"MIX-QA-STOCK",packLot:"F250101202",qty:12,shrinkageRate:"20.00",
   shippingPlan:{qty:12,date:"2026-01-01",destination:"QA",revision:"fixture"}};
 q.records.wipList.push(item);
 const {gate,attempts,commits}=transaction(q,"shippingHistory");
 await q.start();
 const old=q.doc.getElementById("root");
 await q.click(q.all("button").find(b=>b.textContent.includes("출고대기 (")));
 const operator=q.doc.querySelector('[aria-label="일괄 출고 담당자"]');
 await q.fill(operator,"QA worker");
 await q.click(q.doc.querySelector('[data-testid="batch-ship"]'));
 await q.tick(60000);await q.tick(1000);
 assert.equal(q.scripts.length,0);assert.equal(attempts.length,0);
 await q.click(q.button("확인"));
 assert.equal(attempts.length,1,"shipping transaction begins only on confirmation");
 await q.tick(1000,30000);assert.equal(q.scripts.length,0);
 await q.act(async()=>gate.reject(Error("simulated rollback")));
 await q.tick(1000,30000);
 assert.equal(operator.value,"QA worker");
 assert.equal(q.scripts.length,0);assert.equal(commits.length,0);
 assert.equal(q.records.shippingHistory.length,0);assert.equal(item.qty,12);
 await q.fill(operator,"");
 await switchReady(q,old);
 assert.equal(q.records.shippingHistory.length,0);
 return {aborted:true,remaining:item.qty};
}
const scenarios={offline:["step5",offline],drying:["step7",drying],rollback:["step7",x=>drying(x,true)],printing:["step8",printing],shipment:["step9",shipment]};
return scenarios;
})();
async function protectedStates(){
  const q=await handoff.setup("step5");
  try {
    const old=q.doc.getElementById("root");
    await q.act(async()=>q.loadGeneration({index:"index.js",env:{REACT_APP_MES_RELEASE:"a".repeat(40)}}));
    const input=old.querySelector('input[type="password"]');
    await q.fill(input,"QA-");
    await q.act(async()=>input.blur());
    await q.tick(60000);
    await q.tick(1000,900000);
    assert(input.isConnected && input.value==="QA-" && !q.scripts.length);
    await q.login();
    const compose=type=>q.act(async()=>{q.doc.dispatchEvent(new q.win.Event(type,{bubbles:true}));});
    await compose("compositionstart");
    await q.tick(1000,900000);
    assert(old.isConnected && !q.scripts.length);
    await compose("compositionend");
    await q.emit("equipment",false,true);
    await q.tick(1000,900000);
    assert(old.isConnected && !q.scripts.length);
    await q.emit("equipment");
    await q.tick(1000,21000);
    const staged=await q.stage();
    await q.settle();
    assert(staged.isConnected && !old.isConnected);
    assert.equal(q.stats().subscribed,3);
    q.assertClean();
    console.log("PASS partially entered login, IME composition, pending server acknowledgement");
  }finally{q.close();}
}
async function quota(){
  const q=await handoff.setup("step5");
  try{
    let checks=0,reads=0;
    for(const key of ["getDoc","getDocs","getDocsFromServer"])q.mockFirestore[key]=async()=>{reads++;throw Error("Unexpected read");};
    await q.start();
    const initial=q.stats(), old=q.doc.getElementById("root");
    const check=q.win.fetch;
    q.win.fetch=async(...args)=>{
      const reply=await check(...args), data=await reply.json();
      data.version="a".repeat(40);checks++;
      return {ok:true,json:async()=>data};
    };
    for(let n=0;n<1440;n++){await q.tick(60000);await q.tick(1000,0);}
    assert.equal(checks,1440);assert.equal(reads,0);assert.equal(q.scripts.length,0);assert(old.isConnected);
    assert.deepEqual(q.stats(),initial);
    Object.defineProperty(q.doc,"hidden",{value:true,configurable:true});
    await q.tick(60000);assert.equal(checks,1440);q.assertClean();
    console.log("PASS 24h foreground", {checks, reads, additionalSubscriptions:q.stats().subscribed-initial.subscribed});
  }finally{q.close();}
}
(async()=>{
 const {setup,scenario}=handoff;
 await quota();
 await protectedStates();
 for(const kind of ["slot","activity","snapshot","badManifest","loadError","package"])await scenario(kind);
 for(const [key,[step,run]] of Object.entries(delayed)){
   const q=await setup(step);
   try{console.log("PASS",key,JSON.stringify(await run(q)));}finally{q.close();}
 }
 const steps=['step0','step1','step2','step3','step4','step5','step5_shrink','step6','step7','step8','step9','dashboard','settings','tracking'];
for(const step of steps){
 const q=await setup(step), admin=steps.indexOf(step)>=11;
 try{
 if(admin){
 await q.act(async()=>q.loadGeneration({rootDir:'src',index:'index.js',env:{REACT_APP_MES_RELEASE:'a'.repeat(40)}}));await q.login(true);
 }else await q.start();
 const before=q.stats();
 const area=q.doc.getElementById('root');
 await q.tick(60000);await q.tick(1000);
 assert(q.scripts.length,area.innerText||area.textContent.slice(0,155));
 if(!admin)await q.stage();else {
  const js=q.scripts[0];await q.act(async()=>{q.loadGeneration({rootDir:'src',index:'index.js',env:{REACT_APP_MES_RELEASE:'b'.repeat(40)},script:js});js.onload();q.heads[0].onload()});
 }
 await q.settle();
 const after=q.stats();
 assert(!area.isConnected,'Old root retained '+area.textContent.slice(0,155));
 assert.equal(before.subscribed,after.subscribed);assert.equal(after.unsubscribed,0);
 assert.equal(after.writes,0);assert.equal(after.tabletReports,admin?0:2);q.assertClean();
 console.log('OK',step,before.subscribed,after.active);
 }catch(e){console.log('FAIL',step,e.message.slice(0,180),e.stack.split('\n').slice(1,3));process.exitCode=1}finally{q.close();}
}

})().catch(error=>{console.error(error);process.exitCode=1;});
