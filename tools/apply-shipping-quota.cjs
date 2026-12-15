// Use the same guarded build integration as the finished goods master.
// The test suite also uses this function on unbuilt source. No network or DB access.
const fs = require("node:fs");
const path = require("node:path");

function applyShippingQuota(source) {
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  let text = source.replace(/\r\n/g, "\n");
  if (text.includes("const [planQuotaError, setPlanQuotaError]")) {
    if (!text.includes("const isQuotaExceeded =") || !text.includes("ctx.setPlanQuota?.(limited)") ||
        !text.includes("return () => subscriptions.forEach(")) throw Error("Incomplete shipping quota integration");
    return source;
  }
  function once(before, after) {
    const start = text.indexOf(before);
    if (start < 0 || text.lastIndexOf(before) !== start) {
      throw Error("Expected one shipping quota integration point: " + before.slice(0, 60));
    }
    text = text.slice(0, start) + after + text.slice(start + before.length);
  }

  once("  const [toast, setToast] = useState(null);",
    `  const [toast, setToast] = useState(null);
  const [liveSync, setLiveSync] = useState("loading");
  const [planQuota, setPlanQuota] = useState(false);`);
  once("    if (!isUnlocked) return;",
    "    if (!isUnlocked || liveSync !== \"ready\") return;");
  once("  }, [wipList, shippingHistory, orderList, inventoryHistory, isUnlocked]);",
    "  }, [wipList, shippingHistory, orderList, inventoryHistory, isUnlocked, liveSync]);");
  once("  const ctx = { showToast, showConfirm };",
    "  const ctx = { showToast, showConfirm, setPlanQuota };");
  once("    onAuthStateChanged(auth, setUser);",
    "    return onAuthStateChanged(auth, setUser);");
  once("    const setupListener = (col, setter) => onSnapshot(getColRef(col), (snap) => setter(snap.docs.map((d) => ({ id: d.id, ...d.data() }))));",
    `    const subscriptions = [], current = new Set();
    let failed = false;
    setLiveSync("loading");
    const listen = (col, receive) => {
      let initialized = false;
      subscriptions.push(onSnapshot(getColRef(col), { includeMetadataChanges: true }, snap => {
        if (snap.metadata.fromCache) {
          current.delete(col);
          initialized = false;
          if (!failed) setLiveSync("offline");
          return;
        }
        current.add(col);
        if (!initialized || snap.docChanges().length) {
          receive(snap);
          initialized = true;
        }
        if (!failed && current.size === subscriptions.length) setLiveSync("ready");
      }, error => {
        failed = true;
        setLiveSync(prev => prev === "quota" || isQuotaExceeded(error) ? "quota" : "error");
      }));
    };
    const setupListener = (col, setter) => listen(col, snap => setter(snap.docs.map(d => ({ id: d.id, ...d.data() }))));`);
  once("    onSnapshot(getColRef(\"equipment\"), (snap) => {",
    "    listen(\"equipment\", (snap) => {");
  once(`    });
  }, [user, isUnlocked]);`,
    `    });
    return () => subscriptions.forEach(unsubscribe => unsubscribe());
  }, [user, isUnlocked]);`);
  once(`          <div className="text-sm text-slate-600 bg-slate-100 px-3 py-1.5 rounded-full flex items-center font-bold">
            <span className="w-2 h-2 rounded-full bg-green-500 mr-2 animate-pulse"></span> 클라우드 실시간 동기화
          </div>`,
    `          <div role="status" className={\`text-sm px-3 py-1.5 rounded-full flex items-center font-bold \${planQuota || liveSync === "quota" || liveSync === "error" ? "bg-red-50 text-red-700" : "bg-slate-100 text-slate-600"}\`}>
            {planQuota || liveSync === "quota" ? "데이터베이스 사용 한도 초과" :
              liveSync === "error" ? "동기화 오류 · 재접속 필요" :
              liveSync === "offline" ? "서버 연결 대기 · 최신 정보 미확인" :
              liveSync === "loading" ? "서버 데이터 확인 중" :
              <><span className="w-2 h-2 rounded-full bg-green-500 mr-2 animate-pulse"></span> 클라우드 실시간 동기화</>}
          </div>`);
  once(`};

const compareFinishedProductGroups = (a, b) => {`,
    `};

const isQuotaExceeded = error =>
  /(?:^|\\/)resource-exhausted$/.test(error?.code || "") || /quota exceeded/i.test(error?.message || "");

const compareFinishedProductGroups = (a, b) => {`);
  once("  const planBusy = useRef(false);",
    `  const planBusy = useRef(false);
  const [planQuotaError, setPlanQuotaError] = useState(false);`);
  once(`        setPlanSelection({}); setWarehouseTab("pending"); ctx.showToast("출고지시 등록 완료", "success");
      } catch(e) {ctx.showToast(e?.message || "출고지시 등록 실패","error");}`,
    `        setPlanQuotaError(false);
        ctx.setPlanQuota?.(false);
        setPlanSelection({}); setWarehouseTab("pending"); ctx.showToast("출고지시 등록 완료", "success");
      } catch(e) {
        const limited = isQuotaExceeded(e);
        setPlanQuotaError(limited);
        ctx.setPlanQuota?.(limited);
        ctx.showToast(limited ? "사용 한도 초과로 출고지시를 저장하지 못했습니다." : e?.message || "출고지시 등록 실패","error");
      }`);
  once("        <h3 className=\"font-bold text-amber-900\">출고지시 등록 / 변경</h3>",
    `        <h3 className="font-bold text-amber-900">출고지시 등록 / 변경</h3>
        {planQuotaError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm font-bold text-red-800">
          데이터베이스 사용 한도 초과로 출고지시가 저장되지 않았습니다. 선택한 LOT와 수량은 이 화면에 유지됩니다. 한도가 복구되면 출고대기 목록을 확인한 뒤 다시 등록해 주세요.
        </p>}`);
  return text.replace(/\n/g, newline);
}

module.exports = { applyShippingQuota };
if (require.main === module) {
  const file = path.join(__dirname, "..", "src", "App.js");
  const original = fs.readFileSync(file, "utf8");
  const updated = applyShippingQuota(original);
  if (updated !== original) fs.writeFileSync(file, updated);
}
