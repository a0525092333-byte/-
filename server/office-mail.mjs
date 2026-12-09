import crypto from "node:crypto";
import { buildQuotePdf, hashPassword, verifyPassword } from "./routes.mjs";

export const OFFICIAL_OFFICE_EMAIL = "office@nessled.com";
export const OFFICIAL_OFFICE_PHONE = "02-5001138";
export const OFFICIAL_OFFICE_WA_DIGITS = "97225001138";
export const OFFICIAL_OFFICE_WA_URL = `https://wa.me/${OFFICIAL_OFFICE_WA_DIGITS}`;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OWNER_EMAIL = "a0525092333@gmail.com";

let migrationChecked = false;
let primaryDomainRejectedByResend = false;

export function formatOfficialPhoneDisplay(rawPhone) {
  const trimmed = String(rawPhone || "").trim();
  if (!trimmed) return OFFICIAL_OFFICE_PHONE;
  const digits = trimmed.replace(/\D/g, "");
  if (digits === "025001138" || digits === "97225001138") return "02-5001138";
  return trimmed;
}

export function phoneToWhatsappUrl(rawPhone) {
  const digits = String(rawPhone || "").replace(/\D/g, "");
  if (!digits) return OFFICIAL_OFFICE_WA_URL;
  if (digits.startsWith("972")) return `https://wa.me/${digits}`;
  if (digits.startsWith("0")) return `https://wa.me/972${digits.slice(1)}`;
  return `https://wa.me/972${digits}`;
}

export async function ensureOfficeContactDefaults(db) {
  if (migrationChecked || !db?.query) return;
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS public.app_one_time_migrations (
        key text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE public.app_one_time_migrations ENABLE ROW LEVEL SECURITY;
    `);
    const done = await db.query(
      `SELECT 1 FROM public.app_one_time_migrations WHERE key = 'official_office_contact_v1' LIMIT 1`,
    );
    if (!done.length) {
      await db.query(
        `INSERT INTO public.company_settings (id, company_name, phone, email, updated_at)
         VALUES (1, 'נס מולטימדיה', $1, $2, now())
         ON CONFLICT (id) DO UPDATE
         SET phone = $1,
             email = $2,
             updated_at = now()`,
        [OFFICIAL_OFFICE_PHONE, OFFICIAL_OFFICE_EMAIL],
      );
      await db.query(
        `INSERT INTO public.app_one_time_migrations (key)
         VALUES ('official_office_contact_v1')
         ON CONFLICT (key) DO NOTHING`,
      );
    }
    migrationChecked = true;
  } catch (err) {
    console.error("[office-mail] ensureOfficeContactDefaults warning:", err?.message || err);
  }
}

async function ensureReplyAgentsTable(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS public.email_reply_agents (
      id uuid PRIMARY KEY,
      name text NOT NULL,
      email text NOT NULL,
      sort_order integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.email_reply_agents ENABLE ROW LEVEL SECURITY;
  `);
}

