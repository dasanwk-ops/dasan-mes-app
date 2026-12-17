// Offline React integration test. All records and ratios below are synthetic fixtures.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const babel = require("@babel/core");
const { JSDOM } = require("jsdom");
const dom = new JSDOM("<div id='root'></div>", { url: "https://test.invalid/?preview=shipping-groups" });
global.window = dom.window;
global.document = window.document;
Object.defineProperty(global, "navigator", { value: window.navigator, configurable: true });
global.IS_REACT_ACT_ENVIRONMENT = true;
const React = require("react");
const { createRoot } = require("react-dom/client");
const { Simulate } = require("react-dom/test-utils");
const root = createRoot(document.getElementById("root"));
const act = React.act || require("react-dom/test-utils").act;
const copy = structuredClone;
const records = new Map();
const read = key => copy(records.get(key));
const rows = collection => [...records].filter(([key]) => key.startsWith(collection + "/")).map(([, item]) => copy(item));
const write = (ref, value, options) => records.set(ref.path, copy(options?.merge ? { ...read(ref.path), ...value } : value));
let serial = 0;
const firestore = {
  collection: (...args) => args.at(-1),
  doc: (...args) => args.length === 1 ? { id: "fixture-" + ++serial } : { path: args.slice(-2).join("/"), id: args.at(-1) },
  serverTimestamp: () => 1,
  setDoc: async (...args) => { write(...args); },
  runTransaction: async (_, callback) => {
    const writes = [];
    const result = await callback({
      get: async ref => {
        assert.equal(writes.length, 0, "transaction must read before writing");
        return { exists: () => records.has(ref.path), data: () => read(ref.path) };
      },
      set: (...args) => writes.push(args),
      update: (ref, value) => writes.push([ref, value, { merge: true }])
    });
    writes.forEach(args => write(...args));
    return result;
  }
};

