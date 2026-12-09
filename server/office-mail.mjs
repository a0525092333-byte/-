import { buildQuotePdf } from "./routes.mjs";

export const OFFICIAL_OFFICE_EMAIL = "office@nessled.com";
export const OFFICIAL_OFFICE_PHONE = "02-5001138";
export const OFFICIAL_OFFICE_WHATSAPP_URL = "https://wa.me/97225001138";

const OWNER_EMAIL = "a0525092333@gmail.com";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

let settingsSynced = false;
let neonSessionMeta = null;

export async function syncOfficialOfficeSettings(db) {
  if (settingsSynced || !db?.query) return;
  try {
    await db.query(
      `UPDATE public.company_settings
       SET email = $1, phone = $2, updated_at = now()
       WHERE id = 1 AND (COALESCE(email, '') <> $1 OR COALESCE(phone, '') <> $2)`,
      [OFFICIAL_OFFICE_EMAIL, OFFICIAL_OFFICE_PHONE],
    );
    settingsSynced = true;
  } catch (err) {
    console.error("[office-mail] company_settings sync skipped:", err?.message || err);
  }
}

const escapeHtml = (v) =>
  String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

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
    if (out.length >= 30) break;
  }
  return out;
}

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
    if (clean.length >= 12 && !seen.has(clean)) { seen.add(clean); out.push(clean); }
  };
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    const rawVal = part.slice(eq + 1).trim();
    if (!rawVal || !/session/i.test(name)) continue;
    let decoded = rawVal;
    try { decoded = decodeURIComponent(rawVal); } catch { decoded = rawVal; }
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
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'neon_auth' AND table_name = 'session'`,
      );
      const set = new Set(cols.map((r) => String(r.column_name)));
      const userIdCol = set.has("userId") ? '"userId"' : set.has("user_id") ? '"user_id"' : null;
      const expCol = set.has("expiresAt") ? '"expiresAt"' : set.has("expires_at") ? '"expires_at"' : null;
      if (!userIdCol || !expCol || !set.has("token")) return null;
      neonSessionMeta = { userIdCol, expCol };
    }
    const rows = await db.query(
      `SELECT ${neonSessionMeta.userIdCol}::text AS uid FROM neon_auth.session
       WHERE "token"::text = ANY($1::text[]) AND ${neonSessionMeta.expCol} > now() LIMIT 1`,
      [tokens],
    );
    return rows[0]?.uid ? String(rows[0].uid) : null;
  } catch {
    return null;
  }
}

async function resolveCaller(headers, db) {
  const userId = userIdFromBearer(headers) || (await userIdFromSessionCookie(headers, db));
  if (!userId) return null;
  const [profRows, permRows] = await Promise.all([
    db.query(
      `SELECT id::text AS id, email, full_name, role, is_active, approval_status
       FROM public.profiles WHERE id::text = $1 LIMIT 1`,
      [String(userId)],
    ),
    db.query(`SELECT module, can_view, can_edit FROM public.user_permissions WHERE user_id::text = $1`, [String(userId)]),
  ]);
  const prof = profRows[0];
  if (!prof) return null;
  const email = String(prof.email || "").trim().toLowerCase();
  const isOwner = email === OWNER_EMAIL;
  const isAdmin = isOwner || (prof.role === "admin" && prof.is_active !== false);
  const isApproved = isAdmin || (prof.is_active !== false && prof.approval_status === "approved");
  const perms = new Map(permRows.map((r) => [String(r.module), { view: Boolean(r.can_view || r.can_edit), edit: Boolean(r.can_edit) }]));
  const can = (mod, action = "view") => isAdmin || Boolean(action === "edit" ? perms.get(mod)?.edit : perms.get(mod)?.view);
  return { userId: prof.id, email, fullName: prof.full_name || "", role: isAdmin ? "admin" : String(prof.role || "sales"), isAdmin, isApproved, can };
}

async function ensureOfficeMailTables(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS public.office_reply_agents (
      id integer PRIMARY KEY CHECK (id = 1),
      agents jsonb NOT NULL DEFAULT '[]'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.office_reply_agents ENABLE ROW LEVEL SECURITY;
    CREATE TABLE IF NOT EXISTS public.quote_cc_settings (
      id integer PRIMARY KEY CHECK (id = 1),
      emails text[] NOT NULL DEFAULT '{}'::text[],
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.quote_cc_settings ENABLE ROW LEVEL SECURITY;
  `);
}

