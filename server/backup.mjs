import { webcrypto } from "node:crypto";

const subtle = globalThis.crypto?.subtle ?? webcrypto.subtle;

const BACKUP_FORMAT = "hapaqa-click-backup";
const BACKUP_VERSION = 2;
const BACKUP_SKIPPED = ["assets", "project_config", "audit_logs"];
const BACKUP_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const BACKUP_COLUMNS = {
  profiles: ["id", "email", "full_name", "phone", "role", "is_active", "hourly_rate", "approval_status", "approved_at", "approved_by", "created_at"],
  clients: ["id", "name", "contact_name", "phone", "email", "extra_email", "company", "address", "tax_id", "notes", "created_at"],
  price_catalog: ["id", "code", "name", "description", "section", "unit", "default_price", "vat_included", "is_active", "created_at"],
  crew_members: ["id", "full_name", "phone", "role_title", "crew_roles", "hourly_rate", "is_active", "user_id", "email", "created_at"],
  equipment_items: ["id", "name", "category", "quantity_total", "quantity_out", "min_quantity", "status", "notes", "created_at"],
  company_settings: ["id", "company_name", "logo_url", "tax_id", "address", "phone", "email", "default_vat_rate", "default_terms", "default_terms_text", "default_notes", "quote_number_prefix", "updated_at"],
  events: ["id", "title", "client_id", "event_type", "event_date", "start_date", "end_date", "start_time", "end_time", "warehouse_time", "ready_time", "venue", "address", "guest_count", "status", "sales_rep_id", "sales_rep_name", "notes", "total_amount", "created_at"],
  event_days: ["id", "event_id", "day_date", "warehouse_time", "ready_time", "start_time", "end_time", "notes", "sort_order", "created_at", "updated_at"],
  event_day_crew: ["id", "event_day_id", "crew_member_id", "role_text", "notes", "created_at"],
  meetings: ["id", "title", "user_id", "starts_at", "ends_at", "location", "kind", "event_id", "notes", "done", "created_at"],
  quotes: ["id", "quote_number", "client_id", "client_name", "client_address", "venue", "subject", "event_id", "event_date", "quote_date", "print_date", "issue_date", "valid_until", "event_address", "event_contact_id", "event_contact_name", "event_contact_phone", "currency", "status", "discount_type", "discount_value", "vat_rate", "notes", "terms", "terms_text", "subtotal", "discount_amount", "total_before_vat", "vat_amount", "grand_total", "paperless_document_id", "paperless_document_number", "paperless_document_type", "paperless_url", "paperless_issued_at", "paperless_total", "paperless_status", "last_sent_at", "last_sent_to", "created_by", "created_at", "updated_at"],
  quote_sections: ["id", "quote_id", "name", "sort_order", "show_section_totals", "created_at"],
  quote_items: ["id", "quote_id", "section_id", "sort_order", "name", "description", "qty", "quantity", "unit", "unit_price", "line_total", "is_optional", "created_at"],
  shifts: ["id", "event_id", "crew_member_id", "role_title", "starts_at", "ends_at", "status", "notes", "created_at"],
  equipment_assignments: ["id", "equipment_item_id", "event_id", "quantity", "out_at", "returned_at", "notes", "created_at"],
  finance_entries: ["id", "event_id", "kind", "amount", "status", "doc_number", "issued_at", "due_at", "paid_at", "notes", "created_by", "created_at"],
  time_entries: ["id", "user_id", "work_date", "start_time", "end_time", "break_minutes", "day_type", "shift_type", "travel_km", "travel_amount", "event_id", "note", "status", "approved_by", "approved_at", "entry_source", "created_by", "manually_edited", "edited_by", "edited_at", "edit_count", "created_at", "updated_at"],
  time_entry_additions: ["id", "entry_id", "add_type", "hours", "rate", "amount", "note", "created_at"],
  paperless_documents: ["id", "quote_id", "event_id", "client_id", "doc_type", "doc_number", "doc_url", "external_id", "amount", "status", "created_by", "created_at"],
  documents: ["id", "event_id", "name", "url", "uploaded_by", "created_at"],
  crew_documents: ["id", "crew_member_id", "doc_type", "file_url", "file_name", "mime", "size", "expiry_date", "uploaded_by", "uploaded_at", "updated_at"],
  user_permissions: ["user_id", "module", "can_view", "can_edit"],
};