// On a fresh checkout, run the same build integrations against a private copy.
// Never apply them to the working tree as part of a test.
function prepareApp(source) {
  if (source.includes("const TRIAL_COLORS =")) return source;
  const { execFileSync } = require("node:child_process");
  const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "mes-trial-"));
  const file = path.join(tmp, "src", "App.js");
  try {
    fs.mkdirSync(path.dirname(file));
    fs.mkdirSync(path.join(tmp, "tools"));
    fs.writeFileSync(file, source);
    const build = require("../package.json").scripts["prepare:base"] + " && node tools/apply-production-safety.cjs";
    for (const [, script] of build.matchAll(/node tools\/(apply-[a-z0-9-]+\.cjs)/g)) {
      const copy = path.join(tmp, "tools", script);
      fs.copyFileSync(path.join(__dirname, script), copy);
      execFileSync(process.execPath, [copy], { cwd: tmp, windowsHide: true });
    }
    return fs.readFileSync(file, "utf8");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// Run the actual screens and event handlers, with no Firebase SDK or network access.
function load(name, extra = "") {
  const raw = fs.readFileSync(path.join(__dirname, "../src", name), "utf8");
  const source = (name === "App.js" ? prepareApp(raw) : raw) + extra;
  const code = babel.transformSync(source, {
    babelrc: false, configFile: false, presets: ["@babel/preset-react"],
    plugins: ["@babel/plugin-transform-modules-commonjs"]
  }).code;
  const sandbox = {
    exports: {}, window, document, console, URLSearchParams, process: { env: {} }, fetch: async () => ({}),
    require(id) {
      if (id === "react" || id === "lucide-react") return require(id);
      if (id === "firebase/firestore") return firestore;
      if (id === "firebase/app" || id === "firebase/auth") return {};
      if (id === "./MixLabelControls" || id === "./FinishedGoodsMaster.jsx") return () => null;
      if (id.startsWith("./")) return load(path.extname(id) ? id : id + ".js");
      throw Error("Unexpected dependency " + id);
    }
  };
  vm.runInNewContext(code, sandbox, { filename: name });
  return sandbox.exports;
}
const app = load("App.js", `
  export { trialAmounts, getDocRef, newTrialWipRef, mergeMasterSettings, normalizeProductType, getProductRatios, getFinishedStock, getOrderProgress,
    Step10Settings, Step0OrderManagement, Step1MaterialWarehouse, Step2Mixing, Step7Drying };
`);
const all = (selector, el = document) => [...el.querySelectorAll(selector)];
const btn = (text, el) => all("button", el).find(b => b.textContent.includes(text));
const click = async el => {
  assert.ok(el && !el.disabled, "Expected an enabled button " + el?.textContent);
  await act(async () => el.click());
};
const change = async (el, value) => {
  assert.ok(el, "Missing input for " + value);
  el.value = String(value);
  await act(async () => Simulate.change(el));
};
const ctx = {
  showConfirm: (_, callback) => callback(),
  showToast: (message, kind) => { ctx.last = { message, kind }; }
};
let masterSettings = app.mergeMasterSettings({ RATIO_BY_COLOR: { BL3: { "4Y-W": 0.5, "4Y-Y": 0.5, "5E-P": 0 } } });
const orders = () => [...rows("orderList"), ...rows("trialOrderList")];
const lots = () => [...rows("wipList"), ...rows("trialWipList")];
const render = async (screen, props = {}) => act(async () => root.render(React.createElement(screen, {
  ctx, masterSettings, trialReady: true, orderList: orders(), wipList: lots(),
  inventory: rows("inventory"), inventoryHistory: rows("inventoryHistory"), shippingHistory: [], ...props
})));
const powders = ["4YF", "4YF-Y"];
const trialButton = shade => all("form button").find(b => b.textContent.replace(":", "").includes("123 " + shade));
const trialMode = () => document.querySelector('[aria-label="실험용 생산"]');
const submit = async () => act(async () => Simulate.submit(document.querySelector("form")));

async function orderTrial(shade, count) {
  await click(trialButton(shade));
  const [unit, qty] = all('form input[type="number"]');
  await change(unit, 400);
  await change(qty, count);
  await submit();
  const [order] = rows("trialOrderList");
  assert.ok(order?.isExperimental, JSON.stringify(ctx.last));
  assert.match(order.id, /^T123_/);
  assert.equal(rows("orderList").length, 0);
  assert.equal(order.color, "123 " + shade);
  return order;
}

function labels(lot) {
  const { makeMixPlan, labelCsv } = load("mixLabels.mjs");
  const plan = makeMixPlan(lot);
  for (const kind of ["bin", "tray"]) {
    const csv = labelCsv(plan, kind);
    assert.equal(csv.split("\r\n").length, 2);
    assert.ok(csv.includes(lot.mixLot));
    assert.match(csv, /"1:23","BL3"/);
    assert.doesNotMatch(csv, /3:45|2:34|GTIN|UDI/);
  }
}

async function productionRegression() {
  await render(app.Step0OrderManagement);
  for (const product of ["345 BL3", "234 B1"]) {
    await click(btn(product));
    assert.ok(!trialMode().checked && !trialMode().disabled);
    await submit();
    const [order] = rows("orderList");
    assert.ok(order, JSON.stringify(ctx.last));
    assert.equal(order.color, product);
    assert.equal(order.isExperimental, false);
    assert.equal(rows("trialOrderList").length, 0);
    assert.ok(Object.values(order.reqBOM).some(weight => weight > 0));
    assert.ok(powders.every(mat => !(mat in order.reqBOM)));
    records.clear();
  }
}

async function drying() {
  // Jump past unrelated molding, furnace and inspection stages.
  const [lot] = lots();
  records.set("trialWipList/" + lot.id, { ...lot, currentStep: "step7" });
  const dryingRoom = { temp: "60", humidity: "20", operator: "TEST", completionData: {} };
  records.set("equipment/dryingRoom", dryingRoom);
  await render(app.Step7Drying, { dryingRoom });
  await click(btn("건조 시작"));
  assert.equal(lots()[0].currentStep, "step7_drying");
  await render(app.Step7Drying, { dryingRoom });
  const count = records.size;
  await click(btn("건조 및 시험 완료"));
  const [finished] = lots();
  assert.equal(finished.currentStep, "trialDone", JSON.stringify(ctx.last));
  assert.ok(!finished.packLot);
  assert.equal(records.size, count, "No production LOT counter or label request");
  assert.equal(app.getFinishedStock(lots(), []).length, 0);
  assert.equal(app.getOrderProgress(orders()[0], lots(), []).remainingQty, 2);
  const complete = { ...orders()[0], status: "생산완료", qty: finished.qty };
  const progress = app.getOrderProgress(complete, lots(), []);
  assert.equal(progress.status, "시험 완료");
  assert.equal(progress.remainingQty + progress.shippedQty, 0);
  assert.equal(rows("orderList").length + rows("wipList").length, 0);
}

async function test() {
  const child = app.newTrialWipRef();
  assert.match(child.path, /^trialWipList\/T123_/);
  assert.notEqual(child.path, app.newTrialWipRef().path);
  assert.equal(app.getDocRef("wipList", "base").path, "wipList/base");
  for (const grams of [17, 400, 913, 7201, 15000, 15001, 31234]) {
    const blend = app.trialAmounts(grams / 1000, { "4YF": 0.5, "4YF-Y": 0.25, "5E-P": 0.25 });
    assert.equal(Object.values(blend).reduce((a,b) => a + Math.round(1000*b), 0), grams);
  }
  await productionRegression();
  assert.equal(app.normalizeProductType("BL3"), "345 BL3");
  assert.equal(app.normalizeProductType("123 BL3"), "123 BL3");
  assert.deepEqual([...masterSettings.PRODUCT_COLORS].filter(c => c.startsWith("123 ")).sort(), ["123 B1", "123 BL3"]);
  for (const mat of powders) assert.equal(masterSettings.MATERIAL_TYPES.filter(m => m === mat).length, 1);
  for (const product of ["345 BL3", "234 B1"]) {
    const ratios = app.getProductRatios(masterSettings, product);
    for (const mat of powders) assert.ok(!ratios[mat]);
  }
  assert.equal(app.getProductRatios(masterSettings, "345 BL3")["4Y-W"], 0.5);

  await render(app.Step0OrderManagement);
  for (const shade of ["BL3", "B1"]) {
    await click(trialButton(shade));
    assert.ok(trialMode().checked && trialMode().disabled);
    await submit();
    assert.equal(orders().length, 0, "Do not fall back to a production recipe");
  }
  await click(btn("234 BL3"));
  assert.ok(!trialMode().disabled && !trialMode().checked);
  await click(btn("345 BL3"));
  assert.ok(!trialMode().disabled && !trialMode().checked);

  await render(app.Step10Settings);
  const ratioInput = (shade, mat) => document.querySelector('[aria-label="123 ' + shade + " " + mat + '"]');
  const save = () => click(btn("마스터 설정 전체 저장"));
  await change(ratioInput("BL3", "4YF"), 0.5);
  await change(ratioInput("BL3", "4YF-Y"), 0.25);
  await save();
  assert.ok(!read("equipment/settings"), "An incomplete blend must not save");
  await change(ratioInput("BL3", "4YF-Y"), 0.5);
  await change(ratioInput("B1", "4YF"), 0.25);
  await change(ratioInput("B1", "4YF-Y"), 0.5);
  await change(ratioInput("B1", "5E-P"), 0.25);
  await save();
  masterSettings = app.mergeMasterSettings(read("equipment/settings"));
  assert.equal(masterSettings.RATIO_BY_COLOR["123 B1"]["5E-P"], 0.25);
  assert.ok(!masterSettings.RATIO_BY_COLOR["123 BL3"]["5E-P"]);
  assert.equal(masterSettings.RATIO_BY_COLOR["123 BL3"]["4YF-Y"], 0.5);
  assert.equal(masterSettings.RATIO_BY_COLOR["345 BL3"]["4Y-W"], 0.5);

  await render(app.Step0OrderManagement, { trialReady: false });
  await click(trialButton("B1"));
  assert.ok(document.querySelector('form button[type="submit"]').disabled);
  await render(app.Step0OrderManagement);
  const [unit, qty] = all('form input[type="number"]');
  assert.equal(unit.value, "", "A trial must not inherit a production unit weight");
  await change(unit, 400);
  await change(qty, 10);
  // A stale master on another terminal must not submit a changed recipe.
  const updated = copy(masterSettings);
  updated.RATIO_BY_COLOR["123 B1"] = copy(updated.RATIO_BY_COLOR["123 BL3"]);
  records.set("equipment/settings", updated);
  await submit();
  assert.equal(orders().length, 0);
  records.set("equipment/settings", copy(masterSettings));
  const b1 = await orderTrial("B1", 10);
  assert.deepEqual(b1.reqBOM, { "4YF": 1, "4YF-Y": 2, "5E-P": 1 });
  records.delete("trialOrderList/" + b1.id);
  const order = await orderTrial("BL3", 12);
  assert.deepEqual(order.reqBOM, { "4YF": 2.4, "4YF-Y": 2.4 });
  assert.equal(order.trialRatios["4YF"], 0.5);
  // Editing the master must not change material deductions for existing orders.
  masterSettings.RATIO_BY_COLOR["123 BL3"] = copy(masterSettings.RATIO_BY_COLOR["123 B1"]);
  records.set("equipment/settings", copy(masterSettings));
  await render(app.Step0OrderManagement);
  const release = async n => {
    await change(document.querySelector('input[placeholder="수량"]'), n);
    await click(btn("공정 투입"));
  };
  await release(11);
  assert.equal(lots().length, 0);
  await release(10);
  const [wip] = rows("trialWipList");
  assert.ok(wip?.isExperimental, JSON.stringify(ctx.last));
  assert.match(wip.id, /^T123_/);
  assert.equal(rows("wipList").length, 0);
  assert.equal(wip.type, "123 BL3");
  assert.deepEqual(wip.trialRatios, order.trialRatios);
  assert.equal(wip.qty, 10);
  assert.equal(wip.currentStep, "step1");

  await render(app.Step1MaterialWarehouse);
  await click(btn("일괄 입고 등록"));
  await change(document.querySelector('input[type="date"]'), "2025-01-01");
  for (const mat of powders) {
    const card = all("span").find(el => el.textContent === mat && el.parentElement.textContent.includes("LOT")).parentElement.parentElement;
    await change(card.querySelector('input[type="text"]'), "TEST-" + mat);
    await change(card.querySelector('input[type="number"]'), 8);
  }
  await click(btn("입고 처리"));
  assert.equal(rows("inventory").length, 2);
  assert.ok(rows("inventory").every(item => item.date === "2025-01-01"));
  assert.ok(rows("inventoryHistory").every(item => item.receiptDate === "2025-01-01"));
  assert.deepEqual(rows("inventoryHistory").map(h => h.materialType).sort(), powders);
  await change(document.querySelector('input[placeholder="작업자"]'), "TEST");
  await click(btn("배합실 이관"));
  assert.equal(lots()[0].currentStep, "step2", JSON.stringify(ctx.last));
  assert.equal(Number(lots()[0].weight), 4);
  const mixLot = lots()[0];
  await render(app.Step2Mixing);
  const selects = all("select");
  assert.equal(selects.length, 2);
  for (const select of selects) {
    assert.equal(select.options.length, 2);
    await change(select, select.options[1].value);
  }
  await change(document.querySelector('input[placeholder="작업자 성명"]'), "TEST");
  await click(btn("배합 완료 및 재고 차감"));
  assert.equal(lots()[0].currentStep, "step3", JSON.stringify(ctx.last));
  assert.deepEqual(rows("inventory").map(item => item.weight), [6, 6]);
  assert.deepEqual(rows("inventoryHistory").filter(h => h.type === "OUT").map(h => h.materialType).sort(), powders);
  await drying();
  labels(mixLot);
  console.log("PASS production regression, trial shades, settings, order, release limit, receipt, mixing, CSV labels, drying and dispatch isolation");
}
test().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => act(async () => root.unmount()));
