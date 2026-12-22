import { OFFICIAL_OFFICE_EMAIL } from "./office-mail.mjs";
import { handleExpensesHubApi } from "./expenses-hub.mjs";
import { handleVendorReconciliationApi } from "./vendor-reconciliation.mjs";

const OWNER_EMAIL = "a0525092333@gmail.com";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

let neonSessionMeta = null;
let accountingPermsSyncedAt = 0;

function userIdFromBearer(headers) {
  const auth = headers.authorization || headers.Authorization || "";
  const parts = String(auth).replace(/^Bearer\s+/i, "").trim().split(".");
  if (parts.length < 2) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (typeof payload.exp === "number" && payload.exp * 1000 <= Date.now()) return null;
    return payload.sub || payload.user_id || payload.id || null;
  } catch {
    return null;
  }
}

function parseSessionCookies(cookieHeader) {
  if (!cookieHeader || typeof cookieHeader !== "string") return [];
  const out = [];
  const seen = new Set();
  const push = (v) => {
    const clean = String(v || "").trim();
    if (clean.length >= 12 && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  };
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    const rawVal = part.slice(eq + 1).trim();
    if (!rawVal || !/session/i.test(name)) continue;
    let decoded = rawVal;
    try {
      decoded = decodeURIComponent(rawVal);
    } catch {
      decoded = rawVal;
    }
    decoded = decoded.replace(/^"|"$/g, "");
    push(decoded);
    const dot = decoded.indexOf(".");
    if (dot > 0) push(decoded.slice(0, dot));
  }
  return out;
}

