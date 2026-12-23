"use strict";
// Guard the local source context of every change. Abort before writing on drift.
const digest=s=>{let hash=2166136261;for(let i=0;i<s.length;i++)hash=Math.imul(hash^s.charCodeAt(i),16777619);return hash>>>0;};
const changes=[
// Master settings only. The stored ratio schema and production consumers are unchanged.
[8709,14,2574171572,
String.raw`                                  {series === "123" && <p className="text-sm text-slate-600">모두 0%이면 미등록 상태입니다. 변경한 비율은 새 시험 발주부터 적용됩니다.</p>}
                                  {settings.PRODUCT_COLORS.filter(color => color.startsWith(series + " ")).map(color => {
                                    const row = recipeStatus(color);
                                    return (
                                      <div key={color} className={row.warning ? "bg-red-50 p-4 rounded-xl border border-red-300" : "bg-slate-50 p-4 rounded-xl border border-slate-200"}>
                                        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                                          <div className="font-black text-lg text-slate-800">{getProductLabel(color)} 배합비율</div>
                                          <div role={row.warning ? "alert" : "status"} className={"text-sm font-bold " + (row.warning ? "text-red-700" : row.emptyTrial ? "text-amber-800" : "text-green-700")}>
                                            {row.total}{row.warning ? " · " + row.warning : row.emptyTrial ? " · 미등록" : series === "123" ? " · 발주 가능" : ""}
                                          </div>
                                        </div>
                                        <div className="grid grid-cols-2 gap-3">
                                          {row.materials.map(mat => (
                                            <label key={mat} className="flex flex-col min-w-0">
                                              <span className="text-xs font-bold text-slate-600 mb-1">{mat}</span>
                                              <span className="relative">
                                                <input type="text" inputMode="decimal" autoComplete="off" aria-label={color + " " + mat + " (%)"}
                                                  aria-invalid={row.fields[mat].bad} value={row.fields[mat].value}
                                                  onChange={e => handleRatioChange(color, mat, e.target.value)}
                                                  className={"w-full border rounded p-2 pr-8 text-sm text-right font-mono " + (row.fields[mat].bad ? "border-red-500" : "border-slate-300")} />
                                                <span aria-hidden="true" className="absolute right-3 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-500 pointer-events-none">%</span>
                                              </span>
                                            </label>
                                          ))}
                                        </div>
                                      </div>
                                    );
                                  })}`],
[8704,1,1271715425,
String.raw`                      <h3 className="text-lg font-bold mb-4 text-slate-800 border-b pb-2">분류별 소재 배합 비율 (BOM)</h3>
                      <p className="text-sm text-slate-700 mb-3">백분율(%)로 입력하세요. 25%는 25로 입력합니다. 각 품목의 합계는 100%여야 합니다.</p>`],
[8596,7,3225081947,
String.raw`          const nextRatios = { ...settings.RATIO_BY_COLOR };
          for (const color of Object.keys(ratioEdits)) {
            const row = recipeStatus(color);
            if (row.warning) {
              return ctx.showToast(getProductLabel(color) + " · " + row.total + " · " + row.warning, "error");
            }
            nextRatios[color] = row.ratios;
          }
          for (const color of TRIAL_COLORS) {
            const ratios = nextRatios[color];
            if (Object.values(ratios || {}).some(n => Number(n) !== 0) && !trialRatiosValid(ratios)) {
              return ctx.showToast(getProductLabel(color) + " 배합비는 4YF를 포함하여 합계 100%로 입력하거나 모두 0%로 두세요.", "error");
            }
          }
          await setDoc(getDocRef("equipment", "settings"), { ...settings, RATIO_BY_COLOR: nextRatios });
          // An unchanged value may not generate a new snapshot to clear the draft.
          if (JSON.stringify(nextRatios) === JSON.stringify(settings.RATIO_BY_COLOR)) {
            setRatioEdits(current => current === ratioEdits ? {} : current);
          }`],
[8543,9,696584778,
String.raw`  // Keep text (including a trailing decimal point) local to the BOM editor.
  // Only changed cells are converted back to fractions on save.
  const [ratioEdits, setRatioEdits] = useState({});
  useUpdateHold(Boolean(Object.keys(ratioEdits).length || (settings !== masterSettings && JSON.stringify(settings) !== JSON.stringify(masterSettings))), "저장하지 않은 공정 설정이 있습니다");
  useEffect(() => { setSettings(masterSettings); setRatioEdits({}); }, [masterSettings]);

  const handleRatioChange = (color, mat, text) => {
    setRatioEdits(prev => ({ ...prev, [color]: { ...prev[color], [mat]: text } }));
  };
  const formatPercent = number => number.toFixed(10).replace(/0{1,8}$/, "");
  const recipeStatus = color => {
    const trial = TRIAL_COLORS.includes(color);
    const materials = trial ? TRIAL_MATERIALS : settings.MATERIAL_TYPES.filter(m => !TRIAL_POWDERS.includes(m));
    const ratios = { ...settings.RATIO_BY_COLOR[color] };
    const edits = ratioEdits[color] || {};
    const fields = {};
    const scale = 1e10;
    let units = 0;
    let invalid = "";
    for (const mat of materials) {
      const original = formatPercent(Number(ratios[mat] ?? 0) * 100);
      const value = edits[mat] ?? original;
      const text = value.trim();
      const n = Number(text);
      const bad = !/^(?:\d+(?:\.\d{0,10})?|\.\d{1,10})$/.test(text) || !(n >= 0 && n <= 100);
      fields[mat] = { value, bad };
      if (bad) {
        if (!invalid) invalid = mat + "에 0~100 사이의 숫자를 입력하세요. 소수점 아래 10자리까지 가능합니다.";
        continue;
      }
      // Sum decimal percentage units, never rounded display totals or binary fractions.
      units += Math.round(n * scale);
      if (edits[mat] !== undefined && n !== Number(original)) ratios[mat] = Number(text + "e-2");
    }
    const delta = units - 100 * scale;
    const total = invalid ? "합계 확인 필요" : "합계 " + formatPercent(units / scale) + "%";
    const emptyTrial = trial && !invalid && Object.values(ratios).every(v => Number(v) === 0);
    let warning = invalid;
    if (!warning && !emptyTrial && delta !== 0) {
      warning = formatPercent(Math.abs(delta) / scale) + (delta < 0 ? "%p 부족" : "%p 초과") + " · 합계를 100%로 맞춰주세요.";
    }
    if (!warning && trial && !emptyTrial && !trialRatiosValid(ratios)) {
      warning = "시험 배합에는 4YF가 필요합니다. 원료 구성을 확인하세요.";
    }
    return { materials, fields, ratios, total, warning, emptyTrial };
  };`],
[8516,1,1513160813,
`              ) : result.collection!=="wipList" || result.data.currentStep!=="step1" ? (<span className="text-sm font-bold text-indigo-700">{result.data.processArchive?"출고 직전 상세 기록 보존":"공정 이력 삭제 보호"}</span>) : (`],
[8499,0,1480120481,
`                  {result.data.processArchive?.version===1&&<details className="rounded border bg-white p-2"><summary className="cursor-pointer font-bold text-indigo-700">출고 직전 상세 기록 보기</summary><pre className="mt-2 whitespace-pre-wrap break-all text-xs">{JSON.stringify(result.data.processArchive.fields,null,2)}</pre></details>}`],
[8432,1,2091193303,
`            throw Error("출고 이력은 보존됩니다.");`],
[8410,0,2716660608,
`    if(res.collection!=="wipList")return ctx.showToast("출고 이력은 영구 삭제할 수 없습니다. 사유를 기록해 보정하세요.","error");`],
[8334,1,3728511368,
`      \`\${(item.flowParents||[]).map(p=>p.lot).join(" ")} \${item.lot || ""} \${item.packLot || ""} \${item.mixLot || ""} \${item.originalLot || ""} \${item.productionLot || ""} \${item.sourceLot || ""} \${getProductLabel(item.type)} \${item.type || ""} \${item.height || ""}T \${item.destination || ""} \${item.operator || ""} \${item.details || ""} \${purposeText(item)}\`.toUpperCase().includes(term));`],
[8317,1,1965450483,
`      \`\${(item.flowParents||[]).map(p=>p.lot).join(" ")} \${item.lot || ""} \${item.packLot || ""} \${item.mixLot || ""} \${item.originalLot || ""} \${item.productionLot || ""} \${item.sourceLot || ""} \${getProductLabel(item.type)} \${item.type || ""} \${item.height || ""}T \${item.destination || ""} \${item.operator || ""} \${item.details || ""} \${purposeText(item)}\`.toUpperCase().includes(term));`],
[8056,1,572402767,
`        committedLots.forEach(({w,qty,operator})=>{`],
[8051,1,470720750,
`          committedLots=validated.map(({item,live})=>({w:{...live,id:item.w.id},qty:item.qty,operator:item.operator}));`],
[7994,0,1952796517,
`              ...(liveQty===safeQty?{processArchive:flowArchive(live,wip.id)}:{}),
              flowParents: live.flowParents || [],`],
[7980,1,1843030234,
`            const wip=item.w, safeQty=item.qty, d={destination,operator:item.operator};`],
[7972,0,379074596,
`          const history=await Promise.all(ids.map(id=>transaction.get(getDocRef("shippingHistory",id))));
          if(history.some(s=>s.exists()))throw Error("같은 출고 이력이 있습니다. 다시 확인하세요.");`],
[7961,1,667872742,
`    ctx.showConfirm(\`\${date} · \${destination} / 담당자: \${operator}\\n선택한 \${items.length} LOT, 총 \${total} EA를 실제 출고하시겠습니까?\\n\${items.map(i=>\`\${getPackagingLot(i.w)||i.w.mixLot}: \${i.qty} EA · \${i.operator}\`).join("\\n")}\`, async () => {`],
[7954,1,2376721592,
`      return { w, plan, operator:planShipData[w.id]?.operator?.trim()||operator, basis:stockSignature(w), qty: Number(planShipData[w.id]?.qty ?? Math.min(Number(w.qty), Number(plan?.qty || 0))) };`],
[7855,0,1952796517,
`              ...(liveQty===safeQty?{processArchive:flowArchive(live,wip.id)}:{}),
              flowParents: live.flowParents || [],`],
[7819,1,3324498947,
`          if((await transaction.get(getDocRef("shippingHistory",hid))).exists())throw Error("출고 이력 번호가 이미 존재합니다. 다시 시도하세요.");`],
[7780,0,166472748,
`    const d={...rawShip,operator:String(rawShip.operator||"").trim(),destination:String(rawShip.destination||"").trim()};`],
[7779,1,3956076149,
`    const rawShip = planned ? {qty:planShipData[wip.id]?.qty ?? Math.min(Number(wip.qty), Number(expectedPlan?.qty || 0)), destination:expectedPlan?.destination, operator:planShipData[wip.id]?.operator?.trim() || batchOperator.trim()} : (shipData[wip.id] || {});`],
[7477,0,836243345,
`                          <div>직전 라벨 요청 {wip.labelPrintedQty ?? lastPackPrint(wip)?.quantity ?? "미기록"}장 · 불량 {wip.labelPrintedDefectQty ?? lastPackPrint(wip)?.defectQty ?? "미기록"}개</div>`],
[6874,1,1929259583,
`          "직전 라벨의 양품·불량 수량과 LOT, 제조일을 대조하세요. 재접속 후 입력이 비었다면 같은 불량 수량과 사유를 복원하세요. 실물이 달라진 경우에만 라벨을 다시 발행하세요."`],
[6689,1,3031387115,
`                  <SyncInput type="text" placeholder="메모" value={cData.specialNote || ""} onChange={(val,base) => trackDryingSave(handleCompData(w.id, "specialNote", val,base))} className="border border-slate-200 p-2 text-xs flex-1 rounded bg-white" />`],
[6686,1,4054049723,
`                  <SyncInput type="text" placeholder="불량 사유" value={cData.reason || ""} onChange={(val,base) => trackDryingSave(handleCompData(w.id, "reason", val,base))} className="border border-slate-200 p-2 text-xs rounded bg-white" />`],
[6685,1,432057888,
`                  <SyncInput type="number" placeholder="불량 수량" value={cData.defects ?? ""} onChange={(val,base) => trackDryingSave(handleCompData(w.id, "defects", val,base))} className="border border-red-200 p-2 text-xs rounded bg-white text-red-600 font-bold" />`],
[6680,1,3277095354,
`              <div data-drying-id={w.id} key={w.id} className="border-2 border-cyan-100 p-4 rounded-xl bg-cyan-50/30">`],
[6662,1,2544773450,
`        <div className="space-y-1 mb-6"><label className="text-[10px] font-bold text-slate-400 ml-1">담당 작업자</label><SyncInput type="text" placeholder="성명 입력" value={room?.operator || ""} onChange={(val,base) => trackDryingSave(handleRoomConfig("operator", val,base))} className="border p-2 w-full rounded text-sm font-bold outline-none" /></div>`],
[6660,1,1176052701,
`          <div className="space-y-1"><label className="text-[10px] font-bold text-slate-400 ml-1">습도 (%)</label><SyncInput type="text" value={room?.humidity || ""} onChange={(val,base) => trackDryingSave(handleRoomConfig("humidity", val,base))} className="border p-2 w-full rounded text-sm font-bold text-blue-500 outline-none" /></div>`],
[6659,1,3680495319,
`          <div className="space-y-1"><label className="text-[10px] font-bold text-slate-400 ml-1">온도 (°C)</label><SyncInput type="text" value={room?.temp || ""} onChange={(val,base) => trackDryingSave(handleRoomConfig("temp", val,base))} className="border p-2 w-full rounded text-sm font-bold text-red-500 outline-none" /></div>`],
[6656,1,392734998,
`      <div data-room-config="true" className="bg-white border p-6 rounded-xl shadow-sm">`],
[6645,1,2902726587,
`      ctx.showToast(completed.trialCompletedAt ? (remainQty ? "시험 완료 · 출하 제외" : "전량 불량 종료") : !remainQty?"전량 불량 · 관리자 종료 대기":"건조 완료 및 포장 이관" + capacity, "success");`],
[6631,1,3102406097,
`        const update = { qty: remainQty, currentStep: trial ? (remainQty ? "trialDone" : "scrapped") : remainQty ? "step8" : "step7", ...assignment?.wipUpdate,`],
[6627,1,1278969567,
`        const assignment = trial || !remainQty ? null : await prepareDryHandoffLot({ transaction, getDocRef, wip: live, remainQty, now });`],
[6624,1,2732750595,
`        if (!String(liveRoom.operator||"").trim()) throw new Error("건조실 담당자를 입력하세요.");`],
[6616,1,3741816837,
`        if (!flowSame(live,w) || Number(live.qty)<=0 || live.currentStep !== "step7_drying" || !Number.isInteger(Number(live.qty)) || Number(live.qty) !== Number(w.qty)) {`],
[6601,0,909880693,
`    if(!remainQty){
      if(!String(cData.reason||"").trim())return ctx.showToast("전량 불량 사유를 입력하세요.","error");
      if(w.packLot||w.labelPrintedAt||w.labelPrintJobId)return ctx.showToast("라벨이 연결된 로트입니다. 관리자에게 확인하세요.","error");
      if(!zeroConfirmed)return ctx.showConfirm(w.mixLot+" 전량 불량으로 기록하고 포장 이관을 중단할까요?",()=>handleCompleteItem(targetId,true));
    }`],
[6595,1,962051037,
`    if(document.querySelector("[data-room-config] [data-unsaved=true]")||Array.from(document.querySelectorAll("[data-drying-id]")).some(el=>el.dataset.dryingId===String(targetId)&&el.querySelector("[data-unsaved=true]")))return ctx.showToast("입력 저장이 완료된 후 다시 시도하세요.","error");`],
[6592,1,657797770,
`  const handleCompleteItem = async (targetId,zeroConfirmed=false) => {`],
[6587,0,1497957313,
`        const current=(await transaction.get(getDocRef("equipment","dryingRoom"))).data()?.completionData?.[id]?.[field]??"";
        if(String(current)!==String(base)&&String(current)!==String(val))throw Error("다른 화면에서 변경한 입력입니다. 확인 후 Esc로 최신값을 불러오세요.");`],
[6580,1,123491221,
`  const handleCompData = async (id, field, val, base=room?.completionData?.[id]?.[field]??"") => {`],
[6571,1,3552643552,
`        const config=(await transaction.get(getDocRef("equipment","dryingRoom"))).data();
        if(["temp","humidity","operator"].some(k=>String(room?.[k]??"")!==String(config?.[k]??"")))throw Error("건조 조건이 변경되었습니다. 다시 확인하세요.");
        if (!snap.exists() || !flowSame(snap.data(),wipList.find(w=>w.id===wipId)) || !(Number(snap.data().qty)>0) || snap.data().currentStep !== "step7") {`],
[6566,1,3187125931,
`    if(document.querySelector("[data-room-config] [data-unsaved=true]"))return ctx.showToast("건조실 설정 저장을 확인한 뒤 시작하세요.","error");
    if(!String(room?.operator||"").trim())return ctx.showToast("건조실 담당자를 입력하세요.","error");`],
[6561,2,3946050525,
`    try{
      await runTransaction(db,async tx=>{
        const ref=getDocRef("equipment","dryingRoom"),current=(await tx.get(ref)).data()?.[field]??"";
        if(String(current)!==String(base)&&String(current)!==String(val))throw Error("다른 화면에서 변경한 건조 조건입니다. 입력을 확인하고 Esc로 최신값을 불러오세요.");
        tx.set(ref,{[field]:val},{merge:true});
      });
    }catch(e){ctx.showToast(e.message||"건조실 설정 저장 실패","error");return false;}`],
[6560,1,940826642,
`  const handleRoomConfig = async (field, val,base=room?.[field]??"") => {`],
[6439,1,2082978535,
`      ctx.showToast(defectQty===Number(w.qty)?"전량 불량 · 관리자 종료 대기":"검수 완료", "success");`],
[6420,0,4127778587,
`          ...(live.preMachiningDimensions||live.postMachiningDimensions?{priorInspections:[...(live.priorInspections||[]),{pre:live.preMachiningDimensions||null,post:live.postMachiningDimensions||null}]}:{}),`],
[6419,1,602096246,
`        currentStep: liveQty===defectQty?"step6":"step7",`],
[6411,1,3457650706,
`        if (!flowSame(live,w) || liveQty<=0 || live.currentStep !== "step6" || !Number.isInteger(liveQty) || liveQty !== Number(w.qty) || Boolean(live.isExperimental) !== Boolean(w.isExperimental)) {`],
[6396,0,3564797362,
`    if(Number(w.qty)<=0)return ctx.showToast("수량 0개입니다. 관리자 종료를 확인하세요.","error");
    if(defectQty===Number(w.qty)){
      if(!String(data.defectReason||"").trim())return ctx.showToast("전량 불량 사유를 입력하세요.","error");
      if(!zeroConfirmed)return ctx.showConfirm(w.mixLot+" 전량 불량으로 남기고 관리자 종료를 기다릴까요?",()=>moveNext(id,acknowledgedMissing,true));
    }`],
[6378,1,4251750845,
`    if (!String(data.operator||"").trim()) return ctx.showToast("작업자 성명을 입력해주세요.", "error");`],
[6371,1,3892426700,
`  const moveNext = async (id, acknowledgedMissing = "", zeroConfirmed=false) => {`],
[6350,0,706033613,
`                <button className="border rounded p-3" onClick={()=>{analyzedBatch.current=null;setLotSplitModal(prev=>({...prev,isOpen:false}));}}>취소하고 측정값 확인</button>`],
[6099,0,1735499930,
`            {!d.stageIssues?.length&&new Set(Object.values(d.slotData||{}).map(s=>s.wipId)).size>1&&[...new Map(Object.values(d.slotData).map(s=>[s.wipId,s])).values()].map(s=><button key={s.wipId} className="border rounded p-2 text-indigo-700 block" onClick={()=>splitDeskLot(id,s.wipId)}>{s.mixLot}만 먼저 측정</button>)}`],
[6017,0,3688441685,
`      analyzedBatch.current=null;setLotSplitModal(prev=>({...prev,isOpen:false}));`],
[5978,1,1261543364,
`        transaction.set(getDocRef("shrinkArchives", archiveId), {`],
[5937,1,4212623976,
`                status: "measured", furnaceId: fid, completedAt: curTime, batchId: d.batchId, archiveId,`],
[5929,0,2936997202,
`            flowParents: flowParents(orig,lot.wipId),`],
[5902,1,804951892,
`              doc(getColRef("wipList")).id;`],
[5856,1,3066525550,
`            shrinkageHistory: [...(orig.shrinkageHistory || []), { status: unmeasured ? "not_measured" : "measured", furnaceId: fid, completedAt: curTime, batchId: d.batchId, archiveId, operator: d.operator, shrinkageRate: m.finalShrink, previousShrinkageRate: orig.shrinkageRate ?? null }],`],
[5851,0,505063010,
`            flowParents: flowParents(orig,m.wipId),`],
[5836,1,3870364045,
`              doc(getColRef("wipList")).id;`],
[5822,0,1909936843,
`        const archiveId=String(d.batchId||"").startsWith("recovery-") ? d.batchId+"-completed" : d.batchId;
        if(!archiveId||(await transaction.get(getDocRef("shrinkArchives",archiveId))).exists())throw Error("이미 완료된 회차이거나 회차 번호가 없습니다. 이전 측정 이력을 확인하세요.");`],
[5808,0,2956459716,
`          if(Object.values(d.slotData).some(s=>s.wipId===wId&&["mixLot","height","type"].some(k=>s[k]!=null&&String(s[k])!==String(w.data()[k]??""))))throw Error("측정 후 로트명 또는 규격이 변경되었습니다. 실물 확인 후 다시 분석하세요.");`],
[5741,1,1031793459,
`            lotsToSplit.push({ wipId, baseMixLot: validSlots[0].mixLot, slots: slotsWithGroup });`],
[5734,1,461074002,
`              if (Math.round(vs.shrinkVal*100) - Math.round(currentGroupMin*100) > 30) {`],
[5728,1,2261867050,
`          if (Math.round(maxVal*100) - Math.round(minVal*100) > 30) {`],
[5656,0,4115570620,
`      const reviewed=hadLocalChanges?draftBase.current[fid]:localAtClick;
      if(!reviewed||live.step!==2||deskVersion({...emptyDesk(),...reviewed})!==deskVersion({...emptyDesk(),...live}))throw Error("잠금 해제 전 작업이 변경되었습니다. 현재 회차를 확인하세요.");`],
[5503,1,3623694347,
`    const recoveryId="recovery-"+doc(getColRef("shrinkArchives")).id;`],
[5476,1,1682419488,
`    const backupId="repair-"+fid+"-"+doc(getColRef("shrinkArchives")).id;`],
[5459,0,1600437433,
`  const splitDeskLot = (fid,wid) => {
    const reviewed=cloneDeep(shrinkDesksRef.current[fid]||emptyDesk());
    const selected=Object.values(reviewed.slotData||{}).find(s=>s.wipId===wid);
    if(!selected||dirty.current[fid])return ctx.showToast("입력 저장 후 다시 선택하세요.","error");
    ctx.showConfirm(selected.mixLot+" 전체 위치만 먼저 측정하고 다른 로트는 대기열에 남길까요? 기존 입력은 함께 보존됩니다.",()=>guarded(async()=>{
      if(dirty.current[fid])throw Error("입력을 저장한 뒤 다시 선택하세요.");
      const batchId=doc(getColRef("shrinkArchives")).id;
      await runTransaction(getFirestore(),async tx=>{
        const ref=getDocRef("equipment","shrinkDesks"),snap=await tx.get(ref);
        const all=snap.data()||{},active=all[fid],w=(await tx.get(getDocRef("wipList",wid))).data();
        if(!active||active.stageIssues?.length||deskVersion(active)!==deskVersion(reviewed)||!w||w.currentStep!=="step5_shrink")throw Error("측정 대상이 변경되었습니다. 다시 확인하세요.");
        const {queue=[],...old}=active,take={},rest={};
        for(const [id,s] of Object.entries(old.slotData)) (s.wipId===wid?take:rest)[id]=s;
        if(!Object.keys(rest).length||Object.values(take).some(s=>s.mixLot!==w.mixLot||!Number.isSafeInteger(Number(s.qty))||Number(s.qty)<=0)||
          Object.values(take).reduce((sum,s)=>sum+Number(s.qty),0)!==Number(w.qty))throw Error("측정 위치와 재공 수량을 확인하세요.");
        if(Object.entries(all).some(([f,x])=>[...(x.queue||[]),...(String(f)===String(fid)?[]:[x])].some(b=>Object.values(b.slotData||{}).some(s=>s.wipId===wid))))throw Error("다른 회차에도 연결된 로트입니다.");
        const parent=old.batchId||("legacy-"+batchId);
        const base={...old,sourceBatchId:parent,savedAt:getKST()};
        tx.set(getDocRef("shrinkArchives",batchId+"-before"),{...old,kind:"before-split",furnaceId:fid,sourceBatchId:parent});
        tx.set(ref,{...all,[fid]:{...base,batchId,slotData:take,revision:1,queue:[{...base,batchId:parent,slotData:rest,revision:(old.revision||0)+1},...queue]}});
      });
      ctx.showToast("선택한 로트를 분리했습니다. 대기열에서 나머지를 확인하세요.","success");
    }));
  };`],
[5429,0,224849740,
`        if((await tx.get(getDocRef("shrinkArchives",archiveId))).exists())throw Error("이미 완료된 측정 이력이 있습니다. 회차를 확인하세요.");`],
[5421,0,2083203502,
`          if(slots.some(s=>s.wipId===wipId&&["mixLot","height","type"].some(k=>s[k]!=null&&String(s[k])!==String(wip[k]??""))))throw Error("로트나 규격이 변경되었습니다. 실물을 확인하세요.");`],
[5402,1,2828444314,
`      const archiveId=draft.batchId?(String(draft.batchId).startsWith("recovery-")?draft.batchId+"-completed":draft.batchId):doc(getColRef("shrinkArchives")).id;`],
[5307,0,3878950147,
`        if(editBase.step!==live.step)throw Error("측정 잠금 단계가 변경되었습니다. 저장 전 현재 회차를 다시 확인하세요.");`],
[5298,1,3842181867,
`      if ((localBatchId !== liveBatchId) || !sameSlots) {`],
[5295,1,1536459524,
`          String(live.slotData?.[slotId]?.wipId || "") && ["mixLot","qty","height","type"].every(k=>String(localDraft.slotData[slotId]?.[k]??"")===String(live.slotData[slotId]?.[k]??""))`],
[4885,1,2256173275,
`    const nextWip = { ...base, ...update, id, qty, ...(id!==wId?{flowParents:flowParents(source,wId)}:{}) };`],
[4545,0,1013084972,
`            flowParents: flowParents(currentData,id),`],
[4535,0,2906400696,
`            flowParents: flowParents(currentData,id),`],
[4479,1,1252197046,
`    if (qtyA + defA + qtyB + defB !== Number(wipItem.qty)) return ctx.showToast("입력한 수량 합계(정상+불량)가 대기 수량과 불일치합니다. 일부만 진행하려면 작업 전 분할을 이용하세요.", "error");`],
[4330,1,2633667762,
`      \`\${wItem.mixLot} · 1차 성형\\n투입 \${inputQty}EA / 미성형 \${loss}EA / 불량 \${defQty}EA / 양품 \${aQty - defQty}EA\\n\${zeroYield ? "전량 불량으로 기록하고 관리자 종료를 기다립니다." : "양품만 2차 성형으로 이관합니다."}\\n\${loss ? "미성형분은 손실로 확정됩니다. 잔량을 남기려면 취소 후 작업 전 분할을 선택하세요. " : ""}저장하시겠습니까?\`,`],
[4326,1,4070510156,
`    if (loss && !String(d.specialNote || "").trim()) return ctx.showToast("투입 대비 성형 수량이 줄어든 사유를 특이사항에 입력하세요. 남은 수량을 추후 성형할 경우 작업 전 분할을 이용하세요.", "error");`],
[4236,1,1186870701,
`                          <div key={mat} className="flex justify-between items-center bg-white p-4 rounded-xl shadow-sm border border-orange-100"><span className="font-black text-slate-700 text-lg">{mat}</span><span className="font-black text-orange-600 text-2xl">{(isTrialProduct(activeJob.type) ? trialAmounts(remainder, ratios)[mat] : ((activeJob.flowVersion===1&&!activeJob.isExperimental?flowAmounts(remainder,ratios)?.[mat]:null)??remainder * ratio)).toFixed(3)} <span className="text-sm text-slate-400">kg</span></span></div>`],
[4225,1,3913528900,
`                        <div key={mat} className="flex justify-between items-center bg-white p-4 rounded-xl shadow-sm border border-indigo-100"><span className="font-black text-slate-700 text-lg">{mat}</span><span className="font-black text-indigo-700 text-2xl">{(isTrialProduct(activeJob.type) ? trialAmounts(15, ratios)[mat] : ((activeJob.flowVersion===1&&!activeJob.isExperimental?flowAmounts(15,ratios)?.[mat]:null)??15 * ratio)).toFixed(3)} <span className="text-sm text-slate-400">kg</span></span></div>`],
[4132,1,3942293636,
`              onClick={() => {
                if(activeMixId===w.id)return;
                const select=()=>{setActiveMixId(w.id);setSelectedLots({});setIsShortageMode(false);setCompletedBatches("");setResidualGrams("");setOperator("");setSpecialNote("");};
                if(operator||specialNote||isShortageMode||completedBatches||residualGrams||Object.values(selectedLots).some(Boolean))ctx.showConfirm("현재 배합 입력을 지우고 다른 로트로 전환할까요?",select);
                else select();
              }}`],
[4019,1,22772856,
`          doc(getColRef("inventoryHistory")).id;`],
[3847,4,524642206,
`    const balanced=activeJob.flowVersion===1 && !activeJob.isExperimental && !String(activeJob.type).startsWith("123 ") ? flowAmounts(finalMixedWeight,ratios) : null;
    const consumedBOM=String(activeJob.type).startsWith("123 ") ? trialAmounts(finalMixedWeight,ratios) : balanced || Object.fromEntries(activeMaterials.map(mat=>[mat,Number((finalMixedWeight*ratios[mat]).toFixed(3))]));
    if(activeMaterials.some(mat=>!Number.isFinite(consumedBOM[mat])||consumedBOM[mat]<0))return ctx.showToast("배합비와 원료 중량을 확인하세요.","error");`],
[3770,5,2535126627,
`  const actualQty = origTotalWeight>0 ? flowQty(activeJob,actualMixedTotalKg) : 0;`],
[3316,0,1117765585,
`  if(options?.flowVersion===1 && !options.isExperimental){const amounts=flowAmounts(totalKg,ratios);if(amounts)return amounts;}`],
[3034,0,1027145475,
`        flowVersion: 1,`],
[2875,0,705952244,
`// Applied only to the prepared production source. No startup data writes.
function flowQty(job,kg){
  if(!(Number(job?.singleWeight)>0) || !Number.isSafeInteger(Number(job.qty)) || !Number.isFinite(kg) || kg<=0)return 0;
  const grams=Math.round(Number(kg.toFixed(3))*1000);
  let lo=0,hi=Number(job.qty);
  while(lo<hi){
    const mid=lo+Math.ceil((hi-lo)/2);
    if(Math.round(Number(getPowderWeightKg(job,mid).toFixed(3))*1000)<=grams)lo=mid;
    else hi=mid-1;
  }
  return lo;
}
function flowAmounts(kg,ratios){
  const active=Object.keys(ratios||{}).filter(k=>Number(ratios[k])>0).sort();
  const g=Math.round(Number(Number(kg).toFixed(3))*1000);
  if(!Number.isSafeInteger(g)||g<0||!active.length||Math.abs(active.reduce((s,k)=>s+Number(ratios[k]),0)-1)>1e-8)return null;
  function split(size){
    const exact=active.map(k=>size*Number(ratios[k])),parts=exact.map(Math.floor);
    const order=parts.map((_,i)=>i).sort((i,j)=>(exact[j]-parts[j])-(exact[i]-parts[i]));
    const rest=size-parts.reduce((a,b)=>a+b,0);
    for(const i of order.slice(0,rest))parts[i]++;
    return parts;
  }
  const full=split(15000),tail=split(g%15000);
  return Object.fromEntries(active.map((k,i)=>[k,(full[i]*Math.floor(g/15000)+tail[i])/1000]));
}
function flowSame(a,b){
  return ["orderId","currentStep","qty","mixLot","type","height","singleWeight","weight","shrinkageRate","shrinkageStatus","packLot","details","isExperimental","flowSequence"].every(k=>String(a?.[k]??"")===String(b?.[k]??""));
}
function flowParents(w,id){
  return [...(w.flowParents||[]),{id,lot:w.mixLot||"",step:w.currentStep,qty:Number(w.qty)}];
}
function flowArchive(w,id){
  // Reuse the details field on the parent shipping document, without duplicating it.
  const {details, ...fields}=w;
  return {version:1,sourceWipId:id,fields};
}
function flowCanSplit(w){
  return !!w && ["step1","step2","step3","step4","step6","step7"].includes(w.currentStep)
    && Number.isSafeInteger(Number(w.qty)) && Number(w.qty)>1 && /^MIX-/i.test(w.mixLot||"")
    && !w.isExperimental && !String(w.type).startsWith("123 ") && !String(w.id).startsWith("T123_")
    && !w.packLot && !w.labelPrintedAt && !w.labelPrintJobId && !w.shippingPlan && !w.heatFurnaceSplit?.pending
    && !(["step1","step2"].includes(w.currentStep) && (w.mixCompletion||w.mixConsumption||w.weight&&w.currentStep==="step2"&&Number(w.weight)!==Number(getPowderWeightKg(w).toFixed(3))||/\\[배합완료\\]/.test(w.details||"")));
}
async function flowSplitTx(tx,expected,qty,operator,childRef,wipList,shippingHistory){
  const ref=getDocRef("wipList",expected.id),snap=await tx.get(ref),w=snap.exists()?snap.data():null;
  if(!flowCanSplit(w)||!flowSame(w,expected)||!Number.isSafeInteger(qty)||qty<1||qty>=Number(w.qty)||!operator.trim())throw Error("분할 대상이나 수량이 변경되었습니다. 다시 선택하세요.");
  if((await tx.get(childRef)).exists())throw Error("새 로트 번호가 이미 사용 중입니다.");
  await ensureWipUnlinked(tx,expected.id,w,w.currentStep);
  const early=["step1","step2"].includes(w.currentStep),seq=Number(w.flowSequence||0)+1;
  if(early){
    if(!(Number(w.singleWeight)>0))throw Error("단중을 확인하세요.");
    for(const kind of ["bin","tray"]){
      const job=(await tx.get(getDocRef("mixLabelQueue",kind))).data();
      if(job?.wipId===expected.id && ["pending","processing"].includes(job.status))throw Error("해당 로트 라벨 출력이 진행 중입니다.");
    }
  }
  const nextLot=early?await reserveFlowNumber(tx,"MIX",getKSTDateOnly(),wipList,shippingHistory):
    w.mixLot+"-S"+w.currentStep.slice(4)+"P"+seq;
  const left=Number(w.qty)-qty;
  const note="\\n["+getKST()+"] [작업 전 분할] "+w.mixLot+" "+w.qty+"EA → "+nextLot+" "+qty+"EA / 잔량 "+left+"EA | 담당:"+operator.trim();
  const inherited=flowParents(w,expected.id);
  const child={...splitPackagingIdentity({...w,id:expected.id}),id:childRef.id,mixLot:nextLot,qty,flowParents:inherited,flowSequence:0,details:(w.details||"")+note+" [분리분]"};
  delete child.lot;delete child.originalLot;delete child.productionLot;
  const balance={qty:left,flowSequence:seq,details:(w.details||"")+note+" [잔량]"};
  if(early){
    child.weight=getPowderWeightKg(w,qty).toFixed(3);
    balance.weight=getPowderWeightKg(w,left).toFixed(3);
  }
  tx.set(childRef,child);
  tx.update(ref,balance);
  return nextLot;
}
  const reserveFlowNumber = async (tx, kind, day, wipList, shippingHistory) => {
    const prefix = kind + "-" + day + "-";
    const ref = getDocRef("systemCounters", "reserved-" + kind + "-" + day);
    const snap = await tx.get(ref);
    const known = snap.exists() ? snap.data().numbers : [];
    if (!Array.isArray(known)) throw Error("번호 대장을 확인해주세요.");
    const used = new Set(known.map(Number));
    const remember = value => {
      if (!String(value || "").startsWith(prefix)) return;
      const part = String(value).slice(prefix.length).split("-")[0];
      if (/^\\d{1,3}$/.test(part)) used.add(Number(part));
    };
    
    [...(wipList || []), ...(shippingHistory || [])].forEach(w => {
      [w.mixLot, w.productionLot, w.sourceLot, w.originalLot, w.lot].forEach(remember);
    });
    const start = Math.floor(Math.random() * 900);
    for (let offset = 0; offset < 1000; offset++) {
      const candidate = offset < 900 ? 100 + (start + offset) % 900 : offset - 900;
      if (used.has(candidate)) continue;
      used.add(candidate);
      tx.set(ref, { numbers: [...used] });
      return prefix + String(candidate).padStart(3, "0");
    }
    throw Error("해당 날짜의 " + kind + " 번호를 모두 사용했습니다. 관리자에게 알려주세요.");
  };
function FlowSplit({step,wipList,shippingHistory,ctx}){
  const [open,setOpen]=useState(false),[base,setBase]=useState(null),[count,setCount]=useState(""),[op,setOp]=useState(""),[busy,setBusy]=useState(false);
  const lock=useRef(false);
  useUpdateHold(open||busy,"작업 전 분할 확인 중");
  const rows=wipList.filter(w=>w.currentStep===step&&flowCanSplit(w));
  const close=()=>{setBase(null);setCount("");setOp("");setOpen(false);};
  if(!open&&!rows.length)return null;
  const valid=base&&flowSame(base,rows.find(w=>w.id===base.id));
  const qty=Number(count),early=step==="step1"||step==="step2";
  const submit=()=>{
    if(!valid||!op.trim()||!Number.isSafeInteger(qty)||qty<=0||qty>=Number(base.qty))return ctx.showToast("대상과 수량, 담당자를 확인하세요.","error");
    const msg=base.mixLot+" "+base.qty+"EA 중 "+qty+"EA를 별도 로트로 나누고 "+(base.qty-qty)+"EA는 현재 단계에 남깁니다.\\n"+
      (early?"각 배합에 시편 여유분을 적용하므로 분말 약 200g이 추가됩니다. 기존 혼합통·트레이 라벨은 사용하지 마세요.":"기존 이력은 양쪽에 보존됩니다. 원료는 추가로 차감하지 않습니다.")+"\\n실물 분리와 작업자 확인을 마쳤습니까?";
    ctx.showConfirm(msg,async()=>{
      if(lock.current)return;
      lock.current=true;setBusy(true);
      try{
        const child=doc(getColRef("wipList"));
        const lot=await runTransaction(db,tx=>flowSplitTx(tx,base,qty,op,child,wipList,shippingHistory));
        close();ctx.showToast(lot+" "+qty+"EA 분리 완료 · 새 로트를 선택해 작업하세요.","success");
      }catch(e){ctx.showToast(e.message||"분할 저장 실패","error");}
      finally{setBusy(false);lock.current=false;}
    });
  };
  return <div className="max-w-7xl mx-auto mb-3">
    {!open?<button type="button" onClick={()=>setOpen(true)} className="bg-white rounded-lg border p-3 font-bold text-indigo-700">작업 전 분할 · 일부만 먼저 진행</button>:
    <fieldset disabled={busy} className="border rounded-xl bg-white p-4 space-y-3">
      <p className="font-bold">아직 작업을 시작하지 않은 양산 로트만 선택하세요. 다른 태블릿의 작업과 기존 라벨을 먼저 확인하세요.</p>
      <div className="flex flex-wrap gap-2">
        <select aria-label="분할할 로트" className="border p-2 rounded" value={base?.id||""} onChange={e=>{setBase(rows.find(w=>w.id===e.target.value)||null);setCount("");}}>
          <option value="">로트 선택</option>{rows.map(w=><option key={w.id} value={w.id}>{w.mixLot} · {w.type} {w.height}T · {w.qty}EA</option>)}
        </select>
        <input aria-label="먼저 진행할 수량" type="number" min="1" className="border p-2 rounded" placeholder="먼저 진행할 수량" value={count} onChange={e=>setCount(e.target.value)}/>
        <input aria-label="분할 담당자" maxLength={40} className="border p-2 rounded" placeholder="분할 담당자" value={op} onChange={e=>setOp(e.target.value)}/>
        <button type="button" onClick={submit} className="bg-indigo-600 text-white p-2 rounded">분할 확인</button>
        <button type="button" onClick={close} className="p-2 border rounded">취소</button>
      </div>{base&&!valid&&<p className="text-red-600">대상이 변경되었습니다. 취소 후 다시 확인하세요.</p>}
    </fieldset>}
  </div>;
}`],
[1800,0,765125963,
`        {(isAdmin || WORKER_ALLOWED_STEP_IDS.includes(activeStep)) && ["step1","step2","step3","step4","step6","step7"].includes(activeStep) && <FlowSplit key={activeStep} step={activeStep} wipList={wipList} shippingHistory={shippingHistory} ctx={ctx}/>}`],
[1727,1,2870094357,
`            <p className="text-slate-600 mb-8 font-medium whitespace-pre-line max-h-[55vh] overflow-y-auto">{confirmDialog.msg}</p>`],
[1349,1,4186899768,
`  return <><input {...props} data-unsaved={draft||!same?"true":undefined} title={draft==="failed"?"저장 실패 · 확인 후 Esc로 최신 저장값 보기":props.title} value={localVal} onChange={keepDraft} onBlur={confirmDraft} aria-invalid={draft === "failed" || undefined} onKeyDown={e=>{if(e.key==="Escape" && draft!=="writing"){revision.current++;setDraft("");setLocalVal(value ?? "");}}} />{draft==="failed"&&<button type="button" onClick={()=>{if(window.confirm("입력 중인 값을 취소하고 최신 저장값을 불러올까요?")){revision.current++;setDraft("");setLocalVal(value??"");}}} className="text-red-700 underline p-2">저장 실패 · 최신값 불러오기</button>}</>;`],
[1343,1,3824182501,
`      const ok = await onChange(localVal,editStart.current);`],
[1334,0,2272175850,
`    if(!draft)editStart.current=value??"";`],
[1327,0,3613992063,
`  const editStart = useRef(value??"");`],
[1298,0,3626862913,
`  if(targetStep==="delete" && (live.flowParents?.length||live.flowSequence||live.heatTreatmentHistory?.length||live.shrinkageHistory?.length||live.packLot||live.labelPrintJobId||live.labelPrintedAt||/\\[(소재창고|배합완료|1차성형|2차성형|열처리|수축률|건조|검수)/.test(live.details||"")))throw Error("분할 또는 공정 이력이 있는 로트입니다. 영구 삭제 대신 사유와 함께 보정하세요.");`],
];
function applyFlow(input){
  const lines=input.replace(/\r\n/g,"\n").split("\n");
  for(const [at,count,expected] of changes){
    if(digest(lines.slice(at-2,at+Math.max(count,1)).join("\n"))!==expected)throw Error("Unexpected flow source near "+at);
  }
  for(const [at,count,_,replacement] of changes)lines.splice(at-1,count,...replacement.split("\n"));
  return applyExperimentalMoldingAverages(applyMoldingReview(lines.join("\n")));
}

