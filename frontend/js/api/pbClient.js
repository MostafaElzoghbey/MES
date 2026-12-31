import { APP_CONFIG } from "../config.js";

/**
 * عميل HTTP خفيف للتواصل مع PocketBase REST API باستخدام Pure JS fetch.
 */

const FIELD_LABELS_AR = {
  name: "الاسم",
  item_set: "فئة الصنف",
  item_family: "عائلة الصنف",
  uom_group: "قالب الوحدات",
  item_code: "كود الصنف (SKU)",
  barcode: "الباركود",
  base_unit: "الوحدة الأساسية",
  sub_units: "الوحدات الفرعية",
  net_weight: "الوزن الصافي",
  warehouse: "المخزن",
  warehouse_type: "نوع المخزن",
  item: "الصنف",
  unit: "الوحدة",
  reorder_point: "حد الطلب",
  safety_stock: "حد الأمان الحرج",
  current_stock: "الرصيد الحالي",
  max_stock: "الحد الأقصى",
  source_warehouse: "المخزن الممول",
  input_items: "الأصناف المدخلة",
  output_items: "الأصناف المخرجة",
  packaging_items: "التعبئة والتغليف",
  input_operation_type: "نوع عملية المدخلات",
  output_operation_type: "نوع عملية المخرجات",
  packaging_operation_type: "نوع عملية التعبئة",
  is_active: "الحالة",
  notes: "الملاحظات",
};

function translatePocketBaseError(payload, fallbackMessage) {
  if (!payload) return fallbackMessage;

  if (payload.data && typeof payload.data === "object") {
    const entries = Object.entries(payload.data);
    if (entries.length > 0) {
      const messages = entries.map(([field, info]) => {
        const label = FIELD_LABELS_AR[field] || field;
        const code = info?.code || "";
        if (code === "validation_not_unique") {
          return `${label}: هذه القيمة مسجلة مسبقاً، يرجى اختيار قيمة أخرى.`;
        }
        if (code === "validation_required") {
          return `${label}: هذا الحقل مطلوب.`;
        }
        if (code === "validation_min_greater_equal_than" || code === "validation_min") {
          return `${label}: القيمة أقل من الحد المسموح.`;
        }
        if (code === "validation_max_less_equal_than" || code === "validation_max") {
          return `${label}: القيمة تتجاوز الحد المسموح.`;
        }
        return `${label}: ${info?.message || "قيمة غير صالحة."}`;
      });
      return messages.join(" ");
    }
  }

  if (payload.message) {
    // إذا كانت الرسالة قادمة من pb_hooks بالعربية فسيتم عرضها مباشرة
    if (/[\u0600-\u06FF]/.test(payload.message)) {
      return payload.message;
    }
  }

  return fallbackMessage;
}

export class ApiError extends Error {
  constructor(message, status = 0, data = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.data = data;
  }
}

