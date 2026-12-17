// Guarded build integration, like the other MES features. No network or data migration.
// Only Step 5 and its helpers are changed. Tests exercise the resulting handler.
const fs = require("node:fs");
const path = require("node:path");

// Called on every Firestore transaction attempt, using only documents read by that attempt.
function planFurnaceSplit(fid, wId, source, loadQty, equipment, desks) {
  const here = String(fid);
  const expected = Number(source.qty);
  const name = source.mixLot || wId;
  const byFurnace = Object.entries(equipment).map(([id, f]) => {
    const slots = Object.entries(f?.slotData || {}).filter(([, s]) => String(s?.wipId) === wId);
    return { id, f, slots, qty: slots.reduce((total, [, s]) => total + Number(s.qty), 0) };
  }).filter(group => group.slots.length);
  const total = byFurnace.reduce((sum, group) => sum + group.qty, 0);
  const current = byFurnace.find(group => group.id === here);
  const other = byFurnace.find(group => group.id !== here);
  const prior = source.heatFurnaceSplit;
  if (!current || !Number.isSafeInteger(expected) || expected < 1 || total !== expected ||
      current.qty !== loadQty || byFurnace.some(group => group.slots.some(([, s]) =>
        !Number.isSafeInteger(Number(s.qty)) || Number(s.qty) < 1))) {
    throw new Error(name + " 배정 수량 불일치. 재공 " + expected + "개, 전체 배정 " + total +
      "개, " + here + "호기 " + loadQty + "개입니다. 전기로별 배정을 확인하세요.");
  }
  if (!other && !prior?.pending) return null;
  if (source.isExperimental || wId.startsWith("T123_") || !/^MIX-.+/i.test(source.mixLot || "") ||
      byFurnace.some(({id, slots}) => !["1","2"].includes(id) ||
        slots.some(([key, s]) => !/^[LR][1-6]$/.test(key) || s.mixLot !== source.mixLot ||
          s.type !== source.type || String(s.height) !== String(source.height)))) {
    throw new Error(name + " 호기별 분할 불가. 1·2호기의 원본 LOT, 제품, 두께와 위치를 확인하세요.");
  }
  if (Object.values(desks).some(d => [d, ...(d?.queue || [])].some(batch =>
      Object.values(batch?.slotData || {}).some(s => String(s?.wipId) === wId)))) {
    throw new Error(name + " 로트가 이미 수축률 측정대 또는 대기열에 있습니다.");
  }
  const slotKey = group => JSON.stringify(group.slots.map(([key, s]) =>
    [key, Number(s.qty), s.separateHeatLot === true]).sort(([a],[b]) => a.localeCompare(b)));
  if (prior?.pending) {
    // First completion reserved this exact WIP for the other heating cycle.
    if (other || prior.sourceWipId !== wId || prior.sourceMixLot !== name || prior.furnaceId !== here ||
        prior.quantities?.[here] !== expected || prior.sourceQty !== prior.quantities["1"] + prior.quantities["2"] ||
        prior.startedAt !== (current.f.startedAt || "") || prior.slotKey !== slotKey(current)) {
      throw new Error(name + " 잔여 로트의 호기, 회차 또는 위치별 수량이 변경되었습니다. 배정을 확인하세요.");
    }
    return { lineage: { sourceMixLot: name, sourceWipId: wId, sourceQty: prior.sourceQty,
      quantities: prior.quantities, furnaceId: here } };
  }
  if (!other.f.isHeating || prior || /-H[12](?:-[LR][16])?$/i.test(name)) {
    throw new Error(name + " 호기별 분할을 위해 양쪽 가동 상태와 기존 분할 이력을 확인하세요.");
  }
  const quantities = { [here]: loadQty, [other.id]: other.qty };
  const lineage = { sourceMixLot: name, sourceWipId: wId, sourceQty: expected, quantities, furnaceId: here };
  return { lineage, remaining: {
    qty: other.qty,
    heatFurnaceSplit: { ...lineage, furnaceId: other.id, pending: true,
      startedAt: other.f.startedAt || "", slotKey: slotKey(other) },
  } };
}

// A stale tablet saving a memo, slot or start time must never restore the other furnace.
async function saveStandardFurnace(fid, screen, changes) {
  await runTransaction(getFirestore(), async tx => {
    const ref = getDocRef("equipment", "furnaces");
    const snap = await tx.get(ref);
    const live = snap.exists() ? snap.data() : {};
    const current = live[fid] || DEFAULT_FURNACES[fid];
    if (getFurnaceComparisonKey(fid, current) !== getFurnaceComparisonKey(fid, screen)) {
      throw new Error(getFurnaceLabel(fid) + " 배정이나 가동 상태가 변경되었습니다. 최신 화면을 확인하세요.");
    }
    tx.set(ref, { ...live, [fid]: { ...current, ...changes } });
  });
}

