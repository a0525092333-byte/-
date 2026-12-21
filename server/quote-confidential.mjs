import crypto from "node:crypto";

const OWNER_EMAIL = "a0525092333@gmail.com";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let tablesReady = false;
let neonSessionMeta = null;

const ROLE_LABELS_HE = {
  admin: "מנהל מערכת",
  sales: "סוכן מכירות",
  accounting: "הנהלת חשבונות",
};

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

async function resolveConfidentialCaller(headers, db) {
  const userId = userIdFromBearer(headers) || (await userIdFromSessionCookie(headers, db));
  if (!userId) return null;

  const [profRows, permRows] = await Promise.all([
    db.query(
      `SELECT id::text AS id, email, full_name, role, is_active, approval_status
       FROM public.profiles WHERE id::text = $1 LIMIT 1`,
      [String(userId)],
    ),
    db.query(
      `SELECT module, can_view, can_edit
       FROM public.user_permissions WHERE user_id::text = $1`,
      [String(userId)],
    ),
  ]);

  const prof = profRows[0];
  if (!prof) return null;

  const email = String(prof.email || "").trim().toLowerCase();
  const isOwner = email === OWNER_EMAIL;
  const isAdmin = isOwner || (prof.role === "admin" && prof.is_active !== false);
  const isApproved = isAdmin || (prof.is_active !== false && prof.approval_status === "approved");
  if (!isApproved) return { denied: true, status: 403, message: "החשבון אינו פעיל" };

  const rawRole = isAdmin ? "admin" : String(prof.role || "");
  // חסימה קשיחה לצוות שטח ומחסן — מידע מסווג מיועד אך ורק לצוות המשרד, הנה״ח ומנהל
  if (!isAdmin && (rawRole === "crew" || rawRole === "warehouse")) {
    return { denied: true, status: 403, message: "אין הרשאה לצפייה במידע מסווג" };
  }

  const perms = new Map(
    permRows.map((r) => [
      String(r.module),
      { view: Boolean(r.can_view || r.can_edit), edit: Boolean(r.can_edit) },
    ]),
  );
  const can = (mod, action = "view") =>
    isAdmin || Boolean(action === "edit" ? perms.get(mod)?.edit : perms.get(mod)?.view);

  const canView =
    isAdmin ||
    rawRole === "sales" ||
    rawRole === "accounting" ||
    can("quotes", "view") ||
    can("finance", "view");

  if (!canView) {
    return { denied: true, status: 403, message: "אין הרשאה לצפייה בתיעוד מסווג" };
  }

  const canEditAgreement =
    isAdmin ||
    rawRole === "sales" ||
    rawRole === "accounting" ||
    can("quotes", "edit") ||
    can("finance", "edit");

  const canEditPayment =
    isAdmin ||
    rawRole === "accounting" ||
    can("finance", "edit");

  return {
    denied: false,
    userId: prof.id,
    email,
    fullName: String(prof.full_name || "").trim() || email,
    role: rawRole,
    roleLabel: ROLE_LABELS_HE[rawRole] || "צוות משרד",
    isAdmin,
    canView,
    canEditAgreement,
    canEditPayment,
  };
}

