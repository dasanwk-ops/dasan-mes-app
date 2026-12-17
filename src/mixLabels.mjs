// Shared by the MES, the offline samples and the label PC. One row = one label.
export const MIX_STOCK = {
  bin: { title: "혼합통", size: "100 × 40 mm", file: "mix_bin.csv" },
  tray: { title: "생산 트레이", size: "70 × 9 mm", file: "mix_tray.csv" }
};
export const MIX_KINDS = Object.keys(MIX_STOCK);
const BIN_G = 15000;
const TRAY_QTY = 20;
const kg = g => (g / 1000).toFixed(3);
const clean = v => String(v ?? "").trim();

export function sourceFields(w) {
  return {
    lot: clean(w.mixLot), type: clean(w.type).toUpperCase().replace(/\s+/g, " "),
    height: clean(w.height), qty: Number(w.qty), unit: Number(w.singleWeight),
    experimental: w.isExperimental === true, specimen: w.includeShrinkageSpecimen === true
  };
}

export function makeMixPlan(w, bomKg, sample = false) {
  const source = sourceFields(w);
  const { lot, type, height, qty, unit, experimental } = source;
  if (!["step1", "step2"].includes(w.currentStep) ||
      !(sample ? /^MIX-TEST-\d{3}$/ : /^MIX-\d{6}-\d{3}$/).test(lot)) {
    throw Error("원재료 창고 또는 혼합 대기 중인 MIX 로트를 확인해 주세요.");
  }
  // Legacy shade-only work orders belong to 3:45.
  const product = /^(?:(123|234|345) )?([A-Z][A-Z0-9.-]{0,11})$/.exec(type);
  if (product?.[1] === "123" && (!experimental || !["BL3", "B1"].includes(product[2]))) {
    throw Error("1:23 라벨은 BL3 또는 B1 실험용 로트에만 사용할 수 있습니다.");
  }
  if (!product || !/^\d{1,3}(\.\d+)?$/.test(height) || Number(height) <= 0) {
    throw Error("제품, 색상 및 두께를 확인해 주세요.");
  }
  if (!Number.isSafeInteger(qty) || qty < 1 || !Number.isFinite(unit) || unit <= 0) {
    throw Error("투입 수량과 개당 중량을 확인해 주세요.");
  }
  const weight = Number(w.currentStep === "step2" ? w.weight : bomKg);
  const grams = Math.round(Number(weight.toFixed(3)) * 1000);
  if (!Number.isSafeInteger(grams) || grams <= 0) throw Error("배합 지시 총중량을 확인해 주세요.");
  const full = Math.floor(grams / BIN_G);
  const remainder = grams % BIN_G;
  const counts = { bin: full + Number(remainder > 0), tray: Math.ceil(qty / TRAY_QTY) };
  if (Math.max(counts.bin, counts.tray) > 10000) throw Error("라벨 매수가 너무 많습니다. 작업지시를 확인해 주세요.");
  return {
    source, series: product[1] || "345", shade: product[2],
    product: product[1] === "123" ? "1:23" : product[1] === "234" ? "2:34" : "3:45",
    thickness: height + "T", flag: sample ? "시험 " : experimental ? "실험 " : "",
    full, remainder, grams, weight: kg(grams),
    batches: full + (remainder ? "+1" : "") + "통", counts
  };
}

export function labelRow(plan, kind, n) {
  const { source, product, shade, thickness, flag, counts, weight, batches, full, remainder } = plan;
  if (!MIX_KINDS.includes(kind) || !Number.isInteger(n) || n < 1 || n > counts[kind]) {
    throw Error("라벨 종류와 순번을 확인해 주세요.");
  }
  const base = { LOT: source.lot, PRODUCT: product, SHADE: shade, HEIGHT: thickness,
    POSITION: n + "/" + counts[kind] };
  const spec = product + "   " + shade + "   " + thickness;
  if (kind === "bin") {
    const part = n > full;
    const fill = kg(part ? remainder : BIN_G);
    return { ...base, TOTAL_KG: weight, BATCHES: batches, BIN_KG: fill,
      LINE1: flag + source.lot, LINE2: spec,
      LINE3: "총 " + weight + " kg    " + batches,
      LINE4: "혼합통 " + base.POSITION + (part ? "    미달 " : "    정량 ") + fill + " kg" };
  }
  const units = Math.min(TRAY_QTY, source.qty - TRAY_QTY * (n - 1));
  return { ...base, TOTAL_QTY: source.qty, TRAY_QTY: units,
    LINE1: flag + source.lot + "    " + spec,
    LINE2: "총 " + source.qty + "개    트레이 " + base.POSITION + "    " + units + "개" };
}

export function labelCsv(plan, kind) {
  const rows = [Object.keys(labelRow(plan, kind, 1)).join(",")];
  for (let n = 1; n <= plan.counts[kind]; n++) {
    rows.push(Object.values(labelRow(plan, kind, n))
      .map(v => '"' + String(v).replace(/"/g, '""') + '"').join(","));
  }
  return "\uFEFF" + rows.join("\r\n");
}

export function sameSource(plan, live) {
  const fields = sourceFields(live);
  return Object.keys(fields).every(k => fields[k] === plan.source[k]);
}

// No WIP updates. Re-read both the WIP and the displayed queue slot before writing.
export async function checkMixLot(tx, { wipRef, lot, plan, weightOf }) {
  const wip = (await tx.get(wipRef)).data();
  if (!wip || wip.currentStep !== lot.currentStep || !sameSource(plan, wip)) {
    throw Error("작업지시가 변경되었습니다. 최신 로트와 수량을 확인해 주세요.");
  }
  const fresh = makeMixPlan(wip, wip.currentStep === "step1" ? await weightOf(tx, wip) : wip.weight);
  if (fresh.grams !== plan.grams) throw Error("배합 중량이 변경되었습니다. 다시 확인해 주세요.");
  return fresh;
}

export async function requestMixLabel(tx, options) {
  const { wipRef, slotRef, kind, previous, requestId, now } = options;
  if (!MIX_KINDS.includes(kind) || slotRef.id !== kind) throw Error("잘못된 요청입니다.");
  const fresh = await checkMixLot(tx, options);
  const slot = (await tx.get(slotRef)).data();
  if (slot?.requestId !== previous?.requestId || slot?.status !== previous?.status ||
      ["pending", "processing"].includes(slot?.status)) {
    throw Error("이 라벨에 다른 요청이 있습니다. 현재 상태를 확인해 주세요.");
  }
  tx.set(slotRef, { version: 1, requestId, kind, wipId: wipRef.id, source: fresh.source,
    weight: fresh.weight, count: fresh.counts[kind], status: "pending", requestedAt: now });
}

// A request may span step1 -> step2 only when all printed values still agree.
export function verifyRequest(job, kind, wip) {
  if (!job || job.version !== 1 || job.kind !== kind || !MIX_KINDS.includes(kind) ||
      typeof job.requestId !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(job.requestId) || typeof job.wipId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(job.wipId)) {
    throw Error("MIX 라벨 요청 형식 오류");
  }
  if (!wip || !job.source || !sameSource(job, wip)) throw Error("작업지시가 변경되었거나 삭제되었습니다.");
  const plan = makeMixPlan(wip, job.weight);
  if (plan.weight !== job.weight || plan.counts[kind] !== job.count) throw Error("중량 또는 매수가 변경되었습니다.");
  return plan;
}
