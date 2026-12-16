// Same guarded build pattern as the finished-goods integration. No changes to UDI.
const fs = require("node:fs");
const path = require("node:path");

function applyMixLabels(source) {
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  let text = source.replace(/\r\n/g, "\n");
  const markers = [
    'import MixLabelControls from "./MixLabelControls";', 'const warehouseBOM =',
    'const mixLabelService =', 'const isMixLabelsPreview =',
    'const app = (isShippingGroupsPreview || isMixLabelsPreview) ? null',
    '<MixLabelControls lot={lot}', '<MixLabelControls key={activeJob.id}'
  ];
  if (markers.every(m => text.split(m).length === 2)) return source;
  if (markers.some(m => text.includes(m))) throw Error("Incomplete MIX label integration");
  function once(before, after) {
    if (text.split(before).length !== 2) throw Error("Missing or ambiguous MIX anchor: " + before.slice(0,50));
    text = text.replace(before, () => after);
  }
  once(`import { initializeApp }`,
    `import MixLabelControls from "./MixLabelControls";
import { checkMixLot, requestMixLabel } from "./mixLabels.mjs";
import { initializeApp }`);
  once(`const firebaseConfig = {`,
    `const isMixLabelsPreview =
  new URLSearchParams(window.location.search).get("preview") === "mix-labels";
const firebaseConfig = {`);
  once(`const app = isShippingGroupsPreview ? null`,
    `const app = (isShippingGroupsPreview || isMixLabelsPreview) ? null`);
  once(`// Step 1: Material Warehouse (배합 공정으로 이관만 담당)`,
    `// Step 1: Material Warehouse · MIX 라벨 및 배합실 이관`);
  once(`function Step1MaterialWarehouse(`,
    `const warehouseBOM = (settings, color, singleWeight, qty, options) => {
  const totalKg = getPowderWeightKg({ ...options, singleWeight }, qty);
  const ratios = getProductRatios(settings, color);
  const reqBOM = {};
  for (const [mat, ratio] of Object.entries(ratios)) { if (ratio > 0) reqBOM[mat] = totalKg * ratio; }
  return reqBOM;
};

const mixSlot = kind => getDocRef("mixLabelQueue", kind);
const mixLabelService = {
  watch(kind, onValue, onError) {
    return onSnapshot(mixSlot(kind), snap => onValue(snap.data() || null), onError);
  },
  async submit(lot, plan, kind, previous, downloadOnly) {
    const options = {
      wipRef: getDocRef("wipList", lot.id), slotRef: mixSlot(kind), lot, plan, kind, previous,
      requestId: doc(getColRef("mixLabelQueue")).id, now: serverTimestamp(),
      weightOf: async (tx, w) => {
        const saved = (await tx.get(getDocRef("equipment", "settings"))).data();
        const settings = saved ? mergeMasterSettings(saved) : DEFAULT_MASTER_SETTINGS;
        const bom = warehouseBOM(settings, w.type, w.singleWeight, w.qty, w);
        return Object.values(bom).reduce((sum, kg) => sum + kg, 0);
      }
    };
    return runTransaction(db, tx => downloadOnly ? checkMixLot(tx, options) : requestMixLabel(tx, options));
  },
  cancel(kind, previous) {
    const ref = mixSlot(kind);
    return runTransaction(db, async tx => {
      const slot = (await tx.get(ref)).data();
      if (!slot || slot.requestId !== previous.requestId || slot.status !== "pending") {
        throw Error("이미 처리 중이거나 다른 요청으로 바뀌었습니다.");
      }
      tx.update(ref, { status: "cancelled", cancelledAt: serverTimestamp() });
    });
  }
};

function Step1MaterialWarehouse(`);
  once(`  const calcPartialBOM = (color, singleWeight, qty, options) => {
    const totalKg = getPowderWeightKg({ ...options, singleWeight }, qty);
    const ratios = getProductRatios(masterSettings, color);
    const reqBOM = {};
    for (const [mat, ratio] of Object.entries(ratios)) { if (ratio > 0) reqBOM[mat] = totalKg * ratio; }
    return reqBOM;
  };

`,
    `  const calcPartialBOM = (...args) => warehouseBOM(masterSettings, ...args);

`);
  once(`                      <button onClick={() => handleOutboundLot(lot)}`,
    `                      <MixLabelControls lot={lot} bomKg={totalBOMWeight} service={mixLabelService} />
                      <button onClick={() => handleOutboundLot(lot)}`);
  once(`            <span className="bg-indigo-800 text-sm px-4 py-1.5 rounded-full font-mono font-bold shadow-inner">{activeJob.mixLot}</span>`,
    `            <div className="flex flex-wrap items-center justify-end gap-2">
              <span className="bg-indigo-800 text-sm px-4 py-1.5 rounded-full font-mono font-bold shadow-inner">{activeJob.mixLot}</span>
              <MixLabelControls key={activeJob.id} lot={activeJob} service={mixLabelService} />
            </div>`);
  return text.replace(/\n/g, newline);
}

module.exports = { applyMixLabels };
if (require.main === module) {
  const file = path.join(__dirname, "..", "src", "App.js");
  const source = fs.readFileSync(file, "utf8");
  const updated = applyMixLabels(source);
  if (source !== updated) fs.writeFileSync(file, updated);
}
