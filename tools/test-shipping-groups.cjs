// Exercise the real shipping screen with synthetic stock and an in-memory DB.
// No Firebase initialization, production data, or network access.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const babel = require("@babel/core");
const { JSDOM } = require("jsdom");
const dom = new JSDOM("<div id='root'></div>", { url: "https://test.invalid" });
global.window = dom.window;
global.document = dom.window.document;
Object.defineProperty(global, "navigator", { value: dom.window.navigator, configurable: true });
global.HTMLElement = dom.window.HTMLElement;
global.IS_REACT_ACT_ENVIRONMENT = true;
const React = require("react");
const { createRoot } = require("react-dom/client");
const { act, Simulate } = require("react-dom/test-utils");
const { applyShippingQuota } = require("./apply-shipping-quota.cjs");
const raw = fs.readFileSync(path.join(__dirname, "../src/App.js"), "utf8");
const source = applyShippingQuota(raw);
assert.equal(applyShippingQuota(source), source, "rebuilding must preserve the shipping screen");

// Exercise the actual listener and automatic export effects before and after build transforms.
function openTerminal(activeStep, isAdmin = false) {
  const events = {}, closed = [], received = [];
  let status = "", exports = 0, corrections = 0;
  const context = {
    user: {}, isUnlocked: true, activeStep, isAdmin, getColRef: name => name,
    setLiveSync(value) { status = typeof value === "function" ? value(status) : value; },
    onSnapshot(name, opts, next, error) {
      assert.equal(opts.includeMetadataChanges, true);
      assert.ok(!events[name]);
      events[name] = { next, error };
      return () => closed.push(name);
    },
    setOrderReconcileReady() { corrections++; },
    syncToGoogleSheets() { exports++; },
    wipList: [{currentStep: "done"}], orderList: [], shippingHistory: [], inventoryHistory: [],
    prevSyncCount: {current: {finished: 0, shipped: 0}}
  };
  for (const key of ["Inventory", "InventoryHistory", "WipList", "OrderList", "ShippingHistory"]) {
    context["set" + key] = () => received.push(key);
  }
  const between = (from, to) => {
    const start = source.indexOf(from), end = source.indexOf(to, start);
    assert.ok(start >= 0 && end > start, from);
    return source.slice(start, end);
  };
  const policy = between("  const processOnly =", "  const [liveSync,");
  const helper = between("const isQuotaExceeded =", "const compareFinishedProductGroups");
  const listen = between("    if (!user || !isUnlocked) return;\n    const subscriptions", "  }, [user, isUnlocked]);");
  const sync = between("    if (!isUnlocked || processOnly", "  }, [wipList, shippingHistory, orderList, inventoryHistory");
  const close = vm.runInNewContext(policy + helper + "\n(() => {" + listen + "})()", context);
  const emit = (name, fromCache = false, changed = false) => events[name].next({
    docs: [], metadata: {fromCache}, docChanges: () => changed ? [{}] : []
  });
  const exportCount = () => {
    context.liveSync = status;
    vm.runInNewContext("(() => {" + sync + "})()", context);
    return exports;
  };
  return {events, closed, received, close, emit, exportCount, status: () => status, corrections: () => corrections};
}
for (const step of ["step3", "step4", "step5", "step5_shrink", "step6", "step7"]) {
  const t = openTerminal(step);
  assert.deepEqual(Object.keys(t.events), ["wipList", "equipment"]);
  t.emit("wipList");
  assert.equal(t.status(), "loading");
  t.emit("equipment");
  assert.equal(t.status(), "ready");
  assert.equal(t.exportCount(), 0, "a partial view cannot replace complete Sheets data");
  assert.ok(t.corrections() <= 1, "order and shipping readiness cannot be set");
  t.close();
  assert.deepEqual(t.closed, Object.keys(t.events));
}
for (const [step, admin] of [["step3", true], ["dashboard", true], ["step0"], ["step1"], ["step2"], ["step8"], ["step9"]]) {
  const t = openTerminal(step, admin), keys = Object.keys(t.events);
  assert.deepEqual(keys, ["inventory", "inventoryHistory", "wipList", "orderList", "shippingHistory", "equipment"]);
  t.emit("wipList", true);
  assert.equal(t.status(), "offline");
  assert.equal(t.received.length, 0);
  keys.slice(0, -1).forEach(key => t.emit(key));
  assert.equal(t.exportCount(), 0);
  t.emit("equipment");
  assert.equal(t.status(), "ready");
  assert.equal(t.exportCount(), 1);
  t.emit("wipList");
  assert.equal(t.received.length, 5);
  t.emit("wipList", false, true);
  assert.equal(t.received.length, 6);
  t.emit("wipList", true);
  assert.equal(t.status(), "offline");
  t.emit("wipList");
  assert.equal(t.status(), "ready");
  assert.equal(t.received.length, 7);
  t.events.shippingHistory.error({code: "firestore/resource-exhausted"});
  t.events.equipment.error({code: "unavailable"});
  t.emit("wipList");
  assert.equal(t.status(), "quota");
  t.close();
  assert.deepEqual(t.closed, keys);
}
console.log("PASS process terminals read WIP and equipment only, full screens retain all listeners, exports and cleanup");

