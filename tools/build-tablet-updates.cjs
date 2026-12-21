"use strict";
// Apply the flow checks after the base manufacturing transformations.
const fs=require("node:fs");
const path=require("node:path");
const crypto=require("node:crypto");
const {execFileSync}=require("node:child_process");
const root=path.resolve(__dirname,"..");
const guardEarly=(()=>{
  const module={exports:null};
'use strict';

// Apply to the final, patched App.js. Fail the build on an ambiguous anchor.
module.exports = function guardEarly(source) {
  const marker = '/* update-hold:early */';
  const names = ['Step0OrderManagement', 'Step1MaterialWarehouse', 'Step2Mixing',
    'Step3FirstMolding', 'Step4SecondMolding', 'Step5HeatTreatment'];
  const positions = names.map(name => {
    const start = 'function ' + name + '(';
    const at = source.indexOf(start);
    if (at < 0 || source.lastIndexOf(start) !== at) throw Error('Component not unique: ' + name);
    return at;
  });
  for (let i = 4; i >= 0; i--) {
    const start = positions[i], end = positions[i + 1];
    if (start >= end) throw Error('Unexpected component order: ' + names[i]);
    let body = source.slice(start, end);
    if (body.includes(marker)) continue;
    const insert = (anchor, lines) => {
      const at = body.indexOf(anchor);
      if (at < 0 || body.lastIndexOf(anchor) !== at) throw Error(names[i] + ': missing/duplicate ' + anchor);
      const newline = body.includes('\r\n') ? '\r\n' : '\n';
      body = body.slice(0, at) + lines.join(newline) + newline + body.slice(at);
    };
    const hold = (anchor, lines, reason) => insert(anchor, [
      '  ' + marker,
      '  useUpdateHold(Boolean(',
      ...lines.map(line => '    ' + line),
      '  ), "' + reason + '");',
      ''
    ]);
    if (i === 0) {
      // Save exactly the submitted snapshot. Edits during the write remain dirty.
      insert('  const calcBOM =', ['  const [savedOrderDraft, setSavedOrderDraft] = useState(newOrder);']);
      insert('      ctx.showToast("생산 지시가 등록되었습니다.", "success");', [
        '      setSavedOrderDraft(newOrder);'
      ]);
      hold('  const trialSelected =', [
        'Object.keys(newOrder).some(key => String(newOrder[key]) !== String(savedOrderDraft[key])) ||',
        'activeOrders.some(({ id }) => editingId === id || String(releaseQtyMap[id] ?? "") !== "")'
      ], '생산 지시 또는 투입 수량 입력 중');
    } else if (i === 1) {
      // Closing the inbound form discards its controls in an effect.
      hold('  const updateInboundLot =', [
        'isModalOpen || detailModalType || pendingLots.some(({ id }) => operators[id])'
      ], '원재료 입고·상세 창 열림 또는 이관 작업자 입력 중');
    } else if (i === 2) {
      // First job and residual powder are selected automatically. Shortage
      // amounts remain drafts after switching back to the normal mixing tab.
      hold('  const handleCompleteMix =', [
        'activeJob && (activeMixId !== pendingWip[0]?.id || isShortageMode || operator || specialNote ||',
        '  completedBatches !== "" || residualGrams !== "" || Object.values(selectedLots).some(Boolean))'
      ], '배합 대상 선택 또는 배합 기록 입력 중');
    } else {
      // Form maps retain prior entries even after a LOT advances. Test only
      // current forms, including cleared defaults and zero measurements.
      const defaults = i === 3
        ? ['  if (field === "actualQty") return String(value) !== String(wip.qty);',
           '  if (field === "pressure") return String(value) !== String(getSeriesPressure(masterSettings, wip.type, "step3"));']
        : ['  if (field === "pressureA" || field === "pressureB")',
           '    return String(value) !== String(getSeriesPressure(masterSettings, wip.type, "step4" + field.slice(-1)));'];
      hold('  const handleDataChange =', [
        'pendingWip.some(wip => Object.entries(formData[wip.id] || {}).some(([field, value]) => {',
        ...defaults,
        '  return String(value ?? "") !== "";',
        '}))'
      ], (i - 2) + '차 성형 기록 입력 중');
    }
    source = source.slice(0, start) + body + source.slice(end);
  }
  return source;
};

return module.exports;
})();
const guardHeat=(()=>{
  const module={exports:null};
'use strict';

// Apply to the fully assembled application. Do not register holds inside a conditional,
// a slot loop, a Firebase callback or any of the handlers used by the offline tests.
module.exports = function guardHeat(source) {
  const crlf = source.includes('\r\n');
  let app = source.replace(/\r\n/g, '\n');
  const marker = '// update-hold:';
  const transform = (start, end, key, edit) => {
    const i = app.indexOf(start), j = app.indexOf(end, i + start.length);
    if (i < 0 || j < 0 || app.lastIndexOf(start) !== i) throw Error('Missing or conflicting update scope: ' + key);
    let block = app.slice(i, j);
    const stamp = marker + key;
    if (block.includes(stamp)) {
      if (!block.includes('useUpdateHold(Boolean(')) throw Error('Incomplete update guard: ' + key);
      return;
    }
    edit((from, to) => {
      if (block.split(from).length !== 2) throw Error('Update anchor mismatch in ' + key + ': ' + from.slice(0, 80));
      block = block.replace(from, () => to);
    }, stamp);
    app = app.slice(0, i) + block + app.slice(j);
  };

  transform('const SyncInput = (', 'export default function DasanMES(', 'sync-field', (replace, stamp) => {
    // An edited zero is a real value. On failed writes the parent can catch the
    // exception; rely on the confirmed prop, never on the blur promise resolving.
    replace('useState(value || "")', 'useState(value ?? "")');
    replace('useEffect(() => { setLocalVal(value || ""); }, [value]);',
      `const revision = useRef(0);
  const [draft, setDraft] = useState("");
  const same = String(localVal ?? "") === String(value ?? "");
  useEffect(() => {
    if (!draft) setLocalVal(value ?? "");
    else if (draft === "saved" && same) setDraft("");
  }, [value,draft,same]);
  const keepDraft = e => {
    revision.current++;
    setLocalVal(e.target.value);
    setDraft("editing");
  };
  const confirmDraft = async () => {
    if (!draft || draft === "writing") return;
    const version = revision.current;
    setDraft("writing");
    try {
      const ok = await onChange(localVal);
      if (version === revision.current) setDraft(ok === false ? "failed" : "saved");
    } catch (_) { if (version === revision.current) setDraft("failed"); }
  };
  ${stamp}
  useUpdateHold(Boolean(draft || !same), draft === "failed" ? "저장 실패 · 입력값 확인 필요" : "입력값 저장 대기");`);
    replace('onChange={(e) => setLocalVal(e.target.value)} onBlur={() => onChange(localVal)}',
            'onChange={keepDraft} onBlur={confirmDraft} aria-invalid={draft === "failed" || undefined} onKeyDown={e=>{if(e.key==="Escape" && draft!=="writing"){revision.current++;setDraft("");setLocalVal(value ?? "");}}}');
  });

  transform('function Step5HeatTreatment(', 'function Step5_5Shrinkage(', 'heat', (replace, stamp) => {
    const failure = 'catch (e) { setAlertModal({ isOpen: true, message: e.message, type: "error" }); }\n  };\n\n  const confirmUndo';
    replace(failure, failure.replace('}); }', '}); return false; }'));
    const anchor = '  const getRemainingQty = (wipId) => {';
    replace(anchor, `  ${stamp}
  const [heatSelection, setHeatSelection] = useState(null);
  const [heatActions, setHeatActions] = useState(0);
  const runHeatAction = async id => {
    setHeatActions(n => n + 1);
    try { return await toggleHeating(id); }
    finally { setHeatActions(n => n - 1); }
  };

${anchor}`);
    // The MES deliberately keeps the chosen WIP highlighted after saving or
    // cancelling a slot. Only the next untouched selection is pending user work.
    replace('onClick={() => setSelectedWipId(wip.id)}',
      'onClick={() => { setSelectedWipId(wip.id); setHeatSelection(wip.id); }}');
    replace('onClick={() => toggleHeating(id)}', 'onClick={() => runHeatAction(id)}');
    const render = '  return (\n    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 font-sans">';
    replace(render, `  const choosingSlot = heatSelection != null && selectedWipId === heatSelection &&
    wipList.some(w => w.id === heatSelection && w.currentStep === "step5") && getRemainingQty(heatSelection) > 0;
  useEffect(() => {
    if (heatSelection != null && (!choosingSlot || promptData.isOpen || alertModal.isOpen || undo || heatActions > 0)) {
      setHeatSelection(null);
    }
  }, [heatSelection, choosingSlot, promptData.isOpen, alertModal.isOpen, undo, heatActions]);
  useUpdateHold(Boolean(choosingSlot || promptData.isOpen || alertModal.isOpen || undo || heatActions > 0),
    "열처리 배정 또는 이관 진행 중");

${render}`);
  });

  transform('function Step5_5Shrinkage(', 'function Step6Inspection(', 'shrinkage', (replace, stamp) => {
    const anchor = '  const buildSpecimenMeasurementText = (';
    replace(anchor, `  ${stamp}
  useUpdateHold(Boolean(busy || busyRef.current || selectedWipId != null || alertModal.isOpen ||
    lotSplitModal.isOpen || Object.values(dirty.current).some(Boolean)), "수축률 입력 또는 이관 진행 중");

${anchor}`);
  });
  return crlf ? app.replace(/\n/g, '\r\n') : app;
};

return module.exports;
})();
const guardLate=(()=>{
  const module={exports:null};
"use strict";

// Apply after the manufacturing and shipping patches. The top-level guard imports useUpdateHold.
module.exports = function guardLate(source) {
  const nl = source.includes("\r\n") ? "\r\n" : "\n";
  const marker = "/* update-hold:late */";
  const edit = (name, patch) => {
    const token = "function " + name + "(";
    const at = source.indexOf(token);
    if (at < 0 || at !== source.lastIndexOf(token)) throw Error("Component not unique: " + name);
    let body = source.slice(at).split(/\n(?:export (?:default )?)?function /, 1)[0];
    const end = at + body.length;
    if (body.includes(marker)) return;
    const replace = (anchor, next) => {
      if (!body.includes(anchor) || body.indexOf(anchor) !== body.lastIndexOf(anchor)) {
        throw Error("Missing or duplicate guard anchor in " + name + ": " + anchor);
      }
      body = body.replace(anchor, () => next);
    };
    const after = (anchor, lines) => replace(anchor, [anchor, "  " + marker, ...lines].join(nl));
    patch(after, replace);
    source = source.slice(0, at) + body + source.slice(end);
  };
  edit("Step6Inspection", after => {
    after("  const [dimensionWarning, setDimensionWarning] = useState(null);", [
      '  useUpdateHold(Boolean(pendingWip.some(w => dimensionWarning?.id === w.id ||',
      '    Object.values(formData[w.id] || {}).some(v => String(v ?? "").trim()))), "검수 입력 또는 치수 확인 중");'
    ]);
  });
  edit("Step7Drying", (after, replace) => {
    // SyncInput holds local edits. Track overlapping blur saves, never saved equipment values.
    after('  const dryingWip = wipList.filter((w) => w.currentStep === "step7_drying");', [
      "  const [dryingSaves, setDryingSaves] = useState(0);",
      '  useUpdateHold(Boolean(dryingSaves), "건조 조건 또는 불량 기록 저장 중");',
      "  const trackDryingSave = async task => {",
      "    setDryingSaves(count => count + 1);",
      "    try { return await task; } finally { setDryingSaves(count => count - 1); }",
      "  };"
    ]);
    for (const field of ["temp", "humidity", "operator", "defects", "reason", "specialNote"]) {
      const handler = ["temp", "humidity", "operator"].includes(field) ? "handleRoomConfig(" : "handleCompData(w.id, ";
      const call = handler + '"' + field + '", val)';
      replace("onChange={(val) => " + call + "}", "onChange={(val) => trackDryingSave(" + call + ")}");
    }
    for(const msg of ['ctx.showToast("건조실 설정 저장에 실패했습니다. 다시 입력해주세요.", "error");',
                      'ctx.showToast(e?.message || "건조 입력 저장에 실패했습니다.", "error");'])replace(msg,msg+' return false;');
  });
  edit("Step8Packaging", after => {
    // The preview and printedStatus outlive their LOT. Never treat past requests as drafts.
    after("  const [labelPreview, setLabelPreview] = useState(null);", [
      "  useUpdateHold(Boolean(Object.values(printing).some(Boolean) || pendingWip.some(w =>",
      '    Object.values(formData[w.id] || {}).some(v => String(v ?? "").trim()) ||',
      "    Boolean(printedStatus[w.id])",
      '  )), "라벨 출력 확인 또는 포장 입력 중");'
    ]);
  });
  edit("Step9FinishedGoods", (after, replace) => {
    // Tabs and collapsed groups hide mounted forms. Filter only by live stock and live plans.
    // Date/destination and common operator are intentionally retained in the MES after saving.
    after("  const historyGroups = groupShippingHistory(visibleShippingHistory);", [
      "  const [planDefaults, setPlanDefaults] = useState(() => ({planDate, planDestination}));",
      "  const [batchDraft, setBatchDraft] = useState(() => new Map());",
      "  React.useEffect(() => {",
      "    if (selectedLots.length) setPlanDefaults({planDate, planDestination});",
      "  }, [selectedLots.length, planDate, planDestination]);",
      "  useUpdateHold(Boolean(!previewOnly && (planSaving || shippingIds.length || batchRunning ||",
      "    (canManagePlans && (selectedLots.length || planDefaults.planDate !== planDate ||",
      "      planDefaults.planDestination !== planDestination)) ||",
      '    finishedWip.some(w => ["qty", "operator", "destination", "destSelect"].some(key =>',
      '      String(shipData[w.id]?.[key] ?? "").trim())) ||',
      "    plannedLots.some(w => {",
      "      const draft = planShipData[w.id];",
      "      const available = Math.min(Number(w.qty), Number(readPlan(w).qty));",
      "      return batchExcluded[w.id] || (batchOperator.trim() && batchDraft.get(w.id) === stockSignature(w)) ||",
      '        String(draft?.operator || "").trim() || (draft?.qty != null && String(draft.qty) !== String(available));',
      "    })",
      '  )), "출고지시 또는 개별·일괄 출고 입력 중");'
    ]);
    replace("onClick={()=>setPlanSelection({})}", "onClick={()=>{setPlanDefaults({planDate,planDestination});setPlanSelection({});}}");
    replace("onChange={e=>setBatchOperator(e.target.value)}",
      "onChange={e=>{setBatchDraft(new Map(plannedLots.map(w=>[w.id,stockSignature(w)])));setBatchOperator(e.target.value);}}");
  });
  return source;
};

return module.exports;
})();
const guardAdmin=(()=>{
  const module={exports:null};
"use strict";

// The build entry point supplies the useUpdateHold import in each of these three files.
// Register holds from component state, never from transient focus or from the presence
// of historical records. A cancelled form can retain old values after its ID is cleared.
const components = {
  "App.js": [
    ["DashboardView", "  const WIP_STEPS = [", [
      '  useUpdateHold(Boolean(editingId != null || editingInvId != null), "재공 또는 원재료 수량 수정 중");',
      '  useUpdateHold(Boolean(closingDefectiveId != null || closingDefectiveBusy.length), "전량 불량 종료 처리 중");',
      '  useUpdateHold(Boolean(isInventoryAuditOpen), "실사 재고 보정 또는 로트 복구 중");'
    ]],
    ["StepTracking", "  const isExperimentalRecord = item =>", [
      '  useUpdateHold(Boolean(editingId != null), "로트 이력 보정 중");'
    ]],
    ["Step10Settings", "  useEffect(() => { setSettings(masterSettings); }, [masterSettings]);", [
      '  useUpdateHold(Boolean(settings !== masterSettings && JSON.stringify(settings) !== JSON.stringify(masterSettings)), "저장하지 않은 공정 설정이 있습니다");'
    ]]
  ],
  "FinishedGoodsMaster.jsx": [
    ["FinishedGoodsMaster", "  const helpers = useMemo(", [
      '  useUpdateHold(Boolean(saving || (isAdmin === true && edit)), "완제품 재고 정정 중");',
      '  useUpdateHold(Boolean(isAdmin === true && historyKey), "완제품 이력 확인 중");'
    ]]
  ],
  "MixLabelControls.jsx": [
    // StockPanel and its CSV and print actions only mount inside the open label dialog.
    // Closing it releases the UI hold. Ongoing writes are covered by the global write hold.
    ["MixLabelControls", "  let plan, problem;", [
      '  useUpdateHold(Boolean(open), "혼합통·트레이 라벨 출력 창 사용 중");'
    ]]
  ]
};

module.exports = (source, filename = "App.js") => {
  const name = filename.split(/[\\/]/).pop();
  if (!Object.hasOwn(components, name)) return source;
  const nl = source.includes("\r\n") ? "\r\n" : "\n";
  for (const [component, anchor, hooks] of components[name]) {
    const fn = "function " + component + "(";
    const start = source.indexOf(fn);
    if (start < 0 || start !== source.lastIndexOf(fn)) throw Error("Missing or duplicate component " + component);
    const body = source.slice(start).split(/\n(?:export (?:default )?)?function /, 1)[0];
    const pos = body.indexOf(anchor);
    if (pos < 0 || pos !== body.lastIndexOf(anchor)) throw Error("Unsafe update guard anchor in " + component);
    const block = hooks.join(nl) + nl;
    if (body.slice(0, pos).endsWith(block)) continue;
    if (hooks.some(line => body.includes(line))) throw Error("Partial update guard in " + component);
    source = source.slice(0, start + pos) + block + source.slice(start + pos);
  }
  return source;
};

return module.exports;
})();
function once(source,needle,replacement) {
  if (source.split(needle).length!==2) throw Error("Tablet update anchor changed: "+needle.slice(0,65));
  return source.replace(needle,()=>replacement);
}
function prepareApp(source){
  let code=source.replace(/\r\n/g,"\n");
  code=require("./apply-partial-heat.cjs").applyPartialHeat(code);
  code=guardAdmin(guardLate(guardHeat(guardEarly(code))),"App.js");
  for(const sdk of ["app","auth","firestore"])code=once(code,'from "firebase/'+sdk+'";','from "./mesSession";');
  code='import {useUpdateHold, useRelease, ReleaseBar, sessionForUpdate, sendSheet} from "./mesSession";\n'+code;
  if(code.split("await fetch(APPS_SCRIPT_URL,").length!==3)throw Error("Sheet export handler changed");
  code=code.replaceAll("await fetch(APPS_SCRIPT_URL,","await sendSheet(APPS_SCRIPT_URL,");
  const swap=(a,b)=>{code=once(code,a,b);};
  swap("const [isUnlocked, setIsUnlocked] = useState(false);",
    "const handoff=sessionForUpdate();\n  const [isUnlocked, setIsUnlocked] = useState(handoff?.isUnlocked === true);");
  swap("const [isAdmin, setIsAdmin] = useState(false);",
    "const [isAdmin, setIsAdmin] = useState(handoff?.isUnlocked === true && handoff?.isAdmin === true);");
  swap("  const orderReconcileInFlightRef = useRef(false);","");
  swap("  const [pendingLogs, setPendingLogs] = useState([]);","  const orderReconcileInFlightRef = useRef(false);\n  const [pendingLogs, setPendingLogs] = useState([]);");
  swap('urlParams.get("step") || "dashboard";','handoff?.activeStep || urlParams.get("step") || "dashboard";');
  swap('  useEffect(() => { if (isUnlocked) return processOutbox.subscribe(setPendingLogs); }, [isUnlocked]);',
    '  const release = useRelease({isUnlocked,isAdmin,activeStep,user,auth,liveSync,confirmDialog,pendingLogs,orderReconcileInFlightRef,pinInput:!!pinInput});\n'+
    '  useEffect(() => { if (release.enabled && isUnlocked) return processOutbox.subscribe(setPendingLogs); }, [isUnlocked,release.enabled]);');
  swap('    if (!isUnlocked || processOnly || liveSync !== "ready") return;',
       '    if (!release.enabled || !isUnlocked || processOnly || liveSync !== "ready") return;');
  swap('inventoryHistory, isUnlocked, liveSync, processOnly]);','inventoryHistory, isUnlocked, liveSync, processOnly,release.enabled]);');
  swap('    if (!user || !isUnlocked || !ready || orderReconcileInFlightRef.current) return;',
       '    if (!release.enabled || !user || !isUnlocked || !ready || orderReconcileInFlightRef.current) return;');
  swap('    orderReconcileReady.shipping,\n  ]);','    orderReconcileReady.shipping,\n    release.enabled,\n  ]);');
  swap('    signInAnonymously(auth);','    if (!handoff) signInAnonymously(auth);');
  swap('        </header>\n{pendingLogs.length > 0','          <ReleaseBar admin={isAdmin} message={release.message} />\n        </header>\n{pendingLogs.length > 0');
  swap("setSelectedWipId(wip.id); setHeatSelection(wip.id);","setSelectedWipId(heatSelection===wip.id ? null : wip.id); setHeatSelection(heatSelection===wip.id ? null : wip.id);");
  return code;
}
function prepareSources(dir) {
  const files = new Map();
  for(const name of ["App.js","MixLabelControls.jsx","FinishedGoodsMaster.jsx","index.js"]) {
    const original=fs.readFileSync(path.join(dir,name),"utf8");
    let code=original.replace(/\r\n/g,"\n");
    if(name==="App.js")code=require("./apply-flow.cjs").applyFlow(prepareApp(code));
    else if(name==="index.js"){
      code=once(code,'import { createRoot } from "react-dom/client";','import { launch } from "./mesSession";');
      code=once(code,'const root = createRoot(document.getElementById("root"));\n','');
      code=once(code,'root.render(','launch(() => ');
    }else {
      code='import {useUpdateHold} from "./mesSession";\n'+guardAdmin(code,name);
      if(name==="FinishedGoodsMaster.jsx")code=once(code,'from "firebase/firestore";','from "./mesSession";');
    }
    files.set(name,{original,code});
  }
  return files;
}
function manifest(dir,version){
  const list=JSON.parse(fs.readFileSync(path.join(dir,"asset-manifest.json"),"utf8"));
  const integrity=(ext)=>{
    const url=list.files["main."+ext];
    if(!new RegExp("^/static/"+ext+"/main\\.[a-f0-9]{8,64}\\."+ext+"$").test(url))throw Error("Bad asset name");
    const bytes=fs.readFileSync(path.join(dir,url));
    return {path:url,integrity:"sha384-"+crypto.createHash("sha384").update(bytes).digest("base64")};
  };
  if(list.entrypoints.length!==2)throw Error("Review tablet update entry points before deploying.");
  return {format:1,version,js:integrity("js"),css:integrity("css")};
}
module.exports={prepareApp,prepareSources,manifest};
if(require.main===module) {
  const dir=path.join(root,"src"), out=path.join(root,"build");
  execFileSync(process.execPath,["--test","tools/test-heat-completion.cjs"],{cwd:root,stdio:"inherit",windowsHide:true});
  execFileSync(process.execPath,["tools/test-flow.cjs"],{cwd:root,stdio:"inherit",windowsHide:true});
  const source=prepareSources(dir);
  const version=process.env.VERCEL_GIT_COMMIT_SHA||crypto.randomBytes(20).toString("hex");
  if(!/^[0-9a-f]{40}$/.test(version))throw Error("Unknown release ID");
  try {
    for (const [name,value] of source)fs.writeFileSync(path.join(dir,name),value.code);
    execFileSync(process.execPath,[require.resolve("react-scripts/bin/react-scripts.js"),"build"],{
      cwd:root,stdio:"inherit",windowsHide:true,env:{...process.env,REACT_APP_MES_RELEASE:version}
    });
    fs.writeFileSync(path.join(out,"mes-release.json"),JSON.stringify(manifest(out,version)));
    console.log("Verified tablet release",version);
  } finally {
    for(const [name,value] of source)fs.writeFileSync(path.join(dir,name),value.original);
  }
}
