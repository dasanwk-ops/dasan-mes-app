// Run: node --test tools/test-heat-completion.cjs
// Execute the real completion handler with an in-memory transaction; no production access.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../src/App.js'), 'utf8');
const packagingCode = fs.readFileSync(path.join(__dirname, '../src/packagingLot.js'), 'utf8')
  .replaceAll('export const ', 'const ');
function section(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Missing source section: ${start}`);
  return source.slice(from, to);
}
const stateCode = section('const HEAT_FURNACE_IDS =', 'const DEFAULT_DRYING_ROOM =');
const handlerCode = section('  const toggleHeating = async (fid) => {', '\n  const renderFurnace =');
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

function setup({ live = baseFurnace(), screen = live, wip, desks = {}, legacy = false, fid = "1", failCommit = false, retryOnce = false } = {}) {
  const otherFurnace = { isHeating: true, memo: 'Keep other furnace', slotData: {} };
  const otherFid = String(fid) === '2' ? '1' : '2';
  let data = {
    'equipment/furnaces': { [fid]: clone(live), [otherFid]: clone(otherFurnace) },
    'equipment/shrinkDesks': clone(desks),
  };
  if (wip !== null) data['wipList/w1'] = wip || {
    id: 'w1', mixLot: 'TEST-LOT', currentStep: 'step5', qty: 10, details: 'Prior history',
    heatTreatmentHistory: [{ furnaceId: '2', completedAt: 'prior cycle' }],
  };
  const alerts = [], logs = [];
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
    furnaces: {},
    wipList: Object.values(data).filter(value => value.id),
    setAlertModal: alert => alerts.push(alert),
    ctx: { showToast: () => {} },
    console: { error: () => {} },
    logProcessToGoogleSheet: async (...args) => logs.push(args),
    runTransaction: async (_db, callback) => {
      let writes, result;
      for (let attempt = 0; attempt < (retryOnce ? 2 : 1); attempt++) {
        writes = [];
        result = await callback({
        get: async ref => {
          assert.equal(writes.length, 0, 'All reads precede writes');
          const value = data[refPath(ref)];
          return { ref, exists: () => value !== undefined, data: () => clone(value) };
        },
        update: (ref, value) => writes.push(['update', refPath(ref), clone(value)]),
        set: (ref, value) => writes.push(['set', refPath(ref), clone(value)]),
        });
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
  vm.runInContext(`${handler}\nthis.complete = toggleHeating;`, context);
  return { complete: () => context.complete(fid), alerts, logs,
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
  const code = section('  const getRemainingQty =', '  const updateSlotData =');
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

function assignmentScreen(fid, slotId) {
  const original = positionParent(10);
  let live = { [fid]: { isHeating: false, operator: 'operator', slotData: {} },
    other: { keep: 'unrelated equipment data' } };
  const alerts = [];
  let writes = 0;
  const context = vm.createContext({
    selectedWipId: 'w1', wipList: [original], furnaces: clone(live), promptData: {},
    getRemainingQty: () => 10, getFirestore: () => ({}),
    getDocRef: (collection, id) => `${collection}/${id}`,
    setAlertModal: value => alerts.push(value),
    setPromptData: value => { context.promptData = value; },
    updateSlotData: async (id, slotData) => { live = { ...live, [id]: { ...live[id], slotData } }; writes++; },
    runTransaction: async (_db, callback) => {
      const pending = [];
      const result = await callback({
        get: async ref => {
          assert.equal(pending.length, 0);
          const value = ref === 'equipment/furnaces' ? live : original;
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
