/// <reference path="../pb_data/types.d.ts" />

/**
 * Server-side business validation, audit-trail immutability,
 * and automatic `reorderLevels.current_stock` synchronization
 * for `dailyTransactions` (الحركات اليومية).
 */

onRecordValidate((e) => {
  const record = e.record;
  if (!record) return e.next();

  const normalizeText = (val) => String(val || "").trim().replace(/\s+/g, " ");
  const toWesternDigits = (val) =>
    String(val || "")
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  const round6 = (val) => Math.round(Number(val) * 1e6) / 1e6;
  // `reversed_transaction` is a single relation; PocketBase may hand it back
  // as a plain string or as an array/slice depending on how it was set/loaded.
  const getReversedTransactionId = (candidate) => {
    const raw = candidate.get("reversed_transaction");
    if (Array.isArray(raw)) return normalizeText(raw[0] || "");
    if (typeof raw === "string") return normalizeText(raw);
    try {
      const viaGetter = normalizeText(candidate.getString("reversed_transaction"));
      if (viaGetter) return viaGetter;
    } catch (_) {
      // fall through to the raw value below
    }
    if (raw && typeof raw.length === "number") return normalizeText(raw[0] || "");
    return normalizeText(raw);
  };
  const extractIsoDate = (val) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(toWesternDigits(normalizeText(val)));
    return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
  };

  const parseNumberStrict = (raw, { required = false, positive = false, label = "القيمة" } = {}) => {
    if (raw === null || raw === undefined || raw === "") {
      if (required) {
        throw new BadRequestError(`${label} مطلوب ولا يمكن أن يكون فارغاً.`);
      }
      return 0;
    }
    const cleaned = toWesternDigits(String(raw)).replace(/,/g, "").trim();
    if (!cleaned) {
      if (required) {
        throw new BadRequestError(`${label} مطلوب ولا يمكن أن يكون فارغاً.`);
      }
      return 0;
    }
    const num = Number(cleaned);
    if (!Number.isFinite(num) || (positive ? num <= 0 : num < 0)) {
      throw new BadRequestError(
        positive
          ? `${label} يجب أن يكون رقماً موجباً أكبر من الصفر.`
          : `${label} يجب أن يكون رقماً موجباً أو صفراً.`
      );
    }
    return num;
  };

  // 1. Validate status & Audit Trail immutability (skip if running legacy pre-status migration)
  const hasStatusField = Boolean(record.collection().fields.getByName("status"));
  const allowedStatuses = ["مسودة", "معتمد", "ملغى"];
  const status = hasStatusField ? normalizeText(record.getString("status")) : "معتمد";
  if (hasStatusField && (!status || allowedStatuses.indexOf(status) === -1)) {
    throw new BadRequestError("حالة الحركة يجب أن تكون: مسودة أو معتمد أو ملغى.");
  }

  const cancelReason = hasStatusField ? normalizeText(record.getString("cancel_reason")) : "";
  if (cancelReason.length > 500) {
    throw new BadRequestError("سبب الإلغاء يجب ألا يتجاوز 500 حرف.");
  }

  if (hasStatusField && !record.isNew()) {
    const orig = record.original();
    if (orig) {
      const origStatus = normalizeText(orig.getString("status"));
      if (origStatus === "ملغى") {
        throw new BadRequestError("لا يمكن تعديل حركة ملغاة للحفاظ على مسار المراجعة (Audit Trail).");
      }
      if (origStatus === "معتمد") {
        if (status === "مسودة") {
          throw new BadRequestError("لا يمكن إرجاع حركة معتمدة إلى مسودة؛ استخدم الإلغاء الموثق أو الحركة العكسية.");
        }
        const sameDate = extractIsoDate(record.getString("transaction_date")) === extractIsoDate(orig.getString("transaction_date"));
        const sameTextFields =
          normalizeText(toWesternDigits(record.getString("transaction_number"))) === normalizeText(toWesternDigits(orig.getString("transaction_number"))) &&
          normalizeText(record.getString("transaction_type")) === normalizeText(orig.getString("transaction_type")) &&
          normalizeText(record.getString("from_account")) === normalizeText(orig.getString("from_account")) &&
          normalizeText(record.getString("to_account")) === normalizeText(orig.getString("to_account")) &&
          normalizeText(record.getString("item")) === normalizeText(orig.getString("item")) &&
          normalizeText(record.getString("unit")) === normalizeText(orig.getString("unit")) &&
          normalizeText(record.getString("price_list")) === normalizeText(orig.getString("price_list")) &&
          normalizeText(record.getString("notes")) === normalizeText(orig.getString("notes")) &&
          getReversedTransactionId(record) === getReversedTransactionId(orig);
        const sameNumFields =
          round6(record.get("quantity")) === round6(orig.get("quantity")) &&
          round6(record.get("unit_price")) === round6(orig.get("unit_price"));

        if (!sameDate || !sameTextFields || !sameNumFields) {
          throw new BadRequestError(
            "لا يمكن تعديل بيانات الحركة المعتمدة مباشرة؛ استخدم الإلغاء الموثق أو إنشاء حركة عكسية للحفاظ على مسار المراجعة."
          );
        }

        if (status === "ملغى" && !cancelReason) {
          throw new BadRequestError("يجب إدخال سبب الإلغاء الموثق عند إلغاء حركة معتمدة.");
        }
      }
    }
  }

  if (hasStatusField && status === "ملغى" && record.isNew() && !cancelReason) {
    throw new BadRequestError("يجب إدخال سبب الإلغاء الموثق.");
  }

  // 2. Validate transaction_date
  const rawDateStr = normalizeText(record.getString("transaction_date"));
  if (!rawDateStr) {
    throw new BadRequestError("تاريخ الحركة مطلوب.");
  }
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(toWesternDigits(rawDateStr));
  if (!dateMatch) {
    throw new BadRequestError("صيغة تاريخ الحركة غير صالحة.");
  }
  const compactDate = `${dateMatch[1]}${dateMatch[2]}${dateMatch[3]}`;

  // 3. Validate transaction_type dynamically from `operationTypes` (fallback if migration not applied yet)
  const transactionType = normalizeText(record.getString("transaction_type"));
  if (!transactionType) {
    throw new BadRequestError("نوع العملية مطلوب.");
  }

  let opTypesCol = null;
  try {
    opTypesCol = $app.findCollectionByNameOrId("operationTypes");
  } catch (_) {
    opTypesCol = null;
  }

  let opTypeRecord = null;
  if (opTypesCol) {
    try {
      opTypeRecord = $app.findFirstRecordByData("operationTypes", "name", transactionType);
    } catch (_) {
      throw new BadRequestError(`نوع العملية "${transactionType}" غير معرّف في جدول أنواع العمليات.`);
    }
    if (record.isNew() && !opTypeRecord.getBool("is_active")) {
      throw new BadRequestError(`نوع العملية "${transactionType}" معطّل حالياً.`);
    }
  }

  // 4. Validate from_account & to_account
  const fromAccountId = normalizeText(record.getString("from_account"));
  const toAccountId = normalizeText(record.getString("to_account"));
  if (!fromAccountId) {
    throw new BadRequestError("حساب المصدر (من حساب) مطلوب.");
  }
  if (!toAccountId) {
    throw new BadRequestError("حساب الوجهة (إلى حساب) مطلوب.");
  }
  if (fromAccountId === toAccountId) {
    throw new BadRequestError("لا يمكن أن يكون حساب المصدر (من حساب) هو نفس حساب الوجهة (إلى حساب).");
  }

  let fromAccountRec = null;
  let toAccountRec = null;
  try {
    fromAccountRec = $app.findRecordById("accounts", fromAccountId);
  } catch (_) {
    throw new BadRequestError("حساب المصدر (من حساب) غير موجود في دليل الحسابات.");
  }
  try {
    toAccountRec = $app.findRecordById("accounts", toAccountId);
  } catch (_) {
    throw new BadRequestError("حساب الوجهة (إلى حساب) غير موجود في دليل الحسابات.");
  }

  // Reject disabled accounts: always on new records; on existing records only
  // when the account actually changed (or a draft is being approved, which
  // also counts as introducing its accounts), so old transactions pointing
  // at a since-disabled account can still be edited without touching the
  // accounts. An account counts as enabled when the accounts collection has
  // no `is_active` field at all.
  const isDisabledAccount = (accountRec) => {
    const accountsCol = accountRec.collection();
    if (!accountsCol || !accountsCol.fields.getByName("is_active")) return false;
    return !accountRec.getBool("is_active");
  };
  const originalRecord = record.isNew() ? null : record.original();
  const approvingDraft =
    Boolean(originalRecord) &&
    normalizeText(originalRecord.getString("status")) === "مسودة" &&
    status === "معتمد";
  const fromAccountChanged =
    !originalRecord ||
    approvingDraft ||
    normalizeText(originalRecord.getString("from_account")) !== fromAccountId;
  const toAccountChanged =
    !originalRecord ||
    approvingDraft ||
    normalizeText(originalRecord.getString("to_account")) !== toAccountId;
  // Reversal exemption: only a candidate that actually undoes its target —
  // accounts exactly swapped, and the same item, unit, total_quantity,
  // resolved unit price and total price this hook is about to save (computed
  // here from the authoritative relation/price-list, mirroring sections
  // 5-7 below) — may use an account from the target's pair even when that
  // account has since been disabled. Anything else is an ordinary new
  // movement and the disabled-account rule applies normally. The exemption
  // only matters when the rule would otherwise reject a newly introduced
  // account (above).
  const reversedTransactionId = getReversedTransactionId(record);
  let isGenuineReversal = false;
  if (reversedTransactionId) {
    try {
      const reversalOriginal = $app.findRecordById("dailyTransactions", reversedTransactionId);
      const candidateItemId = normalizeText(record.getString("item"));
      const candidateUnitId = normalizeText(record.getString("unit"));
      const candidateRelations = $app.findRecordsByFilter(
        "itemUnitsRelations",
        "item = {:item} && unit = {:unit}",
        "",
        5,
        0,
        { item: candidateItemId, unit: candidateUnitId }
      );
      if (candidateRelations && candidateRelations.length > 0) {
        const candidateRelation = candidateRelations[0];
        const candidateConversion = Number(candidateRelation.get("conversion_factor"));
        const candidateQuantity = parseNumberStrict(record.get("quantity"), {
          required: true,
          positive: true,
          label: "الكمية",
        });
        const candidatePriceList = normalizeText(record.getString("price_list"));
        let candidateUnitPrice;
        if (candidatePriceList === "يدوي") {
          candidateUnitPrice = parseNumberStrict(record.get("unit_price"), {
            required: true,
            positive: false,
            label: "سعر الوحدة اليدوي",
          });
        } else {
          const candidatePriceKey = {
            "سعر شراء": "purchase_price",
            "سعر جملة": "wholesale_price",
            "سعر قطاعي": "retail_price",
            "سعر خاص": "special_price",
          }[candidatePriceList];
          candidateUnitPrice = candidatePriceKey ? Number(candidateRelation.get(candidatePriceKey)) : NaN;
        }
        const candidateTotalQuantity = round6(candidateQuantity * candidateConversion);
        const candidateTotalPrice = round6(candidateQuantity * candidateUnitPrice);
        isGenuineReversal =
          fromAccountId === normalizeText(reversalOriginal.getString("to_account")) &&
          toAccountId === normalizeText(reversalOriginal.getString("from_account")) &&
          candidateItemId === normalizeText(reversalOriginal.getString("item")) &&
          candidateUnitId === normalizeText(reversalOriginal.getString("unit")) &&
          round6(candidateTotalQuantity) === round6(reversalOriginal.get("total_quantity")) &&
          round6(candidateUnitPrice) === round6(reversalOriginal.get("unit_price")) &&
          round6(candidateTotalPrice) === round6(reversalOriginal.get("total_price"));
      }
    } catch (_) {
      isGenuineReversal = false;
    }
  }
  if (fromAccountChanged && !isGenuineReversal && isDisabledAccount(fromAccountRec)) {
    throw new BadRequestError(
      `حساب المصدر "${normalizeText(fromAccountRec.getString("name"))}" معطّل حالياً؛ لا يمكن تسجيل حركة جديدة عليه.`
    );
  }
  if (toAccountChanged && !isGenuineReversal && isDisabledAccount(toAccountRec)) {
    throw new BadRequestError(
      `حساب الوجهة "${normalizeText(toAccountRec.getString("name"))}" معطّل حالياً؛ لا يمكن تسجيل حركة جديدة عليه.`
    );
  }

  // Enforce dynamic account category rules from `operationTypes` (swapped for reversals)
  if (opTypeRecord) {
    const isReversal = hasStatusField && Boolean(getReversedTransactionId(record));
    const rawFromSets = (opTypeRecord.getStringSlice("allowed_from_sets") || []).filter(Boolean);
    const rawToSets = (opTypeRecord.getStringSlice("allowed_to_sets") || []).filter(Boolean);
    const allowedFromSetIds = isReversal ? rawToSets : rawFromSets;
    const allowedToSetIds = isReversal ? rawFromSets : rawToSets;

    const fromSetId = normalizeText(fromAccountRec.getString("account_set"));
    const toSetId = normalizeText(toAccountRec.getString("account_set"));

    const getSetNameById = (setId) => {
      if (!setId) return "";
      try {
        return normalizeText($app.findRecordById("accountsSets", setId).getString("name"));
      } catch (_) {
        return setId;
      }
    };

    if (allowedFromSetIds.length > 0 && allowedFromSetIds.indexOf(fromSetId) === -1) {
      throw new BadRequestError(`فئة حساب المصدر ("${getSetNameById(fromSetId)}") غير صالحة لنوع العملية "${transactionType}".`);
    }
    if (allowedToSetIds.length > 0 && allowedToSetIds.indexOf(toSetId) === -1) {
      throw new BadRequestError(`فئة حساب الوجهة ("${getSetNameById(toSetId)}") غير صالحة لنوع العملية "${transactionType}".`);
    }
  }

  // 5. Validate item, unit, and strict membership in itemUnitsRelations
  const itemId = normalizeText(record.getString("item"));
  const unitId = normalizeText(record.getString("unit"));
  if (!itemId) {
    throw new BadRequestError("الصنف مطلوب.");
  }
  if (!unitId) {
    throw new BadRequestError("الوحدة مطلوبة.");
  }

  try {
    $app.findRecordById("items", itemId);
  } catch (_) {
    throw new BadRequestError("الصنف المحدد غير موجود.");
  }
  try {
    $app.findRecordById("units", unitId);
  } catch (_) {
    throw new BadRequestError("الوحدة المحددة غير موجودة.");
  }

  const matchedRelations = $app.findRecordsByFilter(
    "itemUnitsRelations",
    "item = {:item} && unit = {:unit}",
    "",
    5,
    0,
    { item: itemId, unit: unitId }
  );
  if (!matchedRelations || matchedRelations.length === 0) {
    throw new BadRequestError("الوحدة المختارة غير مرتبطة بهذا الصنف في جدول علاقة الأصناف بالوحدات.");
  }
  const relation = matchedRelations[0];

  // 6. Authoritative conversion_factor & quantity & total_quantity
  const conversionFactor = Number(relation.get("conversion_factor"));
  if (!Number.isFinite(conversionFactor) || conversionFactor <= 0) {
    throw new BadRequestError("معامل التحويل المسجل في علاقة الصنف بالوحدة غير صالح.");
  }

  const quantity = parseNumberStrict(record.get("quantity"), {
    required: true,
    positive: true,
    label: "الكمية",
  });
  const totalQuantity = round6(quantity * conversionFactor);

  // 7. Validate price_list & unit_price & total_price
  const priceListMap = {
    "سعر شراء": "purchase_price",
    "سعر جملة": "wholesale_price",
    "سعر قطاعي": "retail_price",
    "سعر خاص": "special_price",
  };
  const allowedPriceLists = ["سعر شراء", "سعر جملة", "سعر قطاعي", "سعر خاص", "يدوي"];
  const priceList = normalizeText(record.getString("price_list"));
  if (!priceList || allowedPriceLists.indexOf(priceList) === -1) {
    throw new BadRequestError("قائمة الأسعار المحددة غير صالحة.");
  }

  let resolvedUnitPrice = 0;
  if (priceList === "يدوي") {
    resolvedUnitPrice = parseNumberStrict(record.get("unit_price"), {
      required: true,
      positive: false,
      label: "سعر الوحدة اليدوي",
    });
  } else {
    const priceKey = priceListMap[priceList];
    const indicativePrice = Number(relation.get(priceKey));
    if (!Number.isFinite(indicativePrice) || indicativePrice <= 0) {
      throw new BadRequestError(`"${priceList}" غير محدد لهذه الوحدة في جدول علاقة الأصناف بالوحدات.`);
    }
    resolvedUnitPrice = indicativePrice;
  }

  const totalPrice = round6(quantity * resolvedUnitPrice);

  // 8. Validate or auto-generate transaction_number
  let transactionNumber = normalizeText(toWesternDigits(record.getString("transaction_number")));
  if (!transactionNumber || transactionNumber.toUpperCase() === "AUTO") {
    const prefix = `OP-${compactDate}-`;
    const sameDayRecords = $app.findRecordsByFilter(
      "dailyTransactions",
      "transaction_number ~ {:prefix}",
      "",
      500,
      0,
      { prefix }
    );
    let maxSeq = 0;
    for (const rec of sameDayRecords) {
      if (rec.id === record.id) continue;
      const numStr = String(rec.getString("transaction_number") || "");
      if (numStr.indexOf(prefix) === 0) {
        const tail = numStr.slice(prefix.length);
        const parsedSeq = parseInt(tail, 10);
        if (Number.isFinite(parsedSeq) && parsedSeq > maxSeq) {
          maxSeq = parsedSeq;
        }
      }
    }
    const nextSeq = String(maxSeq + 1).padStart(3, "0");
    transactionNumber = `${prefix}${nextSeq}`;
  }
  if (transactionNumber.length > 60) {
    throw new BadRequestError("رقم العملية يجب ألا يتجاوز 60 حرفاً.");
  }

  // 9. Validate reversed_transaction if present
  const reversedTransaction = hasStatusField ? getReversedTransactionId(record) : "";
  if (reversedTransaction.length > 60) {
    throw new BadRequestError("مرجع الحركة العكسية يجب ألا يتجاوز 60 حرفاً.");
  }
  // Run the link checks on creation, whenever the link changes on an existing
  // record, and when a draft carrying a link is approved. (PocketBase would
  // otherwise let an update point a reversal at a missing/draft transaction
  // or at one that already has a reversal.)
  const originalRecordForLink = record.isNew() ? null : record.original();
  const originalReversedTransaction = originalRecordForLink
    ? getReversedTransactionId(originalRecordForLink)
    : "";
  const originalLinkStatus = originalRecordForLink
    ? normalizeText(originalRecordForLink.getString("status"))
    : "";
  const linkChanged = reversedTransaction !== originalReversedTransaction;
  const approvingWithLink =
    Boolean(reversedTransaction) && status === "معتمد" && originalLinkStatus !== "معتمد";
  if (reversedTransaction && (record.isNew() || linkChanged || approvingWithLink)) {
    let origTx = null;
    try {
      origTx = $app.findRecordById("dailyTransactions", reversedTransaction);
    } catch (_) {
      throw new BadRequestError("الحركة الأصلية المراد عكسها غير موجودة.");
    }
    if (normalizeText(origTx.getString("status")) !== "معتمد") {
      throw new BadRequestError("يمكن إنشاء حركة عكسية للحركات المعتمدة فقط.");
    }
    const existingReversals = $app.findRecordsByFilter(
      "dailyTransactions",
      "reversed_transaction = {:origId} && status != 'ملغى'",
      "",
      2,
      0,
      { origId: reversedTransaction }
    );
    const otherReversals = existingReversals.filter((r) => r.id !== record.id);
    if (otherReversals.length > 0) {
      throw new BadRequestError("تم إنشاء حركة عكسية لهذه الحركة مسبقاً.");
    }
  }

  // 10. Notes
  const notes = normalizeText(record.getString("notes"));
  if (notes.length > 500) {
    throw new BadRequestError("الملاحظات يجب ألا تتجاوز 500 حرف.");
  }

  record.set("transaction_number", transactionNumber);
  record.set("transaction_type", transactionType);
  record.set("from_account", fromAccountId);
  record.set("to_account", toAccountId);
  record.set("item", itemId);
  record.set("unit", unitId);
  record.set("quantity", quantity);
  record.set("conversion_factor", conversionFactor);
  record.set("total_quantity", totalQuantity);
  record.set("price_list", priceList);
  record.set("unit_price", resolvedUnitPrice);
  record.set("total_price", totalPrice);
  if (hasStatusField) {
    record.set("status", status);
    record.set("cancel_reason", cancelReason);
    record.set("reversed_transaction", reversedTransaction);
  }
  record.set("notes", notes);

  return e.next();
}, "dailyTransactions");

