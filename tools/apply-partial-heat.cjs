"use strict";

// Step 5 only. All routing and quantity checks remain inside the existing transaction.
// A start never splits stock. A finish with an unallocated balance keeps the original
// WIP ID on the furnace waiting list, including slots belonging to any peer.
function heatBalance(fid, id, row, equipment) {
  if (!row || row.currentStep !== "step5" || !["1","2"].includes(String(fid)) ||
      row.isExperimental || id.startsWith("T123_") || row.heatFurnaceSplit ||
      !/^MIX-.+/i.test(row.mixLot || "") || /-H[12](?:-[LR][16])?$/i.test(row.mixLot) ||
      !row.type || row.height == null || row.height === "") return null;
  const expected = Number(row.qty);
  const count = row.heatPartialCount ?? 0;
  if (!Number.isSafeInteger(expected) || expected <= 0 ||
      !Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(count+1)) return null;
  const amounts = {"1":0, "2":0}, keys=[];
  for (const [machine,f] of Object.entries(equipment)) {
    for (const [pos,slot] of Object.entries(f?.slotData || {})) {
      if (String(slot?.wipId) !== id) continue;
      const n = Number(slot.qty);
      if (!["1","2"].includes(machine) || !/^[LR][1-6]$/.test(pos) ||
          !Number.isSafeInteger(n) || n <= 0 || slot.mixLot !== row.mixLot ||
          slot.type !== row.type || String(slot.height) !== String(row.height)) return null;
      if (!f.isHeating && (f.startedAt || f.cycleId)) return null;
      amounts[machine] += n;
      keys.push(JSON.stringify([machine,pos,n,slot.separateHeatLot===true,!!f.isHeating,f.startedAt||"",f.cycleId||""]));
    }
  }
  const here = amounts[String(fid)];
  const free = expected - amounts["1"] - amounts["2"];
  if (!(here > 0 && free > 0)) return null;
  const token = JSON.stringify([String(fid),id,heatReviewKey(row),count,keys.sort()]);
  return {token,expected,here,free,peer:expected-here-free,amounts,sequence:count+1};
}

function askHeatBalance(fid, f, furnaces, wipList, ctx, proceed) {
  const checks = new Map(), lines=[];
  for (const id of new Set(Object.values(f.slotData || {}).map(s => String(s?.wipId)))) {
    const row = wipList.find(w=>String(w.id)===id);
    const review = heatBalance(fid,id,row,furnaces);
    if (!review) continue;
    checks.set(id,review.token);
    lines.push(row.mixLot + "\n재공 " + review.expected + "개 중 " + getFurnaceLabel(fid) + " " + review.here +
      "개" + (review.peer ? " · 다른 호기 " + review.peer + "개" : "") + " · 미배정 " + review.free + "개");
  }
  if (!checks.size || typeof ctx.showConfirm!=="function") return false;
  const text = ["부분 투입 확인",...lines,
    "실물과 수량이 다르면 취소하세요.",
    f.isHeating ? "이 호기 투입분만 별도 LOT로 측정 대기 이관하고 미배정분은 열처리 대기에 유지할까요?" :
      "이 호기 배정분만 가동으로 기록할까요? 로트 분할은 가동 종료 시 처리됩니다."].join("\n\n");
  const message = typeof React === "undefined" ? text :
    React.createElement("span",{className:"block max-h-[55vh] overflow-y-auto whitespace-pre-line break-words"},text);
  ctx.showConfirm(message,()=>proceed(checks));
  return true;
}

function partialHeatOutput(fid, id, source, balance) {
  const marker = "-P" + String(balance.sequence).padStart(2,"0");
  const lineage = {sourceMixLot:source.mixLot, sourceWipId:id, sourceQty:balance.expected,
    quantities:balance.amounts, furnaceId:String(fid), partialSequence:balance.sequence,
    unallocatedQty:balance.free, transferredQty:balance.here, remainingQty:balance.expected-balance.here};
  const remaining = splitPackagingIdentity({...source,id});
  remaining.qty=lineage.remainingQty;
  remaining.heatPartialCount=balance.sequence;
  remaining.heatPartialLast=lineage;
  remaining.details=(source.details || "")+"\n["+getKST()+"] [열처리 부분 투입] "+source.mixLot+marker+
    "-H"+fid+" 계열 "+balance.here+"개 이관 · 잔여 "+remaining.qty+"개 (다른 호기 "+balance.peer+"개, 미배정 "+balance.free+"개)";
  return {partial:true, marker, lineage, remaining};
}

