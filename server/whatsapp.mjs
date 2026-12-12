import crypto from "node:crypto";
import { buildQuotePdf } from "./routes.mjs";
import { generateProformaPdfForQuote } from "./paperless.mjs";

const OFFICE_FOOTER_DIVIDER = "───────────────";

const CLIENT_OFFICE_HOURS_FOOTER = [
  OFFICE_FOOTER_DIVIDER,
  "🕘 הודעה זו נשלחה מהמשרד של נס מולטימדיה (המשרד פעיל בין השעות 09:00–15:30).",
  "להערות, שינויים ותוספות דחופות נא להתקשר או לשלוח הודעה:",
  "",
  "• נתי גור אריה",
  "📞 חיוג: 052-8815995",
  "💬 וואטסאפ: https://wa.me/972528815995",
  "",
  "• ישי תשובה",
  "📞 חיוג: 055-9540574",
  "💬 וואטסאפ: https://wa.me/972559540574",
].join("\n");

const WORKER_OFFICE_HOURS_FOOTER = [
  OFFICE_FOOTER_DIVIDER,
  "🕘 הודעה זו נשלחה מהמשרד של נס מולטימדיה (המשרד פעיל בין השעות 09:00–15:30).",
  "לכל שינוי או שאלה נא להתקשר או לשלוח הודעה:",
  "",
  "• נתי גור אריה",
  "📞 חיוג: 052-8815995",
  "💬 וואטסאפ: https://wa.me/972528815995",
  "",
  "• ישי תשובה",
  "📞 חיוג: 055-9540574",
  "💬 וואטסאפ: https://wa.me/972559540574",
].join("\n");

function hasOfficeFooterAlready(text) {
  const raw = String(text || "");
  return raw.includes("8815995") || raw.includes("9540574") || raw.includes("15:30");
}

function ensureClientOfficeFooter(caption) {
  const trimmed = String(caption || "").trim();
  if (hasOfficeFooterAlready(trimmed)) return trimmed;
  return trimmed ? `${trimmed}\n\n${CLIENT_OFFICE_HOURS_FOOTER}` : CLIENT_OFFICE_HOURS_FOOTER;
}

function ensureWorkerOfficeFooter(message) {
  const trimmed = String(message || "").trim();
  if (!trimmed) return "";
  if (hasOfficeFooterAlready(trimmed)) return trimmed;
  return `${trimmed}\n\n${WORKER_OFFICE_HOURS_FOOTER}`;
}

