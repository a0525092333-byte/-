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
    return rows[0]?.uid ? String(rows[0]?.uid) : null;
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
  // חסימה קשיחה לצוות שטח ומחסן — מידע מסווג וקבלני משנה מיועדים אך ורק למשרד, הנה״ח ומנהל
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
      contact_name text,
      phone text,
      email text,
      tax_id text,
      specialty text,
      payment_terms text,
      notes text,
      is_active boolean NOT NULL DEFAULT true,
      created_by text,
      created_by_name text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_subcontractors_name
      ON public.subcontractors (name);
    ALTER TABLE public.subcontractors ENABLE ROW LEVEL SECURITY;

    CREATE TABLE IF NOT EXISTS public.quote_subcontractors (
      id uuid PRIMARY KEY,
      quote_id uuid NOT NULL REFERENCES public.quotes(id) ON DELETE CASCADE,
      event_id uuid REFERENCES public.events(id) ON DELETE SET NULL,
      subcontractor_id uuid NOT NULL REFERENCES public.subcontractors(id) ON DELETE RESTRICT,
      service_description text,
      amount_input numeric(12, 2) NOT NULL DEFAULT 0,
      vat_mode text NOT NULL DEFAULT 'plus_vat'
        CHECK (vat_mode IN ('plus_vat', 'included', 'exempt')),
      amount_net numeric(12, 2) NOT NULL DEFAULT 0,
      amount_gross numeric(12, 2) NOT NULL DEFAULT 0,
      payment_status text NOT NULL DEFAULT 'pending'
        CHECK (payment_status IN ('pending', 'approved_to_pay', 'paid')),
      subcontractor_invoice_number text,
      paid_at date,
      finance_entry_id uuid,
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
    CREATE INDEX IF NOT EXISTS idx_quote_subcontractors_sub
      ON public.quote_subcontractors (subcontractor_id);
    CREATE INDEX IF NOT EXISTS idx_quote_subcontractors_event
      ON public.quote_subcontractors (event_id);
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

function computeSubcontractorAmounts(amountInput, vatMode, vatRate = 18) {
  const raw = Math.max(0, Number(amountInput) || 0);
  const rate = Math.max(0, Number(vatRate) || 18);
  const mode = ["plus_vat", "included", "exempt"].includes(vatMode) ? vatMode : "plus_vat";
  if (mode === "included") {
    const gross = Math.round(raw * 100) / 100;
    const net = Math.round((gross / (1 + rate / 100)) * 100) / 100;
    return { vatMode: mode, amountInput: gross, amountNet: net, amountGross: gross };
  }
  if (mode === "exempt") {
    const clean = Math.round(raw * 100) / 100;
    return { vatMode: mode, amountInput: clean, amountNet: clean, amountGross: clean };
  }
  const net = Math.round(raw * 100) / 100;
  const gross = Math.round(net * (1 + rate / 100) * 100) / 100;
  return { vatMode: "plus_vat", amountInput: net, amountNet: net, amountGross: gross };
}

function vatModeLabelHe(mode) {
  if (mode === "included") return "כולל מע״מ";
  if (mode === "exempt") return "ללא מע״מ / פטור";
  return "+ מע״מ";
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

function buildAuditSummary(prev, next) {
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
    return parts.join(" · ");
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

function normalizeAssignmentRow(r) {
  const eventStatus = r.event_status ? String(r.event_status) : null;
  const clientPaid = eventStatus === "שולם";
  return {
    id: String(r.id),
    quote_id: String(r.quote_id),
    quote_number: r.quote_number ?? null,
    quote_status: r.quote_status ?? null,
    quote_grand_total: Number(r.quote_grand_total ?? 0) || 0,
    quote_vat_rate: Number(r.quote_vat_rate ?? 18) || 18,
    event_id: r.resolved_event_id ? String(r.resolved_event_id) : r.event_id ? String(r.event_id) : null,
    event_title: r.event_title ?? null,
    event_date: r.resolved_event_date ? String(r.resolved_event_date).slice(0, 10) : null,
    event_venue: r.resolved_venue ?? null,
    event_status: eventStatus,
    client_id: r.resolved_client_id ? String(r.resolved_client_id) : null,
    client_name: r.resolved_client_name || "—",
    client_paid: clientPaid,
    can_pay_subcontractor: clientPaid,
    subcontractor_id: String(r.subcontractor_id),
    subcontractor_name: r.subcontractor_name ?? "קבלן משנה",
    subcontractor_contact_name: r.subcontractor_contact_name ?? "",
    subcontractor_phone: r.subcontractor_phone ?? "",
    subcontractor_tax_id: r.subcontractor_tax_id ?? "",
    subcontractor_specialty: r.subcontractor_specialty ?? "",
    service_description: r.service_description ?? "",
    amount_input: Number(r.amount_input ?? 0) || 0,
    vat_mode: ["plus_vat", "included", "exempt"].includes(r.vat_mode) ? r.vat_mode : "plus_vat",
    amount_net: Number(r.amount_net ?? 0) || 0,
    amount_gross: Number(r.amount_gross ?? 0) || 0,
    payment_status: ["pending", "approved_to_pay", "paid"].includes(r.payment_status) ? r.payment_status : "pending",
    subcontractor_invoice_number: r.subcontractor_invoice_number ?? "",
    paid_at: r.paid_at ? String(r.paid_at).slice(0, 10) : "",
    finance_entry_id: r.finance_entry_id ? String(r.finance_entry_id) : null,
    notes: r.notes ?? "",
    created_by: r.created_by ?? null,
    created_by_name: r.created_by_name ?? null,
    updated_by: r.updated_by ?? null,
    updated_by_name: r.updated_by_name ?? null,
    created_at: r.created_at ?? null,
    updated_at: r.updated_at ?? null,
  };
}

async function fetchAssignmentsQuery(db, whereSql = "", params = []) {
  const rows = await db.query(
    `SELECT qs.*,
            s.name AS subcontractor_name,
            s.contact_name AS subcontractor_contact_name,
            s.phone AS subcontractor_phone,
            s.tax_id AS subcontractor_tax_id,
            s.specialty AS subcontractor_specialty,
            q.quote_number,
            q.status AS quote_status,
            q.grand_total AS quote_grand_total,
            q.vat_rate AS quote_vat_rate,
            COALESCE(q.event_id, qs.event_id) AS resolved_event_id,
            e.title AS event_title,
            COALESCE(e.event_date, q.event_date) AS resolved_event_date,
            COALESCE(e.venue, q.venue) AS resolved_venue,
            e.status AS event_status,
            COALESCE(e.client_id, q.client_id) AS resolved_client_id,
            COALESCE(NULLIF(btrim(c.name), ''), NULLIF(btrim(q.client_name), ''), e.title, '—') AS resolved_client_name
     FROM public.quote_subcontractors qs
     JOIN public.subcontractors s ON s.id = qs.subcontractor_id
     JOIN public.quotes q ON q.id = qs.quote_id
     LEFT JOIN public.events e ON e.id = COALESCE(q.event_id, qs.event_id)
     LEFT JOIN public.clients c ON c.id = COALESCE(e.client_id, q.client_id)
     ${whereSql}
     ORDER BY COALESCE(e.event_date, q.event_date, qs.created_at::date) DESC, qs.created_at ASC`,
    params,
  );
  return rows.map(normalizeAssignmentRow);
}

async function syncQuoteSubcontractorsForQuote({ db, quoteRow, incomingList, caller }) {
  const quoteId = String(quoteRow.id);
  const vatRate = Number(quoteRow.vat_rate ?? 18) || 18;
  const existingRows = await db.query(
    `SELECT qs.*, s.name AS subcontractor_name
     FROM public.quote_subcontractors qs
     LEFT JOIN public.subcontractors s ON s.id = qs.subcontractor_id
     WHERE qs.quote_id = $1::uuid
     ORDER BY qs.created_at ASC`,
    [quoteId],
  );
  const existingById = new Map(existingRows.map((r) => [String(r.id), r]));

  const cleanIncoming = [];
  for (const item of incomingList) {
    if (!item || typeof item !== "object") continue;
    const subId = String(item.subcontractor_id || "").trim();
    if (!UUID_RE.test(subId)) continue;
    const amt = toCleanNum(item.amount_input ?? item.amount_net ?? item.amount);
    if (amt === null) continue;
    const calc = computeSubcontractorAmounts(amt, item.vat_mode, vatRate);
    cleanIncoming.push({
      id: item.id && UUID_RE.test(String(item.id)) ? String(item.id) : null,
      subcontractor_id: subId,
      service_description: String(item.service_description ?? "").trim().slice(0, 500) || null,
      amount_input: calc.amountInput,
      vat_mode: calc.vatMode,
      amount_net: calc.amountNet,
      amount_gross: calc.amountGross,
      notes: String(item.notes ?? "").trim().slice(0, 1000) || null,
    });
  }

  const keptIds = new Set();
  let changed = false;

  // בדיקה שלא מוחקים שורה שכבר שולמה לקבלן בלי לבטל קודם את התשלום בהנה״ח
  for (const prev of existingRows) {
    const prevId = String(prev.id);
    const matchInIncoming = cleanIncoming.find((inc) => inc.id === prevId);
    if (!matchInIncoming) {
      if (prev.payment_status === "paid") {
        keptIds.add(prevId);
        continue;
      }
      await db.query(`DELETE FROM public.quote_subcontractors WHERE id = $1::uuid`, [prevId]);
      changed = true;
    }
  }

  for (const inc of cleanIncoming) {
    const prev = inc.id ? existingById.get(inc.id) : null;
    if (prev) {
      keptIds.add(String(prev.id));
      // אם כבר שולם לקבלן, נועלים שינוי סכום/קבלן למי שאינו הנה״ח, ואם הנה״ח שינתה סכום מעדכנים גם את ההוצאה
      if (prev.payment_status === "paid" && !caller.canEditPayment) {
        continue;
      }
      const differed =
        String(prev.subcontractor_id) !== inc.subcontractor_id ||
        (prev.service_description || "") !== (inc.service_description || "") ||
        Number(prev.amount_input) !== inc.amount_input ||
        prev.vat_mode !== inc.vat_mode ||
        (prev.notes || "") !== (inc.notes || "");

      if (differed) {
        await db.query(
          `UPDATE public.quote_subcontractors
           SET event_id = $1::uuid,
               subcontractor_id = $2::uuid,
               service_description = $3,
               amount_input = $4,
               vat_mode = $5,
               amount_net = $6,
               amount_gross = $7,
               notes = $8,
               updated_by = $9,
               updated_by_name = $10,
               updated_at = now()
           WHERE id = $11::uuid`,
          [
            quoteRow.event_id || null,
            inc.subcontractor_id,
            inc.service_description,
            inc.amount_input,
            inc.vat_mode,
            inc.amount_net,
            inc.amount_gross,
            inc.notes,
            caller.userId,
            caller.fullName,
            prev.id,
          ],
        );
        if (prev.payment_status === "paid" && prev.finance_entry_id) {
          await db.query(
            `UPDATE public.finance_entries
             SET amount = $1, event_id = COALESCE($2::uuid, event_id)
             WHERE id = $3::uuid`,
            [inc.amount_gross, quoteRow.event_id || null, prev.finance_entry_id],
          );
        }
        changed = true;
      }
    } else {
      const newId = crypto.randomUUID();
      await db.query(
        `INSERT INTO public.quote_subcontractors (
           id, quote_id, event_id, subcontractor_id,
           service_description, amount_input, vat_mode, amount_net, amount_gross,
           payment_status, notes,
           created_by, created_by_name, updated_by, updated_by_name,
           created_at, updated_at
         ) VALUES (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid,
           $5, $6, $7, $8, $9,
           'pending', $10,
           $11, $12, $11, $12,
           now(), now()
         )`,
        [
          newId,
          quoteId,
          quoteRow.event_id || null,
          inc.subcontractor_id,
          inc.service_description,
          inc.amount_input,
          inc.vat_mode,
          inc.amount_net,
          inc.amount_gross,
          inc.notes,
          caller.userId,
          caller.fullName,
        ],
      );
      keptIds.add(newId);
      changed = true;
    }
  }

  const updatedAssignments = await fetchAssignmentsQuery(db, `WHERE qs.quote_id = $1::uuid`, [quoteId]);
  let auditNote = "";
  if (changed) {
    if (!updatedAssignments.length) {
      auditNote = "הוסרו קבלני המשנה מההצעה";
    } else {
      const totalNet = updatedAssignments.reduce((sum, a) => sum + a.amount_net, 0);
      const names = updatedAssignments.map((a) => `${a.subcontractor_name} (${formatMoneyIl(a.amount_input)} ${vatModeLabelHe(a.vat_mode)})`).join(", ");
      auditNote = `עודכנו קבלני משנה (${updatedAssignments.length}): ${names} · סה״כ ${formatMoneyIl(totalNet)} לפני מע״מ`;
    }
  }
  return { assignments: updatedAssignments, changed, auditNote };
}

export async function handleQuoteConfidentialApi({ method, path, headers, json, db }) {
  const quoteMatch = path.match(/^\/api\/quotes\/([^/]+)\/confidential$/);
  const eventMatch = method === "GET" ? path.match(/^\/api\/events\/([^/]+)\/confidential$/) : null;
  const isSubcontractorsRoot = path === "/api/subcontractors";
  const subcontractorIdMatch = path.match(/^\/api\/subcontractors\/([0-9a-fA-F-]{36})$/);
  const isAssignmentsRoot = path === "/api/subcontractors/assignments";
  const assignmentIdMatch = path.match(/^\/api\/subcontractors\/assignments\/([0-9a-fA-F-]{36})$/);
  const assignmentPayMatch = path.match(/^\/api\/subcontractors\/assignments\/([0-9a-fA-F-]{36})\/pay$/);

  if (
    !quoteMatch &&
    !eventMatch &&
    !isSubcontractorsRoot &&
    !subcontractorIdMatch &&
    !isAssignmentsRoot &&
    !assignmentIdMatch &&
    !assignmentPayMatch
  ) {
    return null;
  }

  const caller = await resolveConfidentialCaller(headers, db);
  if (!caller) {
    return { status: 401, body: { ok: false, message: "פג תוקף החיבור — התחבר מחדש" } };
  }
  if (caller.denied) {
    return { status: caller.status || 403, body: { ok: false, message: caller.message } };
  }

  await ensureQuoteConfidentialTables(db);

  // =========================================================================
  // א. ניהול מאגר קבלני משנה (/api/subcontractors)
  // =========================================================================
  if (isSubcontractorsRoot && method === "GET") {
    const rows = await db.query(
      `SELECT s.*,
              COUNT(qs.id)::int AS assignments_count,
              COALESCE(SUM(CASE WHEN qs.payment_status <> 'paid' THEN qs.amount_gross ELSE 0 END), 0)::numeric AS unpaid_gross,
              COALESCE(SUM(CASE WHEN qs.payment_status = 'paid' THEN qs.amount_gross ELSE 0 END), 0)::numeric AS paid_gross,
              COALESCE(SUM(CASE WHEN qs.payment_status <> 'paid' AND e.status = 'שולם' THEN qs.amount_gross ELSE 0 END), 0)::numeric AS ready_to_pay_gross
       FROM public.subcontractors s
       LEFT JOIN public.quote_subcontractors qs ON qs.subcontractor_id = s.id
       LEFT JOIN public.quotes q ON q.id = qs.quote_id
       LEFT JOIN public.events e ON e.id = COALESCE(q.event_id, qs.event_id)
       GROUP BY s.id
       ORDER BY s.is_active DESC, s.name ASC`,
    );
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        ok: true,
        subcontractors: rows.map((r) => ({
          id: String(r.id),
          name: r.name ?? "",
          contact_name: r.contact_name ?? "",
          phone: r.phone ?? "",
          email: r.email ?? "",
          tax_id: r.tax_id ?? "",
          specialty: r.specialty ?? "",
          payment_terms: r.payment_terms ?? "",
          notes: r.notes ?? "",
          is_active: r.is_active !== false,
          assignments_count: Number(r.assignments_count ?? 0) || 0,
          unpaid_gross: Number(r.unpaid_gross ?? 0) || 0,
          paid_gross: Number(r.paid_gross ?? 0) || 0,
          ready_to_pay_gross: Number(r.ready_to_pay_gross ?? 0) || 0,
          created_at: r.created_at ?? null,
          updated_at: r.updated_at ?? null,
        })),
        permissions: {
          canEditAgreement: caller.canEditAgreement,
          canEditPayment: caller.canEditPayment,
        },
      },
    };
  }

  if ((isSubcontractorsRoot && method === "POST") || (subcontractorIdMatch && (method === "PATCH" || method === "POST"))) {
    if (!caller.canEditAgreement) {
      return { status: 403, body: { ok: false, message: "אין הרשאה לעריכת מאגר קבלני המשנה" } };
    }
    let body = {};
    try { body = json() || {}; } catch { body = {}; }

    const targetId = subcontractorIdMatch ? subcontractorIdMatch[1] : (UUID_RE.test(String(body.id || "")) ? String(body.id) : null);
    const name = String(body.name ?? "").trim().slice(0, 160);
    if (!name) {
      return { status: 400, body: { ok: false, message: "נא להזין את שם קבלן המשנה" } };
    }

    const contactName = String(body.contact_name ?? "").trim().slice(0, 140) || null;
    const phone = String(body.phone ?? "").trim().slice(0, 40) || null;
    const email = String(body.email ?? "").trim().slice(0, 160) || null;
    const taxId = String(body.tax_id ?? "").trim().slice(0, 40) || null;
    const specialty = String(body.specialty ?? "").trim().slice(0, 140) || null;
    const paymentTerms = String(body.payment_terms ?? "").trim().slice(0, 300) || null;
    const notes = String(body.notes ?? "").trim().slice(0, 2000) || null;
    const isActive = body.is_active === undefined ? true : Boolean(body.is_active);

    if (targetId) {
      const updated = await db.query(
        `UPDATE public.subcontractors
         SET name = $1,
             contact_name = $2,
             phone = $3,
             email = $4,
             tax_id = $5,
             specialty = $6,
             payment_terms = $7,
             notes = $8,
             is_active = $9,
             updated_at = now()
         WHERE id = $10::uuid
         RETURNING *`,
        [name, contactName, phone, email, taxId, specialty, paymentTerms, notes, isActive, targetId],
      );
      if (!updated[0]) {
        return { status: 404, body: { ok: false, message: "כרטיס קבלן המשנה לא נמצא" } };
      }
      return { status: 200, body: { ok: true, subcontractor: updated[0] } };
    }

    const newId = crypto.randomUUID();
    const inserted = await db.query(
      `INSERT INTO public.subcontractors (
         id, name, contact_name, phone, email, tax_id, specialty, payment_terms, notes, is_active,
         created_by, created_by_name, created_at, updated_at
       ) VALUES (
         $1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10,
         $11, $12, now(), now()
       )
       RETURNING *`,
      [newId, name, contactName, phone, email, taxId, specialty, paymentTerms, notes, isActive, caller.userId, caller.fullName],
    );
    return { status: 200, body: { ok: true, subcontractor: inserted[0] } };
  }

  if (subcontractorIdMatch && method === "DELETE") {
    if (!caller.canEditAgreement) {
      return { status: 403, body: { ok: false, message: "אין הרשאה למחיקת קבלן משנה" } };
    }
    const subId = subcontractorIdMatch[1];
    const linked = await db.query(
      `SELECT count(*)::int AS cnt FROM public.quote_subcontractors WHERE subcontractor_id = $1::uuid`,
      [subId],
    );
    if (Number(linked[0]?.cnt || 0) > 0) {
      return {
        status: 409,
        body: {
          ok: false,
          message: "לקבלן משנה זה קיימים אירועים והצעות משויכים — לא ניתן למחוק אותו, אך ניתן לסמן אותו כלא פעיל בעריכת הכרטיס",
        },
      };
    }
    await db.query(`DELETE FROM public.subcontractors WHERE id = $1::uuid`, [subId]);
    return { status: 200, body: { ok: true } };
  }

  // =========================================================================
  // ב. שיוכי קבלני משנה, מעקב גבייה מלקוח ותשלום שיוצר הוצאה
  // =========================================================================
  if (isAssignmentsRoot && method === "GET") {
    const assignments = await fetchAssignmentsQuery(db);
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        ok: true,
        assignments,
        permissions: {
          canEditAgreement: caller.canEditAgreement,
          canEditPayment: caller.canEditPayment,
        },
      },
    };
  }

  if (isAssignmentsRoot && method === "POST") {
    if (!caller.canEditAgreement) {
      return { status: 403, body: { ok: false, message: "אין הרשאה לשיוך קבלן משנה" } };
    }
    let body = {};
    try { body = json() || {}; } catch { body = {}; }

    const quoteId = String(body.quote_id || "").trim();
    const subId = String(body.subcontractor_id || "").trim();
    const amt = toCleanNum(body.amount_input ?? body.amount);
    if (!UUID_RE.test(quoteId) || !UUID_RE.test(subId)) {
      return { status: 400, body: { ok: false, message: "נא לבחור הצעת מחיר וקבלן משנה תקינים" } };
    }
    if (amt === null || amt <= 0) {
      return { status: 400, body: { ok: false, message: "נא להזין סכום לתשלום הגדול מאפס" } };
    }

    const qRows = await db.query(
      `SELECT id, quote_number, vat_rate, event_id FROM public.quotes WHERE id = $1::uuid LIMIT 1`,
      [quoteId],
    );
    const q = qRows[0];
    if (!q) {
      return { status: 404, body: { ok: false, message: "הצעת המחיר לא נמצאה" } };
    }

    const calc = computeSubcontractorAmounts(amt, body.vat_mode, Number(q.vat_rate ?? 18) || 18);
    const desc = String(body.service_description ?? "").trim().slice(0, 500) || null;
    const notes = String(body.notes ?? "").trim().slice(0, 1000) || null;
    const editId = body.id && UUID_RE.test(String(body.id)) ? String(body.id) : null;

    let savedId = editId;
    if (editId) {
      const prevRows = await db.query(`SELECT * FROM public.quote_subcontractors WHERE id = $1::uuid LIMIT 1`, [editId]);
      const prev = prevRows[0];
      if (!prev) {
        return { status: 404, body: { ok: false, message: "רשומת השיוך לא נמצאה" } };
      }
      if (prev.payment_status === "paid" && !caller.canEditPayment) {
        return { status: 403, body: { ok: false, message: "תשלום שכבר סומן כ״שולם״ ניתן לעריכה על ידי הנהלת חשבונות בלבד" } };
      }
      await db.query(
        `UPDATE public.quote_subcontractors
         SET event_id = $1::uuid,
             subcontractor_id = $2::uuid,
             service_description = $3,
             amount_input = $4,
             vat_mode = $5,
             amount_net = $6,
             amount_gross = $7,
             notes = $8,
             updated_by = $9,
             updated_by_name = $10,
             updated_at = now()
         WHERE id = $11::uuid`,
        [
          q.event_id || null,
          subId,
          desc,
          calc.amountInput,
          calc.vatMode,
          calc.amountNet,
          calc.amountGross,
          notes,
          caller.userId,
          caller.fullName,
          editId,
        ],
      );
      if (prev.payment_status === "paid" && prev.finance_entry_id) {
        await db.query(
          `UPDATE public.finance_entries SET amount = $1 WHERE id = $2::uuid`,
          [calc.amountGross, prev.finance_entry_id],
        );
      }
    } else {
      savedId = crypto.randomUUID();
      await db.query(
        `INSERT INTO public.quote_subcontractors (
           id, quote_id, event_id, subcontractor_id,
           service_description, amount_input, vat_mode, amount_net, amount_gross,
           payment_status, notes,
           created_by, created_by_name, updated_by, updated_by_name,
           created_at, updated_at
         ) VALUES (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid,
           $5, $6, $7, $8, $9,
           'pending', $10,
           $11, $12, $11, $12,
           now(), now()
         )`,
        [
          savedId,
          quoteId,
          q.event_id || null,
          subId,
          desc,
          calc.amountInput,
          calc.vatMode,
          calc.amountNet,
          calc.amountGross,
          notes,
          caller.userId,
          caller.fullName,
        ],
      );
    }

    const updated = await fetchAssignmentsQuery(db, `WHERE qs.id = $1::uuid`, [savedId]);
    return { status: 200, body: { ok: true, assignment: updated[0] || null } };
  }

  if (assignmentIdMatch && method === "DELETE") {
    if (!caller.canEditAgreement) {
      return { status: 403, body: { ok: false, message: "אין הרשאה להסרת שיוך קבלן משנה" } };
    }
    const assignId = assignmentIdMatch[1];
    const rows = await db.query(`SELECT * FROM public.quote_subcontractors WHERE id = $1::uuid LIMIT 1`, [assignId]);
    const row = rows[0];
    if (!row) {
      return { status: 404, body: { ok: false, message: "השיוך לא נמצא" } };
    }
    if (row.payment_status === "paid") {
      return {
        status: 409,
        body: { ok: false, message: "שיוך זה כבר סומן כ״שולם״ ונרשמה בגינו הוצאה — יש לבטל קודם את סימון התשלום" },
      };
    }
    await db.query(`DELETE FROM public.quote_subcontractors WHERE id = $1::uuid`, [assignId]);
    return { status: 200, body: { ok: true } };
  }

  if (assignmentPayMatch && method === "POST") {
    if (!caller.canEditPayment) {
      return { status: 403, body: { ok: false, message: "רק מנהל או הנהלת חשבונות רשאים לאשר ולסמן תשלום לקבלן משנה" } };
    }
    const assignId = assignmentPayMatch[1];
    let body = {};
    try { body = json() || {}; } catch { body = {}; }

    const currentList = await fetchAssignmentsQuery(db, `WHERE qs.id = $1::uuid`, [assignId]);
    const current = currentList[0];
    if (!current) {
      return { status: 404, body: { ok: false, message: "רשומת התשלום לקבלן לא נמצאה" } };
    }

    const nextStatus = ["pending", "approved_to_pay", "paid"].includes(body.payment_status)
      ? body.payment_status
      : "paid";
    const invoiceNum =
      body.subcontractor_invoice_number !== undefined
        ? String(body.subcontractor_invoice_number ?? "").trim().slice(0, 80) || null
        : current.subcontractor_invoice_number || null;

    // חוק ברזל: הקבלן לא מקבל כסף עד שהלקוח שילם על האירוע (סטטוס אירוע = "שולם")
    if (nextStatus === "paid" && !current.client_paid) {
      return {
        status: 409,
        body: {
          ok: false,
          error: "client_not_paid",
          message: current.event_id
            ? `חסימת תשלום: האירוע של "${current.client_name}" נמצא בסטטוס "${current.event_status || "ממתין"}" — לא ניתן לשלם לקבלן המשנה לפני שהאירוע סומן כ״שולם״ בלשונית ההכנסות.`
            : "חסימת תשלום: להצעת מחיר זו אין אירוע המסומן כ״שולם״ בלשונית ההכנסות.",
        },
      };
    }

    let paidAt = current.paid_at || null;
    let financeEntryId = current.finance_entry_id || null;
    const safeActorUuid = UUID_RE.test(String(caller.userId || "")) ? String(caller.userId) : null;

    if (nextStatus === "paid") {
      const rawDate = String(body.paid_at ?? "").trim().slice(0, 10);
      paidAt = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : paidAt || new Date().toISOString().slice(0, 10);

      const expenseAmount = current.amount_gross > 0 ? current.amount_gross : current.amount_net;
      const expenseNotes = [
        `קבלן משנה: ${current.subcontractor_name}`,
        current.service_description ? current.service_description : null,
        current.quote_number ? `הצעה #${current.quote_number}` : null,
        `${formatMoneyIl(current.amount_input)} (${vatModeLabelHe(current.vat_mode)})`,
      ]
        .filter(Boolean)
        .join(" · ");

      let updatedExistingExpense = false;
      if (financeEntryId && UUID_RE.test(financeEntryId)) {
        const upd = await db.query(
          `UPDATE public.finance_entries
           SET event_id = $1::uuid,
               kind = 'הוצאה',
               amount = $2,
               status = 'שולם',
               doc_number = $3,
               issued_at = $4::date,
               paid_at = $4::date,
               notes = $5
           WHERE id = $6::uuid
           RETURNING id`,
          [current.event_id, expenseAmount, invoiceNum, paidAt, expenseNotes, financeEntryId],
        );
        updatedExistingExpense = Boolean(upd[0]);
      }

      if (!updatedExistingExpense) {
        financeEntryId = crypto.randomUUID();
        await db.query(
          `INSERT INTO public.finance_entries (
             id, event_id, kind, amount, status, doc_number, issued_at, paid_at, notes, created_by, created_at
           ) VALUES (
             $1::uuid, $2::uuid, 'הוצאה', $3, 'שולם', $4, $5::date, $5::date, $6, $7::uuid, now()
           )`,
          [financeEntryId, current.event_id, expenseAmount, invoiceNum, paidAt, expenseNotes, safeActorUuid],
        );
      }
    } else {
      paidAt = null;
      if (financeEntryId && UUID_RE.test(financeEntryId)) {
        await db.query(`DELETE FROM public.finance_entries WHERE id = $1::uuid`, [financeEntryId]);
      }
      financeEntryId = null;
    }

    await db.query(
      `UPDATE public.quote_subcontractors
       SET payment_status = $1,
           subcontractor_invoice_number = $2,
           paid_at = $3::date,
           finance_entry_id = $4::uuid,
           updated_by = $5,
           updated_by_name = $6,
           updated_at = now()
       WHERE id = $7::uuid`,
      [nextStatus, invoiceNum, paidAt, financeEntryId, caller.userId, caller.fullName, assignId],
    );

    const auditSummary =
      nextStatus === "paid"
        ? `שולם לקבלן משנה "${current.subcontractor_name}" סך ${formatMoneyIl(current.amount_gross)}${invoiceNum ? ` (אסמכתא: ${invoiceNum})` : ""} ונרשמה הוצאה אוטומטית`
        : `סטטוס תשלום לקבלן משנה "${current.subcontractor_name}" עודכן ל-${nextStatus === "approved_to_pay" ? "מאושר לתשלום" : "ממתין לתשלום"}`;

    await db.query(
      `INSERT INTO public.quote_confidential_audit (
         id, quote_id, actor_id, actor_name, actor_role, action_summary, snapshot
       ) VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7::jsonb)`,
      [
        crypto.randomUUID(),
        current.quote_id,
        caller.userId,
        caller.fullName,
        caller.roleLabel,
        auditSummary,
        JSON.stringify({ assignment_id: assignId, nextStatus, invoiceNum, paidAt, financeEntryId }),
      ],
    );

    const refreshed = await fetchAssignmentsQuery(db, `WHERE qs.id = $1::uuid`, [assignId]);
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        ok: true,
        assignment: refreshed[0] || null,
        expenseRecorded: nextStatus === "paid",
      },
    };
  }

  // =========================================================================
  // ג. שליפת מידע מסווג לפי אירוע (/api/events/:id/confidential)
  // =========================================================================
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
          permissions: { canEditAgreement: caller.canEditAgreement, canEditPayment: caller.canEditPayment },
        },
      };
    }

    const qIds = quotes.map((q) => q.id);
    const [confRows, auditRows, subAssignments] = await Promise.all([
      db.query(`SELECT * FROM public.quote_confidential WHERE quote_id = ANY($1::uuid[])`, [qIds]),
      db.query(
        `SELECT * FROM public.quote_confidential_audit
         WHERE quote_id = ANY($1::uuid[])
         ORDER BY created_at DESC LIMIT 40`,
        [qIds],
      ),
      fetchAssignmentsQuery(db, `WHERE qs.quote_id = ANY($1::uuid[])`, [qIds]),
    ]);

    const confByQuote = new Map(confRows.map((r) => [String(r.quote_id), r]));
    const items = quotes
      .map((q) => {
        const qIdStr = String(q.id);
        const rec = normalizeDbRecord(confByQuote.get(qIdStr), q);
        const qSubs = subAssignments.filter((a) => a.quote_id === qIdStr);
        if ((!rec || (!rec.has_producer && !rec.internal_notes.trim())) && !qSubs.length) return null;
        return {
          ...(rec || {
            quote_id: qIdStr,
            quote_number: q.quote_number ?? null,
            quote_total_before_vat: Number(q.total_before_vat ?? 0) || 0,
            quote_vat_rate: Number(q.vat_rate ?? 18) || 18,
            has_producer: false,
            internal_notes: "",
          }),
          subcontractors: qSubs,
          audit: auditRows.filter((a) => String(a.quote_id) === qIdStr).slice(0, 15),
        };
      })
      .filter(Boolean);

    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        ok: true,
        items,
        permissions: { canEditAgreement: caller.canEditAgreement, canEditPayment: caller.canEditPayment },
      },
    };
  }

  // =========================================================================
  // ד. שליפה ושמירה של מידע מסווג + קבלני משנה לפי הצעת מחיר
  // =========================================================================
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
    const [confRows, auditRows, quoteSubcontractors, directoryRows] = await Promise.all([
      db.query(`SELECT * FROM public.quote_confidential WHERE quote_id = $1::uuid LIMIT 1`, [quoteId]),
      db.query(
        `SELECT id, quote_id, actor_id, actor_name, actor_role, action_summary, created_at
         FROM public.quote_confidential_audit
         WHERE quote_id = $1::uuid
         ORDER BY created_at DESC LIMIT 30`,
        [quoteId],
      ),
      fetchAssignmentsQuery(db, `WHERE qs.quote_id = $1::uuid`, [quoteId]),
      db.query(
        `SELECT id, name, contact_name, phone, tax_id, specialty, is_active
         FROM public.subcontractors
         ORDER BY is_active DESC, name ASC`,
      ),
    ]);

    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        ok: true,
        record: normalizeDbRecord(confRows[0] || null, quoteRow),
        quoteSubcontractors,
        subcontractorsDirectory: directoryRows.map((s) => ({
          id: String(s.id),
          name: s.name ?? "",
          contact_name: s.contact_name ?? "",
          phone: s.phone ?? "",
          tax_id: s.tax_id ?? "",
          specialty: s.specialty ?? "",
          is_active: s.is_active !== false,
        })),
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

    let hasProducer;
    let producerName;
    let producerPhone;
    let commissionMode;
    let agreedSupplierNet;
    let commissionValue;
    let agreementTerms;
    let internalNotes;

    if (paymentOnly || lockedPaidTerms) {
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

    // סנכרון קבלני משנה אם נשלח מערך subcontractors מהחלונית
    let subSyncResult = { assignments: null, changed: false, auditNote: "" };
    if (!paymentOnly && Array.isArray(body.subcontractors) && caller.canEditAgreement) {
      subSyncResult = await syncQuoteSubcontractorsForQuote({
        db,
        quoteRow,
        incomingList: body.subcontractors,
        caller,
      });
    } else {
      subSyncResult.assignments = await fetchAssignmentsQuery(db, `WHERE qs.quote_id = $1::uuid`, [quoteId]);
    }

    if (!prevRow && !hasProducer && !internalNotes && !subSyncResult.changed) {
      return {
        status: 200,
        body: {
          ok: true,
          record: null,
          quoteSubcontractors: subSyncResult.assignments,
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
    };

    let upsertedRow = prevRow;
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
      upsertedRow = upsertedRows[0];
    }

    const baseSummary = buildAuditSummary(prevNorm, nextCandidate);
    const fullSummary = [baseSummary, subSyncResult.auditNote].filter(Boolean).join(" · ");

    if (fullSummary) {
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
          fullSummary,
          JSON.stringify({
            ...nextCandidate,
            subcontractors_count: subSyncResult.assignments?.length ?? 0,
          }),
        ],
      );
    }

    const [auditRows, directoryRows] = await Promise.all([
      db.query(
        `SELECT id, quote_id, actor_id, actor_name, actor_role, action_summary, created_at
         FROM public.quote_confidential_audit
         WHERE quote_id = $1::uuid
         ORDER BY created_at DESC LIMIT 30`,
        [quoteId],
      ),
      db.query(
        `SELECT id, name, contact_name, phone, tax_id, specialty, is_active
         FROM public.subcontractors
         ORDER BY is_active DESC, name ASC`,
      ),
    ]);

    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        ok: true,
        record: normalizeDbRecord(upsertedRow, { ...quoteRow, total_before_vat: liveQuoteNet }),
        quoteSubcontractors: subSyncResult.assignments,
        subcontractorsDirectory: directoryRows.map((s) => ({
          id: String(s.id),
          name: s.name ?? "",
          contact_name: s.contact_name ?? "",
          phone: s.phone ?? "",
          tax_id: s.tax_id ?? "",
          specialty: s.specialty ?? "",
          is_active: s.is_active !== false,
        })),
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
