import { el } from "./dom.js";
import { formatCurrency, formatDateDmy, formatDateTime, formatNumber, normalizeText } from "./format.js";
import { createIcon } from "./icons.js";
import {
  escapePrintHtml,
  openPrintWindow,
  printHtmlDocument,
} from "./printEngine.js";
import { openModal } from "../components/modal.js";
import { showToast } from "../components/toast.js";

/**
 * مولّد مستند طباعة الفاتورة / السند المجمّع (A4 RTL Arabic Voucher Document)
 * مع معاينة حيّة معزولة داخل Shadow DOM وطباعة فورية عبر iframe مخفي.
 */

function findLoadedArabicFontUrl() {
  if (typeof document === "undefined") return "";
  const link = document.querySelector('link[href*="fonts.googleapis.com"][href*="IBM+Plex+Sans+Arabic"]');
  return link?.getAttribute("href") || "";
}

function getLookupName(list, id, expandedName = "") {
  if (expandedName) return expandedName;
  if (!id) return "—";
  const found = (list || []).find((entry) => entry && entry.id === id);
  return found?.name || "—";
}

function buildStatusLabelClass(status) {
  const s = normalizeText(status);
  if (s === "مسودة") return "voucher-status--draft";
  if (s === "ملغى") return "voucher-status--cancelled";
  if (s === "مختلط") return "voucher-status--mixed";
  return "voucher-status--approved";
}

