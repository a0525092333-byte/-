import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowLeftRight,
  Banknote,
  Building2,
  CalendarDays,
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileCheck2,
  FileText,
  Link2,
  Loader2,
  Paperclip,
  Pencil,
  Plus,
  Printer,
  RotateCcw,
  Scale,
  Search,
  Trash2,
  Upload,
  UserCheck,
} from "lucide-react";
import { toast } from "sonner";
import { db } from "@/integrations/neon/client";
import { notifyDataChanged } from "@/lib/data-events";
import { dateShort, money, num, todayISO } from "@/lib/format";
import { EmptyState, ErrorState } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Select, Textarea } from "@/components/ui/controls";
import { ConfirmDialog, Dialog } from "@/components/ui/overlay";
import {
  authedExpensesFetch,
  prepareExpenseFilePayload,
} from "@/components/finance/expenses-ledger-panel";
import type { Client } from "@/lib/types";

export type ReconciliationSummary = {
  rows_count: number;
  excluded_count: number;
  equipment_total_net: number;
  equipment_total_gross: number;
  events_total_net: number;
  events_total_gross: number;
  paid_to_vendor_net: number;
  paid_to_vendor_gross: number;
  received_from_vendor_net: number;
  received_from_vendor_gross: number;
  opening_balance_net: number;
  opening_balance_gross: number;
  balance_net: number;
  balance_gross: number;
};

export type ReconciliationAccount = {
  id: string;
  display_name: string;
  client_id: string | null;
  subcontractor_id: string | null;
  vendor_aliases: string | null;
  tax_id: string | null;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  default_vat_rate: number;
  event_amount_includes_vat: boolean;
  notes: string | null;
  is_active: boolean;
  client_name: string | null;
  subcontractor_name: string | null;
  summary?: ReconciliationSummary;
};

export type ReconciliationDocChip = {
  id: string;
  kind:
    | "reconciliation_file"
    | "paperless"
    | "quote"
    | "event_accounting_file"
    | "event_doc"
    | "expense_file";
  label: string;
  url: string | null;
  edit_url?: string | null;
  fetch_url: string | null;
};

export type ReconciliationLedgerRow = {
  row_key: string;
  line_number?: number;
  source_kind: "manual" | "event" | "quote" | "expense" | "subcontractor";
  source_id: string;
  tx_date: string;
  category_kind: "opening" | "transfer" | "equipment" | "event";
  entry_type: string;
  source_badge: string;
  title: string;
  subtitle: string | null;
  reference_number: string | null;
  direction: "vendor_credit" | "our_credit";
  vendor_credit_net: number;
  vendor_credit_gross: number;
  our_credit_net: number;
  our_credit_gross: number;
  vat_mode: string;
  event_id: string | null;
  event_status: string | null;
  expense_id: string | null;
  quote_id: string | null;
  documents: ReconciliationDocChip[];
  notes: string | null;
  can_edit_manual: boolean;
  has_override: boolean;
  running_balance_net: number;
  running_balance_gross: number;
};

type SubcontractorOption = {
  id: string;
  name: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  tax_id: string | null;
  specialty: string | null;
};

type UnlinkedExpenseOption = {
  id: string;
  expense_date: string;
  vendor_name: string;
  description: string | null;
  amount_net: number;
  amount_gross: number;
  invoice_number: string | null;
  has_invoice_file: boolean;
};

type PreviewFileItem = {
  id: string;
  file_name: string;
  mime: string;
  data_url: string;
};

export type ManualReconciliationEntryType =
  | "payment_to_vendor"
  | "equipment_order"
  | "event_charge"
  | "opening_vendor_credit"
  | "opening_our_credit"
  | "payment_from_vendor";

const MANUAL_ENTRY_TYPE_OPTIONS: {
  value: ManualReconciliationEntryType;
  label: string;
  directionHint: string;
  defaultInputMode: "net" | "gross" | "exempt";
}[] = [
  {
    value: "payment_to_vendor",
    label: "העברה בנקאית / תשלום לספק (סגירת פער)",
    directionHint: "לטובתנו — מקטין את החוב שלנו לספק (ללא רישום הוצאה כפולה)",
    defaultInputMode: "net",
  },
  {
    value: "equipment_order",
    label: "הזמנת ציוד / שירות מהספק",
    directionHint: "לטובת הספק — מגדיל את הסכום שמגיע לספק",
    defaultInputMode: "net",
  },
  {
    value: "event_charge",
    label: "ביצוע אירוע / עבודה עבור הספק (שורה ידנית)",
    directionHint: "לטובתנו — מגדיל את הסכום שמגיע לנו מהספק",
    defaultInputMode: "net",
  },
  {
    value: "opening_vendor_credit",
    label: "יתרת פתיחה — אנחנו חייבים לספק",
    directionHint: "יתרת חובה התחלתית לטובת הספק",
    defaultInputMode: "exempt",
  },
  {
    value: "opening_our_credit",
    label: "יתרת פתיחה — הספק חייב לנו",
    directionHint: "יתרת זכות התחלתית לטובתנו",
    defaultInputMode: "exempt",
  },
  {
    value: "payment_from_vendor",
    label: "תקבול / העברה שהתקבלה מהספק",
    directionHint: "לטובת הספק — סוגר חוב שהספק היה חייב לנו",
    defaultInputMode: "net",
  },
];

function escapePrintHtml(str: string | null | undefined): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatBalanceText(balance: number): {
  label: string;
  shortTag: string;
  toneClass: string;
} {
  if (Math.abs(balance) < 0.01) {
    return {
      label: "מאוזן (₪0)",
      shortTag: "מאוזן",
      toneClass: "text-emerald-700",
    };
  }
  if (balance < 0) {
    return {
      label: `חובה לספק: ${money(Math.abs(balance))}`,
      shortTag: "לטובת הספק",
      toneClass: "text-rose-700",
    };
  }
  return {
    label: `זכות לנו: ${money(balance)}`,
    shortTag: "לטובתנו",
    toneClass: "text-emerald-700",
  };
}

function sourceBadgeStyle(row: ReconciliationLedgerRow): string {
  if (row.category_kind === "equipment") {
    return "border-rose-200 bg-rose-50 text-rose-900";
  }
  if (row.category_kind === "event") {
    return "border-indigo-200 bg-indigo-50 text-indigo-900";
  }
  if (row.category_kind === "transfer") {
    return "border-emerald-200 bg-emerald-50 text-emerald-900";
  }
  return "border-amber-200 bg-amber-50 text-amber-950";
}

