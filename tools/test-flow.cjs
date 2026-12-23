"use strict";
// Offline only. Extract the production handlers, bind an in-memory transaction and synthetic time.
const copy=x=>x==null?x:JSON.parse(JSON.stringify(x)),noop=()=>{},same=x=>x;
const A=(x,m)=>{if(!x)throw Error(JSON.stringify(m))};
const day=i=>new Date(Date.UTC(2027,0,1+i)).toISOString().slice(0,10);
const cut=src=>(a,b)=>{const i=src.indexOf(a),j=src.indexOf(b,i);A(i>=0&&j>i,[a,b]);return src.slice(i,j)};
const factory=(app,code,out)=>Function("env","with(env){\n"+(app.includes("function flowQty(")?cut(app)("function flowQty(","function FlowSplit("):"")+"\n"+code.replaceAll("export const ","const ")+"\nreturn {"+out+"};}");


async function testEarly(app,mixLabels){
 const p=cut(app),plan=Function(mixLabels.replaceAll('export ','')+';return makeMixPlan')();
 const fn=(code,out)=>factory(app,p('const includesShrinkageSpecimen =','const getExperimentalLabel =')+p('const getOrderProgress =','const DEFAULT_MASTER_SETTINGS =')+code,out);
 const h=k=>p('  const '+k+' =','\n  return (');
 const R=fn(p('  const reserveNumber =','  const validBlend =')+p('  const handleReleaseToWIP =','  // Zero-yield LOTs'),'handleReleaseToWIP,getOrderProgress,getPowderWeightKg'),
 W=fn(p('const warehouseBOM =','const mixSlot =')+p('  const calcPartialBOM =','  const receiptBusy =')+h('handleOutboundLot'),'handleOutboundLot,calcPartialBOM'),
 M=fn(p('  const origTotalWeight =','  // 배합 완료 처리')+h('handleCompleteMix'),'handleCompleteMix');
 const r={days:0,labels:0,duplicates:0,partial:0,qtyErrors:0,orderErrors:0,stockErrors:0,grams:0},seen=new Set();
 let serial=0;
 for(let t=Date.UTC(2027,0,1);t<Date.UTC(2030,0,1);t+=86400000){
 const i=++r.days%5,date=day(r.days-1),q=[96,97,160,185,192][i],id='QA'+r.days,key='orderList/'+id,inv='inventory/X';
 let d={[key]:{id,qty:q,singleWeight:[502,553,628,754,879][i],orderNo:id,status:'대기중',color:'QA',height:'25',releasedQty:0,isExperimental:false},[inv]:{id:'X',lot:'QA',type:'qa',weight:300}},commits=0;
 async function runTransaction(_,cb){const n={...d};let wrote=false;
 const set=({path:k},x)=>{wrote=true;n[k]=copy(x)};
 await cb({get:async({path:k})=>{A(!wrote,k);return{exists:()=>!!d[k],data:()=>copy(d[k])}},set,update:(o,x)=>{A(n[o.path],o.path);set(o,{...n[o.path],...x})}});
 d=n;commits++}
 const no=noop,msg=[],actions=[],v={db:{},runTransaction,ctx:{showToast:m=>msg.push(m),showConfirm:(m,f)=>actions.push(f)},getDocRef:(k,id)=>({id,path:k+'/'+id}),getColRef:same,doc:()=>({id:'qa'+ ++serial}),Date:{now:()=>t+ ++serial},getKST:()=>date+' 08:00:00',getKSTDateOnly:()=>date.slice(2).replaceAll('-',''),isFullyDefectiveClosed:no,getProductLabel:same,isTrialProduct:()=>false,isTrialId:()=>false,validBlend:()=>true,masterSettings:{MATERIAL_TYPES:['qa'],PRODUCT_COLORS:['QA']},getProductRatios:()=>({qa:1}),normalizeProductType:same,getExperimentalLabel:()=>'',shippingHistory:[],wipList:[],orderList:[d[key]],releaseQtyMap:{},setReleaseQtyMap:no,logProcessToGoogleSheet:no,console:{error:no},operators:{},serverTimestamp:()=>t,activeMaterials:['qa'],selectedLots:{qa:'X'},ratios:{qa:1},operator:'QA',residualMaterial:'qa',specialNote:'',setOperator:no,setSpecialNote:no,setIsShortageMode:no,setCompletedBatches:no,setResidualGrams:no,setSelectedLots:no};
 let n=0,expect=0,g=0;
 for(const part of [Math.floor(q/2),Math.ceil(q/2)]){
 v.releaseQtyMap[id]=part;
 const a=R(v);await a.handleReleaseToWIP(d[key]);const f=actions.shift();A(f,msg);await f();await f();A(d[key].releaseRevision===++n,msg);
 const k='wipList/'+d[key].lastReleaseId,w=d[k];A(w&&!seen.has(w.mixLot),msg);seen.add(w.mixLot);v.operators[w.id]='QA';
 const b=W(v),grams=plan(w,b.calcPartialBOM(w.type,w.singleWeight,w.qty,w).qa).grams;
 await b.handleOutboundLot(w);await b.handleOutboundLot(w);A(d[k].currentStep==='step2'&&plan(d[k]).grams===grams,msg);r.labels++;
 const half=r.days%2===0&&n===1,x=half?Math.round(grams/2):grams;if(half)r.partial++;
 Object.assign(v,{inventory:[d[inv]],activeJob:d[k],isShortageMode:half,completedBatches:String(Math.floor(x/15000)),residualGrams:String(x%15000)});
 const c=M(v);await c.handleCompleteMix();await c.handleCompleteMix();A(d[k].currentStep==='step3',msg);r.duplicates+=3;
 let y=0;for(let j=1;j<=part;j++)if(Number(a.getPowderWeightKg(w,j).toFixed(3))<=x/1000)y=j;
 if(d[k].qty!==y)r.qtyErrors++;v.wipList.push(d[k]);expect+=y;g+=x;
 }
 if(R(v).getOrderProgress(d[key],v.wipList,[]).remainingQty!==q-expect)r.orderErrors++;
 if(Math.round(d[inv].weight*1000)!==300000-g||Object.keys(d).filter(k=>k.startsWith('inventoryHistory/')).reduce((s,k)=>s+Math.round(d[k].qty*1000),0)!==g)r.stockErrors++;
 A(commits===6,msg);r.grams+=g;
 }
 return r;
}