const normalize = source.slice(source.indexOf("const normalizeProductType ="), source.indexOf("const getProductShade ="));
const lotReaders = source.slice(source.indexOf("const getTraceMixLot ="), source.indexOf("const getProductionLot ="));
const start = source.indexOf("const getFinishedStock =");
const end = source.indexOf("function StepTracking(", start);
assert.ok(start > 0 && end > start);
const fixture = (id, type, height, qty, extra = {}) => ({ id, type, height, qty, currentStep: "done", mixLot: `MIX-${id}`, packLot: `PACK-${id}`, details: "original history", ...extra });
let stock = [fixture("a", "BL3", 25, 40), fixture("b", "345 BL3", "25", 44),
  fixture("shade", "345 B1", 25, 50), fixture("series", "234 BL3", 25, 20),
  fixture("height", "345 BL3", 30, 10), fixture("zero", "345 BL3", 25, 0),
  fixture("pending", "345 BL3", 25, 999, { currentStep: "step8" }), fixture("shipped", "345 BL3", 25, 100)];
const shipment = (id, date, qty, extra = {}) => ({ id, date, qty, type: "345 BL3", height: 25,
  packLot: `PACK-HISTORY-${id}`, productionLot: `MIX-HISTORY-${id}`, destination: "예시 출고처", operator: "예시 담당", ...extra });
let history = [
  shipment("past", "2024-06-20 12:00", 100, { sourceWipId: "shipped", remainingQty: 0 }),
  shipment("current-old", "2026-10-03 09:00", 8),
  shipment("previous-month", "2026-09-20 10:00", 9),
  shipment("invalid-day", "2026-02-30 10:00", 4),
  shipment("current-new", "2026-10-24 15:00", 12),
  shipment("previous-year", "2025-12-25 11:00", 7),
  shipment("invalid-month", "2026-13-01 10:00", 3),
  shipment("missing-date", "", 2),
];
const originalHistory = JSON.stringify(history);
const original = JSON.stringify(stock);
let confirmation, transactions = 0, transactionError = null;
const writes = [], logs = [];
const ctx = { showConfirm: (_text, callback) => { confirmation = callback; }, showToast: () => {} };
const sandbox = { React, useState: React.useState, useRef: React.useRef, console,
  Archive: () => null, Truck: () => null, History: () => null, LotLink: ({ item }) => React.createElement("span", null, item.mixLot),
  getProductLabel: null, getPackagingLot: w => w.packLot || "", getTraceMixLot: w => w.mixLot || "",
  includesShrinkageSpecimen: () => false, getKST: () => "2026-10-26 12:00:00", serverTimestamp: () => "test-time",
  db: {}, getDocRef: (collection, id) => ({ collection, id }),
  logProcessToGoogleSheet: (...args) => logs.push(args),
  runTransaction: async (_db, callback) => {
    transactions++;
    if (transactionError) throw transactionError;
    const pending = [];
    await callback({
      get: async ref => ({ exists: () => stock.some(w => w.id === ref.id), data: () => ({ ...stock.find(w => w.id === ref.id) }) }),
      update: (ref, data) => pending.push({ kind: "update", ref, data }),
      delete: ref => pending.push({ kind: "delete", ref }),
      set: (ref, data) => pending.push({ kind: "set", ref, data })
    });
    for (const op of pending) {
      if (op.kind === "update") stock = stock.map(w => w.id === op.ref.id ? { ...w, ...op.data } : w);
      if (op.kind === "delete") stock = stock.filter(w => w.id !== op.ref.id);
      writes.push(op);
    }
  }
};
vm.createContext(sandbox);
const code = babel.transformSync(normalize + "\nconst getProductLabel = normalizeProductType;\n" + lotReaders + source.slice(start, end) + "\nthis.Screen = Step9FinishedGoods;this.historyPeriod = getShippingHistoryPeriod;this.compareGroups = compareFinishedProductGroups;", {
  babelrc: false, configFile: false, presets: [require.resolve("@babel/preset-react")]
}).code;
vm.runInContext(code, sandbox);
const previewSource = source.slice(source.indexOf("export function ShippingGroupsPreview("), source.indexOf("const getCurrentProcessLabel ="));
vm.runInContext(babel.transformSync(previewSource.replace("export function", "function") + "\nthis.Preview = ShippingGroupsPreview;", {
  babelrc: false, configFile: false, presets: [require.resolve("@babel/preset-react")]
}).code, sandbox);

