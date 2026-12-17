import React, { useRef, useState } from "react";

// Installation identity belongs to this browser profile, never a worker or a lot.
const STORAGE = "dasan.mes.tablet.v1";
const SHA = /^[a-f0-9]{7,64}$/i;
const DEVICE = /^[A-F0-9]{12}$/;
const screens = {
  dashboard: "대시보드", step0: "발주 관리", step1: "원재료 창고", step2: "혼합",
  step3: "1차 성형", step4: "2차 성형", step5: "열처리", step5_shrink: "수축률 측정",
  step6: "검수/가공", step7: "건조", step8: "포장", step9: "완제품 창고",
  tracking: "이력 추적", settings: "설정",
};
const screenName = step => typeof step === "string" && Object.prototype.hasOwnProperty.call(screens, step) ? screens[step] : "";
const validVersion = value => typeof value === "string" && SHA.test(value);
let deviceId;
let confirmed;
const pending = new Map();
const retryAt = new Map();
let nextRead = 0;
let reading = false;

export function getTabletName() {
  if (deviceId) return deviceId;
  try {
    const stored = window.localStorage.getItem(STORAGE);
    if (DEVICE.test(stored)) {
      deviceId = stored;
      return deviceId;
    }
    const bytes = window.crypto.getRandomValues(new Uint8Array(6));
    const id = Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("").toUpperCase();
    window.localStorage.setItem(STORAGE, id);
    const saved = window.localStorage.getItem(STORAGE);
    if (DEVICE.test(saved)) deviceId = saved;
    return deviceId || "미등록";
  } catch {
    // A disabled local store must neither block production nor create a new ID every reload.
    return "미등록";
  }
}

function confirmedSteps(key, version) {
  let entry;
  try {
    entry = JSON.parse(window.localStorage.getItem(key));
  } catch { /* The in-memory acknowledgement survives a failed local write. */ }
  return [entry, confirmed].flatMap(item =>
    item?.version === version && Array.isArray(item.steps) ? item.steps.filter(screenName) : []);
}

// Called when an installed build opens a screen. No listener, polling or timer-based writes.
export async function reportTabletVersion({ version, step, db }) {
  if (!validVersion(version) || !screenName(step) || !db) return false;
  const id = getTabletName();
  if (!DEVICE.test(id)) return false;
  const cache = STORAGE + "." + id;
  const key = version + ":" + step;
  if (pending.has(key)) return pending.get(key);
  if ((retryAt.get(key) || 0) > Date.now()) return false;
  const save = async () => {
    if (confirmedSteps(cache, version).includes(step)) return true;
    await db.save(id, { version, step, reportedAt: db.timestamp() });
    // Firestore must acknowledge this write before a future mount may skip it.
    confirmed = { version, steps: [...new Set([...confirmedSteps(cache, version), step])] };
    try { window.localStorage.setItem(cache, JSON.stringify(confirmed)); } catch { /* memory only */ }
    retryAt.delete(key);
    return true;
  };
  const task = Promise.resolve().then(() => {
    const locks = window.navigator?.locks;
    return locks?.request ? locks.request(cache, save) : save();
  }).catch(() => {
    retryAt.set(key, Date.now() + 60000);
    return false;
  }).finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}

function reportTime(value) {
  try {
    const ms = value?.toMillis?.() ?? (value?.seconds * 1000);
    if (!Number.isFinite(ms) || ms <= 0) return null;
    const text = new Date(ms + 9 * 3600000).toISOString().slice(0, 16).replace("T", " ");
    return { text, old: Date.now() - ms > 7 * 86400000 };
  } catch { return null; }
}

export default function TabletVersions({ version, db }) {
  const dialog = useRef(null);
  const [rows, setRows] = useState(null);
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);

  const refresh = async () => {
    const wait = Math.ceil((nextRead - Date.now()) / 1000);
    if (reading || wait > 0) {
      setNotice(reading ? "조회 중입니다." : wait + "초 후 다시 조회할 수 있습니다.");
      return;
    }
    reading = true;
    nextRead = Date.now() + 30000;
    setLoading(true);
    setNotice("");
    setRows(null);
    try {
      const docs = await db.load();
      setRows(docs.slice(0, 40));
    } catch (error) {
      const code = error?.code;
      setNotice(code === "permission-denied" || code === "unauthenticated"
        ? "단말 현황을 조회할 권한이 없습니다."
        : code === "resource-exhausted" ? "조회 한도를 초과했습니다. 잠시 후 다시 시도하세요."
        : "단말 현황을 불러오지 못했습니다. 서버 연결을 확인하세요.");
    } finally {
      reading = false;
      setLoading(false);
    }
  };
  const open = () => {
    const node = dialog.current;
    if (node.showModal) node.showModal();
    else node.setAttribute("open", "");
    if (!rows && !notice && !loading) refresh();
  };
  const close = () => {
    const node = dialog.current;
    if (node.close) node.close();
    else node.removeAttribute("open");
  };

  return <>
    <button type="button" onClick={open} className="shrink-0 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50">단말 버전</button>
    <dialog ref={dialog} aria-label="단말 버전" className="m-auto w-[94vw] max-w-2xl rounded-2xl bg-white p-5 text-left text-sm text-slate-800 shadow-xl backdrop:bg-slate-900/40">
      <div className="flex items-center gap-2">
        <h2 className="mr-auto text-base font-bold">단말 버전</h2>
        <button type="button" onClick={refresh} disabled={loading} className="rounded-lg bg-indigo-600 px-3 py-2 font-bold text-white disabled:opacity-50">다시 조회</button>
        <button type="button" onClick={close} className="rounded-lg border px-3 py-2">닫기</button>
      </div>
      <p className="my-3 text-xs leading-5 text-slate-600">
        이 화면의 버전 <strong>{validVersion(version) ? version.slice(0, 8) : "미확인"}</strong>과 비교합니다.
        최근 보고한 최대 40대만 표시하며, 새 버전에서 화면별로 처음 접속할 때만 기록됩니다.
        마지막 보고 시각은 현재 접속 여부를 의미하지 않습니다.
      </p>
      <div role="status">{loading ? "조회 중입니다." : notice || (rows?.length === 0 ? "보고된 단말이 없습니다." : "")}</div>
      {rows?.length > 0 && <div className="max-h-[55vh] overflow-auto">
        <table className="w-full whitespace-nowrap text-left text-xs">
          <thead className="sticky top-0 bg-slate-100"><tr>
            {["단말 ID", "보고 화면", "버전", "비교", "마지막 보고 (한국 시간)"].map(label => <th key={label} className="p-2">{label}</th>)}
          </tr></thead>
          <tbody>{rows.map(row => {
            const time = reportTime(row.reportedAt);
            const known = validVersion(row.version) && validVersion(version);
            const same = known && row.version === version;
            return <tr key={row.id} className="border-b">
              <td className="p-2 font-mono">{DEVICE.test(row.id) ? row.id : "미등록"}</td>
              <td className="p-2">{screenName(row.step) || "미확인"}</td>
              <td className="p-2 font-mono">{validVersion(row.version) ? row.version.slice(0, 8) : "미확인"}</td>
              <td className={same ? "p-2 font-bold text-emerald-700" : "p-2 font-bold text-amber-800"}>{!known ? "미확인" : same ? "일치" : "다름"}</td>
              <td className="p-2">{time?.text || "시각 미확인"}{time?.old && <span className="ml-1 text-amber-800">7일 경과</span>}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
    </dialog>
  </>;
}
