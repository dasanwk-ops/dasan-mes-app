import React, { useState, useEffect, useRef } from "react";
import { getLabelManufacturingDate, confirmLabelManufacturingDate, manufacturingDateSourceLabel } from "./labelManufacturingDate";
import { FULLY_DEFECTIVE_STEP, isFullyDefectiveClosed, canCloseFullyDefective, hasActiveEquipmentReference } from "./fullyDefectiveClosure";
import { preparePackagingLot, prepareDryHandoffLot, DRY_HANDOFF_MFG_BASIS, assertPackagingLotMatchesLabel, splitPackagingIdentity, inspectPackagingLotIdentity, packagingLotLabelLines, F_PACKAGING_LOT_FORMAT, makeFLotTestCsv } from "./packagingLot";
import { initializeApp } from "firebase/app";
import { getAuth, onAuthStateChanged, signInAnonymously } from "firebase/auth";
import { getFirestore, collection, doc, setDoc, deleteDoc, onSnapshot, runTransaction, serverTimestamp, addDoc } from "firebase/firestore";
import { LayoutDashboard, Package, Beaker, BoxSelect, Cylinder, Flame, Microscope, Wind, Printer, Plus, ArrowRight, CheckCircle2, AlertCircle, ShoppingCart, Calculator, History, X, Layers, Split, Edit2, Trash2, Save, Play, Thermometer, Droplets, Archive, Truck, Search, Database, RefreshCcw, Boxes, Lock, Settings } from "lucide-react";

// ==========================================
// [1] 대한민국 시간(KST) 및 유틸리티 함수
// ==========================================
const KST_TIMEZONE = "Asia/Seoul";
const formatKST = (date = new Date()) => {
  const parts = new Intl.DateTimeFormat("sv-SE", { timeZone: KST_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value || "00";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
};
const getKST = () => formatKST(); 
const getKSTDateOnly = () => getKST().slice(2, 10).replace(/-/g, "");
const cloneDeep = (value) => JSON.parse(JSON.stringify(value));

// ==========================================
// 제품군(345 / 234) 표시 및 기존 데이터 호환 유틸리티
// 기존 데이터가 BL3처럼 색상만 저장되어 있으면 345 제품군으로 간주합니다.
// ==========================================
const normalizeProductType = (value = "") => {
  const raw = String(value || "").trim().replace(/\s+/g, " ").toUpperCase();
  if (!raw) return "";
  if (/^(345|234)\s+/.test(raw)) return raw;
  return `345 ${raw}`;
};

const getProductShade = (value = "") => {
  const normalized = normalizeProductType(value);
  const parts = normalized.split(" ");
  return parts.length > 1 ? parts.slice(1).join(" ") : normalized;
};

// ==========================================
// 제품군 코드 추출
// 예: "345 BL3" → "345"
//     "234 B1"  → "234"
// ==========================================
const getProductSeries = (value = "") => {
  return normalizeProductType(value).split(" ")[0] || "345";
};

const getSeriesKey = (value = "") =>
  getProductSeries(value) === "234" ? "234" : "345";

const getSeriesWeight = (settings, productType, height) => {
  const series = getSeriesKey(productType);
  return (
    settings?.WEIGHT_BY_SERIES?.[series]?.[height] ??
    settings?.WEIGHT_BY_HEIGHT?.[height] ??
    0
  );
};

// 16T is available only for 234; shared/345 specifications stay unchanged.
const getSeriesHeights = (settings, productType) => {
  const heights = settings?.PRODUCT_HEIGHTS || DEFAULT_MASTER_SETTINGS.PRODUCT_HEIGHTS;
  return getSeriesKey(productType) === "234"
    ? ["16", ...heights.filter(height => String(height) !== "16")]
    : heights;
};

// Switching from 234 16T to 345 must not retain an unsupported thickness.
const getOrderProductSelection = (settings, order, color) => {
  const heights = getSeriesHeights(settings, color);
  const height = heights.find(h => String(h) === String(order.height))
    ?? heights.find(h => String(h) === "25")
    ?? heights[0];
  return { ...order, color, height, singleWeight: getSeriesWeight(settings, color, height) };
};

const getSeriesPressure = (settings, productType, stepKey) => {
  const series = getSeriesKey(productType);
  const fallback =
    stepKey === "step3"
      ? (series === "234" ? "72" : "70")
      : "250";

  return (
    settings?.TARGET_PRESSURE_BY_SERIES?.[series]?.[stepKey] ??
    settings?.TARGET_PRESSURE?.[stepKey] ??
    fallback
  );
};

const getSeriesTemperature = (settings, productType, furnaceKey) => {
  const series = getSeriesKey(productType);
  return (
    settings?.TARGET_TEMPERATURE_BY_SERIES?.[series]?.[furnaceKey] ??
    settings?.TARGET_TEMPERATURE?.[furnaceKey] ??
    "1050"
  );
};

// ==========================================
// SKU 자동 생성
// 예: "345 BL3", 25 → Z345BL325
//     "234 B1",  25 → Z234B125
// ==========================================
const getProductSKU = (type, height) => {
  const series = getProductSeries(type);
  const shade = getProductShade(type).replace(/\s+/g, "");
  return `Z${series}${shade}${height}`;
};

const getProductLabel = (value = "") => normalizeProductType(value);

// ==========================================
// LOT 관리 공통 함수
// mixLot  = 생산 LOT
// packLot = 포장/완제품/출고 LOT
// ==========================================
// 포장/라벨 LOT는 제조일 확인 후 최초 출력 요청과 함께 원자적으로 발급합니다.
// 예: 26101425TUS501. 이미 발급된 LOT는 재출력에서도 유지합니다.

const getPackagingLot = (item) => {
  return inspectPackagingLotIdentity(item).lot;
};

const getTraceMixLot = item => {
  const candidates = [item?.mixLot, item?.productionLot, item?.sourceLot, item?.originalLot, item?.lot];
  return candidates.map(value => String(value || "").trim()).find(value => /^MIX-/i.test(value)) || "";
};
const LotLink = ({ item }) => {
  const mixLot = getTraceMixLot(item);
  const finalLot = getPackagingLot(item);
  return <div className="mt-2 text-sm space-y-1">
    <div><span className="text-slate-500">생산 MIX LOT: </span><strong className={mixLot ? "text-slate-800" : "text-amber-700"}>{mixLot || "MIX LOT 확인 필요 (저장된 연결 정보 없음)"}</strong></div>
    <div><span className="text-slate-500">최종 포장 LOT: </span><strong className="text-indigo-700">{finalLot || "아직 발급되지 않음"}</strong></div>
  </div>;
};

const getProductionLot = (item) => {
  return String(
    item?.originalLot ||
    item?.productionLot ||
    item?.mixLot ||
    ""
  ).trim();
};

// ==========================================
// Google Apps Script 공통 URL
// ==========================================
const APPS_SCRIPT_URL =
  "https://script.google.com/macros/s/AKfycbwSFCG4atzwDP7QNKtI-DtAVpiNyWwVgINjPTS4NBmKnHPeehNJDAhQtMGaZR1jQL-Ulw/exec";

// 🚀 [글로벌 엔진] 구글 시트 전체 데이터 동기화
const syncToGoogleSheets = async (
  orderList,
  wipList,
  inventoryHistory,
  shippingHistory,
  ctx
) => {

  // ==========================================
  // 1. 완료 LOT + 출고 LOT 통합
  // ==========================================
 const mergedLots = {};

const wipFinished = (wipList || []).filter(
  (w) => w.currentStep === "done"
);

wipFinished.forEach((w) => {
  const productionLot =
    getProductionLot(w) ||
    getPackagingLot(w);

  if (!productionLot) return;

  mergedLots[productionLot] = {
    productionLot,
    packLot: getPackagingLot(w),
    type: w.type,
    height: w.height,
    qty: Number(w.qty) || 0,
    details: w.details || "",
    shrinkageRate: w.shrinkageStatus === "not_measured" ? "미측정" : w.shrinkageRate || "-",
  };
});

(shippingHistory || []).forEach((h) => {
  const productionLot =
    getProductionLot(h) ||
    h.lot ||
    "";

  if (!productionLot) return;

  if (!mergedLots[productionLot]) {
    mergedLots[productionLot] = {
      productionLot,
      packLot: h.packLot || h.lot || "",
      type: h.type,
      height: h.height,
      qty: 0,
      details: h.details || "",
      shrinkageRate: "-",
    };
  }

  mergedLots[productionLot].qty +=
    Number(h.qty) || 0;

  if (
    mergedLots[productionLot].shrinkageRate === "-"
  ) {
  
      const shrinkMatch = (h.details || "").match(
        /\[수축률:\s*([0-9.]+)/
      );

     if (shrinkMatch) {
  mergedLots[productionLot].shrinkageRate = shrinkMatch[1];
}
    }
  });

  const finishedLots = Object.values(mergedLots);

  // ==========================================
  // 2. 생산 완료 LOT 데이터
  // ==========================================
  const lotRecords = finishedLots
    .map((w) => {
      const details = w.details || "";

      const defectMatch = details.match(
        /불량\s*(\d+)개:\s*([^\]]+)/
      );

      const defectQty = defectMatch
        ? parseInt(defectMatch[1], 10)
        : 0;

      const defectReason = defectMatch
        ? defectMatch[2]
        : "-";

      // 가장 마지막 공정 날짜를 완료일로 사용
      const dateMatches = [
        ...details.matchAll(
          /\[(\d{4}-\d{2}-\d{2})\s/g
        ),
      ];

      const finishDate =
        dateMatches.length > 0
          ? dateMatches[dateMatches.length - 1][1]
          : getKST().split(" ")[0];

      return [
        finishDate,
        w.productionLot,
        getProductLabel(w.type),
        `${w.height}T`,
        Number(w.qty) || 0,
        defectQty,
        defectReason,
        w.shrinkageRate || "-",
        details,
      ];
    })
    .sort((a, b) =>
      String(b[0]).localeCompare(String(a[0]))
    );

  // ==========================================
  // 3. 월별 주주 보고용 요약
  // ==========================================
  const monthlyData = {};

  lotRecords.forEach((record) => {
    const month = record[0].substring(0, 7);
    const goodQty = Number(record[4]) || 0;
    const defQty = Number(record[5]) || 0;

    if (!monthlyData[month]) {
      monthlyData[month] = {
        total: 0,
        defect: 0,
      };
    }

    monthlyData[month].total +=
      goodQty + defQty;

    monthlyData[month].defect +=
      defQty;
  });

  const monthlySummary = Object.keys(monthlyData)
    .sort((a, b) => b.localeCompare(a))
    .map((month) => {
      const data = monthlyData[month];

      const defectRate =
        data.total > 0
          ? data.defect / data.total
          : 0;

      return [
        month,
        data.total,
        data.defect,
        defectRate,
      ];
    });

  // ==========================================
  // 4. 발주리스트
  // ==========================================
  const orderRows = [
    [
      "발주일자",
      "발주번호",
      "제품",
      "두께",
      "단중(g)",
      "발주수량(EA)",
      "현재 WIP(EA)",
      "누적 출고(EA)",
      "추가 생산 필요(EA)",
      "진행률",
      "상태",
    ],
    ...(orderList || []).map((order) => {
      const progress = getOrderProgress(
        order,
        wipList,
        shippingHistory
      );

      return [
        order.orderDate || "",
        order.orderNo || "",
        getProductLabel(order.color),
        `${order.height || ""}T`,
        Number(order.singleWeight) || 0,
        Number(order.qty) || 0,
        progress.wipQty,
        progress.shippedQty,
        progress.remainingQty,
        `${progress.percent}%`,
        progress.status,
      ];
    }),
  ];

  // ==========================================
  // 5. 원재료 입출고 내역
  // ==========================================
  const inventoryRows = [
    [
      "일시",
      "구분",
      "소재 종류",
      "LOT",
      "수량(kg)",
      "보정 전(kg)",
      "보정 후(kg)",
      "작업자",
      "비고",
    ],
    ...(inventoryHistory || []).map((h) => [
      h.date || "",
      h.type || "",
      h.materialType || "",
      h.lot || "",
      Number(h.qty) || 0,
      h.beforeWeight !== undefined
        ? Number(h.beforeWeight)
        : "",
      h.afterWeight !== undefined
        ? Number(h.afterWeight)
        : "",
      h.operator || "",
      h.note || "",
    ]),
  ];

  // ==========================================
  // 6. 생산이력
  // ==========================================
  const productionRows = [
    [
      "완료일",
      "생산 LOT",
      "제품",
      "두께",
      "양품수량(EA)",
      "불량수량(EA)",
      "불량사유",
      "수축률(%)",
      "상세 공정이력",
    ],
    ...lotRecords,
  ];

  // ==========================================
  // 7. 완제품 출고이력
  // ==========================================
  const shippingRows = [
    [
      "출고일시",
      "포장 LOT",
      "제품",
      "두께",
      "출고수량(EA)",
      "출고처",
      "담당자",
      "발주 ID",
      "상세이력",
    ],
    ...(shippingHistory || []).map((h) => [
      h.date || "",
      h.lot || "",
      getProductLabel(h.type),
      `${h.height || ""}T`,
      Number(h.qty) || 0,
      h.destination || "",
      h.operator || "",
      h.orderId || "",
      h.details || "",
    ]),
  ];

  // ==========================================
  // 8. Apps Script 전송
  // ==========================================
  const payload = {
    type: "FULL_SYNC",

    "발주리스트": orderRows,
    "원재료 입출고 내역": inventoryRows,
    "생산이력": productionRows,
    "완제품 출고이력": shippingRows,

    // 주주 보고용
    lotRecords,
    monthlySummary,
  };

  try {
    await fetch(APPS_SCRIPT_URL, {
      method: "POST",
      mode: "no-cors",
      headers: {
        "Content-Type": "text/plain",
      },
      body: JSON.stringify(payload),
    });

    if (ctx) {
      ctx.showToast(
        "구글 시트 전체 동기화 완료",
        "success"
      );
    }
  } catch (e) {
    console.error(
      "Google Sheets 동기화 실패:",
      e
    );

    if (ctx) {
      ctx.showToast(
        "시트 동기화 실패",
        "error"
      );
    }
  }
};


// ==========================================
// PROCESS_LOG 전용 공정 로그 전송
// FULL_SYNC와 완전히 분리되어 누적 저장됩니다.
// ==========================================
const logProcessToGoogleSheet = async (
  stepId,
  wipItem,
  operator,
  extraData = {}
) => {
 
  try {
    const payload = {
      type: "PROCESS_LOG",

      data: {
        stepId: stepId,

        timestamp: getKST(),

        lot:
  wipItem.packLot ||
  wipItem.lot ||
  wipItem.mixLot ||
  wipItem.orderNo ||
  "N/A",

productionLot:
  wipItem.originalLot ||
  wipItem.mixLot ||
  "",

        product: wipItem.type
          ? `${getProductLabel(wipItem.type)} ${wipItem.height}T`
          : wipItem.productCode || "N/A",

        qty:
          Number(wipItem.qty) || 0,

        defects:
          Number(extraData.defects) || 0,

        defectReason:
          extraData.defectReason || "-",

        worker:
          operator || "현장작업자",

        equipment:
          extraData.equipment || "-",

        conditions:
          extraData.conditions || "-",

       measurements:
  extraData.measurements || "-",

materials:
  extraData.materials || {},

details:
  extraData.details || "-",
      },
    };

    await fetch(APPS_SCRIPT_URL, {
      method: "POST",
      mode: "no-cors",
      headers: {
        "Content-Type": "text/plain",
      },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    console.error(
      `[${stepId}] PROCESS_LOG 전송 실패:`,
      error
    );
  }
};

// --- [Firebase Initialization] ---
export const isShippingGroupsPreview =
  new URLSearchParams(window.location.search).get("preview") === "shipping-groups";
const firebaseConfig = {
  apiKey: process.env.REACT_APP_FIREBASE_API_KEY || "AIzaSyDxHU5KH8Wdq6Ct73S-gUOvK2YqD7J23kI",
  authDomain: process.env.REACT_APP_FIREBASE_AUTH_DOMAIN || "dasanind-mes.firebaseapp.com",
  projectId: process.env.REACT_APP_FIREBASE_PROJECT_ID || "dasanind-mes",
  storageBucket: process.env.REACT_APP_FIREBASE_STORAGE_BUCKET || "dasanind-mes.firebasestorage.app",
  messagingSenderId: "782401133060",
  appId: "1:782401133060:web:e6997bdb37fad09dd1f351",
};
const app = isShippingGroupsPreview ? null : initializeApp(firebaseConfig);
const auth = app ? getAuth(app) : null;
const db = app ? getFirestore(app) : null;
const appId = typeof __app_id !== "undefined" ? __app_id : "dasan-mes-app";
const getColRef = (colName) => collection(db, "artifacts", appId, "public", "data", colName);
const getDocRef = (colName, docId) => doc(db, "artifacts", appId, "public", "data", colName, docId.toString());

// ==========================================
// 발주 수량 통합 계산 엔진
// Source of Truth: 현재 WIP + 누적 출고 이력
// releasedQty는 기존 데이터 호환용으로만 남기고 잔량 계산에는 사용하지 않습니다.
// ==========================================
const getOrderProgress = (order, wipList = [], shippingHistory = []) => {
  const orderQty = Math.max(0, Number(order?.qty) || 0);
  const orderId = String(order?.id || "");

  const linkedWip = (wipList || []).filter(
    (w) => String(w.orderId || "") === orderId
  );
  const linkedShipping = (shippingHistory || []).filter(
    (h) => String(h.orderId || "") === orderId
  );

  const wipQty = linkedWip
    .filter(w => !isFullyDefectiveClosed(w))
    .reduce((sum, w) => sum + Math.max(0, Number(w.qty) || 0), 0);

  const finishedStockQty = linkedWip
    .filter((w) => w.currentStep === "done")
    .reduce((sum, w) => sum + Math.max(0, Number(w.qty) || 0), 0);

  const shippedQty = linkedShipping.reduce(
    (sum, h) => sum + Math.max(0, Number(h.qty) || 0),
    0
  );

  // 과거 데이터 중 이미 완전히 종료됐지만 WIP/출고 이력이 남아있지 않은 건 보호
  const legacyClosed =
    linkedWip.length === 0 &&
    linkedShipping.length === 0 &&
    ["완료", "출고완료"].includes(order?.status);

  const rawCoveredQty = legacyClosed ? orderQty : wipQty + shippedQty;
  const coveredQty = Math.min(orderQty, rawCoveredQty);
  const remainingQty = Math.max(0, orderQty - coveredQty);
  const overQty = Math.max(0, rawCoveredQty - orderQty);

  let status = "대기중";
  if (order?.status === "취소") status = "취소";
  else if (legacyClosed || (orderQty > 0 && shippedQty >= orderQty)) status = "출고완료";
  else if (orderQty > 0 && finishedStockQty + shippedQty >= orderQty) status = "생산완료";
  else if (orderQty > 0 && coveredQty >= orderQty) status = "생산중";
  else if (coveredQty > 0) status = "부분투입";

  return {
    orderQty,
    wipQty,
    finishedStockQty,
    shippedQty,
    rawCoveredQty,
    coveredQty,
    remainingQty,
    overQty,
    percent: orderQty > 0
      ? Math.min(100, Math.floor((coveredQty / orderQty) * 100))
      : 0,
    status,
  };
};


const DEFAULT_MASTER_SETTINGS = {
  MATERIAL_TYPES: ["4Y-W", "4Y-W-S", "4Y-Y", "5E-P", "4Y-G"],
  PRODUCT_COLORS: [
    "345 BL0", "345 BL1", "345 BL2", "345 BL3", "345 A1", "345 A2", "345 B1",
    "234 BL2", "234 BL3", "234 B1", "234 A1", "234 A2"
  ],
  PRODUCT_HEIGHTS: ["20", "22", "25", "30", "35"],
  WEIGHT_BY_HEIGHT: { 20: 502, 22: 553, 25: 628, 30: 754, 35: 879 },
  WEIGHT_BY_SERIES: {
    "345": { 20: 502, 22: 553, 25: 628, 30: 754, 35: 879 },
    "234": { 16: 450, 20: 502, 22: 553, 25: 628, 30: 754, 35: 879 },
  },
  RATIO_BY_COLOR: {
    // 3:45 제품군: 기존 BOM 그대로 유지
    "345 BL0": { "4Y-W": 1.0,   "4Y-W-S": 0.0, "4Y-Y": 0.0,   "5E-P": 0.0,   "4Y-G": 0.0 },
    "345 BL1": { "4Y-W": 0.961, "4Y-W-S": 0.0, "4Y-Y": 0.03,  "5E-P": 0.004, "4Y-G": 0.005 },
    "345 BL2": { "4Y-W": 0.931, "4Y-W-S": 0.0, "4Y-Y": 0.055, "5E-P": 0.006, "4Y-G": 0.008 },
    "345 BL3": { "4Y-W": 0.915, "4Y-W-S": 0.0, "4Y-Y": 0.079, "5E-P": 0.006, "4Y-G": 0.0 },
    "345 A1":  { "4Y-W": 0.83,  "4Y-W-S": 0.0, "4Y-Y": 0.15,  "5E-P": 0.02,  "4Y-G": 0.0 },
    "345 A2":  { "4Y-W": 0.786, "4Y-W-S": 0.0, "4Y-Y": 0.174, "5E-P": 0.02,  "4Y-G": 0.02 },
    "345 B1":  { "4Y-W": 0.869, "4Y-W-S": 0.0, "4Y-Y": 0.12,  "5E-P": 0.011, "4Y-G": 0.0 },

    // 2:34 제품군: 4Y-W-S 전용 주원료 사용
    "234 BL2": { "4Y-W": 0.0, "4Y-W-S": 0.9565, "4Y-Y": 0.0390, "5E-P": 0.0045, "4Y-G": 0.0 },
    "234 BL3": { "4Y-W": 0.0, "4Y-W-S": 0.9380, "4Y-Y": 0.0560, "5E-P": 0.0060, "4Y-G": 0.0 },
    "234 B1":  { "4Y-W": 0.0, "4Y-W-S": 0.9004, "4Y-Y": 0.0920, "5E-P": 0.0076, "4Y-G": 0.0 },
    "234 A1":  { "4Y-W": 0.0, "4Y-W-S": 0.0, "4Y-Y": 0.0, "5E-P": 0.0, "4Y-G": 0.0 },
    "234 A2":  { "4Y-W": 0.0, "4Y-W-S": 0.0, "4Y-Y": 0.0, "5E-P": 0.0, "4Y-G": 0.0 },
  },
  TARGET_PRESSURE: { step3: "70", step4A: "250", step4B: "250" },
  TARGET_PRESSURE_BY_SERIES: {
    "345": { step3: "70", step4A: "250", step4B: "250" },
    "234": { step3: "72", step4A: "250", step4B: "250" },
  },
  TARGET_TEMPERATURE: { furnace1: "1050", furnace2: "1050", furnacelab: "1050" },
  TARGET_TEMPERATURE_BY_SERIES: {
    "345": { furnace1: "1050", furnace2: "1050", furnacelab: "1050" },
    "234": { furnace1: "1050", furnace2: "1050", furnacelab: "1050" },
  },
  SAFETY_THRESHOLD: { "4Y-W": "50", "4Y-W-S": "50", "4Y-Y": "50", "5E-P": "50", "4Y-G": "50" }
};

// 기존 MAIN Firebase 설정은 유지하면서 새 원재료/제품군만 안전하게 병합합니다.
// 기존 BL0~B1 키는 345 제품군으로 해석하여 저장된 BOM 값을 보존합니다.
const mergeMasterSettings = (loaded = {}) => {
  const merged = cloneDeep(DEFAULT_MASTER_SETTINGS);
  if (!loaded || typeof loaded !== "object") return merged;

  const loadedMaterialTypes = Array.isArray(loaded.MATERIAL_TYPES) ? loaded.MATERIAL_TYPES : [];
  merged.MATERIAL_TYPES = [
    ...DEFAULT_MASTER_SETTINGS.MATERIAL_TYPES,
    ...loadedMaterialTypes.filter((t) => !DEFAULT_MASTER_SETTINGS.MATERIAL_TYPES.includes(t)),
  ];

  merged.PRODUCT_COLORS = cloneDeep(DEFAULT_MASTER_SETTINGS.PRODUCT_COLORS);
  merged.PRODUCT_HEIGHTS = Array.isArray(loaded.PRODUCT_HEIGHTS) && loaded.PRODUCT_HEIGHTS.length > 0
    ? loaded.PRODUCT_HEIGHTS
    : cloneDeep(DEFAULT_MASTER_SETTINGS.PRODUCT_HEIGHTS);

  merged.WEIGHT_BY_HEIGHT = {
    ...DEFAULT_MASTER_SETTINGS.WEIGHT_BY_HEIGHT,
    ...(loaded.WEIGHT_BY_HEIGHT || {}),
  };

  const legacyWeights = {
    ...DEFAULT_MASTER_SETTINGS.WEIGHT_BY_HEIGHT,
    ...(loaded.WEIGHT_BY_HEIGHT || {}),
  };
  merged.WEIGHT_BY_SERIES = {
    "345": {
      ...legacyWeights,
      ...(loaded.WEIGHT_BY_SERIES?.["345"] || {}),
    },
    "234": {
      ...legacyWeights,
      16: DEFAULT_MASTER_SETTINGS.WEIGHT_BY_SERIES["234"]["16"],
      ...(loaded.WEIGHT_BY_SERIES?.["234"] || {}),
    },
  };

  merged.TARGET_PRESSURE = {
    ...DEFAULT_MASTER_SETTINGS.TARGET_PRESSURE,
    ...(loaded.TARGET_PRESSURE || {}),
  };
  merged.TARGET_PRESSURE_BY_SERIES = {
    "345": {
      ...merged.TARGET_PRESSURE,
      ...(loaded.TARGET_PRESSURE_BY_SERIES?.["345"] || {}),
    },
    "234": {
      step3: "72",
      step4A: merged.TARGET_PRESSURE.step4A || "250",
      step4B: merged.TARGET_PRESSURE.step4B || "250",
      ...(loaded.TARGET_PRESSURE_BY_SERIES?.["234"] || {}),
    },
  };
  merged.TARGET_TEMPERATURE = {
    ...DEFAULT_MASTER_SETTINGS.TARGET_TEMPERATURE,
    ...(loaded.TARGET_TEMPERATURE || {}),
  };
  merged.TARGET_TEMPERATURE_BY_SERIES = {
    "345": {
      ...merged.TARGET_TEMPERATURE,
      ...(loaded.TARGET_TEMPERATURE_BY_SERIES?.["345"] || {}),
    },
    "234": {
      ...merged.TARGET_TEMPERATURE,
      ...(loaded.TARGET_TEMPERATURE_BY_SERIES?.["234"] || {}),
    },
  };
  merged.SAFETY_THRESHOLD = {
    ...DEFAULT_MASTER_SETTINGS.SAFETY_THRESHOLD,
    ...(loaded.SAFETY_THRESHOLD || {}),
  };

  const loadedRatios = loaded.RATIO_BY_COLOR || {};
  Object.entries(loadedRatios).forEach(([rawProduct, ratios]) => {
    const normalizedProduct = normalizeProductType(rawProduct);
    if (!merged.RATIO_BY_COLOR[normalizedProduct] || !ratios || typeof ratios !== "object") return;
    merged.RATIO_BY_COLOR[normalizedProduct] = {
      ...merged.RATIO_BY_COLOR[normalizedProduct],
      ...ratios,
    };
  });

  merged.PRODUCT_COLORS.forEach((product) => {
    if (!merged.RATIO_BY_COLOR[product]) merged.RATIO_BY_COLOR[product] = {};
    merged.MATERIAL_TYPES.forEach((mat) => {
      if (merged.RATIO_BY_COLOR[product][mat] === undefined) merged.RATIO_BY_COLOR[product][mat] = 0;
    });
  });

  return merged;
};

const getProductRatios = (settings, productType) => {
  const normalized = normalizeProductType(productType);
  const legacyShade = getProductShade(productType);
  return (
    settings?.RATIO_BY_COLOR?.[normalized] ||
    settings?.RATIO_BY_COLOR?.[legacyShade] ||
    DEFAULT_MASTER_SETTINGS.RATIO_BY_COLOR?.[normalized] ||
    { "4Y-W": 1.0 }
  );
};

const PROCESS_STEPS = [
  { id: "dashboard", name: "대시보드", icon: LayoutDashboard },
  { id: "step0", name: "발주 관리", icon: ShoppingCart },
  { id: "step1", name: "원재료 창고", icon: Package },
  { id: "step2", name: "혼합", icon: Beaker },
  { id: "step3", name: "1차 성형", icon: Boxes },
  { id: "step4", name: "2차 성형", icon: Cylinder },
  { id: "step5", name: "열처리", icon: Flame },
  { id: "step5_shrink", name: "수축률 측정", icon: Calculator }, // 🌟 공정 분리 신설
  { id: "step6", name: "검수/가공", icon: Microscope },
  { id: "step7", name: "건조", icon: Wind },
  { id: "step8", name: "포장 (라벨링)", icon: Printer },
  { id: "step9", name: "완제품 창고", icon: Archive },
  { id: "tracking", name: "로트 이력 추적", icon: Search },
];

const HEAT_FURNACE_IDS = [1, 2, "lab"];
const LAB_FURNACE_CAPACITY = 10;
const includesShrinkageSpecimen = item => !item.isExperimental || item.includeShrinkageSpecimen === true;
// Specimen-included experimental lots use exactly the ordinary production formula.
// Only experimental lots without specimens omit the 1% and 200g allowance.
const getPowderWeightKg = (item, qty = item.qty) => {
  const count = Number(qty);
  if (!Number.isFinite(count) || count <= 0) return 0;
  const productKg = Number(item.singleWeight || 0) * count / 1000;
  return includesShrinkageSpecimen(item) ? productKg * 1.01 + 0.2 : productKg;
};
// Order BOM uses the same per-release basis as ordinary orders. Each actual release
// is recalculated in the warehouse; smaller releases each receive their own allowance.
const getOrderPowderWeightKg = (item, qty = item.qty) => getPowderWeightKg(item, qty);
const getExperimentalLabel = item => item.isExperimental
  ? `실험용 · 시편 ${includesShrinkageSpecimen(item) ? "포함 (일반 생산과 동일)" : "미포함"}` : "";
const getPrintableShrinkage = item => {
  if (item?.isExperimental === true && item?.shrinkageStatus === "not_measured") return "미측정";
  const value = Number(item?.shrinkageRate);
  return item?.shrinkageStatus !== "not_measured" && Number.isFinite(value) && value > 0 && value < 100 ? String(item.shrinkageRate) : null;
};
const isLabSlotId = id => id === "SINGLE" || String(id).startsWith("LAB_");
const getLabLoadQty = slotData => Object.values(slotData || {}).reduce((sum, slot) => sum + Number(slot.qty), 0);
const isUnmeasuredSlot = (fid, slot) => String(fid) === "lab" && slot.skipMeasurement === true;
const validateLabSlots = slotData => {
  const slots = Object.entries(slotData || {});
  if (slots.some(([id, slot]) => !isLabSlotId(id) || !slot.wipId || !Number.isInteger(Number(slot.qty)) || Number(slot.qty) < 1) ||
      getLabLoadQty(slotData) > LAB_FURNACE_CAPACITY || new Set(slots.map(([, slot]) => slot.wipId)).size !== slots.length) {
    throw new Error(`실험로는 단일 공간에 최대 ${LAB_FURNACE_CAPACITY}개까지 배정할 수 있습니다.`);
  }
};
const STANDARD_FURNACE_SLOTS = [
    { id: "L6", label: "좌측 6층" }, { id: "R6", label: "우측 6층" },
    { id: "L5", label: "좌측 5층" }, { id: "R5", label: "우측 5층" },
    { id: "L4", label: "좌측 4층" }, { id: "R4", label: "우측 4층" },
    { id: "L3", label: "좌측 3층" }, { id: "R3", label: "우측 3층" },
    { id: "L2", label: "좌측 2층" }, { id: "R2", label: "우측 2층" },
    { id: "L1", label: "좌측 1층" }, { id: "R1", label: "우측 1층" }
  ];
const getFurnaceLabel = fid => String(fid) === "lab" ? "실험로" : `${fid}호기`;
const getFurnaceSlots = (fid, slotData = {}) => String(fid) === "lab"
  ? (Object.keys(slotData).length ? Object.keys(slotData) : ["SINGLE"]).map(id => ({ id, label: "단일 공간" })) : STANDARD_FURNACE_SLOTS;
const getFurnaceSlotLabel = slotId => isLabSlotId(slotId) ? "단일 공간"
  : STANDARD_FURNACE_SLOTS.find(slot => slot.id === slotId)?.label || slotId;
const isSeparateHeatPosition = (fid, slotId) => /^[12]$/.test(String(fid)) && /^[LR][16]$/.test(slotId);
const getHeatPositionMixLot = (fid, slotId, mixLot) => {
  const source = String(mixLot || "").trim();
  if (!/^MIX-.+/i.test(source)) return "";
  const suffix = `-H${fid}-${slotId}`;
  return source.endsWith(suffix) ? source : source + suffix;
};

const DEFAULT_FURNACES = {
  1: { isHeating: false, temp: "1050", operator: "", memo: "", slotData: {} },
  2: { isHeating: false, temp: "1050", operator: "", memo: "", slotData: {} },
  lab: { isHeating: false, temp: "1050", operator: "", memo: "", slotData: {} },
  3: { isHeating: false },
  4: { isHeating: false },
};

const getFurnaceComparisonKey = (fid, furnace) => {
  // 화면 구독과 같은 기본값을 적용하고 Firestore 맵의 키 순서 차이를 제거합니다.
  // 슬롯, 수량, 시작시간 등 실제 값의 변경은 그대로 감지합니다.
  const canonical = value => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
      : value;
  return JSON.stringify(canonical({ ...DEFAULT_FURNACES[fid], ...furnace }));
};

const DEFAULT_DRYING_ROOM = { cartItems: [], temp: "60", humidity: "20", isDrying: false, operator: "", completionData: {}, dryingWipIds: [] };

const SyncInput = ({ value, onChange, ...props }) => {
  const [localVal, setLocalVal] = useState(value || "");
  useEffect(() => { setLocalVal(value || ""); }, [value]);
  return <input {...props} value={localVal} onChange={(e) => setLocalVal(e.target.value)} onBlur={() => onChange(localVal)} />;
};

export default function DasanMES() {
  const MASTER_PIN = "7777";
  const PROCESS_PIN = "15938";
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [pinInput, setPinInput] = useState("");

  const urlParams =
  new URLSearchParams(window.location.search);

const requestedStep =
  urlParams.get("step") || "dashboard";

// 실제 존재하는 화면
const VALID_STEP_IDS = [
  ...PROCESS_STEPS.map((step) => step.id),
  "settings",
];

// 작업자 PIN으로 접근 가능한 화면
const WORKER_ALLOWED_STEP_IDS = [
  "step0",
  "step1",
  "step2",
  "step3",
  "step4",
  "step5",
  "step5_shrink",
  "step6",
  "step7",
  "step8",
  "step9",
];

// 존재하지 않는 URL은 별도 invalid 상태로 둠
const initialStep =
  VALID_STEP_IDS.includes(requestedStep)
    ? requestedStep
    : "invalid";

const [user, setUser] = useState(null);
const [activeStep, setActiveStep] =
  useState(initialStep);
  const [toast, setToast] = useState(null);
  const [confirmDialog, setConfirmDialog] = useState(null);
  const [inventory, setInventory] = useState([]);
  const [inventoryHistory, setInventoryHistory] = useState([]);
  const [wipList, setWipList] = useState([]);
  const [orderList, setOrderList] = useState([]);
  const [shippingHistory, setShippingHistory] = useState([]);
  const [furnaces, setFurnaces] = useState(cloneDeep(DEFAULT_FURNACES));
  const [dryingRoom, setDryingRoom] = useState(cloneDeep(DEFAULT_DRYING_ROOM));
  const [masterSettings, setMasterSettings] = useState(DEFAULT_MASTER_SETTINGS);

  const prevSyncCount = useRef({ finished: 0, shipped: 0 });

  useEffect(() => {
    if (!isUnlocked) return;
    const currentFinished = wipList.filter((w) => w.currentStep === "done").length;
    const currentShipped = shippingHistory.length;
    if (currentFinished > prevSyncCount.current.finished || currentShipped > prevSyncCount.current.shipped) {
      syncToGoogleSheets(orderList, wipList, inventoryHistory, shippingHistory, null);
    }
    prevSyncCount.current = { finished: currentFinished, shipped: currentShipped };
  }, [wipList, shippingHistory, orderList, inventoryHistory, isUnlocked]);

  const showToast = (msg, type = "error") => { setToast({ msg, type }); setTimeout(() => setToast(null), 3000); };
  const showConfirm = (msg, onConfirm) => { setConfirmDialog({ msg, onConfirm }); };
  const ctx = { showToast, showConfirm };

  useEffect(() => {
    let meta = document.querySelector('meta[name="robots"]');
    if (!meta) { meta = document.createElement("meta"); meta.name = "robots"; document.head.appendChild(meta); }
    meta.content = "noindex, nofollow";
  }, []);

  useEffect(() => {
    signInAnonymously(auth);
    onAuthStateChanged(auth, setUser);
  }, []);

  useEffect(() => {
    if (!user || !isUnlocked) return;
    const setupListener = (col, setter) => onSnapshot(getColRef(col), (snap) => setter(snap.docs.map((d) => ({ id: d.id, ...d.data() }))));
    setupListener("inventory", setInventory);
    setupListener("inventoryHistory", (d) => setInventoryHistory(d.sort((a, b) => b.id - a.id)));
    setupListener("wipList", setWipList);
    setupListener("orderList", (d) => setOrderList(d.sort((a, b) => new Date(b.orderDate) - new Date(a.orderDate))));
    setupListener("shippingHistory", (d) => setShippingHistory(d.sort((a, b) => b.id - a.id)));
    
    onSnapshot(getColRef("equipment"), (snap) => {
      snap.docs.forEach((d) => {
        if (d.id === "furnaces") {
          const loaded = d.data();
          const mergedFurnaces = cloneDeep(DEFAULT_FURNACES);
          Object.keys(mergedFurnaces).forEach(k => {
             if (loaded[k]) mergedFurnaces[k] = { ...mergedFurnaces[k], ...loaded[k] };
          });
          setFurnaces(mergedFurnaces);
        }
        if (d.id === "dryingRoom") setDryingRoom(d.data());
        if (d.id === "settings") {
            if(d.data() && Object.keys(d.data()).length > 0) setMasterSettings(mergeMasterSettings(d.data()));
        }
      });
    });
  }, [user, isUnlocked]);

  if (!isUnlocked) {
    return (
      <div className="flex h-screen bg-slate-900 text-white items-center justify-center flex-col relative overflow-hidden">
        {toast && <div className="absolute top-10 px-6 py-3 bg-red-500 text-white rounded-xl shadow-2xl font-bold animate-in fade-in slide-in-from-top-4">{toast.msg}</div>}
        <div className="bg-slate-800 p-10 rounded-3xl shadow-2xl flex flex-col items-center border border-slate-700 w-full max-w-sm">
          <div className="bg-indigo-500/20 p-4 rounded-full mb-6"><Lock className="w-10 h-10 text-indigo-400" /></div>
          <h1 className="text-2xl font-black mb-2 tracking-tight text-center">다산산업 MES<br />보안 시스템</h1>
          <p className="text-slate-400 text-sm mb-8 text-center">허가된 관계자 외의 접근을 엄격히 금지합니다.</p>
          <form onSubmit={(e) => {
              e.preventDefault();
              if (pinInput === MASTER_PIN) { setIsUnlocked(true); setIsAdmin(true); } 
             else if (pinInput === PROCESS_PIN) {

  if (activeStep === "invalid") {
    showToast(
      "잘못된 공정 주소입니다. 올바른 작업 공정 주소로 다시 접속해주세요.",
      "error"
    );
    return;
  }

  if (!WORKER_ALLOWED_STEP_IDS.includes(activeStep)) {
    showToast(
      "해당 화면은 마스터 권한이 필요합니다.",
      "error"
    );
    return;
  }

  setIsUnlocked(true);
  setIsAdmin(false);
}
             else { showToast("접근 권한이 없습니다 (PIN 불일치)", "error"); }
            }} className="flex flex-col gap-4 w-full">
            <input type="password" value={pinInput} onChange={(e) => setPinInput(e.target.value)} className="text-slate-900 px-5 py-3.5 rounded-xl font-black outline-none text-center text-xl tracking-widest focus:ring-2 focus:ring-indigo-500" placeholder="PIN 번호" autoFocus />
            <button type="submit" className="bg-indigo-600 px-5 py-3.5 rounded-xl font-bold hover:bg-indigo-500 transition-colors shadow-lg shadow-indigo-900/50">MES 시스템 접속</button>
          </form>
        </div>
      </div>
    );
  }

  const renderContent = () => {
    const props = { inventory, wipList, orderList, inventoryHistory, shippingHistory, furnaces, dryingRoom, masterSettings, setActiveStep, ctx };
    // ==========================================
// 화면 렌더링 단계의 2차 권한 방어
// URL 조작으로 관리자 화면 진입 방지
// ==========================================
if (
  !isAdmin &&
  !WORKER_ALLOWED_STEP_IDS.includes(activeStep)
) {
  return (
    <div className="bg-white border border-red-200 rounded-2xl p-10 text-center">
      <AlertCircle className="w-12 h-12 text-red-500 mx-auto mb-4" />

      <h2 className="text-xl font-black text-red-600 mb-2">
        접근할 수 없는 화면입니다.
      </h2>

      <p className="text-slate-500 font-bold">
        올바른 공정 주소로 다시 접속해주세요.
      </p>
    </div>
  );
}
    switch (activeStep) {
      case "dashboard": return <DashboardView {...props} />;
      case "step0": return <Step0OrderManagement {...props} />;
      case "step1": return <Step1MaterialWarehouse {...props} />;
      case "step2": return <Step2Mixing {...props} />;
      case "step3": return <Step3FirstMolding {...props} />;
      case "step4": return <Step4SecondMolding {...props} />;
      case "step5": return <Step5HeatTreatment {...props} />;
      case "step5_shrink": return <Step5_5Shrinkage {...props} />; // 🌟 수축률 컴포넌트 마운트
      case "step6": return <Step6Inspection {...props} />;
      case "step7": return <Step7Drying {...props} />;
      case "step8": return <Step8Packaging {...props} />;
      case "step9": return <Step9FinishedGoods {...props} />;
      case "tracking": return <StepTracking {...props} />;
      case "settings": return <Step10Settings {...props} />;
      default:
  return (
    <div className="bg-white border border-red-200 rounded-2xl p-10 text-center">
      <AlertCircle className="w-12 h-12 text-red-500 mx-auto mb-4" />

      <h2 className="text-xl font-black text-red-600 mb-2">
        잘못된 공정 주소입니다.
      </h2>

      <p className="text-slate-500 font-bold">
        URL의 step 값을 확인해주세요.
      </p>
    </div>
  );
    }
  };

  return (
    <div className="flex h-screen bg-slate-50 text-slate-800">
      {toast && <div className={`fixed top-6 right-6 px-6 py-4 rounded-xl shadow-2xl text-white font-black z-50 ${toast.type === "error" ? "bg-red-600" : "bg-green-600"}`}>{toast.msg}</div>}
      {confirmDialog && (
        <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center backdrop-blur-sm">
          <div className="bg-white p-8 rounded-2xl shadow-2xl w-96">
            <h3 className="text-xl font-black mb-4 flex items-center"><AlertCircle className="w-6 h-6 mr-2 text-indigo-500" /> 확인 필요</h3>
            <p className="text-slate-600 mb-8 font-medium">{confirmDialog.msg}</p>
            <div className="flex justify-end space-x-3">
              <button onClick={() => setConfirmDialog(null)} className="px-5 py-2 bg-slate-100 rounded-xl font-bold">취소</button>
              <button onClick={() => { confirmDialog.onConfirm(); setConfirmDialog(null); }} className="px-5 py-2 bg-indigo-600 text-white rounded-xl font-bold">확인</button>
            </div>
          </div>
        </div>
      )}

      {isAdmin && (
        <div className="w-64 bg-slate-900 text-slate-300 flex flex-col shadow-xl z-20">
          <div className="p-5 bg-slate-950 border-b border-slate-800 text-center">
            <div className="text-xl font-bold text-white tracking-wide">다산산업 MES</div>
            <div className="text-xs text-blue-400 mt-1">첨단소재 디스크 공정관리</div>
          </div>
          <div className="flex-1 overflow-y-auto py-4">
            <ul className="space-y-1">
              {PROCESS_STEPS.map((step) => (
                <li key={step.id}>
                  <button onClick={() => setActiveStep(step.id)} className={`w-full flex items-center px-6 py-3 text-sm font-medium transition-colors ${activeStep === step.id ? "bg-blue-600 text-white shadow-md" : "hover:bg-slate-800"}`}>
                    <step.icon className={`w-5 h-5 mr-3 ${activeStep === step.id ? "text-blue-200" : "text-slate-500"}`} /> {step.name}
                  </button>
                </li>
              ))}
              <li className="mt-4 border-t border-slate-800 pt-4">
                  <button onClick={() => setActiveStep("settings")} className={`w-full flex items-center px-6 py-3 text-sm font-medium transition-colors ${activeStep === "settings" ? "bg-red-600 text-white shadow-md" : "hover:bg-slate-800 text-red-400"}`}>
                    <Settings className={`w-5 h-5 mr-3 ${activeStep === "settings" ? "text-white" : "text-red-400"}`} /> 마스터 환경설정
                  </button>
              </li>
            </ul>
          </div>
        </div>
      )}

      <div className="flex-1 flex flex-col overflow-hidden">
        <header className="bg-white border-b border-slate-200 px-8 py-5 flex justify-between items-center shadow-sm z-10">
          <div className="flex items-center">
            <h1 className="text-2xl font-bold text-slate-800">{PROCESS_STEPS.find((s) => s.id === activeStep)?.name}</h1>
            {!isAdmin && <span className="ml-4 bg-orange-100 text-orange-700 px-3 py-1 rounded-full text-xs font-black border border-orange-200">현장 전용 모드</span>}
          </div>
          <div className="text-sm text-slate-600 bg-slate-100 px-3 py-1.5 rounded-full flex items-center font-bold">
            <span className="w-2 h-2 rounded-full bg-green-500 mr-2 animate-pulse"></span> 클라우드 실시간 동기화
          </div>
        </header>
        <main className="flex-1 overflow-y-auto bg-slate-50 p-8">
          <div className="max-w-7xl mx-auto">{renderContent()}</div>
        </main>
      </div>
    </div>
  );
}

// ==========================================
// Dashboard View 
// ==========================================
// Read-only product breakdowns. Original dashboard totals remain the source of truth.
const groupDashboardProducts = records => {
  const groups = new Map();
  records.forEach(record => {
    const qty = Number(record.qty) || 0;
    if (qty === 0) return;
    const type = getProductLabel(record.type) || "제품 미확인";
    const height = String(record.height ?? "").trim().replace(/T$/i, "");
    const key = JSON.stringify([type, height]);
    if (!groups.has(key)) groups.set(key, { key, type, height, qty: 0 });
    groups.get(key).qty += qty;
  });
  return [...groups.values()].sort(compareFinishedProductGroups);
};

function DashboardProductBreakdown({ groups, scope, compact = false }) {
  const [expanded, setExpanded] = React.useState(false);
  const limit = compact ? 4 : 6;
  const visible = expanded ? groups : groups.slice(0, limit);
  return <div className="w-full min-w-0 mt-3 border-t border-slate-100 pt-3" data-testid={`dashboard-products-${scope}`}>
    <div className="flex items-center justify-between text-[11px] text-slate-500 mb-2"><span>제품별 수량</span><span>{groups.length}종</span></div>
    {groups.length === 0 ? <p className="text-xs text-slate-400 py-2 text-center">해당 물량 없음</p> :
      <ul className="space-y-1.5">{visible.map(group => <li key={group.key} data-testid="dashboard-product-row" data-product={group.type} data-height={group.height} data-qty={group.qty}
        className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-2 text-xs">
        <span className="min-w-0 break-words font-semibold text-slate-700">{group.type} <span className="text-indigo-600 whitespace-nowrap">{group.height ? `${group.height}T` : "두께 미확인"}</span></span>
        <span className="shrink-0 font-black text-slate-800 tabular-nums">{group.qty.toLocaleString()} <span className="font-normal text-[10px] text-slate-500">EA</span></span>
      </li>)}</ul>}
    {groups.length > limit && <button type="button" aria-expanded={expanded} data-testid="dashboard-products-toggle"
      onClick={event => { event.stopPropagation(); setExpanded(value => !value); }}
      className="w-full mt-2 rounded-lg border border-indigo-100 bg-white py-1.5 text-xs font-bold text-indigo-600 hover:bg-indigo-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500">
      {expanded ? "접기" : `+ 나머지 ${groups.length - limit}종 더보기`}
    </button>}
  </div>;
}

function DashboardView({ inventory, wipList, orderList = [], inventoryHistory, shippingHistory, furnaces, setActiveStep, ctx, masterSettings }) {
  const stockForecast = React.useMemo(() => {
    const getBOM = (color, singleWeight, qty, options, isOrder = false) => {
      const totalKg = (isOrder ? getOrderPowderWeightKg : getPowderWeightKg)({ ...options, singleWeight }, qty);
      const ratios = getProductRatios(masterSettings, color);
      const req = {};
      for (const [mat, ratio] of Object.entries(ratios)) {
        if (ratio > 0) req[mat] = totalKg * ratio;
      }
      return req;
    };
    return masterSettings.MATERIAL_TYPES.map((type) => {
      const currentStock = inventory.filter((i) => i.type === type).reduce((sum, i) => sum + i.weight, 0);
      const reqFromOrders = orderList.reduce((sum, o) => {
        if (o.status === "취소") return sum;
        const { remainingQty } = getOrderProgress(o, wipList, shippingHistory);
        if (remainingQty <= 0) return sum;
        const bom = getBOM(o.color, o.singleWeight, remainingQty, o, true);
        return sum + (bom[type] || 0);
      }, 0);
     const reqFromPendingLots = (wipList || [])
  .filter((w) => ["step1", "step2"].includes(w.currentStep))
  .reduce((sum, w) => {
    const bom = getBOM(w.type, w.singleWeight || 628, w.qty, w);
    return sum + (bom[type] || 0);
  }, 0);
      const totalRequired = reqFromOrders + reqFromPendingLots;
      const expectedStock = currentStock - totalRequired;
      return { type, current: currentStock, required: totalRequired, expected: expectedStock, isShort: expectedStock < 0 };
    });
  }, [inventory, orderList, wipList, shippingHistory, masterSettings]);

  const pendingOrdersQty = orderList.reduce((sum, o) => {
    if (o.status === "취소") return sum;
    return sum + getOrderProgress(o, wipList, shippingHistory).remainingQty;
  }, 0);
  const wipQty = (wipList || []).filter((w) => w.currentStep !== "done" && !isFullyDefectiveClosed(w)).reduce((sum, w) => sum + (Number(w.qty) || 0), 0);
  const readyToShipQty = (wipList || []).filter((w) => w.currentStep === "done").reduce((sum, w) => sum + (Number(w.qty) || 0), 0);
  const pipelineSteps = PROCESS_STEPS.filter((s) => s.id.startsWith("step") && !["step0", "step1", "step9"].includes(s.id));
  const activeWipList = (wipList || []).filter((w) => w.currentStep !== "done" && !isFullyDefectiveClosed(w));
  const fullyDefectiveHistory = (wipList || [])
    .filter(isFullyDefectiveClosed)
    .sort((a, b) => String(b.fullyDefectiveClosedAt || "").localeCompare(String(a.fullyDefectiveClosedAt || "")));
  const pendingProductGroups = groupDashboardProducts(orderList
    .filter(order => order.status !== "취소")
    .map(order => ({ type: order.color, height: order.height, qty: getOrderProgress(order, wipList, shippingHistory).remainingQty })));
  const wipProductGroups = groupDashboardProducts(activeWipList);
  const readyProductGroups = groupDashboardProducts((wipList || []).filter(w => w.currentStep === "done"));
  const warehouseWaitingQty = activeWipList.filter(w => w.currentStep === "step1")
    .reduce((sum, w) => sum + (Number(w.qty) || 0), 0);

  const [closingDefectiveId, setClosingDefectiveId] = React.useState(null);
  const [defectiveCloseForm, setDefectiveCloseForm] = React.useState({ operator: "", reason: "" });
  const closingDefectiveRef = React.useRef(new Set());
  const [closingDefectiveBusy, setClosingDefectiveBusy] = React.useState([]);
  const [editingId, setEditingId] = React.useState(null);
  const [editData, setEditData] = React.useState({});
  const [editingInvId, setEditingInvId] = React.useState(null);
  const [editInvData, setEditInvData] = React.useState({});
  const [showInvHistory, setShowInvHistory] = React.useState(false);
  const [selectedMaterial, setSelectedMaterial] = React.useState(null);
  const [isInventoryAuditOpen, setIsInventoryAuditOpen] = React.useState(false);
  const [inventoryAuditData, setInventoryAuditData] = React.useState({
    type: masterSettings.MATERIAL_TYPES?.[0] || "",
    lot: "",
    actualWeight: "",
    date: getKST().split(" ")[0],
    operator: "",
    reason: "실사 재고 보정",
  });

  const WIP_STEPS = [
    { value: "step1", label: "소재창고 대기" },
    { value: "step2", label: "배합 대기" },
    { value: "step3", label: "1차 성형 대기" },
    { value: "step4", label: "2차 성형 대기" },
    { value: "step5", label: "열처리 대기" },
    { value: "step5_shrink", label: "수축률 측정 대기" },
    { value: "step6", label: "검수 대기" },
    { value: "step7", label: "건조 대기" },
    { value: "step7_drying", label: "건조 진행중" },
    { value: "step8", label: "포장 대기" },
  ];

  const handleSyncGoogleSheet = async () => { await syncToGoogleSheets(orderList, wipList, inventoryHistory, shippingHistory, ctx); };

  const handleSaveWip = async (wip) => {
    const safeQty = Number(editData.qty);
    if (!Number.isInteger(safeQty) || safeQty < 0) {
      return ctx.showToast("수량은 0 이상의 정수로 입력해주세요.", "error");
    }

    const targetStep = editData.currentStep || wip.currentStep;
    const currentIndex = WIP_STEPS.findIndex((s) => s.value === wip.currentStep);
    const targetIndex = WIP_STEPS.findIndex((s) => s.value === targetStep);
    const correctionReason = String(editData.correctionReason || "").trim();
    const qtyChanged = safeQty !== Number(wip.qty);

    // 대시보드 수정에서는 현재 공정보다 뒤 단계로 건너뛰는 것은 막습니다.
    if (currentIndex < 0 || targetIndex < 0 || targetIndex > currentIndex) {
      return ctx.showToast(
        "대시보드에서는 현재 또는 이전 공정으로만 변경할 수 있습니다.",
        "error"
      );
    }

    // 작업자 오입력 보정은 반드시 사유를 남겨 추후 추적 가능하게 합니다.
    if (qtyChanged && !correctionReason) {
      return ctx.showToast(
        "수량을 수정할 때는 관리자 보정 사유를 입력해주세요.",
        "error"
      );
    }

    const saveChanges = async () => {
      try {
        await runTransaction(db, async (transaction) => {
          const wipRef = getDocRef("wipList", wip.id);
          const liveSnap = await transaction.get(wipRef);

          if (!liveSnap.exists()) {
            throw new Error("수정 대상 작업지시가 존재하지 않습니다.");
          }

          const live = liveSnap.data();
          const liveQty = Number(live.qty) || 0;
          const liveStep = live.currentStep;
          if (["qty", "currentStep", "shrinkageRate", "type", "height", "mixLot", "packLot", "labelPrintJobId"]
              .some(key => String(live[key] ?? "") !== String(wip[key] ?? ""))) {
            throw new Error("수정 화면을 연 이후 수량, 공정 또는 로트 정보가 변경되었습니다. 최신 상태에서 다시 수정해주세요.");
          }
          const liveIndex = WIP_STEPS.findIndex(step => step.value === liveStep);
          if (liveIndex < 0 || targetIndex < 0 || targetIndex > liveIndex || !Number.isInteger(Number(live.qty)) || Number(live.qty) < 0) {
            throw new Error("현재 공정 또는 수량을 확인해주세요. 이전 공정으로만 변경할 수 있습니다.");
          }
          if (safeQty !== liveQty && !correctionReason) throw new Error("수량 보정 사유를 입력해주세요.");
          const structuralChange =
            safeQty !== liveQty || targetStep !== liveStep;

          // 전기로 슬롯에 이미 배정된 상태에서 WIP만 수정하면
          // 슬롯 합계와 WIP 수량이 달라지므로 수정 금지.
          if (structuralChange && liveStep === "step5") {
            const furnaceRef = getDocRef("equipment", "furnaces");
            const furnaceSnap = await transaction.get(furnaceRef);
            const liveFurnaces = furnaceSnap.exists() ? furnaceSnap.data() : {};

            let allocatedQty = 0;
            Object.values(liveFurnaces || {}).forEach((f) => {
              Object.values(f?.slotData || {}).forEach((slot) => {
                if (String(slot?.wipId || "") === String(wip.id)) {
                  allocatedQty += Number(slot?.qty) || 0;
                }
              });
            });

            if (allocatedQty > 0) {
              throw new Error(
                `전기로에 ${allocatedQty}EA가 이미 배정되어 있습니다. 가동 전이면 열처리 화면에서 슬롯 배정을 먼저 해제한 뒤 수정해주세요.`
              );
            }
          }

          // 수축률 측정대는 슬롯별 수량이 이후 최종 WIP 수량의 근거가 되므로
          // WIP만 수정하면 다음 단계에서 다시 원래 슬롯 합계로 덮어써집니다.
          if (structuralChange && liveStep === "step5_shrink") {
            const shrinkRef = getDocRef("equipment", "shrinkDesks");
            const shrinkSnap = await transaction.get(shrinkRef);
            const desks = shrinkSnap.exists() ? shrinkSnap.data() : {};

            let slotQty = 0;
            Object.values(desks || {}).forEach((desk) => {
              [desk, ...(desk?.queue || [])].forEach(batch => Object.values(batch?.slotData || {}).forEach((slot) => {
                if (String(slot?.wipId || "") === String(wip.id)) {
                  slotQty += Number(slot?.qty) || 0;
                }
              }));
            });

            if (slotQty > 0) {
              throw new Error(
                `수축률 측정대에 슬롯 수량 ${slotQty}EA가 연결되어 있습니다. 이 단계는 슬롯별 수량을 함께 보정해야 하므로 WIP 단독 수정은 차단됩니다.`
              );
            }
          }

          const now = getKST();
          const notes = [];

          if (safeQty !== liveQty) {
            notes.push(
              `[${now}] [관리자 수량보정] ${liveQty}EA → ${safeQty}EA | 사유:${correctionReason}`
            );
          }

          if (targetStep !== liveStep) {
            const fromLabel =
              WIP_STEPS.find((s) => s.value === liveStep)?.label || liveStep;
            const toLabel =
              WIP_STEPS.find((s) => s.value === targetStep)?.label || targetStep;
            notes.push(
              `[${now}] [관리자 공정롤백] ${fromLabel} → ${toLabel}`
            );
          }

          const updateData = {
            qty: safeQty,
            currentStep: targetStep,
            shrinkageRate:
              editData.shrinkageRate || live.shrinkageRate || "",
            details:
              notes.length > 0
                ? `${live.details || ""}\n${notes.join("\n")}`
                : live.details || "",
          };

          // step1/step2는 아직 실제 배합 완료 전이므로 수량을 고치면
          // 배합 지시 중량도 새 수량 기준으로 다시 맞춥니다.
          if (
            safeQty !== liveQty &&
            ["step1", "step2"].includes(liveStep)
          ) {
            const totalWeight = getPowderWeightKg(live, safeQty);
            updateData.weight = totalWeight.toFixed(3);
          }

          if (safeQty !== liveQty) {
            updateData.lastQtyCorrection = {
              before: liveQty,
              after: safeQty,
              reason: correctionReason,
              correctedAt: now,
              correctedBy: "MASTER",
            };
          }

          transaction.update(wipRef, updateData);
        });

        setEditingId(null);
        setEditData({});
        ctx.showToast(
          targetStep !== wip.currentStep
            ? "관리자 보정 및 공정 롤백 완료"
            : qtyChanged
            ? "수량 보정 완료 — 발주 잔량에 자동 반영됩니다."
            : "수정 완료",
          "success"
        );
      } catch (e) {
        ctx.showToast(e?.message || "수정 실패", "error");
      }
    };

    if (targetStep !== wip.currentStep) {
      const fromLabel =
        WIP_STEPS.find((s) => s.value === wip.currentStep)?.label ||
        wip.currentStep;
      const toLabel =
        WIP_STEPS.find((s) => s.value === targetStep)?.label || targetStep;
      ctx.showConfirm(
        `${fromLabel} → ${toLabel}로 롤백하시겠습니까?\n\n※ 진행 상태만 변경되며 기존 공정 기록, 원재료 입출고 이력, 장비 데이터는 자동으로 삭제하거나 복원하지 않습니다.`,
        saveChanges
      );
      return;
    }

    if (qtyChanged) {
      ctx.showConfirm(
        `${wip.mixLot} 수량을 ${wip.qty}EA → ${safeQty}EA로 보정하시겠습니까?\n\n사유: ${correctionReason}\n발주 잔량은 보정 직후 자동 재계산됩니다.`,
        saveChanges
      );
      return;
    }

    await saveChanges();
  };

  // Administrator-only quality closure for an already zero-yield production LOT.
  // Keep the WIP document and its complete process history. No finished inventory,
  // shipping record, packing LOT or label queue item is created.
  const handleFullyDefectiveClose = (wip) => {
    const operator = String(defectiveCloseForm.operator || "").trim();
    const reason = String(defectiveCloseForm.reason || "").trim();
    if (!canCloseFullyDefective(wip)) return ctx.showToast("양품 수량 0EA의 미종료 로트만 전량 불량 종료할 수 있습니다.", "error");
    if (!operator || !reason) return ctx.showToast("담당자와 전량 불량 사유를 모두 입력해주세요.", "error");
    if (operator.length > 80 || reason.length > 250) return ctx.showToast("담당자는 80자, 사유는 250자 이내로 입력해주세요.", "error");

    ctx.showConfirm(
      `${wip.mixLot} (${getProductLabel(wip.type)} ${wip.height}T)\n양품 0EA를 전량 불량으로 종료하시겠습니까?\n\n담당: ${operator}\n사유: ${reason}\n※ 라벨/완제품/출고 수량은 생성되지 않으며 생산 이력은 보존됩니다.`,
      async () => {
        if (closingDefectiveRef.current.has(wip.id)) return;
        closingDefectiveRef.current.add(wip.id);
        setClosingDefectiveBusy([...closingDefectiveRef.current]);
        try {
          const now = getKST();
          await runTransaction(db, async transaction => {
            const wipRef = getDocRef("wipList", wip.id);
            const furnacesRef = getDocRef("equipment", "furnaces");
            const dryingRef = getDocRef("equipment", "dryingRoom");
            const [wipSnap, furnaceSnap, dryingSnap] = await Promise.all([
              transaction.get(wipRef),
              transaction.get(furnacesRef),
              transaction.get(dryingRef)
            ]);
            if (!wipSnap.exists()) throw new Error("생산 LOT를 찾을 수 없습니다.");
            const live = wipSnap.data();
            if (["currentStep", "qty", "mixLot", "type", "height", "packLot", "labelPrintedAt", "labelPrintJobId"]
              .some(key => String(live[key] ?? "") !== String(wip[key] ?? ""))) {
              throw new Error("처리 도중 로트 정보가 변경되었습니다. 새로고침 후 다시 확인해주세요.");
            }
            if (!canCloseFullyDefective(live)) throw new Error("현재 수량 또는 라벨 상태로는 전량 불량 종료할 수 없습니다.");
            if (hasActiveEquipmentReference(wip.id,
              furnaceSnap.exists() ? furnaceSnap.data() : {},
              dryingSnap.exists() ? dryingSnap.data() : {})) {
              throw new Error("열처리 또는 건조 장비에 이 로트가 배정되어 있습니다. 장비 작업을 먼저 정리해주세요.");
            }
            transaction.update(wipRef, {
              qty: 0,
              currentStep: FULLY_DEFECTIVE_STEP,
              fullyDefectiveFromStep: live.currentStep,
              fullyDefectiveClosedAt: now,
              fullyDefectiveClosedBy: operator,
              fullyDefectiveReason: reason,
              details: `${live.details || ""}\n[${now}] [전량 불량 종료] 양품 0EA | 이전공정:${live.currentStep} | 담당:${operator} | 사유:${reason}`
            });
          });
          setClosingDefectiveId(null);
          setDefectiveCloseForm({ operator: "", reason: "" });
          ctx.showToast(`${wip.mixLot} 전량 불량 종료 완료 — 생산 이력 보존`, "success");
        } catch (error) {
          ctx.showToast(error?.message || "전량 불량 종료 실패", "error");
        } finally {
          closingDefectiveRef.current.delete(wip.id);
          setClosingDefectiveBusy([...closingDefectiveRef.current]);
        }
      }
    );
  };

  const handleDeleteWip = (id) => {
    const target = (wipList || []).find((w) => w.id === id);
    if (!target) {
      return ctx.showToast("해당 작업지시를 찾을 수 없습니다.", "error");
    }

    // step1은 원재료가 실제 차감되기 전이라 삭제 가능.
    // 이후 공정은 원재료/장비/공정 이력이 연결되므로 강제 삭제 금지.
    if (target.currentStep !== "step1") {
      return ctx.showToast(
        "원재료 창고 이후의 작업은 강제 삭제할 수 없습니다. 수량 오입력은 '수정' 기능의 관리자 보정으로 처리해주세요.",
        "error"
      );
    }

    ctx.showConfirm(
      `${target.mixLot} 작업지시 ${target.qty}EA를 삭제하시겠습니까?\n삭제 즉시 해당 수량은 발주 잔량으로 자동 복구됩니다.`,
      async () => {
        try {
          await runTransaction(db, async transaction => {
            const wipRef = getDocRef("wipList", id);
            const snap = await transaction.get(wipRef);
            if (!snap.exists()) throw new Error("이미 삭제되거나 이관된 작업지시입니다.");
            const live = snap.data();
            if (live.currentStep !== "step1" || ["qty", "mixLot", "type", "height", "packLot"]
                .some(key => String(live[key] ?? "") !== String(target[key] ?? ""))) {
              throw new Error("삭제 확인 중 공정, 수량 또는 로트 정보가 변경되었습니다. 최신 상태를 확인해주세요.");
            }
            transaction.delete(wipRef);
          });
          ctx.showToast(
            "작업지시 삭제 완료 — 발주 잔량 자동 복구",
            "success"
          );
        } catch (e) {
          ctx.showToast(e?.message || "삭제 실패", "error");
        }
      }
    );
  };

  const handleSaveInv = async (item) => {
    const safeWeight = Number(editInvData.weight);
    const newLot = String(editInvData.lot || item.lot || "").trim().toUpperCase();
    const reason = String(editInvData.adjustReason || "").trim();
    const oldWeight = Number(item.weight) || 0;
    const oldLot = String(item.lot || "").trim().toUpperCase();
    const changed = safeWeight !== oldWeight || newLot !== oldLot;

    if (!newLot) return ctx.showToast("LOT 번호를 입력해주세요.", "error");
    if (!Number.isFinite(safeWeight) || safeWeight < 0) {
      return ctx.showToast("올바른 중량을 입력해주세요.", "error");
    }
    if (changed && !reason) {
      return ctx.showToast("재고 수정 시 보정 사유를 반드시 입력해주세요.", "error");
    }

    // 다른 살아있는 문서와 LOT가 겹치면 개별 수정 대신 실사보정에서 통합합니다.
    const duplicate = (inventory || []).find(
      (inv) =>
        inv.id !== item.id &&
        String(inv.lot || "").trim().toUpperCase() === newLot &&
        inv.type === item.type &&
        Number(inv.weight) > 0
    );
    if (newLot !== oldLot && duplicate) {
      return ctx.showToast(
        `같은 품목의 ${newLot} LOT가 이미 존재합니다. '실사 재고 보정 / LOT 복구' 기능으로 통합해주세요.`,
        "error"
      );
    }

    const save = async () => {
      try {
        await runTransaction(db, async (transaction) => {
          const invRef = getDocRef("inventory", item.id);
          const invSnap = await transaction.get(invRef);
          if (!invSnap.exists()) throw new Error("재고 LOT가 존재하지 않습니다.");

          const live = invSnap.data();
          const liveWeight = Number(live.weight) || 0;
          const liveLot = String(live.lot || "").trim().toUpperCase();
          const now = getKST();
          const finalStatus = safeWeight <= 0 ? "소진" : "실사보정";

          transaction.update(invRef, {
            lot: newLot,
            weight: safeWeight,
            status: finalStatus,
            lastInventoryAdjustment: {
              beforeWeight: liveWeight,
              afterWeight: safeWeight,
              beforeLot: liveLot,
              afterLot: newLot,
              reason,
              adjustedAt: now,
              adjustedBy: "MASTER",
            },
          });

          if (changed) {
            const histId = Date.now().toString() + Math.random().toString().slice(2, 7);
            transaction.set(getDocRef("inventoryHistory", histId), {
              id: histId,
              date: now.slice(0, 16),
              type: "ADJUST",
              materialType: live.type || item.type,
              lot: newLot,
              qty: Number((safeWeight - liveWeight).toFixed(3)),
              beforeWeight: liveWeight,
              afterWeight: safeWeight,
              note: `관리자 재고보정 | ${liveLot !== newLot ? `LOT:${liveLot}→${newLot} | ` : ""}${reason}`,
              operator: "MASTER",
              createdAt: serverTimestamp(),
            });
          }
        });

        setEditingInvId(null);
        setEditInvData({});
        ctx.showToast("재고 보정 완료 — 변경 이력이 보존되었습니다.", "success");
      } catch (e) {
        ctx.showToast(e?.message || "재고 수정 실패", "error");
      }
    };

    if (!changed) {
      setEditingInvId(null);
      setEditInvData({});
      return;
    }

    ctx.showConfirm(
      `${item.type} ${oldLot}\n${oldWeight.toFixed(3)}kg → ${safeWeight.toFixed(3)}kg로 보정하시겠습니까?\n\n사유: ${reason}`,
      save
    );
  };

  // 원재료 LOT 문서는 추적성 때문에 절대 Hard Delete 하지 않습니다.
  const handleDeleteInv = () => {
    ctx.showToast(
      "원재료 LOT 삭제는 안전장치로 차단되어 있습니다. 0kg 소진처리 또는 '실사 재고 보정 / LOT 복구'를 사용해주세요.",
      "error"
    );
  };

  // 입출고/보정 이력 역시 감사 추적성을 위해 삭제를 금지합니다.
  const handleDeleteInvHistory = () => {
    ctx.showToast(
      "원재료 이력 삭제는 안전장치로 차단되어 있습니다. 잘못된 재고는 새 '실사보정' 이력으로 정정해주세요.",
      "error"
    );
  };

  const resetInventoryAuditForm = () => {
    setInventoryAuditData({
      type: masterSettings.MATERIAL_TYPES?.[0] || "",
      lot: "",
      actualWeight: "",
      date: getKST().split(" ")[0],
      operator: "",
      reason: "실사 재고 보정",
    });
  };

  const handleInventoryAuditAdjust = async () => {
    const type = String(inventoryAuditData.type || "").trim();
    const lot = String(inventoryAuditData.lot || "").trim().toUpperCase();
    const actualWeight = Number(inventoryAuditData.actualWeight);
    const operator = String(inventoryAuditData.operator || "").trim();
    const reason = String(inventoryAuditData.reason || "").trim();
    const auditDate = inventoryAuditData.date || getKST().split(" ")[0];

    if (!type) return ctx.showToast("품목을 선택해주세요.", "error");
    if (!lot) return ctx.showToast("LOT 번호를 입력해주세요.", "error");
    if (!Number.isFinite(actualWeight) || actualWeight < 0) {
      return ctx.showToast("실재고 중량을 0 이상의 숫자로 입력해주세요.", "error");
    }
    if (!operator) return ctx.showToast("실사/보정 담당자를 입력해주세요.", "error");
    if (!reason) return ctx.showToast("보정 사유를 입력해주세요.", "error");

    const normalizedMatches = (inventory || []).filter(
      (inv) =>
        inv.type === type &&
        String(inv.lot || "").trim().toUpperCase() === lot
    );

    const otherTypeMatch = (inventory || []).find(
      (inv) =>
        inv.type !== type &&
        String(inv.lot || "").trim().toUpperCase() === lot &&
        Number(inv.weight) > 0
    );
    if (otherTypeMatch) {
      return ctx.showToast(
        `${lot} LOT가 현재 ${otherTypeMatch.type} 품목에 등록되어 있습니다. 품목 오등록 여부를 먼저 확인해주세요.`,
        "error"
      );
    }

    const currentTotal = normalizedMatches.reduce(
      (sum, inv) => sum + (Number(inv.weight) || 0),
      0
    );
    const delta = Number((actualWeight - currentTotal).toFixed(3));
    const docCount = normalizedMatches.length;

    const applyAudit = async () => {
      try {
        await runTransaction(db, async (transaction) => {
          // Firestore transaction은 READ를 먼저 끝낸 후 WRITE 합니다.
          const sortedMatches = [...normalizedMatches].sort((a, b) => {
            const da = String(a.date || "");
            const dbb = String(b.date || "");
            if (da !== dbb) return da.localeCompare(dbb);
            return String(a.id).localeCompare(String(b.id));
          });

          const liveDocs = [];
          for (const inv of sortedMatches) {
            const ref = getDocRef("inventory", inv.id);
            const snap = await transaction.get(ref);
            if (snap.exists()) liveDocs.push({ ref, data: snap.data(), id: inv.id });
          }

          const liveBeforeTotal = liveDocs.reduce(
            (sum, x) => sum + (Number(x.data.weight) || 0),
            0
          );
          const now = getKST();
          let primaryId = "";

          if (liveDocs.length === 0) {
            // 과거처럼 inventory 문서가 사라진 LOT도 대시보드에서 복구 가능.
            const newId = Date.now().toString() + Math.random().toString().slice(2, 7);
            primaryId = newId;
            transaction.set(getDocRef("inventory", newId), {
              id: newId,
              lot,
              type,
              weight: actualWeight,
              date: auditDate,
              status: actualWeight <= 0 ? "소진" : "실사복구",
              createdAt: serverTimestamp(),
              lastInventoryAdjustment: {
                beforeWeight: 0,
                afterWeight: actualWeight,
                reason,
                adjustedAt: now,
                adjustedBy: operator,
                mode: "LOT_RECOVERY",
              },
            });
          } else {
            // 같은 LOT가 여러 inventory 문서로 나뉘어 있어도 삭제하지 않고
            // 첫 문서에 실재고를 통합, 나머지는 0kg '실사통합'으로 보존.
            const primary = liveDocs[0];
            primaryId = primary.id;
            transaction.update(primary.ref, {
              lot,
              type,
              weight: actualWeight,
              status: actualWeight <= 0 ? "소진" : "실사보정",
              lastInventoryAdjustment: {
                beforeWeight: liveBeforeTotal,
                afterWeight: actualWeight,
                reason,
                adjustedAt: now,
                adjustedBy: operator,
                mode: liveDocs.length > 1 ? "LOT_CONSOLIDATION" : "STOCKTAKE",
              },
            });

            for (const extra of liveDocs.slice(1)) {
              transaction.update(extra.ref, {
                weight: 0,
                status: "실사통합",
                mergedInto: primary.id,
                lastInventoryAdjustment: {
                  beforeWeight: Number(extra.data.weight) || 0,
                  afterWeight: 0,
                  reason: `${reason} (동일 LOT 통합)`,
                  adjustedAt: now,
                  adjustedBy: operator,
                  mode: "LOT_CONSOLIDATION",
                },
              });
            }
          }

          const histId = Date.now().toString() + Math.random().toString().slice(2, 7);
          transaction.set(getDocRef("inventoryHistory", histId), {
            id: histId,
            date: now.slice(0, 16),
            type: "ADJUST",
            materialType: type,
            lot,
            qty: Number((actualWeight - liveBeforeTotal).toFixed(3)),
            beforeWeight: liveBeforeTotal,
            afterWeight: actualWeight,
            note: `실사 재고 보정 | ${reason} | 문서:${liveDocs.length || 0}→1(보존통합)`,
            operator,
            primaryInventoryId: primaryId,
            createdAt: serverTimestamp(),
          });
        });

        resetInventoryAuditForm();
        setIsInventoryAuditOpen(false);
        ctx.showToast(
          docCount === 0
            ? `${lot} 누락 LOT 복구 완료 (${actualWeight.toFixed(3)}kg)`
            : `${lot} 실사 재고 보정 완료 (${actualWeight.toFixed(3)}kg)`,
          "success"
        );
      } catch (e) {
        ctx.showToast(e?.message || "실사 재고 보정 실패", "error");
      }
    };

    ctx.showConfirm(
      `${type} ${lot}\n현재 MES 합계: ${currentTotal.toFixed(3)}kg (${docCount}개 문서)\n실사 재고: ${actualWeight.toFixed(3)}kg\n차이: ${delta >= 0 ? "+" : ""}${delta.toFixed(3)}kg\n\n실사 기준으로 보정하시겠습니까?\n※ 기존 LOT 문서는 삭제하지 않습니다.`,
      applyAudit
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-white p-6 rounded-xl shadow-sm border border-slate-100">
        <div>
          <h2 className="text-2xl font-black text-slate-800 tracking-tight">통합 관리자 대시보드</h2>
          <p className="text-slate-500 text-sm mt-1">내열 소재 생산 지시 및 공정 이력을 통합 관리합니다.</p>
        </div>
        <button onClick={handleSyncGoogleSheet} className="flex items-center gap-2 bg-green-600 hover:bg-green-700 text-white px-5 py-2.5 rounded-lg shadow-sm font-bold transition-all">
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg> 구글 시트 동기화
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-start">
        <div className="bg-white rounded-xl p-6 shadow-sm border border-slate-100 flex flex-col items-center" data-testid="dashboard-summary-pending">
          <div className="text-slate-500 text-xs font-bold mb-1">추가 생산 필요 수량</div>
          <div className="text-3xl font-black text-indigo-600" data-testid="dashboard-total-pending">{pendingOrdersQty.toLocaleString()} EA</div>
          <DashboardProductBreakdown groups={pendingProductGroups} scope="pending" />
        </div>
        <div className="bg-white rounded-xl p-6 shadow-sm border border-slate-100 flex flex-col items-center" data-testid="dashboard-summary-wip">
          <div className="text-slate-500 text-xs font-bold mb-1">진행 중 공정 물량</div>
          <div className="text-3xl font-black text-blue-600" data-testid="dashboard-total-wip">{wipQty.toLocaleString()} EA</div>
          <DashboardProductBreakdown groups={wipProductGroups} scope="wip" />
          {warehouseWaitingQty > 0 && <p className="w-full text-[11px] text-slate-500 mt-3" data-testid="dashboard-warehouse-note">소재창고 대기 {warehouseWaitingQty.toLocaleString()} EA 포함 · 퀵 네비게이션은 혼합 이후 공정을 표시합니다.</p>}
        </div>
        <div onClick={() => document.getElementById("master-finished-goods")?.scrollIntoView({ behavior: "smooth" })} className="bg-white rounded-xl p-6 shadow-sm border border-slate-100 flex flex-col items-center cursor-pointer hover:border-green-400 transition-all group relative overflow-hidden" data-testid="dashboard-summary-ready">
          <div className="text-slate-500 text-xs font-bold mb-1">완제품 현재고</div>
          <div className="text-3xl font-black text-green-600" data-testid="dashboard-total-ready">{readyToShipQty.toLocaleString()} EA</div>
          <div className="text-sm text-amber-800 font-bold mt-2">출고지시 대기 {(wipList || []).filter(w=>w.currentStep==="done" && w.shippingPlan?.date && w.shippingPlan?.destination && !(shippingHistory || []).some(h=>h.sourceWipId && String(h.sourceWipId)===String(w.id) && h.remainingQty===0)).reduce((sum,w)=>sum+Math.max(0,Math.min(Number(w.qty)||0,Number(w.shippingPlan.qty)||0)),0).toLocaleString()} EA</div>
          <DashboardProductBreakdown groups={readyProductGroups} scope="ready" />
        </div>
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-slate-100 p-6">
        <h3 className="text-lg font-bold mb-2 text-slate-800 flex items-center"><ArrowRight className="w-5 h-5 mr-2 text-blue-600" /> 공정 상황 퀵 네비게이션</h3>
        <p className="text-sm text-slate-500 mb-4">제품·색상·두께별 진행 수량입니다. 공정을 누르면 해당 작업 화면으로 이동합니다.</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {pipelineSteps.map(step => {
            const dashboardStepMap = {
              step2: ["step2"], step3: ["step3"], step4: ["step4"],
              step5: ["step5"], step5_shrink: ["step5_shrink"], step6: ["step6"],
              step7: ["step7", "step7_drying"], step8: ["step8"],
            };
            const validSteps = dashboardStepMap[step.id] || [step.id];
            const stepWip = wipList.filter(w => validSteps.includes(w.currentStep));
            const count = stepWip.reduce((sum, w) => sum + (Number(w.qty) || 0), 0);
            const productGroups = groupDashboardProducts(stepWip);
            const Icon = step.icon;
            return <div key={step.id} onClick={() => setActiveStep(step.id)} data-testid={`dashboard-stage-${step.id}`}
              className="min-w-0 rounded-xl border border-slate-200 p-3 cursor-pointer hover:border-blue-300 hover:bg-blue-50/30 transition-colors">
              <button type="button" onClick={event => { event.stopPropagation(); setActiveStep(step.id); }}
                aria-label={`${step.name} 작업 화면으로 이동`} data-testid="dashboard-stage-link"
                className="w-full flex items-center gap-2 text-left rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">
                <span className={`w-10 h-10 shrink-0 rounded-2xl flex items-center justify-center shadow-sm ${count > 0 ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-400"}`}><Icon className="w-5 h-5" /></span>
                <span className="min-w-0 flex-1 text-xs font-bold text-slate-700">{step.name}</span>
                <span data-testid="dashboard-stage-total" className={`shrink-0 text-base font-black tabular-nums ${count > 0 ? "text-blue-700" : "text-slate-400"}`}>{count.toLocaleString()} <span className="text-[10px] font-normal">EA</span></span>
              </button>
              <DashboardProductBreakdown groups={productGroups} scope={step.id} compact />
            </div>;
          })}
        </div>
      </div>
      <div className="bg-white rounded-xl shadow-sm border border-slate-100 p-6 space-y-6">
        <div className="flex justify-between items-center">
          <div className="flex items-center gap-2">
            <h3 className="text-lg font-bold text-slate-800">소재 창고 현황 및 필요 소요량 예측</h3>
          </div>
          <div className="flex items-center gap-2 flex-wrap justify-end">
            <button
              onClick={() => {
                if (!isInventoryAuditOpen) resetInventoryAuditForm();
                setIsInventoryAuditOpen(!isInventoryAuditOpen);
              }}
              className="text-xs font-black px-3 py-1.5 rounded border transition-colors shadow-sm bg-indigo-600 text-white border-indigo-600 hover:bg-indigo-700"
            >
              {isInventoryAuditOpen ? "실사 보정 닫기" : "실사 재고 보정 / LOT 복구"}
            </button>
            <button onClick={() => setShowInvHistory(!showInvHistory)} className="text-xs font-bold px-3 py-1.5 rounded border transition-colors shadow-sm bg-white text-slate-600 border-slate-300 hover:bg-slate-50">
              소진 LOT {showInvHistory ? "숨기기" : "포함"}
            </button>
            <span className="text-xs font-bold text-red-500 bg-red-50 px-2 py-1 rounded border border-red-100 uppercase">마스터 권한</span>
          </div>
        </div>

        {isInventoryAuditOpen && (
          <div className="bg-indigo-50 border-2 border-indigo-200 rounded-2xl p-5 shadow-sm">
            <div className="flex flex-col lg:flex-row lg:items-end gap-4">
              <div className="flex-1 min-w-[140px]">
                <label className="block text-[11px] font-black text-slate-600 mb-1">품목</label>
                <select
                  value={inventoryAuditData.type}
                  onChange={(e) => setInventoryAuditData({ ...inventoryAuditData, type: e.target.value })}
                  className="w-full border-2 border-indigo-200 bg-white rounded-lg p-2.5 font-black text-indigo-700 outline-none focus:border-indigo-500"
                >
                  {masterSettings.MATERIAL_TYPES.map((mat) => <option key={mat} value={mat}>{mat}</option>)}
                </select>
              </div>
              <div className="flex-[1.4] min-w-[180px]">
                <label className="block text-[11px] font-black text-slate-600 mb-1">LOT No.</label>
                <input
                  type="text"
                  placeholder="예: EN2600011"
                  value={inventoryAuditData.lot}
                  onChange={(e) => setInventoryAuditData({ ...inventoryAuditData, lot: e.target.value.toUpperCase() })}
                  className="w-full border-2 border-indigo-200 bg-white rounded-lg p-2.5 font-mono font-black text-indigo-700 outline-none focus:border-indigo-500"
                />
              </div>
              <div className="flex-1 min-w-[140px]">
                <label className="block text-[11px] font-black text-slate-600 mb-1">실사 현재재고 (kg)</label>
                <input
                  type="number"
                  min="0"
                  step="0.001"
                  placeholder="0.000"
                  value={inventoryAuditData.actualWeight}
                  onChange={(e) => setInventoryAuditData({ ...inventoryAuditData, actualWeight: e.target.value })}
                  className="w-full border-2 border-indigo-200 bg-white rounded-lg p-2.5 text-right font-black text-indigo-700 outline-none focus:border-indigo-500"
                />
              </div>
              <div className="flex-1 min-w-[140px]">
                <label className="block text-[11px] font-black text-slate-600 mb-1">실사 기준일</label>
                <input
                  type="date"
                  value={inventoryAuditData.date}
                  onChange={(e) => setInventoryAuditData({ ...inventoryAuditData, date: e.target.value })}
                  className="w-full border-2 border-indigo-200 bg-white rounded-lg p-2.5 font-bold outline-none focus:border-indigo-500"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-[180px_1fr_auto] gap-4 mt-4 items-end">
              <div>
                <label className="block text-[11px] font-black text-slate-600 mb-1">실사/보정 담당자</label>
                <input
                  type="text"
                  placeholder="성명"
                  value={inventoryAuditData.operator}
                  onChange={(e) => setInventoryAuditData({ ...inventoryAuditData, operator: e.target.value })}
                  className="w-full border-2 border-indigo-200 bg-white rounded-lg p-2.5 text-center font-bold outline-none focus:border-indigo-500"
                />
              </div>
              <div>
                <label className="block text-[11px] font-black text-slate-600 mb-1">보정 사유</label>
                <input
                  type="text"
                  placeholder="예: 2026-08-28 원재료 실사 기준 재고 보정"
                  value={inventoryAuditData.reason}
                  onChange={(e) => setInventoryAuditData({ ...inventoryAuditData, reason: e.target.value })}
                  className="w-full border-2 border-indigo-200 bg-white rounded-lg p-2.5 font-bold outline-none focus:border-indigo-500"
                />
              </div>
              <button
                onClick={handleInventoryAuditAdjust}
                className="bg-indigo-600 hover:bg-indigo-700 text-white px-6 py-2.5 rounded-lg font-black shadow-md whitespace-nowrap"
              >
                실사 재고로 보정
              </button>
            </div>

            {inventoryAuditData.lot && (() => {
              const auditLot = String(inventoryAuditData.lot || "").trim().toUpperCase();
              const matches = (inventory || []).filter(
                (inv) => inv.type === inventoryAuditData.type && String(inv.lot || "").trim().toUpperCase() === auditLot
              );
              const current = matches.reduce((sum, inv) => sum + (Number(inv.weight) || 0), 0);
              return (
                <div className={`mt-4 p-3 rounded-xl border text-xs font-bold ${matches.length === 0 ? "bg-orange-50 border-orange-200 text-orange-700" : "bg-white border-indigo-100 text-slate-600"}`}>
                  {matches.length === 0
                    ? `현재 MES에 ${auditLot} LOT 문서가 없습니다. 저장 시 누락 LOT를 새로 복구합니다.`
                    : `현재 MES ${auditLot}: ${current.toFixed(3)}kg / ${matches.length}개 문서 ${matches.length > 1 ? "(저장 시 한 LOT로 안전 통합, 기존 문서는 0kg로 보존)" : ""}`}
                </div>
              );
            })()}
          </div>
        )}

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {stockForecast.map((item) => (
            <div key={item.type} onClick={() => setSelectedMaterial(selectedMaterial === item.type ? null : item.type)} className={`p-4 rounded-2xl border transition-all cursor-pointer ${selectedMaterial === item.type ? "ring-2 ring-indigo-500 shadow-md" : ""} ${item.isShort ? "bg-red-50 border-red-200" : "bg-slate-50 border-slate-100 hover:bg-slate-100"}`}>
              <div className="flex justify-between items-center mb-3">
                <span className="font-black text-slate-700 text-base">{item.type}</span>
                {item.isShort ? <span className="bg-red-500 text-white text-[10px] px-2 py-0.5 rounded-full font-black animate-pulse">부족</span> : <span className="bg-emerald-500 text-white text-[10px] px-2 py-0.5 rounded-full font-black">안전</span>}
              </div>
              <div className="space-y-1.5">
                <div className="flex justify-between items-baseline mb-1">
                  <span className="text-slate-400 font-bold text-[10px]">현 창고 실재고</span>
                  <span className="text-slate-900 font-black text-xl tracking-tighter">{item.current.toFixed(2)} <span className="text-[10px] font-bold text-slate-500 uppercase ml-0.5">kg</span></span>
                </div>
                <div className="flex justify-between text-[11px]"><span className="text-slate-400 font-bold">생산지시 소요예정</span><span className="text-orange-500 font-black">- {item.required.toFixed(2)} kg</span></div>
                <div className="pt-2 mt-1 border-t border-slate-200 flex justify-between items-end">
                  <span className="text-[10px] font-bold text-slate-400">투입 후 잔량</span>
                  <span className={`text-lg font-black tracking-tighter ${item.isShort ? "text-red-600" : "text-indigo-700"}`}>{item.expected.toFixed(2)} <span className="text-[10px]">kg</span></span>
                </div>
              </div>
            </div>
          ))}
        </div>

       <div className="overflow-x-auto max-h-[400px] border rounded-lg">
          <table className="w-full text-sm text-left">
            <thead className="text-xs text-slate-500 uppercase bg-slate-50 sticky top-0 shadow-sm border-b">
              <tr><th className="px-4 py-3 text-center">입고일자</th><th className="px-4 py-3">소재 종류</th><th className="px-4 py-3">공급처 로트</th><th className="px-4 py-3 text-right">잔여 중량 (kg)</th><th className="px-4 py-3 text-center text-red-600">관리</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {selectedMaterial ? (inventoryHistory || []).filter((h) => h.materialType === selectedMaterial).sort((a, b) => new Date(b.date) - new Date(a.date)).map((item) => (
                <tr key={item.id} className="bg-slate-50/50 hover:bg-slate-100 transition-colors">
                  <td className="px-4 py-3 text-slate-500 font-medium text-center">
                    {item.date}
                    <span className={`text-[10px] font-bold ml-1 ${item.type === "IN" ? "text-blue-500" : item.type === "ADJUST" ? "text-violet-600" : "text-red-400"}`}>
                      ({item.type === "IN" ? "입고" : item.type === "ADJUST" ? "보정" : "출고"})
                    </span>
                  </td>
                  <td className="px-4 py-3 font-black text-slate-800">{item.materialType}</td>
                  <td className="px-4 py-3 font-mono text-indigo-600">{item.lot}</td>
                  <td className={`px-4 py-3 text-right font-black ${item.type === "ADJUST" ? "text-violet-700" : ""}`}>{Number(item.qty || 0).toLocaleString()} <span className="text-[10px] font-normal text-slate-400">kg</span></td>
                  <td className="px-4 py-3 text-center"><span className="inline-flex items-center gap-1 text-[10px] font-black text-slate-500 bg-slate-100 border px-2 py-1 rounded"><Lock className="w-3 h-3" /> 이력보호</span></td>
                </tr>
              )) : inventory.filter((i) => (showInvHistory ? true : i.weight > 0)).map((item) => {
                const isEditing = editingInvId === item.id;
                const isDrained = item.weight <= 0;
                return (
                  <tr key={item.id} className={`transition-colors ${isDrained ? "bg-slate-50 opacity-60" : "hover:bg-slate-50"}`}>
                    <td className="px-4 py-3 text-slate-500 font-medium text-center">{item.date} {isDrained && <span className="text-[10px] text-red-400 ml-1">(소진)</span>}</td>
                    <td className="px-4 py-3 font-black text-slate-800">{item.type}</td>
                    <td className="px-4 py-3 font-mono text-indigo-600">{isEditing ? <input type="text" value={editInvData.lot} onChange={(e) => setEditInvData({ ...editInvData, lot: e.target.value })} className="border p-1 w-full rounded bg-orange-50 font-bold" /> : item.lot}</td>
                    <td className="px-4 py-3 text-right font-black">
                      {isEditing ? (
                        <div className="flex flex-col items-end gap-1">
                          <input type="number" step="0.001" min="0" value={editInvData.weight} onChange={(e) => setEditInvData({ ...editInvData, weight: e.target.value })} className="border p-1 w-28 text-right rounded bg-orange-50" />
                          <input type="text" placeholder="보정 사유 필수" value={editInvData.adjustReason || ""} onChange={(e) => setEditInvData({ ...editInvData, adjustReason: e.target.value })} className="border border-orange-200 p-1 w-44 text-[10px] rounded bg-orange-50" />
                        </div>
                      ) : Number(item.weight || 0).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <div className="flex justify-center gap-1.5 items-center">
                        {isEditing ? (
                          <><button onClick={() => handleSaveInv(item)} className="bg-orange-500 text-white p-1.5 rounded shadow-sm">저장</button><button onClick={() => { setEditingInvId(null); setEditInvData({}); }} className="bg-slate-200 text-slate-700 p-1.5 rounded shadow-sm">취소</button></>
                        ) : (
                          <><button onClick={() => { setEditingInvId(item.id); setEditInvData({ ...item, adjustReason: "" }); }} className="text-slate-500 hover:text-indigo-600 p-1 bg-white border rounded shadow-sm">수정</button><span title="LOT 문서는 삭제되지 않습니다" className="inline-flex items-center gap-1 text-[10px] font-black text-slate-500 bg-slate-100 border px-2 py-1 rounded"><Lock className="w-3 h-3" /> 삭제보호</span></>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-slate-100 p-6">
        <div className="flex justify-between items-center mb-4">
          <h3 className="text-lg font-bold flex items-center text-slate-800"><Layers className="w-5 h-5 mr-2 text-slate-400" /> 공정 진행 현황 상세 (마스터)</h3>
          <span className="text-xs font-bold text-red-500 bg-red-50 px-2 py-1 rounded border border-red-100 uppercase">마스터 권한</span>
        </div>
        <div className="overflow-x-auto max-h-[500px] border rounded-lg">
          <table className="w-full text-sm text-left">
            <thead className="text-xs text-slate-500 uppercase bg-slate-50 sticky top-0 shadow-sm border-b">
              <tr><th className="px-4 py-3">내부 LOT</th><th className="px-4 py-3">분류</th><th className="px-4 py-3 text-center">수량</th><th className="px-4 py-3 text-center">수축률(%)</th><th className="px-4 py-3">진행 상태</th><th className="px-4 py-3 w-1/3 text-center">메모</th><th className="px-4 py-3 text-center text-red-600">관리</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {activeWipList.map((wip) => {
                const isEditing = editingId === wip.id;
                const currentStepIndex = WIP_STEPS.findIndex((s) => s.value === wip.currentStep);
                const rollbackSteps = currentStepIndex >= 0 ? WIP_STEPS.slice(0, currentStepIndex + 1) : WIP_STEPS;
                return (
                  <tr key={wip.id} className="hover:bg-slate-50 transition-colors">
                    <td className="px-4 py-3 font-medium text-blue-600">{wip.mixLot}</td>
                    <td className="px-4 py-3 font-bold text-slate-800">{getProductLabel(wip.type)} {wip.height}T</td>
                    <td className="px-4 py-3 text-center font-bold">
                      {isEditing ? (
                        <div className="flex flex-col items-center gap-1">
                          <input
                            type="number"
                            min="0"
                            step="1"
                            value={editData.qty}
                            onChange={(e) =>
                              setEditData({ ...editData, qty: e.target.value })
                            }
                            className="border p-1 w-20 text-center rounded bg-orange-50 font-black"
                          />
                          {Number(editData.qty) !== Number(wip.qty) && (
                            <input
                              type="text"
                              value={editData.correctionReason || ""}
                              onChange={(e) =>
                                setEditData({
                                  ...editData,
                                  correctionReason: e.target.value,
                                })
                              }
                              placeholder="수정 사유 필수"
                              className="border border-orange-300 p-1 w-32 text-[10px] rounded bg-orange-50"
                            />
                          )}
                        </div>
                      ) : (
                        wip.qty
                      )}
                    </td>
                    <td className="px-4 py-3 text-center font-bold text-indigo-600">
                      {isEditing ? <input type="number" step="0.01" value={editData.shrinkageRate || ""} onChange={(e) => setEditData({ ...editData, shrinkageRate: e.target.value })} className="border p-1 w-16 text-center rounded bg-orange-50 font-black" /> : wip.shrinkageStatus === "not_measured" ? "미측정" : wip.shrinkageRate || "-"}
                    </td>
                    <td className="px-4 py-3">
                      {isEditing ? (
                        <select
                          value={editData.currentStep || wip.currentStep}
                          onChange={(e) => setEditData({ ...editData, currentStep: e.target.value })}
                          className="border border-orange-300 bg-orange-50 rounded p-1.5 text-[11px] font-black text-orange-700 outline-none focus:border-orange-500"
                        >
                          {rollbackSteps.map((step) => (
                            <option key={step.value} value={step.value}>
                              {step.value === wip.currentStep ? `현재: ${step.label}` : `↩ ${step.label}`}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className={`px-2 py-1 border rounded text-[10px] font-bold ${wip.currentStep.includes("heating") ? "bg-orange-50 text-orange-700" : "bg-white text-slate-600"}`}>
                          {WIP_STEPS.find((s) => s.value === wip.currentStep)?.label || "대기중"}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500 truncate max-w-[150px] text-center">{wip.details}</td>
                   <td className="px-4 py-3 text-center">
                      <div className="flex justify-center gap-1.5">
                        {isEditing ? (
                          <><button onClick={() => handleSaveWip(wip)} className="bg-orange-500 text-white p-1.5 rounded shadow-sm">저장</button><button onClick={() => setEditingId(null)} className="bg-slate-200 text-slate-700 p-1.5 rounded shadow-sm">취소</button></>
                        ) : (
                          <>
                            <button onClick={() => { setEditingId(wip.id); setEditData({ ...wip, correctionReason: "" }); }} className="text-slate-500 hover:text-indigo-600 p-1 bg-white border rounded shadow-sm">수정</button>
                            <button onClick={() => handleDeleteWip(wip.id)} className="text-red-400 hover:bg-red-500 hover:text-white p-1 bg-white border rounded shadow-sm transition-colors">삭제</button>
                            {canCloseFullyDefective(wip) && (
                              <div className="mt-2 w-52 text-left">
                                {closingDefectiveId === wip.id ? (
                                  <div className="p-2 border border-red-200 bg-red-50 rounded-lg space-y-2">
                                    <div className="text-xs font-bold text-red-800">양품 0EA · 이력 보존 종료</div>
                                    <input type="text" maxLength={80} value={defectiveCloseForm.operator} onChange={event => setDefectiveCloseForm({ ...defectiveCloseForm, operator: event.target.value })} placeholder="담당자 (필수)" aria-label="전량 불량 종료 담당자" className="w-full p-1.5 border rounded text-xs" />
                                    <textarea maxLength={250} rows={2} value={defectiveCloseForm.reason} onChange={event => setDefectiveCloseForm({ ...defectiveCloseForm, reason: event.target.value })} placeholder="불량 사유 (필수)" aria-label="전량 불량 종료 사유" className="w-full p-1.5 border rounded text-xs" />
                                    <div className="flex gap-1">
                                      <button type="button" disabled={closingDefectiveBusy.includes(wip.id)} onClick={() => handleFullyDefectiveClose(wip)} className="flex-1 p-1.5 rounded bg-red-700 text-white text-xs disabled:opacity-50">종료 확정</button>
                                      <button type="button" onClick={() => setClosingDefectiveId(null)} className="p-1.5 rounded bg-white border text-xs">취소</button>
                                    </div>
                                  </div>
                                ) : (
                                  <button type="button" onClick={() => { setClosingDefectiveId(wip.id); setDefectiveCloseForm({ operator: "", reason: "" }); }} className="w-full text-xs px-2 py-1.5 font-bold text-red-700 bg-red-50 border border-red-200 rounded hover:bg-red-100">전량 불량 종료</button>
                                )}
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      {fullyDefectiveHistory.length > 0 && (
        <div className="bg-white rounded-xl shadow-sm border border-red-100 p-6">
          <h3 className="text-lg font-bold text-red-800 mb-2">전량 불량 종료 이력</h3>
          <p className="text-xs text-slate-500 mb-4">양품 0EA · 완제품 재고 및 출고 대상에서 제외 · 기존 생산 기록 보존</p>
          <div className="overflow-x-auto max-h-72">
            <table className="w-full text-xs text-left">
              <thead className="bg-red-50 text-red-800"><tr><th className="p-2">생산 LOT</th><th className="p-2">제품</th><th className="p-2">종료일시</th><th className="p-2">담당자</th><th className="p-2">사유</th></tr></thead>
              <tbody>
                {fullyDefectiveHistory.map(wip => (
                  <tr key={wip.id} className="border-b">
                    <td className="p-2 font-bold text-indigo-700">{wip.mixLot}</td>
                    <td className="p-2">{getProductLabel(wip.type)} {wip.height}T</td>
                    <td className="p-2">{wip.fullyDefectiveClosedAt || "-"}</td>
                    <td className="p-2">{wip.fullyDefectiveClosedBy || "-"}</td>
                    <td className="p-2 max-w-64 break-words">{wip.fullyDefectiveReason || "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ==========================================
// Step 0: Order Management 
// ==========================================
function Step0OrderManagement({ orderList, wipList, shippingHistory, masterSettings, ctx }) {
  const [newOrder, setNewOrder] = useState({ date: getKST().split(" ")[0], color: "345 BL3", height: "25", singleWeight: getSeriesWeight(masterSettings, "345 BL3", "25") || 628, qty: 100, isExperimental: false, includeShrinkageSpecimen: false });
  const [editingId, setEditingId] = useState(null);
  const [editData, setEditData] = useState({});
  const [releaseQtyMap, setReleaseQtyMap] = useState({});

  const calcBOM = (color, singleWeight, qty, options) => {
    const totalKg = getOrderPowderWeightKg({ ...options, singleWeight }, qty);
    const ratios = getProductRatios(masterSettings, color);
    const reqBOM = {};
    for (const [mat, ratio] of Object.entries(ratios)) { if (ratio > 0) reqBOM[mat] = totalKg * ratio; }
    return reqBOM;
  };

  const handleAdd = async (e) => {
    e.preventDefault();
    if (!Number.isInteger(Number(newOrder.qty)) || Number(newOrder.qty) <= 0) return ctx.showToast("수량은 양의 정수로 입력해주세요.", "error");
    const sWeight = Number(newOrder.singleWeight) || getSeriesWeight(masterSettings, newOrder.color, newOrder.height);
    const reqBOM = calcBOM(newOrder.color, sWeight, newOrder.qty, newOrder);
    const newItem = {
      id: Date.now().toString(), orderNo: `ORD-${newOrder.date.replace(/-/g, "").slice(2)}-${Math.floor(Math.random() * 1000)}`,
      orderDate: newOrder.date, productCode: `HR-${getProductShade(newOrder.color)}${newOrder.height}`, color: normalizeProductType(newOrder.color), height: newOrder.height,
      singleWeight: sWeight, qty: Number(newOrder.qty), releasedQty: 0, reqBOM, status: "대기중", createdAt: serverTimestamp(),
      isExperimental: newOrder.isExperimental,
      includeShrinkageSpecimen: includesShrinkageSpecimen(newOrder),
      specimenPowderG: includesShrinkageSpecimen(newOrder) ? 200 : 0,
    };
    try { await setDoc(getDocRef("orderList", newItem.id), newItem); ctx.showToast("생산 지시가 등록되었습니다.", "success"); } catch (err) { ctx.showToast("등록 실패", "error"); }
  };

  const handleReleaseToWIP = async (order) => {
    const inputQty = Number(releaseQtyMap[order.id]);
    const progress = getOrderProgress(order, wipList, shippingHistory);
    const remaining = progress.remainingQty;

    if (!Number.isInteger(inputQty) || inputQty <= 0) {
      return ctx.showToast("투입할 수량을 입력해주세요.");
    }
    if (order.isExperimental && inputQty > LAB_FURNACE_CAPACITY) {
      return ctx.showToast(`실험용은 1회 투입을 ${LAB_FURNACE_CAPACITY}개 이하로 나누어주세요.`, "error");
    }
    if (inputQty > remaining) {
      return ctx.showToast(
        `현재 추가 생산 필요 수량은 ${remaining}EA입니다.`,
        "error"
      );
    }

    ctx.showConfirm(
      `${getProductLabel(order.color)} ${order.height}T ${inputQty}개를 소재 창고로 보내시겠습니까?\n\n현재 추가 생산 필요: ${remaining}EA`,
      async () => {
        try {
          const newWipId =
            Date.now().toString() + Math.random().toString().slice(2, 6);

          // releasedQty를 잔량의 근거로 사용하지 않습니다.
          // WIP 생성 자체가 발주 확보수량으로 자동 집계됩니다.
          await setDoc(getDocRef("wipList", newWipId), {
            id: newWipId,
            orderId: order.id,
            mixLot: `MIX-${getKSTDateOnly()}-${
              Math.floor(Math.random() * 900) + 100
            }`,
            type: normalizeProductType(order.color),
            height: order.height,
            singleWeight: order.singleWeight,
            isExperimental: order.isExperimental === true,
            includeShrinkageSpecimen: includesShrinkageSpecimen(order),
            specimenPowderG: includesShrinkageSpecimen(order) ? 200 : 0,
            productionPurpose: getExperimentalLabel(order) || "일반 생산",
            qty: inputQty,
            currentStep: "step1",
            details: `[${getKST()}] 지시분할투입 (원본:${order.orderNo})`,
          });

          setReleaseQtyMap({ ...releaseQtyMap, [order.id]: "" });
          ctx.showToast(
            `${inputQty}개 소재 창고로 전송 완료`,
            "success"
          );
          logProcessToGoogleSheet(
            "step0",
            {
              mixLot: `투입-${order.orderNo}`,
              type: normalizeProductType(order.color),
              height: order.height,
              qty: inputQty,
            },
            "시스템",
            { details: `[발주 투입] 원본번호: ${order.orderNo}` }
          );
        } catch (e) {
          ctx.showToast("투입 처리 중 오류 발생", "error");
        }
      }
    );
  };

  const handleDel = async (id) => {
    const linkedWipCount = (wipList || []).filter(
      (w) => String(w.orderId || "") === String(id)
    ).length;
    const linkedShippingCount = (shippingHistory || []).filter(
      (h) => String(h.orderId || "") === String(id)
    ).length;

    if (linkedWipCount > 0 || linkedShippingCount > 0) {
      return ctx.showToast(
        "생산 또는 출고 이력이 연결된 발주는 삭제할 수 없습니다.",
        "error"
      );
    }

    ctx.showConfirm("삭제하시겠습니까?", async () => {
      try {
        await deleteDoc(getDocRef("orderList", id));
        ctx.showToast("삭제됨", "success");
      } catch (e) {
        ctx.showToast("삭제 실패", "error");
      }
    });
  };

  const activeOrders = orderList.filter((o) => {
    if (o.status === "취소") return false;
    return getOrderProgress(o, wipList, shippingHistory).remainingQty > 0;
  });

  const pbBOM = calcBOM(newOrder.color, newOrder.singleWeight || getSeriesWeight(masterSettings, newOrder.color, newOrder.height), newOrder.qty || 0, newOrder);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <div className="bg-white rounded-xl shadow-sm border p-6 lg:col-span-1 h-fit">
        <h3 className="text-lg font-bold mb-4 text-slate-800">신규 생산 지시 등록</h3>
        <form onSubmit={handleAdd} className="space-y-5">
          <div><label className="block text-sm font-medium mb-1">지시 일자</label><input type="date" required className="w-full border rounded-md p-2" value={newOrder.date} onChange={(e) => setNewOrder({ ...newOrder, date: e.target.value })} /></div>
          <div>
            <label className="block text-sm font-medium mb-2">분류</label>
            <div className="space-y-3">
              {["345", "234"].map((series) => (
                <div key={series} className="border rounded-lg p-3 bg-slate-50">
                  <div className="text-[11px] font-black text-slate-500 mb-2">{series} 제품군</div>
                  <div className="flex flex-wrap gap-2">
                    {masterSettings.PRODUCT_COLORS.filter((c) => c.startsWith(`${series} `)).map((c) => (
                      <button key={c} type="button" onClick={() => setNewOrder(previous => getOrderProductSelection(masterSettings, previous, c))} className={`px-3 py-1.5 rounded-md text-sm font-bold border ${newOrder.color === c ? "bg-indigo-600 text-white border-indigo-600" : "bg-white text-slate-700"}`}>{c}</button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium mb-2">내열 두께 (T)</label>
            <div className="flex flex-wrap gap-2">
              {getSeriesHeights(masterSettings, newOrder.color).map((h) => (
                <button key={h} type="button" onClick={() => setNewOrder({ ...newOrder, height: h, singleWeight: getSeriesWeight(masterSettings, newOrder.color, h) })} className={`px-3 py-1.5 rounded-md text-sm font-medium border ${newOrder.height === h ? "bg-indigo-600 text-white" : "bg-white"}`}>{h}T</button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div><label className="block text-sm font-medium mb-1">단중 (g)</label><input type="number" required min="1" className="w-full border rounded-md p-2 font-bold text-indigo-700 bg-indigo-50" value={newOrder.singleWeight || ""} onChange={(e) => setNewOrder({ ...newOrder, singleWeight: e.target.value })} /></div>
            <div><label className="block text-sm font-medium mb-1">수량 (EA)</label><input type="number" required min="1" className="w-full border rounded-md p-2" value={newOrder.qty} onChange={(e) => setNewOrder({ ...newOrder, qty: e.target.value })} /></div>
          </div>
          <div className="p-4 rounded-lg border border-amber-200 bg-amber-50 space-y-3">
            <label className="flex items-center gap-2 font-bold"><input aria-label="실험용 생산" type="checkbox" checked={newOrder.isExperimental} onChange={e => setNewOrder({ ...newOrder, isExperimental: e.target.checked })} />실험용 생산</label>
            {newOrder.isExperimental && <>
              <p className="text-xs text-amber-900">실험로는 최대 10개입니다. 공정 투입을 10개 이하로 나누어주세요.</p>
              <label className="flex items-center gap-2 text-sm font-bold"><input aria-label="수축률 시편 포함" type="checkbox" checked={newOrder.includeShrinkageSpecimen} onChange={e => setNewOrder({ ...newOrder, includeShrinkageSpecimen: e.target.checked })} />수축률 시편 포함</label>
              <p className="text-xs text-amber-900">{newOrder.includeShrinkageSpecimen
                ? "일반 생산과 동일하게 제품 분말 × 1.01 + 0.200kg으로 계산합니다."
                : "제품 분말만 투입합니다. 시편 분말과 일반 생산 가산분은 추가하지 않습니다."}</p>
            </>}
          </div>
          <div className="p-4 bg-indigo-50 rounded-lg border mt-4" data-testid="order-bom">
            <div className="text-xs font-semibold mb-2">예상 소재 소요량 (BOM)</div>
            {newOrder.isExperimental && newOrder.includeShrinkageSpecimen && <p className="text-xs mb-2">투입 1회 기준입니다. 나누어 투입하면 각 투입 수량으로 다시 계산합니다.</p>}
            {newOrder.isExperimental && <p className="text-xs mb-2">제품 {((Number(newOrder.singleWeight) * Number(newOrder.qty)) / 1000).toFixed(3)}kg{newOrder.includeShrinkageSpecimen ? " × 1.01 + 0.200kg · 일반 생산과 동일" : " · 시편 없음"}</p>}
            <div className="flex flex-wrap gap-2">
              {Object.entries(pbBOM).map(([mat, kg]) => (
                <div key={mat} className="flex justify-between px-3 py-2 bg-white rounded border flex-1"><span className="font-bold text-xs">{mat}</span><span className="font-black text-indigo-700">{kg.toFixed(3)}kg</span></div>
              ))}
            </div>
          </div>
          <button type="submit" className="w-full bg-indigo-600 text-white py-2.5 rounded-md font-bold">생산 지시 등록</button>
        </form>
      </div>

      <div className="lg:col-span-2 bg-white rounded-xl shadow-sm border p-6">
        <h3 className="text-lg font-bold mb-4">생산 지시 현황 및 공정 투입 관리</h3>
        <div className="overflow-x-auto max-h-[650px]">
          <table className="w-full text-sm text-left border-collapse">
            <thead className="bg-slate-50 sticky top-0 text-xs text-slate-500 uppercase border-b">
              <tr><th className="px-4 py-3">지시정보</th><th className="px-4 py-3">전체/남은수량</th><th className="px-4 py-3">투입 진행률</th><th className="px-4 py-3 text-center">공정 투입</th><th className="px-4 py-3 text-center">관리</th></tr>
            </thead>
            <tbody>
              {activeOrders.map((order) => {
                const progress = getOrderProgress(order, wipList, shippingHistory);
                const released = progress.coveredQty;
                const remaining = progress.remainingQty;
                const percent = progress.percent;
                return (
                  <tr key={order.id} className="border-b hover:bg-slate-50 transition-colors">
                    <td className="px-4 py-4"><div className="text-[10px] text-slate-400 font-mono mb-1">{order.orderNo}</div><div className="font-black text-slate-800 text-base">{getProductLabel(order.color)} {order.height}T</div>{order.isExperimental && <div className="text-xs font-bold text-amber-700 mt-1">{getExperimentalLabel(order)}</div>}</td>
                    <td className="px-4 py-4"><div className="font-bold text-slate-700">{order.qty} EA</div><div className="text-xs font-black text-orange-600">잔량: {remaining} EA</div></td>
                    <td className="px-4 py-4 min-w-[120px]">
                      <div className="flex items-center gap-2"><div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden"><div className="h-full bg-indigo-500 transition-all" style={{ width: `${percent}%` }}></div></div><span className="text-[10px] font-black text-slate-500">{percent}%</span></div>
                      <div className="text-[10px] font-bold text-slate-400 mt-1">{progress.status}</div>
                      <div className="text-[9px] text-slate-400 mt-0.5">
                        공정/재고 {progress.wipQty} · 출고 {progress.shippedQty}
                        {progress.overQty > 0 ? ` · 초과생산 ${progress.overQty}` : ""}
                      </div>
                    </td>
                    <td className="px-4 py-4">
                      <div className="flex items-center justify-center gap-2">
                        <input type="number" placeholder="수량" value={releaseQtyMap[order.id] || ""} onChange={(e) => setReleaseQtyMap({ ...releaseQtyMap, [order.id]: e.target.value })} className="w-20 border rounded p-1.5 text-center font-bold text-indigo-600 outline-none focus:border-indigo-400" />
                        <button onClick={() => handleReleaseToWIP(order)} className="bg-indigo-600 text-white px-3 py-1.5 rounded font-bold text-xs hover:bg-indigo-700 whitespace-nowrap">공정 투입</button>
                      </div>
                    </td>
                    <td className="px-4 py-4 text-center">
                      <div className="flex justify-center gap-2"><button onClick={() => handleDel(order.id)} className="text-red-300 hover:text-red-600"><Trash2 className="w-4 h-4" /></button></div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ==========================================
// Step 1: Material Warehouse (배합 공정으로 이관만 담당)
// ==========================================
function Step1MaterialWarehouse({ inventory, inventoryHistory, wipList, masterSettings, ctx }) {
  const makeEmptyInboundItems = (types) =>
    types.map((t) => ({
      type: t,
      lots: Array.from({ length: 4 }, () => ({ lot: "", weight: "" })),
    }));

  const [inboundItems, setInboundItems] = useState(() => makeEmptyInboundItems(masterSettings.MATERIAL_TYPES));
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [operators, setOperators] = useState({});
  const [detailModalType, setDetailModalType] = useState(null);
  const [detailModalTab, setDetailModalTab] = useState("lots");
  const pendingLots = (wipList || []).filter((w) => w.currentStep === "step1");

  useEffect(() => {
    if (!isModalOpen) setInboundItems(makeEmptyInboundItems(masterSettings.MATERIAL_TYPES));
  }, [masterSettings.MATERIAL_TYPES, isModalOpen]);

  const updateInboundLot = (materialIdx, lotIdx, field, value) => {
    setInboundItems((prev) =>
      prev.map((item, mIdx) =>
        mIdx !== materialIdx
          ? item
          : {
              ...item,
              lots: item.lots.map((lotItem, lIdx) =>
                lIdx !== lotIdx ? lotItem : { ...lotItem, [field]: value }
              ),
            }
      )
    );
  };

  const calcPartialBOM = (color, singleWeight, qty, options) => {
    const totalKg = getPowderWeightKg({ ...options, singleWeight }, qty);
    const ratios = getProductRatios(masterSettings, color);
    const reqBOM = {};
    for (const [mat, ratio] of Object.entries(ratios)) { if (ratio > 0) reqBOM[mat] = totalKg * ratio; }
    return reqBOM;
  };

  const handleAdd = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    const flatItems = inboundItems.flatMap((item) =>
      item.lots.map((lotItem) => ({ type: item.type, lot: lotItem.lot, weight: lotItem.weight }))
    );

    const incompleteItem = flatItems.find((item) => {
      const hasLot = Boolean(item.lot && item.lot.trim() !== "");
      const hasWeight = item.weight !== "" && item.weight !== null && item.weight !== undefined;
      return hasLot !== hasWeight;
    });

    if (incompleteItem) {
      return ctx.showToast(`[${incompleteItem.type}] LOT 번호와 중량을 한 쌍으로 입력해주세요.`, "error");
    }

    const validItems = flatItems.filter(
      (item) => item.lot && item.lot.trim() !== "" && item.weight !== "" && item.weight !== null && item.weight !== undefined
    );

    if (validItems.length === 0) {
      return ctx.showToast("로트번호와 중량을 모두 입력한 항목이 없습니다.", "error");
    }

    for (let item of validItems) {
      if (isNaN(parseFloat(item.weight)) || parseFloat(item.weight) <= 0) {
        return ctx.showToast(`[${item.type}] 올바른 중량 숫자를 입력해주세요.`, "error");
      }
    }

    const dStr = getKST().split(" ")[0];
    const timeStr = getKST().slice(0, 16);

    try {
      for (let item of validItems) {
        const wVal = parseFloat(item.weight);
        const newId = Date.now().toString() + Math.random().toString().slice(2, 7);
        const histId = Date.now().toString() + Math.random().toString().slice(2, 7);

        await setDoc(getDocRef("inventory", newId), {
          id: newId,
          lot: item.lot.trim(),
          type: item.type,
          weight: wVal,
          date: dStr,
          status: "입고완료",
          createdAt: serverTimestamp()
        });

        await setDoc(getDocRef("inventoryHistory", histId), {
          id: histId,
          date: timeStr,
          type: "IN",
          materialType: item.type,
          lot: item.lot.trim(),
          qty: wVal,
          note: "일괄입고",
          createdAt: serverTimestamp()
        });
      }

      setInboundItems(makeEmptyInboundItems(masterSettings.MATERIAL_TYPES));
      setIsModalOpen(false);
      ctx.showToast(`${validItems.length}개 LOT 입고 완료! 재고에 반영되었습니다.`, "success");
    } catch (err) {
      console.error("입고 처리 에러:", err);
      ctx.showToast(`입고 실패: ${err.message || err}`, "error");
    }
  };

  const handleOutboundLot = async (lot) => {
    const op = operators[lot.id];
    if (!op) return ctx.showToast("작업자 성명을 입력해주세요.", "error");
    const neededBOM = calcPartialBOM(lot.type, lot.singleWeight, lot.qty, lot);
    const totalW = Object.values(neededBOM).reduce((a, b) => a + b, 0);

    try {
      await runTransaction(db, async transaction => {
        const wipRef = getDocRef("wipList", lot.id);
        const snap = await transaction.get(wipRef);
        if (!snap.exists()) throw new Error("이미 삭제되거나 이관된 작업지시입니다.");
        const live = snap.data();
        if (live.currentStep !== "step1" || ["qty", "type", "height", "singleWeight", "mixLot", "isExperimental", "includeShrinkageSpecimen"]
            .some(key => String(live[key] ?? "") !== String(lot[key] ?? ""))) {
          throw new Error("소재창고 대상의 공정, 수량 또는 제품 조건이 변경되었습니다. 최신 상태를 확인해주세요.");
        }
        transaction.update(wipRef, {
          weight: totalW.toFixed(3),
          currentStep: "step2",
          details: `${live.details || ""}\n[${getKST()}] [소재창고] 배합 대기로 이관 (담당:${op})${live.isExperimental ? ` | ${getExperimentalLabel(live)} | 총 분말:${totalW.toFixed(3)}kg` : ""}`
        });
      });
      ctx.showToast(`로트 ${lot.mixLot} 배합 공정으로 이관 완료`, "success");
      logProcessToGoogleSheet("step1", lot, op, { details: "배합 공정 이관 완료" });
    } catch (e) {
      console.error("배합실 이관 오류:", e);
      ctx.showToast(`오류 발생: ${e.message || e}`, "error");
    }
  };

  return (
    <div className="space-y-8 relative">
      <div className="flex justify-between items-center mb-4">
        <h3 className="text-lg font-bold text-slate-800 flex items-center"><Package className="w-5 h-5 mr-2 text-indigo-600" /> 소재 재고 요약</h3>
        {!isModalOpen && <button onClick={() => setIsModalOpen(true)} className="bg-indigo-600 text-white px-4 py-2 rounded-lg text-sm font-bold flex items-center hover:bg-indigo-700 transition-colors"><Plus className="w-4 h-4 mr-1" /> 일괄 입고 등록</button>}
      </div>

      {isModalOpen && (
        <div className="bg-white p-6 rounded-2xl shadow-md border border-slate-200 mb-6 relative">
          <div className="flex justify-between items-center mb-6">
            <h4 className="font-black text-lg text-slate-800 flex items-center"><Plus className="w-5 h-5 mr-2 text-indigo-500" /> 소재 일괄 입고</h4>
            <button onClick={() => setIsModalOpen(false)} className="text-slate-400 hover:text-slate-600 bg-slate-100 p-1.5 rounded-full"><X className="w-4 h-4" /></button>
          </div>
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {inboundItems.map((item, materialIdx) => (
              <div key={item.type} className="bg-slate-50 p-4 rounded-xl border border-slate-200 shadow-sm">
                <div className="flex items-center justify-between mb-3">
                  <span className="font-black text-indigo-700 text-base">{item.type}</span>
                  <span className="text-[10px] font-bold text-slate-400 bg-white border px-2 py-1 rounded-full">최대 4 LOT</span>
                </div>
                <div className="space-y-2">
                  {item.lots.map((lotItem, lotIdx) => (
                    <div key={lotIdx} className="grid grid-cols-[28px_minmax(0,1fr)_120px] gap-2 items-center">
                      <span className="text-xs font-black text-slate-400 text-center">{lotIdx + 1}</span>
                      <input type="text" placeholder={`LOT ${lotIdx + 1} 번호`} className="w-full border border-slate-300 p-2.5 rounded-lg text-sm font-mono focus:border-indigo-400 outline-none" value={lotItem.lot} onChange={(e) => updateInboundLot(materialIdx, lotIdx, "lot", e.target.value)} />
                      <div className="relative">
                        <input type="number" step="0.001" placeholder="중량" className="w-full border border-slate-300 p-2.5 rounded-lg text-sm text-right font-bold pr-7 focus:border-indigo-400 outline-none" value={lotItem.weight} onChange={(e) => updateInboundLot(materialIdx, lotIdx, "weight", e.target.value)} />
                        <span className="absolute right-2 top-2.5 text-xs font-bold text-slate-400">kg</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <div className="mt-6 flex justify-end"><button onClick={handleAdd} className="bg-indigo-600 text-white px-8 py-3 rounded-xl font-black shadow-md hover:bg-indigo-700 transition-transform flex items-center"><CheckCircle2 className="w-5 h-5 mr-2" /> 입고 처리</button></div>
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-5">
        {masterSettings.MATERIAL_TYPES.map((type) => {
          const totalW = inventory.filter((i) => i.type === type).reduce((s, i) => s + i.weight, 0);
          const safetyThreshold = Number(masterSettings?.SAFETY_THRESHOLD?.[type]) || 50;
          const isWarning = totalW <= safetyThreshold;
          return (
            <div key={type} onClick={() => { setDetailModalType(type); setDetailModalTab("lots"); }} className={`rounded-2xl shadow-sm border bg-white p-6 cursor-pointer transition-all ${isWarning ? "border-red-300 bg-red-50/50" : "hover:border-indigo-400 hover:shadow-md"}`}>
              <div className="text-sm font-bold text-slate-500 mb-3 flex justify-between items-center"><span>{type}</span>{isWarning && <span className="text-[10px] text-red-500 bg-red-100 border border-red-200 px-1.5 py-0.5 rounded font-black animate-pulse">부족</span>}</div>
              <div className={`text-3xl font-black mb-4 ${isWarning ? "text-red-600" : "text-slate-800"}`}>{totalW.toLocaleString()} <span className="text-base font-bold text-slate-500">kg</span></div>
            </div>
          );
        })}
      </div>

      <div className="bg-white rounded-2xl shadow-sm border overflow-hidden">
        <div className="px-6 py-5 bg-slate-50 border-b"><h3 className="font-bold text-lg text-slate-800">생산 투입 로트 (출고 대기)</h3></div>
        <table className="w-full text-sm text-left">
          <thead className="bg-white border-b text-xs text-slate-500 uppercase tracking-wider">
            <tr><th className="px-6 py-4">로트 번호</th><th className="px-6 py-4">분류</th><th className="px-4 py-4 text-center">수량</th><th className="px-6 py-4">소요 소재 (BOM)</th><th className="px-6 py-4 text-center">작업</th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {pendingLots.length === 0 && <tr><td colSpan="5" className="text-center py-20 text-slate-400 font-medium italic">대기 중인 로트가 없습니다.</td></tr>}
            {pendingLots.map((lot) => {
              const neededBOM = calcPartialBOM(lot.type, lot.singleWeight, lot.qty, lot);
              const totalBOMWeight = Object.values(neededBOM).reduce((a, b) => a + b, 0);
              return (
                <tr key={lot.id} className="hover:bg-slate-50 transition-colors">
                  <td className="px-6 py-4 font-mono font-bold text-indigo-600">{lot.mixLot}</td>
                  <td className="px-6 py-4 font-black">{getProductLabel(lot.type)} {lot.height}T{lot.isExperimental && <div className="text-xs text-amber-700 mt-1">{getExperimentalLabel(lot)}</div>}</td>
                  <td className="px-4 py-4 font-black text-blue-600 text-center text-lg">{lot.qty} EA</td>
                  <td className="px-6 py-4">
                    <div className="flex flex-wrap gap-1.5 items-center">
                      {Object.entries(neededBOM).map(([m, k]) => <div key={m} className="px-2 py-1 bg-indigo-50 border border-indigo-100 rounded text-[10px] font-bold text-indigo-700">{m}: {k.toFixed(3)}kg</div>)}
                      <div className="px-2.5 py-1 bg-emerald-100 border border-emerald-300 rounded text-[10px] font-black text-emerald-800 shadow-sm">합계: {totalBOMWeight.toFixed(3)} kg</div>
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <div className="flex flex-col gap-2 items-center">
                      <input type="text" placeholder="작업자" value={operators[lot.id] || ""} onChange={(e) => setOperators({ ...operators, [lot.id]: e.target.value })} className="border p-2 text-xs text-center font-bold rounded-lg w-24 outline-none focus:border-indigo-500" />
                      <button onClick={() => handleOutboundLot(lot)} className="bg-blue-600 text-white px-4 py-2 rounded-xl text-xs font-black hover:bg-blue-700 shadow-md">배합실 이관</button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {detailModalType && (
        <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-3xl max-h-[80vh] flex flex-col overflow-hidden">
            <div className="flex justify-between items-center p-6 border-b border-slate-200 bg-slate-50"><h3 className="text-xl font-black text-slate-800">{detailModalType} 상세 정보</h3><button onClick={() => setDetailModalType(null)} className="text-slate-400 hover:text-slate-600"><X className="w-6 h-6" /></button></div>
            <div className="flex border-b px-6 bg-white">
              <button onClick={() => setDetailModalTab("lots")} className={`py-3 px-4 font-bold text-sm border-b-2 transition-colors ${detailModalTab === "lots" ? "border-indigo-600 text-indigo-700" : "border-transparent text-slate-500 hover:text-slate-700"}`}>로트별 잔여량</button>
              <button onClick={() => setDetailModalTab("history")} className={`py-3 px-4 font-bold text-sm border-b-2 transition-colors ${detailModalTab === "history" ? "border-indigo-600 text-indigo-700" : "border-transparent text-slate-500 hover:text-slate-700"}`}>입출고 내역</button>
            </div>
            <div className="p-6 overflow-y-auto flex-1 bg-slate-50">
              {detailModalTab === "lots" && (
                <table className="w-full text-sm text-left bg-white border rounded-lg overflow-hidden shadow-sm">
                  <thead className="bg-slate-100 text-slate-500 text-xs uppercase"><tr><th className="p-3">입고일자</th><th className="p-3">로트 번호</th><th className="p-3 text-right">잔여 중량</th><th className="p-3 text-center">상태</th></tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {inventory
                      .filter((i) => i.type === detailModalType)
                      .sort((a, b) => {
                        const aActive = Number(a.weight) > 0 ? 1 : 0;
                        const bActive = Number(b.weight) > 0 ? 1 : 0;
                        if (aActive !== bActive) return bActive - aActive;
                        return String(b.date || "").localeCompare(String(a.date || ""));
                      })
                      .map((item) => {
                        const isDepleted = Number(item.weight) <= 0;
                        return (
                          <tr key={item.id} className={isDepleted ? "bg-slate-50 opacity-60" : "hover:bg-slate-50"}>
                            <td className="p-3">{item.date}</td>
                            <td className="p-3 font-mono font-bold text-indigo-600">{item.lot}</td>
                            <td className="p-3 text-right font-black">{Number(item.weight || 0).toLocaleString()} kg</td>
                            <td className="p-3 text-center">
                              <span className={`px-2 py-1 rounded text-[10px] font-bold ${isDepleted ? "bg-slate-200 text-slate-600" : "bg-green-100 text-green-700"}`}>
                                {isDepleted ? (item.status || "소진") : (item.status || "사용중")}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    {inventory.filter((i) => i.type === detailModalType).length === 0 && <tr><td colSpan="4" className="text-center p-6 text-slate-400">등록된 LOT가 없습니다.</td></tr>}
                  </tbody>
                </table>
              )}
              {detailModalTab === "history" && (
                <table className="w-full text-sm text-left bg-white border rounded-lg overflow-hidden shadow-sm">
                  <thead className="bg-slate-100 text-slate-500 text-xs uppercase"><tr><th className="p-3">일시</th><th className="p-3 text-center">구분</th><th className="p-3">로트 번호</th><th className="p-3 text-right">수량</th><th className="p-3">비고</th></tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {(inventoryHistory || []).filter((h) => h.materialType === detailModalType).map((h) => {
                      const historyLabel = h.type === "IN" ? "입고" : h.type === "ADJUST" ? "보정" : "출고";
                      const historyClass = h.type === "IN" ? "bg-blue-100 text-blue-700" : h.type === "ADJUST" ? "bg-violet-100 text-violet-700" : "bg-red-100 text-red-700";
                      return (
                        <tr key={h.id} className="hover:bg-slate-50">
                          <td className="p-3 text-xs text-slate-500">{h.date}</td>
                          <td className="p-3 text-center"><span className={`px-2 py-1 rounded text-[10px] font-bold ${historyClass}`}>{historyLabel}</span></td>
                          <td className="p-3 font-mono font-bold text-slate-700">{h.lot}</td>
                          <td className={`p-3 text-right font-black ${h.type === "ADJUST" ? "text-violet-700" : ""}`}>{Number(h.qty || 0).toLocaleString()} kg</td>
                          <td className="p-3 text-xs text-slate-600">{h.note}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ==========================================
// Step 2: Mixing (로트 지정 차감 및 실 생산수량 자동 반영)
// ==========================================
function Step2Mixing({ wipList, inventory, inventoryHistory, orderList, masterSettings, ctx }) {
  const pendingWip = (wipList || []).filter((w) => w.currentStep === "step2");
  const [activeMixId, setActiveMixId] = useState(null);
  const [isShortageMode, setIsShortageMode] = useState(false);
  const [selectedLots, setSelectedLots] = useState({});
  const [operator, setOperator] = useState("");
  const [specialNote, setSpecialNote] = useState("");

  // 부족 수량 입력용 상태
  const [completedBatches, setCompletedBatches] = useState("");
  const [residualMaterial, setResidualMaterial] = useState("");
  const [residualGrams, setResidualGrams] = useState("");

  useEffect(() => {
    if (!activeMixId && pendingWip.length > 0) {
      setActiveMixId(pendingWip[0].id);
      setIsShortageMode(false);
    } else if (activeMixId && !pendingWip.find((w) => w.id === activeMixId)) {
      setActiveMixId(pendingWip.length > 0 ? pendingWip[0].id : null);
      setIsShortageMode(false);
    }
  }, [pendingWip, activeMixId]);

  const activeJob = pendingWip.find((w) => w.id === activeMixId);
  const ratios = activeJob ? getProductRatios(masterSettings, activeJob.type) : {};
  const activeMaterials = Object.keys(ratios).filter((m) => ratios[m] > 0);

  useEffect(() => {
    if (activeMaterials.length > 0 && !activeMaterials.includes(residualMaterial)) {
      setResidualMaterial(activeMaterials[0]);
    }
  }, [activeJob, activeMaterials, residualMaterial]);

  // 기본 원본 수치
  const origTotalWeight = activeJob ? parseFloat(activeJob.weight) : 0;
  const fullBatches = Math.floor(origTotalWeight / 15);
  const remainder = Number((origTotalWeight % 15).toFixed(3));

  // 원료 부족(부분 배합) 시 실 배합량 및 생산 가능 수량 산출
  const batchesCount = parseInt(completedBatches) || 0;
  const resKg = (parseFloat(residualGrams) || 0) / 1000;
  const resMatRatio = ratios[residualMaterial] || 1;
  const residualCanisterWeight = resMatRatio > 0 ? resKg / resMatRatio : 0;
  const actualMixedTotalKg = (batchesCount * 15) + residualCanisterWeight;

  // 실제 생산 가능 수량 (EA) 및 부족 수량
  const actualQty = origTotalWeight > 0
    ? Math.min(activeJob?.qty || 0, activeJob?.isExperimental
      ? Math.max(0, Math.floor((actualMixedTotalKg * 1000 - (includesShrinkageSpecimen(activeJob) ? 200 : 0) + 1e-7) / (Number(activeJob.singleWeight) * (includesShrinkageSpecimen(activeJob) ? 1.01 : 1))))
      : Math.floor(((activeJob?.qty || 0) * actualMixedTotalKg) / origTotalWeight))
    : 0;
  const shortageQty = activeJob ? Math.max(0, activeJob.qty - actualQty) : 0;

  // 배합 완료 처리 (원재료 창고 실물 로트 차감 + 실 생산수량 반영)
  const handleCompleteMix = async () => {
    if (!activeJob) return ctx.showToast("진행할 배합 작업이 없습니다.", "error");
    if (!operator) return ctx.showToast("작업자 성명을 입력해주세요.", "error");

    for (const mat of activeMaterials) {
      if (!selectedLots[mat]) return ctx.showToast(`[${mat}] 원재료 로트를 선택해주세요.`, "error");
    }

    const finalMixedWeight = isShortageMode ? actualMixedTotalKg : origTotalWeight;
    const finalProducedQty = isShortageMode ? actualQty : activeJob.qty;

    if (!Number.isFinite(finalMixedWeight) || finalMixedWeight <= 0) {
      return ctx.showToast("배합 중량이 올바르지 않습니다.", "error");
    }
    if (!Number.isInteger(Number(finalProducedQty)) || Number(finalProducedQty) <= 0) return ctx.showToast("배합 수량은 1 이상의 정수여야 합니다.", "error");
    if (isShortageMode && finalMixedWeight > origTotalWeight) {
      return ctx.showToast("실제 배합량이 원래 지시 중량을 초과할 수 없습니다.", "error");
    }

    // 소모 분말 중량 계산
    const consumedBOM = {};
    for (const mat of activeMaterials) {
      consumedBOM[mat] = Number((finalMixedWeight * ratios[mat]).toFixed(3));
    }

    // 재고 잔량 검증
    for (const mat of activeMaterials) {
      const targetLotId = selectedLots[mat];
      const invItem = (inventory || []).find((i) => i.id === targetLotId);
      if (!invItem || Number(invItem.weight) < consumedBOM[mat]) {
        return ctx.showToast(
          `선택한 [${mat}] 로트의 잔량이 부족합니다! (필요: ${consumedBOM[mat]}kg, 잔여: ${invItem?.weight || 0}kg)`,
          "error"
        );
      }
    }

  try {
  const curTime = getKST();

  // Firestore Transaction:
  // 재고 차감 + 출고이력 + WIP 이동을 한 번에 처리
  let recordDetails = "";
let usedMaterials = {};

await runTransaction(db, async (transaction) => {
    // ==========================================
    // 1. 필요한 문서 REF 준비
    // ==========================================
    const inventoryRefs = {};

    for (const mat of activeMaterials) {
      inventoryRefs[mat] = getDocRef(
        "inventory",
        selectedLots[mat]
      );
    }

    const wipRef = getDocRef("wipList", activeJob.id);


    // ==========================================
    // 2. READ 단계
    //    반드시 실제 Firestore 최신값 기준
    // ==========================================

    const inventorySnaps = {};

    for (const mat of activeMaterials) {
      inventorySnaps[mat] =
        await transaction.get(inventoryRefs[mat]);
    }

    const wipSnap = await transaction.get(wipRef);


    // ==========================================
    // 3. WIP 중복 처리 방지
    // ==========================================

    if (!wipSnap.exists()) {
      throw new Error("배합 대상 로트가 존재하지 않습니다.");
    }

    if (wipSnap.data().currentStep !== "step2") {
      throw new Error(
        "이미 다른 작업자가 처리한 배합 로트입니다."
      );
    }
    const liveMixWip = wipSnap.data();
    if (["qty", "weight", "type", "height", "singleWeight", "mixLot", "isExperimental", "includeShrinkageSpecimen"]
        .some(key => String(liveMixWip[key] ?? "") !== String(activeJob[key] ?? ""))) {
      throw new Error("배합 대상의 수량 또는 제품 조건이 변경되었습니다. 원재료 투입량을 다시 확인해주세요.");
    }


    // ==========================================
    // 4. 실제 재고 최신값 검증
    // ==========================================

    const liveInventory = {};

    for (const mat of activeMaterials) {

      const snap = inventorySnaps[mat];

      if (!snap.exists()) {
        throw new Error(
          `[${mat}] 선택한 원재료 LOT가 존재하지 않습니다.`
        );
      }

      const invItem = snap.data();

      if (
        Number(invItem.weight) <
        Number(consumedBOM[mat])
      ) {
        throw new Error(
          `[${mat}] LOT ${invItem.lot} 재고 부족 ` +
          `(필요 ${consumedBOM[mat]}kg / ` +
          `현재 ${invItem.weight}kg)`
        );
      }

      liveInventory[mat] = invItem;
    }


    // ==========================================
    // 5. 사용 LOT 정보 생성
    // ==========================================

  usedMaterials = {};

activeMaterials.forEach((mat) => {
  const invItem = liveInventory[mat];

  usedMaterials[mat] = {
    lot: invItem.lot || "",
    kg: Number(consumedBOM[mat]) || 0
  };
});

const usedLotInfoStr = activeMaterials
  .map((mat) => {
    const info = usedMaterials[mat];

    return `${mat}:${info.lot}(${info.kg}kg)`;
  })
  .join(", ");


    // ==========================================
    // 6. 원재료 실제 차감
    // ==========================================

    for (const mat of activeMaterials) {

      const invItem = liveInventory[mat];

      const remainW = Number(
        (
          Number(invItem.weight) -
          Number(consumedBOM[mat])
        ).toFixed(3)
      );

      // LOT 추적성 보호: 잔량이 0이 되어도 inventory 문서를 삭제하지 않습니다.
      // 과거처럼 삭제되면 입출고 이력은 남는데 현재 LOT가 사라지는 문제가 생길 수 있습니다.
      const safeRemainW = Math.max(0, remainW);
      transaction.update(
        inventoryRefs[mat],
        {
          weight: safeRemainW,
          status: safeRemainW <= 0 ? "소진" : "사용중",
          lastUsedAt: curTime
        }
      );


      // ----------------------------------------
      // 출고 이력 생성
      // ----------------------------------------

      const histId =
        Date.now().toString() +
        Math.random().toString().slice(2, 7);

      const histRef =
        getDocRef(
          "inventoryHistory",
          histId
        );

      transaction.set(
        histRef,
        {
          id: histId,
          date: curTime.slice(0, 16),
          type: "OUT",
          materialType: mat,
          lot: invItem.lot,
          qty: consumedBOM[mat],
          note: `배합투입(${activeJob.mixLot})`,
          createdAt: serverTimestamp()
        }
      );
    }

    // ==========================================
    // 7. WIP → Step 3 (실 생산수량이 발주 잔량에 자동 반영)

    // ==========================================

    const shortageNote =
      isShortageMode
        ? ` [원료부족 부분배합: ${shortageQty}EA 추가 생산 필요 자동 반영]`
        : "";

    recordDetails =
      `[${curTime}] [배합완료] ` +
      `투입로트(${usedLotInfoStr})` +
      `${shortageNote} | 담당:${operator} ` +
      `${specialNote ? `[메모:${specialNote}]` : ""}`;

    const currentWip = wipSnap.data();

    transaction.update(
      wipRef,
      {
        qty: finalProducedQty,
        weight: finalMixedWeight.toFixed(3),
        currentStep: "step3",
        details:
          `${currentWip.details || ""}\n` +
          recordDetails
      }
    );
  });


  // ==========================================
  // Transaction 성공 이후 화면 초기화
  // ==========================================

  setOperator("");
  setSpecialNote("");
  setIsShortageMode(false);
  setCompletedBatches("");
  setResidualGrams("");
  setSelectedLots({});

  ctx.showToast(
    `배합 완료! ${finalProducedQty}EA 1차 성형으로 이관되었습니다.`,
    "success"
  );

  logProcessToGoogleSheet(
  "step2",
  {
    ...activeJob,
    qty: finalProducedQty
  },
  operator,
  {
    details: recordDetails,
    materials: usedMaterials
  }
);
    
} catch (err) {

  console.error(
    "배합 처리 오류:",
    err
  );

  ctx.showToast(
    `배합 처리 중 오류 발생: ${err.message || err}`,
    "error"
  );
}
  };

  return (
    <div className="space-y-8">
      {pendingWip.length > 1 && (
        <div className="bg-white border rounded-2xl p-4 shadow-sm">
          <div className="text-xs font-bold text-slate-500 mb-2">배합 대상 LOT 선택</div>
          <div className="flex flex-wrap gap-2">
            {pendingWip.map((w) => (
              <button
                key={w.id}
                onClick={() => { setActiveMixId(w.id); setSelectedLots({}); setIsShortageMode(false); setCompletedBatches(""); setResidualGrams(""); }}
                className={`px-3 py-2 rounded-lg text-xs font-black border ${activeMixId === w.id ? "bg-indigo-600 text-white border-indigo-600" : "bg-white text-slate-600 border-slate-200"}`}
              >
                {w.mixLot} · {getProductLabel(w.type)} {w.height}T
              </button>
            ))}
          </div>
        </div>
      )}

      {activeJob ? (
        <div className="bg-white rounded-2xl shadow-md border overflow-hidden">
          <div className="bg-indigo-600 px-6 py-4 flex justify-between items-center text-white">
            <h3 className="text-xl font-black flex items-center"><Beaker className="w-6 h-6 mr-2 opacity-80" /> 소재 배합 지시서 및 실물 차감</h3>
            <span className="bg-indigo-800 text-sm px-4 py-1.5 rounded-full font-mono font-bold shadow-inner">{activeJob.mixLot}</span>
          </div>

          <div className="flex border-b bg-slate-50">
            <button onClick={() => setIsShortageMode(false)} className={`flex-1 py-4 text-sm font-bold flex items-center justify-center ${!isShortageMode ? "bg-white text-indigo-700 border-b-2 border-indigo-600" : "text-slate-500"}`}>
              <Cylinder className="w-4 h-4 mr-2" /> 정상 전체 배합 (15kg 기준)
            </button>
            <button onClick={() => setIsShortageMode(true)} className={`flex-1 py-4 text-sm font-bold flex items-center justify-center ${isShortageMode ? "bg-orange-50 text-orange-700 border-b-2 border-orange-600" : "text-slate-500"}`}>
              <Split className="w-4 h-4 mr-2" /> 원료 부족 부분 배합 (추가 생산 자동 반영)
            </button>
          </div>

          <div className="p-8">
            {activeJob.isExperimental && <div className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm font-bold text-amber-900">{getExperimentalLabel(activeJob)} · {includesShrinkageSpecimen(activeJob) ? "일반 생산과 동일한 가산 적용" : "제품 분말만 배합"}</div>}
            <div className="flex justify-between mb-8 pb-6 border-b gap-6">
              <div>
                <div className="text-sm font-bold text-slate-500 mb-1">작업 대상 제품</div>
                <div className="text-3xl font-black flex items-center">
                  {getProductLabel(activeJob.type)} <span className="text-indigo-600 ml-2">{activeJob.height}T</span>
                  <span className="text-xl font-bold text-indigo-600 ml-3 bg-indigo-50 px-3 py-1 rounded-lg">지시: {activeJob.qty} EA</span>
                </div>
              </div>
              <div className="text-right">
                <div className="text-sm font-bold text-slate-500 mb-1">지시 총 배합 중량</div>
                <div className="text-4xl font-black">{origTotalWeight.toFixed(3)} <span className="text-xl font-medium text-slate-400">kg</span></div>
              </div>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-6 mb-8">
              <h4 className="font-black text-base text-slate-800 mb-4 flex items-center">
                <Package className="w-5 h-5 mr-2 text-indigo-600" /> 투입 원재료 LOT 번호 지정 (창고 재고에서 차감)
              </h4>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                {activeMaterials.map((mat) => {
                  const availableLots = (inventory || []).filter((i) => i.type === mat && Number(i.weight) > 0);
                  const selectedItem = availableLots.find((i) => i.id === selectedLots[mat]);
                  return (
                    <div key={mat} className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
                      <div className="flex justify-between items-center mb-2">
                        <span className="font-black text-indigo-700 text-sm">{mat}</span>
                        {selectedItem && <span className="text-xs font-bold text-emerald-600">잔량: {Number(selectedItem.weight).toFixed(2)}kg</span>}
                      </div>
                      <select value={selectedLots[mat] || ""} onChange={(e) => setSelectedLots({ ...selectedLots, [mat]: e.target.value })} className="w-full border p-2 rounded-lg text-xs font-bold text-slate-700 bg-slate-50 focus:border-indigo-500 outline-none">
                        <option value="">LOT 번호 선택...</option>
                        {availableLots.map((item) => (
                          <option key={item.id} value={item.id}>LOT: {item.lot} ({Number(item.weight).toFixed(2)}kg)</option>
                        ))}
                      </select>
                    </div>
                  );
                })}
              </div>
            </div>

            {!isShortageMode ? (
              <>
                <div className="bg-slate-50 rounded-2xl p-6 border mb-8 flex justify-center gap-12">
                  {fullBatches > 0 && <div className="text-center"><Cylinder className="w-12 h-12 text-indigo-500 mb-3 mx-auto" /><div className="font-bold text-slate-600">15kg 꽉 찬 통</div><div className="text-3xl font-black text-indigo-700 mt-1">{fullBatches} 통</div></div>}
                  {fullBatches > 0 && remainder > 0 && <div className="text-4xl font-black text-slate-300 mt-6">+</div>}
                  {remainder > 0 && <div className="text-center"><Cylinder className="w-12 h-12 text-orange-400 mb-3 mx-auto" /><div className="font-bold text-slate-600">나머지 미달 통</div><div className="text-3xl font-black text-orange-600 mt-1">{remainder > 0 ? 1 : 0} 통</div>{remainder > 0 && <div className="text-sm font-black text-orange-700 mt-2">{remainder.toFixed(3)} kg</div>}</div>}
                </div>

                <div data-testid="mix-container-plan" className={`grid grid-cols-1 ${fullBatches > 0 && remainder > 0 ? "lg:grid-cols-2" : ""} gap-8 mb-8`}>
                  {fullBatches > 0 && <div className="border-2 border-indigo-100 bg-indigo-50/40 rounded-2xl p-6 relative overflow-hidden shadow-sm">
                    <div className="absolute top-0 left-0 w-2 h-full bg-indigo-500"></div>
                    <h4 className="text-xl font-black text-indigo-900 mb-5 flex items-center"><span className="bg-indigo-600 text-white w-8 h-8 rounded-full inline-flex items-center justify-center text-base mr-3 shadow-md">{fullBatches}</span> 15kg 통 1개당 투입량</h4>
                    <div className="space-y-3">
                      {Object.entries(ratios).map(([mat, ratio]) => ratio > 0 ? (
                        <div key={mat} className="flex justify-between items-center bg-white p-4 rounded-xl shadow-sm border border-indigo-100"><span className="font-black text-slate-700 text-lg">{mat}</span><span className="font-black text-indigo-700 text-2xl">{(15 * ratio).toFixed(3)} <span className="text-sm text-slate-400">kg</span></span></div>
                      ) : null)}
                    </div>
                  </div>}

                  {remainder > 0 && (
                    <div className="border-2 border-orange-100 bg-orange-50/40 rounded-2xl p-6 relative overflow-hidden shadow-sm">
                      <div className="absolute top-0 left-0 w-2 h-full bg-orange-400"></div>
                      <h4 className="text-xl font-black text-orange-900 mb-5 flex items-center"><span className="bg-orange-500 text-white w-8 h-8 rounded-full inline-flex items-center justify-center text-base mr-3 shadow-md">1</span> 최종 미달 통 ({remainder.toFixed(3)}kg) 투입량</h4>
                      <div className="space-y-3">
                        {Object.entries(ratios).map(([mat, ratio]) => ratio > 0 ? (
                          <div key={mat} className="flex justify-between items-center bg-white p-4 rounded-xl shadow-sm border border-orange-100"><span className="font-black text-slate-700 text-lg">{mat}</span><span className="font-black text-orange-600 text-2xl">{(remainder * ratio).toFixed(3)} <span className="text-sm text-slate-400">kg</span></span></div>
                        ) : null)}
                      </div>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="bg-orange-50 border border-orange-200 rounded-2xl p-6 mb-8">
                <div className="mb-6"><h4 className="text-lg font-black text-orange-800 flex items-center mb-1"><AlertCircle className="w-5 h-5 mr-2 text-orange-500" /> 원료 부족 시 실배합량 입력 (자동 롤백)</h4><p className="text-xs text-orange-600 font-bold">실제로 배합 완료된 통 수와 마지막 잔여 분말의 양을 입력하면 실 생산수량이 재계산되고 부족량은 발주관리의 추가 생산 필요 수량에 자동 반영됩니다.</p></div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-6 bg-white p-6 rounded-xl border border-orange-200 mb-6">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-2">혼합 완료된 15kg 통 수</label>
                    <div className="relative"><input type="number" min="0" max={fullBatches} placeholder="예: 5" value={completedBatches} onChange={(e) => setCompletedBatches(e.target.value)} className="w-full border-2 border-slate-300 rounded-lg p-2.5 font-black text-indigo-700 outline-none focus:border-orange-500 text-center text-lg pr-8" /><span className="absolute right-3 top-3 text-xs font-bold text-slate-400">통</span></div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-2">잔여 분말 종류 선택</label>
                    <select value={residualMaterial} onChange={(e) => setResidualMaterial(e.target.value)} className="w-full border-2 border-slate-300 rounded-lg p-3 font-bold text-indigo-700 bg-slate-50 focus:border-orange-500 outline-none text-sm">
                      {activeMaterials.map((m) => <option key={m} value={m}>{m}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-2">해당 분말 잔여 중량 (g)</label>
                    <div className="relative"><input type="number" min="0" step="1" placeholder="예: 300" value={residualGrams} onChange={(e) => setResidualGrams(e.target.value)} className="w-full border-2 border-slate-300 rounded-lg p-2.5 font-black text-orange-600 outline-none focus:border-orange-500 text-center text-lg pr-8" /><span className="absolute right-3 top-3 text-xs font-bold text-slate-400">g</span></div>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                  <div className="bg-white border-2 border-orange-300 rounded-xl p-4 text-center"><div className="text-xs font-bold text-slate-500 mb-1">실제 배합 완료 중량</div><div className="text-2xl font-black text-indigo-700">{actualMixedTotalKg.toFixed(3)} kg</div></div>
                  <div className="bg-white border-2 border-emerald-300 rounded-xl p-4 text-center"><div className="text-xs font-bold text-slate-500 mb-1">실제 생산 진행 수량</div><div className="text-2xl font-black text-emerald-600">{actualQty} EA</div></div>
                  <div className="bg-white border-2 border-red-300 rounded-xl p-4 text-center"><div className="text-xs font-bold text-slate-500 mb-1">추가 생산 필요 수량</div><div className="text-2xl font-black text-red-600">{shortageQty} EA</div></div>
                </div>
              </div>
            )}

            <div className="mt-8 flex justify-end gap-4 border-t pt-6">
              <input type="text" placeholder="특이사항 메모" className="border rounded-lg p-3 text-sm w-64 focus:border-indigo-400 outline-none" value={specialNote} onChange={(e) => setSpecialNote(e.target.value)} />
              <input type="text" placeholder="작업자 성명" className="border rounded-lg p-3 text-sm w-40 text-center font-bold focus:border-indigo-400 outline-none" value={operator} onChange={(e) => setOperator(e.target.value)} />
              <button onClick={handleCompleteMix} className="bg-blue-600 hover:bg-blue-700 text-white px-8 py-3 rounded-xl font-black shadow flex items-center transition-transform hover:scale-105">
                <CheckCircle2 className="w-5 h-5 mr-2" /> 배합 완료 및 재고 차감
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="bg-white rounded-2xl shadow-sm border p-12 text-center text-slate-400">
          <Beaker className="w-16 h-16 mx-auto mb-4" />
          <h3 className="text-xl font-bold">진행할 배합 작업이 없습니다.</h3>
        </div>
      )}
    </div>
  );
}

// ==========================================
// Step 3: First Molding
// ==========================================
function Step3FirstMolding({ wipList, masterSettings, ctx }) { 
  const pendingWip = wipList.filter((w) => w.currentStep === "step3");
  const [formData, setFormData] = useState({});
  const handleDataChange = (id, f, v) => setFormData((p) => ({ ...p, [id]: { ...(p[id] || {}), [f]: v } }));
  const calcAvg = (v1, v2, v3, dec = 2) => v1 && v2 && v3 ? ((Number(v1) + Number(v2) + Number(v3)) / 3).toFixed(dec) : (0).toFixed(dec);

  const moveNext = async (id) => {
    const d = formData[id] || {};
    if (!d.operator) return ctx.showToast("작업자 성명을 입력해주세요.", "error");

    const wItem = wipList.find((w) => w.id === id);
    if (!wItem) return ctx.showToast("1차 성형 대상 로트가 없습니다.", "error");
    const press = d.pressure || getSeriesPressure(masterSettings, wItem?.type, "step3");
    const aQty = Number(d.actualQty !== undefined ? d.actualQty : wItem.qty);
    const defQty = Number(d.defects || 0);
    if (!Number.isInteger(aQty) || aQty < 1 || !Number.isInteger(defQty) || defQty < 0 || defQty > aQty) {
      return ctx.showToast("실 성형수량은 1 이상의 정수, 불량수량은 실 성형수량 이하의 0 이상의 정수로 입력해주세요.", "error");
    }

    const dAvg = calcAvg(d.d1, d.d2, d.d3, 2);
    const hAvg = calcAvg(d.h1, d.h2, d.h3, 2);
    const wAvg = calcAvg(d.w1, d.w2, d.w3, 1);

    const defectStr = defQty > 0 ? ` [불량 ${defQty}개: ${d.defectReason || "사유미상"}]` : "";
    const noteStr = d.specialNote ? ` [메모: ${d.specialNote}]` : "";
    const recordDetails = `[${getKST()}] [1차성형] 압력:${press} | 직경:${dAvg}mm | 높이:${hAvg}mm | 무게:${wAvg}g | 담당:${d.operator}${defectStr}${noteStr}`;

    try {
      await runTransaction(db, async (transaction) => {
        const docRef = getDocRef("wipList", id);
        const docSnap = await transaction.get(docRef);
        if (!docSnap.exists()) throw "이미 삭제된 로트입니다.";
        if (docSnap.data().currentStep !== "step3") throw "이미 다른 작업자가 처리한 로트입니다.";
        const live = docSnap.data();
        if (["qty", "type", "height", "singleWeight", "mixLot", "isExperimental", "includeShrinkageSpecimen"]
            .some(key => String(live[key] ?? "") !== String(wItem[key] ?? ""))) {
          throw "1차 성형 대상의 수량 또는 제품 조건이 변경되었습니다. 최신 상태에서 다시 입력해주세요.";
        }
        transaction.update(docRef, { qty: aQty - defQty, currentStep: "step4", details: `${live.details || ""}\n${recordDetails}` });
      });
      ctx.showToast("1차 성형 완료", "success");
      logProcessToGoogleSheet("step3", { ...wItem, qty: aQty - defQty }, d.operator, { defects: defQty, defectReason: d.defectReason || "-", conditions: `압력:${press}ton`, measurements: `직경:${dAvg}mm, 높이:${hAvg}mm, 무게:${wAvg}g`, details: d.specialNote || "-" });
    } catch (err) { ctx.showToast(typeof err === "string" ? err : "오류 발생", "error"); }
  };

  return (
    <div className="bg-white rounded-xl shadow-sm border border-slate-100 p-6">
      <h3 className="text-lg font-bold mb-2">1차 성형 (프레스 건식성형)</h3>
      <p className="text-sm text-slate-500 mb-6">성형 압력 및 특이사항 입력 필수. 발주에서 지정한 수축률 시편 포함 여부를 확인하고 성형하세요.</p>
      <div className="space-y-6">
        {pendingWip.length === 0 && <div className="text-center py-12 text-slate-400 border-2 border-dashed border-slate-100 rounded-xl">대기 중인 반제품이 없습니다.</div>}
        {pendingWip.map((wip) => {
          const d = formData[wip.id] || {};
          const dAvg = calcAvg(d.d1, d.d2, d.d3, 2);
          const hAvg = calcAvg(d.h1, d.h2, d.h3, 2);
          const wAvg = calcAvg(d.w1, d.w2, d.w3, 1);
          const actualQtyValue = d.actualQty !== undefined ? d.actualQty : wip.qty;
          const targetPressure = getSeriesPressure(masterSettings, wip.type, "step3");
          return (
            <div key={wip.id} className="border border-slate-200 rounded-xl p-5 bg-slate-50">
              <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center mb-5 border-b border-slate-200 pb-4 gap-4">
                <div className="flex items-center space-x-4">
                  <span className="font-mono font-bold text-indigo-700 bg-indigo-100 px-3 py-1.5 rounded-lg border border-indigo-200">{wip.mixLot}</span>
                  <span className="font-black text-slate-800 text-xl tracking-wide">{getProductLabel(wip.type)}<span className="text-indigo-600 ml-1">{wip.height}T</span></span>
                  <div className="flex items-center bg-white border border-slate-300 rounded-lg shadow-sm px-3 py-1.5">
                    <span className="text-xs font-bold text-slate-500 mr-2 whitespace-nowrap">실 성형수량</span>
                    <input type="number" min="1" value={actualQtyValue} onChange={(e) => handleDataChange(wip.id, "actualQty", e.target.value)} className="w-16 text-center font-black text-indigo-700 outline-none bg-transparent" />
                    <span className="text-xs font-bold text-slate-500 ml-1">EA</span>
                  </div>
                </div>
                <div className="flex items-center space-x-3 w-full xl:w-auto">
                  <label className="flex items-center space-x-2 text-sm font-bold text-slate-700 bg-white px-3 py-2 rounded-lg border border-slate-200 shadow-sm cursor-pointer whitespace-nowrap"><input type="checkbox" className="rounded text-blue-600 focus:ring-blue-500 w-4 h-4" checked={includesShrinkageSpecimen(wip)} readOnly /><span>{includesShrinkageSpecimen(wip) ? "수축률 시편 포함" : "실험용 · 시편 미포함"}</span></label>
                  <div className="relative flex-1 xl:flex-none">
                    <input type="text" placeholder="작업자 성명" value={d.operator || ""} onChange={(e) => handleDataChange(wip.id, "operator", e.target.value)} className={`border rounded-lg p-2 text-sm w-full xl:w-32 text-center font-bold shadow-sm focus:ring-2 outline-none ${d.error ? "border-red-400 bg-red-50 focus:ring-red-200" : "border-slate-300 focus:border-indigo-500 focus:ring-indigo-200"}`} />
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
               <div className="xl:col-span-2 bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex flex-col justify-center space-y-4">
                  <div>
                    <label className="text-xs font-bold text-slate-500 mb-2 flex items-center justify-between"><div className="flex items-center"><Cylinder className="w-3.5 h-3.5 mr-1" /> 성형 압력</div><span className="text-[10px] text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded border border-blue-100">목표: {targetPressure}ton</span></label>
                    <input type="text" placeholder="실제 압력 기입" value={d.pressure !== undefined ? d.pressure : targetPressure} onChange={(e) => handleDataChange(wip.id, "pressure", e.target.value)} className={`border border-slate-300 rounded-lg p-2.5 text-sm font-black w-full text-center ${d.pressure === undefined ? "text-slate-300" : "text-indigo-600"}`} />
                  </div>
                  <div><label className="text-xs font-bold text-slate-500 mb-2 block">특이사항 (메모)</label><input type="text" placeholder="특이사항 기입" value={d.specialNote || ""} onChange={(e) => handleDataChange(wip.id, "specialNote", e.target.value)} className="border border-slate-300 rounded-lg p-2 text-xs w-full" /></div>
                </div>
                <div className="xl:col-span-7 bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                    <div>
                      <label className="text-[11px] font-bold text-slate-500 mb-2 flex justify-between items-center"><span>직경 (3회)</span><span className="text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded font-bold border border-indigo-100">Avg: {dAvg} mm</span></label>
                      <div className="flex space-x-1.5">
                        <input type="text" inputMode="decimal" placeholder="#1" value={d.d1 || ""} onChange={(e) => handleDataChange(wip.id, "d1", e.target.value)} className="border border-slate-300 rounded py-1.5 px-1 text-xs w-full text-center bg-slate-50 font-bold" />
                        <input type="text" inputMode="decimal" placeholder="#2" value={d.d2 || ""} onChange={(e) => handleDataChange(wip.id, "d2", e.target.value)} className="border border-slate-300 rounded py-1.5 px-1 text-xs w-full text-center bg-slate-50 font-bold" />
                        <input type="text" inputMode="decimal" placeholder="#3" value={d.d3 || ""} onChange={(e) => handleDataChange(wip.id, "d3", e.target.value)} className="border border-slate-300 rounded py-1.5 px-1 text-xs w-full text-center bg-slate-50 font-bold" />
                      </div>
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-slate-500 mb-2 flex justify-between items-center"><span>높이 (3회)</span><span className="text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded font-bold border border-indigo-100">Avg: {hAvg} mm</span></label>
                      <div className="flex space-x-1.5">
                        <input type="text" inputMode="decimal" placeholder="#1" value={d.h1 || ""} onChange={(e) => handleDataChange(wip.id, "h1", e.target.value)} className="border border-slate-300 rounded py-1.5 px-1 text-xs w-full text-center bg-slate-50 font-bold" />
                        <input type="text" inputMode="decimal" placeholder="#2" value={d.h2 || ""} onChange={(e) => handleDataChange(wip.id, "h2", e.target.value)} className="border border-slate-300 rounded py-1.5 px-1 text-xs w-full text-center bg-slate-50 font-bold" />
                        <input type="text" inputMode="decimal" placeholder="#3" value={d.h3 || ""} onChange={(e) => handleDataChange(wip.id, "h3", e.target.value)} className="border border-slate-300 rounded py-1.5 px-1 text-xs w-full text-center bg-slate-50 font-bold" />
                      </div>
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-slate-500 mb-2 flex justify-between items-center"><span>무게 (3회)</span><span className="text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded font-bold border border-indigo-100">Avg: {wAvg} g</span></label>
                      <div className="flex space-x-1.5">
                        <input type="text" inputMode="decimal" placeholder="#1" value={d.w1 || ""} onChange={(e) => handleDataChange(wip.id, "w1", e.target.value)} className="border border-slate-300 rounded py-1.5 px-1 text-xs w-full text-center bg-slate-50 font-bold" />
                        <input type="text" inputMode="decimal" placeholder="#2" value={d.w2 || ""} onChange={(e) => handleDataChange(wip.id, "w2", e.target.value)} className="border border-slate-300 rounded py-1.5 px-1 text-xs w-full text-center bg-slate-50 font-bold" />
                        <input type="text" inputMode="decimal" placeholder="#3" value={d.w3 || ""} onChange={(e) => handleDataChange(wip.id, "w3", e.target.value)} className="border border-slate-300 rounded py-1.5 px-1 text-xs w-full text-center bg-slate-50 font-bold" />
                      </div>
                    </div>
                  </div>
                </div>
                <div className="xl:col-span-3 bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex flex-col justify-between space-y-3">
                  <div className="flex flex-col space-y-1.5">
                    <label className="text-[11px] font-bold text-red-500 mb-0.5 block">불량 (수량/사유)</label>
                    <div className="flex space-x-1.5">
                      <input type="text" inputMode="numeric" placeholder="0" value={d.defects || ""} onChange={(e) => handleDataChange(wip.id, "defects", e.target.value)} className="border border-red-300 rounded p-1.5 text-sm font-bold text-red-600 w-1/3 text-center bg-red-50 focus:ring-red-200 outline-none" />
                      <input type="text" placeholder="사유기입" value={d.defectReason || ""} onChange={(e) => handleDataChange(wip.id, "defectReason", e.target.value)} className="border border-slate-300 rounded p-1.5 text-xs w-2/3 focus:ring-indigo-200 outline-none" />
                    </div>
                  </div>
                  <button onClick={() => moveNext(wip.id)} className="w-full text-sm bg-blue-600 text-white py-2.5 rounded-lg font-bold hover:bg-blue-700 transition-colors shadow-sm flex items-center justify-center"><CheckCircle2 className="w-4 h-4 mr-1.5" /> 1차 성형 완료</button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ==========================================
// Step 4: Second Molding
// ==========================================
function Step4SecondMolding({ wipList, masterSettings, ctx }) {
  const pendingWip = wipList.filter((w) => w.currentStep === "step4");
  const [formData, setFormData] = useState({});
  const handleDataChange = (id, f, v) => setFormData((p) => ({ ...p, [id]: { ...(p[id] || {}), [f]: v } }));
  const calcAvg = (v1, v2, v3, dec = 2) => v1 && v2 && v3 ? ((Number(v1) + Number(v2) + Number(v3)) / 3).toFixed(dec) : (0).toFixed(dec);

  const moveNext = async (id) => {
    const d = formData[id] || {};
    if (!d.operator) return ctx.showToast("작업자 성명을 필수로 입력해주세요.", "error");

    const qtyA = Number(d.qtyA || 0); const defA = Number(d.defectA || 0);
    const qtyB = Number(d.qtyB || 0); const defB = Number(d.defectB || 0);
    const wipItem = wipList.find((w) => w.id === id);

    if (!wipItem || ![qtyA, defA, qtyB, defB].every(value => Number.isInteger(value) && value >= 0)) {
      return ctx.showToast("정상 및 불량 수량은 0 이상의 정수로 입력해주세요.", "error");
    }

    if (qtyA === 0 && qtyB === 0) return ctx.showToast("A호기 또는 B호기 중 정상 생산 수량을 배정해주세요!", "error");
    if (qtyA + defA + qtyB + defB !== Number(wipItem.qty)) return ctx.showToast("입력한 수량 합계(정상+불량)가 대기 수량과 불일치합니다.", "error");

    const dAvgA = calcAvg(d.d1A, d.d2A, d.d3A, 2); const hAvgA = calcAvg(d.h1A, d.h2A, d.h3A, 2); const pressA = d.pressureA || getSeriesPressure(masterSettings, wipItem?.type, "step4A");
    const dAvgB = calcAvg(d.d1B, d.d2B, d.d3B, 2); const hAvgB = calcAvg(d.h1B, d.h2B, d.h3B, 2); const pressB = d.pressureB || getSeriesPressure(masterSettings, wipItem?.type, "step4B");
    const noteStr = d.specialNote ? ` [메모:${d.specialNote}]` : "";
    const curTime = getKST(); 

    // Keep the full allocation on every surviving child, including a line with only defects.
    const allocationRecord = `[${curTime}] [2차성형 수량배분] 부모WIP:${id} | ` +
      `A호기 정상:${qtyA}개 / 불량:${defA}개 (${defA > 0 ? d.defectReasonA || "사유미상" : "-"}) | ` +
      `B호기 정상:${qtyB}개 / 불량:${defB}개 (${defB > 0 ? d.defectReasonB || "사유미상" : "-"}) | 담당:${d.operator}`;

    // Auto IDs are stable across transaction retries and unique across operators.
    const childRefA = qtyA > 0 ? doc(getColRef("wipList")) : null;
    const childRefB = qtyB > 0 ? doc(getColRef("wipList")) : null;

    try {
      await runTransaction(db, async (transaction) => {
        const docRef = getDocRef("wipList", id);
        const docSnap = await transaction.get(docRef);
        if (!docSnap.exists()) throw "이미 삭제된 로트입니다.";
        if (docSnap.data().currentStep !== "step4") throw "이미 다른 작업자가 처리한 로트입니다.";
        const currentData = docSnap.data();
        if (!Number.isInteger(Number(currentData.qty)) || Number(currentData.qty) !== Number(wipItem.qty) ||
            qtyA + defA + qtyB + defB !== Number(currentData.qty)) {
          throw "최신 수량이 변경되었습니다. 정상·불량 배정을 다시 확인해주세요.";
        }

        // 🌟 수정: Step5 (열처리 대기) 로 넘어갑니다.
        if (qtyA > 0) {
          const defStrA = defA > 0 ? ` [불량 ${defA}개: ${d.defectReasonA || "사유미상"}]` : "";
          const idA = childRefA.id;
          transaction.set(childRefA, {
            ...(qtyB > 0 ? splitPackagingIdentity({ ...currentData, id }) : currentData), id: idA,
            mixLot: qtyB > 0 || /^MIX-/i.test(currentData.mixLot) ? `${currentData.mixLot}-A` : currentData.mixLot,
            qty: qtyA, currentStep: "step5",
            details: `${currentData.details || ""}\n${allocationRecord}\n[${curTime}] [2차성형 A호기] 압력:${pressA} | 직경:${dAvgA}mm | 높이:${hAvgA}mm | 담당:${d.operator}${defStrA}${noteStr}`,
          });
        }
        if (qtyB > 0) {
          const defStrB = defB > 0 ? ` [불량 ${defB}개: ${d.defectReasonB || "사유미상"}]` : "";
          const idB = childRefB.id;
          transaction.set(childRefB, {
            ...(qtyA > 0 ? splitPackagingIdentity({ ...currentData, id }) : currentData), id: idB,
            mixLot: qtyA > 0 || /^MIX-/i.test(currentData.mixLot) ? `${currentData.mixLot}-B` : currentData.mixLot,
            qty: qtyB, currentStep: "step5",
            details: `${currentData.details || ""}\n${allocationRecord}\n[${curTime}] [2차성형 B호기] 압력:${pressB} | 직경:${dAvgB}mm | 높이:${hAvgB}mm | 담당:${d.operator}${defStrB}${noteStr}`,
          });
        }
        transaction.delete(docRef);
      });
      ctx.showToast("2차 성형 완료 및 열처리 이관", "success");
      if (qtyA > 0 || defA > 0) logProcessToGoogleSheet("step4", { ...wipItem, qty: qtyA }, d.operator, { defects: defA, defectReason: d.defectReasonA || "-", equipment: "A호기", conditions: `압력:${pressA}MPa`, measurements: `직경:${dAvgA}mm, 높이:${hAvgA}mm`, details: d.specialNote || "-" });
      if (qtyB > 0 || defB > 0) logProcessToGoogleSheet("step4", { ...wipItem, qty: qtyB }, d.operator, { defects: defB, defectReason: d.defectReasonB || "-", equipment: "B호기", conditions: `압력:${pressB}MPa`, measurements: `직경:${dAvgB}mm, 높이:${hAvgB}mm`, details: d.specialNote || "-" });
    } catch (err) { ctx.showToast(typeof err === "string" ? err : "오류 발생", "error"); }
  };

  return (
    <div className="bg-white rounded-xl shadow-sm border border-slate-100 p-6">
      <h3 className="text-lg font-bold mb-2">2차 성형 (A/B 호기)</h3>
      <p className="text-sm text-slate-500 mb-6">A/B 호기별로 수량(정상/불량)을 배정하고 압력 및 측정값을 기록하세요. 수량 분배가 완료되어야 다음 공정으로 넘어갑니다.</p>
      <div className="space-y-6">
        {pendingWip.length === 0 && <div className="text-center py-12 text-slate-400 border-2 border-dashed rounded-xl">대기 중인 반제품이 없습니다.</div>}
        {pendingWip.map((wip) => {
          const d = formData[wip.id] || {};
          const qtyA = parseInt(d.qtyA) || 0; const defA = parseInt(d.defectA) || 0;
          const qtyB = parseInt(d.qtyB) || 0; const defB = parseInt(d.defectB) || 0;
          const dAvgA = calcAvg(d.d1A, d.d2A, d.d3A, 2); const hAvgA = calcAvg(d.h1A, d.h2A, d.h3A, 2);
          const dAvgB = calcAvg(d.d1B, d.d2B, d.d3B, 2); const hAvgB = calcAvg(d.h1B, d.h2B, d.h3B, 2);
          const targetPressureA = getSeriesPressure(masterSettings, wip.type, "step4A");
          const targetPressureB = getSeriesPressure(masterSettings, wip.type, "step4B");

          return (
            <div key={wip.id} className="border border-slate-200 rounded-xl p-5 bg-slate-50 relative">
              <div className="flex justify-between items-center mb-4 border-b pb-4">
                <div className="flex items-center space-x-3">
                  <span className="font-mono font-bold text-indigo-700 bg-indigo-100 px-3 py-1 rounded-lg">{wip.mixLot}</span>
                  <span className="font-black text-xl">{getProductLabel(wip.type)} {wip.height}T</span>
                  <span className="font-bold text-slate-600 bg-white border px-3 py-1 rounded-lg shadow-sm">대상: {wip.qty} EA</span>
                </div>
                <div className="flex items-center space-x-2">
                  <input type="text" placeholder="공통 메모/특이사항" value={d.specialNote || ""} onChange={(e) => handleDataChange(wip.id, "specialNote", e.target.value)} className="border rounded-lg p-2 text-xs w-40" />
                  <input type="text" placeholder="작업자 성명" value={d.operator || ""} onChange={(e) => handleDataChange(wip.id, "operator", e.target.value)} className={`border rounded-lg p-2 text-sm w-32 text-center font-bold ${d.error && !d.operator ? "border-red-400 bg-red-50" : ""}`} />
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* A호기 */}
                <div className={`border-2 rounded-xl p-4 transition-all ${qtyA > 0 || defA > 0 ? "border-indigo-300 bg-white shadow-sm" : "border-slate-200 bg-slate-100/50"}`}>
                  <div className="flex justify-between items-center mb-4">
                    <h4 className="font-black text-indigo-800 bg-indigo-100 px-3 py-1 rounded-md">A호기 라인</h4>
                    <div className="flex space-x-2">
                      <div className="flex items-center border border-indigo-200 rounded p-1 bg-white"><span className="text-xs font-bold text-indigo-600 w-10 text-center">정상</span><input type="text" inputMode="numeric" placeholder="0" value={d.qtyA || ""} onChange={(e) => handleDataChange(wip.id, "qtyA", e.target.value)} className="w-12 text-center text-sm font-black outline-none" /></div>
                      <div className="flex items-center border border-red-200 rounded p-1 bg-white"><span className="text-xs font-bold text-red-600 w-10 text-center">불량</span><input type="text" inputMode="numeric" placeholder="0" value={d.defectA || ""} onChange={(e) => handleDataChange(wip.id, "defectA", e.target.value)} className="w-12 text-center text-sm font-black text-red-600 outline-none" /></div>
                    </div>
                  </div>
                  <div className={`space-y-3 ${qtyA > 0 ? "opacity-100" : "opacity-40 grayscale pointer-events-none"}`}>
                    <div className="flex items-center space-x-2"><span className="text-xs font-bold text-slate-500 w-12 flex flex-col"><span>압력</span><span className="text-[9px] text-blue-500 mt-0.5">목표:{targetPressureA}</span></span><input type="text" placeholder="실제 압력" value={d.pressureA !== undefined ? d.pressureA : targetPressureA} onChange={(e) => handleDataChange(wip.id, "pressureA", e.target.value)} className={`border rounded p-1.5 text-xs w-full ${d.pressureA === undefined ? "text-slate-300" : "text-slate-800"}`} /></div>
                    <div className="flex items-center space-x-2"><span className="text-xs font-bold text-slate-500 w-12">직경(3)</span><input type="text" inputMode="decimal" placeholder="#1" value={d.d1A || ""} onChange={(e) => handleDataChange(wip.id, "d1A", e.target.value)} className="border rounded p-1.5 text-xs w-1/3 text-center" /><input type="text" inputMode="decimal" placeholder="#2" value={d.d2A || ""} onChange={(e) => handleDataChange(wip.id, "d2A", e.target.value)} className="border rounded p-1.5 text-xs w-1/3 text-center" /><input type="text" inputMode="decimal" placeholder="#3" value={d.d3A || ""} onChange={(e) => handleDataChange(wip.id, "d3A", e.target.value)} className="border rounded p-1.5 text-xs w-1/3 text-center" /><span className="text-xs font-bold text-indigo-600 w-12 text-right">{dAvgA}</span></div>
                    <div className="flex items-center space-x-2"><span className="text-xs font-bold text-slate-500 w-12">높이(3)</span><input type="text" inputMode="decimal" placeholder="#1" value={d.h1A || ""} onChange={(e) => handleDataChange(wip.id, "h1A", e.target.value)} className="border rounded p-1.5 text-xs w-1/3 text-center" /><input type="text" inputMode="decimal" placeholder="#2" value={d.h2A || ""} onChange={(e) => handleDataChange(wip.id, "h2A", e.target.value)} className="border rounded p-1.5 text-xs w-1/3 text-center" /><input type="text" inputMode="decimal" placeholder="#3" value={d.h3A || ""} onChange={(e) => handleDataChange(wip.id, "h3A", e.target.value)} className="border rounded p-1.5 text-xs w-1/3 text-center" /><span className="text-xs font-bold text-indigo-600 w-12 text-right">{hAvgA}</span></div>
                    {defA > 0 && <input type="text" placeholder="A호기 불량 사유 기입" value={d.defectReasonA || ""} onChange={(e) => handleDataChange(wip.id, "defectReasonA", e.target.value)} className="border border-red-300 bg-red-50 rounded p-1.5 text-xs w-full outline-none focus:ring-red-200" />}
                  </div>
                </div>

                {/* B호기 */}
                <div className={`border-2 rounded-xl p-4 transition-all ${qtyB > 0 || defB > 0 ? "border-blue-300 bg-white shadow-sm" : "border-slate-200 bg-slate-100/50"}`}>
                  <div className="flex justify-between items-center mb-4">
                    <h4 className="font-black text-blue-800 bg-blue-100 px-3 py-1 rounded-md">B호기 라인</h4>
                    <div className="flex space-x-2">
                      <div className="flex items-center border border-blue-200 rounded p-1 bg-white"><span className="text-xs font-bold text-blue-600 w-10 text-center">정상</span><input type="text" inputMode="numeric" placeholder="0" value={d.qtyB || ""} onChange={(e) => handleDataChange(wip.id, "qtyB", e.target.value)} className="w-12 text-center text-sm font-black outline-none" /></div>
                      <div className="flex items-center border border-red-200 rounded p-1 bg-white"><span className="text-xs font-bold text-red-600 w-10 text-center">불량</span><input type="text" inputMode="numeric" placeholder="0" value={d.defectB || ""} onChange={(e) => handleDataChange(wip.id, "defectB", e.target.value)} className="w-12 text-center text-sm font-black text-red-600 outline-none" /></div>
                    </div>
                  </div>
                  <div className={`space-y-3 ${qtyB > 0 ? "opacity-100" : "opacity-40 grayscale pointer-events-none"}`}>
                  <div className="flex items-center space-x-2"><span className="text-xs font-bold text-slate-500 w-12 flex flex-col"><span>압력</span><span className="text-[9px] text-blue-500 mt-0.5">목표:{targetPressureB}</span></span><input type="text" placeholder="실제 압력" value={d.pressureB !== undefined ? d.pressureB : targetPressureB} onChange={(e) => handleDataChange(wip.id, "pressureB", e.target.value)} className={`border rounded p-1.5 text-xs w-full ${d.pressureB === undefined ? "text-slate-300" : "text-slate-800"}`} /></div>
                    <div className="flex items-center space-x-2"><span className="text-xs font-bold text-slate-500 w-12">직경(3)</span><input type="text" inputMode="decimal" placeholder="#1" value={d.d1B || ""} onChange={(e) => handleDataChange(wip.id, "d1B", e.target.value)} className="border rounded p-1.5 text-xs w-1/3 text-center" /><input type="text" inputMode="decimal" placeholder="#2" value={d.d2B || ""} onChange={(e) => handleDataChange(wip.id, "d2B", e.target.value)} className="border rounded p-1.5 text-xs w-1/3 text-center" /><input type="text" inputMode="decimal" placeholder="#3" value={d.d3B || ""} onChange={(e) => handleDataChange(wip.id, "d3B", e.target.value)} className="border rounded p-1.5 text-xs w-1/3 text-center" /><span className="text-xs font-bold text-blue-600 w-12 text-right">{dAvgB}</span></div>
                    <div className="flex items-center space-x-2"><span className="text-xs font-bold text-slate-500 w-12">높이(3)</span><input type="text" inputMode="decimal" placeholder="#1" value={d.h1B || ""} onChange={(e) => handleDataChange(wip.id, "h1B", e.target.value)} className="border rounded p-1.5 text-xs w-1/3 text-center" /><input type="text" inputMode="decimal" placeholder="#2" value={d.h2B || ""} onChange={(e) => handleDataChange(wip.id, "h2B", e.target.value)} className="border rounded p-1.5 text-xs w-1/3 text-center" /><input type="text" inputMode="decimal" placeholder="#3" value={d.h3B || ""} onChange={(e) => handleDataChange(wip.id, "h3B", e.target.value)} className="border rounded p-1.5 text-xs w-1/3 text-center" /><span className="text-xs font-bold text-blue-600 w-12 text-right">{hAvgB}</span></div>
                    {defB > 0 && <input type="text" placeholder="B호기 불량 사유 기입" value={d.defectReasonB || ""} onChange={(e) => handleDataChange(wip.id, "defectReasonB", e.target.value)} className="border border-red-300 bg-red-50 rounded p-1.5 text-xs w-full outline-none focus:ring-red-200" />}
                  </div>
                </div>
              </div>
              <div className="mt-6 flex flex-col items-center border-t pt-4">
                {(() => {
                  const remaining = wip.qty - qtyA - defA - qtyB - defB;
                  if (remaining !== 0) return <div className={`text-xs font-bold mb-2 ${remaining < 0 ? "text-red-500" : "text-orange-500"}`}>수량 합계 불일치 ({remaining > 0 ? `${remaining}개 미배정` : `${Math.abs(remaining)}개 초과`})</div>;
                  return null;
                })()}
                <button onClick={() => moveNext(wip.id)} className="w-full md:w-1/2 bg-blue-600 text-white py-3 rounded-xl font-bold hover:bg-blue-700 shadow-md flex items-center justify-center transition-transform hover:scale-105"><CheckCircle2 className="w-5 h-5 mr-2" /> 2차 성형 데이터 저장 및 열처리 이관</button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ==========================================
// Step 5: Heat Treatment (순수 열처리 로딩/언로딩만 담당)
// ==========================================
function Step5HeatTreatment({ wipList, furnaces, masterSettings, ctx }) { 
  const [selectedWipId, setSelectedWipId] = useState(null);
  const [alertModal, setAlertModal] = useState({ isOpen: false, message: "", type: "info" });
  const [promptData, setPromptData] = useState({ isOpen: false, message: "", max: 0, val: "", fid: null, slotId: null });

  const getRemainingQty = (wipId) => {
    const w = wipList.find(i => i.id === wipId);
    if (!w) return 0;
    let used = 0;
    HEAT_FURNACE_IDS.forEach(fid => {
      const f = furnaces[fid] || {};
      Object.values(f.slotData || {}).forEach(s => { if (s.wipId === wipId) used += Number(s.qty); });
    });
    return w.qty - used;
  };

  const updateSlotData = async (fid, newSlotData) => {
    if (String(fid) === "lab") {
      validateLabSlots(newSlotData);
      await runTransaction(getFirestore(), async tx => {
        const ref = getDocRef("equipment", "furnaces");
        const snap = await tx.get(ref);
        const live = snap.exists() ? snap.data() : {};
        if (live.lab?.isHeating || getFurnaceComparisonKey(fid, live.lab) !== getFurnaceComparisonKey(fid, furnaces.lab)) {
          throw new Error("실험로 배정이 변경되었습니다. 최신 상태를 확인하세요.");
        }
        for (const slot of Object.values(newSlotData)) {
          const w = await tx.get(getDocRef("wipList", slot.wipId));
          const allocatedElsewhere = Object.entries(live).filter(([id]) => id !== "lab")
            .flatMap(([, f]) => Object.values(f.slotData || {})).filter(s => s.wipId === slot.wipId)
            .reduce((sum, s) => sum + Number(s.qty), 0);
          if (!w.exists() || w.data().currentStep !== "step5" || Number(w.data().qty) !== Number(slot.qty) || allocatedElsewhere > 0) {
            throw new Error("실험로에는 10개 이하의 로트 전체를 배정하세요. 로트 수량 또는 다른 전기로 배정을 확인하세요.");
          }
        }
        tx.set(ref, { ...live, lab: { ...DEFAULT_FURNACES.lab, ...live.lab, slotData: newSlotData } });
      });
      return;
    }
    const newFurnaces = cloneDeep(furnaces);
    newFurnaces[fid].slotData = newSlotData;
    await setDoc(getDocRef("equipment", "furnaces"), newFurnaces);
  };

  const handleSlotClick = (fid, slotId) => {
    const f = furnaces[fid] || {};
    if (f.isHeating) return;
    
    if (!selectedWipId) {
      setAlertModal({ isOpen: true, message: "왼쪽 대기열에서 제품을 먼저 클릭해서 선택하세요!", type: "warning" });
      return;
    }
    const remain = getRemainingQty(selectedWipId);
    if (remain <= 0) {
      setAlertModal({ isOpen: true, message: "이 제품은 이미 다 배정되었습니다.", type: "info" });
      return;
    }
    
    if (String(fid) === "lab" && Number(wipList.find(w => w.id === selectedWipId)?.qty) > LAB_FURNACE_CAPACITY) {
      setAlertModal({ isOpen: true, message: "실험로는 최대 10개입니다. 10개 이하로 분할된 로트를 선택하세요.", type: "warning" });
      return;
    }
    const available = LAB_FURNACE_CAPACITY - getLabLoadQty(f.slotData);
    if (String(fid) === "lab") {
      if (remain > available) {
        setAlertModal({ isOpen: true, message: `실험로 잔여 용량은 ${available}개입니다. 선택한 로트 ${remain}개를 추가할 수 없습니다.`, type: "warning" });
        return;
      }
      slotId = Object.keys(f.slotData || {}).length ? `LAB_${selectedWipId}` : "SINGLE";
    }
    const maxQty = String(fid) === "lab" ? Math.min(available, remain) : remain;
    const defaultQty = String(fid) === "lab" ? maxQty : Math.min(28, remain);
    const wip = wipList.find(w => w.id === selectedWipId);
    const separateHeatLot = isSeparateHeatPosition(fid, slotId);
    const heatMixLot = separateHeatLot ? getHeatPositionMixLot(fid, slotId, wip?.mixLot) : "";
    if (separateHeatLot && !heatMixLot) {
      setAlertModal({ isOpen: true, message: "위치별 LOT를 만들려면 원본 MIX LOT 번호가 필요합니다.", type: "warning" });
      return;
    }
    setPromptData({ isOpen: true, message: `[${getFurnaceLabel(fid)} · ${getFurnaceSlotLabel(slotId)}] 배정할 수량을 입력하세요. (최대 ${maxQty}개 가능)`, max: maxQty, val: defaultQty.toString(), fid, slotId, wipId: selectedWipId, heatMixLot });
  };

  const confirmPrompt = async () => {
    const qty = Number(promptData.val);
    if (!Number.isInteger(qty) || qty <= 0 || qty > promptData.max) {
      setAlertModal({ isOpen: true, message: `수량은 1에서 ${promptData.max} 사이로 입력해주세요.`, type: "warning" });
      return;
    }
    const { fid, slotId, wipId, heatMixLot } = promptData;
    const w = wipList.find(i => i.id === wipId);
    const f = furnaces[fid] || {};
    if (!w || w.currentStep !== "step5" || f.isHeating || f.slotData?.[slotId] || qty > getRemainingQty(wipId)) {
      setAlertModal({ isOpen: true, message: "배정할 LOT 또는 전기로 상태가 변경되었습니다. 다시 선택하세요.", type: "warning" });
      return;
    }
    const slot = { wipId, mixLot: w.mixLot, type: w.type, height: w.height, qty };
    try {
      if (heatMixLot) {
        await runTransaction(getFirestore(), async tx => {
          const ref = getDocRef("equipment", "furnaces");
          const liveEquipment = await tx.get(ref);
          const liveWip = await tx.get(getDocRef("wipList", wipId));
          const live = liveEquipment.exists() ? liveEquipment.data() : {};
          const current = live[fid] || DEFAULT_FURNACES[fid];
          const source = liveWip.exists() ? liveWip.data() : null;
          const allocated = HEAT_FURNACE_IDS.flatMap(id => Object.values(live[id]?.slotData || {}))
            .filter(item => item.wipId === wipId).reduce((sum, item) => sum + Number(item.qty), 0);
          if (current.isHeating || current.slotData?.[slotId] || source?.currentStep !== "step5" ||
              !Number.isInteger(Number(source.qty)) || !(allocated + qty <= Number(source.qty)) ||
              source.mixLot !== w.mixLot || source.type !== w.type || source.height !== w.height) {
            throw new Error("배정할 LOT 또는 전기로 상태가 변경되었습니다. 다시 선택하세요.");
          }
          tx.set(ref, { ...live, [fid]: { ...current, slotData: { ...current.slotData, [slotId]: { ...slot, separateHeatLot: true } } } });
        });
      } else {
        await updateSlotData(fid, { ...f.slotData, [slotId]: slot });
      }
    }
    catch (e) { setAlertModal({ isOpen: true, message: e.message, type: "error" }); return; }
    setPromptData({ isOpen: false, message: "", max: 0, val: "", fid: null, slotId: null });
  };

  const handleRemoveSlot = async (fid, slotId, e) => {
    e.stopPropagation();
    const f = furnaces[fid] || {};
    const newData = { ...f.slotData };
    delete newData[slotId];
    try { await updateSlotData(fid, newData); }
    catch (e) { setAlertModal({ isOpen: true, message: e.message, type: "error" }); }
  };

  const handleFurnaceInfo = async (fid, field, val) => {
    if (String(fid) === "lab") {
      try {
        await runTransaction(getFirestore(), async tx => {
          const ref = getDocRef("equipment", "furnaces");
          const snap = await tx.get(ref);
          const live = snap.exists() ? snap.data() : {};
          if (getFurnaceComparisonKey(fid, live.lab) !== getFurnaceComparisonKey(fid, furnaces.lab)) throw new Error("실험로 상태가 변경되었습니다. 최신 작업을 확인하세요.");
          tx.set(ref, { ...live, lab: { ...DEFAULT_FURNACES.lab, ...live.lab, [field]: val } });
        });
      } catch (e) { setAlertModal({ isOpen: true, message: e.message, type: "error" }); }
      return;
    }
    const newFurnaces = cloneDeep(furnaces);
    if (!newFurnaces[fid]) return;
    newFurnaces[fid][field] = val;
    await setDoc(getDocRef("equipment", "furnaces"), newFurnaces);
  };

  const toggleHeating = async (fid) => {
    const f = furnaces[fid] || {};
    const db = getFirestore();
    if (String(fid) === "lab") {
      try { validateLabSlots(f.slotData); }
      catch (e) { setAlertModal({ isOpen: true, message: e.message, type: "error" }); return; }
    }
    if (!f.isHeating) {
      if (Object.keys(f.slotData || {}).length === 0) {
         setAlertModal({ isOpen: true, message: "전기로가 비어있습니다. 제품을 배정해주세요.", type: "warning" });
         return;
      }
      if (!f.operator || f.operator.trim() === "") {
        setAlertModal({ isOpen: true, message: "담당 작업자 이름을 입력해주세요.", type: "warning" });
        return;
      }
     if (String(fid) === "lab") {
       try {
         await runTransaction(db, async tx => {
           const ref = getDocRef("equipment", "furnaces");
           const snap = await tx.get(ref);
           const live = snap.exists() ? snap.data() : {};
           if (live.lab?.isHeating || getFurnaceComparisonKey(fid, live.lab) !== getFurnaceComparisonKey(fid, f)) throw new Error("실험로 배정이 변경되었습니다. 최신 상태를 확인하세요.");
           validateLabSlots(live.lab.slotData);
           for (const slot of Object.values(live.lab.slotData || {})) {
             const w = await tx.get(getDocRef("wipList", slot.wipId));
             if (!w.exists() || w.data().currentStep !== "step5" || Number(w.data().qty) !== Number(slot.qty)) throw new Error("로트 수량 또는 공정이 변경되었습니다. 배정을 확인하세요.");
           }
           tx.set(ref, { ...live, lab: { ...live.lab, isHeating: true, startedAt: getKST() } });
         });
         ctx.showToast("열처리 가동이 시작되었습니다.", "success");
       } catch (e) { setAlertModal({ isOpen: true, message: e.message, type: "error" }); }
       return;
     }
     const newFurnaces = cloneDeep(furnaces);

newFurnaces[fid].isHeating = true;

// 열처리 시작시간 기록
newFurnaces[fid].startedAt = getKST();

await setDoc(
  getDocRef("equipment", "furnaces"),
  newFurnaces
);
      ctx.showToast("열처리 가동이 시작되었습니다.", "success");
    } else {
      // 🌟 가동 종료 (트랜잭션 규칙 엄격하게 적용: READ 먼저, WRITE 나중에)
      const slotData = f.slotData || {};
      const grouped = {};

      Object.entries(slotData).forEach(([slotId, s]) => {
         if (!grouped[s.wipId]) {
            grouped[s.wipId] = { qty: 0, furnaceSlots: [] }; 
         }
         grouped[s.wipId].qty += Number(s.qty);
         grouped[s.wipId].furnaceSlots.push({ fid, slotId, qty: Number(s.qty) }); 
      });

      try {
        const heatProcessLogs = await runTransaction(db, async (transaction) => {
           // ==========================================
           // 1. [READ 단계] 업데이트할 모든 문서를 먼저 읽어옵니다.
           // ==========================================
           const wipSnaps = {};
           for (const wId of Object.keys(grouped)) {
             wipSnaps[wId] = await transaction.get(getDocRef("wipList", wId));
           }
           const shrinkRef = getDocRef("equipment", "shrinkDesks");
           const shrinkSnap = await transaction.get(shrinkRef);
           const furnaceRef = getDocRef("equipment", "furnaces");
           const furnaceSnap = await transaction.get(furnaceRef);

           // ==========================================
           // 2. [WRITE 단계] 읽어온 문서를 바탕으로 업데이트를 수행합니다.
           // ==========================================
          // ==========================================
// A. 열처리 완료 → 수축률 측정 대기
// 전기로 / 위치 / 수량 / 온도 / 작업자 이력 저장
// ==========================================
const liveFurnace = furnaceSnap.exists() ? furnaceSnap.data()[fid] : null;
if (!liveFurnace?.isHeating || getFurnaceComparisonKey(fid, liveFurnace) !== getFurnaceComparisonKey(fid, f)) {
  throw new Error("전기로 데이터가 변경되었거나 이미 이관되었습니다. 새로고침 후 확인하세요.");
}
if (String(fid) === "lab") validateLabSlots(liveFurnace.slotData);
for (const wId of Object.keys(grouped)) {
  if (!wipSnaps[wId]?.exists() || wipSnaps[wId].data().currentStep !== "step5") {
    throw new Error("열처리 WIP 상태가 다릅니다. 중복 이관 또는 분할 배정을 확인하세요.");
  }
}
for (const wId of Object.keys(grouped)) {
  if (Number(wipSnaps[wId].data().qty) !== grouped[wId].qty) {
    throw new Error("로트가 여러 전기로에 나뉘거나 일부만 배정되어 있습니다. 수량 유실 방지를 위해 로트 전체를 한 회차에 배정하거나 WIP를 먼저 분할하세요.");
  }
}
const completedAt = getKST();
const assignmentsBySlot = new Map();
const processLogs = [];

for (const [wId, load] of Object.entries(grouped)) {
  const snap = wipSnaps[wId];
  const source = snap.data();
  const independentSlots = load.furnaceSlots.filter(({ slotId }) =>
    slotData[slotId].separateHeatLot === true && isSeparateHeatPosition(fid, slotId));
  const sharedSlots = load.furnaceSlots.filter(slot => !independentSlots.includes(slot));
  const lots = independentSlots.map(slot => ({ slots: [slot], separate: true }));
  // Keep the original record and LOT number for the ordinary positions when present.
  if (sharedSlots.length) lots.unshift({ slots: sharedSlots, separate: false });

  if (independentSlots.length && (load.furnaceSlots.some(slot => !Number.isInteger(slot.qty) || slot.qty <= 0) ||
      independentSlots.some(slot => slotData[slot.slotId].mixLot !== source.mixLot) ||
      Object.entries(furnaceSnap.data()).some(([otherFid, other]) => String(fid) !== otherFid &&
        Object.values(other?.slotData || {}).some(slot => slot.wipId === wId)))) {
    throw new Error("위치별 LOT를 만들 수 없습니다. 원본 MIX LOT 번호, 다른 전기로 배정 및 슬롯 수량을 확인하세요.");
  }

  for (const [index, { slots, separate }] of lots.entries()) {
    const slotId = slots[0].slotId;
    const mixLot = separate ? getHeatPositionMixLot(fid, slotId, source.mixLot) : source.mixLot;
    if (separate && !mixLot) throw new Error("위치별 LOT의 원본 MIX LOT 번호를 확인하세요.");

    const ref = index === 0 ? snap.ref : doc(getColRef("wipList"));
    const id = index === 0 ? wId : ref.id;
    const enrichedSlots = slots.map(slot => ({
      furnaceId: fid, slotId: slot.slotId, slotLabel: getFurnaceSlotLabel(slot.slotId), qty: slot.qty,
    }));
    const qty = slots.reduce((sum, slot) => sum + slot.qty, 0);
    const slotSummary = enrichedSlots
      .map(slot => `${getFurnaceLabel(slot.furnaceId)} ${slot.slotLabel}(${slot.qty}EA)`).join(", ");
    const lineageText = separate ? ` | 원본 MIX LOT:${source.mixLot}` : "";
    const heatRecord = `[${completedAt}] [열처리완료] ${slotSummary} | 온도:${f.temp || "1050"}°C | 담당:${f.operator || "미입력"}` +
      (f.memo ? ` | 메모:${f.memo}` : "") + lineageText;
    const update = {
      currentStep: "step5_shrink",
      furnaceSlots: enrichedSlots,
      heatTreatmentHistory: [
        ...(Array.isArray(source.heatTreatmentHistory) ? source.heatTreatmentHistory : []),
        { furnaceId: fid, startedAt: f.startedAt || "", completedAt, temperature: f.temp || "1050",
          operator: f.operator || "", memo: f.memo || "", slots: enrichedSlots },
      ],
      details: `${source.details || ""}\n${heatRecord}`,
    };

    const base = lots.length > 1 ? splitPackagingIdentity({ ...source, id: wId }) : source;
    const nextWip = { ...base, ...update, id, qty };
    if (separate) {
      nextWip.mixLot = mixLot;
      nextWip.heatPositionLot = { sourceMixLot: source.mixLot, sourceWipId: wId, furnaceId: fid, slotId };
      // A legacy trace alias must not cause two position LOTs to share one Sheets key.
      if (source.originalLot) nextWip.originalLot = mixLot;
      if (source.productionLot) nextWip.productionLot = mixLot;
    }
    if (separate || lots.length > 1) transaction.set(ref, nextWip);
    else transaction.update(ref, update);

    slots.forEach(slot => assignmentsBySlot.set(slot.slotId, {
      wipId: id, mixLot: separate ? mixLot : slotData[slot.slotId].mixLot,
    }));
    processLogs.push({ wip: nextWip, slotSummary, lineageText });
  }
}

           // Copy the batch to the measuring desk, with each position linked to its resulting WIP.
           const currentDesks = shrinkSnap.exists() ? shrinkSnap.data() : { 1: {step: 0, slotData: {}}, 2: {step: 0, slotData: {}} };
           const newShrinkSlotData = Object.fromEntries(Object.entries(slotData).map(([slotId, s]) => [
             slotId, {
               ...assignmentsBySlot.get(slotId), type: s.type, height: s.height, qty: s.qty,
               furnaceId: fid, furnaceSlotId: slotId, furnaceSlotLabel: getFurnaceSlotLabel(slotId),
               heatStartedAt: f.startedAt || "", heatCompletedAt: completedAt, heatTemperature: f.temp || "1050",
               measurements: [{ position: "", preArea: "", postArea: "", calcShrink: "", calcExpand: "" }],
             },
           ]));
           const incoming = {
             batchId: `${fid}-${f.startedAt || completedAt}-${Date.now()}`,
             revision: 0, createdAt: completedAt, step: 1,
             operator: f.operator || "", memo: f.memo || "", slotData: newShrinkSlotData
           };
           const active = currentDesks[fid] || {};
           if (Object.keys(active.slotData || {}).length) {
             currentDesks[fid] = { ...active, queue: [...(active.queue || []), incoming] };
           } else {
             const waiting = [...(active.queue || []), incoming];
             currentDesks[fid] = { ...waiting.shift(), queue: waiting };
           }
           transaction.set(shrinkRef, currentDesks);

           // C. 가동 종료된 전기로 완벽 초기화
           const currentFurnaces = furnaceSnap.exists() ? furnaceSnap.data() : { 1: {}, 2: {} };
           currentFurnaces[fid] = {
  isHeating: false,
  temp: f.temp || "1050",
  operator: "",
  memo: "",
  slotData: {},
  startedAt: ""
};
           transaction.set(furnaceRef, currentFurnaces);
           return processLogs;
        });

        // Firestore 트랜잭션이 성공한 뒤에만 Google Sheets에 열처리 완료 로그를 남깁니다.
        // 트랜잭션 내부에서 외부 HTTP 요청을 보내면 재시도 시 중복 기록될 수 있으므로 반드시 밖에서 실행합니다.
        await Promise.all(
          heatProcessLogs.map((item) =>
            logProcessToGoogleSheet(
              "step5",
              item.wip,
              f.operator || "현장작업자",
              {
  equipment:
    `${getFurnaceLabel(fid)}`,

  conditions:
    `온도:${f.temp || "1050"}°C | ` +
    `위치:${item.slotSummary}`,

  details:
    `열처리 완료 | ` +
    `${item.slotSummary}` +
    item.lineageText +
    `${
      f.memo
        ? ` | 메모:${f.memo}`
        : ""
    }`,
}
            )
          )
        );

        setAlertModal({ isOpen: true, message: `✅ 가동 종료!\n\n전기로가 비워졌으며, 배정되었던 위치 그대로 [수축률 측정 대기]로 이관되었습니다.`, type: "success" });
      } catch (error) {
        console.error("이관 에러:", error);
        // 에러의 정확한 이유를 팝업창에 띄워줍니다.
        setAlertModal({ isOpen: true, message: `이관 중 오류가 발생했습니다.\n사유: ${error.message}`, type: "error" });
      }
    }
  };

  const renderFurnace = id => {
              const compact = id === "lab";
              const f = furnaces[id] || {};
              const slots = getFurnaceSlots(id, f.slotData);
              const isH = f.isHeating;
              const hasData = Object.keys(f.slotData || {}).length > 0;
              const furnaceKey = `furnace${id}`;
              const loadedSeries = [...new Set(
                Object.values(f.slotData || {}).map(s => getSeriesKey(s?.type))
              )];
              const loadedTargets = loadedSeries.map(series =>
                getSeriesTemperature(masterSettings, `${series} BL3`, furnaceKey)
              );
              const uniqueTargets = [...new Set(loadedTargets.map(String))];
              const targetTemperatureText =
                loadedSeries.length === 0
                  ? `345:${getSeriesTemperature(masterSettings, "345 BL3", furnaceKey)} / 234:${getSeriesTemperature(masterSettings, "234 BL3", furnaceKey)}`
                  : uniqueTargets.length === 1
                    ? `${loadedSeries.join("/")} · ${uniqueTargets[0]}`
                    : `조건 확인 · ${loadedSeries.map((series, idx) => `${series}:${loadedTargets[idx]}`).join(" / ")}`;
              
              let cardStyle = isH ? "border-orange-500 shadow-orange-200 shadow-xl bg-orange-50/30" : "border-slate-300 bg-white shadow-md"; 
              let headerStyle = isH ? "bg-orange-500 text-white animate-pulse" : "bg-slate-500 text-white"; 
              let headerText = isH ? `🔥 ${getFurnaceLabel(id)} 열처리 가동 중` : `🧊 ${getFurnaceLabel(id)} 배정 대기`;

              return (
                <div key={id} data-testid={`furnace-${id}`} className={`flex flex-col border-4 rounded-2xl overflow-hidden transition-all duration-300 ${cardStyle}`}>
                  <div className={`${compact ? "p-3 text-lg" : "p-4 text-xl"} text-center font-black flex justify-center items-center ${headerStyle}`}>{headerText}</div>
                  {compact && <div className="text-center text-xs font-bold bg-amber-50 text-amber-900 p-2">단일 공간 · 합계 {getLabLoadQty(f.slotData)} / 10개</div>}
                  <div className={compact ? "flex flex-col p-3" : "flex flex-col flex-grow p-4 sm:p-5"}>
                    {!isH && <div className="text-center font-bold mb-4 text-sm py-2.5 rounded-lg border shadow-sm text-indigo-800 bg-indigo-50 border-indigo-200">{compact ? "대기열에서 제품을 선택한 뒤 추가하세요." : "빈칸을 클릭하여 제품을 배정하세요."}</div>}
                    
                    <div className={`grid ${compact ? "grid-cols-1" : "grid-cols-2"} gap-2 sm:gap-3 p-3 sm:p-4 rounded-xl border-4 mb-auto ${hasData ? 'bg-slate-100 border-slate-300' : 'bg-slate-200 border-slate-300'}`}>
                      {slots.map(slot => {
                        const sData = f.slotData?.[slot.id];
                        const isEmpty = !sData;
                        const separatePosition = isSeparateHeatPosition(id, slot.id);
                        const heatMixLot = separatePosition && sData?.separateHeatLot
                          ? getHeatPositionMixLot(id, slot.id, sData.mixLot) : "";
                        if (isEmpty) return (
                            <button key={slot.id} type="button" disabled={isH} onClick={() => handleSlotClick(id, slot.id)} className={`border-2 border-dashed rounded-xl p-2 min-h-[60px] flex flex-col items-center justify-center ${separatePosition ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-slate-300 bg-white text-slate-500'} ${!isH ? 'hover:bg-indigo-50 cursor-pointer' : 'opacity-60 cursor-not-allowed'}`}>
                              <span className="text-xs font-bold">{slot.label} {!isH && "+"}</span>
                              {separatePosition && <span className="text-[11px] mt-0.5">별도 LOT</span>}
                            </button>
                        );

                        return (
                          <div key={slot.id} className={`relative border-2 rounded-xl p-2 sm:p-3 flex flex-col items-center justify-center transition-all min-h-[80px] bg-white shadow-md ${isH ? 'border-orange-300' : 'border-indigo-300'}`}>
                            <div className="absolute top-1 left-2 text-[10px] sm:text-xs font-black px-1.5 py-0.5 rounded text-indigo-600 bg-indigo-50">{slot.label}</div>
                            {!isH && <button aria-label={`${sData.mixLot} 배정 제거`} onClick={(e) => handleRemoveSlot(id, slot.id, e)} className="absolute top-1 right-1 text-red-400 hover:text-red-600 font-black text-xs bg-white rounded-full w-5 h-5 flex items-center justify-center shadow border border-red-100">✕</button>}
                            
                            <div className="w-full flex flex-col items-center mt-3">
                              {heatMixLot
                                ? <div className="text-xs font-bold font-mono text-amber-900 bg-amber-50 px-1 rounded break-all text-center" title={heatMixLot}>{heatMixLot}</div>
                                : <div className="text-[10px] font-mono text-slate-500 mb-0.5 bg-slate-100 px-1 rounded truncate max-w-full" title={sData.mixLot}>{compact ? sData.mixLot : sData.mixLot.slice(-6)}</div>}
                              <div className="font-black text-slate-800 text-sm sm:text-base mt-1 leading-tight">{getProductLabel(sData.type)} {sData.height}T</div>
                              <div className="text-xs font-bold text-indigo-600 mt-1 bg-indigo-50 px-2 py-0.5 rounded-full border border-indigo-100">{sData.qty}개</div>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {compact && hasData && !isH && getLabLoadQty(f.slotData) < LAB_FURNACE_CAPACITY && <button onClick={() => handleSlotClick(id, null)} className="mt-3 rounded-lg border-2 border-dashed border-indigo-300 bg-indigo-50 p-3 font-bold text-indigo-700">선택 제품 추가 · 잔여 {LAB_FURNACE_CAPACITY - getLabLoadQty(f.slotData)}개</button>}
                    <div className="mt-4 pt-4 border-t-2 border-dashed border-slate-200">
                      <div className={`${compact ? "grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-1" : "flex"} gap-3 mb-4`}>
                        <div className={compact ? "w-full min-w-0" : "w-1/2"}>
                          <label className="block text-xs font-bold text-slate-500 mb-1 flex items-center justify-between">목표 가동 온도 <span className="text-[8px] text-orange-500 border border-orange-200 bg-orange-50 px-1 rounded">목표:{targetTemperatureText}</span></label>
                          <SyncInput type="number" value={f.temp} onChange={(val) => handleFurnaceInfo(id, 'temp', val)} disabled={isH} className="w-full border-2 border-slate-200 bg-slate-50 text-slate-800 font-black text-center p-2.5 rounded-xl focus:border-indigo-400 outline-none disabled:opacity-60" />
                        </div>
                        <div className={compact ? "w-full min-w-0" : "w-1/2"}>
                          <label className="block text-xs font-bold text-slate-500 mb-1">담당 작업자</label>
                          <SyncInput type="text" placeholder="성명" value={f.operator} onChange={(val) => handleFurnaceInfo(id, 'operator', val)} disabled={isH} className="w-full border-2 border-slate-200 p-2.5 rounded-xl text-center font-bold text-slate-800 focus:border-indigo-400 outline-none disabled:opacity-60" />
                        </div>
                      </div>

                      {isH && (
                        <div className="mb-4 p-3 bg-orange-50 border border-orange-200 rounded-xl animate-fade-in">
                          <label className="block text-xs font-bold text-orange-800 mb-1">가동 특이사항(메모)</label>
                          <SyncInput type="text" placeholder="특이사항이나 메모를 입력하세요" value={f.memo} onChange={(val) => handleFurnaceInfo(id, 'memo', val)} disabled={!isH} className="w-full border border-orange-300 p-2.5 rounded-lg font-bold text-slate-700 focus:outline-none" />
                        </div>
                      )}

                      <button onClick={() => toggleHeating(id)} className={`w-full ${compact ? "py-3 text-sm" : "py-4 text-lg"} rounded-xl font-black shadow-md text-white transition-transform active:scale-95 ${isH ? 'bg-rose-500 hover:bg-rose-600 animate-pulse' : 'bg-indigo-600 hover:bg-indigo-700'}`}>
                        {isH ? (compact ? "실험로 완료 · 측정 이관" : "가동 종료 (측정 대기로 이관)") : (compact ? "실험로 가동 시작" : "전기로 가동 시작")}
                      </button>
                    </div>
                  </div>
                </div>
              );
  };

  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 font-sans">
      <div className="max-w-[1500px] mx-auto">
        <div className="bg-white rounded-2xl shadow-lg border-b-4 border-orange-500 mb-6 overflow-hidden flex items-center p-5">
          <Flame className="w-8 h-8 text-orange-500 mr-3" />
          <h1 className="font-black text-2xl text-slate-800 tracking-wide">열처리 전기로 가동 관리</h1>
        </div>
        <div className="flex flex-col xl:flex-row gap-6">

          {/* ======================= 왼쪽: 대기열 ======================= */}
          <div className="w-full xl:w-1/4 grid grid-cols-1 md:grid-cols-2 xl:flex xl:flex-col gap-6 self-start">
            <div className="bg-white border rounded-2xl overflow-hidden h-fit shadow-lg">
              <div className="bg-slate-700 text-white font-bold p-4 text-center flex items-center justify-center gap-2">
                <BoxSelect className="w-5 h-5" /> 대기열 (클릭 선택)
              </div>
              <div className="p-4 space-y-3 bg-slate-50 max-h-[70vh] overflow-y-auto">
                {wipList.filter(w => w.currentStep === "step5").map(wip => {
                  const remain = getRemainingQty(wip.id);
                  if (remain <= 0) return null;
                  const isSel = selectedWipId === wip.id;
                  return (
                    <div key={wip.id} onClick={() => setSelectedWipId(wip.id)} className={`p-4 border-2 rounded-xl cursor-pointer transition-all ${isSel ? 'bg-indigo-50 border-indigo-500 shadow-md transform scale-[1.02]' : 'bg-white hover:border-slate-300'}`}>
                      <div className="text-xs text-slate-500 font-mono mb-1 bg-slate-100 inline-block px-2 py-0.5 rounded">{wip.mixLot}</div>
                      <div className="font-black text-slate-800 text-lg mt-1">{getProductLabel(wip.type)} <span className="text-slate-500">{wip.height}T</span></div>
                      <div className="text-sm font-bold text-indigo-600 mt-2">잔여 수량: {remain}개</div>
                      {wip.isExperimental && <div className="text-xs font-bold text-amber-700 mt-1">{getExperimentalLabel(wip)}</div>}
                    </div>
                  );
                })}
                {wipList.filter(w => w.currentStep === "step5" && getRemainingQty(w.id) > 0).length === 0 && (
                  <div className="text-center text-slate-500 py-6 font-bold text-sm bg-white rounded-xl border border-dashed">대기 중인 제품이 없습니다.</div>
                )}
              </div>
            </div>
            {renderFurnace("lab")}
          </div>

          {/* ======================= 오른쪽: 전기로 패널 ======================= */}
          <div className="w-full xl:w-3/4 grid grid-cols-1 lg:grid-cols-2 gap-6">
            {[1, 2].map(renderFurnace)}
          </div>
        </div>
      </div>

      {alertModal.isOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-2xl max-w-sm w-full transform transition-all border-t-8 border-indigo-500">
            <h3 className={`text-xl font-black mb-4 flex items-center gap-2 ${alertModal.type === 'success' ? 'text-teal-600' : 'text-indigo-800'}`}>{alertModal.type === 'success' ? '🎉 성공' : '🔔 알림'}</h3>
            <p className="text-slate-600 font-bold mb-8 leading-relaxed whitespace-pre-line text-lg">{alertModal.message}</p>
            <button onClick={() => setAlertModal({ isOpen: false, message: '', type: 'info' })} className={`w-full text-white py-3 sm:py-4 rounded-xl font-black text-lg transition-colors outline-none ${alertModal.type === 'success' ? 'bg-teal-600 hover:bg-teal-700' : 'bg-indigo-600 hover:bg-indigo-700'}`}>확인</button>
          </div>
        </div>
      )}

      {promptData.isOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-2xl max-w-sm w-full transform transition-all border-2 border-slate-200">
            <h3 className="text-xl font-black text-slate-800 mb-3 flex items-center gap-2">📦 수량 배정</h3>
            <p className="text-slate-600 font-medium mb-6">{promptData.message}</p>
            {promptData.heatMixLot && <p className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">열처리 완료 시 별도 LOT <strong className="block break-all">{promptData.heatMixLot}</strong></p>}
            <div className="mb-8"><input type="number" max={promptData.max} min="1" value={promptData.val} onChange={(e) => setPromptData({ ...promptData, val: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && confirmPrompt()} className="w-full border-2 border-indigo-200 focus:border-indigo-500 p-4 rounded-xl text-center text-3xl font-black text-indigo-700 outline-none" autoFocus /></div>
            <div className="flex gap-3">
              <button onClick={() => setPromptData({ isOpen: false, message: '', max: 0, val: '', fid: null, slotId: null })} className="w-1/3 bg-slate-100 hover:bg-slate-200 text-slate-700 py-3 rounded-xl font-bold text-lg outline-none">취소</button>
              <button onClick={confirmPrompt} className="w-2/3 bg-indigo-600 hover:bg-indigo-700 text-white py-3 rounded-xl font-bold text-lg shadow-lg shadow-indigo-200 outline-none">확인</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ==========================================
// [신규] Step 5.5: Shrinkage Measurement (수축률 측정)
// ==========================================
const ShrinkInput = ({ onChange, value, ...props }) => <input {...props} value={value ?? ""} onChange={e => onChange(e.target.value)} />;
const recalcShrinkSlots = slots => {
  Object.values(slots || {}).forEach(slot => {
    (slot.measurements || []).forEach(m => {
      const pre = Number(m.preArea), post = Number(m.postArea);
      if (Number.isFinite(pre) && Number.isFinite(post) && pre > post && post > 0) {
        m.calcShrink = ((1 - Math.sqrt(post / pre)) * 100).toFixed(2);
        m.calcExpand = Math.sqrt(pre / post).toFixed(4);
      } else { m.calcShrink = ""; m.calcExpand = ""; }
    });
    const values = (slot.measurements || []).map(m => Number.parseFloat(m.calcShrink)).filter(Number.isFinite);
    slot.slotAvgShrink = values.length ? (values.reduce((a, b) => a + b, 0) / values.length).toFixed(2) : "";
    slot.slotAvgExpand = values.length ? (1 / (1 - Number(slot.slotAvgShrink) / 100)).toFixed(4) : "";
  });
};
function Step5_5Shrinkage({ wipList, ctx }) {
  const pendingWip = wipList.filter(w => w.currentStep === "step5_shrink");
  const [selectedWipId, setSelectedWipId] = useState(null);

  const [shrinkDesks, setShrinkDesks] = useState({
    1: { step: 0, operator: "", memo: "", slotData: {} },
    2: { step: 0, operator: "", memo: "", slotData: {} },
    lab: { step: 0, operator: "", memo: "", slotData: {} }
  });
  const shrinkDesksRef = useRef(shrinkDesks);

  const analyzedBatch = useRef(null);
  const dirty = useRef({});
  const draftBase = useRef({});
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [saveMessage, setSaveMessage] = useState("");
  const serverDesks = useRef({});
  const emptyDesk = () => ({ step: 0, operator: "", memo: "", slotData: {}, queue: [] });
  useEffect(() => {
    const unsub = onSnapshot(getDocRef("equipment", "shrinkDesks"), snap => {
      const data = snap.exists() ? snap.data() : {};
      serverDesks.current = data;
      const next = {};
      HEAT_FURNACE_IDS.forEach(fid => {
        next[fid] = dirty.current[fid] ? shrinkDesksRef.current[fid] : { ...emptyDesk(), ...data[fid] };
      });
      shrinkDesksRef.current = next;
      setShrinkDesks(next);
      setLoaded(true);
    }, error => setSaveMessage(`읽기 실패: ${error.message}`));
    const warn = e => {
      if (Object.values(dirty.current).some(Boolean)) { e.preventDefault(); e.returnValue = ""; }
    };
    window.addEventListener("beforeunload", warn);
    return () => { unsub(); window.removeEventListener("beforeunload", warn); };
  }, []);

  // Editing stays local until an explicit save; no asynchronous input snapshots can overwrite typing.
  const updateDesk = (fid, newData) => {
    if (busyRef.current) return;
    if (!dirty.current[fid]) draftBase.current[fid] = cloneDeep(serverDesks.current[fid] || emptyDesk());
    dirty.current[fid] = true;
    const next = { ...shrinkDesksRef.current, [fid]: newData };
    shrinkDesksRef.current = next;
    setShrinkDesks(next);
    setSaveMessage("미저장 — 입력 저장 또는 임시저장 및 잠금을 눌러주세요.");
  };
  const stableMeasurementText = rows => JSON.stringify((rows || []).map(m => [
    String(m.position ?? ""), String(m.preArea ?? ""), String(m.postArea ?? "")
  ]));
  const deskVersion = d => {
    const canonical = value => Array.isArray(value) ? value.map(canonical)
      : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => [key, canonical(value[key])])) : value;
    return JSON.stringify(canonical({ ...d, queue: undefined }));
  };
  const saveDesk = async (fid, override = {}) => {
    const hasLocalChanges = Boolean(dirty.current[fid]);
    const localDraft = cloneDeep(shrinkDesksRef.current[fid] || emptyDesk());
    const editBase = cloneDeep(draftBase.current[fid] || serverDesks.current[fid] || emptyDesk());
    let saved;
    await runTransaction(getFirestore(), async tx => {
      const ref = getDocRef("equipment", "shrinkDesks");
      const snap = await tx.get(ref);
      const all = snap.exists() ? snap.data() : {};
      const live = all[fid] || emptyDesk();

      const localBatchId = localDraft.batchId || editBase.batchId || "";
      const liveBatchId = live.batchId || "";
      const localSlotIds = Object.keys(localDraft.slotData || {}).sort();
      const liveSlotIds = Object.keys(live.slotData || {}).sort();
      const sameSlots = JSON.stringify(localSlotIds) === JSON.stringify(liveSlotIds) &&
        localSlotIds.every(slotId =>
          String(localDraft.slotData?.[slotId]?.wipId || "") ===
          String(live.slotData?.[slotId]?.wipId || "")
        );

      if ((localBatchId && liveBatchId && localBatchId !== liveBatchId) || !sameSlots) {
        throw new Error("현재 측정 작업 회차 또는 슬롯 구성이 변경되었습니다. 화면을 새로고침한 후 현재 작업을 다시 확인하세요.");
      }
      if (!liveSlotIds.length) throw new Error("측정 대상이 없습니다.");

      // revision이나 잠금 상태만 달라졌다면 Firebase 최신 데이터를 바탕으로 계속 저장합니다.
      // 같은 입력값이 양쪽 화면에서 서로 다르게 수정된 경우에만 실제 충돌로 차단합니다.
      const draft = cloneDeep(live);
      if (hasLocalChanges) {
        for (const field of ["operator", "memo"]) {
          const baseValue = editBase[field] ?? "";
          const localValue = localDraft[field] ?? "";
          const liveValue = live[field] ?? "";
          const localChanged = localValue !== baseValue;
          const liveChanged = liveValue !== baseValue;
          if (localChanged && liveChanged && localValue !== liveValue) {
            throw new Error(`다른 화면에서도 ${field === "operator" ? "담당 작업자" : "메모"}가 수정되었습니다. 화면을 새로고침해 값을 확인하세요.`);
          }
          if (localChanged) draft[field] = localValue;
        }

        for (const slotId of localSlotIds) {
          const baseMeasurements = editBase.slotData?.[slotId]?.measurements || [];
          const localMeasurements = localDraft.slotData?.[slotId]?.measurements || [];
          const liveMeasurements = live.slotData?.[slotId]?.measurements || [];
          const baseText = stableMeasurementText(baseMeasurements);
          const localText = stableMeasurementText(localMeasurements);
          const liveText = stableMeasurementText(liveMeasurements);
          const localChanged = localText !== baseText;
          const liveChanged = liveText !== baseText;
          if (localChanged && liveChanged && localText !== liveText) {
            throw new Error(`${slotId} 위치의 측정값이 다른 화면에서도 수정되었습니다. 화면을 새로고침해 해당 값만 확인하세요.`);
          }
          if (localChanged) {
            draft.slotData[slotId].measurements = cloneDeep(localMeasurements);
          }
          if (String(fid) === "lab") {
            const baseSkip = Boolean(editBase.slotData?.[slotId]?.skipMeasurement);
            const localSkip = Boolean(localDraft.slotData?.[slotId]?.skipMeasurement);
            const liveSkip = Boolean(live.slotData?.[slotId]?.skipMeasurement);
            if (localSkip !== baseSkip && liveSkip !== baseSkip && localSkip !== liveSkip) throw new Error("미측정 선택이 다른 화면에서도 변경되었습니다.");
            if (localSkip !== baseSkip) draft.slotData[slotId].skipMeasurement = localSkip;
          }
        }
      }

      recalcShrinkSlots(draft.slotData);
      // 임시저장은 현재 입력값 보존이 목적입니다. 공정 불일치는 기록하고 최종 이관에서 차단합니다.
      const stageIssues = [];
      const checkedWips = new Map();
      for (const [slotId, slot] of Object.entries(draft.slotData)) {
        const wipId = String(slot.wipId || "");
        if (wipId && !checkedWips.has(wipId)) {
          const w = await tx.get(getDocRef("wipList", wipId));
          checkedWips.set(wipId, w.exists() ? w.data() : null);
        }
        const wip = checkedWips.get(wipId);
        if (!wip || wip.currentStep !== "step5_shrink") {
          stageIssues.push({ slotId, wipId, mixLot: slot.mixLot || "", currentStep: wip?.currentStep || "",
            reason: !wip ? "연결된 WIP 없음 (이관·분할·삭제 여부 확인)" : getCurrentProcessLabel(wip.currentStep) });
        }
      }
      if (override.step === 2 && Object.values(draft.slotData).filter(slot => !isUnmeasuredSlot(fid, slot)).some(slot =>
        !(slot.measurements || []).length || slot.measurements.some(m =>
          (String(fid) !== "lab" && !String(m.position || "").trim()) || !Number.isFinite(Number(m.preArea)) || Number(m.preArea) <= 0))) {
        throw new Error(String(fid) === "lab" ? "측정할 시편의 양수인 소결 전 면적을 입력하세요." : "모든 시편의 위치와 양수인 소결 전 면적을 입력하세요.");
      }
      saved = {
        ...draft,
        ...override,
        stageIssues,
        batchId: live.batchId || localBatchId || `legacy-${fid}-${Date.now()}`,
        revision: (live.revision || 0) + 1,
        savedAt: getKST(),
        queue: live.queue || []
      };
      const { queue: checkpointQueue, ...checkpoint } = saved;
      tx.set(getDocRef("shrinkArchives", `${saved.batchId}-r${saved.revision}`), {
        ...checkpoint, furnaceId: fid, kind: "checkpoint"
      });
      tx.set(ref, { ...all, [fid]: saved });
    });
    dirty.current[fid] = false;
    draftBase.current[fid] = cloneDeep(saved);
    serverDesks.current = { ...serverDesks.current, [fid]: saved };
    shrinkDesksRef.current = { ...shrinkDesksRef.current, [fid]: saved };
    setShrinkDesks(shrinkDesksRef.current);
    setSaveMessage(`저장 완료: ${saved.savedAt}`);
    return saved;
  };

  const guarded = async action => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    try { await action(); }
    catch (e) { setAlertModal({ isOpen: true, message: e.message, type: "error" }); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const skipMeasurements = fid => {
    if (String(fid) !== "lab") return;
    const draft = cloneDeep(shrinkDesksRef.current[fid] || emptyDesk());
    const base = cloneDeep(dirty.current[fid] ? draftBase.current[fid] : draft);
    ctx.showConfirm("수축률을 미측정으로 기록하고 검수로 이관하시겠습니까? 입력한 면적은 작업 이력에 보관하며 수축률 결과로 확정하지 않습니다.", () => guarded(async () => {
      const completedAt = getKST();
      const archiveId = draft.batchId || `unmeasured-lab-${Date.now()}`;
      let logs = [];
      await runTransaction(getFirestore(), async tx => {
        const ref = getDocRef("equipment", "shrinkDesks");
        const snap = await tx.get(ref);
        const all = snap.exists() ? snap.data() : {};
        const live = all[fid];
        if (!live || ![1, 2].includes(live.step) || deskVersion(live) !== deskVersion(base)) {
          throw new Error("측정 작업이 변경되었거나 이미 이관되었습니다. 최신 작업을 확인하세요.");
        }
        validateLabSlots(live.slotData);
        const slots = Object.values(live.slotData || {});
        if (!slots.length) throw new Error("미측정으로 이관할 로트가 없습니다.");
        const wips = [];
        for (const wipId of new Set(slots.map(slot => slot.wipId))) {
          const wipRef = getDocRef("wipList", wipId);
          const wipSnap = await tx.get(wipRef);
          if (!wipSnap.exists() || wipSnap.data().currentStep !== "step5_shrink") throw new Error("이미 이관되었거나 존재하지 않는 로트입니다.");
          const wip = wipSnap.data();
          const qty = slots.filter(slot => slot.wipId === wipId).reduce((sum, slot) => sum + Number(slot.qty), 0);
          if (qty !== Number(wip.qty)) throw new Error("로트 수량과 실험로 측정 수량이 다릅니다.");
          for (const [otherFid, desk] of Object.entries(all)) {
            const batches = [...(desk.queue || []), ...(String(otherFid) !== String(fid) ? [desk] : [])];
            if (batches.some(b => Object.values(b.slotData || {}).some(slot => slot.wipId === wipId))) throw new Error("같은 WIP가 다른 측정 작업에도 있습니다. 배정을 확인하세요.");
          }
          wips.push({ ref: wipRef, wip });
        }
        const nextLogs = [];
        // Update the same WIP; preserve identifiers, quantity and every existing history entry.
        for (const { ref: wipRef, wip } of wips) {
          const record = { status: "not_measured", furnaceId: "lab", batchId: archiveId, completedAt,
            operator: draft.operator || live.operator || "미입력", previousShrinkageRate: wip.shrinkageRate ?? null,
            reason: "실험로 수축률 측정 생략" };
          const patch = { currentStep: "step6", shrinkageRate: null, shrinkageStatus: "not_measured",
            shrinkageHistory: [...(wip.shrinkageHistory || []), record],
            details: `${wip.details || ""}\n[${completedAt}] [수축률 미측정] 실험로 · 측정 생략 후 검수 이관 | 담당:${record.operator}` };
          tx.update(wipRef, patch);
          nextLogs.push({ ...wip, ...patch });
        }
        const { queue: ignoredQueue, ...archive } = draft;
        tx.set(getDocRef("shrinkArchives", archiveId), { ...archive, furnaceId: "lab", kind: "completed-unmeasured", completedAt,
          results: nextLogs.map(w => ({ wipId: w.id, mixLot: w.mixLot, qty: w.qty, shrinkageRate: null, shrinkageStatus: "not_measured" })) });
        const waiting = [...(live.queue || [])];
        tx.set(ref, { ...all, [fid]: waiting.length ? { ...waiting.shift(), queue: waiting } : emptyDesk() });
        logs = nextLogs;
      });
      dirty.current[fid] = false;
      delete draftBase.current[fid];
      // A pending listener may have retained a dirty draft while the transaction committed.
      shrinkDesksRef.current = { ...shrinkDesksRef.current, [fid]: { ...emptyDesk(), ...serverDesks.current[fid] } };
      setShrinkDesks(shrinkDesksRef.current);
      setSaveMessage("미측정으로 기록하고 검수로 이관했습니다.");
      ctx.showToast("수축률 미측정 · 검수 이관 완료", "success");
      await Promise.all(logs.map(w => logProcessToGoogleSheet("step5_shrink", w, draft.operator || "미입력",
        { equipment: "실험로", measurements: "수축률 미측정", details: "측정 생략 후 검수 이관" })));
    }));
  };
  const selectBatch = (fid, batchId) => guarded(async () => {
    if (dirty.current[fid]) await saveDesk(fid);
    await runTransaction(getFirestore(), async tx => {
      const ref = getDocRef("equipment", "shrinkDesks");
      const snap = await tx.get(ref); const all = snap.data() || {};
      const active = all[fid] || emptyDesk();
      const queue = [...(active.queue || [])];
      const index = queue.findIndex(b => b.batchId === batchId);
      if (index < 0) throw new Error("대기 작업이 변경되었습니다.");
      const chosen = queue.splice(index, 1)[0];
      const { queue: ignored, ...old } = active;
      if (Object.keys(old.slotData || {}).length) queue.unshift(old);
      tx.set(ref, { ...all, [fid]: { ...chosen, queue } });
    });
  });
  const isolateStale = fid => guarded(async () => {
    if (dirty.current[fid]) await saveDesk(fid);
    const backupId = `repair-${fid}-${Date.now()}`;
    await runTransaction(getFirestore(), async tx => {
      const ref = getDocRef("equipment", "shrinkDesks");
      const snap = await tx.get(ref); const all = snap.data() || {};
      const active = all[fid] || emptyDesk();
      const batches = [active, ...(active.queue || [])];
      const states = {};
      for (const batch of batches) for (const slot of Object.values(batch.slotData || {})) {
        if (!slot.wipId) { states[""] = null; continue; }
        if (!(slot.wipId in states)) {
          const w = await tx.get(getDocRef("wipList", slot.wipId));
          states[slot.wipId] = w.exists() ? w.data().currentStep : null;
        }
      }
      const cleaned = batches.map((batch, i) => {
        const { queue, ...rest } = batch;
        return { ...rest, stageIssues: [], batchId: batch.batchId || `${backupId}-${i}`, revision: (batch.revision || 0) + 1,
          slotData: Object.fromEntries(Object.entries(batch.slotData || {}).filter(([, v]) => states[v.wipId] === "step5_shrink")) };
      }).filter(batch => Object.keys(batch.slotData).length);
      tx.set(getDocRef("shrinkArchives", backupId), { kind: "repair-backup", createdAt: getKST(), furnaceId: fid, original: active, states });
      tx.set(ref, { ...all, [fid]: cleaned.length ? { ...cleaned[0], queue: cleaned.slice(1) } : emptyDesk() });
    });
    setSaveMessage("원본 백업 후 현재 수축률 공정이 아닌 슬롯을 분리했습니다. 남은 값도 실측 기록과 대조하세요.");
  });

  const recoverOrphan = wipId => guarded(async () => {
    if (Object.values(dirty.current).some(Boolean)) throw new Error("먼저 현재 입력을 저장하세요.");
    const recoveryId = `recovery-${Date.now()}-${wipId}`;
    await runTransaction(getFirestore(), async tx => {
      const ref = getDocRef("equipment", "shrinkDesks");
      const snap = await tx.get(ref); const all = snap.exists() ? snap.data() : {};
      const wipSnap = await tx.get(getDocRef("wipList", wipId));
      if (!wipSnap.exists() || wipSnap.data().currentStep !== "step5_shrink") throw new Error("현재 측정 대기 로트가 아닙니다.");
      const w = wipSnap.data();
      if (Object.values(all).some(d => [d, ...(d.queue || [])].some(b => Object.values(b.slotData || {}).some(s => s.wipId === wipId)))) throw new Error("이미 측정 작업에 등록되어 있습니다.");
      const positions = w.furnaceSlots || [];
      const fid = positions[0]?.furnaceId ?? positions[0]?.fid;
      const validSlots = new Set(getFurnaceSlots(fid).map(slot => slot.id));
      if (!positions.length || !HEAT_FURNACE_IDS.map(String).includes(String(fid)) ||
          positions.some(p => String(p.furnaceId ?? p.fid) !== String(fid) || (String(fid) === "lab" ? !isLabSlotId(p.slotId) : !validSlots.has(p.slotId)) || !(Number(p.qty) > 0)) ||
          new Set(positions.map(p => p.slotId)).size !== positions.length ||
          positions.reduce((n,p) => n + Number(p.qty),0) !== Number(w.qty)) {
        throw new Error("열처리 위치 또는 수량이 불완전합니다. 이 로트의 열처리 기록과 실물 배치를 먼저 확인해야 합니다.");
      }
      const batch = { batchId: recoveryId, revision: 0, step: 1, createdAt: getKST(), operator: "", memo: "누락 로트 복구: 면적은 실측 기록으로 재입력 필요",
        slotData: Object.fromEntries(positions.map(p => [p.slotId, { wipId, mixLot: w.mixLot || "", type: w.type || "", height: w.height || "", qty: Number(p.qty), furnaceId: fid, furnaceSlotId: p.slotId,
          measurements: [{ position: "", preArea: "", postArea: "", calcShrink: "", calcExpand: "" }] }])) };
      const active = all[fid] || emptyDesk();
      tx.set(getDocRef("shrinkArchives", recoveryId), { kind: "recovery-source", createdAt: getKST(), originalWip: w, originalDesk: active });
      tx.set(ref, { ...all, [fid]: Object.keys(active.slotData || {}).length ? { ...active, queue: [...(active.queue || []), batch] } : { ...batch, queue: active.queue || [] } });
    });
    setSaveMessage("누락 로트를 별도 작업으로 등록했습니다. 소결 전·후 면적은 해당 로트의 실측 기록에서 입력하세요.");
  });

  const [alertModal, setAlertModal] = useState({ isOpen: false, message: "", type: "info" });
  const [lotSplitModal, setLotSplitModal] = useState({ isOpen: false, fid: null, lotsToSplit: [], lotsToMerge: [], newSlotDataCache: null });


  const buildSpecimenMeasurementText = (
  fid,
  slotIds,
  slotData
) => {
  return slotIds
    .flatMap((sId) => {
      const targetSlot = slotData?.[sId];

      if (!targetSlot) return [];

      const slotLabel =
        getFurnaceSlotLabel(sId);

      return (targetSlot.measurements || []).map(
        (m, idx) =>
          `${getFurnaceLabel(fid)}/${slotLabel}/시편${idx + 1}` +
          (String(fid) === "lab" ? "" : `/위치:${m.position || "-"}`) +
          `/소결전:${m.preArea || "-"}` +
          `/소결후:${m.postArea || "-"}` +
          `/수축률:${m.calcShrink || "-"}%`
      );
    })
    .join(" | ");
};

  const handleDeskInfo = async (fid, field, val) => {
    const d = shrinkDesksRef.current[fid] || {};
    await updateDesk(fid, { ...d, [field]: val });
  };

  const addMeasurement = async (fid, slotId) => {
    const d = shrinkDesksRef.current[fid] || {};
    const newData = cloneDeep(d.slotData);
    if (newData[slotId].measurements.length >= 5) return; 
    newData[slotId].measurements.push({
  position: "",
  preArea: "",
  postArea: "",
  calcShrink: "",
  calcExpand: ""
});
    await updateDesk(fid, { ...d, slotData: newData });
  };

  const removeMeasurement = async (fid, slotId, idx) => {
   const d = shrinkDesksRef.current[fid] || {};
    const newData = cloneDeep(d.slotData);
    newData[slotId].measurements = newData[slotId].measurements.filter((_, i) => i !== idx);
    recalcShrinkSlots(newData);
    await updateDesk(fid, { ...d, slotData: newData });
  };

  const handleAreaInput = async (fid, slotId, idx, field, val) => {
    const d = shrinkDesksRef.current[fid] || {};
    const newData = cloneDeep(d.slotData);
    const m = newData[slotId].measurements[idx];
    m[field] = val;

    const pre = parseFloat(m.preArea);
    const post = parseFloat(m.postArea);

    if (!isNaN(pre) && !isNaN(post) && pre > 0 && post > 0) {
      const areaRatio = post / pre;
      const shrink = (1 - Math.sqrt(areaRatio)) * 100;
      m.calcShrink = shrink.toFixed(2);
      m.calcExpand = (1 / (1 - (shrink / 100))).toFixed(4);
    } else {
      m.calcShrink = ""; m.calcExpand = "";
    }

    const validShrinks = newData[slotId].measurements.map(x => parseFloat(x.calcShrink)).filter(v => !isNaN(v));
    newData[slotId].slotAvgShrink = validShrinks.length > 0 ? (validShrinks.reduce((a, b) => a + b, 0) / validShrinks.length).toFixed(2) : "";
    newData[slotId].slotAvgExpand = newData[slotId].slotAvgShrink ? (1 / (1 - (parseFloat(newData[slotId].slotAvgShrink) / 100))).toFixed(4) : "";

    await updateDesk(fid, { ...d, slotData: newData });
  };

  const confirmPreSintering = async (fid) => {
   const d = shrinkDesksRef.current[fid] || {};
    if (Object.keys(d.slotData || {}).length === 0) return;

    const hasIncompleteMeasurement = Object.values(d.slotData).filter(s => !isUnmeasuredSlot(fid, s)).some(
  s =>
    !(s.measurements || []).length || s.measurements.some(
      m =>
        (String(fid) !== "lab" && !String(m.position || "").trim()) ||
        !(Number(m.preArea) > 0) || !Number.isFinite(Number(m.preArea))
    )
);

if (hasIncompleteMeasurement) {
  return setAlertModal({
    isOpen: true,
    message: String(fid) === "lab" ? "측정할 시편의 소결 전 면적을 입력해주세요." : "모든 시편의 '위치'와 '소결 전 면적'을 입력해주세요.",
    type: "warning"
  });
}
    
    const saved = await saveDesk(fid, { step: 2, preLockedAt: getKST() });
    setAlertModal({ isOpen: true,
      message: saved.stageIssues.length
        ? `소결 전 면적 저장 및 잠금이 완료되었습니다.\n\n공정 확인이 필요한 슬롯 ${saved.stageIssues.length}개가 있습니다. 입력값은 모두 보존됐습니다. 화면의 확인 목록을 대조한 뒤 '혼재 데이터 분리'를 실행하세요.`
        : "소결 전 면적 저장 및 잠금이 완료되었습니다. 소결 후 면적을 이어서 입력할 수 있습니다.",
      type: "success" });
  };

  const unlockPreSintering = async (fid) => {
    // 잠금 해제는 항상 Firebase의 최신 저장본을 기준으로 수행합니다.
    // 화면에 남은 미저장 값은 복구용 이력에 함께 보관하고 활성 데이터는 덮어쓰지 않습니다.
    const hadLocalChanges = Boolean(dirty.current[fid]);
    const localAtClick = cloneDeep(shrinkDesksRef.current[fid] || emptyDesk());
    let unlocked;
    await runTransaction(getFirestore(), async tx => {
      const ref = getDocRef("equipment", "shrinkDesks");
      const snap = await tx.get(ref);
      const all = snap.exists() ? snap.data() : {};
      const live = all[fid] || emptyDesk();
      if (!Object.keys(live.slotData || {}).length) throw new Error("측정 대상이 없습니다.");
      if (live.step !== 2) {
        unlocked = live;
        return;
      }
      unlocked = {
        ...live,
        step: 1,
        revision: (live.revision || 0) + 1,
        preUnlockedAt: getKST(),
        savedAt: getKST()
      };
      const { queue: checkpointQueue, ...checkpoint } = unlocked;
      tx.set(getDocRef("shrinkArchives", `${unlocked.batchId || `legacy-${fid}`}-r${unlocked.revision}`), {
        ...checkpoint,
        furnaceId: fid,
        kind: "unlock-checkpoint",
        localDraftBeforeUnlock: hadLocalChanges ? localAtClick : null
      });
      tx.set(ref, { ...all, [fid]: unlocked });
    });
    dirty.current[fid] = false;
    draftBase.current[fid] = cloneDeep(unlocked);
    serverDesks.current = { ...serverDesks.current, [fid]: unlocked };
    shrinkDesksRef.current = { ...shrinkDesksRef.current, [fid]: unlocked };
    setShrinkDesks(shrinkDesksRef.current);
    setSaveMessage(`잠금 해제 완료: ${unlocked.savedAt || getKST()}`);
  };

  const analyzeAndSaveLots = async (fid) => {
    try {
      const saved = await saveDesk(fid);
      if (saved.stageIssues.length) {
        throw new Error("입력값 저장은 완료했습니다. 공정 확인 목록의 로트와 위치를 확인하고 '혼재 데이터 분리' 후 결과를 확정하세요. 이미 이동한 로트는 다시 이관할 수 없습니다.");
      }
      const d = shrinkDesksRef.current[fid] || {};
      if (!d.operator || d.operator.trim() === "") {
        return setAlertModal({ isOpen: true, message: "담당자 성명을 입력해주세요.", type: "warning" });
      }

      const hasEmptyPostArea = Object.values(d.slotData || {}).filter(s => !isUnmeasuredSlot(fid, s)).some(s => !(s.measurements || []).length || s.measurements.some(m => (String(fid) !== "lab" && !m.position) || !(Number(m.preArea) > Number(m.postArea)) || !(Number(m.postArea) > 0) || !Number.isFinite(Number(m.preArea)) || !Number.isFinite(Number(m.postArea))));
      if (hasEmptyPostArea) {
        return setAlertModal({ isOpen: true, message: String(fid) === "lab" ? "측정할 시편의 양수 면적을 입력하세요. 소결 후 면적은 소결 전보다 작아야 합니다." : "모든 시편의 위치와 양수 면적을 입력하세요. 소결 후 면적은 소결 전보다 작아야 합니다.", type: "warning" });
      }

      let newSlotData = cloneDeep(d.slotData);
      const wipGroups = {};

      Object.entries(newSlotData).forEach(([sId, data]) => {
        if (!wipGroups[data.wipId]) wipGroups[data.wipId] = [];
        const shrinkVal = parseFloat(data.slotAvgShrink); 
        if (isUnmeasuredSlot(fid, data) || !isNaN(shrinkVal)) {
          wipGroups[data.wipId].push({ sId, unmeasured: isUnmeasuredSlot(fid, data), shrinkVal, mixLot: data.mixLot, type: data.type, height: data.height, qty: data.qty });
        }
      });

      analyzedBatch.current = cloneDeep(d);
      let requiresSplitPrompt = false;
      const lotsToSplit = [];
      const lotsToMerge = [];

      Object.entries(wipGroups).forEach(([wipId, validSlots]) => {
        if (validSlots.length > 0) {
          if (validSlots.every(slot => slot.unmeasured)) {
            lotsToMerge.push({ wipId, finalShrink: null, slots: validSlots });
            return;
          }
          validSlots.sort((a, b) => a.shrinkVal - b.shrinkVal);
          
          const minVal = validSlots[0].shrinkVal;
          const maxVal = validSlots[validSlots.length - 1].shrinkVal;
          
          if (maxVal - minVal > 0.3) {
            requiresSplitPrompt = true;
            let currentGroupIndex = 0;
            let currentGroupMin = validSlots[0].shrinkVal;
            
            const slotsWithGroup = validSlots.map(vs => {
              if (vs.shrinkVal - currentGroupMin > 0.3) {
                currentGroupIndex++;
                currentGroupMin = vs.shrinkVal;
              }
              return { ...vs, group: String.fromCharCode(65 + currentGroupIndex) };
            });

            lotsToSplit.push({ wipId, baseMixLot: validSlots[0].mixLot.slice(-6), slots: slotsWithGroup });
          } else {
            const overallAvg = (validSlots.reduce((sum, s) => sum + s.shrinkVal, 0) / validSlots.length).toFixed(2);
            lotsToMerge.push({ wipId, finalShrink: overallAvg, slots: validSlots });
          }
        }
      });

      if (requiresSplitPrompt) {
        setLotSplitModal({ isOpen: true, fid: fid, lotsToSplit: lotsToSplit, lotsToMerge: lotsToMerge, newSlotDataCache: newSlotData });
      } else {
        await finalizeProcess(fid, lotsToMerge, []);
      }
    } catch (err) {
      console.error(err);
      setAlertModal({ isOpen: true, message: `분석 중 오류 발생: ${err.message}`, type: "error" });
    }
  };

  const finalizeProcess = async (fid, mergedLots, splitLots) => {
    const d = analyzedBatch.current;
    if (!d) throw new Error("먼저 측정 결과를 분석하세요.");
    const curTime = getKST();
    const db = getFirestore();
    let processLogs = [];

    try {
      await runTransaction(db, async (transaction) => {
        // 트랜잭션이 재시도되더라도 외부 로그가 중복되지 않도록
        // 이번 시도에서 생성될 로그 목록만 로컬 변수로 구성합니다.
        const nextProcessLogs = [];

        // ==========================================
        // 1. [READ] 관련 WIP / 수축률 측정대 문서를 먼저 읽습니다.
        // ==========================================
        const allWipIds = new Set([
          ...mergedLots.map((m) => m.wipId),
          ...splitLots.map((s) => s.wipId),
        ]);

        const wipSnaps = {};
        for (const wId of allWipIds) {
          const snap = await transaction.get(getDocRef("wipList", wId));
          if (snap.exists()) wipSnaps[wId] = snap;
        }

        const shrinkRef = getDocRef("equipment", "shrinkDesks");
        const shrinkDoc = await transaction.get(shrinkRef);

        const liveDesk = shrinkDoc.exists() ? shrinkDoc.data()[fid] : null;
        if (!liveDesk || liveDesk.step !== 2 || deskVersion(liveDesk) !== deskVersion(d)) {
          throw new Error("분석 이후 측정 데이터가 변경되었습니다. 다시 분석하세요.");
        }
        const analyzedSlots = [...mergedLots, ...splitLots].flatMap(lot => lot.slots);
        if (!analyzedSlots.length || analyzedSlots.length !== Object.keys(d.slotData).length ||
            new Set(analyzedSlots.map(x => x.sId)).size !== analyzedSlots.length) {
          throw new Error("분석 대상 슬롯이 일치하지 않습니다.");
        }
        for (const wId of allWipIds) {
          const w = wipSnaps[wId];
          if (!w || w.data().currentStep !== "step5_shrink") throw new Error("이미 이관되었거나 존재하지 않는 로트입니다.");
          const qty = Object.values(d.slotData).filter(x => x.wipId === wId).reduce((n, x) => n + Number(x.qty), 0);
          if (!(qty > 0) || qty !== Number(w.data().qty)) throw new Error("로트 수량과 측정 수량이 다릅니다. 분할 배정 또는 누락 슬롯을 확인하세요.");
          for (const [otherFid, desk] of Object.entries(shrinkDoc.data())) {
            const otherBatches = [...(desk.queue || []), ...(String(otherFid) !== String(fid) ? [desk] : [])];
            if (otherBatches.some(b => Object.values(b.slotData || {}).some(x => x.wipId === wId))) throw new Error("같은 WIP가 다른 대기 작업에도 있습니다. 배정을 먼저 확인하세요.");
          }
        }
        // ==========================================
        // 2. [WRITE] 기존 WIP를 제거하고 확정된 WIP를 새로 만듭니다.
        // ==========================================
        for (const m of mergedLots) {
          if (m.finalShrink === null && (String(fid) !== "lab" || !m.slots.every(slot => isUnmeasuredSlot(fid, d.slotData[slot.sId])))) throw new Error("미측정 선택을 확인하세요.");
        }
        if (String(fid) === "lab") validateLabSlots(d.slotData);
        for (const wId of allWipIds) {
          if (wipSnaps[wId] && !mergedLots.some(m => m.wipId === wId && m.finalShrink === null)) transaction.delete(wipSnaps[wId].ref);
        }

        // ------------------------------------------
        // A. 수축률이 하나로 확정되는 통합 LOT
        // ------------------------------------------
        mergedLots.forEach((m) => {
          const snap = wipSnaps[m.wipId];
          if (!snap) return;

          const orig = snap.data();
          const unmeasured = m.finalShrink === null;
          const newId = unmeasured ? m.wipId :
            Date.now().toString() + Math.random().toString(36).substr(2, 5);
          const slotKeysStr = m.slots
            .map((s) => `${getFurnaceLabel(fid)} ${getFurnaceSlotLabel(s.sId)}`)
            .join(", ");
          const totalQty = m.slots.reduce(
            (sum, s) => sum + (Number(s.qty) || 0),
            0
          );

          const recordDetails = unmeasured
            ? `[${curTime}] [수축률 미측정] 실험로 · ${orig.mixLot} · 측정 생략 후 검수 이관 | 담당:${d.operator}`
            : `[${curTime}] [수축률확정] 위치(${slotKeysStr}) | 수축률:${m.finalShrink}% | 담당:${d.operator}`;

          const newWip = {
            ...orig,
            id: newId,
            qty: totalQty,
            currentStep: "step6",
            shrinkageRate: m.finalShrink,
            shrinkageStatus: unmeasured ? "not_measured" : "measured",
            shrinkageHistory: [...(orig.shrinkageHistory || []), { status: unmeasured ? "not_measured" : "measured", furnaceId: fid, completedAt: curTime, batchId: d.batchId, operator: d.operator, shrinkageRate: m.finalShrink, previousShrinkageRate: orig.shrinkageRate ?? null }],
            details: `${orig.details || ""}
${recordDetails}`,
          };

          transaction.set(getDocRef("wipList", newId), newWip);

         const specimenMeasurements =
  buildSpecimenMeasurementText(
    fid,
    m.slots.map((s) => s.sId),
    d.slotData
  );

nextProcessLogs.push({
  wip: newWip,
  operator: d.operator,
  measurements:
    unmeasured ? "수축률 미측정" : `평균수축률:${m.finalShrink}% | ${specimenMeasurements}`,
  details: d.memo || "-",
});
        });

        // ------------------------------------------
        // B. 수축률 편차로 A/B 등으로 분할되는 LOT
        // ------------------------------------------
        splitLots.forEach((lot) => {
          const groupMap = {};

          lot.slots.forEach((s) => {
            if (!groupMap[s.group]) groupMap[s.group] = [];
            groupMap[s.group].push(s);
          });

          Object.entries(groupMap).forEach(([gName, sArr]) => {
            const snap = wipSnaps[lot.wipId];
            if (!snap || sArr.length === 0) return;

            const orig = snap.data();
            const gAvg = (
              sArr.reduce((sum, s) => sum + (Number(s.shrinkVal) || 0), 0) /
              sArr.length
            ).toFixed(2);

            const newId =
              Date.now().toString() + Math.random().toString(36).substr(2, 5);
            const suffix = Object.keys(groupMap).length > 1 ? `-${gName}` : "";
            const newMixLot = `${orig.mixLot || ""}${suffix}`;
            const slotKeysStr = sArr
              .map((s) => `${getFurnaceLabel(fid)} ${getFurnaceSlotLabel(s.sId)}`)
              .join(", ");
            const totalQty = sArr.reduce(
              (sum, s) => sum + (Number(s.qty) || 0),
              0
            );

            const recordDetails =
              `[${curTime}] [수축률확정] 위치(${slotKeysStr}) | ` +
              `수축률:${gAvg}% | 분리됨(${gName}) | 담당:${d.operator}`;

            const newWip = {
              ...(Object.keys(groupMap).length > 1 ? splitPackagingIdentity({ ...orig, id: lot.wipId }) : orig),
              id: newId,
              mixLot: newMixLot,
              qty: totalQty,
              currentStep: "step6",
              shrinkageRate: gAvg,
              shrinkageStatus: "measured",
              details: `${orig.details || ""}
${recordDetails}`,
            };

            transaction.set(getDocRef("wipList", newId), newWip);

           const specimenMeasurements =
  buildSpecimenMeasurementText(
    fid,
    sArr.map((s) => s.sId),
    d.slotData
  );

nextProcessLogs.push({
  wip: newWip,
  operator: d.operator,
  measurements:
    `평균수축률:${gAvg}% | ${specimenMeasurements}`,
  details:
    `${d.memo || "-"} / 수축률 편차로 ${gName} 그룹 분할`,
});
          });
        });

        // ------------------------------------------
        // C. 수축률 측정대 초기화
        // ------------------------------------------
        const currentDesks = shrinkDoc.exists() ? shrinkDoc.data() : {};
        const waiting = [...(currentDesks[fid]?.queue || [])];
        const { queue: archivedQueue, ...archivedBatch } = d;
        transaction.set(getDocRef("shrinkArchives", d.batchId), {
          ...archivedBatch, furnaceId: fid, completedAt: curTime, kind: "completed",
          results: nextProcessLogs.map(log => ({ wipId: log.wip.id, mixLot: log.wip.mixLot, qty: log.wip.qty, shrinkageRate: log.wip.shrinkageRate, shrinkageStatus: log.wip.shrinkageStatus }))
        });
        currentDesks[fid] = waiting.length ? { ...waiting.shift(), queue: waiting } : emptyDesk();
        transaction.set(shrinkRef, currentDesks);

        // 성공한 트랜잭션 시도의 로그 목록만 바깥으로 전달합니다.
        processLogs = nextProcessLogs;
      });

      // Firestore commit 성공 이후 Google Sheets 기록.
      // 따라서 transaction 재시도가 발생해도 Sheets 중복 기록이 생기지 않습니다.
      const logResults = await Promise.allSettled(
        processLogs.map((log) =>
          logProcessToGoogleSheet(
            "step5_shrink",
            log.wip,
            log.operator,
            {
              measurements: log.measurements,
              details: log.details,
            }
          )
        )
      );

      ctx.showToast("수축률 분석 및 검수 이관 완료", "success");
      if (logResults.some(r => r.status === "rejected")) {
        setAlertModal({ isOpen: true, message: "MES 이관 및 측정 이력 저장은 완료됐지만 일부 Google Sheets 로그 전송이 실패했습니다. MES 이관을 다시 실행하지 마세요.", type: "warning" });
      }
      setLotSplitModal({
        isOpen: false,
        fid: null,
        lotsToSplit: [],
        lotsToMerge: [],
      });
    } catch (e) {
      console.error("수축률 확정/이관 오류:", e);
      setAlertModal({
        isOpen: true,
        message: `이관 중 오류가 발생했습니다.
사유: ${e.message}`,
        type: "error",
      });
    }
  };

  const handleGroupChange = (lotIndex, slotIndex, newGroup) => {
    setLotSplitModal(prev => {
      const newLots = [...prev.lotsToSplit];
      newLots[lotIndex].slots[slotIndex].group = newGroup;
      return { ...prev, lotsToSplit: newLots };
    });
  };

  const applyCustomSplit = async () => {
    await finalizeProcess(lotSplitModal.fid, lotSplitModal.lotsToMerge, lotSplitModal.lotsToSplit);
  };

  const applyMergeAll = async () => {
    const mergedLots = [...lotSplitModal.lotsToMerge];
    lotSplitModal.lotsToSplit.forEach(lot => {
      const overallAvg = (lot.slots.reduce((sum, s) => sum + s.shrinkVal, 0) / lot.slots.length).toFixed(2);
      mergedLots.push({ wipId: lot.wipId, finalShrink: overallAvg, slots: lot.slots });
    });
    await finalizeProcess(lotSplitModal.fid, mergedLots, []);
  };

  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 font-sans">
      <div className="w-full mx-auto">
        <div className="bg-white rounded-2xl shadow-lg border-b-4 border-teal-500 mb-6 overflow-hidden flex items-center p-5">
          <Calculator className="w-8 h-8 text-teal-500 mr-3" />
          <h1 className="font-black text-2xl text-slate-800 tracking-wide">수축률 측정 및 로트 분석</h1>
        </div>

        <div className="mb-4 p-3 bg-amber-50 border rounded text-sm">{saveMessage || "입력 후 저장하세요. 저장 완료 표시를 확인한 뒤 화면을 이동하세요."}</div>
        <div className="mb-4 text-sm">측정대에 없는 대기 로트: {pendingWip.filter(w => !Object.values(shrinkDesks).some(d => [d, ...(d.queue || [])].some(b => Object.values(b.slotData || {}).some(s => s.wipId === w.id)))).map(w => `${w.mixLot} (${w.qty}개)`).join(", ") || "없음"}. 누락 로트는 실측 기록과 열처리 위치 확인 후 복구가 필요합니다.</div>
        <div className="mb-4 flex flex-wrap gap-2">{pendingWip.filter(w => !Object.values(shrinkDesks).some(d => [d, ...(d.queue || [])].some(b => Object.values(b.slotData || {}).some(s => s.wipId === w.id)))).map(w => <button disabled={busy || !loaded || lotSplitModal.isOpen} key={w.id} onClick={() => recoverOrphan(w.id)} className="border rounded p-2 bg-white text-sm">{w.mixLot} 누락 작업 등록 (면적 재입력)</button>)}</div>
        <fieldset disabled={busy || !loaded || lotSplitModal.isOpen} className="grid grid-cols-1 gap-8">
          {HEAT_FURNACE_IDS.map(id => {
            const d = shrinkDesks[id] || { step: 0, slotData: {} };
            const slots = getFurnaceSlots(id, d.slotData);
            const hasData = Object.keys(d.slotData).length > 0;
            const isStep1 = d.step === 1; // 소결 전
            const isStep2 = d.step === 2; // 소결 후
            
            let cardStyle = "border-slate-300 bg-slate-50 opacity-70";
            let headerStyle = "bg-slate-500 text-white";
            let headerText = `🔒 ${getFurnaceLabel(id)} (측정 대상 없음)`;
            let phaseMessage = "전기로 가동이 완료되면 이곳으로 제품이 이관됩니다.";

            if (hasData) {
              if (isStep1) {
                cardStyle = "border-indigo-400 shadow-indigo-100 shadow-xl bg-white";
                headerStyle = "bg-indigo-600 text-white";
                headerText = `📝 ${getFurnaceLabel(id)} : 소결 전 면적 입력 중`;
                phaseMessage = "👉 소결 공정 시작 전, 각 칸의 '소결 전 면적'을 입력하고 저장하세요.";
              } else if (isStep2) {
                cardStyle = "border-orange-400 shadow-orange-100 shadow-xl bg-orange-50/30";
                headerStyle = "bg-orange-500 text-white";
                headerText = `⏳ ${getFurnaceLabel(id)} : 소결 후 면적 입력 대기`;
                phaseMessage = "👉 소결이 완료되었습니다! '소결 후 면적'을 입력하면 수축률/확대율이 계산됩니다.";
              }
            }

            return (
              <div data-testid={`shrink-${id}`} key={`${id}-${d.batchId || "legacy"}`} className={`flex flex-col border-4 rounded-2xl overflow-hidden transition-all duration-300 ${cardStyle}`}>
                <div className={`p-4 text-center font-black text-xl flex justify-center items-center ${headerStyle}`}>
                  {headerText}
                </div>

                <div className="p-3 bg-white text-sm space-y-2">
                  <div>현재 작업: {d.createdAt || d.batchId || "기존 데이터"} / 대기 {d.queue?.length || 0}건</div>
                  {(d.queue || []).map(b => <button key={b.batchId} onClick={() => selectBatch(id, b.batchId)} className="block border rounded p-2 w-full text-left">작업 선택: {b.createdAt || b.batchId} · {b.step === 2 ? "소결 후 측정 대기" : "소결 전 입력"} · {[...new Set(Object.values(b.slotData || {}).map(s => s.mixLot))].join(", ")}</button>)}
                  {Boolean(d.stageIssues?.length) && <div className="border border-amber-300 rounded p-3 bg-amber-50 text-amber-900">
                    <div className="font-bold">입력값 저장됨 · 공정 확인 필요 {d.stageIssues.length}개</div>
                    <div className="mt-1">아래 슬롯은 최종 이관 전에 실물 LOT와 대조하세요. 혼재 데이터 분리는 원본과 입력 면적을 백업하고 해당 슬롯을 측정대에서 제외합니다.</div>
                    {d.stageIssues.map(issue => <div key={issue.slotId} className="mt-2 font-bold">{getFurnaceLabel(id)} {slots.find(s => s.id === issue.slotId)?.label || issue.slotId} · {issue.mixLot || "LOT 미지정"} · {issue.reason}</div>)}
                  </div>}
                  <button onClick={() => isolateStale(id)} className="border rounded p-2 text-red-700">혼재 데이터 분리 (원본 백업)</button>
                  {hasData && <button onClick={() => guarded(() => saveDesk(id))} className="border rounded p-2 ml-2 text-blue-700">입력 저장</button>}
                  <div>저장시각: {d.savedAt || "미확인"} · {dirty.current[id] ? "미저장 변경 있음" : "저장된 데이터"}</div>
                </div>
                <div className="flex flex-col flex-grow p-4 sm:p-5">
                  {hasData && id === "lab" && <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3">
                    <p className="text-sm text-amber-900 mb-2">실험로는 측정값 없이 검수로 이관할 수 있습니다. 수축률은 ‘미측정’으로 기록합니다.</p>
                    <button onClick={() => skipMeasurements(id)} className="w-full rounded-lg bg-amber-700 text-white font-bold p-3">수축률 미측정으로 검수 이관</button>
                  </div>}
                  {hasData && <div className={`text-center font-bold mb-4 text-sm py-2.5 rounded-lg border shadow-sm ${isStep1 ? 'text-indigo-800 bg-indigo-50 border-indigo-200' : 'text-orange-800 bg-orange-50 border-orange-200'}`}>{phaseMessage}</div>}
                  
                  {/* 12칸 그리드 (기존 레이아웃 복원 & 불량 칸 제거) */}
                  <div className={`grid ${id === "lab" ? "grid-cols-1 max-w-2xl w-full" : "grid-cols-2"} gap-2 sm:gap-3 p-3 sm:p-4 rounded-xl border-4 mb-auto ${hasData ? 'bg-slate-100 border-slate-300' : 'bg-slate-200 border-slate-300'}`}>
                    {slots.map(slot => {
                      const sData = d.slotData[slot.id];
                      const isEmpty = !sData;

                      if (isEmpty) {
                        return (
                          <div key={slot.id} className="border-2 border-dashed border-slate-300 rounded-xl p-2 min-h-[60px] flex items-center justify-center bg-white/50">
                           <span className="text-xs text-slate-400 font-bold">
  {getFurnaceLabel(id)} · {slot.label} (비어있음)
</span>
                          </div>
                        );
                      }

                      const slotBorder = isStep1 ? 'border-indigo-300' : 'border-orange-300';
                      const titleBg = isStep1 ? 'bg-indigo-50 text-indigo-700' : 'bg-orange-50 text-orange-700';

                      return (
                        <div data-testid={`measurement-${sData.wipId}`} key={slot.id} className={`relative border-2 rounded-xl p-3 flex flex-col justify-start bg-white shadow-sm transition-all ${slotBorder}`}>
                          
                         <div className="flex justify-between items-center mb-3">
  <div className="flex items-center gap-2">
    <span className="px-2 py-1 rounded text-xs font-black bg-slate-800 text-white">
      {getFurnaceLabel(id)}
    </span>

    <span className={`px-2 py-1 rounded text-xs font-black ${titleBg}`}>
      {slot.label}
    </span>

    <span className="text-xs font-bold text-slate-500">
      수량: {sData.qty}개
    </span>
  </div>
</div>

<div className="text-center mb-3">
                            <div className="text-[10px] text-slate-400 font-bold bg-slate-100 inline-block px-2 py-0.5 rounded-full mb-1">{sData.mixLot}</div>
                            <div className="font-black text-slate-800 text-lg">{getProductLabel(sData.type)} {sData.height}T</div>
                          </div>

                          {id === "lab" && <label className="flex items-center gap-2 text-sm font-bold text-amber-800 mb-3"><input aria-label={`${sData.mixLot} 수축률 미측정`} type="checkbox" checked={Boolean(sData.skipMeasurement)} onChange={e => updateDesk(id, { ...d, slotData: { ...d.slotData, [slot.id]: { ...sData, skipMeasurement: e.target.checked } } })} />이 로트는 수축률 미측정</label>}
                          {!isUnmeasuredSlot(id, sData) && <div className="flex flex-col gap-2 w-full mt-auto">
                            {/* 헤더 부분 */}
                            <div className={`grid ${id === "lab" ? "grid-cols-[minmax(0,1fr)_minmax(0,1fr)_70px]" : "grid-cols-[110px_minmax(0,1fr)_minmax(0,1fr)_70px]"} gap-2 text-[10px] font-bold text-slate-500 text-center mb-1`}>
  {id !== "lab" && <div>시편 위치</div>}
  <div>소결 전 면적</div>
  <div>소결 후 면적</div>
  <div>수축률</div>
</div>
                    {sData.measurements.map((m, idx) => (
  <div
    key={idx}
    className={`relative grid ${id === "lab" ? "grid-cols-[minmax(0,1fr)_minmax(0,1fr)_70px]" : "grid-cols-[110px_minmax(0,1fr)_minmax(0,1fr)_70px]"} items-center gap-2 w-full animate-fade-in`}
  >
    {isStep1 && sData.measurements.length > 1 && (
      <button
        onClick={() => removeMeasurement(id, slot.id, idx)}
        className="absolute -left-2 -top-2 bg-white text-slate-400 hover:text-red-500 rounded-full w-5 h-5 flex items-center justify-center border shadow-sm text-xs font-black z-10"
      >
        ✕
      </button>
    )}

    {isStep1 ? (
      <>
        {id !== "lab" && <select
          value={m.position || ""}
          onChange={(e) =>
            handleAreaInput(
              id,
              slot.id,
              idx,
              "position",
              e.target.value
            )
          }
          className="w-full min-w-0 border border-indigo-300 rounded p-1.5 text-[11px] font-black text-indigo-800 bg-white outline-none focus:border-indigo-500"
        >
          <option value="">위치 선택</option>
          <option value="문쪽">문쪽</option>
          <option value="안쪽">안쪽</option>
          <option value="왼쪽">왼쪽</option>
          <option value="오른쪽">오른쪽</option>
          <option value="가운데">가운데</option>
        </select>}

        <ShrinkInput
          type="number"
          value={m.preArea}
          onChange={(val) =>
            handleAreaInput(
              id,
              slot.id,
              idx,
              "preArea",
              val
            )
          }
          placeholder="입력"
          className="w-full min-w-0 text-[11px] text-center border border-indigo-300 rounded p-1.5 font-black focus:outline-none focus:border-indigo-500 text-indigo-900"
        />

        <div className="w-full min-w-0 bg-slate-100 border border-slate-200 rounded p-1.5 text-center text-[10px] font-bold text-slate-400">
          대기
        </div>

        <div className="w-full min-w-0 bg-slate-50 border border-slate-200 rounded p-1.5 text-center text-[10px] font-black text-slate-400">
          -
        </div>
      </>
    ) : (
      <>
        {id !== "lab" && <select
          value={m.position || ""}
          disabled
          className="w-full min-w-0 border border-slate-200 rounded p-1.5 text-[11px] font-black text-slate-600 bg-slate-100"
        >
          <option value="">미지정</option>
          <option value="문쪽">문쪽</option>
          <option value="안쪽">안쪽</option>
          <option value="왼쪽">왼쪽</option>
          <option value="오른쪽">오른쪽</option>
          <option value="가운데">가운데</option>
        </select>}

        <div className="w-full min-w-0 bg-slate-100 border border-slate-200 rounded p-1.5 text-center text-[11px] font-bold text-slate-500">
          {m.preArea}
        </div>

        <ShrinkInput
          type="number"
          value={m.postArea}
          onChange={(val) =>
            handleAreaInput(
              id,
              slot.id,
              idx,
              "postArea",
              val
            )
          }
          placeholder="입력"
          className="w-full min-w-0 text-[11px] text-center border border-orange-400 rounded p-1.5 font-black focus:outline-none focus:border-orange-600 text-orange-900 bg-white"
        />

        <div className="w-full min-w-0 bg-teal-50 border border-teal-200 rounded p-1.5 text-center text-[10px] font-black text-teal-700">
          {m.calcShrink ? `${m.calcShrink}` : "-"}
        </div>
      </>
    )}
  </div>
))}
                            {isStep1 && sData.measurements.length < 5 && <button onClick={() => addMeasurement(id, slot.id)} className="w-full border border-dashed border-slate-300 rounded py-1.5 text-[10px] font-bold text-slate-500 hover:bg-slate-100 transition-colors mt-1">+ 측정 추가</button>}
                          </div>}
                        </div>
                      );
                    })}
                  </div>

                  {hasData && (
                    <div className="mt-4 pt-4 border-t-2 border-dashed border-slate-200">
                      <div className="flex gap-3 mb-4">
                        <div className="w-full">
                          <label className="block text-xs font-bold text-slate-500 mb-1">담당 작업자</label>
                          <ShrinkInput type="text" placeholder="성명 입력" value={d.operator} onChange={(val) => handleDeskInfo(id, 'operator', val)} className="w-full border-2 border-slate-200 p-2.5 rounded-xl text-center font-bold text-slate-800 focus:border-teal-400 outline-none" />
                        </div>
                      </div>

                      {isStep1 && (
                        <button onClick={() => guarded(() => confirmPreSintering(id))} className="w-full py-4 rounded-xl font-black text-lg shadow-md bg-indigo-600 hover:bg-indigo-700 text-white transition-transform active:scale-95">
                          [1단계] 소결 전 면적 임시저장 및 잠금
                        </button>
                      )}
                      
                      {isStep2 && (
                        <div className="flex flex-col gap-2">
                          <button onClick={() => guarded(() => analyzeAndSaveLots(id))} className="w-full py-4 rounded-xl font-black text-lg shadow-md bg-orange-500 hover:bg-orange-600 text-white transition-transform active:scale-95">
                            [2단계] 수축률 분석 및 결과 확정
                          </button>
                          <button onClick={() => guarded(() => unlockPreSintering(id))} className="w-full py-2.5 rounded-xl font-bold text-sm bg-slate-100 text-slate-500 hover:bg-slate-200 hover:text-slate-700 border border-slate-300 transition-colors">
                            🔓 소결 전 면적 수정하기 (잠금 해제)
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </fieldset>
      </div>

      {alertModal.isOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-2xl max-w-sm w-full transform transition-all border-t-8 border-teal-500">
            <h3 className={`text-xl font-black mb-4 flex items-center gap-2 ${alertModal.type === 'success' ? 'text-teal-600' : 'text-indigo-800'}`}>{alertModal.type === 'success' ? '🎉 성공' : '🔔 알림'}</h3>
            <p className="text-slate-600 font-bold mb-8 leading-relaxed whitespace-pre-line text-lg">{alertModal.message}</p>
            <button onClick={() => setAlertModal({ isOpen: false, message: '', type: 'info' })} className="w-full text-white py-3 sm:py-4 rounded-xl font-black text-lg transition-colors outline-none bg-teal-600 hover:bg-teal-700">확인</button>
          </div>
        </div>
      )}

      {lotSplitModal.isOpen && (
        <div className="fixed inset-0 bg-slate-900/70 backdrop-blur-md flex items-center justify-center z-50 p-4">
          <div className="bg-white p-6 sm:p-8 rounded-3xl shadow-2xl max-w-2xl w-full transform transition-all border-4 border-rose-100 flex flex-col max-h-[90vh]">
            <h3 className="text-2xl font-black text-rose-600 mb-4 flex items-center gap-2">🚨 수축률 편차 감지 (0.3% 초과)</h3>
            <div className="text-slate-700 font-medium mb-4 text-sm sm:text-base leading-relaxed">위치 간 수축률 편차가 0.3%를 초과합니다. 같은 로트로 묶을 그룹(A, B, C...)을 직접 지정해 주세요. 지정된 그룹별로 평균 수축률이 산출되며 로트가 분리됩니다.</div>
            
            <div className="overflow-y-auto mb-6 pr-2 space-y-3">
              {lotSplitModal.lotsToSplit?.map((lot, wIdx) => (
                <div key={wIdx} className="mb-6 bg-rose-50 border border-rose-200 rounded-xl p-4">
                  <h4 className="font-black text-rose-800 mb-3 border-b border-rose-200 pb-2">품번: {lot.baseMixLot}</h4>
                  <div className="flex flex-col gap-2">
                    {lot.slots?.map((s, sIdx) => {
                      const slotLabel = getFurnaceSlotLabel(s.sId);
                      return (
                        <div key={sIdx} className="flex justify-between items-center bg-white p-3 rounded-lg border border-rose-100 shadow-sm">
                          <div className="flex items-center gap-3">
                            <span className="font-black text-slate-700 bg-white border border-slate-300 px-2 py-1 rounded text-xs">{getFurnaceLabel(lotSplitModal.fid)} {slotLabel}</span>
                            <span className="text-sm font-bold text-slate-700">수축률: <span className="text-rose-600 text-lg">{s.shrinkVal}%</span></span>
                          </div>
                          <div className="flex items-center gap-2">
                            <label className="text-xs font-bold text-slate-500">그룹 지정:</label>
                            <select value={s.group} onChange={(e) => handleGroupChange(wIdx, sIdx, e.target.value)} className="border-2 border-slate-300 rounded p-1.5 text-sm font-black text-slate-800 focus:outline-none focus:border-rose-400 bg-white cursor-pointer">
                              <option value="A">Group A</option><option value="B">Group B</option><option value="C">Group C</option><option value="D">Group D</option><option value="E">Group E</option>
                            </select>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-col gap-3 mt-auto">
              <button onClick={() => guarded(applyCustomSplit)} className="w-full bg-rose-500 hover:bg-rose-600 text-white py-4 rounded-xl font-black text-lg shadow-lg shadow-rose-200 outline-none">지정한 그룹으로 로트 분리 확정</button>
              <button onClick={() => guarded(applyMergeAll)} className="w-full bg-slate-100 hover:bg-slate-200 text-slate-700 py-4 rounded-xl font-black text-lg outline-none border border-slate-300">무시하고 하나의 로트로 통합 (전체 평균)</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
// ==========================================
// Step 6: Inspection & Machining
// ==========================================
function Step6Inspection({ wipList, ctx }) {
  const pendingWip = wipList.filter((w) => w.currentStep === "step6");
  const [formData, setFormData] = useState({});
  const [dimensionWarning, setDimensionWarning] = useState(null);
  const handleDataChange = (id, field, val) => setFormData((prev) => ({ ...prev, [id]: { ...(prev[id] || {}), [field]: val } }));

  const moveNext = async (id, acknowledgedMissing = "") => {
    const w = pendingWip.find((item) => item.id === id);
    if (!w) {
      setDimensionWarning(null);
      return ctx.showToast("검수 대상의 공정이 변경되었습니다. 최신 상태를 확인해주세요.", "error");
    }
    const data = formData[id] || {};
    if (!data.operator) return ctx.showToast("작업자 성명을 입력해주세요.", "error");

    const defectQty = Number(data.defects || 0);
    if (!Number.isInteger(defectQty) || defectQty < 0) return ctx.showToast("불량 수량은 0 이상의 정수로 입력해주세요.", "error");
    const defectStr = defectQty > 0 ? ` [불량 ${defectQty}개: ${data.defectReason || "사유미상"}]` : "";

    const measuredAt = getKST();
    const preMachiningOuterDia = String(data.preMachiningOuterDia || "").trim();
    const preMachiningHeight = String(data.preMachiningHeight || "").trim();
    const missing = [
      ...(!preMachiningOuterDia ? ["가공 전 외경"] : []),
      ...(!preMachiningHeight ? ["가공 전 높이"] : []),
    ].join(", ");
    if (!w.isExperimental && missing && missing !== acknowledgedMissing) {
      setDimensionWarning({ id, missing });
      return;
    }
    setDimensionWarning(null);
    const preDimensionText =
      preMachiningOuterDia || preMachiningHeight
        ? `가공 전 외경:${preMachiningOuterDia || "미입력"}mm | 가공 전 높이:${preMachiningHeight || "미입력"}mm`
        : "가공 전 치수:미입력";
    const postDimensionText =
      `가공 후 내경:${data.innerDia || 0} | 외경:${data.outerDia || 0} | 턱:${data.stepH || 0} | 높이:${data.prodH || 0}`;
    const dimensionText = `${preDimensionText} | ${postDimensionText}`;

    try {
      const completed = await runTransaction(db, async transaction => {
        const wipRef = getDocRef("wipList", id);
        const snap = await transaction.get(wipRef);
        if (!snap.exists()) throw new Error("검수 대상 로트가 없습니다.");
        const live = snap.data();
        const liveQty = Number(live.qty);
        if (live.currentStep !== "step6" || !Number.isInteger(liveQty) || liveQty !== Number(w.qty) || Boolean(live.isExperimental) !== Boolean(w.isExperimental)) {
          throw new Error("검수 대상의 공정 또는 수량이 변경되었습니다. 최신 상태를 확인해주세요.");
        }
        if (!Number.isInteger(defectQty) || defectQty < 0 || defectQty > liveQty) {
          throw new Error("불량 수량을 현재 수량 이내의 정수로 입력해주세요.");
        }
        const update = {
        qty: liveQty - defectQty,
        currentStep: "step7",
        preMachiningDimensions: {
          outerDia: preMachiningOuterDia,
          height: preMachiningHeight,
          measuredAt,
          operator: data.operator,
        },
        postMachiningDimensions: {
          innerDia: String(data.innerDia || "").trim(),
          outerDia: String(data.outerDia || "").trim(),
          stepH: String(data.stepH || "").trim(),
          height: String(data.prodH || "").trim(),
          measuredAt,
          operator: data.operator,
        },
        details: `${live.details || ""}\n[${measuredAt}] [검수/가공] ${dimensionText} | 담당:${data.operator}${defectStr}${data.memo ? ` | 메모:${data.memo}` : ""}`,
        };
        transaction.update(wipRef, update);
        return { ...live, ...update, id };
      });
      ctx.showToast("검수 완료", "success");
      logProcessToGoogleSheet("step6", completed, data.operator, { defects: defectQty, defectReason: data.defectReason || "-", measurements: dimensionText, details: data.memo || "검수완료" });
    } catch (err) { ctx.showToast(err?.message || "오류 발생", "error"); }
  };

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
      <div className="bg-slate-50 px-6 py-4 border-b border-slate-200 flex justify-between items-center">
        <h3 className="text-lg font-black text-slate-800 flex items-center"><Microscope className="w-5 h-5 mr-2 text-indigo-600" /> 검수 및 가공 현황</h3>
        <span className="text-xs font-bold text-slate-500 bg-white px-3 py-1 rounded-full border">대기: {pendingWip.length}건</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left border-collapse table-fixed">
          <thead>
           <tr className="text-[11px] uppercase tracking-wider text-slate-500 bg-slate-50/50">
              <th className="p-4 font-bold border-b w-40 whitespace-nowrap">로트 / 제품명</th>
              <th className="p-4 font-bold border-b w-20 whitespace-nowrap">현재수량</th>
              <th className="p-4 font-bold border-b text-center w-56 whitespace-nowrap">가공 전 치수 (외경 / 높이)</th>
              <th className="p-4 font-bold border-b text-center w-64 whitespace-nowrap">가공 후 치수 (내경 / 외경 / 턱 / 높이)</th>
              <th className="p-4 font-bold border-b w-32 whitespace-nowrap">불량 관리</th>
              <th className="p-4 font-bold border-b w-28 whitespace-nowrap">담당자</th>
              <th className="p-4 font-bold border-b min-w-[150px]">메모</th>
              <th className="p-4 font-bold border-b text-center w-24 whitespace-nowrap">작업</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {pendingWip.length === 0 ? (
              <tr><td colSpan="8" className="text-center py-20 text-slate-400 font-medium">현재 검수 대기 중인 물량이 없습니다.</td></tr>
            ) : (
              pendingWip.map((wip) => {
                const data = formData[wip.id] || {};
                return (
                  <tr key={wip.id} className="hover:bg-slate-50/50 transition-colors">
                    <td className="p-4">
                      <div className="text-[10px] font-mono font-bold text-indigo-600 mb-1">{wip.mixLot}</div>
                      <div className="font-black text-slate-800">{getProductLabel(wip.type)} {wip.height}T</div>
                      {wip.shrinkageStatus === "not_measured" && <div className="text-xs font-bold text-amber-700 mt-1">실험로 · 수축률 미측정</div>}
                    </td>
                    <td className="p-4 font-black text-blue-600 text-lg">{wip.qty}</td>
                    <td className="p-4">
                      <div className="grid grid-cols-2 gap-2 w-48 mx-auto">
                        <label className="flex flex-col gap-1 text-[9px] font-bold text-slate-500">
                          <span>외경 (mm)</span>
                          <input
                            type="number"
                            inputMode="decimal"
                            step="0.01"
                            value={data.preMachiningOuterDia || ""}
                            onChange={(e) => handleDataChange(wip.id, "preMachiningOuterDia", e.target.value)}
                            className="w-full px-2 py-1.5 text-xs font-black text-center border rounded bg-white focus:border-indigo-400 outline-none"
                            placeholder="입력"
                          />
                        </label>
                        <label className="flex flex-col gap-1 text-[9px] font-bold text-slate-500">
                          <span>높이 (mm)</span>
                          <input
                            type="number"
                            inputMode="decimal"
                            step="0.01"
                            value={data.preMachiningHeight || ""}
                            onChange={(e) => handleDataChange(wip.id, "preMachiningHeight", e.target.value)}
                            className="w-full px-2 py-1.5 text-xs font-black text-center border rounded bg-white focus:border-indigo-400 outline-none"
                            placeholder="입력"
                          />
                        </label>
                      </div>
                      <div className="mt-1 text-[9px] text-slate-400 text-center">{wip.isExperimental ? "미입력 가능" : "미입력 시 완료 전 확인"}</div>
                    </td>
                    <td className="p-4">
                      <div className="grid grid-cols-2 gap-1.5 w-52 mx-auto">
                        <div className="relative"><span className="absolute left-1 top-0.5 text-[8px] text-slate-400 font-bold">내</span><input type="text" value={data.innerDia || ""} onChange={(e) => handleDataChange(wip.id, "innerDia", e.target.value)} className="w-full pl-4 pr-1 py-1 text-[11px] font-bold border rounded bg-white" placeholder="0.0" /></div>
                        <div className="relative"><span className="absolute left-1 top-0.5 text-[8px] text-slate-400 font-bold">외</span><input type="text" value={data.outerDia || ""} onChange={(e) => handleDataChange(wip.id, "outerDia", e.target.value)} className="w-full pl-4 pr-1 py-1 text-[11px] font-bold border rounded bg-white" placeholder="0.0" /></div>
                        <div className="relative"><span className="absolute left-1 top-0.5 text-[8px] text-slate-400 font-bold">턱</span><input type="text" value={data.stepH || ""} onChange={(e) => handleDataChange(wip.id, "stepH", e.target.value)} className="w-full pl-4 pr-1 py-1 text-[11px] font-bold border rounded bg-white" placeholder="0.0" /></div>
                        <div className="relative"><span className="absolute left-1 top-0.5 text-[8px] text-slate-400 font-bold">높</span><input type="text" value={data.prodH || ""} onChange={(e) => handleDataChange(wip.id, "prodH", e.target.value)} className="w-full pl-4 pr-1 py-1 text-[11px] font-bold border rounded bg-white" placeholder="0.0" /></div>
                      </div>
                    </td>
                    <td className="p-4">
                      <div className="flex flex-col gap-1 w-28">
                        <input type="number" onChange={(e) => handleDataChange(wip.id, "defects", e.target.value)} className="w-full border p-1.5 text-xs rounded text-red-600 font-bold border-red-100" placeholder="불량수" />
                        <input type="text" onChange={(e) => handleDataChange(wip.id, "defectReason", e.target.value)} className="w-full border p-1.5 text-[10px] rounded" placeholder="사유" />
                      </div>
                    </td>
                    <td className="p-4"><input type="text" onChange={(e) => handleDataChange(wip.id, "operator", e.target.value)} className="w-20 border p-1.5 text-xs rounded font-bold focus:border-indigo-400 outline-none" placeholder="성명" /></td>
                    <td className="p-4"><input type="text" onChange={(e) => handleDataChange(wip.id, "memo", e.target.value)} className="w-full border p-1.5 text-xs rounded focus:border-indigo-400 outline-none" placeholder="특이사항 입력" /></td>
                    <td className="p-4 text-center"><button onClick={() => moveNext(wip.id)} className="bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2 rounded-lg text-xs font-black shadow-sm transition-transform active:scale-95">완료</button>
                      {dimensionWarning?.id === wip.id && (
                        <div role="alert" className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                          <p className="font-bold">가공 전 치수 누락: {dimensionWarning.missing}</p>
                          <p className="mt-1">치수를 입력하거나, 빈 상태로 검수를 완료할지 확인해주세요.</p>
                          <div className="mt-3 flex flex-wrap gap-2">
                            <button type="button" autoFocus onClick={() => setDimensionWarning(null)} className="rounded bg-indigo-600 px-3 py-2 text-xs font-bold text-white">돌아가서 입력</button>
                            <button type="button" onClick={() => moveNext(dimensionWarning.id, dimensionWarning.missing)} className="rounded border border-amber-400 bg-white px-3 py-2 text-xs font-bold">미입력 상태로 완료</button>
                          </div>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ==========================================
// Step 7: Drying Room
// ==========================================
function Step7Drying({ wipList, dryingRoom: room, ctx }) {
  const pendingWip = wipList.filter((w) => w.currentStep === "step7");
  const dryingWip = wipList.filter((w) => w.currentStep === "step7_drying");

  const handleRoomConfig = async (field, val) => {
    try { await setDoc(getDocRef("equipment", "dryingRoom"), { [field]: val }, { merge: true }); }
    catch (e) { ctx.showToast("건조실 설정 저장에 실패했습니다. 다시 입력해주세요.", "error"); }
  };

  const handleStartDrying = async (wipId) => {
    if (!room?.operator) return ctx.showToast("건조실 담당자를 입력하세요.", "error");
    try {
      await runTransaction(db, async transaction => {
        const wipRef = getDocRef("wipList", wipId);
        const snap = await transaction.get(wipRef);
        if (!snap.exists() || snap.data().currentStep !== "step7") {
          throw new Error("건조 대상의 공정이 변경되었습니다. 최신 상태를 확인해주세요.");
        }
        transaction.update(wipRef, { currentStep: "step7_drying" });
      });
      ctx.showToast("건조 시작", "success");
    } catch (e) { ctx.showToast(e?.message || "오류 발생", "error"); }
  };

  const handleCompData = async (id, field, val) => {
    try {
      await runTransaction(db, async transaction => {
        const snap = await transaction.get(getDocRef("wipList", id));
        if (!snap.exists() || snap.data().currentStep !== "step7_drying") {
          throw new Error("이미 건조가 완료되었거나 공정이 변경되었습니다. 최신 상태를 확인해주세요.");
        }
        transaction.set(getDocRef("equipment", "dryingRoom"), { completionData: { [id]: { [field]: val } } }, { merge: true });
      });
    } catch (e) { ctx.showToast(e?.message || "건조 입력 저장에 실패했습니다.", "error"); }
  };

  const handleCompleteItem = async (targetId) => {
    const w = wipList.find((i) => i.id === targetId);
    if (!w) return;

    const cData = room?.completionData?.[targetId] || {};
    const def = Number(cData.defects || 0);
    const remainQty = w.qty - def;

    if (!Number.isInteger(def) || def < 0 || remainQty < 0) return ctx.showToast("불량 수량은 현재 수량 이내의 정수로 입력해주세요.", "error");
    const defStr = def > 0 ? ` [불량 ${def}개: ${cData.reason || "사유미상"}]` : "";
    const memoStr = cData.specialNote ? ` [메모: ${cData.specialNote}]` : "";
    const now = getKST();
    const recordDetails = `[${now}] [건조] 온도:${room?.temp || 60}°C | 습도:${room?.humidity || 20}% | 담당:${room?.operator || "미상"}${defStr}${memoStr}`;

    try {
      // Commit the counter, final LOT, manufacturing date and transfer together.
      const completed = await runTransaction(db, async transaction => {
        const wipRef = getDocRef("wipList", targetId);
        const roomRef = getDocRef("equipment", "dryingRoom");
        const snap = await transaction.get(wipRef);
        const roomSnap = await transaction.get(roomRef);
        if (!snap.exists()) throw new Error("건조 대상 로트가 없습니다.");
        const live = snap.data();
        const liveRoom = roomSnap.exists() ? roomSnap.data() : {};
        if (live.currentStep !== "step7_drying" || !Number.isInteger(Number(live.qty)) || Number(live.qty) !== Number(w.qty)) {
          throw new Error("건조 대상의 공정 또는 수량이 변경되었습니다. 최신 상태를 확인해주세요.");
        }
        const liveData = liveRoom.completionData?.[targetId] || {};
        if (["temp", "humidity", "operator"].some(key => String(liveRoom[key] ?? "") !== String(room?.[key] ?? "")) ||
            ["defects", "reason", "specialNote"].some(key => String(liveData[key] ?? "") !== String(cData[key] ?? ""))) {
          throw new Error("건조 조건 또는 완료 입력이 변경되었습니다. 최신 내용을 확인한 뒤 다시 완료해주세요.");
        }
        if (!liveRoom.operator) throw new Error("건조실 담당자를 입력하세요.");
        const assignment = await prepareDryHandoffLot({ transaction, getDocRef, wip: live, remainQty, now });
        const issueDetails = assignment
          ? `\n[${now}] [제조완료·포장이관] ${assignment.lot} | 제조일:${assignment.wipUpdate.packLotManufacturingDate}`
          : "";
        const update = { qty: remainQty, currentStep: "step8", ...assignment?.wipUpdate,
          details: `${live.details || ""}\n${recordDetails}${issueDetails}` };
        if (assignment?.counter) transaction.set(assignment.counter.ref, assignment.counter.data, { merge: true });
        const remainingData = { ...(liveRoom.completionData || {}) };
        delete remainingData[targetId];
        transaction.update(wipRef, update);
        transaction.update(roomRef, { completionData: remainingData });
        return { ...live, ...update, id: targetId };
      });
      ctx.showToast("건조 완료 및 포장 이관", "success");
      logProcessToGoogleSheet("step7", completed, room?.operator, { defects: def, defectReason: cData.reason || "-", conditions: `온도:${room?.temp || 60}°C, 습도:${room?.humidity || 20}%`, details: cData.specialNote || "-" });
    } catch (err) { ctx.showToast(err?.message || "오류 발생", "error"); }
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
      <div className="bg-white border p-6 rounded-xl shadow-sm">
        <h3 className="font-bold text-lg mb-4 flex items-center"><Wind className="w-5 h-5 mr-2 text-cyan-500" /> 건조실 설정 및 대기열</h3>
        <div className="grid grid-cols-2 gap-2 mb-3">
          <div className="space-y-1"><label className="text-[10px] font-bold text-slate-400 ml-1">온도 (°C)</label><SyncInput type="text" value={room?.temp || ""} onChange={(val) => handleRoomConfig("temp", val)} className="border p-2 w-full rounded text-sm font-bold text-red-500 outline-none" /></div>
          <div className="space-y-1"><label className="text-[10px] font-bold text-slate-400 ml-1">습도 (%)</label><SyncInput type="text" value={room?.humidity || ""} onChange={(val) => handleRoomConfig("humidity", val)} className="border p-2 w-full rounded text-sm font-bold text-blue-500 outline-none" /></div>
        </div>
        <div className="space-y-1 mb-6"><label className="text-[10px] font-bold text-slate-400 ml-1">담당 작업자</label><SyncInput type="text" placeholder="성명 입력" value={room?.operator || ""} onChange={(val) => handleRoomConfig("operator", val)} className="border p-2 w-full rounded text-sm font-bold outline-none" /></div>
        <div className="space-y-2">
          {pendingWip.length === 0 && <div className="text-slate-400 text-sm text-center py-8 border border-dashed rounded-lg">대기 중인 물량이 없습니다.</div>}
          {pendingWip.map((w) => (
            <div key={w.id} className="border p-3 rounded-lg flex justify-between items-center bg-slate-50 border-slate-200">
              <div><div className="text-[10px] font-mono font-bold text-indigo-600">{w.mixLot}</div><div className="text-sm font-black">{getProductLabel(w.type)} {w.height}T<span className="text-slate-400 ml-1">({w.qty}개)</span></div></div>
              <button onClick={() => handleStartDrying(w.id)} className="bg-slate-800 text-white px-4 py-2 text-xs rounded-lg font-bold">건조 시작</button>
            </div>
          ))}
        </div>
      </div>
      <div className="bg-white border p-6 rounded-xl shadow-sm">
        <h3 className="font-bold text-lg mb-4 flex items-center"><Droplets className="w-5 h-5 mr-2 text-blue-500" /> 건조실 내부 (진행 중)</h3>
        <div className="space-y-4">
          {dryingWip.length === 0 && <div className="text-slate-400 text-sm text-center py-16 border border-dashed rounded-lg bg-slate-50">현재 건조 중인 물량이 없습니다.</div>}
          {dryingWip.map((w) => {
            const cData = room?.completionData?.[w.id] || {};
            return (
              <div key={w.id} className="border-2 border-cyan-100 p-4 rounded-xl bg-cyan-50/30">
                <div className="flex justify-between items-start mb-3">
                  <div><div className="text-[10px] font-mono font-bold text-cyan-700">{w.mixLot}</div><div className="font-black text-slate-800">{getProductLabel(w.type)} {w.height}T<span className="text-cyan-600 ml-1">({w.qty}개)</span></div></div>
                </div>
                <div className="grid grid-cols-2 gap-2 mb-2">
                  <SyncInput type="number" placeholder="불량 수량" value={cData.defects || ""} onChange={(val) => handleCompData(w.id, "defects", val)} className="border border-red-200 p-2 text-xs rounded bg-white text-red-600 font-bold" />
                  <SyncInput type="text" placeholder="불량 사유" value={cData.reason || ""} onChange={(val) => handleCompData(w.id, "reason", val)} className="border border-slate-200 p-2 text-xs rounded bg-white" />
                </div>
                <div className="flex gap-2">
                  <SyncInput type="text" placeholder="메모" value={cData.specialNote || ""} onChange={(val) => handleCompData(w.id, "specialNote", val)} className="border border-slate-200 p-2 text-xs flex-1 rounded bg-white" />
                  <button onClick={() => handleCompleteItem(w.id)} className="bg-cyan-600 text-white px-4 py-2 rounded-lg text-xs font-black shadow-md">건조 완료</button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ==========================================
// Step 8: Packaging
// ==========================================
function Step8Packaging({ wipList, orderList, ctx }) {
  const pendingWip = wipList.filter(
    (w) => w.currentStep === "step8"
  );

  const [formData, setFormData] = useState({});
  const [printedStatus, setPrintedStatus] = useState({});
  const printingRef = useRef(new Set());
  const [printing, setPrinting] = useState({});
  const [labelPreview, setLabelPreview] = useState(null);

  const handleDataChange = (id, field, val) =>
    setFormData((prev) => ({
      ...prev,
      [id]: {
        ...(prev[id] || {}),
        [field]: val,
      },
    }));

  // ==========================================
  // 포장 완료
  // mixLot은 절대 변경하지 않음
  // ==========================================
  const moveNext = async (wipId) => {
    const data = formData[wipId] || {};
    const wip = wipList.find(
      (w) => w.id === wipId
    );

    if (
      !data.operator ||
      getPrintableShrinkage(wip) === null
    ) {
      return ctx.showToast(
        "작업자 성명 입력 혹은 열처리 단계 수축률 데이터가 필요합니다.",
        "error"
      );
    }

    const defectQty =
      Number(data.defects || 0);

    if (
      !Number.isInteger(defectQty) || !Number.isInteger(Number(wip.qty)) ||
      defectQty < 0 || defectQty >= Number(wip.qty)
    ) {
      return ctx.showToast(
        "불량 수량을 확인해주세요.",
        "error"
      );
    }

    // 라벨 발행 전 포장완료 방지
    const isPrinted =
      Boolean(wip.labelPrintedAt) ||
      Boolean(printedStatus[wipId]);

    if (!isPrinted) {
      return ctx.showToast(
        "먼저 라벨을 출력한 후 포장완료를 눌러주세요.",
        "error"
      );
    }

    const defectStr =
      defectQty > 0
        ? ` [불량 ${defectQty}개: ${
            data.defectReason || "사유미상"
          }]`
        : "";

    let completedPackLot =
  getPackagingLot(wip);

    let finalQty =
      Math.max(
        0,
        Number(wip.qty) - defectQty
      );

   try {
  await runTransaction(
        db,
        async (transaction) => {
          const wipRef =
            getDocRef(
              "wipList",
              wipId
            );

          const snap =
            await transaction.get(wipRef);

          if (!snap.exists()) {
            throw new Error(
              "포장 대상 LOT가 존재하지 않습니다."
            );
          }

          const live = snap.data();

          if (
            live.currentStep !== "step8"
          ) {
            throw new Error(
              "이미 다른 작업자가 처리한 제품입니다."
            );
          }

          const liveQty =
            Number(live.qty) || 0;

          if (!Number.isInteger(liveQty) || defectQty >= liveQty || getPrintableShrinkage(live) === null) {
            throw new Error(
              `현재 최신 수량은 ${liveQty}EA입니다. 불량 수량을 다시 확인해주세요.`
            );
          }

         completedPackLot =
  getPackagingLot(live);
          if (!completedPackLot) throw new Error("확정된 라벨 LOT가 없습니다. 먼저 라벨을 출력해주세요.");
          assertPackagingLotMatchesLabel(live, getLabelManufacturingDate({...live,id:wipId}, getKST().slice(0,10))?.date);

          finalQty =
  Math.max(
    0,
    liveQty - defectQty
  );

// ==========================================
// 라벨 출력 당시 조건과 현재 포장 조건 비교
// 하나라도 바뀌었으면 반드시 재출력
// ==========================================
if (!live.labelPrintedAt) {
  throw new Error(
    "라벨 출력 기록이 없습니다. 먼저 라벨을 출력해주세요."
  );
}

const printedQty =
  Number(live.labelPrintedQty);

const printedDefectQty =
  Number(
    live.labelPrintedDefectQty ?? 0
  );

const printedPackLot =
  String(
    live.labelPrintedPackLot || ""
  ).trim();

if (
  !Number.isFinite(printedQty) ||
  printedQty !== finalQty ||
  printedDefectQty !== defectQty ||
  printedPackLot !== completedPackLot ||
  (live.labelPrintedProductSKU && live.labelPrintedProductSKU !== getProductSKU(live.type, live.height)) ||
  (live.labelPrintedMfgDate && live.labelPrintedMfgDate !== getLabelManufacturingDate({...live,id:wipId}, getKST().slice(0,10))?.date) ||
  String(live.labelPrintedShrinkage ?? "") !== String(live.shrinkageRate ?? "") ||
  Boolean(live.labelPrintedExperimental) !== Boolean(live.isExperimental) ||
  (live.shrinkageStatus === "not_measured" && live.labelPrintedShrinkageStatus !== "not_measured")
) {
  throw new Error(
    "라벨 출력 후 최종수량, 불량수량, LOT 또는 제조일이 변경되었습니다. 현재 조건으로 라벨을 재출력한 뒤 포장완료를 눌러주세요."
  );
}

const curTime = getKST();

          transaction.update(
            wipRef,
            {
              // ==================================
              // 중요:
              // mixLot은 생산 LOT이므로 손대지 않음
              // ==================================

              packLot:
                completedPackLot,

              packLotCreatedAt:
                live.packLotCreatedAt ||
                curTime,

              qty: finalQty,

              currentStep: "done",
              productionLot: getTraceMixLot(live),

              packagedAt: curTime,

              shrinkageRate:
                live.shrinkageRate,

              details:
                `${live.details || ""}\n` +
                `[${curTime}] [포장완료] ` +
                `포장LOT:${completedPackLot} | ` +
                `생산LOT:${live.mixLot} | ` +
                `담당:${data.operator} ` +
                `[수축률: ${getPrintableShrinkage(live)}]` +
                `${defectStr}` +
                `${
                  data.specialNote
                    ? ` [메모:${data.specialNote}]`
                    : ""
                }`,
            }
          );
        }
      );

      ctx.showToast(
        `포장 완료 — ${completedPackLot}`,
        "success"
      );

      logProcessToGoogleSheet(
        "step8",
        {
          ...wip,
          packLot: completedPackLot,
          qty: finalQty,
        },
        data.operator,
        {
          defects: defectQty,
          defectReason:
            data.defectReason || "-",
          measurements:
            `수축률:${getPrintableShrinkage(wip)}`,
          details:
            `생산LOT:${wip.mixLot} / ` +
            `포장LOT:${completedPackLot}` +
            `${
              data.specialNote
                ? ` / ${data.specialNote}`
                : ""
            }`,
        }
      );
    } catch (err) {
      console.error(err);

      ctx.showToast(
        err?.message ||
          "포장 완료 처리 중 오류 발생",
        "error"
      );
    }
  };

  // ==========================================
  // 라벨 출력
  // 최초 발급/출력 요청/출력 이력/일일 순번을 한 번에 저장
  // ==========================================
  const handlePrintLabel = async wipId => {
    if (printingRef.current.has(wipId)) return;
    printingRef.current.add(wipId);
    setPrinting(prev => ({ ...prev, [wipId]: true }));
    try {
      const wip = wipList.find(w => w.id === wipId);
      const shrinkage = getPrintableShrinkage(wip);
      if (!wip || shrinkage === null) throw new Error("수축률 데이터가 필요합니다. 미측정으로 확정된 실험용은 미측정 라벨을 사용할 수 있습니다.");
      const data = formData[wipId] || {};
      const defectQty = Number(data.defects || 0);
      const finalQty = Number(wip.qty) - defectQty;
      if (!Number.isInteger(defectQty) || defectQty < 0 || !Number.isInteger(finalQty) || finalQty <= 0) throw new Error("불량 수량을 확인해주세요. 정상 제품이 1개 이상 있어야 라벨을 출력할 수 있습니다.");
      const finalLot = getPackagingLot(wip);
      const now = getKST();
      const today = now.slice(0, 10);
      let dateInfo = getLabelManufacturingDate(wip, today);
      if (!dateInfo && wip.packLotManufacturingDateBasis === DRY_HANDOFF_MFG_BASIS) {
        throw new Error("건조 완료·포장 이관 때 확정된 제조일과 LOT 기록을 확인해주세요.");
      }
      const dateConfirmation = dateInfo ? null : confirmLabelManufacturingDate(data, now);
      if (dateConfirmation) dateInfo = {date:dateConfirmation.date,source:"confirmed"};
      const manufacturedDate = dateInfo.date;

      const experimental = wip.isExperimental === true;
      const scaleFactor = shrinkage === "미측정" ? "미측정" : (1 / (1 - Number(shrinkage) / 100)).toFixed(4);
      const productSeries = getProductSeries(wip.type);
      const productShade = getProductShade(wip.type);
      const productSKU = getProductSKU(wip.type, wip.height);
      const payload = {
        sku: productSKU, displayName: `${experimental ? "[TEST] " : ""}Z ${productSeries} ${productShade} ${wip.height}`,
        productName: productSKU, ref: `${productSKU}D98`, refDisplay: `Z ${productSeries} ${productShade} ${wip.height} D98`,
        series: productSeries, color: productShade, height: wip.height,
        lotNumber: finalLot, sourceLot: wip.mixLot, mfgDate: manufacturedDate, mfgDateSource: dateInfo.source, size: `Φ98 x ${wip.height}mm`,
        shrinkage, scaleFactor, quantity: finalQty, unitQty: 1,
        isExperimental: experimental, labelType: experimental ? "experimental" : "production",
        purpose: experimental ? "실험용 / TEST" : "일반 생산", shrinkageStatus: wip.shrinkageStatus || "measured",
        gtin: "08600015381754", status: "pending", createdAt: serverTimestamp()
      };
      const database = getFirestore();
      const queueRef = doc(database, "print-queue", `print-${Date.now()}-${Math.random().toString(36).slice(2)}`);
      const queuedPayload = await runTransaction(database, async tx => {
        const wipRef = getDocRef("wipList", wipId);
        const snap = await tx.get(wipRef);
        if (!snap.exists()) throw new Error("라벨 대상 로트가 없습니다.");
        const live = snap.data();
        if (live.currentStep !== "step8" || getPackagingLot(live) !== finalLot ||
            String(live.labelPrintJobId || "") !== String(wip.labelPrintJobId || "") ||
            ["qty", "type", "height", "mixLot", "shrinkageRate", "shrinkageStatus", "isExperimental"].some(key => String(live[key] ?? "") !== String(wip[key] ?? ""))) {
          throw new Error("출력 전에 로트 수량 또는 제품 조건이 변경되었습니다. 최신 상태를 확인하세요.");
        }
        const liveDate = getLabelManufacturingDate({...live,id:wipId}, today);
        if (dateConfirmation && live.packLotManufacturingDateBasis === DRY_HANDOFF_MFG_BASIS) {
          throw new Error("건조 완료·포장 이관 때 확정된 제조일과 LOT 기록을 확인해주세요.");
        }
        if (dateConfirmation ? liveDate !== null : liveDate?.date !== dateInfo.date || liveDate?.source !== dateInfo.source) {
          throw new Error("출력 전에 제조일 기록이 변경되었습니다. 최신 제조일을 확인한 뒤 다시 출력해주세요.");
        }
        const confirmationNote = dateConfirmation
          ? `\n[${now}] [라벨 제조일 확인] ${dateConfirmation.date} | 근거:${dateConfirmation.reason} | 담당:${dateConfirmation.confirmedBy}` : "";
        const assignment = await preparePackagingLot({ transaction: tx, getDocRef, wip: live, manufacturingDate: manufacturedDate, now });
        const assignedLot = assignment.lot;
        const assignedFormat = assignment.wipUpdate.packLotFormat || live.packLotFormat;
        // Requested PI is not evidence that the box has been printed or scanned.
        // Historic F strings alone do not opt a product into the new UDI format.
        const requestedPi = assignedFormat === F_PACKAGING_LOT_FORMAT
          ? { udiPiType: "10", udiPiValue: assignedLot } : {};
        const requestPayload = { ...payload, lotNumber: assignedLot, ...packagingLotLabelLines(assignedLot), ...requestedPi };
        // Queue and print record commit together; a retry never adds an extra job.
        if (assignment.counter) tx.set(assignment.counter.ref, assignment.counter.data, { merge: true });
        tx.set(queueRef, requestPayload);
        tx.update(wipRef, {
          ...assignment.wipUpdate,
          labelPrintedAt: now, labelPrintedQty: finalQty, labelPrintedDefectQty: defectQty, labelPrintedPackLot: assignedLot,
          labelPrintedProductSKU: productSKU,
          labelPrintedShrinkage: live.shrinkageRate ?? null, labelPrintedShrinkageStatus: live.shrinkageStatus || "measured",
          labelPrintedExperimental: experimental, labelPrintJobId: queueRef.id,
          labelPrintedMfgDate: manufacturedDate, labelPrintedMfgDateSource: dateInfo.source,
          ...(dateConfirmation ? {labelManufacturingDateConfirmation:dateConfirmation} : {}),
          labelPrintCount: (Number(live.labelPrintCount) || 0) + 1,
          labelPrintHistory: [...(live.labelPrintHistory || []), {jobId:queueRef.id,quantity:finalQty,defectQty,requestedAt:now,isExperimental:experimental,shrinkage,lotNumber:assignedLot,sourceLot:live.mixLot,sku:productSKU,mfgDate:manufacturedDate,mfgDateSource:dateInfo.source,...requestedPi}],
          details: `${live.details || ""}${confirmationNote}${assignment.counter ? `\n[${now}] [포장LOT확정] ${assignedLot} | 제조일:${manufacturedDate}` : ""}\n[${now}] [라벨출력 요청] ${experimental ? "실험용 / TEST | " : ""}${finalQty}장 · 제품 1개당 1장 | 포장LOT:${assignedLot} | 수축률:${shrinkage} | 제조일:${manufacturedDate} (${manufacturingDateSourceLabel(dateInfo.source)})`
        });
        return requestPayload;
      });
      setPrintedStatus(prev => ({ ...prev, [wipId]: true }));
      setLabelPreview(queuedPayload);
      ctx.showToast(`라벨 ${finalQty}장 출력 요청 완료 — ${queuedPayload.lotNumber}`, "success");
    } catch (err) {
      ctx.showToast(`전송 실패: ${err.message}`, "error");
    } finally {
      printingRef.current.delete(wipId);
      setPrinting(prev => ({ ...prev, [wipId]: false }));
    }
  };

  const downloadFLotTest = series => {
    const { lot, csv } = makeFLotTestCsv(getKST().slice(0, 10), series);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `TEST_NOT_FOR_PRODUCTION_${lot}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="bg-white rounded-xl shadow-sm border border-slate-100 p-6">
      <div className="mb-3 flex flex-wrap items-center gap-2 rounded border border-amber-200 bg-amber-50 p-2 text-sm">
        <span>F LOT 시험용 · 실제 발급·인쇄 없음</span>
        <button type="button" className="rounded border bg-white px-2 py-1" onClick={() => downloadFLotTest("234")}>2:34 시험 CSV</button>
        <button type="button" className="rounded border bg-white px-2 py-1" onClick={() => downloadFLotTest("345")}>3:45 시험 CSV</button>
      </div>
      <h3 className="text-lg font-bold mb-2">
        포장 및 라벨링
      </h3>

      <p className="text-sm text-slate-500 mb-6">
        {process.env.REACT_APP_PACKAGING_F_LOT === "true"
          ? "신규 2:34·3:45 일반 제품은 건조 완료로 포장에 이관할 때 제조일과 F LOT를 함께 확정합니다. 기존 포장 대기품과 실험용은 종전 기준을 사용합니다."
          : "기존 포장·라벨 LOT는 라벨 제조일을 확인한 최초 출력 요청 때 확정됩니다."}
        {" "}재출력·포장완료·출고 때 기존 번호를 유지합니다.
      </p>

      {labelPreview && <div data-testid="label-preview" className="mb-6 rounded-xl border-2 border-indigo-200 bg-slate-50 p-4">
        <div className="flex justify-between items-center mb-3"><strong>출력 요청 라벨 {labelPreview.quantity}장 · 제품 1개당 1장</strong><button onClick={() => setLabelPreview(null)} className="border rounded px-3 py-1 bg-white">미리보기 닫기</button></div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 max-h-96 overflow-y-auto">
          {Array.from({length:labelPreview.quantity},(_,index) => <div data-testid="label-copy" key={index} className="border-2 border-slate-400 rounded-lg bg-white p-3 text-sm">
            {labelPreview.isExperimental && <div className="font-black text-amber-800 text-lg">실험용 / TEST</div>}
            <div className="font-bold">{labelPreview.displayName}</div>
            <div className="flex items-start gap-2"><span>LOT:</span><span className="inline-flex flex-col text-center leading-tight font-mono whitespace-nowrap" title={labelPreview.lotNumber}>
              <span>{labelPreview.lotNumberLine1 || labelPreview.lotNumber}</span>
              {labelPreview.lotNumberLine2 && <span>{labelPreview.lotNumberLine2}</span>}
            </span></div>
            <div className="text-xs">생산 LOT: {labelPreview.sourceLot}</div>
            <div>제조일: {labelPreview.mfgDate}</div><div>수축률: {labelPreview.shrinkage === "미측정" ? "미측정" : `${labelPreview.shrinkage}%`} · 확대율: {labelPreview.scaleFactor}</div>
            <div className="font-bold mt-2">수량 1개 · {index+1} / {labelPreview.quantity}장</div>
          </div>)}
        </div>
      </div>}
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="text-xs text-slate-500 uppercase bg-slate-50 border-y border-slate-200">
            <tr>
              <th className="px-4 py-3">
                LOT
              </th>

              <th className="px-4 py-3">
                제품/색상
              </th>

              <th className="px-4 py-3 text-center">
                최종수량
              </th>

              <th className="px-4 py-3 text-blue-600">
                수축률 (S.F)
              </th>

              <th className="px-4 py-3 text-red-600">
                불량(수량/사유)
              </th>

              <th className="px-4 py-3">
                메모/작업자
              </th>

              <th className="px-4 py-3 text-center">
                작업
              </th>
            </tr>
          </thead>

          <tbody>
            {pendingWip.length === 0 && (
              <tr>
                <td
                  colSpan="7"
                  className="text-center py-10 text-slate-400 font-bold"
                >
                  포장 대기 중인 제품이 없습니다.
                </td>
              </tr>
            )}

            {pendingWip.map(
              (wip) => {
                const data =
                  formData[wip.id] ||
                  {};

                const defectQty =
                  Number(data.defects || 0);

                const finalQty =
                  Math.max(
                    0,
                    Number(wip.qty) -
                      defectQty
                  );

               const packLot =
  getPackagingLot(wip) ||
  "최초 출력 시 LOT 확정";

                const isPrinted =
                  Boolean(
                    printedStatus[
                      wip.id
                    ]
                  ) ||
                  Boolean(
                    wip.labelPrintedAt
                  );

                const labelDate = getLabelManufacturingDate(wip, getKST().slice(0,10));
                return (
                  <tr
                    key={wip.id}
                    data-testid={`package-${wip.id}`}
                    className="border-b border-slate-100 hover:bg-slate-50 transition-colors"
                  >
                    <td className="px-4 py-4">
                      <div className="flex flex-col">
                        <span className="text-[10px] text-slate-400 font-bold mb-1">
                          생산 LOT:{" "}
                          {wip.mixLot}
                        </span>

                        <div className="text-lg font-black text-indigo-700 bg-indigo-50 px-4 py-1.5 rounded-lg border border-indigo-200 shadow-sm w-max tracking-widest">
                          {packLot}
                        </div>

                        <span className="text-[9px] text-indigo-400 font-bold mt-1">
                          포장/완제품 LOT
                        </span>
                        {wip.isExperimental && <span className="mt-1 text-xs font-black text-amber-800">실험용 / TEST</span>}
                        {labelDate ? <div className="mt-2 text-xs text-slate-600">제조일: {labelDate.date}<br /><span className="text-[10px]">{manufacturingDateSourceLabel(labelDate.source)}</span></div> :
                          <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-2 space-y-2 max-w-xs">
                            <p className="text-xs font-bold text-amber-900">{wip.packLotManufacturingDateBasis === DRY_HANDOFF_MFG_BASIS ? "이관 시 확정된 제조일 기록을 확인해주세요." : "기존 제조일 기록이 없어 실제 완료일 확인이 필요합니다."}</p>
                            <label className="block text-xs">라벨 제조일<input aria-label={`${packLot} 라벨 제조일`} type="date" max={getKST().slice(0,10)} value={data.labelMfgDate || ""} onChange={e=>handleDataChange(wip.id,"labelMfgDate",e.target.value)} className="mt-1 block w-full border rounded p-1.5 bg-white" /></label>
                            <input aria-label={`${packLot} 제조일 확인 근거`} type="text" placeholder="확인 근거 (작업일지 등)" value={data.labelMfgReason || ""} onChange={e=>handleDataChange(wip.id,"labelMfgReason",e.target.value)} className="w-full border rounded p-1.5 text-xs bg-white" />
                            <p className="text-[10px] text-amber-900">담당 작업자 입력 후 출력하면 확인 이력이 함께 저장됩니다.</p>
                          </div>}
                      </div>
                    </td>

                    <td className="px-4 py-4 font-bold text-slate-800">
                      {getProductLabel(
                        wip.type
                      )}{" "}
                      <span className="text-indigo-600">
                        {wip.height}T
                      </span>
                    </td>

                    <td className="px-4 py-4 font-black text-indigo-700 text-xl text-center">
                      {finalQty}
                    </td>

                    <td className="px-4 py-4">
                      <div className="flex flex-col items-center bg-blue-50 px-4 py-1.5 rounded-lg border border-blue-100 shadow-sm min-w-[100px]">
                        <div className="text-[10px] font-bold text-slate-500 mb-0.5">
                          수축률:{" "}
                          {wip.shrinkageStatus === "not_measured" ? "미측정" : wip.shrinkageRate ? `${wip.shrinkageRate}%` : "-"}
                        </div>

                        <div className="text-lg font-black text-blue-700">
                          {wip.shrinkageRate ? (
                            1 /
                            (
                              1 -
                              Number(
                                wip.shrinkageRate
                              ) /
                                100
                            )
                          ).toFixed(4) : "-"}
                        </div>
                      </div>
                    </td>

                    <td className="px-4 py-4 w-40">
                      <div className="flex flex-col space-y-1">
                        <input
                          type="number"
                          placeholder="불량"
                          value={
                            data.defects ||
                            ""
                          }
                          onChange={(e) =>
                            handleDataChange(
                              wip.id,
                              "defects",
                              e.target
                                .value
                            )
                          }
                          className="border border-red-200 rounded p-1.5 text-xs text-center text-red-600 bg-red-50"
                        />

                        <input
                          type="text"
                          placeholder="사유"
                          value={
                            data.defectReason ||
                            ""
                          }
                          onChange={(e) =>
                            handleDataChange(
                              wip.id,
                              "defectReason",
                              e.target
                                .value
                            )
                          }
                          className="border rounded p-1.5 text-[10px]"
                        />
                      </div>
                    </td>

                    <td className="px-4 py-4 w-40">
                      <div className="flex flex-col space-y-1">
                        <input
                          type="text"
                          placeholder="메모"
                          value={
                            data.specialNote ||
                            ""
                          }
                          onChange={(e) =>
                            handleDataChange(
                              wip.id,
                              "specialNote",
                              e.target
                                .value
                            )
                          }
                          className="border rounded p-1.5 text-[10px]"
                        />

                        <input
                          type="text"
                          placeholder="작업자"
                          value={
                            data.operator ||
                            ""
                          }
                          onChange={(e) =>
                            handleDataChange(
                              wip.id,
                              "operator",
                              e.target
                                .value
                            )
                          }
                          className="border rounded p-1.5 text-xs text-center font-bold"
                        />
                      </div>
                    </td>

                    <td className="px-4 py-4">
                      <div className="flex flex-col space-y-2">
                        <button
                          disabled={Boolean(printing[wip.id]) || !Number.isInteger(finalQty) || finalQty <= 0}
                          onClick={() =>
                            handlePrintLabel(
                              wip.id
                            )
                          }
                          className={`text-[10px] px-2 py-1.5 rounded font-bold flex items-center justify-center shadow-sm border transition-colors ${
                            isPrinted
                              ? "bg-green-50 text-green-600 border-green-200 hover:bg-green-100"
                              : "bg-slate-100 text-slate-600 border-slate-200 hover:bg-indigo-50 hover:text-indigo-600"
                          }`}
                        >
                          <Printer className="w-3 h-3 mr-1" />

                          {isPrinted
                            ? `재출력 ${finalQty}장`
                            : `라벨출력 ${finalQty}장`}
                        </button>

                        <button
                          onClick={() =>
                            moveNext(
                              wip.id
                            )
                          }
                          className="text-[10px] bg-indigo-600 text-white px-2 py-1.5 rounded font-bold hover:bg-indigo-700 flex items-center justify-center shadow-sm"
                        >
                          <CheckCircle2 className="w-3 h-3 mr-1" />
                          포장완료
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              }
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ==========================================
// Step 9: Finished Goods
// ==========================================
export function ShippingGroupsPreview() {
  const [notice, setNotice] = useState("");
  const samples = [
    ["345 BL3", 25, [40, 44, 94, 65]],
    ["345 B1", 30, [57, 44]],
    ["234 B1", 25, [14, 26, 23]],
    ["345 BL3", 30, [12]],
    ["345 A2", 25, [24]],
    ["345 BL1", 25, [36]],
    ["345 A1", 25, [18]],
    ["345 BL4", 25, [32]],
    ["345 BL2", 25, [28]],
  ].flatMap(([type, height, quantities], groupIndex) => quantities.map((qty, index) => ({
    id: `preview-${groupIndex}-${index}`, type, height, qty, currentStep: "done",
    mixLot: `MIX-TEST-${groupIndex + 1}-${index + 1}`,
    packLot: `TEST-PACK-${groupIndex + 1}-${index + 1}`,
  })));
  const currentMonth = getKST().slice(0, 7);
  const currentYear = Number(currentMonth.slice(0, 4));
  const previousMonth = new Date(Date.UTC(currentYear, Number(currentMonth.slice(5)) - 2, 1)).toISOString().slice(0, 7);
  const sampleHistory = [
    [currentMonth, "01", "345 BL1", 25, 20],
    [currentMonth, "01", "345 BL3", 25, 30],
    [previousMonth, "15", "234 B1", 25, 12],
    [`${currentYear - 1}-12`, "20", "345 A1", 30, 16],
  ].map(([month, day, type, height, qty], index) => ({
    id: `preview-shipment-${index}`, type, height, qty, date: `${month}-${day} 10:${index}0`,
    packLot: `TEST-SHIP-${index + 1}`, productionLot: `MIX-TEST-SHIP-${index + 1}`,
    destination: "예시 거래처", operator: "예시 담당자",
  }));
  const previewCtx = {
    showToast: message => setNotice(message),
    showConfirm: () => setNotice("예시 화면에서는 실제 출고가 저장되지 않습니다."),
  };
  return <main className="min-h-screen bg-slate-50 p-4 md:p-8">
    <div className="max-w-7xl mx-auto space-y-4">
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-900">
        <h1 className="text-lg font-bold">완제품 묶음 보기 · 예시 재고</h1>
        <p className="text-sm mt-1">9개 제품 묶음, 15개 로트와 월별 출고 예시가 준비되어 있습니다. + / −와 연도·월 선택을 눌러보세요. 실제 재고와 연결되지 않으며 출고도 저장되지 않습니다.</p>
      </div>
      {notice && <div role="status" className="rounded-xl border border-indigo-200 bg-indigo-50 p-4 text-indigo-800">{notice}</div>}
      <Step9FinishedGoods wipList={samples} shippingHistory={sampleHistory} orderList={[]} ctx={previewCtx} previewOnly />
    </div>
  </main>;
}

const getCurrentProcessLabel = step => {
  if (step === "done") return "완제품 창고 (출고 대기)";
  if (step === FULLY_DEFECTIVE_STEP) return "전량 불량 종료";
  if (step === "step7") return "건조 대기";
  if (step === "step7_drying") return "건조 진행 중";
  return PROCESS_STEPS.find(item => item.id === step)?.name || `공정 확인 필요 (${step || "미지정"})`;
};
const getFinishedStock = (wipList, shippingHistory) => {
  const completedIds = new Set(shippingHistory
    .filter(h => h.sourceWipId && h.remainingQty === 0)
    .map(h => String(h.sourceWipId)));
  return wipList.filter(w => w.currentStep === "done" && Number(w.qty) > 0 && !completedIds.has(String(w.id)));
};

const compareFinishedProductGroups = (a, b) => {
  const seriesOrder = ["345", "234"];
  const shadeOrder = ["BL1", "BL2", "BL3", "BL4", "B1", "A1", "A2"];
  const rank = (order, value) => order.includes(value) ? order.indexOf(value) : order.length;
  const [aSeries, aShade = ""] = getProductLabel(a.type).split(/\s+/);
  const [bSeries, bShade = ""] = getProductLabel(b.type).split(/\s+/);
  const heightDifference = Number(String(a.height).replace(/T$/i, "")) - Number(String(b.height).replace(/T$/i, ""));
  return rank(seriesOrder, aSeries) - rank(seriesOrder, bSeries) ||
    aSeries.localeCompare(bSeries, "ko", { numeric: true }) ||
    rank(shadeOrder, aShade) - rank(shadeOrder, bShade) ||
    aShade.localeCompare(bShade, "ko", { numeric: true }) ||
    (Number.isFinite(heightDifference) ? heightDifference : 0) ||
    String(a.height).localeCompare(String(b.height), "ko", { numeric: true });
};

// Shipping records store their local Korean date as YYYY-MM-DD HH:mm.
const getShippingHistoryPeriod = value => {
  const match = String(value || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[ T])/);
  if (!match) return "";
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return "";
  return `${match[1]}-${match[2]}`;
};

// Read-only view of the already filtered history. Never merge stored records.
const groupShippingHistory = records => {
  const groups = new Map();
  records.forEach(record => {
    const type = getProductLabel(record.type);
    const height = String(record.height ?? "");
    const key = JSON.stringify([type, height]);
    if (!groups.has(key)) groups.set(key, { key, type, height, qty: 0, records: [] });
    const group = groups.get(key);
    group.qty += Number(record.qty) || 0;
    group.records.push(record);
  });
  return [...groups.values()].sort(compareFinishedProductGroups);
};

function Step9FinishedGoods({ wipList, shippingHistory, orderList, ctx, isAdmin = false, previewOnly = false }) {
  const canManagePlans = isAdmin || previewOnly;
  const finishedWip = getFinishedStock(wipList, shippingHistory);
  const [shipData, setShipData] = useState({});
  const [expandedGroups, setExpandedGroups] = useState({});
  const [expandedHistoryGroups, setExpandedHistoryGroups] = useState({});
  const shippingBusy = useRef(new Set());
  const [shippingIds, setShippingIds] = useState([]);
  const [historyPeriod, setHistoryPeriod] = useState(() => getKST().slice(0, 7));
  const [showUndatedHistory, setShowUndatedHistory] = useState(false);
  const [warehouseTab, setWarehouseTab] = useState("stock");
  const [planSelection, setPlanSelection] = useState({});
  const [planDate, setPlanDate] = useState(() => getKST().slice(0, 10));
  const [planDestination, setPlanDestination] = useState("이엔씨");
  const [planShipData, setPlanShipData] = useState({});
  const [batchOperator, setBatchOperator] = useState("");
  const [batchExcluded, setBatchExcluded] = useState({});
  const [batchRunning, setBatchRunning] = useState(false);
  const planBusy = useRef(false);
  const [planSaving, setPlanSaving] = useState(false);
  const readPlan = w => {
    const p = w?.shippingPlan;
    return p && Number.isInteger(Number(p.qty)) && Number(p.qty) > 0 && p.date && p.destination ? p : null;
  };
  const planSignature = p => JSON.stringify(p ? [Number(p.qty), p.date, p.destination, p.updatedAt || "", p.revision || ""] : null);
  const plannedLots = finishedWip.filter(w => readPlan(w)).sort((a,b) =>
    readPlan(a).date.localeCompare(readPlan(b).date) || readPlan(a).destination.localeCompare(readPlan(b).destination) ||
    String(getPackagingLot(a) || a.mixLot).localeCompare(String(getPackagingLot(b) || b.mixLot)));
  const plannedTotal = plannedLots.reduce((sum,w) => sum + Math.min(Number(w.qty), Number(readPlan(w).qty)), 0);
  const selectedLots = finishedWip.filter(w => Object.prototype.hasOwnProperty.call(planSelection,w.id));
  const selectedTotal = selectedLots.reduce((sum,w) => sum + (Number(planSelection[w.id].qty) || 0),0);
  const togglePlan = w => setPlanSelection(prev => {
    const next = {...prev};
    if (Object.prototype.hasOwnProperty.call(next,w.id)) delete next[w.id];
    else next[w.id] = { qty: Math.min(Number(w.qty), Number(readPlan(w)?.qty || w.qty)), expected: planSignature(readPlan(w)) };
    return next;
  });
  const editPlan = w => {
    const p = readPlan(w);
    setPlanSelection({[w.id]: {qty: Math.min(Number(w.qty), Number(p.qty)), expected: planSignature(p)}});
    setPlanDate(p.date); setPlanDestination(p.destination); setWarehouseTab("stock");
  };
  const savePlans = () => {
    if (previewOnly) return ctx.showToast("예시 화면에서는 출고지시가 저장되지 않습니다.", "info");
    if (!isAdmin) return ctx.showToast("관리자만 출고지시를 등록할 수 있습니다.", "error");
    const destination = planDestination.trim();
    if (!selectedLots.length || selectedLots.length !== Object.keys(planSelection).length || !/^\d{4}-\d{2}-\d{2}$/.test(planDate) || !getShippingHistoryPeriod(planDate) || !destination || destination.length > 100)
      return ctx.showToast("LOT, 예상출고일, 출고처를 확인해주세요.", "error");
    const items = selectedLots.map(w => ({id:w.id, qty:Number(planSelection[w.id].qty), expected:planSelection[w.id].expected, stock:Number(w.qty)}));
    if (items.some(i => !Number.isInteger(i.qty) || i.qty < 1 || i.qty > i.stock))
      return ctx.showToast("예정 수량은 현재고 이하의 양의 정수로 입력해주세요.", "error");
    ctx.showConfirm(`출고지시 ${items.length} LOT / ${selectedTotal}EA\n${planDate} · ${destination}\n재고는 차감되지 않습니다. 등록하시겠습니까?`, async () => {
      if (planBusy.current) return;
      planBusy.current = true; setPlanSaving(true);
      try {
        const now = getKST();
        const revision = Date.now().toString() + Math.random().toString().slice(2);
        await runTransaction(db, async tx => {
          const refs = items.map(i => getDocRef("wipList",i.id));
          const snaps = await Promise.all(refs.map(ref => tx.get(ref)));
          items.forEach((i,index) => {
            const live = snaps[index].exists() ? snaps[index].data() : null;
            if (!live || live.currentStep !== "done" || Number(live.qty) !== i.stock || planSignature(readPlan(live)) !== i.expected)
              throw new Error("재고 또는 출고지시가 변경되었습니다. 새로고침 후 다시 선택해주세요.");
          });
          items.forEach((i,index) => tx.update(refs[index], {shippingPlan: {qty:i.qty,date:planDate,destination,updatedAt:now,revision}}));
        });
        setPlanSelection({}); setWarehouseTab("pending"); ctx.showToast("출고지시 등록 완료", "success");
      } catch(e) {ctx.showToast(e?.message || "출고지시 등록 실패","error");}
      finally {planBusy.current=false;setPlanSaving(false);}
    });
  };
  const cancelPlan = w => {
    if (previewOnly) return ctx.showToast("예시 화면에서는 출고지시가 저장되지 않습니다.", "info");
    if (!isAdmin) return ctx.showToast("관리자만 출고지시를 취소할 수 있습니다.", "error");
    const expected = planSignature(readPlan(w));
    ctx.showConfirm("출고지시만 취소하시겠습니까? 현재고는 변경되지 않습니다.", async () => {
      if (planBusy.current) return;
      planBusy.current=true;setPlanSaving(true);
      try {
        await runTransaction(db, async tx => {
          const ref=getDocRef("wipList",w.id), snap=await tx.get(ref);
          if (!snap.exists() || snap.data().currentStep !== "done" || planSignature(readPlan(snap.data())) !== expected)
            throw new Error("출고지시가 변경되었습니다. 다시 확인해주세요.");
          tx.update(ref,{shippingPlan:null});
        });
        setPlanShipData(prev=>{const next={...prev};delete next[w.id];return next;});
        setPlanSelection(prev=>{const next={...prev};delete next[w.id];return next;});
        ctx.showToast("출고지시 취소 완료","success");
      } catch(e){ctx.showToast(e?.message || "출고지시 취소 실패","error");}
      finally{planBusy.current=false;setPlanSaving(false);}
    });
  };

  const handleShip = async (wip, planned = false) => {
    if (previewOnly) return ctx.showToast("예시 화면에서는 실제 출고가 저장되지 않습니다.", "info");
    const expectedPlan = readPlan(wip);
    const d = planned ? {qty:planShipData[wip.id]?.qty ?? Math.min(Number(wip.qty), Number(expectedPlan?.qty || 0)), destination:expectedPlan?.destination, operator:planShipData[wip.id]?.operator?.trim() || batchOperator.trim()} : (shipData[wip.id] || {});
    const safeQty = Number(d.qty);
    if (planned && (!expectedPlan || safeQty > Number(expectedPlan.qty))) return ctx.showToast("출고 예정 수량을 초과할 수 없습니다.","error");

    if (!Number.isInteger(safeQty) || safeQty <= 0) {
      return ctx.showToast(
        "출고 수량을 올바른 숫자로 입력해주세요.",
        "error"
      );
    }
    if (!d.destination || !d.operator) {
      return ctx.showToast(
        "출고처와 담당자를 모두 입력해주세요.",
        "error"
      );
    }
    if (safeQty > Number(wip.qty)) {
      return ctx.showToast(
        `현재고 ${wip.qty}EA보다 많이 출고할 수 없습니다.`,
        "error"
      );
    }

   const displayPackLot =
  getPackagingLot(wip) ||
  wip.mixLot;

ctx.showConfirm(
  `${displayPackLot} ${safeQty}EA를 출고 처리하시겠습니까?`,
      async () => {
        if (shippingBusy.current.has(wip.id)) return;
        shippingBusy.current.add(wip.id);
        setShippingIds([...shippingBusy.current]);
        try {
          const hid =
            Date.now().toString() + Math.random().toString().slice(2, 6);
          const curTime = getKST();

          await runTransaction(db, async (transaction) => {
            const wipRef = getDocRef("wipList", wip.id);
            const liveSnap = await transaction.get(wipRef);

            if (!liveSnap.exists()) {
              throw new Error("이미 출고되었거나 삭제된 완제품입니다.");
            }

            const live = liveSnap.data();
            const liveQty = Number(live.qty) || 0;

            if (live.currentStep !== "done") {
              throw new Error("완제품 창고에 있는 제품만 출고할 수 있습니다.");
            }
            if (safeQty > liveQty) {
              throw new Error(
                `현재 최신 재고는 ${liveQty}EA입니다. 출고 수량을 다시 확인해주세요.`
              );
            }

            const livePlan = readPlan(live);
            if (planSignature(livePlan) !== planSignature(expectedPlan)) throw new Error("출고지시가 변경되었습니다. 다시 확인해주세요.");
            const reserved = livePlan ? Math.min(liveQty, Number(livePlan.qty)) : 0;
            const consumesPlan = livePlan && d.destination === livePlan.destination;
            if (planned && (!consumesPlan || safeQty > reserved)) throw new Error("출고 예정 수량이 변경되었습니다.");
            if (livePlan && !consumesPlan && safeQty > liveQty - reserved) throw new Error("출고대기 수량은 다른 출고처로 출고할 수 없습니다. 출고지시를 먼저 변경해주세요.");
            const remainingPlanQty = Math.min(liveQty-safeQty, Math.max(0,reserved-(consumesPlan?safeQty:0)));
            const shippingLot =
  getPackagingLot(live) ||
  live.mixLot;

transaction.set(
  getDocRef(
    "shippingHistory",
    hid
  ),
  {
    id: hid,
    sourceWipId: wip.id,
    isExperimental: live.isExperimental === true,
    includeShrinkageSpecimen: includesShrinkageSpecimen(live),
    productionPurpose: live.productionPurpose || (live.isExperimental ? "실험용 / TEST" : "일반 생산"),
    shrinkageRate: live.shrinkageRate ?? null,
    shrinkageStatus: live.shrinkageStatus || "measured",
    stockBeforeQty: liveQty,
    remainingQty: liveQty - safeQty,

    orderId:
      live.orderId || "",

    // 고객/제품에 표시되는 실제 LOT
    lot: shippingLot,
    packLot: shippingLot,

    // 생산 추적용 LOT
    originalLot:
      live.mixLot,
    productionLot: getTraceMixLot(live),

    type:
      live.type,

    height:
      live.height,

    weight:
      live.weight || "",

    qty:
      safeQty,

    destination:
      d.destination,

    operator:
      d.operator,

    date:
      curTime.slice(0, 16),

    details:
      live.details || "",

    createdAt:
      serverTimestamp(),
  }
);
             

            const remainQty = liveQty - safeQty;
            if (remainQty <= 0) {
              transaction.delete(wipRef);
            } else {
              transaction.update(wipRef, livePlan ? { qty: remainQty, shippingPlan: remainingPlanQty > 0 ? {...livePlan,qty:remainingPlanQty,updatedAt:curTime} : null } : { qty: remainQty });
            }
          });

          setPlanShipData(prev=>{const next={...prev};delete next[wip.id];return next;});
          setShipData(prev => { const next = { ...prev }; delete next[wip.id]; return next; });
          ctx.showToast(
            "출고 완료 — 발주 진행률에 자동 반영되었습니다.",
            "success"
          );
          const { shippingPlan: _internalPlan, ...shipmentWip } = wip;
          logProcessToGoogleSheet(
            "step9",
            { ...shipmentWip, qty: safeQty },
            d.operator,
            {
              equipment: d.destination,
              details: wip.details ? "이력포함출고" : "일반출고",
            }
          );
        } catch (e) {
          ctx.showToast(
            e?.message || "출고 중 오류가 발생했습니다.",
            "error"
          );
        } finally {
          shippingBusy.current.delete(wip.id);
          setShippingIds([...shippingBusy.current]);
        }
      }
    );
  };

  const handleBatchShip = (group) => {
    if (previewOnly) return ctx.showToast("예시 화면에서는 실제 출고가 저장되지 않습니다.", "info");
    const operator = batchOperator.trim();
    if (!operator) return ctx.showToast("일괄 출고 담당자를 입력해주세요.", "error");
    const selected = group.filter(w => !batchExcluded[w.id]);
    if (!selected.length) return ctx.showToast("출고할 LOT를 선택해주세요.", "error");
    if (selected.length > 200) return ctx.showToast("한 번에 최대 200 LOT까지 처리할 수 있습니다.", "error");
    const items = selected.map(w => {
      const plan = readPlan(w);
      return { w, plan, qty: Number(planShipData[w.id]?.qty ?? Math.min(Number(w.qty), Number(plan?.qty || 0))) };
    });
    if (items.some(i => !i.plan || !Number.isInteger(i.qty) || i.qty <= 0 || i.qty > Number(i.w.qty) || i.qty > Number(i.plan.qty)))
      return ctx.showToast("선택된 LOT의 실제 출고량을 확인해주세요.", "error");
    const destination = items[0].plan.destination, date = items[0].plan.date;
    if (items.some(i=>i.plan.destination !== destination || i.plan.date !== date)) return ctx.showToast("같은 날짜와 출고처의 LOT만 일괄 출고할 수 있습니다.", "error");
    const total = items.reduce((sum,i)=>sum+i.qty,0);
    ctx.showConfirm(`${date} · ${destination} / 담당자: ${operator}\n선택한 ${items.length} LOT, 총 ${total} EA를 실제 출고하시겠습니까?\n${items.map(i=>`${getPackagingLot(i.w)||i.w.mixLot}: ${i.qty} EA`).join("\n")}`, async () => {
      if (items.some(i=>shippingBusy.current.has(i.w.id)) || shippingBusy.current.size>0) return ctx.showToast("다른 출고 처리가 진행 중입니다.", "error");
      items.forEach(i=>shippingBusy.current.add(i.w.id));
      setShippingIds([...shippingBusy.current]);setBatchRunning(true);
      try {
        const curTime = getKST();
        const ids = items.map((i,index)=>Date.now().toString()+Math.random().toString().slice(2,10)+String(index).padStart(3,"0"));
        await runTransaction(db, async transaction => {
          const refs = items.map(i=>getDocRef("wipList",i.w.id));
          const snaps = await Promise.all(refs.map(ref=>transaction.get(ref)));
          const validated = items.map((item,index)=>{
            const snap=snaps[index], live=snap.exists()?snap.data():null;
            const livePlan=readPlan(live), liveQty=Number(live?.qty);
            if (!live || live.currentStep!=="done" || liveQty!==Number(item.w.qty) || planSignature(livePlan)!==planSignature(item.plan) || item.qty>liveQty || item.qty>Number(livePlan?.qty||0))
              throw new Error(`${getPackagingLot(item.w)||item.w.mixLot}: 재고 또는 출고지시가 변경되었습니다. 전체 출고를 취소했습니다. 다시 확인해주세요.`);
            return {item,live,livePlan,liveQty,wipRef:refs[index],hid:ids[index]};
          });
          validated.forEach(({item,live,livePlan,liveQty,wipRef,hid})=>{
            const wip=item.w, safeQty=item.qty, d={destination,operator};
            const remainingPlanQty = Math.min(liveQty-safeQty, Math.max(0,Number(livePlan.qty)-safeQty));
            const shippingLot =
  getPackagingLot(live) ||
  live.mixLot;

transaction.set(
  getDocRef(
    "shippingHistory",
    hid
  ),
  {
    id: hid,
    sourceWipId: wip.id,
    isExperimental: live.isExperimental === true,
    includeShrinkageSpecimen: includesShrinkageSpecimen(live),
    productionPurpose: live.productionPurpose || (live.isExperimental ? "실험용 / TEST" : "일반 생산"),
    shrinkageRate: live.shrinkageRate ?? null,
    shrinkageStatus: live.shrinkageStatus || "measured",
    stockBeforeQty: liveQty,
    remainingQty: liveQty - safeQty,

    orderId:
      live.orderId || "",

    // 고객/제품에 표시되는 실제 LOT
    lot: shippingLot,
    packLot: shippingLot,

    // 생산 추적용 LOT
    originalLot:
      live.mixLot,
    productionLot: getTraceMixLot(live),

    type:
      live.type,

    height:
      live.height,

    weight:
      live.weight || "",

    qty:
      safeQty,

    destination:
      d.destination,

    operator:
      d.operator,

    date:
      curTime.slice(0, 16),

    details:
      live.details || "",

    createdAt:
      serverTimestamp(),
  }
);
             

            const remainQty = liveQty - safeQty;
            if (remainQty <= 0) {
              transaction.delete(wipRef);
            } else {
              transaction.update(wipRef, livePlan ? { qty: remainQty, shippingPlan: remainingPlanQty > 0 ? {...livePlan,qty:remainingPlanQty,updatedAt:curTime} : null } : { qty: remainQty });
            }
          });
        });
        const clear = prev=>{const next={...prev};items.forEach(i=>delete next[i.w.id]);return next;};
        setPlanShipData(clear);setShipData(clear);setBatchExcluded(clear);
        ctx.showToast(`일괄 출고 완료 — ${items.length} LOT / ${total} EA`,"success");
        items.forEach(({w,qty})=>{
          const {shippingPlan:_internalPlan,...shipmentWip}=w;
          logProcessToGoogleSheet("step9",{...shipmentWip,qty},operator,{equipment:destination,details:w.details?"이력포함출고":"일반출고"});
        });
      } catch(e){ctx.showToast(e?.message||"일괄 출고 실패","error");}
      finally {items.forEach(i=>shippingBusy.current.delete(i.w.id));setShippingIds([...shippingBusy.current]);setBatchRunning(false);}
    });
  };

  const inventorySummary = finishedWip.reduce((acc, curr) => {
    const productType = getProductLabel(curr.type);
    const k = `${productType}_${curr.height}`;
    if (!acc[k]) acc[k] = { key: k, type: productType, height: curr.height, qty: 0, lots: [] };
    acc[k].qty += Number(curr.qty) || 0;
    acc[k].lots.push(curr);
    return acc;
  }, {});
  const inventoryGroups = Object.values(inventorySummary).sort(compareFinishedProductGroups);
  const currentPeriod = getKST().slice(0, 7);
  const historyYear = historyPeriod.slice(0, 4);
  const datedHistory = shippingHistory.map(record => ({ record, period: getShippingHistoryPeriod(record.date) }));
  const historyYears = [...new Set([currentPeriod.slice(0, 4), historyYear,
    ...datedHistory.filter(item => item.period).map(item => item.period.slice(0, 4))])].sort((a, b) => Number(b) - Number(a));
  const undatedHistoryCount = datedHistory.filter(item => !item.period).length;
  const visibleShippingHistory = datedHistory
    .filter(item => showUndatedHistory ? !item.period : item.period === historyPeriod)
    .map(item => item.record)
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  const historyTotalQty = visibleShippingHistory.reduce((sum, record) => sum + (Number(record.qty) || 0), 0);
  const historyGroups = groupShippingHistory(visibleShippingHistory);

  return (
    <div className="bg-white rounded-xl border p-6 space-y-6">
      <h3 className="text-lg font-bold flex items-center"><Archive className="w-5 h-5 mr-2 text-indigo-500" /> 완제품 현재고 요약</h3>
      <div className="grid grid-cols-2 md:grid-cols-6 gap-4">
        {inventoryGroups.map((i) => (
          <div key={`${i.type}_${i.height}`} className="bg-white p-4 rounded-xl shadow border text-center">
            <div className="text-sm font-bold text-slate-500 mb-1">{i.type} <span className="text-indigo-600">{i.height}T</span></div>
            <div className="text-2xl font-black">{i.qty} EA</div>
          </div>
        ))}
        {Object.keys(inventorySummary).length === 0 && <div className="col-span-full text-center text-slate-400 py-6 bg-white rounded border border-dashed">재고 없음</div>}
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label="완제품 창고 화면">
        {[["stock","전체 재고"],["pending",`출고대기 (${plannedTotal} EA)`],["history","출고이력"]].map(([id,label])=><button key={id} type="button" aria-pressed={warehouseTab===id} onClick={()=>setWarehouseTab(id)} className={`rounded-lg border px-4 py-2 font-bold ${warehouseTab===id?"bg-indigo-600 text-white":"bg-white text-slate-700"}`}>{label}</button>)}
      </div>
      <div className={warehouseTab==="stock"&&canManagePlans?"bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3":"hidden"}>
        <h3 className="font-bold text-amber-900">출고지시 등록 / 변경</h3>
        <p className="text-sm text-slate-600">아래 제품을 펼쳐 LOT를 선택하세요. 예정 수량만 지정하며 실제 재고는 출고 확정 전까지 유지됩니다.</p>
        {selectedLots.map(w=><div key={w.id} className="flex flex-wrap items-center gap-2 text-sm"><span className="font-bold">{getPackagingLot(w)||w.mixLot}</span><span>{getProductLabel(w.type)} {w.height}T · 현재고 {w.qty}EA</span><input aria-label={`예정수량 ${w.id}`} type="number" min="1" max={w.qty} value={planSelection[w.id].qty} onChange={e=>setPlanSelection(prev=>({...prev,[w.id]:{...prev[w.id],qty:e.target.value}}))} className="w-24 border rounded p-2"/><button type="button" onClick={()=>togglePlan(w)} className="text-red-600">제외</button></div>)}
        <div className="flex flex-wrap gap-3 items-end"><label className="text-xs font-bold">예상출고일<input aria-label="예상출고일" type="date" value={planDate} onChange={e=>setPlanDate(e.target.value)} className="block border rounded p-2 bg-white"/></label><label className="text-xs font-bold">출고처<input aria-label="예정 출고처" value={planDestination} onChange={e=>setPlanDestination(e.target.value)} className="block border rounded p-2 bg-white"/></label><button type="button" disabled={!selectedLots.length||planSaving} onClick={savePlans} className="bg-amber-600 text-white rounded px-4 py-2 font-bold disabled:opacity-50">출고지시 등록 / 변경 · {selectedLots.length} LOT / {selectedTotal} EA</button><button type="button" onClick={()=>setPlanSelection({})} className="border rounded px-3 py-2 bg-white">선택 해제</button></div>
      </div>
      <div className={warehouseTab==="pending"?"bg-white rounded-xl shadow-sm border p-4 space-y-3":"hidden"}>
        <h3 className="font-bold text-lg text-amber-800">출고대기 · {plannedLots.length} LOT / {plannedTotal} EA</h3>
        {!plannedLots.length && <p className="text-slate-500 py-6 text-center">등록된 출고지시가 없습니다.</p>}
        {plannedLots.length>0 && <div className="flex flex-wrap items-center gap-3 bg-indigo-50 border border-indigo-200 rounded-lg p-3">
          <label className="font-bold text-sm">출고 담당자 <input aria-label="일괄 출고 담당자" placeholder="담당자 한 번 입력" value={batchOperator} onChange={e=>setBatchOperator(e.target.value)} className="border rounded p-2 bg-white w-40"/></label>
          <span className="text-xs text-slate-600">선택된 LOT를 날짜·출고처별로 일괄 출고합니다. 개별 출고에도 공통 담당자가 적용됩니다.</span>
        </div>}
        {plannedLots.map((w,index)=>{
          const p=readPlan(w), previous=index?readPlan(plannedLots[index-1]):null, newGroup=!previous||previous.date!==p.date||previous.destination!==p.destination;
          const group= newGroup ? plannedLots.filter(x=>readPlan(x).date===p.date&&readPlan(x).destination===p.destination):[];
          const total=group.reduce((sum,x)=>sum+Math.min(Number(x.qty),Number(readPlan(x).qty)),0);
          const picked=group.filter(x=>!batchExcluded[x.id]);
          const pickedQty=picked.reduce((sum,x)=>sum+(Number(planShipData[x.id]?.qty??Math.min(Number(x.qty),Number(readPlan(x).qty)))||0),0);
          const data=planShipData[w.id]||{}, available=Math.min(Number(w.qty),Number(p.qty));
          return <React.Fragment key={w.id}>
            {newGroup && <div className={`font-bold p-3 rounded flex flex-wrap items-center gap-3 ${p.date<getKST().slice(0,10)?"bg-red-50 text-red-700":"bg-amber-50 text-amber-800"}`}>
              <label className="flex items-center gap-2"><input type="checkbox" aria-label={`${p.date} ${p.destination} 전체 선택`} checked={picked.length===group.length} disabled={batchRunning} onChange={e=>{const checked=e.target.checked;setBatchExcluded(prev=>{const next={...prev};group.forEach(x=>{if(checked)delete next[x.id];else next[x.id]=true;});return next;});}}/> 전체 선택</label>
              <span className="flex-1">{p.date} · {p.destination} · {total} EA {p.date<getKST().slice(0,10)?"(일정 경과)":""}</span>
              <button type="button" data-testid="batch-ship" disabled={!picked.length||shippingIds.length>0||batchRunning} onClick={()=>handleBatchShip(group)} className="bg-indigo-600 text-white px-4 py-2 rounded font-bold disabled:opacity-50">일괄 출고 · {picked.length} LOT / {pickedQty} EA</button>
            </div>}
            <div className="flex flex-wrap items-center gap-3 border-b p-3" data-testid={`planned-lot-${w.id}`}>
              <input type="checkbox" aria-label={`일괄 출고 선택 ${w.id}`} checked={!batchExcluded[w.id]} disabled={batchRunning} onChange={e=>setBatchExcluded(prev=>({...prev,[w.id]:!e.target.checked}))}/>
              <div className="min-w-48 flex-1"><div className="font-bold text-indigo-700">{getPackagingLot(w)||w.mixLot}</div><LotLink item={w}/><div>{getProductLabel(w.type)} {w.height}T · 현재고 {w.qty} EA</div><div className="text-amber-700 font-bold">출고대기 {p.qty} EA</div>{Number(p.qty)>Number(w.qty)&&<p className="text-red-700 text-xs">재고 부족 · 지시 수량 확인 필요</p>}</div>
              <label className="text-xs">실제 출고량<input type="number" min="1" max={available} value={data.qty??available} onChange={e=>setPlanShipData(prev=>({...prev,[w.id]:{...prev[w.id],qty:e.target.value}}))} className="block w-24 border rounded p-2"/></label>
              <label className="text-xs">담당자<input placeholder="담당자" value={data.operator||batchOperator} onChange={e=>setPlanShipData(prev=>({...prev,[w.id]:{...prev[w.id],operator:e.target.value}}))} className="block w-28 border rounded p-2"/></label>
              <button type="button" disabled={shippingIds.includes(w.id)} onClick={()=>handleShip(w,true)} className="bg-indigo-600 text-white px-4 py-2 rounded font-bold">출고</button>
              {canManagePlans&&<><button type="button" onClick={()=>editPlan(w)} className="border rounded px-3 py-2">수정</button><button type="button" disabled={planSaving} onClick={()=>cancelPlan(w)} className="border rounded px-3 py-2 text-red-700">취소</button></>}
            </div>
          </React.Fragment>;
        })}
      </div>
      <div className={warehouseTab==="stock"?"bg-white rounded-xl shadow-sm border p-6":"hidden"}>
        <h3 className="text-lg font-bold mb-1">제품별 출고 처리</h3>
        <p className="text-sm text-slate-500 mb-4">같은 제품·색상·두께의 재고를 묶어 표시합니다. +를 누르면 로트별 수량과 출고 항목을 확인할 수 있습니다.</p>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left border-collapse">
            <thead className="bg-slate-50 border-b text-xs text-slate-500"><tr><th className="p-3">제품 묶음 / 포장 LOT</th><th className="p-3">제품/색상</th><th className="p-3">현재고</th><th className="p-3 w-28">출고 수량</th><th className="p-3 w-48">출고처</th><th className="p-3 w-32">담당자</th><th className="p-3 text-center">작업</th></tr></thead>
            <tbody>
              {finishedWip.length === 0 && <tr><td colSpan="7" className="text-center py-6 text-slate-400">대기 물량 없음</td></tr>}
              {inventoryGroups.map((group) => (
                <React.Fragment key={group.key}>
                  <tr className="border-b bg-indigo-50/60" data-testid="shipping-product-group">
                    <td colSpan="2" className="p-3">
                      <button type="button" aria-expanded={!!expandedGroups[group.key]}
                        aria-label={`${group.type} ${group.height}T 로트 ${expandedGroups[group.key] ? "접기" : "펼치기"}`}
                        onClick={() => setExpandedGroups(prev => ({ ...prev, [group.key]: !prev[group.key] }))}
                        className="flex items-center gap-3 w-full text-left rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500">
                        <span aria-hidden="true" className="flex items-center justify-center w-8 h-8 shrink-0 rounded-lg border border-indigo-200 bg-white text-xl font-bold text-indigo-700">{expandedGroups[group.key] ? "−" : "+"}</span>
                        <span><span className="font-bold text-slate-800">{group.type} <span className="text-indigo-600">{group.height}T</span></span><span className="block text-xs text-slate-500 mt-1">{group.lots.length}개 로트</span></span>
                      </button>
                    </td>
                    <td className="p-3 font-black text-indigo-700 text-lg whitespace-nowrap" data-testid="shipping-group-quantity">{group.qty} <span className="text-xs font-medium">EA</span></td>
                    <td colSpan="4" className="p-3 text-xs text-slate-500">{expandedGroups[group.key] ? "아래에서 로트별로 출고하세요." : "펼쳐서 로트별 수량 확인 및 출고"}</td>
                  </tr>
              {expandedGroups[group.key] && group.lots.map((w) => {
                const d = shipData[w.id] || {};
                return (
                  <tr key={w.id} data-testid={`shipping-lot-${w.id}`} className="border-b hover:bg-slate-50">
                    <td className="p-3">
  <div className="font-black text-indigo-700">
    {getPackagingLot(w) || w.mixLot}
  </div>

  <LotLink item={w} />
  {canManagePlans&&<label className="inline-flex items-center gap-1 mt-2 text-xs font-bold text-amber-800"><input type="checkbox" aria-label={`출고지시 선택 ${w.id}`} checked={Object.prototype.hasOwnProperty.call(planSelection,w.id)} onChange={()=>togglePlan(w)}/> 출고지시 선택</label>}
  {readPlan(w)&&<div className={`text-xs font-bold ${readPlan(w).date<getKST().slice(0,10)?"text-red-700":"text-amber-700"}`}>출고대기 {readPlan(w).qty} EA · {readPlan(w).date} · {readPlan(w).destination}</div>}
</td>
                    <td className="p-3 font-bold">{getProductLabel(w.type)} {w.height}T</td>
                    <td className="p-3 font-black text-indigo-600 text-lg">{w.qty}</td>
                    <td className="p-3"><input type="number" max={w.qty} min="1" placeholder="수량" value={d.qty || ""} onChange={(e) => setShipData({ ...shipData, [w.id]: { ...d, qty: e.target.value } }) } className="w-full border p-2 rounded text-center font-bold focus:border-indigo-400 outline-none" /></td>
                    <td className="p-3">
                      <div className="flex flex-col gap-2">
                        <select value={d.destSelect || ""} onChange={(e) => { const val = e.target.value; setShipData({ ...shipData, [w.id]: { ...d, destSelect: val, destination: val === "직접입력" ? "" : val } }); }} className="w-full border p-2 rounded text-sm font-bold text-slate-700 focus:border-indigo-400 outline-none">
                          <option value="">출고처 선택</option><option value="이엔씨">이엔씨</option><option value="직접입력">직접입력...</option>
                        </select>
                        {d.destSelect === "직접입력" && <input type="text" placeholder="거래처 직접 입력" value={d.destination || ""} onChange={(e) => setShipData({ ...shipData, [w.id]: { ...d, destination: e.target.value } }) } className="w-full border border-indigo-300 bg-indigo-50 p-2 rounded text-sm focus:border-indigo-500 outline-none" />}
                      </div>
                    </td>
                    <td className="p-3"><input type="text" placeholder="담당자" value={d.operator || ""} onChange={(e) => setShipData({ ...shipData, [w.id]: { ...d, operator: e.target.value } }) } className="w-full border p-2 rounded text-center font-bold focus:border-indigo-400 outline-none" /></td>
                    <td className="p-3 text-center"><button disabled={shippingIds.includes(w.id)} onClick={() => handleShip(w)} className="bg-indigo-600 text-white px-4 py-2.5 rounded-lg font-bold shadow-md hover:bg-indigo-700 flex items-center justify-center transition-transform hover:scale-105 w-full"><Truck className="w-4 h-4 mr-1.5" /> {previewOnly ? "예시 출고" : "출고"}</button></td>
                  </tr>
                );
              })}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className={warehouseTab==="history"?"bg-white rounded-xl shadow-sm border p-6":"hidden"}>
        <h3 className="text-lg font-bold mb-4 flex items-center"><History className="w-5 h-5 mr-2 text-slate-500" /> 완제품 출고 이력</h3>
        <p className="text-sm text-slate-500 mb-4">선택한 기간의 출고 이력을 같은 제품·색상·두께별로 묶어 표시합니다. +를 누르면 로트별 출고 내역을 확인할 수 있습니다.</p>
        <div className="flex flex-wrap items-center gap-3 mb-3">
          <label className="text-sm font-bold text-slate-700 flex items-center gap-2">연도
            <select aria-label="출고 연도" value={historyYear}
              onChange={e => { setHistoryPeriod(`${e.target.value}-${historyPeriod.slice(5)}`); setShowUndatedHistory(false); }}
              className="border rounded-lg p-2 bg-white">
              {historyYears.map(year => <option key={year} value={year}>{year}년</option>)}
            </select>
          </label>
          <button type="button" onClick={() => { setHistoryPeriod(currentPeriod); setShowUndatedHistory(false); }}
            className="border border-indigo-200 rounded-lg px-3 py-2 text-sm font-bold text-indigo-700">이번 달</button>
          {undatedHistoryCount > 0 && <button type="button" aria-pressed={showUndatedHistory}
            onClick={() => setShowUndatedHistory(prev => !prev)}
            className="border border-amber-300 rounded-lg px-3 py-2 text-sm text-amber-800">날짜 미확인 ({undatedHistoryCount}건)</button>}
        </div>
        <div className="grid grid-cols-6 lg:grid-cols-12 gap-2 mb-3" role="group" aria-label="출고 월 선택">
          {Array.from({ length: 12 }, (_, index) => {
            const month = index + 1;
            const period = `${historyYear}-${String(month).padStart(2, "0")}`;
            const selected = !showUndatedHistory && historyPeriod === period;
            return <button key={month} type="button" aria-label={`${historyYear}년 ${month}월 출고 이력`} aria-pressed={selected}
              onClick={() => { setHistoryPeriod(period); setShowUndatedHistory(false); }}
              className={`rounded-lg border px-2 py-2 text-sm font-bold ${selected ? "bg-indigo-600 border-indigo-600 text-white" : "bg-white border-slate-200 text-slate-600 hover:bg-indigo-50"}`}>{month}월</button>;
          })}
        </div>
        <p className="text-sm text-slate-600 mb-3" data-testid="shipping-history-summary">
          {showUndatedHistory ? "날짜 미확인" : `${historyYear}년 ${Number(historyPeriod.slice(5))}월`} · {visibleShippingHistory.length}건 · 출고 합계 <strong className="text-indigo-700">{historyTotalQty.toLocaleString()} EA</strong>
        </p>
        <div className="overflow-x-auto max-h-[480px] border rounded-lg">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 sticky top-0 text-xs text-slate-500"><tr><th className="p-3">제품 묶음 / 출고일시</th><th className="p-3">포장 LOT</th><th className="p-3">제품</th><th className="p-3 text-right pr-6">출고수량</th><th className="p-3">출고처</th><th className="p-3">담당자</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {historyGroups.map((group) => {
                const expansionKey = JSON.stringify([showUndatedHistory ? "undated" : historyPeriod, group.key]);
                const expanded = !!expandedHistoryGroups[expansionKey];
                return (
                  <React.Fragment key={group.key}>
                    <tr className="border-b bg-indigo-50/60" data-testid="shipping-history-group">
                      <td colSpan="3" className="p-3">
                        <button type="button" aria-expanded={expanded}
                          aria-label={`${group.type} ${group.height}T 출고 이력 ${expanded ? "접기" : "펼치기"}`}
                          onClick={() => setExpandedHistoryGroups(prev => ({ ...prev, [expansionKey]: !prev[expansionKey] }))}
                          className="flex items-center gap-3 w-full text-left rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500">
                          <span aria-hidden="true" className="flex items-center justify-center w-8 h-8 shrink-0 rounded-lg border border-indigo-200 bg-white text-xl font-bold text-indigo-700">{expanded ? "−" : "+"}</span>
                          <span><span className="font-bold text-slate-800">{group.type} <span className="text-indigo-600">{group.height}T</span></span><span className="block text-xs text-slate-500 mt-1">{group.records.length}건 출고</span></span>
                        </button>
                      </td>
                      <td className="p-3 font-black text-indigo-700 text-lg text-right pr-6 whitespace-nowrap" data-testid="shipping-history-group-quantity">{group.qty.toLocaleString()} <span className="text-xs font-medium">EA</span></td>
                      <td colSpan="2" className="p-3 text-xs text-slate-500">{expanded ? "아래에서 로트별 출고 내역을 확인하세요." : "펼쳐서 로트별 출고 내역 확인"}</td>
                    </tr>
                    {expanded && group.records.map((h) => (
                      <tr key={h.id} data-testid={`shipping-history-row-${h.id}`} className="hover:bg-slate-50 transition-colors">
                  <td className="p-3 text-xs text-slate-500">{h.date}</td><td className="p-3 font-mono font-bold text-slate-700">{h.packLot || h.lot}<LotLink item={h} /></td><td className="p-3 font-bold text-slate-800">{getProductLabel(h.type)} <span className="text-indigo-600">{h.height}T</span></td><td className="p-3 font-black text-indigo-600 text-right pr-6">{h.qty} EA</td><td className="p-3 font-bold text-slate-700">{h.destination}</td><td className="p-3 font-bold text-slate-600">{h.operator}</td>
                </tr>
                    ))}
                  </React.Fragment>
                );
              })}
              {visibleShippingHistory.length === 0 && <tr><td colSpan="6" className="text-center py-6 text-slate-400">{showUndatedHistory ? "날짜 미확인 이력이 없습니다." : `${historyYear}년 ${Number(historyPeriod.slice(5))}월 출고 이력이 없습니다.`}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ==========================================
// 추적 화면: Lot Genealogy Tracking 
// ==========================================
function StepTracking({ wipList, shippingHistory, inventoryHistory, orderList, ctx }) {
  const [searchLot, setSearchLot] = useState("");
  const [results, setResults] = useState([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editData, setEditData] = useState({});

  const isExperimentalRecord = item => item.isExperimental === true || (item.isExperimental == null && orderList.some(order => order.id === item.orderId && order.isExperimental));
  const trackingSpecimenText = item => {
    const included = item.includeShrinkageSpecimen ?? orderList.find(order => order.id === item.orderId)?.includeShrinkageSpecimen;
    return included === true ? "시편 포함" : included === false ? "시편 미포함" : "시편 여부 미기록";
  };
  const purposeText = item => isExperimentalRecord(item) ? "실험용 테스트 TEST" : "일반 생산";
  const handleSearch = () => {
    if (!searchLot) return;
    setHasSearched(true);
    const searchTerms = searchLot.trim().toUpperCase().split(/\s+/);
    const isMatch = item => searchTerms.every(term =>
      `${item.lot || ""} ${item.packLot || ""} ${item.mixLot || ""} ${item.originalLot || ""} ${item.productionLot || ""} ${item.sourceLot || ""} ${getProductLabel(item.type)} ${item.height || ""}T ${item.destination || ""} ${item.operator || ""} ${item.details || ""} ${purposeText(item)}`.toUpperCase().includes(term));

    const shippedMatches = shippingHistory.filter((h) => isMatch(h, true));
    const wipMatches = wipList.filter((w) => isMatch(w, false));
    const combined = [...shippedMatches.map((data) => ({ type: "shipped", data, collection: "shippingHistory" })), ...wipMatches.map((data) => ({ type: "wip", data, collection: "wipList" }))];

    setResults(combined);
    setEditingId(null);
    if (combined.length === 0 && ctx) ctx.showToast("검색 결과가 없습니다.", "error");
    else if (ctx) ctx.showToast(`${combined.length}건의 이력을 찾았습니다.`, "success");
  };

  useEffect(() => {
    if (!hasSearched || editingId) return;
    const terms = searchLot.trim().toUpperCase().split(/\s+/).filter(Boolean);
    if (!terms.length) { setResults([]); return; }
    const matches = item => terms.every(term =>
      `${item.lot || ""} ${item.packLot || ""} ${item.mixLot || ""} ${item.originalLot || ""} ${item.productionLot || ""} ${item.sourceLot || ""} ${getProductLabel(item.type)} ${item.height || ""}T ${item.destination || ""} ${item.operator || ""} ${item.details || ""} ${purposeText(item)}`.toUpperCase().includes(term));
    setResults([
      ...shippingHistory.filter(matches).map(data => ({ type: "shipped", data, collection: "shippingHistory" })),
      ...wipList.filter(matches).map(data => ({ type: "wip", data, collection: "wipList" }))
    ]);
  }, [wipList, shippingHistory, orderList, hasSearched, searchLot, editingId]);

  const startEdit = (res) => {
    if (res.collection === "wipList" && isFullyDefectiveClosed(res.data)) {
      return ctx.showToast("전량 불량 종료된 생산 LOT는 이력 보존을 위해 수정할 수 없습니다.", "error");
    }
    setEditData({ ...res.data }); setEditingId(res.data.id);
  };

  const handleSaveEdit = async (res) => {
    if (res.collection === "wipList" && isFullyDefectiveClosed(res.data)) return ctx.showToast("종료된 생산 LOT는 수정할 수 없습니다.", "error");
    try {
      await runTransaction(db, async transaction => {
        const ref = getDocRef(res.collection, res.data.id);
        const snap = await transaction.get(ref);
        if (!snap.exists()) throw new Error("이미 출고되었거나 삭제된 데이터입니다. 다시 검색해주세요.");
        const current = snap.data();
        if (res.collection === "wipList" && isFullyDefectiveClosed(current)) throw new Error("전량 불량 종료 이력은 수정할 수 없습니다.");
        for (const key of ["qty", "currentStep", "details"]) {
          if ((current[key] ?? "") !== (res.data[key] ?? "")) {
            throw new Error("검색 이후 수량 또는 공정이 변경되었습니다. 다시 검색한 뒤 수정해주세요.");
          }
        }
        const update = { qty: editData.qty, details: editData.details || "" };
        if (res.collection === "wipList") update.currentStep = editData.currentStep || "";
        if (!Number.isInteger(Number(update.qty)) || Number(update.qty) < 0) throw new Error("수량은 0 이상의 정수로 입력하세요.");
        transaction.update(ref, update);
      });
      if (ctx) ctx.showToast("마스터 권한으로 수정되었습니다.", "success");
      setResults(results.map((r) => r.data.id === res.data.id ? { ...r, data: editData } : r ));
      setEditingId(null);
    } catch (error) { if (ctx) ctx.showToast(error.message || "수정 실패", "error"); }
  };

  const handleDelete = (res) => {
    if (res.collection === "wipList" && isFullyDefectiveClosed(res.data)) return ctx.showToast("전량 불량 종료 이력은 영구 삭제할 수 없습니다.", "error");
    const targetLot = res.data.mixLot || res.data.lot;
    if (ctx && ctx.showConfirm) {
      ctx.showConfirm(`[마스터 권한] 정말로 로트(${targetLot}) 데이터를 영구 삭제하시겠습니까?`, async () => {
        try {
          if (res.collection === "wipList") {
            await runTransaction(db, async transaction => {
              const ref = getDocRef(res.collection, res.data.id);
              const snapshot = await transaction.get(ref);
              if (!snapshot.exists()) throw new Error("로트가 존재하지 않습니다.");
              if (isFullyDefectiveClosed(snapshot.data())) throw new Error("전량 불량 종료 이력은 영구 삭제할 수 없습니다.");
              transaction.delete(ref);
            });
          } else {
            await deleteDoc(getDocRef(res.collection, res.data.id));
          }
          ctx.showToast(`로트(${targetLot}) 영구 삭제 완료`, "success");
          setResults(results.filter((r) => r.data.id !== res.data.id));
        } catch (error) { ctx.showToast("삭제 실패", "error"); }
      });
    }
  };

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      <div className="bg-white p-8 rounded-2xl shadow-sm border border-slate-100">
        <div className="flex justify-between items-center mb-6">
          <h3 className="text-2xl font-black flex items-center text-slate-800"><Search className="w-6 h-6 mr-2 text-indigo-600" /> 로트 공정 이력 통합 검색</h3>
          <span className="bg-red-100 text-red-700 px-3 py-1 rounded-full text-xs font-black border border-red-200 animate-pulse">Master Mode</span>
        </div>
        <div className="flex gap-3 mb-8">
          <input type="text" placeholder="검색어 입력 (예: 345 BL3 30T, 234 BL2, 이엔씨, 담당자명, 또는 로트번호 일부)" className="flex-1 border-2 border-slate-300 rounded-xl p-4 font-bold text-lg focus:border-indigo-500 outline-none placeholder:text-sm" value={searchLot} onChange={(e) => { setSearchLot(e.target.value); setHasSearched(false); }} onKeyDown={(e) => e.key === "Enter" && handleSearch()} />
          <button onClick={handleSearch} className="bg-indigo-600 text-white px-8 py-4 rounded-xl font-black text-lg shadow-md hover:bg-indigo-700 flex items-center transition-transform hover:scale-105"><Search className="w-5 h-5 mr-2" /> 통합 검색</button>
        </div>

        {hasSearched && results.length === 0 && <div className="text-center py-16 bg-slate-50 rounded-2xl border-2 border-dashed border-slate-200 text-slate-500 font-bold text-lg">일치하는 기록이 없습니다. 검색어를 바꿔보세요.</div>}

        <div className="space-y-6 max-h-[800px] overflow-y-auto pr-2">
          {results.map((result, idx) => {
            const isEditing = editingId === result.data.id;
            let historyLogs = (result.data.details || "").split("\n").filter((line) => line.trim() !== "");
            if (result.type === "shipped") historyLogs.push(`[출고 완료] 출고일시:${result.data.date} | 출고처:${result.data.destination} | 담당:${result.data.operator}`);

            return (
              <div key={idx} className={`border-2 rounded-2xl p-6 transition-all ${isEditing ? "border-orange-400 bg-orange-50/30" : "border-indigo-100 bg-indigo-50/30"}`}>
                <div className={`flex flex-col md:flex-row justify-between items-start md:items-center border-b pb-4 mb-4 gap-4 ${isEditing ? "border-orange-200" : "border-indigo-100"}`}>
                  <div>
                    <span className={`px-3 py-1 rounded-full text-xs font-black mr-3 ${result.type === "shipped" ? "bg-green-100 text-green-700" : "bg-blue-100 text-blue-700"}`}>{result.type === "shipped" ? "출고 완료 제품" : result.data.currentStep === "done" ? "완제품 재고" : isFullyDefectiveClosed(result.data) ? "전량 불량 종료" : "생산 진행 중"}</span>
                    <span className="font-black text-2xl text-slate-800">{result.data.lot ||
 result.data.packLot ||
 result.data.mixLot}</span>
                    <div className="mt-3 text-base font-black text-indigo-700">현재 공정: {result.type === "shipped" ? "출고 완료" : getCurrentProcessLabel(result.data.currentStep)}</div>
                    <LotLink item={result.data} />
                    {isExperimentalRecord(result.data) && <div data-testid="experimental-badge" className="mt-2 inline-block rounded-lg bg-amber-100 border border-amber-300 text-amber-900 px-3 py-1 font-black">실험용 / TEST · {trackingSpecimenText(result.data)}{result.data.shrinkageStatus === "not_measured" ? " · 수축률 미측정" : ""}</div>}
                  </div>
                  <div className="text-left md:text-right flex flex-col items-start md:items-end">
                    <div className="font-black text-xl text-indigo-700">{getProductLabel(result.data.type)} {result.data.height}T</div>
                    <div className="text-sm font-bold text-slate-500 mt-1">{result.type === "shipped" ? "출고 수량" : "현재 수량"}: {result.data.qty} EA</div>
                    {result.data.weight && <div className="mt-1.5 text-xs font-black text-blue-700 bg-blue-50 border border-blue-200 px-2.5 py-1 rounded shadow-sm">원료 투입량: {result.data.weight} kg</div>}
                  </div>
                </div>

                <div className="space-y-4">
                  <h4 className="font-black text-slate-700 mb-2 flex items-center">공정 진행 타임라인 {isEditing && <span className="text-orange-600 ml-2 text-sm">(수정 모드)</span>}</h4>
                  <div className="bg-white p-5 rounded-xl border shadow-sm text-sm text-slate-600 leading-relaxed grid grid-cols-1 gap-4">
                    {isEditing ? (
                      <>
                        <div className="flex items-center"><strong className="w-24 text-slate-800">현재 수량:</strong> <input type="number" value={editData.qty || ""} onChange={(e) => setEditData({ ...editData, qty: Number(e.target.value) }) } className="border border-orange-300 rounded p-1.5 w-32 font-bold focus:outline-none" /></div>
                        <div className="flex items-center"><strong className="w-24 text-slate-800">진행 상태:</strong> <input type="text" value={editData.currentStep || ""} onChange={(e) => setEditData({ ...editData, currentStep: e.target.value }) } className="border border-orange-300 rounded p-1.5 flex-1 font-bold text-orange-700 focus:outline-none" /></div>
                        <div className="flex items-start"><strong className="w-24 text-slate-800 mt-1">누적 기록:</strong> <textarea value={editData.details || ""} onChange={(e) => setEditData({ ...editData, details: e.target.value }) } className="border border-orange-300 rounded p-2 flex-1 h-32 text-xs focus:outline-none whitespace-pre-wrap" /></div>
                      </>
                    ) : (
                      <div className="relative pl-4 border-l-2 border-indigo-200 space-y-4 py-2">
                        {historyLogs.map((log, logIdx) => {
                          const isDefect = log.includes("불량");
                          return (
                            <div key={logIdx} className="relative">
                              <div className={`absolute -left-[23px] top-1 w-3 h-3 rounded-full ring-4 ring-white ${isDefect ? "bg-red-500" : "bg-indigo-500"}`}></div>
                              <div className={`font-bold leading-tight ${isDefect ? "text-red-600 bg-red-50 inline-block px-2 py-0.5 rounded shadow-sm" : "text-slate-800"}`}>{log}</div>
                            </div>
                          );
                        })}
                        {historyLogs.length === 0 && <div className="text-slate-400">기록이 없습니다.</div>}
                      </div>
                    )}
                  </div>

                  <div className="mt-6 pt-4 flex justify-between items-center border-t border-slate-200">
                    {result.collection === "wipList" && isFullyDefectiveClosed(result.data) ? (
                      <span className="text-sm font-bold text-red-700">전량 불량 종료 · 생산 이력 보존 (수정 및 삭제 차단)</span>
                    ) : (
                      <button onClick={() => handleDelete(result)} className="flex items-center text-red-500 bg-red-50 hover:bg-red-100 px-4 py-2.5 rounded-xl font-black text-sm transition-colors border border-red-200"><Trash2 className="w-4 h-4 mr-1.5" /> 데이터 영구 삭제</button>
                    )}
                    <div className="flex space-x-3">
                      {isEditing ? (
                        <><button onClick={() => setEditingId(null)} className="px-6 py-2.5 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl font-bold transition-colors">취소</button><button onClick={() => handleSaveEdit(result)} className="flex items-center px-6 py-2.5 bg-orange-500 hover:bg-orange-600 text-white rounded-xl font-black shadow-md transition-colors"><Save className="w-4 h-4 mr-1.5" /> 강제 수정 저장</button></>
                      ) : (result.collection === "wipList" && isFullyDefectiveClosed(result.data)) ? null : (
                        <button onClick={() => startEdit(result)} className="flex items-center px-6 py-2.5 bg-slate-800 hover:bg-slate-900 text-white rounded-xl font-black shadow-md transition-colors"><Edit2 className="w-4 h-4 mr-1.5" /> 데이터 강제 수정</button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ==========================================
// Step 10: Master Settings (환경설정 제어판)
// ==========================================
function Step10Settings({ masterSettings, ctx }) {
  const [settings, setSettings] = useState(masterSettings);

  useEffect(() => { setSettings(masterSettings); }, [masterSettings]);

  const handleRatioChange = (color, material, value) => {
      const newSettings = cloneDeep(settings);
      if (!newSettings.RATIO_BY_COLOR[color]) newSettings.RATIO_BY_COLOR[color] = {};
      newSettings.RATIO_BY_COLOR[color][material] = parseFloat(value) || 0;
      setSettings(newSettings);
  };
  const handleSeriesWeightChange = (series, height, value) => {
      const newSettings = cloneDeep(settings);
      if (!newSettings.WEIGHT_BY_SERIES) newSettings.WEIGHT_BY_SERIES = {};
      if (!newSettings.WEIGHT_BY_SERIES[series]) newSettings.WEIGHT_BY_SERIES[series] = {};
      newSettings.WEIGHT_BY_SERIES[series][height] = parseInt(value) || 0;
      setSettings(newSettings);
  };
  const handleSeriesPressureChange = (series, stepKey, value) => {
      const newSettings = cloneDeep(settings);
      if (!newSettings.TARGET_PRESSURE_BY_SERIES) newSettings.TARGET_PRESSURE_BY_SERIES = {};
      if (!newSettings.TARGET_PRESSURE_BY_SERIES[series]) {
        newSettings.TARGET_PRESSURE_BY_SERIES[series] = {
          step3: series === "234" ? "72" : "70",
          step4A: "250",
          step4B: "250",
        };
      }
      newSettings.TARGET_PRESSURE_BY_SERIES[series][stepKey] = value;
      setSettings(newSettings);
  };
  const handleSeriesTemperatureChange = (series, furnaceKey, value) => {
      const newSettings = cloneDeep(settings);
      if (!newSettings.TARGET_TEMPERATURE_BY_SERIES) newSettings.TARGET_TEMPERATURE_BY_SERIES = {};
      if (!newSettings.TARGET_TEMPERATURE_BY_SERIES[series]) {
        newSettings.TARGET_TEMPERATURE_BY_SERIES[series] = {
          furnace1: "1050",
          furnace2: "1050",
          furnacelab: "1050",
        };
      }
      newSettings.TARGET_TEMPERATURE_BY_SERIES[series][furnaceKey] = value;
      setSettings(newSettings);
  };
  const handleSafetyThresholdChange = (type, value) => {
      const newSettings = cloneDeep(settings);
      if (!newSettings.SAFETY_THRESHOLD || typeof newSettings.SAFETY_THRESHOLD !== "object") {
          newSettings.SAFETY_THRESHOLD = { "4Y-W": "50", "4Y-W-S": "50", "4Y-Y": "50", "5E-P": "50", "4Y-G": "50" };
      }
      newSettings.SAFETY_THRESHOLD[type] = value;
      setSettings(newSettings);
  };

  const handleSave = async () => {
      try {
          await setDoc(getDocRef("equipment", "settings"), settings);
          ctx.showToast("마스터 설정이 클라우드에 성공적으로 저장되었습니다.", "success");
      } catch(e) { ctx.showToast("설정 저장 실패", "error"); }
  };

  return (
      <div className="max-w-5xl mx-auto space-y-6">
          <div className="bg-red-50 p-6 rounded-2xl shadow-sm border border-red-200 flex items-start gap-4">
              <div className="bg-red-500 p-3 rounded-full text-white mt-1"><Settings className="w-6 h-6" /></div>
              <div>
                  <h2 className="text-xl font-black text-red-800 tracking-tight">공정 마스터 제어판</h2>
                  <p className="text-red-600/80 text-sm mt-1 font-bold">이곳에서 변경된 기준 수치(단중, 압력, 온도, 배합비율, 종류별 안전재고)는 저장 즉시 전체 태블릿과 생산 현장에 동기화됩니다. 변경에 주의하시기 바랍니다.</p>
              </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
              <div className="space-y-6">
                  <div className="bg-white rounded-xl shadow-sm border p-6">
                      <h3 className="text-lg font-bold mb-4 text-slate-800 border-b pb-2">제품군별 기본 단중 (g)</h3>
                      <p className="text-xs text-slate-500 mb-4">발주에서 234/345를 선택하면 해당 제품군의 단중이 자동 적용됩니다.</p>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {["345", "234"].map(series => (
                          <div key={series} className="border rounded-xl p-4 bg-slate-50">
                            <div className="font-black text-indigo-700 mb-3">{series} 생산조건</div>
                            <div className="space-y-2">
                              {getSeriesHeights(settings, `${series} BL3`).map(height => (
                                <div key={height} className="flex justify-between items-center bg-white p-2.5 rounded-lg border">
                                  <span className="font-bold text-slate-600">{height}T</span>
                                  <div className="relative">
                                    <input type="number" value={settings.WEIGHT_BY_SERIES?.[series]?.[height] || ""} onChange={(e) => handleSeriesWeightChange(series, height, e.target.value)} className="border-2 border-slate-300 rounded-md p-2 w-28 text-right font-bold focus:border-indigo-500 outline-none pr-8" />
                                    <span className="absolute right-3 top-2.5 text-xs text-slate-400 font-bold">g</span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                  </div>

                  <div className="bg-white rounded-xl shadow-sm border p-6">
                      <h3 className="text-lg font-bold mb-4 text-slate-800 border-b pb-2">제품군별 성형 목표 압력</h3>
                      <p className="text-xs text-slate-500 mb-4">LOT의 234/345 구분에 따라 현장 성형 화면의 기본 압력이 자동으로 바뀝니다.</p>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {["345", "234"].map(series => (
                          <div key={series} className="border rounded-xl p-4 bg-slate-50">
                            <div className="font-black text-indigo-700 mb-3">{series} 생산조건</div>
                            <div className="space-y-3">
                              <div className="flex justify-between items-center bg-white p-3 rounded-lg border"><span className="font-black text-indigo-700">1차 성형</span><div className="relative"><input type="text" value={settings.TARGET_PRESSURE_BY_SERIES?.[series]?.step3 || ""} onChange={(e) => handleSeriesPressureChange(series, "step3", e.target.value)} className="border-2 border-slate-300 rounded-md p-2 w-28 text-right font-bold focus:border-indigo-500 outline-none pr-10" /><span className="absolute right-3 top-2.5 text-xs text-slate-400 font-bold">ton</span></div></div>
                              <div className="flex justify-between items-center bg-white p-3 rounded-lg border"><span className="font-black text-blue-700">2차 A호기</span><div className="relative"><input type="text" value={settings.TARGET_PRESSURE_BY_SERIES?.[series]?.step4A || ""} onChange={(e) => handleSeriesPressureChange(series, "step4A", e.target.value)} className="border-2 border-slate-300 rounded-md p-2 w-28 text-right font-bold focus:border-indigo-500 outline-none pr-10" /><span className="absolute right-3 top-2.5 text-xs text-slate-400 font-bold">MPa</span></div></div>
                              <div className="flex justify-between items-center bg-white p-3 rounded-lg border"><span className="font-black text-blue-700">2차 B호기</span><div className="relative"><input type="text" value={settings.TARGET_PRESSURE_BY_SERIES?.[series]?.step4B || ""} onChange={(e) => handleSeriesPressureChange(series, "step4B", e.target.value)} className="border-2 border-slate-300 rounded-md p-2 w-28 text-right font-bold focus:border-indigo-500 outline-none pr-10" /><span className="absolute right-3 top-2.5 text-xs text-slate-400 font-bold">MPa</span></div></div>
                            </div>
                          </div>
                        ))}
                      </div>
                  </div>

                  <div className="bg-white rounded-xl shadow-sm border p-6">
                      <h3 className="text-lg font-bold mb-4 text-slate-800 border-b pb-2">제품군별 전기로 목표 온도</h3>
                      <p className="text-xs text-slate-500 mb-4">345 / 234 조건을 따로 관리합니다. 현재는 두 제품군 모두 기존 1050°C로 시작합니다.</p>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {["345", "234"].map(series => (
                          <div key={series} className="border rounded-xl p-4 bg-slate-50">
                            <div className="font-black text-orange-700 mb-3">{series} 생산조건</div>
                            <div className="space-y-3">
                              {[
                                ["furnace1", "1호기"],
                                ["furnace2", "2호기"],
                                ["furnacelab", "실험로"],
                              ].map(([furnaceKey, label]) => (
                                <div key={furnaceKey} className="flex justify-between items-center bg-white p-3 rounded-lg border">
                                  <span className="font-black text-orange-700 flex items-center"><Flame className="w-4 h-4 mr-1"/> {label}</span>
                                  <div className="relative">
                                    <input type="text" value={settings.TARGET_TEMPERATURE_BY_SERIES?.[series]?.[furnaceKey] || ""} onChange={(e) => handleSeriesTemperatureChange(series, furnaceKey, e.target.value)} className="border-2 border-slate-300 rounded-md p-2 w-28 text-right font-bold focus:border-orange-500 outline-none pr-10" />
                                    <span className="absolute right-3 top-2.5 text-xs text-slate-400 font-bold">°C</span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                  </div>

                  <div className="bg-white rounded-xl shadow-sm border p-6">
                      <h3 className="text-lg font-bold mb-4 text-slate-800 border-b pb-2">분말 종류별 안전 재고 기준</h3>
                      <div className="space-y-3">
                          {settings.MATERIAL_TYPES.map(mat => (
                              <div key={mat} className="flex justify-between items-center bg-slate-50 p-3 rounded-lg border">
                                  <span className="font-black text-red-700 w-32 flex items-center">⚠️ {mat} 경고 기준</span>
                                  <div className="relative">
                                      <input type="number" value={settings.SAFETY_THRESHOLD?.[mat] || ""} onChange={(e) => handleSafetyThresholdChange(mat, e.target.value)} className="border-2 border-slate-300 rounded-md p-2 w-32 text-right font-bold focus:border-red-500 outline-none pr-10" />
                                      <span className="absolute right-3 top-2.5 text-xs text-slate-400 font-bold">kg</span>
                                  </div>
                              </div>
                          ))}
                      </div>
                  </div>
              </div>

              <div className="space-y-6">
                  <div className="bg-white rounded-xl shadow-sm border p-6">
                      <h3 className="text-lg font-bold mb-4 text-slate-800 border-b pb-2">분류별 소재 배합 비율 (BOM)</h3>
                      <div className="space-y-5 max-h-[700px] overflow-y-auto pr-2">
                          {["345", "234"].map(series => (
                              <div key={series} className="space-y-3">
                                  <div className={`sticky top-0 z-10 px-3 py-2 rounded-lg text-sm font-black border ${series === "234" ? "bg-amber-50 text-amber-800 border-amber-200" : "bg-indigo-50 text-indigo-800 border-indigo-200"}`}>{series} 제품군 BOM</div>
                                  {settings.PRODUCT_COLORS.filter(color => color.startsWith(`${series} `)).map(color => (
                                      <div key={color} className="bg-slate-50 p-4 rounded-xl border border-slate-200">
                                          <div className="font-black text-lg text-slate-800 mb-3">{color} 배합비율</div>
                                          <div className="grid grid-cols-2 gap-3">
                                              {settings.MATERIAL_TYPES.map(mat => (
                                                  <div key={mat} className="flex flex-col"><label className="text-[10px] font-bold text-slate-500 mb-1 pl-1">{mat}</label><input type="number" step="0.0001" value={settings.RATIO_BY_COLOR?.[color]?.[mat] ?? 0} onChange={(e) => handleRatioChange(color, mat, e.target.value)} className="border rounded p-2 text-sm text-right font-mono" /></div>
                                              ))}
                                          </div>
                                      </div>
                                  ))}
                              </div>
                          ))}
                      </div>
                  </div>
              </div>
          </div>

          <div className="bg-white p-4 rounded-xl shadow-sm border flex justify-end">
              <button onClick={handleSave} className="bg-red-600 hover:bg-red-700 text-white px-8 py-3 rounded-xl font-black text-lg shadow-md transition-all flex items-center">
                  <Save className="w-5 h-5 mr-2" /> 마스터 설정 전체 저장 (시스템 동기화)
              </button>
          </div>
      </div>
  );
}