// The demo URL must bypass SDK initialization and the entire production App.
const initSource = source.slice(source.indexOf("export const isShippingGroupsPreview ="), source.indexOf("const appId ="));
const indexSource = fs.readFileSync(path.join(__dirname, "../src/index.js"), "utf8").replace(/^import .*;$/gm, "");
for (const search of ["?preview=shipping-groups", "?step=step9"]) {
  let sdkCalls = 0, rendered;
  const appStub = () => null;
  const bootstrap = { URLSearchParams, process: { env: {} }, window: { location: { search } }, document,
    initializeApp: () => { sdkCalls++; return {}; }, getAuth: () => { sdkCalls++; return {}; }, getFirestore: () => { sdkCalls++; return {}; },
    React, App: appStub, ShippingGroupsPreview: sandbox.Preview, createRoot: () => ({ render: element => { rendered = element; } }) };
  vm.createContext(bootstrap);
  vm.runInContext(initSource.replace("export const", "const") + babel.transformSync(indexSource, {
    babelrc: false, configFile: false, presets: [require.resolve("@babel/preset-react")]
  }).code, bootstrap);
  assert.equal(sdkCalls, search.includes("preview=") ? 0 : 3);
  assert.equal(rendered.type, search.includes("preview=") ? sandbox.Preview : appStub);
}
console.log("PASS demo entry skips all Firebase initialization and production App effects; ordinary entry is unchanged");
const root = createRoot(document.getElementById("root"));
let adminMode = false;
const render = async () => { await act(async () => root.render(React.createElement(sandbox.Screen, { wipList: stock, shippingHistory: history, orderList: [], ctx, isAdmin: adminMode }))); };
const rows = () => [...document.querySelectorAll('[data-testid="shipping-product-group"]')];
const group = () => rows().find(row => row.querySelector("button").getAttribute("aria-label").startsWith("345 BL3 25T"));
const lot = id => document.querySelector(`[data-testid="shipping-lot-${id}"]`);
const click = async el => { assert.ok(el); await act(async () => el.click()); };
const change = async (el, value) => { assert.ok(el); await act(async () => Simulate.change(el, { target: { value } })); };
const historyGroups = () => [...document.querySelectorAll('[data-testid="shipping-history-group"]')];
const expandHistory = async () => {
  for (const row of historyGroups()) {
    const button = row.querySelector("button");
    if (button.getAttribute("aria-expanded") === "false") await click(button);
  }
};
const historyRows = () => [...document.querySelectorAll('[data-testid^="shipping-history-row-"]')];
const historyIds = () => historyRows().map(row => row.getAttribute("data-testid").replace("shipping-history-row-", ""));
const historyYear = () => document.querySelector('select[aria-label="출고 연도"]');
const historyMonth = (year, month) => document.querySelector(`button[aria-label="${year}년 ${month}월 출고 이력"]`);
const historySummary = () => document.querySelector('[data-testid="shipping-history-summary"]');
(async () => {
  assert.equal(sandbox.historyPeriod("2026-10-26 12:34"), "2026-10");
  assert.equal(sandbox.historyPeriod("2024-02-29 09:00"), "2024-02");
  for (const value of ["2026-02-30 10:00", "2025-02-29", "2026-13-01", "2026-00-10", "2026-10-00", "", null, undefined]) {
    assert.equal(sandbox.historyPeriod(value), "", `invalid history date: ${value}`);
  }
  await render();
  assert.equal(historyGroups().length, 1);
  assert.equal(historyRows().length, 0);
  assert.equal(historyGroups()[0].querySelector("button").getAttribute("aria-expanded"), "false");
  assert.equal(historyGroups()[0].querySelector('[data-testid="shipping-history-group-quantity"]').textContent, "20 EA");
  assert.equal(rows().length, 4);
  assert.deepEqual(rows().map(row => row.querySelector("button").getAttribute("aria-label").replace(/ 로트 .*/, "")),
    ["345 BL3 25T", "345 BL3 30T", "345 B1 25T", "234 BL3 25T"]);
  assert.equal(document.querySelectorAll('[data-testid^="shipping-lot-"]').length, 0);
  assert.equal(group().querySelector('[data-testid="shipping-group-quantity"]').textContent, "84 EA");
  assert.match(group().textContent, /2개 로트/);
  assert.ok(rows().every(row => row.querySelector("button").getAttribute("aria-expanded") === "false"));
  assert.equal(historyYear().value, "2026");
  assert.equal(historyMonth(2026, 10).getAttribute("aria-pressed"), "true");
  await expandHistory();
  assert.deepEqual(historyIds(), ["current-new", "current-old"]);
  assert.match(historySummary().textContent, /2\s*건/);
  assert.match(historySummary().textContent, /20\s*EA/);
  assert.ok([...historyYear().options].some(option => option.value === "2025"));
  assert.ok([...historyYear().options].some(option => option.value === "2024"));
  await click(historyMonth(2026, 9));
  await expandHistory();
  assert.deepEqual(historyIds(), ["previous-month"]);
  assert.equal(historyMonth(2026, 9).getAttribute("aria-pressed"), "true");
  assert.equal(group().querySelector('[data-testid="shipping-group-quantity"]').textContent, "84 EA");
  assert.equal(lot("shipped"), null);
  await click(historyMonth(2026, 1));
  await expandHistory();
  assert.deepEqual(historyIds(), []);
  assert.match(historySummary().textContent, /0\s*건/);
  await change(historyYear(), "2025");
  await click(historyMonth(2025, 12));
  await expandHistory();
  assert.deepEqual(historyIds(), ["previous-year"]);
  const unknownDates = [...document.querySelectorAll("button")].find(button => /날짜 미확인/.test(button.textContent));
  assert.ok(unknownDates);
  assert.match(unknownDates.textContent, /3\s*건/);
  await click(unknownDates);
  await expandHistory();
  assert.deepEqual(historyIds().sort(), ["invalid-day", "invalid-month", "missing-date"]);
  await change(historyYear(), "2026");
  await click(historyMonth(2026, 10));
  await expandHistory();
  assert.deepEqual(historyIds(), ["current-new", "current-old"]);
  assert.equal(transactions, 0);
  assert.equal(writes.length, 0);
  assert.equal(logs.length, 0);
  assert.equal(JSON.stringify(history), originalHistory);
  console.log("PASS current Korean month, year/month selection, history totals/order, invalid dates, empty month, no writes, old shipped stock stays excluded");

  // A separate month verifies grouped totals and real detail rows without production access.
  const savedHistory = history;
  history = [
    ["p1", "345 BL3", 25, 94], ["p2", "BL3", "25", 96],
    ["h30", "345 BL3", 30, 40], ["b1", "345 B1", 25, 50],
    ["b2", "345 B1", "25", 40], ["s1", "234 BL3", 25, 60],
    ["s2", "234 BL3", 25, 30], ["s3", "234 B1", 25, 75],
  ].map(([id, type, height, qty], index) => ({ id, type, height, qty,
    date: `2026-11-05 14:${String(index).padStart(2, "0")}`,
    packLot: index < 2 ? "SAME-PARTIAL-LOT" : `PACK-${id}`,
    productionLot: `MIX-${id}`, destination: `Destination-${id}`, operator: `Operator-${id}` }));
  const historySnapshot = JSON.stringify(history);
  await render();
  await click(historyMonth(2026, 11));
  assert.equal(historyRows().length, 0);
  assert.equal(historyGroups().length, 5);
  assert.deepEqual(historyGroups().map(row => row.querySelector("button").getAttribute("aria-label").replace(/ 출고 이력 .*/, "")),
    ["345 BL3 25T", "345 BL3 30T", "345 B1 25T", "234 BL3 25T", "234 B1 25T"]);
  assert.deepEqual(historyGroups().map(row => Number(row.querySelector('[data-testid="shipping-history-group-quantity"]').textContent.replace(/[^0-9]/g, ""))), [190, 40, 90, 90, 75]);
  assert.match(historySummary().textContent, /8건/);
  assert.match(historySummary().textContent, /485 EA/);
  await click(historyGroups()[0].querySelector("button"));
  assert.deepEqual(historyIds(), ["p2", "p1"]);
  assert.match(historyRows()[0].textContent, /SAME-PARTIAL-LOT/);
  assert.match(historyRows()[0].textContent, /Destination-p2/);
  assert.match(historyRows()[0].textContent, /Operator-p2/);
  assert.equal(group().querySelector("button").getAttribute("aria-expanded"), "false");
  await click(group().querySelector("button"));
  await change(lot("b").querySelector('input[type="number"]'), "3");
  await click(historyGroups()[0].querySelector("button"));
  assert.equal(lot("b").querySelector('input[type="number"]').value, "3");
  await change(lot("b").querySelector('input[type="number"]'), "");
  await click(group().querySelector("button"));
  await expandHistory();
  assert.equal(historyRows().length, 8);
  assert.equal(historyRows().filter(row => /SAME-PARTIAL-LOT/.test(row.textContent)).length, 2);
  assert.equal(JSON.stringify(history), historySnapshot);
  assert.equal(transactions, 0); assert.equal(writes.length, 0); assert.equal(logs.length, 0);
  history = history.map(record => record.id === "s3" ? { ...record, qty: 80 } : record);
  await render();
  assert.match(historySummary().textContent, /490 EA/);
  assert.equal(historyGroups()[4].querySelector('[data-testid="shipping-history-group-quantity"]').textContent, "80 EA");
  history = savedHistory;
  await render();
  await click(historyMonth(2026, 10));
  assert.equal(JSON.stringify(history), originalHistory);
  console.log("PASS history groups: 8 records/5 groups/485EA, same LOT partials retained, legacy normalization, latest-first details, independent toggles, live totals, no writes.");

  const priorStock = stock;
  const shades = ["BL1", "BL2", "BL3", "BL4", "B1", "A1", "A2"];
  stock = ["234", "345"].flatMap(series => [...shades].reverse().map((shade, index) => fixture(`sort-${series}-${index}`, `${series} ${shade}`, 25, 1)));
  stock.push(fixture("sort-thin", "BL1", 9, 1), fixture("sort-thick", "345 BL1", 100, 1));
  await render();
  const expectedProducts = ["345 BL1 9T", "345 BL1 25T", "345 BL1 100T", ...shades.slice(1).map(shade => `345 ${shade} 25T`), ...shades.map(shade => `234 ${shade} 25T`)];
  assert.deepEqual(rows().map(row => row.querySelector("button").getAttribute("aria-label").replace(/ 로트 .*/, "")), expectedProducts);
  assert.deepEqual(["25.5T", 100, "25.05", 9].map(height => ({ type: "345 BL1", height }))
    .sort(sandbox.compareGroups).map(item => item.height), [9, "25.05", "25.5T", 100]);
  stock = priorStock;
  await render();
  console.log("PASS all requested shades stay in 345/234 families and equal shades use numeric thickness order");

  await click(group().querySelector("button"));
  assert.ok(lot("a") && lot("b"));
  assert.equal(document.querySelectorAll('[data-testid^="shipping-lot-"]').length, 2);
  await change(lot("b").querySelector('input[type="number"]'), "4");
  await change(lot("b").querySelector("select"), "이엔씨");
  await change(lot("b").querySelector('input[placeholder="담당자"]'), "테스트 담당");
  await click(group().querySelector("button"));
  assert.equal(lot("b"), null);
  await click(group().querySelector("button"));
  assert.equal(lot("b").querySelector('input[type="number"]').value, "4");
  assert.equal(lot("b").querySelector("select").value, "이엔씨");
  assert.equal(lot("b").querySelector('input[placeholder="담당자"]').value, "테스트 담당");
  assert.equal(transactions, 0);
  assert.equal(JSON.stringify(stock), original);
  console.log("PASS grouped totals, legacy product normalization, distinct variants, collapsed default, input retention, no writes on toggling");
  stock = [...stock].reverse();
  await render();
  await click(lot("b").querySelector("button"));
  assert.equal(transactions, 0);
  await act(async () => confirmation());
  assert.equal(transactions, 1);
  assert.equal(stock.find(w => w.id === "a").qty, 40);
  assert.equal(stock.find(w => w.id === "b").qty, 40);
  const shipment = writes.find(op => op.kind === "set").data;
  assert.equal(shipment.sourceWipId, "b");
  assert.equal(shipment.packLot, "PACK-b");
  assert.equal(shipment.qty, 4);
  assert.equal(logs.length, 1);
  await render();
  assert.equal(group().querySelector('[data-testid="shipping-group-quantity"]').textContent, "80 EA");
  assert.equal(lot("b").querySelector('input[type="number"]').value, "");
  console.log("PASS shipping after toggling/reordering still targets only the selected LOT and updates its group total");
  // Shipment instructions are internal metadata only; actual shipping uses the existing transaction.
  adminMode = true;
  await render();
  const tab = prefix => [...document.querySelectorAll('[aria-label="완제품 창고 화면"] button')].find(b=>b.textContent.startsWith(prefix));
  const planButton = () => [...document.querySelectorAll("button")].find(b=>b.textContent.startsWith("출고지시 등록 / 변경 ·"));
  const choose = id => document.querySelector('input[aria-label="출고지시 선택 '+id+'"]');
  const planRow = id => document.querySelector('[data-testid="planned-lot-'+id+'"]');
  const buttonText = (el,text) => [...el.querySelectorAll("button")].find(b=>b.textContent===text);
  const logBeforePlan = logs.length, writesBeforePlan = writes.length;
  await click(choose("a")); await click(choose("b"));
  await change(document.querySelector('[aria-label="예정수량 a"]'),"30");
  await change(document.querySelector('[aria-label="예정수량 b"]'),"20");
  await change(document.querySelector('[aria-label="예상출고일"]'),"2026-11-02");
  await change(document.querySelector('[aria-label="예정 출고처"]'),"이엔씨");
  assert.match(planButton().textContent,/2 LOT \/ 50 EA/);
  const beforeQuota = JSON.stringify(stock);
  const quotaStart = transactions;
  for (const error of [new Error("Quota exceeded."), { code: "resource-exhausted" }]) {
    transactionError = error;
    await click(planButton()); await act(async()=>confirmation()); await render();
    assert.match(document.querySelector('[role="alert"]').textContent,/한도 초과로 출고지시가 저장되지 않았습니다/);
    assert.equal(JSON.stringify(stock),beforeQuota);
    assert.equal(writes.length,writesBeforePlan);
    assert.equal(logs.length,logBeforePlan);
    assert.match(planButton().textContent,/2 LOT \/ 50 EA/);
    assert.equal(document.querySelector('[aria-label="예상출고일"]').value,"2026-11-02");
    assert.equal(document.querySelector('[aria-label="예정 출고처"]').value,"이엔씨");
    assert.equal(planButton().disabled,false);
  }
  assert.equal(transactions,quotaStart+2);
  transactionError = null;
  await click(planButton()); await act(async()=>confirmation()); await render();
  assert.equal(document.querySelector('[role="alert"]'),null);
  console.log("PASS quota failure preserves selection, date and stock without writes, logs or automatic replay");
  assert.equal(stock.find(w=>w.id==="a").qty,40);
  assert.equal(stock.find(w=>w.id==="b").qty,40);
  assert.equal(stock.find(w=>w.id==="a").shippingPlan.qty,30);
  assert.equal(stock.find(w=>w.id==="b").shippingPlan.qty,20);
  assert.equal(logs.length,logBeforePlan);
  assert.equal(writes.length,writesBeforePlan+2);
  assert.ok(writes.slice(writesBeforePlan).every(op=>op.kind==="update"&&Object.keys(op.data).join(",")==="shippingPlan"));
  assert.match(tab("출고대기").textContent,/50 EA/);
  assert.match(planRow("a").textContent,/출고대기 30 EA/);
  // Worker may ship but not register, edit, or cancel instructions.
  adminMode=false; await render();
  assert.equal(choose("a"),null);
  assert.equal(buttonText(planRow("a"),"수정"),undefined);
  assert.equal(buttonText(planRow("a"),"취소"),undefined);
  await change(planRow("a").querySelector('input[type="number"]'),"12");
  await change(planRow("a").querySelector('input[placeholder="담당자"]'),"작업자");
  await click(buttonText(planRow("a"),"출고")); await act(async()=>confirmation()); await render();
  assert.equal(stock.find(w=>w.id==="a").qty,28);
  assert.equal(stock.find(w=>w.id==="a").shippingPlan.qty,18);
  assert.equal(logs.length,logBeforePlan+1);
  assert.ok(!("shippingPlan" in logs[logs.length-1][1]));
  assert.match(tab("출고대기").textContent,/38 EA/);
  // Reserved units may not be directly shipped to a different destination.
  await click(tab("전체 재고"));
  await change(lot("a").querySelector('input[type="number"]'),"11");
  await change(lot("a").querySelector("select"),"직접입력");
  await change(lot("a").querySelector('input[placeholder="거래처 직접 입력"]'),"다른 출고처");
  await change(lot("a").querySelector('input[placeholder="담당자"]'),"작업자");
  const blockedWrites=writes.length;
  await click(lot("a").querySelector("button")); await act(async()=>confirmation()); await render();
  assert.equal(writes.length,blockedWrites);
  assert.equal(stock.find(w=>w.id==="a").qty,28);
  adminMode=true; await render(); await click(tab("출고대기"));
  await click(buttonText(planRow("b"),"수정"));
  await change(document.querySelector('[aria-label="예정수량 b"]'),"15");
  await change(document.querySelector('[aria-label="예상출고일"]'),"2026-11-05");
  await click(planButton()); await act(async()=>confirmation()); await render();
  assert.equal(stock.find(w=>w.id==="b").shippingPlan.date,"2026-11-05");
  assert.equal(stock.find(w=>w.id==="b").shippingPlan.qty,15);
  await click(buttonText(planRow("b"),"취소")); await act(async()=>confirmation()); await render();
  assert.equal(stock.find(w=>w.id==="b").shippingPlan,null);
  assert.equal(stock.find(w=>w.id==="b").qty,40);
  assert.equal(logs.length,logBeforePlan+1);
  await change(planRow("a").querySelector('input[placeholder="담당자"]'),"작업자");
  await click(buttonText(planRow("a"),"출고")); await act(async()=>confirmation()); await render();
  assert.equal(stock.find(w=>w.id==="a").shippingPlan,null);
  assert.equal(stock.find(w=>w.id==="a").qty,10);
  assert.match(tab("출고대기").textContent,/0 EA/);
  assert.equal(logs.length,logBeforePlan+2);
  console.log("PASS shipment instructions: batch create, partial shipment, worker restrictions, destination reservation, edit, cancel, completion and no planning Sheets logs");
  // Batch shipment keeps LOT-level shipment records and commits all selected stock atomically.
  const batchPlan = {qty:8,date:"2026-11-10",destination:"이엔씨",updatedAt:"test",revision:"batch-test"};
  stock = stock.map(w=>["a","b"].includes(w.id)?{...w,shippingPlan:{...batchPlan}}:w);
  adminMode=false;await render();
  const batchButton=()=>document.querySelector('[data-testid="batch-ship"]');
  await change(document.querySelector('[aria-label="일괄 출고 담당자"]'),"일괄 담당");
  await change(planRow("a").querySelector('input[type="number"]'),"3");
  assert.match(batchButton().textContent,/2 LOT \/ 11 EA/);
  const beforeBatch={transactions,writes:writes.length,logs:logs.length};
  await click(batchButton());
  const savedStock=stock;
  stock=stock.map(w=>w.id==="b"?{...w,shippingPlan:{...w.shippingPlan,revision:"changed"}}:w);
  await act(async()=>confirmation());
  assert.equal(writes.length,beforeBatch.writes);
  assert.equal(logs.length,beforeBatch.logs);
  assert.equal(stock.find(w=>w.id==="a").qty,10);
  stock=savedStock;await render();
  await click(batchButton());await act(async()=>confirmation());await render();
  assert.equal(transactions,beforeBatch.transactions+2);
  assert.equal(stock.find(w=>w.id==="a").qty,7);
  assert.equal(stock.find(w=>w.id==="a").shippingPlan.qty,5);
  assert.equal(stock.find(w=>w.id==="b").qty,32);
  assert.equal(stock.find(w=>w.id==="b").shippingPlan,null);
  const batchRecords=writes.slice(beforeBatch.writes).filter(op=>op.kind==="set").map(op=>op.data);
  assert.equal(batchRecords.length,2);
  assert.deepEqual(batchRecords.map(r=>r.qty).sort((a,b)=>a-b),[3,8]);
  assert.ok(batchRecords.every(r=>r.operator==="일괄 담당"&&r.destination==="이엔씨"&&!r.shippingPlan));
  assert.equal(logs.length,beforeBatch.logs+2);
  assert.ok(logs.slice(beforeBatch.logs).every(log=>log[2]==="일괄 담당"&&!log[1].shippingPlan));
  assert.match(tab("출고대기").textContent,/5 EA/);
  console.log("PASS atomic batch shipment: stale LOT blocks entire shipment, shared operator, separate history, partial remainder and actual-only Sheets logs");
  await click(tab("전체 재고"));
  stock = stock.filter(w => w.id !== "a" && w.id !== "b");
  await render();
  assert.equal(group(), undefined);
  stock = [];
  await render();
  assert.equal(rows().length, 0);
  assert.match(document.body.textContent, /대기 물량 없음/);
  const beforePreview = { transactions, writes: writes.length, logs: logs.length };
  await act(async () => root.render(React.createElement(sandbox.Preview)));
  const previewCounts = document.querySelector("main").textContent.match(/(\d+)개 제품 묶음,\s*(\d+)개 로트/);
  assert.ok(previewCounts, "demo describes the available sample groups and LOTs");
  assert.equal(rows().length, Number(previewCounts[1]));
  assert.equal(rows().reduce((sum, row) => sum + Number(row.querySelector("button").textContent.match(/(\d+)\s*개 로트/)[1]), 0), Number(previewCounts[2]));
  assert.equal(historyYear().value, "2026");
  assert.equal(historyMonth(2026, 10).getAttribute("aria-pressed"), "true");
  await expandHistory();
  assert.equal(historyRows().length, 2);
  await click(historyMonth(2026, 9));
  await expandHistory();
  assert.equal(historyRows().length, 1);
  await change(historyYear(), "2025");
  await click(historyMonth(2025, 12));
  await expandHistory();
  assert.equal(historyRows().length, 1);
  await change(historyYear(), "2026");
  await click(historyMonth(2026, 10));
  const groupLotCount = Number(group().querySelector("button").textContent.match(/(\d+)\s*개 로트/)[1]);
  await click(group().querySelector("button"));
  assert.equal(document.querySelectorAll('[data-testid^="shipping-lot-"]').length, groupLotCount);
  const example = document.querySelector('[data-testid^="shipping-lot-"]');
  assert.match(example.textContent, /MIX-TEST-/);
  assert.doesNotMatch(example.textContent, /MIX LOT 확인 필요/);
  await change(example.querySelector('input[type="number"]'), "1");
  await change(example.querySelector("select"), "이엔씨");
  await change(example.querySelector('input[placeholder="담당자"]'), "예시 담당");
  await click(example.querySelector("button"));
  assert.match(document.querySelector('[role="status"]').textContent, /실제 출고가 저장되지 않습니다/);
  assert.deepEqual({ transactions, writes: writes.length, logs: logs.length }, beforePreview);
  console.log("PASS demo stock and cross-month/year history are populated and never transact or send Sheets logs, even with a valid shipment form");
  await act(async () => root.unmount());
  console.log("PASS exhausted groups disappear and empty stock remains readable");
})().catch(error => { console.error(error); process.exitCode = 1; });