const BACKUP_TABLES = Object.keys(BACKUP_COLUMNS);
const BACKUP_NUMBERS = new Set("hourly_rate default_price default_vat_rate total_amount discount_value vat_rate subtotal discount_amount total_before_vat vat_amount grand_total paperless_total qty quantity unit_price line_total amount travel_km travel_amount hours rate".split(" "));
const BACKUP_INTEGERS = new Set("guest_count quantity_total quantity_out min_quantity sort_order break_minutes edit_count size".split(" "));
const BACKUP_BOOLEANS = new Set("is_active vat_included done show_section_totals is_optional manually_edited can_view can_edit".split(" "));
const BACKUP_ARRAYS = new Set(["terms", "default_terms", "crew_roles"]);
const BACKUP_DATES = new Set("event_date start_date end_date day_date quote_date print_date issue_date valid_until issued_at due_at paid_at work_date out_at expiry_date".split(" "));
const BACKUP_TIMES = new Set(["start_time", "end_time", "warehouse_time", "ready_time"]);

const BACKUP_REQUIRED = {
  profiles: ["email", "full_name"], clients: ["name"], price_catalog: ["name"], crew_members: ["full_name"], equipment_items: ["name"],
  events: ["title", "event_date"], event_days: ["event_id", "day_date"], event_day_crew: ["event_day_id", "crew_member_id"], meetings: ["title", "starts_at"],
  quotes: ["quote_number", "client_name"], quote_sections: ["quote_id", "name"], quote_items: ["quote_id", "name"], shifts: ["event_id", "crew_member_id", "starts_at"],
  equipment_assignments: ["equipment_item_id", "event_id", "quantity"], finance_entries: ["kind"], time_entries: ["user_id", "work_date"],
  time_entry_additions: ["entry_id", "add_type"], paperless_documents: ["doc_type"], documents: ["event_id", "name", "url"], crew_documents: ["crew_member_id", "doc_type", "file_url"],
};

const BACKUP_NOT_NULL = {
  profiles: ["role", "is_active", "approval_status", "created_at"], clients: ["created_at"], price_catalog: ["default_price", "vat_included", "is_active", "created_at"],
  crew_members: ["role_title", "crew_roles", "is_active", "created_at"], equipment_items: ["category", "quantity_total", "quantity_out", "min_quantity", "status", "created_at"],
  company_settings: ["company_name", "default_vat_rate", "default_terms", "quote_number_prefix", "updated_at"], events: ["event_type", "status", "total_amount", "created_at"],
  event_days: ["sort_order", "created_at", "updated_at"], event_day_crew: ["created_at"], meetings: ["kind", "done", "created_at"],
  quotes: ["quote_date", "currency", "status", "discount_type", "discount_value", "vat_rate", "terms", "created_at", "updated_at"], quote_sections: ["sort_order", "show_section_totals", "created_at"],
  quote_items: ["sort_order", "qty", "quantity", "unit_price", "is_optional", "created_at"], shifts: ["role_title", "status", "created_at"], equipment_assignments: ["out_at", "created_at"],
  finance_entries: ["amount", "status", "created_at"], time_entries: ["break_minutes", "day_type", "shift_type", "travel_km", "travel_amount", "status", "entry_source", "manually_edited", "edit_count", "created_at", "updated_at"],
  time_entry_additions: ["hours", "rate", "amount", "created_at"], paperless_documents: ["status", "created_at"], documents: ["created_at"], crew_documents: ["uploaded_at", "updated_at"], user_permissions: ["can_view", "can_edit"],
};

