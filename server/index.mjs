import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import handler from "./routes.mjs";
import { handleWhatsappApi } from "./whatsapp.mjs";
import { handleEventReportApi } from "./event-report.mjs";
import { handleBackupApi } from "./backup.mjs";
import { handlePaperlessApi } from "./paperless.mjs";
import { handleAttendanceReceiptsApi } from "./attendance-receipts.mjs";
import {
  OFFICIAL_OFFICE_EMAIL,
  handleOfficeMailApi,
  injectWhatsappBadgeIntoQuotePdf,
  syncOfficialOfficeSettings,
} from "./office-mail.mjs";
import { initEntitySync } from "./entity-sync.mjs";
import { ensureQuoteConfidentialTables, handleQuoteConfidentialApi } from "./quote-confidential.mjs";
import {
  guardPaperlessTaxInvoice,
  handleAccountingHubApi,
  syncAccountingRolePermissions,
} from "./accounting-hub.mjs";

const directDataMod = await import("./direct-data.mjs").catch(() => null);

let pwaShiftsMod = null;
try {
  pwaShiftsMod = await import("./pwa-and-shifts.mjs");
} catch (err) {
  console.error("[server] failed to load ./pwa-and-shifts.mjs:", err);
  try {
    pwaShiftsMod = await import("../pwa-and-shifts.mjs");
  } catch (fallbackErr) {
    console.error("[server] failed to load ../pwa-and-shifts.mjs:", fallbackErr);
  }
}

// --- Built-in Owner-Only LED Sketch Robot Handler (Fast Bounded-Thinking + Auto-Discovery) ---
const LED_OWNER_EMAIL = "a0525092333@gmail.com";
const LED_MAX_RAW_BYTES = 10 * 1024 * 1024;
const LED_ALLOWED_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
let ledCachedRoute = null;

const LED_SYSTEM_PROMPT = `אתה מהנדס מסכי LED מומחה של חברת "נס מולטימדיה".
פענח את תמונת הסקיצה או שרטוט ה-PDF של מסכי הלדים והחזר אך ורק אובייקט JSON תקני (ללא טקסט חופשי וללא Markdown).

חוקי חישוב מהיר ומדויק (קריטי!):
1. אל תבזבז זמן על ספירת מאות משבצות אחת-אחת! חשב אלגברית לפי המידות הרשומות:
  - יחידת בסיס סטנדרטית היא 0.5x0.5 מטר: cols = widthM / 0.5, rows = heightM / 0.5, וכמות קוביות במלבן מלא = cols * rows (או שטח במ"ר כפול 4).
  - במסך עם פתח שער/קשת או מדרגות (כמו מסך שער עם בליטה או כנפי צד מדורגות): חשב אלגברית = (קוביות המלבן התוחם) פחות (מדרגות חסרות למעלה) פחות (פתח השער/הדלת בתחתית) ועוד (בליטות).
2. המרת סנטימטרים למטרים אוטומטית:
  - בשרטוטי במה המידות רשומות לעיתים בסנטימטרים ללא יחידה (למשל: 950, 300, 400, 200, 100). כל מידה >= 50 היא בסנטימטרים — חלק ב-100 להמרה למטרים (950 -> 9.5 מ', 300 -> 3.0 מ', 100 -> 1.0 מ').
3. הפרדת גופי מסך:
  - פצל כל גוף מסך מופרד פיזית לאיבר נפרד במערך screens (מסך מרכזי, מסך צד ימין, מסך צד שמאל, מסך שער, מסך גב מאחורי השער, סטריפים לכיכרות/במה). אם מצויר זוג כנפיים (ימין ושמאל), צור שורה נפרדת לכנף ימין ושורה נפרדת לכנף שמאל!
4. קוביות צורניות (בבסיס 0.5x0.5 מטר):
  - halfCircle ("חצי עיגול"): יחידה פינתית מעוגלת חיצונית (רבע עיגול במשבצת 0.5x0.5, למשל בפינת מדרגה מעוגלת בכנפי צד או בראש קשת). פינת מדרגה חיצונית מעוגלת של 0.5x0.5 היא 1 יח' halfCircle (ומופחתת ממניין ה-full50x50 באותה משבצת).
  - halfTriangle ("חצי משולש"): משולש ישר-זווית אלכסוני 45 מעלות.
  - corner90 ("זווית 90 מעלות"): קוביית פינה בכיפוף 90 מעלות.
  - full50x50: קובייה ריבועית מלאה רגילה 0.5x0.5 מטר.
  - full100x50: השאר 0 (אלא אם צוין במפורש קוביות חוץ 1.0x0.5 מטר).
5. הצלבת טבלה/מקרא מול השרטוט (קריטי לתפיסת טעויות!):
  - אם מופיעה בסקיצה טבלת מסכים (אורך, גובה, מ"ר, סה"כ) או מקרא כמויות, בדוק מתמטית שכל שורה מקיימת אורך * גובה = מ"ר ושסכום המ"ר תואם לשרטוט!
  - אם יש טעות בטבלה (למשל רשום מסך באורך 2 וגובה 3 אבל בעמודת מ"ר נרשם 2 במקום 6 מ"ר, או פער בין מקרא לציור), הזן בנתוני המסך את הגודל הפיזי האמיתי שבונים בשטח מהשרטוט (2x3 מ' = 24 קוביות) וכתוב התראה ברורה בעברית בשדה discrepancyWarning!
6. הצבה והערות:
  - מונח על במה/רצפה -> mounting: "stage". מרחף באוויר ללא תמיכה מלמטה -> mounting: "hanging".
  - אם רשום על מסך או סטריפ "התעגלות" / "התעקלות", ציין זאת ב-notesHe.

החזר בדיוק את מבנה ה-JSON הבא:
{
  "sketchType": "grid_cad | resolume_map | visualive_3d | stage_3d | other",
  "confidence": "high | medium | low",
  "suggestedSeries": "absen_26 | absen_39 | unilumin_39 | yestech_39",
  "summaryHe": "תיאור קצר בעברית של מה שזוהה בסקיצה",
  "legendTextFound": "ציטוט קצר של טבלת המסכים או המקרא שנמצא בסקיצה, או null",
  "discrepancyWarning": "התראה ברורה בעברית אם נמצאה טעות חישוב בטבלת הסקיצה או פער בין המקרא לשרטוט, או null אם הכל תואם",
  "screens": [
    {
      "name": "שם הגוף בעברית",
      "widthM": 5.0,
      "heightM": 3.0,
      "cols": 10,
      "rows": 6,
      "full50x50": 60,
      "full100x50": 0,
      "halfCircle": 0,
      "halfTriangle": 0,
      "corner90": 0,
      "mounting": "stage",
      "isSteppedOrShaped": false,
      "notesHe": ""
    }
  ]
}`;