export async function ensureQuoteConfidentialTables(db) {
  if (tablesReady || !db?.query) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS public.quote_confidential (
      quote_id uuid PRIMARY KEY REFERENCES public.quotes(id) ON DELETE CASCADE,
      has_producer boolean NOT NULL DEFAULT false,
      producer_name text,
      producer_phone text,
      commission_mode text NOT NULL DEFAULT 'spread'
        CHECK (commission_mode IN ('spread', 'fixed', 'percent')),
      agreed_supplier_net numeric(12, 2),
      commission_value numeric(12, 2),
      computed_commission_net numeric(12, 2) NOT NULL DEFAULT 0,
      agreement_terms text,
      internal_notes text,
      payment_status text NOT NULL DEFAULT 'pending'
        CHECK (payment_status IN ('pending', 'approved_to_pay', 'paid')),
      producer_invoice_number text,
      paid_at date,
      created_by text,
      created_by_name text,
      updated_by text,
      updated_by_name text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.quote_confidential ENABLE ROW LEVEL SECURITY;

    CREATE TABLE IF NOT EXISTS public.quote_confidential_audit (
      id uuid PRIMARY KEY,
      quote_id uuid NOT NULL REFERENCES public.quotes(id) ON DELETE CASCADE,
      actor_id text,
      actor_name text NOT NULL,
      actor_role text,
      action_summary text NOT NULL,
      snapshot jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_quote_conf_audit_quote
      ON public.quote_confidential_audit (quote_id, created_at DESC);
    ALTER TABLE public.quote_confidential_audit ENABLE ROW LEVEL SECURITY;

    CREATE TABLE IF NOT EXISTS public.subcontractors (
      id uuid PRIMARY KEY,
      name text NOT NULL,
      company_name text,
      tax_id text,
      contact_name text,
      phone text,
      email text,
      specialty text,
      bank_details text,
      notes text,
      is_active boolean NOT NULL DEFAULT true,
      created_by text,
      created_by_name text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.subcontractors ENABLE ROW LEVEL SECURITY;

    CREATE TABLE IF NOT EXISTS public.quote_subcontractors (
      id uuid PRIMARY KEY,
      quote_id uuid NOT NULL REFERENCES public.quotes(id) ON DELETE CASCADE,
      event_id uuid REFERENCES public.events(id) ON DELETE SET NULL,
      subcontractor_id uuid NOT NULL REFERENCES public.subcontractors(id) ON DELETE RESTRICT,
      service_description text,
      amount_before_vat numeric(12, 2) NOT NULL DEFAULT 0,
      vat_rate numeric(5, 2) NOT NULL DEFAULT 18,
      amount_total numeric(12, 2) NOT NULL DEFAULT 0,
      payment_status text NOT NULL DEFAULT 'unpaid'
        CHECK (payment_status IN ('unpaid', 'paid')),
      subcontractor_invoice_number text,
      paid_at date,
      paid_by text,
      paid_by_name text,
      finance_entry_id uuid REFERENCES public.finance_entries(id) ON DELETE SET NULL,
      notes text,
      created_by text,
      created_by_name text,
      updated_by text,
      updated_by_name text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_quote_subcontractors_quote
      ON public.quote_subcontractors (quote_id);
    CREATE INDEX IF NOT EXISTS idx_quote_subcontractors_event
      ON public.quote_subcontractors (event_id);
    CREATE INDEX IF NOT EXISTS idx_quote_subcontractors_sub
      ON public.quote_subcontractors (subcontractor_id);
    ALTER TABLE public.quote_subcontractors ENABLE ROW LEVEL SECURITY;
  `);
  tablesReady = true;
}

function toCleanNum(val) {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100) / 100;
}

function computeCommissionNet({ hasProducer, mode, quoteNetBeforeVat, agreedSupplierNet, commissionValue }) {
  if (!hasProducer) return 0;
  const qNet = Math.max(0, Number(quoteNetBeforeVat) || 0);
  if (mode === "spread") {
    if (agreedSupplierNet === null || agreedSupplierNet === undefined) return 0;
    return Math.round(Math.max(0, qNet - Number(agreedSupplierNet)) * 100) / 100;
  }
  if (mode === "fixed") {
    return Math.round(Math.max(0, Number(commissionValue) || 0) * 100) / 100;
  }
  if (mode === "percent") {
    const pct = Math.max(0, Number(commissionValue) || 0);
    return Math.round(qNet * (pct / 100) * 100) / 100;
  }
  return 0;
}

function formatMoneyIl(n) {
  const num = Number(n) || 0;
  return `₪${num.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

function paymentStatusLabel(st) {
  if (st === "paid") return "שולם למפיק";
  if (st === "approved_to_pay") return "מאושר לתשלום";
  return "ממתין לגבייה מהלקוח";
}

function modeSummaryHe(rec) {
  if (!rec.has_producer) return "ללא עמלת מפיק";
  const cNet = formatMoneyIl(rec.computed_commission_net);
  if (rec.commission_mode === "spread") {
    return `פער מחירים (מחיר ספק מוסכם: ${formatMoneyIl(rec.agreed_supplier_net)} לפני מע״מ ← עמלת מפיק: ${cNet} + מע״מ)`;
  }
  if (rec.commission_mode === "percent") {
    return `${Number(rec.commission_value || 0)}% לפני מע״מ (${cNet} + מע״מ)`;
  }
  return `סכום קבוע ${cNet} + מע״מ`;
}

function buildAuditSummary(prev, next, subAuditNote = "") {
  const parts = [];
  if (!prev) {
    if (next.has_producer) {
      parts.push(`הוגדר הסכם מפיק (${next.producer_name || "ללא שם"}): ${modeSummaryHe(next)}`);
    }
    if (next.internal_notes) {
      parts.push("נוספה הערה מסווגת להצעה");
    }
    if (next.payment_status && next.payment_status !== "pending") {
      parts.push(`סטטוס תשלום עמלה: ${paymentStatusLabel(next.payment_status)}${next.producer_invoice_number ? ` (חשבונית מפיק ${next.producer_invoice_number})` : ""}`);
    }
    if (subAuditNote) parts.push(subAuditNote);
    return parts.join(" · ") || "נשמר תיעוד מסווג להצעה";
  }

  if (!prev.has_producer && next.has_producer) {
    parts.push(`נוסף הסכם מפיק (${next.producer_name || "ללא שם"}): ${modeSummaryHe(next)}`);
  } else if (prev.has_producer && !next.has_producer) {
    parts.push(`בוטל סימון עמלת מפיק (היה: ${prev.producer_name || "ללא שם"})`);
  } else if (next.has_producer) {
    if ((prev.producer_name || "") !== (next.producer_name || "")) {
      parts.push(`שם מפיק עודכן מ-"${prev.producer_name || "—"}" ל-"${next.producer_name || "—"}"`);
    }
    const prevModeSig = `${prev.commission_mode}:${prev.agreed_supplier_net ?? ""}:${prev.commission_value ?? ""}`;
    const nextModeSig = `${next.commission_mode}:${next.agreed_supplier_net ?? ""}:${next.commission_value ?? ""}`;
    if (prevModeSig !== nextModeSig) {
      parts.push(`עודכן תחשיב העמלה: ${modeSummaryHe(next)}`);
    }
    if ((prev.agreement_terms || "") !== (next.agreement_terms || "")) {
      parts.push("עודכנו תנאי ההסכם מול המפיק");
    }
  }

  if (
    prev.payment_status !== next.payment_status ||
    (prev.producer_invoice_number || "") !== (next.producer_invoice_number || "")
  ) {
    parts.push(
      `סטטוס תשלום עמלה: ${paymentStatusLabel(next.payment_status)}${
        next.producer_invoice_number ? ` (חשבונית מפיק: ${next.producer_invoice_number})` : ""
      }`,
    );
  }

  if ((prev.internal_notes || "") !== (next.internal_notes || "")) {
    parts.push(next.internal_notes ? "עודכנו ההערות המסווגות בהצעה" : "נוקו ההערות המסווגות");
  }

  if (subAuditNote) parts.push(subAuditNote);

  return parts.join(" · ");
}

function normalizeDbRecord(row, quoteRow) {
  const quoteNet = Number(quoteRow?.total_before_vat ?? 0) || 0;
  const vatRate = Number(quoteRow?.vat_rate ?? 18) || 18;
  if (!row) return null;

  const hasProducer = Boolean(row.has_producer);
  const mode = ["spread", "fixed", "percent"].includes(row.commission_mode) ? row.commission_mode : "spread";
  const agreedSupplierNet = row.agreed_supplier_net !== null && row.agreed_supplier_net !== undefined ? Number(row.agreed_supplier_net) : null;
  const commissionValue = row.commission_value !== null && row.commission_value !== undefined ? Number(row.commission_value) : null;
  const liveCommissionNet = computeCommissionNet({
    hasProducer,
    mode,
    quoteNetBeforeVat: quoteNet,
    agreedSupplierNet,
    commissionValue,
  });

  return {
    quote_id: String(row.quote_id),
    quote_number: quoteRow?.quote_number ?? null,
    quote_total_before_vat: quoteNet,
    quote_vat_rate: vatRate,
    has_producer: hasProducer,
    producer_name: row.producer_name ?? "",
    producer_phone: row.producer_phone ?? "",
    commission_mode: mode,
    agreed_supplier_net: agreedSupplierNet,
    commission_value: commissionValue,
    computed_commission_net: liveCommissionNet,
    computed_commission_gross: Math.round(liveCommissionNet * (1 + vatRate / 100) * 100) / 100,
    agreement_terms: row.agreement_terms ?? "",
    internal_notes: row.internal_notes ?? "",
    payment_status: ["pending", "approved_to_pay", "paid"].includes(row.payment_status) ? row.payment_status : "pending",
    producer_invoice_number: row.producer_invoice_number ?? "",
    paid_at: row.paid_at ? String(row.paid_at).slice(0, 10) : "",
    created_by: row.created_by ?? null,
    created_by_name: row.created_by_name ?? null,
    updated_by: row.updated_by ?? null,
    updated_by_name: row.updated_by_name ?? null,
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? null,
  };
}

function normalizeQuoteSubcontractorRow(row) {
  return {
    id: String(row.id),
    quote_id: String(row.quote_id),
    event_id: row.event_id ? String(row.event_id) : null,
    subcontractor_id: String(row.subcontractor_id),
    subcontractor_name: row.subcontractor_name ?? "",
    subcontractor_company: row.subcontractor_company ?? "",
    subcontractor_tax_id: row.subcontractor_tax_id ?? "",
    subcontractor_phone: row.subcontractor_phone ?? "",
    subcontractor_specialty: row.subcontractor_specialty ?? "",
    service_description: row.service_description ?? "",
    amount_before_vat: Number(row.amount_before_vat ?? 0) || 0,
    vat_rate: Number(row.vat_rate ?? 18) || 0,
    amount_total: Number(row.amount_total ?? 0) || 0,
    payment_status: row.payment_status === "paid" ? "paid" : "unpaid",
    subcontractor_invoice_number: row.subcontractor_invoice_number ?? "",
    paid_at: row.paid_at ? String(row.paid_at).slice(0, 10) : "",
    paid_by_name: row.paid_by_name ?? "",
    finance_entry_id: row.finance_entry_id ? String(row.finance_entry_id) : null,
    notes: row.notes ?? "",
    event_status: row.event_status ?? null,
    is_client_paid: row.event_status === "שולם",
  };
}

async function fetchQuoteSubcontractors(db, quoteIds) {
  if (!quoteIds.length) return [];
  const rows = await db.query(
    `SELECT qs.*,
            s.name AS subcontractor_name,
            s.company_name AS subcontractor_company,
            s.tax_id AS subcontractor_tax_id,
            s.phone AS subcontractor_phone,
            s.specialty AS subcontractor_specialty,
            e.status AS event_status
     FROM public.quote_subcontractors qs
     JOIN public.subcontractors s ON s.id = qs.subcontractor_id
     LEFT JOIN public.quotes q ON q.id = qs.quote_id
     LEFT JOIN public.events e ON e.id = COALESCE(qs.event_id, q.event_id)
     WHERE qs.quote_id = ANY($1::uuid[])
     ORDER BY qs.created_at ASC`,
    [quoteIds],
  );
  return rows.map(normalizeQuoteSubcontractorRow);
}

export async function handleQuoteConfidentialApi({ method, path, headers, json, db }) {
  const quoteMatch = path.match(/^\/api\/quotes\/([^/]+)\/confidential$/);
  const eventMatch = method === "GET" ? path.match(/^\/api\/events\/([^/]+)\/confidential$/) : null;
  const isSubDirectoryRoute = path === "/api/confidential/subcontractors";

  if (!quoteMatch && !eventMatch && !isSubDirectoryRoute) return null;

  const caller = await resolveConfidentialCaller(headers, db);
  if (!caller) {
    return { status: 401, body: { ok: false, message: "פג תוקף החיבור — התחבר מחדש" } };
  }
  if (caller.denied) {
    return { status: caller.status || 403, body: { ok: false, message: caller.message } };
  }

  await ensureQuoteConfidentialTables(db);

  // מאגר קבלני משנה עבור חלונית "סיווג גבוה" בהצעת מחיר (גלוי רק למשרד, הנה״ח ומנהל)
  if (isSubDirectoryRoute) {
    if (method === "GET") {
      const rows = await db.query(
        `SELECT id::text AS id, name, company_name, tax_id, contact_name, phone, email, specialty, is_active
         FROM public.subcontractors
         WHERE is_active = true
         ORDER BY name ASC`,
      );
      return {
        status: 200,
        headers: { "cache-control": "no-store" },
        body: { ok: true, subcontractors: rows },
      };
    }

    if (method === "POST") {
      if (!caller.canEditAgreement) {
        return { status: 403, body: { ok: false, message: "אין הרשאה להוספת קבלן משנה" } };
      }
      let body = {};
      try { body = json() || {}; } catch { body = {}; }
      const name = String(body.name ?? "").trim().slice(0, 160);
      if (!name) {
        return { status: 400, body: { ok: false, message: "נא להזין את שם קבלן המשנה" } };
      }
      const id = crypto.randomUUID();
      const rows = await db.query(
        `INSERT INTO public.subcontractors (
           id, name, company_name, tax_id, contact_name, phone, email, specialty, notes,
           is_active, created_by, created_by_name, created_at, updated_at
         )
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, true, $10, $11, now(), now())
         RETURNING id::text AS id, name, company_name, tax_id, contact_name, phone, email, specialty, is_active`,
        [
          id,
          name,
          String(body.company_name ?? "").trim().slice(0, 160) || null,
          String(body.tax_id ?? "").trim().slice(0, 40) || null,
          String(body.contact_name ?? "").trim().slice(0, 120) || null,
          String(body.phone ?? "").trim().slice(0, 40) || null,
          String(body.email ?? "").trim().slice(0, 160) || null,
          String(body.specialty ?? "").trim().slice(0, 120) || null,
          String(body.notes ?? "").trim().slice(0, 1000) || null,
          caller.userId,
          caller.fullName,
        ],
      );
      return { status: 200, body: { ok: true, subcontractor: rows[0] } };
    }

    return { status: 405, body: { ok: false, message: "Method not allowed" } };
  }

  // 1. שליפת מידע מסווג לפי אירוע (עבור לשונית כספים ומסך הנה״ח של האירוע)
  if (eventMatch) {
    const eventId = eventMatch[1];
    if (!UUID_RE.test(eventId)) {
      return { status: 400, body: { ok: false, message: "מזהה אירוע לא תקין" } };
    }
    const quotes = await db.query(
      `SELECT id, quote_number, total_before_vat, vat_rate, client_name
       FROM public.quotes
       WHERE event_id = $1::uuid
       ORDER BY updated_at DESC NULLS LAST, created_at DESC`,
      [eventId],
    );
    if (!quotes.length) {
      return {
        status: 200,
        headers: { "cache-control": "no-store" },
        body: {
          ok: true,
          items: [],
          subcontractors: [],
          permissions: { canEditAgreement: caller.canEditAgreement, canEditPayment: caller.canEditPayment },
        },
      };
    }

    const qIds = quotes.map((q) => q.id);
    const [confRows, auditRows, subRows] = await Promise.all([
      db.query(`SELECT * FROM public.quote_confidential WHERE quote_id = ANY($1::uuid[])`, [qIds]),
      db.query(
        `SELECT * FROM public.quote_confidential_audit
         WHERE quote_id = ANY($1::uuid[])
         ORDER BY created_at DESC LIMIT 40`,
        [qIds],
      ),
      fetchQuoteSubcontractors(db, qIds),
    ]);

    const confByQuote = new Map(confRows.map((r) => [String(r.quote_id), r]));
    const items = quotes
      .map((q) => {
        const rec = normalizeDbRecord(confByQuote.get(String(q.id)), q);
        const qSubs = subRows.filter((s) => s.quote_id === String(q.id));
        if ((!rec || (!rec.has_producer && !rec.internal_notes.trim())) && !qSubs.length) return null;
        return {
          ...(rec || {
            quote_id: String(q.id),
            quote_number: q.quote_number,
            has_producer: false,
            internal_notes: "",
          }),
          subcontractors: qSubs,
          audit: auditRows.filter((a) => String(a.quote_id) === String(q.id)).slice(0, 15),
        };
      })
      .filter(Boolean);

    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        ok: true,
        items,
        subcontractors: subRows,
        permissions: { canEditAgreement: caller.canEditAgreement, canEditPayment: caller.canEditPayment },
      },
    };
  }

  // 2. שליפה ושמירה של מידע מסווג לפי הצעת מחיר
  const quoteId = quoteMatch[1];
  if (!UUID_RE.test(quoteId)) {
    return { status: 400, body: { ok: false, message: "מזהה הצעה לא תקין" } };
  }

  const quoteRows = await db.query(
    `SELECT id, quote_number, total_before_vat, vat_rate, client_name, event_id
     FROM public.quotes WHERE id = $1::uuid LIMIT 1`,
    [quoteId],
  );
  const quoteRow = quoteRows[0];
  if (!quoteRow) {
    return { status: 404, body: { ok: false, message: "הצעת המחיר לא נמצאה" } };
  }

  if (method === "GET") {
    const [confRows, auditRows, subRows, directoryRows] = await Promise.all([
      db.query(`SELECT * FROM public.quote_confidential WHERE quote_id = $1::uuid LIMIT 1`, [quoteId]),
      db.query(
        `SELECT id, quote_id, actor_id, actor_name, actor_role, action_summary, created_at
         FROM public.quote_confidential_audit
         WHERE quote_id = $1::uuid
         ORDER BY created_at DESC LIMIT 30`,
        [quoteId],
      ),
      fetchQuoteSubcontractors(db, [quoteId]),
      db.query(
        `SELECT id::text AS id, name, company_name, tax_id, contact_name, phone, specialty, is_active
         FROM public.subcontractors
         WHERE is_active = true
         ORDER BY name ASC`,
      ),
    ]);

    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        ok: true,
        record: normalizeDbRecord(confRows[0] || null, quoteRow),
        subcontractors: subRows,
        subcontractorsDirectory: directoryRows,
        quoteMeta: {
          quote_number: quoteRow.quote_number,
          total_before_vat: Number(quoteRow.total_before_vat ?? 0) || 0,
          vat_rate: Number(quoteRow.vat_rate ?? 18) || 18,
          event_id: quoteRow.event_id ?? null,
        },
        audit: auditRows,
        permissions: {
          canEditAgreement: caller.canEditAgreement,
          canEditPayment: caller.canEditPayment,
        },
      },
    };
  }

  if (method === "POST") {
    if (!caller.canEditAgreement && !caller.canEditPayment) {
      return { status: 403, body: { ok: false, message: "אין הרשאה לעדכון התיעוד המסווג" } };
    }

    let body = {};
    try {
      body = json() || {};
    } catch {
      body = {};
    }

    const existingRows = await db.query(
      `SELECT * FROM public.quote_confidential WHERE quote_id = $1::uuid LIMIT 1`,
      [quoteId],
    );
    const prevRow = existingRows[0] || null;
    const prevNorm = normalizeDbRecord(prevRow, quoteRow);

    const lockedPaidTerms = prevRow?.payment_status === "paid" && !caller.canEditPayment;
    const paymentOnly = Boolean(body.paymentOnly);
    const hasSubcontractorsField = Array.isArray(body.subcontractors);

    let hasProducer;
    let producerName;
    let producerPhone;
    let commissionMode;
    let agreedSupplierNet;
    let commissionValue;
    let agreementTerms;
    let internalNotes;

    if (paymentOnly || lockedPaidTerms || body.subcontractorsOnly === true) {
      hasProducer = Boolean(prevRow?.has_producer);
      producerName = prevRow?.producer_name ?? null;
      producerPhone = prevRow?.producer_phone ?? null;
      commissionMode = prevRow?.commission_mode ?? "spread";
      agreedSupplierNet =
        prevRow?.agreed_supplier_net !== null && prevRow?.agreed_supplier_net !== undefined
          ? Number(prevRow.agreed_supplier_net)
          : null;
      commissionValue =
        prevRow?.commission_value !== null && prevRow?.commission_value !== undefined
          ? Number(prevRow.commission_value)
          : null;
      agreementTerms = prevRow?.agreement_terms ?? null;
      internalNotes =
        !paymentOnly && typeof body.internal_notes === "string"
          ? body.internal_notes.trim().slice(0, 4000) || null
          : (prevRow?.internal_notes ?? null);
    } else {
      hasProducer = Boolean(body.has_producer);
      producerName = String(body.producer_name ?? "").trim().slice(0, 140) || null;
      producerPhone = String(body.producer_phone ?? "").trim().slice(0, 40) || null;
      commissionMode = ["spread", "fixed", "percent"].includes(body.commission_mode)
        ? body.commission_mode
        : "spread";
      agreedSupplierNet = hasProducer && commissionMode === "spread" ? toCleanNum(body.agreed_supplier_net) : null;
      commissionValue = hasProducer && commissionMode !== "spread" ? toCleanNum(body.commission_value) : null;
      agreementTerms = hasProducer ? String(body.agreement_terms ?? "").trim().slice(0, 2000) || null : null;
      internalNotes = String(body.internal_notes ?? "").trim().slice(0, 4000) || null;

      if (hasProducer && !producerName) {
        return { status: 400, body: { ok: false, message: "נא להזין את שם המפיק / המתווך בעסקה" } };
      }
    }

    let paymentStatus = prevRow?.payment_status || "pending";
    let producerInvoiceNumber = prevRow?.producer_invoice_number || null;
    let paidAt = prevRow?.paid_at ? String(prevRow.paid_at).slice(0, 10) : null;

    if (caller.canEditPayment && hasProducer) {
      if (["pending", "approved_to_pay", "paid"].includes(body.payment_status)) {
        paymentStatus = body.payment_status;
      }
      if (body.producer_invoice_number !== undefined) {
        producerInvoiceNumber = String(body.producer_invoice_number ?? "").trim().slice(0, 80) || null;
      }
      if (paymentStatus === "paid") {
        const rawPaidAt = String(body.paid_at ?? "").trim().slice(0, 10);
        paidAt = /^\d{4}-\d{2}-\d{2}$/.test(rawPaidAt)
          ? rawPaidAt
          : paidAt || new Date().toISOString().slice(0, 10);
      } else if (body.paid_at === "" || paymentStatus === "pending") {
        paidAt = null;
      }
    } else if (!hasProducer) {
      paymentStatus = "pending";
      producerInvoiceNumber = null;
      paidAt = null;
    }

    // סנכרון קבלני משנה המשויכים להצעה (אם נשלח מערך subcontractors מהלקוח)
    let subAuditNote = "";
    if (hasSubcontractorsField && caller.canEditAgreement) {
      const existingSubs = await db.query(
        `SELECT * FROM public.quote_subcontractors WHERE quote_id = $1::uuid`,
        [quoteId],
      );
      const existingById = new Map(existingSubs.map((r) => [String(r.id), r]));
      const incoming = body.subcontractors;
      const defaultVatRate = Number(quoteRow.vat_rate ?? 18) || 18;

      const normalizedIncoming = [];
      for (const rawItem of incoming) {
        const subId = String(rawItem?.subcontractor_id ?? "").trim();
        if (!UUID_RE.test(subId)) {
          return { status: 400, body: { ok: false, message: "נא לבחור קבלן משנה תקין מהמאגר" } };
        }
        const netVal = toCleanNum(rawItem?.amount_before_vat);
        if (netVal === null || netVal <= 0) {
          return { status: 400, body: { ok: false, message: "נא להזין סכום גדול מאפס עבור קבלן המשנה" } };
        }
        const vatRate =
          rawItem?.vat_rate !== undefined && rawItem?.vat_rate !== null && rawItem?.vat_rate !== ""
            ? Math.max(0, Math.min(100, Number(rawItem.vat_rate) || 0))
            : defaultVatRate;
        const totalVal =
          rawItem?.amount_total !== undefined && Number(rawItem.amount_total) > 0
            ? Math.round(Number(rawItem.amount_total) * 100) / 100
            : Math.round(netVal * (1 + vatRate / 100) * 100) / 100;

        const itemId = UUID_RE.test(String(rawItem?.id ?? "")) ? String(rawItem.id) : crypto.randomUUID();
        normalizedIncoming.push({
          id: itemId,
          subcontractor_id: subId,
          service_description: String(rawItem?.service_description ?? "").trim().slice(0, 500) || null,
          amount_before_vat: netVal,
          vat_rate: vatRate,
          amount_total: totalVal,
          notes: String(rawItem?.notes ?? "").trim().slice(0, 1000) || null,
        });
      }

      const incomingIds = new Set(normalizedIncoming.map((x) => x.id));
      for (const oldRow of existingSubs) {
        if (oldRow.payment_status === "paid" && !incomingIds.has(String(oldRow.id))) {
          return {
            status: 409,
            body: {
              ok: false,
              message: "לא ניתן להסיר קבלן משנה שכבר סומן כשולם — יש לבטל תחילה את התשלום בלשונית קבלני משנה בהנה״ח",
            },
          };
        }
      }

      const toDeleteIds = existingSubs
        .filter((r) => r.payment_status !== "paid" && !incomingIds.has(String(r.id)))
        .map((r) => r.id);

      if (toDeleteIds.length > 0) {
        await db.query(
          `DELETE FROM public.quote_subcontractors WHERE quote_id = $1::uuid AND id = ANY($2::uuid[])`,
          [quoteId, toDeleteIds],
        );
      }

      for (const item of normalizedIncoming) {
        const prevSub = existingById.get(item.id);
        if (prevSub && prevSub.payment_status === "paid") {
          // שורת קבלן שכבר שולמה — שומרים על הסכומים ושורת ההוצאה המקושרת ומאפשרים עדכון תיאור/הערות בלבד
          await db.query(
            `UPDATE public.quote_subcontractors
             SET service_description = $1,
                 notes = $2,
                 event_id = COALESCE($3::uuid, event_id),
                 updated_by = $4,
                 updated_by_name = $5,
                 updated_at = now()
             WHERE id = $6::uuid AND quote_id = $7::uuid`,
            [
              item.service_description,
              item.notes,
              quoteRow.event_id || null,
              caller.userId,
              caller.fullName,
              item.id,
              quoteId,
            ],
          );
        } else if (prevSub) {
          await db.query(
            `UPDATE public.quote_subcontractors
             SET subcontractor_id = $1::uuid,
                 event_id = $2::uuid,
                 service_description = $3,
                 amount_before_vat = $4,
                 vat_rate = $5,
                 amount_total = $6,
                 notes = $7,
                 updated_by = $8,
                 updated_by_name = $9,
                 updated_at = now()
             WHERE id = $10::uuid AND quote_id = $11::uuid`,
            [
              item.subcontractor_id,
              quoteRow.event_id || null,
              item.service_description,
              item.amount_before_vat,
              item.vat_rate,
              item.amount_total,
              item.notes,
              caller.userId,
              caller.fullName,
              item.id,
              quoteId,
            ],
          );
        } else {
          await db.query(
            `INSERT INTO public.quote_subcontractors (
               id, quote_id, event_id, subcontractor_id,
               service_description, amount_before_vat, vat_rate, amount_total,
               payment_status, notes,
               created_by, created_by_name, updated_by, updated_by_name,
               created_at, updated_at
             )
             VALUES (
               $1::uuid, $2::uuid, $3::uuid, $4::uuid,
               $5, $6, $7, $8,
               'unpaid', $9,
               $10, $11, $10, $11,
               now(), now()
             )`,
            [
              item.id,
              quoteId,
              quoteRow.event_id || null,
              item.subcontractor_id,
              item.service_description,
              item.amount_before_vat,
              item.vat_rate,
              item.amount_total,
              item.notes,
              caller.userId,
              caller.fullName,
            ],
          );
        }
      }

      if (existingSubs.length !== normalizedIncoming.length || normalizedIncoming.length > 0) {
        const totalSubsNet = normalizedIncoming.reduce((s, x) => s + x.amount_before_vat, 0);
        subAuditNote =
          normalizedIncoming.length > 0
            ? `עודכנו קבלני משנה בהצעה (${normalizedIncoming.length} קבלנים, סה״כ ${formatMoneyIl(totalSubsNet)} לפני מע״מ)`
            : "הוסרו קבלני המשנה מההצעה";
      }
    }

    const updatedSubRows = await fetchQuoteSubcontractors(db, [quoteId]);

    if (!prevRow && !hasProducer && !internalNotes && !updatedSubRows.length && !subAuditNote) {
      return {
        status: 200,
        body: {
          ok: true,
          record: null,
          subcontractors: [],
          audit: [],
          permissions: { canEditAgreement: caller.canEditAgreement, canEditPayment: caller.canEditPayment },
        },
      };
    }

    const liveQuoteNet =
      body.quote_net_override !== undefined && Number.isFinite(Number(body.quote_net_override))
        ? Number(body.quote_net_override)
        : Number(quoteRow.total_before_vat ?? 0) || 0;

    const computedCommissionNet = computeCommissionNet({
      hasProducer,
      mode: commissionMode,
      quoteNetBeforeVat: liveQuoteNet,
      agreedSupplierNet,
      commissionValue,
    });

    const nextCandidate = {
      has_producer: hasProducer,
      producer_name: producerName ?? "",
      producer_phone: producerPhone ?? "",
      commission_mode: commissionMode,
      agreed_supplier_net: agreedSupplierNet,
      commission_value: commissionValue,
      computed_commission_net: computedCommissionNet,
      agreement_terms: agreementTerms ?? "",
      internal_notes: internalNotes ?? "",
      payment_status: paymentStatus,
      producer_invoice_number: producerInvoiceNumber ?? "",
      paid_at: paidAt ?? "",
      subcontractors_count: updatedSubRows.length,
    };

    const summary = buildAuditSummary(prevNorm, nextCandidate, subAuditNote);

    let savedConfRow = prevRow;
    if (prevRow || hasProducer || internalNotes) {
      const upsertedRows = await db.query(
        `INSERT INTO public.quote_confidential (
           quote_id, has_producer, producer_name, producer_phone,
           commission_mode, agreed_supplier_net, commission_value, computed_commission_net,
           agreement_terms, internal_notes,
           payment_status, producer_invoice_number, paid_at,
           created_by, created_by_name, updated_by, updated_by_name,
           created_at, updated_at
         )
         VALUES (
           $1::uuid, $2, $3, $4,
           $5, $6, $7, $8,
           $9, $10,
           $11, $12, $13::date,
           $14, $15, $14, $15,
           now(), now()
         )
         ON CONFLICT (quote_id) DO UPDATE SET
           has_producer = EXCLUDED.has_producer,
           producer_name = EXCLUDED.producer_name,
           producer_phone = EXCLUDED.producer_phone,
           commission_mode = EXCLUDED.commission_mode,
           agreed_supplier_net = EXCLUDED.agreed_supplier_net,
           commission_value = EXCLUDED.commission_value,
           computed_commission_net = EXCLUDED.computed_commission_net,
           agreement_terms = EXCLUDED.agreement_terms,
           internal_notes = EXCLUDED.internal_notes,
           payment_status = EXCLUDED.payment_status,
           producer_invoice_number = EXCLUDED.producer_invoice_number,
           paid_at = EXCLUDED.paid_at,
           updated_by = EXCLUDED.updated_by,
           updated_by_name = EXCLUDED.updated_by_name,
           updated_at = now()
         RETURNING *`,
        [
          quoteId,
          hasProducer,
          producerName,
          producerPhone,
          commissionMode,
          agreedSupplierNet,
          commissionValue,
          computedCommissionNet,
          agreementTerms,
          internalNotes,
          paymentStatus,
          producerInvoiceNumber,
          paidAt,
          caller.userId,
          caller.fullName,
        ],
      );
      savedConfRow = upsertedRows[0] || null;
    }

    if (summary) {
      await db.query(
        `INSERT INTO public.quote_confidential_audit (
           id, quote_id, actor_id, actor_name, actor_role, action_summary, snapshot
         ) VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7::jsonb)`,
        [
          crypto.randomUUID(),
          quoteId,
          caller.userId,
          caller.fullName,
          caller.roleLabel,
          summary,
          JSON.stringify(nextCandidate),
        ],
      );
    }

    const auditRows = await db.query(
      `SELECT id, quote_id, actor_id, actor_name, actor_role, action_summary, created_at
       FROM public.quote_confidential_audit
       WHERE quote_id = $1::uuid
       ORDER BY created_at DESC LIMIT 30`,
      [quoteId],
    );

    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        ok: true,
        record: normalizeDbRecord(savedConfRow, { ...quoteRow, total_before_vat: liveQuoteNet }),
        subcontractors: updatedSubRows,
        audit: auditRows,
        permissions: {
          canEditAgreement: caller.canEditAgreement,
          canEditPayment: caller.canEditPayment,
        },
      },
    };
  }

  return { status: 405, body: { ok: false, message: "Method not allowed" } };
}
// END OF FILE - server/quote-confidential.mjs
