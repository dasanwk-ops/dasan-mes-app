// Applied last, after the existing shipping, reconciliation and label integrations.
// Fail the build if any named source fragment changes or becomes ambiguous.
const fs = require("node:fs");
const path = require("node:path");
function applyTrial(source) {
  const key = "const TRIAL_COLORS =";
  if (source.includes(key) && source.includes('trialCompletedAt: now') && source.includes('trialOrderList')) return source;
  let text = source.replace(/\r\n/g, "\n");
  const missing = [];
  function change(from, to, expected = 1) {
    const count = text.split(from).length - 1;
    if (count !== expected) missing.push([from.slice(0,90), count]);
    else text = text.split(from).join(to);
  }

  change("if (/^(345|234)\\s+/.test(raw)) return raw;", `if (/^(345|234|123)\\s+/.test(raw)) return raw;
  if (/^1:23\\s+/.test(raw)) return raw.replace(/^1:23/, "123");`);
  change("getProductSeries(value) === \"234\" ? \"234\" : \"345\";", `getProductSeries(value);

const TRIAL_COLORS = ["123 BL3", "123 B1"];
const TRIAL_POWDERS = ["4YF", "4YF-Y"];
const TRIAL_MATERIALS = [...TRIAL_POWDERS, "5E-P"];
const isTrialProduct = value => getProductSeries(value) === "123";
const isTrialId = id => String(id).startsWith("T123_");
const trialRatiosValid = ratios => {
  if (!ratios || typeof ratios !== "object") return false;
  const values = TRIAL_MATERIALS.map(k => Number(ratios[k] ?? 0));
  return values.every(n => Number.isFinite(n) && n >= 0 && n <= 1)
    && values[0] > 0 && Math.abs(values.reduce((sum, n) => sum + n, 0) - 1) < 1e-8
    && Object.keys(ratios).every(k => TRIAL_MATERIALS.includes(k) || Number(ratios[k]) === 0);
};
const trialRatios = ratios => Object.fromEntries(TRIAL_MATERIALS.map(k => [k, Number(ratios?.[k] ?? 0)]));
const sameTrialRatios = (a, b) => trialRatiosValid(a) && trialRatiosValid(b)
  && TRIAL_MATERIALS.every(k => Number(a[k] ?? 0) === Number(b[k] ?? 0));
const validTrialLot = lot => lot.isExperimental === true && TRIAL_COLORS.includes(lot.color || lot.type)
  && Number.isFinite(Number(lot.singleWeight)) && Number(lot.singleWeight) > 0
  && trialRatiosValid(lot.trialRatios);`);
  change(`const series = getSeriesKey(productType);
  return (
    settings?.WEIGHT_BY_SERIES`, `const series = getSeriesKey(productType);
  if (series === "123") return settings?.WEIGHT_BY_SERIES?.[series]?.[height] || "";
  return (
    settings?.WEIGHT_BY_SERIES`);
  change("return { ...order, color, height, singleWeight: getSeriesWeight(settings, color, height) };", `const next = { ...order, color, height, singleWeight: getSeriesWeight(settings, color, height) };
  if (isTrialProduct(color)) {
    if (!isTrialProduct(order.color)) {
      next.previousOrder = { qty: order.qty, isExperimental: order.isExperimental, includeShrinkageSpecimen: order.includeShrinkageSpecimen };
      next.qty = "";
      next.includeShrinkageSpecimen = false;
    }
    next.isExperimental = true;
  } else if (order.previousOrder) {
    Object.assign(next, order.previousOrder);
    delete next.previousOrder;
  }
  return next;`);
  change(`const fallback =
    stepKey === "step3"`, `if (series === "123") return settings?.TARGET_PRESSURE_BY_SERIES?.[series]?.[stepKey] || "";
  const fallback =
    stepKey === "step3"`);
  change(`return (
    settings?.TARGET_TEMPERATURE_BY_SERIES`, `if (series === "123") return settings?.TARGET_TEMPERATURE_BY_SERIES?.[series]?.[furnaceKey] || "미설정";
  return (
    settings?.TARGET_TEMPERATURE_BY_SERIES`);
  change("const getProductLabel = (value = \"\") => normalizeProductType(value);", "const getProductLabel = (value = \"\") => normalizeProductType(value).replace(/^123 /, \"1:23 \");");
  change("const getDocRef = (colName, docId) => doc(db, \"artifacts\", appId, \"public\", \"data\", colName, docId.toString());", `// Dispatch reads every production WIP. Trial orders and every child LOT stay separate.
const getDocRef = (colName, docId) => {
  const destination = isTrialId(docId) && (colName === "orderList" || colName === "wipList")
    ? (colName === "orderList" ? "trialOrderList" : "trialWipList") : colName;
  return doc(db, "artifacts", appId, "public", "data", destination, docId.toString());
};
const newTrialWipRef = () => getDocRef("wipList", "T123_" + doc(getColRef("trialWipList")).id);`);
  change("MATERIAL_TYPES: [\"4Y-W\", \"4Y-W-S\", \"4Y-Y\", \"5E-P\", \"4Y-G\"],", "MATERIAL_TYPES: [\"4Y-W\", \"4Y-W-S\", \"4Y-Y\", \"5E-P\", \"4Y-G\", ...TRIAL_POWDERS],");
  change("\"234 BL2\", \"234 BL3\", \"234 B1\", \"234 A1\", \"234 A2\"", "\"234 BL2\", \"234 BL3\", \"234 B1\", \"234 A1\", \"234 A2\", ...TRIAL_COLORS");
  change("RATIO_BY_COLOR: {", `RATIO_BY_COLOR: {
    ...Object.fromEntries(TRIAL_COLORS.map(color => [color, trialRatios({})])),`);
  change("const loadedRatios = loaded.RATIO_BY_COLOR || {};", `for (const key of ["WEIGHT_BY_SERIES", "TARGET_PRESSURE_BY_SERIES", "TARGET_TEMPERATURE_BY_SERIES"]) {
    merged[key]["123"] = { ...(loaded[key]?.["123"] || {}) };
  }
  const loadedRatios = loaded.RATIO_BY_COLOR || {};`);
  change("merged.MATERIAL_TYPES.forEach((mat) => {", `if (isTrialProduct(product)) return;
    merged.MATERIAL_TYPES.filter(mat => !TRIAL_POWDERS.includes(mat)).forEach((mat) => {`);
  change(`const getProductRatios = (settings, productType) => {
  const normalized = normalizeProductType(productType);
  const legacyShade = getProductShade(productType);
  return (`, `const getProductRatios = (settings, productType, item) => {
  const normalized = normalizeProductType(productType);
  if (isTrialProduct(normalized)) {
    if (!TRIAL_COLORS.includes(normalized)) return {};
    // Once submitted, the order and its children never follow later master edits.
    const ratios = item?.id || item?.trialRatios ? item.trialRatios : settings?.RATIO_BY_COLOR?.[normalized];
    return trialRatiosValid(ratios) ? trialRatios(ratios) : {};
  }
  const legacyShade = getProductShade(productType);
  const ratios = (`);
  change(`{ "4Y-W": 1.0 }
  );
};`, `{ "4Y-W": 1.0 }
  );
  return Object.fromEntries(Object.entries(ratios).filter(([mat]) => !TRIAL_POWDERS.includes(mat)));
};`);
  change("getProductRatios(masterSettings, color);", "getProductRatios(masterSettings, color, options);", 2);
  change("getProductRatios(settings, color);", "getProductRatios(settings, color, options);");
  change("getProductRatios(masterSettings, activeJob.type)", "getProductRatios(masterSettings, activeJob.type, activeJob)");
  change(`const [wipList, setWipList] = useState([]);
  const [orderList, setOrderList] = useState([]);`, `const [productionWip, setWipList] = useState([]);
  const [productionOrders, setOrderList] = useState([]);
  const [trialWip, setTrialWip] = useState(null);
  const [trialOrders, setTrialOrders] = useState(null);
  const trialReady = trialWip !== null && (processOnly || trialOrders !== null);
  const wipList = React.useMemo(() => trialReady ? productionWip.concat(trialWip) : productionWip,
    [productionWip, trialWip, trialReady]);
  const orderList = React.useMemo(() => trialReady && trialOrders
    ? productionOrders.concat(trialOrders).sort((a,b) => new Date(b.orderDate) - new Date(a.orderDate))
    : productionOrders, [productionOrders, trialOrders, trialReady]);`);
  change(`useEffect(() => {
    let meta = document.querySelector('meta[name="robots"]');`, `useEffect(() => {
    if (!user || !isUnlocked) return;
    // Trial collection permissions or connectivity must never stall production.
    const watchTrials = (name, setter) => onSnapshot(getColRef(name), {includeMetadataChanges: true}, snap => {
      if (snap.metadata.fromCache) return setter(null);
      setter(snap.docs.filter(d => isTrialId(d.id)).map(d => ({...d.data(), id: d.id})));
    }, () => setter(null));
    const stopTrials = [watchTrials("trialWipList", setTrialWip)];
    if (!processOnly) stopTrials.push(watchTrials("trialOrderList", setTrialOrders));
    return () => stopTrials.forEach(stop => stop());
  }, [user, isUnlocked, processOnly]);

  useEffect(() => {
    let meta = document.querySelector('meta[name="robots"]');`);
  change("<Step0OrderManagement {...props} />", "<Step0OrderManagement {...props} trialReady={trialReady} />");
  change("function Step0OrderManagement({ orderList, wipList, shippingHistory, masterSettings, ctx })", "function Step0OrderManagement({ orderList, wipList, shippingHistory, masterSettings, ctx, trialReady = true })");
  change(`.filter((w) => w.currentStep === "done")
    .reduce`, `.filter((w) => ["done", "trialDone"].includes(w.currentStep))
    .reduce`);
  change(`.filter((w) => w.currentStep === "done")
        .reduce`, `.filter((w) => ["done", "trialDone"].includes(w.currentStep))
        .reduce`);
  change("linkedWip.some((w) => w.currentStep !== \"done\")", "linkedWip.some((w) => ![\"done\", \"trialDone\"].includes(w.currentStep))", 2);
  change("w.currentStep !== \"done\" && !isFullyDefectiveClosed(w)", "![\"done\", \"trialDone\"].includes(w.currentStep) && !isFullyDefectiveClosed(w)", 2);
  change("const reqBOM = calcBOM(newOrder.color, sWeight, newOrder.qty, newOrder);", `const trial = isTrialProduct(newOrder.color);
    const ratios = getProductRatios(masterSettings, newOrder.color);
    if (trial && (!trialReady || !newOrder.isExperimental || !trialRatiosValid(ratios))) {
      return ctx.showToast("1:23 실험용 연결 상태와 관리자 배합비를 확인하세요.", "error");
    }
    if (trial && (!Number.isFinite(sWeight) || sWeight <= 0)) return ctx.showToast("시험 단중을 입력하세요.", "error");
    const reqBOM = calcBOM(newOrder.color, sWeight, newOrder.qty, newOrder);`);
  change("id: Date.now().toString(), orderNo: `ORD-", "id: (trial ? \"T123_\" : \"\") + Date.now().toString(), orderNo: `ORD-");
  change("isExperimental: newOrder.isExperimental,", `isExperimental: newOrder.isExperimental,
      ...(trial ? { trialRatios: ratios } : {}),`);
  change("try { await setDoc(getDocRef(\"orderList\", newItem.id), newItem); ctx.showToast(\"생산 지시가 등록되었습니다.\", \"success\"); } catch (err) { ctx.showToast(\"등록 실패\", \"error\"); }", `try {
      const ref = getDocRef("orderList", newItem.id);
      if (trial) {
        await runTransaction(db, async tx => {
          const current = (await tx.get(getDocRef("equipment", "settings"))).data();
          if (!sameTrialRatios(current?.RATIO_BY_COLOR?.[newItem.color], ratios)) {
            throw Error("배합비가 변경되었습니다. 최신 배합비를 확인하고 다시 등록하세요.");
          }
          tx.set(ref, newItem);
        });
      } else await setDoc(ref, newItem);
      ctx.showToast("생산 지시가 등록되었습니다.", "success");
    } catch (err) { ctx.showToast(trial ? err.message || "실험용 등록 실패" : "등록 실패", "error"); }`);
  change("const inputQty = Number(releaseQtyMap[order.id]);", `const trial = isTrialProduct(order.color);
    if (trial !== isTrialId(order.id) || (trial && (!trialReady || !validTrialLot(order)))) {
      return ctx.showToast("1:23 실험용 발주와 저장된 배합비를 확인하세요.", "error");
    }
    const inputQty = Number(releaseQtyMap[order.id]);`);
  change(`const newWipId =
            Date.now().toString()`, `const newWipId = (trial ? "T123_" : "") +
            Date.now().toString()`);
  change("isExperimental: order.isExperimental === true,", `isExperimental: order.isExperimental === true,
            ...(trial ? { trialRatios: order.trialRatios } : {}),`);
  change("const pbBOM = calcBOM(newOrder.color,", `const trialSelected = isTrialProduct(newOrder.color);
  const trialBlocked = trialSelected && (!trialReady || !trialRatiosValid(getProductRatios(masterSettings, newOrder.color)));
  const pbBOM = calcBOM(newOrder.color,`);
  change("{[\"345\", \"234\"].map((series) => (", "{[\"345\", \"234\", \"123\"].map((series) => (");
  change("{series} 제품군</div>", "{series === \"123\" ? \"1:23 · 실험 전용\" : series + \" 제품군\"}</div>");
  change("checked={newOrder.isExperimental}", "checked={newOrder.isExperimental} disabled={trialSelected}");
  change("{newOrder.isExperimental && <>", `{trialSelected && <p className="text-xs font-bold text-amber-900">1:23은 건조 후 시험 완료로 보관하며 포장·출하 대상에서 제외됩니다. 시험 단중과 수량을 확인하세요.</p>}
            {newOrder.isExperimental && <>`);
  change("<div className=\"text-xs font-semibold mb-2\">예상 소재 소요량 (BOM)</div>", `<div className="text-xs font-semibold mb-2">예상 소재 소요량 (BOM)</div>
            {trialBlocked && <p role="alert" className="text-sm font-bold text-red-700">{trialReady
              ? "관리자 설정에서 해당 색상의 1:23 시험 배합비를 먼저 등록하세요."
              : "시험 로트 연결 확인 중입니다. 계속되면 접근 권한을 확인하세요."}</p>}
            {trialSelected && !trialBlocked && <div className="text-xs mb-2">{Object.entries(getProductRatios(masterSettings, newOrder.color))
              .map(([mat, ratio]) => mat + " " + Number((ratio * 100).toFixed(4)) + "%").join(" · ")}</div>}`);
  change("<button type=\"submit\" className=\"w-full bg-indigo-600 text-white py-2.5 rounded-md font-bold\">생산 지시 등록", "<button type=\"submit\" disabled={trialBlocked} className=\"w-full bg-indigo-600 text-white py-2.5 rounded-md font-bold disabled:opacity-50\">생산 지시 등록");
  change("{[\"345\", \"234\"].map(series => (", "{[\"345\", \"234\", \"123\"].map(series => (", 4);
  change("{series} 생산조건", "{series === \"123\" ? \"1:23 실험용\" : series} 생산조건", 3);
  change("발주에서 234/345를 선택하면 해당 제품군의 단중이 자동 적용됩니다.", "1:23 시험 단중은 미설정 시 발주에서 직접 입력하세요.");
  change("LOT의 234/345 구분에 따라 현장 성형 화면의 기본 압력이 자동으로 바뀝니다.", "제품군별 설정을 사용합니다. 1:23 미설정 시 현장에서 입력하세요.");
  change("345 / 234 조건을 따로 관리합니다. 현재는 두 제품군 모두 기존 1050°C로 시작합니다.", "제품군별로 목표 온도를 관리합니다. 1:23 시험 조건은 별도로 확인하세요.");
  change(`WEIGHT_BY_SERIES: {
    "345":`, `WEIGHT_BY_SERIES: {
    "123": {},
    "345":`);
  change(`TARGET_PRESSURE_BY_SERIES: {
    "345":`, `TARGET_PRESSURE_BY_SERIES: {
    "123": {},
    "345":`);
  change(`TARGET_TEMPERATURE_BY_SERIES: {
    "345":`, `TARGET_TEMPERATURE_BY_SERIES: {
    "123": {},
    "345":`);
  change("{series} 제품군 BOM</div>", `{series === "123" ? "1:23 실험 전용" : series} 제품군 BOM</div>
                                  {series === "123" && <p className="text-sm text-slate-600">소수로 입력하세요. 합계 1이 100%입니다. 전부 0이면 미등록으로 두며, 변경한 비율은 새 시험 발주부터 적용됩니다.</p>}`);
  change("{color} 배합비율</div>", `{getProductLabel(color)} 배합비율</div>
                                          {series === "123" && <div className="text-xs font-bold mb-3">
                                            합계 {Number((Object.values(trialRatios(settings.RATIO_BY_COLOR[color])).reduce((a,b) => a+b,0)*100).toFixed(5))}% · {trialRatiosValid(settings.RATIO_BY_COLOR[color]) ? "발주 가능" : "미등록 또는 배합비 확인 필요"}
                                          </div>}`);
  change(`{settings.MATERIAL_TYPES.map(mat => (
                                                  <div`, `{(series === "123" ? TRIAL_MATERIALS : settings.MATERIAL_TYPES.filter(mat => !TRIAL_POWDERS.includes(mat))).map(mat => (
                                                  <div`);
  change("step=\"0.0001\" value={settings.RATIO_BY_COLOR", "aria-label={color + \" \" + mat} min={series === \"123\" ? 0 : undefined} max={series === \"123\" ? 1 : undefined} step=\"0.0001\" value={settings.RATIO_BY_COLOR");
  change("await setDoc(getDocRef(\"equipment\", \"settings\"), settings);", `for (const color of TRIAL_COLORS) {
            const ratios = settings.RATIO_BY_COLOR[color];
            if (Object.values(ratios || {}).some(n => Number(n) !== 0) && !trialRatiosValid(ratios)) {
              return ctx.showToast(getProductLabel(color) + " 배합비는 4YF를 포함하여 합계 1로 입력하거나 모두 0으로 두세요.", "error");
            }
          }
          await setDoc(getDocRef("equipment", "settings"), settings);`);
  change("const [inboundItems, setInboundItems] = useState(", `const [trialReceiptDate, setTrialReceiptDate] = useState("");
  const [inboundItems, setInboundItems] = useState(`);
  change(`const timeStr = getKST().slice(0, 16);

    try {
      for (let item of validItems) {`, `const timeStr = getKST().slice(0, 16);
    if (trialReceiptDate && validItems.some(item => TRIAL_POWDERS.includes(item.type)) &&
        (!/^\\d{4}-\\d{2}-\\d{2}$/.test(trialReceiptDate) || trialReceiptDate > dStr)) {
      return ctx.showToast("시험 분말의 실제 입고일을 확인하세요.", "error");
    }

    try {
      for (let item of validItems) {
        const isTrialReceipt = TRIAL_POWDERS.includes(item.type);
        const receiptDate = (isTrialReceipt && trialReceiptDate) || dStr;`);
  change(`date: dStr,
          status: "입고완료"`, `date: receiptDate,
          status: "입고완료"`);
  change("note: \"일괄입고\",", `note: isTrialReceipt ? "1:23 시험 분말 · 입고일 " + receiptDate : "일괄입고",
          ...(isTrialReceipt ? {receiptDate} : {}),`);
  change("if (!isModalOpen) setInboundItems(makeEmptyInboundItems(masterSettings.MATERIAL_TYPES));", "if (!isModalOpen) { setTrialReceiptDate(\"\"); setInboundItems(makeEmptyInboundItems(masterSettings.MATERIAL_TYPES)); }");
  change(`<div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {inboundItems.map`, `<label className="flex flex-wrap items-center gap-3 mb-4 text-sm font-bold text-indigo-900">
            1:23 시험 분말 입고일 (4YF · 4YF-Y)
            <input type="date" className="rounded-lg border p-2" value={trialReceiptDate || getKST().slice(0,10)}
              max={getKST().slice(0,10)} onChange={e => setTrialReceiptDate(e.target.value)} />
            <span className="font-normal text-xs text-slate-500">다른 분말은 오늘 날짜로 등록됩니다.</span>
          </label>
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {inboundItems.map`);
  change("const isWarning = totalW <= safetyThreshold;", `const isWarning = TRIAL_POWDERS.includes(type)
            ? Number(masterSettings?.SAFETY_THRESHOLD?.[type]) > 0 && totalW <= safetyThreshold
            : totalW <= safetyThreshold;`);
  change(`const neededBOM = calcPartialBOM(lot.type, lot.singleWeight, lot.qty, lot);
    const totalW`, `if (String(lot.type).startsWith("123 ") && !validTrialLot(lot)) return ctx.showToast("시험 배합비와 단중을 확인하세요.", "error");
    const neededBOM = calcPartialBOM(lot.type, lot.singleWeight, lot.qty, lot);
    const totalW`);
  change("if (live.currentStep !== \"step1\" || [\"qty\", \"type\", \"height\", \"singleWeight\", \"mixLot\",", `if (String(live.type).startsWith("123 ") && (!validTrialLot(live) || !sameTrialRatios(live.trialRatios, lot.trialRatios))) {
          throw Error("시험 배합비가 변경되었습니다. 새로고침 후 확인하세요.");
        }
        if (live.currentStep !== "step1" || ["qty", "type", "height", "singleWeight", "mixLot",`);
  change("const liveMixWip = wipSnap.data();", `const liveMixWip = wipSnap.data();
    if (String(liveMixWip.type).startsWith("123 ") && (!validTrialLot(liveMixWip) ||
        !sameTrialRatios(liveMixWip.trialRatios, ratios))) throw Error("시험 배합비가 유효하지 않거나 변경되었습니다.");`);
  change(`const invItem = snap.data();

      if (
        Number(invItem.weight) <`, `const invItem = snap.data();
      if (invItem.type !== mat || !Number.isFinite(Number(invItem.weight))) throw Error("선택한 분말과 LOT의 원재료 종류 또는 중량을 확인하세요.");
      if (String(liveMixWip.type).startsWith("123 ") && !(consumedBOM[mat] > 0)) throw Error("선택한 시험 수량에서 분말 차감량이 0g입니다. 배합비와 투입 수량을 확인하세요.");

      if (
        Number(invItem.weight) <`);
  change("qtyA > 0 ? doc(getColRef(\"wipList\")) : null;", "qtyA > 0 ? (String(id).startsWith(\"T123_\") ? newTrialWipRef() : doc(getColRef(\"wipList\"))) : null;");
  change("qtyB > 0 ? doc(getColRef(\"wipList\")) : null;", "qtyB > 0 ? (String(id).startsWith(\"T123_\") ? newTrialWipRef() : doc(getColRef(\"wipList\"))) : null;");
  change("index === 0 ? snap.ref : doc(getColRef(\"wipList\"));", "index === 0 ? snap.ref : String(wId).startsWith(\"T123_\") ? newTrialWipRef() : doc(getColRef(\"wipList\"));");
  change("const newId = unmeasured ? m.wipId :", "const newId = unmeasured ? m.wipId : String(m.wipId).startsWith(\"T123_\") ? newTrialWipRef().id :");
  change(`const newId =
              Date.now().toString() + Math.random().toString(36)`, `const newId = String(lot.wipId).startsWith("T123_") ? newTrialWipRef().id :
              Date.now().toString() + Math.random().toString(36)`);
  change("const assignment = await prepareDryHandoffLot(", `const trial = String(targetId).startsWith("T123_") || String(live.type).startsWith("123 ");
        if (trial && !validTrialLot(live)) throw Error("시험 로트와 배합비를 확인하세요.");
        const assignment = trial ? null : await prepareDryHandoffLot(`);
  change("const update = { qty: remainQty, currentStep: \"step8\", ...assignment?.wipUpdate,", `const update = { qty: remainQty, currentStep: trial ? (remainQty ? "trialDone" : "scrapped") : "step8", ...assignment?.wipUpdate,
          ...(trial ? { trialCompletedAt: now } : {}),`);
  change("${recordDetails}${issueDetails}` };", "${recordDetails}${issueDetails}${trial ? (remainQty ? \" [시험 완료 · 출하 제외]\" : \" [전량 불량 종료]\") : \"\"}` };");
  change("ctx.showToast(\"건조 완료 및 포장 이관\",", "ctx.showToast(completed.trialCompletedAt ? (remainQty ? \"시험 완료 · 출하 제외\" : \"전량 불량 종료\") : \"건조 완료 및 포장 이관\",");
  change(">건조 완료</button>", ">{String(w.id).startsWith(\"T123_\") ? \"건조 및 시험 완료\" : \"건조 완료\"}</button>");
  change("if (step === \"step7\") return \"건조 대기\";", `if (step === "trialDone") return "시험 완료";
  if (step === "step7") return "건조 대기";`);
  change("result.data.currentStep === \"done\" ? \"완제품 재고\"", "result.data.currentStep === \"trialDone\" ? \"시험 완료\" : result.data.currentStep === \"done\" ? \"완제품 재고\"");
  change("if (res.collection === \"wipList\") update.currentStep = editData.currentStep || \"\";", `if (res.collection === "wipList") {
          if (String(res.data.id).startsWith("T123_") && (current.currentStep === "trialDone" || editData.currentStep !== current.currentStep)) {
            throw Error("시험 완료 이력과 시험 공정은 강제로 변경할 수 없습니다.");
          }
          update.currentStep = editData.currentStep || "";
        }`);
  change("(result.collection === \"wipList\" && isFullyDefectiveClosed(result.data)) ? null", "(result.collection === \"wipList\" && (isFullyDefectiveClosed(result.data) || result.data.currentStep === \"trialDone\")) ? null");
  change(`(w) => w.currentStep === "step8"
  );`, `(w) => w.currentStep === "step8" && !String(w.id).startsWith("T123_") && !String(w.type).startsWith("123 ")
  );`);
  change("${getProductLabel(item.type)} ${item.height || \"\"}T ${item.destination", "${getProductLabel(item.type)} ${item.type || \"\"} ${item.height || \"\"}T ${item.destination", 2);
  change("else if (legacyClosed || (orderQty > 0 && shippedQty >= orderQty)) status = \"출고완료\";", `else if (String(orderId).startsWith("T123_") && orderQty > 0 && finishedStockQty >= orderQty) status = "시험 완료";
  else if (legacyClosed || (orderQty > 0 && shippedQty >= orderQty)) status = "출고완료";`);
  change("else if (orderQty > 0 && finishedStockQty + shippedQty >= orderQty) targetStatus = \"생산완료\";", "else if (orderQty > 0 && finishedStockQty + shippedQty >= orderQty) targetStatus = orderId.startsWith(\"T123_\") ? \"시험 완료\" : \"생산완료\";");
  change("const handleDelete = (res) => {", `const handleDelete = (res) => {
    if (res.data.currentStep === "trialDone") return ctx.showToast("시험 완료 이력은 삭제할 수 없습니다.", "error");`);
  change("if (isFullyDefectiveClosed(snapshot.data())) throw new Error(\"전량 불량 종료 이력은 영구 삭제할 수 없습니다.\");", `if (snapshot.data().currentStep === "trialDone") throw Error("시험 완료 이력은 삭제할 수 없습니다.");
              if (isFullyDefectiveClosed(snapshot.data())) throw new Error("전량 불량 종료 이력은 영구 삭제할 수 없습니다.");`);
  change("{result.collection === \"wipList\" && isFullyDefectiveClosed(result.data) ? (", "{result.data.currentStep === \"trialDone\" ? <span className=\"text-sm font-bold text-indigo-700\">시험 완료 · 이력 보존</span> : result.collection === \"wipList\" && isFullyDefectiveClosed(result.data) ? (");
  change("if (!Number.isInteger(aQty) || aQty < 1", `if (String(id).startsWith("T123_") && aQty > Number(wItem.qty)) return ctx.showToast("시험 성형 수량은 투입 수량 이내로 입력하세요.", "error");
    if (!Number.isInteger(aQty) || aQty < 1`);
  change(`const f = furnaces[fid] || {};
    const db = getFirestore();
    if (String(fid) === "lab")`, `const f = furnaces[fid] || {};
    const db = getFirestore();
    if (!f.isHeating && Object.values(f.slotData || {}).some(s => String(s?.wipId).startsWith("T123_"))
        && !(Number.isFinite(Number(f.temp)) && Number(f.temp) > 0)) {
      setAlertModal({ isOpen: true, message: "1:23 시험 가동 온도를 입력하세요.", type: "warning" });
      return;
    }
    if (String(fid) === "lab")`);
  change(">{c}</button>", ">{getProductLabel(c)}</button>");
  change(`<div className="space-y-5 max-h-[700px] overflow-y-auto pr-2">
                          {["345", "234", "123"].map(series => (`, `<div className="space-y-5 max-h-[700px] overflow-y-auto pr-2">
                          {["123", "345", "234"].map(series => (`);
  change("const isTrialId = id => String(id).startsWith(\"T123_\");", `const isTrialId = id => String(id).startsWith("T123_");
// Gram precision matches the inventory ledger. Each individual bin balances to its displayed weight.
const trialAmounts = (kg, ratios) => {
  const grams = Math.round(Number(Number(kg).toFixed(3)) * 1000);
  if (!Number.isSafeInteger(grams) || grams <= 0 || !trialRatiosValid(ratios)) return {};
  const active = TRIAL_MATERIALS.filter(mat => ratios[mat] > 0);
  const split = size => {
    const g = active.map(mat => size * ratios[mat]);
    const amounts = g.map(Math.floor);
    const byRemainder = amounts.map((_, i) => i).sort((a,b) => (g[b]-amounts[b]) - (g[a]-amounts[a]));
    const left = size - amounts.reduce((a,b) => a+b, 0);
    for (const idx of byRemainder.slice(0, left)) amounts[idx]++;
    return amounts;
  };
  const full = split(15000), tail = split(grams % 15000);
  return Object.fromEntries(active.map((mat, i) => [mat, (full[i] * Math.floor(grams/15000) + tail[i]) / 1000]));
};`);
  change("const ratios = getProductRatios(masterSettings, color, options);", `const ratios = getProductRatios(masterSettings, color, options);
    if (isTrialProduct(color)) return trialAmounts(totalKg, ratios);`, 2);
  change("const ratios = getProductRatios(settings, color, options);", `const ratios = getProductRatios(settings, color, options);
  if (isTrialProduct(color)) return trialAmounts(totalKg, ratios);`);
  change(`const newItem = {
      id: (trial ?`, `if (trial && (!Object.keys(reqBOM).length || Object.values(reqBOM).some(kg => kg <= 0))) return ctx.showToast("시험 분말의 투입량이 0g으로 반올림됩니다. 배합비와 수량을 확인하세요.", "error");
    const newItem = {
      id: (trial ?`);
  change("if (inputQty > remaining) {", `if (trial && Object.values(trialAmounts(getPowderWeightKg(order, inputQty), order.trialRatios)).some(kg => kg <= 0)) {
      return ctx.showToast("시험 분말이 0g으로 반올림됩니다. 1회 투입 수량을 확인하세요.", "error");
    }
    if (inputQty > remaining) {`);
  change(`const consumedBOM = {};
    for (const mat of activeMaterials) {`, `const consumedBOM = String(activeJob.type).startsWith("123 ") ? trialAmounts(finalMixedWeight, ratios) : {};
    if (!String(activeJob.type).startsWith("123 ")) for (const mat of activeMaterials) {`);
  change("{(15 * ratio).toFixed(3)}", "{(isTrialProduct(activeJob.type) ? trialAmounts(15, ratios)[mat] : 15 * ratio).toFixed(3)}");
  change("{(remainder * ratio).toFixed(3)}", "{(isTrialProduct(activeJob.type) ? trialAmounts(remainder, ratios)[mat] : remainder * ratio).toFixed(3)}");

  if (missing.length) throw Error("Unexpected 1:23 anchors: " + JSON.stringify(missing));
  return text;
}
module.exports = { applyTrial };
if (require.main === module) {
  const file = path.join(__dirname, "../src/App.js");
  const source = fs.readFileSync(file, "utf8");
  const result = applyTrial(source);
  if (source !== result) fs.writeFileSync(file, result);
}