async function testLine(app,unused,packaging){
 const sec=cut(app),get=k=>{const sub=cut(app.slice(app.indexOf("function Step"+k)));return factory(app,packaging+"\n"+sub("  const moveNext =","\n  return ("),"moveNext")};
 const M=get(3),P=get(4),I=get(6);
 const H=factory(app,packaging+"\n"+sec("const HEAT_FURNACE_IDS =","const DEFAULT_DRYING_ROOM =")+sec("  const handleFurnaceInfo = async","\n  const renderFurnace ="),"toggleHeating");
 const patched=app.includes("function flowQty(");
 const S=patched?factory(app,packaging+"\n"+sec("const includesShrinkageSpecimen =","const getExperimentalLabel =")+sec("const ensureWipUnlinked =","const SyncInput ="),"flowSplitTx,flowAmounts,flowQty,flowCanSplit,ensureWipUnlinked"):null;
 const stats={days:0,heat:0,normal:0,pairs:0,balance:0,split:0,blocked:0,defectLeaks:0,retries:0,inspected:0};
 for(let i=0;i<1096;i++){
   let db={},serial=0,log=[],notices=[],approve=[],time=day(i)+" 10:00:00";
   const qty=96+i%2,id="w1",key="wipList/"+id,fr="equipment/furnaces",desk="equipment/shrinkDesks",getDocRef=(c,k)=>({path:c+"/"+k,id:k}),doc=c=>getDocRef(c,"id"+ ++serial);
   const lot={id,qty,mixLot:"MIX-"+day(i).slice(2).replaceAll("-","")+"-123",type:"234 B1",height:"25",singleWeight:628,currentStep:"step3",details:"prior",orderId:"order"};
   db[key]=copy(lot);
   const tx=async(_,handler)=>{
    for(let attempt=0;;attempt++){
      const changes=[],res=await handler({get:async r=>{A(!changes.length,r.path);return {ref:r,exists:()=>!!db[r.path],data:()=>copy(db[r.path])}},
        set:(r,w)=>changes.push(()=>db[r.path]=copy(w)),update:(r,w)=>changes.push(()=>Object.assign(db[r.path],copy(w))),delete:r=>changes.push(()=>delete db[r.path])});
      if(i%13===0&&!attempt){stats.retries++;continue}
      changes.forEach(f=>f());return res;
    }
   };
   const rows=()=>Object.keys(db).filter(k=>k.startsWith("wipList/")).map(k=>copy(db[k]));
   const env={runTransaction:tx,ctx:{showToast:x=>notices.push(x),showConfirm:(_,f)=>approve.push(f)},setAlertModal:x=>notices.push(x.message),logProcessToGoogleSheet:async(...args)=>log.push(args),getDocRef,doc,getColRef:same,getKST:()=>time,getKSTDateOnly:()=>day(i).slice(2).replaceAll("-",""),getFirestore:noop,db:null,console:{error:noop},setDimensionWarning:noop,cloneDeep:copy,getFurnaceSlotLabel:same,calcAvg:()=>"10",masterSettings:{},getSeriesPressure:()=>10,formData:{w1:{operator:"QA",actualQty:qty,defects:0}},wipList:rows()};
   const run=async fn=>{await fn();while(approve.length)await approve.shift()()};
   const mold=M(env);await mold.moveNext(id);await mold.moveNext(id);A(db[key].currentStep==="step4"&&log.length===1,notices);
   const pair=i%3===0;
   env.wipList=rows();env.formData.w1={operator:"QA",qtyA:pair?48:0,qtyB:pair?qty-48:qty};
   const press=P(env);await press.moveNext(id);await press.moveNext(id);
   const formed=rows();A(formed.length===(pair?2:1)&&formed.every(w=>w.currentStep==="step5"&&w.details.includes("prior")),notices);
   if(pair)stats.pairs++;
   const furnace=(w,n)=>({isHeating:true,temp:"1050",startedAt:time,operator:"QA",memo:"",slotData:{L2:{qty:n,wipId:w.id,type:w.type,height:w.height,mixLot:w.mixLot}}});
   const fid=i%2?"2":"1",peer=fid==="1"?"2":"1";
   const w=formed[0],both=!pair&&i%4===1;
   db[desk]={};db[fr]={[fid]:furnace(w,48),[peer]:pair?furnace(formed[1],qty-48):both?furnace(w,qty-48):{slotData:{}}};
   async function finish(f){
     env.wipList=rows();env.furnaces=copy(db[fr]);const h=H(env);
     await run(()=>h.toggleHeating(f));A(!db[fr][f].isHeating,[i,notices]);stats.heat++;
     const before=JSON.stringify(db);await run(()=>h.toggleHeating(f));A(before===JSON.stringify(db),["repeated heat",notices]);
   }
   await finish(fid);
   if(!pair)A(db["wipList/"+w.id]?.qty===qty-48,["first partial",notices]);
   time=day(Math.min(i+1,1095))+" 14:00:00";
   if(pair||both)await finish(peer);
   else{
     db[fr][fid]=furnace(db["wipList/"+w.id],48);await finish(fid);
     if(qty===97){A(db["wipList/"+w.id].qty===1,"final unit");db[fr][fid]=furnace(db["wipList/"+w.id],1);await finish(fid)}
     stats.balance++;
   }
   const heated=rows();
   A(heated.every(x=>x.currentStep==="step5_shrink"&&x.details.includes("prior")&&x.heatTreatmentHistory.length>=1)&&new Set(heated.map(x=>x.mixLot)).size===heated.length&&heated.reduce((s,x)=>s+x.qty,0)===qty,[i,notices]);
   stats.normal+=qty;
   // Inspection is an independent fixture. The desk transaction is tested by testMid.
   const next=heated.find(w=>w.qty>1);next.currentStep="step6";next.shrinkageRate="20.10";db={["wipList/"+next.id]:next};
   env.wipList=env.pendingWip=rows();const all=i%7===0;
   env.formData={[next.id]:{operator:"QA",preMachiningOuterDia:"1",preMachiningHeight:"1",defects:all?next.qty:1,defectReason:"QA"}};
   const insp=I(env),before=next.qty;
   await run(()=>insp.moveNext(next.id));await run(()=>insp.moveNext(next.id));
   A(next.qty===(all?0:before-1)&&next.details.includes("prior"),[i,all,before,next.qty,notices.slice(-2)]);
   if(all&&next.currentStep!=="step6")stats.defectLeaks++;
   if(!all)A(next.currentStep==="step7",[i,all,before,next.qty,notices.slice(-2)]);stats.inspected++;
   if(patched){
     const s=S(env);
     for(const step of ["step1","step2","step3","step4","step6","step7"]){
       const original={...lot,currentStep:step};
       db={[key]:copy(original)};
       const split=async (base,n)=>tx(null,t=>s.flowSplitTx(t,base,n,"QA",doc("wipList"),rows(),[]));
       for(const n of [48,12]){
         const base=copy(db[key]);await split(base,n);const saved=JSON.stringify(db);
         let blocked=false;try{await split(base,n)}catch{blocked=true}
         A(blocked&&saved===JSON.stringify(db),["stale split",step]);stats.split++;stats.blocked++;
       }
       const list=rows();A(list.length===3&&db[key].qty===qty-60&&list.reduce((n,x)=>n+x.qty,0)===qty&&new Set(list.map(w=>w.mixLot)).size===3&&list.every(w=>w.details.includes("prior")&&w.orderId===original.orderId),step);
       if(step==="step1"||step==="step2")A(list.every(w=>/^MIX-\d{6}-\d{3}$/.test(w.mixLot)),step);
       A(!s.flowCanSplit({...original,packLot:"F"})&&!s.flowCanSplit({...original,isExperimental:true}),"locked identity");
       let blocked=false;try{await tx(null,t=>s.ensureWipUnlinked(t,id,db[key],"delete"))}catch{blocked=true}A(blocked,"split history");
     }
     for(const kg of [0.123,14.999,15,15.001,30.546,61.117]){
       const a=(i%501+1)/1000,b=0.222,c=1-a-b;
       const bom=s.flowAmounts(kg,{a,b,c});
       A(Math.round(Object.values(bom).reduce((u,x)=>u+x,0)*1000)===Math.round(kg*1000),"rounding");
     }
   }
   stats.days++;
 }
 return stats;
}


