import crypto from "node:crypto";
import { ensureExpensesHubTables } from "./expenses-hub.mjs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

let reconciliationTablesReady = false;

const VALID_MANUAL_ENTRY_TYPES = [
  "opening_vendor_credit", // יתרת פתיחה לטובת הספק (אנחנו חייבים לו)
  "opening_our_credit",    // יתרת פתיחה לטובתנו (הוא חייב לנו)
  "equipment_order",       // הזמנת ציוד / שירות ידנית מהספק (לטובת הספק)
  "event_charge",          // ביצוע אירוע / עבודה ידנית עבור הספק (לטובתנו)
  "payment_to_vendor",     // העברה בנקאית / תשלום ששילמנו לספק לסגירת פער (לטובתנו)
  "payment_from_vendor",   // העברה בנקאית / תקבול שקיבלנו מהספק לסגירת פער (לטובת הספק)
];

const PAYMENT_METHOD_HE = {
  credit_card: "כרטיס אשראי",
  bank_transfer: "העברה בנקאית",
  bit_paybox: "ביט / פייבוקס",
  direct_debit: "הוראת קבע",
  check: "צ׳ק",
  cash: "מזומן",
  offset: "קיזוז ספק",
  other: "אחר",
};

function toUuidOrNull(val) {
  const clean = String(val ?? "").trim();
  return UUID_RE.test(clean) ? clean : null;
}

