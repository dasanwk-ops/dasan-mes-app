// Guarded final build step. Only applies to the validated output of the existing
// MES build transforms. No Firebase initialization, network access or data migration.
// An unrecognized input fails the build before any source is written.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const digest = value => crypto.createHash("sha256").update(value).digest("hex");
const before = "8f001c335f6a4f4a26cd8e34a3bd4f2c7c34567a946c9e30e24e0a838f639210";
const after = "0bb018a7b0325f7499ede74e317c0e9fcd01611f6a7aaabe03f57c9af7d80f8c";

// [zero-based first line, replaced line count, replacement lines]
const updates = [
  [219, 21, [
    "const mergedLots = {};",
    "  // A MIX name can occur twice on historical records. Only combine stock and",
    "  // partial shipments belonging to the same original WIP, counting defects once.",
    "  const rows = [];",
    "  const identities = new Map();",
    "  const register = (item, shipped) => {",
    "    const productionLot = getProductionLot(item) || (shipped ? item.lot : \"\") || getPackagingLot(item);",
    "    if (!productionLot) return;",
    "    const identity = String((shipped ? item.sourceWipId : item.id) || \"\");",
    "    const fallback = JSON.stringify([productionLot, item.orderId || \"\", getPackagingLot(item) || item.lot || \"\"]);",
    "    if (identity) {",
    "      const group = identities.get(fallback) || new Set();",
    "      group.add(identity);",
    "      identities.set(fallback, group);",
    "    }",
    "    rows.push({ item, productionLot, identity, fallback });"
  ]],
  [241, 19, [
    "  (wipList || []).filter(w => w.currentStep === \"done\" ||",
    "    (w.currentStep === \"scrapped\" && !String(w.id || \"\").startsWith(\"T123_\"))).forEach(w => register(w, false));",
    "  (shippingHistory || []).forEach(h => register(h, true));",
    "  for (const { item, productionLot, identity, fallback } of rows) {",
    "    const matches = identities.get(fallback);",
    "    const source = identity || (matches?.size === 1 && [...matches][0]);",
    "    const key = source ? JSON.stringify([productionLot, source]) : fallback;",
    "    const entry = mergedLots[key] || (mergedLots[key] = {",
    "      productionLot, packLot: getPackagingLot(item), type: item.type,",
    "      height: item.height, qty: 0, details: \"\", shrinkageRate: \"-\",",
    "      orderId: item.orderId || \"\"",
    "    });",
    "    entry.qty += Number(item.qty) || 0;",
    "    if ((item.details || \"\").length > entry.details.length) entry.details = item.details;",
    "    if (entry.shrinkageRate === \"-\" && item.shrinkageStatus !== \"not_measured\") {",
    "      entry.shrinkageRate = item.shrinkageRate || entry.details.match(/\\[수축률:\\s*([0-9.]+)/)?.[1] || \"-\";",
    "    }",
    "  }",
    "  const finishedLots = Object.values(mergedLots);",
    "  // Children of one forming run inherit the same forming lines. Later stages",
    "  // belong to each child. Keep repeated events in one history distinct.",
    "  const inheritedLosses = new Set();",
    "  const reportLosses = w => {",
    "    const lines = String(w.details || \"\").split(/\\r?\\n/);",
    "    const parent = lines.join(\"\\n\").match(/\\[2차성형 수량배분\\]\\s*부모WIP:([^\\s|]+)/)?.[1];",
    "    const lineage = parent || JSON.stringify([w.orderId, w.productionLot.replace(/-(?:H[12]|[LR][16]|[AB])(?:-(?:H[12]|[LR][16]|[AB]))*$/i, \"\")]);",
    "    const occurrences = new Map();",
    "    const reasons = [];",
    "    let qty = 0;",
    "    const count = (n, reason, sharedLine) => {",
    "      if (!Number.isSafeInteger(n) || n < 1) return;",
    "      if (sharedLine) {",
    "        const index = (occurrences.get(sharedLine) || 0) + 1;",
    "        occurrences.set(sharedLine, index);",
    "        const key = JSON.stringify([lineage, sharedLine, index]);",
    "        if (inheritedLosses.has(key)) return;",
    "        inheritedLosses.add(key);",
    "      }",
    "      qty += n;",
    "      reasons.push(String(reason || \"사유미상\").trim());"
  ]],
  [261, 16, [
    "    for (const line of lines) {",
    "      if (line.includes(\"[2차성형 수량배분]\")) {",
    "        // If a press yielded no pieces, it has no child on which to log its loss.",
    "        for (const part of line.matchAll(/([AB])호기 정상:0개\\s*\\/\\s*불량:(\\d+)개\\s*\\((.*?)\\)(?=\\s*\\||$)/g)) {",
    "          count(Number(part[2]), part[3], line + part[1]);",
    "        }",
    "        continue;",
    "      }",
    "      const shared = /\\[(?:1차성형|2차성형[^\\]]*)\\]/.test(line);",
    "      const record = line.split(/\\s*\\[메모:/)[0];",
    "      for (const loss of record.matchAll(/\\[불량\\s*(\\d+)개:\\s*([^\\]]*)\\]/g)) {",
    "        count(Number(loss[1]), loss[2], shared ? line : \"\");",
    "      }"
  ]],
  [278, 1, [
    "    return { defectQty: qty, defectReason: reasons.join(\" / \") || \"-\" };",
    "  };"
  ]],
  [280, 1, []],
  [282, 3, []],
  [289, 7, [
    "      const { defectQty, defectReason } = reportLosses(w);"
  ]],
  [297, 4, []],
  [517, 1, [
    "        \"구글 시트 동기화 요청 전송 · 반영 여부는 시트에서 확인하세요.\","
  ]],
  [602, 8, [
    "    processOutbox.enqueue(payload);"
  ]],
  [617, 0, [
    "",
    "// Opaque Apps Script requests have no row-level acknowledgement. Retain",
    " // uncertain events in this tab and never repeat a production transition.",
    " const processOutbox = (() => {",
    "   const storageKey = \"mes.pending.process.v1\";",
    "   const waiting = new Map();",
    "   let notify = () => {};",
    "   try {",
    "     const entries = JSON.parse(window.sessionStorage.getItem(storageKey) || \"[]\");",
    "     for (const event of entries) {",
    "       if (event?.type === \"PROCESS_LOG\" && event.eventId && event.data?.lot) {",
    "         waiting.set(event.eventId, { event, status: \"확인 필요\" });",
    "       }",
    "     }",
    "   } catch (_) { /* In-memory queue also works when session storage is disabled. */ }",
    "   const update = () => {",
    "     const items = [...waiting.values()];",
    "     try {",
    "       if (items.length) window.sessionStorage.setItem(storageKey, JSON.stringify(items.map(i => i.event)));",
    "       else window.sessionStorage.removeItem(storageKey);",
    "     } catch (_) { /* Preserve in-memory state. */ }",
    "     notify(items.map(i => ({ ...i })));",
    "   };",
    "   const send = async event => {",
    "     const id = event.eventId;",
    "     if (waiting.get(id)?.status === \"전송 중\") return;",
    "     const item = { event, status: \"전송 중\" };",
    "     waiting.set(id, item);",
    "     update();",
    "     const controller = typeof AbortController === \"function\" ? new AbortController() : null;",
    "     const timer = controller && typeof setTimeout === \"function\" ?",
    "       setTimeout(() => controller.abort(), 20000) : null;",
    "     try {",
    "       const response = await fetch(APPS_SCRIPT_URL, {",
    "         method: \"POST\", mode: \"no-cors\", headers: { \"Content-Type\": \"text/plain\" },",
    "         body: JSON.stringify(event), ...(controller ? { signal: controller.signal } : {})",
    "       });",
    "       if (response?.ok === false && response.type !== \"opaque\") throw Error(\"전송 실패\");",
    "       waiting.delete(id);",
    "     } catch (_) {",
    "       item.status = \"확인 필요\";",
    "       console.error(\"공정 저장 완료 · 시트 전송 확인 필요\", id);",
    "     } finally {",
    "       if (timer !== null) clearTimeout(timer);",
    "       update();",
    "     }",
    "   };",
    "   return {",
    "     subscribe(fn) { notify = fn; update(); return () => { notify = () => {}; }; },",
    "     enqueue(payload) {",
    "       const id = typeof crypto !== \"undefined\" && crypto.randomUUID ? crypto.randomUUID()",
    "         : String(Date.now()) + \"-\" + Math.random().toString(36).slice(2);",
    "       void send({ ...payload, eventId: id });",
    "     },",
    "     retry(id) { const item = waiting.get(id); if (item?.status === \"확인 필요\") void send(item.event); },",
    "     resolve(id) { if (waiting.get(id)?.status === \"확인 필요\") { waiting.delete(id); update(); } }",
    "   };",
    " })();",
    ""
  ]],
  [696, 2, [
    "  // Legacy closure preserves the production balance, but does not prove a shipment.",
    "  else if (orderQty > 0 && shippedQty >= orderQty) status = \"출고완료\";",
    "  else if (legacyClosed && !finishedStockQty) status = order.status;",
    "  else if (legacyClosed || (orderQty > 0 && finishedStockQty + shippedQty >= orderQty)) status = \"생산완료\";"
  ]],
  [965, 1, [
    "// Re-read the two furnaces, the lab and the measurement queues on each attempt.",
    "// Only assignment may leave unallocated stock. Start and release require the full balance.",
    "function planFurnaceSplit(fid, wId, source, loadQty, equipment, desks, phase = \"finish\") {"
  ]],
  [977, 1, [
    "  const partial = phase === \"allocate\" && here !== \"lab\";",
    "  if (source.currentStep !== \"step5\" || (source.id != null && String(source.id) !== wId)) {",
    "    throw new Error(name + \" 열처리 대상이 변경되었습니다. 최신 로트를 확인하세요.\");",
    "  }",
    "  if (!current || !Number.isSafeInteger(expected) || expected < 1 || (partial ? total > expected : total !== expected) ||"
  ]],
  [981, 1, [
    "      \"개, \" + getFurnaceLabel(fid) + \" \" + loadQty + \"개입니다. 전기로별 배정을 확인하세요.\");",
    "  }",
    "  if (Object.values(desks).some(d => [d, ...(d?.queue || [])].some(batch =>",
    "      Object.values(batch?.slotData || {}).some(s => String(s?.wipId) === wId)))) {",
    "    throw new Error(name + \" 로트가 이미 수축률 측정대 또는 대기열에 있습니다. 측정 기록과 배정을 확인하세요.\");",
    "  }",
    "  if (byFurnace.some(({id, slots}) => slots.some(([key, s]) =>",
    "      (id === \"lab\" ? !isLabSlotId(key) : !/^[LR][1-6]$/.test(key)) ||",
    "      (source.mixLot != null && s.mixLot !== source.mixLot) ||",
    "      (source.type != null && s.type !== source.type) ||",
    "      (source.height != null && String(s.height) !== String(source.height)) ||",
    "      (s.separateHeatLot && isSeparateHeatPosition(id, key) && !getHeatPositionMixLot(id, key, source.mixLot))))) {",
    "    throw new Error(name + \" 전기로 위치, 원본 MIX LOT, 제품 또는 두께가 변경되었습니다.\");"
  ]],
  [990, 4, []],
  [998, 1, [
    "    // Older tablets wrote the equipment start without stamping the reservation.",
    "    // Accept that one transition only for a real, chronologically valid paired cycle.",
    "    const validTime = text => {",
    "      if (typeof text !== \"string\" || !/^\\d{4}-\\d{2}-\\d{2} ([01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d$/.test(text)) return false;",
    "      const [year, month, day] = text.slice(0, 10).split(\"-\").map(Number);",
    "      const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);",
    "      return month >= 1 && month <= 12 && day > 0 &&",
    "        day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];",
    "    };",
    "    const legacyStart = phase === \"finish\" && prior.awaitingStart === true && !prior.cycleId && !prior.startedAt &&",
    "      current.f.isHeating === true && !current.f.cycleId && String(current.f.operator || \"\").trim().length > 0 &&",
    "      validTime(prior.reservedAt) && validTime(current.f.startedAt) &&",
    "      current.f.startedAt >= prior.reservedAt && current.f.startedAt <= getKST();",
    "    if (other || phase === \"allocate\" || (!legacyStart && (phase === \"start\") !== (prior.awaitingStart === true)) ||",
    "        prior.sourceWipId !== wId || prior.sourceMixLot !== name || prior.furnaceId !== here ||"
  ]],
  [1000, 1, [
    "        (prior.cycleId && prior.cycleId !== current.f.cycleId) ||",
    "        (!legacyStart && prior.startedAt !== (current.f.startedAt || \"\")) || prior.slotKey !== slotKey(current)) {"
  ]],
  [1004, 1, [
    "      quantities: prior.quantities, furnaceId: here, startedAt: current.f.startedAt || \"\",",
    "      ...(legacyStart ? { legacyStart: true, reservedAt: prior.reservedAt } : {}) } };"
  ]],
  [1006, 2, [
    "  if (prior || /-H[12](?:-[LR][16])?$/i.test(name) ||",
    "      (!other.f.isHeating && (other.f.startedAt || other.f.cycleId))) {",
    "    throw new Error(name + \" 호기별 분할을 위해 배정 상태와 기존 가동 이력을 확인하세요.\");"
  ]],
  [1014, 1, [
    "      startedAt: other.f.startedAt || \"\", slotKey: slotKey(other),",
    "      ...(other.f.isHeating ? { cycleId: other.f.cycleId || \"\" } : { awaitingStart: true, reservedAt: getKST() }) },"
  ]],
  [1018, 1, [
    "async function readHeatEquipment(tx, fid, screen) {",
    "  const ref = getDocRef(\"equipment\", \"furnaces\");",
    "  const snap = await tx.get(ref);",
    "  const live = snap.exists() ? snap.data() : {};",
    "  const current = { ...DEFAULT_FURNACES[fid], ...live[fid] };",
    "  if (getFurnaceComparisonKey(fid, current) !== getFurnaceComparisonKey(fid, screen)) {",
    "    throw new Error(getFurnaceLabel(fid) + \" 배정이나 가동 상태가 변경되었습니다. 최신 화면을 확인하세요.\");",
    "  }",
    "  return { ref, live, current };",
    "}",
    "",
    "async function editHeatSlot(fid, screen, slotId, incoming, displayedWip) {",
    "  await runTransaction(getFirestore(), async tx => {",
    "    const { ref, live, current } = await readHeatEquipment(tx, fid, screen);",
    "    const slots = { ...current.slotData };",
    "    if (current.isHeating || Boolean(slots[slotId]) === Boolean(incoming)) {",
    "      throw new Error(\"가동 중이거나 배정이 변경되었습니다. 최신 화면을 확인하세요.\");",
    "    }",
    "    const id = String((incoming || slots[slotId]).wipId);",
    "    const wip = await tx.get(getDocRef(\"wipList\", id));",
    "    const source = wip.exists() ? wip.data() : null;",
    "    if (source?.heatFurnaceSplit?.pending) throw new Error(\"이미 다른 호기에서 분할 완료한 예약 배정입니다.\");",
    "    if (incoming) {",
    "      if (!source || source.currentStep !== \"step5\" || Number(source.qty) !== Number(displayedWip.qty) ||",
    "          source.mixLot !== incoming.mixLot || source.type !== incoming.type || String(source.height) !== String(incoming.height)) {",
    "        throw new Error(\"대상 로트의 공정, 수량 또는 제품이 변경되었습니다. 최신 상태를 확인하세요.\");",
    "      }",
    "      slots[slotId] = incoming;",
    "      if (String(fid) === \"lab\") validateLabSlots(slots);",
    "      const desk = await tx.get(getDocRef(\"equipment\", \"shrinkDesks\"));",
    "      const qty = Object.values(slots).filter(s => String(s.wipId) === id).reduce((sum,s) => sum + Number(s.qty), 0);",
    "      planFurnaceSplit(fid, id, source, qty, { ...live, [fid]: { ...current, slotData: slots } },",
    "        desk.exists() ? desk.data() : {}, \"allocate\");",
    "    } else {",
    "      // Once a peer has started, its complete allocation must stay conserved.",
    "      const locked = Object.entries(live).some(([peer, f]) => peer !== String(fid) && f?.isHeating &&",
    "        Object.values(f.slotData || {}).some(s => String(s.wipId) === id));",
    "      if (locked) throw new Error(\"다른 호기에서 같은 로트가 가동 중이므로 배정을 해제할 수 없습니다.\");",
    "      delete slots[slotId];",
    "    }",
    "    tx.set(ref, { ...live, [fid]: { ...current, slotData: slots } });",
    "  });",
    "}",
    "",
    "async function startHeatCycle(fid, screen) {",
    "  const cycleId = doc(getColRef(\"equipment\")).id;",
    "  await runTransaction(getFirestore(), async tx => {",
    "    const { ref, live, current } = await readHeatEquipment(tx, fid, screen);",
    "    const slots = Object.values(current.slotData || {});",
    "    if (current.isHeating || !slots.length || !current.operator?.trim()) throw new Error(\"배정과 작업자를 확인하세요.\");",
    "    if (String(fid) === \"lab\") validateLabSlots(current.slotData);",
    "    const desk = await tx.get(getDocRef(\"equipment\", \"shrinkDesks\"));",
    "    const pending = [];",
    "    for (const id of new Set(slots.map(s => String(s.wipId)))) {",
    "      const target = getDocRef(\"wipList\", id);",
    "      const wip = await tx.get(target);",
    "      if (!wip.exists()) throw new Error(\"배정한 로트가 없습니다. 배정을 확인하세요.\");",
    "      const source = wip.data();",
    "      const qty = slots.filter(s => String(s.wipId) === id).reduce((sum,s) => sum + Number(s.qty), 0);",
    "      planFurnaceSplit(fid, id, source, qty, live, desk.exists() ? desk.data() : {}, \"start\");",
    "      if (source.heatFurnaceSplit?.pending) pending.push({ target, reservation: source.heatFurnaceSplit });",
    "    }",
    "    const startedAt = getKST();",
    "    for (const { target, reservation } of pending) {",
    "      tx.update(target, { heatFurnaceSplit: { ...reservation, awaitingStart: false, startedAt, cycleId } });",
    "    }",
    "    tx.set(ref, { ...live, [fid]: { ...current, isHeating: true, startedAt, cycleId } });",
    "  });",
    "}",
    "",
    "function heatReviewKey(row) {",
    "  const split = row?.heatFurnaceSplit;",
    "  return JSON.stringify(row ? [row.currentStep, row.qty, row.mixLot, row.type, row.height, row.orderId,",
    "    row.revision, row.details, split?.sourceWipId, split?.pending, split?.slotKey, split?.startedAt,",
    "    split?.cycleId, split?.reservedAt, split?.furnaceId, split?.awaitingStart] : null);",
    "}",
    "",
    "// Reverse only an erroneous MES start, never a physical firing. Preserve the load",
    "// and the original start in an audit document within the very same transaction.",
    "async function undoHeatStart(request, isAdmin, uid) {",
    "  const { fid, screen, actor, reason, confirmed } = request;",
    "  if (isAdmin !== true || !uid || confirmed !== true || !actor.trim() || !reason.trim() ||",
    "      actor.length > 80 || reason.length > 250 || !screen?.isHeating) {",
    "    throw new Error(\"관리자 권한과 실제 가동 전 확인, 담당자 및 사유가 필요합니다.\");",
    "  }",
    "  const audit = doc(getColRef(\"heatCorrections\"));"
  ]],
  [1020, 6, [
    "    const { ref, live, current } = await readHeatEquipment(tx, fid, screen);",
    "    const ids = new Set(Object.values(current.slotData || {}).map(slot => String(slot.wipId)));",
    "    if (!current.isHeating || !ids.size) throw new Error(\"되돌릴 배정이 없습니다.\");",
    "    const reservations = [];",
    "    for (const id of ids) {",
    "      const target = getDocRef(\"wipList\", id);",
    "      const snap = await tx.get(target);",
    "      const row = snap.exists() ? snap.data() : null;",
    "      if (request.reviewed?.[id] !== heatReviewKey(row)) throw new Error(\"정정 화면을 연 후 로트가 변경되었습니다. 최신 배정과 회차를 다시 확인하세요.\");",
    "      const prior = row?.heatFurnaceSplit;",
    "      if (!prior?.pending) continue;",
    "      const qty = Object.values(current.slotData).filter(s => String(s.wipId) === id)",
    "        .reduce((sum, s) => sum + Number(s.qty), 0);",
    "      planFurnaceSplit(fid, id, row, qty, live, {});",
    "      reservations.push({ target, prior });",
    "    }",
    "    tx.set(audit, { kind: \"unstarted-heat\", furnaceId: String(fid), original: current,",
    "      actor: actor.trim(), actorUid: uid, reason: reason.trim(), confirmed, createdAt: getKST(),",
    "      reservations: reservations.map(({ prior }) => prior) });",
    "    for (const { target, prior } of reservations) {",
    "      tx.update(target, { heatFurnaceSplit: { ...prior, awaitingStart: true, reservedAt: getKST(), startedAt: \"\", cycleId: \"\" } });"
  ]],
  [1027, 1, [
    "    tx.set(ref, { ...live, [fid]: { ...current, isHeating: false, startedAt: \"\", cycleId: \"\", correctionId: audit.id } });"
  ]],
  [1033, 0, [
    "// Read live assignments, including queued measurement batches, in the same transaction as the edit.",
    "// The WIP's own stage can already be stale. A zero/invalid allocation is still a live reference.",
    "const ensureWipUnlinked = async (transaction, id, live, targetStep) => {",
    "  if (live.heatFurnaceSplit?.pending) throw new Error(\"다른 전기로에 배정된 잔여 로트입니다. 해당 회차를 먼저 확인하세요.\");",
    "  if (live.currentStep === \"step7_drying\" || targetStep === \"step7_drying\") {",
    "    throw new Error(\"건조 진행 상태는 건조실에서 처리하세요. 장비와 연결된 로트는 따로 보정할 수 없습니다.\");",
    "  }",
    "  if (targetStep !== live.currentStep && [\"step1\", \"step2\", \"delete\"].includes(targetStep) &&",
    "      (live.mixCompletion || live.mixConsumption || /\\[배합완료\\]/.test(live.details || \"\"))) {",
    "    throw new Error(\"배합 완료와 원료 사용 이력이 있습니다. 원료가 두 번 차감되지 않도록 배합 전으로 되돌리거나 삭제할 수 없습니다.\");",
    "  }",
    "  const [furnaces, desks, room] = await Promise.all([\"furnaces\", \"shrinkDesks\", \"dryingRoom\"].map(async name => {",
    "    const snap = await transaction.get(getDocRef(\"equipment\", name));",
    "    return snap.exists() ? snap.data() : {};",
    "  }));",
    "  const same = candidate => String(candidate ?? \"\") === String(id);",
    "  const linked = batch => Object.values(batch?.slotData || {}).some(slot => same(slot?.wipId));",
    "  if (Object.values(furnaces).some(linked)) {",
    "    throw new Error(\"전기로에 배정된 로트입니다. 가동 전이면 열처리 화면에서 배정을 먼저 해제하세요.\");",
    "  }",
    "  if (Object.values(desks).some(desk => linked(desk) || (desk?.queue || []).some(linked))) {",
    "    throw new Error(\"수축률 측정대 또는 대기열에 연결된 로트입니다. 측정 화면에서 해당 회차와 위치를 먼저 확인하세요.\");",
    "  }",
    "  if ((room.dryingWipIds || []).some(same) || (room.cartItems || []).some(item => same(item?.wipId ?? item?.id ?? item)) ||",
    "      Object.prototype.hasOwnProperty.call(room.completionData || {}, id)) {",
    "    throw new Error(\"건조실에 연결된 로트입니다. 건조실의 배정과 입력 상태를 먼저 확인하세요.\");",
    "  }",
    "};",
    ""
  ]],
  [1104, 1, [
    "  const [pendingLogs, setPendingLogs] = useState([]);",
    "  useEffect(() => { if (isUnlocked) return processOutbox.subscribe(setPendingLogs); }, [isUnlocked]);",
    "  const prevSyncCount = useRef(null);"
  ]],
  [1110, 1, [
    "    const currentFinished = wipList.filter((w) => w.currentStep === \"done\" || w.currentStep === \"scrapped\").length;"
  ]],
  [1112, 1, [
    "    // Opening a tablet must not rewrite the spreadsheet from a partial snapshot.",
    "    if (prevSyncCount.current && (currentFinished > prevSyncCount.current.finished || currentShipped > prevSyncCount.current.shipped)) {"
  ]],
  [1175, 1, [
    "    setupListener(\"inventoryHistory\", d => {",
    "      const eventTime = row => Number(String(row.id || \"\").match(/^\\d{13}/)?.[0]) || Date.parse(row.date || \"\") || 0;",
    "      setInventoryHistory(d.sort((a,b) => eventTime(b) - eventTime(a) || String(b.id).localeCompare(String(a.id))));",
    "    });"
  ]],
  [1452, 0, [
    "{pendingLogs.length > 0 && (",
    "          <details className=\"mx-4 my-1 bg-amber-50 text-amber-950 rounded-xl px-4 py-2 text-sm border border-amber-200\">",
    "            <summary className=\"cursor-pointer font-bold\">MES 저장 완료 · 이 탭의 시트 전송 {pendingLogs.length}건",
    "              {pendingLogs.some(x => x.status === \"확인 필요\") ? \" · 전송 내역 확인 필요\" : \" · 처리 중\"}</summary>",
    "            <p className=\"my-1\">공정 완료를 다시 누르지 마세요. 이 탭을 닫기 전에 관리자가 시트에서 실제 기록을 대조해 주세요.</p>",
    "            <div className=\"max-h-36 overflow-auto\">",
    "              {pendingLogs.map(({ event, status }) => (",
    "                <div className=\"flex flex-wrap items-center gap-2 border-t border-amber-200 py-1\" key={event.eventId}>",
    "                  <span>{event.data.timestamp} · {event.data.lot} · {PROCESS_STEPS.find(p => p.id === event.data.stepId)?.name || event.data.stepId} · {event.data.qty}EA · {status}</span>",
    "                  {status === \"확인 필요\" && <>",
    "                    <button type=\"button\" className=\"underline font-bold\" onClick={() => ctx.showConfirm(",
    "                      event.data.lot + \"의 해당 기록이 시트에 없는 것을 확인했나요? 시트 기록만 다시 전송합니다.\",",
    "                      () => processOutbox.retry(event.eventId))}>누락 확인 후 재전송</button>",
    "                    <button type=\"button\" className=\"underline\" onClick={() => ctx.showConfirm(",
    "                      event.data.lot + \"의 해당 기록을 시트에서 확인했나요? 전송 대기 목록에서만 해제합니다.\",",
    "                      () => processOutbox.resolve(event.eventId))}>기록 확인 완료</button>",
    "                  </>}",
    "                </div>",
    "              ))}",
    "            </div>",
    "          </details>",
    "        )}",
    ""
  ]],
  [1638, 44, [
    "          const rateChanged = String(editData.shrinkageRate || live.shrinkageRate || \"\") !== String(live.shrinkageRate || \"\");",
    "          if (structuralChange || rateChanged) {",
    "            await ensureWipUnlinked(transaction, wip.id, live, targetStep);",
    "            if (!correctionReason) throw new Error(\"관리자 보정 사유를 입력해주세요.\");"
  ]],
  [1699, 1, [
    "              `[${now}] [관리자 공정롤백] ${fromLabel} → ${toLabel} | 사유:${correctionReason}`"
  ]],
  [1701, 0, [
    "          }",
    "          if (rateChanged) {",
    "            notes.push(`[${now}] [관리자 수축률보정] ${live.shrinkageRate ?? \"-\"} → ${editData.shrinkageRate} | 사유:${correctionReason}`);"
  ]],
  [1866, 0, [
    "            await ensureWipUnlinked(transaction, id, live, \"delete\");"
  ]],
  [2445, 1, [
    "                          {(Number(editData.qty) !== Number(wip.qty) || editData.currentStep !== wip.currentStep ||",
    "                            String(editData.shrinkageRate || \"\") !== String(wip.shrinkageRate || \"\")) && ("
  ]],
  [2573, 0, [
    "  };",
    "",
    "  // A day-specific reservation serializes all terminals, including trial orders.",
    "  // Include old LOTs visible before this reservation system was installed.",
    "  const reserveNumber = async (tx, kind, day) => {",
    "    const prefix = kind + \"-\" + day + \"-\";",
    "    const ref = getDocRef(\"systemCounters\", \"reserved-\" + kind + \"-\" + day);",
    "    const snap = await tx.get(ref);",
    "    const known = snap.exists() ? snap.data().numbers : [];",
    "    if (!Array.isArray(known)) throw Error(\"번호 대장을 확인해주세요.\");",
    "    const used = new Set(known.map(Number));",
    "    const remember = value => {",
    "      if (!String(value || \"\").startsWith(prefix)) return;",
    "      const part = String(value).slice(prefix.length).split(\"-\")[0];",
    "      if (/^\\d{1,3}$/.test(part)) used.add(Number(part));",
    "    };",
    "    if (kind === \"ORD\") (orderList || []).forEach(o => remember(o.orderNo));",
    "    else [...(wipList || []), ...(shippingHistory || [])].forEach(w => {",
    "      [w.mixLot, w.productionLot, w.sourceLot, w.originalLot, w.lot].forEach(remember);",
    "    });",
    "    const start = Math.floor(Math.random() * 900);",
    "    for (let offset = 0; offset < 1000; offset++) {",
    "      const candidate = offset < 900 ? 100 + (start + offset) % 900 : offset - 900;",
    "      if (used.has(candidate)) continue;",
    "      used.add(candidate);",
    "      tx.set(ref, { numbers: [...used] });",
    "      return prefix + String(candidate).padStart(3, \"0\");",
    "    }",
    "    throw Error(\"해당 날짜의 \" + kind + \" 번호를 모두 사용했습니다. 관리자에게 알려주세요.\");",
    "  };",
    "  const validBlend = (color, weight, settings = masterSettings) => {",
    "    if (isTrialProduct(color)) return true; // trial orders have frozen recipes",
    "    const ratios = getProductRatios(settings, color);",
    "    return Number(weight) > 0 && Number.isFinite(Number(weight)) &&",
    "      settings.PRODUCT_COLORS.includes(normalizeProductType(color)) &&",
    "      Object.values(ratios).some(v => Number(v) > 0) &&",
    "      Object.entries(ratios).every(([mat, v]) => Number.isFinite(Number(v)) && v >= 0 &&",
    "        (Number(v) === 0 || settings.MATERIAL_TYPES.includes(mat)));"
  ]],
  [2574, 0, [
    "  const blendWarning = \"관리자 설정에서 단중과 해당 제품의 배합비를 먼저 확인해주세요.\";",
    "  const orderBusy = useRef(false);"
  ]],
  [2581, 0, [
    "    if (orderBusy.current) return;",
    "    if (!validBlend(newOrder.color, sWeight)) return ctx.showToast(blendWarning, \"error\");"
  ]],
  [2588, 1, [
    "      id: (trial ? \"T123_\" : \"O_\") + doc(getColRef(trial ? \"trialOrderList\" : \"orderList\")).id,"
  ]],
  [2597, 0, [
    "      orderBusy.current = true;"
  ]],
  [2598, 3, [
    "      await runTransaction(db, async tx => {",
    "        const current = (await tx.get(getDocRef(\"equipment\", \"settings\"))).data();",
    "        if (trial) {"
  ]],
  [2604, 3, [
    "        } else if (current && !validBlend(newItem.color, sWeight, mergeMasterSettings(current))) {",
    "          throw Error(blendWarning);",
    "        }",
    "        if ((await tx.get(ref)).exists()) throw Error(\"중복 생산 지시입니다. 새로고침 후 확인해주세요.\");",
    "        const orderNo = await reserveNumber(tx, \"ORD\", newOrder.date.replace(/-/g, \"\").slice(2));",
    "        tx.set(ref, { ...newItem, orderNo });",
    "      });"
  ]],
  [2608, 1, [
    "    } catch (err) { ctx.showToast(err.message || \"등록 실패\", \"error\"); }",
    "    finally { orderBusy.current = false; }"
  ]],
  [2616, 0, [
    "    if (!validBlend(order.color, order.singleWeight)) return ctx.showToast(blendWarning, \"error\");"
  ]],
  [2643, 6, [
    "          const newWipId = (trial ? \"T123_\" : \"W_\") + doc(getColRef(trial ? \"trialWipList\" : \"wipList\")).id;",
    "          const orderRef = getDocRef(\"orderList\", order.id);",
    "          const wipRef = getDocRef(\"wipList\", newWipId);",
    "          const day = getKSTDateOnly();",
    "          await runTransaction(db, async tx => {",
    "            const snap = await tx.get(orderRef);",
    "            const live = snap.exists() && snap.data();",
    "            if (!live || [\"취소\",\"잔량마감\"].includes(live.status) ||",
    "                [\"qty\",\"color\",\"height\",\"singleWeight\",\"orderNo\",\"isExperimental\",\"includeShrinkageSpecimen\",\"releasedQty\",\"releaseRevision\",\"status\"]",
    "                  .some(k => String(live[k] ?? \"\") !== String(order[k] ?? \"\")) ||",
    "                (trial && !sameTrialRatios(live.trialRatios, order.trialRatios))) {",
    "              throw Error(\"생산 지시가 변경되었거나 이미 투입됐습니다. 최신 잔량을 확인해주세요.\");",
    "            }",
    "            if (!trial) {",
    "              const settings = (await tx.get(getDocRef(\"equipment\", \"settings\"))).data();",
    "              if (settings && !validBlend(live.color, live.singleWeight, mergeMasterSettings(settings))) throw Error(blendWarning);",
    "            }",
    "            // An order update can arrive before the corresponding WIP snapshot.",
    "            if (live.lastReleaseId && !(wipList || []).some(w => w.id === live.lastReleaseId) &&",
    "                (await tx.get(getDocRef(\"wipList\", live.lastReleaseId))).exists()) {",
    "              throw Error(\"직전 투입 로트를 동기화 중입니다. 목록을 확인한 후 다시 시도해주세요.\");",
    "            }",
    "            if ((await tx.get(wipRef)).exists()) throw Error(\"재공 번호가 이미 사용 중입니다.\");",
    "            const mixLot = await reserveNumber(tx, \"MIX\", day);",
    "            tx.set(wipRef, {"
  ]],
  [2651, 3, [
    "            mixLot,"
  ]],
  [2675, 2, [
    "          tx.update(",
    "            orderRef,"
  ]],
  [2678, 0, [
    "              releaseRevision: Number(live.releaseRevision || 0) + 1,",
    "              lastReleaseId: newWipId,"
  ]],
  [2687, 2, [
    "            }"
  ]],
  [2690, 0, [
    "          });"
  ]],
  [2708, 1, [
    "          ctx.showToast(e.message || \"투입 처리 중 오류 발생\", \"error\");"
  ]],
  [2745, 0, [
    "            if (live.releaseRevision !== order.releaseRevision || live.releasedQty !== order.releasedQty) throw Error(\"최근 투입 내역을 확인한 후 마감해주세요.\");"
  ]],
  [2781, 1, [
    "        await runTransaction(db, async tx => {",
    "          const ref = getDocRef(\"orderList\", id);",
    "          const snap = await tx.get(ref);",
    "          if (!snap.exists() || snap.data().releaseRevision || Number(snap.data().releasedQty) > 0)",
    "            throw Error(\"이미 투입한 생산 지시는 삭제할 수 없습니다.\");",
    "          tx.delete(ref);",
    "        });"
  ]],
  [2797, 0, [
    "  const missingBlend = !validBlend(newOrder.color, newOrder.singleWeight);"
  ]],
  [2844, 0, [
    "            {missingBlend && <p role=\"alert\" className=\"text-sm font-bold text-red-700\">{blendWarning}</p>}"
  ]],
  [2857, 1, [
    "          <button type=\"submit\" disabled={trialBlocked || missingBlend} className=\"w-full bg-indigo-600 text-white py-2.5 rounded-md font-bold disabled:opacity-50\">생산 지시 등록</button>"
  ]],
  [2959, 0, [
    "  const [deliveryRef, setDeliveryRef] = useState(\"\");"
  ]],
  [2967, 1, [
    "    if (!isModalOpen) { setTrialReceiptDate(\"\"); setDeliveryRef(\"\"); setInboundItems(makeEmptyInboundItems(masterSettings.MATERIAL_TYPES)); }"
  ]],
  [2985, 1, [
    "  const calcPartialBOM = (color, weight, qty, options) => {",
    "    if (!isTrialProduct(color)) {",
    "      const ratios = getProductRatios(masterSettings, color);",
    "      if (!masterSettings.PRODUCT_COLORS.includes(normalizeProductType(color)) ||",
    "          Object.entries(ratios).some(([mat,v]) => !Number.isFinite(Number(v)) || v < 0 ||",
    "            (v > 0 && !masterSettings.MATERIAL_TYPES.includes(mat)))) return {};",
    "    }",
    "    return warehouseBOM(masterSettings, color, weight, qty, options);",
    "  };",
    "  const receiptBusy = useRef(false);"
  ]],
  [2987, 1, [
    "  const handleAdd = async (e, confirmed = false) => {"
  ]],
  [3012, 1, [
    "      if (!Number.isFinite(Number(item.weight)) || Number(item.weight) <= 0) {"
  ]],
  [3017, 1, []],
  [3019, 0, [
    "    const dStr = timeStr.slice(0, 10);"
  ]],
  [3024, 0, [
    "    if (receiptBusy.current) return;",
    "    const delivery = deliveryRef.trim().toUpperCase();",
    "    if (delivery && !confirmed) {",
    "      return ctx.showConfirm(`납품전표 ${delivery}의 ${validItems.length}개 LOT를 별도 입고로 등록합니다. 기존 입고와 다른 납품이 맞습니까?`,",
    "        () => handleAdd(null, true));",
    "    }",
    "    receiptBusy.current = true;"
  ]],
  [3025, 1, [
    "      // A retry must commit the receipt, stock and ledger together or none of them.",
    "      const identities = new Set();",
    "      const receivedAt = Date.now();",
    "      const nonce = Math.floor(Math.random() * 100000);",
    "      const lines = validItems.map((item, index) => {"
  ]],
  [3027, 27, [
    "        const date = (isTrialReceipt && trialReceiptDate) || dStr;",
    "        const lot = item.lot.trim();",
    "        const type = item.type;",
    "        const weight = Number(item.weight);",
    "        const identity = [date, type, lot.toUpperCase(), weight];",
    "        const base = \"receipt-\" + encodeURIComponent(JSON.stringify(identity));",
    "        const key = delivery ? \"receipt-\" + encodeURIComponent(JSON.stringify([...identity, delivery])) : base;",
    "        if (key.length > 1450) throw Error(\"원재료 LOT 번호가 너무 깁니다.\");",
    "        if (identities.has(key) || (inventoryHistory || []).some(h => h.type === \"IN\" && h.materialType === type &&",
    "            String(h.lot || \"\").trim().toUpperCase() === lot.toUpperCase() &&",
    "            (h.receiptDate || String(h.date || \"\").slice(0,10)) === date && Number(h.qty) === weight &&",
    "            (!delivery || String(h.deliveryRef || \"\").trim().toUpperCase() === delivery)))",
    "          throw Error(type + \" \" + lot + \" 동일한 입고 내역이 있습니다. 실제 별도 납품인 경우에만 다른 납품전표 번호를 입력하세요.\");",
    "        identities.add(key);",
    "        const id = doc(getColRef(\"inventory\")).id;",
    "        const histId = String(receivedAt) + String((nonce + index) % 100000).padStart(5, \"0\");",
    "        return { type, lot, date, weight, isTrialReceipt, id, histId,",
    "          base: delivery ? getDocRef(\"systemCounters\", base) : null,",
    "          receipt: getDocRef(\"systemCounters\", key), stock: getDocRef(\"inventory\", id),",
    "          ledger: getDocRef(\"inventoryHistory\", histId) };",
    "      });",
    "      await runTransaction(db, async tx => {",
    "        const checks = await Promise.all(lines.map(async line => {",
    "          const [receipt, stock, ledger] = await Promise.all([tx.get(line.receipt), tx.get(line.stock), tx.get(line.ledger)]);",
    "          if (receipt.exists()) throw Error(\"동일한 입고 내역이 있습니다. 실제 별도 납품인 경우에만 다른 납품전표 번호를 입력하세요.\");",
    "          if (stock.exists() || ledger.exists()) throw Error(\"입고 저장 번호가 겹쳤습니다. 다시 시도해주세요.\");",
    "          return line.base && !(await tx.get(line.base)).exists();",
    "        }));",
    "        for (const [index, line] of lines.entries()) {",
    "          const {id, histId, type, lot, weight, date, isTrialReceipt} = line;",
    "          const extra = delivery ? {deliveryRef: delivery} : {};",
    "          // Also guard a retry where the first delivery's reference is later omitted.",
    "          if (checks[index]) tx.set(line.base, {inventoryId: id, historyId: histId});",
    "          tx.set(line.receipt, {inventoryId: id, historyId: histId});",
    "          tx.set(line.stock, {id, lot, type, weight, date, ...extra, status: \"입고완료\", createdAt: serverTimestamp()});",
    "          tx.set(line.ledger, {",
    "            id: histId, date: timeStr, type: \"IN\", materialType: type, lot, qty: weight, ...extra,",
    "            note: (isTrialReceipt ? \"1:23 시험 분말 · 입고일 \" + date : \"일괄입고\") + (delivery ? \" · 전표 \" + delivery : \"\"),",
    "            ...(isTrialReceipt ? {receiptDate: date} : {}), createdAt: serverTimestamp()",
    "          });",
    "        }",
    "      });"
  ]],
  [3061, 1, [
    "    } finally { receiptBusy.current = false; }"
  ]],
  [3070, 0, [
    "    if (!(Number(lot.singleWeight) > 0) || !Number.isFinite(totalW) || !(totalW > 0) ||",
    "        Object.values(neededBOM).some(kg => !(kg > 0))) {",
    "      return ctx.showToast(\"단중과 배합비가 유효하지 않습니다. 관리자 설정 확인 후 이관해주세요.\", \"error\");",
    "    }"
  ]],
  [3117, 0, [
    "          <label className=\"flex flex-wrap items-center gap-3 mb-4 text-sm font-bold text-indigo-900\">",
    "            별도 납품전표 번호 (선택)",
    "            <input type=\"text\" className=\"rounded-lg border p-2\" maxLength={50} value={deliveryRef}",
    "              onChange={e => setDeliveryRef(e.target.value)} />",
    "            <span className=\"font-normal text-xs text-slate-500\">같은 날 같은 소재·LOT·중량의 별도 납품에만 입력하세요. 이번 입고 전체에 적용됩니다.</span>",
    "          </label>"
  ]],
  [3286, 0, [
    "      // A different station may have completed the selected job.",
    "      setSelectedLots({});",
    "      setCompletedBatches(\"\");",
    "      setResidualGrams(\"\");",
    "      setOperator(\"\");",
    "      setSpecialNote(\"\");"
  ]],
  [3300, 0, [
    "  const recordedMix = activeJob && (activeJob.mixConsumption || /\\[배합완료\\]\\s*투입로트\\(/.test(activeJob.details || \"\"));"
  ]],
  [3322, 1, [
    "    if (!String(operator || \"\").trim()) return ctx.showToast(\"작업자 성명을 입력해주세요.\", \"error\");",
    "",
    "    // A process rollback never restores consumed inventory. Older jobs only store",
    "    // the issue in their trace. Recovery must not write another inventory OUT.",
    "    const hasIssue = w => !!w.mixConsumption || /\\[배합완료\\]\\s*투입로트\\(/.test(w.details || \"\");",
    "    if (hasIssue(activeJob)) {",
    "      return ctx.showConfirm(",
    "        `${activeJob.mixLot} · ${activeJob.qty}EA · ${activeJob.weight}kg\\n기존에 차감한 분말을 그대로 사용합니까?\\n실물과 수량이 일치할 때만 확인하세요. 분말을 추가로 차감하지 않고 1차 성형으로 복귀합니다. 다른 분말을 사용했다면 취소 후 관리자에게 확인하세요.`,",
    "        async () => {",
    "          try {",
    "            await runTransaction(db, async tx => {",
    "              const ref = getDocRef(\"wipList\", activeJob.id);",
    "              const snap = await tx.get(ref);",
    "              if (!snap.exists()) throw Error(\"배합 대상이 없습니다.\");",
    "              const live = snap.data();",
    "              const issue = live.mixConsumption;",
    "              if (live.currentStep !== \"step2\" || !hasIssue(live) ||",
    "                  [\"mixLot\", \"qty\", \"weight\", \"type\", \"height\", \"details\", \"orderId\"].some(k => String(live[k] ?? \"\") !== String(activeJob[k] ?? \"\")) ||",
    "                  !Number.isSafeInteger(Number(live.qty)) || Number(live.qty) <= 0 ||",
    "                  !Number.isFinite(Number(live.weight)) || Number(live.weight) <= 0 ||",
    "                  live.packLot || live.labelPrintedAt || live.labelPrintJobId ||",
    "                  (issue && (issue.wipId !== activeJob.id || issue.mixLot !== live.mixLot ||",
    "                    Number(issue.qty) !== Number(live.qty) || Number(issue.weight) !== Number(live.weight)))) {",
    "                throw Error(\"기존 배합 기록과 현재 로트가 다릅니다. 관리자에게 확인하세요.\");",
    "              }",
    "              const stamp = getKST();",
    "              tx.update(ref, {",
    "                currentStep: \"step3\",",
    "                details: `${live.details || \"\"}\\n[${stamp}] [기존 배합 재사용] ${live.mixLot} ${live.qty}EA ${live.weight}kg | 추가 차감 없음 | 담당:${operator.trim()}`",
    "              });",
    "            });",
    "            ctx.showToast(\"분말 추가 차감 없이 1차 성형으로 복귀했습니다.\", \"success\");",
    "          } catch (error) { ctx.showToast(error.message || \"기존 배합 복귀 실패\", \"error\"); }",
    "        }",
    "      );",
    "    }",
    "    if (!activeMaterials.length || Object.values(ratios).some(v => !Number.isFinite(Number(v)) || Number(v) < 0)) {",
    "      return ctx.showToast(\"배합비가 없거나 올바르지 않습니다. 관리자에게 제품 배합비를 확인하세요.\", \"error\");",
    "    }",
    "    if (isShortageMode && (!Number.isSafeInteger(Number(completedBatches)) || Number(completedBatches) < 0 ||",
    "        Number(completedBatches) !== batchesCount || !Number.isSafeInteger(Number(residualGrams)) ||",
    "        Number(residualGrams) < 0 || !activeMaterials.includes(residualMaterial))) {",
    "      return ctx.showToast(\"완료 통 수와 잔여 중량(g)을 0 이상의 정수로 입력하고 분말 종류를 확인하세요.\", \"error\");",
    "    }"
  ]],
  [3410, 0, [
    "    if (hasIssue(liveMixWip)) throw Error(\"이미 원료가 차감된 로트입니다. 최신 배합 기록을 확인하세요.\");"
  ]],
  [3529, 0, [
    "          wipId: activeJob.id,",
    "          inventoryId: selectedLots[mat],"
  ]],
  [3557, 0, [
    "        mixConsumption: {",
    "          wipId: activeJob.id, mixLot: activeJob.mixLot, issuedAt: curTime,",
    "          qty: Number(finalProducedQty), weight: finalMixedWeight.toFixed(3), materials: usedMaterials",
    "        },"
  ]],
  [3638, 0, [
    "          {recordedMix ? (",
    "            <div className=\"p-6 space-y-4\">",
    "              <p className=\"font-bold text-amber-900\">이미 분말을 차감한 로트입니다. {activeJob.qty}EA · {activeJob.weight}kg</p>",
    "              <p className=\"text-sm\">같은 배합물을 사용하는 경우에만 실물 확인 후 복귀하세요. 새 분말을 투입했다면 관리자에게 확인하세요.</p>",
    "              <input type=\"text\" placeholder=\"작업자 성명\" value={operator} onChange={e => setOperator(e.target.value)} className=\"border rounded-lg p-3 mr-3\" />",
    "              <button type=\"button\" onClick={handleCompleteMix} className=\"rounded-lg bg-indigo-600 font-bold text-white px-5 py-3\">기존 배합으로 복귀 · 추가 차감 없음</button>",
    "            </div>",
    "          ) : <>"
  ]],
  [3758, 0, [
    "          </>}"
  ]],
  [3773, 1, [
    "  const pendingWip = wipList.filter((w) => w.currentStep === \"step3\" && Number(w.qty) > 0);"
  ]],
  [3778, 1, [
    "  const moveNext = async (id, confirmed = false) => {"
  ]],
  [3780, 1, [
    "    if (!String(d.operator || \"\").trim()) return ctx.showToast(\"작업자 성명을 입력해주세요.\", \"error\");"
  ]],
  [3787, 2, [
    "    const inputQty = Number(wItem.qty);",
    "    if (!Number.isSafeInteger(inputQty) || inputQty < 1 || !Number.isSafeInteger(aQty) || aQty < 1 || !Number.isSafeInteger(defQty) || defQty < 0 || defQty > aQty) {"
  ]],
  [3791, 0, [
    "    if (aQty > inputQty) return ctx.showToast(`실 성형수량이 투입 ${inputQty}EA를 초과합니다. 실제 초과 생산은 관리자 수량 보정 후 진행하세요.`, \"error\");",
    "    const loss = inputQty - aQty;",
    "    const zeroYield = aQty === defQty;",
    "    if (loss && !String(d.specialNote || \"\").trim()) return ctx.showToast(\"투입 대비 성형 수량이 줄어든 사유를 특이사항에 입력하세요.\", \"error\");",
    "    if (zeroYield && !String(d.defectReason || \"\").trim()) return ctx.showToast(\"전량 불량 사유를 입력하세요.\", \"error\");",
    "    if (zeroYield && (wItem.packLot || wItem.labelPrintedAt || wItem.labelPrintJobId)) return ctx.showToast(\"라벨이 연결된 로트입니다. 관리자에게 확인하세요.\", \"error\");",
    "    if ((loss || zeroYield) && !confirmed) return ctx.showConfirm(",
    "      `${wItem.mixLot} · 1차 성형\\n투입 ${inputQty}EA / 미성형 ${loss}EA / 불량 ${defQty}EA / 양품 ${aQty - defQty}EA\\n${zeroYield ? \"전량 불량으로 기록하고 관리자 종료를 기다립니다.\" : \"양품만 2차 성형으로 이관합니다.\"}\\n저장하시겠습니까?`,",
    "      () => moveNext(id, true)",
    "    );"
  ]],
  [3798, 1, [
    "    const recordDetails = `[${getKST()}] [1차성형] 압력:${press} | 직경:${dAvg}mm | 높이:${hAvg}mm | 무게:${wAvg}g | 담당:${d.operator}${defectStr}${noteStr}` +",
    "      ` | 투입:${inputQty}EA / 미성형:${loss}EA / 양품:${aQty - defQty}EA${zeroYield ? \" [전량 불량 · 관리자 종료 대기]\" : \"\"}`;"
  ]],
  [3807, 1, [
    "        if ([\"qty\", \"type\", \"height\", \"singleWeight\", \"mixLot\", \"isExperimental\", \"includeShrinkageSpecimen\", \"packLot\", \"labelPrintedAt\", \"labelPrintJobId\", \"orderId\"]"
  ]],
  [3811, 1, [
    "        transaction.update(docRef, { qty: aQty - defQty, currentStep: zeroYield ? \"step3\" : \"step4\", details: `${live.details || \"\"}\\n${recordDetails}` });"
  ]],
  [3813, 1, [
    "      ctx.showToast(zeroYield ? \"양품 0EA로 기록했습니다. 관리자가 대시보드에서 전량 불량 종료를 진행하세요.\" : \"1차 성형 완료\", \"success\");"
  ]],
  [3838, 2, [
    "                    <span className=\"text-xs font-bold text-slate-500 mr-2 whitespace-nowrap\">투입 {wip.qty}EA · 실 성형수량</span>",
    "                    <input type=\"number\" min=\"1\" max={wip.qty} value={actualQtyValue} onChange={(e) => handleDataChange(wip.id, \"actualQty\", e.target.value)} className=\"w-16 text-center font-black text-indigo-700 outline-none bg-transparent\" />"
  ]],
  [3909, 1, [
    "  const pendingWip = wipList.filter((w) => w.currentStep === \"step4\" && Number(w.qty) > 0);"
  ]],
  [3914, 1, [
    "  const moveNext = async (id, confirmed = false) => {"
  ]],
  [3916, 1, [
    "    if (!String(d.operator || \"\").trim()) return ctx.showToast(\"작업자 성명을 필수로 입력해주세요.\", \"error\");"
  ]],
  [3926, 1, [
    "    if (!Number.isSafeInteger(Number(wipItem.qty)) || Number(wipItem.qty) < 1) return ctx.showToast(\"수량을 확인하세요. 0EA는 관리자 전량 불량 종료 대상입니다.\", \"error\");"
  ]],
  [3928, 0, [
    "    const zeroYield = qtyA === 0 && qtyB === 0;",
    "    if (zeroYield) {",
    "      if ((defA && !String(d.defectReasonA || \"\").trim()) || (defB && !String(d.defectReasonB || \"\").trim())) {",
    "        return ctx.showToast(\"전량 불량 처리 시 불량이 발생한 각 호기의 사유를 입력하세요.\", \"error\");",
    "      }",
    "      if (wipItem.packLot || wipItem.labelPrintedAt || wipItem.labelPrintJobId) return ctx.showToast(\"라벨이 연결된 로트입니다. 관리자에게 확인하세요.\", \"error\");",
    "      if (!confirmed) return ctx.showConfirm(",
    "        `${wipItem.mixLot} · 2차 성형\\nA호기 불량 ${defA}EA / B호기 불량 ${defB}EA / 양품 0EA\\n열처리로 이관하지 않고 관리자 종료를 기다립니다. 전량 불량으로 기록할까요?`,",
    "        () => moveNext(id, true)",
    "      );",
    "    }"
  ]],
  [3950, 0, [
    "        if ([\"type\", \"height\", \"mixLot\", \"orderId\", \"packLot\", \"labelPrintedAt\", \"labelPrintJobId\"]",
    "            .some(key => String(currentData[key] ?? \"\") !== String(wipItem[key] ?? \"\"))) throw \"대상 로트가 변경되었습니다. 최신 상태를 확인하세요.\";"
  ]],
  [3955, 0, [
    "        // Retain the original WIP and the link to the order for administrator closure.",
    "        if (zeroYield) {",
    "          transaction.update(docRef, {",
    "            qty: 0, currentStep: \"step4\",",
    "            details: `${currentData.details || \"\"}\\n${allocationRecord}${noteStr}\\n[${curTime}] [2차성형] 양품 0EA [전량 불량 · 관리자 종료 대기]`",
    "          });",
    "          return;",
    "        }"
  ]],
  [3978, 1, [
    "      ctx.showToast(zeroYield ? \"양품 0EA로 기록했습니다. 관리자가 대시보드에서 전량 불량 종료를 진행하세요.\" : \"2차 성형 완료 및 열처리 이관\", \"success\");"
  ]],
  [4023, 1, [
    "                  <div className={`space-y-3 ${qtyA > 0 || defA > 0 ? \"opacity-100\" : \"opacity-40 grayscale pointer-events-none\"}`}>"
  ]],
  [4040, 1, [
    "                  <div className={`space-y-3 ${qtyB > 0 || defB > 0 ? \"opacity-100\" : \"opacity-40 grayscale pointer-events-none\"}`}>"
  ]],
  [4054, 1, [
    "                <button onClick={() => moveNext(wip.id)} className=\"w-full md:w-1/2 bg-blue-600 text-white py-3 rounded-xl font-bold hover:bg-blue-700 shadow-md flex items-center justify-center transition-transform hover:scale-105\"><CheckCircle2 className=\"w-5 h-5 mr-2\" /> {qtyA + qtyB === 0 && defA + defB === Number(wip.qty) ? \"전량 불량 기록 · 관리자 종료 대기\" : \"2차 성형 데이터 저장 및 열처리 이관\"}</button>"
  ]],
  [4067, 1, [
    "function Step5HeatTreatment({ wipList, furnaces, masterSettings, ctx, isAdmin, user }) {",
    "  const [undo, setUndo] = useState(null);"
  ]],
  [4081, 26, []],
  [4159, 23, []],
  [4183, 0, [
    "    const slot = { wipId, mixLot: w.mixLot, type: w.type, height: w.height, qty,",
    "      ...(heatMixLot ? { separateHeatLot: true } : {}) };",
    "    try { await editHeatSlot(fid, f, slotId, slot, w); }"
  ]],
  [4190, 3, [
    "    try { await editHeatSlot(fid, f, slotId, null); }"
  ]],
  [4197, 12, []],
  [4210, 2, [
    "    try {",
    "      await runTransaction(getFirestore(), async tx => {",
    "        const { ref, live, current } = await readHeatEquipment(tx, fid, furnaces[fid]);",
    "        if (![\"operator\", \"temp\", \"memo\"].includes(field) || Boolean(current.isHeating) !== (field === \"memo\")) {",
    "          throw new Error(\"가동 상태와 입력 항목을 확인하세요.\");",
    "        }",
    "        tx.set(ref, { ...live, [fid]: { ...current, [field]: val } });",
    "      });",
    "    } catch (e) { setAlertModal({ isOpen: true, message: e.message, type: \"error\" }); }"
  ]],
  [4214, 0, [
    "  const confirmUndo = async () => {",
    "    const request = undo;",
    "    setUndo(null);",
    "    try {",
    "      await undoHeatStart(request, isAdmin, user?.uid);",
    "      ctx.showToast(\"기존 가동 기록을 백업하고 배정 대기로 되돌렸습니다. 투입 전 배정을 다시 확인하세요.\", \"success\");",
    "    } catch (error) { setAlertModal({ isOpen: true, message: error.message, type: \"error\" }); }",
    "  };",
    ""
  ]],
  [4235, 19, [
    "      try { await startHeatCycle(fid, f); }"
  ]],
  [4259, 1, [
    "      const grouped = Object.create(null);",
    "      if (!Object.keys(slotData).length || Object.values(slotData).some(s => !s?.wipId)) {",
    "        setAlertModal({ isOpen: true, message: \"열처리 배정 또는 연결된 로트가 없습니다. 배정을 확인하세요.\", type: \"error\" });",
    "        return;",
    "      }"
  ]],
  [4274, 1, [
    "           const wipSnaps = Object.create(null);"
  ]],
  [4340, 1, [
    "    const lineageText = (separate || split ? ` | 원본 MIX LOT:${source.mixLot}` : \"\") +",
    "      (split?.lineage?.legacyStart ? ` | 이전 버전 가동 기록 확인 ${f.startedAt}` : \"\");"
  ]],
  [4558, 0, [
    "                      {isH && isAdmin && user?.uid && <button type=\"button\"",
    "                        onClick={() => setUndo({ fid: id, screen: cloneDeep(f), actor: \"\", reason: \"\", confirmed: false,",
    "                          reviewed: Object.fromEntries(Object.values(f.slotData || {}).map(s => [s.wipId,",
    "                            heatReviewKey(wipList.find(w => String(w.id) === String(s.wipId)))])) })}",
    "                        className=\"w-full mt-3 p-2 text-sm font-bold rounded border border-slate-300 text-slate-700\">",
    "                        관리자 · 가동 시작 오입력 정정",
    "                      </button>}"
  ]],
  [4608, 0, [
    "      {undo && <div className=\"fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4\">",
    "        <div role=\"dialog\" aria-modal=\"true\" aria-label=\"가동 시작 오입력 정정\" className=\"bg-white rounded-2xl p-6 max-w-md max-h-full overflow-auto space-y-3\">",
    "          <h3 className=\"font-black text-lg\">{getFurnaceLabel(undo.fid)} 가동 시작 오입력 정정</h3>",
    "          <p className=\"font-bold text-red-700\">실제 가동을 한 번이라도 시작했다면 진행하지 마세요. 이 작업은 장비를 제어하지 않습니다.</p>",
    "          <p>MES 가동 기록과 정정 사유를 백업하고 기존 배정을 유지합니다. 측정으로 이관하지 않습니다.</p>",
    "          <p>시작 기록 {undo.screen.startedAt || \"미기록\"} · {undo.screen.operator || \"미입력\"} · {getLabLoadQty(undo.screen.slotData)}개</p>",
    "          <label className=\"block\">정정 담당자<input className=\"block w-full border rounded p-2\" maxLength={80} value={undo.actor}",
    "            onChange={e => setUndo({ ...undo, actor: e.target.value })} /></label>",
    "          <label className=\"block\">정정 사유<textarea className=\"block w-full border rounded p-2\" maxLength={250} value={undo.reason}",
    "            onChange={e => setUndo({ ...undo, reason: e.target.value })} /></label>",
    "          <label className=\"block\"><input type=\"checkbox\" checked={undo.confirmed} onChange={e => setUndo({ ...undo, confirmed: e.target.checked })} /> 해당 회차의 실제 장비가 가동되기 전임을 현장에서 확인했습니다.</label>",
    "          <div className=\"flex gap-2\">",
    "            <button type=\"button\" className=\"flex-1 border rounded p-3\" onClick={() => setUndo(null)}>취소</button>",
    "            <button type=\"button\" disabled={!undo.confirmed || !undo.actor.trim() || !undo.reason.trim()}",
    "              className=\"flex-1 bg-indigo-700 text-white rounded p-3 disabled:opacity-40\" onClick={confirmUndo}>배정 대기로 복귀</button>",
    "          </div>",
    "        </div>",
    "      </div>}"
  ]],
  [4609, 1, [
    "        <div className=\"fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-[60] p-4\">"
  ]],
  [5224, 1, [
    "        const analyzedLots = [...mergedLots, ...splitLots];",
    "        const analyzedSlots = analyzedLots.flatMap(lot => lot.slots);"
  ]],
  [5226, 1, [
    "            allWipIds.size !== analyzedLots.length || new Set(analyzedSlots.map(x => x.sId)).size !== analyzedSlots.length ||",
    "            analyzedLots.some(lot => !lot.slots.length || lot.slots.some(s => {",
    "              const slot = liveDesk.slotData[s.sId];",
    "              return !slot || slot.wipId !== lot.wipId || !Number.isSafeInteger(Number(slot.qty)) ||",
    "                Number(slot.qty) <= 0 || Number(slot.qty) !== Number(s.qty);",
    "            }))) {"
  ]],
  [5307, 1, [
    "          const groupMap = Object.create(null);"
  ]],
  [5310, 0, [
    "            if (!/^[A-Z]$/.test(s.group) || !Number.isFinite(s.shrinkVal)) throw new Error(\"분할 그룹과 위치별 수축률을 확인하세요.\");"
  ]],
  [5336, 0, [
    "            // Preserve the full firing history, but link only this child's measured positions.",
    "            const childSlots = sArr.map(s => {",
    "              const source = (orig.furnaceSlots || []).find(p => p.slotId === s.sId && String(p.furnaceId ?? p.fid ?? fid) === String(fid));",
    "              const measured = liveDesk.slotData[s.sId];",
    "              if ((measured.furnaceId != null && String(measured.furnaceId) !== String(fid)) ||",
    "                  (source && Number(source.qty) !== Number(measured.qty))) {",
    "                throw new Error(\"열처리 이력과 측정 위치의 호기 또는 수량이 다릅니다. 분할 전에 확인하세요.\");",
    "              }",
    "              return { ...source, furnaceId: fid, slotId: s.sId, slotLabel: measured.furnaceSlotLabel || getFurnaceSlotLabel(s.sId), qty: Number(measured.qty) };",
    "            });"
  ]],
  [5345, 0, [
    "              furnaceSlots: childSlots,"
  ]],
  [5348, 0, [
    "              shrinkageHistory: [...(orig.shrinkageHistory || []), {",
    "                status: \"measured\", furnaceId: fid, completedAt: curTime, batchId: d.batchId,",
    "                operator: d.operator, shrinkageRate: gAvg, previousShrinkageRate: orig.shrinkageRate ?? null,",
    "                sourceWipId: lot.wipId, sourceMixLot: orig.mixLot || \"\", group: gName,",
    "                qty: totalQty, slotIds: childSlots.map(s => s.slotId)",
    "              }],"
  ]],
  [5351, 0, [
    "            if (suffix) {",
    "              // A parent's legacy aliases must not collapse A and B into one production record.",
    "              delete newWip.originalLot;",
    "              delete newWip.productionLot;",
    "              delete newWip.lot;",
    "            }"
  ]],
  [6031, 1, [
    "      const sequence = completed.packLotFormat === F_PACKAGING_LOT_FORMAT &&",
    "        completed.packLotIssueDate === now.slice(0, 10) ? Number(completed.packLotSequence) : 0;",
    "      const capacity = sequence >= 90",
    "        ? ` · 오늘 ${String(completed.type).split(\" \")[0]} 제품군 F 번호 ${99 - sequence}개 남음 (하루 99개)` : \"\";",
    "      ctx.showToast(completed.trialCompletedAt ? (remainQty ? \"시험 완료 · 출하 제외\" : \"전량 불량 종료\") : \"건조 완료 및 포장 이관\" + capacity, \"success\");"
  ]],
  [6033, 1, [
    "    } catch (err) {",
    "      ctx.showToast(err?.message?.includes(\"제품군별 F 로트 순번 01~99\")",
    "        ? \"오늘 해당 제품군 F 번호 99개를 모두 사용했습니다. 건조 기록과 수량은 유지됩니다. 추가 이관 전 관리자에게 문의하세요.\"",
    "        : err?.message || \"오류 발생\", \"error\");",
    "    }"
  ]],
  [6102, 0, [
    "        ...([\"operator\", \"defects\", \"physicalCheck\", \"previousCleared\"].includes(field)",
    "          ? { physicalCheck: \"\", previousCleared: \"\" } : {}),"
  ]],
  [6117, 1, [
    "      !String(data.operator || \"\").trim() ||"
  ]],
  [6140, 3, [
    "    const isPrinted = hasPackPrint(wip) || Boolean(printedStatus[wipId]);"
  ]],
  [6220, 1, [
    "if (!hasPackPrint(live)) {"
  ]],
  [6226, 12, [
    "const last = lastPackPrint(live);",
    "const printedQty = live.labelPrintedQty ?? last.quantity;",
    "const printedDefectQty = live.labelPrintedDefectQty ?? last.defectQty;",
    "const printedPackLot = String(live.labelPrintedPackLot || last.lotNumber || \"\").trim();",
    "const printedDate = live.labelPrintedMfgDate || last.mfgDate;",
    "const printedSKU = live.labelPrintedProductSKU || last.sku;",
    "const currentDate = getLabelManufacturingDate({...live,id:wipId}, getKST().slice(0,10))?.date;",
    "const legacy = !live.labelPrintedAt || !live.labelPrintJobId || !live.labelPrintedPackLot ||",
    "  live.labelPrintedQty == null || live.labelPrintedDefectQty == null ||",
    "  !live.labelPrintedMfgDate || !live.labelPrintedProductSKU || !live.labelPrintedShrinkageStatus ||",
    "  (live.shrinkageStatus !== \"not_measured\" && live.labelPrintedShrinkage == null);"
  ]],
  [6240, 9, [
    "  (printedQty != null && Number(printedQty) !== finalQty) ||",
    "  (printedDefectQty != null && Number(printedDefectQty) !== defectQty) ||",
    "  (printedPackLot && printedPackLot !== completedPackLot) ||",
    "  (printedSKU && printedSKU !== getProductSKU(live.type, live.height)) ||",
    "  (printedDate && printedDate !== currentDate) ||",
    "  (live.labelPrintedShrinkage != null && String(live.labelPrintedShrinkage) !== String(live.shrinkageRate ?? \"\")) ||",
    "  (last.shrinkage != null && String(last.shrinkage) !== String(getPrintableShrinkage(live))) ||",
    "  ((live.labelPrintedExperimental ?? last.isExperimental) != null &&",
    "    Boolean(live.labelPrintedExperimental ?? last.isExperimental) !== Boolean(live.isExperimental)) ||",
    "  (live.labelPrintedShrinkageStatus && live.labelPrintedShrinkageStatus !== (live.shrinkageStatus || \"measured\"))"
  ]],
  [6255, 2, [
    "          const curTime = getKST();",
    "          const operator = data.operator.trim();",
    "          if (printKey(wip, operator) !== printKey(live, operator)) {",
    "            throw Error(\"출력 요청이 변경됐습니다. 최신 LOT와 라벨을 다시 확인하세요.\");",
    "          }",
    "          if (data.previousCleared === printKey(live, operator)) {",
    "            throw Error(\"회수한 라벨로 포장완료할 수 없습니다. 재출력 후 실물을 확인하세요.\");",
    "          }",
    "          const job = await readPackJob(transaction, live, finalQty);",
    "          const physical = data.physicalCheck === printKey(live, operator);",
    "          if ((!job.ok || legacy) && !physical) {",
    "            throw Error(`라벨 ${legacy ? \"기존 기록 확인 필요\" : job.label}. 실제 출력 종료와 라벨 LOT·제품·제조일·수량을 직접 확인한 뒤 실물 확인란을 체크하세요.`);",
    "          }",
    "          const approval = { method: physical ? \"physical\" : \"queue\", status: job.status,",
    "            jobId: job.id, lot: completedPackLot, qty: finalQty, legacy,",
    "            printerStopped: physical, cancelPending: job.pending === true,",
    "            purpose: \"packaging\", reason: physical ? \"실물 확인 및 중복 출력 방지\" : \"인쇄 성공 확인\",",
    "            operator, confirmedAt: curTime };",
    "          retirePendingPrint(transaction, approval);"
  ]],
  [6278, 0, [
    "              labelPrintVerification: approval,"
  ]],
  [6284, 0, [
    "                `[${curTime}] [라벨 ${physical ? \"실물 확인\" : \"출력 성공 확인\"}] ${completedPackLot} ${finalQty}장 | 상태:${job.status} | 담당:${operator}\\n` +"
  ]],
  [6333, 2, [
    "        packWriteError(err, \"포장 완료 처리 중 오류 발생\"),"
  ]],
  [6394, 0, [
    "        if (printKey(live, data.operator) !== printKey(wip, data.operator)) throw Error(\"최신 라벨 요청을 확인하세요.\");",
    "        const previous = await checkPreviousPrint(tx, live, data, \"reprint\");"
  ]],
  [6412, 0, [
    "        retirePendingPrint(tx, previous);"
  ]],
  [6423, 1, [
    "          labelPrintHistory: [...(live.labelPrintHistory || []), {jobId:queueRef.id,quantity:finalQty,defectQty,requestedAt:now,isExperimental:experimental,shrinkage,lotNumber:assignedLot,sourceLot:live.mixLot,sku:productSKU,mfgDate:manufacturedDate,mfgDateSource:dateInfo.source,...requestedPi,...(previous ? {previous} : {})}],"
  ]],
  [6432, 1, [
    "      ctx.showToast(`전송 실패: ${packWriteError(err, \"라벨 출력 요청 실패\")}`, \"error\");"
  ]],
  [6436, 0, [
    "    }",
    "  };",
    "",
    "  const packWriteError = (err, fallback) => err?.code === \"permission-denied\"",
    "    ? \"저장 권한이 없어 변경하지 않았습니다. 대기 요청은 프린터에서 종료한 뒤 관리자에게 권한을 확인하세요.\"",
    "    : err?.message || fallback;",
    "  // Mirror inspectPackagingLotIdentity's print evidence. An issued LOT alone isn't a print request.",
    "  const hasPackPrint = w => Object.entries(w || {}).some(([key, value]) =>",
    "    /^(labelPrinted|labelPrintJob|labelPrintCount|labelPrintHistory|labelReprint|labelLastReprint)/.test(key) &&",
    "    (Array.isArray(value) ? value.length > 0 : Boolean(value)));",
    "  const lastPackPrint = w => Array.isArray(w.labelPrintHistory) ?",
    "    w.labelPrintHistory[w.labelPrintHistory.length - 1] || {} : {};",
    "  // Binding each confirmation to the live label prevents a stale tablet approving another request.",
    "  const printKey = (w, operator) => {",
    "    const last = lastPackPrint(w);",
    "    return JSON.stringify([w.mixLot, getPackagingLot(w), w.qty, w.type, w.height, w.shrinkageRate,",
    "      w.shrinkageStatus, w.isExperimental, w.labelPrintJobId, w.labelPrintedAt, w.labelPrintCount,",
    "      w.labelPrintedPackLot, w.labelPrintedQty, w.labelPrintedDefectQty, w.labelPrintedMfgDate,",
    "      w.labelPrintHistory?.length, last.jobId, last.quantity, last.requestedAt, w.labelReprintCount,",
    "      w.labelLastReprintedAt, String(operator || \"\").trim()]);",
    "  };",
    "  const readPackJob = async (tx, w, finalQty) => {",
    "    const last = lastPackPrint(w);",
    "    const id = w.labelPrintJobId || last.jobId || \"\";",
    "    const identity = inspectPackagingLotIdentity(w);",
    "    const mismatch = \"라벨 요청과 LOT·수량·제품 정보가 다릅니다. 관리자에게 기존 출력 이력 확인을 요청하세요.\";",
    "    const differs = (a, b) => a != null && b != null && String(a) !== String(b);",
    "    if (identity.conflict || !identity.lot || typeof id !== \"string\" || id.includes(\"/\") ||",
    "        (w.labelPrintJobId && last.jobId && id !== last.jobId) ||",
    "        differs(last.quantity, w.labelPrintedQty) || differs(last.defectQty, w.labelPrintedDefectQty) ||",
    "        differs(last.sku, w.labelPrintedProductSKU) || differs(last.mfgDate, w.labelPrintedMfgDate) ||",
    "        differs(last.sourceLot, w.mixLot)) throw Error(mismatch);",
    "    let row;",
    "    if (id) {",
    "      try {",
    "        const snap = await tx.get(doc(getFirestore(), \"print-queue\", id));",
    "        if (snap.exists()) row = snap.data();",
    "      } catch (err) {",
    "        if (err.code !== \"permission-denied\") throw err;",
    "        return { id, status: \"unreadable\", label: \"상태 조회 불가\" };",
    "      }",
    "    }",
    "    if (!row) return { id, status: \"unavailable\", label: \"기록 확인 불가\" };",
    "    const status = String(row.status || \"unknown\").trim().toLowerCase();",
    "    const qty = w.labelPrintedQty ?? last.quantity ?? finalQty;",
    "    const sku = w.labelPrintedProductSKU || last.sku || getProductSKU(w.type, w.height);",
    "    if (differs(row.lotNumber, identity.lot) || differs(row.sourceLot, w.mixLot) ||",
    "        differs(row.quantity, qty) || differs(row.sku, sku) || differs(row.udiPiValue, identity.lot) ||",
    "        differs(row.mfgDate, w.labelPrintedMfgDate || last.mfgDate || w.packLotManufacturingDate) ||",
    "        differs(row.shrinkage, last.shrinkage ?? w.labelPrintedShrinkage ?? getPrintableShrinkage(w)) ||",
    "        differs(row.isExperimental, w.labelPrintedExperimental ?? last.isExperimental ?? Boolean(w.isExperimental))) {",
    "      throw Error(mismatch);",
    "    }",
    "    if ([\"processing\", \"running\", \"printing\", \"in_progress\", \"sending\", \"spooling\", \"started\", \"claimed\", \"busy\"]",
    "        .includes(status.replace(/[- ]/g, \"_\"))) {",
    "      throw Error(\"라벨 출력이 진행 중입니다. 기존 요청이 종료된 뒤 다시 확인하세요.\");",
    "    }",
    "    const identified = Boolean(row.lotNumber && row.quantity != null && Number(row.quantity) > 0 && qty != null);",
    "    const ok = identified && [\"printed\", \"completed\", \"done\", \"success\", \"succeeded\"].includes(status);",
    "    const pending = [\"pending\", \"queued\"].includes(status);",
    "    if (pending && !identified) throw Error(\"대기 요청의 LOT·수량을 검증할 수 없습니다. 프린터에서 요청을 먼저 중지하세요.\");",
    "    const failed = [\"failed\", \"error\", \"cancelled\", \"canceled\"].includes(status);",
    "    return { id, status, ok, pending, label: ok ? \"출력 성공\" : pending ? \"출력 대기\" : failed ? \"실패 또는 취소\" : \"상태 확인 필요\" };",
    "  };",
    "",
    "  // Only an explicit, audited recovery can replace or retire an earlier request.",
    "  const checkPreviousPrint = async (tx, live, data, purpose) => {",
    "    if (!hasPackPrint(live)) return null;",
    "    const operator = String(data.operator || \"\").trim();",
    "    const reason = String((purpose === \"scrap\" ? data.defectReason : data.specialNote) || \"\").trim();",
    "    if (data.physicalCheck === printKey(live, operator)) {",
    "      throw Error(\"포장용 실물 확인과 기존 라벨 회수 확인을 동시에 사용할 수 없습니다.\");",
    "    }",
    "    const job = await readPackJob(tx, live);",
    "    if (!operator || !reason || data.previousCleared !== printKey(live, operator)) {",
    "      throw Error(\"이전 라벨 \" + job.label + \". 작업자와 사유를 입력하고 기존 요청 중지·라벨 회수를 확인하세요.\");",
    "    }",
    "    return { jobId: job.id, status: job.status, cancelPending: job.pending === true,",
    "      printerStopped: true, labelsRecovered: true,",
    "      purpose, operator, reason, confirmedAt: getKST() };",
    "  };",
    "  const retirePendingPrint = (tx, previous) => {",
    "    if (previous?.cancelPending) {",
    "      tx.update(doc(getFirestore(), \"print-queue\", previous.jobId), {",
    "        status: \"cancelled\", cancelledAt: previous.confirmedAt, cancelledBy: previous.operator,",
    "        cancelReason: previous.reason, cancelPurpose: previous.purpose",
    "      });",
    "    }",
    "  };",
    "",
    "  const closePackagingScrap = async wipId => {",
    "    const w = wipList.find(row => row.id === wipId);",
    "    const data = formData[wipId] || {};",
    "    const operator = String(data.operator || \"\").trim(), reason = String(data.defectReason || \"\").trim();",
    "    const qty = Number(w?.qty);",
    "    if (!w || !Number.isSafeInteger(qty) || qty <= 0 || Number(data.defects) !== qty ||",
    "        !operator || !reason || operator.length > 80 || reason.length > 250) {",
    "      return ctx.showToast(\"전량 불량 수량, 작업자(80자 이내), 사유(250자 이내)를 확인하세요.\", \"error\");"
  ]],
  [6437, 0, [
    "    const lot = getPackagingLot(w);",
    "    return ctx.showConfirm((lot || w.mixLot) + \" \" + qty + \"장 전량 불량으로 종료하시겠습니까?\\n발급된 LOT는 폐기 이력으로 보존되며 완제품은 생성되지 않습니다.\", async () => {",
    "      try {",
    "        const at = getKST();",
    "        const closed = await runTransaction(db, async tx => {",
    "          const ref = getDocRef(\"wipList\", wipId);",
    "          const snap = await tx.get(ref);",
    "          const live = snap.exists() ? snap.data() : null;",
    "          if (live?.currentStep !== \"step8\" || String(wipId).startsWith(\"T123_\") || String(live.type).startsWith(\"123 \") ||",
    "              printKey(live, operator) !== printKey(w, operator) || getPackagingLot(live) !== lot ||",
    "              live.type !== w.type || live.height !== w.height) throw Error(\"로트 또는 출력 상태가 변경됐습니다. 최신 화면을 확인하세요.\");",
    "          const previous = await checkPreviousPrint(tx, live, data, \"scrap\");",
    "          const update = {",
    "            currentStep: \"scrapped\", qty: 0, fullyDefectiveFromStep: \"step8\", fullyDefectiveClosedAt: at,",
    "            fullyDefectiveClosedBy: operator, fullyDefectiveReason: reason, fullyDefectiveQty: qty,",
    "            retiredPackLot: lot, retiredPackLotAt: at, retiredPackLabel: previous,",
    "            details: (live.details || \"\") + \"\\n[\" + at + \"] [포장 전량 불량 종료] [불량 \" + qty + \"개: \" + reason +",
    "              \"] | 폐기 LOT:\" + (lot || \"미발급\") + \" | 담당:\" + operator",
    "          };",
    "          retirePendingPrint(tx, previous);",
    "          tx.update(ref, update);",
    "          return { ...live, ...update, id: wipId };",
    "        });",
    "        ctx.showToast(\"포장 전량 불량 종료 · 이력 보존\", \"success\");",
    "        logProcessToGoogleSheet(\"step8\", closed, operator, { defects: qty, defectReason: reason, details: \"포장 전량 불량 종료 · 폐기 LOT \" + (lot || \"미발급\") });",
    "      } catch (err) { ctx.showToast(packWriteError(err, \"포장 전량 불량 처리 실패\"), \"error\"); }",
    "    });"
  ]],
  [6439, 0, [
    ""
  ]],
  [6551, 10, [
    "                const hasPriorJob = hasPackPrint(wip);",
    "                const isPrinted = hasPriorJob || Boolean(printedStatus[wip.id]);"
  ]],
  [6562, 0, [
    "                const printBinding = printKey(wip, data.operator);",
    "                const verifying = data.physicalCheck === printBinding;",
    "                const recovering = data.previousCleared === printBinding;",
    "                const scrapAll = Number(wip.qty) > 0 && defectQty === Number(wip.qty);"
  ]],
  [6710, 0, [
    "                        {hasPriorJob && <div className=\"space-y-2 text-left text-xs leading-5 min-w-[165px]\">",
    "                          {!scrapAll && <label className=\"flex gap-1 items-start text-slate-700\">",
    "                            <input type=\"checkbox\" className=\"mt-1\" disabled={!String(data.operator || \"\").trim()}",
    "                              checked={verifying}",
    "                              onChange={e => handleDataChange(wip.id, \"physicalCheck\", e.target.checked ? printBinding : \"\")} />",
    "                            프린터 작업 종료와 디스크·박스 라벨 제품·LOT·제조일·수량 실물 확인 및 대기 요청 취소 동의",
    "                          </label>}",
    "                          <details open={scrapAll || undefined}>",
    "                            <summary className=\"cursor-pointer text-amber-800\">{scrapAll ? \"라벨 폐기 확인\" : \"재출력 시 확인\"}</summary>",
    "                            <label className=\"flex gap-1 items-start text-amber-900\">",
    "                              <input type=\"checkbox\" className=\"mt-1\" disabled={!String(data.operator || \"\").trim()}",
    "                                checked={recovering}",
    "                                onChange={e => handleDataChange(wip.id, \"previousCleared\", e.target.checked ? printBinding : \"\")} />",
    "                              이전 출력 중지·라벨 회수 확인 및 대기 요청 취소 동의",
    "                            </label>",
    "                            <p>작업자와 {scrapAll ? \"불량 사유\" : \"메모에 재출력 사유\"}를 입력하세요.</p>",
    "                          </details>",
    "                        </div>}",
    "                        {scrapAll ? <button type=\"button\" disabled={Boolean(printing[wip.id])}",
    "                          onClick={() => closePackagingScrap(wip.id)}",
    "                          className=\"bg-red-700 text-white px-3 py-2 text-xs font-bold rounded\">전량 불량 종료</button> : <>"
  ]],
  [6711, 1, [
    "                          disabled={verifying || Boolean(printing[wip.id]) || !Number.isInteger(finalQty) || finalQty <= 0}"
  ]],
  [6717, 1, [
    "                          className={`text-[10px] px-2 py-1.5 rounded font-bold flex items-center justify-center shadow-sm border transition-colors disabled:opacity-40 ${"
  ]],
  [6731, 0, [
    "                          disabled={recovering || Boolean(printing[wip.id])}"
  ]],
  [6736, 1, [
    "                          className=\"text-[10px] bg-indigo-600 text-white px-2 py-1.5 rounded font-bold hover:bg-indigo-700 flex items-center justify-center shadow-sm disabled:opacity-40\""
  ]],
  [6741, 0, [
    "                        </>}"
  ]],
  [6887, 0, [
    "  const stockSignature = w => JSON.stringify([",
    "    Number(w.qty), w.shippingRevision, getPackagingLot(w), getTraceMixLot(w),",
    "    w.packLot, w.mixLot, w.orderId, w.type, w.height, w.shrinkageRate, w.shrinkageStatus,",
    "    planSignature(readPlan(w))",
    "  ]);",
    "  const staleEntry = (w, draft) => Boolean(draft?.basis && draft.basis !== stockSignature(w));",
    "  const clearDraft = (set, id) => set(prev => { const next = {...prev}; delete next[id]; return next; });",
    "  const batchLimit = 200;",
    "  const pickFirst = (group, excluded) => {",
    "    const next = {...excluded};",
    "    group.forEach((row, index) => {",
    "      if (index < batchLimit) delete next[row.id];",
    "      else next[row.id] = true;",
    "    });",
    "    return next;",
    "  };",
    "  // Keep numeric, time-prefixed IDs for legacy sorting. Reuse one ID across transaction retries.",
    "  const shipmentId = () => Date.now().toString() +",
    "    [0,1].map(() => String(Math.floor(Math.random() * 100000000)).padStart(8, \"0\")).join(\"\");"
  ]],
  [6896, 1, [
    "    else next[w.id] = { qty: Math.min(Number(w.qty), Number(readPlan(w)?.qty || w.qty)), expected: planSignature(readPlan(w)), basis:stockSignature(w) };"
  ]],
  [6901, 1, [
    "    setPlanSelection({[w.id]: {qty: Math.min(Number(w.qty), Number(p.qty)), expected: planSignature(p), basis:stockSignature(w)}});"
  ]],
  [6910, 1, [
    "    if (selectedLots.some(w => staleEntry(w, planSelection[w.id])))",
    "      return ctx.showToast(\"선택 후 LOT 또는 재고가 변경되었습니다. 선택을 해제하고 다시 확인해주세요.\", \"error\");",
    "    const items = selectedLots.map(w => ({id:w.id, qty:Number(planSelection[w.id].qty), expected:planSelection[w.id].expected, stock:Number(w.qty), basis:stockSignature(w)}));"
  ]],
  [6924, 1, [
    "            if (!live || live.currentStep !== \"done\" || stockSignature(live) !== i.basis || planSignature(readPlan(live)) !== i.expected)"
  ]],
  [6944, 1, [
    "    const expected = stockSignature(w);"
  ]],
  [6951, 1, [
    "          if (!snap.exists() || snap.data().currentStep !== \"done\" || stockSignature(snap.data()) !== expected)"
  ]],
  [6965, 0, [
    "    if (staleEntry(wip, (planned ? planShipData : shipData)[wip.id]))",
    "      return ctx.showToast(\"입력 후 LOT 또는 재고가 변경되었습니다. 입력을 초기화하고 다시 확인해주세요.\", \"error\");",
    "    const expectedStock = stockSignature(wip);"
  ]],
  [7000, 2, [
    "          const hid = shipmentId();"
  ]],
  [7003, 1, [
    "          let committedWip;"
  ]],
  [7018, 1, [
    "            if (stockSignature(live) !== expectedStock || !Number.isSafeInteger(liveQty) || safeQty > liveQty) {"
  ]],
  [7020, 1, [
    "                `LOT, 재고 또는 출고지시가 변경되어 중단했습니다. 현재고 ${liveQty}EA와 최근 출고이력을 확인해주세요.`"
  ]],
  [7097, 1, [
    "              transaction.update(wipRef, {qty:remainQty, shippingRevision:hid, ...(livePlan ? {shippingPlan:remainingPlanQty > 0 ? {...livePlan,qty:remainingPlanQty,updatedAt:curTime} : null} : {})});"
  ]],
  [7099, 0, [
    "            committedWip = {...live, id:wip.id};"
  ]],
  [7107, 1, [
    "          const { shippingPlan: _internalPlan, ...shipmentWip } = committedWip;"
  ]],
  [7114, 1, [
    "              details: committedWip.details ? \"이력포함출고\" : \"일반출고\","
  ]],
  [7136, 1, [
    "    if (selected.length > batchLimit) return ctx.showToast(\"한 번에 최대 200 LOT까지 처리할 수 있습니다.\", \"error\");",
    "    if (new Set(selected.map(w => w.id)).size !== selected.length || selected.some(w => staleEntry(w,planShipData[w.id])))",
    "      return ctx.showToast(\"중복 LOT 또는 변경된 출고 정보가 있습니다. 해당 LOT를 다시 확인해주세요.\", \"error\");"
  ]],
  [7139, 1, [
    "      return { w, plan, basis:stockSignature(w), qty: Number(planShipData[w.id]?.qty ?? Math.min(Number(w.qty), Number(plan?.qty || 0))) };"
  ]],
  [7152, 1, [
    "        const ids = items.map((i,index)=>shipmentId()+String(index).padStart(3,\"0\"));",
    "        let committedLots;"
  ]],
  [7159, 1, [
    "            if (!live || live.currentStep!==\"done\" || !Number.isSafeInteger(liveQty) || stockSignature(live)!==item.basis || item.qty>liveQty || item.qty>Number(livePlan?.qty||0))"
  ]],
  [7232, 1, [
    "              transaction.update(wipRef, { qty:remainQty, shippingRevision:hid, shippingPlan:remainingPlanQty > 0 ? {...livePlan,qty:remainingPlanQty,updatedAt:curTime} : null });"
  ]],
  [7235, 0, [
    "          committedLots=validated.map(({item,live})=>({w:{...live,id:item.w.id},qty:item.qty}));"
  ]],
  [7239, 1, [
    "        committedLots.forEach(({w,qty})=>{"
  ]],
  [7308, 1, [
    "          const data=planShipData[w.id]||{basis:stockSignature(w)}, available=Math.min(Number(w.qty),Number(p.qty));"
  ]],
  [7313, 1, [
    "              {group.length>batchLimit && <>",
    "                <span className=\"text-sm\">한 번에 {batchLimit} LOT까지 출고할 수 있습니다. 나머지는 대기 목록에서 다시 선택해주세요.</span>",
    "                <button type=\"button\" disabled={batchRunning} onClick={()=>setBatchExcluded(prev=>pickFirst(group,prev))} className=\"border border-indigo-400 bg-white text-indigo-700 rounded px-3 py-2\">앞 {batchLimit} LOT만 선택</button>",
    "              </>}",
    "              <button type=\"button\" data-testid=\"batch-ship\" disabled={!picked.length||picked.length>batchLimit||shippingIds.length>0||batchRunning} onClick={()=>handleBatchShip(group)} className=\"bg-indigo-600 text-white px-4 py-2 rounded font-bold disabled:opacity-50\">일괄 출고 · {picked.length} LOT / {pickedQty} EA</button>"
  ]],
  [7318, 2, [
    "              {staleEntry(w,data) && <button type=\"button\" onClick={()=>clearDraft(setPlanShipData,w.id)} className=\"text-red-700 font-bold\">재고 또는 지시 변경 · 입력 초기화</button>}",
    "              <label className=\"text-xs\">실제 출고량<input type=\"number\" min=\"1\" max={available} value={data.qty??available} onChange={e=>setPlanShipData(prev=>({...prev,[w.id]:{...data,qty:e.target.value}}))} className=\"block w-24 border rounded p-2\"/></label>",
    "              <label className=\"text-xs\">담당자<input placeholder=\"담당자\" value={data.operator||batchOperator} onChange={e=>setPlanShipData(prev=>({...prev,[w.id]:{...data,operator:e.target.value}}))} className=\"block w-28 border rounded p-2\"/></label>"
  ]],
  [7350, 1, [
    "                const d = shipData[w.id] || {basis:stockSignature(w)};"
  ]],
  [7359, 0, [
    "  {staleEntry(w,d)&&<button type=\"button\" onClick={()=>clearDraft(setShipData,w.id)} className=\"text-red-700 font-bold\">재고 또는 지시 변경 · 입력 초기화</button>}"
  ]],
  [7499, 0, [
    "  const traceStages = [\"step1\", \"step2\", \"step3\", \"step4\", \"step5\", \"step5_shrink\", \"step6\", \"step7\", \"step7_drying\", \"step8\", \"done\"];"
  ]],
  [7503, 1, [
    "    setEditData({ ...res.data, correctionReason: \"\" }); setEditingId(res.data.id);"
  ]],
  [7508, 0, [
    "    const reason = String(editData.correctionReason || \"\").replace(/\\s+/g, \" \").trim();",
    "    const qty = Number(editData.qty);",
    "    if (editData.qty == null || String(editData.qty).trim() === \"\" || !Number.isSafeInteger(qty) || qty < 0) {",
    "      return ctx.showToast(\"수량은 0 이상의 정수로 입력하세요.\", \"error\");",
    "    }"
  ]],
  [7509, 1, [
    "      const saved = await runTransaction(db, async transaction => {"
  ]],
  [7515, 1, [
    "        for (const key of [\"qty\", \"currentStep\", \"details\", \"type\", \"height\", \"mixLot\", \"packLot\", \"labelPrintJobId\"]) {"
  ]],
  [7520, 1, [
    "        const update = {};",
    "        const changes = [];",
    "        const qtyChanged = Number(current.qty) !== qty;",
    "        const now = getKST();"
  ]],
  [7525, 1, [
    "          const target = editData.currentStep || current.currentStep;",
    "          if (qtyChanged || target !== current.currentStep) {",
    "            await ensureWipUnlinked(transaction, res.data.id, current, target);",
    "            if (current.currentStep === \"done\") throw new Error(\"완제품은 완제품 재고 보정에서 수정하세요.\");",
    "            if (target !== current.currentStep) {",
    "              if (traceStages.indexOf(target) < 0 || traceStages.indexOf(target) >= traceStages.indexOf(current.currentStep)) {",
    "                throw new Error(\"공정은 이전 단계로만 되돌릴 수 있습니다. 다음 단계 이동은 해당 공정에서 처리하세요.\");",
    "              }",
    "              update.currentStep = target;",
    "              changes.push(`${getCurrentProcessLabel(current.currentStep)} → ${getCurrentProcessLabel(target)}`);",
    "            }",
    "            if (qtyChanged && [\"step1\", \"step2\"].includes(current.currentStep)) {",
    "              update.weight = getPowderWeightKg(current, qty).toFixed(3);",
    "            }",
    "          }",
    "        }",
    "        if (!reason || reason.length > 250) throw new Error(\"보정 사유 또는 추가 기록을 250자 이내로 입력하세요.\");",
    "        if (qtyChanged) {",
    "          update.qty = qty;",
    "          update.lastQtyCorrection = { before: Number(current.qty), after: qty, reason, correctedAt: now, correctedBy: \"MASTER\" };",
    "          changes.push(`${current.qty}EA → ${qty}EA`);"
  ]],
  [7527, 1, [
    "        const note = changes.length ? `관리자 보정] ${changes.join(\" · \")} | 사유:` : \"관리자 추가기록] \";",
    "        update.details = `${current.details || \"\"}\\n[${now}] [${note}${reason}`;"
  ]],
  [7529, 0, [
    "        return { ...current, ...update, id: res.data.id };"
  ]],
  [7531, 1, [
    "      setResults(results.map((r) => r.collection === res.collection && r.data.id === res.data.id ? { ...r, data: saved } : r ));"
  ]],
  [7550, 0, [
    "              const live = snapshot.data();",
    "              if ([\"qty\", \"currentStep\", \"details\", \"mixLot\", \"packLot\", \"labelPrintJobId\"].some(key => (live[key] ?? \"\") !== (res.data[key] ?? \"\"))) {",
    "                throw new Error(\"삭제 확인 중 로트가 변경되었습니다. 다시 검색해주세요.\");",
    "              }",
    "              await ensureWipUnlinked(transaction, res.data.id, live, \"delete\");",
    "              if (live.currentStep !== \"step1\") throw new Error(\"원재료 창고 이후의 작업은 삭제할 수 없습니다. 보정 사유와 함께 수정하세요.\");"
  ]],
  [7557, 1, [
    "        } catch (error) { ctx.showToast(error.message || \"삭제 실패\", \"error\"); }"
  ]],
  [7606, 3, [
    "                        <label className=\"flex items-center\"><strong className=\"w-24 text-slate-800\">현재 수량</strong><input type=\"number\" min=\"0\" step=\"1\" disabled={result.data.currentStep === \"done\"} value={editData.qty ?? \"\"} onChange={e => setEditData({ ...editData, qty: e.target.value })} className=\"border border-orange-300 rounded p-1.5 w-32 font-bold\" /></label>",
    "                        {result.collection === \"wipList\" && <label className=\"flex items-center\"><strong className=\"w-24 text-slate-800\">진행 상태</strong>",
    "                          <select className=\"border border-orange-300 rounded p-1.5 font-bold\" value={editData.currentStep || \"\"} onChange={e=>setEditData({ ...editData, currentStep:e.target.value })}>",
    "                            <option value={result.data.currentStep}>{getCurrentProcessLabel(result.data.currentStep)}</option>",
    "                            {result.data.currentStep !== \"done\" && !String(result.data.id).startsWith(\"T123_\") && traceStages.filter((step,i) => i < traceStages.indexOf(result.data.currentStep) && step !== \"step7_drying\").map(step =>",
    "                              <option key={step} value={step}>↩ {getCurrentProcessLabel(step)}</option>)}",
    "                          </select>",
    "                        </label>}",
    "                        <p className=\"text-amber-900\">장비·측정 대기열에 연결된 로트는 수량과 공정을 바꿀 수 없습니다. 보정 내용은 기존 기록 끝에 추가됩니다.</p>",
    "                        <label className=\"flex items-start\"><strong className=\"w-24 text-slate-800\">누적 기록</strong><textarea readOnly value={result.data.details || \"\"} className=\"border rounded p-2 flex-1 h-32 text-xs bg-slate-50 whitespace-pre-wrap\" /></label>",
    "                        <label className=\"flex items-start\"><strong className=\"w-24 text-slate-800\">보정 사유</strong><textarea required maxLength={250} placeholder=\"보정 사유 또는 추가 기록\" value={editData.correctionReason || \"\"} onChange={e => setEditData({ ...editData, correctionReason:e.target.value })} className=\"border border-orange-300 rounded p-2 flex-1 h-20 text-sm\" /></label>"
  ]],
];