function applyPartialHeat(input) {
  if (input.includes("function askHeatBalance(")) {
    if (!input.includes("return partialHeatOutput(fid, wId, source, balance);") ||
        !input.includes("transaction.set(snap.ref, split.remaining)")) throw Error("Incomplete partial heat patch");
    return input;
  }
  let code=input.replace(/\r\n/g,"\n");
  const edit=(from,to)=>{
    if (code.split(from).length!==2) throw Error("Heat patch anchor changed: "+from.slice(0,80));
    code=code.replace(from,()=>to);
  };
  const helpers=[heatBalance,askHeatBalance,partialHeatOutput].map(fn=>fn.toString()).join("\n\n");
  edit('// Only assignment may leave unallocated stock. Start and release require the full balance.',
       helpers+'\n\n// Validate every operator-confirmed partial load against live WIP and both machines.');
  edit('equipment, desks, phase = "finish") {','equipment, desks, phase = "finish", approved) {');
  edit('  const partial = phase === "allocate" && here !== "lab";',[
    '  const approvedKey = approved?.get(wId);',
    '  const balance = approvedKey && (phase === "start" || phase === "finish") ? heatBalance(fid,wId,source,equipment) : null;',
    '  if (approvedKey && (!balance || balance.token !== approvedKey || balance.here !== loadQty ||',
    '      balance.expected !== total + balance.free)) {',
    '    throw new Error(name + " 부분 투입 확인 후 수량 또는 배정이 변경되었습니다. 최신 화면에서 다시 확인하세요.");',
    '  }',
    '  const partial = (phase === "allocate" && here !== "lab") || !!balance;'
  ].join('\n'));
  edit('  if (!other && !prior?.pending) return null;',
    '  if (balance) {\n    if (phase === "start") return null;\n    return partialHeatOutput(fid, wId, source, balance);\n  }\n  if (!other && !prior?.pending) return null;');
  edit("async function startHeatCycle(fid, screen) {","async function startHeatCycle(fid, screen, approved) {");
  edit('desk.exists() ? desk.data() : {}, "start");','desk.exists() ? desk.data() : {}, "start", approved);');
  edit("  const toggleHeating = async (fid) => {","  const toggleHeating = async (fid, approved = null) => {");
  edit('      try { await startHeatCycle(fid, f); }',
       '      if (!approved && askHeatBalance(fid,f,furnaces,wipList,ctx,checks=>toggleHeating(fid,checks))) return;\n      try { await startHeatCycle(fid, f, approved); }');
  edit("        const heatProcessLogs = await runTransaction(db, async (transaction) => {",
       "        if (!approved && askHeatBalance(fid,f,furnaces,wipList,ctx,checks=>toggleHeating(fid,checks))) return;\n        const heatProcessLogs = await runTransaction(db, async (transaction) => {");
  edit('    furnaceSnap.data(), shrinkSnap.exists() ? shrinkSnap.data() : {}));',
       '    furnaceSnap.data(), shrinkSnap.exists() ? shrinkSnap.data() : {}, "finish", approved));');
  edit('  if (split?.remaining) transaction.update(snap.ref, split.remaining);',
       '  if (split?.partial) transaction.set(snap.ref, split.remaining);\n  else if (split?.remaining) transaction.update(snap.ref, split.remaining);');
  edit('    const mixLot = separate ? getHeatPositionMixLot(fid, slotId, source.mixLot) : split ? source.mixLot + "-H" + fid : source.mixLot;',
       '    const loadLot = split?.partial ? source.mixLot + split.marker : source.mixLot;\n    const mixLot = separate ? getHeatPositionMixLot(fid, slotId, loadLot) : split ? loadLot + "-H" + fid : source.mixLot;');
  edit('      nextWip.heatFurnaceSplit = split.lineage;',
       '      nextWip.heatFurnaceSplit = split.lineage;\n      if (split.partial) { delete nextWip.heatPartialCount; delete nextWip.heatPartialLast; }');
  return input.includes("\r\n") ? code.replace(/\n/g,"\r\n") : code;
}
module.exports={applyPartialHeat};