async function testMid(app) {
 const cutDesk=cut(app.slice(app.indexOf("function Step5_5Shrinkage(")));
 const body=cutDesk("const emptyDesk =","useEffect(")+cutDesk("const deskVersion =","const saveDesk =")+cutDesk("const buildSpecimenMeasurementText =","const handleDeskInfo =")+cutDesk("const finalizeProcess =","const handleGroupChange =");
 const launch=factory(app,body,"finalizeProcess");
 const counts={days:0,completed:0,blocked:0,loss:0,failed:0};
 for(let t=Date.UTC(2027,0,1);t<Date.UTC(2030,0,1);t+=86400000){
   const kind=["normal","changedDesk","changedMix","failedCommit","fixedRandom"][counts.days++%5];
   const now=new Date(t).toISOString().slice(0,19).replace("T"," "),success=kind==="normal"||kind==="fixedRandom";
   const recovery=counts.days%10===1;
   const desk={batchId:(recovery?"recovery-":"B")+t,step:2,slotData:{},operator:"QA",revision:1,queue:[]};
   let data={},modal={isOpen:true},n=0,logs=[],alerts=[];
   for(const [id,k] of [["a","L2"],["b","R2"]]){
     const lot={mixLot:"MIX-QA-"+id,qty:24,type:"234 B1",height:"25"};
     data["wipList/"+id]={...lot,id,currentStep:"step5_shrink",details:"prior-"+id,furnaceSlots:[{furnaceId:"1",slotId:k,qty:24}]};
     desk.slotData[k]={...lot,wipId:id,furnaceId:"1",furnaceSlotId:k,measurements:[{preArea:"100",postArea:"64",position:"L",calcShrink:"20.00"}],slotAvgShrink:"20.00"};
   }
   data["equipment/shrinkDesks"]={1:copy(desk)};
   if(recovery)data["shrinkArchives/"+desk.batchId]={kind:"recovery-source",originalDesk:copy(desk)};
   if(kind==="changedDesk")data["equipment/shrinkDesks"][1].revision++;
   if(kind==="changedMix")data["wipList/b"].mixLot="MIX-OTHER";
   const before=JSON.stringify(data),math=Object.create(Math);
   if(kind==="fixedRandom")math.random=()=>0.444;
   const scope={getFirestore:noop,Math:math,Date:{now:()=>t},getKST:()=>now,doc:col=>{const id="auto"+(++n);return {id,path:col+"/"+id}},getColRef:same,getDocRef:(x,y)=>x+"/"+y,getFurnaceSlotLabel:same,getFurnaceLabel:same,analyzedBatch:{current:desk},runTransaction:async(_,cb)=>{
     const next=copy(data),key=r=>r.path||r;
     await cb({get:async r=>({ref:r,exists:()=>!!data[key(r)],data:()=>copy(data[key(r)])}),set:(r,d)=>next[key(r)]=copy(d),delete:r=>delete next[key(r)]});
     if(kind==="failedCommit")throw Error("synthetic commit failure");data=next;
   },setAlertModal:m=>alerts.push(m),setLotSplitModal:s=>modal=typeof s==="function"?s(modal):s,ctx:{showToast(){}},logProcessToGoogleSheet:async(...args)=>logs.push(args),console:{error(){}}};
   const lots=Object.entries(desk.slotData).map(([sId,s])=>({finalShrink:"20.00",wipId:s.wipId,slots:[{...s,sId,shrinkVal:20}]}));
   await launch(scope).finalizeProcess("1",lots,[]);
   const rows=Object.entries(data).filter(([k])=>k.startsWith("wipList/")).map(([,w])=>w);
   if(rows.reduce((n,w)=>n+Number(w.qty),0)!==48)counts.loss++;
   const ok=success ? rows.length===2&&rows.every(w=>w.currentStep==="step6"&&w.qty===24&&w.details.includes("prior-"))&&data["shrinkArchives/"+desk.batchId+(recovery?"-completed":"")]?.completedAt===now&&(!recovery||data["shrinkArchives/"+desk.batchId]?.kind==="recovery-source")&&logs.length===2&&!alerts.length : JSON.stringify(data)===before&&!logs.length&&alerts.length>0;
   if(!ok||modal.isOpen)counts.failed++;else if(success)counts.completed++;else counts.blocked++;
 }
 return counts;
}