onRecordDelete((e) => {
  const record = e.record;
  if (!record) return e.next();

  // A transaction that an existing reversal points at must be kept: PocketBase
  // would otherwise clear the reversal's link on delete without validation,
  // silently losing the audit trail (this also covers legacy links to drafts).
  const linkedReversals = $app.findRecordsByFilter(
    "dailyTransactions",
    "reversed_transaction = {:origId} && status != ''",
    "",
    1,
    0,
    { origId: record.id }
  );
  if (linkedReversals.length > 0) {
    throw new BadRequestError(
      "لا يمكن حذف حركة مرتبطة بحركة عكسية؛ احتفظ بها للحفاظ على مسار المراجعة."
    );
  }

  const status = String(record.getString("status") || "").trim();
  if (status === "معتمد" || status === "ملغى") {
    throw new BadRequestError(
      "لا يمكن حذف حركة معتمدة أو ملغاة للحفاظ على مسار المراجعة (Audit Trail). يمكن حذف المسودات فقط."
    );
  }

  return e.next();
}, "dailyTransactions");

onRecordAfterCreateSuccess((e) => {
  const record = e.record;
  if (!record) return e.next();
  if (String(record.getString("status") || "").trim() !== "معتمد") return e.next();

  const round6 = (v) => Math.round(Number(v) * 1e6) / 1e6;
  const syncPair = (whId, itemId) => {
    if (!whId || !itemId) return;
    let reorders = [];
    try {
      reorders = $app.findRecordsByFilter(
        "reorderLevels",
        "warehouse = {:wh} && item = {:itm}",
        "",
        5,
        0,
        { wh: whId, itm: itemId }
      );
    } catch (_) {
      return;
    }
    if (!reorders || reorders.length === 0) return;

    const approvedTxs = $app.findRecordsByFilter(
      "dailyTransactions",
      "status = 'معتمد' && item = {:itm} && (from_account = {:wh} || to_account = {:wh})",
      "",
      5000,
      0,
      { wh: whId, itm: itemId }
    );
    let baseNet = 0;
    for (const tx of approvedTxs) {
      const qty = Number(tx.get("total_quantity")) || 0;
      if (tx.getString("to_account") === whId) baseNet += qty;
      if (tx.getString("from_account") === whId) baseNet -= qty;
    }

    for (const rl of reorders) {
      const rlUnit = rl.getString("unit");
      let factor = 1;
      if (rlUnit) {
        const rels = $app.findRecordsByFilter(
          "itemUnitsRelations",
          "item = {:itm} && unit = {:unit}",
          "",
          2,
          0,
          { itm: itemId, unit: rlUnit }
        );
        if (rels.length > 0 && Number(rels[0].get("conversion_factor")) > 0) {
          factor = Number(rels[0].get("conversion_factor"));
        }
      }
      rl.set("current_stock", round6(baseNet / factor));
      $app.save(rl);
    }
  };

  const itemId = record.getString("item");
  syncPair(record.getString("from_account"), itemId);
  syncPair(record.getString("to_account"), itemId);
  return e.next();
}, "dailyTransactions");