function applyProductionSafety(input) {
  const normalized = input.replace(/\r\n/g, "\n");
  if (digest(normalized) === after) return input;
  if (digest(normalized) !== before) {
    throw Error("MES source changed since validation. Rebase the safety patch and re-run tests.");
  }
  const lines = normalized.split("\n");
  for (const [start, count, replacement] of updates.slice().reverse()) {
    lines.splice(start, count, ...replacement);
  }
  const result = lines.join("\n");
  if (digest(result) !== after) throw Error("MES integration checksum mismatch");
  return input.includes("\r\n") ? result.replace(/\n/g, "\r\n") : result;
}

module.exports = { applyProductionSafety };
if (require.main === module) {
  const file = path.resolve(__dirname, "../src/App.js");
  const initial = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  if (process.argv.includes("--prepare") && ![before,after].includes(digest(initial))) {
    const cwd = path.dirname(path.dirname(file));
    const { execFileSync } = require("node:child_process");
    const steps = require("../package.json").scripts["prepare:base"].split(" && ");
    for (const step of steps) {
      if (!/^node tools\/apply-[a-z0-9-]+\.cjs$/.test(step)) throw Error("Unexpected build step");
      execFileSync(process.execPath, [step.slice(5)], {cwd, stdio: "inherit", windowsHide: true});
    }
  }
  const current = fs.readFileSync(file, "utf8");
  const next = applyProductionSafety(current);
  if (next !== current) fs.writeFileSync(file, next);
}
