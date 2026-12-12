import crypto from "node:crypto";
import fs from "node:fs";
import { parseTtf, drawTextRTL, drawTextLTR, line, buildPdf } from "./routes.mjs";

const DEFAULT_BASE_URL = "https://api.paperless.tax";
const DEFAULT_DOCUMENT_PATH = "/api/invoices/wordpress";
const DEFAULT_TEST_PATH = "/api/invoices/test-connection";
const DEFAULT_AUTH_STYLE = "x-api-key";
const DOC_TYPE_CODES = { invoice: 2, invoice_receipt: 2, payment_request: 3, receipt: 2 };

const OFFICE_PHONE = "02-5001138";
const OFFICE_WHATSAPP_URL = "https://wa.me/97225001138";
const OFFICE_EMAIL = "office@nessled.com";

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

function formatMoney(val, digits = 2) {
  const num = Number(val ?? 0);
  const safe = Number.isFinite(num) ? num : 0;
  const neg = safe < 0 ? "-" : "";
  const [intPart, decPart] = Math.abs(safe).toFixed(digits).split(".");
  const withCommas = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return digits > 0 ? `${neg}${withCommas}.${decPart}` : `${neg}${withCommas}`;
}

function formatShortDateYY(val) {
  if (!val) return "";
  const iso = val instanceof Date ? val.toISOString().slice(0, 10) : String(val).slice(0, 10);
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return String(val);
  return `${m[3]}/${m[2]}/${m[1].slice(-2)}`;
}

function formatDotDateFull(val) {
  if (!val) return "";
  const iso = val instanceof Date ? val.toISOString().slice(0, 10) : String(val).slice(0, 10);
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";
  return `${m[3]}.${m[2]}.${m[1]}`;
}

function hebrewWeekdayLetter(val) {
  if (!val) return "";
  const iso = val instanceof Date ? val.toISOString().slice(0, 10) : String(val).slice(0, 10);
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return "";
  const letters = ["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳"];
  return letters[d.getDay()] || "";
}

function sameCleanName(a, b) {
  const norm = (s) => String(s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  return Boolean(norm(a)) && norm(a) === norm(b);
}

function splitCleanLines(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.map((x) => String(x ?? "").trim()).filter(Boolean);
  return String(val)
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function proformaItemQty(item) {
  const q = Number(item?.quantity ?? item?.qty ?? 1);
  return Number.isFinite(q) ? q : 1;
}

function proformaItemLineNet(item) {
  const explicit = Number(item?.line_total);
  if (Number.isFinite(explicit) && explicit !== 0) return explicit;
  return proformaItemQty(item) * (Number(item?.unit_price ?? 0) || 0);
}

function computeProformaTotals(items, quote, settings) {
  const activeItems = (items || []).filter((it) => !it.is_optional);
  const subtotal = activeItems.reduce((sum, it) => sum + proformaItemLineNet(it), 0);
  const discountValue = Number(quote?.discount_value ?? 0) || 0;
  const discountAmount =
    quote?.discount_type === "percent" ? (subtotal * discountValue) / 100 : discountValue;
  const afterDiscount = Math.max(0, subtotal - discountAmount);
  const vatRate = Math.max(0, Number(quote?.vat_rate ?? settings?.default_vat_rate ?? 18) || 0);
  const vatAmount = (afterDiscount * vatRate) / 100;
  const grandTotal = afterDiscount + vatAmount;
  return { subtotal, discountValue, discountAmount, afterDiscount, vatRate, vatAmount, grandTotal };
}

let cachedProformaAssets = null;

function loadProformaPdfAssets() {
  if (cachedProformaAssets) return cachedProformaAssets;
  const routesPath = new URL("./routes.mjs", import.meta.url);
  const src = fs.readFileSync(routesPath, "utf8");
  const fontMatch = src.match(/const QUOTE_FONT_B64 = "([^"]+)";/);
  const logoMatch = src.match(/const QUOTE_LOGO_B64 = "([^"]+)";/);
  if (!fontMatch?.[1]) {
    throw new Error("QUOTE_FONT_B64 not found in routes.mjs");
  }
  const fontBuf = Buffer.from(fontMatch[1], "base64");
  const font = parseTtf(fontBuf);
  font.buffer = fontBuf;
  const logoB64 = logoMatch?.[1] || "";
  const defaultLogo = logoB64
    ? { buffer: Buffer.from(logoB64, "base64"), width: 613, height: 175 }
    : null;
  cachedProformaAssets = { font, defaultLogo, logoB64 };
  return cachedProformaAssets;
}

function pdfTextWidth(text, font, size) {
  let units = 0;
  for (const ch of text) {
    const gid = font.cmap.get(ch.codePointAt(0)) ?? 0;
    units += font.advances[gid] ?? 0;
  }
  return (units * size) / font.unitsPerEm;
}

function pdfWrapRtlLines(text, maxWidth, font, size) {
  const raw = String(text ?? "")
    .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "")
    .replace(/([\u0590-\u05FF])(\d)/g, "$1 $2")
    .replace(/(\d)([\u0590-\u05FF])/g, "$1 $2")
    .trim();
  if (!raw) return [];
  if (pdfTextWidth(raw, font, size) <= maxWidth) return [raw];
  const words = raw.split(/\s+/);
  const lines = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (pdfTextWidth(candidate, font, size) <= maxWidth) {
      current = candidate;
    } else if (!current) {
      let chunk = "";
      for (const ch of Array.from(word)) {
        if (pdfTextWidth(chunk + ch, font, size) <= maxWidth) {
          chunk += ch;
        } else {
          if (chunk) lines.push(chunk);
          chunk = ch;
        }
      }
      current = chunk;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function jpegDimensions(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buffer.length) {
    if (buffer[i] !== 0xff) { i += 1; continue; }
    const marker = buffer[i + 1];
    if (marker === 0xd8 || marker === 0xd9 || marker === 0xda) break;
    const len = buffer.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > buffer.length) break;
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      const height = buffer.readUInt16BE(i + 5);
      const width = buffer.readUInt16BE(i + 7);
      if (width > 0 && height > 0) return { width, height };
    }
    i += 2 + len;
  }
  return null;
}

