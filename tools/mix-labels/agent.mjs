// Independent from the UDI worker. Run from the MIX subfolder of dasan-print.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
const here = path.dirname(fileURLToPath(import.meta.url));
const { MIX_STOCK, MIX_KINDS, labelCsv, verifyRequest, makeMixPlan } =
  await import(fs.existsSync(path.join(here, "mixLabels.mjs")) ? "./mixLabels.mjs" : "../../src/mixLabels.mjs");

export function writeLabels(dir, job, kind, wip) {
  const plan = verifyRequest(job, kind, wip);
  const file = MIX_STOCK[kind].file;
  const csv = labelCsv(plan, kind);
  const dest = path.join(dir, file);
  const backup = path.join(dir, "history", plan.source.lot + "_" + job.requestId + "_" + file);
  fs.mkdirSync(path.dirname(backup), { recursive: true });
  for (const target of [backup, dest]) {
    const temp = target + "." + randomUUID() + ".tmp";
    try {
      fs.writeFileSync(temp, csv, { encoding: "utf8", flag: "wx" });
      fs.renameSync(temp, target);
    } finally {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
  }
  return { file, count: plan.counts[kind] };
}

export function makeSamples(dir) {
  const sample = makeMixPlan({ currentStep: "step1", mixLot: "MIX-TEST-001", type: "234 BL3",
    height: "25", qty: 96, singleWeight: 628 }, 61.091, true);
  for (const kind of MIX_KINDS) {
    const target = path.join(dir, MIX_STOCK[kind].file);
    if (!fs.existsSync(target)) fs.writeFileSync(target, labelCsv(sample, kind), { flag: "wx" });
  }
}

// One owner per stock. A second PC cannot claim a job that is in progress.
const LEASE = 120000;
export async function prepare(db, root, kind, dir, timestamp) {
  if (!MIX_KINDS.includes(kind)) throw Error("Unknown MIX stock");
  const ref = root.collection("mixLabelQueue").doc(kind);
  const owner = randomUUID();
  const claim = await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const job = snap.data();
    if (!job) return null;
    const now = snap.readTime.toMillis();
    const age = now - job.requestedAt?.toMillis?.();
    if (job.status === "processing") {
      const left = LEASE - (now - job.startedAt?.toMillis?.());
      if (left > 0) return { retry: left + 1000 };
    } else if (job.status !== "pending") return null;
    let wip;
    try {
      if (!Number.isFinite(age) || age < 0 || age > 10 * 60 * 1000) throw Error("10분이 지난 요청입니다. 다시 요청하세요.");
      if (typeof job.wipId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(job.wipId)) throw Error("잘못된 작업 ID");
      wip = (await tx.get(root.collection("wipList").doc(job.wipId))).data();
      verifyRequest(job, kind, wip);
    } catch (e) {
      if (e.code) throw e;
      tx.update(ref, { status: "error", message: e.message, endedAt: timestamp() });
      return null;
    }
    tx.update(ref, { status: "processing", owner, startedAt: timestamp() });
    return { job, wip };
  });
  if (!claim || claim.retry) return claim;
  const { job, wip } = claim;
  let result;
  try {
    result = { ...writeLabels(dir, job, kind, wip), status: "ready", preparedAt: timestamp() };
    console.log(job.source.lot, result.file, result.count + "장 준비 완료 · BarTender에서 인쇄하세요.");
  } catch (e) {
    console.error("MIX CSV 저장 실패", e.message);
    result = { status: "error", message: "CSV 저장 실패. 파일 잠금 또는 폴더 권한을 확인한 뒤 다시 요청하세요.", endedAt: timestamp() };
  }
  await db.runTransaction(async tx => {
    const latest = (await tx.get(ref)).data();
    if (latest?.owner === owner && latest.requestId === job.requestId && latest.status === "processing") {
      tx.update(ref, result);
    }
  });
  return null;
}

function start() {
  const require = createRequire(import.meta.url);
  const { initializeApp, cert } = require("firebase-admin/app");
  const { getFirestore, FieldValue } = require("firebase-admin/firestore");
  const key = path.resolve(here, "..", "key.json");
  if (!fs.existsSync(key)) throw Error("dasan-print 폴더 바로 아래에 MIX 폴더를 두세요. 키 파일을 복사할 필요가 없습니다.");
  const app = initializeApp({ credential: cert(key) });
  const db = getFirestore(app);
  const namespace = process.env.MIX_APP_ID;
  if (!namespace || !/^[a-zA-Z0-9_-]+$/.test(namespace)) throw Error("MIX 실행 파일에서 시작해 주세요.");
  const root = db.collection("artifacts").doc(namespace).collection("public").doc("data");
  console.log("DASAN MIX · 혼합통 / 생산 트레이 전용 · 수신 대기", here);
  for (const kind of MIX_KINDS) {
    let timer;
    const run = async () => {
      try {
        const result = await prepare(db, root, kind, here, () => FieldValue.serverTimestamp());
        if (result?.retry) schedule(result.retry);
      } catch (e) {
        console.error(kind, "처리 오류. 15초 후 다시 확인합니다.", e.code || e.message);
        schedule(15000);
      }
    };
    function schedule(ms) {
      clearTimeout(timer);
      timer = setTimeout(run, ms);
    }
    root.collection("mixLabelQueue").doc(kind).onSnapshot(snap => {
      clearTimeout(timer);
      const status = snap.data()?.status;
      if (status === "pending") schedule(0);
      if (status === "processing") schedule(LEASE + 1000);
    }, e => {
      console.error("MIX 연결 중단. 연결 상태를 확인하고 다시 시작하세요.", e.code || e.message);
      process.exit(1);
    });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--sample")) {
    makeSamples(here);
    console.log("샘플 확인 완료. 기존 파일은 보존했습니다. 인쇄 요청 및 서버 연결 없음.");
  } else start();
}
