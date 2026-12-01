const DEFAULT_BASE_URL = "https://api.paperless.tax";
const DEFAULT_DOCUMENT_PATH = "/api/invoices/wordpress";
const TEST_CONNECTION_PATH = "/api/invoices/test-connection";
const DOC_TYPE_CODES = { invoice: 1, invoice_receipt: 2, payment_request: 3, receipt: 4 };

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

async function authorizeQuotesCaller(headers, db, action = "edit") {
  const userId = userIdFromAuth(headers);
  if (!userId) {
    return { ok: false, status: 401, error: "unauthorized", message: "פג תוקף ההתחברות — יש להתחבר מחדש" };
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
    return { ok: true, userId: String(prof.id), email: prof.email, isAdmin: true };
  }
  if (!prof.is_active || prof.approval_status !== "approved") {
    return { ok: false, status: 403, error: "pending_approval", message: "אין הרשאה — החשבון ממתין לאישור מנהל" };
  }
  const permRows = await db.query(
    `SELECT can_view, can_edit FROM public.user_permissions WHERE user_id = $1 AND module = 'quotes' LIMIT 1`,
    [prof.id],
  );
  const perm = permRows[0];
  const allowed = action === "edit" ? Boolean(perm?.can_edit) : Boolean(perm?.can_view || perm?.can_edit);
  if (!allowed) {
    return { ok: false, status: 403, error: "forbidden", message: "אין לך הרשאה למודול הצעות מחיר ומסמכים" };
  }
  return { ok: true, userId: String(prof.id), email: prof.email, isAdmin: prof.role === "admin" };
}

async function ensurePaperlessSecretsTable(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS public.paperless_secrets (
      id integer PRIMARY KEY CHECK (id = 1),
      api_key text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.paperless_secrets ENABLE ROW LEVEL SECURITY;
  `).catch(() => {});
}

async function resolvePaperlessApiKey(env, db) {
  try {
    const rows = await db.query("SELECT api_key FROM public.paperless_secrets WHERE id = 1");
    const dbKey = String(rows?.[0]?.api_key || "").trim();
    if (dbKey) return dbKey;
  } catch {
    /* fallback to env */
  }
  const envKey = String(env.PAPERLESS_API_KEY || "").trim();
  return envKey || null;
}

function normalizeBaseUrl(raw) {
  let url = String(raw || "").trim().replace(/\/+$/, "");
  for (const suffix of ["/api/invoices/wordpress", "/invoices/api/wordpress", "/api/invoices/test-connection"]) {
    if (url.endsWith(suffix)) {
      url = url.slice(0, -suffix.length).replace(/\/+$/, "");
    }
  }
  return url || DEFAULT_BASE_URL;
}

function normalizeDocPath(raw) {
  const trimmed = String(raw || "").trim().replace(/\/+$/, "");
  if (!trimmed || trimmed === "/invoices/api/wordpress") return DEFAULT_DOCUMENT_PATH;
  return "/" + trimmed.replace(/^\/+/, "");
}

function maskKey(text, key) {
  if (!text || !key) return String(text || "");
  return String(text).split(key).join("***");
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function splitFullName(fullName) {
  const clean = String(fullName || "").trim();
  if (!clean) return { firstName: "לקוח", lastName: "" };
  const parts = clean.split(/\s+/);
  if (parts.length === 1) return { firstName: parts[0], lastName: "" };
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
}

async function callPaperlessTestConnection(baseUrl, key) {
  const url = `${normalizeBaseUrl(baseUrl)}${TEST_CONNECTION_PATH}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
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

    const iCode = data && typeof data === "object" && data.iCode !== undefined ? Number(data.iCode) : null;
    const sMessage =
      (data && typeof data === "object" && (data.sMessage || data.message || data.error)) || "";

    if (iCode !== null && iCode !== 0) {
      return {
        ok: false,
        status: res.status,
        url,
        keyAccepted: false,
        pathExists: true,
        reason: "key_rejected",
        message: String(sMessage || "מפתח ה-API של Paperless אינו תקין"),
      };
    }

    if (res.status >= 200 && res.status < 300) {
      return {
        ok: true,
        status: res.status,
        url,
        keyAccepted: true,
        pathExists: true,
        reason: "ok",
        message: "החיבור לשרת Paperless תקין ומפתח ה-API אומת בהצלחה",
      };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        status: res.status,
        url,
        keyAccepted: false,
        pathExists: true,
        reason: "key_rejected",
        message: String(sMessage || `מפתח ה-API נדחה על ידי Paperless (HTTP ${res.status})`),
      };
    }

    return {
      ok: false,
      status: res.status,
      url,
      keyAccepted: res.status !== 400,
      pathExists: res.status !== 404,
      reason: res.status === 404 ? "wrong_address" : "error",
      message: String(sMessage || `תגובה לא צפויה משרת Paperless (HTTP ${res.status})`),
    };
  } catch (err) {
    const msg = err?.name === "AbortError" ? "פג הזמן לחיבור מול Paperless" : "שגיאת תקשורת מול שרת Paperless";
    return {
      ok: false,
      status: 0,
      url,
      keyAccepted: false,
      pathExists: false,
      reason: "unreachable",
      message: msg,
    };
  } finally {
    clearTimeout(timer);
  }
}