function parseInternalProformaUrl(rawUrl) {
  const str = String(rawUrl || "").trim();
  if (!str) return null;
  const match = str.match(/(?:^|https?:\/\/[^/]+)\/api\/paperless\/proforma\/([^/?#]+)(?:\?([^#]*))?/i);
  if (!match) return null;
  const quoteId = decodeURIComponent(match[1]);
  const params = new URLSearchParams(match[2] || "");
  const dueDate = params.get("due") || null;
  return { quoteId, dueDate };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomBetween(minMs, maxMs) {
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

function normalizePhoneDigits(phone) {
  const digits = String(phone ?? "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("972")) return digits;
  if (digits.startsWith("0")) return `972${digits.slice(1)}`;
  return digits.length >= 9 ? `972${digits}` : null;
}

function sanitizeFileName(raw, fallback = "document.pdf") {
  const cleaned = String(raw || "")
    .replace(/[\\/:*?"<>|\u0000-\u001F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return fallback;
  return /\.[a-z0-9]{2,5}$/i.test(cleaned) ? cleaned : `${cleaned}.pdf`;
}

function jpegDimensions(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i += 1; continue; }
    const marker = buf[i + 1];
    if (marker === 0xd9 || marker === 0xda) break;
    const len = buf.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > buf.length) break;
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
      const height = buf.readUInt16BE(i + 5);
      const width = buf.readUInt16BE(i + 7);
      if (width > 0 && height > 0) return { width, height };
    }
    i += 2 + len;
  }
  return null;
}

function resolveGreenApiCandidates(env) {
  const instanceId = String(env.GREEN_API_INSTANCE_ID || "").trim();
  const token = String(env.GREEN_API_TOKEN || "").trim();
  const explicitUrl = String(env.GREEN_API_URL || "").trim().replace(/\/+$/, "");

  if (!instanceId || !token) return null;

  const urls = [];
  if (explicitUrl) urls.push(explicitUrl);
  if (/^71\d{6,}$/.test(instanceId)) {
    const clusterHost = `https://${instanceId.slice(0, 4)}.api.greenapi.com`;
    if (!urls.includes(clusterHost)) urls.push(clusterHost);
  }
  if (!urls.includes("https://api.green-api.com")) {
    urls.push("https://api.green-api.com");
  }
  return { instanceId, token, urls };
}

function toGreenMediaUrl(apiBaseUrl) {
  if (/\.api\.greenapi\.com$/i.test(apiBaseUrl)) {
    return apiBaseUrl.replace(/\.api\.greenapi\.com$/i, ".media.greenapi.com");
  }
  if (/api\.green-api\.com$/i.test(apiBaseUrl)) {
    return apiBaseUrl.replace(/api\.green-api\.com$/i, "media.green-api.com");
  }
  return apiBaseUrl;
}

async function callGreenApi(cfg, method, endpointName, payload) {
  let lastErr = "לא הצלחנו להתחבר ל-Green-API";
  for (const baseUrl of cfg.urls) {
    const endpoint = `${baseUrl}/waInstance${cfg.instanceId}/${endpointName}/${cfg.token}`;
    try {
      const res = await fetch(endpoint, {
        method,
        headers: method === "POST" ? { "content-type": "application/json" } : {},
        ...(method === "POST" ? { body: JSON.stringify(payload ?? {}) } : {}),
      });
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      if (res.ok && data) {
        return { ok: true, data, baseUrl };
      }
      if (res.status === 401 || res.status === 403) {
        lastErr = "פרטי ההתחברות ל-Green-API שגויים (בדוק Instance ID ו-Token ב-Render)";
      } else if (res.status === 466) {
        lastErr = "חריגה ממכסת ההודעות בחשבון Green-API";
      } else {
        lastErr = data?.message || data?.invokeStatus?.description || `HTTP ${res.status}`;
      }
    } catch (err) {
      lastErr = err?.message || "שגיאת רשת מול Green-API";
    }
  }
  return { ok: false, error: lastErr };
}

async function sendFileViaGreenApi(cfg, { digits, fileBuffer, fileName, mime, caption, publicUrl }) {
  const chatId = `${digits}@c.us`;
  let lastErr = "שליחת הקובץ דרך Green-API נכשלה";

  if (Buffer.isBuffer(fileBuffer) && fileBuffer.length > 0 && typeof FormData !== "undefined" && typeof Blob !== "undefined") {
    for (const baseUrl of cfg.urls) {
      const mediaBase = toGreenMediaUrl(baseUrl);
      const endpoint = `${mediaBase}/waInstance${cfg.instanceId}/sendFileByUpload/${cfg.token}`;
      try {
        const form = new FormData();
        form.append("chatId", chatId);
        if (caption) form.append("caption", caption);
        form.append("fileName", fileName);
        form.append("file", new Blob([fileBuffer], { type: mime || "application/pdf" }), fileName);

        const res = await fetch(endpoint, { method: "POST", body: form });
        const text = await res.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        if (res.ok && data?.idMessage) {
          return { ok: true, idMessage: data.idMessage };
        }
        lastErr = data?.message || data?.invokeStatus?.description || `HTTP ${res.status}`;
      } catch (err) {
        lastErr = err?.message || "שגיאת רשת בהעלאת קובץ ל-Green-API";
      }
    }
  }

  if (publicUrl && /^https:\/\//i.test(publicUrl)) {
    const byUrlRes = await callGreenApi(cfg, "POST", "sendFileByUrl", {
      chatId,
      urlFile: publicUrl,
      fileName,
      caption: caption || "",
    });
    if (byUrlRes.ok && byUrlRes.data?.idMessage) {
      return { ok: true, idMessage: byUrlRes.data.idMessage };
    }
    if (!byUrlRes.ok) lastErr = byUrlRes.error;
  }

  return { ok: false, error: lastErr };
}

async function verifyWhatsappCaller(headers, env, allowedModules = ["office"]) {
  const auth = headers.authorization || headers.Authorization;
  if (!auth) {
    return { ok: false, status: 401, message: "חסר אימות משתמש — רענן את הדף והתחבר מחדש" };
  }
  const base = env.NEON_DATA_API_URL;
  if (!base) {
    return { ok: false, status: 500, message: "חסרה הגדרת NEON_DATA_API_URL בשרת" };
  }
  try {
    const rpcHeaders = { authorization: auth, "content-type": "application/json" };
    const permChecks = [];
    for (const mod of allowedModules) {
      permChecks.push(
        fetch(`${base}/rpc/has_permission`, {
          method: "POST",
          headers: rpcHeaders,
          body: JSON.stringify({ p_module: mod, p_action: "edit" }),
        }),
        fetch(`${base}/rpc/has_permission`, {
          method: "POST",
          headers: rpcHeaders,
          body: JSON.stringify({ p_module: mod, p_action: "view" }),
        }),
      );
    }

    const [superRes, adminRes, approvedRes, ...permResponses] = await Promise.all([
      fetch(`${base}/rpc/is_super_admin`, { method: "POST", headers: rpcHeaders, body: "{}" }),
      fetch(`${base}/rpc/is_admin`, { method: "POST", headers: rpcHeaders, body: "{}" }),
      fetch(`${base}/rpc/is_approved`, { method: "POST", headers: rpcHeaders, body: "{}" }),
      ...permChecks,
    ]);

    if (superRes.status === 401 || approvedRes.status === 401) {
      return { ok: false, status: 401, message: "פג תוקף החיבור — התחבר מחדש ונסה שוב" };
    }

    const isSuper = superRes.ok ? (await superRes.json()) === true : false;
    const isAdmin = adminRes.ok ? (await adminRes.json()) === true : false;
    if (isSuper || isAdmin) return { ok: true };

    const isApproved = approvedRes.ok ? (await approvedRes.json()) === true : false;
    if (!isApproved) {
      return { ok: false, status: 403, message: "החשבון ממתין לאישור מנהל" };
    }

    for (const pr of permResponses) {
      if (pr.ok && (await pr.json()) === true) {
        return { ok: true };
      }
    }
    return { ok: false, status: 403, message: "אין הרשאה לביצוע פעולה זו בוואטסאפ" };
  } catch {
    return { ok: false, status: 503, message: "שגיאה באימות המשתמש מול מסד הנתונים" };
  }
}

async function ensureSharedDocsTable(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS public.whatsapp_shared_documents (
      token text PRIMARY KEY,
      source_type text NOT NULL,
      source_id text NOT NULL,
      file_name text NOT NULL,
      mime text NOT NULL DEFAULT 'application/pdf',
      external_url text,
      expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_wa_shared_docs_source ON public.whatsapp_shared_documents(source_type, source_id);
    ALTER TABLE public.whatsapp_shared_documents ENABLE ROW LEVEL SECURITY;
  `);
}

function buildQuoteFileName(quote, linkedEvent = {}) {
  const rawClient = String(quote.client_name || "").trim();
  const rawDate = String(quote.event_date || linkedEvent.event_date || linkedEvent.start_date || "").slice(0, 10);
  const formattedDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
    ? `${rawDate.slice(8, 10)}.${rawDate.slice(5, 7)}.${rawDate.slice(0, 4)}`
    : "";
  const rawVenue = String(quote.venue || linkedEvent.venue || "").trim();
  const parts = [rawClient, formattedDate, rawVenue].map((p) => String(p || "").trim()).filter(Boolean);
  return sanitizeFileName(
    parts.length ? `הצעת מחיר ${quote.quote_number} - ${parts.join(" ")}` : `הצעת-מחיר-${quote.quote_number}`,
    `quote-${quote.quote_number || "doc"}.pdf`,
  );
}

async function resolveDocumentContent(db, { sourceType, sourceId, externalUrl }) {
  if (sourceType === "quote") {
    const quoteRows = await db.query(`SELECT * FROM public.quotes WHERE id::text = $1 LIMIT 1`, [sourceId]);
    const quote = quoteRows[0];
    if (!quote) return { ok: false, status: 404, message: "הצעת המחיר לא נמצאה" };

    const [items, imageRows, settingsRows, eventRows] = await Promise.all([
      db.query(`SELECT * FROM public.quote_items WHERE quote_id = $1 ORDER BY sort_order ASC, created_at ASC`, [quote.id]),
      db.query(`SELECT position, mime, data_url, caption FROM public.quote_images WHERE quote_id = $1 ORDER BY position ASC, id ASC`, [quote.id]),
      db.query(`SELECT company_name, tax_id, address, phone, email, logo_url FROM public.company_settings WHERE id = 1`),
      quote.event_id
        ? db.query(`SELECT address, venue, event_date, start_date FROM public.events WHERE id = $1`, [quote.event_id])
        : Promise.resolve([]),
    ]);

    const settings = settingsRows[0] || {};
    const linkedEvent = eventRows[0] || {};
    const eventAddress = (quote.event_address && String(quote.event_address).trim()) || linkedEvent.address || null;

    let customLogo;
    if (settings.logo_url) {
      try {
        const logoRes = await fetch(settings.logo_url);
        if (logoRes.ok && /jpe?g/i.test(logoRes.headers.get("content-type") || "")) {
          const buffer = Buffer.from(await logoRes.arrayBuffer());
          const dims = jpegDimensions(buffer);
          if (dims) customLogo = { buffer, width: dims.width, height: dims.height };
        }
      } catch {
        /* שימוש בלוגו ברירת המחדל המוטמע */
      }
    }

    const pdfBuffer = buildQuotePdf({
      quote,
      items,
      settings,
      eventAddress,
      ...(customLogo ? { logo: customLogo } : {}),
      images: imageRows,
    });

    return {
      ok: true,
      buffer: Buffer.isBuffer(pdfBuffer) ? pdfBuffer : Buffer.from(pdfBuffer),
      mime: "application/pdf",
      fileName: buildQuoteFileName(quote, linkedEvent),
    };
  }

  if (sourceType === "accounting_file") {
    const rows = await db.query(
      `SELECT file_name, mime, original FROM public.event_accounting_files WHERE id::text = $1 LIMIT 1`,
      [sourceId],
    );
    const file = rows[0];
    if (!file || !file.original) {
      return { ok: false, status: 404, message: "קובץ המסמך לא נמצא" };
    }
    const ext = file.mime === "image/png" ? ".png" : file.mime === "image/webp" ? ".webp" : file.mime === "image/jpeg" ? ".jpg" : ".pdf";
    return {
      ok: true,
      buffer: Buffer.isBuffer(file.original) ? file.original : Buffer.from(file.original),
      mime: file.mime || "application/pdf",
      fileName: sanitizeFileName(file.file_name, `document${ext}`),
    };
  }

  if (sourceType === "proforma") {
    return await generateProformaPdfForQuote(db, sourceId, null);
  }

  if (sourceType === "paperless" || sourceType === "document_url") {
    let targetUrl = externalUrl || "";
    let fallbackName = "מסמך.pdf";

    const directProforma = parseInternalProformaUrl(targetUrl);
    if (directProforma) {
      return await generateProformaPdfForQuote(db, directProforma.quoteId, directProforma.dueDate);
    }

    if (sourceType === "paperless") {
      const plRows = await db.query(
        `SELECT quote_id, doc_url, doc_number, doc_type FROM public.paperless_documents WHERE id::text = $1 LIMIT 1`,
        [sourceId],
      );
      const pl = plRows[0];
      if (pl) {
        if (!targetUrl && pl.doc_url) targetUrl = String(pl.doc_url);
        const plProforma = parseInternalProformaUrl(targetUrl);
        if (plProforma) {
          return await generateProformaPdfForQuote(db, plProforma.quoteId, plProforma.dueDate);
        }
        if (pl.doc_type === "payment_request" && pl.quote_id) {
          return await generateProformaPdfForQuote(db, String(pl.quote_id), null);
        }
        const plLabel = DOC_TYPE_HE[pl.doc_type] || "מסמך";
        fallbackName = sanitizeFileName(`${plLabel}-${pl.doc_number || sourceId.slice(0, 6)}.pdf`);
      }
    } else if (sourceType === "document_url" && !targetUrl) {
      const docRows = await db.query(`SELECT name, url FROM public.documents WHERE id::text = $1 LIMIT 1`, [sourceId]);
      if (docRows[0]?.url) {
        targetUrl = docRows[0].url;
        fallbackName = sanitizeFileName(docRows[0].name || "מסמך.pdf");
      } else {
        const qRows = await db.query(
          `SELECT id, paperless_url, paperless_document_type, paperless_document_number FROM public.quotes WHERE id::text = $1 LIMIT 1`,
          [sourceId],
        );
        const q = qRows[0];
        if (q) {
          const qProforma = parseInternalProformaUrl(q.paperless_url);
          if (qProforma || q.paperless_document_type === "payment_request") {
            return await generateProformaPdfForQuote(db, qProforma?.quoteId || String(q.id), qProforma?.dueDate || null);
          }
          if (q.paperless_url) {
            targetUrl = String(q.paperless_url);
            const qLabel = DOC_TYPE_HE[q.paperless_document_type] || "מסמך חשבונאי";
            fallbackName = sanitizeFileName(`${qLabel}-${q.paperless_document_number || sourceId.slice(0, 6)}.pdf`);
          }
        }
      }
    }

    const lateProforma = parseInternalProformaUrl(targetUrl);
    if (lateProforma) {
      return await generateProformaPdfForQuote(db, lateProforma.quoteId, lateProforma.dueDate);
    }

    if (!targetUrl) {
      return { ok: false, status: 404, message: "כתובת המסמך אינה זמינה" };
    }

    const dataMatch = targetUrl.match(/^data:([^;,]+);base64,(.+)$/i);
    if (dataMatch) {
      const mime = dataMatch[1].toLowerCase();
      const buffer = Buffer.from(dataMatch[2], "base64");
      return { ok: true, buffer, mime, fileName: fallbackName };
    }

    if (/^https?:\/\//i.test(targetUrl)) {
      try {
        const fetched = await fetch(targetUrl);
        if (fetched.ok) {
          const ct = (fetched.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
          if (ct === "application/pdf" || ct.startsWith("image/")) {
            const buffer = Buffer.from(await fetched.arrayBuffer());
            return { ok: true, buffer, mime: ct, fileName: fallbackName, redirectUrl: targetUrl };
          }
        }
      } catch {
        /* נשתמש בהפניה ישירה לכתובת המסמך */
      }
      return { ok: true, buffer: null, mime: "application/pdf", fileName: fallbackName, redirectUrl: targetUrl };
    }
  }

  return { ok: false, status: 400, message: "סוג המסמך אינו נתמך" };
}

async function createOrReuseShareToken(db, { sourceType, sourceId, fileName, mime, externalUrl }) {
  await ensureSharedDocsTable(db);
  const existing = await db.query(
    `SELECT token FROM public.whatsapp_shared_documents
     WHERE source_type = $1 AND source_id = $2 AND COALESCE(external_url, '') = COALESCE($3, '')
       AND expires_at > now() + interval '7 days'
     ORDER BY created_at DESC LIMIT 1`,
    [sourceType, sourceId, externalUrl || null],
  );
  if (existing[0]?.token) {
    return existing[0].token;
  }
  const token = crypto.randomBytes(24).toString("base64url");
  await db.query(
    `INSERT INTO public.whatsapp_shared_documents (token, source_type, source_id, file_name, mime, external_url)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [token, sourceType, sourceId, sanitizeFileName(fileName), mime || "application/pdf", externalUrl || null],
  );
  return token;
}

function resolvePublicOrigin(headers, url) {
  const proto = headers["x-forwarded-proto"] || (url?.protocol ? url.protocol.replace(":", "") : "https");
  const host = headers["x-forwarded-host"] || headers.host || url?.host || "www.nsmm.work";
  return `${proto}://${host}`;
}

const DOC_TYPE_HE = {
  payment_request: "חשבון עסקה / דרישת תשלום",
  transaction_account: "חשבון עסקה / דרישת תשלום",
  invoice: "חשבונית מס",
  receipt: "קבלה",
  invoice_receipt: "חשבונית מס / קבלה",
  credit_note: "חשבונית זיכוי",
  quote: "הצעת מחיר",
  other: "מסמך",
};

let queueRunning = false;
const pendingQueue = [];

async function processWhatsappQueue(activeCfg, db) {
  if (queueRunning) return;
  queueRunning = true;

  try {
    let isFirstInBatch = true;
    while (pendingQueue.length > 0) {
      const job = pendingQueue.shift();
      if (!job) continue;

      if (!isFirstInBatch) {
        await sleep(randomBetween(14_000, 28_000));
      }
      isFirstInBatch = false;

      const chatId = `${job.digits}@c.us`;

      await callGreenApi(activeCfg, "POST", "sendTyping", {
        chatId,
        typingTime: randomBetween(2000, 4000),
      }).catch(() => {});
      await sleep(randomBetween(1800, 3200));

      const stamp = new Intl.DateTimeFormat("he-IL", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Asia/Jerusalem",
      }).format(new Date());
      const humanizedMessage = `${job.message}\n\n— נס מולטימדיה (${stamp})`;

      const sendRes = await callGreenApi(activeCfg, "POST", "sendMessage", {
        chatId,
        message: humanizedMessage,
        linkPreview: false,
      });

      if (sendRes.ok && sendRes.data?.idMessage && job.memberId && job.taskIds.length > 0 && db?.query) {
        await db
          .query(
            `UPDATE public.dispatch_task_crew
             SET whatsapp_sent_at = now()
             WHERE crew_member_id::text = $1
               AND task_id::text = ANY($2::text[])`,
            [job.memberId, job.taskIds],
          )
          .catch((err) => console.error("[whatsapp] failed updating whatsapp_sent_at:", err?.message));
      } else if (!sendRes.ok) {
        console.error(`[whatsapp] send failed for ${job.memberName}:`, sendRes.error);
      }
    }
  } finally {
    queueRunning = false;
  }
}

export async function handleWhatsappApi({ method, path, url, headers, json, env, db }) {
  // 1. קישור צפייה והורדה ציבורי מאובטח למסמך שנשלח ללקוח בוואטסאפ
  const publicDocMatch = method === "GET" ? path.match(/^\/api\/whatsapp\/doc\/([A-Za-z0-9_-]{16,80})(?:\/.*)?$/) : null;
  if (publicDocMatch) {
    await ensureSharedDocsTable(db);
    const token = publicDocMatch[1];
    const rows = await db.query(
      `SELECT token, source_type, source_id, file_name, mime, external_url
       FROM public.whatsapp_shared_documents
       WHERE token = $1 AND expires_at > now()
       LIMIT 1`,
      [token],
    );
    const shared = rows[0];
    if (!shared) {
      return {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8" },
        body: "הקישור למסמך פג תוקף או אינו קיים.",
      };
    }

    const resolved = await resolveDocumentContent(db, {
      sourceType: shared.source_type,
      sourceId: shared.source_id,
      externalUrl: shared.external_url,
    });

    if (!resolved.ok) {
      return {
        status: resolved.status || 404,
        headers: { "content-type": "text/plain; charset=utf-8" },
        body: resolved.message || "המסמך לא נמצא.",
      };
    }

    if (!resolved.buffer && resolved.redirectUrl) {
      return {
        status: 302,
        headers: { location: resolved.redirectUrl, "cache-control": "no-store" },
        body: "",
      };
    }

    const finalName = sanitizeFileName(shared.file_name || resolved.fileName);
    const asciiFallback = finalName.replace(/[^\x20-\x7E]/g, "_") || "document.pdf";
    return {
      status: 200,
      headers: {
        "content-type": resolved.mime || "application/pdf",
        "content-disposition": `inline; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(finalName)}`,
        "cache-control": "no-store",
      },
      body: resolved.buffer,
    };
  }

  // 2. אימות משתמש לפי נתיב
  const isDocEndpoint =
    path === "/api/whatsapp/event-documents" ||
    path === "/api/whatsapp/prepare-document-link" ||
    path === "/api/whatsapp/send-document";
  const allowedModules =
    path === "/api/whatsapp/status" || isDocEndpoint
      ? ["office", "quotes", "finance", "clients", "events"]
      : ["office"];

  const caller = await verifyWhatsappCaller(headers, env, allowedModules);
  if (!caller.ok) {
    return { status: caller.status, body: { ok: false, message: caller.message } };
  }

  const cfg = resolveGreenApiCandidates(env);

  if (method === "GET" && path === "/api/whatsapp/status") {
    if (!cfg) {
      return {
        status: 200,
        body: {
          ok: true,
          configured: false,
          authorized: false,
          state: "missing_env",
          message: "טרם הוגדרו GREEN_API_INSTANCE_ID ו-GREEN_API_TOKEN ב-Render",
        },
      };
    }

    const stateRes = await callGreenApi(cfg, "GET", "getStateInstance");
    if (!stateRes.ok) {
      return {
        status: 200,
        body: {
          ok: true,
          configured: true,
          authorized: false,
          state: "error",
          message: stateRes.error,
        },
      };
    }

    const state = stateRes.data?.stateInstance || "unknown";
    const queueSuffix = pendingQueue.length > 0 ? ` · בתור לשליחה: ${pendingQueue.length}` : "";
    return {
      status: 200,
      body: {
        ok: true,
        configured: true,
        authorized: state === "authorized",
        state,
        message:
          state === "authorized"
            ? `מחובר ל-Green-API (מוכן לשליחה)${queueSuffix}`
            : state === "blocked"
              ? "המספר חסום כרגע בוואטסאפ — המתן לשחרור הבדיקה לפני חיבור מחדש"
              : state === "notAuthorized"
                ? "החשבון ב-Green-API ממתין לסריקת ברקוד QR"
                : `סטטוס Green-API: ${state}`,
      },
    };
  }

  // 3. שליפת רשימת כל המסמכים והטלפונים של לקוח / הצעה / אירוע עבור חלונית השליחה
  if (method === "GET" && path === "/api/whatsapp/event-documents") {
    const quoteId = String(url?.searchParams?.get("quoteId") || "").trim();
    let eventId = String(url?.searchParams?.get("eventId") || "").trim();
    let clientId = String(url?.searchParams?.get("clientId") || "").trim();

    const documents = [];
    const seenKeys = new Set();
    const seenExternalUrls = new Set();
    const contacts = [];
    const seenPhones = new Set();

    const pushContact = (name, phone, role) => {
      const rawPhone = String(phone || "").trim();
      const digits = normalizePhoneDigits(rawPhone);
      if (!digits || seenPhones.has(digits)) return;
      seenPhones.add(digits);
      contacts.push({
        name: String(name || "").trim() || "לקוח",
        phone: rawPhone,
        role: String(role || "").trim() || null,
      });
    };

    const pushDoc = (doc) => {
      const normExt = String(doc.externalUrl || "").trim();
      if (normExt && seenExternalUrls.has(normExt)) return;
      const k = `${doc.sourceType}:${doc.sourceId}:${normExt}`;
      if (seenKeys.has(k)) return;
      seenKeys.add(k);
      if (normExt) seenExternalUrls.add(normExt);
      documents.push(doc);
    };

    if (quoteId) {
      const qRows = await db.query(`SELECT * FROM public.quotes WHERE id::text = $1 LIMIT 1`, [quoteId]);
      const q = qRows[0];
      if (q) {
        if (!eventId && q.event_id) eventId = String(q.event_id);
        if (!clientId && q.client_id) clientId = String(q.client_id);
        if (q.event_contact_phone) {
          pushContact(q.event_contact_name || q.client_name, q.event_contact_phone, "איש קשר בהצעה");
        }
        pushDoc({
          key: `quote:${q.id}`,
          sourceType: "quote",
          sourceId: String(q.id),
          docKindLabel: "הצעת מחיר",
          title: `הצעת מחיר מס׳ ${q.quote_number}`,
          subtitle: [q.client_name, q.venue, q.grand_total != null ? `${Number(q.grand_total).toLocaleString("he-IL")} ₪` : null]
            .filter(Boolean)
            .join(" · "),
          fileName: buildQuoteFileName(q),
          externalUrl: null,
        });
        if (q.paperless_url) {
          const plLabel = DOC_TYPE_HE[q.paperless_document_type] || "מסמך חשבונאי";
          pushDoc({
            key: `quote-pl:${q.id}`,
            sourceType: "document_url",
            sourceId: String(q.id),
            docKindLabel: plLabel,
            title: `${plLabel}${q.paperless_document_number ? ` מס׳ ${q.paperless_document_number}` : ""}`,
            subtitle: q.paperless_document_type === "payment_request" ? "דרישת תשלום" : "הופק ב-Paperless",
            fileName: sanitizeFileName(`${plLabel}-${q.paperless_document_number || q.quote_number}.pdf`),
            externalUrl: String(q.paperless_url),
          });
        }
      }
    }

    if (eventId) {
      const evRows = await db.query(`SELECT id, title, venue, client_id, event_date FROM public.events WHERE id::text = $1 LIMIT 1`, [eventId]);
      const ev = evRows[0];
      if (ev && !clientId && ev.client_id) {
        clientId = String(ev.client_id);
      }

      const [evQuotes, plDocs, accFiles, genDocs] = await Promise.all([
        db.query(`SELECT * FROM public.quotes WHERE event_id::text = $1 ORDER BY created_at DESC`, [eventId]).catch(() => []),
        db.query(`SELECT * FROM public.paperless_documents WHERE event_id::text = $1 ORDER BY created_at DESC`, [eventId]).catch(() => []),
        db.query(
          `SELECT id, file_name, mime, doc_type, doc_number, amount, document_date
           FROM public.event_accounting_files
           WHERE event_id::text = $1
           ORDER BY uploaded_at DESC`,
          [eventId],
        ).catch(() => []),
        db.query(`SELECT id, name, url, created_at FROM public.documents WHERE event_id::text = $1 ORDER BY created_at DESC`, [eventId]).catch(() => []),
      ]);

      for (const q of evQuotes) {
        if (q.event_contact_phone) {
          pushContact(q.event_contact_name || q.client_name, q.event_contact_phone, "איש קשר בהצעה");
        }
        pushDoc({
          key: `quote:${q.id}`,
          sourceType: "quote",
          sourceId: String(q.id),
          docKindLabel: "הצעת מחיר",
          title: `הצעת מחיר מס׳ ${q.quote_number}`,
          subtitle: [q.client_name, q.grand_total != null ? `${Number(q.grand_total).toLocaleString("he-IL")} ₪` : null]
            .filter(Boolean)
            .join(" · "),
          fileName: buildQuoteFileName(q, ev || {}),
          externalUrl: null,
        });
        if (q.paperless_url) {
          const plLabel = DOC_TYPE_HE[q.paperless_document_type] || "מסמך חשבונאי";
          pushDoc({
            key: `quote-pl:${q.id}`,
            sourceType: "document_url",
            sourceId: String(q.id),
            docKindLabel: plLabel,
            title: `${plLabel}${q.paperless_document_number ? ` מס׳ ${q.paperless_document_number}` : ""}`,
            subtitle: q.paperless_document_type === "payment_request" ? "דרישת תשלום" : "הופק ב-Paperless",
            fileName: sanitizeFileName(`${plLabel}-${q.paperless_document_number || q.quote_number}.pdf`),
            externalUrl: String(q.paperless_url),
          });
        }
      }

      for (const pl of plDocs) {
        if (!pl.doc_url) continue;
        const plLabel = DOC_TYPE_HE[pl.doc_type] || "מסמך Paperless";
        pushDoc({
          key: `pl:${pl.id}`,
          sourceType: "paperless",
          sourceId: String(pl.id),
          docKindLabel: plLabel,
          title: `${plLabel}${pl.doc_number ? ` מס׳ ${pl.doc_number}` : ""}`,
          subtitle: pl.amount != null ? `${Number(pl.amount).toLocaleString("he-IL")} ₪` : pl.doc_type === "payment_request" ? "דרישת תשלום" : "Paperless",
          fileName: sanitizeFileName(`${plLabel}-${pl.doc_number || String(pl.id).slice(0, 6)}.pdf`),
          externalUrl: String(pl.doc_url),
        });
      }

      for (const af of accFiles) {
        const afLabel = DOC_TYPE_HE[af.doc_type] || "מסמך הנה״ח";
        pushDoc({
          key: `acc:${af.id}`,
          sourceType: "accounting_file",
          sourceId: String(af.id),
          docKindLabel: afLabel,
          title: af.doc_number ? `${afLabel} מס׳ ${af.doc_number}` : `${afLabel} — ${af.file_name}`,
          subtitle: [af.file_name, af.amount != null ? `${Number(af.amount).toLocaleString("he-IL")} ₪` : null]
            .filter(Boolean)
            .join(" · "),
          fileName: sanitizeFileName(af.file_name),
          externalUrl: null,
        });
      }

      for (const gd of genDocs) {
        if (!gd.url) continue;
        pushDoc({
          key: `doc:${gd.id}`,
          sourceType: "document_url",
          sourceId: String(gd.id),
          docKindLabel: "מסמך אירוע",
          title: gd.name || "מסמך מצורף",
          subtitle: "קובץ מצורף לאירוע",
          fileName: sanitizeFileName(gd.name || "document.pdf"),
          externalUrl: String(gd.url),
        });
      }
    }

    if (clientId) {
      const [clRows, ccRows] = await Promise.all([
        db.query(`SELECT id, name, contact_name, phone FROM public.clients WHERE id::text = $1 LIMIT 1`, [clientId]).catch(() => []),
        db.query(`SELECT full_name, phone, role FROM public.client_contacts WHERE client_id::text = $1 ORDER BY sort_order ASC`, [clientId]).catch(() => []),
      ]);
      const cl = clRows[0];
      if (cl?.phone) {
        pushContact(cl.contact_name || cl.name, cl.phone, "טלפון לקוח ראשי");
      }
      for (const cc of ccRows) {
        if (cc.phone) pushContact(cc.full_name, cc.phone, cc.role || "איש קשר");
      }
    }

    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: { ok: true, documents, contacts },
    };
  }

  // 4. יצירת קישור צפייה והורדה ישיר למסמך (עבור שליחה ב-WhatsApp Web / נייד)
  if (method === "POST" && path === "/api/whatsapp/prepare-document-link") {
    let body = {};
    try { body = json() || {}; } catch { body = {}; }
    const sourceType = String(body.sourceType || "").trim();
    const sourceId = String(body.sourceId || "").trim();
    const externalUrl = body.externalUrl ? String(body.externalUrl).trim() : null;

    if (!sourceType || !sourceId) {
      return { status: 400, body: { ok: false, message: "חסרים פרטי מסמך ליצירת קישור" } };
    }

    const resolved = await resolveDocumentContent(db, { sourceType, sourceId, externalUrl });
    if (!resolved.ok) {
      return { status: resolved.status || 404, body: { ok: false, message: resolved.message } };
    }

    const token = await createOrReuseShareToken(db, {
      sourceType,
      sourceId,
      fileName: body.fileName || resolved.fileName,
      mime: resolved.mime,
      externalUrl: externalUrl || resolved.redirectUrl || null,
    });

    const origin = resolvePublicOrigin(headers, url);
    const shareUrl = `${origin}/api/whatsapp/doc/${token}`;

    return {
      status: 200,
      body: {
        ok: true,
        shareUrl,
        fileName: sanitizeFileName(body.fileName || resolved.fileName),
        mime: resolved.mime,
      },
    };
  }

  // 5. שליחת קובץ המסמך עצמו כצרופה ישירה בוואטסאפ דרך Green-API
  if (method === "POST" && path === "/api/whatsapp/send-document") {
    if (!cfg) {
      return {
        status: 400,
        body: {
          ok: false,
          message: "טרם הוגדרו GREEN_API_INSTANCE_ID ו-GREEN_API_TOKEN ב-Render — ניתן לשלוח בלחיצה דרך WhatsApp המקומי",
        },
      };
    }

    let body = {};
    try { body = json() || {}; } catch { body = {}; }

    const digits = normalizePhoneDigits(body.phone);
    if (!digits) {
      return { status: 400, body: { ok: false, message: "נא להזין מספר טלפון תקין של הלקוח" } };
    }

    const sourceType = String(body.sourceType || "").trim();
    const sourceId = String(body.sourceId || "").trim();
    const externalUrl = body.externalUrl ? String(body.externalUrl).trim() : null;
    const caption = ensureClientOfficeFooter(body.message);

    if (!sourceType || !sourceId) {
      return { status: 400, body: { ok: false, message: "נא לבחור מסמך לשליחה" } };
    }

    const stateCheck = await callGreenApi(cfg, "GET", "getStateInstance");
    if (stateCheck.ok && stateCheck.data?.stateInstance && stateCheck.data.stateInstance !== "authorized") {
      return {
        status: 400,
        body: {
          ok: false,
          message:
            stateCheck.data.stateInstance === "blocked"
              ? "קו ה-Green-API חסום כרגע — השתמש בכפתור 'פתח ב-WhatsApp שלי'"
              : "קו ה-Green-API אינו מחובר (ממתין לסריקת QR) — השתמש בכפתור 'פתח ב-WhatsApp שלי'",
        },
      };
    }

    const resolved = await resolveDocumentContent(db, { sourceType, sourceId, externalUrl });
    if (!resolved.ok) {
      return { status: resolved.status || 404, body: { ok: false, message: resolved.message } };
    }

    const finalFileName = sanitizeFileName(body.fileName || resolved.fileName);
    const token = await createOrReuseShareToken(db, {
      sourceType,
      sourceId,
      fileName: finalFileName,
      mime: resolved.mime,
      externalUrl: externalUrl || resolved.redirectUrl || null,
    });
    const origin = resolvePublicOrigin(headers, url);
    const publicUrl = `${origin}/api/whatsapp/doc/${token}`;

    const activeCfg = stateCheck.ok && stateCheck.baseUrl ? { ...cfg, urls: [stateCheck.baseUrl] } : cfg;
    const sendRes = await sendFileViaGreenApi(activeCfg, {
      digits,
      fileBuffer: resolved.buffer,
      fileName: finalFileName,
      mime: resolved.mime,
      caption,
      publicUrl: resolved.redirectUrl || publicUrl,
    });

    if (!sendRes.ok) {
      return { status: 502, body: { ok: false, message: sendRes.error || "שליחת המסמך נכשלה" } };
    }

    if (sourceType === "quote" && db?.query) {
      await db
        .query(
          `UPDATE public.quotes
           SET last_sent_at = now(),
               last_sent_to = $2,
               status = CASE WHEN status = 'draft' THEN 'sent' ELSE status END
           WHERE id::text = $1`,
          [sourceId, String(body.phone || digits).trim()],
        )
        .catch(() => {});
    }

    return {
      status: 200,
      body: { ok: true, idMessage: sendRes.idMessage, shareUrl: publicUrl },
    };
  }

  // 6. שליחת סידור עבודה לצוות
  if (method === "POST" && path === "/api/whatsapp/send-bulk") {
    if (!cfg) {
      return {
        status: 400,
        body: {
          ok: false,
          message: "טרם הוגדרו GREEN_API_INSTANCE_ID ו-GREEN_API_TOKEN בלשונית Environment ב-Render",
        },
      };
    }

    let payload = {};
    try {
      payload = json() || {};
    } catch {
      return { status: 400, body: { ok: false, message: "מבנה הבקשה אינו תקין" } };
    }

    const recipients = Array.isArray(payload.recipients) ? payload.recipients : [];
    if (!recipients.length) {
      return { status: 400, body: { ok: false, message: "לא נבחרו עובדים לשליחה" } };
    }
    if (recipients.length > 60) {
      return { status: 400, body: { ok: false, message: "ניתן לשלוח עד 60 הודעות בפעולה אחת" } };
    }

    const stateCheck = await callGreenApi(cfg, "GET", "getStateInstance");
    if (stateCheck.ok && stateCheck.data?.stateInstance && stateCheck.data.stateInstance !== "authorized") {
      return {
        status: 400,
        body: {
          ok: false,
          message:
            stateCheck.data.stateInstance === "blocked"
              ? "המספר חסום כרגע בוואטסאפ — המתן לשחרור הבדיקה"
              : "מכשיר הוואטסאפ אינו מחובר ב-Green-API — היכנס ל-Green-API וסרוק QR",
        },
      };
    }

    const activeCfg = stateCheck.ok && stateCheck.baseUrl ? { ...cfg, urls: [stateCheck.baseUrl] } : cfg;

    if (recipients.length === 1) {
      const r = recipients[0] || {};
      const digits = normalizePhoneDigits(r.phone);
      const message = ensureWorkerOfficeFooter(r.message);
      const memberId = String(r.member_id || "").trim();
      const memberName = String(r.member_name || "").trim();
      const taskIds = Array.isArray(r.task_ids) ? r.task_ids.map((x) => String(x || "").trim()).filter(Boolean) : [];

      if (!digits || !message) {
        return {
          status: 200,
          body: {
            ok: true,
            sentCount: 0,
            failedCount: 1,
            results: [{ member_id: memberId, member_name: memberName, ok: false, error: "חסר טלפון תקין" }],
          },
        };
      }

      const sendRes = await callGreenApi(activeCfg, "POST", "sendMessage", {
        chatId: `${digits}@c.us`,
        message,
        linkPreview: false,
      });

      if (sendRes.ok && sendRes.data?.idMessage) {
        if (memberId && taskIds.length > 0 && db?.query) {
          await db
            .query(
              `UPDATE public.dispatch_task_crew
               SET whatsapp_sent_at = now()
               WHERE crew_member_id::text = $1
                 AND task_id::text = ANY($2::text[])`,
              [memberId, taskIds],
            )
            .catch(() => {});
        }
        return {
          status: 200,
          body: {
            ok: true,
            sentCount: 1,
            failedCount: 0,
            results: [{ member_id: memberId, member_name: memberName, ok: true }],
          },
        };
      }

      return {
        status: 200,
        body: {
          ok: true,
          sentCount: 0,
          failedCount: 1,
          results: [{ member_id: memberId, member_name: memberName, ok: false, error: sendRes.error || "שליחה נכשלה" }],
        },
      };
    }

    const results = [];
    let queuedCount = 0;
    let failedCount = 0;

    for (const r of recipients) {
      const memberId = String(r?.member_id || "").trim();
      const memberName = String(r?.member_name || "").trim();
      const message = ensureWorkerOfficeFooter(r?.message);
      const digits = normalizePhoneDigits(r?.phone);
      const taskIds = Array.isArray(r?.task_ids) ? r.task_ids.map((x) => String(x || "").trim()).filter(Boolean) : [];

      if (!digits || !message) {
        failedCount++;
        results.push({
          member_id: memberId,
          member_name: memberName,
          ok: false,
          error: !digits ? "חסר מספר טלפון תקין" : "תוכן ההודעה ריק",
        });
        continue;
      }

      pendingQueue.push({ memberId, memberName, digits, message, taskIds });
      queuedCount++;
      results.push({ member_id: memberId, member_name: memberName, ok: true });
    }

    if (queuedCount > 0) {
      void processWhatsappQueue(activeCfg, db);
    }

    return {
      status: 200,
      body: {
        ok: true,
        queued: true,
        sentCount: queuedCount,
        failedCount,
        results,
      },
    };
  }

  return { status: 404, body: { ok: false, message: "נתיב WhatsApp API לא נמצא" } };
}
// END OF FILE - server/whatsapp.mjs