function applyFurnaceSplit(source) {
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  let text = source.replace(/\r\n/g, "\n");
  if (text.includes("function planFurnaceSplit(")) {
    if (!text.includes("const splitPlans = new Map();") || !text.includes("nextWip.heatFurnaceSplit = split.lineage;"))
      throw Error("Incomplete furnace split integration");
    return source;
  }
  const start = text.indexOf("function Step5HeatTreatment(");
  const end = text.indexOf("function Step5_5Shrinkage(", start);
  if (start < 0 || end <= start) throw Error("Missing heat treatment boundaries");
  let heat = text.slice(start, end);
  function change(from, to) {
    if (heat.split(from).length !== 2) throw Error("Unexpected heat treatment anchor: " + from.slice(0, 70));
    heat = heat.replace(from, () => to);
  }
  function between(first, after, replacement) {
    const a = heat.indexOf(first), b = heat.indexOf(after, a);
    if (a < 0 || b < 0 || b - a > 700) throw Error("Missing heat treatment block: " + first);
    change(heat.slice(a, b), replacement);
  }

  // No assignment is changed by viewing the page. Writes use fresh data for other machines.
  change(`    const newFurnaces = cloneDeep(furnaces);
    newFurnaces[fid].slotData = newSlotData;
    await setDoc(getDocRef("equipment", "furnaces"), newFurnaces);`,
    `    await saveStandardFurnace(fid, furnaces[fid], { slotData: newSlotData });`);
  change(`    const newFurnaces = cloneDeep(furnaces);
    if (!newFurnaces[fid]) return;
    newFurnaces[fid][field] = val;
    await setDoc(getDocRef("equipment", "furnaces"), newFurnaces);`,
    `    if (!furnaces[fid] || furnaces[fid][field] === val) return;
    try { await saveStandardFurnace(fid, furnaces[fid], { [field]: val }); }
    catch (e) { setAlertModal({ isOpen: true, message: e.message, type: "error" }); }`);
  between("     const newFurnaces = cloneDeep(furnaces);", '      ctx.showToast("열처리 가동이 시작되었습니다.", "success");',
    `      try { await saveStandardFurnace(fid, f, { isHeating: true, startedAt: getKST() }); }
      catch (e) { setAlertModal({ isOpen: true, message: e.message, type: "error" }); return; }
`);

  between("for (const wId of Object.keys(grouped)) {\n  if (Number(wipSnaps[wId].data().qty)", "const completedAt = getKST();",
    `const splitPlans = new Map();
for (const [wId, load] of Object.entries(grouped)) {
  splitPlans.set(wId, planFurnaceSplit(fid, wId, wipSnaps[wId].data(), load.qty,
    furnaceSnap.data(), shrinkSnap.exists() ? shrinkSnap.data() : {}));
}
`);
  change("  const independentSlots = load.furnaceSlots.filter", `  const split = splitPlans.get(wId);
  // Keep the original reference for the still-running furnace. Never rewrite its slots.
  if (split?.remaining) transaction.update(snap.ref, split.remaining);
  const independentSlots = load.furnaceSlots.filter`);
  between("  if (independentSlots.length && (load.furnaceSlots.some", "  for (const [index, { slots, separate }]",
    `  if (independentSlots.some(slot => slotData[slot.slotId].mixLot !== source.mixLot)) {
    throw new Error("위치별 LOT의 원본 MIX LOT 번호를 확인하세요.");
  }

`);
  change("getHeatPositionMixLot(fid, slotId, source.mixLot) : source.mixLot;",
    'getHeatPositionMixLot(fid, slotId, source.mixLot) : split ? source.mixLot + "-H" + fid : source.mixLot;');
  change("const ref = index === 0 ? snap.ref :", "const keepRef = !split?.remaining && index === 0;\n    const ref = keepRef ? snap.ref :");
  change("const id = index === 0 ? wId : ref.id;", "const id = keepRef ? wId : ref.id;");
  change("const lineageText = separate ?", "const lineageText = separate || split ?");
  change("const base = lots.length > 1 ?", "const base = split || lots.length > 1 ?");
  change("    if (separate || lots.length > 1) transaction.set(ref, nextWip);", `    if (split) {
      nextWip.mixLot = mixLot;
      nextWip.heatFurnaceSplit = split.lineage;
      // Sheets and later shrinkage splits must use the child's current MIX, never a parent alias.
      delete nextWip.originalLot;
      delete nextWip.productionLot;
      delete nextWip.lot;
    }
    if (split || separate || lots.length > 1) transaction.set(ref, nextWip);`);
  change("wipId: id, mixLot: separate ? mixLot :", "wipId: id, mixLot: separate || split ? mixLot :");

  // Display the number belonging to this furnace, including its separate edge positions.
  change("              const compact = id === \"lab\";", `              const compact = id === "lab";
              const paired = new Map();
              if (!compact) {
                const peer = furnaces[String(id) === "1" ? "2" : "1"];
                const otherIds = new Set(Object.values(peer?.slotData || {}).map(s => s.wipId));
                for (const s of Object.values(furnaces[id]?.slotData || {})) {
                  if (!otherIds.has(s.wipId) && !wipList.some(w => w.id === s.wipId && w.heatFurnaceSplit?.pending)) continue;
                  paired.set(s.mixLot, (paired.get(s.mixLot) || 0) + Number(s.qty));
                }
              }`);
  change("                  {compact && <div className=\"text-center text-xs font-bold bg-amber-50", `                  {[...paired].map(([mix, count]) => (
                    <div key={mix} className="text-center text-sm font-bold bg-indigo-50 text-indigo-800 px-2 py-2 break-all">
                      호기별 분할 · {mix} · {id}호기 {count}개
                    </div>
                  ))}
                  {compact && <div className="text-center text-xs font-bold bg-amber-50`);

  const anchor = "const DEFAULT_DRYING_ROOM =";
  if (text.split(anchor).length !== 2 || text.indexOf(anchor) > start) throw Error("Missing furnace helpers");
  const helpers = [planFurnaceSplit, saveStandardFurnace].map(fn => fn.toString().replace(/\r\n/g, "\n")).join("\n\n");
  text = text.slice(0, start).replace(anchor, () => helpers + "\n\n" + anchor) + heat + text.slice(end);
  return text.replace(/\n/g, eol);
}
module.exports = { applyFurnaceSplit };
if (require.main === module) {
  const file = path.join(__dirname, "../src/App.js");
  const source = fs.readFileSync(file, "utf8");
  const result = applyFurnaceSplit(source);
  if (result !== source) fs.writeFileSync(file, result);
}
