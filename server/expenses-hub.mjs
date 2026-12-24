import crypto from "node:crypto";
import fs from "node:fs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_KEY_RE = /^\d{4}-\d{2}$/;

let expensesTablesReady = false;
let cachedGeminiModels = { list: null, fetchedAt: 0 };

const GEMINI_INLINE_MIMES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
]);

const VALID_COST_GROUPS = ["event_direct", "payroll", "overhead", "capex"];
const VALID_VAT_MODES = ["standard", "exempt", "custom"];
const VALID_DOC_KINDS = ["tax_invoice", "proforma"];
const VALID_MINIMUM_TYPES = ["none", "hours", "amount"];
const VALID_PAYMENT_METHODS = [
  "bank_transfer",
  "credit_card",
  "bit_paybox",
  "check",
  "direct_debit",
  "cash",
  "offset",
  "other",
];
const VALID_PAYMENT_STATUSES = ["paid", "pending", "scheduled"];

const EXPENSE_CATEGORIES_CATALOG = [
  {
    key: "subcontractors",
    cost_group: "event_direct",
    subcategories: [
      "קבלן משנה באירוע",
      "השכרת ציוד חסר (Subhire)",
      "גנרטור חיצוני",
      "עמלת מפיק",
      "הובלה חיצונית לאירוע",
    ],
  },
  {
    key: "employees",
    cost_group: "payroll",
    subcategories: [
      "שכר תלוש ועלות מעסיק",
      "פרילנסר טכנאי (חשבונית)",
      "החזר הוצאות עובד בשטח",
      "ביטוח לאומי ופנסיה",
      "בגדי עבודה וציוד מיגון",
    ],
  },
  {
    key: "vehicles",
    cost_group: "overhead",
    subcategories: [
      "דלק וטעינה",
      "מוסך, צמיגים וטיפולים",
      "ביטוח חובה ומקיף",
      "רישוי וטסט",
      "כבישי אגרה וחניה",
      "שטיפה ואביזרי רכב",
      "קנסות ודוחות",
    ],
  },
  {
    key: "food",
    cost_group: "overhead",
    subcategories: [
      "ארוחות צוות ואש״ל",
      "אוכל לצוות בהקמה/אירוע",
      "כיבוד ושתייה למחסן/משרד",
      "פגישות לקוחות",
    ],
  },
  {
    key: "warehouse_office",
    cost_group: "overhead",
    subcategories: [
      "שכירות מחסן ומשרד",
      "חשמל, מים וארנונה",
      "מתכלים למחסן (גאפה, כבלים, מחברים)",
      "מעבדה ותיקוני ציוד",
      "תוכנות, ענן ותקשורת",
      "רו״ח, ייעוץ משפטי וביטוח עסק",
      "ניקיון וציוד משרדי",
    ],
  },
  {
    key: "equipment_capex",
    cost_group: "capex",
    subcategories: [
      "מסכי לד ופרוססורים",
      "מערכות הגברה וסאונד",
      "תאורה ופנסים",
      "במות, טראסים וקייסים",
      "מחשבים וציוד שידור",
      "רכישת רכב / משאית",
    ],
  },
  {
    key: "finance_tax",
    cost_group: "capex",
    subcategories: [
      "עמלות בנק ואשראי",
      "החזר הלוואה / ליסינג",
      "תשלום מע״מ",
      "מקדמות מס הכנסה",
    ],
  },
  {
    key: "general",
    cost_group: "overhead",
    subcategories: ["הוצאה כללית", "פרסום ושיווק", "מתנות ואירוח", "שונות"],
  },
];

const DEFAULT_AUTO_RULES = [
  {
    keyword: "פז",
    vendor_display: "פז חברת נפט",
    cost_group: "overhead",
    category: "vehicles",
    subcategory: "דלק וטעינה",
    vat_mode: "standard",
    requires_invoice: true,
  },
  {
    keyword: "סונול",
    vendor_display: "סונול",
    cost_group: "overhead",
    category: "vehicles",
    subcategory: "דלק וטעינה",
    vat_mode: "standard",
    requires_invoice: true,
  },
  {
    keyword: "דלק מנטה",
    vendor_display: "דלק",
    cost_group: "overhead",
    category: "vehicles",
    subcategory: "דלק וטעינה",
    vat_mode: "standard",
    requires_invoice: true,
  },
  {
    keyword: "דור אלון",
    vendor_display: "דור אלון",
    cost_group: "overhead",
    category: "vehicles",
    subcategory: "דלק וטעינה",
    vat_mode: "standard",
    requires_invoice: true,
  },
  {
    keyword: "טסלה",
    vendor_display: "Tesla Supercharger",
    cost_group: "overhead",
    category: "vehicles",
    subcategory: "דלק וטעינה",
    vat_mode: "standard",
    requires_invoice: true,
  },
  {
    keyword: "כביש 6",
    vendor_display: "כביש 6 — דרך ארץ",
    cost_group: "overhead",
    category: "vehicles",
    subcategory: "כבישי אגרה וחניה",
    vat_mode: "standard",
    requires_invoice: true,
  },
  {
    keyword: "פנגו",
    vendor_display: "פנגו חניה",
    cost_group: "overhead",
    category: "vehicles",
    subcategory: "כבישי אגרה וחניה",
    vat_mode: "standard",
    requires_invoice: true,
  },
  {
    keyword: "סלופארק",
    vendor_display: "סלופארק",
    cost_group: "overhead",
    category: "vehicles",
    subcategory: "כבישי אגרה וחניה",
    vat_mode: "standard",
    requires_invoice: true,
  },
  {
    keyword: "וולט",
    vendor_display: "Wolt — אוכל לצוות",
    cost_group: "overhead",
    category: "food",
    subcategory: "ארוחות צוות ואש״ל",
    vat_mode: "standard",
    requires_invoice: true,
  },
  {
    keyword: "wolt",
    vendor_display: "Wolt — אוכל לצוות",
    cost_group: "overhead",
    category: "food",
    subcategory: "ארוחות צוות ואש״ל",
    vat_mode: "standard",
    requires_invoice: true,
  },
  {
    keyword: "חברת החשמל",
    vendor_display: "חברת החשמל",
    cost_group: "overhead",
    category: "warehouse_office",
    subcategory: "חשמל, מים וארנונה",
    vat_mode: "standard",
    requires_invoice: true,
  },
  {
    keyword: "הגיחון",
    vendor_display: "חברת הגיחון — מים",
    cost_group: "overhead",
    category: "warehouse_office",
    subcategory: "חשמל, מים וארנונה",
    vat_mode: "standard",
    requires_invoice: true,
  },
  {
    keyword: "עיריית ירושלים",
    vendor_display: "עיריית ירושלים — ארנונה",
    cost_group: "overhead",
    category: "warehouse_office",
    subcategory: "חשמל, מים וארנונה",
    vat_mode: "exempt",
    requires_invoice: false,
  },
  {
    keyword: "ביטוח לאומי",
    vendor_display: "המוסד לביטוח לאומי",
    cost_group: "payroll",
    category: "employees",
    subcategory: "ביטוח לאומי ופנסיה",
    vat_mode: "exempt",
    requires_invoice: false,
  },
  {
    keyword: "עמלת פעולה",
    vendor_display: "עמלות בנק",
    cost_group: "capex",
    category: "finance_tax",
    subcategory: "עמלות בנק ואשראי",
    vat_mode: "exempt",
    requires_invoice: false,
  },
  {
    keyword: "דמי ניהול חשבון",
    vendor_display: "עמלות בנק",
    cost_group: "capex",
    category: "finance_tax",
    subcategory: "עמלות בנק ואשראי",
    vat_mode: "exempt",
    requires_invoice: false,
  },
];

function resolveGeminiApiKey(env) {
  const direct =
    env?.GEMINI_API_KEY ||
    process.env.GEMINI_API_KEY ||
    env?.GOOGLE_GEMINI_API_KEY ||
    process.env.GOOGLE_GEMINI_API_KEY ||
    "";
  if (String(direct).trim()) return String(direct).trim();

  try {
    const raw = fs.readFileSync(".env", "utf8");
    const m = /^\s*GEMINI_API_KEY\s*=\s*["']?([^"'\r\n#]+)["']?/m.exec(raw);
    if (m?.[1]) return m[1].trim();
  } catch {
    /* ignore */
  }
  return "";
}

async function discoverGeminiModels(apiKey) {
  const preferredEnvModel = String(process.env.GEMINI_MODEL || "").trim().replace(/^models\//, "");
  const now = Date.now();

  if (cachedGeminiModels.list?.length && now - cachedGeminiModels.fetchedAt < 30 * 60_000) {
    return preferredEnvModel
      ? Array.from(new Set([preferredEnvModel, ...cachedGeminiModels.list]))
      : cachedGeminiModels.list;
  }

  const fallbackDefaults = [
    "gemini-2.5-flash",
    "gemini-flash-latest",
    "gemini-2.5-flash-lite",
    "gemini-2.5-pro",
  ];

  try {
    const listUrl = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(listUrl, { signal: AbortSignal.timeout(10_000) });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      const rawModels = Array.isArray(data?.models) ? data.models : [];
      const scored = [];

      for (const m of rawModels) {
        const methods = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
        if (!methods.includes("generateContent")) continue;

        const id = String(m?.name || "").replace(/^models\//, "").trim();
        if (!id.startsWith("gemini-")) continue;
        if (id.startsWith("gemini-1.")) continue;
        if (/tts|imagen|veo|embedding|aqa|robotics|computer-use|learnlm|audio|-image|image-generation/i.test(id)) {
          continue;
        }

        let score = 40;
        if (id === "gemini-2.5-flash") score = 100;
        else if (/^gemini-3(\.\d+)?-flash/.test(id) && !id.includes("lite")) score = 96;
        else if (id === "gemini-flash-latest") score = 92;
        else if (/^gemini-2\.5-flash/.test(id) && !id.includes("lite")) score = 88;
        else if (/^gemini-.*-flash/.test(id) && !id.includes("lite") && !id.startsWith("gemini-2.0")) score = 84;
        else if (/^gemini-2\.5-flash-lite/.test(id) || /^gemini-3.*-flash-lite/.test(id)) score = 78;
        else if (id === "gemini-2.5-pro" || /^gemini-3(\.\d+)?-pro/.test(id) || id === "gemini-pro-latest") score = 74;
        else if (id.startsWith("gemini-2.0-flash")) score = 50;

        scored.push({ id, score });
      }

      scored.sort((a, b) => b.score - a.score);
      const topList = Array.from(new Set(scored.map((s) => s.id))).slice(0, 5);
      if (topList.length > 0) {
        cachedGeminiModels = { list: topList, fetchedAt: now };
        return preferredEnvModel ? Array.from(new Set([preferredEnvModel, ...topList])) : topList;
      }
    }
  } catch {
    /* ignore and use fallbackDefaults */
  }

  return preferredEnvModel ? Array.from(new Set([preferredEnvModel, ...fallbackDefaults])) : fallbackDefaults;
}

function toUuidOrNull(val) {
  const clean = String(val ?? "").trim();
  return UUID_RE.test(clean) ? clean : null;
}

function toDateOrNull(val) {
  if (!val) return null;
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, "0");
    const d = String(val.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  const raw = String(val).trim();
  const s = raw.slice(0, 10);
  if (ISO_DATE_RE.test(s)) return s;

  const il = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/.exec(raw);
  if (il) {
    const d = il[1].padStart(2, "0");
    const m = il[2].padStart(2, "0");
    let y = il[3];
    if (y.length === 2) y = Number(y) > 70 ? `19${y}` : `20${y}`;
    const candidate = `${y}-${m}-${d}`;
    if (ISO_DATE_RE.test(candidate) && Number(m) >= 1 && Number(m) <= 12 && Number(d) >= 1 && Number(d) <= 31) {
      return candidate;
    }
  }
  return null;
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function currentMonthKey() {
  return new Date().toISOString().slice(0, 7);
}

function toMoney(val) {
  if (typeof val === "string") {
    let cleaned = val.replace(/[₪$€£,\s]/g, "").trim();
    if (cleaned.endsWith("-")) cleaned = `-${cleaned.slice(0, -1)}`;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : 0;
  }
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

function normalizeMinimumType(val, minHours, minPay) {
  if (VALID_MINIMUM_TYPES.includes(val)) return val;
  if (Number(minHours) > 0) return "hours";
  if (Number(minPay) > 0) return "amount";
  return "none";
}

function computeDailyFloorServer(minType, hourlyRate, minDailyHours, minDailyPay) {
  const rate = Math.max(0, Number(hourlyRate) || 0);
  if (minType === "hours") {
    const hrs = Math.max(0, Number(minDailyHours) || 0);
    return rate > 0 ? Math.round(hrs * rate * 100) / 100 : 0;
  }
  if (minType === "amount") {
    return Math.max(0, Number(minDailyPay) || 0);
  }
  return 0;
}

function computeVatBreakdown({
  amountGross,
  amountNet,
  inputMode = "gross",
  vatMode = "standard",
  vatRate = 18,
  customVatAmount = 0,
}) {
  const mode = VALID_VAT_MODES.includes(vatMode) ? vatMode : "standard";
  const rate = mode === "exempt" ? 0 : Math.max(0, Number(vatRate) || 18);

  if (mode === "exempt" || rate === 0) {
    const gross = Math.max(0, toMoney(inputMode === "net" ? amountNet : amountGross));
    return { vatMode: "exempt", vatRate: 0, amountNet: gross, vatAmount: 0, amountGross: gross };
  }

  if (mode === "custom") {
    const gross = Math.max(0, toMoney(amountGross));
    const vat = Math.min(gross, Math.max(0, toMoney(customVatAmount)));
    const net = toMoney(gross - vat);
    return { vatMode: "custom", vatRate: rate, amountNet: net, vatAmount: vat, amountGross: gross };
  }

  if (inputMode === "net") {
    const net = Math.max(0, toMoney(amountNet));
    const gross = toMoney(net * (1 + rate / 100));
    const vat = toMoney(gross - net);
    return { vatMode: "standard", vatRate: rate, amountNet: net, vatAmount: vat, amountGross: gross };
  }

  const gross = Math.max(0, toMoney(amountGross));
  const net = toMoney(gross / (1 + rate / 100));
  const vat = toMoney(gross - net);
  return { vatMode: "standard", vatRate: rate, amountNet: net, vatAmount: vat, amountGross: gross };
}

function buildImportHash({ date, description, amount, reference }) {
  const raw = [
    String(date || "").trim(),
    String(description || "").trim().toLowerCase().replace(/\s+/g, " "),
    toMoney(amount).toFixed(2),
    String(reference || "").trim().toLowerCase(),
  ].join("|");
  return crypto.createHash("sha1").update(raw).digest("hex");
}

function calcEntryMinutesServer(workDateStr, startTime, endTime, breakMinutes, note) {
  if (!startTime || !endTime) return 0;
  const parseHm = (t) => {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(t || "").trim());
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
  };
  const sMin = parseHm(startTime);
  const eMin = parseHm(endTime);
  if (sMin === null || eMin === null) return 0;

  let dayDiff = 0;
  const endTag = /\[(?:end|end_date|עד)[:=]\s*(\d{4}-\d{2}-\d{2})\]/i.exec(String(note || ""));
  if (endTag && workDateStr && ISO_DATE_RE.test(workDateStr)) {
    const d1 = Date.parse(`${workDateStr}T00:00:00Z`);
    const d2 = Date.parse(`${endTag[1]}T00:00:00Z`);
    if (Number.isFinite(d1) && Number.isFinite(d2) && d2 >= d1) {
      dayDiff = Math.round((d2 - d1) / 86_400_000);
    }
  }

  let total = eMin + dayDiff * 1440 - sMin;
  if (total < 0) total += 1440;
  const brk = Math.max(0, Math.round(Number(breakMinutes) || 0));
  return Math.max(0, total - brk);
}

function extractPlateDigitsCandidates(text) {
  const out = new Set();
  if (!text) return out;
  const dashed = /\b(\d{2,3})-(\d{2,3})-(\d{2,3})\b/g;
  let m;
  while ((m = dashed.exec(text)) !== null) {
    const digits = `${m[1]}${m[2]}${m[3]}`;
    if (digits.length === 7 || digits.length === 8) out.add(digits);
  }
  const plain = /\b(\d{7,8})\b/g;
  while ((m = plain.exec(text)) !== null) {
    out.add(m[1]);
  }
  return out;
}

function matchVehicleFromTextOrPlate(vehicles, plateHint, combinedText) {
  if (!Array.isArray(vehicles) || !vehicles.length) return null;
  const cleanHintDigits = String(plateHint ?? "").replace(/\D/g, "");
  const textPlates = extractPlateDigitsCandidates(`${plateHint || ""} ${combinedText || ""}`);

  for (const v of vehicles) {
    const vText = `${v.name || ""} ${v.notes || ""}`;
    const vPlates = extractPlateDigitsCandidates(vText);
    if (cleanHintDigits.length >= 7 && vPlates.has(cleanHintDigits)) {
      return v.id;
    }
    for (const p of vPlates) {
      if (textPlates.has(p)) return v.id;
    }
  }
  return null;
}

function parseJsonFromModelText(rawText) {
  const trimmed = String(rawText ?? "").trim();
  if (!trimmed) return null;
  const stripped = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    return JSON.parse(stripped);
  } catch {
    const firstBrace = stripped.indexOf("{");
    const lastBrace = stripped.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(stripped.slice(firstBrace, lastBrace + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function parseDataUrlInlinePart(dataUrl) {
  const m = /^data:([^;]+);base64,(.+)$/s.exec(String(dataUrl ?? "").trim());
  if (!m) return null;
  let mime = m[1].trim().toLowerCase();
  if (mime === "image/jpg") mime = "image/jpeg";
  if (!GEMINI_INLINE_MIMES.has(mime)) return null;
  const b64 = m[2].replace(/\s+/g, "");
  if (!b64) return null;
  return { inlineData: { mimeType: mime, data: b64 } };
}

async function sendGeminiGenerateRequest({ apiKey, modelName, parts, genConfig }) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(45_000),
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: genConfig,
    }),
  });

  if (!res.ok) {
    const errTxt = await res.text().catch(() => "");
    return { ok: false, status: res.status, errorText: errTxt };
  }

  const payload = await res.json().catch(() => null);
  const textOut =
    payload?.candidates?.[0]?.content?.parts
      ?.map((p) => (typeof p?.text === "string" ? p.text : ""))
      .join("\n") || "";
  const parsed = parseJsonFromModelText(textOut);
  if (parsed && typeof parsed === "object") {
    return { ok: true, parsed };
  }
  return { ok: false, status: 200, errorText: "תשובת המודל לא הכילה JSON תקין" };
}