async function testDesk(app){
 const sec=cut(app.slice(app.indexOf("function Step5_5Shrinkage(")));
 const make=factory(app,sec("const emptyDesk =","useEffect(")+sec("const deskVersion =","const saveDesk =")+sec("const splitDeskLot =","const selectBatch =")+sec("const unlockPreSintering =","const analyzeAndSaveLots ="),"splitDeskLot,unlockPreSintering");
 let completed=0,blocked=0,unlockRejected=0;
 for(let i=0;i<1096;i++){
  const a={wipId:"a",mixLot:"MIX-A",qty:24,measurements:[{preArea:"100",postArea:"64"}]};
  const batch={step:2,batchId:"b"+i,revision:12,operator:"QA",memo:"memo",slotData:{L1:copy(a),R1:copy(a),L2:{...a,wipId:"b",mixLot:"MIX-B"}},queue:[{batchId:"keep",slotData:{}}]};
  const desk="equipment/shrinkDesks",db={[desk]:{1:copy(batch)},"wipList/a":{qty:48,currentStep:"step5_shrink",mixLot:a.mixLot}},logs=[];
  let confirm;
  const env={getFirestore:noop,getDocRef:(k,id)=>k+"/"+id,getColRef:same,doc:()=>({id:"new-"+i}),getKST:()=>day(i),dirty:{current:{}},shrinkDesksRef:{current:{1:copy(batch)}},cloneDeep:copy,ctx:{showConfirm:(m,f)=>confirm=f,showToast:noop},guarded:f=>f(),runTransaction:async(_,f)=>{
    const writes=[];await f({get:async r=>({exists:()=>!!db[r],data:()=>copy(db[r])}),set:(k,v)=>writes.push([k,copy(v)])});
    for(const [k,v] of writes){logs.push(k);db[k]=v}
  }};
  const h=make(env);h.splitDeskLot(1,"a");
  if(i%2)db[desk][1].revision++;
  const before=JSON.stringify(db);
  try{await confirm()}catch(e){if(!(i%2))throw e}
  const active=db[desk][1];
  if(i%2){
    A(!logs.length&&before===JSON.stringify(db),"stale split");blocked++;
  }else{
    A(Object.keys(active.slotData).length===2&&active.queue.length===2&&active.queue[1].batchId==="keep"&&active.queue[0].slotData.L2.wipId==="b"&&active.queue[0].memo==="memo"&&active.slotData.R1.measurements[0].postArea==="64"&&db["shrinkArchives/new-"+i+"-before"].slotData.L2.wipId==="b"&&db["wipList/a"].qty===48,"desk state");completed++;
  }
  const frozen=JSON.stringify(db);
  try{await h.unlockPreSintering(1)}catch(e){if(e.message.includes("작업이 변경"))unlockRejected++}
  A(frozen===JSON.stringify(db),"unlock overwrite");
 }
 return {completed,blocked,unlockRejected};
}


async function testLate(app,unused,packagingLot,labelManufacturingDate){
 const n=1096,sec=cut(app),patched=app.includes("function flowQty(");
 const code=[packagingLot,labelManufacturingDate,sec("const normalizeProductType =","const getSeriesKey ="),sec("const getProductSKU =","const LotLink ="),sec("const includesShrinkageSpecimen =","\n"),sec("const getPrintableShrinkage =","const isLabSlotId ="),sec("const handleRoomConfig =","\n  return (\n"),sec("const moveNext = async (wipId)","const downloadFLotTest ="),sec("const readPlan = w =>","const plannedLots ="),sec("const handleShip = async","const inventorySummary = finishedWip")].join("\n");
 const make=factory(app,code,"dry:handleStartDrying,save:handleCompData,done:handleCompleteItem,print:handlePrintLabel,pack:moveNext,ship:handleShip,batch:handleBatchShip"),lots=new Set(),ids=new Set(),jobs=new Set();
 let total=0,defects=0,shipped=0,retries=0,logs=0,archives=0,failures=0,conflicts=0,zeroHeld=0;
 for(let i=0;i<n;i++){
  let cur=i,unavailable=false;
  const id="W"+i,key="wipList/"+id,r="equipment/dryingRoom",qty=48+i%3,d=i%4,p=i%3,good=qty-d-p,Q=[],msg=[];
  const db={[r]:{operator:"QA",temp:"60",humidity:"20",completionData:{}},[key]:{id,qty,type:i%2?"234 BL3":"345 B1",height:i%2?"25":"30",mixLot:"MIX-SIM-"+i,currentStep:"step7",shrinkageStatus:"measured",shrinkageRate:"20.20",details:"prior history",shrinkageHistory:[{batchId:"sim-"+i}],mixConsumption:{source:"virtual"},flowParents:[{id:"origin",lot:"MIX-QA"}]}};
  const ok=x=>A(x,[i,msg.slice(-4)]);
  const env={document:{querySelector:()=>null,querySelectorAll:()=>[]},process:{env:{REACT_APP_PACKAGING_F_LOT:"true"}},ctx:{showToast:(...a)=>msg.push(a),showConfirm:(_,f)=>Q.push(f)},db:null,getKST:()=>day(cur)+" 09:30:00",logProcessToGoogleSheet:()=>logs++,getDocRef:(c,k)=>c+"/"+k,doc:(_,c,k)=>({path:c+"/"+k,id:k}),serverTimestamp:()=>1,getFirestore:noop,console:{error:noop},setPrinting:noop,setPrintedStatus:noop,setLabelPreview:noop,printedStatus:{},printingRef:{current:new Set()},setShippingIds:noop,setBatchRunning:noop,setPlanShipData:noop,setBatchExcluded:noop,setShipData:noop,planShipData:{},batchOperator:"QA",batchExcluded:{},shippingBusy:{current:new Set()},previewOnly:false,formData:{[id]:{defects:String(p),defectReason:"QA",operator:"QA"}},shipData:{},
   runTransaction:async(_,fn)=>{
    const path=x=>x.path||x;
    for(let a=0;;a++){
     const w=[],res=await fn({get:async x=>{ok(!w.length);return {exists:()=>!!db[path(x)],data:()=>copy(db[path(x)])}},set:(x,v,o)=>w.push(()=>{
      const k=path(x);
      if(k===r){db[k].completionData[id]={...db[k].completionData[id],...v.completionData[id]};return}
      if(k.startsWith("print-queue/")){ok(!jobs.has(k)&&v.quantity===good);jobs.add(k)}
      if(k.startsWith("shippingHistory/")){ok(!ids.has(k)&&v.packLot===db[key].packLot&&v.productionLot===db[key].mixLot);ids.add(k);shipped+=v.qty}
      db[k]={...(o?.merge?db[k]:{}),...copy(v)}
     }),update:(x,v)=>w.push(()=>Object.assign(db[path(x)],copy(v))),delete:x=>w.push(()=>delete db[path(x)])});
     if(unavailable)throw Error("offline");
     if(!a&&i%7===0){retries++;continue}
     w.forEach(f=>f());return res
    }
   }};
  const fresh=()=>{env.wipList=[copy(db[key])];env.room=copy(db[r]);return make(env)};
  await fresh().dry(id);ok(db[key].currentStep==="step7_drying");
  await fresh().save(id,"defects",String(d));await fresh().save(id,"reason","QA");
  if(patched){
    const stale=fresh();db[r].completionData[id].reason="other";await stale.save(id,"reason","stale","QA");
    ok(db[r].completionData[id].reason==="other");conflicts++;
    env.document.querySelector=()=>true;await fresh().done(id);ok(db[key].currentStep==="step7_drying");env.document.querySelector=()=>null;
  }
  await fresh().done(id);
  const lot=db[key].packLot;
  ok(lot&&!lots.has(lot)&&db[key].qty===qty-d&&db[key].currentStep==="step8");lots.add(lot);
  cur=Math.min(n-1,i+i%2);
  const a=fresh();await a.print(id);await a.print(id);ok(jobs.size===i+1);
  db["print-queue/"+db[key].labelPrintJobId].status="printed";
  const b=fresh();await b.pack(id);await b.pack(id);ok(db[key].currentStep==="done"&&db[key].qty===good);
  db[key].shippingPlan={qty:good,date:day(cur),destination:"QA",revision:"a"};
  env.planShipData[id]={qty:19};await fresh().ship(env.wipList[0],true);const confirm=Q.shift();ok(confirm);await confirm();await confirm();
  ok(db[key]?.qty===good-19&&db[key]?.shippingPlan?.qty===good-19);
  cur=Math.min(n-1,cur+1);env.planShipData={[id]:{operator:"QA2"}};
  const start=()=>i%2?fresh().batch(env.wipList):fresh().ship(env.wipList[0],true);
  const original=copy(db[key]),before=JSON.stringify(db);
  await start();ok(Q.length===1);unavailable=true;await Q.shift()();ok(JSON.stringify(db)===before);failures++;unavailable=false;
  await start();ok(Q.length===1);await Q.shift()();ok(!db[key]);
  const final=Object.entries(copy(db)).find(([k,x])=>k.startsWith("shippingHistory/")&&x.remainingQty===0)?.[1];
  ok(final.details===original.details&&final.details.includes("prior history"));
  if(final.processArchive){
    const restored={...final.processArchive.fields,details:final.details};
    ok(final.sourceWipId===id&&final.operator==="QA2"&&Object.keys(original).every(k=>JSON.stringify(original[k])===JSON.stringify(restored[k])));
    archives++;
  }
  if(i%7===0&&patched){
    db[key]={...original,currentStep:"step7_drying",qty:2,packLot:null,labelPrintedAt:null,labelPrintJobId:null};
    db[r].completionData[id]={reason:"QA",defects:"2"};
    await fresh().done(id);ok(Q.length===1);await Q.shift()();
    ok(db[key].currentStep==="step7"&&db[key].qty===0&&!db[key].packLot&&!db[r].completionData[id]);
    await fresh().dry(id);ok(db[key].currentStep==="step7");zeroHeld++;
  }
  total+=qty;defects+=d+p;ok(total===defects+shipped&&ids.size===2*(i+1));
 }
 return {days:n,total,defects,shipped,lots:lots.size,prints:jobs.size,shipments:ids.size,logs,retries,archives,failures,conflicts,zeroHeld};
}



