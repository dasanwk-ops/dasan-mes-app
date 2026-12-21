// Run: node --test tools/test-heat-completion.cjs
// Execute the real completion handler with an in-memory transaction; no production access.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { applyFurnaceSplit } = require('./apply-furnace-split.cjs');
const {applyPartialHeat}=require('./apply-partial-heat.cjs');
const source = applyPartialHeat(applyFurnaceSplit(fs.readFileSync(path.join(__dirname, '../src/App.js'), 'utf8')));
const packagingCode = fs.readFileSync(path.join(__dirname, '../src/packagingLot.js'), 'utf8')
  .replaceAll('export const ', 'const ');
function section(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Missing source section: ${start}`);
  return source.slice(from, to);
}
const stateCode = section('const HEAT_FURNACE_IDS =', 'const DEFAULT_DRYING_ROOM =');
const handlerCode = section('  const handleFurnaceInfo = async', '\n  const renderFurnace =');
const clone = value => JSON.parse(JSON.stringify(value));
const sorted = value => Array.isArray(value) ? value.map(sorted)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]))
    : value;
const baseFurnace = () => sorted({
  isHeating: true, temp: '1050', operator: 'tester', memo: '',
  startedAt: '2026-09-23 08:00:00',
  slotData: {
    L1: { wipId: 'w1', mixLot: 'TEST-LOT', type: '3Y', height: '20', qty: 4 },
    R1: { wipId: 'w1', mixLot: 'TEST-LOT', type: '3Y', height: '20', qty: 6 },
  },
});

function setup({ live = baseFurnace(), screen = live, wip, desks = {}, legacy = false, fid = "1",
  reviewPartial = false, failCommit = false, retryOnce = false, otherFurnace = { isHeating: true, memo: 'Keep other furnace', slotData: {} },
  otherWips = [], extraEquipment = {} } = {}) {
  const otherFid = String(fid) === '2' ? '1' : '2';
  let data = {
    'equipment/furnaces': { [fid]: clone(live), [otherFid]: clone(otherFurnace), ...clone(extraEquipment) },
    'equipment/shrinkDesks': clone(desks),
  };
  if (wip !== null) data['wipList/w1'] = wip || {
    id: 'w1', mixLot: 'TEST-LOT', currentStep: 'step5', qty: 10, details: 'Prior history',
    heatTreatmentHistory: [{ furnaceId: '2', completedAt: 'prior cycle' }],
  };
  for (const record of otherWips) data[`wipList/${record.id}`] = clone(record);
  const alerts = [], logs = [], questions = [];
  let commits = 0, autoId = 0;
  const refPath = ref => typeof ref === 'string' ? ref : ref.path;
  const context = vm.createContext({
    getFirestore: () => ({}),
    getDocRef: (collection, id) => `${collection}/${id}`,
    getColRef: collection => collection,
    doc: collection => { const id = `auto-${++autoId}`; return { id, path: `${collection}/${id}` }; },
    getKST: () => '2026-09-23 12:00:00',
    cloneDeep: clone,
    getFurnaceSlotLabel: slot => slot,
    furnaces: clone(data['equipment/furnaces']),
    wipList: Object.values(data).filter(value => value.id),
    setAlertModal: alert => alerts.push(alert),
    ctx: { showToast: () => {}, ...(reviewPartial ? {showConfirm:(text,confirm)=>questions.push({text,confirm})} : {}) },
    console: { error: () => {} },
    logProcessToGoogleSheet: async (...args) => logs.push(args),
    runTransaction: async (_db, callback) => {
      let writes, result, snapshot;
      for (let attempt = 0; ; attempt++) {
        assert.ok(attempt < 5, 'Exceeded simulated transaction retries');
        snapshot = data;
        writes = [];
        result = await callback({
        get: async ref => {
          assert.equal(writes.length, 0, 'All reads precede writes');
          const value = snapshot[refPath(ref)];
          return { ref, exists: () => value !== undefined, data: () => clone(value) };
        },
        update: (ref, value) => writes.push(['update', refPath(ref), clone(value)]),
        set: (ref, value) => writes.push(['set', refPath(ref), clone(value)]),
        });
        // Both completions read the shared equipment documents. Retry if either committed meanwhile.
        if (snapshot === data && !(retryOnce && attempt === 0)) break;
      }
      if (failCommit) throw new Error('Simulated atomic commit failure');
      const next = clone(data);
      for (const [kind, ref, value] of writes) {
        if (kind === 'update') assert.ok(next[ref], 'Cannot update missing WIP');
        next[ref] = kind === 'update' ? { ...next[ref], ...value } : value;
      }
      data = next;
      commits++;
      return result;
    },
  });
  vm.runInContext(packagingCode + '\n' + stateCode, context);
  context.screen = clone(screen);
  context.fid = fid;
  vm.runInContext('furnaces[fid] = { ...DEFAULT_FURNACES[fid], ...screen };', context);
  const handler = legacy ? handlerCode.replace(
    'getFurnaceComparisonKey(fid, liveFurnace) !== getFurnaceComparisonKey(fid, f)',
    'JSON.stringify(liveFurnace) !== JSON.stringify(f)'
  ) : handlerCode;
  vm.runInContext(`${handler}\nthis.complete = toggleHeating; this.info = handleFurnaceInfo;`, context);
  return { complete: (id = fid) => context.complete(id), alerts, logs,
    questions, changeWip:fn=>fn(data["wipList/w1"]),
    memo: (id, value) => context.info(id, 'memo', value),
    undo: (request, admin = true, uid = 'test-admin') => context.undoHeatStart(request, admin, uid),
    review: fid => ({fid, screen:clone(data['equipment/furnaces'][fid]),confirmed:true,actor:'test',reason:'mistaken start before firing',
      reviewed:Object.fromEntries(Object.entries(data).filter(([k])=>k.startsWith('wipList/')).map(([,w])=>[w.id,context.heatReviewKey(w)]))}),
    refresh: () => { context.furnaces = clone(data['equipment/furnaces']); context.wipList = clone(Object.values(data).filter(v=>v.id)); },
    // Simulate the local tablet reloading a changed equipment document after the first commit.
    resyncFurnace: (id, edit) => {
      edit(data['equipment/furnaces'][id]);
      context.furnaces[id] = clone(data['equipment/furnaces'][id]);
    },
    data: () => clone(data), commits: () => commits, otherFurnace, otherFid };
}

test('reproduces the old false conflict with Firestore-sorted keys', async () => {
  const h = setup({ legacy: true });
  const before = h.data();
  await h.complete();
  assert.match(h.alerts.at(-1).message, /전기로 데이터가 변경/);
  assert.equal(h.commits(), 0);
  assert.deepEqual(h.data(), before);
});

test('completes equivalent state, preserves history/quantity, and blocks repeat completion', async () => {
  const h = setup();
  await h.complete();
  const data = h.data();
  assert.equal(h.alerts.at(-1).type, 'success');
  assert.equal(data['wipList/w1'].currentStep, 'step5_shrink');
  assert.equal(data['wipList/w1'].qty, 10);
  assert.equal(data['wipList/w1'].heatTreatmentHistory.length, 2);
  assert.equal(data['wipList/w1'].heatTreatmentHistory[1].startedAt, '2026-09-23 08:00:00');
  assert.equal(data['equipment/shrinkDesks'][1].slotData.L1.qty, 4);
  assert.equal(data['equipment/shrinkDesks'][1].slotData.R1.qty, 6);
  assert.deepEqual(data['equipment/furnaces'][1].slotData, {});
  assert.equal(data['equipment/furnaces'][1].isHeating, false);
  assert.deepEqual(data['equipment/furnaces'][2], h.otherFurnace);
  assert.equal(h.logs.length, 1);
  await h.complete();
  assert.equal(h.alerts.at(-1).type, 'error');
  assert.equal(h.commits(), 1);
  assert.equal(h.logs.length, 1);
  assert.deepEqual(h.data(), data);
});

test('accepts nested key order differences and screen-only default values', async () => {
  const live = baseFurnace();
  delete live.memo;
  delete live.temp;
  const screen = clone(live);
  screen.slotData = Object.fromEntries(Object.entries(screen.slotData).reverse().map(
    ([key, value]) => [key, Object.fromEntries(Object.entries(value).reverse())]
  ));
  const h = setup({ live, screen });
  await h.complete();
  assert.equal(h.alerts.at(-1).type, 'success');
});

test('queues the completed load without overwriting an active measurement batch', async () => {
  const active = { batchId: 'active', step: 2, slotData: { L2: { wipId: 'older', qty: 2 } },
    queue: [{ batchId: 'waiting', slotData: { R2: { wipId: 'queued', qty: 3 } } }] };
  const h = setup({ desks: { 1: active } });
  await h.complete();
  const desk = h.data()['equipment/shrinkDesks'][1];
  assert.deepEqual(desk.slotData, active.slotData);
  assert.equal(desk.batchId, 'active');
  assert.deepEqual(desk.queue[0], active.queue[0]);
  assert.equal(desk.queue.length, 2);
  assert.equal(desk.queue[1].slotData.L1.qty + desk.queue[1].slotData.R1.qty, 10);
});

for (const [label, change] of Object.entries({
  stopped: f => { f.isHeating = false; },
  quantity: f => { f.slotData.L1.qty = 5; },
  wip: f => { f.slotData.L1.wipId = 'other'; },
  slot: f => { f.slotData.L2 = f.slotData.L1; delete f.slotData.L1; },
  startTime: f => { f.startedAt = '2026-09-23 09:00:00'; },
  temperature: f => { f.temp = '1100'; },
  operator: f => { f.operator = 'other'; },
  memo: f => { f.memo = 'Changed'; },
  extraField: f => { f.revision = 1; },
})) {
  test(`rejects actual furnace change: ${label}`, async () => {
    const screen = baseFurnace(), live = clone(screen);
    change(live);
    const h = setup({ live, screen }), before = h.data();
    await h.complete();
    assert.match(h.alerts.at(-1).message, /전기로 데이터가 변경/);
    assert.equal(h.commits(), 0);
    assert.deepEqual(h.data(), before);
    assert.equal(h.logs.length, 0);
  });
}

for (const [label, wip] of Object.entries({
  missing: null,
  moved: { id: 'w1', currentStep: 'step5_shrink', qty: 10 },
  partial: { id: 'w1', currentStep: 'step5', qty: 20 },
})) {
  test(`retains WIP protection: ${label}`, async () => {
    const h = setup({ wip }), before = h.data();
    await h.complete();
    assert.equal(h.alerts.at(-1).type, 'error');
    assert.equal(h.commits(), 0);
    assert.deepEqual(h.data(), before);
    assert.equal(h.logs.length, 0);
  });
}


test('lab single chamber preserves quantity/history and uses a separate measurement desk', async () => {
  const live = baseFurnace();
  live.slotData = { SINGLE: { ...live.slotData.L1, qty: 10 } };
  const productionDesk = { batchId: 'production', step: 2, slotData: { L1: { wipId: 'other', qty: 28 } } };
  const h = setup({ fid: 'lab', live, desks: { 1: productionDesk } });
  await h.complete();
  assert.equal(h.alerts.at(-1).type, 'success');
  const data = h.data();
  assert.deepEqual(data['equipment/shrinkDesks'][1], productionDesk);
  assert.equal(data['equipment/shrinkDesks'].lab.slotData.SINGLE.qty, 10);
  assert.deepEqual(Object.keys(data['equipment/shrinkDesks'].lab.slotData), ['SINGLE']);
  assert.equal(data['wipList/w1'].qty, 10);
  assert.equal(data['wipList/w1'].heatTreatmentHistory.length, 2);
  assert.equal(data['wipList/w1'].heatTreatmentHistory[1].furnaceId, 'lab');
  assert.match(data['wipList/w1'].details, /실험로 단일 공간/);
  assert.equal(data['equipment/furnaces'].lab.isHeating, false);
  assert.deepEqual(data['equipment/furnaces'][2], h.otherFurnace);
  await h.complete();
  assert.equal(h.commits(), 1);
});

test('lab assignments are deducted from the waiting quantity', () => {
  const code = section('  const getRemainingQty =', '  const handleSlotClick =');
  const context = vm.createContext({
    wipList: [{id:'w1',qty:12}],
    furnaces: {1:{slotData:{L1:{wipId:'w1',qty:4}}},lab:{slotData:{SINGLE:{wipId:'w1',qty:6}}}},
  });
  vm.runInContext(stateCode + code + '; this.remaining = getRemainingQty("w1");',context);
  assert.equal(context.remaining, 2);
});

for (const qty of [11, 0, 1.5]) {
  test(`lab rejects invalid capacity ${qty} before completion without changing any history`, async () => {
    const live = { ...baseFurnace(), slotData: { SINGLE: { wipId: 'w1', qty } } };
    const h = setup({ fid: 'lab', live });
    const before = h.data();
    await h.complete();
    assert.match(h.alerts.at(-1).message, /최대 10개/);
    assert.deepEqual(h.data(), before);
    assert.equal(h.logs.length, 0);
  });
}

test('lab refuses starting an oversized load even if saved data bypassed the form', async () => {
  const h = setup({ fid: 'lab', live: { ...baseFurnace(), isHeating: false, slotData: { SINGLE: { wipId: 'w1', qty: 11 } } } });
  await h.complete();
  assert.equal(h.commits(), 0);
  assert.match(h.alerts.at(-1).message, /최대 10개/);
});

for (const [name, slotData] of [
  ['aggregate capacity', { SINGLE: {wipId:'w1',qty:6}, LAB_w2: {wipId:'w2',qty:5} }],
  ['duplicate lot', { SINGLE: {wipId:'w1',qty:2}, LAB_w1: {wipId:'w1',qty:3} }],
]) test(`lab rejects invalid multi-lot ${name} without modifying histories`, async () => {
  for (const isHeating of [false, true]) {
    const h = setup({fid:'lab',live:{...baseFurnace(),isHeating,slotData}});
    const before = h.data();
    await h.complete();
    assert.equal(h.commits(),0);
    assert.match(h.alerts.at(-1).message,/최대 10개/);
    assert.deepEqual(h.data(),before);
    assert.equal(h.logs.length,0);
  }
});

test('powder plans use ordinary allowances for included specimens and product-only powder otherwise', () => {
  const context = vm.createContext({});
  vm.runInContext(stateCode + '\nthis.powder = getPowderWeightKg; this.orderPowder = getOrderPowderWeightKg;', context);
  assert.equal(context.powder({ singleWeight: 628, qty: 10, isExperimental: true, includeShrinkageSpecimen: false, specimenPowderG: 200 }), 6.28);
  assert.ok(Math.abs(context.powder({ singleWeight: 628, qty: 10, isExperimental: true, includeShrinkageSpecimen: true, specimenPowderG: 200 }) - 6.5428) < 1e-9);
  assert.ok(Math.abs(context.powder({ singleWeight: 628, qty: 10 }) - 6.5428) < 1e-9);
  assert.equal(context.powder({ singleWeight: 628, qty: 0, isExperimental: true, includeShrinkageSpecimen: true, specimenPowderG: 200 }), 0);
  assert.ok(Math.abs(context.orderPowder({ singleWeight: 628, qty: 20, isExperimental: true, includeShrinkageSpecimen: true, specimenPowderG: 200 }) - 12.8856) < 1e-9);
});


test('specimen-included experiments match ordinary powder for all quantities and ignore obsolete custom amounts', () => {
  const context = vm.createContext({});
  vm.runInContext(stateCode + '\nthis.powder = getPowderWeightKg; this.orderPowder = getOrderPowderWeightKg;', context);
  for (const qty of [0, 1, 4, 10, 20]) for (const singleWeight of [502, 628, 650]) {
    const normal = {qty,singleWeight};
    const experimental = {...normal,isExperimental:true,includeShrinkageSpecimen:true,specimenPowderG:999};
    assert.equal(context.powder(experimental),context.powder(normal));
    assert.equal(context.orderPowder(experimental),context.orderPowder(normal));
    assert.equal(context.powder({...experimental,includeShrinkageSpecimen:false}),singleWeight*qty/1000);
  }
  assert.ok(Math.abs(context.powder({qty:4,singleWeight:650,isExperimental:true,includeShrinkageSpecimen:true}) - 2.826) < 1e-9);
});

const positionParent = qty => ({
  id: 'w1', mixLot: 'MIX-261204-100-A', originalLot: 'MIX-261204-100',
  productionLot: 'MIX-261204-100-A',
  currentStep: 'step5', qty, type: '345 BL3', height: '25', orderId: 'order-1',
  materials: [{ lot: 'POWDER-1', quantity: 10 }], details: 'Prior production history',
  heatTreatmentHistory: [{ furnaceId: '2', completedAt: '2026-12-01 10:00:00' }],
  shrinkageHistory: [{ shrinkageRate: '20.00', completedAt: '2026-12-02 09:00:00' }],
  packLot: 'F261201001', packLotCreatedAt: '2026-12-01 10:00:00',
  labelPrintedAt: '2026-12-02 10:00:00', labelPrintedPackLot: 'F261201001',
  labelPrintHistory: [{ jobId: 'previous-print', lotNumber: 'F261201001' }],
});
const positionLoad = (entries, flagged = true) => ({
  ...baseFurnace(),
  slotData: Object.fromEntries(entries.map(([slotId, qty, separate = flagged]) => [slotId, {
    wipId: 'w1', mixLot: 'MIX-261204-100-A', type: '345 BL3', height: '25', qty,
    ...(separate ? { separateHeatLot: true } : {}),
  }])),
});
const resultingWips = data => Object.entries(data).filter(([key]) => key.startsWith('wipList/'))
  .map(([key, value]) => ({ documentId: key.slice('wipList/'.length), ...value }));

function assertSplitLineage(child, parent) {
  assert.equal(child.currentStep, 'step5_shrink');
  assert.equal(child.originalLot, child.heatPositionLot ? child.mixLot : parent.originalLot);
  assert.equal(child.productionLot, child.heatPositionLot ? child.mixLot : parent.productionLot);
  if (child.heatPositionLot) {
    assert.equal(child.heatPositionLot.sourceMixLot, parent.mixLot);
    assert.ok(child.details.includes(parent.mixLot));
  }
  assert.equal(child.orderId, parent.orderId);
  assert.deepEqual(child.materials, parent.materials);
  assert.deepEqual(child.shrinkageHistory, parent.shrinkageHistory);
  assert.deepEqual(child.heatTreatmentHistory.slice(0, -1), parent.heatTreatmentHistory);
  assert.ok(child.details.startsWith(parent.details));
  assert.equal(child.packLot, undefined);
  assert.equal(child.labelPrintedAt, undefined);
  assert.equal(child.labelPrintedPackLot, undefined);
  assert.equal(child.labelPrintHistory, undefined);
  assert.equal(child.packagingLotLineage.at(-1).sourceWipId, 'w1');
  assert.equal(child.packagingLotLineage.at(-1).packLot, parent.packLot);
  assert.deepEqual(child.packagingLotLineage.at(-1).labelPrintHistory, parent.labelPrintHistory);
}

for (const fid of ['1', '2']) test(`furnace ${fid} keeps all four marked edge positions as independent LOTs with conserved lineage`, async () => {
  const entries = [['L1', 4], ['R1', 6], ['L6', 7], ['R6', 3]];
  const parent = positionParent(20), live = positionLoad(entries);
  const h = setup({ fid, live, wip: parent });
  await h.complete();
  assert.equal(h.alerts.at(-1).type, 'success');
  const data = h.data(), children = resultingWips(data), desk = data['equipment/shrinkDesks'][fid];
  assert.equal(children.length, 4);
  assert.equal(new Set(children.map(child => child.documentId)).size, 4);
  assert.equal(children.reduce((sum, child) => sum + child.qty, 0), parent.qty);
  assert.ok(children.some(child => child.documentId === 'w1'), 'One position reuses the original reference');
  assert.equal(new Set(Object.values(desk.slotData).map(slot => slot.wipId)).size, 4);
  assert.deepEqual(data['equipment/furnaces'][h.otherFid], h.otherFurnace);
  assert.deepEqual(data['equipment/furnaces'][fid].slotData, {});
  for (const [slotId, qty] of entries) {
    const child = children.find(value => value.mixLot === `${parent.mixLot}-H${fid}-${slotId}`);
    assert.ok(child, `${fid}/${slotId} has a separate named LOT`);
    assert.equal(child.id, child.documentId);
    assert.equal(child.qty, qty);
    assert.deepEqual(child.heatPositionLot, {
      sourceMixLot: parent.mixLot, sourceWipId: 'w1', furnaceId: fid, slotId,
    });
    assert.deepEqual(child.furnaceSlots.map(slot => [String(slot.furnaceId), slot.slotId, slot.qty]), [[fid, slotId, qty]]);
    assert.deepEqual(child.heatTreatmentHistory.at(-1).slots, child.furnaceSlots);
    assertSplitLineage(child, parent);
    assert.equal(desk.slotData[slotId].wipId, child.documentId);
    assert.equal(desk.slotData[slotId].mixLot, child.mixLot);
    assert.equal(desk.slotData[slotId].qty, qty);
    assert.equal(desk.slotData[slotId].furnaceSlotId, slotId);
    const log = h.logs.find(args => args[1].id === child.documentId);
    assert.ok(log, 'Each committed child produces its own process log');
    assert.equal(log[1].mixLot, child.mixLot);
    assert.equal(log[1].qty, qty);
  }
  assert.equal(h.logs.length, 4);
  await h.complete();
  assert.equal(h.commits(), 1);
  assert.equal(h.logs.length, 4);
  assert.deepEqual(h.data(), data, 'Repeated completion cannot create additional children');
});

test('marked edge positions stay separate while ordinary positions retain the original WIP and MIX', async () => {
  const parent = positionParent(20);
  const live = positionLoad([['L1', 4], ['R1', 6], ['L2', 3, false], ['R2', 7, false]]);
  const h = setup({ live, wip: parent });
  await h.complete();
  assert.equal(h.alerts.at(-1).type, 'success');
  const data = h.data(), children = resultingWips(data), regular = data['wipList/w1'];
  assert.equal(children.length, 3);
  assert.equal(regular.mixLot, parent.mixLot);
  assert.equal(regular.qty, 10);
  assert.equal(regular.heatPositionLot, undefined);
  assert.deepEqual(regular.furnaceSlots.map(slot => slot.slotId).sort(), ['L2', 'R2']);
  assert.equal(data['equipment/shrinkDesks'][1].slotData.L2.wipId, 'w1');
  assert.equal(data['equipment/shrinkDesks'][1].slotData.R2.wipId, 'w1');
  for (const slotId of ['L1', 'R1']) {
    const slot = data['equipment/shrinkDesks'][1].slotData[slotId];
    assert.notEqual(slot.wipId, 'w1');
    assert.equal(data[`wipList/${slot.wipId}`].mixLot, `${parent.mixLot}-H1-${slotId}`);
  }
  children.forEach(child => assertSplitLineage(child, parent));
  assert.equal(children.reduce((sum, child) => sum + child.qty, 0), 20);
  assert.equal(h.logs.length, 3);
});

test('legacy edge slots without the new flag retain one original LOT and issued packaging identity', async () => {
  const parent = positionParent(10), live = positionLoad([['L1', 4], ['R1', 6]], false);
  const h = setup({ live, wip: parent });
  await h.complete();
  assert.equal(h.alerts.at(-1).type, 'success');
  const data = h.data(), children = resultingWips(data);
  assert.equal(children.length, 1);
  assert.equal(children[0].documentId, 'w1');
  assert.equal(children[0].mixLot, parent.mixLot);
  assert.equal(children[0].qty, 10);
  assert.equal(children[0].heatPositionLot, undefined);
  assert.equal(children[0].packLot, parent.packLot);
  assert.deepEqual(children[0].labelPrintHistory, parent.labelPrintHistory);
  assert.deepEqual(children[0].furnaceSlots.map(slot => slot.slotId).sort(), ['L1', 'R1']);
  assert.equal(h.logs.length, 1);
});

for (const [fid, entries] of [['1', [['L2', 4], ['R2', 6]]], ['lab', [['SINGLE', 10]]]]) {
  test(`separate flag does not alter unsupported positions in ${fid}`, async () => {
    const parent = positionParent(10), h = setup({ fid, live: positionLoad(entries), wip: parent });
    await h.complete();
    assert.equal(h.alerts.at(-1).type, 'success');
    const children = resultingWips(h.data());
    assert.equal(children.length, 1);
    assert.equal(children[0].documentId, 'w1');
    assert.equal(children[0].mixLot, parent.mixLot);
    assert.equal(children[0].heatPositionLot, undefined);
    assert.equal(children[0].packLot, parent.packLot);
    assert.equal(h.logs.length, 1);
  });
}

test('marked positions still reject incomplete allocation without changing source WIP, equipment or histories', async () => {
  const h = setup({ live: positionLoad([['L1', 4], ['R1', 6]]), wip: positionParent(20) });
  const before = h.data();
  await h.complete();
  assert.equal(h.alerts.at(-1).type, 'error');
  assert.equal(h.commits(), 0);
  assert.deepEqual(h.data(), before);
  assert.equal(h.logs.length, 0);
});

test('marked positions reject a changed source MIX before any child or log is created', async () => {
  const h = setup({ live: positionLoad([['L1', 4], ['R1', 6]]),
    wip: { ...positionParent(10), mixLot: 'MIX-261204-CHANGED' } });
  const before = h.data();
  await h.complete();
  assert.equal(h.alerts.at(-1).type, 'error');
  assert.equal(h.commits(), 0);
  assert.deepEqual(h.data(), before);
  assert.equal(h.logs.length, 0);
});

test('failed position split is atomic and never sends child logs', async () => {
  const h = setup({ live: positionLoad([['L1', 4], ['R1', 6]]), wip: positionParent(10), failCommit: true });
  const before = h.data();
  await h.complete();
  assert.equal(h.alerts.at(-1).type, 'error');
  assert.equal(h.commits(), 0);
  assert.deepEqual(h.data(), before);
  assert.equal(h.logs.length, 0);
});

test('retried position split emits only committed children and preserves existing active and queued measurements', async () => {
  const active = { batchId: 'active', step: 2, slotData: { L2: { wipId: 'older', qty: 2 } },
    queue: [{ batchId: 'waiting', step: 1, slotData: { R2: { wipId: 'queued', qty: 3 } } }] };
  const h = setup({ live: positionLoad([['L1', 4], ['R1', 6]]), wip: positionParent(10), desks: { 1: active }, retryOnce: true });
  await h.complete();
  assert.equal(h.alerts.at(-1).type, 'success');
  const data = h.data(), children = resultingWips(data), desk = data['equipment/shrinkDesks'][1];
  assert.equal(h.commits(), 1);
  assert.equal(children.length, 2);
  assert.equal(h.logs.length, 2);
  assert.deepEqual(h.logs.map(args => args[1].id).sort(), children.map(child => child.documentId).sort());
  assert.deepEqual(desk.slotData, active.slotData);
  assert.equal(desk.batchId, active.batchId);
  assert.deepEqual(desk.queue[0], active.queue[0]);
  assert.equal(desk.queue.length, 2);
  const nextSlots = Object.values(desk.queue[1].slotData);
  assert.deepEqual(nextSlots.map(slot => slot.wipId).sort(), children.map(child => child.documentId).sort());
  assert.equal(nextSlots.reduce((sum, slot) => sum + slot.qty, 0), 10);
});


// Synthetic 24-slot load. Each furnace also contains one complete unrelated WIP.
function pairedLoad({ edges = true } = {}) {
  const rootLot = 'MIX-990101-001-A';
  const wip = { ...positionParent(82), mixLot: rootLot, originalLot: 'MIX-990101-001',
    productionLot: rootLot, type: 'Test A' };
  const otherWips = [], furnaces = {};
  for (const id of ['1', '2']) {
    const local = { id: 'local' + id, mixLot: `MIX-990101-00${Number(id) + 1}-B`,
      currentStep: 'step5', qty: 82, type: id === '1' ? 'Test B' : 'Test A', height: '25' };
    otherWips.push(local);
    const slotData = {};
    for (const level of [1, 2, 3, 4, 5, 6]) for (const side of ['L', 'R']) {
      const src = level >= 5 ? wip : local;
      const extra = (id === '1' ? ['R2', 'R3', 'L5', 'R5'] : ['L2', 'R2']).includes(side + level);
      slotData[side + level] = {
        wipId: src.id, mixLot: src.mixLot, type: src.type, height: src.height, qty: extra ? 11 : 10,
        ...(level === 1 || (edges && level === 6) ? { separateHeatLot: true } : {}),
      };
    }
    furnaces[id] = { ...baseFurnace(), startedAt: `2026-09-23 08:0${id}:00`,
      operator: 'operator-' + id, memo: 'memo-' + id, slotData };
  }
  return { live: furnaces[1], otherFurnace: furnaces[2], wip, otherWips };
}

for (const first of [1, 2]) test(`paired load: H${first} completes first, keeps remaining WIP and produces unique traceable LOTs`, async () => {
  const second = 3 - first;
  const input = pairedLoad(), parent = input.wip;
  const h = setup({ ...input, retryOnce: true });
  const before = h.data();
  const splitQty = { 1: 42, 2: 40 };
  const sum = rows => rows.reduce((total, row) => total + row.qty, 0);
  await h.complete(first);
  assert.equal(h.alerts.at(-1).type, 'success', h.alerts.at(-1).message);
  const midway = h.data(), remaining = midway['wipList/w1'];
  assert.deepEqual(midway['equipment/furnaces'][second], before['equipment/furnaces'][second]);
  assert.deepEqual(midway[`wipList/local${second}`], before[`wipList/local${second}`]);
  assert.equal(midway['equipment/shrinkDesks'][second], undefined);
  assert.equal(remaining.id, parent.id);
  assert.equal(remaining.mixLot, parent.mixLot);
  assert.equal(remaining.currentStep, 'step5');
  assert.equal(remaining.qty, splitQty[second]);
  assert.equal(remaining.heatFurnaceSplit.furnaceId, String(second));
  assert.deepEqual(remaining.heatTreatmentHistory, parent.heatTreatmentHistory);
  assert.equal(sum(resultingWips(midway)), 246);
  assert.equal(sum(resultingWips(midway).filter(row => row.currentStep === 'step5_shrink')), 82 + splitQty[first]);
  assert.equal(h.logs.length, 6);
  assert.ok(h.logs.every(args => args[1].id !== parent.id));

  // A stale tablet must not be able to release this load twice.
  await h.complete(first);
  assert.equal(h.alerts.at(-1).type, 'error');
  assert.deepEqual(h.data(), midway);
  assert.equal(h.logs.length, 6);
  await h.complete(second);
  assert.equal(h.alerts.at(-1).type, 'success', h.alerts.at(-1).message);
  const data = h.data(), rows = resultingWips(data);
  assert.deepEqual(data['equipment/shrinkDesks'][first], midway['equipment/shrinkDesks'][first]);
  assert.equal(rows.length, 12);
  assert.equal(new Set(rows.map(row => row.mixLot)).size, rows.length);
  assert.equal(sum(rows), 246);
  assert.equal(h.logs.length, rows.length);
  for (const fid of [1, 2]) {
    const original = before['equipment/furnaces'][fid];
    const slots = data['equipment/shrinkDesks'][fid].slotData;
    assert.equal(data['equipment/furnaces'][fid].isHeating, false);
    assert.deepEqual(data['equipment/furnaces'][fid].slotData, {});
    assert.equal(Object.keys(slots).length, 12);
    assert.equal(sum(Object.values(slots)), 82 + splitQty[fid]);
    for (const [key, source] of Object.entries(original.slotData)) {
      const slot = slots[key], child = data['wipList/' + slot.wipId];
      const expectedLot = source.separateHeatLot ? `${source.mixLot}-H${fid}-${key}`
        : source.wipId === parent.id ? `${parent.mixLot}-H${fid}` : source.mixLot;
      assert.equal(slot.mixLot, expectedLot);
      assert.equal(child.mixLot, expectedLot);
      assert.equal(child.id, slot.wipId);
      assert.equal(slot.qty, source.qty);
      assert.equal(child.currentStep, 'step5_shrink');
      assert.equal(sum(child.furnaceSlots), child.qty);
      assert.equal(child.heatTreatmentHistory.at(-1).startedAt, original.startedAt);
      assert.ok(child.furnaceSlots.every(s => String(s.furnaceId) === String(fid)));
      assert.ok(child.furnaceSlots.some(s => s.slotId === key && s.qty === source.qty));
      const log = h.logs.find(args => args[1].id === child.id);
      assert.equal(log[1].mixLot, expectedLot);
      assert.equal(log[1].qty, child.qty);
      assert.equal(log[2], original.operator);
      assert.equal(log[3].equipment, fid + '호기');
      if (source.wipId !== parent.id) continue;
      assert.equal(child.qty, source.separateHeatLot ? 10 : splitQty[fid] - 20);
      assert.equal(child.originalLot, undefined);
      assert.equal(child.productionLot, undefined);
      assert.equal(child.heatFurnaceSplit.sourceMixLot, parent.mixLot);
      assert.equal(child.heatFurnaceSplit.sourceWipId, parent.id);
      assert.equal(child.heatFurnaceSplit.sourceQty, 82);
      assert.equal(child.heatFurnaceSplit.furnaceId, String(fid));
      if (source.separateHeatLot) assert.equal(child.heatPositionLot.sourceMixLot, parent.mixLot);
      assert.equal(child.orderId, parent.orderId);
      assert.deepEqual(child.materials, parent.materials);
      assert.deepEqual(child.heatTreatmentHistory.slice(0, -1), parent.heatTreatmentHistory);
      assert.equal(child.packLot, undefined);
      assert.equal(child.labelPrintHistory, undefined);
      assert.equal(child.packagingLotLineage.at(-1).packLot, parent.packLot);
      assert.ok(child.details.includes(parent.mixLot));
      assert.ok(log[3].details.includes(parent.mixLot));
    }
  }
  await h.complete(second);
  assert.equal(h.commits(), 2);
  assert.equal(h.logs.length, 12);
  assert.deepEqual(h.data(), data);
});

test('paired load without flagged positions still splits LOT, history and packaging identity by furnace', async () => {
  const input = pairedLoad({ edges: false }), h = setup(input);
  for (const fid of ['1', '2']) {
    await h.complete(fid);
    assert.equal(h.alerts.at(-1).type, 'success', h.alerts.at(-1).message);
    const mixLot = `${input.wip.mixLot}-H${fid}`;
    const child = resultingWips(h.data()).find(row => row.mixLot === mixLot);
    assert.equal(child.qty, fid === '1' ? 42 : 40);
    assert.equal(child.packLot, undefined);
    assert.equal(child.furnaceSlots.length, 4);
    assert.equal(h.data()['equipment/shrinkDesks'][fid].slotData.L5.mixLot, mixLot);
  }
});

test('simultaneous completion retries on the latest equipment and logs only committed children', async () => {
  const h = setup(pairedLoad());
  await Promise.all([h.complete(1), h.complete(2)]);
  assert.equal(h.commits(), 2);
  const data = h.data(), rows = resultingWips(data);
  assert.equal(rows.length, 12);
  assert.equal(rows.reduce((total, row) => total + row.qty, 0), 246);
  assert.ok(rows.every(row => row.currentStep === 'step5_shrink'));
  assert.deepEqual(h.logs.map(args => args[1].id).sort(), rows.map(row => row.documentId).sort());
  assert.deepEqual(Object.keys(data['equipment/shrinkDesks']).sort(), ['1', '2']);
});

for (const [name, change] of Object.entries({
  'same total moved between slots': f => { f.slotData.L5.qty--; f.slotData.R5.qty++; },
  'new start time': f => { f.startedAt = '2026-09-24 09:00:00'; },
  'different edge marker': f => { delete f.slotData.R6.separateHeatLot; },
})) test(`remaining load rejects a changed reservation even after screen refresh: ${name}`, async () => {
  const h = setup(pairedLoad());
  await h.complete(1);
  assert.equal(h.commits(), 1);
  h.resyncFurnace(2, change);
  const before = h.data();
  await h.complete(2);
  assert.match(h.alerts.at(-1).message, /잔여 로트/);
  assert.deepEqual(h.data(), before);
  assert.equal(h.commits(), 1);
  assert.equal(h.logs.length, 6);
});

for (const queued of [false, true]) test(`paired load rejects its source already on a ${queued ? 'queued' : 'current'} measurement batch`, async () => {
  const duplicate = { batchId: 'duplicate', step: 1, slotData: { R3: { wipId: 'w1', qty: 10 } } };
  const desk = queued ? { batchId: 'active', step: 2, slotData: { L1: { wipId: 'old', qty: 7 } }, queue: [duplicate] } : duplicate;
  const h = setup({ ...pairedLoad(), desks: { 2: desk } }), before = h.data();
  await h.complete(1);
  assert.match(h.alerts.at(-1).message, /수축률 측정대|대기열/);
  assert.deepEqual(h.data(), before);
  assert.equal(h.commits(), 0);
  assert.equal(h.logs.length, 0);
});

test('a stale tablet can save a memo only on the unchanged furnace, never restoring the completed one', async () => {
  const h = setup(pairedLoad());
  await h.complete(1);
  assert.equal(h.commits(), 1);
  const expected = h.data();
  await h.memo(2, 'still heating');
  expected['equipment/furnaces'][2].memo = 'still heating';
  assert.equal(h.commits(), 2);
  assert.deepEqual(h.data(), expected);
  await h.memo(1, 'obsolete');
  assert.equal(h.alerts.at(-1).type, 'error');
  assert.equal(h.commits(), 2);
  assert.deepEqual(h.data(), expected);
  assert.equal(h.logs.length, 6);
});

for (const [name, change] of Object.entries({
  'underallocated': input => input.otherFurnace.slotData.L5.qty--,
  'overallocated': input => input.otherFurnace.slotData.L5.qty++,
  'extra allocation despite a full local load': input => { input.wip.qty = 42; },
  'idle furnace with stale start time': input => { input.otherFurnace.isHeating = false; },
  'different MIX on the other furnace': input => { input.otherFurnace.slotData.L5.mixLot = 'MIX-OTHER'; },
  'same total with invalid slot quantities': input => {
    input.otherFurnace.slotData.L5.qty = 0;
    input.otherFurnace.slotData.R5.qty = 20;
  },
  'third allocation on the lab desk': input => {
    input.otherFurnace.slotData.L5.qty--;
    input.extraEquipment = { lab: { slotData: { SINGLE: { ...input.live.slotData.L5, qty: 1 } } } };
  },
  'transaction failure': input => { input.failCommit = true; },
})) test(`paired load rejects ${name} atomically without sending logs`, async () => {
  const input = pairedLoad();
  change(input);
  const h = setup(input), before = h.data();
  await h.complete();
  assert.equal(h.alerts.at(-1).type, 'error');
  assert.equal(h.commits(), 0);
  assert.deepEqual(h.data(), before);
  assert.equal(h.logs.length, 0);
});

function assignmentScreen(fid, slotId) {
  const original = positionParent(10);
  let live = { [fid]: { isHeating: false, operator: 'operator', slotData: {} },
    other: { keep: 'unrelated equipment data' } };
  const alerts = [];
  let writes = 0;
  const context = vm.createContext({
    selectedWipId: 'w1', wipList: [clone(original)], furnaces: clone(live), promptData: {},
    getRemainingQty: () => 10, getFirestore: () => ({}),
    getDocRef: (collection, id) => `${collection}/${id}`,
    setAlertModal: value => alerts.push(value),
    setPromptData: value => { context.promptData = value; },
    runTransaction: async (_db, callback) => {
      const pending = [];
      const result = await callback({
        get: async ref => {
          assert.equal(pending.length, 0);
          const value = ref === 'equipment/furnaces' ? live : ref === 'equipment/shrinkDesks' ? {} : original;
          return { exists: () => true, data: () => clone(value) };
        },
        set: (ref, value) => { assert.equal(ref, 'equipment/furnaces'); pending.push(clone(value)); },
      });
      for (const value of pending) { live = value; writes++; }
      return result;
    },
  });
  const handlers = section('  const handleSlotClick =', '  const handleRemoveSlot =');
  vm.runInContext(stateCode + '\n' + handlers + '\nthis.selectSlot = handleSlotClick; this.confirm = confirmPrompt;', context);
  return { select: () => context.selectSlot(fid, slotId), confirm: () => context.confirm(),
    prompt: () => clone(context.promptData), data: () => clone(live), writes: () => writes,
    occupy: () => { live[fid].slotData[slotId] = { wipId: 'concurrent', mixLot: 'KEEP', qty: 5 }; },
    reserveElsewhere: () => { live[2] = { isHeating: false, slotData: { R2: { wipId: 'w1', qty: 10 } } }; },
    moveWip: () => { original.currentStep = 'step5_shrink'; },
    changeSelection: () => { context.selectedWipId = 'different-selection'; }, alerts };
}

for (const fid of ['1', '2']) for (const slotId of ['L1', 'R1', 'L6', 'R6']) {
  test(`new ${fid}/${slotId} assignment previews its separate LOT and marks only the selected slot`, async () => {
    const h = assignmentScreen(fid, slotId);
    h.select();
    const prompt = h.prompt();
    assert.equal(prompt.isOpen, true);
    assert.equal(prompt.wipId, 'w1');
    assert.equal(prompt.heatMixLot, `MIX-261204-100-A-H${fid}-${slotId}`);
    assert.equal(h.writes(), 0, 'Opening the assignment prompt does not save anything');
    h.changeSelection();
    await h.confirm();
    const data = h.data();
    assert.equal(h.writes(), 1);
    assert.equal(data[fid].slotData[slotId].separateHeatLot, true);
    assert.equal(data[fid].slotData[slotId].mixLot, 'MIX-261204-100-A');
    assert.equal(data[fid].slotData[slotId].wipId, 'w1', 'Confirmation uses the WIP fixed in the prompt');
    assert.equal(data[fid].slotData[slotId].qty, 10);
    assert.deepEqual(Object.keys(data[fid].slotData), [slotId]);
    assert.deepEqual(data.other, { keep: 'unrelated equipment data' });
    assert.equal(h.prompt().isOpen, false);
  });
}

test('ordinary position assignment keeps its current LOT and does not opt into separate completion', async () => {
  const h = assignmentScreen('1', 'L2');
  h.select();
  assert.equal(h.prompt().heatMixLot, '');
  await h.confirm();
  assert.equal(h.writes(), 1);
  assert.equal(h.data()[1].slotData.L2.separateHeatLot, undefined);
  assert.equal(h.data()[1].slotData.L2.mixLot, 'MIX-261204-100-A');
});

test('edge assignment refuses a concurrent occupied slot without overwriting it', async () => {
  const h = assignmentScreen('1', 'L1');
  h.select();
  h.occupy();
  const before = h.data();
  await h.confirm();
  assert.equal(h.writes(), 0);
  assert.equal(h.alerts.at(-1).type, 'error');
  assert.deepEqual(h.data(), before);
});

for (const change of ['reserveElsewhere', 'moveWip']) test('ordinary assignment checks fresh WIP and peer: ' + change, async () => {
  const h = assignmentScreen('1', 'L2');
  h.select();
  h[change]();
  const before = h.data();
  await h.confirm();
  assert.equal(h.writes(), 0);
  assert.equal(h.alerts.at(-1).type, 'error');
  assert.deepEqual(h.data(), before);
});

for (const [label, change] of Object.entries({
  'one unallocated unit': i => i.otherFurnace.slotData.R5.qty--,
  'one excess unit': i => i.otherFurnace.slotData.R5.qty++,
  'already moved': i => { i.wip.currentStep = 'step6'; },
  'experiment spanning both furnaces': i => { i.wip.isExperimental = true; },
  'different material': i => { i.otherFurnace.slotData.R6.type = 'other'; },
  'pending measurement': i => { i.desks = { 2: { queue: [{slotData: {L2:{wipId:'w1',qty:9}}}] } }; },
})) test('start blocked before any update: ' + label, async () => {
  const input = pairedLoad();
  for (const f of [input.live, input.otherFurnace]) Object.assign(f, {isHeating:false, startedAt:''});
  change(input);
  const h = setup(input), before = h.data();
  await h.complete(1);
  assert.equal(h.alerts.at(-1).type, 'error');
  assert.deepEqual(h.data(), before);
  assert.equal(h.logs.length, 0);
  assert.equal(h.commits(), 0);
});

for (const first of [1, 2]) test('correct staggered start and completion: first H' + first, async () => {
  const input = pairedLoad(), second = 3-first;
  for (const f of [input.live, input.otherFurnace]) Object.assign(f, {isHeating:false, startedAt:''});
  const h = setup({...input, retryOnce:true}), before = h.data();
  await h.complete(first);
  h.refresh();
  assert.equal(h.data()['equipment/furnaces'][first].isHeating, true);
  await h.complete(first);
  h.refresh();
  const reserved = h.data()['wipList/w1'];
  assert.equal(reserved.heatFurnaceSplit.awaitingStart, true);
  assert.equal(reserved.heatFurnaceSplit.pending, true);
  assert.equal(reserved.qty, first === 1 ? 40 : 42);
  assert.deepEqual(h.data()['equipment/furnaces'][second], before['equipment/furnaces'][second]);
  assert.equal(h.logs.length, 6);
  await h.complete(second);
  h.refresh();
  const started = h.data()['equipment/furnaces'][second];
  assert.ok(started.isHeating && started.cycleId);
  assert.equal(h.data()['wipList/w1'].heatFurnaceSplit.cycleId, started.cycleId);
  await h.complete(second);
  const rows = resultingWips(h.data());
  assert.equal(rows.length, 12);
  assert.equal(h.logs.length, 12);
  assert.equal(rows.reduce((total,w)=>total+w.qty,0), 246);
  assert.ok(rows.every(row=>row.currentStep === 'step5_shrink'));
});

for (const phase of ['start', 'finish']) test('single load rejects duplicated queued WIP on ' + phase, async () => {
  const live = baseFurnace();
  live.isHeating = phase === 'finish';
  const h = setup({live,desks:{2:{queue:[{slotData:{L2:{wipId:'w1',qty:10}}}]}}});
  const before = h.data();
  await h.complete();
  assert.match(h.alerts.at(-1).message, /수축률 측정대/);
  assert.deepEqual(h.data(), before);
});

test('admin correction requires confirmation, authorization, audit and a fresh cycle', async () => {
  const h = setup(), before = h.data(), f = before['equipment/furnaces'][1];
  const request = h.review(1);
  await assert.rejects(h.undo(request, false));
  await assert.rejects(h.undo(request, true, ''));
  await assert.rejects(h.undo({...request, confirmed:false}));
  await assert.rejects(h.undo({...request, reason:' '}));
  await assert.rejects(h.undo({...request, screen:{...f,startedAt:'another cycle'}}));
  assert.deepEqual(h.data(), before);
  await h.undo(request);
  const after = h.data();
  assert.equal(after['equipment/furnaces'][1].isHeating, false);
  assert.deepEqual(after['equipment/furnaces'][1].slotData, f.slotData);
  assert.deepEqual(after['wipList/w1'], before['wipList/w1']);
  assert.deepEqual(after['equipment/furnaces'][2], before['equipment/furnaces'][2]);
  const [audit] = Object.values(after).filter(item=>item.kind==='unstarted-heat');
  assert.deepEqual(audit.original, f);
  assert.equal(audit.reason, request.reason);
  assert.equal(audit.actorUid, 'test-admin');
  await assert.rejects(h.undo(request));
  assert.equal(h.commits(), 1);
  assert.equal(h.logs.length, 0);
});

test('a failed audit does not unlock the assignment', async () => {
  const h=setup({failCommit:true}),before=h.data();
  await assert.rejects(h.undo(h.review(1)), /atomic commit failure/);
  assert.deepEqual(h.data(),before);
  assert.equal(h.logs.length,0);
});

test('a peer completion invalidates a stale review, a fresh correction preserves the pending split', async () => {
  const h = setup(pairedLoad()), stale = h.review(2);
  await h.complete(1);
  const before=h.data();
  await assert.rejects(h.undo(stale),/로트가 변경/);
  assert.deepEqual(h.data(),before);
  await h.undo(h.review(2));
  const waiting=h.data();
  assert.equal(waiting['wipList/w1'].heatFurnaceSplit.awaitingStart,true);
  assert.equal(waiting['wipList/w1'].heatFurnaceSplit.reservedAt,'2026-09-23 12:00:00');
  assert.deepEqual(waiting['equipment/furnaces'][2].slotData,before['equipment/furnaces'][2].slotData);
  assert.deepEqual(waiting['equipment/shrinkDesks'],before['equipment/shrinkDesks']);
  h.refresh(); await h.complete(2); h.refresh(); await h.complete(2);
  assert.equal(h.logs.length,12);
});

for (const [name, change] of Object.entries({
  'valid legacy cycle': null,
  'earlier than reservation': f => { f.startedAt='2026-09-23 11:59:59'; },
  'future': f => { f.startedAt='2026-09-23 12:00:01'; },
  'malformed': f => { f.startedAt='2026-09-23'; },
  'different cycle': f => { f.cycleId='different'; },
  'different slots': f => { f.slotData.L5.qty--; f.slotData.R5.qty++; },
  'different quantity': f => { f.slotData.L5.qty--; },
})) test('old tablet starts reserved furnace, updated tablet confirms: ' + name, async () => {
  const input=pairedLoad();
  Object.assign(input.otherFurnace,{isHeating:false,startedAt:''});
  const h=setup(input);
  await h.complete(1);
  h.resyncFurnace(2,f=>{
    f.isHeating=true; f.startedAt='2026-09-23 12:00:00';
    if(change)change(f);
  });
  const before=h.data();
  await h.complete(2);
  if(change){
    assert.equal(h.alerts.at(-1).type,'error');
    assert.deepEqual(h.data(),before);
    assert.equal(h.logs.length,6);
  } else {
    assert.equal(h.alerts.at(-1).type,'success');
    assert.equal(h.logs.length,12);
    const record=h.data()['wipList/w1'];
    assert.equal(record.heatFurnaceSplit.legacyStart,true);
    assert.equal(record.heatFurnaceSplit.startedAt,'2026-09-23 12:00:00');
    assert.match(record.details,/이전 버전 가동 기록 확인/);
  }
});

// Partial-load regression tests. All identities and quantities below are synthetic.
function partialLoad(expected=97, fid="1", heating=true) {
  const wip = {...positionParent(expected), mixLot:"MIX-QA-PART-B"};
  const live = positionLoad([["L2",24],["R2",24]],false);
  for(const s of Object.values(live.slotData)) s.mixLot=wip.mixLot;
  if(!heating) Object.assign(live,{isHeating:false,startedAt:""});
  return {wip,live,fid,reviewPartial:true};
}

for (const [expected,fid] of [[97,"1"],[96,"1"],[97,"2"],[49,"2"]]) {
  test("partial start and finish conserve "+expected+" on "+fid,async()=>{
    const h=setup({...partialLoad(expected,fid,false),retryOnce:true});
    const before=h.data();
    await h.complete();
    assert.equal(h.questions.length,1);
    assert.match(h.questions[0].text,new RegExp("재공 "+expected+"개 중 "+fid+"호기 48개"));
    assert.match(h.questions[0].text,new RegExp("미배정 "+(expected-48)+"개"));
    assert.deepEqual(h.data(),before);
    assert.equal(h.commits(),0);
    await h.questions[0].confirm();
    assert.equal(h.commits(),1);
    assert.deepEqual(h.data()["wipList/w1"],before["wipList/w1"]);
    assert.equal(h.data()["equipment/furnaces"][fid].isHeating,true);
    assert.equal(h.logs.length,0);
    h.refresh();
    const active=h.data();
    await h.complete();
    assert.equal(h.questions.length,2);
    assert.deepEqual(h.data(),active);
    await h.questions[1].confirm();
    const after=h.data();
    assert.equal(h.commits(),2);
    assert.deepEqual(after["equipment/furnaces"][h.otherFid],h.otherFurnace);
    assert.equal(after["equipment/furnaces"][fid].isHeating,false);
    const waiting=after["wipList/w1"], kids=resultingWips(after).filter(w=>w.currentStep==="step5_shrink");
    assert.equal(waiting.qty,expected-48);
    assert.equal(waiting.mixLot,before["wipList/w1"].mixLot);
    assert.equal(waiting.currentStep,"step5");
    assert.deepEqual(waiting.heatTreatmentHistory,before["wipList/w1"].heatTreatmentHistory);
    assert.equal(waiting.heatPartialCount,1);
    assert.equal(waiting.packLot,undefined);
    assert.equal(kids.length,1);
    const child=kids[0];
    assert.equal(child.qty,48);
    assert.equal(child.orderId,waiting.orderId);
    assert.notEqual(child.id,waiting.id);
    assert.equal(child.mixLot,waiting.mixLot+"-P01-H"+fid);
    assert.equal(child.heatFurnaceSplit.sourceWipId,"w1");
    assert.equal(child.heatFurnaceSplit.sourceQty,expected);
    assert.equal(child.heatFurnaceSplit.remainingQty,expected-48);
    assert.equal(child.heatTreatmentHistory.length,2);
    assert.equal(child.originalLot,undefined);
    assert.equal(child.packLot,undefined);
    assert.equal(child.labelPrintHistory,undefined);
    const desk=after["equipment/shrinkDesks"][fid];
    for(const s of Object.values(desk.slotData)){
      assert.equal(s.wipId,child.id);
      assert.equal(s.mixLot,child.mixLot);
    }
    assert.equal(h.logs.length,1);
    assert.equal(h.logs[0][1].qty,48);
    await h.questions[1].confirm();
    assert.equal(h.commits(),2);
    assert.deepEqual(h.data(),after);
    assert.equal(h.logs.length,1);
  });
}

test("already heating partial load, two cycles, edge and ordinary positions, queue and final balance",async()=>{
  const opts=partialLoad(97);
  opts.live.slotData.L1={...opts.live.slotData.L2,separateHeatLot:true};
  delete opts.live.slotData.L2;
  const h=setup(opts);
  await h.complete();
  await h.questions.at(-1).confirm();
  assert.equal(h.data()["wipList/w1"].qty,49);
  const a=h.data()["equipment/shrinkDesks"][1];
  assert.equal(a.slotData.L1.mixLot,"MIX-QA-PART-B-P01-H1-L1");
  assert.equal(a.slotData.R2.mixLot,"MIX-QA-PART-B-P01-H1");
  assert.notEqual(a.slotData.L1.wipId,a.slotData.R2.wipId);
  h.refresh();
  h.resyncFurnace(1,f=>Object.assign(f,partialLoad(49).live,{cycleId:"second"}));
  await h.complete();
  await h.questions.at(-1).confirm();
  assert.equal(h.data()["wipList/w1"].qty,1);
  assert.equal(h.data()["equipment/shrinkDesks"][1].queue[0].slotData.L2.mixLot,"MIX-QA-PART-B-P02-H1");
  h.refresh();
  const end=partialLoad(1).live;
  delete end.slotData.R2;end.slotData.L2.qty=1;
  h.resyncFurnace(1,f=>Object.assign(f,end,{cycleId:"third"}));
  await h.complete();
  assert.equal(h.questions.length,2);
  const rows=resultingWips(h.data());
  assert.equal(rows.length,4);
  assert.equal(rows.reduce((sum,r)=>sum+r.qty,0),97);
  assert.equal(new Set(rows.map(r=>r.mixLot)).size,4);
  assert.ok(rows.every(r=>r.currentStep==="step5_shrink"));
  assert.equal(h.logs.length,4);
});

test("partial with running peer preserves that assignment and deducts it from free balance",async()=>{
  const opts=partialLoad();
  const peer=partialLoad().live;
  delete peer.slotData.R2;
  const h=setup({...opts,otherFurnace:peer});
  await h.complete();
  assert.match(h.questions[0].text,/다른 호기 24개 · 미배정 25개/);
  await h.questions[0].confirm();
  assert.equal(h.data()["wipList/w1"].qty,49);
  assert.deepEqual(h.data()["equipment/furnaces"][2],peer);
  h.refresh();
  await h.complete(2);
  await h.questions[1].confirm();
  assert.equal(h.data()["wipList/w1"].qty,25);
  assert.equal(h.logs.length,2);
  assert.equal(resultingWips(h.data()).reduce((sum,w)=>sum+w.qty,0),97);
});

for (const phase of ["start","finish"]) for(const failure of ["quantity","nowFull","peer","desk","commit","otherStep"]){
  test("partial "+phase+" cancels safely after "+failure,async()=>{
    const h=setup({...partialLoad(97,"1",phase==="finish"),failCommit:failure==="commit",
      desks:failure==="desk"?{1:{queue:[{slotData:{L4:{wipId:"w1"}}}]}}:{}});
    await h.complete();
    assert.equal(h.questions.length,1);
    if(failure==="quantity")h.changeWip(w=>w.qty--);
    if(failure==="nowFull")h.changeWip(w=>w.qty=48);
    if(failure==="otherStep")h.changeWip(w=>w.currentStep="step6");
    if(failure==="peer")h.resyncFurnace(2,f=>f.slotData={R2:partialLoad().live.slotData.R2});
    const before=h.data();
    await h.questions[0].confirm();
    assert.equal(h.alerts.at(-1).type,"error");
    assert.equal(h.commits(),0);
    assert.deepEqual(h.data(),before);
    assert.equal(h.logs.length,0);
  });
}

for(const [name,change] of Object.entries({
  excess:x=>x.wip.qty=47,
  experimental:x=>x.wip.isExperimental=true,
  pending:x=>x.wip.heatFurnaceSplit={pending:true},
  invalid:x=>x.live.slotData.L2.qty=-1,
  wrongThickness:x=>x.live.slotData.L2.height="30",
  wrongProduct:x=>x.live.slotData.R2.type="other",
  wrongMix:x=>x.live.slotData.R2.mixLot="MIX-QA-DIFFERENT",
  wrongLocation:x=>{x.live.slotData.BAD=x.live.slotData.R2;delete x.live.slotData.R2;},
  mixedLab:x=>x.extraEquipment={lab:{slotData:{SINGLE:{...x.live.slotData.L2,qty:2}}}},
}))test("no partial override for "+name,async()=>{
  const opts=partialLoad();change(opts);const h=setup(opts),before=h.data();
  await h.complete();
  assert.equal(h.questions.length,0);
  assert.equal(h.alerts.at(-1).type,"error");
  assert.deepEqual(h.data(),before);
  assert.equal(h.commits(),0);
  assert.equal(h.logs.length,0);
});

test("two concurrent partial completions require a new review after the first commits", async()=>{
  const opts=partialLoad();
  const peer=partialLoad().live;
  delete peer.slotData.R2;
  const h=setup({...opts,otherFurnace:peer});
  await h.complete(1);
  await h.complete(2);
  assert.equal(h.questions.length,2);
  await Promise.all(h.questions.map(x=>x.confirm()));
  assert.equal(h.commits(),1);
  assert.equal(h.logs.length,1);
  const open=h.data()["equipment/furnaces"][1].isHeating?1:2;
  assert.equal(resultingWips(h.data()).reduce((n,r)=>n+r.qty,0),97);
  h.refresh();await h.complete(open);await h.questions.at(-1).confirm();
  assert.equal(h.commits(),2);
  assert.equal(h.data()["wipList/w1"].qty,25);
  assert.equal(h.logs.length,2);
  assert.equal(resultingWips(h.data()).reduce((n,r)=>n+r.qty,0),97);
});
test("a mixed furnace finishes full and reviewed partial rows atomically",async()=>{
  const opts=partialLoad(),next={...opts.wip,id:"other",mixLot:"MIX-QA-OTHER",qty:8};
  opts.live.slotData.R3={...opts.live.slotData.L2,qty:8,wipId:next.id,mixLot:next.mixLot};
  const h=setup({...opts,otherWips:[next]});
  await h.complete();
  assert.equal(h.questions.length,1);
  await h.questions[0].confirm();
  assert.equal(h.data()["wipList/other"].currentStep,"step5_shrink");
  assert.equal(h.data()["wipList/w1"].qty,49);
  assert.equal(h.logs.length,2);
  assert.equal(resultingWips(h.data()).reduce((n,r)=>n+r.qty,0),105);
});
test("a second full lot with invalid data blocks the whole reviewed furnace",async()=>{
  const opts=partialLoad(),next={...opts.wip,id:"other",mixLot:"MIX-QA-OTHER",qty:7};
  opts.live.slotData.R3={...opts.live.slotData.L2,qty:8,wipId:next.id,mixLot:next.mixLot};
  const h=setup({...opts,otherWips:[next]}),before=h.data();
  await h.complete();await h.questions[0].confirm();
  assert.equal(h.commits(),0);
  assert.deepEqual(h.data(),before);
  assert.equal(h.logs.length,0);
});