function buildWooCommerceCompatibleOrder({ quote, items, client, docType, dueDate }) {
  const activeItems = (items || []).filter((it) => !it.is_optional);
  const vatRate = Number(quote.vat_rate ?? 18) / 100;
  const subtotalExVat = round2(
    activeItems.reduce((sum, it) => {
      const qty = Number(it.quantity ?? it.qty ?? 1) || 1;
      const unitPrice = Number(it.unit_price ?? 0) || 0;
      const explicit = it.line_total != null ? Number(it.line_total) : qty * unitPrice;
      return sum + explicit;
    }, 0),
  );

  const discountVal = Number(quote.discount_value ?? 0) || 0;
  const discountTotal = round2(
    quote.discount_type === "percent" ? subtotalExVat * (discountVal / 100) : discountVal,
  );
  const ratio = subtotalExVat > 0 ? Math.max(0, (subtotalExVat - discountTotal) / subtotalExVat) : 1;

  const lineItems = activeItems.map((it, idx) => {
    const qty = Number(it.quantity ?? it.qty ?? 1) || 1;
    const unitPrice = Number(it.unit_price ?? 0) || 0;
    const lineSub = round2(it.line_total != null ? Number(it.line_total) : qty * unitPrice);
    const lineAfterDisc = round2(lineSub * ratio);
    const lineTax = round2(lineAfterDisc * vatRate);
    const fullName = [it.name, it.description].map((s) => String(s || "").trim()).filter(Boolean).join(" — ") || `פריט ${idx + 1}`;

    return {
      id: idx + 1,
      name: fullName,
      product_id: idx + 1,
      variation_id: 0,
      quantity: qty,
      tax_class: "",
      subtotal: lineSub.toFixed(2),
      subtotal_tax: round2(lineSub * vatRate).toFixed(2),
      total: lineAfterDisc.toFixed(2),
      total_tax: lineTax.toFixed(2),
      taxes: [],
      meta_data: [],
      sku: "",
      price: qty > 0 ? round2(lineAfterDisc / qty) : lineAfterDisc,
    };
  });

  const totalAfterDiscount = round2(Math.max(0, subtotalExVat - discountTotal));
  const totalTax = round2(Number(quote.vat_amount ?? totalAfterDiscount * vatRate));
  const grandTotal = round2(Number(quote.grand_total ?? Math.round(totalAfterDiscount + totalTax)));

  const rawCustomerName = client?.company || client?.name || quote.client_name || "לקוח";
  const { firstName, lastName } = splitFullName(client?.contact_name || rawCustomerName);
  const customerCompany = client?.company || rawCustomerName;
  const customerAddress = client?.address || quote.client_address || quote.event_address || "";
  const customerEmail = client?.email || quote.last_sent_to || "";
  const customerPhone = client?.phone || quote.event_contact_phone || "";
  const taxId = String(client?.tax_id || "").trim();

  const issueIso = new Date(
    quote.issue_date || quote.quote_date ? `${String(quote.issue_date || quote.quote_date).slice(0, 10)}T12:00:00Z` : Date.now(),
  ).toISOString();

  const numericOrderId = Number(String(quote.quote_number || "").replace(/\D/g, "")) || Math.floor(Date.now() / 1000);

  const metaData = [
    { id: 1, key: "_quote_id", value: String(quote.id) },
    { id: 2, key: "_document_type", value: String(docType) },
    { id: 3, key: "iType", value: DOC_TYPE_CODES[docType] ?? 2 },
  ];
  if (taxId) {
    metaData.push(
      { id: 4, key: "_billing_vat", value: taxId },
      { id: 5, key: "_billing_company_id", value: taxId },
      { id: 6, key: "vat_number", value: taxId },
    );
  }
  if (dueDate || quote.valid_until) {
    metaData.push({ id: 7, key: "_due_date", value: String(dueDate || quote.valid_until) });
  }

  return {
    id: numericOrderId,
    parent_id: 0,
    status: "completed",
    currency: quote.currency || "ILS",
    version: "9.0.0",
    prices_include_tax: false,
    date_created: issueIso,
    date_modified: new Date().toISOString(),
    date_completed: new Date().toISOString(),
    date_paid: docType === "invoice_receipt" || docType === "receipt" ? new Date().toISOString() : null,
    discount_total: discountTotal.toFixed(2),
    discount_tax: round2(discountTotal * vatRate).toFixed(2),
    shipping_total: "0.00",
    shipping_tax: "0.00",
    cart_tax: totalTax.toFixed(2),
    total: grandTotal.toFixed(2),
    total_tax: totalTax.toFixed(2),
    customer_id: 0,
    order_key: `nes_quote_${quote.quote_number || numericOrderId}`,
    iType: DOC_TYPE_CODES[docType] ?? 2,
    invoice_type: DOC_TYPE_CODES[docType] ?? 2,
    billing: {
      first_name: firstName,
      last_name: lastName,
      company: customerCompany,
      address_1: customerAddress,
      address_2: "",
      city: "",
      state: "",
      postcode: "",
      country: "IL",
      email: customerEmail,
      phone: customerPhone,
    },
    shipping: {
      first_name: firstName,
      last_name: lastName,
      company: customerCompany,
      address_1: quote.venue || customerAddress,
      address_2: "",
      city: "",
      state: "",
      postcode: "",
      country: "IL",
      phone: customerPhone,
    },
    payment_method: docType === "payment_request" || docType === "invoice" ? "bacs" : "other",
    payment_method_title:
      docType === "payment_request"
        ? "חשבון עסקה / העברה בנקאית"
        : docType === "invoice"
          ? "חשבונית מס"
          : "העברה בנקאית / תשלום",
    transaction_id: String(quote.quote_number || ""),
    customer_note: [quote.subject, quote.venue ? `אירוע: ${quote.venue}` : "", quote.notes]
      .map((s) => String(s || "").trim())
      .filter(Boolean)
      .join(" | "),
    number: String(quote.quote_number || numericOrderId),
    meta_data: metaData,
    line_items: lineItems,
    tax_lines: [
      {
        id: 1,
        rate_code: "IL-VAT-1",
        rate_id: 1,
        label: "מע״מ",
        compound: false,
        tax_total: totalTax.toFixed(2),
        shipping_tax_total: "0.00",
        rate_percent: Number(quote.vat_rate ?? 18),
        meta_data: [],
      },
    ],
    shipping_lines: [],
    fee_lines: [],
    coupon_lines:
      discountTotal > 0
        ? [
            {
              id: 1,
              code: "הנחה",
              discount: discountTotal.toFixed(2),
              discount_tax: round2(discountTotal * vatRate).toFixed(2),
              meta_data: [],
            },
          ]
        : [],
    refunds: [],
  };
}