// Use the release handler, including the tablet form, transaction checks and order calculation.
// Only synthetic WIPs are used. Never connect to a database or sheet.
async function testMoldingOverrun(app){
  const part=cut(app.slice(app.indexOf("function Step3FirstMolding("))),sec=cut(app);
  const shared=sec("const ensureWipUnlinked =","const SyncInput =")+
    sec("const getOrderProgress =","const DEFAULT_MASTER_SETTINGS =");
  const bind=factory(app,shared+part("  const handleDataChange =","\n  return ("),"handleDataChange,resetMoldingRow,moveNext,getOrderProgress");
  const holds=factory(app,part("  useUpdateHold(","  const handleDataChange ="),"");
  const ui=part('    const actualQtyValue =','1차 성형 완료</button>');
  A(ui.includes('overrun>0')&&ui.includes('초과 생산 사유 (필수)')&&ui.includes('d.overrunReason')&&!ui.includes('max={wip.qty}'),"overrun UI");
  const stat={days:0,confirmed:0,blocked:0,stale:0,retries:0,repeat:0,zeroYield:0};
  function fixture(i,qty=96,extra={}){
    const w={id:"qa",orderId:"QA-order",mixLot:"MIX-QA-"+i,type:"QA",height:"25",currentStep:"step3",weight:"60.000",qty,
      details:"[previous]",mixConsumption:{weight:"60.000",qty},moldingOverrunHistory:[{reason:"earlier"}],...extra};
    const id=w.id,ref="wipList/"+id,db={[ref]:copy(w)},alerts=[],dialogs=[],logs=[],reads=[],writes=[];
    let held=false;
    const env={db:null,formData:{},pendingWip:[copy(w)],wipList:[copy(w)],isFullyDefectiveClosed:x=>x.currentStep==="scrapped",
      getKST:()=>day(i)+" 10:30:00",getDocRef:(c,k)=>c+"/"+k,getSeriesPressure:()=>1,masterSettings:{},validTrialLot:x=>x.trialValid,
      ctx:{showConfirm:(msg,confirm)=>dialogs.push({msg,confirm}),showToast:(msg,kind)=>alerts.push({msg,kind})},
      logProcessToGoogleSheet:(...args)=>logs.push(args),useUpdateHold:x=>{held=x},setFormData:f=>{env.formData=f(env.formData)},
      runTransaction:async(_,fn)=>{
        for(let attempt=0;;attempt++){
          const changes=[];
          await fn({
            get:async k=>{A(!changes.length,"read after write");reads.push(k);return {exists:()=>!!db[k],data:()=>copy(db[k])}},
            update:(k,v)=>changes.push([k,copy(v)])
          });
          if(env.retry&&!attempt){stat.retries++;continue}
          if(env.fail)throw Error("simulated offline");
          for(const [k,v] of changes){A(k===ref,"unrelated write");Object.assign(db[k],v);writes.push(k)}
          return;
        }
      }
    };
    const h=bind(env);
    const edit=values=>Object.entries(values).forEach(([k,v])=>h.handleDataChange(id,k,v));
    const submit=()=>h.moveNext(id);
    const fill=(over={})=>edit({actualQty:"98",operator:"QA",defects:"0",overrunReason:"same mix",...over});
    const current=()=>db[ref];
    const idle=()=>A(!logs.length&&!writes.length,["unexpected commit",i]);
    const blocked=()=>{idle();A(!dialogs.length&&alerts.at(-1)?.kind==="error",["expected guard",i]);stat.blocked++};
    return {db,w,h,env,id,current,edit,fill,submit,dialogs,logs,alerts,reads,writes,idle,blocked,held:()=>{holds(env);return held}};
  }
  for(let i=0;i<1096;i++){
    const q=[96,97,48,1,192][i%5],n=q+(i%5===0?2:i%4+1),bad=i%17===16?n:i%Math.min(4,n);
    const t=fixture(i,q);
    t.fill({actualQty:String(n),defects:String(bad),defectReason:"QA defect",specialNote:"note",overrunReason:"   "});
    await t.submit();t.blocked();
    t.edit({overrunReason:"same mix"});A(t.held(),"unsaved form hold");
    await t.submit();t.idle();A(t.dialogs.length===1,"need explicit review");
    const cancelled=t.dialogs.shift();
    A([t.w.mixLot,"투입 "+q,"실성형 "+n,"초과 +"+(n-q),"불량 "+bad,"양품 "+(n-bad),"same mix"].every(x=>cancelled.msg.includes(x)),"confirmation totals");
    t.idle();A(t.held()&&t.env.formData[t.id].overrunReason==="same mix","cancel keeps draft");
    await t.submit();
    const accept=t.dialogs.shift().confirm;
    if(i%11===0){t.env.fail=true;await accept();t.idle();t.env.fail=false;A(t.held(),"retry preserves draft")}
    t.env.retry=i%7===0;
    await accept();await accept();
    const live=t.current(),event=live.moldingOverrunHistory.at(-1);
    A(live.qty===n-bad&&live.currentStep===(bad===n?"step3":"step4")&&t.logs.length===1&&t.writes.length===1,["overrun transfer",i,t.alerts]);
    A(live.moldingOverrunHistory.length===2&&event.inputQty===q&&event.actualQty===n&&event.goodQty===n-bad&&event.defectQty===bad&&event.excessQty===n-q&&event.reason==="same mix"&&event.operator==="QA"&&event.sourceWipId===t.id&&event.confirmedAt.startsWith(day(i)),"history");
    A(live.details.startsWith("[previous]")&&!live.details.includes("미성형:-")&&live.details.includes("same mix")&&live.details.includes("note")&&t.logs[0][3].details.includes("same mix")&&t.logs[0][1].qty===n-bad,"trace");
    A(JSON.stringify(live.mixConsumption)===JSON.stringify(t.w.mixConsumption)&&live.weight===t.w.weight,"preserve materials");
    const p=t.h.getOrderProgress({id:t.w.orderId,qty:q},[live],[]);
    A(p.orderQty===q&&p.remainingQty===Math.max(0,q-n+bad)&&p.overQty===Math.max(0,n-bad-q),"order progress");
    if(n===bad)stat.zeroYield++;
    stat.days++;stat.confirmed++;stat.repeat++;
    const s=fixture(i);s.fill();await s.submit();
    Object.assign(s.current(),i%2?{qty:48,flowSequence:1}:{details:"newer record"});
    await s.dialogs.shift().confirm();s.blocked();stat.stale++;
    s.env.wipList=s.env.pendingWip=[copy(s.current())];
    await s.submit();s.blocked();A(s.held(),"changed input hold");
    s.h.resetMoldingRow(s.current());A(s.held(),"reset requires consent");s.dialogs.shift().confirm();
    A(!s.env.formData[s.id],"row reset");
  }
  for(const over of [{operator:" "},{overrunReason:""},{overrunReason:"x".repeat(251)},{actualQty:"98.2"},{actualQty:"1e3"},{actualQty:"0"},{defects:"99"},{defects:"98",defectReason:""},{defects:"-1"}]){
    const t=fixture(1);t.fill(over);await t.submit();t.blocked();
  }
  for(const changes of [{labelPrintedAt:"stamp"},{packLot:"F-QA"},{labelPrintJobId:"job"},{shippingPlan:{qty:1}},{heatFurnaceSplit:{pending:true}},{moldingOverrunHistory:"legacy"},{id:"T123_QA",type:"123 QA",trialValid:false}]){
    const t=fixture(1,96,changes);t.fill();await t.submit();if(t.dialogs.length)await t.dialogs.shift().confirm();t.blocked();
  }
  for(const c of ["furnaces","shrinkDesks","dryingRoom"]){
    const t=fixture(2);t.fill();await t.submit();
    t.db["equipment/"+c]=c==="dryingRoom"?{dryingWipIds:[t.id]}:{1:{slotData:{L2:{wipId:t.id}}}};
    await t.dialogs.shift().confirm();t.blocked();
  }
  for(const actual of [95,96]){
    const t=fixture(3);t.fill();t.edit({actualQty:String(actual),specialNote:"loss"});
    A(!t.env.formData[t.id].overrunReason,"clear inactive reason");await t.submit();
    if(actual===95)await t.dialogs.shift().confirm();
    A(t.current().qty===actual&&t.current().currentStep==="step4"&&t.current().moldingOverrunHistory.length===1&&t.reads.length===1,"original normal and loss paths");
  }

  // An excess is measured before defects. The same parent record follows the press split
  // and the final dispatch archive, without creating a separate inventory adjustment.
  const press=factory(app,cut(app.slice(app.indexOf("function Step4SecondMolding(")))("  const moveNext =","\n  return ("),"moveNext,flowArchive");
  for(const rejected of [0,1,2]){
    const t=fixture(2);
    t.fill({defects:String(rejected),defectReason:"QA"});await t.submit();
    const accept=t.dialogs.shift().confirm;
    await accept();await accept();
    A(t.current().qty===98-rejected&&t.current().currentStep==="step4"&&t.writes.length===1,"96 to 98");
    const parent=copy(t.current()),children=[];
    let ids=0,removed=false;
    const p=press({...t.env,wipList:[parent],getColRef:same,doc:()=>({id:"auto"+ ++ids}),calcAvg:()=>"1",
      formData:{[t.id]:{operator:"QA",qtyA:48,qtyB:50-rejected}},splitPackagingIdentity:x=>({...x,packagingIdentitySplit:true}),
      runTransaction:(_,fn)=>fn({get:async()=>({exists:()=>true,data:()=>copy(parent)}),
        set:(ref,w)=>children.push(copy(w)),delete:()=>{removed=true}})
    });
    await p.moveNext(t.id);
    A(removed&&children.length===2&&children.reduce((sum,x)=>sum+x.qty,0)===98-rejected,"second press split");
    for(const child of children){
      const stored=p.flowArchive(child,child.id).fields;
      A(stored.moldingOverrunHistory.at(-1).sourceWipId===t.id&&stored.mixConsumption.qty===96&&child.details.includes("same mix"),"archive origin");
    }
  }
  return stat;
}