export function buildVoucherPrintContent({
  voucher = null,
  accounts = [],
  items = [],
  units = [],
  systemName = "نظام إدارة التصنيع الذكي (MES)",
  printedAt = new Date(),
  fontStylesheetUrl = "",
} = {}) {
  const v = voucher || {};
  const lines = Array.isArray(v.lines) ? v.lines : [];
  const fromName = v.from_account_name || getLookupName(accounts, v.from_account);
  const toName = v.to_account_name || getLookupName(accounts, v.to_account);
  const statusText = normalizeText(v.status) || "معتمد";
  const txNo = normalizeText(v.transaction_number) || "—";
  const txType = normalizeText(v.transaction_type) || "مستند يومي";
  const dateText = formatDateDmy(v.transaction_date) || "—";
  const printDateStr = formatDateTime(printedAt);
  const hasCancelledLine = lines.some((l) => normalizeText(l.status) === "ملغى");

  const grandTotal = lines.reduce((sum, l) => {
    if (normalizeText(l.status) === "ملغى") return sum;
    return sum + (Number(l.total_price) || 0);
  }, 0);

  const fontLinkTag = fontStylesheetUrl
    ? `<link rel="stylesheet" href="${escapePrintHtml(fontStylesheetUrl)}" media="print" onload="this.media='all'" />`
    : "";

  const rowsHtml = lines.length > 0
    ? lines.map((line, idx) => {
        const isCancelled = normalizeText(line.status) === "ملغى";
        const itemObj = (items || []).find((i) => i.id === line.item) || line.expand?.item;
        const itemName = itemObj?.name || "—";
        const itemCode = normalizeText(itemObj?.item_code);
        const unitName = getLookupName(units, line.unit, line.expand?.unit?.name);
        const qtyStr = formatNumber(line.quantity ?? 0, 4);
        const unitPriceStr = formatCurrency(line.unit_price ?? 0);
        const lineTotalStr = formatCurrency(line.total_price ?? 0);
        const lineStatus = normalizeText(line.status) || statusText;
        const lineNote = normalizeText(line.notes);
        const rowClass = isCancelled ? ` class="is-cancelled"` : "";
        return `<tr${rowClass}>
          <td class="col-num ltr-num">${idx + 1}</td>
          <td class="col-text">
            <div class="item-name">${escapePrintHtml(itemName)}</div>
            ${itemCode ? `<div class="item-code ltr-num">${escapePrintHtml(itemCode)}</div>` : ""}
          </td>
          <td class="col-qty">
            <span class="qty-with-unit"><span class="ltr-num">${escapePrintHtml(qtyStr)}</span><span class="qty-unit-name">${escapePrintHtml(unitName)}</span></span>
          </td>
          <td class="col-money ltr-num">${escapePrintHtml(unitPriceStr)}</td>
          <td class="col-money ltr-num"><strong>${escapePrintHtml(lineTotalStr)}</strong></td>
          ${hasCancelledLine || statusText === "مختلط" ? `<td class="col-status">${escapePrintHtml(lineStatus)}</td>` : ""}
          <td class="col-note">${escapePrintHtml(lineNote || "—")}</td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="${hasCancelledLine || statusText === "مختلط" ? 7 : 6}" class="empty-cell">لا توجد بنود في هذا المستند.</td></tr>`;

  const showStatusCol = hasCancelledLine || statusText === "مختلط";
  const labelColspan = 4;
  const tailColspan = showStatusCol ? 2 : 1;

  const styles = `
    @page {
      size: A4 portrait;
      margin: 12mm 11mm 14mm 11mm;
    }

    * { box-sizing: border-box; }

    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #0f172a;
      font-family: "IBM Plex Sans Arabic", "Cairo", "Tajawal", "Noto Sans Arabic", "Segoe UI", Tahoma, sans-serif;
      direction: rtl;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }

    .voucher-sheet {
      background: #ffffff;
      color: #0f172a;
      font-family: "IBM Plex Sans Arabic", "Cairo", "Tajawal", "Noto Sans Arabic", "Segoe UI", Tahoma, sans-serif;
      direction: rtl;
      padding: 18px 20px;
      width: 100%;
    }

    .sheet-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 16px;
      padding-bottom: 12px;
      border-bottom: 2px solid #0f766e;
      margin-bottom: 14px;
    }

    .brand {
      font-size: 10.5px;
      font-weight: 700;
      color: #0f766e;
      margin-bottom: 4px;
    }

    .doc-title {
      margin: 0;
      font-size: 19px;
      font-weight: 800;
      color: #0f172a;
      line-height: 1.25;
    }

    .doc-badges {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 6px;
    }

    .badge {
      display: inline-block;
      padding: 2px 9px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 700;
      border: 1px solid #cbd5e1;
      background: #f1f5f9;
      color: #1e293b;
    }

    .voucher-status--approved { background: #dcfce7; border-color: #86efac; color: #166534; }
    .voucher-status--draft { background: #fef3c7; border-color: #fcd34d; color: #92400e; }
    .voucher-status--mixed { background: #dbeafe; border-color: #93c5fd; color: #1e40af; }
    .voucher-status--cancelled { background: #fee2e2; border-color: #fca5a5; color: #991b1b; }

    .doc-meta-box {
      text-align: left;
      font-size: 10.5px;
      color: #334155;
      line-height: 1.7;
      white-space: nowrap;
    }

    .doc-no {
      font-size: 14px;
      font-weight: 800;
      color: #0f172a;
    }

    .route-card {
      display: grid;
      grid-template-columns: 1fr auto 1fr;
      align-items: center;
      gap: 12px;
      padding: 10px 14px;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      background: #f8fafc;
      margin-bottom: 12px;
    }

    .route-side-label {
      font-size: 9.5px;
      font-weight: 700;
      color: #64748b;
      margin-bottom: 2px;
    }

    .route-side-val {
      font-size: 12.5px;
      font-weight: 700;
      color: #0f172a;
    }

    .route-arrow {
      font-size: 16px;
      font-weight: 800;
      color: #0f766e;
    }

    .summary-strip {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 12px;
      font-size: 10.5px;
      color: #334155;
    }

    .notes-line {
      padding: 7px 11px;
      border-right: 3px solid #0f766e;
      background: #f8fafc;
      font-size: 10.5px;
      color: #334155;
      margin-bottom: 12px;
      border-radius: 4px;
    }

    table.voucher-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 10.5px;
      line-height: 1.45;
    }

    .voucher-table thead { display: table-header-group; }
    .voucher-table tfoot { display: table-row-group; }
    .voucher-table tbody tr { break-inside: avoid; page-break-inside: avoid; }

    .voucher-table th {
      background: #f1f5f9;
      color: #0f172a;
      font-weight: 700;
      padding: 7px 8px;
      border: 1px solid #cbd5e1;
      border-bottom: 2px solid #94a3b8;
      text-align: right;
    }

    .voucher-table td {
      padding: 6.5px 8px;
      border: 1px solid #e2e8f0;
      vertical-align: top;
      color: #1e293b;
    }

    .voucher-table tbody tr:nth-child(even) td {
      background: #f8fafc;
    }

    .voucher-table tbody tr.is-cancelled td {
      text-decoration: line-through;
      color: #94a3b8;
      background: #fef2f2;
    }

    .col-num { width: 32px; text-align: center !important; color: #64748b; }
    .col-qty, .col-money, .col-status { text-align: center !important; white-space: nowrap; }
    .item-name { font-weight: 600; color: #0f172a; }
    .item-code { font-size: 9px; color: #64748b; }
    .col-note { font-size: 9.8px; color: #475569; }

    .totals-row td {
      background: #f0fdfa !important;
      border-top: 2px solid #0f766e !important;
      font-size: 12px;
      font-weight: 800;
      color: #0f172a;
      padding: 9px 8px;
    }

    .ltr-num {
      direction: ltr;
      unicode-bidi: isolate;
      font-variant-numeric: tabular-nums;
    }

    .qty-with-unit {
      display: inline-flex;
      align-items: baseline;
      gap: 0.3em;
    }

    .qty-with-unit .qty-unit-name {
      direction: rtl;
    }

    .empty-cell {
      text-align: center;
      padding: 18px;
      color: #64748b;
    }

    .signatures {
      margin-top: 32px;
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 28px;
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .sig-box { text-align: center; }
    .sig-title { font-size: 11px; font-weight: 700; color: #334155; margin-bottom: 28px; }
    .sig-line { border-top: 1px dashed #94a3b8; width: 82%; margin: 0 auto; }

    .sheet-footer {
      margin-top: 18px;
      padding-top: 8px;
      border-top: 1px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      font-size: 9px;
      color: #64748b;
    }

    @media screen {
      .voucher-sheet { min-width: 680px; }
    }
    @media print {
      .voucher-sheet { min-width: 0; padding: 0; }
    }
  `;

  const bodyHtml = `<main class="voucher-sheet">
    <header class="sheet-head">
      <div>
        <div class="brand">${escapePrintHtml(systemName)}</div>
        <h1 class="doc-title">سند ${escapePrintHtml(txType)}</h1>
        <div class="doc-badges">
          <span class="badge">${escapePrintHtml(txType)}</span>
          <span class="badge ${buildStatusLabelClass(statusText)}">${escapePrintHtml(statusText)}</span>
          ${v.has_reversal ? `<span class="badge">يتضمن حركة عكسية</span>` : ""}
        </div>
      </div>
      <div class="doc-meta-box">
        <div>رقم المستند</div>
        <div class="doc-no ltr-num">${escapePrintHtml(txNo)}</div>
        <div>التاريخ: <strong class="ltr-num">${escapePrintHtml(dateText)}</strong></div>
        <div>عدد البنود: <strong class="ltr-num">${escapePrintHtml(formatNumber(lines.length, 0))}</strong></div>
      </div>
    </header>

    <section class="route-card">
      <div>
        <div class="route-side-label">من حساب (المصدر)</div>
        <div class="route-side-val">${escapePrintHtml(fromName)}</div>
      </div>
      <div class="route-arrow" aria-hidden="true">←</div>
      <div>
        <div class="route-side-label">إلى حساب (الوجهة)</div>
        <div class="route-side-val">${escapePrintHtml(toName)}</div>
      </div>
    </section>

    ${normalizeText(v.notes) ? `<div class="notes-line"><strong>ملاحظات:</strong> ${escapePrintHtml(v.notes)}</div>` : ""}
    ${normalizeText(v.cancel_reason) ? `<div class="notes-line"><strong>سبب الإلغاء الموثّق:</strong> ${escapePrintHtml(v.cancel_reason)}</div>` : ""}

    <table class="voucher-table">
      <thead>
        <tr>
          <th class="col-num">#</th>
          <th>الصنف</th>
          <th class="col-qty">الكمية والوحدة</th>
          <th class="col-money">سعر الوحدة</th>
          <th class="col-money">الإجمالي</th>
          ${showStatusCol ? `<th class="col-status">الحالة</th>` : ""}
          <th>ملاحظة</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
      <tfoot>
        <tr class="totals-row">
          <td colspan="${labelColspan}">الإجمالي الكلي للمستند (${escapePrintHtml(formatNumber(lines.filter((l) => normalizeText(l.status) !== "ملغى").length, 0))} بند نشط)</td>
          <td class="col-money ltr-num">${escapePrintHtml(formatCurrency(grandTotal))}</td>
          <td colspan="${tailColspan}"></td>
        </tr>
      </tfoot>
    </table>

    <section class="signatures">
      <div class="sig-box"><div class="sig-title">أمين المخزن / الإعداد</div><div class="sig-line"></div></div>
      <div class="sig-box"><div class="sig-title">المراجعة المالية</div><div class="sig-line"></div></div>
      <div class="sig-box"><div class="sig-title">الاعتماد</div><div class="sig-line"></div></div>
    </section>

    <footer class="sheet-footer">
      <span>${escapePrintHtml(systemName)}</span>
      <span class="ltr-num">تاريخ الطباعة: ${escapePrintHtml(printDateStr)}</span>
    </footer>
  </main>`;

  return {
    title: `سند ${txType} - ${txNo}`,
    fontLinkTag,
    styles,
    bodyHtml,
  };
}

export function buildVoucherPrintHtml(options = {}) {
  const { title, fontLinkTag, styles, bodyHtml } = buildVoucherPrintContent(options);
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapePrintHtml(title)}</title>
  ${fontLinkTag}
  <style>${styles}</style>
</head>
<body>
  ${bodyHtml}
</body>
</html>`;
}

export function openVoucherPrintPreviewModal(
  voucher,
  { accounts = [], items = [], units = [], systemName = "نظام إدارة التصنيع الذكي (MES)" } = {}
) {
  if (!voucher) return;
  const fontStylesheetUrl = findLoadedArabicFontUrl();

  const content = buildVoucherPrintContent({
    voucher,
    accounts,
    items,
    units,
    systemName,
    printedAt: new Date(),
    fontStylesheetUrl: "",
  });

  const previewHost = el("div", { className: "print-preview-sheet" });
  const shadow = typeof previewHost.attachShadow === "function"
    ? previewHost.attachShadow({ mode: "open" })
    : null;
  const markup = `<style>${content.styles}</style>${content.bodyHtml}`;
  if (shadow) shadow.innerHTML = markup;
  else previewHost.innerHTML = markup;

  const previewWrap = el("div", { className: "print-preview-canvas voucher-print-canvas" }, [previewHost]);

  const executePrint = () => {
    const html = buildVoucherPrintHtml({
      voucher,
      accounts,
      items,
      units,
      systemName,
      printedAt: new Date(),
      fontStylesheetUrl,
    });
    const res = printHtmlDocument(html, { iframeTitle: content.title });
    if (!res.ok) showToast("تعذر فتح نافذة الطباعة.", "error");
  };

  const executeOpenWindow = () => {
    const html = buildVoucherPrintHtml({
      voucher,
      accounts,
      items,
      units,
      systemName,
      printedAt: new Date(),
      fontStylesheetUrl,
    });
    openPrintWindow(html);
  };

  openModal({
    title: `معاينة طباعة السند: ${voucher.transaction_number || ""}`,
    wide: true,
    variant: "utility",
    body: [previewWrap],
    footer: [
      el("button", {
        type: "button",
        className: "btn btn-secondary",
        onClick: executeOpenWindow,
      }, [createIcon("fileText", { size: 15 }), el("span", { text: "فتح كصفحة مستقلة" })]),
      el("button", {
        type: "button",
        className: "btn btn-primary",
        onClick: executePrint,
      }, [createIcon("printer", { size: 16 }), el("span", { text: "طباعة الآن (A4)" })]),
    ],
    onSubmitShortcut: executePrint,
  });
}
