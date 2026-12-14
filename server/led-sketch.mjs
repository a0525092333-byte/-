import crypto from "node:crypto";

const OWNER_EMAIL = "a0525092333@gmail.com";
const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
const ALLOWED_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
]);

const GEMINI_MODELS_FALLBACK = [
  "gemini-3.8-flash",
  "gemini-2.5-flash",
  "gemini-2.5-pro",
  "gemini-2.0-flash",
];

function userIdFromAuth(headers) {
  const auth = headers.authorization || headers.Authorization || "";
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

async function authorizeOwnerOnly(headers, db) {
  const userId = userIdFromAuth(headers);
  if (!userId) {
    return { ok: false, status: 401, error: "unauthorized", message: "פג תוקף ההתחברות — התחבר מחדש" };
  }
  const rows = await db.query(
    `SELECT id, email, full_name FROM public.profiles WHERE id::text = $1 LIMIT 1`,
    [userId],
  );
  const prof = rows[0];
  const email = String(prof?.email || "").trim().toLowerCase();
  if (!prof || email !== OWNER_EMAIL) {
    return {
      ok: false,
      status: 403,
      error: "owner_only",
      message: "גישה למעבדת רובוט הלדים מורשית לבעל המערכת בלבד",
    };
  }
  return { ok: true, userId: String(prof.id), email, fullName: prof.full_name || "אבין" };
}

async function ensureAiSecretsTable(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS public.ai_secrets (
      id integer PRIMARY KEY CHECK (id = 1),
      gemini_api_key text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.ai_secrets ENABLE ROW LEVEL SECURITY;
  `);
}

async function ensureLedSketchLogsTable(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS public.led_sketch_lab_logs (
      id text PRIMARY KEY,
      sketch_name text NOT NULL,
      verdict text NOT NULL DEFAULT 'ok',
      series_summary text,
      robot_summary text,
      notes text,
      payload jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.led_sketch_lab_logs ENABLE ROW LEVEL SECURITY;
  `);
}

async function resolveGeminiApiKey(env, db) {
  try {
    const rows = await db.query(`SELECT gemini_api_key FROM public.ai_secrets WHERE id = 1`);
    const dbKey = String(rows?.[0]?.gemini_api_key || "").trim();
    if (dbKey) return { key: dbKey, source: "db" };
  } catch {
    /* טבלה טרם נוצרה */
  }
  const envKey = String(env.GEMINI_API_KEY || "").trim();
  if (envKey) return { key: envKey, source: "env" };
  return { key: null, source: "none" };
}

const LED_SKETCH_SYSTEM_PROMPT = `אתה מהנדס מסכי LED בכיר המפענח סקיצות ושרטוטי במה עבור חברת "נס מולטימדיה".
תפקידך להתבונן בתמונה או ב-PDF המצורפים (שרטוט גריד טכני CAD / Resolume / VISUALiVE או הדמיית במה תלת-ממדית) ולהחזיר JSON תקני בלבד עם ספירה מדויקת של כל גופי מסכי ה-LED.

כללי ברזל לספירה הנדסית:
1. יחידת הבסיס בגריד היא קובייה ריבועית של 0.5×0.5 מטר (0.25 מ"ר), אלא אם מצוין בפירוש בשרטוט שמדובר בקוביות עומדות של 1.0×0.5 מטר.
   - אם השרטוט מצויר בקוביות עומדות של 1.0×0.5 מטר (גובה 1 מ', רוחב 0.5 מ'), המר את כמותן ליחידות 0.5×0.5 (כפול 2) בשדה regularCubes05 וסמן drawnAs100x50: true.
2. הפרדת גופי מסך (screens):
   - אם יש על הבמה מספר מסכים מנותקים זה מזה (למשל: מסך מרכזי, כנף ימין, כנף שמאל, כתר/אלמנט מרחף עליון, דלפק DJ), החזר כל גוף מסך מנותק כאיבר נפרד במערך screens עם שם ברור בעברית.
   - אל תכלול במות עץ/פודיום (למשל במה צהובה או אדומה מתחת לנגנים), עמודי תאורה או טראסים שאינם מסכי LED!
3. ספירת סוגי קוביות בכל גוף מסך (במונחי משבצות גריד 0.5×0.5 מ'):
   - cols: מספר העמודות של חצי מטר לרוחב הגוף (שלם >= 1).
   - rows: מספר השורות המקסימלי של חצי מטר לגובה הגוף (שלם >= 1).
   - widthM: רוחב הגוף במטרים (למשל cols * 0.5, או המידה הכתובה בשרטוט).
   - heightM: הגובה המקסימלי של הגוף במטרים (למשל rows * 0.5, או המידה הכתובה בשרטוט).
   - regularCubes05: מספר הקוביות הריבועיות המלאות (0.5×0.5 מ') שקיימות בפועל בגוף זה (אל תספור משבצות ריקות בפתחים/מגרעות, ואל תכלול בתוכן את המשולשים או חצאי העיגול!).
   - halfCircles: מספר קוביות "חצי עיגול" (פינה מעוגלת ברדיוס 0.5 מ' = רבע עיגול במשבצת 0.5×0.5). שים לב: כיפת חצי-עיגול שלמה ברוחב 1 מטר בפסגה מורכבת מ-2 יחידות צמודות של חצי עיגול! אלמנט מרחף עם 4 פינות מעוגלות כולל 4 יחידות חצי עיגול!
   - halfTriangles: מספר קוביות "חצי משולש" (משולש ישר-זווית 45° במשבצת 0.5×0.5, הן בכתרים/שיפועים עליונים והן כתמיכה אלכסונית הפוכה בצדדים או במגרעות פנימיות). אם המשולשים צבועים או ממוספרים בגריד — ספור כל אחד מהם בנפרד בדיוק רב!
   - corner90: מספר קוביות זווית 90 מעלות (פינת L תלת-ממדית), 0 אם אין.
   - columnHeightsM: מערך אופציונלי של גבהי המסך במטרים בכל מטר לרוחב הגוף (למסכים מדורגים/קשתיים). אם המסך מלבני אחיד החזר מערך ריק [].
4. הצלבה מול מקרא כתוב בשרטוט (writtenLegend):
   - אם מופיע בשרטוט טקסט כתוב המציין כמויות (למשל "קוביה מלאה: 130, משולש: 8, סה״כ: 138" או "קוביה מלאה 56 | חצי עיגול 6" או שטח במ"ר), רשום את המספרים הכתובים באובייקט writtenLegend, אך בשדות screens החזר תמיד את הספירה הוויזואלית האמיתית מהגריד!
   - אם מצאת פער בין הטקסט הכתוב לבין הספירה הוויזואלית בגריד, הוסף אזהרה מפורטת בעברית במערך warnings.

החזר אך ורק אובייקט JSON אחד במבנה המדויק הבא:
{
  "sketchTitle": "תיאור קצר בעברית של הסקיצה",
  "detectedInstallMode": "stage" | "hanging" | "unknown",
  "detectedEnvironment": "indoor" | "outdoor" | "unknown",
  "confidence": "high" | "medium" | "low",
  "screens": [
    {
      "name": "מסך מרכזי",
      "cols": 10,
      "rows": 7,
      "widthM": 5.0,
      "heightM": 3.5,
      "regularCubes05": 70,
      "halfCircles": 0,
      "halfTriangles": 0,
      "corner90": 0,
      "drawnAs100x50": false,
      "columnHeightsM": [],
      "notes": ""
    }
  ],
  "writtenLegend": {
    "found": false,
    "regularCubes": null,
    "halfCircles": null,
    "halfTriangles": null,
    "corner90": null,
    "totalCubes": null,
    "areaSqm": null,
    "rawText": ""
  },
  "warnings": []
}`;

function extractJsonObject(rawText) {
  const cleaned = String(rawText || "")
    .replace(/^```(?:json)?\s*/i, "")