async function callGeminiInvoiceExtractor({
  apiKey,
  aiImages,
  mimeType,
  base64Data,
  fileName,
  extractedText,
  ownCompanyName,
  ownTaxId,
  vehicles,
}) {
  const catalogDescription = EXPENSE_CATEGORIES_CATALOG.map(
    (c) =>
      `- category: "${c.key}" (default cost_group: "${c.cost_group}") -> subcategories: [${c.subcategories
        .map((s) => `"${s}"`)
        .join(", ")}]`,
  ).join("\n");

  const vehiclesDescription = vehicles.length
    ? vehicles.map((v) => `- id: "${v.id}", name: "${v.name}"${v.notes ? `, notes: "${v.notes}"` : ""}`).join("\n")
    : "אין רכבים מוגדרים";

  const buyerWarning = [
    "חשוב מאוד — הפרד בין הספק המנפיק לבין הלקוח/הרוכש:",
    `1. החברה שלנו (הלקוח שלה הופקה החשבונית, מופיעה לרוב אחרי 'לכבוד') היא: "${ownCompanyName || "נס מולטימדיה"}" / "נס סגא לדים ומולטימדיה בע״מ" / "נס סגה לדים" / "נס מולטימדיה" / "N&S Multimedia"${ownTaxId ? ` (ח.פ./ע.מ. שלנו: ${ownTaxId})` : ""}. לעולם אל תרשום את החברה שלנו או את הח.פ. שלנו בתור הספק!`,
    "2. שים לב לרפורמת 'חשבוניות ישראל': בחשבוניות מופיע לעיתים 'מספר הקצאה' (9 ספרות מרשות המסים). אל תבלבל בין מספר הקצאה לבין ח.פ./ע.מ. של הספק! ח.פ. של חברה בישראל מתחיל לרוב ב-51 או 52 (או עוסק מורשה בן 9 ספרות ליד הכיתוב ע.מ. / עוסק מורשה / ח.פ. בראש או בתחתית המסמך).",
    "3. לעולם אל תעתיק מילים גנריות משם הקובץ כמו 'הדפסת חשבונית מרכזת' לתוך vendor_name. חלץ את שם החברה/הספק האמיתי מהמסמך עצמו.",
  ].join("\n");

  const prompt = `אתה רואה חשבון ומערכת OCR מומחית לחשבוניות מס, חשבוניות מס קבלה, חשבונות עסקה, תעודות משלוח וקבלות בישראל עבור חברת הפקות מולטימדיה, הגברה, תאורה ומסכי לד.
קרא ביסודיות את המסמך המצורף וחלץ את כל הנתונים לאובייקט JSON תקני בלבד.

${buyerWarning}

שם הקובץ המקורי: "${fileName || "invoice"}"
${extractedText ? `טקסט שחולץ מהקובץ (שים לב: בקובצי PDF בעברית ייתכן שחלק מהטקסט מופיע בסדר תווים ויזואלי הפוך, הסתמך בראש ובראשונה על תמונות העמודים אם מצורפות):\n"""\n${String(extractedText).slice(0, 7500)}\n"""\n` : ""}

רשימת הקטגוריות ותתי-הקטגוריות המותרות בלבד:
${catalogDescription}

רשימת רכבי החברה (לשיוך אוטומטי אם מופיע מספר רישוי של רכב בחשבונית דלק, מוסך, כביש 6, חניה או ביטוח):
${vehiclesDescription}

החזר אובייקט JSON בלבד במבנה המדויק הבא:
{
  "doc_kind": "tax_invoice או proforma",
  "payment_status": "paid או pending",
  "vendor_name": "שם הספק / בית העסק המנפיק בלבד",
  "vendor_tax_id": "מספר ח.פ. או עוסק מורשה בן 9 ספרות של הספק בלבד (ללא מספר הקצאה וללא הח.פ. שלנו)",
  "invoice_number": "מספר המסמך / החשבונית / חשבון העסקה בלבד (לדוגמה SI266020039 או 20358)",
  "expense_date": "תאריך הפקת המסמך בפורמט YYYY-MM-DD",
  "charge_date": "תאריך לתשלום / תאריך ערך / חיוב בפורמט YYYY-MM-DD אם מופיע, אחרת זהה ל-expense_date",
  "currency": "ILS או USD או EUR",
  "original_foreign_amount": 0,
  "amount_gross": 0,
  "amount_net": 0,
  "vat_amount": 0,
  "vat_rate": 18,
  "vat_mode": "standard או exempt או custom",
  "category": "אחד ממפתחות הקטגוריה ברשימה למעלה",
  "subcategory": "אחת מתתי-הקטגוריות המתאימות ביותר מתוך הרשימה למעלה",
  "cost_group": "event_direct או payroll או overhead או capex",
  "payment_method": "credit_card או bank_transfer או bit_paybox או direct_debit או check או cash או offset או other",
  "payment_ref": "4 ספרות אחרונות של כרטיס אשראי או מספר צ׳ק אם מצוינים במסמך, אחרת מחרוזת ריקה",
  "vehicle_plate": "מספר רישוי רכב אם מופיע במסמך, אחרת מחרוזת ריקה",
  "vehicle_id": "ה-id של הרכב המתאים מרשימת רכבי החברה אם זוהה, אחרת מחרוזת ריקה",
  "description": "פירוט קצר וברור בעברית של מה נרכש או השירות במסמך (עד 140 תווים)"
}

כללים קריטיים להבחנה בין מסמך ששולם למסמך שטרם שולם (doc_kind + payment_status):
1. אם כותרת המסמך היא 'חשבון עסקה', 'דרישת תשלום', 'תעודת משלוח', 'הזמנת עבודה', 'הצעת מחיר' או 'Proforma Invoice' (לפני הפקת חשבונית מס):
   הגדר חובה: doc_kind="proforma" וגם payment_status="pending".
2. אם המסמך הוא 'חשבונית מס קבלה', 'קבלה', או שמופיע בו פירוט תקבול/תשלום שבוצע בפועל (כמו 4 ספרות כרטיס אשראי, שובר אשראי, אישור העברה, מזומן, צ׳ק או כיתוב מפורש 'שולם'):
   הגדר: doc_kind="tax_invoice" וגם payment_status="paid".
3. אם המסמך הוא 'חשבונית מס' בלבד (ללא המילה 'קבלה' וללא פירוט תשלום שבוצע), או שמופיע בו 'לתשלום עד...', 'תנאי תשלום: שוטף...', 'טרם שולם', 'יתרה לתשלום':
   הגדר: doc_kind="tax_invoice" וגם payment_status="pending".

כללים קריטיים לסכומים ומע״מ:
1. בחשבונית מרכזת או מרובת שורות — קח תמיד את הסכום המסכם הסופי של המסמך כולו ('סה"כ לתשלום' / 'סה"כ כולל מע"מ').
2. amount_gross הוא הסכום הסופי כולל מע״מ (בשקלים). amount_net הוא הסכום לפני מע״מ, ו-vat_amount הוא סכום המע״מ בשקלים.
3. אם המע״מ הוא 0 (עוסק פטור, אילת, ביטוח, אגרה, ארנונה, או חו״ל במט״ח ללא מע״מ ישראלי), הגדר vat_mode="exempt", vat_rate=0, vat_amount=0, ו-amount_net שווה ל-amount_gross.
4. אם יש מע״מ רגיל (18% או 17%), הגדר vat_mode="standard". אם יש מע״מ חלקי, הגדר vat_mode="custom".`;

  const mediaParts = [];
  if (Array.isArray(aiImages) && aiImages.length > 0) {
    for (const imgUrl of aiImages.slice(0, 4)) {
      const part = parseDataUrlInlinePart(imgUrl);
      if (part) mediaParts.push(part);
    }
  }
  if (mediaParts.length === 0 && base64Data && mimeType) {
    const cleanMime = mimeType === "image/jpg" ? "image/jpeg" : mimeType;
    if (GEMINI_INLINE_MIMES.has(cleanMime)) {
      mediaParts.push({
        inlineData: {
          mimeType: cleanMime,
          data: base64Data,
        },
      });
    }
  }

  const modelsToTry = await discoverGeminiModels(apiKey);
  const errorsLog = [];

  for (const modelName of modelsToTry) {
    try {
      const primaryConfig = {
        temperature: 0.1,
        responseMimeType: "application/json",
      };
      if (modelName.startsWith("gemini-2.5-flash")) {
        primaryConfig.thinkingConfig = { thinkingBudget: 0 };
      }

      const fullParts = [...mediaParts, { text: prompt }];
      let attempt = await sendGeminiGenerateRequest({
        apiKey,
        modelName,
        parts: fullParts,
        genConfig: primaryConfig,
      });

      if (attempt.ok) {
        return { ok: true, model: modelName, parsed: attempt.parsed };
      }

      if (attempt.status === 400) {
        attempt = await sendGeminiGenerateRequest({
          apiKey,
          modelName,
          parts: fullParts,
          genConfig: { temperature: 0.1 },
        });
        if (attempt.ok) {
          return { ok: true, model: modelName, parsed: attempt.parsed };
        }

        if (mediaParts.length > 0 && extractedText && extractedText.length >= 20) {
          attempt = await sendGeminiGenerateRequest({
            apiKey,
            modelName,
            parts: [{ text: prompt }],
            genConfig: { temperature: 0.1, responseMimeType: "application/json" },
          });
          if (attempt.ok) {
            return { ok: true, model: modelName, parsed: attempt.parsed };
          }
        }
      }

      errorsLog.push(`${modelName} (HTTP ${attempt.status}): ${String(attempt.errorText || "").slice(0, 140)}`);

      if (attempt.status === 401 || attempt.status === 403) break;
    } catch (err) {
      errorsLog.push(`${modelName}: ${err?.message || "שגיאת תקשורת"}`);
    }
  }

  return {
    ok: false,
    error: errorsLog[0] || "לא הצלחנו לפענח את המסמך מול שירות ה-AI",
  };
}