function toDateOrNull(val) {
  if (!val) return null;
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString().slice(0, 10);
  }
  const s = String(val).trim().slice(0, 10);
  return ISO_DATE_RE.test(s) ? s : null;
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function toMoney(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

function normalizeMatchToken(str) {
  return String(str ?? "")
    .trim()
    .toLowerCase()
    .replace(/["'״׳]/g, "")
    .replace(/\s+/g, " ");
}

function computeEntryVat({ amount, inputMode = "net", vatRate = 18 }) {
  const val = Math.max(0, toMoney(amount));
  const rate = Math.max(0, Number(vatRate) || 0);
  if (inputMode === "exempt" || rate === 0) {
    return { vatMode: "exempt", vatRate: 0, amountNet: val, vatAmount: 0, amountGross: val };
  }
  if (inputMode === "gross") {
    const net = toMoney(val / (1 + rate / 100));
    const vat = toMoney(val - net);
    return { vatMode: "standard", vatRate: rate, amountNet: net, vatAmount: vat, amountGross: val };
  }
  const gross = toMoney(val * (1 + rate / 100));
  const vat = toMoney(gross - val);
  return { vatMode: "standard", vatRate: rate, amountNet: val, vatAmount: vat, amountGross: gross };
}

export async function ensureVendorReconciliationTables(db) {
  if (reconciliationTablesReady || !db?.query) return;

  await ensureExpensesHubTables(db);

  await db.query(`
    CREATE TABLE IF NOT EXISTS public.accounting_reconciliation_accounts (
      id uuid PRIMARY KEY,
      display_name text NOT NULL,
      client_id uuid REFERENCES public.clients(id) ON DELETE SET NULL,
      subcontractor_id uuid,
      vendor_aliases text,
      tax_id text,
      contact_name text,
      phone text,
      email text,
      default_vat_rate numeric(5, 2) NOT NULL DEFAULT 18,
      event_amount_includes_vat boolean NOT NULL DEFAULT false,
      notes text,
      is_active boolean NOT NULL DEFAULT true,
      created_by text,
      created_by_name text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.accounting_reconciliation_accounts
      ADD COLUMN IF NOT EXISTS client_id uuid,
      ADD COLUMN IF NOT EXISTS subcontractor_id uuid,
      ADD COLUMN IF NOT EXISTS vendor_aliases text,
      ADD COLUMN IF NOT EXISTS tax_id text,
      ADD COLUMN IF NOT EXISTS contact_name text,
      ADD COLUMN IF NOT EXISTS phone text,
      ADD COLUMN IF NOT EXISTS email text,
      ADD COLUMN IF NOT EXISTS default_vat_rate numeric(5, 2) NOT NULL DEFAULT 18,
      ADD COLUMN IF NOT EXISTS event_amount_includes_vat boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS notes text,
      ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS created_by text,
      ADD COLUMN IF NOT EXISTS created_by_name text,
      ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
    ALTER TABLE public.accounting_reconciliation_accounts ENABLE ROW LEVEL SECURITY;

    ALTER TABLE public.accounting_expenses
      ADD COLUMN IF NOT EXISTS doc_kind text NOT NULL DEFAULT 'tax_invoice',
      ADD COLUMN IF NOT EXISTS reconciliation_account_id uuid;
    CREATE INDEX IF NOT EXISTS idx_acc_expenses_recon_acc
      ON public.accounting_expenses (reconciliation_account_id);

    CREATE TABLE IF NOT EXISTS public.accounting_reconciliation_entries (
      id uuid PRIMARY KEY,
      account_id uuid NOT NULL REFERENCES public.accounting_reconciliation_accounts(id) ON DELETE CASCADE,
      entry_date date NOT NULL,
      entry_type text NOT NULL,
      title text NOT NULL,
      reference_number text,
      vat_mode text NOT NULL DEFAULT 'standard',
      vat_rate numeric(5, 2) NOT NULL DEFAULT 18,
      amount_net numeric(12, 2) NOT NULL DEFAULT 0,
      vat_amount numeric(12, 2) NOT NULL DEFAULT 0,
      amount_gross numeric(12, 2) NOT NULL DEFAULT 0,
      payment_method text,
      linked_expense_id uuid,
      linked_event_id uuid,
      has_file boolean NOT NULL DEFAULT false,
      file_name text,
      file_mime text,
      file_data_url text,
      notes text,
      created_by text,
      created_by_name text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_acc_recon_entries_acc
      ON public.accounting_reconciliation_entries (account_id, entry_date ASC);
    ALTER TABLE public.accounting_reconciliation_entries ENABLE ROW LEVEL SECURITY;

    CREATE TABLE IF NOT EXISTS public.accounting_reconciliation_exclusions (
      account_id uuid NOT NULL REFERENCES public.accounting_reconciliation_accounts(id) ON DELETE CASCADE,
      source_kind text NOT NULL,
      source_id text NOT NULL,
      excluded_by_name text,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (account_id, source_kind, source_id)
    );
    ALTER TABLE public.accounting_reconciliation_exclusions ENABLE ROW LEVEL SECURITY;

    CREATE TABLE IF NOT EXISTS public.accounting_reconciliation_overrides (
      account_id uuid NOT NULL REFERENCES public.accounting_reconciliation_accounts(id) ON DELETE CASCADE,
      source_kind text NOT NULL,
      source_id text NOT NULL,
      amount_net numeric(12, 2) NOT NULL DEFAULT 0,
      amount_gross numeric(12, 2) NOT NULL DEFAULT 0,
      custom_note text,
      updated_by_name text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (account_id, source_kind, source_id)
    );
    ALTER TABLE public.accounting_reconciliation_overrides ENABLE ROW LEVEL SECURITY;
  `);

  reconciliationTablesReady = true;
}

function pickBestQuoteForEvent(quotesList) {
  if (!Array.isArray(quotesList) || quotesList.length === 0) return null;
  const active = quotesList.filter(
    (q) => q.status !== "rejected" && q.status !== "cancelled",
  );
  const pool = active.length > 0 ? active : quotesList;
  const sorted = [...pool].sort((a, b) => {
    const aApp = a.status === "approved" ? 1 : 0;
    const bApp = b.status === "approved" ? 1 : 0;
    if (bApp !== aApp) return bApp - aApp;
    return String(b.updated_at || b.created_at || "").localeCompare(
      String(a.updated_at || a.created_at || ""),
    );
  });
  return sorted[0] || null;
}

function buildAccountMatchTokens(account, clientRow, subRow) {
  const rawList = [
    account.display_name,
    clientRow?.name,
    clientRow?.company,
    subRow?.name,
    ...(String(account.vendor_aliases || "")
      .split(",")
      .map((s) => s.trim())),
  ];
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    const norm = normalizeMatchToken(item);
    if (norm.length >= 3 && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

function cleanTaxDigits(taxId) {
  const d = String(taxId ?? "").replace(/\D/g, "");
  return d.length >= 6 ? d : "";
}

async function loadSharedSourceData(db) {
  const [
    accounts,
    clients,
    subcontractors,
    events,
    quotes,
    paperlessDocs,
    eventDocs,
    eventAccFiles,
    expenses,
    quoteSubs,
    manualEntries,
    exclusions,
    overrides,
  ] = await Promise.all([
    db.query(`
      SELECT id::text AS id, display_name, client_id::text AS client_id,
             subcontractor_id::text AS subcontractor_id, vendor_aliases,
             tax_id, contact_name, phone, email, default_vat_rate,
             event_amount_includes_vat, notes, is_active, created_at
      FROM public.accounting_reconciliation_accounts
      ORDER BY is_active DESC, display_name ASC
    `),
    db.query(`
      SELECT id::text AS id, name, company, contact_name, phone, email, tax_id
      FROM public.clients
    `).catch(() => []),
    db.query(`
      SELECT id::text AS id, name, contact_name, phone, email, tax_id, specialty
      FROM public.subcontractors
    `).catch(() => []),
    db.query(`
      SELECT id::text AS id, title, client_id::text AS client_id, event_date::text AS event_date,
             venue, address, status, total_amount, notes, created_at
      FROM public.events
      WHERE status IS DISTINCT FROM 'בוטל'
    `).catch(() => []),
    db.query(`
      SELECT id::text AS id, quote_number, client_id::text AS client_id, client_name,
             venue, subject, event_id::text AS event_id, event_date::text AS event_date,
             quote_date::text AS quote_date, status, vat_rate,
             total_before_vat, vat_amount, grand_total,
             paperless_document_number, paperless_document_type, paperless_url,
             created_at, updated_at
      FROM public.quotes
    `).catch(() => []),
    db.query(`
      SELECT id::text AS id, quote_id::text AS quote_id, event_id::text AS event_id,
             client_id::text AS client_id, doc_type, doc_number, doc_url, amount, status
      FROM public.paperless_documents
      WHERE status = 'issued'
        AND (doc_number IS NOT NULL OR doc_url IS NOT NULL)
      ORDER BY created_at DESC
    `).catch(() => []),
    db.query(`
      SELECT id::text AS id, event_id::text AS event_id, name, url
      FROM public.documents
      WHERE event_id IS NOT NULL
    `).catch(() => []),
    db.query(`
      SELECT id::text AS id, event_id::text AS event_id, file_name, mime
      FROM public.event_accounting_files
    `).catch(() => []),
    db.query(`
      SELECT ae.id::text AS id,
             ae.expense_date::text AS expense_date,
             COALESCE(ae.charge_date, ae.expense_date)::text AS charge_date,
             ae.vendor_name,
             ae.vendor_tax_id,
             ae.description,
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
             ae.payment_status,
             ae.invoice_number,
             ae.has_invoice_file,
             ae.event_id::text AS event_id,
             ae.subcontractor_assignment_id::text AS subcontractor_assignment_id,
             ae.reconciliation_account_id::text AS reconciliation_account_id,
             ae.source_type,
             ae.notes,
             ae.created_at,
             COALESCE(fc.files_count, 0)::int AS files_count
      FROM public.accounting_expenses ae
      LEFT JOIN (
        SELECT expense_id, count(*)::int AS files_count
        FROM public.accounting_expense_files
        GROUP BY expense_id
      ) fc ON fc.expense_id = ae.id
    `).catch(() => []),
    db.query(`
      SELECT qs.id::text AS id,
             qs.quote_id::text AS quote_id,
             COALESCE(q.event_id, qs.event_id)::text AS event_id,
             qs.subcontractor_id::text AS subcontractor_id,
             qs.service_description,
             qs.vat_mode,
             qs.amount_net,
             qs.amount_gross,
             qs.payment_status,
             qs.subcontractor_invoice_number,
             COALESCE(qs.paid_at, e.event_date, qs.created_at::date, CURRENT_DATE)::text AS tx_date,
             qs.notes,
             qs.created_at,
             q.quote_number,
             e.title AS event_title,
             e.venue AS event_venue
      FROM public.quote_subcontractors qs
      LEFT JOIN public.quotes q ON q.id = qs.quote_id
      LEFT JOIN public.events e ON e.id = COALESCE(q.event_id, qs.event_id)
    `).catch(() => []),
    db.query(`
      SELECT id::text AS id, account_id::text AS account_id, entry_date::text AS entry_date,
             entry_type, title, reference_number, vat_mode, vat_rate,
             amount_net, vat_amount, amount_gross, payment_method,
             linked_expense_id::text AS linked_expense_id,
             linked_event_id::text AS linked_event_id,
             has_file, file_name, file_mime, notes, created_by_name, created_at
      FROM public.accounting_reconciliation_entries
      ORDER BY entry_date ASC, created_at ASC
    `).catch(() => []),
    db.query(`
      SELECT account_id::text AS account_id, source_kind, source_id
      FROM public.accounting_reconciliation_exclusions
    `).catch(() => []),
    db.query(`
      SELECT account_id::text AS account_id, source_kind, source_id,
             amount_net, amount_gross, custom_note
      FROM public.accounting_reconciliation_overrides
    `).catch(() => []),
  ]);

  return {
    accounts,
    clients,
    subcontractors,
    events,
    quotes,
    paperlessDocs,
    eventDocs,
    eventAccFiles,
    expenses,
    quoteSubs,
    manualEntries,
    exclusions,
    overrides,
  };
}

function buildLedgerForAccount(account, shared) {
  const clientById = new Map(shared.clients.map((c) => [c.id, c]));
  const subById = new Map(shared.subcontractors.map((s) => [s.id, s]));

  const linkedClient = account.client_id ? clientById.get(account.client_id) || null : null;
  const linkedSub = account.subcontractor_id ? subById.get(account.subcontractor_id) || null : null;
  const defVat = Number(account.default_vat_rate ?? 18) || 18;

  const excludedSet = new Set(
    shared.exclusions
      .filter((ex) => ex.account_id === account.id)
      .map((ex) => `${ex.source_kind}:${ex.source_id}`),
  );
  const overrideMap = new Map(
    shared.overrides
      .filter((ov) => ov.account_id === account.id)
      .map((ov) => [`${ov.source_kind}:${ov.source_id}`, ov]),
  );

  const quotesByEvent = new Map();
  for (const q of shared.quotes) {
    if (!q.event_id) continue;
    const arr = quotesByEvent.get(q.event_id) || [];
    arr.push(q);
    quotesByEvent.set(q.event_id, arr);
  }

  const rawRows = [];
  const excludedRows = [];

  const pushCandidate = (row) => {
    const key = `${row.source_kind}:${row.source_id}`;
    const ov = overrideMap.get(key);
    if (ov) {
      const ovNet = toMoney(ov.amount_net);
      const ovGross = toMoney(ov.amount_gross);
      if (row.is_paid_separately) {
        // שורה ששולמה בנפרד (אשראי/בנק) שומרת על השפעת קיזוז 0 כדי לא לעוות את יתרת החוב!
        row.paid_separately_net = ovNet;
        row.paid_separately_gross = ovGross;
        row.vendor_credit_net = 0;
        row.vendor_credit_gross = 0;
      } else if (row.direction === "vendor_credit") {
        row.vendor_credit_net = ovNet;
        row.vendor_credit_gross = ovGross;
      } else {
        row.our_credit_net = ovNet;
        row.our_credit_gross = ovGross;
      }
      row.has_override = true;
      if (ov.custom_note) row.notes = ov.custom_note;
    }

    if (excludedSet.has(key)) {
      excludedRows.push(row);
    } else {
      rawRows.push(row);
    }
  };

  // ---------------------------------------------------------------------------
  // 1. תנועות ידניות, יתרות פתיחה והעברות בנקאיות של הכרטסת
  // ---------------------------------------------------------------------------
  const accManual = shared.manualEntries.filter((m) => m.account_id === account.id);

  for (const m of accManual) {
    if (m.linked_expense_id) {
      const existsInExp = shared.expenses.some((e) => e.id === m.linked_expense_id);
      if (existsInExp) continue;
    }

    const isVendorCredit =
      m.entry_type === "opening_vendor_credit" ||
      m.entry_type === "equipment_order" ||
      m.entry_type === "payment_from_vendor";

    const net = toMoney(m.amount_net);
    const gross = toMoney(m.amount_gross > 0 ? m.amount_gross : m.amount_net);

    const docs = [];
    if (m.has_file) {
      docs.push({
        id: m.id,
        kind: "reconciliation_file",
        label: m.file_name || "מסמך / אסמכתא מצורפת",
        url: null,
        fetch_url: `/api/accounting/reconciliations/entries/${m.id}/file`,
      });
    }

    const typeLabels = {
      opening_vendor_credit: "יתרת פתיחה (לטובת הספק)",
      opening_our_credit: "יתרת פתיחה (לטובתנו)",
      equipment_order: "הזמנת ציוד / שירות",
      event_charge: "ביצוע אירוע / עבודה",
      payment_to_vendor: "העברה בנקאית לספק",
      payment_from_vendor: "תקבול / העברה מהספק",
    };

    const isOpening =
      m.entry_type === "opening_vendor_credit" || m.entry_type === "opening_our_credit";
    const isTransfer =
      m.entry_type === "payment_to_vendor" || m.entry_type === "payment_from_vendor";

    pushCandidate({
      row_key: `manual:${m.id}`,
      source_kind: "manual",
      source_id: m.id,
      tx_date: m.entry_date || todayIso(),
      sort_priority: isOpening ? 0 : 20,
      created_at: m.created_at,
      category_kind: isOpening
        ? "opening"
        : isTransfer
          ? "transfer"
          : isVendorCredit
            ? "equipment"
            : "event",
      entry_type: m.entry_type,
      source_badge: typeLabels[m.entry_type] || "תנועה ידנית",
      title: m.title,
      subtitle: m.payment_method ? `אמצעי: ${m.payment_method}` : null,
      reference_number: m.reference_number || null,
      direction: isVendorCredit ? "vendor_credit" : "our_credit",
      vendor_credit_net: isVendorCredit ? net : 0,
      vendor_credit_gross: isVendorCredit ? gross : 0,
      our_credit_net: !isVendorCredit ? net : 0,
      our_credit_gross: !isVendorCredit ? gross : 0,
      is_paid_separately: false,
      settlement_mode: null,
      doc_kind: null,
      payment_status: null,
      payment_method: m.payment_method || null,
      paid_separately_net: 0,
      paid_separately_gross: 0,
      vat_mode: m.vat_mode,
      event_id: m.linked_event_id || null,
      event_status: null,
      expense_id: null,
      quote_id: null,
      documents: docs,
      notes: m.notes || null,
      can_edit_manual: true,
      has_override: false,
    });
  }

  // ---------------------------------------------------------------------------
  // 2. אירועים מהיומן והצעות מחיר שבהם הזכיין הוא הלקוח (לטובתנו)
  // ---------------------------------------------------------------------------
  if (account.client_id) {
    const matchedEvents = shared.events.filter((ev) => {
      if (ev.client_id === account.client_id) return true;
      const evQuotes = quotesByEvent.get(ev.id) || [];
      return evQuotes.some((q) => q.client_id === account.client_id);
    });

    for (const ev of matchedEvents) {
      const evQuotes = quotesByEvent.get(ev.id) || [];
      const bestQuote = pickBestQuoteForEvent(evQuotes);

      let net = 0;
      let gross = 0;
      let vatMode = "standard";

      if (bestQuote) {
        const qRate = Number(bestQuote.vat_rate ?? defVat);
        vatMode = qRate === 0 ? "exempt" : "standard";
        if (Number(bestQuote.total_before_vat) > 0) {
          net = toMoney(bestQuote.total_before_vat);
          gross =
            Number(bestQuote.grand_total) > 0
              ? toMoney(bestQuote.grand_total)
              : toMoney(net * (1 + qRate / 100));
        } else if (Number(bestQuote.grand_total) > 0) {
          gross = toMoney(bestQuote.grand_total);
          net = qRate > 0 ? toMoney(gross / (1 + qRate / 100)) : gross;
        }
      }

      if (net === 0 && gross === 0 && Number(ev.total_amount) > 0) {
        const rawAmt = toMoney(ev.total_amount);
        if (account.event_amount_includes_vat) {
          gross = rawAmt;
          net = defVat > 0 ? toMoney(gross / (1 + defVat / 100)) : gross;
        } else {
          net = rawAmt;
          gross = toMoney(net * (1 + defVat / 100));
        }
      }

      const docs = [];
      const evPaperless = shared.paperlessDocs.filter(
        (pd) => pd.event_id === ev.id || (bestQuote && pd.quote_id === bestQuote.id),
      );
      for (const pd of evPaperless) {
        const label =
          pd.doc_type === "payment_request"
            ? `חשבון עסקה #${pd.doc_number || ""}`
            : `חשבונית מס #${pd.doc_number || ""}`;
        docs.push({
          id: pd.id,
          kind: "paperless",
          label: label.trim(),
          url: pd.doc_url || null,
          fetch_url: null,
        });
      }

      if (bestQuote) {
        if (!evPaperless.length && bestQuote.paperless_url) {
          docs.push({
            id: `qp:${bestQuote.id}`,
            kind: "paperless",
            label: `מסמך #${bestQuote.paperless_document_number || bestQuote.quote_number}`,
            url: bestQuote.paperless_url,
            fetch_url: null,
          });
        }
        docs.push({
          id: bestQuote.id,
          kind: "quote",
          label: `הצעת מחיר #${bestQuote.quote_number}`,
          url: `/quotes/${bestQuote.id}/print`,
          edit_url: `/quotes/${bestQuote.id}`,
          fetch_url: null,
        });
      }

      for (const af of shared.eventAccFiles.filter((f) => f.event_id === ev.id)) {
        docs.push({
          id: af.id,
          kind: "event_accounting_file",
          label: af.file_name || "מסמך הנה״ח באירוע",
          url: null,
          fetch_url: `/api/accounting/reconciliations/event-files/${af.id}`,
        });
      }

      for (const d of shared.eventDocs.filter((doc) => doc.event_id === ev.id)) {
        docs.push({
          id: d.id,
          kind: "event_doc",
          label: d.name || "מסמך מצורף לאירוע",
          url: d.url || null,
          fetch_url: null,
        });
      }

      pushCandidate({
        row_key: `event:${ev.id}`,
        source_kind: "event",
        source_id: ev.id,
        tx_date: toDateOrNull(ev.event_date) || todayIso(),
        sort_priority: 10,
        created_at: ev.created_at,
        category_kind: "event",
        entry_type: "calendar_event",
        source_badge: "ביצוע אירוע (יומן)",
        title: ev.title || bestQuote?.subject || "ביצוע אירוע",
        subtitle:
          [ev.venue, bestQuote ? `הצעה #${bestQuote.quote_number}` : null]
            .filter(Boolean)
            .join(" · ") || null,
        reference_number:
          evPaperless[0]?.doc_number || bestQuote?.quote_number || null,
        direction: "our_credit",
        vendor_credit_net: 0,
        vendor_credit_gross: 0,
        our_credit_net: net,
        our_credit_gross: gross,
        is_paid_separately: false,
        settlement_mode: null,
        doc_kind: null,
        payment_status: null,
        payment_method: null,
        paid_separately_net: 0,
        paid_separately_gross: 0,
        vat_mode: vatMode,
        event_id: ev.id,
        event_status: ev.status,
        expense_id: null,
        quote_id: bestQuote?.id || null,
        documents: docs,
        notes: ev.notes || null,
        can_edit_manual: false,
        has_override: false,
      });
    }

    const standaloneQuotes = shared.quotes.filter(
      (q) =>
        !q.event_id &&
        q.client_id === account.client_id &&
        q.status === "approved",
    );
    for (const q of standaloneQuotes) {
      const qRate = Number(q.vat_rate ?? defVat);
      const net =
        Number(q.total_before_vat) > 0
          ? toMoney(q.total_before_vat)
          : qRate > 0
            ? toMoney(Number(q.grand_total || 0) / (1 + qRate / 100))
            : toMoney(q.grand_total);
      const gross =
        Number(q.grand_total) > 0
          ? toMoney(q.grand_total)
          : toMoney(net * (1 + qRate / 100));

      pushCandidate({
        row_key: `quote:${q.id}`,
        source_kind: "quote",
        source_id: q.id,
        tx_date: toDateOrNull(q.event_date || q.quote_date) || todayIso(),
        sort_priority: 10,
        created_at: q.created_at,
        category_kind: "event",
        entry_type: "standalone_quote",
        source_badge: "הצעה מאושרת",
        title: q.subject || q.venue || `הצעת מחיר #${q.quote_number}`,
        subtitle: q.venue || null,
        reference_number: q.quote_number,
        direction: "our_credit",
        vendor_credit_net: 0,
        vendor_credit_gross: 0,
        our_credit_net: net,
        our_credit_gross: gross,
        is_paid_separately: false,
        settlement_mode: null,
        doc_kind: null,
        payment_status: null,
        payment_method: null,
        paid_separately_net: 0,
        paid_separately_gross: 0,
        vat_mode: qRate === 0 ? "exempt" : "standard",
        event_id: null,
        event_status: null,
        expense_id: null,
        quote_id: q.id,
        documents: [
          {
            id: q.id,
            kind: "quote",
            label: `הצעת מחיר #${q.quote_number}`,
            url: `/quotes/${q.id}/print`,
            edit_url: `/quotes/${q.id}`,
            fetch_url: null,
          },
        ],
        notes: null,
        can_edit_manual: false,
        has_override: false,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // 3. הזמנות ציוד ושירותים מחלון ההוצאות (מבחין בין שולם בנפרד לבין פתוח לקיזוז)
  // ---------------------------------------------------------------------------
  const matchTokens = buildAccountMatchTokens(account, linkedClient, linkedSub);
  const accountTaxDigits =
    cleanTaxDigits(account.tax_id) ||
    cleanTaxDigits(linkedClient?.tax_id) ||
    cleanTaxDigits(linkedSub?.tax_id);

  const subAssignmentIdsForSub = new Set(
    account.subcontractor_id
      ? shared.quoteSubs
          .filter((qs) => qs.subcontractor_id === account.subcontractor_id)
          .map((qs) => qs.id)
      : [],
  );

  const coveredSubAssignmentIds = new Set();

  for (const exp of shared.expenses) {
    let isMatch = false;

    if (exp.reconciliation_account_id) {
      isMatch = exp.reconciliation_account_id === account.id;
    } else {
      if (
        exp.subcontractor_assignment_id &&
        subAssignmentIdsForSub.has(exp.subcontractor_assignment_id)
      ) {
        isMatch = true;
      }
      if (!isMatch && accountTaxDigits && cleanTaxDigits(exp.vendor_tax_id) === accountTaxDigits) {
        isMatch = true;
      }
      if (!isMatch && matchTokens.length > 0) {
        const vNorm = normalizeMatchToken(exp.vendor_name);
        if (
          vNorm.length >= 3 &&
          matchTokens.some((tok) => vNorm.includes(tok) || tok.includes(vNorm))
        ) {
          isMatch = true;
        }
      }
    }

    if (!isMatch) continue;
    if (exp.subcontractor_assignment_id) {
      coveredSubAssignmentIds.add(exp.subcontractor_assignment_id);
    }

    const docKind = exp.doc_kind === "proforma" ? "proforma" : "tax_invoice";
    const payStatus = exp.payment_status || "paid";
    const payMethod = exp.payment_method || "bank_transfer";

    // חשבונית ששולמה בנפרד (אשראי / העברה בנקאית / צ׳ק / מזומן) אינה מקזזת חוב בהתחשבנות!
    const isPaidSeparately =
      docKind !== "proforma" &&
      payStatus === "paid" &&
      payMethod !== "offset";

    let settlementMode = "open_tax_invoice";
    let sourceBadge = "חשבונית מס (טרם שולם)";
    if (isPaidSeparately) {
      settlementMode = "paid_separately";
      sourceBadge = "חשבונית ששולמה בנפרד";
    } else if (docKind === "proforma") {
      settlementMode = "open_proforma";
      sourceBadge = "חשבון עסקה (טרם שולם)";
    } else if (payStatus === "paid" && payMethod === "offset") {
      settlementMode = "settled_by_offset";
      sourceBadge = "חשבונית מס (בקיזוז)";
    }

    const expNet = toMoney(exp.amount_net);
    const expGross = toMoney(exp.amount_gross);

    const docs = [];
    if (exp.has_invoice_file || Number(exp.files_count) > 0) {
      const prefix = docKind === "proforma" ? "חשבון עסקה" : "חשבונית ספק";
      docs.push({
        id: exp.id,
        kind: "expense_file",
        label: exp.invoice_number
          ? `${prefix} #${exp.invoice_number}`
          : `${prefix} (${exp.files_count || 1})`,
        url: null,
        fetch_url: `/api/accounting/expenses/${exp.id}/files`,
      });
    }

    const methodHe = PAYMENT_METHOD_HE[payMethod] || payMethod;
    const paidDetail = isPaidSeparately
      ? `שולם ב${methodHe}${exp.payment_ref ? ` (${exp.payment_ref})` : ""}`
      : null;

    pushCandidate({
      row_key: `expense:${exp.id}`,
      source_kind: "expense",
      source_id: exp.id,
      tx_date: toDateOrNull(exp.expense_date) || todayIso(),
      sort_priority: 15,
      created_at: exp.created_at,
      category_kind: isPaidSeparately ? "paid_separately" : "equipment",
      entry_type: "accounting_expense",
      source_badge: sourceBadge,
      title: exp.description || exp.subcategory || `הזמנת ציוד — ${exp.vendor_name}`,
      subtitle: [exp.vendor_name, paidDetail].filter(Boolean).join(" · "),
      reference_number: exp.invoice_number || null,
      direction: "vendor_credit",
      vendor_credit_net: isPaidSeparately ? 0 : expNet,
      vendor_credit_gross: isPaidSeparately ? 0 : expGross,
      our_credit_net: 0,
      our_credit_gross: 0,
      is_paid_separately: isPaidSeparately,
      settlement_mode: settlementMode,
      doc_kind: docKind,
      payment_status: payStatus,
      payment_method: payMethod,
      paid_separately_net: isPaidSeparately ? expNet : 0,
      paid_separately_gross: isPaidSeparately ? expGross : 0,
      vat_mode: exp.vat_mode,
      event_id: exp.event_id || null,
      event_status: null,
      expense_id: exp.id,
      quote_id: null,
      documents: docs,
      notes: exp.notes || null,
      can_edit_manual: false,
      has_override: false,
    });
  }

  // ---------------------------------------------------------------------------
  // 4. חיובי קבלן משנה שטרם סומנו כ"שולם" (פתוחים לקיזוז)
  // ---------------------------------------------------------------------------
  if (account.subcontractor_id) {
    const pendingSubs = shared.quoteSubs.filter(
      (qs) =>
        qs.subcontractor_id === account.subcontractor_id &&
        !coveredSubAssignmentIds.has(qs.id),
    );

    for (const qs of pendingSubs) {
      const docs = [];
      if (qs.quote_id) {
        docs.push({
          id: qs.quote_id,
          kind: "quote",
          label: qs.quote_number ? `הצעה מקושרת #${qs.quote_number}` : "הצעה מקושרת",
          url: `/quotes/${qs.quote_id}`,
          fetch_url: null,
        });
      }

      pushCandidate({
        row_key: `subcontractor:${qs.id}`,
        source_kind: "subcontractor",
        source_id: qs.id,
        tx_date: toDateOrNull(qs.tx_date) || todayIso(),
        sort_priority: 15,
        created_at: qs.created_at,
        category_kind: "equipment",
        entry_type: "subcontractor_assignment",
        source_badge: "הזמנת ציוד (טרם שולם)",
        title: qs.service_description || "השכרת ציוד / שירותי קבלן משנה",
        subtitle: [qs.event_title, qs.event_venue].filter(Boolean).join(" · ") || null,
        reference_number: qs.subcontractor_invoice_number || null,
        direction: "vendor_credit",
        vendor_credit_net: toMoney(qs.amount_net > 0 ? qs.amount_net : qs.amount_gross),
        vendor_credit_gross: toMoney(qs.amount_gross > 0 ? qs.amount_gross : qs.amount_net),
        our_credit_net: 0,
        our_credit_gross: 0,
        is_paid_separately: false,
        settlement_mode: "open_proforma",
        doc_kind: "proforma",
        payment_status: "pending",
        payment_method: "offset",
        paid_separately_net: 0,
        paid_separately_gross: 0,
        vat_mode: qs.vat_mode === "exempt" ? "exempt" : "standard",
        event_id: qs.event_id || null,
        event_status: null,
        expense_id: null,
        quote_id: qs.quote_id || null,
        documents: docs,
        notes: qs.notes || null,
        can_edit_manual: false,
        has_override: false,
      });
    }
  }

  // מיון כרונולוגי לחישוב יתרה רצה (כרטסת הנה״ח תקנית)
  rawRows.sort((a, b) => {
    const cmpDate = String(a.tx_date).localeCompare(String(b.tx_date));
    if (cmpDate !== 0) return cmpDate;
    if (a.sort_priority !== b.sort_priority) return a.sort_priority - b.sort_priority;
    return String(a.created_at || "").localeCompare(String(b.created_at || ""));
  });

  let runningNet = 0;
  let runningGross = 0;

  let equipmentTotalNet = 0;
  let equipmentTotalGross = 0;
  let paidSeparatelyCount = 0;
  let paidSeparatelyNet = 0;
  let paidSeparatelyGross = 0;
  let eventsTotalNet = 0;
  let eventsTotalGross = 0;
  let paidToVendorNet = 0;
  let paidToVendorGross = 0;
  let receivedFromVendorNet = 0;
  let receivedFromVendorGross = 0;
  let openingNet = 0;
  let openingGross = 0;

  const ledgerRows = rawRows.map((row, index) => {
    // חיובי = הזכיין/הספק חייב לנו (לטובתנו); שלילי = אנחנו חייבים לספק (לטובת הספק)
    runningNet = toMoney(runningNet + row.our_credit_net - row.vendor_credit_net);
    runningGross = toMoney(runningGross + row.our_credit_gross - row.vendor_credit_gross);

    if (row.is_paid_separately) {
      paidSeparatelyCount += 1;
      paidSeparatelyNet = toMoney(paidSeparatelyNet + row.paid_separately_net);
      paidSeparatelyGross = toMoney(paidSeparatelyGross + row.paid_separately_gross);
    } else if (row.category_kind === "equipment") {
      equipmentTotalNet = toMoney(equipmentTotalNet + row.vendor_credit_net);
      equipmentTotalGross = toMoney(equipmentTotalGross + row.vendor_credit_gross);
    } else if (row.category_kind === "event") {
      eventsTotalNet = toMoney(eventsTotalNet + row.our_credit_net);
      eventsTotalGross = toMoney(eventsTotalGross + row.our_credit_gross);
    } else if (row.entry_type === "payment_to_vendor") {
      paidToVendorNet = toMoney(paidToVendorNet + row.our_credit_net);
      paidToVendorGross = toMoney(paidToVendorGross + row.our_credit_gross);
    } else if (row.entry_type === "payment_from_vendor") {
      receivedFromVendorNet = toMoney(receivedFromVendorNet + row.vendor_credit_net);
      receivedFromVendorGross = toMoney(receivedFromVendorGross + row.vendor_credit_gross);
    } else if (row.category_kind === "opening") {
      openingNet = toMoney(openingNet + row.our_credit_net - row.vendor_credit_net);
      openingGross = toMoney(openingGross + row.our_credit_gross - row.vendor_credit_gross);
    }

    return {
      ...row,
      line_number: index + 1,
      running_balance_net: runningNet,
      running_balance_gross: runningGross,
    };
  });

  return {
    account: {
      ...account,
      default_vat_rate: defVat,
      client_name: linkedClient?.name || null,
      subcontractor_name: linkedSub?.name || null,
    },
    summary: {
      rows_count: ledgerRows.length,
      excluded_count: excludedRows.length,
      equipment_total_net: equipmentTotalNet,
      equipment_total_gross: equipmentTotalGross,
      paid_separately_count: paidSeparatelyCount,
      paid_separately_net: paidSeparatelyNet,
      paid_separately_gross: paidSeparatelyGross,
      events_total_net: eventsTotalNet,
      events_total_gross: eventsTotalGross,
      paid_to_vendor_net: paidToVendorNet,
      paid_to_vendor_gross: paidToVendorGross,
      received_from_vendor_net: receivedFromVendorNet,
      received_from_vendor_gross: receivedFromVendorGross,
      opening_balance_net: openingNet,
      opening_balance_gross: openingGross,
      balance_net: runningNet,
      balance_gross: runningGross,
    },
    rows: ledgerRows,
    excluded_rows: excludedRows,
  };
}

export async function handleVendorReconciliationApi({ method, path, url, json, db, caller }) {
  if (!path.startsWith("/api/accounting/reconciliations")) return null;

  await ensureVendorReconciliationTables(db);

  // ---------------------------------------------------------------------------
  // 1. שליפת כל תיקי ההתחשבנות + הכרטסת המלאה של התיק הנבחר
  // ---------------------------------------------------------------------------
  if (method === "GET" && path === "/api/accounting/reconciliations") {
    const requestedAccountId = toUuidOrNull(url.searchParams.get("account_id"));
    const shared = await loadSharedSourceData(db);

    const accountsWithSummary = [];
    let selectedDetail = null;

    const targetId = requestedAccountId || shared.accounts[0]?.id || null;

    for (const acc of shared.accounts) {
      const built = buildLedgerForAccount(acc, shared);
      accountsWithSummary.push({
        ...built.account,
        summary: built.summary,
      });
      if (acc.id === targetId) {
        selectedDetail = built;
      }
    }

    const unlinkedExpenses = shared.expenses
      .filter((e) => !e.reconciliation_account_id)
      .sort((a, b) => String(b.expense_date).localeCompare(String(a.expense_date)))
      .slice(0, 150)
      .map((e) => ({
        id: e.id,
        expense_date: e.expense_date,
        vendor_name: e.vendor_name,
        description: e.description,
        doc_kind: e.doc_kind === "proforma" ? "proforma" : "tax_invoice",
        payment_status: e.payment_status || "paid",
        payment_method: e.payment_method || "bank_transfer",
        amount_net: toMoney(e.amount_net),
        amount_gross: toMoney(e.amount_gross),
        invoice_number: e.invoice_number,
        has_invoice_file: Boolean(e.has_invoice_file || Number(e.files_count) > 0),
      }));

    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        ok: true,
        accounts: accountsWithSummary,
        selected: selectedDetail,
        subcontractors: shared.subcontractors,
        unlinkedExpenses,
      },
    };
  }

  // ---------------------------------------------------------------------------
  // 2. יצירה או עדכון של תיק ספק/זכיין מתחשבן
  // ---------------------------------------------------------------------------
  if (method === "POST" && path === "/api/accounting/reconciliations/accounts") {
    let body = {};
    try { body = json() || {}; } catch { body = {}; }

    const displayName = String(body.display_name ?? "").trim().slice(0, 160);
    if (!displayName) {
      return { status: 400, body: { ok: false, message: "נא להזין שם תיק התחשבנות" } };
    }

    const existingId = toUuidOrNull(body.id);
    const accId = existingId || crypto.randomUUID();
    const clientId = toUuidOrNull(body.client_id);
    const subId = toUuidOrNull(body.subcontractor_id);
    const defVat = Math.max(0, Number(body.default_vat_rate ?? 18) || 18);

    await db.query(
      `INSERT INTO public.accounting_reconciliation_accounts (
         id, display_name, client_id, subcontractor_id, vendor_aliases,
         tax_id, contact_name, phone, email, default_vat_rate,
         event_amount_includes_vat, notes, is_active, created_by, created_by_name
       ) VALUES (
         $1::uuid, $2, $3::uuid, $4::uuid, $5,
         $6, $7, $8, $9, $10,
         $11, $12, $13, $14, $15
       )
       ON CONFLICT (id) DO UPDATE SET
         display_name = EXCLUDED.display_name,
         client_id = EXCLUDED.client_id,
         subcontractor_id = EXCLUDED.subcontractor_id,
         vendor_aliases = EXCLUDED.vendor_aliases,
         tax_id = EXCLUDED.tax_id,
         contact_name = EXCLUDED.contact_name,
         phone = EXCLUDED.phone,
         email = EXCLUDED.email,
         default_vat_rate = EXCLUDED.default_vat_rate,
         event_amount_includes_vat = EXCLUDED.event_amount_includes_vat,
         notes = EXCLUDED.notes,
         is_active = EXCLUDED.is_active,
         updated_at = now()`,
      [
        accId,
        displayName,
        clientId,
        subId,
        String(body.vendor_aliases ?? "").trim().slice(0, 300) || null,
        String(body.tax_id ?? "").trim().slice(0, 40) || null,
        String(body.contact_name ?? "").trim().slice(0, 120) || null,
        String(body.phone ?? "").trim().slice(0, 40) || null,
        String(body.email ?? "").trim().slice(0, 140) || null,
        defVat,
        Boolean(body.event_amount_includes_vat),
        String(body.notes ?? "").trim().slice(0, 1500) || null,
        body.is_active !== false,
        caller.userId,
        caller.fullName,
      ],
    );

    return { status: 200, body: { ok: true, id: accId } };
  }

  const accDeleteMatch = path.match(/^\/api\/accounting\/reconciliations\/accounts\/([0-9a-fA-F-]{36})$/);
  if (accDeleteMatch && method === "DELETE") {
    const accId = accDeleteMatch[1];
    await db.query(
      `UPDATE public.accounting_expenses SET reconciliation_account_id = NULL WHERE reconciliation_account_id = $1::uuid`,
      [accId],
    );
    await db.query(`DELETE FROM public.accounting_reconciliation_accounts WHERE id = $1::uuid`, [accId]);
    return { status: 200, body: { ok: true } };
  }

  // ---------------------------------------------------------------------------
  // 3. הוספה / עדכון / מחיקה של תנועה בכרטסת
  // ---------------------------------------------------------------------------
  if (method === "POST" && path === "/api/accounting/reconciliations/entries") {
    let body = {};
    try { body = json() || {}; } catch { body = {}; }

    const accountId = toUuidOrNull(body.account_id);
    if (!accountId) {
      return { status: 400, body: { ok: false, message: "חסר מזהה תיק התחשבנות" } };
    }

    const entryType = VALID_MANUAL_ENTRY_TYPES.includes(body.entry_type)
      ? body.entry_type
      : "payment_to_vendor";
    const title = String(body.title ?? "").trim().slice(0, 200);
    if (!title) {
      return { status: 400, body: { ok: false, message: "נא להזין פירוט לתנועה בכרטסת" } };
    }

    const calc = computeEntryVat({
      amount: body.amount,
      inputMode: ["net", "gross", "exempt"].includes(body.input_mode) ? body.input_mode : "net",
      vatRate: body.vat_rate ?? 18,
    });

    if (calc.amountNet <= 0 && calc.amountGross <= 0) {
      return { status: 400, body: { ok: false, message: "נא להזין סכום גדול מאפס" } };
    }

    const entryDate = toDateOrNull(body.entry_date) || todayIso();
    const fileObj = body.file && typeof body.file === "object" ? body.file : null;
    const hasFile = Boolean(fileObj?.data_url && String(fileObj.data_url).startsWith("data:"));

    if (hasFile && String(fileObj.data_url).length > 9 * 1024 * 1024) {
      return { status: 422, body: { ok: false, message: "הקובץ המצורף גדול מדי (מקסימום כ-6MB)" } };
    }

    // הזמנת ציוד חדשה שנרשמת במקביל גם ביומן ההוצאות -> נשמרת כ"טרם שולם · לקיזוז"
    const existingEntryId = toUuidOrNull(body.id);
    if (!existingEntryId && entryType === "equipment_order" && body.also_record_in_expenses === true) {
      const accRows = await db.query(
        `SELECT display_name, tax_id FROM public.accounting_reconciliation_accounts WHERE id = $1::uuid LIMIT 1`,
        [accountId],
      );
      const vendorName = accRows[0]?.display_name || "ספק מתחשבן";
      const vendorTaxId = accRows[0]?.tax_id || null;
      const newExpId = crypto.randomUUID();
      const docKind = body.doc_kind === "tax_invoice" ? "tax_invoice" : "proforma";

      await db.query(
        `INSERT INTO public.accounting_expenses (
           id, expense_date, charge_date, vendor_name, vendor_tax_id, description,
           cost_group, category, subcategory, doc_kind, vat_mode, vat_rate,
           amount_net, vat_amount, amount_gross, payment_method, invoice_number,
           payment_status, has_invoice_file, requires_invoice, reconciliation_account_id,
           source_type, notes, created_by, created_by_name
         ) VALUES (
           $1::uuid, $2::date, $2::date, $3, $4, $5,
           'event_direct', 'subcontractors', 'השכרת ציוד חסר (Subhire)', $6, $7, $8,
           $9, $10, $11, 'offset', $12,
           'pending', $13, $14, $15::uuid,
           'manual', $16, $17, $18
         )`,
        [
          newExpId,
          entryDate,
          vendorName,
          vendorTaxId,
          title,
          docKind,
          calc.vatMode,
          calc.vatRate,
          calc.amountNet,
          calc.vatAmount,
          calc.amountGross,
          String(body.reference_number ?? "").trim().slice(0, 80) || null,
          hasFile,
          docKind === "proforma" ? true : calc.vatMode !== "exempt",
          accountId,
          String(body.notes ?? "").trim().slice(0, 1000) || null,
          caller.userId,
          caller.fullName,
        ],
      );

      if (hasFile) {
        const approxBytes = Math.round((String(fileObj.data_url).length * 3) / 4);
        await db.query(
          `INSERT INTO public.accounting_expense_files (
             id, expense_id, file_name, mime, size_bytes, data_url, uploaded_by, uploaded_by_name
           ) VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8)`,
          [
            crypto.randomUUID(),
            newExpId,
            String(fileObj.file_name || "invoice.pdf").slice(0, 200),
            String(fileObj.mime || "application/pdf").slice(0, 100),
            approxBytes,
            String(fileObj.data_url),
            caller.userId,
            caller.fullName,
          ],
        );
      }

      return { status: 200, body: { ok: true, expenseId: newExpId } };
    }

    const entryId = existingEntryId || crypto.randomUUID();
    if (existingEntryId) {
      await db.query(
        `UPDATE public.accounting_reconciliation_entries
         SET entry_date = $1::date,
             entry_type = $2,
             title = $3,
             reference_number = $4,
             vat_mode = $5,
             vat_rate = $6,
             amount_net = $7,
             vat_amount = $8,
             amount_gross = $9,
             payment_method = $10,
             has_file = CASE WHEN $11::boolean THEN true ELSE has_file END,
             file_name = COALESCE($12, file_name),
             file_mime = COALESCE($13, file_mime),
             file_data_url = COALESCE($14, file_data_url),
             notes = $15,
             updated_at = now()
         WHERE id = $16::uuid`,
        [
          entryDate,
          entryType,
          title,
          String(body.reference_number ?? "").trim().slice(0, 80) || null,
          calc.vatMode,
          calc.vatRate,
          calc.amountNet,
          calc.vatAmount,
          calc.amountGross,
          String(body.payment_method ?? "").trim().slice(0, 60) || null,
          hasFile,
          hasFile ? String(fileObj.file_name || "document.pdf").slice(0, 200) : null,
          hasFile ? String(fileObj.mime || "application/pdf").slice(0, 100) : null,
          hasFile ? String(fileObj.data_url) : null,
          String(body.notes ?? "").trim().slice(0, 1500) || null,
          entryId,
        ],
      );
    } else {
      await db.query(
        `INSERT INTO public.accounting_reconciliation_entries (
           id, account_id, entry_date, entry_type, title, reference_number,
           vat_mode, vat_rate, amount_net, vat_amount, amount_gross,
           payment_method, has_file, file_name, file_mime, file_data_url,
           notes, created_by, created_by_name
         ) VALUES (
           $1::uuid, $2::uuid, $3::date, $4, $5, $6,
           $7, $8, $9, $10, $11,
           $12, $13, $14, $15, $16,
           $17, $18, $19
         )`,
        [
          entryId,
          accountId,
          entryDate,
          entryType,
          title,
          String(body.reference_number ?? "").trim().slice(0, 80) || null,
          calc.vatMode,
          calc.vatRate,
          calc.amountNet,
          calc.vatAmount,
          calc.amountGross,
          String(body.payment_method ?? "").trim().slice(0, 60) || null,
          hasFile,
          hasFile ? String(fileObj.file_name || "document.pdf").slice(0, 200) : null,
          hasFile ? String(fileObj.mime || "application/pdf").slice(0, 100) : null,
          hasFile ? String(fileObj.data_url) : null,
          String(body.notes ?? "").trim().slice(0, 1500) || null,
          caller.userId,
          caller.fullName,
        ],
      );
    }

    return { status: 200, body: { ok: true, id: entryId } };
  }

  const entryDeleteMatch = path.match(/^\/api\/accounting\/reconciliations\/entries\/([0-9a-fA-F-]{36})$/);
  if (entryDeleteMatch && method === "DELETE") {
    await db.query(`DELETE FROM public.accounting_reconciliation_entries WHERE id = $1::uuid`, [
      entryDeleteMatch[1],
    ]);
    return { status: 200, body: { ok: true } };
  }

  const entryFileMatch = path.match(/^\/api\/accounting\/reconciliations\/entries\/([0-9a-fA-F-]{36})\/file$/);
  if (entryFileMatch && method === "GET") {
    const rows = await db.query(
      `SELECT id::text AS id, title, file_name, file_mime, file_data_url
       FROM public.accounting_reconciliation_entries
       WHERE id = $1::uuid LIMIT 1`,
      [entryFileMatch[1]],
    );
    if (!rows[0]?.file_data_url) {
      return { status: 404, body: { ok: false, message: "המסמך לא נמצא" } };
    }
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        ok: true,
        files: [
          {
            id: rows[0].id,
            file_name: rows[0].file_name || "document.pdf",
            mime: rows[0].file_mime || "application/pdf",
            data_url: rows[0].file_data_url,
          },
        ],
      },
    };
  }

  const evFileMatch = path.match(/^\/api\/accounting\/reconciliations\/event-files\/([0-9a-fA-F-]{36})$/);
  if (evFileMatch && method === "GET") {
    const rows = await db
      .query(
        `SELECT id::text AS id, file_name, mime, encode(original, 'base64') AS b64
         FROM public.event_accounting_files WHERE id = $1::uuid LIMIT 1`,
        [evFileMatch[1]],
      )
      .catch(() => []);
    if (!rows[0]?.b64) {
      return { status: 404, body: { ok: false, message: "קובץ האירוע לא נמצא" } };
    }
    const mime = rows[0].mime || "application/pdf";
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        ok: true,
        files: [
          {
            id: rows[0].id,
            file_name: rows[0].file_name || "event-document.pdf",
            mime,
            data_url: `data:${mime};base64,${String(rows[0].b64).replace(/\s/g, "")}`,
          },
        ],
      },
    };
  }

  // ---------------------------------------------------------------------------
  // 4. שינוי מהיר של מצב תשלום / קיזוז של שורת הוצאה מתוך הכרטסת
  // ---------------------------------------------------------------------------
  if (method === "POST" && path === "/api/accounting/reconciliations/expense-settlement") {
    let body = {};
    try { body = json() || {}; } catch { body = {}; }
    const expenseId = toUuidOrNull(body.expense_id);
    const mode = String(body.mode || "").trim();
    if (!expenseId) {
      return { status: 400, body: { ok: false, message: "חסר מזהה הוצאה" } };
    }

    const existing = await db.query(
      `SELECT id, payment_method, invoice_number FROM public.accounting_expenses WHERE id = $1::uuid LIMIT 1`,
      [expenseId],
    );
    if (!existing[0]) {
      return { status: 404, body: { ok: false, message: "שורת ההוצאה לא נמצאה" } };
    }

    if (mode === "paid_separately") {
      const prevMethod = existing[0].payment_method;
      const nextMethod =
        prevMethod && prevMethod !== "offset" ? prevMethod : "credit_card";
      await db.query(
        `UPDATE public.accounting_expenses
         SET doc_kind = 'tax_invoice',
             payment_status = 'paid',
             payment_method = $1,
             updated_at = now()
         WHERE id = $2::uuid`,
        [nextMethod, expenseId],
      );
    } else if (mode === "open_proforma") {
      await db.query(
        `UPDATE public.accounting_expenses
         SET doc_kind = 'proforma',
             payment_status = 'pending',
             payment_method = 'offset',
             requires_invoice = true,
             updated_at = now()
         WHERE id = $1::uuid`,
        [expenseId],
      );
    } else if (mode === "settled_by_offset") {
      const nextInv =
        body.invoice_number !== undefined
          ? String(body.invoice_number ?? "").trim().slice(0, 80) || existing[0].invoice_number
          : existing[0].invoice_number;
      await db.query(
        `UPDATE public.accounting_expenses
         SET doc_kind = 'tax_invoice',
             payment_status = 'paid',
             payment_method = 'offset',
             invoice_number = $1,
             updated_at = now()
         WHERE id = $2::uuid`,
        [nextInv, expenseId],
      );
    } else {
      // open_tax_invoice (ברירת מחדל: פתוח לקיזוז)
      await db.query(
        `UPDATE public.accounting_expenses
         SET doc_kind = 'tax_invoice',
             payment_status = 'pending',
             payment_method = 'offset',
             updated_at = now()
         WHERE id = $1::uuid`,
        [expenseId],
      );
    }

    return { status: 200, body: { ok: true } };
  }

  // ---------------------------------------------------------------------------
  // 5. קישור הוצאה קיימת / התאמת סכום מוסכם / הסתרת שורה
  // ---------------------------------------------------------------------------
  if (method === "POST" && path === "/api/accounting/reconciliations/link-expense") {
    let body = {};
    try { body = json() || {}; } catch { body = {}; }
    const expenseId = toUuidOrNull(body.expense_id);
    const accountId = toUuidOrNull(body.account_id);
    if (!expenseId) {
      return { status: 400, body: { ok: false, message: "חסר מזהה הוצאה" } };
    }
    if (body.mark_for_offset === true) {
      await db.query(
        `UPDATE public.accounting_expenses
         SET reconciliation_account_id = $1::uuid,
             payment_status = 'pending',
             payment_method = 'offset',
             updated_at = now()
         WHERE id = $2::uuid`,
        [accountId, expenseId],
      );
    } else {
      await db.query(
        `UPDATE public.accounting_expenses
         SET reconciliation_account_id = $1::uuid,
             updated_at = now()
         WHERE id = $2::uuid`,
        [accountId, expenseId],
      );
    }
    return { status: 200, body: { ok: true } };
  }

  if (method === "POST" && path === "/api/accounting/reconciliations/override-row") {
    let body = {};
    try { body = json() || {}; } catch { body = {}; }
    const accountId = toUuidOrNull(body.account_id);
    const sourceKind = String(body.source_kind || "").trim();
    const sourceId = String(body.source_id || "").trim();
    if (!accountId || !sourceKind || !sourceId) {
      return { status: 400, body: { ok: false, message: "חסרים פרטי שורה לעדכון" } };
    }

    if (body.clear === true) {
      await db.query(
        `DELETE FROM public.accounting_reconciliation_overrides
         WHERE account_id = $1::uuid AND source_kind = $2 AND source_id = $3`,
        [accountId, sourceKind, sourceId],
      );
      return { status: 200, body: { ok: true } };
    }

    const calc = computeEntryVat({
      amount: body.amount_net,
      inputMode: "net",
      vatRate: body.vat_rate ?? 18,
    });

    await db.query(
      `INSERT INTO public.accounting_reconciliation_overrides (
         account_id, source_kind, source_id, amount_net, amount_gross, custom_note, updated_by_name, updated_at
       ) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, now())
       ON CONFLICT (account_id, source_kind, source_id) DO UPDATE SET
         amount_net = EXCLUDED.amount_net,
         amount_gross = EXCLUDED.amount_gross,
         custom_note = EXCLUDED.custom_note,
         updated_by_name = EXCLUDED.updated_by_name,
         updated_at = now()`,
      [
        accountId,
        sourceKind,
        sourceId,
        calc.amountNet,
        calc.amountGross,
        String(body.custom_note ?? "").trim().slice(0, 500) || null,
        caller.fullName,
      ],
    );

    if (sourceKind === "event" && UUID_RE.test(sourceId) && body.sync_event_amount === true) {
      await db.query(
        `UPDATE public.events SET total_amount = $1 WHERE id = $2::uuid AND COALESCE(total_amount, 0) = 0`,
        [calc.amountNet, sourceId],
      );
    }

    return { status: 200, body: { ok: true } };
  }

  if (method === "POST" && path === "/api/accounting/reconciliations/exclude") {
    let body = {};
    try { body = json() || {}; } catch { body = {}; }
    const accountId = toUuidOrNull(body.account_id);
    const sourceKind = String(body.source_kind || "").trim();
    const sourceId = String(body.source_id || "").trim();
    if (!accountId || !sourceKind || !sourceId) {
      return { status: 400, body: { ok: false, message: "חסרים פרטי שורה" } };
    }

    if (body.restore === true) {
      await db.query(
        `DELETE FROM public.accounting_reconciliation_exclusions
         WHERE account_id = $1::uuid AND source_kind = $2 AND source_id = $3`,
        [accountId, sourceKind, sourceId],
      );
    } else {
      await db.query(
        `INSERT INTO public.accounting_reconciliation_exclusions (
           account_id, source_kind, source_id, excluded_by_name
         ) VALUES ($1::uuid, $2, $3, $4)
         ON CONFLICT (account_id, source_kind, source_id) DO NOTHING`,
        [accountId, sourceKind, sourceId, caller.fullName],
      );
    }
    return { status: 200, body: { ok: true } };
  }

  return { status: 404, body: { ok: false, message: "נתיב התחשבנות ספקים לא נמצא" } };
}
// END OF FILE - server/vendor-reconciliation.mjs
