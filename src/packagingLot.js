// The printed/finished-goods LOT. Internal MIX identifiers remain trace links.
export const PACKAGING_LOT_FORMAT = "manufacturing-date-height-US5-seq2";
export const F_PACKAGING_LOT_FORMAT = "issued-date-F-seq3";

const isFinalLot = value => /^F/i.test(value) || /^\d{6}[1-9]\d*(?:\.\d+)?TUS5\d{2}$/.test(value);

// Older records may store the final LOT outside packLot. Never silently renumber
// a printed item, and never treat a split parent's archived identity as active.
export const inspectPackagingLotIdentity = wip => {
  const history = Array.isArray(wip?.labelPrintHistory) ? wip.labelPrintHistory : [];
  const legacyMix = String(wip?.mixLot || "").trim();
  const lotAlias = String(wip?.lot || "").trim();
  const candidates = [wip?.packLot, /^MIX-/i.test(lotAlias) ? "" : lotAlias, wip?.labelPrintedPackLot,
    ...history.map(entry => entry?.lotNumber),
    !wip?.packagingIdentitySplit && isFinalLot(legacyMix) ? legacyMix : ""]
    .map(value => String(value || "").trim()).filter(Boolean);
  const unique = [...new Set(candidates)];
  const hasPrintEvidence = Object.entries(wip || {}).some(([key, value]) =>
    /^(labelPrinted|labelPrintJob|labelPrintCount|labelPrintHistory|labelReprint|labelLastReprint)/.test(key) &&
    (Array.isArray(value) ? value.length > 0 : Boolean(value)));
  return {
    lot: unique[0] || "",
    conflict: unique.length > 1,
    hasPriorIdentity: unique.length > 0 || hasPrintEvidence || Boolean(wip?.packLotCreatedAt ||
      wip?.packLotFormat || wip?.packLotSequence)
  };
};