onRecordAfterUpdateSuccess((e) => {
  const record = e.record;
  if (!record) return e.next();

  const orig = record.original();
  const curStatus = String(record.getString("status") || "").trim();
  const origStatus = orig ? String(orig.getString("status") || "").trim() : "";
  if (curStatus !== "معتمد" && origStatus !== "معتمد") return e.next();

  const round6 = (v) => Math.round(Number(v) * 1e6) / 1e6;
  const seen = new Set();
  const syncPair = (whId, itemId) => {
    if (!whId || !itemId) return;
    const key = `${whId}::${itemId}`;
    if (seen.has(key)) return;
    seen.add(key);

    let reorders = [];
    try {
      reorders = $app.findRecordsByFilter(
        "reorderLevels",
        "warehouse = {:wh} && item = {:itm}",
        "",
        5,
        0,
        { wh: whId, itm: itemId }
      );
    } catch (_) {
      return;
    }
    if (!reorders || reorders.length === 0) return;

    const approvedTxs = $app.findRecordsByFilter(
      "dailyTransactions",
      "status = 'معتمد' && item = {:itm} && (from_account = {:wh} || to_account = {:wh})",
      "",
      5000,
      0,
      { wh: whId, itm: itemId }
    );
    let baseNet = 0;
    for (const tx of approvedTxs) {
      const qty = Number(tx.get("total_quantity")) || 0;
      if (tx.getString("to_account") === whId) baseNet += qty;
      if (tx.getString("from_account") === whId) baseNet -= qty;
    }

    for (const rl of reorders) {
      const rlUnit = rl.getString("unit");
      let factor = 1;
      if (rlUnit) {
        const rels = $app.findRecordsByFilter(
          "itemUnitsRelations",
          "item = {:itm} && unit = {:unit}",
          "",
          2,
          0,
          { itm: itemId, unit: rlUnit }
        );
        if (rels.length > 0 && Number(rels[0].get("conversion_factor")) > 0) {
          factor = Number(rels[0].get("conversion_factor"));
        }
      }
      rl.set("current_stock", round6(baseNet / factor));
      $app.save(rl);
    }
  };

  syncPair(record.getString("from_account"), record.getString("item"));
  syncPair(record.getString("to_account"), record.getString("item"));
  if (orig) {
    syncPair(orig.getString("from_account"), orig.getString("item"));
    syncPair(orig.getString("to_account"), orig.getString("item"));
  }
  return e.next();
}, "dailyTransactions");

