import React, { useEffect, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { initializeApp as initialize } from "firebase/app";
import { getAuth as authFor, onAuthStateChanged as authChanges, signInAnonymously as signIn } from "firebase/auth";
import {
  getFirestore as storeFor, collection as makeCollection, doc as documentRef, onSnapshot as listen,
  setDoc as write, deleteDoc as remove, addDoc as add, runTransaction as transaction,
  serverTimestamp as timestamp, query, orderBy, limit, getDocsFromServer
} from "firebase/firestore";
import TabletVersions, { reportTabletVersion, getTabletName } from "./TabletVersions";

const VERSION = process.env.REACT_APP_MES_RELEASE;
const tag = document.currentScript;
const transfer = tag?.__dasanUpdate;
const preview = ["mix-labels","shipping-groups"].includes(new URLSearchParams(window.location.search).get("preview"));
const rootSession = transfer?.session || null;
let active = !transfer;
const holds = new Map();
let lastAction = Date.now(), composing = false, interaction = 0;
let screen, host, root, disposed = false;
let status = "", setBanner = () => {}, signal = () => {};
let pending = null, checking = false, stopped = false, stage = null;
let retryAfter = 0, pollId, wakeId;
const QUIET = 20000;
const holdOff = () => { lastAction = Date.now(); };

// A live page and its staged successor share one SDK instance. New subscribers
// are attached before old subscribers leave, including collection listeners.
// Replay only the latest snapshot from the same ref and metadata policy.
function createServices() {
  const listeners = new Map();
  let writes = 0, rev = 0;
  const watch = (ref, ...args) => {
    const options = typeof args[0] === "object" ? args.shift() : null;
    const [notify, onError] = args;
    const key = JSON.stringify([ref.type, ref.path, !!options?.includeMetadataChanges]);
    let group = listeners.get(key);
    const subscriber = {notify, onError};
    if (!group) {
      group = { clients: new Set([subscriber]), stop: null, value: null, error: null,
        tracksMetadata: !!options?.includeMetadataChanges };
      listeners.set(key, group);
      const push = value => {
        group.value = value;
        rev++;
        for (const client of [...group.clients]) client.notify(value);
      };
      const fail = error => {
        group.error = error;
        rev++;
        for (const client of [...group.clients]) client.onError?.(error);
      };
      try {
        group.stop = options ? listen(ref,options,push,fail) : listen(ref,push,fail);
      } catch (error) { listeners.delete(key); throw error; }
    } else {
      group.clients.add(subscriber);
      const first=group.value, fault=group.error;
      Promise.resolve().then(()=>{
        if(!group.clients.has(subscriber)) return;
        if(fault) onError?.(fault);
        else if(first && !group.error && group.value===first) notify(first);
      });
    }
    return () => {
      if (!group.clients.delete(subscriber) || group.clients.size) return;
      listeners.delete(key);
      group.stop?.();
    };
  };
  const track = async task => {
    writes++; rev++;
    try { return await task(); }
    finally { writes--; rev++; }
  };
  return {
    initialize,authFor,authChanges,signIn,storeFor,makeCollection,documentRef,write,remove,add,transaction,
    timestamp,query,orderBy,limit,getDocsFromServer,watch,track,rev:()=>rev,
    busy:()=>writes > 0 || [...listeners.values()].some(l =>
      l.value?.metadata?.hasPendingWrites && (l.tracksMetadata || !!l.value.metadata.fromCache)),
  };
}
const services = transfer?.services || createServices();
export const initializeApp = config => {
  if (transfer && services.config !== JSON.stringify(config)) throw Error("MES project changed");
  if (!services.instance) {
    services.config = JSON.stringify(config);
    services.instance = services.initialize(config);
  }
  return services.instance;
};
export const getAuth = services.authFor, getFirestore = services.storeFor, doc = services.documentRef;
export const serverTimestamp = services.timestamp, collection = services.makeCollection, onSnapshot = services.watch;
export const onAuthStateChanged = services.authChanges;
export const signInAnonymously = auth => auth?.currentUser ? Promise.resolve() : services.signIn(auth);
const protectedWrite = fn => (...args) => {
  if (!active || disposed) return Promise.reject(Error("화면 준비 중입니다. 잠시 후 다시 시도해 주세요."));
  return services.track(()=>fn(...args)).finally(holdOff);
};
export const setDoc = protectedWrite(services.write), deleteDoc = protectedWrite(services.remove);
export const addDoc = protectedWrite(services.add), runTransaction = protectedWrite(services.transaction);
export const sendSheet = protectedWrite((...args)=>window.fetch(...args));
export const sessionForUpdate = () => rootSession;
const tabletDb = () => {
  const ref = services.makeCollection(services.storeFor(services.instance), "artifacts",
    typeof __app_id === "undefined" ? "dasan-mes-app" : __app_id, "public","data","tabletReleases");
  return {
    timestamp: services.timestamp,
    save: (id,record)=>setDoc(services.documentRef(ref,id),record),
    load: async () => {
      const snaps = await services.track(()=>services.getDocsFromServer(services.query(ref,services.orderBy("reportedAt","desc"),services.limit(40))));
      return snaps.docs.map(d=>({...d.data(), id:d.id}));
    }
  };
};

export function useUpdateHold(block,reason) {
  useLayoutEffect(()=>{
    if (!block) return;
    const id = Symbol();
    holds.set(id,reason);
    return ()=>{holds.delete(id);holdOff();};
  },[!!block,reason]);
}
export function useRelease(state) {
  const [enabled, setEnabled] = useState(active);
  const [message, setMessage] = useState(status);
  useLayoutEffect(()=>{
    screen=state; setBanner=setMessage; signal=()=>setEnabled(true);
    return ()=>{screen=null; setBanner=()=>{};};
  });
  useEffect(()=>{
    if (!enabled || !active || !state.isUnlocked || state.isAdmin || state.liveSync !== "ready" ||
        !state.user?.uid || !VERSION || preview) return;
    Promise.resolve().then(()=>reportTabletVersion({version:VERSION, step:state.activeStep, db:tabletDb()})).catch(()=>{});
  },[enabled, state.isUnlocked,state.isAdmin,state.activeStep,state.user?.uid,state.liveSync]);
  return {enabled,message};
}
export function ReleaseBar({admin, message}) {
  if (!VERSION || preview) return null;
  return <div className="flex flex-wrap justify-end gap-2 items-center text-xs">
    {message && <span role="status" className="bg-amber-50 text-amber-900 rounded px-2 py-1">{message}</span>}
    {admin ? <TabletVersions version={VERSION} db={tabletDb()} /> :
      <span className="text-slate-500" title="현재 태블릿 식별자와 적용 버전">{getTabletName()} · {VERSION.slice(0,8)}</span>}
  </div>;
}
function announce(text) {
  if (status === text || disposed) return;
  status = text; setBanner(text);
}
function visible() { return !document.hidden && window.navigator.onLine !== false; }
function reason() {
  if (!screen || !active || disposed || !visible()) return "연결 확인 중";
  const focused=document.activeElement;
  const blankLogin=!screen.isUnlocked && focused?.type==="password" && !focused.value;
  if (composing || interaction || (screen.pinInput && !screen.isUnlocked) ||
      (!blankLogin && focused?.matches('input:not([type=button]),textarea,select,[contenteditable=true]'))) return "입력 중";
  if (screen.confirmDialog || document.querySelector('dialog[open], [role=dialog][aria-modal=true], #root .fixed.inset-0')) return "확인창 열림";
  if (screen.isUnlocked && (!screen.user?.uid || screen.auth?.currentUser?.uid !== screen.user.uid || screen.liveSync !== "ready")) return "동기화 확인 중";
  if (screen.pendingLogs.length || screen.orderReconcileInFlightRef.current || services.busy()) return "저장 또는 전송 중";
  if (holds.size) return holds.values().next().value;
  if (Date.now()-lastAction < QUIET) return "작업 종료 확인 중";
  return "";
}
const identity = s=>JSON.stringify([s?.isUnlocked,s?.isAdmin,s?.activeStep,s?.user?.uid]);
const asset = (value,ext) => typeof value?.path === "string" &&
  new RegExp("^/static/"+ext+"/main\\.[0-9a-f]{8,64}\\."+ext+"$").test(value.path) &&
  /^sha384-[A-Za-z0-9+/]{64}$/.test(value.integrity);
async function readManifest() {
  const ctl = new AbortController();
  const timer = setTimeout(()=>ctl.abort(),10000);
  try {
    const response = await window.fetch("/mes-release.json",{cache:"no-store",credentials:"omit",redirect:"error",signal:ctl.signal});
    if (!response.ok) throw Error("Manifest unavailable");
    const data = await response.json();
    if (data.format !== 1 || !/^[a-f0-9]{7,64}$/.test(data.version) || !asset(data.js,"js") || !asset(data.css,"css")) throw Error("Invalid release");
    return data;
  } finally { clearTimeout(timer); }
}
function activity(event) {
  holdOff();
  if (event.type==="compositionstart") composing=true;
  if (event.type==="compositionend") composing=false;
  if (event.type==="pointerdown") interaction=1;
  if (/^pointer(up|cancel)$/.test(event.type)) interaction=0;
  if (stage) stage.abort(false);
}
const events=["pointerdown","pointerup","pointercancel","keydown","click","input","change","compositionstart","compositionend","submit","wheel","touchstart","visibilitychange","focusin"];
let lastCheck=0;
async function poll() {
  if (stopped || !visible() || checking || stage || Date.now()-lastCheck < 59000) return;
  checking=true; lastCheck=Date.now();
  try {
    const data = await readManifest();
    if (stopped) return;
    pending=data.version===VERSION ? null : data;
    if (!pending) announce("");
  } catch (_) { pending=null; announce("버전 확인 지연 · 현재 화면 유지"); }
  finally {checking=false;}
}
function tick() {
  if (stopped || !pending || stage || checking || Date.now()<retryAfter) return;
  const waiting = reason();
  if (waiting) return announce("업데이트 대기 중 · "+waiting);
  stageVersion(pending);
}
function resume() { holdOff(); void poll(); }
function start() {
  lastCheck = Date.now();
  pollId = setInterval(poll,60000);
  wakeId = setInterval(tick,1000);
  for(const name of events)document.addEventListener(name,activity,true);
  window.addEventListener("online",resume);
  document.addEventListener("visibilitychange",resume);
}
function stop() {
  stopped=true;
  clearInterval(pollId);clearInterval(wakeId);
  for(const name of events)document.removeEventListener(name,activity,true);
  window.removeEventListener("online",resume);
  document.removeEventListener("visibilitychange",resume);
}

function stageVersion(release) {
  const initial=identity(screen), revision=services.rev();
  const node = document.createElement("div");
  const css = document.createElement("link");
  const js = document.createElement("script");
  const oldCss = document.querySelector('link[rel="stylesheet"][href*="/static/css/main."]');
  const previous = host;
  let child, loaded=false, ended=false, verify=false, settle=0;
  const session = Object.freeze({isUnlocked:screen.isUnlocked,isAdmin:screen.isAdmin,activeStep:screen.activeStep,uid:screen.user?.uid});
  const invalid = () => reason() || initial !== identity(screen) || revision !== services.rev();
  const clear = () => {
    ended=true; clearTimeout(deadline);clearInterval(probe);
    css.onload=css.onerror=js.onerror=js.onload=null;
    if (js.__dasanUpdate) {
      js.__dasanUpdate.cancelled=true;
      delete js.__dasanUpdate.connect;
      delete js.__dasanUpdate.fail;
    }
    js.remove();stage=null;
  };
  const abort = failed => {
    if (ended) return;
    clear();css.remove();
    if(child) Promise.resolve().then(child.close);
    retryAfter=Date.now()+(failed?120000:2500);
    if (failed) pending=null;
    announce(failed?"업데이트 보류 · 현재 화면 유지":"업데이트 대기 중");
  };
  const advance = async () => {
    if (ended || verify) return;
    if (invalid()) return abort(false);
    if (!loaded || !child || !child.ready()) {settle=0;return;}
    if (++settle<3) return;
    verify=true;
    try {
      const latest=await readManifest();
      if (ended) return;
      if (latest.version!==release.version || latest.js.integrity!==release.js.integrity ||
          latest.css.integrity!==release.css.integrity) return abort(true);
      if(invalid() || !child.ready()) return abort(false);
      if (!previous.isConnected || !node.childElementCount || previous!==document.getElementById("root")) return abort(true);
      const before=previous.querySelector("main");
      const scroll=before?.scrollTop||0;
      // This is the only handoff. No navigation, reload, synthetic submission or
      // playback of input. The old React tree stays mounted up to this point.
      node.id="root";
      previous.replaceWith(node);
      css.media="all";
      node.querySelector("main")?.scrollTo?.(0,scroll);
      clear();stop();disposed=true;active=false;
      child.activate();
      oldCss?.remove();
      try {root.unmount();} catch (_) { /* old version is already detached */ }
    } catch (_) {abort(true);}
  };
  const deadline=setTimeout(()=>abort(true),30000);
  const probe=setInterval(advance,200);
  stage={abort};
  announce("새 버전 준비 중 · 작업 가능");
  css.rel="stylesheet";css.media="not all";css.href=release.css.path;
  css.integrity=release.css.integrity;css.crossOrigin="anonymous";
  css.onload=()=>{loaded=true;};css.onerror=()=>abort(true);
  js.src=release.js.path;js.integrity=release.js.integrity;js.crossOrigin="anonymous";
  js.__dasanUpdate={session, services, node, expected:release.version, cancelled:false,
    connect:instance=>{if (ended)instance.close();else child=instance;},fail:()=>abort(true)};
  js.onload=()=>{if (!child) abort(true);};js.onerror=()=>abort(true);
  document.head.append(css,js);
}
class PrepareBoundary extends React.Component {
  constructor(props){super(props);this.state={failed:false};}
  static getDerivedStateFromError(error) {
    if (active) throw error;
    return {failed:true};
  }
  componentDidCatch(){transfer?.fail?.();}
  render(){return this.state.failed ? null : this.props.children;}
}
export function launch(view) {
  if (transfer && (transfer.cancelled || transfer.expected!==VERSION || preview)) {
    transfer.fail?.();return;
  }
  host=transfer?.node || document.getElementById("root");
  root=createRoot(host);
  if (transfer) {
    transfer.connect({
      close(){disposed=true;root.unmount();},
      ready(){
        if(disposed || !screen || identity(screen)!==JSON.stringify([rootSession.isUnlocked,rootSession.isAdmin,rootSession.activeStep,rootSession.uid])) return false;
        return !rootSession.isUnlocked || (screen.liveSync==="ready" && screen.auth?.currentUser?.uid===rootSession.uid);
      },
      activate(){
        active=true;signal();holdOff();start();
      }
    });
    root.render(<PrepareBoundary>{view()}</PrepareBoundary>);
  } else {
    root.render(view());
    if (!preview && VERSION) start();
  }
}
