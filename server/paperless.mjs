import crypto from "node:crypto";

const DEFAULT_BASE_URL = "https://api.paperless.tax";
const DEFAULT_DOCUMENT_PATH = "/api/invoices/wordpress";
const DEFAULT_TEST_PATH = "/api/invoices/test-connection";
const DEFAULT_AUTH_STYLE = "x-api-key";
const DOC_TYPE_CODES = { invoice: 2, invoice_receipt: 2, payment_request: 3, receipt: 2 };

function proformaToken(quoteId, env) {
  const secret = String(env.DATABASE_URL || env.PAPERLESS_API_KEY || "nes-multimedia-proforma-secret");
  return crypto.createHmac("sha256", secret).update(`proforma:${quoteId}`).digest("hex").slice(0, 24);
}

function escapeHtml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatMoney(val) {
  const num = Number(val ?? 0);
  if (!Number.isFinite(num)) return "0.00";
  return num.toLocaleString("he-IL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatHebrewDate(val) {
  if (!val) return "";
  const s = val instanceof Date ? val.toISOString().slice(0, 10) : String(val).slice(0, 10);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return s;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function userIdFromAuth(headers) {
  const auth = headers.authorization || headers.Authorization || "";
  const token = auth.replace(/^Bearer\s+/i, "");
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return payload.sub || payload.user_id || payload.id || null;
  } catch {
    return null;
  }
}

async function authorizeQuotesCaller(headers, db) {
  const userId = userIdFromAuth(headers);
  if (!userId) {
    return { ok: false, status: 401, error: "unauthorized", message: "פג תוקף ההתחברות — התחבר מחדש ונסה שוב" };
  }
  const profRows = await db.query(
    `SELECT id, email, role, is_active, approval_status FROM public.profiles WHERE id::text = $1 LIMIT 1`,
    [userId],
  );
  const prof = profRows[0];
  if (!prof) {
    return { ok: false, status: 403, error: "forbidden", message: "אין לך הרשאה לבצע פעולה זו" };
  }
  const isOwner = String(prof.email || "").trim().toLowerCase() === "a0525092333@gmail.com";
  if (isOwner) {
    return { ok: true, userId: String(prof.id), isAdmin: true };
  }
  if (!prof.is_active || prof.approval_status !== "approved") {
    return { ok: false, status: 403, error: "pending_approval", message: "אין הרשאה — החשבון ממתין לאישור מנהל" };
  }
  const permRows = await db.query(
    `SELECT can_edit FROM public.user_permissions WHERE user_id = $1 AND module = 'quotes' LIMIT 1`,
    [prof.id],
  );
  if (!permRows[0]?.can_edit) {
    return { ok: false, status: 403, error: "forbidden", message: "אין לך הרשאת עריכה למסמכים והצעות מחיר" };
  }
  return { ok: true, userId: String(prof.id), isAdmin: false };
}

function stripDocumentPath(value) {
  let url = String(value || "").trim().replace(/\/+$/, "");
  for (const p of ["/api/invoices/wordpress", "/invoices/api/wordpress", "/api/invoices/test-connection"]) {
    if (url.endsWith(p)) return url.slice(0, -p.length).replace(/\/+$/, "");
  }
  return url;
}

function normalizeDocPath(value) {
  const trimmed = String(value || "").trim().replace(/\/+$/, "");
  if (!trimmed || trimmed === "/invoices/api/wordpress") return DEFAULT_DOCUMENT_PATH;
  return "/" + trimmed.replace(/^\/+/, "");
}

function buildUrl(baseUrl, subPath) {
  const base = stripDocumentPath(baseUrl) || DEFAULT_BASE_URL;
  return base + "/" + String(subPath || "").replace(/^\/+/, "");
}

async function ensurePaperlessSecretsTable(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS public.paperless_secrets (
      id integer PRIMARY KEY CHECK (id = 1),
      api_key text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.paperless_secrets ENABLE ROW LEVEL SECURITY;
  `);
}

async function resolvePaperlessApiKey(env, db) {
  try {
    const rows = await db.query("SELECT api_key FROM public.paperless_secrets WHERE id = 1");
    const dbKey = String(rows?.[0]?.api_key || "").trim();
    if (dbKey) return dbKey;
  } catch {
    /* ignore */
  }
  const envKey = String(env.PAPERLESS_API_KEY || "").trim();
  return envKey || null;
}

function maskKey(text, key) {
  if (!text || !key) return text;
  return String(text).split(key).join("***");
}

async function runPaperlessConnectionCheck(baseUrl, key) {
  const url = buildUrl(baseUrl, DEFAULT_TEST_PATH);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "X-API-KEY": key,
      },
      signal: controller.signal,
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }

    const iCode = data && typeof data === "object" && "iCode" in data ? Number(data.iCode) : null;
    const sMessage =
      (data && typeof data === "object" && (data.sMessage || data.message || data.error)) || "";

    if (iCode !== null && iCode !== 0) {
      return {
        ok: false,
        status: res.status,
        url,
        pathExists: true,
        keyAccepted: false,
        reason: "key_rejected",
        message: String(sMessage || "מפתח ה-API של Paperless לא תקין"),
      };
    }

    if (res.status >= 200 && res.status < 300) {
      return {
        ok: true,
        status: res.status,
        url,
        pathExists: true,
        keyAccepted: true,
        reason: "ok",
        message: "החיבור ל-Paperless תקין — מפתח ה-API אומת בהצלחה",
      };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        status: res.status,
        url,
        pathExists: true,
        keyAccepted: false,
        reason: "key_rejected",
        message: String(sMessage || "מפתח ה-API נדחה על ידי Paperless"),
      };
    }

    return {
      ok: false,
      status: res.status,
      url,
      pathExists: res.status !== 404 && res.status !== 405,
      keyAccepted: res.status !== 401 && res.status !== 403,
      reason: res.status === 404 || res.status === 405 ? "wrong_address" : "error",
      message: String(sMessage || maskKey(text || "", key).slice(0, 300) || `HTTP ${res.status}`),
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      url,
      pathExists: false,
      keyAccepted: false,
      reason: "unreachable",
      message: err?.name === "AbortError" ? "פג הזמן לחיבור לשרת Paperless" : "שגיאת תקשורת מול שרת Paperless",
    };
  } finally {
    clearTimeout(timeout);
  }
}

function splitFullName(fullName) {
  const clean = String(fullName || "").trim();
  if (!clean) return { firstName: "לקוח", lastName: "" };
  const parts = clean.split(/\s+/);
  if (parts.length === 1) return { firstName: parts[0], lastName: "" };
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
}

function numericOrderId(quote) {
  const digits = String(quote?.quote_number || "").replace(/\D/g, "");
  if (digits) return Number(digits);
  const hashHex = String(quote?.id || "1").replace(/[^0-9a-f]/gi, "").slice(0, 7);
  return parseInt(hashHex || "1000", 16) || 1000;
}

function normalizeIsraeliTaxId(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (!/^\d{8,9}$/.test(digits)) return null;
  return digits.padStart(9, "0");
}

function buildWooOrderPayload({ quote, items, client, dueDate }) {
  const activeItems = (items || []).filter((item) => !item.is_optional);
  const vatRate = Number(quote.vat_rate ?? 18);
  const vatFrac = vatRate / 100;

  const rawSubtotal = activeItems.reduce((sum, item) => {
    const qty = Number(item.quantity ?? item.qty ?? 1);
    const unitPrice = Number(item.unit_price ?? 0);
    const lineNet = Number(item.line_total ?? qty * unitPrice);
    return sum + lineNet;
  }, 0);

  const discountAmount = Number(quote.discount_amount ?? 0);
  const netBeforeVat = Number(quote.total_before_vat ?? Math.max(0, rawSubtotal - discountAmount));
  const vatAmount = Number(quote.vat_amount ?? netBeforeVat * vatFrac);
  const grandTotal = Number(quote.grand_total ?? netBeforeVat + vatAmount);
  const discountRatio = rawSubtotal > 0 && discountAmount > 0 ? Math.max(0, (rawSubtotal - discountAmount) / rawSubtotal) : 1;

  const customerName = String(client?.name || quote.client_name || "לקוח").trim();
  const { firstName, lastName } = splitFullName(customerName);
  const companyName = String(client?.company || customerName).trim();
  const taxId = normalizeIsraeliTaxId(client?.tax_id) || "";
  const address = String(client?.address || quote.client_address || quote.event_address || "").trim();
  const email = String(client?.email || "").trim();
  const phone = String(client?.phone || quote.event_contact_phone || "").trim();

  const issueIso = new Date().toISOString();
  const orderId = numericOrderId(quote);

  const lineItems = activeItems.map((item, idx) => {
    const qty = Number(item.quantity ?? item.qty ?? 1) || 1;
    const unitPrice = Number(item.unit_price ?? 0);
    const lineSubNet = Number(item.line_total ?? qty * unitPrice);
    const lineTotalNet = +(lineSubNet * discountRatio).toFixed(2);
    const lineSubTax = +(lineSubNet * vatFrac).toFixed(2);
    const lineTotalTax = +(lineTotalNet * vatFrac).toFixed(2);
    const fullItemName = item.description
      ? `${item.name ? `${item.name} - ` : ""}${item.description}`
      : String(item.name || "שירותי הפקה ומולטימדיה");

    return {
      id: idx + 1,
      name: fullItemName.slice(0, 250),
      product_id: idx + 1,
      variation_id: 0,
      quantity: qty,
      tax_class: "",
      subtotal: lineSubNet.toFixed(2),
      subtotal_tax: lineSubTax.toFixed(2),
      total: lineTotalNet.toFixed(2),
      total_tax: lineTotalTax.toFixed(2),
      price: qty > 0 ? +(lineTotalNet / qty).toFixed(4) : unitPrice,
      sku: "",
      meta_data: [],
    };
  });

  const metaData = [];
  if (taxId) {
    const taxKeys = [
      "_billing_vat",
      "billing_vat",
      "vat_number",
      "_vat_number",
      "_billing_company_id",
      "billing_company_id",
      "company_id",
      "_billing_id",
      "billing_id",
      "_billing_tax_id",
      "tax_id",
      "sCompanyID",
      "ח.פ",
    ];
    taxKeys.forEach((k, idx) => {
      metaData.push({ id: idx + 1, key: k, value: taxId });
    });
  }
  if (quote.quote_number) {
    metaData.push({ id: 50, key: "quote_number", value: String(quote.quote_number) });
  }

  return {
    id: orderId,
    parent_id: 0,
    status: "completed",
    currency: "ILS",
    version: "9.0.0",
    prices_include_tax: false,
    date_created: issueIso,
    date_modified: issueIso,
    date_paid: issueIso,
    date_completed: issueIso,
    OrderNumber: String(quote.quote_number || orderId),
    number: String(quote.quote_number || orderId),
    order_key: `nes_${quote.id}`,
    invoice_type: 2,
    iType: 2,
    vat_number: taxId || undefined,
    company_id: taxId || undefined,
    tax_id: taxId || undefined,
    customer_tax_id: taxId || undefined,
    sCompanyID: taxId || undefined,
    due_date: dueDate || quote.valid_until || null,
    discount_total: discountAmount.toFixed(2),
    discount_tax: (discountAmount * vatFrac).toFixed(2),
    shipping_total: "0.00",
    shipping_tax: "0.00",
    cart_tax: vatAmount.toFixed(2),
    total: grandTotal.toFixed(2),
    total_tax: vatAmount.toFixed(2),
    customer_id: 0,
    customer_note: String(quote.notes || ""),
    billing: {
      first_name: firstName,
      last_name: lastName,
      company: companyName,
      vat_number: taxId || "",
      tax_id: taxId || "",
      company_id: taxId || "",
      id_number: taxId || "",
      address_1: address,
      address_2: "",
      city: "",
      state: "",
      postcode: "",
      country: "IL",
      email,
      phone,
    },
    shipping: {
      first_name: firstName,
      last_name: lastName,
      company: companyName,
      address_1: address,
      address_2: "",
      city: "",
      state: "",
      postcode: "",
      country: "IL",
      phone,
    },
    payment_method: "bacs",
    payment_method_title: "העברה בנקאית / תשלום מוסדר",
    transaction_id: String(quote.quote_number || ""),
    created_via: "nes-multimedia",
    line_items: lineItems,
    shipping_lines: [],
    fee_lines: [],
    coupon_lines: [],
    tax_lines: vatRate > 0
      ? [
          {
            id: 1,
            rate_code: "IL-VAT-1",
            rate_id: 1,
            label: `מע"מ ${vatRate}%`,
            compound: false,
            tax_total: vatAmount.toFixed(2),
            shipping_tax_total: "0.00",
            rate_percent: vatRate,
          },
        ]
      : [],
    refunds: [],
    meta_data: metaData,
  };
}