function decodeEmbeddedJpeg(image) {
  const match = /^data:([^;]+);base64,(.+)$/i.exec(String(image?.data_url || ""));
  if (!match) return null;
  const buffer = Buffer.from(match[2], "base64");
  const dims = jpegDimensions(buffer);
  if (!dims) return null;
  return { buffer, width: dims.width, height: dims.height, mime: match[1], caption: image.caption || null };
}

function sanitizeProformaFileName(raw, fallback = "proforma.pdf") {
  const cleaned = String(raw || "")
    .replace(/[\\/:*?"<>|\u0000-\u001F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return fallback;
  return /\.pdf$/i.test(cleaned) ? cleaned : `${cleaned}.pdf`;
}

function buildProformaFileTitle({ quote, resolvedClientName, resolvedEventDate, resolvedVenue }) {
  const datePart = formatDotDateFull(resolvedEventDate);
  const parts = [resolvedClientName, datePart, resolvedVenue]
    .map((p) => String(p || "").replace(/[\\/:*?"<>|\u0000-\u001F]/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const numPart = quote?.quote_number ? `עסקה-${quote.quote_number}` : "חשבון-עסקה";
  return parts.length ? `חשבון עסקה ${numPart} - ${parts.join(" ")}` : `חשבון עסקה ${numPart}`;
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
  const isAdminOrAccounting =
    isOwner ||
    ((prof.role === "admin" || prof.role === "accounting") && prof.is_active && prof.approval_status === "approved");
  if (isAdminOrAccounting) {
    return { ok: true, userId: String(prof.id), isAdmin: isOwner || prof.role === "admin" };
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

async function loadProformaBundle(db, quoteId) {
  const quoteRows = await db.query(`SELECT * FROM public.quotes WHERE id::text = $1 LIMIT 1`, [String(quoteId)]);
  const quote = quoteRows[0];
  if (!quote) return null;

  const [items, imageRows, settingsRows, eventRows] = await Promise.all([
    db.query(
      `SELECT id, section_id, sort_order, name, description, quantity, qty, unit, unit_price, line_total, is_optional
       FROM public.quote_items WHERE quote_id = $1 ORDER BY sort_order ASC, created_at ASC`,
      [quote.id],
    ),
    db
      .query(
        `SELECT id, position, mime, data_url, caption FROM public.quote_images WHERE quote_id = $1 ORDER BY position ASC, id ASC`,
        [quote.id],
      )
      .catch(() => []),
    db.query(
      `SELECT company_name, logo_url, tax_id, address, phone, email, default_vat_rate FROM public.company_settings WHERE id = 1`,
    ),
    quote.event_id
      ? db
          .query(
            `SELECT client_id, address, venue, event_date, start_date FROM public.events WHERE id = $1 LIMIT 1`,
            [quote.event_id],
          )
          .catch(() => [])
      : Promise.resolve([]),
  ]);

  const linkedEvent = eventRows[0] || null;
  const effClientId = quote.client_id || linkedEvent?.client_id || null;
  const clientRows = effClientId
    ? await db
        .query(`SELECT name, company, tax_id, address, email, phone FROM public.clients WHERE id = $1 LIMIT 1`, [effClientId])
        .catch(() => [])
    : [];

  const client = clientRows[0] || null;
  const settings = settingsRows[0] || {};

  const resolvedClientName = String(client?.company || client?.name || quote.client_name || "").trim();
  const resolvedClientTaxId = normalizeIsraeliTaxId(client?.tax_id) || String(client?.tax_id || "").trim();
  const resolvedClientAddress = String(client?.address || quote.client_address || "").trim();
  const eventAddress = String(linkedEvent?.address || quote.event_address || "").trim();
  const resolvedVenue = String(linkedEvent?.venue || quote.venue || "").trim();
  const resolvedEventDate = linkedEvent?.event_date || linkedEvent?.start_date || quote.event_date || null;

  return {
    quote,
    items,
    images: imageRows,
    client,
    settings,
    linkedEvent,
    resolvedClientName,
    resolvedClientTaxId,
    resolvedClientAddress,
    eventAddress,
    resolvedVenue,
    resolvedEventDate,
  };
}

/**
 * תבנית HTML להדפסה וצפייה בחשבון עסקה — בעיצוב זהה 1:1 להצעת המחיר (_app.quotes.$id_.print.tsx)
 */
function renderProformaHtml(bundle, { dueDate, pdfDownloadUrl }) {
  const {
    quote,
    items,
    images,
    settings,
    resolvedClientName,
    resolvedClientTaxId,
    resolvedClientAddress,
    eventAddress,
    resolvedVenue,
    resolvedEventDate,
  } = bundle;

  let fallbackLogoDataUri = "";
  try {
    const assets = loadProformaPdfAssets();
    if (assets.logoB64) fallbackLogoDataUri = `data:image/jpeg;base64,${assets.logoB64}`;
  } catch {
    fallbackLogoDataUri = "";
  }

  const totals = computeProformaTotals(items, quote, settings);
  const vatFactor = 1 + totals.vatRate / 100;

  const docNumber = `עסקה-${quote.quote_number || ""}`;
  const fileTitle = buildProformaFileTitle({ quote, resolvedClientName, resolvedEventDate, resolvedVenue });
  const issueDateYY = formatShortDateYY(quote.paperless_issued_at || new Date());
  const quoteDateYY = formatShortDateYY(quote.issue_date || quote.quote_date || quote.created_at);
  const dueDateYY = formatShortDateYY(dueDate || quote.valid_until);
  const eventDateYY = formatShortDateYY(resolvedEventDate);
  const eventDayLetter = hebrewWeekdayLetter(resolvedEventDate);

  const companyName = settings?.company_name || "נס מולטימדיה";
  const companyTaxId = String(settings?.tax_id || "516357670").trim();
  const companyAddress = String(settings?.address || "מרכז ספיר 3 ירושלים").trim();
  const primaryLogoSrc = String(settings?.logo_url || "").trim() || "/brand/logo-print.png";

  const noteLines = splitCleanLines(quote.notes);
  const rawTerms =
    (quote.terms_text && String(quote.terms_text).trim()) ||
    (Array.isArray(quote.terms) ? quote.terms.join("\n") : "");
  const termLines = splitCleanLines(rawTerms);

  const rowsHtml = (items || [])
    .map((item, idx) => {
      const unitNet = Number(item.unit_price ?? 0) || 0;
      const lineNet = proformaItemLineNet(item);
      const qty = proformaItemQty(item);
      const qtyDisplay = Number.isInteger(qty) ? String(qty) : qty.toFixed(2);
      const unitGross = Math.round(unitNet * vatFactor * 100) / 100;
      const lineGross = Math.round(lineNet * vatFactor * 100) / 100;
      const descLines = splitCleanLines(item.description);

      return `
        <tr class="item-row">
          <td class="c-idx">${idx + 1}</td>
          <td class="c-desc">
            ${item.name ? `<p class="item-title" dir="auto">${escapeHtml(item.name)}</p>` : ""}
            ${descLines.map((ln) => `<p class="item-sub" dir="auto">${escapeHtml(ln)}</p>`).join("")}
            ${item.is_optional ? `<p class="item-opt">אופציונלי</p>` : ""}
          </td>
          <td class="c-money"><span dir="ltr">₪${formatMoney(unitNet, 2)}</span></td>
          <td class="c-qty">${escapeHtml(qtyDisplay)}${item.unit ? ` ${escapeHtml(item.unit)}` : ""}</td>
          <td class="c-money"><span dir="ltr">₪${formatMoney(unitGross, 2)}</span></td>
          <td class="c-money c-bold"><span dir="ltr">₪${formatMoney(lineGross, 2)}</span></td>
        </tr>`;
    })
    .join("");

  const imagesHtml =
    images && images.length
      ? `
      <div class="sec-block">
        <h2 class="sec-heading">תמונות</h2>
        <div class="img-grid">
          ${images
            .map(
              (img) => `
            <figure class="img-card">
              <img src="${escapeHtml(img.data_url)}" alt="${escapeHtml(img.caption || "")}" />
              ${img.caption ? `<figcaption>${escapeHtml(img.caption)}</figcaption>` : ""}
            </figure>`,
            )
            .join("")}
        </div>
      </div>`
      : "";

  return `<!doctype html>
<html lang="he" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(fileTitle)}</title>
  <style>
    @page { size: A4; margin: 12mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 20px 14px 44px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif;
      background: #f3f4f6;
      color: #000000;
      direction: rtl;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .toolbar {
      max-width: 210mm;
      margin: 0 auto 14px;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      background: #0f172a;
      color: #ffffff;
      padding: 10px 16px;
      border-radius: 12px;
      box-shadow: 0 4px 12px rgba(15, 23, 42, 0.14);
      font-size: 13px;
    }
    .toolbar-actions { display: flex; align-items: center; gap: 8px; }
    .btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      border: 0;
      border-radius: 8px;
      padding: 8px 14px;
      font-size: 13px;
      font-weight: 700;
      cursor: pointer;
      text-decoration: none;
    }
    .btn-primary { background: #2563eb; color: #ffffff; }
    .btn-primary:hover { background: #1d4ed8; }
    .btn-outline { background: #ffffff; color: #0f172a; }
    .btn-outline:hover { background: #f1f5f9; }
    .quote-document {
      max-width: 210mm;
      margin: 0 auto;
      background: #ffffff;
      color: #000000;
      padding: 36px 40px;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
    }
    .doc-header {
      border-bottom: 2px solid #000000;
      padding-bottom: 12px;
    }
    .logo-wrap {
      display: flex;
      justify-content: center;
    }
    .brand-logo {
      max-height: 102px;
      max-width: 310px;
      width: auto;
      object-fit: contain;
    }
    .header-cols {
      margin-top: 8px;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
    }
    .company-title {
      margin: 0;
      font-size: 20px;
      font-weight: 700;
      color: #000000;
    }
    .company-meta {
      margin-top: 4px;
      font-size: 12px;
      color: #374151;
      line-height: 1.55;
    }
    .company-meta p { margin: 0; }
    .phone-link {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      color: #1f2937;
      font-weight: 500;
      text-decoration: none;
    }
    .wa-badge {
      width: 14px;
      height: 14px;
      vertical-align: -2px;
      flex-shrink: 0;
    }
    .doc-meta-end {
      text-align: left;
    }
    .doc-main-title {
      margin: 0;
      font-size: 18px;
      font-weight: 700;
      color: #000000;
    }
    .doc-sub-note {
      margin: 2px 0 0;
      font-size: 11.5px;
      font-weight: 700;
      color: #374151;
    }
    .doc-date-line {
      margin: 3px 0 0;
      font-size: 13.5px;
      color: #000000;
    }
    .recipient-block {
      margin-top: 20px;
      font-size: 14px;
      line-height: 1.65;
    }
    .recipient-block p { margin: 0; }
    .lbl { font-weight: 600; }
    .items-table {
      margin-top: 24px;
      width: 100%;
      border-collapse: collapse;
      font-size: 14px;
    }
    .items-table thead tr {
      border-top: 1px solid #000000;
      border-bottom: 1px solid #000000;
      background: #f3f4f6;
    }
    .items-table th {
      padding: 8px;
      text-align: right;
      font-weight: 700;
      font-size: 13px;
    }
    .items-table td {
      padding: 8px;
      border-bottom: 1px solid #e5e7eb;
      vertical-align: top;
    }
    .c-idx { width: 32px; font-size: 12px; color: #4b5563; }
    .c-qty { width: 68px; font-size: 12px; white-space: nowrap; }
    .c-money {
      width: 112px;
      font-size: 12px;
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
    .c-bold { font-weight: 700; color: #000000; }
    .item-title { margin: 0; font-weight: 500; color: #000000; }
    .item-sub { margin: 2px 0 0; font-size: 12px; color: #4b5563; }
    .item-opt { margin: 2px 0 0; font-size: 10px; color: #6b7280; }
    .totals-row-wrap {
      margin-top: 18px;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: flex-start;
      gap: 24px;
    }
    .bank-box {
      flex: 1 1 270px;
      max-width: 370px;
      border: 1px solid #111827;
      border-radius: 6px;
      padding: 10px 14px;
      font-size: 12.5px;
      line-height: 1.65;
      background: #fafafa;
      break-inside: avoid;
    }
    .bank-box h3 {
      margin: 0 0 4px;
      font-size: 13.5px;
      font-weight: 700;
      color: #000000;
      border-bottom: 1px solid #d1d5db;
      padding-bottom: 4px;
    }
    .bank-box p { margin: 0; }
    .bank-legal {
      margin-top: 5px !important;
      font-size: 11px;
      color: #374151;
    }
    .totals-table {
      width: 100%;
      max-width: 340px;
      margin-right: auto;
      border-collapse: collapse;
      font-size: 14px;
      font-variant-numeric: tabular-nums;
      break-inside: avoid;
    }
    .totals-table td { padding: 4px 0; }
    .totals-table .t-lbl { color: #374151; }
    .totals-table .t-val { text-align: left; white-space: nowrap; }
    .totals-table .t-grand td {
      border-top: 2px solid #000000;
      padding: 8px 0;
      font-weight: 700;
      font-size: 15px;
      color: #000000;
    }
    .sec-block { margin-top: 22px; break-inside: avoid; }
    .sec-heading { margin: 0 0 6px; font-size: 15px; font-weight: 700; }
    .notes-list p { margin: 2px 0; font-size: 13.5px; }
    .terms-list { margin: 0; padding-right: 20px; font-size: 13.5px; line-height: 1.55; }
    .terms-list li { margin-bottom: 2px; }
    .img-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 10px;
    }
    .img-card { margin: 0; break-inside: avoid; }
    .img-card img { width: 100%; border: 1px solid #e5e7eb; border-radius: 4px; object-fit: contain; }
    .img-card figcaption { margin-top: 3px; font-size: 11px; color: #4b5563; }
    .sig-grid {
      margin-top: 34px;
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 32px;
      break-inside: avoid;
    }
    .sig-title { margin: 0; font-size: 14px; font-weight: 600; }
    .sig-addr { margin: 2px 0 0; font-size: 12px; color: #4b5563; }
    .sig-line {
      margin-top: 28px;
      border-top: 1px solid #000000;
      padding-top: 4px;
      font-size: 12px;
      color: #4b5563;
    }
    .sig-line.date-line { margin-top: 20px; }
    @media print {
      body { background: #ffffff; padding: 0; }
      .toolbar { display: none !important; }
      .quote-document { max-width: none; padding: 0; box-shadow: none; }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <div><strong>חשבון עסקה / דרישת תשלום (${escapeHtml(docNumber)})</strong> · ${escapeHtml(resolvedClientName)}</div>
    <div class="toolbar-actions">
      ${pdfDownloadUrl ? `<a class="btn btn-outline" href="${escapeHtml(pdfDownloadUrl)}" download="${escapeHtml(sanitizeProformaFileName(fileTitle))}">הורד קובץ PDF</a>` : ""}
      <button type="button" class="btn btn-primary" onclick="window.print()">הדפס / שמור כ-PDF</button>
    </div>
  </div>

  <div class="quote-document">
    <div class="doc-header">
      <div class="logo-wrap">
        <img
          src="${escapeHtml(primaryLogoSrc)}"
          alt="${escapeHtml(companyName)}"
          class="brand-logo"
          ${fallbackLogoDataUri ? `onerror="this.onerror=null;this.src='${fallbackLogoDataUri}';"` : ""}
        />
      </div>
      <div class="header-cols">
        <div>
          <h1 class="company-title">${escapeHtml(companyName)}</h1>
          <div class="company-meta">
            ${companyTaxId ? `<p>ח.פ/ע.מ: <span dir="ltr">${escapeHtml(companyTaxId)}</span></p>` : ""}
            <p>
              <span>טלפון: </span>
              <a href="${OFFICE_WHATSAPP_URL}" target="_blank" rel="noreferrer" class="phone-link">
                <span dir="ltr">${OFFICE_PHONE}</span>
                <svg viewBox="0 0 24 24" aria-label="WhatsApp" class="wa-badge">
                  <circle cx="12" cy="12" r="11" fill="#25D366" />
                  <path fill="#FFFFFF" d="M17.47 14.38c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.16-.17.2-.35.22-.64.07-.3-.15-1.26-.46-2.39-1.47-.88-.79-1.48-1.76-1.65-2.06-.17-.3-.02-.46.13-.6.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.03-.52-.07-.15-.67-1.61-.92-2.21-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48s1.07 2.88 1.21 3.07c.15.2 2.1 3.2 5.08 4.49.71.31 1.26.49 1.69.63.71.23 1.36.2 1.87.12.57-.09 1.76-.72 2.01-1.41.25-.69.25-1.29.17-1.41-.07-.13-.27-.2-.57-.35Z" />
                </svg>
              </a>
            </p>
            <p><span>אימייל: </span><span dir="ltr" style="font-weight:500;color:#1f2937;">${OFFICE_EMAIL}</span></p>
          </div>
        </div>
        <div class="doc-meta-end">
          <p class="doc-main-title">חשבון עסקה מס׳ ${escapeHtml(quote.quote_number || "")}</p>
          <p class="doc-sub-note">דרישת תשלום · אינו מהווה חשבונית מס</p>
          <p class="doc-date-line">תאריך הפקה: <span dir="ltr">${escapeHtml(issueDateYY)}</span></p>
          ${
            dueDateYY
              ? `<p class="doc-date-line">לתשלום עד: <span dir="ltr">${escapeHtml(dueDateYY)}</span></p>`
              : quoteDateYY
                ? `<p class="doc-date-line">תאריך הצעה: <span dir="ltr">${escapeHtml(quoteDateYY)}</span></p>`
                : ""
          }
        </div>
      </div>
    </div>

    <div class="recipient-block">
      <p>
        <span class="lbl">לכבוד:</span> ${escapeHtml(resolvedClientName)}
        ${resolvedClientTaxId ? ` · <span class="lbl">ח.פ/ע.מ:</span> <span dir="ltr">${escapeHtml(resolvedClientTaxId)}</span>` : ""}
      </p>
      ${resolvedVenue ? `<p><span class="lbl">${resolvedVenue.startsWith("ב") ? "עבור אירוע " : "עבור אירוע ב"}</span>${escapeHtml(resolvedVenue)}</p>` : ""}
      ${eventAddress ? `<p><span class="lbl">כתובת האירוע:</span> ${escapeHtml(eventAddress)}</p>` : ""}
      ${resolvedClientAddress ? `<p><span class="lbl">כתובת הלקוח:</span> ${escapeHtml(resolvedClientAddress)}</p>` : ""}
      ${
        eventDateYY
          ? `<p><span class="lbl">בתאריך:</span> ${eventDayLetter ? `יום ${escapeHtml(eventDayLetter)}, ` : ""}<span dir="ltr">${escapeHtml(eventDateYY)}</span></p>`
          : ""
      }
      ${
        quote.event_contact_name
          ? `<p><span class="lbl">איש קשר באירוע:</span> ${escapeHtml(quote.event_contact_name)}${quote.event_contact_phone ? ` · <span dir="ltr">${escapeHtml(quote.event_contact_phone)}</span>` : ""}</p>`
          : ""
      }
      ${quote.subject && !sameCleanName(quote.subject, resolvedClientName) ? `<p><span class="lbl">נושא:</span> ${escapeHtml(quote.subject)}</p>` : ""}
    </div>

    <table class="items-table">
      <thead>
        <tr>
          <th class="c-idx">מס׳</th>
          <th>פריט / תיאור</th>
          <th class="c-money">מחיר יחידה ללא מע״מ</th>
          <th class="c-qty">כמות</th>
          <th class="c-money">מחיר יחידה כולל מע״מ</th>
          <th class="c-money">כולל מע״מ (${escapeHtml(totals.vatRate)}%)</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
    </table>

    ${imagesHtml}

    <div class="totals-row-wrap">
      <div class="bank-box">
        <h3>פרטי העברה בנקאית לתשלום</h3>
        <p><strong>מוטב:</strong> נס סגא לדים ומולטימדיה בע״מ (ח.פ <span dir="ltr">${escapeHtml(companyTaxId)}</span>)</p>
        <p><strong>בנק:</strong> מרכנתיל דיסקונט בע״מ (<span dir="ltr">17</span>) · <strong>סניף:</strong> <span dir="ltr">746</span> · <strong>מספר חשבון:</strong> <span dir="ltr">88002669</span></p>
        <p>נא לציין בהעברה אסמכתא: <strong>הצעה #<span dir="ltr">${escapeHtml(quote.quote_number || "")}</span></strong> ולשלוח אישור העברה למשרד.</p>
        <p class="bank-legal">* מסמך זה אינו מהווה חשבונית מס. חשבונית מס/קבלה תופק עם קבלת התשלום בפועל.</p>
      </div>

      <table class="totals-table">
        <tbody>
          <tr>
            <td class="t-lbl">סך הכול לפני הנחה</td>
            <td class="t-val"><span dir="ltr">₪${formatMoney(totals.subtotal, 2)}</span></td>
          </tr>
          ${
            totals.discountAmount > 0
              ? `<tr>
                  <td class="t-lbl">הנחה ${quote.discount_type === "percent" ? `${escapeHtml(totals.discountValue)}%` : ""}</td>
                  <td class="t-val"><span dir="ltr">₪${formatMoney(totals.discountAmount, 2)}</span></td>
                </tr>`
              : ""
          }
          <tr>
            <td class="t-lbl">מחיר לפני מע״מ</td>
            <td class="t-val"><span dir="ltr">₪${formatMoney(totals.afterDiscount, 2)}</span></td>
          </tr>
          <tr>
            <td class="t-lbl">מע״מ ${escapeHtml(totals.vatRate)}%</td>
            <td class="t-val"><span dir="ltr">₪${formatMoney(totals.vatAmount, 2)}</span></td>
          </tr>
          <tr class="t-grand">
            <td>סה״כ לתשלום</td>
            <td class="t-val"><span dir="ltr">₪${formatMoney(totals.grandTotal, 0)}</span></td>
          </tr>
        </tbody>
      </table>
    </div>

    ${
      noteLines.length
        ? `<div class="sec-block">
            <h2 class="sec-heading">הערות</h2>
            <div class="notes-list">
              ${noteLines.map((ln) => `<p>${escapeHtml(ln)}</p>`).join("")}
            </div>
          </div>`
        : ""
    }

    ${
      termLines.length
        ? `<div class="sec-block">
            <h2 class="sec-heading">תנאים / הסכם</h2>
            <ol class="terms-list">
              ${termLines.map((ln) => `<li>${escapeHtml(ln.replace(/^\s*(?:\.?\d+\s*[.)]?\s*)+/, ""))}</li>`).join("")}
            </ol>
          </div>`
        : ""
    }

    <div class="sig-grid">
      <div>
        <p class="sig-title">המזמין</p>
        <div class="sig-line">חתימה :</div>
        <div class="sig-line date-line">תאריך :</div>
      </div>
      <div>
        <p class="sig-title">${escapeHtml(companyName)}</p>
        ${companyAddress ? `<p class="sig-addr">${escapeHtml(companyAddress)}</p>` : ""}
        <div class="sig-line">חתימה :</div>
        <div class="sig-line date-line">תאריך :</div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

/**
 * מחולל PDF אמיתי בשרת עבור חשבון עסקה — בעיצוב זהה להצעת המחיר לשליחה חלקה בוואטסאפ ובמייל
 */
function buildProformaPdfBuffer(bundle, { dueDate = null, customLogo = null } = {}) {
  const { font, defaultLogo } = loadProformaPdfAssets();
  const logo = customLogo || defaultLogo;
  const {
    quote,
    items,
    images,
    settings,
    resolvedClientName,
    resolvedClientTaxId,
    resolvedClientAddress,
    eventAddress,
    resolvedVenue,
    resolvedEventDate,
  } = bundle;

  const W = 595.28;
  const H = 841.89;
  const M = 40;
  const CONTENT_W = W - 2 * M;
  const pages = [];
  let ops = [];
  let y = H - M;

  const rtl = (t, xr, yy, s) => {
    if (t) ops.push(drawTextRTL(String(t), xr, yy, s, font).ops);
  };
  const ltrRight = (t, xr, yy, s) => {
    if (t == null) return;
    const w = drawTextLTR(String(t), 0, yy, s, font).width;
    ops.push(drawTextLTR(String(t), xr - w, yy, s, font).ops);
  };
  const ltrLeft = (t, xl, yy, s) => {
    if (t == null) return;
    ops.push(drawTextLTR(String(t), xl, yy, s, font).ops);
  };
  const rule = (yy, w = 0.6) => {
    ops.push(line(M, yy, W - M, yy, w));
  };
  const grayRect = (x, yy, w, h) => {
    ops.push(`0.95 g\n${x.toFixed(2)} ${yy.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f\n0 g\n`);
  };
  const strokeRect = (x, yy, w, h) => {
    ops.push(`0.75 w\n${x.toFixed(2)} ${yy.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S\n`);
  };
  const newPage = () => {
    pages.push(ops.join(""));
    ops = [];
    y = H - M;
  };
  const ensureSpace = (needed) => {
    if (y - needed < M + 28) {
      newPage();
      return true;
    }
    return false;
  };

  const totals = computeProformaTotals(items, quote, settings);
  const vatFactor = 1 + totals.vatRate / 100;

  let headerTop = H - M;
  if (logo && logo.buffer) {
    const ratio = logo.width / logo.height;
    const maxLogoW = CONTENT_W * 0.56;
    let logoH = 100;
    let logoW = logoH * ratio;
    if (logoW > maxLogoW) {
      logoW = maxLogoW;
      logoH = logoW / ratio;
    }
    const logoX = (W - logoW) / 2;
    ops.push(`q ${logoW.toFixed(2)} 0 0 ${logoH.toFixed(2)} ${logoX.toFixed(2)} ${(H - M - logoH).toFixed(2)} cm /Logo Do Q\n`);
    headerTop = H - M - logoH - 14;
  }

  const companyName = settings?.company_name || "נס מולטימדיה";
  const cleanTaxId = String(settings?.tax_id ?? "516357670").replace(/[^\dA-Za-z\-]/g, "").trim();

  y = headerTop;
  rtl(companyName, W - M, y, 17);
  y -= 16;
  if (cleanTaxId) {
    rtl(`ח.פ / ע.מ: ${cleanTaxId}`, W - M, y, 9);
    y -= 12;
  }
  rtl(`טלפון: ${OFFICE_PHONE}`, W - M, y, 9);
  y -= 12;
  rtl(`אימייל: ${OFFICE_EMAIL}`, W - M, y, 9);
  y -= 12;

  const issueDateYY = formatShortDateYY(quote.paperless_issued_at || new Date());
  const dueDateYY = formatShortDateYY(dueDate || quote.valid_until);
  const quoteDateYY = formatShortDateYY(quote.issue_date || quote.quote_date || quote.created_at);

  let leftY = headerTop;
  const leftColRight = M + 230;
  rtl(`חשבון עסקה מס׳ ${quote.quote_number || ""}`, leftColRight, leftY, 13);
  leftY -= 14;
  rtl("דרישת תשלום · אינו מהווה חשבונית מס", leftColRight, leftY, 8.3);
  leftY -= 14;
  rtl(`תאריך הפקה: ${issueDateYY}`, leftColRight, leftY, 9.5);
  leftY -= 13;
  if (dueDateYY) {
    rtl(`לתשלום עד: ${dueDateYY}`, leftColRight, leftY, 9.5);
    leftY -= 13;
  } else if (quoteDateYY) {
    rtl(`תאריך הצעה: ${quoteDateYY}`, leftColRight, leftY, 9.5);
    leftY -= 13;
  }

  y = Math.min(y, leftY) - 8;
  rule(y, 1.2);
  y -= 18;

  const drawWrappedMeta = (text, size = 10, step = 14) => {
    const wrapped = pdfWrapRtlLines(text, CONTENT_W, font, size);
    for (const ln of wrapped) {
      ensureSpace(step + 6);
      rtl(ln, W - M, y, size);
      y -= step;
    }
  };

  drawWrappedMeta(
    `לכבוד: ${resolvedClientName}${resolvedClientTaxId ? ` · ח.פ/ע.מ: ${resolvedClientTaxId}` : ""}`,
    11,
    15,
  );
  if (resolvedVenue) {
    drawWrappedMeta(`עבור אירוע ${resolvedVenue.startsWith("ב") ? "" : "ב"}${resolvedVenue}`, 10, 14);
  }
  if (eventAddress) drawWrappedMeta(`כתובת האירוע: ${eventAddress}`, 10, 14);
  if (resolvedClientAddress) drawWrappedMeta(`כתובת הלקוח: ${resolvedClientAddress}`, 10, 14);
  if (resolvedEventDate) {
    const wd = hebrewWeekdayLetter(resolvedEventDate);
    const ds = formatShortDateYY(resolvedEventDate);
    drawWrappedMeta(`בתאריך: ${wd ? `יום ${wd}, ` : ""}${ds}`, 10, 14);
  }
  if (quote.event_contact_name) {
    drawWrappedMeta(
      `איש קשר באירוע: ${quote.event_contact_name}${quote.event_contact_phone ? ` · ${quote.event_contact_phone}` : ""}`,
      10,
      14,
    );
  }
  const cleanSubject = String(quote.subject ?? "").trim();
  if (cleanSubject && !sameCleanName(cleanSubject, resolvedClientName)) {
    drawWrappedMeta(`נושא: ${cleanSubject}`, 10, 14);
  }

  y -= 4;
  rule(y, 0.6);
  y -= 18;

  // טבלת 6 עמודות זהה להצעת המחיר (ללא שום חפיפה בין עמודות)
  const colNum = W - M;
  const colItemRight = W - M - 26;
  const colItemLeft = M + 284;
  const itemMaxW = colItemRight - colItemLeft;
  const colUnitNet = M + 274;
  const colQty = M + 196;
  const colUnitGross = M + 148;
  const colLineGross = M + 70;

  const tableHeader = () => {
    grayRect(M, y - 4, CONTENT_W, 18);
    ops.push(line(M, y + 14, W - M, y + 14, 0.8));
    rtl("מס׳", colNum, y, 8.4);
    rtl("פריט / תיאור", colItemRight, y, 8.6);
    rtl("יח׳ ללא מע״מ", colUnitNet, y, 8.2);
    rtl("כמות", colQty, y, 8.4);
    rtl("יח׳ כולל מע״מ", colUnitGross, y, 8.2);
    rtl(`כולל מע״מ ${totals.vatRate}%`, colLineGross, y, 8.2);
    y -= 16;
    rule(y + 10, 0.9);
  };
  tableHeader();

  for (let i = 0; i < (items || []).length; i += 1) {
    const item = items[i];
    const nameLines = pdfWrapRtlLines(item.name || "", itemMaxW, font, 9.3);
    const rawDescLines = splitCleanLines(item.description);
    const descLines = rawDescLines.flatMap((dl) => pdfWrapRtlLines(dl, itemMaxW, font, 8.1));
    const totalTextLines = Math.max(1, nameLines.length) + descLines.length + (item.is_optional ? 1 : 0);
    const rowH = Math.max(16, nameLines.length * 12 + descLines.length * 10.5 + (item.is_optional ? 10.5 : 0)) + 12;

    if (y - rowH < M + 32) {
      newPage();
      tableHeader();
    }

    const unitNet = Number(item.unit_price ?? 0) || 0;
    const lineNet = proformaItemLineNet(item);
    const unitGross = Math.round(unitNet * vatFactor * 100) / 100;
    const lineGross = Math.round(lineNet * vatFactor * 100) / 100;
    const qtyVal = proformaItemQty(item);
    const qtyLabel = `${Number.isInteger(qtyVal) ? qtyVal : qtyVal.toFixed(2)} ${item.unit ?? ""}`.trim();

    const rowTopY = y;
    rtl(String(i + 1), colNum, rowTopY, 8.8);
    ltrRight("₪" + formatMoney(unitNet, 2), colUnitNet, rowTopY, 8.4);
    rtl(qtyLabel, colQty, rowTopY, 8.4);
    ltrRight("₪" + formatMoney(unitGross, 2), colUnitGross, rowTopY, 8.4);
    ltrRight("₪" + formatMoney(lineGross, 2), colLineGross, rowTopY, 8.6);

    if (nameLines.length) {
      for (const nLine of nameLines) {
        rtl(nLine, colItemRight, y, 9.3);
        y -= 12;
      }
    } else {
      y -= 12;
    }
    for (const dLine of descLines) {
      rtl(dLine, colItemRight, y, 8.1);
      y -= 10.5;
    }
    if (item.is_optional) {
      rtl("אופציונלי", colItemRight, y, 8);
      y -= 10.5;
    }
    if (totalTextLines === 1) y -= 2;
    y -= 3;
    rule(y, 0.4);
    y -= 11;
  }

  const pdfImages = (images || []).map(decodeEmbeddedJpeg).filter(Boolean);
  if (pdfImages.length) {
    ensureSpace(140);
    rtl("תמונות", W - M, y, 11);
    y -= 14;
    const cols = 3;
    const gap = 8;
    const cellW = (CONTENT_W - gap * (cols - 1)) / cols;
    const maxImgH = 120;
    for (let i = 0; i < pdfImages.length; i += cols) {
      const row = pdfImages.slice(i, i + cols);
      const sizes = row.map((img) => {
        const ratio = img.width / img.height;
        let w = cellW;
        let h = w / ratio;
        if (h > maxImgH) { h = maxImgH; w = h * ratio; }
        return { w, h };
      });
      const hasCaption = row.some((img) => img.caption);
      const rowH = Math.max(...sizes.map((size) => size.h)) + (hasCaption ? 12 : 0) + 6;
      if (y - rowH < M + 32) {
        newPage();
        rtl("תמונות (המשך)", W - M, y, 11);
        y -= 14;
      }
      for (let j = 0; j < row.length; j += 1) {
        const img = row[j];
        const { w, h } = sizes[j];
        const x = W - M - (j + 1) * cellW - j * gap + (cellW - w) / 2;
        ops.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(2)} ${(y - h).toFixed(2)} cm /Img${i + j} Do Q\n`);
        if (img.caption) rtl(img.caption, x + w, y - h - 10, 8);
      }
      y -= rowH;
    }
    y -= 6;
  }

  const summaryRows = [
    ["סך הכול לפני הנחה", formatMoney(totals.subtotal, 2)],
    ...(totals.discountAmount > 0
      ? [[`הנחה ${quote.discount_type === "percent" ? `${totals.discountValue}%` : ""}`, formatMoney(totals.discountAmount, 2)]]
      : []),
    ["מחיר לפני מע״מ", formatMoney(totals.afterDiscount, 2)],
    [`מע״מ ${totals.vatRate}%`, formatMoney(totals.vatAmount, 2)],
  ];

  const blockHeight = Math.max(summaryRows.length * 16 + 34, 90);
  if (y - blockHeight < M + 32) {
    newPage();
  }
  y -= 6;

  const blockTopY = y;

  // צד שמאל: סיכום סכומים זהה להצעת המחיר
  let totY = blockTopY;
  const labelX = M + 215;
  const valueX = M + 4;
  for (const [label, value] of summaryRows) {
    rtl(label, labelX, totY, 10);
    ltrLeft("₪" + value, valueX, totY, 10);
    totY -= 16;
  }
  ops.push(line(M, totY + 11, M + 220, totY + 11, 1.1));
  rtl("סה״כ לתשלום", labelX, totY, 12);
  ltrLeft("₪" + formatMoney(totals.grandTotal, 0), valueX, totY, 12);
  totY -= 22;

  // צד ימין: פרטי העברה בנקאית לתשלום
  const bankBoxW = 270;
  const bankBoxH = 82;
  const bankBoxX = W - M - bankBoxW;
  const bankBoxBottom = blockTopY - bankBoxH + 12;
  grayRect(bankBoxX, bankBoxBottom, bankBoxW, bankBoxH);
  strokeRect(bankBoxX, bankBoxBottom, bankBoxW, bankBoxH);

  const bankRight = W - M - 10;
  let bankY = blockTopY - 2;
  rtl("פרטי העברה בנקאית לתשלום", bankRight, bankY, 9.8);
  bankY -= 14;
  rtl(`מוטב: נס סגא לדים ומולטימדיה בע״מ (ח.פ ${cleanTaxId || "516357670"})`, bankRight, bankY, 8.4);
  bankY -= 13;
  rtl("בנק מרכנתיל דיסקונט בע״מ (17) · סניף 746 · חשבון 88002669", bankRight, bankY, 8.4);
  bankY -= 13;
  rtl(`נא לציין בהעברה אסמכתא הצעה ${quote.quote_number || ""} ולשלוח אישור למשרד.`, bankRight, bankY, 8.1);
  bankY -= 13;
  rtl("* חשבון עסקה אינו חשבונית מס · חשבונית מס/קבלה תופק עם התשלום.", bankRight, bankY, 7.8);

  y = Math.min(totY, bankBoxBottom - 14);

  const noteLines = splitCleanLines(quote.notes);
  if (noteLines.length) {
    ensureSpace(28);
    rtl("הערות", W - M, y, 11);
    y -= 14;
    for (const rawNote of noteLines) {
      for (const nLine of pdfWrapRtlLines(rawNote, CONTENT_W, font, 9)) {
        ensureSpace(14);
        rtl(nLine, W - M, y, 9);
        y -= 12;
      }
    }
    y -= 6;
  }

  const termsText =
    (quote.terms_text && String(quote.terms_text).trim()) ||
    (Array.isArray(quote.terms) ? quote.terms.join("\n") : "");
  const terms = splitCleanLines(termsText);
  if (terms.length) {
    ensureSpace(28);
    rtl("תנאים / הסכם", W - M, y, 11);
    y -= 14;
    terms.forEach((term, idx) => {
      const cleanTerm = term.replace(/^\s*(?:\.?\d+\s*[.)]?\s*)+/, "");
      const wrapped = pdfWrapRtlLines(`${idx + 1}. ${cleanTerm}`, CONTENT_W, font, 9);
      for (const tLine of wrapped) {
        ensureSpace(14);
        rtl(tLine, W - M, y, 9);
        y -= 12;
      }
    });
    y -= 8;
  }

  const sigHeight = 68;
  if (y - sigHeight < M + 24) {
    newPage();
  }
  const sigY = y - 8;
  rtl("המזמין", W - M, sigY, 10);
  rtl(companyName, W - M - 260, sigY, 10);
  if (settings?.address) {
    rtl(String(settings.address).trim(), W - M - 260, sigY - 12, 8);
  }
  ops.push(line(W - M - 210, sigY - 28, W - M, sigY - 28, 0.6));
  ops.push(line(M, sigY - 28, M + 210, sigY - 28, 0.6));
  rtl("חתימה:", W - M, sigY - 40, 8);
  rtl("חתימה:", W - M - 260, sigY - 40, 8);
  rtl("תאריך:", W - M, sigY - 52, 8);
  rtl("תאריך:", W - M - 260, sigY - 52, 8);

  pages.push(ops.join(""));
  const totalPages = pages.length;
  const withFooters = pages.map((content, idx) => {
    const footerText = `עמוד ${idx + 1} מתוך ${totalPages}`;
    const fw = pdfTextWidth(footerText, font, 8);
    return content + drawTextRTL(footerText, W / 2 + fw / 2, M - 14, 8, font).ops;
  });

  const buf = buildPdf(font, withFooters, logo, pdfImages);
  return Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
}

/**
 * פונקציית שירות מיוצאת להפקת קובץ PDF של חשבון עסקה לפי מזהה הצעת מחיר (עבור וואטסאפ, מייל והורדה)
 */
export async function generateProformaPdfForQuote(db, quoteId, dueDate = null) {
  const bundle = await loadProformaBundle(db, quoteId);
  if (!bundle) {
    return { ok: false, status: 404, message: "הצעת המחיר של חשבון העסקה לא נמצאה" };
  }

  let customLogo = null;
  if (bundle.settings?.logo_url) {
    try {
      const logoRes = await fetch(bundle.settings.logo_url);
      if (logoRes.ok && /jpe?g/i.test(logoRes.headers.get("content-type") || "")) {
        const buffer = Buffer.from(await logoRes.arrayBuffer());
        const dims = jpegDimensions(buffer);
        if (dims) customLogo = { buffer, width: dims.width, height: dims.height };
      }
    } catch {
      customLogo = null;
    }
  }

  const buffer = buildProformaPdfBuffer(bundle, { dueDate, customLogo });
  const fileTitle = buildProformaFileTitle(bundle);
  return {
    ok: true,
    buffer,
    mime: "application/pdf",
    fileName: sanitizeProformaFileName(fileTitle, `proforma-${bundle.quote.quote_number || "doc"}.pdf`),
  };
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

  const dueDate = url.searchParams.get("due") || null;
  const format = (url.searchParams.get("format") || "").toLowerCase();

  if (format === "pdf") {
    const gen = await generateProformaPdfForQuote(db, quoteId, dueDate);
    if (!gen.ok) {
      return {
        status: gen.status || 404,
        headers: { "content-type": "text/plain; charset=utf-8" },
        body: gen.message || "המסמך לא נמצא",
      };
    }
    const asciiFallback = gen.fileName.replace(/[^\x20-\x7E]/g, "_") || "proforma.pdf";
    return {
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `inline; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(gen.fileName)}`,
        "cache-control": "no-store",
      },
      body: gen.buffer,
    };
  }

  const bundle = await loadProformaBundle(db, quoteId);
  if (!bundle) {
    return {
      status: 404,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: "<!doctype html><html lang='he' dir='rtl'><body><h3>הצעת המחיר לא נמצאה</h3></body></html>",
    };
  }

  const pdfParams = new URLSearchParams({ t: token, format: "pdf" });
  if (dueDate) pdfParams.set("due", dueDate);
  const pdfDownloadUrl = `/api/paperless/proforma/${encodeURIComponent(quoteId)}?${pdfParams.toString()}`;

  const html = renderProformaHtml(bundle, { dueDate, pdfDownloadUrl });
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

  // מסלול 1: חשבון עסקה / דרישת תשלום (לפני תשלום) — מופק מהמערכת בעיצוב ההצעה ללא שליחה ל-Paperless וללא אירוע מע"מ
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