// Read the actual final-build averaging function and run each saved handler
// against an in-memory transaction. No production records or network access.
async function testExperimentalMeasurements(app) {
  const stats={cases:0,stored:0,blocked:0};
  const cases=[
    {values:["99.10","",""],expect:"99.10",mass:"0.00"},
    {values:["","99.10","99.30"],expect:"99.20",mass:"0.00"},
    {values:["99.10","99.20","99.30"],expect:"99.20",mass:"99.20"},
    {values:[""," ",""],expect:"-",mass:"0.00"},
    {values:["99.10","invalid",""],expect:"입력오류",mass:"0.00"}
  ];
  for(const [step,next] of [[3,4],[4,5]]) {
    const block=app.slice(app.indexOf("function Step"+step),app.indexOf("function Step"+next));
    const sec=cut(block);
    const avg=sec("  const calcAvg =","  const moveNext =");
    const handler=sec("  const moveNext =","\n  return (");
    const bind=factory(app,avg+handler,"calcAvg,moveNext");
    A(block.includes("wip.isExperimental === true")&&block.includes("1~3"),"experimental preview and labels");
    for(const c of cases) for(const experimental of [true,false]) {
      let w={id:"qa",qty:3,type:"QA",height:"25",orderId:"order",mixLot:"MIX-QA",isExperimental:experimental,currentStep:"step"+step,details:"prior"};
      let saved=[],logs=[],alerts=[],idx=0;
      const [v1,v2,v3]=c.values;
      const fields=step===3?{d1:v1,d2:v2,d3:v3,h1:v1,h2:v2,h3:v3,w1:"600",w2:"602",w3:""}:
      {qtyA:1,qtyB:2,d1A:v1,d2A:v2,d3A:v3,h1A:v1,h2A:v2,h3A:v3,d1B:v1,d2B:v2,d3B:v3,h1B:v1,h2B:v2,h3B:v3};
      const data={operator:"QA",actualQty:"3",...fields};
      const ctx={showToast:(msg,kind)=>alerts.push(kind),showConfirm:()=>{throw Error("unexpected confirmation")}};
      const env={ctx,db:null,formData:{qa:data},pendingWip:[w],wipList:[w],getSeriesPressure:()=>75,masterSettings:{},getKST:()=> "2027-01-01 12:00:00",getColRef:same,getDocRef:(c,id)=>({id}),doc:()=>({id:"child"+ ++idx}),splitPackagingIdentity:copy,
        logProcessToGoogleSheet:(...args)=>logs.push(args),runTransaction:async(_,fn)=>fn({get:async()=>({exists:()=>true,data:()=>copy(w)}),update:(_,x)=>saved.push({...w,...x}),set:(_,x)=>saved.push(copy(x)),delete:noop})};
      const b=bind(env),expected=experimental?c.expect:c.mass;
      A(b.calcAvg(v1,v2,v3,2,experimental)===expected,["avg",step,experimental,c]);
      await b.moveNext(w.id);stats.cases++;
      if(expected==="입력오류"){A(!saved.length&&!logs.length&&alerts.at(-1)==="error","invalid not saved");stats.blocked++;continue}
      A(saved.length===(step===3?1:2)&&logs.length===saved.length,[step,experimental,c,alerts]);
      for(const [i,row] of saved.entries()){
        A(row.details.includes("직경:"+expected+"mm")&&row.details.includes("높이:"+expected+"mm")&&row.details.startsWith("prior"),["history",step,c]);
        A(logs[i][3].measurements.includes("직경:"+expected+"mm")&&logs[i][3].measurements.includes("높이:"+expected+"mm"),["sheet",step,c]);
        if(step===3)A(logs[i][3].measurements.includes("무게:"+(experimental?"601.0":"0.0")+"g"),"weight average");
      }
      stats.stored+=saved.length;
    }
  }
  return stats;
}