function renderProformaHtml({ quote, sections, items, client, settings, dueDate }) {
  const activeItems = (items || []).filter((item) => !item.is_optional);
  const vatRate = Number(quote.vat_rate ?? settings?.default_vat_rate ?? 18);
  const subtotal = Number(quote.subtotal ?? activeItems.reduce((s, it) => s + Number(it.line_total ?? Number(it.quantity ?? it.qty ?? 1) * Number(it.unit_price ?? 0)), 0));
  const discountAmount = Number(quote.discount_amount ?? 0);
  const netBeforeVat = Number(quote.total_before_vat ?? Math.max(0, subtotal - discountAmount));
  const vatAmount = Number(quote.vat_amount ?? (netBeforeVat * vatRate) / 100);
  const grandTotal = Number(quote.grand_total ?? netBeforeVat + vatAmount);

  const docNumber = `עסקה-${quote.quote_number || ""}`;
  const issueDateStr = formatHebrewDate(new Date()) || formatHebrewDate(quote.issue_date || quote.quote_date);
  const dueDateStr = formatHebrewDate(dueDate || quote.valid_until);
  const eventDateStr = formatHebrewDate(quote.event_date);

  const companyName = settings?.company_name || "נס מולטימדיה";
  const companyTaxId = settings?.tax_id || "";
  const companyPhone = settings?.phone || "";
  const companyEmail = settings?.email || "";
  const companyAddress = settings?.address || "";
  const logoUrl = settings?.logo_url || "";

  const clientName = client?.company || client?.name || quote.client_name || "לקוח";
  const clientTaxId = normalizeIsraeliTaxId(client?.tax_id) || String(client?.tax_id || "").trim();
  const clientPhone = client?.phone || quote.event_contact_phone || "";
  const clientAddress = client?.address || quote.client_address || "";

  const sectionMap = new Map();
  for (const sec of sections || []) {
    sectionMap.set(sec.id, { name: sec.name, showTotals: sec.show_section_totals, rows: [] });
  }
  const ungrouped = [];
  for (const it of activeItems) {
    if (it.section_id && sectionMap.has(it.section_id)) {
      sectionMap.get(it.section_id).rows.push(it);
    } else {
      ungrouped.push(it);
    }
  }

  const renderItemRows = (list) =>
    list
      .map((it, i) => {
        const qty = Number(it.quantity ?? it.qty ?? 1);
        const unitPrice = Number(it.unit_price ?? 0);
        const lineTotal = Number(it.line_total ?? qty * unitPrice);
        return `
          <tr>
            <td class="num">${i + 1}</td>
            <td>
              <div class="item-name">${escapeHtml(it.name || "")}</div>
              ${it.description ? `<div class="item-desc">${escapeHtml(it.description)}</div>` : ""}
            </td>
            <td class="center">${escapeHtml(qty)}${it.unit ? ` ${escapeHtml(it.unit)}` : ""}</td>
            <td class="ltr">₪ ${formatMoney(unitPrice)}</td>
            <td class="ltr bold">₪ ${formatMoney(lineTotal)}</td>
          </tr>`;
      })
      .join("");

  let tableBodyHtml = "";
  if (ungrouped.length) {
    tableBodyHtml += renderItemRows(ungrouped);
  }
  for (const sec of sectionMap.values()) {
    if (!sec.rows.length) continue;
    const secSum = sec.rows.reduce((s, it) => s + Number(it.line_total ?? Number(it.quantity ?? it.qty ?? 1) * Number(it.unit_price ?? 0)), 0);
    tableBodyHtml += `
      <tr class="sec-row">
        <td colspan="5">${escapeHtml(sec.name)}${sec.showTotals ? ` — סה"כ פרק: ₪ ${formatMoney(secSum)}` : ""}</td>
      </tr>
      ${renderItemRows(sec.rows)}
    `;
  }

  return `<!doctype html>
<html lang="he" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>חשבון עסקה ${escapeHtml(docNumber)} — ${escapeHtml(clientName)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px 16px 48px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif;
      background: #f3f4f6;
      color: #111827;
      direction: rtl;
    }
    .toolbar {
      max-width: 820px;
      margin: 0 auto 16px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      background: #1e293b;
      color: #fff;
      padding: 12px 18px;
      border-radius: 12px;
      box-shadow: 0 4px 14px rgba(15, 23, 42, 0.14);
    }
    .toolbar button {
      background: #2563eb;
      color: #fff;
      border: 0;
      border-radius: 8px;
      padding: 9px 18px;
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
    }
    .toolbar button:hover { background: #1d4ed8; }
    .sheet {
      max-width: 820px;
      margin: 0 auto;
      background: #fff;
      border-radius: 14px;
      padding: 36px 40px;
      box-shadow: 0 8px 28px rgba(15, 23, 42, 0.08);
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 20px;
      border-bottom: 2px solid #e5e7eb;
      padding-bottom: 20px;
      margin-bottom: 20px;
    }
    .brand h1 { margin: 0 0 6px; font-size: 24px; color: #0f172a; }
    .brand p { margin: 2px 0; font-size: 13px; color: #4b5563; }
    .logo { max-height: 68px; max-width: 190px; object-fit: contain; }
    .doc-banner {
      background: #eff6ff;
      border: 1px solid #bfdbfe;
      border-radius: 10px;
      padding: 14px 18px;
      margin-bottom: 20px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px;
    }
    .doc-banner h2 { margin: 0; font-size: 20px; color: #1e3a8a; }
    .doc-banner .sub { font-size: 12.5px; color: #1e40af; margin-top: 4px; font-weight: 600; }
    .meta-dates { font-size: 13px; color: #1f2937; text-align: left; }
    .cards {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 14px;
      margin-bottom: 22px;
    }
    .card {
      border: 1px solid #e5e7eb;
      border-radius: 10px;
      padding: 12px 16px;
      background: #fafafa;
    }
    .card h3 { margin: 0 0 8px; font-size: 13px; color: #6b7280; }
    .card p { margin: 3px 0; font-size: 13.5px; }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 22px;
      font-size: 13.5px;
    }
    th {
      background: #f1f5f9;
      color: #334155;
      text-align: right;
      padding: 10px 12px;
      border-bottom: 2px solid #cbd5e1;
      font-weight: 700;
    }
    td {
      padding: 10px 12px;
      border-bottom: 1px solid #e5e7eb;
      vertical-align: top;
    }
    .sec-row td {
      background: #f8fafc;
      font-weight: 700;
      color: #0f172a;
      border-top: 1px solid #cbd5e1;
    }
    .num { width: 38px; color: #6b7280; }
    .center { text-align: center; white-space: nowrap; }
    .ltr { direction: ltr; text-align: left; white-space: nowrap; }
    .bold { font-weight: 700; }
    .item-name { font-weight: 600; color: #111827; }
    .item-desc { font-size: 12px; color: #6b7280; margin-top: 3px; white-space: pre-line; }
    .bottom-grid {
      display: grid;
      grid-template-columns: 1.2fr 1fr;
      gap: 20px;
      align-items: start;
    }
    .bank-box {
      border: 1.5px solid #cbd5e1;
      border-radius: 10px;
      padding: 14px 16px;
      background: #f8fafc;
      font-size: 13px;
      line-height: 1.6;
    }
    .bank-box h4 { margin: 0 0 6px; font-size: 14px; color: #0f172a; }
    .totals {
      border: 1px solid #e5e7eb;
      border-radius: 10px;
      padding: 14px 16px;
      background: #fafafa;
    }
    .tot-row {
      display: flex;
      justify-content: space-between;
      padding: 5px 0;
      font-size: 14px;
    }
    .tot-grand {
      border-top: 2px solid #0f172a;
      margin-top: 8px;
      padding-top: 10px;
      font-size: 17px;
      font-weight: 800;
      color: #0f172a;
    }
    .notes {
      margin-top: 18px;
      font-size: 12.5px;
      color: #4b5563;
      white-space: pre-line;
      border-top: 1px dashed #d1d5db;
      padding-top: 12px;
    }
    @media print {
      body { background: #fff; padding: 0; }
      .toolbar { display: none !important; }
      .sheet { box-shadow: none; padding: 12px 16px; max-width: 100%; }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <div>חשבון עסקה / דרישת תשלום (${escapeHtml(docNumber)}) — מוכן להדפסה או שמירה כ-PDF</div>
    <button type="button" onclick="window.print()">הדפס / שמור כ-PDF</button>
  </div>
  <div class="sheet">
    <div class="header">
      <div class="brand">
        <h1>${escapeHtml(companyName)}</h1>
        ${companyTaxId ? `<p>ע.מ / ח.פ: <strong>${escapeHtml(companyTaxId)}</strong></p>` : ""}
        ${companyAddress ? `<p>${escapeHtml(companyAddress)}</p>` : ""}
        ${companyPhone || companyEmail ? `<p>${escapeHtml([companyPhone, companyEmail].filter(Boolean).join(" · "))}</p>` : ""}
      </div>
      ${logoUrl ? `<img class="logo" src="${escapeHtml(logoUrl)}" alt="${escapeHtml(companyName)}" />` : ""}
    </div>

    <div class="doc-banner">
      <div>
        <h2>חשבון עסקה / דרישת תשלום — ${escapeHtml(docNumber)}</h2>
        <div class="sub">מסמך זה אינו מהווה חשבונית מס · חשבונית מס/קבלה תופק עם קבלת התשלום בפועל</div>
      </div>
      <div class="meta-dates">
        <div>תאריך הפקה: <strong>${escapeHtml(issueDateStr)}</strong></div>
        ${dueDateStr ? `<div>לתשלום עד: <strong>${escapeHtml(dueDateStr)}</strong></div>` : ""}
        <div>אסמכתא להצעה: <strong>#${escapeHtml(quote.quote_number || "")}</strong></div>
      </div>
    </div>

    <div class="cards">
      <div class="card">
        <h3>לכבוד</h3>
        <p><strong>${escapeHtml(clientName)}</strong></p>
        ${clientTaxId ? `<p>ח.פ / ע.מ: ${escapeHtml(clientTaxId)}</p>` : ""}
        ${clientAddress ? `<p>${escapeHtml(clientAddress)}</p>` : ""}
        ${clientPhone ? `<p>טלפון: ${escapeHtml(clientPhone)}</p>` : ""}
      </div>
      <div class="card">
        <h3>פרטי האירוע</h3>
        ${quote.subject ? `<p><strong>${escapeHtml(quote.subject)}</strong></p>` : ""}
        ${eventDateStr ? `<p>תאריך אירוע: ${escapeHtml(eventDateStr)}</p>` : ""}
        ${quote.venue ? `<p>מיקום: ${escapeHtml(quote.venue)}</p>` : ""}
        ${quote.event_address ? `<p>כתובת: ${escapeHtml(quote.event_address)}</p>` : ""}
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th class="num">#</th>
          <th>פירוט שירות / ציוד</th>
          <th class="center">כמות</th>
          <th class="ltr">מחיר יחידה</th>
          <th class="ltr">סה"כ</th>
        </tr>
      </thead>
      <tbody>
        ${tableBodyHtml}
      </tbody>
    </table>

    <div class="bottom-grid">
      <div class="bank-box">
        <h4>פרטי העברה בנקאית לתשלום</h4>
        <div><strong>מוטב:</strong> נס סגא לדים ומולטימדיה בע"מ</div>
        <div><strong>בנק:</strong> מרכנתיל דיסקונט בע"מ (17)</div>
        <div><strong>סניף:</strong> 746</div>
        <div><strong>מספר חשבון:</strong> 88002669</div>
        <div style="margin-top:6px;font-size:12px;color:#475569;">נא לציין בהעברה אסמכתא: הצעה #${escapeHtml(quote.quote_number || "")} ולשלוח אישור העברה למשרד.</div>
      </div>

      <div class="totals">
        <div class="tot-row"><span>סה"כ ביניים:</span><span class="ltr">₪ ${formatMoney(subtotal)}</span></div>
        ${discountAmount > 0 ? `<div class="tot-row"><span>הנחה:</span><span class="ltr">- ₪ ${formatMoney(discountAmount)}</span></div>` : ""}
        <div class="tot-row"><span>סה"כ לפני מע"מ:</span><span class="ltr">₪ ${formatMoney(netBeforeVat)}</span></div>
        <div class="tot-row"><span>מע"מ (${escapeHtml(vatRate)}%):</span><span class="ltr">₪ ${formatMoney(vatAmount)}</span></div>
        <div class="tot-row tot-grand"><span>סה"כ לתשלום:</span><span class="ltr">₪ ${formatMoney(grandTotal)}</span></div>
      </div>
    </div>

    ${quote.notes ? `<div class="notes"><strong>הערות:</strong>\n${escapeHtml(quote.notes)}</div>` : ""}
  </div>
</body>
</html>`;
}

function extractPaperlessInvoice(data, text) {
  let parsed = data;
  if (parsed == null && text) {
    try { parsed = JSON.parse(text); } catch { parsed = null; }
  }
  const candidates = [
    parsed?.invoices?.[0],
    parsed?.results?.invoices?.[0],
    parsed?.data?.invoices?.[0],
    parsed?.result?.invoices?.[0],
    parsed,
  ].filter((x) => x && typeof x === "object");

  let docUrl = null;
  let docNumber = null;
  let externalId = null;

  const urlKeys = ["sDownloadPageURL", "sDownloadPageUrl", "sURL", "sUrl", "surl", "pdf_url", "invoice_url", "download_url", "url"];
  const numKeys = ["sInvoiceNumber", "sDocNumber", "doc_number", "invoice_number", "invoiceNumber", "number"];
  const idKeys = ["sInvoiceID", "iInvoiceID", "sID", "invoice_id", "invoiceId", "doc_id", "document_id", "id"];

  for (const obj of candidates) {
    if (!docUrl) {
      for (const k of urlKeys) {
        if (obj[k] && typeof obj[k] === "string" && obj[k].trim()) {
          docUrl = obj[k].trim();
          break;
        }
      }
    }
    if (!docNumber) {
      for (const k of numKeys) {
        if (obj[k] !== undefined && obj[k] !== null && String(obj[k]).trim()) {
          docNumber = String(obj[k]).trim();
          break;
        }
      }
    }
    if (!externalId) {
      for (const k of idKeys) {
        if (obj[k] !== undefined && obj[k] !== null && String(obj[k]).trim()) {
          externalId = String(obj[k]).trim();
          break;
        }
      }
    }
  }

  if (docUrl && !/^https?:\/\//i.test(docUrl)) {
    try { docUrl = new URL(docUrl, DEFAULT_BASE_URL).toString(); } catch { /* keep */ }
  }

  return { docUrl, docNumber, externalId };
}

async function logAttempt(db, {
  quoteId = null,
  eventId = null,
  clientId = null,
  docType,
  docNumber = null,
  docUrl = null,
  externalId = null,
  amount = null,
  status,
  rawResponse = null,
  errorMessage = null,
  createdBy,
}) {
  const raw = JSON.stringify(rawResponse ?? null);
  try {
    if (quoteId) {
      const updated = await db.query(
        `UPDATE public.paperless_documents
         SET event_id = $1, client_id = $2, doc_number = $3, doc_url = $4, external_id = $5,
             amount = $6, status = $7, raw_response = $8::jsonb, error_message = $9, created_by = $10
         WHERE id = (
           SELECT id FROM public.paperless_documents
           WHERE quote_id = $11 AND doc_type = $12
           ORDER BY created_at DESC
           LIMIT 1
         )
         RETURNING id`,
        [eventId, clientId, docNumber, docUrl, externalId, amount, status, raw, errorMessage, createdBy, quoteId, docType],
      );
      if (Array.isArray(updated) && updated.length) return;
    }
    await db.query(
      `INSERT INTO public.paperless_documents
       (quote_id, event_id, client_id, doc_type, doc_number, doc_url, external_id, amount, status, raw_response, error_message, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12)`,
      [quoteId, eventId, clientId, docType, docNumber, docUrl, externalId, amount, status, raw, errorMessage, createdBy],
    );
  } catch (e) {
    console.error("[paperless] attempt log failed", e?.message || e);
  }
}

async function handleProformaView({ url, env, db, quoteId }) {
  const token = url.searchParams.get("t") || "";
  const expected = proformaToken(quoteId, env);
  if (!token || token !== expected) {
    return {
      status: 403,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: "<!doctype html><html lang='he' dir='rtl'><body><h3>קישור המסמך אינו תקף</h3></body></html>",
    };
  }
  const quoteRows = await db.query(`SELECT * FROM public.quotes WHERE id = $1`, [quoteId]);
  const quote = quoteRows[0];
  if (!quote) {
    return {
      status: 404,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: "<!doctype html><html lang='he' dir='rtl'><body><h3>הצעת המחיר לא נמצאה</h3></body></html>",
    };
  }
  const [sections, items, clientRows, settingsRows] = await Promise.all([
    db.query(`SELECT id, name, sort_order, show_section_totals FROM public.quote_sections WHERE quote_id = $1 ORDER BY sort_order`, [quoteId]).catch(() => []),
    db.query(`SELECT section_id, name, description, quantity, qty, unit, unit_price, line_total, is_optional FROM public.quote_items WHERE quote_id = $1 ORDER BY sort_order`, [quoteId]),
    quote.client_id ? db.query(`SELECT name, company, tax_id, address, email, phone FROM public.clients WHERE id = $1`, [quote.client_id]) : Promise.resolve([]),
    db.query(`SELECT company_name, logo_url, tax_id, address, phone, email, default_vat_rate FROM public.company_settings WHERE id = 1`),
  ]);

  const dueDate = url.searchParams.get("due") || null;
  const html = renderProformaHtml({
    quote,
    sections,
    items,
    client: clientRows[0] || null,
    settings: settingsRows[0] || null,
    dueDate,
  });

  return {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
    body: html,
  };
}

async function handleStatus({ headers, env, db }) {
  const caller = await authorizeQuotesCaller(headers, db);
  if (!caller.ok) return { status: caller.status, body: { ok: false, error: caller.error, message: caller.message } };

  const settingsRows = await db.query(
    `SELECT company_name, paperless_environment, paperless_base_url, paperless_auth_style, paperless_document_path
     FROM public.company_settings WHERE id = 1`,
  );
  const settings = settingsRows[0] || {};
  const baseUrl = stripDocumentPath(settings.paperless_base_url) || DEFAULT_BASE_URL;
  const documentPath = normalizeDocPath(settings.paperless_document_path);

  if (settings.paperless_document_path !== documentPath) {
    await db.query(`UPDATE public.company_settings SET paperless_document_path = $1 WHERE id = 1`, [documentPath]).catch(() => {});
  }

  const key = await resolvePaperlessApiKey(env, db);
  const keyPresent = Boolean(key);
  if (!keyPresent) {
    return {
      status: 200,
      body: {
        ready: false,
        reason: "missing_key",
        message: "טרם הוזן מפתח API של Paperless",
        keyPresent: false,
        configured: false,
        environment: settings.paperless_environment || "production",
        baseUrl,
        authStyle: settings.paperless_auth_style || DEFAULT_AUTH_STYLE,
        path: documentPath,
        documentPath,
        companyName: settings.company_name || null,
      },
    };
  }

  const check = await runPaperlessConnectionCheck(baseUrl, key);
  return {
    status: 200,
    body: {
      ready: check.ok,
      reason: check.reason,
      message: check.message,
      keyPresent: true,
      configured: true,
      environment: settings.paperless_environment || "production",
      baseUrl,
      authStyle: settings.paperless_auth_style || DEFAULT_AUTH_STYLE,
      path: documentPath,
      documentPath,
      companyName: settings.company_name || null,
    },
  };
}

async function handleSaveSettings({ headers, env, db, body }) {
  const caller = await authorizeQuotesCaller(headers, db);
  if (!caller.ok) return { status: caller.status, body: { ok: false, error: caller.error, message: caller.message } };

  const environment = body?.environment === "sandbox" ? "sandbox" : "production";
  const baseUrl = stripDocumentPath(body?.baseUrl) || DEFAULT_BASE_URL;
  const documentPath = normalizeDocPath(body?.documentPath);
  const apiKey = typeof body?.apiKey === "string" ? body.apiKey.trim() : "";

  await db.query(
    `UPDATE public.company_settings
     SET paperless_environment = $1, paperless_base_url = $2, paperless_document_path = $3, updated_at = now()
     WHERE id = 1`,
    [environment, baseUrl, documentPath],
  );

  if (apiKey) {
    await ensurePaperlessSecretsTable(db);
    await db.query(
      `INSERT INTO public.paperless_secrets (id, api_key, updated_at)
       VALUES (1, $1, now())
       ON CONFLICT (id) DO UPDATE SET api_key = EXCLUDED.api_key, updated_at = now()`,
      [apiKey],
    );
  }

  return await handleStatus({ headers, env, db });
}

async function handleProbe({ headers, env, db }) {
  const caller = await authorizeQuotesCaller(headers, db);
  if (!caller.ok) return { status: caller.status, body: { ok: false, error: caller.error, message: caller.message } };

  const key = await resolvePaperlessApiKey(env, db);
  if (!key) {
    return { status: 503, body: { ok: false, error: "missing_config", message: "חסר מפתח API של Paperless — יש להזין מפתח בהגדרות החברה" } };
  }

  const settingsRows = await db.query(
    `SELECT company_name, paperless_base_url, paperless_document_path FROM public.company_settings WHERE id = 1`,
  );
  const settings = settingsRows[0] || {};
  const baseUrl = stripDocumentPath(settings.paperless_base_url) || DEFAULT_BASE_URL;
  const documentPath = normalizeDocPath(settings.paperless_document_path);

  const check = await runPaperlessConnectionCheck(baseUrl, key);
  const results = [
    {
      path: documentPath,
      testUrl: check.url,
      url: buildUrl(baseUrl, documentPath),
      status: check.status,
      keyAccepted: check.keyAccepted,
      pathExists: check.pathExists,
      message: check.message,
    },
  ];

  await logAttempt(db, {
    docType: "connection_check",
    status: "check",
    rawResponse: results,
    errorMessage: check.ok ? null : check.reason,
    createdBy: caller.userId,
  });

  return {
    status: 200,
    body: {
      ok: check.ok,
      message: check.message,
      results,
      workingPath: check.ok ? documentPath : null,
      companyName: settings.company_name || null,
    },
  };
}

async function handleIssue({ headers, env, db, body }) {
  const caller = await authorizeQuotesCaller(headers, db);
  if (!caller.ok) return { status: caller.status, body: { ok: false, error: caller.error, message: caller.message } };

  const quoteId = body?.quoteId;
  const docType = body?.docType;
  const dueDate = body?.dueDate || null;
  const confirmReissue = body?.confirmReissue === true;
  const confirmPaid = body?.confirmPaid === true;
  const allowPrivateCustomer = body?.allowPrivateCustomer === true;
  const incomingTaxId = typeof body?.taxId === "string" ? body.taxId.trim() : "";

  if (!quoteId || !DOC_TYPE_CODES[docType]) {
    return { status: 400, body: { ok: false, error: "validation", message: "סוג מסמך או מזהה הצעה אינם תקינים" } };
  }

  const quoteRows = await db.query(`SELECT * FROM public.quotes WHERE id = $1`, [quoteId]);
  const quote = quoteRows[0];
  if (!quote) return { status: 404, body: { ok: false, error: "not_found", message: "הצעת המחיר לא נמצאה" } };
  if (quote.status !== "approved") {
    return { status: 409, body: { ok: false, error: "not_approved", message: "יש לאשר את הצעת המחיר לפני הפקת מסמך" } };
  }

  // מסלול 1: חשבון עסקה / דרישת תשלום (לפני תשלום) — מופק כ-PDF מהמערכת ללא שליחה ל-Paperless וללא אירוע מע"מ
  if (docType === "payment_request") {
    const token = proformaToken(quoteId, env);
    const dueParam = dueDate ? `&due=${encodeURIComponent(dueDate)}` : "";
    const proformaUrl = `/api/paperless/proforma/${encodeURIComponent(quoteId)}?t=${token}${dueParam}`;
    const proformaNumber = `עסקה-${quote.quote_number || ""}`;
    const issuedAt = new Date().toISOString();
    const total = Number(quote.grand_total ?? 0);

    await logAttempt(db, {
      quoteId,
      eventId: quote.event_id,
      clientId: quote.client_id,
      docType: "payment_request",
      docNumber: proformaNumber,
      docUrl: proformaUrl,
      externalId: `proforma-${quote.quote_number || quoteId}`,
      amount: total,
      status: "issued",
      rawResponse: { source: "internal_proforma", proformaUrl },
      errorMessage: null,
      createdBy: caller.userId,
    });

    if (!quote.paperless_document_type || quote.paperless_document_type === "payment_request") {
      await db.query(
        `UPDATE public.quotes
         SET paperless_document_id = $1, paperless_document_number = $2, paperless_url = $3,
             paperless_document_type = 'payment_request', paperless_issued_at = $4, paperless_total = $5, paperless_status = 'issued'
         WHERE id = $6`,
        [`proforma-${quote.quote_number || quoteId}`, proformaNumber, proformaUrl, issuedAt, total, quoteId],
      );
    }

    if (quote.event_id) {
      await db.query(
        `UPDATE public.events SET status = 'ממתין לתשלום' WHERE id = $1 AND status IN ('ממתין לסגירה', 'נסגר')`,
        [quote.event_id],
      ).catch(() => {});
    }

    return {
      status: 200,
      body: {
        ok: true,
        isProforma: true,
        document: {
          externalId: `proforma-${quote.quote_number || quoteId}`,
          docNumber: proformaNumber,
          docUrl: proformaUrl,
          docType: "payment_request",
          issuedAt,
          total,
          status: "issued",
        },
      },
    };
  }

  // מסלול 2: חשבונית מס/קבלה ב-Paperless — מותר אך ורק לאחר תשלום ועם אימות ח.פ / ע.מ
  const key = await resolvePaperlessApiKey(env, db);
  if (!key) {
    return { status: 503, body: { ok: false, error: "missing_config", message: "חסר מפתח API של Paperless — יש להזין מפתח בהגדרות החברה" } };
  }

  const alreadyIssuedTaxDoc =
    Boolean(quote.paperless_document_number || quote.paperless_url || quote.paperless_document_id) &&
    quote.paperless_document_type !== "payment_request";

  if (alreadyIssuedTaxDoc && !confirmReissue) {
    return { status: 409, body: { ok: false, error: "already_issued", message: quote.paperless_document_number || undefined } };
  }

  // אם המשתמש הזין כעת ח.פ בחלונית ההשלמה — מאמתים ושומרים אוטומטית בכרטיס הלקוח
  if (incomingTaxId) {
    const cleanTax = normalizeIsraeliTaxId(incomingTaxId);
    if (!cleanTax) {
      return {
        status: 400,
        body: { ok: false, error: "invalid_tax_id", message: "מספר ח.פ / עוסק מורשה חייב להכיל 8 או 9 ספרות תקניות" },
      };
    }
    if (quote.client_id) {
      await db.query(`UPDATE public.clients SET tax_id = $1 WHERE id = $2`, [cleanTax, quote.client_id]);
    } else {
      const existingByName = await db.query(
        `SELECT id FROM public.clients WHERE lower(btrim(name)) = lower(btrim($1)) LIMIT 1`,
        [quote.client_name || "לקוח"],
      );
      if (existingByName[0]?.id) {
        quote.client_id = existingByName[0].id;
        await db.query(`UPDATE public.clients SET tax_id = $1 WHERE id = $2`, [cleanTax, quote.client_id]);
        await db.query(`UPDATE public.quotes SET client_id = $1 WHERE id = $2`, [quote.client_id, quoteId]);
      } else {
        const createdClient = await db.query(
          `INSERT INTO public.clients (name, tax_id, address, phone) VALUES ($1, $2, $3, $4) RETURNING id`,
          [quote.client_name || "לקוח", cleanTax, quote.client_address || null, quote.event_contact_phone || null],
        );
        if (createdClient[0]?.id) {
          quote.client_id = createdClient[0].id;
          await db.query(`UPDATE public.quotes SET client_id = $1 WHERE id = $2`, [quote.client_id, quoteId]);
        }
      }
    }
  }

  const [items, clientRows, settingsRows, eventRows] = await Promise.all([
    db.query(`SELECT name, description, quantity, qty, unit_price, line_total, is_optional FROM public.quote_items WHERE quote_id = $1 ORDER BY sort_order`, [quoteId]),
    quote.client_id
      ? db.query(`SELECT id, name, company, tax_id, address, email, phone FROM public.clients WHERE id = $1`, [quote.client_id])
      : Promise.resolve([]),
    db.query(`SELECT company_name, tax_id, address, phone, email, paperless_environment, paperless_base_url, paperless_document_path FROM public.company_settings WHERE id = 1`),
    quote.event_id
      ? db.query(`SELECT id, status FROM public.events WHERE id = $1`, [quote.event_id])
      : Promise.resolve([]),
  ]);

  const client = clientRows[0] || null;
  const linkedEvent = eventRows[0] || null;

  // שער הגנה 1: וידוא שהאירוע סומן כ"שולם" לפני הפקת חשבונית מס/קבלה ב-Paperless
  if (linkedEvent && linkedEvent.status !== "שולם") {
    if (confirmPaid) {
      await db.query(`UPDATE public.events SET status = 'שולם' WHERE id = $1`, [linkedEvent.id]);
      linkedEvent.status = "שולם";
    } else {
      return {
        status: 409,
        body: {
          ok: false,
          error: "not_paid",
          eventStatus: linkedEvent.status,
          clientName: client?.name || quote.client_name || "לקוח",
          grandTotal: Number(quote.grand_total ?? 0),
          message: "האירוע טרם סומן כ'שולם'. חשבונית מס/קבלה ב-Paperless מופקת רק לאחר קבלת התשלום בפועל.",
        },
      };
    }
  }

  // שער הגנה 2: חסימת הפקה אם ללקוח חסר ח.פ / עוסק מורשה (למניעת פספוס מספר הקצאה)
  const validClientTaxId = normalizeIsraeliTaxId(client?.tax_id);
  const netBeforeVat = Number(quote.total_before_vat ?? quote.subtotal ?? 0);

  if (!validClientTaxId && !allowPrivateCustomer) {
    return {
      status: 422,
      body: {
        ok: false,
        error: "missing_tax_id",
        clientId: quote.client_id || null,
        clientName: client?.name || quote.client_name || "לקוח",
        netBeforeVat,
        grandTotal: Number(quote.grand_total ?? 0),
        requiresAllocation: netBeforeVat >= 5000,
        message: "ללקוח חסר מספר ח.פ / עוסק מורשה — יש להשלים ח.פ לפני הפקת חשבונית מס/קבלה ב-Paperless.",
      },
    };
  }

  const settings = settingsRows[0] || {};
  if (String(settings.paperless_environment || "production") === "sandbox") {
    return {
      status: 409,
      body: { ok: false, error: "sandbox_mode", message: "סביבת בדיקות (Sandbox) מסומנת בהגדרות — יש לבחור 'אמיתית / ייצור' ולשמור." },
    };
  }

  const baseUrl = stripDocumentPath(settings.paperless_base_url) || DEFAULT_BASE_URL;
  const documentPath = normalizeDocPath(settings.paperless_document_path);
  const url = buildUrl(baseUrl, documentPath);
  const wooPayload = buildWooOrderPayload({ quote, items, client, dueDate });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  let res;
  let text = "";
  let data = null;

  try {
    res = await fetch(url, {
      method: "PUT",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "X-API-KEY": key,
      },
      body: JSON.stringify(wooPayload),
      signal: controller.signal,
    });
    text = await res.text();
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  } catch (e) {
    const reason = e?.name === "AbortError" ? "פג הזמן הקצוב" : e?.message || "שגיאת רשת";
    await logAttempt(db, {
      quoteId,
      eventId: quote.event_id,
      clientId: quote.client_id,
      docType: "invoice_receipt",
      amount: quote.grand_total,
      status: "failed",
      rawResponse: { method: "PUT", url, status: 0, body: reason },
      errorMessage: reason,
      createdBy: caller.userId,
    });
    return { status: 503, body: { ok: false, error: "network", message: `לא ניתן להגיע לשרת Paperless — ${reason}` } };
  } finally {
    clearTimeout(timeout);
  }

  const iCode = data && typeof data === "object" && "iCode" in data ? Number(data.iCode) : 0;
  const apiFailed = !res.ok || (Number.isFinite(iCode) && iCode !== 0);

  if (apiFailed) {
    const providerMsg =
      (data && typeof data === "object" && (data.sMessage || data.message || data.error)) ||
      maskKey(text || "", key).slice(0, 300) ||
      `HTTP ${res.status}`;

    await logAttempt(db, {
      quoteId,
      eventId: quote.event_id,
      clientId: quote.client_id,
      docType: "invoice_receipt",
      amount: quote.grand_total,
      status: "failed",
      rawResponse: { method: "PUT", url, status: res.status, body: maskKey(text || "", key).slice(0, 3000) },
      errorMessage: String(providerMsg),
      createdBy: caller.userId,
    });

    const outStatus = res.status === 401 || res.status === 403 || iCode === 1 ? 401 : res.status >= 500 ? 503 : 422;
    return {
      status: outStatus,
      body: {
        ok: false,
        error: outStatus === 401 ? "key_rejected" : "provider",
        message: String(providerMsg),
        upstreamStatus: res.status,
        upstreamUrl: url,
      },
    };
  }

  const doc = extractPaperlessInvoice(data, text);
  const hasIdentifier = Boolean(doc.docNumber || doc.docUrl || doc.externalId);
  const docStatus = hasIdentifier ? "issued" : "unverified";
  const issuedAt = new Date().toISOString();
  const total = Number(quote.grand_total ?? 0);

  await logAttempt(db, {
    quoteId,
    eventId: quote.event_id,
    clientId: quote.client_id,
    docType: "invoice_receipt",
    docNumber: doc.docNumber,
    docUrl: doc.docUrl,
    externalId: doc.externalId,
    amount: total,
    status: docStatus,
    rawResponse: { method: "PUT", url, status: res.status, body: maskKey(text || "", key).slice(0, 3000) },
    errorMessage: hasIdentifier ? null : "התקבל אישור אך לא הוחזר מספר מסמך או קישור",
    createdBy: caller.userId,
  });

  if (hasIdentifier) {
    await db.query(
      `UPDATE public.quotes
       SET paperless_document_id = $1, paperless_document_number = $2, paperless_url = $3,
           paperless_document_type = 'invoice_receipt', paperless_issued_at = $4, paperless_total = $5, paperless_status = $6
       WHERE id = $7`,
      [doc.externalId, doc.docNumber, doc.docUrl, issuedAt, total, docStatus, quoteId],
    );
    if (quote.event_id) {
      await db.query(`UPDATE public.events SET status = 'שולם' WHERE id = $1`, [quote.event_id]).catch(() => {});
    }
  }

  return {
    status: 200,
    body: {
      ok: hasIdentifier,
      error: hasIdentifier ? undefined : "provider",
      message: hasIdentifier ? undefined : "התקבל אישור מהשרת אך לא הוחזר מספר מסמך או קישור",
      document: {
        externalId: doc.externalId,
        docNumber: doc.docNumber,
        docUrl: doc.docUrl,
        docType: "invoice_receipt",
        issuedAt,
        total,
        status: docStatus,
      },
      usedPath: documentPath,
      upstreamUrl: url,
    },
  };
}

export async function handlePaperlessApi({ method, path, url, headers, json, env, db }) {
  const proformaMatch = method === "GET" ? path.match(/^\/api\/paperless\/proforma\/([^/]+)$/) : null;
  if (proformaMatch) {
    return await handleProformaView({ url, env, db, quoteId: decodeURIComponent(proformaMatch[1]) });
  }
  if (path === "/api/paperless/status" && method === "GET") {
    return await handleStatus({ headers, env, db });
  }
  if (path === "/api/paperless/settings" && method === "POST") {
    return await handleSaveSettings({ headers, env, db, body: json() });
  }
  if (path === "/api/paperless/probe" && method === "POST") {
    return await handleProbe({ headers, env, db });
  }
  if (path === "/api/paperless/test" && method === "POST") {
    const probed = await handleProbe({ headers, env, db });
    if (probed.status !== 200 || !probed.body?.results) return probed;
    return {
      status: 200,
      body: {
        attempts: probed.body.results.map((r) => ({
          path: r.path,
          status: r.status,
          ok: Boolean(r.pathExists && r.keyAccepted),
          message: r.message,
        })),
      },
    };
  }
  if (path === "/api/paperless/issue" && method === "POST") {
    return await handleIssue({ headers, env, db, body: json() });
  }
  return { status: 404, body: { ok: false, error: "not_found" } };
}
// END OF FILE - server/paperless.mjs