async function ensureQuoteCcSettingsTable(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS public.quote_cc_settings (
      id integer PRIMARY KEY CHECK (id = 1),
      emails text[] NOT NULL DEFAULT '{}'::text[],
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.quote_cc_settings ENABLE ROW LEVEL SECURITY;
  `);
}

async function readStoredQuoteCcEmails(db) {
  await ensureQuoteCcSettingsTable(db);
  const rows = await db.query(`SELECT emails FROM public.quote_cc_settings WHERE id = 1`);
  return sanitizeEmailList(rows[0]?.emails ?? []);
}

function sanitizeEmailList(list, excludeEmails = []) {
  const excluded = new Set(
    (Array.isArray(excludeEmails) ? excludeEmails : [excludeEmails])
      .map((e) => String(e || "").trim().toLowerCase())
      .filter(Boolean),
  );
  const seen = new Set();
  const out = [];
  if (!Array.isArray(list)) return out;
  for (const raw of list) {
    const clean = String(raw ?? "").trim().toLowerCase();
    if (!clean || !EMAIL_RE.test(clean) || clean.length > 254) continue;
    if (excluded.has(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 30) break;
  }
  return out;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function userIdFromBearer(headers) {
  const auth = headers.authorization || headers.Authorization || "";
  const token = auth.replace(/^Bearer\s+/i, "").trim();
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (typeof payload.exp === "number" && payload.exp * 1000 <= Date.now()) return null;
    return payload.sub || payload.user_id || payload.id || null;
  } catch {
    return null;
  }
}

function parseSessionCookieTokens(cookieHeader) {
  if (!cookieHeader || typeof cookieHeader !== "string") return [];
  const out = [];
  const seen = new Set();
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    const rawVal = part.slice(eq + 1).trim();
    if (!rawVal || !/session/i.test(name)) continue;
    let decoded = rawVal;
    try { decoded = decodeURIComponent(rawVal); } catch { decoded = rawVal; }
    decoded = decoded.replace(/^"|"$/g, "");
    for (const candidate of [decoded, decoded.split(".")[0]]) {
      if (candidate && candidate.length >= 12 && !seen.has(candidate)) {
        seen.add(candidate);
        out.push(candidate);
      }
    }
  }
  return out;
}

async function resolveAuthenticatedUser(headers, db) {
  let userId = userIdFromBearer(headers);

  if (!userId) {
    const cookieTokens = parseSessionCookieTokens(headers.cookie || headers.Cookie || "");
    if (cookieTokens.length > 0) {
      try {
        const colRows = await db.query(
          `SELECT column_name FROM information_schema.columns
           WHERE table_schema = 'neon_auth' AND table_name = 'session'`,
        );
        const cols = new Set(colRows.map((r) => String(r.column_name)));
        const uCol = cols.has("userId") ? '"userId"' : cols.has("user_id") ? '"user_id"' : null;
        const eCol = cols.has("expiresAt") ? '"expiresAt"' : cols.has("expires_at") ? '"expires_at"' : null;
        if (uCol && eCol && cols.has("token")) {
          const sRows = await db.query(
            `SELECT ${uCol}::text AS uid FROM neon_auth.session
             WHERE "token"::text = ANY($1::text[]) AND ${eCol} > now() LIMIT 1`,
            [cookieTokens],
          );
          if (sRows[0]?.uid) userId = String(sRows[0].uid);
        }
      } catch {
        /* ignore */
      }
    }
  }

  if (!userId || !UUID_RE.test(String(userId))) {
    return { ok: false, status: 401, message: "פג תוקף ההתחברות — רענן את הדף והתחבר מחדש" };
  }

  const profRows = await db.query(
    `SELECT id, email, full_name, role, is_active, approval_status FROM public.profiles WHERE id::text = $1 LIMIT 1`,
    [String(userId)],
  );
  const profile = profRows[0];
  if (!profile) {
    return { ok: false, status: 403, message: "משתמש לא נמצא במערכת" };
  }

  const emailLower = String(profile.email || "").trim().toLowerCase();
  const isSuperAdmin = emailLower === OWNER_EMAIL;
  const isAdmin = isSuperAdmin || (profile.role === "admin" && profile.is_active !== false);
  const isApproved = isAdmin || (profile.is_active !== false && profile.approval_status === "approved");
  if (!isApproved) {
    return { ok: false, status: 403, message: "אין הרשאה — החשבון ממתין לאישור מנהל" };
  }

  const permRows = await db.query(
    `SELECT module, can_view, can_edit FROM public.user_permissions WHERE user_id = $1`,
    [profile.id],
  );
  const perms = new Map();
  for (const r of permRows) {
    perms.set(String(r.module), { view: Boolean(r.can_view || r.can_edit), edit: Boolean(r.can_edit) });
  }
  const hasPerm = (mod, action = "view") => {
    if (isAdmin) return true;
    const p = perms.get(mod);
    if (!p) return false;
    return action === "edit" ? p.edit : p.view;
  };

  return {
    ok: true,
    userId: String(profile.id),
    profile,
    isSuperAdmin,
    isAdmin,
    role: isAdmin ? "admin" : String(profile.role || "sales"),
    hasPerm,
  };
}

export async function getOfficialCompanySettings(db) {
  await ensureOfficeContactDefaults(db);
  const rows = await db.query(
    `SELECT company_name, tax_id, address, phone, email, logo_url FROM public.company_settings WHERE id = 1 LIMIT 1`,
  );
  const raw = rows[0] || {};
  const rawEmail = String(raw.email || "").trim().toLowerCase();
  const email = EMAIL_RE.test(rawEmail) ? rawEmail : OFFICIAL_OFFICE_EMAIL;
  const phone = formatOfficialPhoneDisplay(raw.phone || OFFICIAL_OFFICE_PHONE);
  return {
    ...raw,
    company_name: String(raw.company_name || "").trim() || "נס מולטימדיה",
    email,
    phone,
    wa_url: phoneToWhatsappUrl(phone),
  };
}

function officeEmailShell({ heading, bodyHtml, settings }) {
  const companyName = escapeHtml(settings?.company_name || "נס מולטימדיה");
  const phone = escapeHtml(settings?.phone || OFFICIAL_OFFICE_PHONE);
  const email = escapeHtml(settings?.email || OFFICIAL_OFFICE_EMAIL);
  const waUrl = escapeHtml(settings?.wa_url || OFFICIAL_OFFICE_WA_URL);

  return `<!doctype html>
<html dir="rtl" lang="he">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f7;font-family:Arial,'Segoe UI',sans-serif;color:#1f2937">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:24px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" style="max-width:580px;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e5e7eb">
        <tr><td style="background:#312e81;padding:20px 24px">
          <p style="margin:0;color:#ffffff;font-size:19px;font-weight:bold">${companyName}</p>
          <p style="margin:4px 0 0;color:#c7d2fe;font-size:12px">הפקות אירועים · הגברה · תאורה · מסכי לד</p>
        </td></tr>
        <tr><td style="padding:24px">
          <h1 style="margin:0 0 12px;font-size:18px;color:#111827">${heading}</h1>
          ${bodyHtml}
        </td></tr>
        <tr><td style="padding:16px 24px;background:#f9fafb;border-top:1px solid #e5e7eb">
          <p style="margin:0 0 6px;color:#111827;font-size:12px;font-weight:bold">${companyName} — משרד ראשי</p>
          <p style="margin:0 0 6px;color:#374151;font-size:12px;line-height:1.8">
            <span>טלפון / וואטסאפ משרד: </span>
            <a href="${waUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:#ecfdf5;border:1px solid #86efac;color:#065f46;padding:1px 8px;border-radius:999px;text-decoration:none;font-weight:bold" dir="ltr">
              WhatsApp · ${phone}
            </a>
            <span> &nbsp;|&nbsp; דוא״ל: </span>
            <a href="mailto:${email}" style="color:#312e81;text-decoration:none;font-weight:bold" dir="ltr">${email}</a>
          </p>
          <p style="margin:0;color:#6b7280;font-size:11px">הודעה זו נשלחה ממשרד "${companyName}".</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

async function sendViaOfficeResend({ env, settings, to, cc = [], replyTo = [], subject, html, attachments = [] }) {
  const key = env.RESEND_API_KEY;
  if (!key) {
    return { ok: false, status: 503, error: "email_not_configured", message: "שליחת דוא״ל אינה מוגדרת במערכת (חסר RESEND_API_KEY)" };
  }

  const companyName = String(settings?.company_name || "נס מולטימדיה").replace(/[<>"]/g, "").trim() || "נס מולטימדיה";
  const officeEmail = settings?.email || OFFICIAL_OFFICE_EMAIL;

  const cleanReplyTo = sanitizeEmailList([officeEmail, ...(Array.isArray(replyTo) ? replyTo : [replyTo])]);
  const cleanTo = sanitizeEmailList(Array.isArray(to) ? to : [to]);
  const cleanCc = sanitizeEmailList(cc, cleanTo);

  const configuredFrom = String(env.RESEND_FROM_EMAIL || "").trim();
  const candidates = [];
  if (configuredFrom) candidates.push(configuredFrom.includes("<") ? configuredFrom : `${companyName} <${configuredFrom}>`);
  if (!primaryDomainRejectedByResend) {
    candidates.push(`${companyName} <${officeEmail}>`);
  }
  candidates.push(`${companyName} <office@nsmm.work>`);
  candidates.push(`${companyName} <no-reply@nsmm.work>`);

  const uniqueFroms = Array.from(new Set(candidates));
  let lastReason = "שגיאה בשליחת המייל";

  for (const fromHeader of uniqueFroms) {
    const payload = {
      from: fromHeader,
      to: cleanTo,
      ...(cleanCc.length > 0 ? { cc: cleanCc } : {}),
      reply_to: cleanReplyTo.length > 0 ? cleanReplyTo : [officeEmail],
      subject,
      html,
      ...(attachments.length > 0 ? { attachments } : {}),
    };

    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      const text = await res.text();
      if (res.ok) {
        return { ok: true, usedFrom: fromHeader, to: cleanTo, cc: cleanCc, replyTo: cleanReplyTo };
      }

      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = null; }
      lastReason = String(data?.message || data?.error || `HTTP ${res.status}`).slice(0, 300);

      const isDomainUnverified =
        (res.status === 403 || res.status === 422 || res.status === 400) &&
        /domain|verified|sender|from/i.test(lastReason);

      if (isDomainUnverified && fromHeader.includes(officeEmail)) {
        primaryDomainRejectedByResend = true;
        continue;
      }
      if (isDomainUnverified) {
        continue;
      }
      break;
    } catch (err) {
      lastReason = err?.message || "שגיאת רשת מול שירות הדוא״ל";
      break;
    }
  }

  return { ok: false, status: 503, error: "send_failed", message: lastReason };
}

// ===== סמל וואטסאפ וקטורי + קישור לחיץ לצד טלפון המשרד ב-PDF הרשמי =====
function buildWhatsAppPdfVectorOps(cx, cy, r = 4.5) {
  const k = 0.55228475 * r;
  const f = (n) => n.toFixed(2);
  const s = r / 4.4;
  return [
    "q",
    "0.145 0.827 0.400 rg",
    `${f(cx + r)} ${f(cy)} m ${f(cx + r)} ${f(cy + k)} ${f(cx + k)} ${f(cy + r)} ${f(cx)} ${f(cy + r)} c ` +
      `${f(cx - k)} ${f(cy + r)} ${f(cx - r)} ${f(cy + k)} ${f(cx - r)} ${f(cy)} c ` +
      `${f(cx - r)} ${f(cy - k)} ${f(cx - k)} ${f(cy - r)} ${f(cx)} ${f(cy - r)} c ` +
      `${f(cx + k)} ${f(cy - r)} ${f(cx + r)} ${f(cy - k)} ${f(cx + r)} ${f(cy)} c f`,
    `${f(cx - r * 0.55)} ${f(cy - r * 0.72)} m ${f(cx - r * 1.06)} ${f(cy - r * 1.06)} l ${f(cx - r * 0.16)} ${f(cy - r * 0.90)} l h f`,
    "1 1 1 rg",
    `${f(cx - 1.50 * s)} ${f(cy + 1.95 * s)} m ` +
      `${f(cx - 2.08 * s)} ${f(cy + 1.48 * s)} ${f(cx - 2.12 * s)} ${f(cy + 0.52 * s)} ${f(cx - 1.48 * s)} ${f(cy - 0.35 * s)} c ` +
      `${f(cx - 0.82 * s)} ${f(cy - 1.25 * s)} ${f(cx + 0.20 * s)} ${f(cy - 1.92 * s)} ${f(cx + 1.20 * s)} ${f(cy - 2.06 * s)} c ` +
      `${f(cx + 1.78 * s)} ${f(cy - 2.12 * s)} ${f(cx + 2.16 * s)} ${f(cy - 1.62 * s)} ${f(cx + 2.06 * s)} ${f(cy - 1.15 * s)} c ` +
      `${f(cx + 1.98 * s)} ${f(cy - 0.90 * s)} ${f(cx + 1.30 * s)} ${f(cy - 0.60 * s)} ${f(cx + 1.05 * s)} ${f(cy - 0.70 * s)} c ` +
      `${f(cx + 0.85 * s)} ${f(cy - 0.78 * s)} ${f(cx + 0.68 * s)} ${f(cy - 1.10 * s)} ${f(cx + 0.52 * s)} ${f(cy - 1.05 * s)} c ` +
      `${f(cx - 0.05 * s)} ${f(cy - 0.84 * s)} ${f(cx - 0.62 * s)} ${f(cy - 0.26 * s)} ${f(cx - 0.88 * s)} ${f(cy + 0.34 * s)} c ` +
      `${f(cx - 0.94 * s)} ${f(cy + 0.50 * s)} ${f(cx - 0.65 * s)} ${f(cy + 0.72 * s)} ${f(cx - 0.60 * s)} ${f(cy + 0.94 * s)} c ` +
      `${f(cx - 0.52 * s)} ${f(cy + 1.20 * s)} ${f(cx - 0.82 * s)} ${f(cy + 1.86 * s)} ${f(cx - 1.08 * s)} ${f(cy + 1.98 * s)} c ` +
      `${f(cx - 1.24 * s)} ${f(cy + 2.06 * s)} ${f(cx - 1.38 * s)} ${f(cy + 2.04 * s)} ${f(cx - 1.50 * s)} ${f(cy + 1.95 * s)} c h f`,
    "Q\n",
  ].join("\n");
}

function stampWhatsappIconOnQuotePdf(pdfBuffer, { logoDims, hasTaxId, waUrl }) {
  try {
    const buf = Buffer.isBuffer(pdfBuffer) ? pdfBuffer : Buffer.from(pdfBuffer);
    const tailStr = buf.subarray(Math.max(0, buf.length - 512)).toString("latin1");
    const mStart = tailStr.match(/startxref\n(\d+)\n%%EOF/);
    if (!mStart) return buf;

    const xrefPos = Number(mStart[1]);
    if (!Number.isFinite(xrefPos) || xrefPos <= 15 || xrefPos >= buf.length) return buf;

    const headerBytes = buf.subarray(0, 15);
    const xrefLines = buf.subarray(xrefPos).toString("latin1").split(/\r?\n/);
    const totalEntries = Number((xrefLines[1] || "").trim().split(/\s+/)[1]);
    if (!Number.isFinite(totalEntries) || totalEntries < 4) return buf;

    const count = totalEntries - 1;
    const offsets = [];
    for (let i = 0; i < count; i++) {
      const off = Number((xrefLines[3 + i] || "").trim().split(/\s+/)[0]);
      if (!Number.isFinite(off)) return buf;
      offsets.push(off);
    }
    const bounds = [...offsets, xrefPos];

    const rawObjs = [];
    for (let i = 0; i < count; i++) {
      const chunk = buf.subarray(bounds[i], bounds[i + 1]);
      const prefix = Buffer.from(`${i + 1} 0 obj\n`, "latin1");
      const suffix = Buffer.from("\nendobj\n", "latin1");
      if (
        chunk.length < prefix.length + suffix.length ||
        !chunk.subarray(0, prefix.length).equals(prefix) ||
        !chunk.subarray(chunk.length - suffix.length).equals(suffix)
      ) {
        return buf;
      }
      rawObjs.push(chunk.subarray(prefix.length, chunk.length - suffix.length));
    }

    let pageIdx = -1;
    let contentsIdx = -1;
    for (let i = 0; i < rawObjs.length; i++) {
      const head = rawObjs[i].subarray(0, Math.min(80, rawObjs[i].length)).toString("latin1");
      if (head.startsWith("<< /Type /Page ")) {
        const fullPageStr = rawObjs[i].toString("latin1");
        const cm = fullPageStr.match(/\/Contents (\d+) 0 R/);
        if (cm) {
          pageIdx = i;
          contentsIdx = Number(cm[1]) - 1;
        }
        break;
      }
    }
    if (pageIdx < 0 || contentsIdx < 0 || contentsIdx >= rawObjs.length) return buf;

    const cStr = rawObjs[contentsIdx].toString("latin1");
    const sm = cStr.match(/^<< \/Length \d+ >>\nstream\n([\s\S]*?)endstream$/);
    if (!sm) return buf;
    const streamContent = sm[1];

    const W = 595.28;
    const H = 841.89;
    const M = 40;
    const CONTENT_W = W - 2 * M;
    let headerTop = H - M;
    if (logoDims && logoDims.width > 0 && logoDims.height > 0) {
      const ratio = logoDims.width / logoDims.height;
      const maxLogoW = CONTENT_W * 0.56;
      let logoH = 104;
      let logoW = logoH * ratio;
      if (logoW > maxLogoW) {
        logoW = maxLogoW;
        logoH = logoW / ratio;
      }
      headerTop = H - M - logoH - 14;
    }
    const expectedPhoneY = headerTop - 16 - (hasTaxId ? 12 : 0);

    let minX = null;
    let matchedY = expectedPhoneY;
    const runRe = /BT \/F1 9 Tf ([\d.]+) ([\d.]+) Td /g;
    let m;
    while ((m = runRe.exec(streamContent)) !== null) {
      const tx = Number(m[1]);
      const ty = Number(m[2]);
      if (tx > 310 && Math.abs(ty - expectedPhoneY) < 2.5) {
        if (minX === null || tx < minX) {
          minX = tx;
          matchedY = ty;
        }
      }
    }
    if (minX === null) return buf;

    const cx = minX - 7.5;
    const cy = matchedY + 3.1;
    const r = 4.5;
    const newStream = streamContent + buildWhatsAppPdfVectorOps(cx, cy, r);
    const newStreamBytes = Buffer.from(newStream, "latin1");
    rawObjs[contentsIdx] = Buffer.concat([
      Buffer.from(`<< /Length ${newStreamBytes.length} >>\nstream\n`, "latin1"),
      newStreamBytes,
      Buffer.from("endstream", "latin1"),
    ]);

    const annotObjNum = rawObjs.length + 1;
    const annotStr =
      `<< /Type /Annot /Subtype /Link /Rect [${(cx - r - 1.5).toFixed(2)} ${(cy - r - 1.5).toFixed(2)} ${(W - M).toFixed(2)} ${(cy + r + 2.0).toFixed(2)}] ` +
      `/Border [0 0 0] /A << /S /URI /URI (${waUrl || OFFICIAL_OFFICE_WA_URL}) >> >>`;
    rawObjs.push(Buffer.from(annotStr, "latin1"));

    const pageStr = rawObjs[pageIdx].toString("latin1");
    const updatedPageStr = pageStr.replace(/\s*>>\s*$/, ` /Annots [${annotObjNum} 0 R] >>`);
    rawObjs[pageIdx] = Buffer.from(updatedPageStr, "latin1");

    const parts = [headerBytes];
    let curOffset = headerBytes.length;
    const newOffsets = [];
    for (let i = 0; i < rawObjs.length; i++) {
      newOffsets.push(curOffset);
      const entry = Buffer.concat([
        Buffer.from(`${i + 1} 0 obj\n`, "latin1"),
        rawObjs[i],
        Buffer.from("\nendobj\n", "latin1"),
      ]);
      parts.push(entry);
      curOffset += entry.length;
    }

    const newXrefPos = curOffset;
    let trailer = `xref\n0 ${rawObjs.length + 1}\n0000000000 65535 f \n`;
    for (const off of newOffsets) {
      trailer += `${String(off).padStart(10, "0")} 00000 n \n`;
    }
    trailer += `trailer\n<< /Size ${rawObjs.length + 1} /Root 1 0 R >>\nstartxref\n${newXrefPos}\n%%EOF\n`;
    parts.push(Buffer.from(trailer, "latin1"));
    return Buffer.concat(parts);
  } catch (err) {
    console.error("[office-mail] stampWhatsappIconOnQuotePdf fallback:", err?.message || err);
    return Buffer.isBuffer(pdfBuffer) ? pdfBuffer : Buffer.from(pdfBuffer);
  }
}

function jpegDimensions(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i += 1; continue; }
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0xd9) { i += 2; continue; }
    if (marker === 0xda) break;
    const len = buf.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > buf.length) break;
    if (marker >= 0xc0 && marker <= 0xc3) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