/** Only patch Step3, after the existing safety and tablet transformations. */
function applyMoldingReview(source) {
  const start=source.indexOf("function Step3FirstMolding(");
  const end=source.indexOf("function Step4SecondMolding(",start);
  if(start<0||end<=start)throw Error("Missing molding section");
  let body=source.slice(start,end);
  function once(from,to){
    if(body.split(from).length!==2)throw Error("Review 1st molding anchor "+from.slice(0,55));
    body=body.replace(from,()=>to);
  }
  // Keep the initial source for this form. A real-time split can keep the same WIP id.
  once('  const handleDataChange = (id, f, v) => setFormData((p) => ({ ...p, [id]: { ...(p[id] || {}), [f]: v } }));',
`  const handleDataChange = (id, f, v) => {
    const row = pendingWip.find(w=>w.id===id);
    if(!row)return;
    setFormData(prev=>{
      const current=prev[id]||{};
      const next={...current, moldingBase:current.moldingBase||row, [f]:v};
      if(f==="actualQty" && !(Number(v)>Number(row.qty)))delete next.overrunReason;
      return {...prev,[id]:next};
    });
  };
  const resetMoldingRow = row => ctx.showConfirm(
    row.mixLot+"의 공정 정보가 변경되었습니다. 이 로트에 입력한 값만 지우고 최신 정보로 다시 입력할까요?",
    ()=>setFormData(prev=>{const next={...prev};delete next[row.id];return next;})
  );`);
  once('if (field === "actualQty")', 'if(field==="moldingBase")return !flowSame(value,wip);\n      if (field === "actualQty")');
  const from=body.indexOf('    if (aQty > inputQty)');
  const to=body.indexOf('    const dAvg = calcAvg(',from);
  if(from<0||to<=from||!body.slice(from,to).includes("관리자 수량 보정 후 진행하세요."))throw Error("Review existing overrun guard");
  once(body.slice(from,to),
`    if(d.moldingBase && !flowSame(d.moldingBase,wItem))return ctx.showToast("입력 중 로트 정보가 변경되었습니다. 최신 수량과 실물을 확인하세요.","error");
    const loss = Math.max(0,inputQty-aQty);
    const excess = Math.max(0,aQty-inputQty);
    const excessReason = excess ? String(d.overrunReason||"").trim() : "";
    const zeroYield = aQty === defQty;
    if(excess && !/^[0-9]+$/.test(String(d.actualQty).trim()))return ctx.showToast("실 성형수량을 숫자로 입력하세요.","error");
    if(excess && (!excessReason || excessReason.length>250 || /[\\r\\n]/.test(excessReason)))return ctx.showToast("초과 생산 사유를 250자 이내로 입력하세요.","error");
    if(loss && !String(d.specialNote||"").trim())return ctx.showToast("투입 대비 성형 수량이 줄어든 사유를 특이사항에 입력하세요. 남은 수량을 추후 성형할 경우 작업 전 분할을 이용하세요.","error");
    if(zeroYield && !String(d.defectReason||"").trim())return ctx.showToast("전량 불량 사유를 입력하세요.","error");
    if((zeroYield||excess) && (wItem.packLot||wItem.labelPrintedAt||wItem.labelPrintJobId||wItem.shippingPlan))return ctx.showToast("라벨 또는 출고지시가 연결된 로트입니다. 관리자에게 확인하세요.","error");
    if((loss||excess||zeroYield)&&!confirmed){
      const review=[
        wItem.mixLot+" · 1차 성형 · "+String(d.operator).trim(),
        "투입 "+inputQty+"EA / 실성형 "+aQty+"EA"+(excess?" / 초과 +"+excess+"EA":" / 미성형 "+loss+"EA"),
        "불량 "+defQty+"EA / 양품 "+(aQty-defQty)+"EA",
        excess ? "초과 생산 사유 · "+excessReason : "",
        excess ? "같은 배합에서 나온 수량인지 확인하세요. 추가 원료는 차감되지 않습니다. 다른 로트나 원료를 추가했다면 취소하고 관리자에게 확인하세요." : "",
        loss ? "미성형분은 손실로 확정됩니다. 잔량을 남기려면 취소 후 작업 전 분할을 선택하세요." : "",
        zeroYield ? "전량 불량으로 기록하고 관리자 종료를 기다립니다." : "양품만 2차 성형으로 이관합니다.",
        "이대로 저장하시겠습니까?"
      ].filter(Boolean).join("\\n");
      return ctx.showConfirm(review,()=>moveNext(id,true));
    }
    const formedAt=getKST();
    const excessText=excess ? "실성형 "+aQty+"EA / 초과 +"+excess+"EA / 사유 "+excessReason : "";

`);
  once('const recordDetails = `['+'${getKST()}] [1차성형]', 'const recordDetails = `['+'${formedAt}] [1차성형]');
  once(' | 투입:${inputQty}EA / 미성형:${loss}EA / 양품:', ' | 투입:${inputQty}EA / ${excess ? excessText : "미성형:"+loss+"EA"} / 양품:');
  once('      transaction.update(docRef, { qty: aQty - defQty,',
`      const extra={};
      if(excess){
        if(!flowSame(live,wItem)||live.shippingPlan)throw Error("수량 또는 이력이 변경되었습니다. 최신 수량을 확인하세요.");
        if(String(id).startsWith("T123_")||String(live.type).startsWith("123 ")){
          if(!String(id).startsWith("T123_")||!validTrialLot(live))throw Error("시험 로트 정보를 확인하세요.");
        }
        await ensureWipUnlinked(transaction,id,live,"step3");
        if(live.moldingOverrunHistory!=null&&!Array.isArray(live.moldingOverrunHistory))throw Error("기존 초과 생산 이력을 확인하세요.");
        extra.moldingOverrunHistory=[...(live.moldingOverrunHistory||[]),{
          sourceWipId:id,mixLot:live.mixLot||"",orderId:live.orderId||"",inputQty,actualQty:aQty,excessQty:excess,
          defectQty:defQty,goodQty:aQty-defQty,reason:excessReason,operator:String(d.operator).trim(),confirmedAt:formedAt
        }];
      }
      transaction.update(docRef, { ...extra, qty: aQty - defQty,`);
  once('details: d.specialNote || "-"', 'details: excess ? ["투입 "+inputQty+"EA",excessText,"양품 "+(aQty-defQty)+"EA",d.specialNote].filter(Boolean).join(" | ") : d.specialNote || "-"');
  once('typeof err === "string" ? err : "오류 발생"', 'typeof err === "string" ? err : err?.message || "저장하지 못했습니다. 입력과 최신 상태를 확인하세요."');
  once('    const actualQtyValue = d.actualQty !== undefined ? d.actualQty : wip.qty;',
`    const actualQtyValue = d.actualQty !== undefined ? d.actualQty : wip.qty;
    const overrun = Number.isSafeInteger(Number(actualQtyValue)) ? Math.max(0,Number(actualQtyValue)-Number(wip.qty)) : 0;
    const stale = d.moldingBase && !flowSame(d.moldingBase,wip);`);
  once('min="1" max={wip.qty} value={actualQtyValue}', 'min="1" step="1" inputMode="numeric" aria-label="실 성형수량" value={actualQtyValue}');
  once('성형 압력 및 특이사항 입력 필수.', '실 성형수량은 불량을 포함한 전체 수량입니다. 초과 생산 시 사유를 입력하세요.');
  once('            <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">',
`            {stale ? <div role="alert" className="mb-4 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">
              입력 중 로트 정보가 변경되었습니다. 기존 투입 {d.moldingBase.qty}EA, 현재 투입 {wip.qty}EA입니다.
              <button type="button" onClick={()=>resetMoldingRow(wip)} className="ml-2 border rounded bg-white font-bold p-2">변경 내용 확인 후 다시 입력</button>
            </div> : overrun>0 && <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3">
              <div role="status" className="text-sm font-bold text-amber-900">초과 생산 +{overrun}EA · 투입 {wip.qty}EA → 실성형 {actualQtyValue}EA</div>
              <label className="block mt-2 text-sm font-bold text-slate-800">초과 생산 사유 (필수)
                <input type="text" required maxLength={250} value={d.overrunReason||""} onChange={e=>handleDataChange(wip.id,"overrunReason",e.target.value)}
                  className="mt-1 w-full rounded-lg border border-amber-400 bg-white p-3 text-base font-medium" placeholder="같은 배합에서 수량이 더 나온 이유를 입력하세요" />
              </label>
              <p className="mt-1 text-xs text-amber-900">추가 원료를 사용했거나 다른 로트가 섞인 경우 관리자에게 확인하세요.</p>
            </div>}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">`);
  return source.slice(0,start)+body+source.slice(end);
}