export function VendorReconciliationPanel({
  clients,
  availableYears,
  onRefreshAll,
}: {
  clients: Client[];
  availableYears: string[];
  onRefreshAll: () => void;
}) {
  const qc = useQueryClient();
  const quickInvoiceUploadRef = useRef<HTMLInputElement | null>(null);

  const [selectedAccountId, setSelectedAccountId] = useState<string>(() => {
    try {
      return sessionStorage.getItem("accounting.reconAccountId") || "";
    } catch {
      return "";
    }
  });

  // ברירת מחדל: לפני מע״מ (בהתאם לבחירת המשתמש)
  const [vatDisplay, setVatDisplay] = useState<"net" | "gross">("net");
  const [yearFilter, setYearFilter] = useState<string>("all");
  const [kindFilter, setKindFilter] = useState<"all" | "equipment" | "event" | "transfer">("all");
  const [search, setSearch] = useState("");

  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<ReconciliationAccount | null>(null);
  const [deletingAccount, setDeletingAccount] = useState<ReconciliationAccount | null>(null);

  const [entryModalOpen, setEntryModalOpen] = useState(false);
  const [entryDefaultType, setEntryDefaultType] =
    useState<ManualReconciliationEntryType>("payment_to_vendor");
  const [entryDefaultAmount, setEntryDefaultAmount] = useState<string>("");
  const [editingManualRow, setEditingManualRow] = useState<ReconciliationLedgerRow | null>(null);
  const [deletingManualRow, setDeletingManualRow] = useState<ReconciliationLedgerRow | null>(null);

  const [linkExpenseOpen, setLinkExpenseOpen] = useState(false);
  const [excludedModalOpen, setExcludedModalOpen] = useState(false);
  const [overrideRowTarget, setOverrideRowTarget] = useState<ReconciliationLedgerRow | null>(null);

  const [previewDocTarget, setPreviewDocTarget] = useState<{
    title: string;
    fetchUrl: string | null;
    directDataUrl?: string | null;
  } | null>(null);

  const [quickUploadExpenseId, setQuickUploadExpenseId] = useState<string | null>(null);
  const [rowBusyKey, setRowBusyKey] = useState<string | null>(null);

  const reconQ = useQuery({
    queryKey: ["accounting_reconciliations", selectedAccountId],
    queryFn: async () => {
      const qs = selectedAccountId
        ? `?account_id=${encodeURIComponent(selectedAccountId)}`
        : "";
      const res = await authedExpensesFetch(`/api/accounting/reconciliations${qs}`);
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        throw new Error(data?.message || "לא הצלחנו לטעון את כרטסות ההתחשבנות");
      }
      return {
        accounts: (data.accounts ?? []) as ReconciliationAccount[],
        selected: (data.selected ?? null) as {
          account: ReconciliationAccount;
          summary: ReconciliationSummary;
          rows: ReconciliationLedgerRow[];
          excluded_rows: ReconciliationLedgerRow[];
        } | null,
        subcontractors: (data.subcontractors ?? []) as SubcontractorOption[],
        unlinkedExpenses: (data.unlinkedExpenses ?? []) as UnlinkedExpenseOption[],
      };
    },
    staleTime: 8_000,
  });

  const accounts = reconQ.data?.accounts ?? [];
  const selected = reconQ.data?.selected ?? null;
  const subcontractors = reconQ.data?.subcontractors ?? [];
  const unlinkedExpenses = reconQ.data?.unlinkedExpenses ?? [];

  useEffect(() => {
    if (selected?.account?.id && selected.account.id !== selectedAccountId) {
      setSelectedAccountId(selected.account.id);
      try {
        sessionStorage.setItem("accounting.reconAccountId", selected.account.id);
      } catch {
        /* ignore */
      }
    }
  }, [selected?.account?.id, selectedAccountId]);

  function selectAccount(id: string) {
    setSelectedAccountId(id);
    try {
      sessionStorage.setItem("accounting.reconAccountId", id);
    } catch {
      /* ignore */
    }
  }

  function refreshReconciliation() {
    void qc.invalidateQueries({ queryKey: ["accounting_reconciliations"] });
    void qc.invalidateQueries({ queryKey: ["accounting_expenses"] });
    onRefreshAll();
  }

  const isNet = vatDisplay === "net";
  const allRows = selected?.rows ?? [];
  const excludedRows = selected?.excluded_rows ?? [];
  const summary = selected?.summary ?? null;

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allRows.filter((r) => {
      if (yearFilter !== "all" && !String(r.tx_date || "").startsWith(yearFilter)) {
        return false;
      }
      if (kindFilter === "equipment" && r.category_kind !== "equipment") return false;
      if (kindFilter === "event" && r.category_kind !== "event") return false;
      if (
        kindFilter === "transfer" &&
        r.category_kind !== "transfer" &&
        r.category_kind !== "opening"
      ) {
        return false;
      }
      if (q) {
        const hay = [
          r.title,
          r.subtitle ?? "",
          r.source_badge,
          r.reference_number ?? "",
          r.notes ?? "",
          ...r.documents.map((d) => d.label),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allRows, yearFilter, kindFilter, search]);

  function handleDocChipClick(doc: ReconciliationDocChip) {
    if (doc.fetch_url) {
      setPreviewDocTarget({
        title: doc.label,
        fetchUrl: doc.fetch_url,
      });
      return;
    }
    if (doc.url?.startsWith("data:")) {
      setPreviewDocTarget({
        title: doc.label,
        fetchUrl: null,
        directDataUrl: doc.url,
      });
      return;
    }
    if (doc.url) {
      window.open(doc.url, "_blank", "noopener,noreferrer");
    }
  }

  async function handleQuickExpenseFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    const expId = quickUploadExpenseId;
    setQuickUploadExpenseId(null);
    if (!file || !expId) return;

    setRowBusyKey(`expense:${expId}`);
    const prepared = await prepareExpenseFilePayload(file);
    if ("error" in prepared) {
      setRowBusyKey(null);
      toast.error(prepared.error);
      return;
    }
    const res = await authedExpensesFetch(`/api/accounting/expenses/${expId}/files`, {
      method: "POST",
      body: JSON.stringify(prepared),
    });
    const data = await res.json().catch(() => null);
    setRowBusyKey(null);

    if (!res.ok || !data?.ok) {
      toast.error(data?.message || "העלאת המסמך נכשלה");
      return;
    }
    toast.success("המסמך צורף להוצאה ומופיע כעת בכרטסת");
    refreshReconciliation();
  }

  async function handleMarkEventOffsetPaid(row: ReconciliationLedgerRow) {
    if (!row.event_id) return;
    setRowBusyKey(row.row_key);
    const { error } = await db
      .from("events")
      .update({ status: "שולם" })
      .eq("id", row.event_id);
    setRowBusyKey(null);
    if (error) {
      toast.error("לא הצלחנו לעדכן את סטטוס האירוע");
      return;
    }
    toast.success("האירוע סומן כ״שולם״ (סולק במסגרת ההתחשבנות)");
    notifyDataChanged("events");
    refreshReconciliation();
  }

  async function handleExcludeOrRestoreRow(
    row: ReconciliationLedgerRow,
    restore = false,
  ) {
    if (!selected?.account.id) return;
    setRowBusyKey(row.row_key);
    const res = await authedExpensesFetch("/api/accounting/reconciliations/exclude", {
      method: "POST",
      body: JSON.stringify({
        account_id: selected.account.id,
        source_kind: row.source_kind,
        source_id: row.source_id,
        restore,
      }),
    });
    setRowBusyKey(null);
    if (!res.ok) {
      toast.error("לא הצלחנו לעדכן את תצוגת השורה");
      return;
    }
    toast.success(restore ? "השורה הוחזרה לכרטסת" : "השורה הוסתרה מכרטסת זו");
    refreshReconciliation();
  }

  async function confirmDeleteManualEntry() {
    if (!deletingManualRow) return;
    const target = deletingManualRow;
    setDeletingManualRow(null);
    const res = await authedExpensesFetch(
      `/api/accounting/reconciliations/entries/${target.source_id}`,
      { method: "DELETE" },
    );
    if (!res.ok) {
      toast.error("מחיקת התנועה נכשלה");
      return;
    }
    toast.success("התנועה הוסרה מהכרטסת");
    refreshReconciliation();
  }

  async function confirmDeleteAccount() {
    if (!deletingAccount) return;
    const target = deletingAccount;
    setDeletingAccount(null);
    const res = await authedExpensesFetch(
      `/api/accounting/reconciliations/accounts/${target.id}`,
      { method: "DELETE" },
    );
    if (!res.ok) {
      toast.error("מחיקת תיק ההתחשבנות נכשלה");
      return;
    }
    toast.success(`תיק ההתחשבנות "${target.display_name}" נמחק`);
    setSelectedAccountId("");
    refreshReconciliation();
  }

  function exportLedgerCsv() {
    if (!selected) return;
    const modeTitle = isNet ? "לפני מע״מ" : "כולל מע״מ";
    const header = [
      "#",
      "תאריך",
      "סוג תנועה",
      "פירוט",
      "אסמכתא / מסמך",
      `לטובת הספק - הזמנת ציוד (${modeTitle})`,
      `לטובתנו - ביצוע אירוע / תשלום (${modeTitle})`,
      `יתרה מצטברת (${modeTitle})`,
      "כיוון יתרה",
    ];
    const lines = filteredRows.map((r, idx) => {
      const vAmt = isNet ? r.vendor_credit_net : r.vendor_credit_gross;
      const oAmt = isNet ? r.our_credit_net : r.our_credit_gross;
      const bal = isNet ? r.running_balance_net : r.running_balance_gross;
      const balMeta = formatBalanceText(bal);
      return [
        r.line_number ?? idx + 1,
        dateShort(r.tx_date),
        r.source_badge,
        [r.title, r.subtitle].filter(Boolean).join(" - "),
        r.reference_number || r.documents.map((d) => d.label).join(" | ") || "",
        vAmt > 0 ? vAmt : "",
        oAmt > 0 ? oAmt : "",
        bal,
        balMeta.shortTag,
      ];
    });
    const csv = [header, ...lines]
      .map((line) => line.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `כרטסת-התחשבנות-${selected.account.display_name}-${todayISO()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("הכרטסת יוצאה לאקסל (CSV)");
  }

  function printStatementCard() {
    if (!selected || !summary) return;
    const acc = selected.account;
    const modeTitle = isNet ? "לפני מע״מ" : "כולל מע״מ";
    const eqSum = isNet ? summary.equipment_total_net : summary.equipment_total_gross;
    const evSum = isNet ? summary.events_total_net : summary.events_total_gross;
    const paidSum = isNet ? summary.paid_to_vendor_net : summary.paid_to_vendor_gross;
    const finalBal = isNet ? summary.balance_net : summary.balance_gross;
    const balMeta = formatBalanceText(finalBal);

    const rowsHtml = filteredRows
      .map((r, idx) => {
        const vAmt = isNet ? r.vendor_credit_net : r.vendor_credit_gross;
        const oAmt = isNet ? r.our_credit_net : r.our_credit_gross;
        const bal = isNet ? r.running_balance_net : r.running_balance_gross;
        const rowBalMeta = formatBalanceText(bal);
        const docText = r.documents.map((d) => d.label).join(", ") || r.reference_number || "—";
        return `<tr>
          <td>${r.line_number ?? idx + 1}</td>
          <td>${escapePrintHtml(dateShort(r.tx_date))}</td>
          <td>${escapePrintHtml(r.source_badge)}</td>
          <td>
            <strong>${escapePrintHtml(r.title)}</strong>
            ${r.subtitle ? `<div style="font-size:11px;color:#64748b">${escapePrintHtml(r.subtitle)}</div>` : ""}
          </td>
          <td style="font-size:11px">${escapePrintHtml(docText)}</td>
          <td style="color:#be123c;font-weight:700">${vAmt > 0 ? escapePrintHtml(money(vAmt)) : "—"}</td>
          <td style="color:#047857;font-weight:700">${oAmt > 0 ? escapePrintHtml(money(oAmt)) : "—"}</td>
          <td style="font-weight:800;color:${bal < 0 ? "#be123c" : "#047857"}">
            ${escapePrintHtml(money(Math.abs(bal)))}
            <span style="font-size:10px;font-weight:600">(${escapePrintHtml(rowBalMeta.shortTag)})</span>
          </td>
        </tr>`;
      })
      .join("");

    const html = `<!doctype html>
<html dir="rtl" lang="he">
<head>
  <meta charset="utf-8" />
  <title>כרטסת התחשבנות — ${escapePrintHtml(acc.display_name)}</title>
  <style>
    body { font-family: Arial, 'Segoe UI', sans-serif; margin: 24px; color: #0f172a; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #1e293b; padding-bottom: 14px; margin-bottom: 18px; }
    .brand { font-size: 20px; font-weight: 900; color: #1e1b4b; }
    .sub { font-size: 12px; color: #475569; margin-top: 4px; }
    .cards { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 18px; }
    .card { border: 1px solid #cbd5e1; border-radius: 10px; padding: 10px 12px; background: #f8fafc; }
    .card-label { font-size: 11px; color: #475569; font-weight: 700; }
    .card-val { font-size: 17px; font-weight: 900; margin-top: 4px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th { background: #0f172a; color: #ffffff; padding: 8px; text-align: right; font-size: 11.5px; }
    td { border-bottom: 1px solid #e2e8f0; padding: 8px; vertical-align: top; }
    @media print { body { margin: 10mm; } }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div class="brand">נס מולטימדיה — כרטסת התחשבנות ספק / זכיין</div>
      <div class="sub">שם כרטיס: <strong>${escapePrintHtml(acc.display_name)}</strong>${acc.tax_id ? ` · ח.פ/ע.מ: ${escapePrintHtml(acc.tax_id)}` : ""}</div>
    </div>
    <div style="text-align:left">
      <div style="font-size:13px;font-weight:800">בסיס סכומים: ${modeTitle}</div>
      <div class="sub">תאריך הפקה: ${escapePrintHtml(dateShort(todayISO()))}</div>
    </div>
  </div>
  <div class="cards">
    <div class="card">
      <div class="card-label">סה״כ הזמנות ציוד מהספק (${modeTitle})</div>
      <div class="card-val" style="color:#be123c">${escapePrintHtml(money(eqSum))}</div>
    </div>
    <div class="card">
      <div class="card-label">סה״כ ביצוע אירועים עבורו (${modeTitle})</div>
      <div class="card-val" style="color:#1d4ed8">${escapePrintHtml(money(evSum))}</div>
    </div>
    <div class="card">
      <div class="card-label">העברות ששולמו לספק</div>
      <div class="card-val" style="color:#047857">${escapePrintHtml(money(paidSum))}</div>
    </div>
    <div class="card" style="background:#eef2ff;border-color:#818cf8">
      <div class="card-label">יתרה סופית להתחשבנות (${modeTitle})</div>
      <div class="card-val" style="color:${finalBal < 0 ? "#be123c" : "#047857"}">${escapePrintHtml(balMeta.label)}</div>
    </div>
  </div>
  <table>
    <thead>
      <tr>
        <th>#</th>
        <th>תאריך</th>
        <th>מקור / סוג</th>
        <th>פירוט</th>
        <th>מסמך / אסמכתא</th>
        <th>לטובת הספק (ציוד)</th>
        <th>לטובתנו (אירוע/תשלום)</th>
        <th>יתרה מצטברת</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <script>window.onload = () => { window.print(); };</script>
</body>
</html>`;

    const win = window.open("", "_blank");
    if (!win) {
      toast.error("הדפדפן חסם חלונות קופצים — אשר פתיחת חלון להדפסת הכרטסת");
      return;
    }
    win.document.open();
    win.document.write(html);
    win.document.close();
  }

  if (reconQ.isLoading && !reconQ.data) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-xl border border-border bg-card py-14 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> טוען כרטסות התחשבנות ספקים…
      </div>
    );
  }

  if (reconQ.error) {
    return (
      <ErrorState
        message={(reconQ.error as Error).message}
        onRetry={() => void reconQ.refetch()}
      />
    );
  }

  const equipmentSum = summary
    ? isNet
      ? summary.equipment_total_net
      : summary.equipment_total_gross
    : 0;
  const eventsSum = summary
    ? isNet
      ? summary.events_total_net
      : summary.events_total_gross
    : 0;
  const paidToVendorSum = summary
    ? isNet
      ? summary.paid_to_vendor_net
      : summary.paid_to_vendor_gross
    : 0;
  const receivedFromVendorSum = summary
    ? isNet
      ? summary.received_from_vendor_net
      : summary.received_from_vendor_gross
    : 0;
  const currentBalance = summary
    ? isNet
      ? summary.balance_net
      : summary.balance_gross
    : 0;
  const currentBalanceMeta = formatBalanceText(currentBalance);

  return (
    <div className="space-y-3">
      {/* קלט נסתר להעלאה מהירה של חשבונית חסרה לשורת הוצאה */}
      <input
        ref={quickInvoiceUploadRef}
        type="file"
        accept="application/pdf,image/*"
        onChange={handleQuickExpenseFileUpload}
        className="hidden"
      />

      {/* פס בחירת ספק מתחשבן + פתיחת כרטיס חדש + מתג לפני/כולל מע״מ */}
      <div className="rounded-xl border border-border bg-card p-3 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {accounts.map((acc) => {
              const active = selected?.account.id === acc.id;
              const accBal = acc.summary
                ? isNet
                  ? acc.summary.balance_net
                  : acc.summary.balance_gross
                : 0;
              return (
                <button
                  key={acc.id}
                  type="button"
                  onClick={() => selectAccount(acc.id)}
                  className={`inline-flex h-9 items-center gap-2 rounded-lg border px-3 text-xs font-extrabold transition-all ${
                    active
                      ? "border-indigo-700 bg-indigo-700 text-white shadow-xs"
                      : "border-border bg-muted/35 text-foreground hover:border-indigo-300 hover:bg-indigo-50/40"
                  }`}
                >
                  <Scale className="size-3.5 shrink-0" />
                  <span>{acc.display_name}</span>
                  <span
                    className={`num rounded-full px-1.5 py-0.2 text-[10.5px] font-black ${
                      active
                        ? "bg-white/20 text-white"
                        : accBal < 0
                          ? "bg-rose-100 text-rose-900"
                          : accBal > 0
                            ? "bg-emerald-100 text-emerald-900"
                            : "bg-slate-200 text-slate-700"
                    }`}
                  >
                    {Math.abs(accBal) < 0.01
                      ? "₪0"
                      : accBal < 0
                        ? `חובה ${money(Math.abs(accBal))}`
                        : `זכות ${money(accBal)}`}
                  </span>
                </button>
              );
            })}

            <Button
              type="button"
              size="sm"
              variant={accounts.length === 0 ? "default" : "outline"}
              className="h-9 px-3 text-xs font-extrabold"
              onClick={() => {
                setEditingAccount(null);
                setAccountModalOpen(true);
              }}
            >
              <Plus className="size-3.5" /> תיק התחשבנות חדש
            </Button>
          </div>

          {/* מתג תצוגת סכומים: לפני מע״מ (ברירת מחדל) מול כולל מע״מ */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-border bg-muted/50 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setVatDisplay("net")}
                className={`rounded-md px-3 py-1 font-extrabold transition-colors ${
                  vatDisplay === "net"
                    ? "bg-slate-900 text-white shadow-2xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                לפני מע״מ
              </button>
              <button
                type="button"
                onClick={() => setVatDisplay("gross")}
                className={`rounded-md px-3 py-1 font-extrabold transition-colors ${
                  vatDisplay === "gross"
                    ? "bg-slate-900 text-white shadow-2xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                כולל מע״מ
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* מצב ריק לפני הקמת תיק ההתחשבנות הראשון */}
      {!selected ? (
        <div className="rounded-xl border border-border bg-card py-12 shadow-xs">
          <EmptyState
            icon={ArrowLeftRight}
            title="עדיין לא הוגדר תיק התחשבנות ספק / זכיין"
            description="פתח תיק התחשבנות (למשל עבור הזכיין במלון אדרת), קשר אותו לכרטיס הלקוח שלו ביומן ולשם הספק בהוצאות — והמערכת תבנה אוטומטית כרטסת מפורטת עם כל האירועים, הזמנות הציוד והמסמכים המצורפים."
            action={
              <Button
                type="button"
                onClick={() => {
                  setEditingAccount(null);
                  setAccountModalOpen(true);
                }}
              >
                <Plus className="size-4" /> הקם תיק התחשבנות ראשון (למשל: מלון אדרת)
              </Button>
            }
          />
        </div>
      ) : (
        <>
          {/* 4 קוביות סיכום הכרטסת */}
          <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
            <button
              type="button"
              onClick={() => setKindFilter((c) => (c === "equipment" ? "all" : "equipment"))}
              className={`flex flex-col justify-between rounded-xl border p-3 text-start transition-all ${
                kindFilter === "equipment"
                  ? "border-rose-600 bg-rose-50 ring-2 ring-rose-500/25"
                  : "border-rose-200/80 bg-card hover:bg-rose-50/40"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-rose-950">
                  הזמנות ציוד מהספק ({isNet ? "לפני מע״מ" : "כולל מע״מ"})
                </span>
                <Building2 className="size-4 text-rose-600" />
              </div>
              <p className="num mt-1 text-xl font-black text-rose-700">{money(equipmentSum)}</p>
              <p className="mt-1 text-[11px] font-semibold text-muted-foreground">
                לטובת הספק — נמשך מחלון ההוצאות וקבלני משנה
              </p>
            </button>

            <button
              type="button"
              onClick={() => setKindFilter((c) => (c === "event" ? "all" : "event"))}
              className={`flex flex-col justify-between rounded-xl border p-3 text-start transition-all ${
                kindFilter === "event"
                  ? "border-indigo-600 bg-indigo-50 ring-2 ring-indigo-500/25"
                  : "border-indigo-200/80 bg-card hover:bg-indigo-50/40"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-indigo-950">
                  ביצוע אירועים עבורו ({isNet ? "לפני מע״מ" : "כולל מע״מ"})
                </span>
                <CalendarDays className="size-4 text-indigo-600" />
              </div>
              <p className="num mt-1 text-xl font-black text-indigo-800">{money(eventsSum)}</p>
              <p className="mt-1 text-[11px] font-semibold text-muted-foreground">
                לטובתנו — נמשך אוטומטית מהיומן והצעות המחיר
              </p>
            </button>

            <button
              type="button"
              onClick={() => setKindFilter((c) => (c === "transfer" ? "all" : "transfer"))}
              className={`flex flex-col justify-between rounded-xl border p-3 text-start transition-all ${
                kindFilter === "transfer"
                  ? "border-emerald-600 bg-emerald-50 ring-2 ring-emerald-500/25"
                  : "border-emerald-200/80 bg-card hover:bg-emerald-50/40"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-emerald-950">
                  העברות כספיות לסגירת פערים
                </span>
                <Banknote className="size-4 text-emerald-600" />
              </div>
              <p className="num mt-1 text-xl font-black text-emerald-700">
                {money(paidToVendorSum)}
              </p>
              <p className="num mt-1 text-[11px] font-semibold text-muted-foreground">
                {receivedFromVendorSum > 0
                  ? `העברנו לו: ${money(paidToVendorSum)} · קיבלנו ממנו: ${money(receivedFromVendorSum)}`
                  : "תשלומים שהעברנו לספק על החשבון"}
              </p>
            </button>

            <div
              className={`flex flex-col justify-between rounded-xl border p-3 text-start ${
                Math.abs(currentBalance) < 0.01
                  ? "border-emerald-300 bg-emerald-50/70"
                  : currentBalance < 0
                    ? "border-rose-300 bg-rose-50/75"
                    : "border-emerald-300 bg-emerald-50/75"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-slate-900">
                  יתרה סופית בכרטסת ({isNet ? "לפני מע״מ" : "כולל מע״מ"})
                </span>
                <Scale className="size-4 text-slate-800" />
              </div>
              <p className={`num mt-1 text-xl font-black ${currentBalanceMeta.toneClass}`}>
                {currentBalanceMeta.label}
              </p>
              <div className="mt-1 flex items-center justify-between gap-2 text-[11px]">
                <span className="font-semibold text-muted-foreground">
                  {currentBalance < -0.01
                    ? "אנחנו חייבים לספק"
                    : currentBalance > 0.01
                      ? "הספק חייב לנו"
                      : "הכרטסת מאוזנת"}
                </span>
                {currentBalance < -0.01 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingManualRow(null);
                      setEntryDefaultType("payment_to_vendor");
                      setEntryDefaultAmount(String(Math.abs(currentBalance)));
                      setEntryModalOpen(true);
                    }}
                    className="rounded bg-rose-700 px-2 py-0.5 text-[10.5px] font-extrabold text-white hover:bg-rose-800"
                  >
                    רשום העברה לסגירה
                  </button>
                ) : null}
              </div>
            </div>
          </div>

          {/* סרגל כלים, קישורים ופעולות על הכרטסת */}
          <div className="rounded-xl border border-border bg-card p-3 shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute end-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="חיפוש אירוע, הזמנת ציוד, אסמכתא…"
                    className="h-8 w-52 pe-8 text-xs"
                  />
                </div>

                <select
                  aria-label="סינון לפי שנה"
                  value={yearFilter}
                  onChange={(e) => setYearFilter(e.target.value)}
                  className="h-8 rounded-lg border border-border bg-background px-2.5 text-xs font-bold text-foreground"
                >
                  <option value="all">כל השנים</option>
                  {availableYears.map((yr) => (
                    <option key={yr} value={yr}>
                      שנת {yr}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="סינון לפי סוג שורה"
                  value={kindFilter}
                  onChange={(e) =>
                    setKindFilter(
                      e.target.value as "all" | "equipment" | "event" | "transfer",
                    )
                  }
                  className="h-8 rounded-lg border border-border bg-background px-2.5 text-xs font-bold text-foreground"
                >
                  <option value="all">כל התנועות ({allRows.length})</option>
                  <option value="equipment">הזמנות ציוד מהספק בלבד</option>
                  <option value="event">ביצוע אירועים בלבד</option>
                  <option value="transfer">העברות ויתרות פתיחה</option>
                </select>

                {yearFilter !== "all" || kindFilter !== "all" || Boolean(search.trim()) ? (
                  <button
                    type="button"
                    onClick={() => {
                      setYearFilter("all");
                      setKindFilter("all");
                      setSearch("");
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 text-xs font-bold text-red-700 hover:bg-red-100"
                  >
                    <RotateCcw className="size-3" /> איפוס
                  </button>
                ) : null}

                {excludedRows.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setExcludedModalOpen(true)}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 text-xs font-bold text-amber-950 hover:bg-amber-100"
                  >
                    <EyeOff className="size-3.5" /> {excludedRows.length} שורות מוסתרות
                  </button>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 px-2.5 text-xs font-bold"
                  onClick={() => setLinkExpenseOpen(true)}
                  title="משיכת שורת הוצאה קיימת מחלון ההוצאות לכרטסת זו"
                >
                  <Link2 className="size-3.5 text-rose-700" /> משוך מחלון ההוצאות
                </Button>

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 px-2.5 text-xs font-bold"
                  onClick={printStatementCard}
                >
                  <Printer className="size-3.5" /> הדפסה / PDF
                </Button>

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 px-2.5 text-xs font-bold"
                  onClick={exportLedgerCsv}
                >
                  <Download className="size-3.5" /> CSV
                </Button>

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 px-2.5 text-xs font-bold"
                  onClick={() => {
                    setEditingAccount(selected.account);
                    setAccountModalOpen(true);
                  }}
                >
                  <Pencil className="size-3.5" /> הגדרות כרטיס
                </Button>

                <Button
                  type="button"
                  size="sm"
                  className="h-8 bg-indigo-700 px-3 text-xs font-extrabold text-white hover:bg-indigo-800"
                  onClick={() => {
                    setEditingManualRow(null);
                    setEntryDefaultType("payment_to_vendor");
                    setEntryDefaultAmount("");
                    setEntryModalOpen(true);
                  }}
                >
                  <Plus className="size-3.5" /> תנועה / העברה / יתרת פתיחה
                </Button>
              </div>
            </div>

            {/* פס מידע על החיבורים הפעילים של הכרטיס */}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-[11px] text-muted-foreground">
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-1 font-bold text-foreground">
                  <UserCheck className="size-3.5 text-indigo-600" />
                  לקוח מקושר ביומן:{" "}
                  <strong className="text-indigo-900">
                    {selected.account.client_name || "לא קושר (לחץ על הגדרות כרטיס)"}
                  </strong>
                </span>
                {selected.account.subcontractor_name ? (
                  <span>
                    · קבלן משנה מקושר: <strong>{selected.account.subcontractor_name}</strong>
                  </span>
                ) : null}
                {selected.account.vendor_aliases ? (
                  <span>· זיהוי בהוצאות: &quot;{selected.account.vendor_aliases}&quot;</span>
                ) : null}
              </div>

              <button
                type="button"
                onClick={() => setDeletingAccount(selected.account)}
                className="text-[11px] font-semibold text-muted-foreground hover:text-red-700"
              >
                מחיקת תיק התחשבנות
              </button>
            </div>
          </div>

          {/* טבלת הכרטסת המפורטת */}
          <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
            {!filteredRows.length ? (
              <div className="py-12">
                <EmptyState
                  icon={Scale}
                  title="אין תנועות להצגה בכרטסת זו"
                  description="ברגע שיופיעו אירועים של הלקוח המקושר ביומן או הזמנות ציוד שלו בחלון ההוצאות — הם יימשכו לכאן אוטומטית. ניתן גם להזין יתרת פתיחה או תנועה ידנית."
                  action={
                    <div className="flex flex-wrap justify-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setLinkExpenseOpen(true)}
                      >
                        <Link2 className="size-4" /> שייך הוצאה מחלון ההוצאות
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => {
                          setEditingManualRow(null);
                          setEntryDefaultType("equipment_order");
                          setEntryDefaultAmount("");
                          setEntryModalOpen(true);
                        }}
                      >
                        <Plus className="size-4" /> הוסף שורה / יתרת פתיחה
                      </Button>
                    </div>
                  }
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[1100px] border-separate border-spacing-0 text-xs">
                  <thead>
                    <tr className="bg-slate-900 text-[11.5px] font-extrabold text-white">
                      <th className="w-11 border-b-2 border-slate-800 px-2.5 py-2.5 text-center">#</th>
                      <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">תאריך</th>
                      <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">סוג ומקור</th>
                      <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">פירוט ההתחשבנות</th>
                      <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">
                        לטובת הספק — ציוד ({isNet ? "לפני מע״מ" : "כולל"})
                      </th>
                      <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">
                        לטובתנו — אירוע / העברה ({isNet ? "לפני מע״מ" : "כולל"})
                      </th>
                      <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">
                        יתרה מצטברת ({isNet ? "לפני מע״מ" : "כולל"})
                      </th>
                      <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">
                        מסמך מצורף (מהוצאות / יומן)
                      </th>
                      <th className="border-b-2 border-slate-800 px-3 py-2.5 text-center">פעולות</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRows.map((row, idx) => {
                      const vendorAmt = isNet ? row.vendor_credit_net : row.vendor_credit_gross;
                      const ourAmt = isNet ? row.our_credit_net : row.our_credit_gross;
                      const runningBal = isNet
                        ? row.running_balance_net
                        : row.running_balance_gross;
                      const balMeta = formatBalanceText(runningBal);
                      const isZeroAmountEvent =
                        row.source_kind === "event" && vendorAmt === 0 && ourAmt === 0;
                      const isBusy = rowBusyKey === row.row_key;

                      return (
                        <tr key={row.row_key} className="transition-colors hover:bg-muted/35">
                          <td className="num border-b border-border/70 px-2.5 py-2.5 text-center font-bold text-muted-foreground">
                            {row.line_number ?? idx + 1}
                          </td>

                          <td className="num whitespace-nowrap border-b border-border/70 px-3 py-2.5 font-extrabold text-foreground">
                            {dateShort(row.tx_date)}
                          </td>

                          <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5">
                            <span
                              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10.5px] font-extrabold ${sourceBadgeStyle(row)}`}
                            >
                              {row.source_badge}
                            </span>
                          </td>

                          <td className="max-w-[270px] border-b border-border/70 px-3 py-2.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {row.event_id ? (
                                <Link
                                  to="/events/$id"
                                  params={{ id: row.event_id }}
                                  className="font-extrabold text-indigo-950 underline decoration-indigo-300 underline-offset-2 hover:text-primary"
                                >
                                  {row.title}
                                </Link>
                              ) : (
                                <span className="font-extrabold text-foreground">{row.title}</span>
                              )}

                              {row.has_override ? (
                                <span className="rounded bg-amber-100 px-1.5 py-0.2 text-[10px] font-bold text-amber-900">
                                  סכום מותאם
                                </span>
                              ) : null}

                              {row.event_status === "שולם" ? (
                                <span className="rounded bg-emerald-100 px-1.5 py-0.2 text-[10px] font-bold text-emerald-900">
                                  שולם / קוזז
                                </span>
                              ) : null}
                            </div>

                            {row.subtitle ? (
                              <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                                {row.subtitle}
                              </p>
                            ) : null}

                            {row.notes ? (
                              <p className="mt-0.5 truncate text-[10.5px] text-slate-600">
                                הערה: {row.notes}
                              </p>
                            ) : null}

                            {isZeroAmountEvent ? (
                              <button
                                type="button"
                                onClick={() => setOverrideRowTarget(row)}
                                className="mt-1 inline-flex items-center gap-1 rounded bg-amber-100 px-2 py-0.5 text-[10.5px] font-extrabold text-amber-950 hover:bg-amber-200"
                              >
                                <AlertTriangle className="size-3 text-amber-700" />
                                לא הוזן מחיר באירוע — לחץ להזנת סכום
                              </button>
                            ) : null}
                          </td>

                          {/* לטובת הספק (הזמנת ציוד) */}
                          <td className="num whitespace-nowrap border-b border-border/70 px-3 py-2.5 font-black text-rose-700">
                            {vendorAmt > 0 ? money(vendorAmt) : <span className="font-normal text-muted-foreground">—</span>}
                          </td>

                          {/* לטובתנו (ביצוע אירוע / העברה לספק) */}
                          <td className="num whitespace-nowrap border-b border-border/70 px-3 py-2.5 font-black text-emerald-700">
                            {ourAmt > 0 ? money(ourAmt) : <span className="font-normal text-muted-foreground">—</span>}
                          </td>

                          {/* יתרה מצטברת */}
                          <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5">
                            <p className={`num text-xs font-black ${balMeta.toneClass}`}>
                              {Math.abs(runningBal) < 0.01 ? "₪0" : money(Math.abs(runningBal))}
                            </p>
                            <p className="text-[10px] font-bold text-muted-foreground">
                              {balMeta.shortTag}
                            </p>
                          </td>

                          {/* מסמכים מצורפים שנמשכו אוטומטית */}
                          <td className="border-b border-border/70 px-3 py-2.5">
                            <div className="flex flex-wrap items-center gap-1">
                              {row.documents.map((doc) =>
                                doc.kind === "quote" && row.quote_id ? (
                                  <Link
                                    key={doc.id}
                                    to="/quotes/$id/print"
                                    params={{ id: row.quote_id }}
                                    className="inline-flex h-7 items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 text-[10.5px] font-extrabold text-indigo-900 hover:bg-indigo-100"
                                    title="פתיחת מסמך הצעת המחיר"
                                  >
                                    <FileText className="size-3" />
                                    <span>{doc.label}</span>
                                  </Link>
                                ) : (
                                  <button
                                    key={doc.id}
                                    type="button"
                                    onClick={() => handleDocChipClick(doc)}
                                    className="inline-flex h-7 items-center gap-1 rounded-md border border-emerald-300 bg-emerald-50 px-2 text-[10.5px] font-extrabold text-emerald-900 hover:bg-emerald-100"
                                  >
                                    <Eye className="size-3 text-emerald-700" />
                                    <span>{doc.label}</span>
                                  </button>
                                ),
                              )}

                              {row.documents.length === 0 && row.expense_id ? (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => {
                                    setQuickUploadExpenseId(row.expense_id);
                                    quickInvoiceUploadRef.current?.click();
                                  }}
                                  className="inline-flex h-7 items-center gap-1 rounded-md border border-dashed border-rose-300 bg-rose-50/70 px-2 text-[10.5px] font-bold text-rose-900 hover:bg-rose-100"
                                >
                                  <Upload className="size-3" /> צרף חשבונית
                                </button>
                              ) : null}

                              {row.documents.length === 0 && !row.expense_id ? (
                                <span className="text-[11px] text-muted-foreground">
                                  {row.reference_number ? `אסמכתא: ${row.reference_number}` : "ללא מסמך"}
                                </span>
                              ) : null}
                            </div>
                          </td>

                          {/* פעולות בשורה */}
                          <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 text-center">
                            <div className="inline-flex items-center gap-1">
                              {row.can_edit_manual ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingManualRow(row);
                                      setEntryModalOpen(true);
                                    }}
                                    title="עריכת תנועה"
                                    className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                                  >
                                    <Pencil className="size-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setDeletingManualRow(row)}
                                    title="מחיקת תנועה"
                                    className="rounded-md p-1.5 text-muted-foreground hover:bg-red-50 hover:text-red-700"
                                  >
                                    <Trash2 className="size-3.5" />
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => setOverrideRowTarget(row)}
                                    title="התאמת סכום מוסכם להתחשבנות / הערה לשורה"
                                    className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                                  >
                                    <Pencil className="size-3.5" />
                                  </button>

                                  {row.source_kind === "event" &&
                                  row.event_id &&
                                  row.event_status !== "שולם" ? (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => void handleMarkEventOffsetPaid(row)}
                                      title="סמן את האירוע כ״שולם״ (קוזז בהתחשבנות ספק)"
                                      className="rounded-md p-1.5 text-emerald-700 hover:bg-emerald-50"
                                    >
                                      <CheckCircle2 className="size-3.5" />
                                    </button>
                                  ) : null}

                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleExcludeOrRestoreRow(row, false)}
                                    title="הסתר שורה זו מהכרטסת (ללא מחיקת האירוע או ההוצאה)"
                                    className="rounded-md p-1.5 text-muted-foreground hover:bg-amber-50 hover:text-amber-900"
                                  >
                                    <EyeOff className="size-3.5" />
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>

                  {/* שורת סיכום תחתונה של הכרטסת */}
                  <tfoot>
                    <tr className="bg-slate-100 text-xs font-black text-slate-900">
                      <td colSpan={4} className="border-t-2 border-slate-300 px-3 py-2.5 text-start">
                        סיכום כרטסת ({selected.account.display_name}) — בסיס:{" "}
                        {isNet ? "לפני מע״מ" : "כולל מע״מ"}
                      </td>
                      <td className="num border-t-2 border-slate-300 px-3 py-2.5 text-rose-700">
                        {money(equipmentSum + receivedFromVendorSum)}
                      </td>
                      <td className="num border-t-2 border-slate-300 px-3 py-2.5 text-emerald-700">
                        {money(eventsSum + paidToVendorSum)}
                      </td>
                      <td
                        colSpan={3}
                        className={`num border-t-2 border-slate-300 px-3 py-2.5 ${currentBalanceMeta.toneClass}`}
                      >
                        יתרה סופית: {currentBalanceMeta.label}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* חלון יצירה / עריכת תיק ספק מתחשבן */}
      <ReconciliationAccountDialog
        open={accountModalOpen}
        onOpenChange={setAccountModalOpen}
        account={editingAccount}
        clients={clients}
        subcontractors={subcontractors}
        onSaved={(newId) => {
          if (newId) selectAccount(newId);
          refreshReconciliation();
        }}
      />

      {/* חלון הוספת תנועה / העברה בנקאית / הזמנת ציוד / יתרת פתיחה */}
      {selected ? (
        <ManualReconciliationEntryDialog
          open={entryModalOpen}
          onOpenChange={setEntryModalOpen}
          account={selected.account}
          editingRow={editingManualRow}
          defaultType={entryDefaultType}
          defaultAmount={entryDefaultAmount}
          onSaved={refreshReconciliation}
        />
      ) : null}

      {/* חלון שיוך הוצאה קיימת מחלון ההוצאות לכרטסת */}
      {selected ? (
        <LinkExistingExpenseDialog
          open={linkExpenseOpen}
          onOpenChange={setLinkExpenseOpen}
          account={selected.account}
          unlinkedExpenses={unlinkedExpenses}
          onLinked={refreshReconciliation}
        />
      ) : null}

      {/* חלון התאמת סכום מוסכם לשורה שנמשכה אוטומטית */}
      {selected ? (
        <OverrideRowAmountDialog
          account={selected.account}
          row={overrideRowTarget}
          onOpenChange={(v) => {
            if (!v) setOverrideRowTarget(null);
          }}
          onSaved={refreshReconciliation}
        />
      ) : null}

      {/* חלון שחזור שורות מוסתרות */}
      <Dialog
        open={excludedModalOpen}
        onOpenChange={setExcludedModalOpen}
        title={`שורות שהוסתרו מהכרטסת (${excludedRows.length})`}
        description="לחיצה על שחזר תחזיר את האירוע או ההוצאה לחישוב היתרה של כרטסת זו"
        footer={
          <div className="flex justify-end">
            <Button type="button" variant="outline" onClick={() => setExcludedModalOpen(false)}>
              סגירה
            </Button>
          </div>
        }
      >
        <div className="max-h-[55vh] divide-y divide-border overflow-y-auto">
          {excludedRows.map((r) => (
            <div key={r.row_key} className="flex items-center justify-between gap-2 py-2.5 text-xs">
              <div>
                <p className="font-bold text-foreground">
                  {dateShort(r.tx_date)} · {r.title}
                </p>
                <p className="text-muted-foreground">{r.source_badge}</p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void handleExcludeOrRestoreRow(r, true)}
              >
                <RotateCcw className="size-3.5" /> שחזר לכרטסת
              </Button>
            </div>
          ))}
        </div>
      </Dialog>

      {/* חלון צפייה מקדימה במסמכים שנמשכו מהוצאות / אירועים / העברות */}
      <DocumentPreviewDialog
        target={previewDocTarget}
        onOpenChange={(v) => {
          if (!v) setPreviewDocTarget(null);
        }}
      />

      <ConfirmDialog
        open={Boolean(deletingManualRow)}
        onOpenChange={(v) => {
          if (!v) setDeletingManualRow(null);
        }}
        title="למחוק את התנועה מהכרטסת?"
        description={deletingManualRow ? deletingManualRow.title : ""}
        confirmLabel="מחק תנועה"
        onConfirm={() => void confirmDeleteManualEntry()}
      />

      <ConfirmDialog
        open={Boolean(deletingAccount)}
        onOpenChange={(v) => {
          if (!v) setDeletingAccount(null);
        }}
        title="למחוק את תיק ההתחשבנות?"
        description="האירועים ביומן וההוצאות בחלון ההוצאות לא יימחקו — רק תיק הכרטסת והתנועות הידניות שבו יוסרו."
        confirmLabel="מחק כרטסת"
        onConfirm={() => void confirmDeleteAccount()}
      />
    </div>
  );
}

function ReconciliationAccountDialog({
  open,
  onOpenChange,
  account,
  clients,
  subcontractors,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  account: ReconciliationAccount | null;
  clients: Client[];
  subcontractors: SubcontractorOption[];
  onSaved: (id: string) => void;
}) {
  const [displayName, setDisplayName] = useState("");
  const [clientId, setClientId] = useState("");
  const [subcontractorId, setSubcontractorId] = useState("");
  const [vendorAliases, setVendorAliases] = useState("");
  const [taxId, setTaxId] = useState("");
  const [contactName, setContactName] = useState("");
  const [phone, setPhone] = useState("");
  const [eventIncludesVat, setEventIncludesVat] = useState(false);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (account) {
      setDisplayName(account.display_name);
      setClientId(account.client_id ?? "");
      setSubcontractorId(account.subcontractor_id ?? "");
      setVendorAliases(account.vendor_aliases ?? "");
      setTaxId(account.tax_id ?? "");
      setContactName(account.contact_name ?? "");
      setPhone(account.phone ?? "");
      setEventIncludesVat(Boolean(account.event_amount_includes_vat));
      setNotes(account.notes ?? "");
    } else {
      setDisplayName("");
      setClientId("");
      setSubcontractorId("");
      setVendorAliases("");
      setTaxId("");
      setContactName("");
      setPhone("");
      setEventIncludesVat(false);
      setNotes("");
    }
  }, [open, account]);

  function handleSelectClient(nextClientId: string) {
    setClientId(nextClientId);
    const cl = clients.find((c) => c.id === nextClientId);
    if (!cl) return;
    if (!displayName.trim()) setDisplayName(cl.name);
    if (!taxId.trim() && cl.tax_id) setTaxId(cl.tax_id);
    if (!contactName.trim() && cl.contact_name) setContactName(cl.contact_name);
    if (!phone.trim() && cl.phone) setPhone(cl.phone);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!displayName.trim()) {
      setError("נא להזין שם לתיק ההתחשבנות (למשל: מלון אדרת — זכיין)");
      return;
    }

    setBusy(true);
    const res = await authedExpensesFetch("/api/accounting/reconciliations/accounts", {
      method: "POST",
      body: JSON.stringify({
        id: account?.id,
        display_name: displayName.trim(),
        client_id: clientId || null,
        subcontractor_id: subcontractorId || null,
        vendor_aliases: vendorAliases.trim(),
        tax_id: taxId.trim(),
        contact_name: contactName.trim(),
        phone: phone.trim(),
        event_amount_includes_vat: eventIncludesVat,
        notes: notes.trim(),
      }),
    });
    const data = await res.json().catch(() => null);
    setBusy(false);

    if (!res.ok || !data?.ok) {
      setError(data?.message || "שמירת תיק ההתחשבנות נכשלה");
      return;
    }

    toast.success(account ? "הגדרות הכרטסת עודכנו" : "תיק ההתחשבנות הוקם בהצלחה");
    onSaved(String(data.id || account?.id || ""));
    onOpenChange(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={account ? "הגדרות כרטיס התחשבנות" : "הקמת תיק התחשבנות ספק / זכיין"}
      description="קישור חד-פעמי של כרטיס הלקוח (מהיומן) ושם הספק (מחלון ההוצאות) לאיחוד אוטומטי של כל השורות והמסמכים"
      size="lg"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            ביטול
          </Button>
          <Button type="submit" form="recon-account-form" disabled={busy}>
            {busy ? "שומר…" : "שמירת כרטיס התחשבנות"}
          </Button>
        </div>
      }
    >
      <form id="recon-account-form" onSubmit={handleSave} className="space-y-3.5">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="קישור לכרטיס לקוח ביומן (למשיכת אירועים) *"
            htmlFor="ra-client"
            hint="כל אירוע של לקוח זה יימשך אוטומטית לכרטסת"
          >
            <Select
              id="ra-client"
              value={clientId}
              onChange={(e) => handleSelectClient(e.target.value)}
            >
              <option value="">— בחר כרטיס לקוח מהרשימה —</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} {c.company ? `(${c.company})` : ""}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="שם תצוגה בכרטסת *" htmlFor="ra-name">
            <Input
              id="ra-name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="לדוגמה: מלון אדרת — זכיין"
              className="h-10 font-bold"
            />
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="קישור לקבלן משנה במאגר (אופציונלי)"
            htmlFor="ra-sub"
            hint="אם הזכיין מופיע גם במאגר קבלני המשנה"
          >
            <Select
              id="ra-sub"
              value={subcontractorId}
              onChange={(e) => setSubcontractorId(e.target.value)}
            >
              <option value="">— ללא קבלן משנה מקושר —</option>
              {subcontractors.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} {s.specialty ? `(${s.specialty})` : ""}
                </option>
              ))}
            </Select>
          </Field>

          <Field
            label="שמות נוספים לזיהוי בחלון ההוצאות (מופרדים בפסיק)"
            htmlFor="ra-aliases"
            hint="למשיכה אוטומטית של חשבוניות ציוד מחלון ההוצאות"
          >
            <Input
              id="ra-aliases"
              value={vendorAliases}
              onChange={(e) => setVendorAliases(e.target.value)}
              placeholder="לדוגמה: מלון אדרת, אדרת הגברה"
              className="h-10"
            />
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="ח.פ. / ע.מ. של הספק" htmlFor="ra-tax">
            <Input
              id="ra-tax"
              dir="ltr"
              value={taxId}
              onChange={(e) => setTaxId(e.target.value)}
              className="num h-10"
            />
          </Field>
          <Field label="איש קשר" htmlFor="ra-contact">
            <Input
              id="ra-contact"
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
              className="h-10"
            />
          </Field>
          <Field label="טלפון" htmlFor="ra-phone">
            <Input
              id="ra-phone"
              dir="ltr"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="num h-10"
            />
          </Field>
        </div>

        <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs font-bold text-foreground">
          <input
            type="checkbox"
            checked={eventIncludesVat}
            onChange={(e) => setEventIncludesVat(e.target.checked)}
            className="size-4 rounded accent-indigo-600"
          />
          <span>
            באירועים ביומן שאין להם הצעת מחיר — שדה &quot;סכום האירוע&quot; מוזן כולל מע״מ (כבוי = הסכום ביומן הוא לפני מע״מ)
          </span>
        </label>

        <Field label="הערות והסכמות קבועות מול הספק" htmlFor="ra-notes">
          <Textarea
            id="ra-notes"
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="פרטי חשבון בנק להעברות, סיכומי מחירים קבועים…"
          />
        </Field>

        {error ? (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

function ManualReconciliationEntryDialog({
  open,
  onOpenChange,
  account,
  editingRow,
  defaultType,
  defaultAmount,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  account: ReconciliationAccount;
  editingRow: ReconciliationLedgerRow | null;
  defaultType: ManualReconciliationEntryType;
  defaultAmount: string;
  onSaved: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [entryType, setEntryType] = useState<ManualReconciliationEntryType>("payment_to_vendor");
  const [entryDate, setEntryDate] = useState(todayISO());
  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("");
  const [inputMode, setInputMode] = useState<"net" | "gross" | "exempt">("net");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("העברה בנקאית");
  const [alsoRecordInExpenses, setAlsoRecordInExpenses] = useState(true);
  const [notes, setNotes] = useState("");
  const [pendingFile, setPendingFile] = useState<{
    file_name: string;
    mime: string;
    data_url: string;
  } | null>(null);
  const [fileBusy, setFileBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setPendingFile(null);

    if (editingRow) {
      const et = (editingRow.entry_type as ManualReconciliationEntryType) || "payment_to_vendor";
      setEntryType(et);
      setEntryDate(editingRow.tx_date || todayISO());
      setTitle(editingRow.title);
      const netVal =
        editingRow.direction === "vendor_credit"
          ? editingRow.vendor_credit_net
          : editingRow.our_credit_net;
      setAmount(String(netVal || ""));
      setInputMode(editingRow.vat_mode === "exempt" ? "exempt" : "net");
      setReferenceNumber(editingRow.reference_number ?? "");
      setPaymentMethod("העברה בנקאית");
      setAlsoRecordInExpenses(false);
      setNotes(editingRow.notes ?? "");
    } else {
      const opt =
        MANUAL_ENTRY_TYPE_OPTIONS.find((o) => o.value === defaultType) ??
        MANUAL_ENTRY_TYPE_OPTIONS[0];
      setEntryType(opt.value);
      setEntryDate(todayISO());
      setTitle(
        opt.value === "payment_to_vendor"
          ? "העברה בנקאית לספק על החשבון"
          : opt.value === "opening_vendor_credit" || opt.value === "opening_our_credit"
            ? "יתרת פתיחה להתחשבנות"
            : "",
      );
      setAmount(defaultAmount || "");
      setInputMode(opt.defaultInputMode);
      setReferenceNumber("");
      setPaymentMethod("העברה בנקאית");
      setAlsoRecordInExpenses(true);
      setNotes("");
    }
  }, [open, editingRow, defaultType, defaultAmount]);

  const currentTypeMeta =
    MANUAL_ENTRY_TYPE_OPTIONS.find((o) => o.value === entryType) ??
    MANUAL_ENTRY_TYPE_OPTIONS[0];

  async function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setFileBusy(true);
    const prepared = await prepareExpenseFilePayload(file);
    setFileBusy(false);
    if ("error" in prepared) {
      toast.error(prepared.error);
      return;
    }
    setPendingFile(prepared);
    toast.success(`המסמך "${prepared.file_name}" צורף`);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const numAmt = Number(amount);
    if (!title.trim()) {
      setError("נא להזין פירוט לשורה");
      return;
    }
    if (!Number.isFinite(numAmt) || numAmt <= 0) {
      setError("נא להזין סכום גדול מאפס");
      return;
    }

    setBusy(true);
    const res = await authedExpensesFetch("/api/accounting/reconciliations/entries", {
      method: "POST",
      body: JSON.stringify({
        id: editingRow?.source_id,
        account_id: account.id,
        entry_type: entryType,
        entry_date: entryDate,
        title: title.trim(),
        amount: numAmt,
        input_mode: inputMode,
        vat_rate: account.default_vat_rate || 18,
        reference_number: referenceNumber.trim(),
        payment_method:
          entryType === "payment_to_vendor" || entryType === "payment_from_vendor"
            ? paymentMethod
            : "",
        also_record_in_expenses:
          !editingRow && entryType === "equipment_order" && alsoRecordInExpenses,
        notes: notes.trim(),
        ...(pendingFile ? { file: pendingFile } : {}),
      }),
    });
    const data = await res.json().catch(() => null);
    setBusy(false);

    if (!res.ok || !data?.ok) {
      setError(data?.message || "שמירת התנועה נכשלה");
      return;
    }

    toast.success(editingRow ? "השורה עודכנה בכרטסת" : "השורה נוספה לכרטסת ההתחשבנות");
    notifyDataChanged("finance");
    onSaved();
    onOpenChange(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!busy && !fileBusy) onOpenChange(v);
      }}
      title={
        editingRow
          ? "עריכת תנועה בכרטסת"
          : `הוספת תנועה לכרטסת — ${account.display_name}`
      }
      description={currentTypeMeta.directionHint}
      size="lg"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            ביטול
          </Button>
          <Button type="submit" form="manual-recon-entry-form" disabled={busy || fileBusy}>
            {busy ? "שומר…" : "שמור בכרטסת"}
          </Button>
        </div>
      }
    >
      <form id="manual-recon-entry-form" onSubmit={handleSave} className="space-y-3.5">
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <Field label="סוג התנועה *" htmlFor="mre-type">
              <Select
                id="mre-type"
                value={entryType}
                onChange={(e) => {
                  const next = e.target.value as ManualReconciliationEntryType;
                  setEntryType(next);
                  const opt = MANUAL_ENTRY_TYPE_OPTIONS.find((o) => o.value === next);
                  if (opt) setInputMode(opt.defaultInputMode);
                }}
              >
                {MANUAL_ENTRY_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          <Field label="תאריך *" htmlFor="mre-date">
            <Input
              id="mre-date"
              type="date"
              value={entryDate}
              onChange={(e) => setEntryDate(e.target.value)}
              className="h-10"
            />
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <Field label="פירוט השורה בכרטסת *" htmlFor="mre-title">
              <Input
                id="mre-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="לדוגמה: הזמנת ציוד תאורה / העברה לסגירת יתרה"
                className="h-10 font-bold"
              />
            </Field>
          </div>

          <Field label="מס׳ חשבונית / אסמכתא" htmlFor="mre-ref">
            <Input
              id="mre-ref"
              value={referenceNumber}
              onChange={(e) => setReferenceNumber(e.target.value)}
              placeholder="אופציונלי"
              className="num h-10"
            />
          </Field>
        </div>

        <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2">
          <Field label="סכום (₪) *" htmlFor="mre-amt">
            <Input
              id="mre-amt"
              type="number"
              min="0"
              step="any"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
              className="num h-10 bg-white text-base font-black"
            />
          </Field>

          <Field label="הסכום שהזנת הוא" htmlFor="mre-mode">
            <Select
              id="mre-mode"
              value={inputMode}
              onChange={(e) => setInputMode(e.target.value as "net" | "gross" | "exempt")}
              className="bg-white"
            >
              <option value="net">לפני מע״מ (ברירת מחדל)</option>
              <option value="gross">כולל מע״מ (יחולץ 18% מע״מ אוטומטית)</option>
              <option value="exempt">ללא מע״מ / סכום נטו זהה</option>
            </Select>
          </Field>
        </div>

        {!editingRow && entryType === "equipment_order" ? (
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-2 text-xs font-extrabold text-indigo-950">
            <input
              type="checkbox"
              checked={alsoRecordInExpenses}
              onChange={(e) => setAlsoRecordInExpenses(e.target.checked)}
              className="size-4 rounded accent-indigo-600"
            />
            <span>
              רשום הזמנת ציוד זו במקביל גם ביומן ההוצאות הכללי (ללא הקלדה כפולה)
            </span>
          </label>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,image/*"
              onChange={onPickFile}
              className="hidden"
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={fileBusy}
              onClick={() => fileInputRef.current?.click()}
            >
              {fileBusy ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Paperclip className="size-4 text-indigo-700" />
              )}
              {pendingFile
                ? `נבחר: ${pendingFile.file_name}`
                : "צרף מסמך / חשבונית / אישור העברה (PDF או תמונה)"}
            </Button>
          </div>
        </div>

        <Field label="הערה (אופציונלי)" htmlFor="mre-notes">
          <Textarea
            id="mre-notes"
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </Field>

        {error ? (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

function LinkExistingExpenseDialog({
  open,
  onOpenChange,
  account,
  unlinkedExpenses,
  onLinked,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  account: ReconciliationAccount;
  unlinkedExpenses: UnlinkedExpenseOption[];
  onLinked: () => void;
}) {
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return unlinkedExpenses.slice(0, 40);
    return unlinkedExpenses.filter((e) =>
      `${e.vendor_name} ${e.description ?? ""} ${e.invoice_number ?? ""}`
        .toLowerCase()
        .includes(q),
    );
  }, [unlinkedExpenses, query]);

  async function linkExpense(expenseId: string) {
    setBusyId(expenseId);
    const res = await authedExpensesFetch("/api/accounting/reconciliations/link-expense", {
      method: "POST",
      body: JSON.stringify({
        expense_id: expenseId,
        account_id: account.id,
      }),
    });
    setBusyId(null);
    if (!res.ok) {
      toast.error("שיוך ההוצאה נכשל");
      return;
    }
    toast.success("ההוצאה והמסמך שלה צורפו לכרטסת ההתחשבנות");
    onLinked();
    onOpenChange(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`משיכת הוצאה קיימת לכרטסת — ${account.display_name}`}
      description="בחר הוצאה מחלון ההוצאות כדי לצרף אותה ואת קובץ החשבונית שלה לכרטסת זו"
      size="lg"
      footer={
        <div className="flex justify-end">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            סגירה
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="חפש לפי שם ספק, פירוט או מס׳ חשבונית…"
          className="h-9 text-xs"
        />
        <div className="max-h-[55vh] divide-y divide-border overflow-y-auto">
          {!filtered.length ? (
            <p className="py-8 text-center text-xs text-muted-foreground">
              לא נמצאו הוצאות נוספות לשיוך.
            </p>
          ) : (
            filtered.map((ex) => (
              <div
                key={ex.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
              >
                <div>
                  <p className="font-extrabold text-foreground">
                    {dateShort(ex.expense_date)} · {ex.vendor_name}
                    {ex.has_invoice_file ? (
                      <span className="ms-1.5 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                        📄 כולל מסמך
                      </span>
                    ) : null}
                  </p>
                  {ex.description ? (
                    <p className="text-muted-foreground">{ex.description}</p>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  <span className="num font-black text-rose-700">
                    {money(ex.amount_net)} לפני מע״מ
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    disabled={busyId === ex.id}
                    onClick={() => void linkExpense(ex.id)}
                    className="h-7 text-xs"
                  >
                    שייך לכרטסת
                  </Button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </Dialog>
  );
}

function OverrideRowAmountDialog({
  account,
  row,
  onOpenChange,
  onSaved,
}: {
  account: ReconciliationAccount;
  row: ReconciliationLedgerRow | null;
  onOpenChange: (v: boolean) => void;
  onSaved: () => void;
}) {
  const [amountNet, setAmountNet] = useState("");
  const [customNote, setCustomNote] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!row) return;
    const net =
      row.direction === "vendor_credit" ? row.vendor_credit_net : row.our_credit_net;
    setAmountNet(net > 0 ? String(net) : "");
    setCustomNote(row.notes ?? "");
  }, [row]);

  async function saveOverride(clear = false) {
    if (!row) return;
    setBusy(true);
    const res = await authedExpensesFetch("/api/accounting/reconciliations/override-row", {
      method: "POST",
      body: JSON.stringify({
        account_id: account.id,
        source_kind: row.source_kind,
        source_id: row.source_id,
        amount_net: Number(amountNet) || 0,
        vat_rate: account.default_vat_rate || 18,
        custom_note: customNote.trim(),
        sync_event_amount: row.source_kind === "event",
        clear,
      }),
    });
    setBusy(false);
    if (!res.ok) {
      toast.error("עדכון השורה נכשל");
      return;
    }
    toast.success(clear ? "הסכום הוחזר למקור" : "סכום ההתחשבנות בשורה עודכן");
    onSaved();
    onOpenChange(false);
  }

  return (
    <Dialog
      open={Boolean(row)}
      onOpenChange={onOpenChange}
      title={row ? `עדכון סכום התחשבנות — ${row.title}` : "עדכון שורה"}
      description="מאפשר לקבוע סכום מוסכם לפני מע״מ עבור שורה זו בכרטסת"
      footer={
        <div className="flex justify-between gap-2">
          {row?.has_override ? (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void saveOverride(true)}
            >
              איפוס לסכום המקורי
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              ביטול
            </Button>
            <Button type="button" disabled={busy} onClick={() => void saveOverride(false)}>
              {busy ? "שומר…" : "שמור סכום"}
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-3">
        <Field label="סכום מוסכם לפני מע״מ (₪)" htmlFor="ovr-net">
          <Input
            id="ovr-net"
            type="number"
            min="0"
            step="any"
            inputMode="decimal"
            value={amountNet}
            onChange={(e) => setAmountNet(e.target.value)}
            className="num h-10 text-base font-black"
          />
        </Field>
        <Field label="הערה לשורה בכרטסת" htmlFor="ovr-note">
          <Input
            id="ovr-note"
            value={customNote}
            onChange={(e) => setCustomNote(e.target.value)}
            placeholder="לדוגמה: מחיר מוסכם לזכיין אדרת"
            className="h-10"
          />
        </Field>
      </div>
    </Dialog>
  );
}

function DocumentPreviewDialog({
  target,
  onOpenChange,
}: {
  target: {
    title: string;
    fetchUrl: string | null;
    directDataUrl?: string | null;
  } | null;
  onOpenChange: (v: boolean) => void;
}) {
  const filesQ = useQuery({
    queryKey: ["recon_doc_preview", target?.fetchUrl],
    enabled: Boolean(target?.fetchUrl),
    queryFn: async () => {
      const res = await authedExpensesFetch(target!.fetchUrl!);
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        throw new Error(data?.message || "שגיאה בטעינת המסמך");
      }
      return (data.files ?? []) as PreviewFileItem[];
    },
  });

  const files: PreviewFileItem[] = target?.directDataUrl
    ? [
        {
          id: "direct",
          file_name: target.title || "document",
          mime: target.directDataUrl.startsWith("data:application/pdf")
            ? "application/pdf"
            : "image/jpeg",
          data_url: target.directDataUrl,
        },
      ]
    : (filesQ.data ?? []);

  return (
    <Dialog
      open={Boolean(target)}
      onOpenChange={onOpenChange}
      title={target?.title || "צפייה במסמך מצורף"}
      size="lg"
      footer={
        <div className="flex justify-end">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            סגירה
          </Button>
        </div>
      }
    >
      {filesQ.isLoading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> טוען מסמך…
        </div>
      ) : files.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">
          לא נמצא קובץ מצורף לתצוגה.
        </p>
      ) : (
        <div className="max-h-[68vh] space-y-4 overflow-y-auto pe-1">
          {files.map((f) => (
            <div key={f.id} className="space-y-2 rounded-xl border border-border bg-muted/20 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-foreground">
                  <FileCheck2 className="size-4 text-emerald-600" />
                  {f.file_name}
                </span>
                <Button asChild size="sm" variant="outline" className="h-7 text-xs">
                  <a href={f.data_url} download={f.file_name}>
                    <Download className="size-3.5" /> הורד קובץ
                  </a>
                </Button>
              </div>
              {f.mime.includes("pdf") ? (
                <iframe
                  src={f.data_url}
                  title={f.file_name}
                  className="h-[460px] w-full rounded-lg border border-border bg-white"
                />
              ) : (
                <img
                  src={f.data_url}
                  alt={f.file_name}
                  className="mx-auto max-h-[460px] w-auto rounded-lg object-contain"
                />
              )}
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}
// END OF FILE - src/components/finance/vendor-reconciliation-panel.tsx