async function userIdFromSessionCookie(headers, db) {
  const tokens = parseSessionCookies(headers.cookie || headers.Cookie || "");
  if (!tokens.length || !db?.query) return null;
  try {
    if (!neonSessionMeta) {
      const cols = await db.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'neon_auth' AND table_name = 'session'`,
      );
      const set = new Set(cols.map((r) => String(r.column_name)));
      const userIdCol = set.has("userId") ? '"userId"' : set.has("user_id") ? '"user_id"' : null;
      const expCol = set.has("expiresAt") ? '"expiresAt"' : set.has("expires_at") ? '"expires_at"' : null;
      if (!userIdCol || !expCol || !set.has("token")) return null;
      neonSessionMeta = { userIdCol, expCol };
    }
    const rows = await db.query(
      `SELECT ${neonSessionMeta.userIdCol}::text AS uid
       FROM neon_auth.session
       WHERE "token"::text = ANY($1::text[])
         AND ${neonSessionMeta.expCol} > now()
       LIMIT 1`,
      [tokens],
    );
    return rows[0]?.uid ? String(rows[0].uid) : null;
  } catch {
    return null;
  }
}

export async function syncAccountingRolePermissions(db) {
  if (!db?.query) return;
  const now = Date.now();
  if (now - accountingPermsSyncedAt < 60_000) return;
  accountingPermsSyncedAt = now;
  try {
    await db.query(`
      INSERT INTO public.user_permissions (user_id, module, can_view, can_edit)
      SELECT p.id, mods.m, true, true
      FROM public.profiles p
      CROSS JOIN (VALUES ('finance'), ('quotes'), ('clients')) AS mods(m)
      WHERE p.role = 'accounting'
        AND p.is_active IS DISTINCT FROM false
        AND p.approval_status = 'approved'
      ON CONFLICT (user_id, module) DO UPDATE
        SET can_view = true,
            can_edit = true
        WHERE public.user_permissions.can_view IS DISTINCT FROM true
           OR public.user_permissions.can_edit IS DISTINCT FROM true
    `);
  } catch (err) {
    console.error("[accounting-hub] permission sync warning:", err?.message || err);
  }
}

async function resolveAccountingCaller(headers, db) {
  const userId = userIdFromBearer(headers) || (await userIdFromSessionCookie(headers, db));
  if (!userId) return null;

  const rows = await db.query(
    `SELECT id::text AS id, email, full_name, role, is_active, approval_status
     FROM public.profiles WHERE id::text = $1 LIMIT 1`,
    [String(userId)],
  );
  const prof = rows[0];
  if (!prof) return null;

  const email = String(prof.email || "").trim().toLowerCase();
  const isOwner = email === OWNER_EMAIL;
  const isAdmin = isOwner || (prof.role === "admin" && prof.is_active !== false);
  const isApproved = isAdmin || (prof.is_active !== false && prof.approval_status === "approved");
  if (!isApproved) {
    return { denied: true, status: 403, message: "החשבון אינו פעיל או ממתין לאישור" };
  }

  const role = isAdmin ? "admin" : String(prof.role || "");
  if (!isAdmin && role !== "accounting") {
    return {
      denied: true,
      status: 403,
      message: "הגישה ללשונית הנהלת חשבונות מותרת למנהל ולהנהלת חשבונות בלבד",
    };
  }

  return {
    denied: false,
    userId: prof.id,
    email,
    fullName: String(prof.full_name || "").trim() || email,
    role,
    isAdmin,
  };
}

function hasValidTaxId(taxId) {
  const digits = String(taxId ?? "").replace(/\D/g, "");
  return digits.length >= 5;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(">", "&gt;")
    .replace(/"/g, "&quot;");
}

function sanitizeEmailList(list, excludeEmail = "") {
  const excluded = String(excludeEmail || "").trim().toLowerCase();
  const seen = new Set();
  const out = [];
  if (!Array.isArray(list)) return out;
  for (const raw of list) {
    const clean = String(raw ?? "").trim().toLowerCase();
    if (!clean || !EMAIL_RE.test(clean) || clean.length > 254) continue;
    if ((excluded && clean === excluded) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 25) break;
  }
  return out;
}

function buildOfficeEmailHtml({ heading, clientName, docTitle, message, fileName, externalLink }) {
  return `<!doctype html>
<html dir="rtl" lang="he">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f7;font-family:Arial,'Segoe UI',sans-serif;color:#1f2937">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:24px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" style="max-width:560px;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e5e7eb">
        <tr><td style="background:#312e81;padding:20px 24px">
          <p style="margin:0;color:#ffffff;font-size:18px;font-weight:bold">נס מולטימדיה</p>
          <p style="margin:4px 0 0;color:#c7d2fe;font-size:12px">הנהלת חשבונות ומסמכי לקוחות</p>
        </td></tr>
        <tr><td style="padding:24px">
          <h1 style="margin:0 0 12px;font-size:18px;color:#111827">${escapeHtml(heading)}</h1>
          <p style="margin:0 0 12px;font-size:14px;line-height:1.7">שלום${clientName ? ` ${escapeHtml(clientName)}` : " רב"},</p>
          <p style="margin:0 0 12px;font-size:14px;line-height:1.7">מצורף מסמך <strong>${escapeHtml(docTitle)}</strong> מטעם נס מולטימדיה.</p>
          ${message ? `<p style="margin:0 0 14px;font-size:14px;line-height:1.7;white-space:pre-wrap">${escapeHtml(message)}</p>` : ""}
          ${
            externalLink
              ? `<p style="margin:16px 0"><a href="${escapeHtml(externalLink)}" style="display:inline-block;background:#312e81;color:#ffffff;padding:11px 20px;border-radius:10px;text-decoration:none;font-size:14px;font-weight:bold">לצפייה והורדת המסמך (PDF)</a></p>`
              : ""
          }
          ${fileName ? `<p style="margin:12px 0 0;font-size:12px;color:#6b7280">שם הקובץ: ${escapeHtml(fileName)}</p>` : ""}
        </td></tr>
        <tr><td style="padding:14px 24px;background:#f9fafb;border-top:1px solid #e5e7eb">
          <p style="margin:0;color:#6b7280;font-size:11px">נס מולטימדיה · ${escapeHtml(OFFICIAL_OFFICE_EMAIL)}</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

export async function guardPaperlessTaxInvoice({ json, db }) {
  let body = {};
  try {
    body = json() || {};
  } catch {
    return null;
  }
  const docType = String(body?.docType || "");
  if (docType !== "invoice" && docType !== "invoice_receipt") return null;

  const quoteId = String(body?.quoteId || "").trim();
  if (!UUID_RE.test(quoteId)) return null;

  const qRows = await db.query(
    `SELECT q.id, q.client_id, q.client_name, e.client_id AS event_client_id
     FROM public.quotes q
     LEFT JOIN public.events e ON e.id = q.event_id
     WHERE q.id = $1::uuid LIMIT 1`,
    [quoteId],
  );
  const q = qRows[0];
  if (!q) return null;

  const clientId = q.client_id || q.event_client_id || null;
  if (!clientId) {
    return {
      status: 422,
      body: {
        ok: false,
        error: "missing_client_tax_id",
        message: "חסימת הפקה: ההצעה אינה משויכת לכרטיס לקוח עם ח.פ. / ע.מ. — יש להשלים פרטי לקוח וח.פ. לפני הפקת חשבונית מס.",
      },
    };
  }

  const clRows = await db.query(
    `SELECT id, name, tax_id FROM public.clients WHERE id = $1::uuid LIMIT 1`,
    [clientId],
  );
  const client = clRows[0];
  if (!client || !hasValidTaxId(client.tax_id)) {
    return {
      status: 422,
      body: {
        ok: false,
        error: "missing_client_tax_id",
        message: `חסימת הפקה: ללקוח "${client?.name || q.client_name || ""}" חסר מספר ח.פ. / ע.מ. תקין בכרטיס הלקוח.`,
      },
    };
  }

  if (!q.client_id && clientId) {
    await db.query(`UPDATE public.quotes SET client_id = $1::uuid WHERE id = $2::uuid`, [clientId, quoteId]);
  }
  return null;
}

export async function handleAccountingHubApi({ method, path, url, headers, json, env, db }) {
  if (!path.startsWith("/api/accounting/")) return null;

  await syncAccountingRolePermissions(db);

  const caller = await resolveAccountingCaller(headers, db);
  if (!caller) {
    return { status: 401, body: { ok: false, message: "פג תוקף החיבור — התחבר מחדש" } };
  }
  if (caller.denied) {
    return { status: caller.status || 403, body: { ok: false, message: caller.message } };
  }

  const parsedUrl = url instanceof URL ? url : new URL(String(url || path), "http://localhost");

  // ניתוב כל בקשות מרכז ההוצאות, שכר והחזרי עובדים וייבוא תדפיסי בנק/אשראי
  if (path.startsWith("/api/accounting/expenses")) {
    const expRes = await handleExpensesHubApi({
      method,
      path,
      url: parsedUrl,
      json,
      db,
      caller,
    });
    if (expRes) return expRes;
  }

  // ניתוב כרטסות התחשבנות ספקים / זכיינים (בארטר וקיזוזים)
  if (path.startsWith("/api/accounting/reconciliations")) {
    const recRes = await handleVendorReconciliationApi({
      method,
      path,
      url: parsedUrl,
      json,
      db,
      caller,
    });
    if (recRes) return recRes;
  }

  // צפייה מאובטחת בתמונת קבלה משעון הנוכחות עבור הנהלת חשבונות ומנהל
  const receiptMatch = method === "GET" ? path.match(/^\/api\/accounting\/attendance-receipt\/([^/]+)$/) : null;
  if (receiptMatch) {
    const receiptId = decodeURIComponent(receiptMatch[1]).trim();
    const tblRows = await db
      .query(`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name IN ('time_entry_receipts', 'attendance_receipts')
        LIMIT 1
      `)
      .catch(() => []);
    const tbl = tblRows[0]?.table_name;
    if (!tbl) {
      return { status: 404, body: { ok: false, message: "טבלת קבלות משמרת לא נמצאה" } };
    }
    const rows = await db
      .query(`SELECT * FROM public.${tbl} WHERE id::text = $1 LIMIT 1`, [receiptId])
      .catch(() => []);
    if (!rows[0]) {
      return { status: 404, body: { ok: false, message: "הקבלה לא נמצאה" } };
    }
    const r = rows[0];
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        ok: true,
        receipt: {
          id: String(r.id),
          entry_id: r.entry_id ? String(r.entry_id) : null,
          amount: Number(r.amount || 0),
          description: r.description || "",
          image_data_url: r.image_data_url || r.data_url || r.file_url || null,
        },
      },
    };
  }

  if (method === "GET" && path === "/api/accounting/hub-meta") {
    const [paperlessRows, fileCounts, docCounts] = await Promise.all([
      db
        .query(
          `SELECT pd.id::text AS id,
                  pd.quote_id::text AS quote_id,
                  COALESCE(pd.event_id, q.event_id)::text AS event_id,
                  COALESCE(pd.client_id, q.client_id)::text AS client_id,
                  pd.doc_type,
                  pd.doc_number,
                  pd.doc_url,
                  pd.amount,
                  pd.status,
                  pd.created_at
           FROM public.paperless_documents pd
           LEFT JOIN public.quotes q ON q.id = pd.quote_id
           WHERE pd.status = 'issued'
             AND (pd.doc_number IS NOT NULL OR pd.doc_url IS NOT NULL OR pd.external_id IS NOT NULL)
           ORDER BY pd.created_at DESC`,
        )
        .catch(() => []),
      db
        .query(
          `SELECT event_id::text AS event_id, count(*)::int AS cnt
           FROM public.event_accounting_files
           GROUP BY event_id`,
        )
        .catch(() => []),
      db
        .query(
          `SELECT event_id::text AS event_id, count(*)::int AS cnt
           FROM public.documents
           WHERE event_id IS NOT NULL
           GROUP BY event_id`,
        )
        .catch(() => []),
    ]);

    const extraFilesByEvent = {};
    for (const r of fileCounts) {
      if (r.event_id) extraFilesByEvent[r.event_id] = (extraFilesByEvent[r.event_id] || 0) + Number(r.cnt || 0);
    }
    for (const r of docCounts) {
      if (r.event_id) extraFilesByEvent[r.event_id] = (extraFilesByEvent[r.event_id] || 0) + Number(r.cnt || 0);
    }

    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        ok: true,
        paperlessDocuments: paperlessRows,
        extraFilesByEvent,
      },
    };
  }

  const previewMatch = method === "GET" ? path.match(/^\/api\/accounting\/quote-preview\/([^/]+)$/) : null;
  if (previewMatch) {
    const quoteId = previewMatch[1];
    if (!UUID_RE.test(quoteId)) {
      return { status: 400, body: { ok: false, message: "מזהה הצעת מחיר לא תקין" } };
    }

    const qRows = await db.query(`SELECT * FROM public.quotes WHERE id = $1::uuid LIMIT 1`, [quoteId]);
    const quote = qRows[0];
    if (!quote) {
      return { status: 404, body: { ok: false, message: "הצעת המחיר לא נמצאה" } };
    }

    const [items, evRows] = await Promise.all([
      db.query(
        `SELECT id, section_id, sort_order, name, description, qty, quantity, unit, unit_price, line_total, is_optional
         FROM public.quote_items
         WHERE quote_id = $1::uuid
         ORDER BY sort_order ASC, created_at ASC`,
        [quoteId],
      ),
      quote.event_id
        ? db.query(`SELECT * FROM public.events WHERE id = $1::uuid LIMIT 1`, [quote.event_id])
        : Promise.resolve([]),
    ]);

    const event = evRows[0] || null;
    const effClientId = quote.client_id || event?.client_id || null;
    const clRows = effClientId
      ? await db.query(`SELECT * FROM public.clients WHERE id = $1::uuid LIMIT 1`, [effClientId])
      : [];

    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        ok: true,
        quote,
        items,
        event,
        client: clRows[0] || null,
      },
    };
  }

  if (method === "POST" && path === "/api/accounting/prepare-issue") {
    let body = {};
    try {
      body = json() || {};
    } catch {
      body = {};
    }

    const quoteId = String(body.quoteId || "").trim();
    const docType = String(body.docType || "").trim();
    const verified = body.verified === true;

    if (!UUID_RE.test(quoteId)) {
      return { status: 400, body: { ok: false, message: "מזהה הצעה לא תקין" } };
    }
    if (!verified) {
      return { status: 400, body: { ok: false, message: "חובה לבדוק ולאשר את המסמך לפני ביצוע ההפקה" } };
    }

    const qRows = await db.query(
      `SELECT q.id, q.status, q.client_id, q.client_name, e.client_id AS event_client_id
       FROM public.quotes q
       LEFT JOIN public.events e ON e.id = q.event_id
       WHERE q.id = $1::uuid LIMIT 1`,
      [quoteId],
    );
    const q = qRows[0];
    if (!q) {
      return { status: 404, body: { ok: false, message: "הצעת המחיר לא נמצאה" } };
    }

    const clientId = q.client_id || q.event_client_id || null;

    if (docType === "invoice" || docType === "invoice_receipt") {
      if (!clientId) {
        return {
          status: 422,
          body: {
            ok: false,
            error: "missing_client_tax_id",
            message: "חסימת הפקה: חסר כרטיס לקוח וח.פ. / ע.מ. — יש להשלים את פרטי הלקוח לפני הפקת חשבונית מס.",
          },
        };
      }
      const clRows = await db.query(`SELECT id, name, tax_id FROM public.clients WHERE id = $1::uuid LIMIT 1`, [clientId]);
      const cl = clRows[0];
      if (!cl || !hasValidTaxId(cl.tax_id)) {
        return {
          status: 422,
          body: {
            ok: false,
            error: "missing_client_tax_id",
            message: `חסימת הפקה: ללקוח "${cl?.name || q.client_name || ""}" חסר ח.פ. / ע.מ. תקין בכרטיס הלקוח.`,
          },
        };
      }
    }

    if (q.status !== "approved" || (!q.client_id && clientId)) {
      await db.query(
        `UPDATE public.quotes
         SET status = 'approved',
             client_id = COALESCE(client_id, $1::uuid),
             updated_at = now()
         WHERE id = $2::uuid`,
        [clientId, quoteId],
      );
    }

    return { status: 200, body: { ok: true } };
  }

  if (method === "POST" && path === "/api/accounting/send-document-email") {
    const resendKey = env.RESEND_API_KEY;
    if (!resendKey) {
      return {
        status: 503,
        body: { ok: false, message: "שליחת דוא״ל אינה מוגדרת בשרת (חסר RESEND_API_KEY)" },
      };
    }

    let body = {};
    try {
      body = json() || {};
    } catch {
      body = {};
    }

    const to = String(body.to || "").trim().toLowerCase();
    if (!EMAIL_RE.test(to)) {
      return { status: 400, body: { ok: false, message: "נא להזין כתובת אימייל תקינה ללקוח" } };
    }
    if (body.verified !== true) {
      return { status: 400, body: { ok: false, message: "חובה לבדוק ולאשר את המסמך בתצוגה המקדימה לפני השליחה" } };
    }

    const sourceType = String(body.sourceType || "");
    const sourceId = String(body.sourceId || "");
    const docTitle = String(body.docTitle || "מסמך").trim();
    const clientName = String(body.clientName || "").trim();
    const message = String(body.message || "").trim();
    const rawFileName = String(body.fileName || "document.pdf").trim();
    const shareUrl = String(body.shareUrl || "").trim();
    const externalUrl = String(body.externalUrl || "").trim();

    const replyAgentEmail =
      body.replyAgent?.email && EMAIL_RE.test(String(body.replyAgent.email).trim().toLowerCase())
        ? String(body.replyAgent.email).trim().toLowerCase()
        : null;

    const replyTo = Array.from(new Set([OFFICIAL_OFFICE_EMAIL, ...(replyAgentEmail ? [replyAgentEmail] : [])]));
    const ccEmails = sanitizeEmailList(
      [OFFICIAL_OFFICE_EMAIL, ...(replyAgentEmail ? [replyAgentEmail] : []), ...(Array.isArray(body.cc) ? body.cc : [])],
      to,
    );

    const attachments = [];
    let fallbackLink = null;

    try {
      if (sourceType === "accounting_file" && UUID_RE.test(sourceId)) {
        const rows = await db.query(
          `SELECT file_name, mime, encode(original, 'base64') AS b64
           FROM public.event_accounting_files WHERE id = $1::uuid LIMIT 1`,
          [sourceId],
        );
        if (rows[0]?.b64) {
          attachments.push({
            filename: rows[0].file_name || rawFileName,
            content: String(rows[0].b64).replace(/\s/g, ""),
          });
        }
      } else {
        let candidateUrl = "";
        if (sourceType === "paperless") {
          if (UUID_RE.test(sourceId)) {
            const pdRows = await db.query(
              `SELECT doc_url FROM public.paperless_documents WHERE id = $1::uuid LIMIT 1`,
              [sourceId],
            );
            candidateUrl = pdRows[0]?.doc_url || "";
            if (!candidateUrl) {
              const qRows = await db.query(`SELECT paperless_url FROM public.quotes WHERE id = $1::uuid LIMIT 1`, [sourceId]);
              candidateUrl = qRows[0]?.paperless_url || "";
            }
          }
          if (!candidateUrl) candidateUrl = shareUrl || externalUrl;
        } else if (sourceType === "document_url") {
          if (UUID_RE.test(sourceId)) {
            const dRows = await db.query(`SELECT url, name FROM public.documents WHERE id = $1::uuid LIMIT 1`, [sourceId]);
            candidateUrl = dRows[0]?.url || "";
          }
          if (!candidateUrl) candidateUrl = shareUrl || externalUrl;
        } else {
          candidateUrl = shareUrl || externalUrl;
        }

        if (candidateUrl.startsWith("data:")) {
          const m = /^data:([^;]+);base64,(.+)$/i.exec(candidateUrl);
          if (m) {
            attachments.push({
              filename: rawFileName,
              content: m[2].replace(/\s/g, ""),
            });
          }
        } else if (candidateUrl) {
          const fullFetchUrl = candidateUrl.startsWith("/") ? `${parsedUrl.origin}${candidateUrl}` : candidateUrl;
          const tryUrls = Array.from(
            new Set(
              [
                shareUrl ? (shareUrl.startsWith("/") ? `${parsedUrl.origin}${shareUrl}` : shareUrl) : "",
                fullFetchUrl,
              ].filter(Boolean),
            ),
          );

          for (const targetU of tryUrls) {
            try {
              const fRes = await fetch(targetU, { signal: AbortSignal.timeout(15_000) });
              if (!fRes.ok) continue;
              const ct = (fRes.headers.get("content-type") || "").toLowerCase();
              const buf = Buffer.from(await fRes.arrayBuffer());
              const isPdfMagic = buf.length > 5 && buf.subarray(0, 5).toString("ascii") === "%PDF-";
              const isBinaryDoc = isPdfMagic || ct.includes("application/pdf") || ct.startsWith("image/");
              if (isBinaryDoc && buf.length > 0 && buf.length <= 15 * 1024 * 1024) {
                const safeName = isPdfMagic && !/\.pdf$/i.test(rawFileName) ? `${rawFileName}.pdf` : rawFileName;
                attachments.push({
                  filename: safeName,
                  content: buf.toString("base64"),
                });
                break;
              }
            } catch {
              /* fallback to link */
            }
          }

          if (!attachments.length) {
            fallbackLink = shareUrl
              ? shareUrl.startsWith("/")
                ? `${parsedUrl.origin}${shareUrl}`
                : shareUrl
              : fullFetchUrl;
          }
        }
      }
    } catch (err) {
      console.error("[accounting-hub] attachment prepare warning:", err?.message || err);
    }

    if (!attachments.length && !fallbackLink) {
      return {
        status: 422,
        body: { ok: false, message: "לא הצלחנו לטעון את קובץ המסמך לשליחה — בדוק שהמסמך תקין ונסה שוב" },
      };
    }

    const subject = String(body.subject || "").trim() || `${docTitle} — נס מולטימדיה`;
    const html = buildOfficeEmailHtml({
      heading: docTitle,
      clientName,
      docTitle,
      message,
      fileName: attachments[0]?.filename || null,
      externalLink: fallbackLink,
    });

    try {
      const sendRes = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          authorization: `Bearer ${resendKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          from: "נס מולטימדיה <no-reply@nsmm.work>",
          to: [to],
          ...(ccEmails.length > 0 ? { cc: ccEmails } : {}),
          reply_to: replyTo,
          subject,
          html,
          ...(attachments.length > 0 ? { attachments } : {}),
        }),
      });
      const rawText = await sendRes.text();
      if (!sendRes.ok) {
        let errJson = null;
        try { errJson = rawText ? JSON.parse(rawText) : null; } catch { errJson = null; }
        const reason = String(errJson?.message || errJson?.error || `HTTP ${sendRes.status}`).slice(0, 250);
        return { status: 503, body: { ok: false, message: `שליחת המייל נכשלה: ${reason}` } };
      }
      return {
        status: 200,
        body: {
          ok: true,
          to,
          cc: ccEmails,
          replyTo,
          attached: attachments.length > 0,
        },
      };
    } catch (err) {
      console.error("[accounting-hub] resend error:", err?.message || err);
      return { status: 503, body: { ok: false, message: "שגיאת תקשורת בשליחת המייל — נסה שוב" } };
    }
  }

  return { status: 404, body: { ok: false, message: "נתיב הנה״ח לא נמצא" } };
}
// END OF FILE - server/accounting-hub.mjs