// Only the settings component is evaluated. Keep all recipes and writes synthetic.
async function testRecipePercent(app) {
  const pick = cut(app);
  const defs = pick("const TRIAL_COLORS =", "const isTrialProduct =") +
               pick("const trialRatiosValid =", "const trialRatios =");
  const section = pick("function Step10Settings(", "\n  return (");
  const bind = Function("env", "with(env){\n" + defs + section +
    "\nreturn {recipeStatus,handleRatioChange,handleSave,handleSafetyThresholdChange}; }\nreturn Step10Settings; }");
  const color = "345 QA", other = "234 QA", trial = "123 BL3";
  const master = {
    PRODUCT_COLORS:[color,other,trial,"123 B1"],
    MATERIAL_TYPES:["X","Y","Z","4YF","4YF-Y","5E-P"],
    RATIO_BY_COLOR:{
      [color]:{X:0.7123,Y:0.285,Z:0.0027}, [other]:{X:0.33333333,Y:0.66666667},
      [trial]:{"4YF":0.7,"4YF-Y":0.3,"5E-P":0},"123 B1":{"4YF":0,"4YF-Y":0,"5E-P":0}
    },
    SAFETY_THRESHOLD:{X:"45"}, WEIGHT_BY_SERIES:{"234":{"25":520}}, sentinel:{keep:true}
  };
  const before = JSON.stringify(master);
  let state=[], cursor=0, held=false, writes=[], notes=[];
  const env = {
    useState(seed) {
      const i = cursor++;
      if (!(i in state)) state[i] = seed;
      return [state[i], update => {state[i] = typeof update === "function" ? update(state[i]) : update;}];
    },
    useEffect:noop,useUpdateHold:v=>{held=v;},cloneDeep:copy,getProductLabel:same,
    getDocRef:(c,k)=>c+"/"+k,setDoc:async (ref,obj)=>{A(ref==="equipment/settings","settings only");writes.push(copy(obj));},
    getSeriesHeights:()=>[],Settings:()=>null,Flame:()=>null,Save:()=>null
  };
  const props = {masterSettings:master,ctx:{showToast:(s,k)=>notes.push([s,k])}};
  const editor = bind(env);
  const render = () => {cursor=0;return editor(props);};
  const edit = (k,m,v) => {render().handleRatioChange(k,m,v);return render().recipeStatus(k);};
  const store = async () => {await render().handleSave();return writes.at(-1);};
  let blocked=0;
  async function reject(k) {
    const count = writes.length;
    notes=[];
    await store();
    A(writes.length===count && notes.at(-1)?.[1]==="error" && notes.at(-1)[0].includes(k),["rejected",k,notes]);
    blocked++;
  }
  const info = render().recipeStatus(color);
  A(!held && !info.warning && info.fields.X.value==="71.23" && info.fields.Z.value==="0.27" && info.total==="합계 100.00%","percent display");
  A(render().recipeStatus("123 B1").emptyTrial && !render().recipeStatus(trial).warning,"trial setup");
  A(JSON.stringify(await store())===before,"no edit round trip");
  edit(color,"X","71.230");
  A(JSON.stringify(await store())===before && render().recipeStatus(color).fields.X.value==="71.23" && !held,"equal edit releases update hold");
  const cases=[
    ["71.22","99.99%","부족"],["71.24","100.01%","초과"],["71.22999","99.99999%","부족"],
    ["71.2300000001","100.0000000001%","초과"],["0.7123","29.4823%","부족"],
    ["","확인","입력"],["-1","확인","입력"],["1e2","확인","입력"],["100.01","확인","입력"],
    ["NaN","확인","입력"],[".","확인","입력"],["70%","확인","입력"]
  ];
  for (const [v,total,msg] of cases) {
    const x=edit(color,"X",v);
    A(held && x.fields.X.value===v && x.total.includes(total) && x.warning.includes(msg),[v,x]);
    await reject(color);
  }
  A(edit(color,"X","70.").fields.X.value==="70.","decimal draft");
  edit(color,"Y","29.73");
  const expected=copy(master);
  expected.RATIO_BY_COLOR[color]={X:0.70,Y:0.2973,Z:0.0027};
  A(JSON.stringify(await store())===JSON.stringify(expected),"only changed fractions persisted");
  state=[];
  props.masterSettings=copy(expected);
  A(render().recipeStatus(color).fields.Y.value==="29.73" && !held,"saved percent reload");
  edit(other,"X","0"); edit(other,"Y","0"); await reject(other);
  edit(other,"X","100");
  edit(trial,"4YF","0"); edit(trial,"4YF-Y","100"); await reject(trial);
  edit(trial,"4YF-Y","0");
  A(render().recipeStatus(trial).emptyTrial,"unregistered trial");
  expected.RATIO_BY_COLOR[other]={X:1,Y:0};
  expected.RATIO_BY_COLOR[trial]={"4YF":0,"4YF-Y":0,"5E-P":0};
  render().handleSafetyThresholdChange("X","67");
  expected.SAFETY_THRESHOLD.X="67";
  A(JSON.stringify(await store())===JSON.stringify(expected),"zero trials and non-BOM settings");
  state=[];
  props.masterSettings=copy(master);
  props.masterSettings.RATIO_BY_COLOR[other]={X:0,Y:0};
  render().handleSafetyThresholdChange("X","69");
  A((await store()).SAFETY_THRESHOLD.X==="69","legacy untouched zero row");
  A(JSON.stringify(master)===before,"master object unmodified");

  // Also render the real JSX and drive its bound input and save handlers during the production build.
  let jsx=false;
  if (require.main===module) {
    const code=require("@babel/core").transformSync(app.slice(app.indexOf("function Step10Settings(")),{
      babelrc:false,configFile:false,presets:[["@babel/preset-react",{runtime:"classic"}]]
    }).code;
    env.React=require("react");
    const form=Function("env","with(env){\n"+defs+code+"\nreturn Step10Settings;}")(env);
    const elements=()=>{
      cursor=0;
      const tree=form(props),nodes=[];
      function visit(n){
        if(Array.isArray(n))return n.forEach(visit);
        if(n && n.props){nodes.push(n);visit(n.props.children);}
      }
      visit(tree);
      return nodes;
    };
    state=[];props.masterSettings=copy(master);
    const input=elements().find(n=>n.props["aria-label"]===color+" X (%)");
    A(input?.props.value==="71.23" && input.props.inputMode==="decimal","bound percent input");
    input.props.onChange({target:{value:"71.22"}});
    const nodes=elements(),count=writes.length;
    A(nodes.some(n=>n.props.role==="alert" && JSON.stringify(n.props.children).includes("99.99%")),"inline warning");
    await nodes.find(n=>n.type==="button" && n.props.onClick).props.onClick();
    A(writes.length===count && notes.at(-1)[1]==="error","screen blocked invalid save");
    jsx=true;
  }
  return {blocked,jsx,roundTrips:writes.length};
}