function extractPaperlessInvoice(data, text) {
  let parsed = data;
  if (!parsed && text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  const invoicesList =
    (Array.isArray(parsed?.invoices) && parsed.invoices) ||
    (Array.isArray(parsed?.results?.invoices) && parsed.results.invoices) ||
    (Array.isArray(parsed?.data?.invoices) && parsed.data.invoices) ||
    [];

  const inv = invoicesList[0] || parsed?.invoice || parsed?.results || parsed || {};

  const urlKeys = [
    "sDownloadPageURL",
    "sDownloadPageUrl",
    "sURL",
    "sUrl",
    "surl",
    "download_url",
    "downloadUrl",
    "invoice_url",
    "invoiceUrl",
    "pdf_url",
    "url",
  ];
  let docUrl = null;
  for (const k of urlKeys) {
    if (inv && typeof inv === "object" && typeof inv[k] === "string" && inv[k].trim()) {
      docUrl = inv[k].trim();
      break;
    }
  }

  const numKeys = ["sInvoiceNumber", "sDocumentNumber", "invoice_number", "doc_number", "invoiceNumber", "number"];
  let docNumber = null;
  for (const k of numKeys) {
    if (inv && typeof inv === "object" && (typeof inv[k] === "string" || typeof inv[k] === "number") && String(inv[k]).trim()) {
      docNumber = String(inv[k]).trim();
      break;
    }
  }

  const idKeys = ["sInvoiceID", "iInvoiceID", "sDocumentID", "invoice_id", "doc_id", "id"];
  let externalId = null;
  for (const k of idKeys) {
    if (inv && typeof inv === "object" && (typeof inv[k] === "string" || typeof inv[k] === "number") && String(inv[k]).trim()) {
      externalId = String(inv[k]).trim();
      break;
    }
  }

  const sMessage =
    (parsed && typeof parsed === "object" && (parsed.sMessage || parsed.message || parsed.error)) || null;
  const iCode =
    parsed && typeof parsed === "object" && parsed.iCode !== undefined ? Number(parsed.iCode) : 0;

  return { docUrl, docNumber, externalId, iCode, sMessage };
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

async function getPaperlessSettings(db) {
  const rows = await db.query(
    `SELECT company_name, tax_id, address, phone, email,
            paperless_environment, paperless_base_url, paperless_auth_style, paperless_document_path
     FROM public.company_settings WHERE id = 1`,
  );
  const s = rows[0] || {};
  const baseUrl = normalizeBaseUrl(s.paperless_base_url);
  const documentPath = normalizeDocPath(s.paperless_document_path);
  return {
    ...s,
    baseUrl,
    documentPath,
    environment: s.paperless_environment === "sandbox" ? "sandbox" : "production",
  };
}

export async function handlePaperlessApi({ method, path, headers, json, env, db }) {
  if (path === "/api/paperless/status" && method === "GET") {
    const caller = await authorizeQuotesCaller(headers, db, "edit");
    if (!caller.ok) return { status: caller.status, body: { ok: false, error: caller.error, message: caller.message } };

    const settings = await getPaperlessSettings(db);
    const key = await resolvePaperlessApiKey(env,
