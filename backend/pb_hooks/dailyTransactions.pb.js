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

  // Defined once, up front: several sections below revalidate differently
  // when this save introduces a posting (a brand-new record or the
  // approval of an existing draft).
  const originalRecord = record.isNew() ? null : record.original();
  const approvingDraft =
    Boolean(originalRecord) &&
    normalizeText(originalRecord.getString("status")) === "مسودة" &&
    status === "معتمد";

  if (hasStatusField && !record.isNew()) {
    const orig = record.original();
    if (orig) {
      const origStatus = normalizeText(orig.getString("status"));
      if (origStatus === "ملغى") {
        throw new BadRequestError("لا يمكن تعديل حركة ملغاة للحفاظ على مسار المراجعة (Audit Trail).");
      }
      if (origStatus === "معتمد") {
        if (status === "مسودة") {
          throw new BadRequestError("لا يمكن إرجاع حركة معتمدة إلى مسودة؛ لتصحيحها أنشئ حركة عكسية.");
        }
        // Approved records are never cancelled in place: cancellation would
        // retroactively erase their effect from the original date (and would
        // double-negate stock if a reversal already exists). The only
        // correction path for an approved record is a reversal entry.
        if (status === "ملغى") {
          throw new BadRequestError("لا يمكن إلغاء حركة معتمدة؛ لتصحيحها أو إبطال أثرها أنشئ حركة عكسية موثّقة.");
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
            "لا يمكن تعديل بيانات الحركة المعتمدة مباشرة؛ إنشاء حركة عكسية هو السبيل الوحيد لتصحيحها للحفاظ على مسار المراجعة."
          );
        }
      }
      // Drafts may be cancelled (documented discard), but always with a reason.
      if (origStatus === "مسودة" && status === "ملغى" && !cancelReason) {
        throw new BadRequestError("يجب إدخال سبب الإلغاء الموثق عند إلغاء مسودة.");
      }

    }
  }

  // A record cannot be born cancelled: create it as a draft first, then
  // cancel the draft with a documented reason.
  if (hasStatusField && status === "ملغى" && record.isNew()) {
    throw new BadRequestError("لا يمكن إنشاء حركة بحالة ملغاة مباشرة؛ أنشئها مسودة ثم ألغِها بسبب موثّق.");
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
  const isoDate = `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`;
  // Reject impossible calendar dates (e.g. 2026-02-31) and future-dated
  // movements: an approved future entry would hit current stock immediately.
  const parsedDate = new Date(Date.UTC(Number(dateMatch[1]), Number(dateMatch[2]) - 1, Number(dateMatch[3])));
  if (
    parsedDate.getUTCFullYear() !== Number(dateMatch[1]) ||
    parsedDate.getUTCMonth() !== Number(dateMatch[2]) - 1 ||
    parsedDate.getUTCDate() !== Number(dateMatch[3])
  ) {
    throw new BadRequestError("تاريخ الحركة غير صالح تقويمياً.");
  }
  const nowForDate = new Date();
  // One-day tolerance for server/client timezone skew: a server running in
  // UTC would otherwise reject "today" for users ahead of UTC during their
  // first hours of the day. Dates beyond tomorrow stay rejected.
  const tomorrowDate = new Date(
    Date.UTC(nowForDate.getFullYear(), nowForDate.getMonth(), nowForDate.getDate()) + 86400000
  );
  const tomorrowIso = `${tomorrowDate.getUTCFullYear()}-${String(tomorrowDate.getUTCMonth() + 1).padStart(2, "0")}-${String(tomorrowDate.getUTCDate()).padStart(2, "0")}`;
  if (isoDate > tomorrowIso) {
    throw new BadRequestError("لا يمكن تسجيل حركة بتاريخ مستقبلي.");
  }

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
    // A genuine reversal may still reference a since-deactivated operation
    // type (it only undoes an already-posted record); section 9 enforces the
    // full mirroring against its target before anything is saved.
    let reversalCandidateIdForType = "";
    if (hasStatusField) {
      try {
        reversalCandidateIdForType = getReversedTransactionId(record);
      } catch (_) {
        reversalCandidateIdForType = "";
      }
    }
    // Revalidated at approval as well as creation: deactivating the type
    // after a draft was entered must block its approval (genuine
    // reversals exempt — they only undo an already-posted movement).
    if ((record.isNew() || approvingDraft) && !reversalCandidateIdForType && !opTypeRecord.getBool("is_active")) {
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

  // 5. Validate item, unit, and strict membership in itemUnitsRelations
  const itemId = normalizeText(record.getString("item"));
  const unitId = normalizeText(record.getString("unit"));
  if (!itemId) {
    throw new BadRequestError("الصنف مطلوب.");
  }
  if (!unitId) {
    throw new BadRequestError("الوحدة مطلوبة.");
  }

  let itemRecord = null;
  try {
    itemRecord = $app.findRecordById("items", itemId);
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

  // 6. Authoritative conversion_factor & quantity & total_quantity.
  // Snapshot precedence: a genuine reversal mirrors its target's saved
  // conversion factor; an existing record whose item/unit are unchanged
  // keeps its own saved factor (approved records stay frozen and a draft
  // keeps the economics captured when it was entered, even if the unit
  // relation is edited afterwards); only brand-new movements (or drafts
  // whose item/unit changed) resolve the factor from the current relation.
  const relationConversionFactor = Number(relation.get("conversion_factor"));
  if (!Number.isFinite(relationConversionFactor) || relationConversionFactor <= 0) {
    throw new BadRequestError("معامل التحويل المسجل في علاقة الصنف بالوحدة غير صالح.");
  }

  const quantity = parseNumberStrict(record.get("quantity"), {
    required: true,
    positive: true,
    label: "الكمية",
  });

  const existingOriginalForSnapshot = record.isNew() ? null : record.original();
  const sameItemUnitAsOriginal = Boolean(
    existingOriginalForSnapshot &&
    normalizeText(existingOriginalForSnapshot.getString("item")) === itemId &&
    normalizeText(existingOriginalForSnapshot.getString("unit")) === unitId
  );
  let reversalTargetRecord = null;
  const reversedIdForSnapshot = hasStatusField ? getReversedTransactionId(record) : "";
  if (reversedIdForSnapshot) {
    try {
      reversalTargetRecord = $app.findRecordById("dailyTransactions", reversedIdForSnapshot);
    } catch (_) {
      reversalTargetRecord = null;
    }
  }
  const isReversalMirrorCandidate = Boolean(
    reversalTargetRecord &&
    fromAccountId === normalizeText(reversalTargetRecord.getString("to_account")) &&
    toAccountId === normalizeText(reversalTargetRecord.getString("from_account")) &&
    itemId === normalizeText(reversalTargetRecord.getString("item")) &&
    unitId === normalizeText(reversalTargetRecord.getString("unit")) &&
    round6(quantity) === round6(reversalTargetRecord.get("quantity"))
  );

  let conversionFactor = relationConversionFactor;
  if (isReversalMirrorCandidate) {
    conversionFactor = Number(reversalTargetRecord.get("conversion_factor"));
    if (!Number.isFinite(conversionFactor) || conversionFactor <= 0) {
      throw new BadRequestError("معامل تحويل الحركة الأصلية المحفوظ غير صالح لاعتماد الحركة العكسية.");
    }
  } else if (sameItemUnitAsOriginal) {
    const frozenFactor = Number(existingOriginalForSnapshot.get("conversion_factor"));
    if (Number.isFinite(frozenFactor) && frozenFactor > 0) {
      conversionFactor = frozenFactor;
    }
  }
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

  let effectivePriceList = priceList;
  let resolvedUnitPrice = 0;
  if (isReversalMirrorCandidate) {
    resolvedUnitPrice = Number(reversalTargetRecord.get("unit_price"));
    if (!Number.isFinite(resolvedUnitPrice) || resolvedUnitPrice < 0) {
      throw new BadRequestError("سعر وحدة الحركة الأصلية المحفوظ غير صالح لاعتماد الحركة العكسية.");
    }
    // Relabel snapshot-priced reversals as manual only while they are not
    // yet approved: relabelling an already-approved record would silently
    // change a stored field that the immutability check compares.
    if (
      record.isNew() ||
      !existingOriginalForSnapshot ||
      normalizeText(existingOriginalForSnapshot.getString("status")) !== "معتمد"
    ) {
      effectivePriceList = "يدوي";
    }
  } else if (priceList === "يدوي") {
    resolvedUnitPrice = parseNumberStrict(record.get("unit_price"), {
      required: true,
      positive: false,
      label: "سعر الوحدة اليدوي",
    });
  } else {
    const frozenIndicativePrice =
      sameItemUnitAsOriginal &&
      normalizeText(existingOriginalForSnapshot.getString("price_list")) === priceList
        ? Number(existingOriginalForSnapshot.get("unit_price"))
        : NaN;
    if (Number.isFinite(frozenIndicativePrice) && frozenIndicativePrice > 0) {
      resolvedUnitPrice = frozenIndicativePrice;
    } else {
      const priceKey = priceListMap[priceList];
      const indicativePrice = Number(relation.get(priceKey));
      if (!Number.isFinite(indicativePrice) || indicativePrice <= 0) {
        throw new BadRequestError(`"${priceList}" غير محدد لهذه الوحدة في جدول علاقة الأصناف بالوحدات.`);
      }
      resolvedUnitPrice = indicativePrice;
    }
  }

  const totalPrice = round6(quantity * resolvedUnitPrice);
  const isGenuineReversal = Boolean(
    isReversalMirrorCandidate &&
    round6(totalQuantity) === round6(reversalTargetRecord.get("total_quantity")) &&
    round6(totalPrice) === round6(reversalTargetRecord.get("total_price"))
  );

  // Reject disabled accounts: always on new records; on existing records only
  // when the account actually changed (or a draft is being approved, which
  // also counts as introducing its accounts), so old transactions pointing
  // at a since-disabled account can still be edited without touching the
  // accounts. An account counts as enabled when the accounts collection has
  // no `is_active` field at all. This runs after sections 5-7 so the
  // genuine-reversal test below can compare the values this hook is about
  // to save, not the raw submitted input.
  const isDisabledAccount = (accountRec) => {
    const accountsCol = accountRec.collection();
    if (!accountsCol || !accountsCol.fields.getByName("is_active")) return false;
    return !accountRec.getBool("is_active");
  };
  const fromAccountChanged =
    !originalRecord ||
    approvingDraft ||
    normalizeText(originalRecord.getString("from_account")) !== fromAccountId;
  const toAccountChanged =
    !originalRecord ||
    approvingDraft ||
    normalizeText(originalRecord.getString("to_account")) !== toAccountId;
  // Reversal exemption: only a candidate that actually undoes its target —
  // accounts exactly swapped, same item and unit, and the computed
  // total_quantity and total_price equal to the target's saved values —
  // may use an account from the target's pair even when that account has
  // since been disabled. Anything else is an ordinary new movement and the
  // disabled-account rule applies normally. The exemption only matters when
  // the rule would otherwise reject a newly introduced account (above).
  // `isGenuineReversal` was computed in sections 6-7 from the snapshot
  // values this hook is about to save (see above).
  // Disabled item / item category: checked when a posting is introduced
  // (new record or draft approval) with the same genuine-reversal
  // exemption as disabled accounts. Plain draft edits stay possible.
  if ((record.isNew() || approvingDraft) && !isGenuineReversal) {
    const itemCol = itemRecord.collection();
    if (itemCol && itemCol.fields.getByName("is_active") && !itemRecord.getBool("is_active")) {
      throw new BadRequestError(
        `الصنف "${normalizeText(itemRecord.getString("name"))}" معطّل حالياً؛ لا يمكن تسجيل حركة جديدة عليه.`
      );
    }
    const itemSetId = normalizeText(itemRecord.getString("item_set"));
    if (itemSetId) {
      let itemSetRecord = null;
      try {
        itemSetRecord = $app.findRecordById("itemsSets", itemSetId);
      } catch (_) {
        itemSetRecord = null;
      }
      if (itemSetRecord) {
        const itemSetCol = itemSetRecord.collection();
        if (itemSetCol && itemSetCol.fields.getByName("is_active") && !itemSetRecord.getBool("is_active")) {
          throw new BadRequestError(
            `فئة الصنف "${normalizeText(itemSetRecord.getString("name"))}" معطّلة حالياً؛ لا يمكن تسجيل حركة جديدة على أصنافها.`
          );
        }
      }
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

    // An exact mirror of an already-posted target (including a reversal of
    // a reversal, whose direction matches the original type again) is
    // exempt from the swapped-set test: section 9 enforces the full
    // mirroring against the target's actual accounts.
    if (!isReversalMirrorCandidate) {
      // An unconfigured type (empty allowed sets on either side) must not
      // silently accept any account when a posting is introduced.
      if ((record.isNew() || approvingDraft) && (allowedFromSetIds.length === 0 || allowedToSetIds.length === 0)) {
        throw new BadRequestError(
          `نوع العملية "${transactionType}" غير مهيأ بعد: لم تُحدَّد فئات الحسابات المسموحة لجميع الجهات؛ أكمل إعداد النوع أولاً.`
        );
      }
      if (allowedFromSetIds.length > 0 && allowedFromSetIds.indexOf(fromSetId) === -1) {
        throw new BadRequestError(`فئة حساب المصدر ("${getSetNameById(fromSetId)}") غير صالحة لنوع العملية "${transactionType}".`);
      }
      if (allowedToSetIds.length > 0 && allowedToSetIds.indexOf(toSetId) === -1) {
        throw new BadRequestError(`فئة حساب الوجهة ("${getSetNameById(toSetId)}") غير صالحة لنوع العملية "${transactionType}".`);
      }
    }
  }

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

  // 8b. Invoice closure + header consistency: lines sharing one
  // transaction number form a single invoice. A number whose lines are
  // ALL cancelled is a closed invoice — no new line may be created under
  // it, whatever the writer (manual/quick entry, Excel, raw API); this
  // mirrors the browser, which refuses cancelled sources and omits them
  // from invoice suggestions. Live lines must agree on date, type and
  // both accounts with the group's canonical (earliest-created, then id)
  // line. The canonical line defines the header, but it may not change
  // that header alone while approved siblings (whose header is frozen)
  // exist; notes-only edits and all-draft groups stay editable, and a
  // uniform change goes through bulk edit. Cancelling is exempt.
  if (hasStatusField && status !== "ملغى") {
    // Separate existence queries (limit 1) for closure/approved-sibling
    // checks and a live-only query for the canonical line: filtering
    // cancelled rows out of one capped result set could hide every live
    // sibling of a very large invoice and bypass these rules.
    // Closure existence is only consulted for brand-new lines, so skip
    // the lookup entirely on updates.
    const anyMember = record.isNew()
      ? $app.findRecordsByFilter(
          "dailyTransactions",
          "transaction_number = {:num} && id != {:self}",
          "",
          1,
          0,
          { num: transactionNumber, self: record.id }
        )
      : [];
    const groupMembers = $app.findRecordsByFilter(
      "dailyTransactions",
      "transaction_number = {:num} && status != 'ملغى' && id != {:self}",
      "created,id",
      500,
      0,
      { num: transactionNumber, self: record.id }
    );
    if (record.isNew() && anyMember.length > 0 && groupMembers.length === 0) {
      throw new BadRequestError(
        "لا يمكن إنشاء بند جديد برقم عملية يخص فاتورة ملغاة بالكامل ومغلقة؛ استخدم رقم عملية جديداً."
      );
    }
    if (groupMembers.length > 0) {
      const createdKey = (created, id) =>
        `${normalizeText(created) || "9999-12-31T23:59:59.000Z"}|${normalizeText(id)}`;
      const candidates = groupMembers
        .map((r) => ({ id: r.id, createdKey: createdKey(r.getString("created"), r.id) }))
        .concat(
          record.isNew()
            ? []
            : [{ id: record.id, createdKey: createdKey(record.getString("created"), record.id) }]
        )
        .sort((a, b) => (a.createdKey < b.createdKey ? -1 : a.createdKey > b.createdKey ? 1 : 0));
      const canonicalIsSelf = !record.isNew() && candidates.length > 0 && candidates[0].id === record.id;
      if (canonicalIsSelf) {
        const origTx = originalRecord;
        const headerChanged = Boolean(
          origTx &&
          (extractIsoDate(origTx.getString("transaction_date")) !== isoDate ||
            normalizeText(origTx.getString("transaction_type")) !== transactionType ||
            normalizeText(origTx.getString("from_account")) !== fromAccountId ||
            normalizeText(origTx.getString("to_account")) !== toAccountId)
        );
        const hasApprovedSibling =
          headerChanged &&
          $app.findRecordsByFilter(
            "dailyTransactions",
            "transaction_number = {:num} && status = 'معتمد' && id != {:self}",
            "",
            1,
            0,
            { num: transactionNumber, self: record.id }
          ).length > 0;
        if (hasApprovedSibling) {
          throw new BadRequestError(
            "لا يمكن تغيير ترويسة الفاتورة من بندها الأقدم وحده بينما توجد بنود معتمدة في نفس الفاتورة؛ غيّر الترويسة عبر التعديل الجماعي لكل بنود الفاتورة."
          );
        }
      } else {
        const canonical = groupMembers[0];
        const headerMismatch =
          extractIsoDate(canonical.getString("transaction_date")) !== isoDate ||
          normalizeText(canonical.getString("transaction_type")) !== transactionType ||
          normalizeText(canonical.getString("from_account")) !== fromAccountId ||
          normalizeText(canonical.getString("to_account")) !== toAccountId;
        if (headerMismatch) {
          throw new BadRequestError(
            "بنود نفس رقم العملية يجب أن تتفق في التاريخ ونوع العملية وحسابي المصدر والوجهة مع ترويسة الفاتورة القائمة."
          );
        }
      }
    }
  }

  // 9. Validate reversed_transaction if present
  const reversedTransaction = hasStatusField ? getReversedTransactionId(record) : "";
  if (reversedTransaction.length > 60) {
    throw new BadRequestError("مرجع الحركة العكسية يجب ألا يتجاوز 60 حرفاً.");
  }
  // Whenever a link to a reversed transaction is present, the record must
  // be a genuine reversal of that target: target exists and is approved, no
  // other active reversal for it, accounts exactly swapped, same type,
  // item, unit and quantity, saved totals mirroring the target, dated no
  // earlier than the target, and carrying a documented reason in its notes.
  // Running this on every save (not only creation/approval) prevents an
  // update from quietly turning a reversal into an unrelated movement.
  if (reversedTransaction) {
    if (!reversalTargetRecord) {
      throw new BadRequestError("الحركة الأصلية المراد عكسها غير موجودة.");
    }
    const origTx = reversalTargetRecord;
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
    const mirrorsTarget =
      normalizeText(origTx.getString("transaction_type")) === transactionType &&
      fromAccountId === normalizeText(origTx.getString("to_account")) &&
      toAccountId === normalizeText(origTx.getString("from_account")) &&
      itemId === normalizeText(origTx.getString("item")) &&
      unitId === normalizeText(origTx.getString("unit")) &&
      round6(quantity) === round6(origTx.get("quantity"));
    if (!mirrorsTarget) {
      throw new BadRequestError(
        "الحركة العكسية يجب أن تعكس الحركة الأصلية بالكامل: نفس نوع العملية والصنف والوحدة والكمية، مع عكس حسابي المصدر والوجهة."
      );
    }
    if (
      round6(conversionFactor) !== round6(origTx.get("conversion_factor")) ||
      round6(totalQuantity) !== round6(origTx.get("total_quantity")) ||
      round6(totalPrice) !== round6(origTx.get("total_price"))
    ) {
      throw new BadRequestError(
        "إجماليات الحركة العكسية (معامل التحويل والكمية الأساسية والقيمة) يجب أن تطابق إجماليات الحركة الأصلية المحفوظة."
      );
    }
    if (isoDate < extractIsoDate(origTx.getString("transaction_date"))) {
      throw new BadRequestError("لا يمكن أن يسبق تاريخ الحركة العكسية تاريخ الحركة الأصلية.");
    }
    // Exception: cancelling a draft reversal (documented in cancel_reason,
    // enforced in section 1) with the audit link intact must stay possible
    // even for legacy drafts created before the notes requirement, since
    // cancellation has no stock effect. Edits and approvals keep the full
    // reason requirement.
    const isDocumentedDraftCancel =
      Boolean(originalRecord) &&
      normalizeText(originalRecord.getString("status")) === "مسودة" &&
      status === "ملغى" &&
      Boolean(cancelReason) &&
      getReversedTransactionId(originalRecord) === reversedTransaction;
    if (!isDocumentedDraftCancel && !normalizeText(record.getString("notes"))) {
      throw new BadRequestError("سبب إنشاء الحركة العكسية مطلوب ويُدوَّن في ملاحظات الحركة.");
    }
  }

  // 10. Stock availability (runs after reversal validation so duplicate/
  // non-mirroring reversals report their specific error first): a newly
  // approved outflow from a stock-holding
  // location (warehouse / sales outlet / vehicle) must never drive that
  // location's balance negative at its date or at any later date. Movements
  // on the same calendar day are netted, so a same-day receipt covers a
  // same-day issue regardless of entry order. Negativity that already
  // exists without this posting (legacy data from before this rule) does
  // not block it — only newly-negative days are attributed to this posting.
  // Drafts are unchecked until
  // approval; already-approved records are not re-checked on no-op updates.
  // Skipped on legacy pre-status collections (seed migrations).
  // Atomicity: PocketBase wraps API record writes in a DB transaction and
  // this validation runs inside it, so a concurrent approval from the same
  // source either observes the committed first approval or fails its
  // snapshot write-upgrade instead of over-approving silently.
  const introducesStockEffect =
    hasStatusField && status === "معتمد" && (record.isNew() || approvingDraft);
  if (introducesStockEffect && totalQuantity > 0) {
    // Classify by the stable is_stock_holding flag, not the editable
    // display name: renaming a set must not silently disable this check
    // (operation-type permissions already key on set IDs). Collections
    // predating the flag fall back to the seeded display names.
    let isStockHolding = false;
    try {
      const fromSetRec = $app.findRecordById("accountsSets", fromAccountRec.getString("account_set"));
      const fromSetCol = fromSetRec.collection();
      if (fromSetCol && fromSetCol.fields.getByName("is_stock_holding")) {
        isStockHolding = fromSetRec.getBool("is_stock_holding");
      } else {
        isStockHolding =
          ["مخزن", "منفذ بيع", "سيارة"].indexOf(normalizeText(fromSetRec.getString("name"))) !== -1;
      }
    } catch (_) {
      isStockHolding = false;
    }
    if (isStockHolding) {
      const netByDate = new Map();
      const addDelta = (dateIso, delta) => {
        if (!dateIso || !delta) return;
        netByDate.set(dateIso, round6((netByDate.get(dateIso) || 0) + delta));
      };
      const pageSize = 1000;
      let offset = 0;
      while (true) {
        // Explicit stable sort: offset paging over an unordered set can
        // repeat or skip rows between pages if the default order shifts.
        const batch = $app.findRecordsByFilter(
          "dailyTransactions",
          "status = 'معتمد' && item = {:itm} && (from_account = {:wh} || to_account = {:wh})",
          "transaction_date,id",
          pageSize,
          offset,
          { wh: fromAccountId, itm: itemId }
        );
        if (!batch || batch.length === 0) break;
        for (const tx of batch) {
          if (tx.id === record.id) continue;
          const txQty = Number(tx.get("total_quantity")) || 0;
          if (!txQty) continue;
          const txDate = extractIsoDate(tx.getString("transaction_date"));
          if (tx.getString("to_account") === fromAccountId) addDelta(txDate, txQty);
          if (tx.getString("from_account") === fromAccountId) addDelta(txDate, -txQty);
        }
        if (batch.length < pageSize) break;
        offset += batch.length;
      }
      // Days already negative without this posting are legacy facts, not
      // caused by it: replay first without the proposed delta and remember
      // them, then only reject on days this posting itself turns negative.
      const preExistingNegativeDays = new Set();
      let balanceWithoutPosting = 0;
      for (const day of [...netByDate.keys()].sort()) {
        balanceWithoutPosting = round6(balanceWithoutPosting + netByDate.get(day));
        if (day >= isoDate && balanceWithoutPosting < -0.0000005) {
          preExistingNegativeDays.add(day);
        }
      }
      addDelta(isoDate, -totalQuantity);
      const sortedDates = [...netByDate.keys()].sort();
      let runningBalance = 0;
      for (const day of sortedDates) {
        runningBalance = round6(runningBalance + netByDate.get(day));
        if (day >= isoDate && runningBalance < -0.0000005 && !preExistingNegativeDays.has(day)) {
          throw new BadRequestError(
            `رصيد "${normalizeText(fromAccountRec.getString("name"))}" لا يكفي لهذا الصرف بتاريخ ${day}: الرصيد المتاح للصنف المحدد سيصبح سالباً (${runningBalance}). سجّل وارداً أولاً أو عدّل الكمية.`
          );
        }
      }
    }
  }

  // 11. Notes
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
  record.set("price_list", effectivePriceList);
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

// Approval must bind to the exact draft version the approver reviewed.
// Clients send that version (the record's `updated` value as seen) in the
// X-Expected-Updated header — the body field itself is sanitized by
// PocketBase before hooks run, so it cannot carry the token. If the draft
// changed meanwhile (e.g. a draft reversal retargeted to another
// transaction after review), the approval is rejected and must be
// re-reviewed. Requests without the header keep working (legacy callers).
onRecordUpdateRequest((e) => {
  const record = e.record;
  if (!record) return e.next();

  const requestInfo = typeof e.requestInfo === "function" ? e.requestInfo() : e.requestInfo;
  const headers = (requestInfo && requestInfo.headers) || {};
  let expectedUpdated = "";
  for (const key of Object.keys(headers)) {
    // PocketBase normalizes header names to lowercase snake_case.
    if (String(key).toLowerCase().replace(/_/g, "-") === "x-expected-updated") {
      expectedUpdated = String(headers[key] || "").trim();
      break;
    }
  }
  if (!expectedUpdated) return e.next();

  const normalizeText = (val) => String(val || "").trim().replace(/\s+/g, " ");
  // e.record is already filled with the submitted data at this stage;
  // the stored version is available via original().
  const storedRecord = record.original() || record;
  if (normalizeText(storedRecord.getString("status")) !== "مسودة") return e.next();

  const body = (requestInfo && requestInfo.body) || {};
  const nextStatus =
    body.status !== undefined ? normalizeText(body.status) : normalizeText(storedRecord.getString("status"));
  if (nextStatus !== "معتمد") return e.next();

  const storedUpdated = normalizeText(storedRecord.getString("updated"));
  const expectedMs = Date.parse(expectedUpdated);
  const storedMs = Date.parse(storedUpdated);
  const mismatch =
    Number.isFinite(expectedMs) && Number.isFinite(storedMs)
      ? expectedMs !== storedMs
      : expectedUpdated !== storedUpdated;
  if (storedUpdated && mismatch) {
    throw new BadRequestError(
      "تغيرت هذه المسودة بعد مراجعتها (ربما تم تعديل هدف الحركة العكسية أو بياناتها)؛ أعد تحميلها ومراجعة النسخة الحالية قبل الاعتماد."
    );
  }

  return e.next();
}, "dailyTransactions");

onRecordDelete((e) => {
  const record = e.record;
  if (!record) return e.next();

  // A transaction that an existing reversal points at must be kept: PocketBase
  // would otherwise clear the reversal's link on delete without validation,
  // silently losing the audit trail (this also covers legacy links to drafts).
  // Only query when both fields exist (e.g. legacy pre-status collections
  // have neither); otherwise skip the guard and use the delete logic below.
  const collection = record.collection();
  const hasStatusField = Boolean(collection && collection.fields.getByName("status"));
  const hasReversedTransactionField = Boolean(
    collection && collection.fields.getByName("reversed_transaction")
  );
  if (hasStatusField && hasReversedTransactionField) {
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

    // Page through the full approved ledger (no row cap) so the
    // projection is never truncated. Inlined per handler because
    // PocketBase compiles each hook handler in its own scope.
    let baseNet = 0;
    const pageSize = 1000;
    let offset = 0;
    while (true) {
      const batch = $app.findRecordsByFilter(
        "dailyTransactions",
        "status = 'معتمد' && item = {:itm} && (from_account = {:wh} || to_account = {:wh})",
        "transaction_date,id",
        pageSize,
        offset,
        { wh: whId, itm: itemId }
      );
      if (!batch || batch.length === 0) break;
      for (const tx of batch) {
        const qty = Number(tx.get("total_quantity")) || 0;
        if (tx.getString("to_account") === whId) baseNet += qty;
        if (tx.getString("from_account") === whId) baseNet -= qty;
      }
      if (batch.length < pageSize) break;
      offset += batch.length;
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

    // Page through the full approved ledger (no row cap) so the
    // projection is never truncated. Inlined per handler because
    // PocketBase compiles each hook handler in its own scope.
    let baseNet = 0;
    const pageSize = 1000;
    let offset = 0;
    while (true) {
      const batch = $app.findRecordsByFilter(
        "dailyTransactions",
        "status = 'معتمد' && item = {:itm} && (from_account = {:wh} || to_account = {:wh})",
        "transaction_date,id",
        pageSize,
        offset,
        { wh: whId, itm: itemId }
      );
      if (!batch || batch.length === 0) break;
      for (const tx of batch) {
        const qty = Number(tx.get("total_quantity")) || 0;
        if (tx.getString("to_account") === whId) baseNet += qty;
        if (tx.getString("from_account") === whId) baseNet -= qty;
      }
      if (batch.length < pageSize) break;
      offset += batch.length;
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

    // Page through the full approved ledger (no row cap) so the
    // projection is never truncated. Inlined per handler because
    // PocketBase compiles each hook handler in its own scope.
    let baseNet = 0;
    const pageSize = 1000;
    let offset = 0;
    while (true) {
      const batch = $app.findRecordsByFilter(
        "dailyTransactions",
        "status = 'معتمد' && item = {:itm} && (from_account = {:wh} || to_account = {:wh})",
        "transaction_date,id",
        pageSize,
        offset,
        { wh: whId, itm: itemId }
      );
      if (!batch || batch.length === 0) break;
      for (const tx of batch) {
        const qty = Number(tx.get("total_quantity")) || 0;
        if (tx.getString("to_account") === whId) baseNet += qty;
        if (tx.getString("from_account") === whId) baseNet -= qty;
      }
      if (batch.length < pageSize) break;
      offset += batch.length;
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