function sanitizeAgentsList(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const name = String(item?.name || "").trim().slice(0, 80);
    const email = String(item?.email || "").trim().toLowerCase();
    const id = String(item?.id || "").trim() || `agent-${out.length + 1}`;
    if (!name || !EMAIL_RE.test(email) || email.length > 254 || seen.has(email)) continue;
    seen.add(email);
    out.push({ id, name, email });
    if (out.length >= 40) break;
  }
  return out;
}

async function readReplyAgents(db) {
  await ensureOfficeMailTables(db);
  const rows = await db.query(`SELECT agents FROM public.office_reply_agents WHERE id = 1`);
  return sanitizeAgentsList(rows[0]?.agents ?? []);
}

async function readQuoteCcEmails(db) {
  await ensureOfficeMailTables(db);
  const rows = await db.query(`SELECT emails FROM public.quote_cc_settings WHERE id = 1`);
  return sanitizeEmailList(rows[0]?.emails ?? []);
}

function jpegDimensions(buffer) {
  let i = 2;
  while (i + 9 < buffer.length) {
    if (buffer[i] !== 0xff) { i += 1; continue; }
    const marker = buffer[i + 1];
    if (marker === 0xd8 || marker === 0xd9) { i += 2; continue; }
    const len = buffer.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) return { height: buffer.readUInt16BE(i + 5), width: buffer.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return null;
}

export function injectWhatsappBadgeIntoQuotePdf(pdfBuffer) {
  try {
    if (!Buffer.isBuffer(pdfBuffer)) return pdfBuffer;
    const mPos = pdfBuffer.indexOf(Buffer.from("BT /F1 17 Tf ", "latin1"));
    if (mPos === -1) return pdfBuffer;
    const objTagPos = pdfBuffer.lastIndexOf(Buffer.from(" 0 obj\n<< /Length ", "latin1"), mPos);
    if (objTagPos === -1) return pdfBuffer;
    const prevNl = pdfBuffer.lastIndexOf(0x0a, objTagPos);
    const objOffset = prevNl !== -1 ? prevNl + 1 : 0;
    const streamToken = Buffer.from("\nstream\n", "latin1");
    const streamHdrEnd = pdfBuffer.indexOf(streamToken, objOffset);
    if (streamHdrEnd === -1) return pdfBuffer;
    const streamStart = streamHdrEnd + streamToken.length;
    const mHdr = /^(\d+) 0 obj\n<< \/Length (\d+) >>\nstream\n$/.exec(pdfBuffer.subarray(objOffset, streamStart).toString("latin1"));
    if (!mHdr) return pdfBuffer;
    const objId = Number(mHdr[1]);
    const oldStreamLen = Number(mHdr[2]);
    const streamEnd = streamStart + oldStreamLen;
    const expectedTail = "endstream\nendobj\n";
    if (pdfBuffer.subarray(streamEnd, streamEnd + expectedTail.length).toString("latin1") !== expectedTail) return pdfBuffer;

    const streamStr = pdfBuffer.subarray(streamStart, streamEnd).toString("latin1");
    const mComp = /BT \/F1 17 Tf [\d.]+ ([\d.]+) Td/.exec(streamStr);
    if (!mComp) return pdfBuffer;
    const compY = Number(mComp[1]);
    const ySet = new Set();
    const runs = [];
    const re9 = /BT \/F1 9 Tf ([\d.]+) ([\d.]+) Td/g;
    let match;
    while ((match = re9.exec(streamStr)) !== null) {
      const rx = Number(match[1]);
      const ry = Number(match[2]);
      if (ry <= compY - 14 && ry >= compY - 43 && rx > 320) {
        ySet.add(ry.toFixed(2));
        runs.push({ x: rx, yStr: ry.toFixed(2) });
      }
    }
    const ysDesc = Array.from(ySet).sort((a, b) => Number(b) - Number(a));
    if (!ysDesc.length) return pdfBuffer;
    const phoneYStr = ysDesc.length >= 3 ? ysDesc[1] : ysDesc[0];
    const phoneRuns = runs.filter((r) => r.yStr === phoneYStr);
    if (!phoneRuns.length) return pdfBuffer;

    const cx = Math.min(...phoneRuns.map((r) => r.x)) - 7.5;
    const cy = Number(phoneYStr) + 3.0;
    const r = 4.3;
    const k = 0.55228475 * r;
    const f = (n) => n.toFixed(2);
    const badgeBuf = Buffer.from([
      "q",
      "0.145 0.827 0.400 rg",
      `${f(cx - r * 0.55)} ${f(cy - r * 0.62)} m ${f(cx - r * 1.05)} ${f(cy - r * 1.05)} l ${f(cx - r * 0.15)} ${f(cy - r * 0.88)} l f`,
      `${f(cx + r)} ${f(cy)} m ${f(cx + r)} ${f(cy + k)} ${f(cx + k)} ${f(cy + r)} ${f(cx)} ${f(cy + r)} c ${f(cx - k)} ${f(cy + r)} ${f(cx - r)} ${f(cy + k)} ${f(cx - r)} ${f(cy)} c ${f(cx - r)} ${f(cy - k)} ${f(cx - k)} ${f(cy - r)} ${f(cx)} ${f(cy - r)} c ${f(cx + k)} ${f(cy - r)} ${f(cx + r)} ${f(cy - k)} ${f(cx + r)} ${f(cy)} c f`,
      "1 1 1 RG 1.05 w 1 J 1 j",
      `${f(cx - r * 0.36)} ${f(cy + r * 0.36)} m ${f(cx - r * 0.44)} ${f(cy + r * 0.05)} ${f(cx - r * 0.05)} ${f(cy - r * 0.34)} ${f(cx + r * 0.36)} ${f(cy - r * 0.36)} c S`,
      "Q\n",
    ].join("\n"), "latin1");

    const newStreamLen = oldStreamLen + badgeBuf.length;
    const newHdrBuf = Buffer.from(`${objId} 0 obj\n<< /Length ${newStreamLen} >>\nstream\n`, "latin1");
    const tailBuf = Buffer.from(expectedTail, "latin1");
    const oldChunkEnd = streamEnd + expectedTail.length;
    const delta = newHdrBuf.length + newStreamLen + tailBuf.length - (oldChunkEnd - objOffset);
    const xrefPos = pdfBuffer.lastIndexOf(Buffer.from("\nxref\n", "latin1"));
    if (xrefPos === -1) return pdfBuffer;
    const xrefStart = xrefPos + 1;
    let xrefTail = pdfBuffer.subarray(xrefStart).toString("latin1");
    xrefTail = xrefTail.replace(/(\d{10}) 00000 n /g, (_, offStr) => {
      let off = Number(offStr);
      if (off > objOffset) off += delta;
      return `${String(off).padStart(10, "0")} 00000 n `;
    });
    xrefTail = xrefTail.replace(/startxref\n(\d+)\n/, (_, sx) => `startxref\n${Number(sx) + delta}\n`);
    return Buffer.concat([
      pdfBuffer.subarray(0, objOffset),
      newHdrBuf,
      pdfBuffer.subarray(streamStart, streamEnd),
      badgeBuf,
      tailBuf,
      pdfBuffer.subarray(oldChunkEnd, xrefStart),
      Buffer.from(xrefTail, "latin1"),
    ]);
  } catch {
    return pdfBuffer;
  }
}

function officeEmailShell({ heading, bodyHtml, agentName = null }) {
  return `<!doctype html>
<html dir="rtl" lang="he">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f7;font-family:Arial,'Segoe UI',sans-serif;color:#1f2937">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:24px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" style="max-width:560px;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e5e7eb">
        <tr><td style="background:#312e81;padding:20px 24px">
          <p style="margin:0;color:#ffffff;font-size:18px;font-weight:bold">נס מולטימדיה</p>
          <p style="margin:4px 0 0;color:#c7d2fe;font-size:12px">הפקות מולטימדיה, מסכי לד, הגברה ותאורה</p>
        </td></tr>
        <tr><td style="padding:24px">
          <h1 style="margin:0 0 12px;font-size:18px;color:#111827">${heading}</h1>
          ${bodyHtml}
          ${agentName ? `<p style="margin:14px 0 0;font-size:13px;color:#374151"><strong>נציג מטפל:</strong> ${escapeHtml(agentName)}</p>` : ""}
        </td></tr>
        <tr><td style="padding:16px 24px;background:#f9fafb;border-top:1px solid #e5e7eb">
          <p style="margin:0 0 6px;color:#111827;font-size:12px;font-weight:bold">
            נס מולטימדיה — משרד:
            <a href="mailto:${OFFICIAL_OFFICE_EMAIL}" style="color:#312e81;text-decoration:none" dir="ltr">${OFFICIAL_OFFICE_EMAIL}</a>
            &nbsp;·&nbsp;
            <a href="${OFFICIAL_OFFICE_WHATSAPP_URL}" style="color:#15803d;text-decoration:none" dir="ltr">${OFFICIAL_OFFICE_PHONE} &#x1F7E2; WhatsApp</a>
          </p>
          <p style="margin:0;color:#6b7280;font-size:11px">בלחיצה על "השב" או "השב לכולם" המענה יישלח למשרד ולנציג המטפל.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

async function sendViaResendWithOfficeSender(env, payloadWithoutFrom) {
  const customFrom = String(env.OFFICE_FROM_EMAIL || "").trim();
  const fromCandidates = [
    ...(customFrom ? [customFrom.includes("<") ? customFrom : `נס מולטימדיה <${customFrom}>`] : []),
    `נס מולטימדיה <${OFFICIAL_OFFICE_EMAIL}>`,
    "נס מולטימדיה <office@nsmm.work>",
    "נס מולטימדיה <no-reply@nsmm.work>",
  ];
  let lastStatus = 503;
  let lastReason = "שגיאת שליחה";
  for (const from of fromCandidates) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ from, ...payloadWithoutFrom }),
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (res.ok) return { ok: true, data };
    lastStatus = res.status;
    lastReason = String(data?.message || data?.error || `HTTP ${res.status}`).slice(0, 300);
    if (!((res.status === 403 || res.status === 422 || res.status === 400) && /domain|verified|sender|from/i.test(lastReason))) {
      break;
    }
  }
  return { ok: false, status: lastStatus, reason: lastReason };
}

export async function handleOfficeMailApi({ method, path, url, headers, json, env, db }) {
  await syncOfficialOfficeSettings(db);

  if (path === "/api/office-mail/reply-agents") {
    const caller = await resolveCaller(headers, db);
    if (!caller) return { status: 401, body: { ok: false, message: "פג תוקף החיבור — התחבר מחדש" } };
    if (!caller.isApproved) return { status: 403, body: { ok: false, message: "החשבון ממתין לאישור מנהל" } };
    if (method === "GET") {
      return { status: 200, headers: { "cache-control": "no-store" }, body: { ok: true, agents: await readReplyAgents(db) } };
    }
    if (method === "POST") {
      if (!caller.isAdmin) return { status: 403, body: { ok: false, message: "רק מנהל המערכת יכול לערוך את רשימת הסוכנים הקבועה" } };
      let body = {};
      try { body = json() || {}; } catch { body = {}; }
      const agents = sanitizeAgentsList(body.agents);
      await ensureOfficeMailTables(db);
      await db.query(
        `INSERT INTO public.office_reply_agents (id, agents, updated_at) VALUES (1, $1::jsonb, now())
         ON CONFLICT (id) DO UPDATE SET agents = EXCLUDED.agents, updated_at = now()`,
        [JSON.stringify(agents)],
      );
      return { status: 200, headers: { "cache-control": "no-store" }, body: { ok: true, agents } };
    }
    return { status: 405, body: { ok: false, message: "Method not allowed" } };
  }

  if (path === "/api/quotes/cc-settings") {
    const caller = await resolveCaller(headers, db);
    if (!caller) return { status: 401, body: { ok: false, message: "פג תוקף החיבור — התחבר מחדש" } };
    if (!caller.isApproved) return { status: 403, body: { ok: false, message: "החשבון ממתין לאישור מנהל" } };
    if (method === "GET") {
      return { status: 200, headers: { "cache-control": "no-store" }, body: { ok: true, emails: await readQuoteCcEmails(db) } };
    }
    if (method === "POST") {
      if (!caller.isAdmin && !caller.can("quotes", "edit")) return { status: 403, body: { ok: false, message: "אין הרשאה לעדכן נמענים קבועים" } };
      let body = {};
      try { body = json() || {}; } catch { body = {}; }
      if (!Array.isArray(body.emails)) return { status: 400, body: { ok: false, message: "רשימת הכתובות אינה תקינה" } };
      const emails = sanitizeEmailList(body.emails);
      await ensureOfficeMailTables(db);
      await db.query(
        `INSERT INTO public.quote_cc_settings (id, emails, updated_at) VALUES (1, $1::text[], now())
         ON CONFLICT (id) DO UPDATE SET emails = EXCLUDED.emails, updated_at = now()`,
        [emails],
      );
      return { status: 200, headers: { "cache-control": "no-store" }, body: { ok: true, emails } };
    }
    return { status: 405, body: { ok: false, message: "Method not allowed" } };
  }

  const quoteSendMatch = method === "POST" ? path.match(/^\/api\/quotes\/([^/]+)\/send-email$/) : null;
  if (quoteSendMatch) {
    const quoteId = quoteSendMatch[1];
    const caller = await resolveCaller(headers, db);
    if (!caller) return { status: 401, body: { ok: false, message: "פג תוקף החיבור — התחבר מחדש ונסה שוב" } };
    const allowed = caller.isApproved && (caller.isAdmin || caller.can("quotes", "edit") || caller.can("finance", "edit") || caller.role === "sales" || caller.role === "accounting");
    if (!allowed) return { status: 403, body: { ok: false, message: "אין הרשאה לשליחת מסמכים ללקוח במייל" } };
    if (!env.RESEND_API_KEY) return { status: 503, body: { ok: false, message: "שליחת דוא״ל אינה מוגדרת בשרת (חסר RESEND_API_KEY)" } };

    let body = {};
    try { body = json() || {}; } catch { body = {}; }
    const to = String(body.to || "").trim().toLowerCase();
    if (!EMAIL_RE.test(to)) return { status: 400, body: { ok: false, message: "נא להזין כתובת אימייל תקינה ללקוח" } };

    const quoteRows = await db.query(`SELECT * FROM public.quotes WHERE id::text = $1 LIMIT 1`, [quoteId]);
    const quote = quoteRows[0];
    if (!quote) return { status: 404, body: { ok: false, message: "ההצעה לא נמצאה" } };

    const [items, imageRows, settingsRows, eventRows] = await Promise.all([
      db.query(`SELECT * FROM public.quote_items WHERE quote_id = $1 ORDER BY sort_order ASC, created_at ASC`, [quote.id]),
      db.query(`SELECT position, mime, data_url, caption FROM public.quote_images WHERE quote_id = $1 ORDER BY position ASC, id ASC`, [quote.id]),
      db.query(`SELECT company_name, tax_id, address, phone, email, logo_url FROM public.company_settings WHERE id = 1`),
      quote.event_id ? db.query(`SELECT address, venue, event_date, start_date FROM public.events WHERE id = $1`, [quote.event_id]) : Promise.resolve([]),
    ]);

    const officialSettings = { ...(settingsRows[0] || {}), email: OFFICIAL_OFFICE_EMAIL, phone: OFFICIAL_OFFICE_PHONE };
    const linkedEvent = eventRows[0] || {};
    const eventAddress = (quote.event_address && String(quote.event_address).trim()) || linkedEvent.address || null;

    let customLogo;
    if (officialSettings.logo_url) {
      try {
        const logoRes = await fetch(officialSettings.logo_url);
        if (logoRes.ok && /jpe?g/i.test(logoRes.headers.get("content-type") || "")) {
          const buffer = Buffer.from(await logoRes.arrayBuffer());
          const dims = jpegDimensions(buffer);
          if (dims) customLogo = { buffer, width: dims.width, height: dims.height };
        }
      } catch { /* fallback logo */ }
    }

    let pdf;
    try {
      pdf = injectWhatsappBadgeIntoQuotePdf(
        buildQuotePdf({ quote, items, settings: officialSettings, eventAddress, ...(customLogo ? { logo: customLogo } : {}), images: imageRows }),
      );
    } catch (err) {
      console.error("[office-mail] pdf failed:", err?.message || err);
      return { status: 500, body: { ok: false, message: "לא הצלחנו להפיק את קובץ ה-PDF" } };
    }

    const rawClient = String(quote.client_name || "").trim();
    const rawDate = String(quote.event_date || linkedEvent.event_date || linkedEvent.start_date || "").slice(0, 10);
    const formattedDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? `${rawDate.slice(8, 10)}.${rawDate.slice(5, 7)}.${rawDate.slice(0, 4)}` : "";
    const rawVenue = String(quote.venue || linkedEvent.venue || "").trim();
    const safeParts = [rawClient, formattedDate, rawVenue]
      .map((p) => p.replace(/[\\/:*?"<>|\u0000-\u001F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, " ").replace(/\s+/g, " ").trim())
      .filter(Boolean);
    const pdfFileName = `${safeParts.length ? safeParts.join(" ") : `הצעת-מחיר-${quote.quote_number}`}.pdf`;

    const replyAgentEmailRaw = String(body.replyAgentEmail || "").trim().toLowerCase();
    const replyAgentEmail = EMAIL_RE.test(replyAgentEmailRaw) ? replyAgentEmailRaw : "";
    const replyAgentName = replyAgentEmail ? String(body.replyAgentName || "").trim() || null : null;

    const replyToList = sanitizeEmailList([OFFICIAL_OFFICE_EMAIL, ...(replyAgentEmail ? [replyAgentEmail] : [])]);
    const baseCc = Array.isArray(body.cc) ? body.cc : await readQuoteCcEmails(db).catch(() => []);
    const ccEmails = sanitizeEmailList([OFFICIAL_OFFICE_EMAIL, ...(replyAgentEmail ? [replyAgentEmail] : []), ...baseCc], to);

    const companyName = officialSettings.company_name || "נס מולטימדיה";
    const customMsg = String(body.message || "").trim();
    const html = officeEmailShell({
      heading: `הצעת מחיר מס׳ ${escapeHtml(quote.quote_number)}`,
      agentName: replyAgentName,
      bodyHtml: `
        <p style="margin:0 0 12px;font-size:14px;line-height:1.7">שלום${quote.client_name ? ` ${escapeHtml(quote.client_name)}` : ""},</p>
        <p style="margin:0 0 12px;font-size:14px;line-height:1.7">מצורפת הצעת המחיר מ<strong>${escapeHtml(companyName)}</strong> כקובץ PDF.</p>
        ${customMsg ? `<p style="margin:0 0 12px;font-size:14px;line-height:1.7;white-space:pre-wrap">${escapeHtml(customMsg)}</p>` : ""}
        <p style="margin:0;font-size:12px;line-height:1.7;color:#6b7280">הקובץ המצורף: ${escapeHtml(pdfFileName)}</p>
      `,
    });

    const sent = await sendViaResendWithOfficeSender(env, {
      to: [to],
      ...(ccEmails.length > 0 ? { cc: ccEmails } : {}),
      reply_to: replyToList.length === 1 ? replyToList[0] : replyToList,
      subject: `הצעת מחיר מס׳ ${quote.quote_number} — ${companyName}`,
      html,
      attachments: [{ filename: pdfFileName, content: pdf.toString("base64") }],
    });
    if (!sent.ok) return { status: 503, body: { ok: false, message: `שליחת ההצעה נכשלה: ${sent.reason}` } };

    await db.query(
      `UPDATE public.quotes SET last_sent_at = now(), last_sent_to = $1, status = CASE WHEN status = 'draft' THEN 'sent' ELSE status END WHERE id = $2`,
      [to, quote.id],
    ).catch(() => {});

    return { status: 200, body: { ok: true, to, cc: ccEmails, replyTo: replyToList } };
  }

  if (method === "POST" && path === "/api/invites/send") {
    const caller = await resolveCaller(headers, db);
    if (!caller) return { status: 401, body: { ok: false, message: "פג תוקף החיבור" } };
    if (!caller.isAdmin && !caller.can("users", "edit")) return { status: 403, body: { ok: false, message: "אין הרשאה" } };
    let body = {};
    try { body = json() || {}; } catch { body = {}; }
    if (!body?.invite_id) return { status: 400, body: { ok: false, message: "חסר מזהה הזמנה" } };
    const rows = await db.query(`SELECT id, email, full_name, status FROM public.invites WHERE id = $1`, [body.invite_id]);
    const invite = rows[0];
    if (!invite) return { status: 404, body: { ok: false, message: "ההזמנה לא נמצאה" } };
    if (invite.status === "accepted") return { status: 409, body: { ok: false, message: "המשתמש כבר נרשם" } };
    if (!env.RESEND_API_KEY) return { status: 503, body: { ok: false, message: "שליחת דוא״ל אינה מוגדרת בשרת" } };

    const link = `${url.origin}/login?invite=${encodeURIComponent(invite.email)}`;
    const html = officeEmailShell({
      heading: "הזמנה להצטרף למערכת נס מולטימדיה",
      bodyHtml: `
        <p style="margin:0 0 12px;font-size:14px;line-height:1.7">שלום${invite.full_name ? ` ${escapeHtml(invite.full_name)}` : ""},</p>
        <p style="margin:0 0 16px;font-size:14px;line-height:1.7">הוזמנת להצטרף למערכת ניהול ההפקות של <strong>נס מולטימדיה</strong>.</p>
        <p style="margin:0"><a href="${link}" style="display:inline-block;background:#312e81;color:#ffffff;padding:12px 22px;border-radius:10px;text-decoration:none;font-size:14px;font-weight:bold">השלמת ההרשמה</a></p>
      `,
    });
    const sent = await sendViaResendWithOfficeSender(env, { to: [invite.email], reply_to: OFFICIAL_OFFICE_EMAIL, subject: "הזמנה להצטרף לנס מולטימדיה", html });
    if (!sent.ok) {
      await db.query(`UPDATE public.invites SET last_send_error = $1 WHERE id = $2`, [sent.reason, invite.id]).catch(() => {});
      return { status: 503, body: { ok: false, message: `שליחת ההזמנה נכשלה (${sent.reason})` } };
    }
    await db.query(`UPDATE public.invites SET last_sent_at = now(), last_send_error = NULL, send_count = send_count + 1 WHERE id = $1`, [invite.id]);
    return { status: 200, body: { ok: true, id: invite.id, sent_at: new Date().toISOString() } };
  }

  if (method === "POST" && path === "/api/admin/reset-password/email") {
    const caller = await resolveCaller(headers, db);
    if (!caller) return { status: 401, body: { ok: false, message: "פג תוקף החיבור" } };
    if (!caller.isAdmin && !caller.can("users", "edit")) return { status: 403, body: { ok: false, message: "אין הרשאה" } };
    if (!env.RESEND_API_KEY) return { status: 503, body: { ok: false, message: "שליחת דוא״ל אינה מוגדרת" } };
    let body = {};
    try { body = json() || {}; } catch { body = {}; }
    if (!body?.user_id || !body?.password) return { status: 400, body: { ok: false, message: "חסרים פרטים לשליחה" } };
    const rows = await db.query(`SELECT email, full_name FROM public.profiles WHERE id = $1`, [body.user_id]);
    const target = rows[0];
    if (!target?.email) return { status: 404, body: { ok: false, message: "לא נמצאה כתובת אימייל למשתמש" } };

    const html = officeEmailShell({
      heading: "סיסמה זמנית חדשה",
      bodyHtml: `
        <p style="margin:0 0 12px;font-size:14px;line-height:1.7">שלום${target.full_name ? ` ${escapeHtml(target.full_name)}` : ""},</p>
        <p style="margin:0 0 10px;font-size:14px;line-height:1.7">הסיסמה הזמנית החדשה שלך למערכת "נס מולטימדיה":</p>
        <p style="margin:0 0 14px;font-size:22px;font-weight:bold;letter-spacing:2px;background:#eef2ff;border:1px solid #c7d2fe;padding:12px 16px;border-radius:10px;text-align:center;color:#312e81" dir="ltr">${escapeHtml(body.password)}</p>
      `,
    });
    const sent = await sendViaResendWithOfficeSender(env, { to: [target.email], reply_to: OFFICIAL_OFFICE_EMAIL, subject: "סיסמה זמנית חדשה — נס מולטימדיה", html });
    if (!sent.ok) return { status: 503, body: { ok: false, message: `שליחת המייל נכשלה: ${sent.reason}` } };
    return { status: 200, body: { ok: true } };
  }

  if (method === "POST" && path === "/api/admin/email/test") {
    const caller = await resolveCaller(headers, db);
    if (!caller) return { status: 401, body: { ok: false, message: "פג תוקף החיבור" } };
    if (!caller.isAdmin && !caller.can("users", "edit")) return { status: 403, body: { ok: false, message: "אין הרשאה" } };
    if (!env.RESEND_API_KEY) return { status: 503, body: { ok: false, message: "שליחת דוא״ל אינה מוגדרת" } };
    const html = officeEmailShell({
      heading: "בדיקת שליחת מייל רשמי מהמשרד",
      bodyHtml: `<p style="margin:0;font-size:14px;line-height:1.7">מייל בדיקה רשמי ממערכת "נס מולטימדיה" (${OFFICIAL_OFFICE_EMAIL}).</p>`,
    });
    const sent = await sendViaResendWithOfficeSender(env, { to: [OFFICIAL_OFFICE_EMAIL], reply_to: OFFICIAL_OFFICE_EMAIL, subject: "בדיקת שליחת מייל — נס מולטימדיה", html });
    if (!sent.ok) return { status: 503, body: { ok: false, message: `בדיקת השליחה נכשלה: ${sent.reason}` } };
    return { status: 200, body: { ok: true, to: OFFICIAL_OFFICE_EMAIL } };
  }

  return null;
}
// END OF FILE - server/office-mail.mjs