async function verify(app,mix,pack,date){
 const percent=await testRecipePercent(app);
 const experimental=await testExperimentalMeasurements(app);
 const overrun=await testMoldingOverrun(app);
 const args=[app,mix,pack,date];
 const early=await testEarly(...args),line=await testLine(...args),mid=await testMid(app),desk=await testDesk(app),late=await testLate(...args);
 A(early.days===1096&&early.partial===548&&early.labels===2192&&!early.qtyErrors&&!early.orderErrors&&!early.stockErrors,early);
 A(line.days===1096&&line.normal===105764&&line.heat===2374&&!line.defectLeaks&&line.split===13152&&line.blocked===line.split,line);
 A(mid.days===1096&&!mid.failed&&!mid.loss&&mid.completed===439&&mid.blocked===657,mid);
 A(desk.completed===548&&desk.blocked===548&&desk.unlockRejected===1096,desk);
 A(late.days===1096&&late.shipments===2192&&late.failures===1096&&late.archives===1096&&late.conflicts===1096&&late.zeroHeld===157&&late.shipped+late.defects===late.total,late);
 A(!app.includes("await deleteDoc(getDocRef(res.collection")&&app.includes("if(res.collection!==\"wipList\")")&&app.includes("useUpdateHold(open||busy"),"retention and dirty-state guards");
 return {early,line,mid,desk,late,overrun,experimental,percent};
}
module.exports={verify};
if(require.main===module){
 const fs=require("node:fs"),path=require("node:path"),src=path.resolve(__dirname,"../src");
 const read=name=>fs.readFileSync(path.join(src,name),"utf8").replace(/\r\n/g,"\n");
 const app=require("./build-tablet-updates.cjs").prepareSources(src).get("App.js").code;
 verify(app,read("mixLabels.mjs"),read("packagingLot.js"),read("labelManufacturingDate.js"))
   .then(results=>console.log("FLOW 2027-2029 PASS",JSON.stringify(results)))
   .catch(err=>{console.error(err);process.exitCode=1});
}
