const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const s=fs.readFileSync(require('node:path').join(__dirname,'../src/App.js'),'utf8');
const env=vm.createContext({APPS_SCRIPT_URL:'mock',getProductionLot:w=>w.mixLot||w.originalLot,getPackagingLot:w=>w.packLot,getProductLabel:v=>v,getKST:()=> '2027-02-12 14:00:00',
 fetch:async(url,args)=>{assert.equal(url,'mock');env.report=JSON.parse(args.body);return {type:'opaque',ok:false}}});
vm.runInContext(s.slice(s.indexOf('const syncToGoogleSheets ='), s.indexOf('const logProcessToGoogleSheet ='))+';this.build=syncToGoogleSheets;',env);
(async()=>{
 const base={currentStep:'done',mixLot:'MIX-270211-101',packLot:'F270212201',type:'234 BL3',qty:192,height:25,orderId:'one',id:'a'};
 const test=async(wips,ships,qty,def,n)=>{
 await env.build([],wips,[],ships);
 const r=env.report;
 assert.equal(r.lotRecords.length,n);assert.equal(r.lotRecords.reduce((s,v)=>s+v[4],0),qty);
 assert.equal(r.lotRecords.reduce((s,v)=>s+v[5],0),def);
 assert.equal(r.monthlySummary[0][1],qty+def);assert.equal(r.monthlySummary[0][2],def);
 };
 const same={...base,id:'b',packLot:'F270212202'};
 await test([base,same],[],384,0,2);
 const details='[2027-02-12 14:00:00] [검수/가공] [불량 3개: 시험]\n[건조] [불량 2개: 확인]\n[포장완료] [불량 1개: 시험] [메모: [불량 99개: 텍스트]]';
 const piece={...base,details,qty:100};
 const part={...piece,sourceWipId:'a',qty:25,id:'p1'};
 await test([piece],[part,{...part,qty:61,id:'p2'}],186,6,1);
 await test([],[part,{...part,qty:161,id:'p3'}],186,6,1);
 const prefix='[1차성형] [불량 3개: 파손]\n[2차성형 수량배분] 부모WIP:test | A호기 정상:186개 / 불량:2개 (불량) | B호기 정상:0개 / 불량:1개 (불량) | 담당:SIM\n[2차성형 A호기] [불량 2개: 오류]';
 await test([{...base,details:prefix+'\n'+details,qty:87},{...same,details:prefix+'\n'+details,qty:87}],[],174,18,2);
 await test([{...base,details:'[2차성형 수량배분] 부모WIP:x | A호기 정상:0개 / 불량:171개 (사유) | B호기 정상:0개 / 불량:21개 (사유) | 담당:SIM',qty:0,currentStep:'scrapped'}],[],0,192,1);
 await test([{...base,details:'[포장 전량 불량 종료] [불량 24개: 테스트]',qty:0,currentStep:'scrapped'}],[],0,24,1);
 console.log('PASS 6 reporting cases including split lineage, partial shipments, scrapped, collision');
})().catch(e=>{console.error(e);process.exitCode=1;});