const BACKUP_ENUMS = {
  role: ["admin", "sales", "accounting", "crew", "warehouse"],
  approval_status: ["pending", "approved", "rejected"],
  module: ["calendar", "clients", "finance", "crew", "equipment", "users", "attendance", "quotes", "office", "backup", "search"],
  day_type: ["work", "vacation", "sick", "reserve", "holiday", "absence"],
  shift_type: ["day", "evening", "night"],
  entry_source: ["clock", "manual"],
  add_type: ["overtime_125", "overtime_150", "night", "shabbat", "holiday", "oncall", "meal", "travel", "other"],
  discount_type: ["percent", "fixed", "amount"],
  "events.status": ["ממתין לסגירה", "נסגר", "ממתין לתשלום", "שולם"],
  "meetings.kind": ["פגישה", "שיחה", "מעקב", "אירוע"],
  "finance_entries.kind": ["הצעת מחיר", "חוזה", "חשבונית", "תשלום", "הוצאה"],
  "finance_entries.status": ["ממתין", "שולם", "באיחור"],
  "shifts.status": ["משובץ", "אושר", "הגיע", "לא הגיע"],
  "equipment_items.status": ["במחסן", "בשטח", "בתיקון"],
  "quotes.status": ["draft", "sent", "approved", "rejected", "cancelled"],
  "time_entries.status": ["draft", "submitted", "approved"],
  "paperless_documents.status": ["issued", "failed", "check", "unverified", "pending"],
  "crew_documents.doc_type": ["id_card", "driver_license", "height_license"],
};

function backupValueValid(table, column, value) {
  if (column === "id" && table === "company_settings") return value === 1;
  if (value === null) return !(BACKUP_REQUIRED[table] || []).includes(column) && !(BACKUP_NOT_NULL[table] || []).includes(column);
  if (column === "id" || (column.endsWith("_id") && !["external_id", "paperless_document_id", "tax_id"].includes(column)) || ["created_by", "approved_by", "edited_by", "uploaded_by"].includes(column)) {
    return typeof value === "string" && BACKUP_UUID.test(value);
  }
  if (BACKUP_BOOLEANS.has(column)) return typeof value === "boolean";
  if (BACKUP_INTEGERS.has(column) || (column === "quantity" && table === "equipment_assignments")) {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= (column === "quantity" ? 1 : 0) && value <= (column === "size" ? Number.MAX_SAFE_INTEGER : 2147483647);
  }
  if (BACKUP_NUMBERS.has(column)) {
    return typeof value === "number" && Number.isFinite(value) &&
      (!((table === "time_entries" && ["travel_km", "travel_amount"].includes(column)) || (table === "time_entry_additions" && ["hours", "rate", "amount"].includes(column))) || value >= 0);
  }
  if (BACKUP_ARRAYS.has(column)) return Array.isArray(value) && value.every((item) => typeof item === "string");
  if (typeof value !== "string") return false;
  const choices = BACKUP_ENUMS[`${table}.${column}`] || BACKUP_ENUMS[column];
  if (choices && !choices.includes(value)) return false;
  if (BACKUP_DATES.has(column)) return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (BACKUP_TIMES.has(column)) return /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/.test(value);
  if (column.endsWith("_at")) return /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}(?::?\d{2})?)$/.test(value) && Number.isFinite(Date.parse(value));
  return true;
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

async function authorizeBackupCaller(headers, db, action = "view") {
  const userId = userIdFromAuth(headers);
  if (!userId) return { ok: false, status: 401, error: "unauthorized", message: "פג תוקף ההתחברות — יש להתחבר מחדש" };

  const profRows = await db.query(
    `SELECT id, email, role, is_active, approval_status FROM public.profiles WHERE id::text = $1 LIMIT 1`,
    [userId],
  );
  const prof = profRows[0];
  if (!prof) return { ok: false, status: 403, error: "forbidden", message: "אין לך הרשאה לבצע פעולה זו" };

  const isOwner = String(prof.email || "").trim().toLowerCase() === "a0525092333@gmail.com";
  if (isOwner) {
    return { ok: true, user_id: String(prof.id), email: prof.email, isAdmin: true, is_owner: true };
  }
  if (!prof.is_active || prof.approval_status !== "approved") {
    return { ok: false, status: 403, error: "forbidden", message: "החשבון אינו פעיל או ממתין לאישור" };
  }

  const permRows = await db.query(
    `SELECT can_view, can_edit FROM public.user_permissions WHERE user_id = $1 AND module = 'backup' LIMIT 1`,
    [prof.id],
  );
  const perm = permRows[0];
  const allowed = action === "edit" ? Boolean(perm?.can_edit) : Boolean(perm?.can_view || perm?.can_edit);
  if (!allowed) {
    return { ok: false, status: 403, error: "forbidden", message: "אין לך הרשאה למודול הגיבוי" };
  }
  return { ok: true, user_id: String(prof.id), email: prof.email, isAdmin: false, is_owner: false };
}