export class PocketBaseClient {
  constructor(baseUrl = APP_CONFIG.apiBaseUrl) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  async request(path, options = {}) {
    const url = `${this.baseUrl}${path}`;
    const timeoutMs = options.timeoutMs ?? 12000;
    const headers = {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    };

    const controller = new AbortController();
    const timerId = setTimeout(() => controller.abort(), timeoutMs);

    let response;
    try {
      response = await fetch(url, {
        ...options,
        headers,
        signal: options.signal || controller.signal,
      });
    } catch (err) {
      clearTimeout(timerId);
      if (err?.name === "AbortError") {
        throw new ApiError("انتهت مهلة الاتصال بخادم قاعدة البيانات.", 0);
      }
      throw new ApiError("تعذر الاتصال بالخادم. تأكد من تشغيل خادم PocketBase.", 0);
    } finally {
      clearTimeout(timerId);
    }

    if (response.status === 204) {
      return null;
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch (_) {
      payload = null;
    }

    if (!response.ok) {
      const fallback = `حدث خطأ أثناء تنفيذ الطلب (رمز ${response.status}).`;
      throw new ApiError(translatePocketBaseError(payload, fallback), response.status, payload);
    }

    return payload;
  }

  async healthCheck() {
    const res = await this.request("/api/health", { method: "GET", timeoutMs: 4000 });
    if (!res || res.code !== 200) {
      throw new ApiError("استجابة غير متوقعة من خادم PocketBase.", 0, res);
    }
    return res;
  }

  /**
   * التحقق من الاتصال مع تجربة عناوين PocketBase الافتراضية تلقائياً
   * في حال فُتحت الواجهة عبر خادم ملفات منفصل (مثل Live Server).
   */
  async detectAndCheckHealth(fallbackUrls = APP_CONFIG.fallbackApiUrls || []) {
    const candidates = [this.baseUrl, ...fallbackUrls].filter(
      (url, index, arr) => Boolean(url) && arr.indexOf(url) === index
    );

    let lastError = null;
    for (const candidate of candidates) {
      this.baseUrl = candidate.replace(/\/+$/, "");
      try {
        return await this.healthCheck();
      } catch (err) {
        lastError = err;
      }
    }

    throw lastError || new ApiError("تعذر الاتصال بخادم PocketBase.", 0);
  }

  async listAll(collection, { sort = "", filter = "", expand = "", perPage = 200 } = {}) {
    const allItems = [];
    let page = 1;
    let totalPages = 1;

    while (page <= totalPages) {
      const params = new URLSearchParams({
        page: String(page),
        perPage: String(perPage),
      });
      if (sort) params.set("sort", sort);
      if (filter) params.set("filter", filter);
      if (expand) params.set("expand", expand);

      const data = await this.request(`/api/collections/${encodeURIComponent(collection)}/records?${params}`, {
        method: "GET",
      });

      allItems.push(...(data?.items || []));
      totalPages = data?.totalPages || 1;
      page += 1;
    }

    return allItems;
  }

  async create(collection, body) {
    return this.request(`/api/collections/${encodeURIComponent(collection)}/records`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  /**
   * Post a whole production batch atomically via the server endpoint
   * (all lines commit or all roll back). Throws ApiError; a 404 means the
   * running backend predates the endpoint and callers may fall back.
   */
  async createProductionBatch(lines, { idempotencyKey = "" } = {}) {
    const cleanKey = String(idempotencyKey || "").trim();
    const headers = cleanKey ? { "Idempotency-Key": cleanKey } : undefined;
    const body = cleanKey ? { lines, idempotencyKey: cleanKey } : { lines };
    return this.request("/api/production-batches", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  }

  /**
   * Save an item together with its base unit and 0..N sub-unit relations
   * atomically inside one SQLite transaction.
   */
  async saveItemWithUnits({
    existingItemId = null,
    item = {},
    baseUnit = null,
    subUnits = undefined,
    expectedSubUnitIds = undefined,
    expectedBaseUnitId = undefined,
  } = {}) {
    const isEdit = Boolean(existingItemId);
    const path = isEdit
      ? `/api/items-with-units/${encodeURIComponent(existingItemId)}`
      : "/api/items-with-units";
    const body = { item };
    if (baseUnit !== null && baseUnit !== undefined) body.baseUnit = baseUnit;
    if (subUnits !== undefined) body.subUnits = subUnits;
    if (expectedSubUnitIds !== undefined) body.expectedSubUnitIds = expectedSubUnitIds;
    if (expectedBaseUnitId !== undefined) body.expectedBaseUnitId = expectedBaseUnitId;
    return this.request(path, {
      method: isEdit ? "PUT" : "POST",
      body: JSON.stringify(body),
    });
  }

  /**
   * Returns `{ usedUnitIds: string[], reasons: Record<string, string> }`
   * for units referenced by `dailyTransactions` or `productionDetails`.
   */
  async getItemUnitUsage(itemId) {
    const cleanId = String(itemId || "").trim();
    if (!cleanId) return { usedUnitIds: [], reasons: {} };
    return this.request(`/api/item-unit-usage/${encodeURIComponent(cleanId)}`, {
      method: "GET",
    });
  }

  /**
   * Post a whole voucher batch atomically under a single `transaction_number`
   * (`mode: "create" | "append"`). Supports `Idempotency-Key`.
   */
  async postTransactionBatch({
    mode = "create",
    transactionNumber = "",
    header = {},
    lines = [],
    idempotencyKey = "",
  } = {}) {
    const cleanKey = String(idempotencyKey || "").trim();
    const headers = cleanKey ? { "Idempotency-Key": cleanKey } : undefined;
    const body = {
      mode,
      header,
      lines,
      ...(transactionNumber ? { transactionNumber } : {}),
      ...(cleanKey ? { idempotencyKey: cleanKey } : {}),
    };
    return this.request("/api/transaction-batches", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      timeoutMs: 30000,
    });
  }

  /**
   * Atomically update a pure-draft voucher (header + lines) and optionally
   * approve all saved lines inside the same SQLite transaction.
   */
  async putTransactionBatch(
    transactionNumber,
    { header = {}, lines = [], targetStatus = "مسودة", expectedUpdatedMap = null } = {}
  ) {
    const cleanNo = String(transactionNumber || "").trim();
    return this.request(`/api/transaction-batches/${encodeURIComponent(cleanNo)}`, {
      method: "PUT",
      body: JSON.stringify({
        header,
        lines,
        targetStatus,
        ...(expectedUpdatedMap ? { expectedUpdatedMap } : {}),
      }),
      timeoutMs: 30000,
    });
  }

  /**
   * Atomically approve all draft lines sharing `transactionNumber`.
   */
  async approveTransactionBatch(transactionNumber, { expectedUpdatedMap = null } = {}) {
    const cleanNo = String(transactionNumber || "").trim();
    return this.request(`/api/transaction-batches/${encodeURIComponent(cleanNo)}/approve`, {
      method: "POST",
      body: JSON.stringify(expectedUpdatedMap ? { expectedUpdatedMap } : {}),
      timeoutMs: 30000,
    });
  }

  /**
   * Atomically cancel all draft lines sharing `transactionNumber` with a reason.
   */
  async cancelDraftTransactionBatch(
    transactionNumber,
    { cancelReason = "", expectedUpdatedMap = null } = {}
  ) {
    const cleanNo = String(transactionNumber || "").trim();
    return this.request(`/api/transaction-batches/${encodeURIComponent(cleanNo)}/cancel-draft`, {
      method: "POST",
      body: JSON.stringify({
        cancel_reason: cancelReason,
        ...(expectedUpdatedMap ? { expectedUpdatedMap } : {}),
      }),
      timeoutMs: 30000,
    });
  }

  async update(collection, id, body, options = {}) {
    return this.request(`/api/collections/${encodeURIComponent(collection)}/records/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: options.headers,
    });
  }

  async remove(collection, id) {
    return this.request(`/api/collections/${encodeURIComponent(collection)}/records/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  }
}

export const pbClient = new PocketBaseClient();
