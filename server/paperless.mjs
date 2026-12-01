const DEFAULT_BASE_URL = "https://api.paperless.tax";
const DEFAULT_DOCUMENT_PATH = "/api/invoices/wordpress";
const DEFAULT_TEST_PATH = "/api/invoices/test-connection";
const DEFAULT_AUTH_STYLE = "x-api-key";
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

// מעדיף את המפתח שנשמר במסך ההגדרות במסד הנתונים על פני משתנה סביבה ישן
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

// בדיקת חיבור רשמית מול Paperless בדיוק לפי התוסף: GET /api/invoices/test-connection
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

function buildWooOrderPayload({ quote, items, client, docType, dueDate }) {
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
  const companyName = String(client?.company || "").trim();
  const taxId = String(client?.tax_id || "").trim();
  const address = String(client?.address || quote.client_address || quote.event_address || "").trim();
  const email = String(client?.email || "").trim();
  const phone = String(client?.phone || quote.event_contact_phone || "").trim();

  const issueIso = quote.issue_date || quote.quote_date
    ? new Date(`${String(quote.issue_date || quote.quote_date).slice(0, 10)}T12:00:00Z`).toISOString()
    : new Date().toISOString();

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
    metaData.push(
      { id: 1, key: "vat_number", value: taxId },
      { id: 2, key: "_billing_vat", value: taxId },
      { id: 3, key: "company_id", value: taxId },
      { id: 4, key: "ח.פ", value: taxId },
    );
  }
  if (quote.quote_number) {
    metaData.push({ id: 5, key: "quote_number", value: String(quote.quote_number) });
  }

  return {
    id: orderId,
    parent_id: 0,
    status: "completed",
    currency: "ILS",
    version: "9.0.0",
    prices_include_tax: false,
    date_created: issueIso,
    date_modified: new Date().toISOString(),
    date_paid: issueIso,
    date_completed: issueIso,
    OrderNumber: String(quote.quote_number || orderId),
    number: String(quote.quote_number || orderId),
    order_key: `nes_${quote.id}`,
    invoice_type: DOC_TYPE_CODES[docType] ?? 2,
    iType: DOC_TYPE_CODES[docType] ?? 2,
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
      company: companyName || customerName,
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
      company: companyName || customerName,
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

  if (!quoteId || !DOC_TYPE_CODES[docType]) {
    return { status: 400, body: { ok: false, error: "validation", message: "סוג מסמך או מזהה הצעה אינם תקינים" } };
  }

  const key = await resolvePaperlessApiKey(env, db);
  if (!key) {
    return { status: 503, body: { ok: false, error: "missing_config", message: "חסר מפתח API של Paperless — יש להזין מפתח בהגדרות החברה" } };
  }

  const quoteRows = await db.query(`SELECT * FROM public.quotes WHERE id = $1`, [quoteId]);
  const quote = quoteRows[0];
  if (!quote) return { status: 404, body: { ok: false, error: "not_found", message: "הצעת המחיר לא נמצאה" } };
  if (quote.status !== "approved") {
    return { status: 409, body: { ok: false, error: "not_approved", message: "יש לאשר את הצעת המחיר לפני הפקת מסמך ב-Paperless" } };
  }

  const alreadyIssued = Boolean(quote.paperless_document_number || quote.paperless_url || quote.paperless_document_id);
  if (alreadyIssued && !confirmReissue) {
    return { status: 409, body: { ok: false, error: "already_issued", message: quote.paperless_document_number || undefined } };
  }

  const [items, clientRows, settingsRows] = await Promise.all([
    db.query(`SELECT name, description, quantity, qty, unit_price, line_total, is_optional FROM public.quote_items WHERE quote_id = $1 ORDER BY sort_order`, [quoteId]),
    quote.client_id
      ? db.query(`SELECT name, company, tax_id, address, email, phone FROM public.clients WHERE id = $1`, [quote.client_id])
      : Promise.resolve([]),
    db.query(`SELECT company_name, tax_id, address, phone, email, paperless_environment, paperless_base_url, paperless_document_path FROM public.company_settings WHERE id = 1`),
  ]);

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
  const wooPayload = buildWooOrderPayload({ quote, items, client: clientRows[0] || null, docType, dueDate });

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
      docType,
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
      docType,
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
    docType,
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
           paperless_document_type = $4, paperless_issued_at = $5, paperless_total = $6, paperless_status = $7
       WHERE id = $8`,
      [doc.externalId, doc.docNumber, doc.docUrl, docType, issuedAt, total, docStatus, quoteId],
    );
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
        docType,
        issuedAt,
        total,
        status: docStatus,
      },
      usedPath: documentPath,
      upstreamUrl: url,
    },
  };
}

export async function handlePaperlessApi({ method, path, headers, json, env, db }) {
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