export const packagingDateKey = manufacturingDate => {
  if (typeof manufacturingDate !== "string" || !/^20\d{2}-\d{2}-\d{2}$/.test(manufacturingDate)) {
    throw new Error("로트 발급에 사용할 제조일을 확인해주세요.");
  }
  const date = new Date(`${manufacturingDate}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== manufacturingDate) {
    throw new Error("유효한 제조일이 필요합니다.");
  }
  return manufacturingDate.slice(2).replace(/-/g, "");
};

export const packagingHeight = height => {
  const text = String(height ?? "").trim().toUpperCase();
  if (!/^[1-9]\d*(?:\.\d+)?T?$/.test(text)) {
    throw new Error("로트 발급에 사용할 제품 높이를 확인해주세요.");
  }
  return `${text.replace(/T$/, "")}T`;
};

export const formatPackagingLot = (manufacturingDate, height, sequence) => {
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > 99) {
    throw new Error("같은 제조일의 로트는 01~99까지 발급할 수 있습니다. 번호를 재사용하지 말고 관리자에게 확인해주세요.");
  }
  return `${packagingDateKey(manufacturingDate)}${packagingHeight(height)}US5${String(sequence).padStart(2, "0")}`;
};

// Human-readable disc label only. Keep the canonical LOT and barcode input intact.
export const packagingLotLabelLines = lot => {
  const value = String(lot ?? "");
  const match = value.match(/^(\d{6})([1-9]\d*(?:\.\d+)?TUS5\d{2})$/);
  return { lotNumberLine1: match ? match[1] : value, lotNumberLine2: match ? match[2] : "" };
};

export const assertPackagingLotMatchesLabel = (wip, manufacturingDate) => {
  const identity = inspectPackagingLotIdentity(wip);
  if (identity.conflict || (!identity.lot && identity.hasPriorIdentity)) {
    throw new Error("기존 최종로트와 출력 이력이 일치하지 않습니다. 새 번호를 발급하지 않고 중단했습니다. 기존 기록을 확인해주세요.");
  }
  const lot = identity.lot;
  if (wip?.packLotFormat === F_PACKAGING_LOT_FORMAT) {
    const match = /^F(\d{6})(\d{3})$/.exec(lot);
    if (!match || Number(match[2]) === 0 ||
        match[1] !== packagingDateKey(wip.packLotIssueDate) ||
        Number(match[2]) !== wip.packLotSequence ||
        wip.packLotManufacturingDate !== manufacturingDate) {
      throw new Error("발급된 F 로트의 발급일·순번·제조일을 확인해주세요.");
    }
    return;
  }
  const match = lot.match(/^(\d{6})([1-9]\d*(?:\.\d+)?T)US5(\d{2})$/);
  if (!match && wip?.packLotFormat !== PACKAGING_LOT_FORMAT) return; // Preserve legacy F… lots.
  if (!match || Number(match[3]) === 0 ||
      match[1] !== packagingDateKey(manufacturingDate) || match[2] !== packagingHeight(wip.height)) {
    throw new Error("발급된 로트의 제조일 또는 높이가 라벨 정보와 다릅니다. 기존 라벨과 로트 이력을 확인해주세요.");
  }
};

// Reads only: callers can finish every transaction read before any writes.
// Counter, WIP and print job are then committed as one atomic operation.
export const preparePackagingLot = async ({ transaction, getDocRef, wip, manufacturingDate, now }) => {
  assertPackagingLotMatchesLabel(wip, manufacturingDate);
  const existing = inspectPackagingLotIdentity(wip).lot;
  if (existing) {
    return { lot: existing, wipUpdate: wip.packLot ? {} : { packLot: existing, packLotRecoveredAt: now }, counter: null };
  }
  const manufacturingDateKey = packagingDateKey(manufacturingDate);
  packagingHeight(wip.height);
  // First release is opt-in: leave disabled until the BarTender and ENC checks pass.
  // Test/experimental labels retain their existing allocation path.
  if (process.env.REACT_APP_PACKAGING_F_LOT === "true" && wip.isExperimental !== true) {
    // now is the same KST timestamp captured by the print request; never use (11) as the counter day.
    const issueDate = typeof now === "string" ? now.slice(0, 10) : "";
    const dateKey = packagingDateKey(issueDate);
    const counterRef = getDocRef("systemCounters", `packLot-${dateKey}`);
    const snap = await transaction.get(counterRef);
    const current = snap.exists() ? snap.data() : null;
    const lastSeq = current === null ? 0 : current.lastSeq;
    if (!Number.isInteger(lastSeq) || lastSeq < 0 || lastSeq >= 999 ||
        (current?.dateKey != null && current.dateKey !== dateKey)) {
      throw new Error("F 로트 순번이 올바르지 않거나 모두 사용되었습니다. 기존 발급 기록을 확인해주세요.");
    }
    const sequence = lastSeq + 1;
    const lot = `F${dateKey}${String(sequence).padStart(3, "0")}`;
    return {
      lot,
      wipUpdate: { packLot: lot, packLotCreatedAt: now, packLotManufacturingDate: manufacturingDate,
        packLotIssueDate: issueDate, packLotFormat: F_PACKAGING_LOT_FORMAT, packLotSequence: sequence },
      counter: { ref: counterRef, data: { dateKey, lastSeq: sequence, updatedAt: now } }
    };
  }
  const dateKey = manufacturingDateKey;
  // A separate namespace starts the US5 scheme at 01, independent of legacy F counters.
  // All heights, shades and split WIPs for this factory/manufacturing day share it.
  const counterRef = getDocRef("systemCounters", `packLot-US5-${dateKey}`);
  const snap = await transaction.get(counterRef);
  const lastSeq = snap.exists() ? snap.data().lastSeq : 0;
  if (!Number.isInteger(lastSeq) || lastSeq < 0 || lastSeq > 99) {
    throw new Error("로트 순번 기록이 올바르지 않습니다. 관리자 확인 후 다시 시도해주세요.");
  }
  const sequence = lastSeq + 1;
  const lot = formatPackagingLot(manufacturingDate, wip.height, sequence);
  return {
    lot,
    wipUpdate: { packLot: lot, packLotCreatedAt: now, packLotManufacturingDate: manufacturingDate,
      packLotFormat: PACKAGING_LOT_FORMAT, packLotSequence: sequence },
    counter: { ref: counterRef, data: { dateKey, manufacturingDate, factoryCode: "5", discCode: "US",
      lastSeq: sequence, updatedAt: now } }
  };
};

// A physically split child must not inherit its parent's printed LOT or print approval.
// Retain the former packaging/print records as lineage, including after a process rollback.
export const splitPackagingIdentity = wip => {
  const child = { ...wip, packagingIdentitySplit: true };
  const inherited = {};
  for (const key of Object.keys(child)) {
    if ((key === "lot" && !/^MIX-/i.test(String(child[key]))) || /^(packLot|labelPrint|labelReprint|labelLastReprint)/.test(key)) {
      inherited[key] = child[key];
      delete child[key];
    }
  }
  if (!wip.packagingIdentitySplit && isFinalLot(String(wip.mixLot || "").trim())) {
    inherited.legacyMixLot = wip.mixLot;
  }
  if (Object.keys(inherited).length) {
    child.packagingLotLineage = [...(wip.packagingLotLineage || []), { sourceWipId: wip.id, ...inherited }];
  }
  return child;
};