onRecordAfterDeleteSuccess((e) => {
  const record = e.record;
  if (!record) return e.next();
  if (String(record.getString("status") || "").trim() !== "معتمد") return e.next();

  const round6 = (v) => Math.round(Number(v) * 1e6) / 1e6;
  const syncPair = (whId, itemId) => {
    if (!whId || !itemId) return;
    let reorders = [];
    try {
      reorders = $app.findRecordsByFilter(
        "reorderLevels",
        "warehouse = {:wh} && item = {:itm}",
        "",
        5,
        0,
        { wh: whId, itm: itemId }
      );
    } catch (_) {
      return;
    }
    if (!reorders || reorders.length === 0) return;

    const approvedTxs = $app.findRecordsByFilter(
      "dailyTransactions",
      "status = 'معتمد' && item = {:itm} && (from_account = {:wh} || to_account = {:wh})",
      "",
      5000,
      0,
      { wh: whId, itm: itemId }
    );
    let baseNet = 0;
    for (const tx of approvedTxs) {
      const qty = Number(tx.get("total_quantity")) || 0;
      if (tx.getString("to_account") === whId) baseNet += qty;
      if (tx.getString("from_account") === whId) baseNet -= qty;
    }

    for (const rl of reorders) {
      const rlUnit = rl.getString("unit");
      let factor = 1;
      if (rlUnit) {
        const rels = $app.findRecordsByFilter(
          "itemUnitsRelations",
          "item = {:itm} && unit = {:unit}",
          "",
          2,
          0,
          { itm: itemId, unit: rlUnit }
        );
        if (rels.length > 0 && Number(rels[0].get("conversion_factor")) > 0) {
          factor = Number(rels[0].get("conversion_factor"));
        }
      }
      rl.set("current_stock", round6(baseNet / factor));
      $app.save(rl);
    }
  };

  const itemId = record.getString("item");
  syncPair(record.getString("from_account"), itemId);
  syncPair(record.getString("to_account"), itemId);
  return e.next();
}, "dailyTransactions");