// Trial LOTs may have only one or two physical specimens. All other LOTs
// retain the original three-reading rules and precision.
function applyExperimentalMoldingAverages(source) {
  for (const [name, next, row, groups] of [
    ["Step3FirstMolding", "Step4SecondMolding", "wItem", [["d", 2], ["h", 2], ["w", 1]]],
    ["Step4SecondMolding", "Step5HeatTreatment", "wipItem", [["dA", 2], ["hA", 2], ["dB", 2], ["hB", 2]]]
  ]) {
    const start=source.indexOf("function "+name+"("), end=source.indexOf("function "+next+"(",start);
    if(start<0||end<=start)throw Error("Missing experimental measurement section: "+name);
    let body=source.slice(start,end);
    const once=(from,to)=>{
      if(body.split(from).length!==2)throw Error("Experimental measurement anchor: "+name+" "+from.slice(0,60));
      body=body.replace(from,()=>to);
    };
    const original='  const calcAvg = (v1, v2, v3, dec = 2) => v1 && v2 && v3 ? ((Number(v1) + Number(v2) + Number(v3)) / 3).toFixed(dec) : (0).toFixed(dec);';
    once(original,`  const calcAvg = (v1, v2, v3, dec = 2, experimental = false) => {
    if (!experimental) return v1 && v2 && v3 ? ((Number(v1) + Number(v2) + Number(v3)) / 3).toFixed(dec) : (0).toFixed(dec);
    const values = [v1, v2, v3].filter(v => v != null && String(v).trim() !== "").map(Number);
    if (!values.length) return "-";
    if (values.some(v => !Number.isFinite(v) || v <= 0)) return "입력오류";
    return (values.reduce((sum, v) => sum + v, 0) / values.length).toFixed(dec);
  };`);
    for (const [group, dec] of groups) {
      const key=group[0], suffix=group.slice(1);
      const call="calcAvg(d."+key+"1"+suffix+", d."+key+"2"+suffix+", d."+key+"3"+suffix+", "+dec+")";
      if(body.split(call).length!==3)throw Error("Expected preview and save measurement: "+name+" "+group);
      body=body.replace(call,()=>call.slice(0,-1)+", "+row+".isExperimental === true)");
      body=body.replace(call,()=>call.slice(0,-1)+", wip.isExperimental === true)");
    }
    if(name==="Step3FirstMolding") {
      const marker='    const defectStr =';
      once(marker,'    if (wItem.isExperimental === true && [dAvg, hAvg, wAvg].includes("입력오류")) return ctx.showToast("실험 성형 치수·무게를 양수로 입력해주세요.", "error");\n'+marker);
      for(const label of ["직경","높이","무게"])once("<span>"+label+" (3회)</span>", "<span>"+label+' ({wip.isExperimental === true ? "1~3회" : "3회"})</span>');
    } else {
      const marker='    const noteStr =';
      once(marker,'    if (wipItem.isExperimental === true && (((qtyA > 0 || defA > 0) && [dAvgA, hAvgA].includes("입력오류")) || ((qtyB > 0 || defB > 0) && [dAvgB, hAvgB].includes("입력오류")))) return ctx.showToast("실험 성형 치수를 양수로 입력해주세요.", "error");\n'+marker);
      for(const label of ["직경","높이"]) {
        const from=label+"(3)</span>",to=label+'({wip.isExperimental === true ? "1~3" : "3"})</span>';
        if(body.split(from).length!==3)throw Error("Expected two press labels "+label);
        body=body.replaceAll(from,to);
      }
    }
    source=source.slice(0,start)+body+source.slice(end);
  }
  return source;
}

module.exports={applyFlow};