function cleanGenericInvoiceFilename(fileName) {
  let s = String(fileName || "")
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ");
  s = s
    .replace(/\b(?:SI|INV|REC|DOC|חש|קבלה|מס)\s*\d{4,14}\b/gi, "")
    .replace(/הדפסת|חשבונית|חשבון|עסקה|מרכזת|מס|קבלה|מקור|העתק|חתומה|דיגיטלית|ממוחשבת|invoice|proforma|receipt|scan|whatsapp|image|img/gi, " ")
    .replace(/\b\d{4,14}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s.length >= 2 ? s.slice(0, 60) : "";
}

function fallbackRegexExtract({ extractedText, fileName, ownTaxId }) {
  const fullText = String(extractedText || "");
  const combined = `${fullText}\n${fileName || ""}`;

  const isProforma = /חשבון\s*עסקה|דרישת\s*תשלום|תעודת\s*משלוח|עסקה\s*מס|proforma/i.test(combined);
  const hasReceipt = /קבלה|שובר\s*אשראי|אישור\s*תשלום|paid|receipt/i.test(combined);
  const docKind = isProforma ? "proforma" : "tax_invoice";
  const paymentStatus = isProforma ? "pending" : hasReceipt ? "paid" : "pending";

  let vendorTaxId = "";
  const companyIdRegex = /\b(5[125678]\d{7})\b/g;
  let tm;
  while ((tm = companyIdRegex.exec(fullText)) !== null) {
    if (!ownTaxId || tm[1] !== ownTaxId) {
      vendorTaxId = tm[1];
      break;
    }
  }

  let invoiceNumber = "";
  const fileInvCode = /\b(SI\d{6,12}|INV[-_]?\d{4,12})\b/i.exec(combined);
  if (fileInvCode) {
    invoiceNumber = fileInvCode[1].toUpperCase();
  } else {
    const invMatch =
      /(?:חשבונית\s*(?:מס|מרכזת)?(?:\s*\/?\s*קבלה)?|חשבון\s*עסקה|מספר\s*מסמך|קבלה\s*מס['׳]?|invoice\s*(?:no|number|#)?)\s*[:#-]?\s*([A-Za-z]{0,4}\d{3,12})/i.exec(
        fullText,
      );
    if (invMatch) invoiceNumber = invMatch[1];
  }

  let expenseDate = todayIso();
  const ilDate = /\b(\d{1,2})[./-](\d{1,2})[./-](202\d)\b/.exec(combined);
  if (ilDate) {
    const cand = toDateOrNull(`${ilDate[1]}/${ilDate[2]}/${ilDate[3]}`);
    if (cand) expenseDate = cand;
  } else {
    const isoDate = /\b(202\d-\d{2}-\d{2})\b/.exec(combined);
    if (isoDate) expenseDate = isoDate[1];
  }

  let amountGross = 0;
  const totalRegex =
    /(?:סה"?כ\s*לתשלום|סה"?כ\s*כולל\s*מע"?מ|סך\s*הכל\s*לתשלום|כ"?הס|total\s*(?:due|amount)?)\s*[:₪$]?\s*([\d,]+\.\d{2}|[\d,]{2,8})/gi;
  let m;
  while ((m = totalRegex.exec(fullText)) !== null) {
    const val = toMoney(m[1]);
    if (val > amountGross && val < 2_000_000) amountGross = val;
  }
  if (amountGross === 0) {
    const decimalMatches = /\b(\d{1,3}(?:,\d{3})*\.\d{2})\b/g;
    while ((m = decimalMatches.exec(fullText)) !== null) {
      const val = toMoney(m[1]);
      if (val > amountGross && val < 500_000) amountGross = val;
    }
  }

  const cleanVendorFromFile = cleanGenericInvoiceFilename(fileName);

  return {
    doc_kind: docKind,
    payment_status: paymentStatus,
    vendor_name: cleanVendorFromFile,
    vendor_tax_id: vendorTaxId,
    invoice_number: invoiceNumber,
    expense_date: expenseDate,
    charge_date: expenseDate,
    currency: "ILS",
    amount_gross: amountGross,
    amount_net: 0,
    vat_amount: 0,
    vat_rate: 18,
    vat_mode: "standard",
    category: "warehouse_office",
    subcategory: "מתכלים למחסן (גאפה, כבלים, מחברים)",
    cost_group: "overhead",
    payment_method: paymentStatus === "paid" ? "credit_card" : "offset",
    payment_ref: "",
    vehicle_plate: "",
    vehicle_id: "",
    description: "",
  };
}

export async function ensureExpensesHubTables(db) {
  if (expensesTablesReady || !db?.query) return;

  await db.query(`
    ALTER TABLE IF EXISTS public.profiles
      ADD COLUMN IF NOT EXISTS minimum_type text DEFAULT 'none',
      ADD COLUMN IF NOT EXISTS min_daily_hours numeric(6, 2),
      ADD COLUMN IF NOT EXISTS min_daily_pay numeric(10, 2);
    ALTER TABLE IF EXISTS public.crew_members
      ADD COLUMN IF NOT EXISTS minimum_type text DEFAULT 'none',
      ADD COLUMN IF NOT EXISTS min_daily_hours numeric(6, 2),
      ADD COLUMN IF NOT EXISTS min_daily_pay numeric(10, 2);

    CREATE TABLE IF NOT EXISTS public.accounting_expenses (
      id uuid PRIMARY KEY,
      expense_date date NOT NULL,
      charge_date date,
      vendor_name text NOT NULL,
      vendor_tax_id text,
      description text,
      cost_group text NOT NULL DEFAULT 'overhead',
      category text NOT NULL DEFAULT 'general',
      subcategory text,
      doc_kind text NOT NULL DEFAULT 'tax_invoice',
      vat_mode text NOT NULL DEFAULT 'standard',
      vat_rate numeric(5, 2) NOT NULL DEFAULT 18,
      amount_net numeric(12, 2) NOT NULL DEFAULT 0,
      vat_amount numeric(12, 2) NOT NULL DEFAULT 0,
      amount_gross numeric(12, 2) NOT NULL DEFAULT 0,
      payment_method text NOT NULL DEFAULT 'bank_transfer',
      payment_ref text,
      invoice_number text,
      payment_status text NOT NULL DEFAULT 'paid',
      has_invoice_file boolean NOT NULL DEFAULT false,
      requires_invoice boolean NOT NULL DEFAULT true,
      bank_reconciled boolean NOT NULL DEFAULT false,
      bank_statement_ref text,
      sent_to_cpa boolean NOT NULL DEFAULT false,
      event_id uuid,
      vehicle_id uuid,
      crew_member_id uuid,
      user_id text,
      subcontractor_assignment_id uuid,
      legacy_finance_entry_id uuid,
      payroll_month text,
      source_type text NOT NULL DEFAULT 'manual',
      import_hash text,
      notes text,
      created_by text,
      created_by_name text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.accounting_expenses
      ADD COLUMN IF NOT EXISTS charge_date date,
      ADD COLUMN IF NOT EXISTS vendor_tax_id text,
      ADD COLUMN IF NOT EXISTS description text,
      ADD COLUMN IF NOT EXISTS cost_group text NOT NULL DEFAULT 'overhead',
      ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'general',
      ADD COLUMN IF NOT EXISTS subcategory text,
      ADD COLUMN IF NOT EXISTS doc_kind text NOT NULL DEFAULT 'tax_invoice',
      ADD COLUMN IF NOT EXISTS vat_mode text NOT NULL DEFAULT 'standard',
      ADD COLUMN IF NOT EXISTS vat_rate numeric(5, 2) NOT NULL DEFAULT 18,
      ADD COLUMN IF NOT EXISTS amount_net numeric(12, 2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS vat_amount numeric(12, 2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS amount_gross numeric(12, 2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'bank_transfer',
      ADD COLUMN IF NOT EXISTS payment_ref text,
      ADD COLUMN IF NOT EXISTS invoice_number text,
      ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'paid',
      ADD COLUMN IF NOT EXISTS has_invoice_file boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS requires_invoice boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS bank_reconciled boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS bank_statement_ref text,
      ADD COLUMN IF NOT EXISTS sent_to_cpa boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS event_id uuid,
      ADD COLUMN IF NOT EXISTS vehicle_id uuid,
      ADD COLUMN IF NOT EXISTS crew_member_id uuid,
      ADD COLUMN IF NOT EXISTS user_id text,
      ADD COLUMN IF NOT EXISTS subcontractor_assignment_id uuid,
      ADD COLUMN IF NOT EXISTS legacy_finance_entry_id uuid,
      ADD COLUMN IF NOT EXISTS payroll_month text,
      ADD COLUMN IF NOT EXISTS source_type text NOT NULL DEFAULT 'manual',
      ADD COLUMN IF NOT EXISTS import_hash text,
      ADD COLUMN IF NOT EXISTS notes text,
      ADD COLUMN IF NOT EXISTS created_by text,
      ADD COLUMN IF NOT EXISTS created_by_name text,
      ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

    CREATE INDEX IF NOT EXISTS idx_acc_expenses_date
      ON public.accounting_expenses (expense_date DESC);
    CREATE INDEX IF NOT EXISTS idx_acc_expenses_sub_assign
      ON public.accounting_expenses (subcontractor_assignment_id);
    CREATE INDEX IF NOT EXISTS idx_acc_expenses_import_hash
      ON public.accounting_expenses (import_hash);
    ALTER TABLE public.accounting_expenses ENABLE ROW LEVEL SECURITY;

    CREATE TABLE IF NOT EXISTS public.accounting_expense_files (
      id uuid PRIMARY KEY,
      expense_id uuid NOT NULL REFERENCES public.accounting_expenses(id) ON DELETE CASCADE,
      file_name text NOT NULL,
      mime text NOT NULL,
      size_bytes int NOT NULL DEFAULT 0,
      data_url text NOT NULL,
      uploaded_by text,
      uploaded_by_name text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_acc_expense_files_exp
      ON public.accounting_expense_files (expense_id);
    ALTER TABLE public.accounting_expense_files ENABLE ROW LEVEL SECURITY;

    CREATE TABLE IF NOT EXISTS public.accounting_expense_rules (
      id uuid PRIMARY KEY,
      keyword text NOT NULL,
      vendor_display text,
      cost_group text NOT NULL DEFAULT 'overhead',
      category text NOT NULL DEFAULT 'general',
      subcategory text,
      vat_mode text NOT NULL DEFAULT 'standard',
      requires_invoice boolean NOT NULL DEFAULT true,
      default_vehicle_id uuid,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.accounting_expense_rules ENABLE ROW LEVEL SECURITY;

    CREATE TABLE IF NOT EXISTS public.accounting_employee_payrolls (
      id uuid PRIMARY KEY,
      month_key text NOT NULL,
      worker_key text NOT NULL,
      user_id text,
      crew_member_id uuid,
      worker_name text NOT NULL,
      employment_type text NOT NULL DEFAULT 'payslip',
      reported_hours numeric(10, 2) NOT NULL DEFAULT 0,
      reported_shifts int NOT NULL DEFAULT 0,
      reported_km numeric(10, 2) NOT NULL DEFAULT 0,
      hourly_rate numeric(10, 2),
      minimum_type text DEFAULT 'none',
      min_daily_hours numeric(6, 2),
      min_daily_pay numeric(10, 2),
      base_gross numeric(12, 2) NOT NULL DEFAULT 0,
      employer_cost numeric(12, 2) NOT NULL DEFAULT 0,
      travel_and_additions numeric(12, 2) NOT NULL DEFAULT 0,
      total_cost numeric(12, 2) NOT NULL DEFAULT 0,
      invoice_number text,
      status text NOT NULL DEFAULT 'draft',
      expense_id uuid,
      notes text,
      updated_by_name text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (month_key, worker_key)
    );
    ALTER TABLE public.accounting_employee_payrolls
      ADD COLUMN IF NOT EXISTS minimum_type text DEFAULT 'none',
      ADD COLUMN IF NOT EXISTS min_daily_hours numeric(6, 2),
      ADD COLUMN IF NOT EXISTS min_daily_pay numeric(10, 2);
    ALTER TABLE public.accounting_employee_payrolls ENABLE ROW LEVEL SECURITY;

    CREATE TABLE IF NOT EXISTS public.accounting_employee_reimbursements (
      id uuid PRIMARY KEY,
      source_addition_id uuid UNIQUE,
      time_entry_id uuid,
      user_id text,
      crew_member_id uuid,
      employee_name text NOT NULL,
      expense_date date NOT NULL,
      category_label text NOT NULL DEFAULT 'אש״ל / הוצאה בשטח',
      description text,
      amount_gross numeric(12, 2) NOT NULL DEFAULT 0,
      has_tax_invoice boolean NOT NULL DEFAULT false,
      invoice_number text,
      event_id uuid,
      attendance_receipt_id text,
      status text NOT NULL DEFAULT 'pending',
      reimbursed_at date,
      expense_id uuid,
      notes text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.accounting_employee_reimbursements
      ADD COLUMN IF NOT EXISTS invoice_number text,
      ADD COLUMN IF NOT EXISTS attendance_receipt_id text;
    ALTER TABLE public.accounting_employee_reimbursements ENABLE ROW LEVEL SECURITY;
  `);

  const ruleCountRows = await db.query(`SELECT count(*)::int AS cnt FROM public.accounting_expense_rules`);
  if (Number(ruleCountRows[0]?.cnt || 0) === 0) {
    for (const rule of DEFAULT_AUTO_RULES) {
      await db.query(
        `INSERT INTO public.accounting_expense_rules (
           id, keyword, vendor_display, cost_group, category, subcategory, vat_mode, requires_invoice, is_active
         ) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, true)`,
        [
          crypto.randomUUID(),
          rule.keyword,
          rule.vendor_display,
          rule.cost_group,
          rule.category,
          rule.subcategory,
          rule.vat_mode,
          rule.requires_invoice,
        ],
      );
    }
  }

  expensesTablesReady = true;
}

async function syncSubcontractorsAndLegacyExpenses(db) {
  const hasQuoteSubs = await db
    .query(`SELECT to_regclass('public.quote_subcontractors')::text AS reg`)
    .then((r) => Boolean(r[0]?.reg))
    .catch(() => false);

  if (hasQuoteSubs) {
    await db.query(`
      DELETE FROM public.accounting_expenses ae
      WHERE ae.subcontractor_assignment_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM public.quote_subcontractors qs
          WHERE qs.id = ae.subcontractor_assignment_id
            AND qs.payment_status = 'paid'
        )
    `);

    const paidSubs = await db.query(`
      SELECT qs.id::text AS id,
             qs.quote_id::text AS quote_id,
             COALESCE(q.event_id, qs.event_id)::text AS resolved_event_id,
             qs.service_description,
             qs.vat_mode AS sub_vat_mode,
             qs.amount_net,
             qs.amount_gross,
             qs.subcontractor_invoice_number,
             COALESCE(qs.paid_at, e.event_date, qs.updated_at::date, CURRENT_DATE)::text AS paid_date,
             qs.finance_entry_id::text AS finance_entry_id,
             qs.notes,
             s.name AS subcontractor_name,
             s.tax_id AS subcontractor_tax_id,
             s.specialty AS subcontractor_specialty,
             q.quote_number,
             q.vat_rate
      FROM public.quote_subcontractors qs
      JOIN public.subcontractors s ON s.id = qs.subcontractor_id
      LEFT JOIN public.quotes q ON q.id = qs.quote_id
      LEFT JOIN public.events e ON e.id = COALESCE(q.event_id, qs.event_id)
      WHERE qs.payment_status = 'paid'
    `);

    for (const sub of paidSubs) {
      const existing = await db.query(
        `SELECT id::text AS id FROM public.accounting_expenses WHERE subcontractor_assignment_id = $1::uuid LIMIT 1`,
        [sub.id],
      );
      const gross = toMoney(sub.amount_gross > 0 ? sub.amount_gross : sub.amount_net);
      const net = toMoney(sub.amount_net > 0 ? sub.amount_net : gross);
      const vatAmt = Math.max(0, toMoney(gross - net));
      const vatMode = sub.sub_vat_mode === "exempt" ? "exempt" : "standard";
      const vatRate = vatMode === "exempt" ? 0 : Number(sub.vat_rate ?? 18) || 18;
      const desc = [
        sub.service_description || sub.subcontractor_specialty || "שירותי קבלן משנה",
        sub.quote_number ? `הצעה #${sub.quote_number}` : null,
      ]
        .filter(Boolean)
        .join(" · ");
      const expDate = toDateOrNull(sub.paid_date) || todayIso();
      const evId = toUuidOrNull(sub.resolved_event_id);
      const finId = toUuidOrNull(sub.finance_entry_id);

      if (existing[0]?.id) {
        await db.query(
          `UPDATE public.accounting_expenses
           SET expense_date = $1::date,
               vendor_name = $2,
               vendor_tax_id = COALESCE(NULLIF($3, ''), vendor_tax_id),
               description = $4,
               vat_mode = $5,
               vat_rate = $6,
               amount_net = $7,
               vat_amount = $8,
               amount_gross = $9,
               invoice_number = COALESCE(NULLIF($10, ''), invoice_number),
               event_id = COALESCE($11::uuid, event_id),
               legacy_finance_entry_id = COALESCE($12::uuid, legacy_finance_entry_id)
           WHERE id = $13::uuid`,
          [
            expDate,
            sub.subcontractor_name || "קבלן משנה",
            sub.subcontractor_tax_id || null,
            desc,
            vatMode,
            vatRate,
            net,
            vatAmt,
            gross,
            sub.subcontractor_invoice_number || null,
            evId,
            finId,
            existing[0].id,
          ],
        );
      } else {
        await db.query(
          `INSERT INTO public.accounting_expenses (
             id, expense_date, charge_date, vendor_name, vendor_tax_id, description,
             cost_group, category, subcategory, doc_kind, vat_mode, vat_rate,
             amount_net, vat_amount, amount_gross, payment_method, invoice_number,
             payment_status, requires_invoice, event_id, subcontractor_assignment_id,
             legacy_finance_entry_id, source_type, notes
           ) VALUES (
             $1::uuid, $2::date, $2::date, $3, $4, $5,
             'event_direct', 'subcontractors', 'קבלן משנה באירוע', 'tax_invoice', $6, $7,
             $8, $9, $10, 'bank_transfer', $11,
             'paid', true, $12::uuid, $13::uuid,
             $14::uuid, 'subcontractor', $15
           )`,
          [
            crypto.randomUUID(),
            expDate,
            sub.subcontractor_name || "קבלן משנה",
            sub.subcontractor_tax_id || null,
            desc,
            vatMode,
            vatRate,
            net,
            vatAmt,
            gross,
            sub.subcontractor_invoice_number || null,
            evId,
            sub.id,
            finId,
            sub.notes || null,
          ],
        );
      }
    }
  }

  const legacyRows = await db
    .query(`
      SELECT fe.id::text AS id,
             fe.event_id::text AS event_id,
             fe.amount,
             fe.status,
             fe.doc_number,
             COALESCE(fe.paid_at, fe.issued_at, fe.created_at::date, CURRENT_DATE)::text AS eff_date,
             fe.notes
      FROM public.finance_entries fe
      WHERE fe.kind = 'הוצאה'
        AND NOT EXISTS (
          SELECT 1 FROM public.accounting_expenses ae
          WHERE ae.legacy_finance_entry_id = fe.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM public.quote_subcontractors qs
          WHERE qs.finance_entry_id = fe.id
        )
    `)
    .catch(() => []);

  for (const leg of legacyRows) {
    const gross = toMoney(leg.amount);
    if (gross <= 0) continue;
    const calc = computeVatBreakdown({ amountGross: gross, vatMode: "standard", vatRate: 18 });
    const expDate = toDateOrNull(leg.eff_date) || todayIso();
    const evId = toUuidOrNull(leg.event_id);
    await db.query(
      `INSERT INTO public.accounting_expenses (
         id, expense_date, charge_date, vendor_name, description,
         cost_group, category, subcategory, doc_kind, vat_mode, vat_rate,
         amount_net, vat_amount, amount_gross, payment_method, invoice_number,
         payment_status, requires_invoice, event_id, legacy_finance_entry_id, source_type
       ) VALUES (
         $1::uuid, $2::date, $2::date, $3, $4,
         $5, 'general', 'הוצאה כללית', 'tax_invoice', 'standard', 18,
         $6, $7, $8, 'bank_transfer', $9,
         $10, true, $11::uuid, $12::uuid, 'manual'
       )`,
      [
        crypto.randomUUID(),
        expDate,
        leg.notes ? String(leg.notes).split("·")[0].trim().slice(0, 120) || "הוצאה ידנית" : "הוצאה ידנית",
        leg.notes || null,
        evId ? "event_direct" : "overhead",
        calc.amountNet,
        calc.vatAmount,
        calc.amountGross,
        leg.doc_number || null,
        leg.status === "ממתין" ? "pending" : "paid",
        evId,
        leg.id,
      ],
    );
  }
}

async function syncAttendanceReimbursements(db) {
  const hasAdditions = await db
    .query(`SELECT to_regclass('public.time_entry_additions')::text AS reg`)
    .then((r) => Boolean(r[0]?.reg))
    .catch(() => false);
  if (!hasAdditions) return;

  let receiptsByEntry = new Map();
  const receiptTable = await db
    .query(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name IN ('time_entry_receipts', 'attendance_receipts')
      LIMIT 1
    `)
    .then((r) => r[0]?.table_name || null)
    .catch(() => null);

  if (receiptTable) {
    const rRows = await db
      .query(`SELECT id::text AS id, entry_id::text AS entry_id FROM public.${receiptTable} ORDER BY created_at DESC`)
      .catch(() => []);
    for (const r of rRows) {
      if (r.entry_id && !receiptsByEntry.has(r.entry_id)) {
        receiptsByEntry.set(r.entry_id, r.id);
      }
    }
  }

  const additions = await db
    .query(`
      SELECT tea.id::text AS addition_id,
             tea.entry_id::text AS entry_id,
             tea.add_type,
             tea.amount,
             tea.note,
             te.user_id::text AS user_id,
             te.work_date::text AS work_date,
             te.event_id::text AS event_id,
             p.full_name AS profile_name,
             cm.id::text AS crew_member_id,
             cm.full_name AS crew_name
      FROM public.time_entry_additions tea
      JOIN public.time_entries te ON te.id = tea.entry_id
      LEFT JOIN public.profiles p ON p.id::text = te.user_id::text
      LEFT JOIN public.crew_members cm ON cm.user_id::text = te.user_id::text
      WHERE tea.add_type IN ('meal', 'travel', 'other')
        AND tea.amount > 0
    `)
    .catch(() => []);

  const labelByType = {
    meal: "אש״ל / ארוחה במשמרת",
    travel: "חניה / נסיעה באירוע",
    other: "הוצאה בשטח (ציוד/מתכלים)",
  };

  for (const row of additions) {
    const empName = String(row.profile_name || row.crew_name || "איש צוות").trim();
    const expDate = toDateOrNull(row.work_date) || todayIso();
    const receiptId = receiptsByEntry.get(row.entry_id) || null;

    await db.query(
      `INSERT INTO public.accounting_employee_reimbursements (
         id, source_addition_id, time_entry_id, user_id, crew_member_id,
         employee_name, expense_date, category_label, description,
         amount_gross, has_tax_invoice, event_id, attendance_receipt_id, status
       ) VALUES (
         $1::uuid, $2::uuid, $3::uuid, $4, $5::uuid,
         $6, $7::date, $8, $9,
         $10, false, $11::uuid, $12, 'pending'
       )
       ON CONFLICT (source_addition_id) DO UPDATE
         SET attendance_receipt_id = COALESCE(public.accounting_employee_reimbursements.attendance_receipt_id, EXCLUDED.attendance_receipt_id)`,
      [
        crypto.randomUUID(),
        row.addition_id,
        toUuidOrNull(row.entry_id),
        row.user_id || null,
        toUuidOrNull(row.crew_member_id),
        empName,
        expDate,
        labelByType[row.add_type] || "הוצאה בשטח",
        row.note || null,
        toMoney(row.amount),
        toUuidOrNull(row.event_id),
        receiptId,
      ],
    );
  }
}

async function fetchExpensesList(db, { year, month } = {}) {
  const clauses = [];
  const params = [];

  if (year && year !== "all" && /^\d{4}$/.test(year)) {
    params.push(Number(year));
    clauses.push(`EXTRACT(YEAR FROM COALESCE(ae.charge_date, ae.expense_date)) = $${params.length}`);
  }
  if (month && month !== "all" && /^\d{2}$/.test(month)) {
    params.push(Number(month));
    clauses.push(`EXTRACT(MONTH FROM COALESCE(ae.charge_date, ae.expense_date)) = $${params.length}`);
  }

  const whereSql = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";

  const rows = await db.query(
    `SELECT ae.id::text AS id,
            ae.expense_date::text AS expense_date,
            COALESCE(ae.charge_date, ae.expense_date)::text AS charge_date,
            ae.vendor_name,
            ae.vendor_tax_id,
            ae.description,
            ae.cost_group,
            ae.category,
            ae.subcategory,
            COALESCE(ae.doc_kind, 'tax_invoice') AS doc_kind,
            ae.vat_mode,
            ae.vat_rate,
            ae.amount_net,
            ae.vat_amount,
            ae.amount_gross,
            ae.payment_method,
            ae.payment_ref,
            ae.invoice_number,
            ae.payment_status,
            ae.has_invoice_file,
            ae.requires_invoice,
            ae.bank_reconciled,
            ae.bank_statement_ref,
            ae.sent_to_cpa,
            ae.event_id::text AS event_id,
            ae.vehicle_id::text AS vehicle_id,
            ae.crew_member_id::text AS crew_member_id,
            ae.user_id,
            ae.subcontractor_assignment_id::text AS subcontractor_assignment_id,
            ae.payroll_month,
            ae.source_type,
            ae.notes,
            ae.created_by_name,
            ae.created_at,
            e.title AS event_title,
            e.venue AS event_venue,
            e.event_date::text AS event_date,
            cv.name AS vehicle_name,
            COALESCE(fc.files_count, 0)::int AS files_count
     FROM public.accounting_expenses ae
     LEFT JOIN public.events e ON e.id = ae.event_id
     LEFT JOIN public.company_vehicles cv ON cv.id = ae.vehicle_id
     LEFT JOIN (
       SELECT expense_id, count(*)::int AS files_count
       FROM public.accounting_expense_files
       GROUP BY expense_id
     ) fc ON fc.expense_id = ae.id
     ${whereSql}
     ORDER BY COALESCE(ae.charge_date, ae.expense_date) DESC, ae.created_at DESC`,
    params,
  );

  return rows.map((r) => ({
    ...r,
    doc_kind: VALID_DOC_KINDS.includes(r.doc_kind) ? r.doc_kind : "tax_invoice",
    vat_rate: Number(r.vat_rate ?? 0),
    amount_net: toMoney(r.amount_net),
    vat_amount: toMoney(r.vat_amount),
    amount_gross: toMoney(r.amount_gross),
    has_invoice_file: Boolean(r.has_invoice_file || Number(r.files_count) > 0),
    files_count: Number(r.files_count || 0),
  }));
}

async function attachFileToExpense(db, expenseId, filePayload, caller) {
  if (!filePayload || typeof filePayload !== "object") return null;
  const dataUrl = String(filePayload.data_url || "").trim();
  if (!dataUrl.startsWith("data:")) return null;
  if (dataUrl.length > 15 * 1024 * 1024) {
    throw new Error("קובץ החשבונית גדול מדי (מקסימום כ-10MB)");
  }
  const fileName = String(filePayload.file_name || "invoice.pdf").trim().slice(0, 200);
  const mime = String(filePayload.mime || "application/octet-stream").trim().slice(0, 100);
  const approxBytes = Math.round((dataUrl.length * 3) / 4);
  const fileId = crypto.randomUUID();

  await db.query(
    `INSERT INTO public.accounting_expense_files (
       id, expense_id, file_name, mime, size_bytes, data_url, uploaded_by, uploaded_by_name
     ) VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8)`,
    [fileId, expenseId, fileName, mime, approxBytes, dataUrl, caller.userId, caller.fullName],
  );
  await db.query(
    `UPDATE public.accounting_expenses SET has_invoice_file = true, updated_at = now() WHERE id = $1::uuid`,
    [expenseId],
  );
  return fileId;
}

async function buildEmployeesMonthlySnapshot(db, monthKey) {
  await syncAttendanceReimbursements(db);

  const [yearStr, monStr] = monthKey.split("-");
  const yearNum = Number(yearStr);
  const monNum = Number(monStr);
  const startIso = `${monthKey}-01`;
  const nextMonthDate = new Date(Date.UTC(yearNum, monNum, 1));
  const endExclusiveIso = nextMonthDate.toISOString().slice(0, 10);

  const [profiles, crewMembers, companySettings, entries, additions, dispatchCrew, savedPayrolls, reimbursements] =
    await Promise.all([
      db
        .query(
          `SELECT id::text AS id, email, full_name, phone, role, is_active,
                  hourly_rate, minimum_type, min_daily_hours, min_daily_pay, km_rate
           FROM public.profiles
           WHERE approval_status = 'approved' OR role = 'admin'
           ORDER BY full_name ASC`,
        )
        .catch(() => []),
      db
        .query(
          `SELECT id::text AS id, full_name, phone, role_title,
                  hourly_rate, minimum_type, min_daily_hours, min_daily_pay,
                  is_active, user_id::text AS user_id, email
           FROM public.crew_members
           ORDER BY full_name ASC`,
        )
        .catch(() => []),
      db
        .query(`SELECT default_km_rate FROM public.company_settings LIMIT 1`)
        .catch(() => []),
      db
        .query(
          `SELECT id::text AS id, user_id::text AS user_id, work_date::text AS work_date,
                  start_time::text AS start_time, end_time::text AS end_time,
                  break_minutes, day_type, travel_km, travel_amount, event_id::text AS event_id,
                  note, status
           FROM public.time_entries
           WHERE work_date >= $1::date AND work_date < $2::date`,
          [startIso, endExclusiveIso],
        )
        .catch(() => []),
      db
        .query(
          `SELECT tea.id::text AS id, tea.entry_id::text AS entry_id, tea.add_type, tea.amount, tea.note
           FROM public.time_entry_additions tea
           JOIN public.time_entries te ON te.id = tea.entry_id
           WHERE te.work_date >= $1::date AND te.work_date < $2::date`,
          [startIso, endExclusiveIso],
        )
        .catch(() => []),
      db
        .query(
          `SELECT dtc.crew_member_id::text AS crew_member_id,
                  dt.id::text AS task_id,
                  dt.task_date::text AS task_date,
                  dt.event_id::text AS event_id,
                  COALESCE(dt.title_override, e.title, e.venue, 'אירוע') AS event_label
           FROM public.dispatch_task_crew dtc
           JOIN public.dispatch_tasks dt ON dt.id = dtc.task_id
           LEFT JOIN public.events e ON e.id = dt.event_id
           WHERE dt.task_date >= $1::date AND dt.task_date < $2::date`,
          [startIso, endExclusiveIso],
        )
        .catch(() => []),
      db
        .query(
          `SELECT id::text AS id, month_key, worker_key, user_id, crew_member_id::text AS crew_member_id,
                  worker_name, employment_type, reported_hours, reported_shifts, reported_km,
                  hourly_rate, minimum_type, min_daily_hours, min_daily_pay,
                  base_gross, employer_cost, travel_and_additions, total_cost,
                  invoice_number, status, expense_id::text AS expense_id, notes, updated_by_name, updated_at
           FROM public.accounting_employee_payrolls
           WHERE month_key = $1`,
          [monthKey],
        )
        .catch(() => []),
      db
        .query(
          `SELECT r.id::text AS id,
                  r.source_addition_id::text AS source_addition_id,
                  r.time_entry_id::text AS time_entry_id,
                  r.user_id,
                  r.crew_member_id::text AS crew_member_id,
                  r.employee_name,
                  r.expense_date::text AS expense_date,
                  r.category_label,
                  r.description,
                  r.amount_gross,
                  r.has_tax_invoice,
                  r.invoice_number,
                  r.event_id::text AS event_id,
                  r.attendance_receipt_id,
                  r.status,
                  r.reimbursed_at::text AS reimbursed_at,
                  r.expense_id::text AS expense_id,
                  r.notes,
                  e.title AS event_title,
                  e.venue AS event_venue
           FROM public.accounting_employee_reimbursements r
           LEFT JOIN public.events e ON e.id = r.event_id
           WHERE r.status = 'pending'
              OR (r.expense_date >= $1::date AND r.expense_date < $2::date)
           ORDER BY (r.status = 'pending') DESC, r.expense_date DESC`,
          [startIso, endExclusiveIso],
        )
        .catch(() => []),
    ]);

  const defaultKmRate = Number(companySettings[0]?.default_km_rate) > 0
    ? Number(companySettings[0].default_km_rate)
    : 1.8;

  const additionsByEntry = new Map();
  for (const a of additions) {
    const list = additionsByEntry.get(a.entry_id) || [];
    list.push(a);
    additionsByEntry.set(a.entry_id, list);
  }

  const workersByKey = new Map();
  const crewMatchedIds = new Set();

  for (const p of profiles) {
    const emailNorm = String(p.email || "").trim().toLowerCase();
    const linkedCrew =
      crewMembers.find((c) => c.user_id === p.id) ||
      (emailNorm ? crewMembers.find((c) => String(c.email || "").trim().toLowerCase() === emailNorm) : null);

    if (linkedCrew) crewMatchedIds.add(linkedCrew.id);
    const workerKey = `user:${p.id}`;
    const hrRate = Number(p.hourly_rate ?? linkedCrew?.hourly_rate ?? 0) || 0;
    const minHours = Number(p.min_daily_hours ?? linkedCrew?.min_daily_hours ?? 0) || 0;
    const minPay = Number(p.min_daily_pay ?? linkedCrew?.min_daily_pay ?? 0) || 0;
    const minType = normalizeMinimumType(
      p.minimum_type ?? linkedCrew?.minimum_type,
      minHours,
      minPay,
    );

    workersByKey.set(workerKey, {
      worker_key: workerKey,
      user_id: p.id,
      crew_member_id: linkedCrew?.id || null,
      worker_name: String(p.full_name || linkedCrew?.full_name || p.email || "עובד").trim(),
      role_label: linkedCrew?.role_title || p.role || "צוות",
      phone: p.phone || linkedCrew?.phone || null,
      is_active: p.is_active !== false,
      hourly_rate: hrRate,
      minimum_type: minType,
      min_daily_hours: minHours,
      min_daily_pay: minPay,
      km_rate: Number(p.km_rate) > 0 ? Number(p.km_rate) : defaultKmRate,
    });
  }

  for (const c of crewMembers) {
    if (crewMatchedIds.has(c.id)) continue;
    const workerKey = `crew:${c.id}`;
    const hrRate = Number(c.hourly_rate ?? 0) || 0;
    const minHours = Number(c.min_daily_hours ?? 0) || 0;
    const minPay = Number(c.min_daily_pay ?? 0) || 0;
    const minType = normalizeMinimumType(c.minimum_type, minHours, minPay);

    workersByKey.set(workerKey, {
      worker_key: workerKey,
      user_id: c.user_id || null,
      crew_member_id: c.id,
      worker_name: String(c.full_name || "איש צוות").trim(),
      role_label: c.role_title || "טכנאי",
      phone: c.phone || null,
      is_active: c.is_active !== false,
      hourly_rate: hrRate,
      minimum_type: minType,
      min_daily_hours: minHours,
      min_daily_pay: minPay,
      km_rate: defaultKmRate,
    });
  }

  const savedByWorkerKey = new Map(savedPayrolls.map((sp) => [sp.worker_key, sp]));

  const workers = [];
  for (const w of workersByKey.values()) {
    const wEntries = w.user_id ? entries.filter((e) => e.user_id === w.user_id) : [];
    const wDispatches = w.crew_member_id
      ? dispatchCrew.filter((d) => d.crew_member_id === w.crew_member_id)
      : [];
    const saved = savedByWorkerKey.get(w.worker_key) || null;

    const effectiveHourlyRate =
      saved && Number(saved.hourly_rate) > 0 ? Number(saved.hourly_rate) : w.hourly_rate;
    const effectiveMinDailyHours =
      saved && saved.min_daily_hours !== null && saved.min_daily_hours !== undefined
        ? Number(saved.min_daily_hours) || 0
        : w.min_daily_hours;
    const effectiveMinDailyPay =
      saved && saved.min_daily_pay !== null && saved.min_daily_pay !== undefined
        ? Number(saved.min_daily_pay) || 0
        : w.min_daily_pay;
    const effectiveMinimumType =
      saved && VALID_MINIMUM_TYPES.includes(saved.minimum_type)
        ? saved.minimum_type
        : normalizeMinimumType(w.minimum_type, effectiveMinDailyHours, effectiveMinDailyPay);

    let totalMinutes = 0;
    let approvedShifts = 0;
    let totalKm = 0;
    let travelPay = 0;
    let wageAdditions = 0;

    const minutesByDay = new Map();

    for (const en of wEntries) {
      const mins = calcEntryMinutesServer(
        en.work_date,
        en.start_time,
        en.end_time,
        en.break_minutes,
        en.note,
      );
      totalMinutes += mins;
      const dayKey = String(en.work_date || "").slice(0, 10);
      if (dayKey) {
        const prev = minutesByDay.get(dayKey) || { mins: 0, isWork: false };
        minutesByDay.set(dayKey, {
          mins: prev.mins + mins,
          isWork: prev.isWork || en.day_type === "work" || mins > 0,
        });
      }

      if (en.status === "approved") approvedShifts += 1;
      const km = Number(en.travel_km || 0);
      const tAmt = Number(en.travel_amount || 0);
      totalKm += km;
      travelPay += tAmt > 0 ? tAmt : km > 0 ? km * w.km_rate : 0;

      const eAdds = additionsByEntry.get(en.id) || [];
      for (const ad of eAdds) {
        if (!["meal", "travel", "other"].includes(ad.add_type)) {
          wageAdditions += Number(ad.amount || 0);
        }
      }
    }

    let hourlyBaseSum = 0;
    let minimumTopupTotal = 0;
    let minimumDaysCount = 0;

    const dayFloor = computeDailyFloorServer(
      effectiveMinimumType,
      effectiveHourlyRate,
      effectiveMinDailyHours,
      effectiveMinDailyPay,
    );

    for (const dayInfo of minutesByDay.values()) {
      const dayHours = dayInfo.mins / 60;
      const dayHourlyPay = effectiveHourlyRate > 0 ? dayHours * effectiveHourlyRate : 0;
      hourlyBaseSum += dayHourlyPay;

      if (dayFloor > 0 && dayInfo.isWork && dayHourlyPay < dayFloor) {
        minimumTopupTotal += dayFloor - dayHourlyPay;
        minimumDaysCount += 1;
      }
    }

    const reportedHours = Math.round((totalMinutes / 60) * 100) / 100;
    const estimatedMinimumTopup = toMoney(minimumTopupTotal);
    const estimatedBase = toMoney(hourlyBaseSum + minimumTopupTotal);
    const estimatedAdditions = toMoney(travelPay + wageAdditions);

    if (!w.is_active && wEntries.length === 0 && wDispatches.length === 0 && !saved) {
      continue;
    }

    const uniqueDispatchDays = new Set(wDispatches.map((d) => d.task_date)).size;

    workers.push({
      ...w,
      hourly_rate: effectiveHourlyRate,
      minimum_type: effectiveMinimumType,
      min_daily_hours: effectiveMinDailyHours,
      min_daily_pay: effectiveMinDailyPay,
      reported_hours: reportedHours,
      reported_shifts: wEntries.length,
      approved_shifts: approvedShifts,
      dispatch_days: uniqueDispatchDays,
      dispatch_events: Array.from(new Set(wDispatches.map((d) => d.event_label))).slice(0, 6),
      reported_km: Math.round(totalKm * 10) / 10,
      estimated_hourly_pay: toMoney(hourlyBaseSum),
      estimated_minimum_topup: estimatedMinimumTopup,
      minimum_days_count: minimumDaysCount,
      estimated_base_pay: estimatedBase,
      estimated_travel_and_additions: estimatedAdditions,
      payroll: saved
        ? {
            ...saved,
            minimum_type: effectiveMinimumType,
            min_daily_hours: effectiveMinDailyHours,
            min_daily_pay: effectiveMinDailyPay,
            reported_hours: Number(saved.reported_hours ?? reportedHours),
            reported_shifts: Number(saved.reported_shifts ?? wEntries.length),
            reported_km: Number(saved.reported_km ?? totalKm),
            base_gross: toMoney(saved.base_gross),
            employer_cost: toMoney(saved.employer_cost),
            travel_and_additions: toMoney(saved.travel_and_additions),
            total_cost: toMoney(saved.total_cost),
          }
        : null,
    });
  }

  workers.sort((a, b) => {
    const aActive = a.reported_shifts > 0 || a.dispatch_days > 0 || a.payroll ? 1 : 0;
    const bActive = b.reported_shifts > 0 || b.dispatch_days > 0 || b.payroll ? 1 : 0;
    if (bActive !== aActive) return bActive - aActive;
    return a.worker_name.localeCompare(b.worker_name, "he");
  });

  return {
    month: monthKey,
    workers,
    reimbursements: reimbursements.map((r) => ({
      ...r,
      amount_gross: toMoney(r.amount_gross),
      has_tax_invoice: Boolean(r.has_tax_invoice),
    })),
  };
}

export async function handleExpensesHubApi({ method, path, url, json, db, caller, env }) {
  if (!path.startsWith("/api/accounting/expenses")) return null;

  await ensureExpensesHubTables(db);

  // ---------------------------------------------------------------------------
  // 0. פענוח חכם של כל סוגי החשבוניות והמסמכים באמצעות GEMINI_API_KEY
  // ---------------------------------------------------------------------------
  if (method === "POST" && path === "/api/accounting/expenses/parse-invoice") {
    let body = {};
    try { body = json() || {}; } catch { body = {}; }

    const dataUrl = String(body.data_url ?? "").trim();
    const aiImages = Array.isArray(body.ai_images)
      ? body.ai_images.filter((s) => typeof s === "string" && s.startsWith("data:image/"))
      : [];
    const fileName = String(body.file_name ?? "invoice").trim();
    const extractedText = String(body.extracted_text ?? "").trim();

    if (!dataUrl.startsWith("data:") && aiImages.length === 0 && !extractedText) {
      return { status: 400, body: { ok: false, message: "לא התקבל קובץ או תוכן מסמך לפענוח" } };
    }

    let mimeType = "";
    let base64Data = "";
    if (dataUrl.startsWith("data:")) {
      const m = /^data:([^;]+);base64,(.+)$/s.exec(dataUrl);
      if (m) {
        mimeType = m[1].trim().toLowerCase();
        base64Data = m[2].replace(/\s+/g, "");
      }
    }

    const [companyRows, rules, vehicles] = await Promise.all([
      db.query(`SELECT company_name, tax_id FROM public.company_settings LIMIT 1`).catch(() => []),
      db
        .query(
          `SELECT keyword, vendor_display, cost_group, category, subcategory,
                  vat_mode, requires_invoice, default_vehicle_id::text AS default_vehicle_id
           FROM public.accounting_expense_rules
           WHERE is_active = true`,
        )
        .catch(() => []),
      db
        .query(
          `SELECT id::text AS id, name, notes
           FROM public.company_vehicles
           WHERE is_active IS DISTINCT FROM false
           ORDER BY sort_order ASC, name ASC`,
        )
        .catch(() => []),
    ]);

    const ownCompanyName = String(companyRows[0]?.company_name || "נס מולטימדיה").trim();
    const ownTaxId = String(companyRows[0]?.tax_id || "").replace(/\D/g, "");

    const geminiKey = resolveGeminiApiKey(env);
    let aiUsed = false;
    let aiWarning = null;
    let rawParsed = null;

    if (geminiKey) {
      const aiRes = await callGeminiInvoiceExtractor({
        apiKey: geminiKey,
        aiImages,
        mimeType,
        base64Data,
        fileName,
        extractedText,
        ownCompanyName,
        ownTaxId,
        vehicles,
      });
      if (aiRes.ok && aiRes.parsed) {
        aiUsed = true;
        rawParsed = aiRes.parsed;
      } else {
        aiWarning = aiRes.error || "פענוח ה-AI לא החזיר תוצאה — בוצע חילוץ טקסט בסיסי";
      }
    } else {
      aiWarning = "משתנה GEMINI_API_KEY אינו מוגדר בסביבת השרת — בוצע חילוץ טקסט מקומי בלבד";
    }

    if (!rawParsed) {
      rawParsed = fallbackRegexExtract({ extractedText, fileName, ownTaxId });
    }

    let docKind = VALID_DOC_KINDS.includes(rawParsed.doc_kind) ? rawParsed.doc_kind : "tax_invoice";
    let paymentStatus = VALID_PAYMENT_STATUSES.includes(rawParsed.payment_status)
      ? rawParsed.payment_status
      : docKind === "proforma"
        ? "pending"
        : "paid";
    if (docKind === "proforma" && paymentStatus === "paid") {
      paymentStatus = "pending";
    }

    let vendorName = String(rawParsed.vendor_name ?? "").trim().slice(0, 160);
    if (
      /נס\s*סג[אה]|נס\s*מולטימדיה|n\s*&\s*s\s*multimedia/i.test(vendorName) ||
      /^הדפסת\s*חשבונית|^חשבונית\s*מרכזת|^חשבונית\s*מס$|^חשבון\s*עסקה$/i.test(vendorName)
    ) {
      vendorName = "";
    }

    let vendorTaxId = String(rawParsed.vendor_tax_id ?? "").replace(/\D/g, "").slice(0, 9);
    if (ownTaxId && vendorTaxId === ownTaxId) {
      vendorTaxId = "";
    }

    const invoiceNumber = String(rawParsed.invoice_number ?? "")
      .replace(/^(?:חשבונית\s*מרכזת|חשבונית\s*מס|חשבון\s*עסקה|חשבונית|קבלה|מספר|מס['׳]?|#)\s*/i, "")
      .trim()
      .slice(0, 80);

    const expenseDate = toDateOrNull(rawParsed.expense_date) || todayIso();
    const chargeDate = toDateOrNull(rawParsed.charge_date) || expenseDate;

    const currency = String(rawParsed.currency || "ILS").trim().toUpperCase();
    const foreignAmt = Math.abs(toMoney(rawParsed.original_foreign_amount));

    let amountGross = Math.abs(toMoney(rawParsed.amount_gross));
    let amountNet = Math.abs(toMoney(rawParsed.amount_net));
    let vatAmount = Math.abs(toMoney(rawParsed.vat_amount));
    let vatMode = VALID_VAT_MODES.includes(rawParsed.vat_mode) ? rawParsed.vat_mode : "standard";
    let vatRate = Number(rawParsed.vat_rate);
    if (!Number.isFinite(vatRate) || vatRate < 0) vatRate = 18;

    if (amountGross === 0 && amountNet > 0) {
      amountGross = vatAmount > 0 ? toMoney(amountNet + vatAmount) : amountNet;
    }

    if (currency !== "ILS" && currency !== "NIS" && vatAmount === 0) {
      vatMode = "exempt";
      vatRate = 0;
    } else if (vatMode === "exempt" || (vatAmount === 0 && amountNet > 0 && Math.abs(amountGross - amountNet) < 0.5)) {
      vatMode = "exempt";
      vatRate = 0;
      vatAmount = 0;
      amountNet = amountGross;
    } else if (amountGross > 0 && vatAmount > 0) {
      const expected18 = amountGross - amountGross / 1.18;
      const expected17 = amountGross - amountGross / 1.17;
      if (Math.abs(vatAmount - expected18) <= 1.5) {
        vatMode = "standard";
        vatRate = 18;
        amountNet = toMoney(amountGross / 1.18);
        vatAmount = toMoney(amountGross - amountNet);
      } else if (Math.abs(vatAmount - expected17) <= 1.5) {
        vatMode = "standard";
        vatRate = 17;
        amountNet = toMoney(amountGross / 1.17);
        vatAmount = toMoney(amountGross - amountNet);
      } else if (vatAmount < amountGross) {
        vatMode = "custom";
        amountNet = toMoney(amountGross - vatAmount);
      }
    }

    const foundCat =
      EXPENSE_CATEGORIES_CATALOG.find((c) => c.key === rawParsed.category) ||
      EXPENSE_CATEGORIES_CATALOG.find((c) => c.key === "warehouse_office");
    let category = foundCat.key;
    let subcategory = foundCat.subcategories.includes(rawParsed.subcategory)
      ? rawParsed.subcategory
      : foundCat.subcategories[0] || "";
    let costGroup = VALID_COST_GROUPS.includes(rawParsed.cost_group)
      ? rawParsed.cost_group
      : foundCat.cost_group;

    const searchHay = `${vendorName} ${rawParsed.description || ""}`.toLowerCase();
    const matchedRule = rules.find(
      (r) => r.keyword && searchHay.includes(String(r.keyword).toLowerCase()),
    );

    let vehicleId = toUuidOrNull(rawParsed.vehicle_id);
    if (vehicleId && !vehicles.some((v) => v.id === vehicleId)) {
      vehicleId = null;
    }
    if (!vehicleId) {
      vehicleId = matchVehicleFromTextOrPlate(
        vehicles,
        rawParsed.vehicle_plate,
        `${rawParsed.description || ""} ${extractedText}`,
      );
    }

    if (matchedRule) {
      if (!vendorName && matchedRule.vendor_display) vendorName = matchedRule.vendor_display;
      category = matchedRule.category || category;
      subcategory = matchedRule.subcategory || subcategory;
      costGroup = VALID_COST_GROUPS.includes(matchedRule.cost_group) ? matchedRule.cost_group : costGroup;
      if (matchedRule.vat_mode === "exempt" && vatAmount === 0) {
        vatMode = "exempt";
        vatRate = 0;
      }
      if (!vehicleId && toUuidOrNull(matchedRule.default_vehicle_id)) {
        vehicleId = matchedRule.default_vehicle_id;
      }
    }

    if (vehicleId && category === "general") {
      category = "vehicles";
      subcategory = "דלק וטעינה";
    }

    let paymentMethod = VALID_PAYMENT_METHODS.includes(rawParsed.payment_method)
      ? rawParsed.payment_method
      : paymentStatus === "pending"
        ? "offset"
        : "credit_card";
    if (paymentStatus === "pending" && paymentMethod === "credit_card" && !rawParsed.payment_ref) {
      paymentMethod = "offset";
    }
    const paymentRef = String(rawParsed.payment_ref ?? "").trim().slice(0, 40);

    let description = String(rawParsed.description ?? "").trim().slice(0, 350);
    if (currency !== "ILS" && currency !== "NIS" && (foreignAmt > 0 || amountGross > 0)) {
      const shownForeign = foreignAmt > 0 ? foreignAmt : amountGross;
      const fxNote = `חשבונית במט״ח (${shownForeign} ${currency}) — ודא סכום חיוב בש״ח`;
      description = description ? `${description} · ${fxNote}` : fxNote;
    }

    let duplicateExpense = null;
    if (invoiceNumber && invoiceNumber.length >= 3) {
      const dupRows = await db
        .query(
          `SELECT id::text AS id, vendor_name, expense_date::text AS expense_date, amount_gross, invoice_number
           FROM public.accounting_expenses
           WHERE invoice_number = $1
           ORDER BY created_at DESC
           LIMIT 1`,
          [invoiceNumber],
        )
        .catch(() => []);
      if (dupRows[0]) {
        duplicateExpense = {
          id: dupRows[0].id,
          vendor_name: dupRows[0].vendor_name,
          expense_date: dupRows[0].expense_date,
          amount_gross: toMoney(dupRows[0].amount_gross),
          invoice_number: dupRows[0].invoice_number,
        };
      }
    }

    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        ok: true,
        ai_used: aiUsed,
        warning: aiWarning,
        duplicate_expense: duplicateExpense,
        extracted: {
          doc_kind: docKind,
          payment_status: paymentStatus,
          vendor_name: vendorName,
          vendor_tax_id: vendorTaxId,
          invoice_number: invoiceNumber,
          expense_date: expenseDate,
          charge_date: chargeDate,
          amount_gross: amountGross,
          amount_net: amountNet,
          vat_amount: vatAmount,
          vat_rate: vatRate,
          vat_mode: vatMode,
          category,
          subcategory,
          cost_group: costGroup,
          payment_method: paymentMethod,
          payment_ref: paymentRef,
          vehicle_id: vehicleId || "",
          requires_invoice: docKind === "proforma" ? true : vatMode !== "exempt" || Boolean(invoiceNumber),
          description,
        },
      },
    };
  }

  if (method === "GET" && path === "/api/accounting/expenses") {
    await syncSubcontractorsAndLegacyExpenses(db);

    const year = url.searchParams.get("year") || "all";
    const month = url.searchParams.get("month") || "all";

    const [expenses, rules, vehicles] = await Promise.all([
      fetchExpensesList(db, { year, month }),
      db.query(
        `SELECT id::text AS id, keyword, vendor_display, cost_group, category, subcategory,
                vat_mode, requires_invoice, default_vehicle_id::text AS default_vehicle_id, is_active
         FROM public.accounting_expense_rules
         ORDER BY keyword ASC`,
      ),
      db
        .query(
          `SELECT id::text AS id, name, vehicle_type, is_active
           FROM public.company_vehicles
           ORDER BY sort_order ASC, name ASC`,
        )
        .catch(() => []),
    ]);

    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: { ok: true, expenses, rules, vehicles },
    };
  }

  if (method === "POST" && path === "/api/accounting/expenses") {
    let body = {};
    try { body = json() || {}; } catch { body = {}; }

    const vendorName = String(body.vendor_name ?? "").trim().slice(0, 160);
    if (!vendorName) {
      return { status: 400, body: { ok: false, message: "נא להזין שם ספק / מוטב להוצאה" } };
    }

    const expenseDate = toDateOrNull(body.expense_date) || todayIso();
    const chargeDate = toDateOrNull(body.charge_date) || expenseDate;
    const costGroup = VALID_COST_GROUPS.includes(body.cost_group) ? body.cost_group : "overhead";
    const category = String(body.category || "general").trim().slice(0, 60);
    const subcategory = String(body.subcategory ?? "").trim().slice(0, 100) || null;
    const docKind = VALID_DOC_KINDS.includes(body.doc_kind) ? body.doc_kind : "tax_invoice";
    const paymentStatus = VALID_PAYMENT_STATUSES.includes(body.payment_status)
      ? body.payment_status
      : docKind === "proforma"
        ? "pending"
        : "paid";
    const paymentMethod = VALID_PAYMENT_METHODS.includes(body.payment_method)
      ? body.payment_method
      : paymentStatus === "pending"
        ? "offset"
        : "bank_transfer";

    const calc = computeVatBreakdown({
      amountGross: body.amount_gross,
      amountNet: body.amount_net,
      inputMode: body.input_mode === "net" ? "net" : "gross",
      vatMode: body.vat_mode,
      vatRate: body.vat_rate,
      customVatAmount: body.vat_amount,
    });

    if (calc.amountGross <= 0) {
      return { status: 400, body: { ok: false, message: "נא להזין סכום הוצאה גדול מאפס" } };
    }

    const requiresInvoice =
      body.requires_invoice !== undefined
        ? Boolean(body.requires_invoice)
        : docKind === "proforma" || calc.vatMode !== "exempt" || category !== "employees";

    const newId = crypto.randomUUID();
    await db.query(
      `INSERT INTO public.accounting_expenses (
         id, expense_date, charge_date, vendor_name, vendor_tax_id, description,
         cost_group, category, subcategory, doc_kind, vat_mode, vat_rate,
         amount_net, vat_amount, amount_gross, payment_method, payment_ref,
         invoice_number, payment_status, requires_invoice, bank_reconciled,
         sent_to_cpa, event_id, vehicle_id, crew_member_id, user_id,
         source_type, notes, created_by, created_by_name
       ) VALUES (
         $1::uuid, $2::date, $3::date, $4, $5, $6,
         $7, $8, $9, $10, $11, $12,
         $13, $14, $15, $16, $17,
         $18, $19, $20, $21,
         $22, $23::uuid, $24::uuid, $25::uuid, $26,
         $27, $28, $29, $30
       )`,
      [
        newId,
        expenseDate,
        chargeDate,
        vendorName,
        String(body.vendor_tax_id ?? "").trim().slice(0, 40) || null,
        String(body.description ?? "").trim().slice(0, 500) || null,
        costGroup,
        category,
        subcategory,
        docKind,
        calc.vatMode,
        calc.vatRate,
        calc.amountNet,
        calc.vatAmount,
        calc.amountGross,
        paymentMethod,
        String(body.payment_ref ?? "").trim().slice(0, 80) || null,
        String(body.invoice_number ?? "").trim().slice(0, 80) || null,
        paymentStatus,
        requiresInvoice,
        Boolean(body.bank_reconciled),
        Boolean(body.sent_to_cpa),
        toUuidOrNull(body.event_id),
        toUuidOrNull(body.vehicle_id),
        toUuidOrNull(body.crew_member_id),
        body.user_id ? String(body.user_id).trim() : null,
        String(body.source_type || "manual").slice(0, 40),
        String(body.notes ?? "").trim().slice(0, 2000) || null,
        caller.userId,
        caller.fullName,
      ],
    );

    if (body.file?.data_url) {
      try {
        await attachFileToExpense(db, newId, body.file, caller);
      } catch (err) {
        return { status: 422, body: { ok: false, message: err.message || "שגיאה בשמירת קובץ החשבונית" } };
      }
    }

    return { status: 200, body: { ok: true, id: newId } };
  }

  const expenseIdMatch = path.match(/^\/api\/accounting\/expenses\/([0-9a-fA-F-]{36})$/);
  if (expenseIdMatch && method === "PATCH") {
    const expId = expenseIdMatch[1];
    let body = {};
    try { body = json() || {}; } catch { body = {}; }

    const prevRows = await db.query(`SELECT * FROM public.accounting_expenses WHERE id = $1::uuid LIMIT 1`, [expId]);
    const prev = prevRows[0];
    if (!prev) {
      return { status: 404, body: { ok: false, message: "שורת ההוצאה לא נמצאה" } };
    }

    const vendorName = body.vendor_name !== undefined
      ? String(body.vendor_name).trim().slice(0, 160) || prev.vendor_name
      : prev.vendor_name;
    const expenseDate = toDateOrNull(body.expense_date) || toDateOrNull(prev.expense_date) || todayIso();
    const chargeDate =
      body.charge_date !== undefined
        ? toDateOrNull(body.charge_date) || expenseDate
        : toDateOrNull(prev.charge_date) || expenseDate;

    const costGroup = VALID_COST_GROUPS.includes(body.cost_group) ? body.cost_group : prev.cost_group;
    const category = body.category !== undefined ? String(body.category).trim().slice(0, 60) : prev.category;
    const subcategory =
      body.subcategory !== undefined ? String(body.subcategory ?? "").trim().slice(0, 100) || null : prev.subcategory;
    const docKind = VALID_DOC_KINDS.includes(body.doc_kind)
      ? body.doc_kind
      : VALID_DOC_KINDS.includes(prev.doc_kind)
        ? prev.doc_kind
        : "tax_invoice";

    let amountNet = toMoney(prev.amount_net);
    let vatAmount = toMoney(prev.vat_amount);
    let amountGross = toMoney(prev.amount_gross);
    let vatMode = prev.vat_mode;
    let vatRate = Number(prev.vat_rate ?? 18);

    if (
      body.amount_gross !== undefined ||
      body.amount_net !== undefined ||
      body.vat_mode !== undefined ||
      body.vat_rate !== undefined ||
      body.vat_amount !== undefined
    ) {
      const calc = computeVatBreakdown({
        amountGross: body.amount_gross ?? prev.amount_gross,
        amountNet: body.amount_net ?? prev.amount_net,
        inputMode: body.input_mode === "net" ? "net" : "gross",
        vatMode: body.vat_mode ?? prev.vat_mode,
        vatRate: body.vat_rate ?? prev.vat_rate,
        customVatAmount: body.vat_amount ?? prev.vat_amount,
      });
      amountNet = calc.amountNet;
      vatAmount = calc.vatAmount;
      amountGross = calc.amountGross;
      vatMode = calc.vatMode;
      vatRate = calc.vatRate;
    }

    await db.query(
      `UPDATE public.accounting_expenses
       SET expense_date = $1::date,
           charge_date = $2::date,
           vendor_name = $3,
           vendor_tax_id = $4,
           description = $5,
           cost_group = $6,
           category = $7,
           subcategory = $8,
           doc_kind = $9,
           vat_mode = $10,
           vat_rate = $11,
           amount_net = $12,
           vat_amount = $13,
           amount_gross = $14,
           payment_method = $15,
           payment_ref = $16,
           invoice_number = $17,
           payment_status = $18,
           requires_invoice = $19,
           bank_reconciled = $20,
           sent_to_cpa = $21,
           event_id = $22::uuid,
           vehicle_id = $23::uuid,
           crew_member_id = $24::uuid,
           notes = $25,
           updated_at = now()
       WHERE id = $26::uuid`,
      [
        expenseDate,
        chargeDate,
        vendorName,
        body.vendor_tax_id !== undefined ? String(body.vendor_tax_id ?? "").trim().slice(0, 40) || null : prev.vendor_tax_id,
        body.description !== undefined ? String(body.description ?? "").trim().slice(0, 500) || null : prev.description,
        costGroup,
        category,
        subcategory,
        docKind,
        vatMode,
        vatRate,
        amountNet,
        vatAmount,
        amountGross,
        VALID_PAYMENT_METHODS.includes(body.payment_method) ? body.payment_method : prev.payment_method,
        body.payment_ref !== undefined ? String(body.payment_ref ?? "").trim().slice(0, 80) || null : prev.payment_ref,
        body.invoice_number !== undefined ? String(body.invoice_number ?? "").trim().slice(0, 80) || null : prev.invoice_number,
        VALID_PAYMENT_STATUSES.includes(body.payment_status) ? body.payment_status : prev.payment_status,
        body.requires_invoice !== undefined ? Boolean(body.requires_invoice) : prev.requires_invoice,
        body.bank_reconciled !== undefined ? Boolean(body.bank_reconciled) : prev.bank_reconciled,
        body.sent_to_cpa !== undefined ? Boolean(body.sent_to_cpa) : prev.sent_to_cpa,
        body.event_id !== undefined ? toUuidOrNull(body.event_id) : prev.event_id,
        body.vehicle_id !== undefined ? toUuidOrNull(body.vehicle_id) : prev.vehicle_id,
        body.crew_member_id !== undefined ? toUuidOrNull(body.crew_member_id) : prev.crew_member_id,
        body.notes !== undefined ? String(body.notes ?? "").trim().slice(0, 2000) || null : prev.notes,
        expId,
      ],
    );

    if (body.file?.data_url) {
      await attachFileToExpense(db, expId, body.file, caller);
    }

    return { status: 200, body: { ok: true } };
  }

  if (expenseIdMatch && method === "DELETE") {
    const expId = expenseIdMatch[1];
    const rows = await db.query(
      `SELECT id, subcontractor_assignment_id, legacy_finance_entry_id
       FROM public.accounting_expenses WHERE id = $1::uuid LIMIT 1`,
      [expId],
    );
    const row = rows[0];
    if (!row) {
      return { status: 404, body: { ok: false, message: "ההוצאה לא נמצאה" } };
    }
    if (row.subcontractor_assignment_id) {
      return {
        status: 409,
        body: {
          ok: false,
          message: "הוצאה זו מקושרת לתשלום לקבלן משנה — כדי לבטל אותה, לחץ על ״בטל תשלום״ בלשונית קבלני משנה",
        },
      };
    }

    await db.query(
      `UPDATE public.accounting_employee_payrolls
       SET status = 'draft', expense_id = NULL, updated_at = now()
       WHERE expense_id = $1::uuid`,
      [expId],
    );
    await db.query(
      `UPDATE public.accounting_employee_reimbursements
       SET status = 'pending', reimbursed_at = NULL, expense_id = NULL, updated_at = now()
       WHERE expense_id = $1::uuid`,
      [expId],
    );
    if (row.legacy_finance_entry_id) {
      await db.query(`DELETE FROM public.finance_entries WHERE id = $1::uuid`, [row.legacy_finance_entry_id]).catch(() => null);
    }
    await db.query(`DELETE FROM public.accounting_expenses WHERE id = $1::uuid`, [expId]);
    return { status: 200, body: { ok: true } };
  }

  const filesMatch = path.match(/^\/api\/accounting\/expenses\/([0-9a-fA-F-]{36})\/files$/);
  if (filesMatch && method === "GET") {
    const expId = filesMatch[1];
    const files = await db.query(
      `SELECT id::text AS id, expense_id::text AS expense_id, file_name, mime, size_bytes,
              data_url, uploaded_by_name, created_at
       FROM public.accounting_expense_files
       WHERE expense_id = $1::uuid
       ORDER BY created_at DESC`,
      [expId],
    );
    return { status: 200, headers: { "cache-control": "no-store" }, body: { ok: true, files } };
  }

  if (filesMatch && method === "POST") {
    const expId = filesMatch[1];
    let body = {};
    try { body = json() || {}; } catch { body = {}; }
    try {
      const fileId = await attachFileToExpense(db, expId, body, caller);
      if (!fileId) {
        return { status: 400, body: { ok: false, message: "לא התקבל קובץ תקין להעלאה" } };
      }
      return { status: 200, body: { ok: true, fileId } };
    } catch (err) {
      return { status: 422, body: { ok: false, message: err.message || "העלאת הקובץ נכשלה" } };
    }
  }

  const deleteFileMatch = path.match(/^\/api\/accounting\/expenses\/files\/([0-9a-fA-F-]{36})$/);
  if (deleteFileMatch && method === "DELETE") {
    const fileId = deleteFileMatch[1];
    const deleted = await db.query(
      `DELETE FROM public.accounting_expense_files WHERE id = $1::uuid RETURNING expense_id::text AS expense_id`,
      [fileId],
    );
    const expId = deleted[0]?.expense_id;
    if (expId) {
      const rem = await db.query(
        `SELECT count(*)::int AS cnt FROM public.accounting_expense_files WHERE expense_id = $1::uuid`,
        [expId],
      );
      await db.query(
        `UPDATE public.accounting_expenses SET has_invoice_file = $1 WHERE id = $2::uuid`,
        [Number(rem[0]?.cnt || 0) > 0, expId],
      );
    }
    return { status: 200, body: { ok: true } };
  }

  if (path === "/api/accounting/expenses/rules" && method === "POST") {
    let body = {};
    try { body = json() || {}; } catch { body = {}; }
    const keyword = String(body.keyword ?? "").trim().slice(0, 120);
    if (!keyword) {
      return { status: 400, body: { ok: false, message: "נא להזין מילת מפתח לזיהוי בתדפיס הבנק/אשראי" } };
    }
    const ruleId = toUuidOrNull(body.id) || crypto.randomUUID();
    await db.query(
      `INSERT INTO public.accounting_expense_rules (
         id, keyword, vendor_display, cost_group, category, subcategory,
         vat_mode, requires_invoice, default_vehicle_id, is_active
       ) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9::uuid, true)
       ON CONFLICT (id) DO UPDATE SET
         keyword = EXCLUDED.keyword,
         vendor_display = EXCLUDED.vendor_display,
         cost_group = EXCLUDED.cost_group,
         category = EXCLUDED.category,
         subcategory = EXCLUDED.subcategory,
         vat_mode = EXCLUDED.vat_mode,
         requires_invoice = EXCLUDED.requires_invoice,
         default_vehicle_id = EXCLUDED.default_vehicle_id,
         is_active = true`,
      [
        ruleId,
        keyword,
        String(body.vendor_display ?? "").trim().slice(0, 140) || keyword,
        VALID_COST_GROUPS.includes(body.cost_group) ? body.cost_group : "overhead",
        String(body.category || "general").trim().slice(0, 60),
        String(body.subcategory ?? "").trim().slice(0, 100) || null,
        VALID_VAT_MODES.includes(body.vat_mode) ? body.vat_mode : "standard",
        body.requires_invoice !== undefined ? Boolean(body.requires_invoice) : true,
        toUuidOrNull(body.default_vehicle_id),
      ],
    );
    return { status: 200, body: { ok: true, id: ruleId } };
  }

  const ruleDeleteMatch = path.match(/^\/api\/accounting\/expenses\/rules\/([0-9a-fA-F-]{36})$/);
  if (ruleDeleteMatch && method === "DELETE") {
    await db.query(`DELETE FROM public.accounting_expense_rules WHERE id = $1::uuid`, [ruleDeleteMatch[1]]);
    return { status: 200, body: { ok: true } };
  }

  if (path === "/api/accounting/expenses/employees" && method === "GET") {
    const rawMonth = url.searchParams.get("month") || currentMonthKey();
    const monthKey = MONTH_KEY_RE.test(rawMonth) ? rawMonth : currentMonthKey();
    const snapshot = await buildEmployeesMonthlySnapshot(db, monthKey);
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: { ok: true, ...snapshot },
    };
  }

  if (path === "/api/accounting/expenses/employees/payroll" && method === "POST") {
    let body = {};
    try { body = json() || {}; } catch { body = {}; }

    const monthKey = MONTH_KEY_RE.test(String(body.month_key || "")) ? String(body.month_key) : currentMonthKey();
    const workerKey = String(body.worker_key || "").trim();
    const workerName = String(body.worker_name || "").trim();
    if (!workerKey || !workerName) {
      return { status: 400, body: { ok: false, message: "חסרים פרטי עובד לשמירת השכר" } };
    }

    const empType = ["payslip", "freelancer_vat", "freelancer_exempt"].includes(body.employment_type)
      ? body.employment_type
      : "payslip";
    const baseGross = Math.max(0, toMoney(body.base_gross));
    const employerCost = empType === "payslip" ? Math.max(0, toMoney(body.employer_cost)) : 0;
    const travelAndAdditions = Math.max(0, toMoney(body.travel_and_additions));
    const netBeforeVat = toMoney(baseGross + employerCost + travelAndAdditions);

    const parsedHourlyRate =
      body.hourly_rate !== undefined && body.hourly_rate !== null && body.hourly_rate !== ""
        ? Math.max(0, toMoney(body.hourly_rate))
        : null;
    const parsedMinDailyHours =
      body.min_daily_hours !== undefined && body.min_daily_hours !== null && body.min_daily_hours !== ""
        ? Math.max(0, Math.round(Number(body.min_daily_hours) * 100) / 100)
        : 0;
    const parsedMinDailyPay =
      body.min_daily_pay !== undefined && body.min_daily_pay !== null && body.min_daily_pay !== ""
        ? Math.max(0, toMoney(body.min_daily_pay))
        : 0;
    const parsedMinimumType = normalizeMinimumType(
      body.minimum_type,
      parsedMinDailyHours,
      parsedMinDailyPay,
    );

    if (body.save_worker_rates === true) {
      const crewId = toUuidOrNull(body.crew_member_id);
      const profileId = body.user_id && UUID_RE.test(String(body.user_id)) ? String(body.user_id) : null;
      if (crewId) {
        await db
          .query(
            `UPDATE public.crew_members
             SET hourly_rate = COALESCE($1, hourly_rate),
                 minimum_type = $2,
                 min_daily_hours = $3,
                 min_daily_pay = $4
             WHERE id = $5::uuid`,
            [parsedHourlyRate, parsedMinimumType, parsedMinDailyHours, parsedMinDailyPay, crewId],
          )
          .catch(() => null);
      }
      if (profileId) {
        await db
          .query(
            `UPDATE public.profiles
             SET hourly_rate = COALESCE($1, hourly_rate),
                 minimum_type = $2,
                 min_daily_hours = $3,
                 min_daily_pay = $4
             WHERE id = $5::uuid`,
            [parsedHourlyRate, parsedMinimumType, parsedMinDailyHours, parsedMinDailyPay, profileId],
          )
          .catch(() => null);
      }
    }

    const postToExpenses = body.post_to_expenses === true;
    if (postToExpenses && netBeforeVat <= 0) {
      return { status: 400, body: { ok: false, message: "נא להזין סכום שכר / חשבונית גדול מאפס לפני רישום בהוצאות" } };
    }

    const existingRows = await db.query(
      `SELECT id::text AS id, expense_id::text AS expense_id
       FROM public.accounting_employee_payrolls
       WHERE month_key = $1 AND worker_key = $2 LIMIT 1`,
      [monthKey, workerKey],
    );
    const existing = existingRows[0] || null;
    let expenseId = toUuidOrNull(existing?.expense_id);

    const isFreelancer = empType !== "payslip";
    const vatCalc = computeVatBreakdown({
      amountNet: netBeforeVat,
      inputMode: "net",
      vatMode: empType === "freelancer_vat" ? "standard" : "exempt",
      vatRate: empType === "freelancer_vat" ? 18 : 0,
    });

    if (postToExpenses) {
      const expDate = toDateOrNull(body.expense_date) || `${monthKey}-28`;
      const desc = isFreelancer
        ? `חשבונית טכנאי/פרילנסר לחודש ${monthKey}`
        : `שכר תלוש ועלות מעסיק לחודש ${monthKey} (${Number(body.reported_hours || 0)} שעות)`;
      const subcat = isFreelancer ? "פרילנסר טכנאי (חשבונית)" : "שכר תלוש ועלות מעסיק";
      const costGrp = isFreelancer ? "event_direct" : "payroll";

      const existsInLedger = expenseId
        ? await db.query(`SELECT id FROM public.accounting_expenses WHERE id = $1::uuid`, [expenseId]).then((r) => Boolean(r[0]))
        : false;

      if (existsInLedger) {
        await db.query(
          `UPDATE public.accounting_expenses
           SET expense_date = $1::date,
               charge_date = $1::date,
               vendor_name = $2,
               description = $3,
               cost_group = $4,
               category = 'employees',
               subcategory = $5,
               doc_kind = 'tax_invoice',
               vat_mode = $6,
               vat_rate = $7,
               amount_net = $8,
               vat_amount = $9,
               amount_gross = $10,
               invoice_number = $11,
               requires_invoice = $12,
               updated_at = now()
           WHERE id = $13::uuid`,
          [
            expDate,
            workerName,
            desc,
            costGrp,
            subcat,
            vatCalc.vatMode,
            vatCalc.vatRate,
            vatCalc.amountNet,
            vatCalc.vatAmount,
            vatCalc.amountGross,
            String(body.invoice_number ?? "").trim() || null,
            isFreelancer,
            expenseId,
          ],
        );
      } else {
        expenseId = crypto.randomUUID();
        await db.query(
          `INSERT INTO public.accounting_expenses (
             id, expense_date, charge_date, vendor_name, description,
             cost_group, category, subcategory, doc_kind, vat_mode, vat_rate,
             amount_net, vat_amount, amount_gross, payment_method, invoice_number,
             payment_status, requires_invoice, crew_member_id, user_id,
             payroll_month, source_type, notes, created_by, created_by_name
           ) VALUES (
             $1::uuid, $2::date, $2::date, $3, $4,
             $5, 'employees', $6, 'tax_invoice', $7, $8,
             $9, $10, $11, 'bank_transfer', $12,
             'paid', $13, $14::uuid, $15,
             $16, $17, $18, $19, $20
           )`,
          [
            expenseId,
            expDate,
            workerName,
            desc,
            costGrp,
            subcat,
            vatCalc.vatMode,
            vatCalc.vatRate,
            vatCalc.amountNet,
            vatCalc.vatAmount,
            vatCalc.amountGross,
            String(body.invoice_number ?? "").trim() || null,
            isFreelancer,
            toUuidOrNull(body.crew_member_id),
            body.user_id ? String(body.user_id) : null,
            monthKey,
            isFreelancer ? "freelancer" : "payroll",
            String(body.notes ?? "").trim() || null,
            caller.userId,
            caller.fullName,
          ],
        );
      }
    }

    const payrollId = existing?.id || crypto.randomUUID();
    await db.query(
      `INSERT INTO public.accounting_employee_payrolls (
         id, month_key, worker_key, user_id, crew_member_id, worker_name,
         employment_type, reported_hours, reported_shifts, reported_km,
         hourly_rate, minimum_type, min_daily_hours, min_daily_pay,
         base_gross, employer_cost, travel_and_additions, total_cost,
         invoice_number, status, expense_id, notes, updated_by_name, updated_at
       ) VALUES (
         $1::uuid, $2, $3, $4, $5::uuid, $6,
         $7, $8, $9, $10,
         $11, $12, $13, $14,
         $15, $16, $17, $18,
         $19, $20, $21::uuid, $22, $23, now()
       )
       ON CONFLICT (month_key, worker_key) DO UPDATE SET
         employment_type = EXCLUDED.employment_type,
         reported_hours = EXCLUDED.reported_hours,
         reported_shifts = EXCLUDED.reported_shifts,
         reported_km = EXCLUDED.reported_km,
         hourly_rate = EXCLUDED.hourly_rate,
         minimum_type = EXCLUDED.minimum_type,
         min_daily_hours = EXCLUDED.min_daily_hours,
         min_daily_pay = EXCLUDED.min_daily_pay,
         base_gross = EXCLUDED.base_gross,
         employer_cost = EXCLUDED.employer_cost,
         travel_and_additions = EXCLUDED.travel_and_additions,
         total_cost = EXCLUDED.total_cost,
         invoice_number = EXCLUDED.invoice_number,
         status = EXCLUDED.status,
         expense_id = COALESCE(EXCLUDED.expense_id, public.accounting_employee_payrolls.expense_id),
         notes = EXCLUDED.notes,
         updated_by_name = EXCLUDED.updated_by_name,
         updated_at = now()`,
      [
        payrollId,
        monthKey,
        workerKey,
        body.user_id ? String(body.user_id) : null,
        toUuidOrNull(body.crew_member_id),
        workerName,
        empType,
        Number(body.reported_hours || 0),
        Number(body.reported_shifts || 0),
        Number(body.reported_km || 0),
        parsedHourlyRate,
        parsedMinimumType,
        parsedMinDailyHours,
        parsedMinDailyPay,
        baseGross,
        employerCost,
        travelAndAdditions,
        vatCalc.amountGross,
        String(body.invoice_number ?? "").trim() || null,
        postToExpenses ? "posted" : existing ? "draft" : "draft",
        expenseId,
        String(body.notes ?? "").trim() || null,
        caller.fullName,
      ],
    );

    return { status: 200, body: { ok: true, payrollId, expenseId } };
  }

  if (path === "/api/accounting/expenses/employees/reimbursements" && method === "POST") {
    let body = {};
    try { body = json() || {}; } catch { body = {}; }

    const reimbId = toUuidOrNull(body.id);
    if (!reimbId) {
      const empName = String(body.employee_name ?? "").trim();
      const amount = toMoney(body.amount_gross);
      if (!empName || amount <= 0) {
        return { status: 400, body: { ok: false, message: "נא להזין שם עובד וסכום החזר גדול מאפס" } };
      }
      const newId = crypto.randomUUID();
      await db.query(
        `INSERT INTO public.accounting_employee_reimbursements (
           id, user_id, crew_member_id, employee_name, expense_date,
           category_label, description, amount_gross, has_tax_invoice,
           invoice_number, event_id, status, notes
         ) VALUES (
           $1::uuid, $2, $3::uuid, $4, $5::date,
           $6, $7, $8, $9,
           $10, $11::uuid, 'pending', $12
         )`,
        [
          newId,
          body.user_id ? String(body.user_id) : null,
          toUuidOrNull(body.crew_member_id),
          empName,
          toDateOrNull(body.expense_date) || todayIso(),
          String(body.category_label || "החזר הוצאות עובד").trim(),
          String(body.description ?? "").trim() || null,
          amount,
          Boolean(body.has_tax_invoice),
          String(body.invoice_number ?? "").trim() || null,
          toUuidOrNull(body.event_id),
          String(body.notes ?? "").trim() || null,
        ],
      );
      return { status: 200, body: { ok: true, id: newId } };
    }

    const rows = await db.query(
      `SELECT * FROM public.accounting_employee_reimbursements WHERE id = $1::uuid LIMIT 1`,
      [reimbId],
    );
    const current = rows[0];
    if (!current) {
      return { status: 404, body: { ok: false, message: "רשומת ההחזר לעובד לא נמצאה" } };
    }

    const nextStatus = ["pending", "reimbursed", "included_in_payroll", "dismissed"].includes(body.status)
      ? body.status
      : "reimbursed";
    const hasTaxInv = body.has_tax_invoice !== undefined ? Boolean(body.has_tax_invoice) : Boolean(current.has_tax_invoice);
    const invNum = body.invoice_number !== undefined
      ? String(body.invoice_number ?? "").trim() || null
      : current.invoice_number;

    let expenseId = toUuidOrNull(current.expense_id);
    let reimbursedAt = toDateOrNull(body.reimbursed_at) || todayIso();

    if (nextStatus === "reimbursed") {
      const calc = computeVatBreakdown({
        amountGross: current.amount_gross,
        inputMode: "gross",
        vatMode: hasTaxInv ? "standard" : "exempt",
        vatRate: hasTaxInv ? 18 : 0,
      });
      const desc = `החזר לעובד (${current.employee_name}): ${current.category_label}${current.description ? ` — ${current.description}` : ""}`;

      if (!expenseId) {
        expenseId = crypto.randomUUID();
        await db.query(
          `INSERT INTO public.accounting_expenses (
             id, expense_date, charge_date, vendor_name, description,
             cost_group, category, subcategory, doc_kind, vat_mode, vat_rate,
             amount_net, vat_amount, amount_gross, payment_method, invoice_number,
             payment_status, requires_invoice, event_id, crew_member_id, user_id,
             source_type, created_by, created_by_name
           ) VALUES (
             $1::uuid, $2::date, $3::date, $4, $5,
             $6, 'employees', 'החזר הוצאות עובד בשטח', 'tax_invoice', $7, $8,
             $9, $10, $11, $12, $13,
             'paid', $14, $15::uuid, $16::uuid, $17,
             'reimbursement', $18, $19
           )`,
          [
            expenseId,
            toDateOrNull(current.expense_date) || reimbursedAt,
            reimbursedAt,
            current.employee_name,
            desc,
            current.event_id ? "event_direct" : "payroll",
            calc.vatMode,
            calc.vatRate,
            calc.amountNet,
            calc.vatAmount,
            calc.amountGross,
            VALID_PAYMENT_METHODS.includes(body.payment_method) ? body.payment_method : "bit_paybox",
            invNum,
            hasTaxInv,
            toUuidOrNull(current.event_id),
            toUuidOrNull(current.crew_member_id),
            current.user_id || null,
            caller.userId,
            caller.fullName,
          ],
        );
      }
    } else {
      reimbursedAt = null;
      if (expenseId) {
        await db.query(`DELETE FROM public.accounting_expenses WHERE id = $1::uuid`, [expenseId]);
        expenseId = null;
      }
    }

    await db.query(
      `UPDATE public.accounting_employee_reimbursements
       SET status = $1,
           has_tax_invoice = $2,
           invoice_number = $3,
           reimbursed_at = $4::date,
           expense_id = $5::uuid,
           updated_at = now()
       WHERE id = $6::uuid`,
      [nextStatus, hasTaxInv, invNum, reimbursedAt, expenseId, reimbId],
    );

    return { status: 200, body: { ok: true, expenseId } };
  }

  if (path === "/api/accounting/expenses/preview-import" && method === "POST") {
    await syncSubcontractorsAndLegacyExpenses(db);

    let body = {};
    try { body = json() || {}; } catch { body = {}; }
    const rawRows = Array.isArray(body.rows) ? body.rows.slice(0, 500) : [];

    const [rules, existingExpenses] = await Promise.all([
      db.query(
        `SELECT id::text AS id, keyword, vendor_display, cost_group, category, subcategory,
                vat_mode, requires_invoice, default_vehicle_id::text AS default_vehicle_id
         FROM public.accounting_expense_rules
         WHERE is_active = true`,
      ),
      db.query(
        `SELECT id::text AS id, expense_date::text AS expense_date,
                COALESCE(charge_date, expense_date)::text AS charge_date,
                vendor_name, description, amount_gross, bank_reconciled, import_hash, source_type
         FROM public.accounting_expenses
         ORDER BY expense_date DESC
         LIMIT 2000`,
      ),
    ]);

    const importedHashes = new Set(existingExpenses.map((e) => e.import_hash).filter(Boolean));
    const usedMatchIds = new Set();

    const preview = rawRows.map((row, idx) => {
      const date = toDateOrNull(row.date) || todayIso();
      const chargeDate = toDateOrNull(row.charge_date) || date;
      const desc = String(row.description ?? "").trim();
      const amount = Math.abs(toMoney(row.amount));
      const ref = String(row.reference ?? "").trim();
      const hash = buildImportHash({ date, description: desc, amount, reference: ref });

      if (importedHashes.has(hash)) {
        return {
          row_index: idx,
          expense_date: date,
          charge_date: chargeDate,
          raw_description: desc,
          amount_gross: amount,
          reference: ref,
          import_hash: hash,
          match_status: "already_imported",
          matched_expense: null,
          vendor_name: desc,
          cost_group: "overhead",
          category: "general",
          subcategory: "",
          vat_mode: "standard",
          requires_invoice: true,
          vehicle_id: null,
        };
      }

      const rowTime = Date.parse(`${chargeDate}T00:00:00Z`);
      const matchedExisting = existingExpenses.find((ex) => {
        if (ex.bank_reconciled || usedMatchIds.has(ex.id)) return false;
        if (Math.abs(toMoney(ex.amount_gross) - amount) > 1) return false;
        const exTime = Date.parse(`${ex.charge_date || ex.expense_date}T00:00:00Z`);
        if (!Number.isFinite(rowTime) || !Number.isFinite(exTime)) return false;
        const diffDays = Math.abs(rowTime - exTime) / 86_400_000;
        return diffDays <= 16;
      });

      if (matchedExisting) {
        usedMatchIds.add(matchedExisting.id);
        return {
          row_index: idx,
          expense_date: date,
          charge_date: chargeDate,
          raw_description: desc,
          amount_gross: amount,
          reference: ref,
          import_hash: hash,
          match_status: "match_existing",
          matched_expense: {
            id: matchedExisting.id,
            vendor_name: matchedExisting.vendor_name,
            expense_date: matchedExisting.expense_date,
            amount_gross: toMoney(matchedExisting.amount_gross),
            source_type: matchedExisting.source_type,
          },
          vendor_name: matchedExisting.vendor_name,
          cost_group: "event_direct",
          category: "subcontractors",
          subcategory: "",
          vat_mode: "standard",
          requires_invoice: true,
          vehicle_id: null,
        };
      }

      const lowerDesc = desc.toLowerCase();
      const matchedRule = rules.find((r) => lowerDesc.includes(String(r.keyword || "").toLowerCase()));

      if (matchedRule) {
        return {
          row_index: idx,
          expense_date: date,
          charge_date: chargeDate,
          raw_description: desc,
          amount_gross: amount,
          reference: ref,
          import_hash: hash,
          match_status: "rule_matched",
          rule_keyword: matchedRule.keyword,
          matched_expense: null,
          vendor_name: matchedRule.vendor_display || desc,
          cost_group: matchedRule.cost_group,
          category: matchedRule.category,
          subcategory: matchedRule.subcategory || "",
          vat_mode: matchedRule.vat_mode,
          requires_invoice: matchedRule.requires_invoice,
          vehicle_id: matchedRule.default_vehicle_id || null,
        };
      }

      return {
        row_index: idx,
        expense_date: date,
        charge_date: chargeDate,
        raw_description: desc,
        amount_gross: amount,
        reference: ref,
        import_hash: hash,
        match_status: "needs_classification",
        matched_expense: null,
        vendor_name: desc.slice(0, 120) || "ספק מתדפיס",
        cost_group: "overhead",
        category: "general",
        subcategory: "",
        vat_mode: "standard",
        requires_invoice: true,
        vehicle_id: null,
      };
    });

    return { status: 200, body: { ok: true, rows: preview } };
  }

  if (path === "/api/accounting/expenses/commit-import" && method === "POST") {
    let body = {};
    try { body = json() || {}; } catch { body = {}; }
    const items = Array.isArray(body.items) ? body.items.slice(0, 500) : [];
    const paymentMethod = VALID_PAYMENT_METHODS.includes(body.payment_method)
      ? body.payment_method
      : "credit_card";
    const cardOrAccountRef = String(body.account_ref ?? "").trim().slice(0, 60);

    let reconciledCount = 0;
    let createdCount = 0;
    let rulesCreatedCount = 0;

    for (const item of items) {
      if (!item || item.skip) continue;

      if (item.action === "reconcile" && toUuidOrNull(item.matched_expense_id)) {
        await db.query(
          `UPDATE public.accounting_expenses
           SET bank_reconciled = true,
               payment_status = 'paid',
               doc_kind = 'tax_invoice',
               bank_statement_ref = $1,
               import_hash = COALESCE(import_hash, $2),
               updated_at = now()
           WHERE id = $3::uuid`,
          [
            `${item.expense_date || ""} · ${item.raw_description || ""}`.slice(0, 180),
            item.import_hash || null,
            item.matched_expense_id,
          ],
        );
        reconciledCount += 1;
        continue;
      }

      const amountGross = Math.abs(toMoney(item.amount_gross));
      if (amountGross <= 0) continue;

      const calc = computeVatBreakdown({
        amountGross,
        inputMode: "gross",
        vatMode: item.vat_mode,
        vatRate: item.vat_mode === "exempt" ? 0 : 18,
      });

      const expDate = toDateOrNull(item.expense_date) || todayIso();
      const chgDate = toDateOrNull(item.charge_date) || expDate;
      const vendorName = String(item.vendor_name || item.raw_description || "הוצאה מיובאת").trim().slice(0, 160);
      const costGroup = VALID_COST_GROUPS.includes(item.cost_group) ? item.cost_group : "overhead";
      const category = String(item.category || "general").trim().slice(0, 60);
      const subcategory = String(item.subcategory ?? "").trim().slice(0, 100) || null;
      const requiresInvoice = item.requires_invoice !== undefined ? Boolean(item.requires_invoice) : calc.vatMode !== "exempt";

      await db.query(
        `INSERT INTO public.accounting_expenses (
           id, expense_date, charge_date, vendor_name, description,
           cost_group, category, subcategory, doc_kind, vat_mode, vat_rate,
           amount_net, vat_amount, amount_gross, payment_method, payment_ref,
           payment_status, requires_invoice, bank_reconciled, bank_statement_ref,
           event_id, vehicle_id, source_type, import_hash, created_by, created_by_name
         ) VALUES (
           $1::uuid, $2::date, $3::date, $4, $5,
           $6, $7, $8, 'tax_invoice', $9, $10,
           $11, $12, $13, $14, $15,
           'paid', $16, true, $17,
           $18::uuid, $19::uuid, 'bank_import', $20, $21, $22
         )`,
        [
          crypto.randomUUID(),
          expDate,
          chgDate,
          vendorName,
          String(item.raw_description ?? "").trim().slice(0, 400) || null,
          costGroup,
          category,
          subcategory,
          calc.vatMode,
          calc.vatRate,
          calc.amountNet,
          calc.vatAmount,
          calc.amountGross,
          paymentMethod,
          cardOrAccountRef || String(item.reference ?? "").trim().slice(0, 60) || null,
          requiresInvoice,
          String(item.raw_description ?? "").trim().slice(0, 180) || null,
          toUuidOrNull(item.event_id),
          toUuidOrNull(item.vehicle_id),
          item.import_hash || null,
          caller.userId,
          caller.fullName,
        ],
      );
      createdCount += 1;

      if (item.save_as_rule && String(item.rule_keyword || item.raw_description || "").trim()) {
        const kw = String(item.rule_keyword || item.raw_description).trim().slice(0, 80);
        await db.query(
          `INSERT INTO public.accounting_expense_rules (
             id, keyword, vendor_display, cost_group, category, subcategory,
             vat_mode, requires_invoice, default_vehicle_id, is_active
           ) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9::uuid, true)`,
          [
            crypto.randomUUID(),
            kw,
            vendorName,
            costGroup,
            category,
            subcategory,
            calc.vatMode,
            requiresInvoice,
            toUuidOrNull(item.vehicle_id),
          ],
        );
        rulesCreatedCount += 1;
      }
    }

    return {
      status: 200,
      body: { ok: true, createdCount, reconciledCount, rulesCreatedCount },
    };
  }

  return { status: 404, body: { ok: false, message: "נתיב הוצאות לא נמצא" } };
}
// END OF FILE - server/expenses-hub.mjs