function ledUserIdFromAuth(headers) {
  const auth = headers?.authorization || headers?.Authorization || "";
  const token = String(auth).replace(/^Bearer\s+/i, "").trim();
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return payload.sub || payload.user_id || payload.id || null;
  } catch {
    return null;
  }
}

async function verifyLedRobotOwner(headers, env, dbConn) {
  const auth = headers?.authorization || headers?.Authorization;
  if (!auth || !/^Bearer\s+\S+$/i.test(String(auth))) {
    return { ok: false, status: 401, error: "unauthorized", message: "נדרשת התחברות למערכת" };
  }
  const userId = ledUserIdFromAuth(headers);
  if (!userId) {
    return { ok: false, status: 401, error: "unauthorized", message: "אסימון התחברות לא תקין" };
  }
  const base = String(env.NEON_DATA_API_URL || env.VITE_NEON_DATA_API_URL || "").replace(/\/+$/, "");
  if (!base) {
    return { ok: false, status: 503, error: "auth_unavailable", message: "שירות אימות ההרשאות אינו זמין" };
  }
  try {
    const rpcRes = await fetch(`${base}/rpc/is_super_admin`, {
      method: "POST",
      headers: { authorization: auth, "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(10000),
    });
    if (rpcRes.status === 401) {
      return { ok: false, status: 401, error: "unauthorized", message: "פג תוקף החיבור — התחבר מחדש" };
    }
    if (!rpcRes.ok) {
      return { ok: false, status: 503, error: "auth_unavailable", message: "לא ניתן לאמת הרשאת בעלים כרגע" };
    }
    const rawRpc = await rpcRes.json();
    const isSuper =
      rawRpc === true ||
      rawRpc?.is_super_admin === true ||
      (Array.isArray(rawRpc) && rawRpc[0]?.is_super_admin === true);
    if (!isSuper) {
      return { ok: false, status: 403, error: "owner_only", message: "כלי זה פתוח לבעל החשבון בלבד" };
    }
  } catch (err) {
    console.error("[led-robot] Neon RPC auth failed:", err?.message || err);
    return { ok: false, status: 503, error: "auth_unavailable", message: "שגיאה באימות מול שרת ההרשאות" };
  }
  try {
    const resDb = await dbConn.query(
      `SELECT id, email, is_active FROM public.profiles WHERE id::text = $1 LIMIT 1`,
      [userId],
    );
    const rows = Array.isArray(resDb) ? resDb : Array.isArray(resDb?.rows) ? resDb.rows : [];
    const prof = rows[0];
    const email = String(prof?.email || "").trim().toLowerCase();
    if (!prof || prof.is_active === false || email !== LED_OWNER_EMAIL) {
      return { ok: false, status: 403, error: "owner_only", message: "הגישה לרובוט הלדים מוגבלת לחשבון הבעלים בלבד" };
    }
    return { ok: true, userId, email };
  } catch (err) {
    console.error("[led-robot] DB profile check failed:", err?.message || err);
    return { ok: false, status: 503, error: "server", message: "שגיאה בבדיקת פרופיל המשתמש" };
  }
}

function sanitizeLedDecoded(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rawScreens = Array.isArray(raw.screens) ? raw.screens : [];
  if (!rawScreens.length || rawScreens.length > 24) return null;
  const allowedSeries = new Set(["absen_26", "absen_39", "unilumin_39", "yestech_39"]);
  let suggestedSeries = allowedSeries.has(raw.suggestedSeries) ? raw.suggestedSeries : "absen_39";
  const clampInt = (v, max = 3000) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));
  const clampDim = (v, max = 80) => {
    let n = Number(v) || 0;
    if (n >= 50) n = n / 100;
    return Math.max(0.5, Math.min(max, Math.round(n * 2) / 2));
  };

  const screens = rawScreens.map((s, idx) => {
    const halfCircle = clampInt(s?.halfCircle, 200);
    const halfTriangle = clampInt(s?.halfTriangle, 200);
    const corner90 = clampInt(s?.corner90, 200);
    const full100x50 = clampInt(s?.full100x50, 1500);
    let full50x50 = clampInt(s?.full50x50, 3000);
    const widthM = clampDim(s?.widthM || (Number(s?.cols) || 2) * 0.5);
    const heightM = clampDim(s?.heightM || (Number(s?.rows) || 2) * 0.5);
    const cols = Math.max(1, Math.round(widthM / 0.5));
    const rows = Math.max(1, Math.round(heightM / 0.5));
    if (full50x50 === 0 && full100x50 === 0 && halfCircle === 0 && halfTriangle === 0 && corner90 === 0) {
      full50x50 = cols * rows;
    }
    const hasShapes = halfCircle > 0 || halfTriangle > 0 || corner90 > 0;
    if (hasShapes) suggestedSeries = "yestech_39";
    return {
      name: String(s?.name || `מסך ${idx + 1}`).slice(0, 80).trim() || `מסך ${idx + 1}`,
      widthM,
      heightM,
      cols,
      rows,
      full50x50,
      full100x50,
      halfCircle,
      halfTriangle,
      corner90,
      mounting: s?.mounting === "hanging" ? "hanging" : "stage",
      isSteppedOrShaped: Boolean(s?.isSteppedOrShaped || hasShapes || full50x50 !== cols * rows),
      notesHe: s?.notesHe ? String(s.notesHe).slice(0, 240).trim() : "",
    };
  });

  return {
    sketchType: String(raw.sketchType || "other").slice(0, 40),
    confidence: ["high", "medium", "low"].includes(raw.confidence) ? raw.confidence : "medium",
    suggestedSeries,
    summaryHe: String(raw.summaryHe || "").slice(0, 500).trim(),
    legendTextFound: raw.legendTextFound ? String(raw.legendTextFound).slice(0, 400).trim() : null,
    discrepancyWarning: raw.discrepancyWarning ? String(raw.discrepancyWarning).slice(0, 500).trim() : null,
    screens,
  };
}