export async function buildOfficialQuotePdf(db, quote) {
  const [items, imageRows, settings, eventRows] = await Promise.all([
    db.query(`SELECT * FROM public.quote_items WHERE quote_id = $1 ORDER BY sort_order ASC, created_at ASC`, [quote.id]),
    db.query(`SELECT position, mime, data_url, caption FROM public.quote_images WHERE quote_id = $1 ORDER BY position ASC, id ASC`, [quote.id]),
    getOfficialCompanySettings(db),
    quote.event_id
      ? db.query(`SELECT address, venue, event_date, start_date FROM public.events WHERE id = $1`, [quote.event_id])
      : Promise.resolve([]),
  ]);

  const linkedEvent = eventRows[0] || {};
  const eventAddress = (quote.event_address && String(quote.event_address).trim()) || linkedEvent.address || null;

  let customLogo = null;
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

  const rawPdf = buildQuotePdf({
    quote,
    items,
    settings,
    eventAddress,
    ...(customLogo ? { logo: customLogo } : {}),
    images: imageRows,
  });

  const cleanTaxId = String(settings.tax_id ?? "").replace(/[^\dA-Za-z\-]/g, "").trim();
  const logoDims = customLogo ? { width: customLogo.width, height: customLogo.height } : { width: 613, height: 175 };

  const pdfBuffer = stampWhatsappIconOnQuotePdf(rawPdf, {
    logoDims,
    hasTaxId: Boolean(cleanTaxId),
    waUrl: settings.wa_url || OFFICIAL_OFFICE_WA_URL,
  });

  return { pdfBuffer, settings, linkedEvent };
}