let schemaReady = false;
async function ensureBackupTables(db) {
  if (schemaReady) return;
  await db.query(`
    ALTER TABLE public.company_settings
      ADD COLUMN IF NOT EXISTS backup_drive_enabled boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS backup_drive_url text,
      ADD COLUMN IF NOT EXISTS backup_drive_folder text DEFAULT 'גיבויי נס מולטימדיה',
      ADD COLUMN IF NOT EXISTS backup_drive_token text;

    CREATE TABLE IF NOT EXISTS public.backups (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      created_at timestamptz NOT NULL DEFAULT now(),
      kind text NOT NULL DEFAULT 'manual',
      created_by uuid,
      created_by_email text,
      counts jsonb NOT NULL DEFAULT '{}'::jsonb,
      total_rows integer NOT NULL DEFAULT 0,
      size_bytes integer NOT NULL DEFAULT 0,
      payload jsonb,
      note text,
      drive_status text,
      drive_url text,
      drive_file_id text,
      drive_error text,
      drive_sent_at timestamptz
    );
  `).catch(() => {});
  schemaReady = true;
}

function canonicalJson(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}

async function computeChecksum(data) {
  const bytes = new TextEncoder().encode(canonicalJson(data));
  const digest = await subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function toIsoDate(val) {
  if (val instanceof Date && !Number.isNaN(val.getTime())) return val.toISOString().slice(0, 10);
  const s = String(val ?? "").trim();
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (m && Number.isFinite(Date.parse(m[1])) && new Date(m[1]).toISOString().slice(0, 10) === m[1]) return m[1];
  const d = new Date(s);
  return !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : null;
}

function toIsoTimestamp(val) {
  if (val instanceof Date && !Number.isNaN(val.getTime())) return val.toISOString();
  const s = String(val ?? "").trim();
  if (!s) return null;
  const d = new Date(s);
  return !Number.isNaN(d.getTime()) ? d.toISOString() : null;
}

function coerceColumnValue(table, col, raw) {
  const isPk = table === "user_permissions" ? col === "user_id" || col === "module" : col === "id";
  const mustExist =
    isPk ||
    (BACKUP_REQUIRED[table] || []).includes(col) ||
    (BACKUP_NOT_NULL[table] || []).includes(col);

  const isUuidCol =
    col === "id" ||
    (col.endsWith("_id") && !["external_id", "paperless_document_id", "tax_id"].includes(col)) ||
    ["created_by", "approved_by", "edited_by", "uploaded_by"].includes(col);

  if (col === "id" && table === "company_settings") return 1;

  if (isUuidCol) {
    const s = String(raw ?? "").trim().toLowerCase();
    if (BACKUP_UUID.test(s)) return s;
    return mustExist ? undefined : null;
  }

  if (BACKUP_BOOLEANS.has(col)) {
    if (raw === null || raw === undefined) return mustExist ? false : null;
    return Boolean(raw);
  }

  if (BACKUP_INTEGERS.has(col) || (col === "quantity" && table === "equipment_assignments")) {
    if (raw === null || raw === undefined || raw === "") {
      if (!mustExist) return null;
      return col === "quantity" && table === "equipment_assignments" ? 1 : 0;
    }
    const n = Math.round(Number(raw));
    const min = col === "quantity" && table === "equipment_assignments" ? 1 : 0;
    if (!Number.isFinite(n)) return mustExist ? min : null;
    return Math.max(min, Math.min(col === "size" ? Number.MAX_SAFE_INTEGER : 2147483647, n));
  }

  if (BACKUP_NUMBERS.has(col)) {
    if (raw === null || raw === undefined || raw === "") return mustExist ? 0 : null;
    const n = Number(raw);
    if (!Number.isFinite(n)) return mustExist ? 0 : null;
    const nonNeg =
      (table === "time_entries" && ["travel_km", "travel_amount"].includes(col)) ||
      (table === "time_entry_additions" && ["hours", "rate", "amount"].includes(col));
    return nonNeg ? Math.max(0, n) : n;
  }

  if (BACKUP_ARRAYS.has(col)) {
    if (Array.isArray(raw)) return raw.map((x) => String(x ?? ""));
    return mustExist ? [] : null;
  }

  const choices = BACKUP_ENUMS[`${table}.${col}`] || BACKUP_ENUMS[col];
  if (choices) {
    const s = String(raw ?? "").trim();
    if (choices.includes(s)) return s;
    if (isPk) return undefined;
    return mustExist ? choices[0] : null;
  }

  if (BACKUP_DATES.has(col)) {
    const d = toIsoDate(raw);
    if (d) return d;
    return mustExist ? new Date().toISOString().slice(0, 10) : null;
  }

  if (BACKUP_TIMES.has(col)) {
    const s = String(raw ?? "").trim();
    const m = s.match(/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?/);
    return m ? m[0] : null;
  }

  if (col.endsWith("_at")) {
    const ts = toIsoTimestamp(raw);
    if (ts) return ts;
    return mustExist ? new Date().toISOString() : null;
  }

  if (raw === null || raw === undefined) {
    if (!mustExist) return null;
    return col === "currency" ? "ILS" : "—";
  }
  const str = String(raw);
  if (!str && (BACKUP_REQUIRED[table] || []).includes(col)) return "—";
  return str;
}

async function buildCleanSnapshot(db, kind, email) {
  const data = {};
  const counts = {};
  const skipped = [...BACKUP_SKIPPED];
  let total = 0;

  for (const table of BACKUP_TABLES) {
    try {
      const rows = await db.query(`SELECT * FROM public."${table}"`);
      const pk = table === "user_permissions" ? ["user_id", "module"] : ["id"];
      const seenKeys = new Set();
      const validRows = [];

      for (const rawRow of rows) {
        const out = {};
        let skipRow = false;
        for (const col of BACKUP_COLUMNS[table]) {
          const coerced = coerceColumnValue(table, col, rawRow[col]);
          if (coerced === undefined || !backupValueValid(table, col, coerced)) {
            skipRow = true;
            break;
          }
          out[col] = coerced;
        }
        if (skipRow) continue;
        if (pk.some((k) => out[k] === null || out[k] === undefined)) continue;
        const key = JSON.stringify(pk.map((k) => out[k]));
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        validRows.push(out);
      }

      data[table] = validRows;
      counts[table] = validRows.length;
      total += validRows.length;
    } catch (e) {
      if (e?.code === "42P01") {
        skipped.push(table);
        continue;
      }
      throw e;
    }
  }

  return {
    meta: {
      app: "נס מולטימדיה",
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      checksum: await computeChecksum(data),
      created_at: new Date().toISOString(),
      kind,
      created_by_email: email ?? null,
      counts,
      total_rows: total,
      skipped,
    },
    data,
  };
}

async function sendToGoogleDrive(db, jsonString, filename, forceSend = false) {
  const rows = await db.query(
    `SELECT backup_drive_enabled, backup_drive_url, backup_drive_token, backup_drive_folder
     FROM public.company_settings WHERE id = 1`,
  );
  const s = rows[0] || {};
  if (!s.backup_drive_url || (!s.backup_drive_enabled && !forceSend)) {
    return { status: "skipped", url: null, error: null };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  try {
    const res = await fetch(s.backup_drive_url, {
      method: "POST",
      redirect: "follow",
      headers: { "content-type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        token: s.backup_drive_token || "",
        filename,
        folder: s.backup_drive_folder || "גיבויי נס מולטימדיה",
        content: jsonString,
      }),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok || !data?.ok) {
      return { status: "error", url: null, error: data?.error || `סיסמת שיתוף שגויה או הרשאת סקריפט חסרה (HTTP ${res.status})` };
    }
    const fileId = typeof data.fileId === "string" && /^[a-zA-Z0-9_-]{1,200}$/.test(data.fileId) ? data.fileId : null;
    return { status: "sent", fileId, url: fileId ? `https://drive.google.com/file/d/${fileId}/view` : data.url || null, error: null };
  } catch (e) {
    return { status: "error", url: null, error: e?.name === "AbortError" ? "פג הזמן לחיבור לדרייב" : "שגיאת תקשורת מול גוגל דרייב" };
  } finally {
    clearTimeout(timer);
  }
}

async function driveStatusPayload(db) {
  const settingsRows = await db.query(
    `SELECT backup_drive_enabled, backup_drive_folder,
            (NULLIF(backup_drive_url, '') IS NOT NULL) AS url_present,
            (NULLIF(backup_drive_token, '') IS NOT NULL) AS token_present
     FROM public.company_settings WHERE id = 1`,
  );
  const s = settingsRows[0] || {};
  const sent = await db.query(
    `SELECT drive_sent_at, drive_url FROM public.backups
     WHERE drive_status = 'sent' ORDER BY drive_sent_at DESC NULLS LAST LIMIT 1`,
  ).catch(() => []);
  const failed = await db.query(
    `SELECT drive_error FROM public.backups
     WHERE drive_status = 'error' ORDER BY created_at DESC LIMIT 1`,
  ).catch(() => []);
  return {
    enabled: Boolean(s.backup_drive_enabled),
    url: "",
    urlPresent: s.url_present === true,
    folder: s.backup_drive_folder || "גיבויי נס מולטימדיה",
    tokenPresent: s.token_present === true,
    lastSentAt: sent[0]?.drive_sent_at ? toIsoTimestamp(sent[0].drive_sent_at) : null,
    lastUrl: sent[0]?.drive_url ?? null,
    lastError: failed[0]?.drive_error ?? null,
  };
}

export async function handleBackupApi({ method, path, headers, json, db, fallbackHandler, reqCtx }) {
  await ensureBackupTables(db);

  if (path === "/api/backup/ping" && method === "GET") {
    return { status: 200, body: { ok: true, build: new Date().toISOString().slice(0, 19) } };
  }

  if (path === "/api/backup/status" && method === "GET") {
    const caller = await authorizeBackupCaller(headers, db, "view");
    if (!caller.ok) return { status: caller.status, body: { ok: false, error: caller.error, message: caller.message } };
    const rows = await db.query(
      `SELECT kind, max(created_at) AS last_at, count(*)::int AS n FROM public.backups GROUP BY kind`,
    );
    const manual = rows.find((r) => r.kind === "manual");
    const auto = rows.find((r) => r.kind === "auto");
    const backupCount = rows.reduce((sum, r) => sum + Number(r.n || 0), 0);
    const lastAutoIso = auto?.last_at ? toIsoTimestamp(auto.last_at) : null;
    const nextAutoDueAt = lastAutoIso
      ? new Date(new Date(lastAutoIso).getTime() + 7 * 86400000).toISOString()
      : new Date().toISOString();
    return {
      status: 200,
      body: {
        lastManualAt: manual?.last_at ? toIsoTimestamp(manual.last_at) : null,
        lastAutoAt: lastAutoIso,
        nextAutoDueAt,
        backupCount,
        autoEnabled: true,
      },
    };
  }

  if (path === "/api/backup/drive/status" && method === "GET") {
    const caller = await authorizeBackupCaller(headers, db, "view");
    if (!caller.ok) return { status: caller.status, body: { ok: false, error: caller.error, message: caller.message } };
    return { status: 200, body: await driveStatusPayload(db) };
  }

  if (path === "/api/backup/drive/settings" && method === "POST") {
    const caller = await authorizeBackupCaller(headers, db, "edit");
    if (!caller.ok) return { status: caller.status, body: { ok: false, error: caller.error, message: caller.message } };
    const body = json() || {};
    const url = typeof body.url === "string" && body.url.trim() ? body.url.trim() : null;
    if (url) {
      let parsed;
      try { parsed = new URL(url); } catch {
        return { status: 400, body: { ok: false, error: "invalid_url", message: "כתובת Web App אינה תקינה" } };
      }
      if (parsed.protocol !== "https:") {
        return { status: 400, body: { ok: false, error: "invalid_url", message: "כתובת Web App חייבת להתחיל ב-https://" } };
      }
    }
    const enabled = body.enabled !== undefined ? Boolean(body.enabled) : Boolean(url);
    const folder = String(body.folder || "").trim() || "גיבויי נס מולטימדיה";
    const token = typeof body.token === "string" && body.token.trim() ? body.token.trim() : null;

    await db.query(
      `UPDATE public.company_settings SET
         backup_drive_enabled = $1,
         backup_drive_url = COALESCE($2, backup_drive_url),
         backup_drive_folder = $3,
         backup_drive_token = COALESCE($4, backup_drive_token)
       WHERE id = 1`,
      [enabled, url, folder, token],
    );
    return { status: 200, body: await driveStatusPayload(db) };
  }

  if (path === "/api/backup/drive/test" && method === "POST") {
    const caller = await authorizeBackupCaller(headers, db, "edit");
    if (!caller.ok) return { status: caller.status, body: { ok: false, error: caller.error, message: caller.message } };
    const result = await sendToGoogleDrive(db, "בדיקת חיבור מגיבוי נס מולטימדיה", "בדיקת חיבור.txt", true);
    const message =
      result.status === "sent"
        ? "החיבור לגוגל דרייב עובד!"
        : result.status === "skipped"
          ? "הדבק את כתובת ה-Web App ולחץ קודם על 'שמור הגדרות'"
          : result.error || "החיבור לדרייב נכשל";
    return {
      status: 200,
      body: { ok: result.status === "sent", status: result.status, message, url: result.url || null },
    };
  }

  if ((path === "/api/backup/run" || path === "/api/backup/auto") && method === "POST") {
    const caller = await authorizeBackupCaller(headers, db, "edit");
    if (!caller.ok) return { status: caller.status, body: { ok: false, error: caller.error, message: caller.message } };

    if (path === "/api/backup/auto") {
      const lastRows = await db.query(`SELECT max(created_at) AS last_at FROM public.backups WHERE kind = 'auto'`);
      const lastAutoAt = lastRows[0]?.last_at ? toIsoTimestamp(lastRows[0].last_at) : null;
      if (lastAutoAt && Date.now() - new Date(lastAutoAt).getTime() < 7 * 86400000) {
        return { status: 200, body: { skipped: true, lastAutoAt } };
      }
    }

    const body = json() || {};
    const kind = path === "/api/backup/auto" || body.kind === "auto" ? "auto" : "manual";
    const snapshot = await buildCleanSnapshot(db, kind, caller.email);
    const payloadStr = JSON.stringify(snapshot);
    const size = Buffer.byteLength(payloadStr, "utf8");

    const inserted = await db.query(
      `INSERT INTO public.backups
       (kind, created_by, created_by_email, counts, total_rows, size_bytes, payload)
       VALUES ($1, $2::uuid, $3, $4::jsonb, $5, $6, $7::jsonb)
       RETURNING id, created_at`,
      [kind, caller.user_id, caller.email, JSON.stringify(snapshot.meta.counts), snapshot.meta.total_rows, size, payloadStr],
    );
    const row = inserted[0];
    const createdIso = toIsoTimestamp(row.created_at) || new Date().toISOString();

    await db.query(`DELETE FROM public.backups WHERE id IN (SELECT id FROM public.backups WHERE kind = 'auto' ORDER BY created_at DESC OFFSET 8)`).catch(() => {});
    await db.query(`DELETE FROM public.backups WHERE id IN (SELECT id FROM public.backups WHERE kind = 'manual' ORDER BY created_at DESC OFFSET 20)`).catch(() => {});

    const stamp = createdIso.slice(0, 16).replace("T", "-").replace(":", "");
    const drive = caller.isAdmin
      ? await sendToGoogleDrive(db, payloadStr, `nes-multimedia-backup-${stamp}.json`, false)
      : { status: "skipped", url: null, error: null };

    if (caller.isAdmin) {
      await db.query(
        `UPDATE public.backups
         SET drive_status = $1, drive_url = $2, drive_file_id = $3, drive_error = $4,
             drive_sent_at = CASE WHEN $1 = 'sent' THEN now() ELSE drive_sent_at END
         WHERE id = $5`,
        [drive.status, drive.url || null, drive.fileId || null, drive.error || null, row.id],
      ).catch(() => {});
    }

    return {
      status: 200,
      body: {
        skipped: false,
        id: row.id,
        created_at: createdIso,
        counts: snapshot.meta.counts,
        total_rows: snapshot.meta.total_rows,
        size_bytes: size,
        payload: snapshot,
        drive_status: caller.isAdmin ? drive.status : null,
        drive_url: caller.isAdmin ? drive.url ?? null : null,
        drive_error: caller.isAdmin ? drive.error ?? null : null,
      },
    };
  }

  if (path.startsWith("/api/backup/") && path.endsWith("/drive") && method === "POST") {
    const caller = await authorizeBackupCaller(headers, db, "edit");
    if (!caller.ok) return { status: caller.status, body: { ok: false, error: caller.error, message: caller.message } };
    const id = path.slice("/api/backup/".length, -"/drive".length);
    const rows = await db.query(`SELECT created_at, payload FROM public.backups WHERE id = $1`, [id]);
    if (!rows[0]?.payload) return { status: 404, body: { ok: false, error: "not_found", message: "הגיבוי לא נמצא" } };
    const stamp = (toIsoTimestamp(rows[0].created_at) || new Date().toISOString()).slice(0, 16).replace("T", "-").replace(":", "");
    const drive = await sendToGoogleDrive(db, JSON.stringify(rows[0].payload), `nes-multimedia-backup-${stamp}.json`, true);
    await db.query(
      `UPDATE public.backups
       SET drive_status = $1, drive_url = $2, drive_file_id = $3, drive_error = $4,
           drive_sent_at = CASE WHEN $1 = 'sent' THEN now() ELSE drive_sent_at END
       WHERE id = $5`,
      [drive.status, drive.url || null, drive.fileId || null, drive.error || null, id],
    ).catch(() => {});
    return {
      status: 200,
      body: {
        ok: drive.status === "sent",
        status: drive.status,
        message: drive.status === "sent" ? "הגיבוי נשלח לגוגל דרייב!" : drive.error || "השליחה לדרייב נכשלה",
        url: drive.url || null,
      },
    };
  }

  if (path.startsWith("/api/backup/") && path.endsWith("/download") && method === "GET") {
    const caller = await authorizeBackupCaller(headers, db, "view");
    if (!caller.ok) return { status: caller.status, body: { ok: false, error: caller.error, message: caller.message } };
    const id = decodeURIComponent(path.slice("/api/backup/".length, -"/download".length));
    const rows = await db.query(`SELECT created_at, payload FROM public.backups WHERE id = $1`, [id]);
    if (!rows[0]?.payload) return { status: 404, body: { ok: false, error: "not_found", message: "הגיבוי לא נמצא" } };
    const stamp = (toIsoTimestamp(rows[0].created_at) || new Date().toISOString()).slice(0, 16).replace("T", "-").replace(":", "");
    return {
      status: 200,
      body: JSON.stringify(rows[0].payload),
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="nes-multimedia-backup-${stamp}.json"`,
      },
    };
  }

  return await fallbackHandler(reqCtx);
}
// END OF FILE - server/backup.mjs