function cleanModelId(m) {
  return String(m || "")
    .trim()
    .replace(/^models\//i, "")
    .replace(/^publishers\/google\/models\//i, "");
}

function scoreDiscoveredModel(id, preferred) {
  const low = id.toLowerCase();
  if (!low.startsWith("gemini-")) return -1;
  for (const skip of [
    "embedding",
    "imagen",
    "image",
    "veo",
    "tts",
    "aqa",
    "transcribe",
    "audio",
    "live",
    "thinking",
    "computer-use",
    "robotics",
    "deep-research",
    "learnlm",
    "bison",
    "1.0",
    "1.5",
    "2.0-flash-exp",
  ]) {
    if (low.includes(skip)) return -1;
  }
  if (low === "gemini-2.5-flash") return 9800;
  if (preferred && low === preferred.toLowerCase()) return 9600;
  if (low === "gemini-3-flash-preview" || low === "gemini-3.0-flash") return 9400;
  if (low === "gemini-2.5-flash-lite") return 9200;
  if (low === "gemini-flash-latest") return 9000;
  let score = 100;
  if (low.includes("flash") && !low.includes("lite")) score += 500;
  else if (low.includes("flash-lite")) score += 420;
  else if (low.includes("pro")) score += 150;
  if (!low.includes("preview") && !low.includes("exp")) score += 120;
  const verMatch = /gemini-(\d+(?:\.\d+)?)/.exec(low);
  if (verMatch) score += Math.round(parseFloat(verMatch[1]) * 80);
  return score;
}

async function discoverGeminiModels(apiKey, preferredModel) {
  const authVariants = apiKey.startsWith("AQ.") ? ["x-goog-api-key", "bearer"] : ["x-goog-api-key"];
  for (const authMode of authVariants) {
    try {
      const headers = authMode === "bearer" ? { Authorization: `Bearer ${apiKey}` } : { "x-goog-api-key": apiKey };
      const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=100", {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        continue;
      }
      const data = await res.json().catch(() => null);
      const list = Array.isArray(data?.models) ? data.models : [];
      const ranked = list
        .filter((m) => Array.isArray(m?.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
        .map((m) => cleanModelId(m.name))
        .map((id) => ({ id, score: scoreDiscoveredModel(id, preferredModel) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .map((x) => x.id);
      if (ranked.length > 0) {
        return { ok: true, authMode, models: ranked.slice(0, 4) };
      }
    } catch {
      /* continue */
    }
  }
  return { ok: false, authMode: "x-goog-api-key", models: [] };
}

function buildGenerateRequest({ endpointKind, authMode, model, apiKey }) {
  const encodedModel = encodeURIComponent(model);
  if (endpointKind === "vertex_v1" || endpointKind === "vertex_v1beta1") {
    const ver = endpointKind === "vertex_v1" ? "v1" : "v1beta1";
    const url = `https://aiplatform.googleapis.com/${ver}/publishers/google/models/${encodedModel}:generateContent?key=${encodeURIComponent(apiKey)}`;
    return { url, headers: { "content-type": "application/json" } };
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodedModel}:generateContent`;
  const headers =
    authMode === "bearer"
      ? { "content-type": "application/json", Authorization: `Bearer ${apiKey}` }
      : { "content-type": "application/json", "x-goog-api-key": apiKey };
  return { url, headers };
}

function makeGeminiPayload({ promptText, mime, base64Data, model, capMode }) {
  const low = String(model || "").toLowerCase();
  const generationConfig = {
    temperature: 0.1,
    responseMimeType: "application/json",
    maxOutputTokens: 16384,
  };
  if (capMode === "capped") {
    if (low.startsWith("gemini-3")) {
      generationConfig.thinkingConfig = { thinkingLevel: "LOW" };
    } else if (low.includes("2.5-") || low.includes("flash-latest")) {
      generationConfig.thinkingConfig = { thinkingBudget: low.includes("lite") ? 0 : 1024 };
    }
  }
  return JSON.stringify({
    contents: [{ role: "user", parts: [{ text: promptText }, { inlineData: { mimeType: mime, data: base64Data } }] }],
    generationConfig,
  });
}

async function readGoogleErrorSummary(res) {
  try {
    const txt = await res.text();
    if (!txt) return `HTTP ${res.status}`;
    const parsed = JSON.parse(txt);
    const msg = parsed?.error?.message || parsed?.message || txt;
    return String(msg).slice(0, 220);
  } catch {
    return `HTTP ${res.status}`;
  }
}

async function builtinHandleLedRobotRoute({ method, path: routePath, headers, rawBody, json, env, db: dbConn }) {
  const reply = (status, body) => ({ status, body, headers: { "Cache-Control": "no-store" } });

  if (routePath === "/api/led-robot/ping" && method === "GET") {
    const owner = await verifyLedRobotOwner(headers, env, dbConn);
    if (!owner.ok) return reply(owner.status, { ok: false, error: owner.error, message: owner.message });
    return reply(200, {
      ok: true,
      ownerEmail: owner.email,
      geminiConfigured: Boolean(String(env.GEMINI_API_KEY || "").trim()),
      configuredModel: cleanModelId(env.GEMINI_LED_MODEL || env.GEMINI_MODEL || "") || "auto",
    });
  }

  if (routePath === "/api/led-robot/decode") {
    if (method !== "POST") {
      return {
        status: 405,
        body: { ok: false, error: "method_not_allowed", message: "שיטת הבקשה אינה נתמכת" },
        headers: { "Cache-Control": "no-store", Allow: "POST" },
      };
    }
    const owner = await verifyLedRobotOwner(headers, env, dbConn);
    if (!owner.ok) return reply(owner.status, { ok: false, error: owner.error, message: owner.message });

    const apiKey = String(env.GEMINI_API_KEY || "").trim();
    if (!apiKey) {
      return reply(503, {
        ok: false,
        error: "missing_gemini_key",
        message: "חסר משתנה סביבה GEMINI_API_KEY בשרת Render — יש להגדירו כדי להפעיל פענוח תמונות ו-PDF",
      });
    }
    if (rawBody && Buffer.byteLength(rawBody) > LED_MAX_RAW_BYTES) {
      return reply(413, { ok: false, error: "file_too_large", message: "הקובץ גדול מדי (מקסימום 7MB)" });
    }

    let body = {};
    try {
      body = typeof json === "function" ? await json() : json || {};
    } catch {
      return reply(400, { ok: false, error: "invalid_json", message: "בקשה לא תקינה" });
    }

    let mime = String(body?.mime || "").trim().toLowerCase();
    let base64Data = String(body?.data || "").trim();
    const dataUrlMatch = /^data:([^;]+);base64,(.+)$/i.exec(base64Data);
    if (dataUrlMatch) {
      if (!mime) mime = dataUrlMatch[1].trim().toLowerCase();
      base64Data = dataUrlMatch[2].trim();
    }
    if (mime === "image/jpg") mime = "image/jpeg";
    base64Data = base64Data.replace(/\s+/g, "");

    if (!LED_ALLOWED_MIMES.has(mime)) {
      return reply(400, {
        ok: false,
        error: "unsupported_mime",
        message: "סוג הקובץ אינו נתמך — יש להעלות תמונה (JPG / PNG / WEBP) או קובץ PDF",
      });
    }
    if (!base64Data || base64Data.length < 32) {
      return reply(400, { ok: false, error: "empty_file", message: "לא התקבל תוכן קובץ לפענוח" });
    }

    const requestStartMs = Date.now();
    const TOTAL_BUDGET_MS = 92000;
    const preferredModel = cleanModelId(env.GEMINI_LED_MODEL || env.GEMINI_MODEL || "");
    const cacheKey = `${apiKey.slice(0, 12)}:${apiKey.length}:${preferredModel}`;

    const attempts = [];
    if (ledCachedRoute && ledCachedRoute.cacheKey === cacheKey) {
      attempts.push(ledCachedRoute);
    }

    const discovery = await discoverGeminiModels(apiKey, preferredModel);
    if (discovery.ok) {
      for (const m of discovery.models) {
        attempts.push({ cacheKey, endpointKind: "generativelanguage", authMode: discovery.authMode, model: m, useThinkingCap: true });
      }
    }

    const fastFallbackModels = [
      "gemini-2.5-flash",
      "gemini-2.5-flash-lite",
      "gemini-3-flash-preview",
      preferredModel,
      "gemini-flash-latest",
    ].filter((m, i, arr) => Boolean(m) && arr.indexOf(m) === i);

    if (apiKey.startsWith("AQ.")) {
      for (const m of fastFallbackModels) {
        attempts.push({ cacheKey, endpointKind: "vertex_v1beta1", authMode: "query_key", model: m, useThinkingCap: true });
      }
      for (const m of fastFallbackModels) {
        attempts.push({ cacheKey, endpointKind: "vertex_v1", authMode: "query_key", model: m, useThinkingCap: false });
      }
      if (!discovery.ok) {
        for (const m of fastFallbackModels) {
          attempts.push({ cacheKey, endpointKind: "generativelanguage", authMode: "x-goog-api-key", model: m, useThinkingCap: true });
        }
      }
    } else if (!discovery.ok) {
      for (const m of fastFallbackModels) {
        attempts.push({ cacheKey, endpointKind: "generativelanguage", authMode: "x-goog-api-key", model: m, useThinkingCap: true });
      }
    }

    const seenAttempts = new Set();
    const uniqueAttempts = attempts.filter((a) => {
      const k = `${a.endpointKind}|${a.authMode}|${a.model}`;
      if (seenAttempts.has(k)) return false;
      seenAttempts.add(k);
      return true;
    });

    const promptText = body?.hint
      ? `${LED_SYSTEM_PROMPT}\n\nהנחיה נוספת מהמשתמש עבור סקיצה זו: ${String(body.hint).slice(0, 400)}`
      : LED_SYSTEM_PROMPT;

    const deadAuthEndpoints = new Set();
    const diagnostics = [];
    let lastError = "לא התקבלה תשובה תקינה ממנוע ה-AI";

    for (let idx = 0; idx < uniqueAttempts.length; idx++) {
      const attempt = uniqueAttempts[idx];
      const elapsedMs = Date.now() - requestStartMs;
      const remainingMs = TOTAL_BUDGET_MS - elapsedMs;
      if (remainingMs < 6000) break;

      const epKey = `${attempt.endpointKind}|${attempt.authMode}`;
      if (deadAuthEndpoints.has(epKey)) continue;

      const hasMoreFallbacks = idx < uniqueAttempts.length - 1;
      const perAttemptTimeoutMs = hasMoreFallbacks
        ? Math.min(30000, remainingMs - 6000)
        : Math.min(55000, remainingMs - 1500);

      const capModes = attempt.useThinkingCap ? ["capped", "none"] : ["none"];

      for (const capMode of capModes) {
        try {
          const reqSpec = buildGenerateRequest({
            endpointKind: attempt.endpointKind,
            authMode: attempt.authMode,
            model: attempt.model,
            apiKey,
          });
          const bodyStr = makeGeminiPayload({
            promptText,
            mime,
            base64Data,
            model: attempt.model,
            capMode,
          });

          const aiRes = await fetch(reqSpec.url, {
            method: "POST",
            signal: AbortSignal.timeout(Math.max(6000, perAttemptTimeoutMs)),
            headers: reqSpec.headers,
            body: bodyStr,
          });

          if (aiRes.status === 429) {
            await aiRes.body?.cancel().catch(() => {});
            return reply(429, { ok: false, error: "decode_failed", message: "עומס רגעי במנוע ה-AI (429) — נסה שוב בעוד מספר שניות" });
          }

          if (!aiRes.ok) {
            const detail = await readGoogleErrorSummary(aiRes);
            if (aiRes.status === 400 && capMode === "capped" && /thinking/i.test(detail)) {
              continue;
            }
            if (diagnostics.length < 3) {
              diagnostics.push(`${attempt.endpointKind}/${attempt.model} (${aiRes.status}): ${detail}`);
            }
            if (aiRes.status === 401 || aiRes.status === 403) {
              deadAuthEndpoints.add(epKey);
            }
            if (ledCachedRoute && ledCachedRoute.model === attempt.model && ledCachedRoute.endpointKind === attempt.endpointKind) {
              ledCachedRoute = null;
            }
            break;
          }

          const payload = await aiRes.json();
          const parts = Array.isArray(payload?.candidates?.[0]?.content?.parts)
            ? payload.candidates[0].content.parts.filter((p) => p?.thought !== true && typeof p?.text === "string")
            : [];
          const rawText = parts.map((p) => p.text).join("\n").trim();
          if (!rawText) {
            lastError = `תשובה ריקה ממודל ${attempt.model}`;
            break;
          }
          const cleaned = rawText.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
          let parsed;
          try {
            parsed = JSON.parse(cleaned);
          } catch {
            const fIdx = cleaned.indexOf("{");
            const lIdx = cleaned.lastIndexOf("}");
            if (fIdx !== -1 && lIdx > fIdx) parsed = JSON.parse(cleaned.slice(fIdx, lIdx + 1));
            else throw new Error("תשובת ה-AI אינה בפורמט JSON תקין");
          }
          const sanitized = sanitizeLedDecoded(parsed);
          if (!sanitized) {
            lastError = "לא זוהו גופי מסך תקינים בסקיצה — נסה צילום חד יותר או הזן מידות ידנית";
            break;
          }

          ledCachedRoute = { ...attempt, useThinkingCap: capMode === "capped" };
          console.log(`[led-robot] decoded in ${Date.now() - requestStartMs}ms via ${attempt.endpointKind}/${attempt.model}`);
          return reply(200, {
            ok: true,
            modelUsed: `${attempt.model} (${attempt.endpointKind})`,
            decoded: sanitized,
          });
        } catch (err) {
          if (err?.name === "AbortError" || err?.name === "TimeoutError") {
            diagnostics.push(`${attempt.endpointKind}/${attempt.model}: חרג מ-${Math.round(perAttemptTimeoutMs / 1000)} שניות`);
            if (ledCachedRoute && ledCachedRoute.model === attempt.model) ledCachedRoute = null;
            break;
          }
          lastError = err?.message || "שגיאה בפענוח תשובת ה-AI";
          break;
        }
      }
    }

    return reply(422, {
      ok: false,
      error: "decode_failed",
      message: diagnostics.length > 0 ? `לא התקבלה תשובה בזמן — ${diagnostics.join(" | ")}` : lastError,
    });
  }

  return null;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.resolve(rootDir, "dist");

for (const envFile of [".env.local", ".env"]) {
  const fullPath = path.join(rootDir, envFile);
  if (fs.existsSync(fullPath)) {
    const lines = fs.readFileSync(fullPath, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, "");
      if (!(key in process.env)) process.env[key] = val;
    }
  }
}

process.env.NEON_DATA_API_URL = process.env.NEON_DATA_API_URL || process.env.VITE_NEON_DATA_API_URL || "";
process.env.INVITE_FROM_EMAIL = OFFICIAL_OFFICE_EMAIL;

for (const oid of [1082, 1083]) {
  pg.types.setTypeParser(oid, (val) => val);
}

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

const db = {
  async query(text, params = []) {
    const res = await pool.query(text, params);
    return res.rows;
  },
  async transaction(statements) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const results = [];
      for (const stmt of statements) {
        const res = await client.query(stmt.text, stmt.params ?? []);
        results.push(res.rows);
      }
      await client.query("COMMIT");
      return results;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  },
};

void syncOfficialOfficeSettings(db);
void initEntitySync(db);
void syncAccountingRolePermissions(db);
void ensureQuoteConfidentialTables(db).catch((err) =>
  console.error("[quote-confidential] table init warning:", err?.message || err),
);
if (pwaShiftsMod?.ensureCrewExpensesTable) {
  void pwaShiftsMod.ensureCrewExpensesTable(db);
}

const sseClients = new Set();
let liveSyncSeq = 1;
let lastSyncPayload = { seq: liveSyncSeq, scopes: ["all"], senderId: "boot", ts: Date.now() };

function broadcastLiveSync(scopes, senderId) {
  liveSyncSeq += 1;
  const cleanScopes = Array.isArray(scopes) && scopes.length
    ? scopes.map((s) => String(s || "all").slice(0, 32)).slice(0, 12)
    : ["all"];
  lastSyncPayload = {
    seq: liveSyncSeq,
    scopes: cleanScopes,
    senderId: String(senderId || "").slice(0, 64),
    ts: Date.now(),
  };
  const frame = `data: ${JSON.stringify(lastSyncPayload)}\n\n`;
  for (const clientRes of sseClients) {
    try {
      clientRes.write(frame);
    } catch {
      sseClients.delete(clientRes);
    }
  }
}

setInterval(() => {
  if (!sseClients.size) return;
  for (const clientRes of sseClients) {
    try {
      clientRes.write(`: ping ${Date.now()}\n\n`);
    } catch {
      sseClients.delete(clientRes);
    }
  }
}, 20_000).unref();

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || "application/octet-stream";
}

const server = http.createServer(async (req, res) => {
  const proto = req.headers["x-forwarded-proto"] || "http";
  const host = req.headers.host || "localhost:3000";
  const url = new URL(req.url || "/", `${proto}://${host}`);

  if (req.method === "GET" && pwaShiftsMod?.handlePwaStaticAsset?.(url.pathname, res)) {
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/live-sync/stream") {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write(`data: ${JSON.stringify({ type: "hello", seq: liveSyncSeq, ts: Date.now() })}\n\n`);
    sseClients.add(res);
    req.on("close", () => {
      sseClients.delete(res);
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/live-sync/state") {
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(JSON.stringify(lastSyncPayload));
    return;
  }

  if (url.pathname.startsWith("/api/")) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks);
    const json = () => (rawBody.length ? JSON.parse(rawBody.toString("utf8")) : {});

    if (req.method === "POST" && url.pathname === "/api/live-sync/notify") {
      let body = {};
      try { body = json() || {}; } catch { body = {}; }
      if (
        directDataMod?.invalidateDirectDataCallerCache &&
        Array.isArray(body.scopes) &&
        (body.scopes.includes("users") || body.scopes.includes("crew") || body.scopes.includes("all"))
      ) {
        directDataMod.invalidateDirectDataCallerCache();
      }
      broadcastLiveSync(body.scopes, body.senderId);
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: true, seq: liveSyncSeq }));
      return;
    }

    const reqCtx = {
      method: req.method || "GET",
      path: url.pathname,
      url,
      headers: req.headers,
      rawBody,
      json,
      env: process.env,
      db,
      pool,
    };

    const eventReportMatch = req.method === "GET" ? url.pathname.match(/^\/api\/events\/([^/]+)\/report$/) : null;

    let result;
    try {
      const accountingHubRes = await handleAccountingHubApi(reqCtx);
      if (accountingHubRes) {
        result = accountingHubRes;
      } else {
        const confidentialRes = await handleQuoteConfidentialApi(reqCtx);
        if (confidentialRes) {
          result = confidentialRes;
        } else {
          const officeMailRes = await handleOfficeMailApi(reqCtx);
          if (officeMailRes) {
            result = officeMailRes;
          } else if (url.pathname.startsWith("/api/led-robot/")) {
            result = (await builtinHandleLedRobotRoute(reqCtx)) || {
              status: 404,
              body: { ok: false, error: "not_found", message: "נתיב רובוט הלדים לא נמצא" },
            };
          } else if (
            pwaShiftsMod?.handlePwaAndShiftsApi &&
            (url.pathname.startsWith("/api/crew-mobile/") ||
              url.pathname.startsWith("/api/shifts/") ||
              url.pathname.startsWith("/api/time-entries/"))
          ) {
            const pwaRes = await pwaShiftsMod.handlePwaAndShiftsApi(reqCtx);
            result = pwaRes || (await handler(reqCtx));
          } else if (url.pathname.startsWith("/api/direct-data/")) {
            result = directDataMod?.handleDirectDataApi
              ? await directDataMod.handleDirectDataApi(reqCtx)
              : { status: 404, body: { ok: false, fallback: true, message: "Direct data gateway not installed" } };
          } else if (url.pathname.startsWith("/api/attendance/receipts")) {
            result = await handleAttendanceReceiptsApi(reqCtx);
          } else if (eventReportMatch) {
            result = await handleEventReportApi({ headers: req.headers, env: process.env, db, id: eventReportMatch[1] });
          } else if (url.pathname.startsWith("/api/backup/")) {
            result = await handleBackupApi({ ...reqCtx, fallbackHandler: handler, reqCtx });
          } else if (url.pathname.startsWith("/api/paperless/")) {
            const taxIdBlock =
              req.method === "POST" && url.pathname === "/api/paperless/issue"
                ? await guardPaperlessTaxInvoice(reqCtx)
                : null;
            result = taxIdBlock || (await handlePaperlessApi(reqCtx));
          } else if (url.pathname.startsWith("/api/whatsapp/")) {
            result = await handleWhatsappApi(reqCtx);
            if (
              url.pathname.startsWith("/api/whatsapp/doc/") &&
              Buffer.isBuffer(result?.body) &&
              String(result?.headers?.["content-type"] || "").includes("application/pdf")
            ) {
              result = { ...result, body: injectWhatsappBadgeIntoQuotePdf(result.body) };
            }
          } else {
            result = await handler(reqCtx);
          }
        }
      }
    } catch (err) {
      console.error("[server] unhandled error", url.pathname, err);
      result = { status: 500, body: { ok: false, error: "server", message: err?.message || "שגיאת שרת פנימית" } };
    }

    if (
      directDataMod?.invalidateDirectDataCallerCache &&
      req.method === "POST" &&
      (result.status || 200) < 400 &&
      url.pathname === "/api/users/permission-reset"
    ) {
      directDataMod.invalidateDirectDataCallerCache();
    }
    if (req.method === "POST" && (result.status || 200) < 400 && url.pathname.startsWith("/api/whatsapp/send")) {
      broadcastLiveSync(["office"], "server-wa");
    }
    if (req.method === "POST" && (result.status || 200) < 400 && url.pathname === "/api/quotes/save") {
      broadcastLiveSync(["quotes", "events", "clients", "office"], "server-quote");
    }
    if (req.method === "POST" && (result.status || 200) < 400 && url.pathname === "/api/paperless/issue") {
      broadcastLiveSync(["quotes", "events", "finance"], "server-paperless");
    }
    if (req.method === "POST" && (result.status || 200) < 400 && /^\/api\/quotes\/[^/]+\/confidential$/.test(url.pathname)) {
      broadcastLiveSync(["quotes", "events", "finance"], "server-confidential");
    }
    if (
      (result.status || 200) < 400 &&
      ((req.method === "DELETE" && /^\/api\/(?:shifts|time-entries)\/[^/]+$/.test(url.pathname)) ||
        (req.method === "POST" &&
          (url.pathname.startsWith("/api/crew-mobile/") ||
            /^\/api\/(?:shifts|time-entries)\/[^/]+\/delete$/.test(url.pathname))))
    ) {
      broadcastLiveSync(["attendance", "crew"], "server-shifts");
    }

    const outHeaders = { ...(result.headers || {}) };
    const isRaw = typeof result.body === "string" || Buffer.isBuffer(result.body);
    if (!outHeaders["content-type"] && !outHeaders["Content-Type"]) {
      outHeaders["content-type"] = "application/json; charset=utf-8";
    }
    res.writeHead(result.status || 200, outHeaders);
    res.end(isRaw ? result.body : JSON.stringify(result.body ?? {}));
    return;
  }

  let filePath = path.join(distDir, url.pathname === "/" ? "index.html" : url.pathname);
  if (!filePath.startsWith(distDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(distDir, "index.html");
  }
  if (!fs.existsSync(filePath)) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Build dist/ not found. Run pnpm build first.");
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { "content-type": MIME_TYPES[ext] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
});

const port = Number(process.env.PORT || 3000);
server.listen(port, () => {
  console.log(`Nes Multimedia server running on port ${port}`);
});
// END OF FILE - server/index.mjs