function generateTempPassword() {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnopqrstuvwxyz";
  const digits = "23456789";
  const all = upper + lower + digits;
  const pick = (set) => set[crypto.randomBytes(1)[0] % set.length];
  const chars = [pick(upper), pick(lower), pick(digits)];
  for (let i = 0; i < 9; i += 1) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomBytes(1)[0] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

async function neonAccountColumns(db) {
  const rows = await db.query(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'neon_auth' AND table_name = 'account'`,
  );
  const cols = new Set(rows.map((row) => String(row.column_name)));
  return {
    userId: cols.has("userId") ? '"userId"' : "user_id",
    providerId: cols.has("providerId") ? '"providerId"' : "provider_id",
    updatedAt: cols.has("updatedAt") ? '"updatedAt"' : "updated_at",
  };
}

async function writeAccountPassword(db, userId, hash) {
  const cols = await neonAccountColumns(db);
  const before = await db.query(
    `SELECT password FROM neon_auth.account WHERE ${cols.userId} = $1 AND ${cols.providerId} = 'credential' LIMIT 1`,
    [userId],
  );
  let previousHash = before[0]?.password ?? null;
  let rows = await db.query(
    `UPDATE neon_auth.account SET password = $1, ${cols.updatedAt} = now()
     WHERE ${cols.userId} = $2 AND ${cols.providerId} = 'credential' RETURNING id`,
    [hash, userId],
  );
  if (!rows.length) {
    const fallback = await db.query(
      `SELECT password FROM neon_auth.account WHERE ${cols.userId} = $1 AND password IS NOT NULL LIMIT 1`,
      [userId],
    );
    previousHash = fallback[0]?.password ?? null;
    rows = await db.query(
      `UPDATE neon_auth.account SET password = $1, ${cols.updatedAt} = now()
       WHERE ${cols.userId} = $2 AND password IS NOT NULL RETURNING id`,
      [hash, userId],
    );
  }
  return { ok: rows.length > 0, previousHash };
}

const forgotPasswordRate = new Map();

export async function handleOfficeMailApi({ method, path, url, headers, json, env, db }) {
  // 1. ניהול ושליפת רשימת הסוכנים הקבועה למענה מלקוחות במייל
  if (path === "/api/email-settings/reply-agents") {
    const caller = await resolveAuthenticatedUser(headers, db);
    if (!caller.ok) {
      return { status: caller.status, body: { ok: false, message: caller.message } };
    }

    await ensureReplyAgentsTable(db);
    const settings = await getOfficialCompanySettings(db);

    if (method === "GET") {
      const canRead =
        caller.isAdmin ||
        caller.role === "sales" ||
        caller.role === "accounting" ||
        caller.hasPerm("quotes", "view") ||
        caller.hasPerm("finance", "view");
      if (!canRead) {
        return { status: 403, body: { ok: false, message: "אין הרשאה לצפות ברשימת סוכני המענה" } };
      }

      const rows = await db.query(
        `SELECT id::text AS id, name, email, sort_order
         FROM public.email_reply_agents
         ORDER BY sort_order ASC, created_at ASC`,
      );
      return {
        status: 200,
        headers: { "cache-control": "no-store" },
        body: {
          ok: true,
          officeEmail: settings.email,
          officePhone: settings.phone,
          canManage: caller.isAdmin,
          agents: rows.map((r) => ({
            id: r.id,
            name: r.name,
            email: r.email,
          })),
        },
      };
    }

    if (method === "POST") {
      if (!caller.isAdmin) {
        return { status: 403, body: { ok: false, message: "רק מנהל המערכת יכול לערוך את רשימת הסוכנים הקבועה" } };
      }

      const body = json() || {};
      if (!Array.isArray(body.agents)) {
        return { status: 400, body: { ok: false, message: "מבנה רשימת הסוכנים אינו תקין" } };
      }

      const cleaned = [];
      const seenEmails = new Set();
      for (const raw of body.agents) {
        const name = String(raw?.name ?? "").trim();
        const email = String(raw?.email ?? "").trim().toLowerCase();
        if (!name && !email) continue;
        if (!name) {
          return { status: 400, body: { ok: false, message: `נא להזין שם סוכן עבור הכתובת ${email}` } };
        }
        if (!EMAIL_RE.test(email)) {
          return { status: 400, body: { ok: false, message: `כתובת אימייל לא תקינה עבור ${name}: ${email}` } };
        }
        if (seenEmails.has(email)) continue;
        seenEmails.add(email);
        const id = raw?.id && UUID_RE.test(String(raw.id)) ? String(raw.id) : crypto.randomUUID();
        cleaned.push({ id, name: name.slice(0, 120), email: email.slice(0, 254) });
        if (cleaned.length >= 40) break;
      }

      const stmts = [{ text: `DELETE FROM public.email_reply_agents`, params: [] }];
      cleaned.forEach((ag, idx) => {
        stmts.push({
          text: `INSERT INTO public.email_reply_agents (id, name, email, sort_order) VALUES ($1::uuid, $2, $3, $4)`,
          params: [ag.id, ag.name, ag.email, idx],
        });
      });

      if (typeof db.transaction === "function") {
        await db.transaction(stmts);
      } else {
        for (const st of stmts) await db.query(st.text, st.params);
      }

      return {
        status: 200,
        headers: { "cache-control": "no-store" },
        body: { ok: true, officeEmail: settings.email, agents: cleaned },
      };
    }

    return { status: 405, body: { ok: false, message: "שיטת בקשה אינה נתמכת" } };
  }

  // 2. שליחת הצעת מחיר / מסמך ללקוח במייל — יוצא מהמשרד + סוכן נבחר למענה ועותק גלוי
  const quoteSendMatch = method === "POST" ? path.match(/^\/api\/quotes\/([^/]+)\/send-email$/) : null;
  if (quoteSendMatch) {
    const quoteId = quoteSendMatch[1];
    const caller = await resolveAuthenticatedUser(headers, db);
    if (!caller.ok) {
      return { status: caller.status, body: { ok: false, message: caller.message } };
    }

    const canSendQuote =
      caller.isAdmin ||
      caller.hasPerm("quotes", "edit") ||
      caller.hasPerm("finance", "edit") ||
      caller.role === "sales" ||
      caller.role === "accounting";
    if (!canSendQuote) {
      return { status: 403, body: { ok: false, message: "אין לך הרשאה לשלוח הצעות מחיר ומסמכים במייל" } };
    }

    const body = json() || {};
    const to = String(body.to ?? "").trim().toLowerCase();
    if (!EMAIL_RE.test(to)) {
      return { status: 400, body: { ok: false, message: "כתובת האימייל של הלקוח אינה תקינה" } };
    }

    const quoteRows = await db.query(`SELECT * FROM public.quotes WHERE id::text = $1 LIMIT 1`, [quoteId]);
    const quote = quoteRows[0];
    if (!quote) {
      return { status: 404, body: { ok: false, message: "ההצעה לא נמצאה" } };
    }

    let selectedAgent = null;
    const replyAgentId = body.replyAgentId ? String(body.replyAgentId).trim() : "";
    if (replyAgentId) {
      await ensureReplyAgentsTable(db);
      const agRows = await db.query(
        `SELECT id::text AS id, name, email FROM public.email_reply_agents WHERE id::text = $1 LIMIT 1`,
        [replyAgentId],
      );
      if (agRows[0]) selectedAgent = agRows[0];
    }

    let pdfBuffer;
    let settings;
    let linkedEvent;
    try {
      ({ pdfBuffer, settings, linkedEvent } = await buildOfficialQuotePdf(db, quote));
    } catch (err) {
      console.error("[office-mail] buildOfficialQuotePdf failed:", err?.message || err);
      return { status: 500, body: { ok: false, message: "לא הצלחנו להפיק את קובץ ה-PDF של ההצעה" } };
    }

    const rawClient = String(quote.client_name || "").trim();
    const rawDate = String(quote.event_date || linkedEvent?.event_date || linkedEvent?.start_date || "").slice(0, 10);
    const formattedDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
      ? `${rawDate.slice(8, 10)}.${rawDate.slice(5, 7)}.${rawDate.slice(0, 4)}`
      : "";
    const rawVenue = String(quote.venue || linkedEvent?.venue || "").trim();
    const safeParts = [rawClient, formattedDate, rawVenue]
      .map((p) => p.replace(/[\\/:*?"<>|\u0000-\u001F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, " ").replace(/\s+/g, " ").trim())
      .filter(Boolean);
    const pdfFileName = `${safeParts.length ? safeParts.join(" ") : `הצעת-מחיר-${quote.quote_number}`}.pdf`;

    const officeEmail = settings.email || OFFICIAL_OFFICE_EMAIL;
    let baseCc = [];
    if (body.cc !== undefined) {
      if (!Array.isArray(body.cc)) {
        return { status: 400, body: { ok: false, message: "רשימת העותקים (CC) אינה תקינה" } };
      }
      for (const rawCc of body.cc) {
        const cleanCc = String(rawCc ?? "").trim().toLowerCase();
        if (cleanCc && !EMAIL_RE.test(cleanCc)) {
          return { status: 400, body: { ok: false, message: `כתובת אימייל לא תקינה ב-CC: ${cleanCc}` } };
        }
      }
      baseCc = sanitizeEmailList(body.cc, [to]);
    } else {
      baseCc = sanitizeEmailList(await readStoredQuoteCcEmails(db).catch(() => []), [to]);
    }

    const finalCc = sanitizeEmailList(
      [officeEmail, ...(selectedAgent ? [selectedAgent.email] : []), ...baseCc],
      [to],
    );
    const finalReplyTo = sanitizeEmailList([
      officeEmail,
      ...(selectedAgent ? [selectedAgent.email] : []),
    ]);

    const message = String(body.message ?? "").trim();
    const subject = `הצעת מחיר מס׳ ${quote.quote_number} — ${settings.company_name || "נס מולטימדיה"}`;
    const html = officeEmailShell({
      heading: `הצעת מחיר מס׳ ${escapeHtml(quote.quote_number)}`,
      settings,
      bodyHtml: `
        <p style="margin:0 0 12px;font-size:14px;line-height:1.7">שלום${quote.client_name ? ` ${escapeHtml(quote.client_name)}` : ""},</p>
        <p style="margin:0 0 12px;font-size:14px;line-height:1.7">מצורפת הצעת המחיר שלכם מטעם <strong>${escapeHtml(settings.company_name)}</strong> כקובץ PDF.</p>
        ${message ? `<p style="margin:0 0 12px;font-size:14px;line-height:1.7;white-space:pre-wrap">${escapeHtml(message)}</p>` : ""}
        ${selectedAgent ? `<p style="margin:12px 0 8px;font-size:13px;line-height:1.6;color:#374151">לכל שאלה או תיאום ניתן להשיב למייל זה (המענה יגיע למשרד ול<strong>${escapeHtml(selectedAgent.name)}</strong>).</p>` : ""}
        <p style="margin:0;font-size:12px;line-height:1.7;color:#6b7280">הקובץ המצורף: ${escapeHtml(pdfFileName)}</p>
      `,
    });

    const sent = await sendViaOfficeResend({
      env,
      settings,
      to: [to],
      cc: finalCc,
      replyTo: finalReplyTo,
      subject,
      html,
      attachments: [{ filename: pdfFileName, content: pdfBuffer.toString("base64") }],
    });

    if (!sent.ok) {
      return { status: sent.status || 503, body: { ok: false, error: sent.error, message: `שליחת ההצעה נכשלה: ${sent.message}` } };
    }

    await db
      .query(
        `UPDATE public.quotes
         SET last_sent_at = now(),
             last_sent_to = $1,
             status = CASE WHEN status = 'draft' THEN 'sent' ELSE status END
         WHERE id = $2`,
        [to, quote.id],
      )
      .catch(() => {});

    return {
      status: 200,
      body: {
        ok: true,
        to,
        cc: sent.cc,
        replyTo: sent.replyTo,
        replyAgent: selectedAgent,
      },
    };
  }

  // 3. שליחת הזמנת משתמש חדש למערכת — יוצא ממייל המשרד בלבד
  if (path === "/api/invites/send" && method === "POST") {
    const caller = await resolveAuthenticatedUser(headers, db);
    if (!caller.ok) return { status: caller.status, body: { ok: false, message: caller.message } };
    if (!caller.hasPerm("users", "edit")) {
      return { status: 403, body: { ok: false, message: "אין לך הרשאה לשלוח הזמנות משתמשים" } };
    }

    const body = json() || {};
    const inviteId = body.invite_id;
    if (!inviteId) return { status: 400, body: { ok: false, message: "חסר מזהה הזמנה" } };

    const rows = await db.query(`SELECT id, email, full_name, role, status FROM public.invites WHERE id = $1`, [inviteId]);
    const invite = rows[0];
    if (!invite) return { status: 404, body: { ok: false, message: "ההזמנה לא נמצאה" } };
    if (invite.status === "accepted") return { status: 409, body: { ok: false, message: "המשתמש כבר נרשם" } };

    const settings = await getOfficialCompanySettings(db);
    const link = `${url.origin}/login?invite=${encodeURIComponent(invite.email)}`;
    const html = officeEmailShell({
      heading: "הזמנה להצטרף למערכת",
      settings,
      bodyHtml: `
        <p style="margin:0 0 12px;font-size:14px;line-height:1.7">שלום${invite.full_name ? ` ${escapeHtml(invite.full_name)}` : ""},</p>
        <p style="margin:0 0 12px;font-size:14px;line-height:1.7">הוזמנת להצטרף למערכת ניהול ההפקות של <strong>${escapeHtml(settings.company_name)}</strong>.</p>
        <p style="margin:0 0 16px;font-size:14px;line-height:1.7">כדי להשלים את ההרשמה ולקבוע סיסמה, לחצו על הכפתור:</p>
        <p style="margin:0 0 16px"><a href="${link}" style="display:inline-block;background:#312e81;color:#ffffff;padding:12px 22px;border-radius:10px;text-decoration:none;font-size:14px;font-weight:bold">השלמת ההרשמה</a></p>
        <p style="margin:0;font-size:12px;line-height:1.7;color:#6b7280">התפקיד וההרשאות שהוגדרו עבורך יוחלו אוטומטית לאחר ההרשמה.</p>
      `,
    });

    const sent = await sendViaOfficeResend({
      env,
      settings,
      to: [invite.email],
      replyTo: [settings.email],
      subject: `הזמנה להצטרף ל${settings.company_name}`,
      html,
    });

    if (!sent.ok) {
      await db.query(`UPDATE public.invites SET last_send_error = $1 WHERE id = $2`, [String(sent.message).slice(0, 500), inviteId]).catch(() => {});
      return { status: sent.status || 503, body: { ok: false, error: sent.error, message: `שליחת ההזמנה נכשלה (${sent.message})` } };
    }

    await db.query(
      `UPDATE public.invites SET last_sent_at = now(), last_send_error = NULL, send_count = send_count + 1 WHERE id = $1`,
      [inviteId],
    );
    return { status: 200, body: { ok: true, id: inviteId, sent_at: new Date().toISOString() } };
  }

  // 4. שכחתי סיסמה — יוצא ממייל המשרד בלבד
  if (path === "/api/auth/forgot-password" && method === "POST") {
    const neutral = { ok: true, message: "אם הכתובת רשומה במערכת, נשלחה אליה סיסמה זמנית" };
    const body = json() || {};
    const email = String(body.email ?? "").trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return { status: 200, body: neutral };

    const now = Date.now();
    const last = forgotPasswordRate.get(email);
    if (last && now - last < 2 * 60_000) return { status: 200, body: neutral };
    forgotPasswordRate.set(email, now);

    try {
      const rows = await db.query(`SELECT id, email, full_name FROM public.profiles WHERE lower(email) = $1 LIMIT 1`, [email]);
      const profile = rows[0];
      if (!profile?.email) return { status: 200, body: neutral };

      const password = generateTempPassword();
      const hash = await hashPassword(password);
      if (!(await verifyPassword(password, hash))) return { status: 200, body: neutral };
      const written = await writeAccountPassword(db, profile.id, hash);
      if (!written.ok) return { status: 200, body: neutral };

      const settings = await getOfficialCompanySettings(db);
      const html = officeEmailShell({
        heading: "סיסמה זמנית חדשה",
        settings,
        bodyHtml: `
          <p style="margin:0 0 12px;font-size:14px;line-height:1.7">שלום${profile.full_name ? ` ${escapeHtml(profile.full_name)}` : ""},</p>
          <p style="margin:0 0 12px;font-size:14px;line-height:1.7">התקבלה בקשה לאיפוס הסיסמה לחשבון שלך במערכת "${escapeHtml(settings.company_name)}".</p>
          <p style="margin:0 0 8px;font-size:13px;color:#374151">הסיסמה הזמנית החדשה:</p>
          <p style="margin:0 0 16px;font-size:22px;font-weight:bold;letter-spacing:2px;background:#eef2ff;border:1px solid #c7d2fe;padding:12px 16px;border-radius:10px;text-align:center;color:#312e81" dir="ltr">${escapeHtml(password)}</p>
          <p style="margin:0 0 12px;font-size:14px;line-height:1.7">יש להתחבר עם כתובת המייל (<span dir="ltr">${escapeHtml(profile.email)}</span>) ועם הסיסמה הזמנית, ולהחליף אותה בהקדם.</p>
        `,
      });

      const sent = await sendViaOfficeResend({
        env,
        settings,
        to: [profile.email],
        replyTo: [settings.email],
        subject: `סיסמה זמנית חדשה — ${settings.company_name}`,
        html,
      });

      if (!sent.ok) {
        if (written.previousHash) {
          await writeAccountPassword(db, profile.id, written.previousHash).catch(() => {});
        }
        return { status: 200, body: neutral };
      }

      await db.query(`UPDATE public.profiles SET must_change_password = true WHERE id = $1`, [profile.id]).catch(() => {});
      return { status: 200, body: neutral };
    } catch {
      return { status: 200, body: neutral };
    }
  }

  // 5. שליחת סיסמה זמנית ע״י מנהל — יוצא ממייל המשרד בלבד
  if (path === "/api/admin/reset-password/email" && method === "POST") {
    const caller = await resolveAuthenticatedUser(headers, db);
    if (!caller.ok) return { status: caller.status, body: { ok: false, message: caller.message } };
    if (!caller.hasPerm("users", "edit")) {
      return { status: 403, body: { ok: false, message: "אין לך הרשאה לאפס סיסמאות" } };
    }

    const body = json() || {};
    const targetId = body.user_id;
    const password = typeof body.password === "string" ? body.password : "";
    if (!targetId || !password) {
      return { status: 400, body: { ok: false, message: "חסרים פרטים לשליחה" } };
    }

    const rows = await db.query(`SELECT email, full_name FROM public.profiles WHERE id = $1`, [targetId]);
    const target = rows[0];
    if (!target?.email) {
      return { status: 404, body: { ok: false, message: "לא נמצאה כתובת אימייל למשתמש" } };
    }

    const settings = await getOfficialCompanySettings(db);
    const html = officeEmailShell({
      heading: "סיסמה זמנית חדשה",
      settings,
      bodyHtml: `
        <p style="margin:0 0 12px;font-size:14px;line-height:1.7">שלום${target.full_name ? ` ${escapeHtml(target.full_name)}` : ""},</p>
        <p style="margin:0 0 12px;font-size:14px;line-height:1.7">המנהל איפס את הסיסמה לחשבון שלך במערכת "${escapeHtml(settings.company_name)}".</p>
        <p style="margin:0 0 8px;font-size:13px;color:#374151">הסיסמה הזמנית החדשה:</p>
        <p style="margin:0 0 16px;font-size:22px;font-weight:bold;letter-spacing:2px;background:#eef2ff;border:1px solid #c7d2fe;padding:12px 16px;border-radius:10px;text-align:center;color:#312e81" dir="ltr">${escapeHtml(password)}</p>
        <p style="margin:0 0 12px;font-size:14px;line-height:1.7">יש להתחבר עם כתובת המייל (<span dir="ltr">${escapeHtml(target.email)}</span>) ועם הסיסמה הזמנית, ולהחליף אותה בהקדם.</p>
      `,
    });

    const sent = await sendViaOfficeResend({
      env,
      settings,
      to: [target.email],
      replyTo: [settings.email],
      subject: `סיסמה זמנית חדשה — ${settings.company_name}`,
      html,
    });

    if (!sent.ok) {
      return { status: sent.status || 503, body: { ok: false, error: sent.error, message: `שליחת המייל נכשלה: ${sent.message}` } };
    }
    return { status: 200, body: { ok: true } };
  }

  // 6. בדיקת שליחת מייל — נשלח אל מייל המשרד הרשמי
  if (path === "/api/admin/email/test" && method === "POST") {
    const caller = await resolveAuthenticatedUser(headers, db);
    if (!caller.ok) return { status: caller.status, body: { ok: false, message: caller.message } };
    if (!caller.hasPerm("users", "edit")) {
      return { status: 403, body: { ok: false, message: "אין הרשאה לבצע בדיקת מייל" } };
    }

    const settings = await getOfficialCompanySettings(db);
    const html = officeEmailShell({
      heading: "בדיקת שליחת מייל רשמי",
      settings,
      bodyHtml: `
        <p style="margin:0 0 12px;font-size:14px;line-height:1.7">שלום,</p>
        <p style="margin:0 0 12px;font-size:14px;line-height:1.7">זהו מייל בדיקה רשמי ממערכת "${escapeHtml(settings.company_name)}".</p>
        <p style="margin:0;font-size:14px;line-height:1.7">כל המיילים היוצאים מוגדרים לצאת תחת מייל המשרד <strong dir="ltr">${escapeHtml(settings.email)}</strong> וטלפון המשרד <strong dir="ltr">${escapeHtml(settings.phone)}</strong>.</p>
      `,
    });

    const sent = await sendViaOfficeResend({
      env,
      settings,
      to: [settings.email],
      replyTo: [settings.email],
      subject: `בדיקת שליחת מייל — ${settings.company_name}`,
      html,
    });

    if (!sent.ok) {
      return { status: sent.status || 503, body: { ok: false, error: sent.error, message: `בדיקת השליחה נכשלה: ${sent.message}` } };
    }
    return { status: 200, body: { ok: true, to: settings.email } };
  }

  return null;
}
// END OF FILE - server/office-mail.mjs
