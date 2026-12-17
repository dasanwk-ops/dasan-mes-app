import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Printer, X, ChevronLeft, ChevronRight } from "lucide-react";
import { MIX_STOCK, MIX_KINDS, makeMixPlan, labelRow, labelCsv, sameSource } from "./mixLabels.mjs";

function download(plan, kind) {
  const a = document.createElement("a");
  const file = new Blob([labelCsv(plan, kind)], { type: "text/csv;charset=utf-8" });
  a.href = URL.createObjectURL(file);
  a.download = plan.source.lot + "_" + MIX_STOCK[kind].file;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

function StockPanel({ kind, lot, plan, service }) {
  const sample = !service;
  const directOnly = plan.series === "123";
  const { title, file, size } = MIX_STOCK[kind];
  const count = plan.counts[kind];
  const [index, setIndex] = useState(1);
  const [job, setJob] = useState(undefined);
  const [watchError, setWatchError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  useEffect(() => directOnly ? undefined : service?.watch(kind, setJob, () => setWatchError(true)), [service, kind, directOnly]);
  const n = Math.min(index, count);
  const row = labelRow(plan, kind, n);
  const current = job?.wipId === lot.id && job.source && sameSource(job, lot) && job.weight === plan.weight;
  const waiting = job?.status === "pending" || job?.status === "processing";
  const ready = job?.status === "ready";
  const status = {
    pending: "현장 PC 수신 대기", processing: "CSV 생성 중", ready: "BarTender 준비 완료",
    error: "준비 실패", cancelled: "요청 취소"
  }[job?.status];
  const previous = job?.source?.lot || "이전 로트";
  const run = async action => {
    if (lock.current) return;
    if (action === "send" && ready && !window.confirm(
      previous + " " + title + " " + job.count + "장의 인쇄가 끝났는지 확인해 주세요.\n" +
      file + "을 " + lot.mixLot + " " + count + "장으로 다시 준비할까요?"
    )) return;
    if (action === "cancel" && !window.confirm(previous + " " + title + " 대기 요청을 취소할까요?")) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (action === "cancel") await service.cancel(kind, job);
      else {
        const local = action === "download";
        const fresh = await service.submit(lot, plan, kind, job, local);
        if (local) download(fresh, kind);
      }
    } catch (e) {
      setError(e.message || "요청에 실패했습니다. 현장 PC 연결을 확인해 주세요.");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const nav = "rounded border bg-white p-1.5 disabled:opacity-30";
  return <section className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col gap-3 min-w-0">
    <div className="flex items-center justify-between">
      <div><h3 className="font-black text-base">{title} 라벨</h3>
        <div className="text-xs text-slate-500 mt-1">{size} · {file}</div></div>
      <strong className="text-xl text-indigo-700">{count}장</strong>
    </div>
    <div className="bg-slate-100 p-3 rounded-lg flex items-center justify-center min-h-[150px]">
      <div style={{containerType:"inline-size", aspectRatio:kind === "bin" ? "100/40" : "70/9"}}
        className="w-full flex flex-col items-center justify-evenly bg-white text-black leading-none shadow-sm whitespace-nowrap font-bold">
        <span style={{fontSize:kind === "bin" ? "7cqw" : "4.15cqw"}}>{row.LINE1}</span>
        <span style={{fontSize:kind === "bin" ? "6cqw" : "4.15cqw"}}>{row.LINE2}</span>
        {kind === "bin" && <>
          <span style={{fontSize:"5cqw"}}>{row.LINE3}</span>
          <span style={{fontSize:"5cqw"}}>{row.LINE4}</span>
        </>}
      </div>
    </div>
    <div className="flex items-center justify-between gap-2 text-xs font-bold">
      <span>{kind === "bin" ? plan.batches + " · 총 " + plan.weight + " kg" : "20개씩 · 총 " + plan.source.qty + "개"}</span>
      <div className="flex items-center gap-2">
        <button type="button" className={nav} aria-label={title + " 이전 장"} disabled={n <= 1} onClick={() => setIndex(n-1)}><ChevronLeft size={14}/></button>
        <button type="button" className="underline underline-offset-2" aria-label={title + (n === count ? " 첫 장" : " 마지막 장")} onClick={() => setIndex(n === count ? 1 : count)}>{row.POSITION}</button>
        <button type="button" className={nav} aria-label={title + " 다음 장"} disabled={n >= count} onClick={() => setIndex(n+1)}><ChevronRight size={14}/></button>
      </div>
    </div>
    {sample ? <button type="button" onClick={() => download(plan,kind)}
      className="mt-auto flex items-center justify-center gap-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 py-3 font-bold text-sm text-white">
      <Printer size={16}/>{title} {count}장 · 시험 CSV 받기
    </button> : directOnly ? <>
      <p className="text-xs text-slate-600">1:23 실험용은 CSV를 받아 현장 PC에서 출력하세요.</p>
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
      <button type="button" disabled={busy} onClick={() => run("download")}
        className="mt-auto rounded-lg bg-indigo-600 hover:bg-indigo-700 py-3 text-sm text-white font-bold">
        {title} {count}장 · CSV 직접 받기
      </button>
    </> : <>
    <div aria-live="polite" className="text-xs leading-5 min-h-[40px] text-slate-600">
      {watchError ? "연결 상태를 확인할 수 없습니다. CSV를 직접 받을 수 있습니다."
        : job === undefined ? "연결 확인 중…" : !job ? "출력 요청 전"
        : <div className={job.status === "error" ? "text-red-700" : ready && current ? "text-emerald-700 font-bold" : ""}>
          {current ? "이 로트" : previous + " (다른 작업)"} · {status} · {job.count}장
          {job.status === "error" && <p>{job.message}</p>}
          {job.status === "pending" && <button type="button" disabled={busy} onClick={() => run("cancel")} className="ml-2 underline">대기 취소</button>}
        </div>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
    </div>
    <button type="button" disabled={busy || waiting || watchError || job === undefined} onClick={() => run("send")}
      className="mt-auto flex items-center justify-center gap-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 py-3 font-bold text-sm text-white disabled:opacity-50">
      <Printer size={16}/>{title} {count}장 {current && ready ? "재출력" : "출력"}
    </button>
    <button type="button" disabled={busy} onClick={() => run("download")} className="font-bold text-xs text-slate-600 underline underline-offset-2">CSV 직접 받기</button>
    </>}
  </section>;
}

function LabelDialog({ close, lot, plan, service, problem }) {
  const dialog = useRef(null);
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
  return createPortal(<dialog ref={dialog} onCancel={close} aria-label="MIX 라벨 출력"
    className="m-auto rounded-2xl p-0 w-[94vw] max-w-3xl max-h-[90vh] overflow-auto shadow-xl backdrop:bg-slate-900/60 text-slate-800">
    <div className="flex items-center justify-between p-5 border-b">
      <div><h2 className="text-lg font-black">MIX 라벨 출력</h2>
        <div className="font-mono text-sm text-indigo-700 font-bold mt-1">{lot.mixLot}</div></div>
      <button type="button" onClick={close} aria-label="닫기" className="p-2 bg-slate-100 rounded-lg"><X size={18}/></button>
    </div>
    {problem ? <p role="alert" className="text-red-700 p-5">{problem}</p> :
      <div className="p-4 bg-slate-50">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {MIX_KINDS.map(kind => <StockPanel key={kind} {...{kind, lot, plan, service}} />)}
        </div>
        <p className="text-xs leading-5 text-slate-600 mt-3">배합실 이관 시 부착하세요. 각 버튼은 해당 종류의 전체 매수를 준비합니다.
          준비 완료 후 BarTender에서 로트와 매수를 확인하고 사본 1부로 모든 레코드를 인쇄하세요.</p>
        <p className="text-xs leading-5 text-slate-600 mt-1">현장 MIX 연결 프로그램을 설치하기 전에는 [CSV 직접 받기]를 사용하세요. 파일을 직접 받을 때는 출력 요청을 따로 보내지 마세요.</p>
      </div>}
  </dialog>, document.body);
}

export default function MixLabelControls({ lot, bomKg, service }) {
  const [open, setOpen] = useState(false);
  let plan, problem;
  try { plan = makeMixPlan(lot, bomKg); } catch (e) { problem = e.message; }
  return <>
    <button type="button" onClick={() => setOpen(true)}
      className="inline-flex flex-col items-center justify-center gap-1 px-3 py-2 rounded-lg border border-indigo-200 bg-white hover:bg-indigo-50 text-indigo-700 font-bold whitespace-nowrap">
      <span className="text-xs flex items-center gap-1"><Printer size={14}/>라벨 출력</span>
      {plan && <span className="text-[10px]">혼합통 {plan.counts.bin} · 트레이 {plan.counts.tray}</span>}
    </button>
    {open && <LabelDialog close={() => setOpen(false)} {...{lot, plan, service, problem}} />}
  </>;
}

export function MixLabelPreview() {
  const [qty, setQty] = useState("96");
  const [weight, setWeight] = useState("61.091");
  const [series, setSeries] = useState("234");
  const [shade, setShade] = useState("BL3");
  const [height, setHeight] = useState("25");
  const lot = { id:"sample", mixLot:"MIX-TEST-001", type:series + " " + shade, height, currentStep:"step1", qty, singleWeight:628 };
  let plan, issue;
  try { plan = makeMixPlan(lot, weight, true); } catch (e) { issue = e.message; }
  const input = "block rounded-lg px-2 py-2 mt-1 w-full bg-white border text-sm text-slate-900";
  return <main className="min-h-screen bg-slate-100 text-slate-900 p-4 sm:py-10">
    <div className="max-w-3xl mx-auto">
      <div className="flex justify-between items-center gap-3">
        <span className="font-black text-indigo-700 text-sm">다산산업 MES · 원재료 창고</span>
        <span className="text-xs font-bold text-amber-900 bg-amber-100 rounded px-2 py-1">시험 전용</span>
      </div>
      <h1 className="text-2xl font-black mt-4">MIX 라벨 출력 시험</h1>
      <p className="text-sm text-slate-600 mt-2 mb-5">시험 값은 자유롭게 바꿀 수 있습니다. 작업지시와 실제 프린터에는 전달되지 않습니다.</p>
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 bg-white p-4 border rounded-xl text-xs font-bold text-slate-600 mb-4">
        <label>제품<select value={series} className={input} onChange={e=>setSeries(e.target.value)}><option value="234">2:34</option><option value="345">3:45</option></select></label>
        <label>색상<select value={shade} className={input} onChange={e=>setShade(e.target.value)}>{["BL2","BL3","B1","A1","A2"].map(s=><option key={s}>{s}</option>)}</select></label>
        <label>두께<select value={height} className={input} onChange={e=>setHeight(e.target.value)}>{["20","22","25","30","35"].map(h=><option key={h} value={h}>{h}T</option>)}</select></label>
        <label>총 수량 (개)<input type="number" min="1" className={input} value={qty} onChange={e=>setQty(e.target.value)}/></label>
        <label>총 중량 (kg)<input type="number" min="0.001" step="0.001" className={input} value={weight} onChange={e=>setWeight(e.target.value)}/></label>
      </div>
      {issue ? <p role="alert" className="text-red-700">{issue}</p> :
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">{MIX_KINDS.map(kind =>
          <StockPanel key={kind} {...{kind, lot, plan}} />)}</div>}
      <p className="text-xs leading-5 text-slate-600 mt-4">통당 15 kg, 트레이당 20개로 계산합니다. 가운데 장 번호를 누르면 마지막 장과 첫 장을 번갈아 볼 수 있습니다. 시험 화면의 중량과 수량은 독립적으로 입력합니다.</p>
    </div>
  </main>;
}
