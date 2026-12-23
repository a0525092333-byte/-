import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  Briefcase,
  Building2,
  CalendarDays,
  Car,
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileCheck2,
  FileText,
  Loader2,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  TrendingDown,
  Upload,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { dataApiToken } from "@/integrations/neon/client";
import { notifyDataChanged } from "@/lib/data-events";
import { dateShort, money, num, todayISO } from "@/lib/format";
import { EmptyState } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Select, Textarea } from "@/components/ui/controls";
import { ConfirmDialog, Dialog } from "@/components/ui/overlay";
import type { CrewMember, EventRow } from "@/lib/types";

export type ExpenseCostGroup = "event_direct" | "payroll" | "overhead" | "capex";
export type ExpenseVatMode = "standard" | "exempt" | "custom";
export type ExpensePaymentMethod =
  | "bank_transfer"
  | "credit_card"
  | "bit_paybox"
  | "check"
  | "direct_debit"
  | "cash"
  | "other";
export type ExpensePaymentStatus = "paid" | "pending" | "scheduled";

export type AccountingExpenseRow = {
  id: string;
  expense_date: string;
  charge_date: string;
  vendor_name: string;
  vendor_tax_id: string | null;
  description: string | null;
  cost_group: ExpenseCostGroup;
  category: string;
  subcategory: string | null;
  vat_mode: ExpenseVatMode;
  vat_rate: number;
  amount_net: number;
  vat_amount: number;
  amount_gross: number;
  payment_method: ExpensePaymentMethod;
  payment_ref: string | null;
  invoice_number: string | null;
  payment_status: ExpensePaymentStatus;
  has_invoice_file: boolean;
  requires_invoice: boolean;
  bank_reconciled: boolean;
  bank_statement_ref: string | null;
  sent_to_cpa: boolean;
  event_id: string | null;
  vehicle_id: string | null;
  crew_member_id: string | null;
  user_id: string | null;
  subcontractor_assignment_id: string | null;
  payroll_month: string | null;
  source_type: string;
  notes: string | null;
  created_by_name: string | null;
  created_at: string;
  event_title: string | null;
  event_venue: string | null;
  event_date: string | null;
  vehicle_name: string | null;
  files_count: number;
};

export type AccountingExpenseRule = {
  id: string;
  keyword: string;
  vendor_display: string | null;
  cost_group: ExpenseCostGroup;
  category: string;
  subcategory: string | null;
  vat_mode: ExpenseVatMode;
  requires_invoice: boolean;
  default_vehicle_id: string | null;
  is_active: boolean;
};

export type AccountingVehicleOption = {
  id: string;
  name: string;
  vehicle_type: string;
  is_active: boolean;
};

type ExpenseAttachedFileRow = {
  id: string;
  expense_id: string;
  file_name: string;
  mime: string;
  size_bytes: number;
  data_url: string;
  uploaded_by_name: string | null;
  created_at: string;
};

type ParsedInvoiceFields = {
  vendor_name?: string;
  vendor_tax_id?: string;
  invoice_number?: string;
  expense_date?: string;
  charge_date?: string;
  amount_gross?: number;
  amount_net?: number;
  vat_amount?: number;
  vat_rate?: number;
  vat_mode?: ExpenseVatMode;
  category?: string;
  subcategory?: string;
  cost_group?: ExpenseCostGroup;
  payment_method?: ExpensePaymentMethod;
  payment_ref?: string;
  vehicle_id?: string;
  requires_invoice?: boolean;
  description?: string;
};

type DuplicateExpenseNotice = {
  id: string;
  vendor_name: string;
  expense_date: string;
  amount_gross: number;
  invoice_number: string;
};

export type ExpenseCategoryDef = {
  key: string;
  label: string;
  defaultCostGroup: ExpenseCostGroup;
  defaultVatMode: ExpenseVatMode;
  subcategories: string[];
};

export const EXPENSE_CATEGORIES_TREE: ExpenseCategoryDef[] = [
  {
    key: "subcontractors",
    label: "קבלני משנה והפקה",
    defaultCostGroup: "event_direct",
    defaultVatMode: "standard",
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
    label: "עובדים וצוות",
    defaultCostGroup: "payroll",
    defaultVatMode: "exempt",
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
    label: "רכבים והובלה",
    defaultCostGroup: "overhead",
    defaultVatMode: "standard",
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
    label: "אוכל ואש״ל",
    defaultCostGroup: "overhead",
    defaultVatMode: "standard",
    subcategories: [
      "ארוחות צוות ואש״ל",
      "אוכל לצוות בהקמה/אירוע",
      "כיבוד ושתייה למחסן/משרד",
      "פגישות לקוחות",
    ],
  },
  {
    key: "warehouse_office",
    label: "מחסן ומשרד",
    defaultCostGroup: "overhead",
    defaultVatMode: "standard",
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
    label: "רכש ציוד קבוע (נכסים)",
    defaultCostGroup: "capex",
    defaultVatMode: "standard",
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
    label: "מימון, הלוואות ומסים",
    defaultCostGroup: "capex",
    defaultVatMode: "exempt",
    subcategories: [
      "עמלות בנק ואשראי",
      "החזר הלוואה / ליסינג",
      "תשלום מע״מ",
      "מקדמות מס הכנסה",
    ],
  },
  {
    key: "general",
    label: "הוצאה כללית",
    defaultCostGroup: "overhead",
    defaultVatMode: "standard",
    subcategories: ["הוצאה כללית", "פרסום ושיווק", "מתנות ואירוח", "שונות"],
  },
];

const EXEMPT_SUBCATEGORIES = new Set([
  "ביטוח חובה ומקיף",
  "רישוי וטסט",
  "קנסות ודוחות",
  "שכר תלוש ועלות מעסיק",
  "ביטוח לאומי ופנסיה",
  "עמלות בנק ואשראי",
  "תשלום מע״מ",
  "מקדמות מס הכנסה",
]);

export const COST_GROUP_LABELS: Record<ExpenseCostGroup, string> = {
  event_direct: "עלות אירוע ישירה",
  payroll: "שכר והחזרי צוות",
  overhead: "תקורה שוטפת (מחסן/רכבים/משרד)",
  capex: "רכש ציוד, השקעות ומימון",
};

export const PAYMENT_METHOD_LABELS: Record<ExpensePaymentMethod, string> = {
  bank_transfer: "העברה בנקאית",
  credit_card: "כרטיס אשראי",
  bit_paybox: "ביט / פייבוקס",
  direct_debit: "הוראת קבע",
  check: "צ׳ק",
  cash: "מזומן",
  other: "אחר",
};

export const GREGORIAN_MONTHS_LIST = [
  { num: "01", label: "ינואר" },
  { num: "02", label: "פברואר" },
  { num: "03", label: "מרץ" },
  { num: "04", label: "אפריל" },
  { num: "05", label: "מאי" },
  { num: "06", label: "יוני" },
  { num: "07", label: "יולי" },
  { num: "08", label: "אוגוסט" },
  { num: "09", label: "ספטמבר" },
  { num: "10", label: "אוקטובר" },
  { num: "11", label: "נובמבר" },
  { num: "12", label: "דצמבר" },
] as const;

export function categoryLabelHe(key: string): string {
  return EXPENSE_CATEGORIES_TREE.find((c) => c.key === key)?.label || key || "כללי";
}

function sourceBadgeMeta(sourceType: string): { label: string; className: string } | null {
  if (sourceType === "subcontractor") {
    return { label: "קבלן משנה", className: "border-indigo-200 bg-indigo-50 text-indigo-900" };
  }
  if (sourceType === "payroll") {
    return { label: "תלוש שכר", className: "border-violet-200 bg-violet-50 text-violet-900" };
  }
  if (sourceType === "freelancer") {
    return { label: "פרילנסר", className: "border-purple-200 bg-purple-50 text-purple-900" };
  }
  if (sourceType === "reimbursement") {
    return { label: "החזר עובד", className: "border-amber-200 bg-amber-50 text-amber-950" };
  }
  if (sourceType === "bank_import") {
    return { label: "יובא מתדפיס", className: "border-sky-200 bg-sky-50 text-sky-900" };
  }
  if (sourceType === "ai_scan") {
    return { label: "נסרק מחשבונית", className: "border-emerald-200 bg-emerald-50 text-emerald-900" };
  }
  return null;
}

export async function authedExpensesFetch(url: string, init?: RequestInit): Promise<Response> {
  const token = await dataApiToken();
  const headers = new Headers(init?.headers ?? {});
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (init?.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return fetch(url, {
    ...init,
    headers,
    credentials: "include",
  });
}

function readRawFileAsDataUrl(file: File, forcedMime?: string): Promise<{ file_name: string; mime: string; data_url: string } | { error: string }> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = typeof reader.result === "string" ? reader.result : "";
      if (!res.startsWith("data:")) {
        resolve({ error: "קריאת הקובץ נכשלה" });
        return;
      }
      const mime = forcedMime || file.type || "application/pdf";
      let normalizedDataUrl = res;
      const commaIdx = res.indexOf(",");
      if (forcedMime && commaIdx > 0) {
        normalizedDataUrl = `data:${forcedMime};base64,${res.slice(commaIdx + 1)}`;
      }
      resolve({
        file_name: file.name || "invoice.pdf",
        mime,
        data_url: normalizedDataUrl,
      });
    };
    reader.onerror = () => resolve({ error: "שגיאה בטעינת הקובץ" });
    reader.readAsDataURL(file);
  });
}

export async function prepareExpenseFilePayload(
  file: File,
): Promise<{ file_name: string; mime: string; data_url: string } | { error: string }> {
  const lowerName = (file.name || "").toLowerCase();
  const isPdf = file.type === "application/pdf" || lowerName.endsWith(".pdf");
  const isImage =
    file.type.startsWith("image/") ||
    /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i.test(lowerName);

  if (isImage && !isPdf) {
    try {
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bmp.width * scale));
      canvas.height = Math.max(1, Math.round(bmp.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) return { error: "לא הצלחנו לעבד את תמונת החשבונית" };
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      let quality = 0.85;
      let dataUrl = canvas.toDataURL("image/jpeg", quality);
      while (dataUrl.length > 2.6 * 1024 * 1024 && quality > 0.45) {
        quality -= 0.1;
        dataUrl = canvas.toDataURL("image/jpeg", quality);
      }
      const safeName = (file.name || "receipt").replace(/\.[^.]+$/, "") + ".jpg";
      return { file_name: safeName, mime: "image/jpeg", data_url: dataUrl };
    } catch {
      if (file.size <= 5 * 1024 * 1024) {
        const fallbackMime = lowerName.endsWith(".heic")
          ? "image/heic"
          : lowerName.endsWith(".png")
            ? "image/png"
            : file.type || "image/jpeg";
        return readRawFileAsDataUrl(file, fallbackMime);
      }
      return { error: "קריאת התמונה נכשלה — נסה קובץ JPG או PNG" };
    }
  }

  if (file.size > 5 * 1024 * 1024) {
    return { error: "קובץ ה-PDF גדול מ-5MB — נא לבחור קובץ קטן יותר" };
  }

  return readRawFileAsDataUrl(file, isPdf ? "application/pdf" : undefined);
}

async function extractPdfTextClientSide(file: File): Promise<string> {
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  if (!isPdf) return "";
  try {
    const pdfjs = await import("pdfjs-dist");
    if (!pdfjs.GlobalWorkerOptions.workerSrc) {
      pdfjs.GlobalWorkerOptions.workerSrc = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${pdfjs.version}/pdf.worker.min.mjs`;
    }
    const buf = await file.arrayBuffer();
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
    const pagesToRead = Math.min(doc.numPages, 3);
    const chunks: string[] = [];
    for (let p = 1; p <= pagesToRead; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const pageText = content.items
        .map((it) => ("str" in it && typeof it.str === "string" ? it.str : ""))
        .join(" ");
      chunks.push(pageText);
    }
    return chunks.join("\n").trim();
  } catch {
    return "";
  }
}

export function ExpensesLedgerPanel({
  expenses,
  vehicles,
  events,
  crewMembers,
  availableYears,
  selectedYear,
  selectedMonth,
  onYearChange,
  onMonthChange,
  onRefresh,
  onOpenImportTab,
  onOpenEmployeesTab,
  onNavigateSubcontractors,
}: {
  expenses: AccountingExpenseRow[];
  vehicles: AccountingVehicleOption[];
  events: EventRow[];
  crewMembers: CrewMember[];
  availableYears: string[];
  selectedYear: string;
  selectedMonth: string;
  onYearChange: (yr: string) => void;
  onMonthChange: (m: string) => void;
  onRefresh: () => void;
  onOpenImportTab?: () => void;
  onOpenEmployeesTab?: () => void;
  onNavigateSubcontractors?: () => void;
}) {
  const [search, setSearch] = useState("");
  const [quickFilter, setQuickFilter] = useState<
    "all" | "direct_and_payroll" | "overhead" | "capex" | "missing_invoice"
  >("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [vehicleFilter, setVehicleFilter] = useState<string>("all");
  const [eventFilter, setEventFilter] = useState<string>("all");

  const [formOpen, setFormOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<AccountingExpenseRow | null>(null);
  const [deletingExpense, setDeletingExpense] = useState<AccountingExpenseRow | null>(null);
  const [filesModalTarget, setFilesModalTarget] = useState<AccountingExpenseRow | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const kpis = useMemo(() => {
    let totalGross = 0;
    let totalNet = 0;
    let totalVat = 0;
    let directAndPayrollGross = 0;
    let directAndPayrollCount = 0;
    let overheadGross = 0;
    let overheadCount = 0;
    let capexGross = 0;
    let missingInvoiceCount = 0;
    let missingInvoiceGross = 0;

    for (const e of expenses) {
      totalGross += e.amount_gross;
      totalNet += e.amount_net;
      totalVat += e.vat_amount;

      if (e.cost_group === "event_direct" || e.cost_group === "payroll") {
        directAndPayrollGross += e.amount_gross;
        directAndPayrollCount += 1;
      } else if (e.cost_group === "overhead") {
        overheadGross += e.amount_gross;
        overheadCount += 1;
      } else if (e.cost_group === "capex") {
        capexGross += e.amount_gross;
      }

      if (e.requires_invoice && !e.has_invoice_file) {
        missingInvoiceCount += 1;
        missingInvoiceGross += e.amount_gross;
      }
    }

    return {
      totalGross,
      totalNet,
      totalVat,
      directAndPayrollGross,
      directAndPayrollCount,
      overheadGross,
      overheadCount,
      capexGross,
      missingInvoiceCount,
      missingInvoiceGross,
    };
  }, [expenses]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return expenses.filter((e) => {
      if (quickFilter === "direct_and_payroll" && e.cost_group !== "event_direct" && e.cost_group !== "payroll") {
        return false;
      }
      if (quickFilter === "overhead" && e.cost_group !== "overhead") return false;
      if (quickFilter === "capex" && e.cost_group !== "capex") return false;
      if (quickFilter === "missing_invoice" && !(e.requires_invoice && !e.has_invoice_file)) return false;

      if (categoryFilter !== "all" && e.category !== categoryFilter) return false;
      if (vehicleFilter !== "all" && e.vehicle_id !== vehicleFilter) return false;
      if (eventFilter !== "all" && e.event_id !== eventFilter) return false;

      if (q) {
        const hay = [
          e.vendor_name,
          e.vendor_tax_id ?? "",
          e.description ?? "",
          categoryLabelHe(e.category),
          e.subcategory ?? "",
          e.invoice_number ?? "",
          e.payment_ref ?? "",
          e.event_title ?? "",
          e.event_venue ?? "",
          e.vehicle_name ?? "",
          e.notes ?? "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [expenses, quickFilter, categoryFilter, vehicleFilter, eventFilter, search]);

  const filteredSummary = useMemo(() => {
    return filtered.reduce(
      (acc, e) => {
        acc.gross += e.amount_gross;
        acc.net += e.amount_net;
        acc.vat += e.vat_amount;
        return acc;
      },
      { gross: 0, net: 0, vat: 0 },
    );
  }, [filtered]);

  const eventsWithExpenses = useMemo(() => {
    const ids = new Set(expenses.map((e) => e.event_id).filter(Boolean));
    return events.filter((ev) => ids.has(ev.id));
  }, [expenses, events]);

  const hasLocalFilters =
    quickFilter !== "all" ||
    categoryFilter !== "all" ||
    vehicleFilter !== "all" ||
    eventFilter !== "all" ||
    Boolean(search.trim());

  async function toggleQuickFlag(
    exp: AccountingExpenseRow,
    field: "bank_reconciled" | "sent_to_cpa",
  ) {
    setTogglingId(`${exp.id}:${field}`);
    const res = await authedExpensesFetch(`/api/accounting/expenses/${exp.id}`, {
      method: "PATCH",
      body: JSON.stringify({ [field]: !exp[field] }),
    });
    setTogglingId(null);
    if (!res.ok) {
      toast.error("לא הצלחנו לעדכן את הסימון");
      return;
    }
    onRefresh();
  }

  async function confirmDelete() {
    if (!deletingExpense) return;
    const target = deletingExpense;
    setDeletingExpense(null);
    const res = await authedExpensesFetch(`/api/accounting/expenses/${target.id}`, {
      method: "DELETE",
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      toast.error(data?.message || "לא הצלחנו למחוק את ההוצאה");
      return;
    }
    toast.success("שורת ההוצאה נמחקה");
    notifyDataChanged("finance");
    onRefresh();
  }

  function exportExpensesCsv() {
    const header = [
      "תאריך עסקה",
      "תאריך חיוב בבנק",
      "ספק / מוטב",
      "ח.פ. ספק",
      "קבוצת עלות",
      "קטגוריה",
      "תת-קטגוריה",
      "פירוט",
      "שיוך אירוע / רכב",
      "לפני מע״מ",
      "מע״מ",
      "סה״כ כולל מע״מ",
      "אמצעי תשלום",
      "אסמכתא / חשבונית",
      "קובץ חשבונית",
      "מותאם לבנק",
      "הועבר לרו״ח",
    ];
    const lines = filtered.map((e) => [
      dateShort(e.expense_date),
      dateShort(e.charge_date),
      e.vendor_name,
      e.vendor_tax_id ?? "",
      COST_GROUP_LABELS[e.cost_group] ?? e.cost_group,
      categoryLabelHe(e.category),
      e.subcategory ?? "",
      e.description ?? "",
      [e.vehicle_name ? `רכב: ${e.vehicle_name}` : "", e.event_title ? `אירוע: ${e.event_title}` : ""]
        .filter(Boolean)
        .join(" | "),
      e.amount_net,
      e.vat_amount,
      e.amount_gross,
      PAYMENT_METHOD_LABELS[e.payment_method] ?? e.payment_method,
      e.invoice_number || e.payment_ref || "",
      e.has_invoice_file ? "מצורף" : e.requires_invoice ? "חסר" : "פטור",
      e.bank_reconciled ? "כן" : "לא",
      e.sent_to_cpa ? "כן" : "לא",
    ]);
    const csv = [header, ...lines]
      .map((line) => line.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `יומן-הוצאות-${todayISO()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("יומן ההוצאות יוצא ל-CSV בהצלחה");
  }

  return (
    <div className="space-y-3">
      {/* 4 חלוניות סיכום ובקרה אינטראקטיביות */}
      <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
        <button
          type="button"
          onClick={() => setQuickFilter("all")}
          className={`flex flex-col justify-between rounded-xl border p-3 text-start transition-all ${
            quickFilter === "all"
              ? "border-slate-900 bg-slate-900 text-white shadow-xs"
              : "border-border bg-card text-foreground hover:border-slate-400"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className={`text-xs font-extrabold ${quickFilter === "all" ? "text-slate-200" : "text-muted-foreground"}`}>
              סה״כ הוצאות בתקופה ({num(expenses.length)})
            </span>
            <TrendingDown className={`size-4 ${quickFilter === "all" ? "text-rose-300" : "text-rose-600"}`} />
          </div>
          <p className="num mt-1 text-xl font-black">{money(kpis.totalGross)}</p>
          <p className={`num mt-1 text-[11px] font-semibold ${quickFilter === "all" ? "text-slate-300" : "text-muted-foreground"}`}>
            לפני מע״מ: {money(kpis.totalNet)} · מע״מ לקיזוז:{" "}
            <strong className={quickFilter === "all" ? "text-emerald-300" : "text-emerald-700"}>
              {money(kpis.totalVat)}
            </strong>
          </p>
        </button>

        <button
          type="button"
          onClick={() => setQuickFilter((c) => (c === "direct_and_payroll" ? "all" : "direct_and_payroll"))}
          className={`flex flex-col justify-between rounded-xl border p-3 text-start transition-all ${
            quickFilter === "direct_and_payroll"
              ? "border-indigo-700 bg-indigo-50 ring-2 ring-indigo-500/25"
              : "border-indigo-200/80 bg-card hover:bg-indigo-50/40"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-indigo-950">
              עלויות אירועים ושכר צוות ({num(kpis.directAndPayrollCount)})
            </span>
            <Briefcase className="size-4 text-indigo-600" />
          </div>
          <p className="num mt-1 text-xl font-black text-indigo-900">{money(kpis.directAndPayrollGross)}</p>
          <p className="mt-1 text-[11px] font-semibold text-muted-foreground">
            קבלני משנה, פרילנסרים, תלושי שכר ואש״ל אירועים
          </p>
        </button>

        <button
          type="button"
          onClick={() => setQuickFilter((c) => (c === "overhead" ? "all" : "overhead"))}
          className={`flex flex-col justify-between rounded-xl border p-3 text-start transition-all ${
            quickFilter === "overhead"
              ? "border-amber-600 bg-amber-50 ring-2 ring-amber-500/25"
              : "border-amber-200/80 bg-card hover:bg-amber-50/40"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-amber-950">
              תקורה שוטפת — רכבים ומחסן ({num(kpis.overheadCount)})
            </span>
            <Building2 className="size-4 text-amber-700" />
          </div>
          <p className="num mt-1 text-xl font-black text-amber-900">{money(kpis.overheadGross)}</p>
          <p className="num mt-1 text-[11px] font-semibold text-muted-foreground">
            {kpis.capexGross > 0
              ? `+ רכש ציוד ומימון בנפרד: ${money(kpis.capexGross)}`
              : "דלק, מוסכים, שכירות, חשמל, אוכל ומתכלים"}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setQuickFilter((c) => (c === "missing_invoice" ? "all" : "missing_invoice"))}
          className={`flex flex-col justify-between rounded-xl border p-3 text-start transition-all ${
            quickFilter === "missing_invoice"
              ? "border-rose-600 bg-rose-100/90 ring-2 ring-rose-500/25"
              : kpis.missingInvoiceCount > 0
                ? "border-rose-300 bg-rose-50/70 hover:bg-rose-100/60"
                : "border-emerald-200 bg-emerald-50/50"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className={`text-xs font-extrabold ${
                kpis.missingInvoiceCount > 0 ? "text-rose-950" : "text-emerald-950"
              }`}
            >
              {kpis.missingInvoiceCount > 0 ? "דורש השלמת חשבונית מס" : "בקרת מסמכים לרו״ח"}
            </span>
            {kpis.missingInvoiceCount > 0 ? (
              <AlertTriangle className="size-4 text-rose-600" />
            ) : (
              <CheckCircle2 className="size-4 text-emerald-600" />
            )}
          </div>
          <p
            className={`num mt-1 text-xl font-black ${
              kpis.missingInvoiceCount > 0 ? "text-rose-700" : "text-emerald-700"
            }`}
          >
            {kpis.missingInvoiceCount > 0
              ? `${num(kpis.missingInvoiceCount)} חסרות`
              : "הכל תקין ✓"}
          </p>
          <p className="num mt-1 text-[11px] font-semibold text-muted-foreground">
            {kpis.missingInvoiceCount > 0
              ? `סכום ללא מסמך מצורף: ${money(kpis.missingInvoiceGross)}`
              : "לכל ההוצאות החייבות מצורפת חשבונית"}
          </p>
        </button>
      </div>

      {/* סרגל סינון תקופה, רכבים, אירועים ופעולות */}
      <div className="rounded-xl border border-border bg-card p-3 shadow-2xs">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute end-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="חיפוש ספק, פירוט, אסמכתא, רכב, אירוע…"
              className="h-8 w-52 pe-8 text-xs xl:w-64"
            />
          </div>

          <select
            aria-label="סינון לפי קטגוריה"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="h-8 rounded-lg border border-border bg-background px-2.5 text-xs font-bold text-foreground"
          >
            <option value="all">כל הקטגוריות</option>
            {EXPENSE_CATEGORIES_TREE.map((cat) => (
              <option key={cat.key} value={cat.key}>
                {cat.label}
              </option>
            ))}
          </select>

          <select
            aria-label="סינון לפי רכב חברה"
            value={vehicleFilter}
            onChange={(e) => setVehicleFilter(e.target.value)}
            className={`h-8 rounded-lg border px-2.5 text-xs font-bold ${
              vehicleFilter !== "all"
                ? "border-indigo-400 bg-indigo-50 text-indigo-950"
                : "border-border bg-background text-foreground"
            }`}
          >
            <option value="all">כל הרכבים</option>
            {vehicles.map((v) => (
              <option key={v.id} value={v.id}>
                🚛 {v.name}
              </option>
            ))}
          </select>

          <select
            aria-label="סינון לפי אירוע"
            value={eventFilter}
            onChange={(e) => setEventFilter(e.target.value)}
            className={`h-8 max-w-[210px] rounded-lg border px-2.5 text-xs font-bold ${
              eventFilter !== "all"
                ? "border-indigo-400 bg-indigo-50 text-indigo-950"
                : "border-border bg-background text-foreground"
            }`}
          >
            <option value="all">כל האירועים</option>
            {(eventsWithExpenses.length > 0 ? eventsWithExpenses : events.slice(0, 80)).map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.title} ({dateShort(ev.event_date)})
              </option>
            ))}
          </select>

          {hasLocalFilters ? (
            <button
              type="button"
              onClick={() => {
                setQuickFilter("all");
                setCategoryFilter("all");
                setVehicleFilter("all");
                setEventFilter("all");
                setSearch("");
              }}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 text-xs font-bold text-red-700 hover:bg-red-100"
            >
              <RotateCcw className="size-3" /> נקה סינון
            </button>
          ) : null}

          <div className="ms-auto flex flex-wrap items-center gap-1.5">
            {onOpenEmployeesTab ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 px-2.5 text-xs font-bold"
                onClick={onOpenEmployeesTab}
              >
                <Users className="size-3.5 text-indigo-700" /> שכר והחזרי צוות
              </Button>
            ) : null}

            {onOpenImportTab ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 px-2.5 text-xs font-bold"
                onClick={onOpenImportTab}
              >
                <Upload className="size-3.5 text-emerald-700" /> ייבוא בנק / אשראי
              </Button>
            ) : null}

            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 px-2.5 text-xs"
              onClick={exportExpensesCsv}
            >
              <Download className="size-3.5" /> CSV
            </Button>

            <Button
              type="button"
              size="sm"
              className="h-8 bg-rose-700 px-3 text-xs font-extrabold text-white hover:bg-rose-800"
              onClick={() => {
                setEditingExpense(null);
                setFormOpen(true);
              }}
            >
              <Plus className="size-3.5" /> הוצאה חדשה
            </Button>
          </div>
        </div>

        {/* שורת שנה ו-12 חודשים */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2 lg:flex-nowrap">
          <div className="relative inline-flex shrink-0 items-center">
            <CalendarDays className="pointer-events-none absolute start-2.5 size-3.5 text-rose-700" />
            <select
              aria-label="שנת הוצאות"
              value={selectedYear}
              onChange={(e) => onYearChange(e.target.value)}
              className="h-7 cursor-pointer rounded-md border border-rose-300 bg-rose-50/90 pe-2 ps-7 text-xs font-black text-rose-950"
            >
              {availableYears.map((yr) => (
                <option key={yr} value={yr} className="bg-white text-foreground">
                  {yr}
                </option>
              ))}
              <option value="all" className="bg-white text-foreground">
                כל השנים
              </option>
            </select>
          </div>

          <button
            type="button"
            onClick={() => onMonthChange("all")}
            className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2.5 text-[11px] font-extrabold transition-colors ${
              selectedMonth === "all"
                ? "border-slate-900 bg-slate-900 text-white"
                : "border-border bg-muted/40 text-foreground hover:bg-muted"
            }`}
          >
            כל השנה
          </button>

          <div className="grid min-w-0 flex-1 grid-cols-4 gap-1 sm:grid-cols-6 lg:grid-cols-12">
            {GREGORIAN_MONTHS_LIST.map((m) => {
              const active = selectedMonth === m.num;
              return (
                <button
                  key={m.num}
                  type="button"
                  onClick={() => onMonthChange(active ? "all" : m.num)}
                  className={`inline-flex h-7 items-center justify-center rounded-md border px-1 text-[11px] font-bold transition-colors ${
                    active
                      ? "border-rose-700 bg-rose-700 text-white shadow-2xs"
                      : "border-border bg-background text-foreground hover:border-rose-300 hover:bg-rose-50/50"
                  }`}
                >
                  <span className="truncate">{m.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* פס סיכום סינון פעיל */}
        {hasLocalFilters && filtered.length > 0 ? (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-1.5 text-xs">
            <span className="font-bold text-indigo-950">
              סיכום תוצאות הסינון ({num(filtered.length)} הוצאות):
            </span>
            <div className="num flex flex-wrap items-center gap-3 font-extrabold text-indigo-950">
              <span>לפני מע״מ: {money(filteredSummary.net)}</span>
              <span>מע״מ: {money(filteredSummary.vat)}</span>
              <span className="text-rose-700">סה״כ כולל: {money(filteredSummary.gross)}</span>
            </div>
          </div>
        ) : null}
      </div>

      {/* טבלת יומן ההוצאות */}
      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        {!filtered.length ? (
          <div className="py-10">
            <EmptyState
              icon={TrendingDown}
              title={expenses.length === 0 ? "אין עדיין הוצאות רשומות בתקופה זו" : "לא נמצאו הוצאות לפי הסינון שנבחר"}
              description="תשלומים לקבלני משנה ושכר עובדים נרשמים כאן אוטומטית, וניתן להוסיף הוצאה עם סריקת חשבונית חכמה או לייבא תדפיס בנק ואשראי."
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  {onOpenImportTab ? (
                    <Button type="button" size="sm" variant="outline" onClick={onOpenImportTab}>
                      <Upload className="size-4" /> ייבוא תדפיס בנק / אשראי
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      setEditingExpense(null);
                      setFormOpen(true);
                    }}
                  >
                    <Plus className="size-4" /> הוצאה חדשה
                  </Button>
                </div>
              }
            />
          </div>
        ) : (
          <>
            {/* דסקטופ */}
            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full min-w-[1120px] border-separate border-spacing-0 text-xs">
                <thead>
                  <tr className="bg-slate-900 text-[11.5px] font-extrabold text-white">
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">תאריך</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">ספק ופירוט</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">קטגוריה ושיוך</th>
                    <th className="border-b-2 border-slate-800 px-2.5 py-2.5 text-start">לפני מע״מ / מע״מ</th>
                    <th className="border-b-2 border-slate-800 px-2.5 py-2.5 text-start">סה״כ כולל</th>
                    <th className="border-b-2 border-slate-800 px-2.5 py-2.5 text-center">חשבונית ובקרה</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-center">פעולות</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((e) => {
                    const srcBadge = sourceBadgeMeta(e.source_type);
                    const missingDoc = e.requires_invoice && !e.has_invoice_file;
                    return (
                      <tr key={e.id} className="transition-colors hover:bg-muted/35">
                        <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 align-middle">
                          <p className="num font-extrabold text-foreground">{dateShort(e.expense_date)}</p>
                          {e.charge_date && e.charge_date !== e.expense_date ? (
                            <p className="num text-[10px] font-semibold text-muted-foreground">
                              חיוב: {dateShort(e.charge_date)}
                            </p>
                          ) : null}
                        </td>

                        <td className="max-w-[260px] border-b border-border/70 px-3 py-2.5 align-middle">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-extrabold text-foreground">{e.vendor_name}</span>
                            {srcBadge ? (
                              <span
                                className={`rounded-full border px-2 py-0.2 text-[10px] font-extrabold ${srcBadge.className}`}
                              >
                                {srcBadge.label}
                              </span>
                            ) : null}
                          </div>
                          {e.description ? (
                            <p className="mt-0.5 truncate text-[11px] text-muted-foreground" title={e.description}>
                              {e.description}
                            </p>
                          ) : null}
                          {e.invoice_number ? (
                            <p className="num mt-0.5 text-[10px] font-semibold text-slate-600">
                              אסמכתא / חש׳: {e.invoice_number}
                            </p>
                          ) : null}
                        </td>

                        <td className="border-b border-border/70 px-3 py-2.5 align-middle">
                          <div className="flex flex-col items-start gap-1">
                            <span className="font-bold text-foreground">
                              {categoryLabelHe(e.category)}
                              {e.subcategory ? (
                                <span className="font-normal text-muted-foreground"> · {e.subcategory}</span>
                              ) : null}
                            </span>
                            <div className="flex flex-wrap items-center gap-1">
                              {e.vehicle_id && e.vehicle_name ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setVehicleFilter((cur) => (cur === e.vehicle_id ? "all" : e.vehicle_id!))
                                  }
                                  title="לחץ לסינון כל ההוצאות של רכב זה"
                                  className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-extrabold text-slate-800 hover:bg-indigo-100 hover:text-indigo-950"
                                >
                                  <Car className="size-3 text-indigo-700" />
                                  <span>{e.vehicle_name}</span>
                                </button>
                              ) : null}
                              {e.event_id ? (
                                <Link
                                  to="/events/$id"
                                  params={{ id: e.event_id }}
                                  className="inline-flex items-center gap-1 rounded bg-indigo-50 px-1.5 py-0.5 text-[10.5px] font-extrabold text-indigo-900 hover:bg-indigo-100"
                                >
                                  <span>📍 {e.event_venue || e.event_title || "אירוע"}</span>
                                </Link>
                              ) : null}
                            </div>
                          </div>
                        </td>

                        <td className="whitespace-nowrap border-b border-border/70 px-2.5 py-2.5 align-middle">
                          <p className="num font-bold text-foreground">{money(e.amount_net)}</p>
                          {e.vat_mode === "exempt" || e.vat_amount === 0 ? (
                            <p className="text-[10px] font-semibold text-muted-foreground">0% ללא מע״מ</p>
                          ) : (
                            <p className="num text-[10.5px] font-bold text-emerald-700">
                              מע״מ: {money(e.vat_amount)}
                            </p>
                          )}
                        </td>

                        <td className="whitespace-nowrap border-b border-border/70 px-2.5 py-2.5 align-middle">
                          <p className="num text-xs font-black text-rose-700">{money(e.amount_gross)}</p>
                          <p className="text-[10px] font-semibold text-muted-foreground">
                            {PAYMENT_METHOD_LABELS[e.payment_method] ?? e.payment_method}
                            {e.payment_ref ? ` (${e.payment_ref})` : ""}
                          </p>
                        </td>

                        <td className="whitespace-nowrap border-b border-border/70 px-2.5 py-2.5 text-center align-middle">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setFilesModalTarget(e)}
                              className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[10.5px] font-extrabold transition-colors ${
                                e.has_invoice_file
                                  ? "border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                                  : missingDoc
                                    ? "border-rose-300 bg-rose-50 text-rose-900 hover:bg-rose-100"
                                    : "border-border bg-muted/40 text-muted-foreground hover:bg-muted"
                              }`}
                              title={
                                e.has_invoice_file
                                  ? "צפה בקובץ החשבונית המצורף"
                                  : "העלה וצרף PDF או צילום חשבונית"
                              }
                            >
                              {e.has_invoice_file ? (
                                <>
                                  <Eye className="size-3 text-emerald-700" />
                                  <span>חשבונית ({e.files_count || 1})</span>
                                </>
                              ) : missingDoc ? (
                                <>
                                  <Upload className="size-3 text-rose-700" />
                                  <span>העלה חשבונית</span>
                                </>
                              ) : (
                                <>
                                  <Paperclip className="size-3" />
                                  <span>פטור</span>
                                </>
                              )}
                            </button>

                            <button
                              type="button"
                              disabled={togglingId === `${e.id}:bank_reconciled`}
                              onClick={() => void toggleQuickFlag(e, "bank_reconciled")}
                              title="סימון התאמה לתדפיס הבנק / האשראי"
                              className={`inline-flex h-7 items-center rounded-md border px-1.5 text-[10px] font-extrabold transition-colors ${
                                e.bank_reconciled
                                  ? "border-sky-300 bg-sky-50 text-sky-900"
                                  : "border-border bg-background text-muted-foreground hover:bg-muted"
                              }`}
                            >
                              {e.bank_reconciled ? "✓ בנק" : "בנק"}
                            </button>

                            <button
                              type="button"
                              disabled={togglingId === `${e.id}:sent_to_cpa`}
                              onClick={() => void toggleQuickFlag(e, "sent_to_cpa")}
                              title="סימון הועבר לרואה חשבון"
                              className={`inline-flex h-7 items-center rounded-md border px-1.5 text-[10px] font-extrabold transition-colors ${
                                e.sent_to_cpa
                                  ? "border-indigo-300 bg-indigo-50 text-indigo-900"
                                  : "border-border bg-background text-muted-foreground hover:bg-muted"
                              }`}
                            >
                              {e.sent_to_cpa ? "✓ רו״ח" : "רו״ח"}
                            </button>
                          </div>
                        </td>

                        <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 text-center align-middle">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingExpense(e);
                                setFormOpen(true);
                              }}
                              title="עריכת פרטי ההוצאה"
                              className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                            >
                              <Pencil className="size-3.5" />
                            </button>
                            {e.subcontractor_assignment_id ? (
                              onNavigateSubcontractors ? (
                                <button
                                  type="button"
                                  onClick={onNavigateSubcontractors}
                                  title="מקושר לתשלום קבלן משנה — לחץ למעבר ללשונית קבלני משנה"
                                  className="rounded-md p-1.5 text-indigo-700 hover:bg-indigo-50"
                                >
                                  <ExternalLink className="size-3.5" />
                                </button>
                              ) : null
                            ) : (
                              <button
                                type="button"
                                onClick={() => setDeletingExpense(e)}
                                title="מחיקת הוצאה"
                                className="rounded-md p-1.5 text-muted-foreground hover:bg-red-50 hover:text-red-700"
                              >
                                <Trash2 className="size-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* מובייל וטאבלט */}
            <div className="divide-y divide-border/70 lg:hidden">
              {filtered.map((e) => {
                const srcBadge = sourceBadgeMeta(e.source_type);
                const missingDoc = e.requires_invoice && !e.has_invoice_file;
                return (
                  <div key={e.id} className="space-y-2 p-3 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="num rounded bg-slate-100 px-1.5 py-0.5 font-extrabold text-slate-900">
                            {dateShort(e.expense_date)}
                          </span>
                          <span className="font-black text-foreground">{e.vendor_name}</span>
                          {srcBadge ? (
                            <span className={`rounded-full border px-2 py-0.2 text-[10px] font-bold ${srcBadge.className}`}>
                              {srcBadge.label}
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-1 font-semibold text-muted-foreground">
                          {categoryLabelHe(e.category)}
                          {e.subcategory ? ` · ${e.subcategory}` : ""}
                        </p>
                        {e.description ? <p className="mt-0.5 text-foreground/90">{e.description}</p> : null}
                      </div>

                      <div className="shrink-0 text-end">
                        <p className="num text-sm font-black text-rose-700">{money(e.amount_gross)}</p>
                        {e.vat_amount > 0 ? (
                          <p className="num text-[10.5px] font-bold text-emerald-700">מע״מ: {money(e.vat_amount)}</p>
                        ) : (
                          <p className="text-[10px] text-muted-foreground">ללא מע״מ</p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setFilesModalTarget(e)}
                          className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-bold ${
                            e.has_invoice_file
                              ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                              : missingDoc
                                ? "border-rose-300 bg-rose-50 text-rose-900"
                                : "border-border bg-muted/40 text-muted-foreground"
                          }`}
                        >
                          {e.has_invoice_file ? "צפה בחשבונית" : missingDoc ? "העלה חשבונית" : "ללא מסמך"}
                        </button>
                        {e.vehicle_name ? (
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-[10.5px] font-bold">
                            🚛 {e.vehicle_name}
                          </span>
                        ) : null}
                      </div>

                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 px-2 text-[11px]"
                          onClick={() => {
                            setEditingExpense(e);
                            setFormOpen(true);
                          }}
                        >
                          <Pencil className="size-3" /> ערוך
                        </Button>
                        {!e.subcontractor_assignment_id ? (
                          <button
                            type="button"
                            onClick={() => setDeletingExpense(e)}
                            className="rounded p-1.5 text-muted-foreground hover:bg-red-50 hover:text-red-700"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* חלון הוספת / עריכת הוצאה (עם פענוח חשבונית חכם) */}
      <ExpenseFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        expense={editingExpense}
        vehicles={vehicles}
        events={events}
        crewMembers={crewMembers}
        onSaved={() => {
          notifyDataChanged("finance");
          onRefresh();
        }}
      />

      {/* חלון צפייה והעלאת קובץ חשבונית */}
      <ExpenseFilesDialog
        expense={filesModalTarget}
        onOpenChange={(v) => {
          if (!v) setFilesModalTarget(null);
        }}
        onUpdated={onRefresh}
      />

      <ConfirmDialog
        open={Boolean(deletingExpense)}
        onOpenChange={(v) => {
          if (!v) setDeletingExpense(null);
        }}
        title="למחוק את שורת ההוצאה?"
        description={
          deletingExpense
            ? `${deletingExpense.vendor_name} · ${money(deletingExpense.amount_gross)}`
            : ""
        }
        confirmLabel="מחק הוצאה"
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}

function ExpenseFormDialog({
  open,
  onOpenChange,
  expense,
  vehicles,
  events,
  crewMembers,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  expense: AccountingExpenseRow | null;
  vehicles: AccountingVehicleOption[];
  events: EventRow[];
  crewMembers: CrewMember[];
  onSaved: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [vendorName, setVendorName] = useState("");
  const [vendorTaxId, setVendorTaxId] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [expenseDate, setExpenseDate] = useState(todayISO());
  const [chargeDate, setChargeDate] = useState(todayISO());
  const [category, setCategory] = useState("warehouse_office");
  const [subcategory, setSubcategory] = useState("");
  const [costGroup, setCostGroup] = useState<ExpenseCostGroup>("overhead");
  const [description, setDescription] = useState("");

  const [inputMode, setInputMode] = useState<"gross" | "net">("gross");
  const [amountInput, setAmountInput] = useState("");
  const [vatMode, setVatMode] = useState<ExpenseVatMode>("standard");
  const [vatRate, setVatRate] = useState("18");
  const [customVatAmount, setCustomVatAmount] = useState("");

  const [paymentMethod, setPaymentMethod] = useState<ExpensePaymentMethod>("credit_card");
  const [paymentRef, setPaymentRef] = useState("");
  const [paymentStatus, setPaymentStatus] = useState<ExpensePaymentStatus>("paid");

  const [eventId, setEventId] = useState("");
  const [vehicleId, setVehicleId] = useState("");
  const [crewMemberId, setCrewMemberId] = useState("");

  const [requiresInvoice, setRequiresInvoice] = useState(true);
  const [bankReconciled, setBankReconciled] = useState(false);
  const [sentToCpa, setSentToCpa] = useState(false);
  const [notes, setNotes] = useState("");

  const [pendingFile, setPendingFile] = useState<{
    file_name: string;
    mime: string;
    data_url: string;
  } | null>(null);
  const [rawPdfText, setRawPdfText] = useState("");
  const [fileBusy, setFileBusy] = useState(false);
  const [aiParsing, setAiParsing] = useState(false);
  const [aiFilled, setAiFilled] = useState(false);
  const [aiWarning, setAiWarning] = useState<string | null>(null);
  const [lastExtracted, setLastExtracted] = useState<ParsedInvoiceFields | null>(null);
  const [duplicateNotice, setDuplicateNotice] = useState<DuplicateExpenseNotice | null>(null);
  const [showDocPreview, setShowDocPreview] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setPendingFile(null);
    setRawPdfText("");
    setAiParsing(false);
    setAiFilled(false);
    setAiWarning(null);
    setLastExtracted(null);
    setDuplicateNotice(null);
    setShowDocPreview(false);
    setDragActive(false);

    if (expense) {
      setVendorName(expense.vendor_name);
      setVendorTaxId(expense.vendor_tax_id ?? "");
      setInvoiceNumber(expense.invoice_number ?? "");
      setExpenseDate(expense.expense_date || todayISO());
      setChargeDate(expense.charge_date || expense.expense_date || todayISO());
      setCategory(expense.category || "general");
      setSubcategory(expense.subcategory ?? "");
      setCostGroup(expense.cost_group || "overhead");
      setDescription(expense.description ?? "");
      setInputMode("gross");
      setAmountInput(String(expense.amount_gross || ""));
      setVatMode(expense.vat_mode || "standard");
      setVatRate(String(expense.vat_rate || 18));
      setCustomVatAmount(String(expense.vat_amount || ""));
      setPaymentMethod(expense.payment_method || "bank_transfer");
      setPaymentRef(expense.payment_ref ?? "");
      setPaymentStatus(expense.payment_status || "paid");
      setEventId(expense.event_id ?? "");
      setVehicleId(expense.vehicle_id ?? "");
      setCrewMemberId(expense.crew_member_id ?? "");
      setRequiresInvoice(expense.requires_invoice);
      setBankReconciled(expense.bank_reconciled);
      setSentToCpa(expense.sent_to_cpa);
      setNotes(expense.notes ?? "");
    } else {
      const today = todayISO();
      setVendorName("");
      setVendorTaxId("");
      setInvoiceNumber("");
      setExpenseDate(today);
      setChargeDate(today);
      setCategory("warehouse_office");
      setSubcategory("מתכלים למחסן (גאפה, כבלים, מחברים)");
      setCostGroup("overhead");
      setDescription("");
      setInputMode("gross");
      setAmountInput("");
      setVatMode("standard");
      setVatRate("18");
      setCustomVatAmount("");
      setPaymentMethod("credit_card");
      setPaymentRef("");
      setPaymentStatus("paid");
      setEventId("");
      setVehicleId("");
      setCrewMemberId("");
      setRequiresInvoice(true);
      setBankReconciled(false);
      setSentToCpa(false);
      setNotes("");
    }
  }, [open, expense]);

  const currentCatDef = useMemo(
    () => EXPENSE_CATEGORIES_TREE.find((c) => c.key === category) ?? EXPENSE_CATEGORIES_TREE[0],
    [category],
  );

  function handleCategoryChange(nextCatKey: string) {
    setCategory(nextCatKey);
    const def = EXPENSE_CATEGORIES_TREE.find((c) => c.key === nextCatKey);
    if (!def) return;
    const firstSub = def.subcategories[0] ?? "";
    setSubcategory(firstSub);
    setCostGroup(def.defaultCostGroup);
    const isExempt = def.defaultVatMode === "exempt" || EXEMPT_SUBCATEGORIES.has(firstSub);
    setVatMode(isExempt ? "exempt" : "standard");
    if (!isExempt && Number(vatRate) <= 0) setVatRate("18");
    setRequiresInvoice(!isExempt);
  }

  function handleSubcategoryChange(nextSub: string) {
    setSubcategory(nextSub);
    if (EXEMPT_SUBCATEGORIES.has(nextSub)) {
      setVatMode("exempt");
      setRequiresInvoice(false);
    } else if (currentCatDef.defaultVatMode === "standard" && vatMode === "exempt") {
      setVatMode("standard");
      if (Number(vatRate) <= 0) setVatRate("18");
      setRequiresInvoice(true);
    }
  }

  const previewAmounts = useMemo(() => {
    const val = Math.max(0, Number(amountInput) || 0);
    const rate = Math.max(0, Number(vatRate) || 18);
    if (vatMode === "exempt" || rate === 0) {
      return { net: val, vat: 0, gross: val };
    }
    if (vatMode === "custom") {
      const vat = Math.min(val, Math.max(0, Number(customVatAmount) || 0));
      return { net: Math.round((val - vat) * 100) / 100, vat, gross: val };
    }
    if (inputMode === "net") {
      const gross = Math.round(val * (1 + rate / 100) * 100) / 100;
      return { net: val, vat: Math.round((gross - val) * 100) / 100, gross };
    }
    const net = Math.round((val / (1 + rate / 100)) * 100) / 100;
    return { net, vat: Math.round((val - net) * 100) / 100, gross: val };
  }, [amountInput, inputMode, vatMode, vatRate, customVatAmount]);

  function applyExtractedFields(ext: ParsedInvoiceFields, overwriteAll: boolean) {
    const shouldReplace = !expense || overwriteAll;

    if (ext.vendor_name && (shouldReplace || !vendorName.trim())) {
      setVendorName(ext.vendor_name);
    }
    if (ext.vendor_tax_id && (shouldReplace || !vendorTaxId.trim())) {
      setVendorTaxId(ext.vendor_tax_id);
    }
    if (ext.invoice_number && (shouldReplace || !invoiceNumber.trim())) {
      setInvoiceNumber(ext.invoice_number);
    }
    if (ext.expense_date && shouldReplace) {
      setExpenseDate(ext.expense_date);
      setChargeDate(ext.charge_date || ext.expense_date);
    }
    if (ext.category && shouldReplace) {
      const validCat = EXPENSE_CATEGORIES_TREE.find((c) => c.key === ext.category);
      if (validCat) {
        setCategory(validCat.key);
        setSubcategory(ext.subcategory || validCat.subcategories[0] || "");
      }
    }
    if (ext.cost_group && shouldReplace) {
      setCostGroup(ext.cost_group);
    }
    if (typeof ext.amount_gross === "number" && ext.amount_gross > 0 && (shouldReplace || !(Number(amountInput) > 0))) {
      setInputMode("gross");
      setAmountInput(String(ext.amount_gross));
    }
    if (ext.vat_mode && shouldReplace) {
      setVatMode(ext.vat_mode);
      const nextRate = ext.vat_mode === "exempt" ? 0 : Number(ext.vat_rate) > 0 ? Number(ext.vat_rate) : 18;
      setVatRate(String(nextRate));
      if (ext.vat_mode === "custom" && typeof ext.vat_amount === "number") {
        setCustomVatAmount(String(ext.vat_amount));
      }
    }
    if (ext.payment_method && shouldReplace) {
      setPaymentMethod(ext.payment_method);
    }
    if (ext.payment_ref && (shouldReplace || !paymentRef.trim())) {
      setPaymentRef(ext.payment_ref);
    }
    if (ext.vehicle_id && (shouldReplace || !vehicleId)) {
      setVehicleId(ext.vehicle_id);
    }
    if (typeof ext.requires_invoice === "boolean" && shouldReplace) {
      setRequiresInvoice(ext.requires_invoice);
    }
    if (ext.description && (shouldReplace || !description.trim())) {
      setDescription(ext.description);
    }
  }

  async function runSmartExtract(
    preparedFile: { file_name: string; mime: string; data_url: string },
    pdfText: string,
    forceOverwriteAll: boolean,
  ) {
    setAiParsing(true);
    setAiWarning(null);
    setDuplicateNotice(null);

    try {
      const res = await authedExpensesFetch("/api/accounting/expenses/parse-invoice", {
        method: "POST",
        body: JSON.stringify({
          file_name: preparedFile.file_name,
          mime: preparedFile.mime,
          data_url: preparedFile.data_url,
          extracted_text: pdfText,
        }),
      });
      const data = await res.json().catch(() => null);

      if (!res.ok || !data?.ok || !data?.extracted) {
        setAiWarning(data?.message || "הקובץ צורף, אך לא הצלחנו לחלץ ממנו שדות אוטומטית");
        return;
      }

      const ext = data.extracted as ParsedInvoiceFields;
      setLastExtracted(ext);
      setAiFilled(Boolean(data.ai_used));
      if (data.warning) {
        setAiWarning(String(data.warning));
      }

      if (data.duplicate_expense && data.duplicate_expense.id !== expense?.id) {
        setDuplicateNotice(data.duplicate_expense as DuplicateExpenseNotice);
      }

      applyExtractedFields(ext, forceOverwriteAll);

      const summaryParts = [
        ext.vendor_name || null,
        typeof ext.amount_gross === "number" && ext.amount_gross > 0 ? money(ext.amount_gross) : null,
      ].filter(Boolean);

      toast.success(
        summaryParts.length > 0
          ? `החשבונית פוענחה אוטומטית: ${summaryParts.join(" · ")}`
          : "החשבונית צורפה והנתונים שהתגלו מולאו בטופס",
      );
    } catch {
      setAiWarning("הקובץ צורף בהצלחה — שגיאת תקשורת בפענוח האוטומטי");
    } finally {
      setAiParsing(false);
    }
  }

  async function processPickedFile(file: File) {
    setFileBusy(true);
    const [prepared, pdfText] = await Promise.all([
      prepareExpenseFilePayload(file),
      extractPdfTextClientSide(file),
    ]);
    setFileBusy(false);

    if ("error" in prepared) {
      toast.error(prepared.error);
      return;
    }

    setPendingFile(prepared);
    setRawPdfText(pdfText);
    await runSmartExtract(prepared, pdfText, !expense);
  }

  async function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await processPickedFile(file);
  }

  function handleDropFile(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (fileBusy || aiParsing || busy) return;
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    void processPickedFile(file);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!vendorName.trim()) {
      setError("נא להזין שם ספק / מוטב");
      return;
    }
    if (previewAmounts.gross <= 0) {
      setError("נא להזין סכום הוצאה גדול מאפס");
      return;
    }

    setBusy(true);
    const url = expense ? `/api/accounting/expenses/${expense.id}` : "/api/accounting/expenses";
    const res = await authedExpensesFetch(url, {
      method: expense ? "PATCH" : "POST",
      body: JSON.stringify({
        vendor_name: vendorName.trim(),
        vendor_tax_id: vendorTaxId.trim(),
        invoice_number: invoiceNumber.trim(),
        expense_date: expenseDate,
        charge_date: chargeDate || expenseDate,
        cost_group: eventId && costGroup === "overhead" ? "event_direct" : costGroup,
        category,
        subcategory: subcategory.trim(),
        description: description.trim(),
        input_mode: vatMode === "custom" ? "gross" : inputMode,
        amount_gross: previewAmounts.gross,
        amount_net: previewAmounts.net,
        vat_mode: vatMode,
        vat_rate: vatMode === "exempt" ? 0 : Number(vatRate) || 18,
        vat_amount: previewAmounts.vat,
        payment_method: paymentMethod,
        payment_ref: paymentRef.trim(),
        payment_status: paymentStatus,
        event_id: eventId || null,
        vehicle_id: vehicleId || null,
        crew_member_id: crewMemberId || null,
        requires_invoice: requiresInvoice,
        bank_reconciled: bankReconciled,
        sent_to_cpa: sentToCpa,
        notes: notes.trim(),
        ...(!expense && aiFilled ? { source_type: "ai_scan" } : {}),
        ...(pendingFile ? { file: pendingFile } : {}),
      }),
    });
    const data = await res.json().catch(() => null);
    setBusy(false);

    if (!res.ok || !data?.ok) {
      setError(data?.message || "לא הצלחנו לשמור את ההוצאה");
      return;
    }

    toast.success(expense ? "ההוצאה עודכנה בהצלחה" : "ההוצאה נוספה ליומן ההוצאות");
    onSaved();
    onOpenChange(false);
  }

  const sortedEvents = useMemo(
    () => [...events].sort((a, b) => String(b.event_date || "").localeCompare(String(a.event_date || ""))),
    [events],
  );

  const isScanning = fileBusy || aiParsing;

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!busy && !isScanning) onOpenChange(v);
      }}
      title={expense ? "עריכת הוצאה" : "רישום הוצאה חדשה"}
      description="סיווג קטגוריה, חילוץ מע״מ אוטומטי, שיוך לרכב או לאירוע ופענוח חכם של קובץ החשבונית"
      size="lg"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy || isScanning}>
            ביטול
          </Button>
          <Button
            type="submit"
            form="accounting-expense-form"
            className="bg-rose-700 text-white hover:bg-rose-800"
            disabled={busy || isScanning}
          >
            {busy ? "שומר…" : expense ? "שמירת שינויים" : "שמור הוצאה"}
          </Button>
        </div>
      }
    >
      <form
        id="accounting-expense-form"
        onSubmit={handleSave}
        className="max-h-[74vh] space-y-4 overflow-y-auto pe-1"
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="application/pdf,image/*"
          onChange={onPickFile}
          className="hidden"
        />

        {/* תיבה חכמה בראש הטופס להעלאה/גרירה ומילוי אוטומטי של כל השדות */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!dragActive) setDragActive(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDragActive(false);
          }}
          onDrop={handleDropFile}
          className={`rounded-xl border-2 p-3 transition-all ${
            dragActive
              ? "border-indigo-600 bg-indigo-50"
              : pendingFile
                ? "border-emerald-300 bg-emerald-50/70"
                : "border-dashed border-indigo-300 bg-indigo-50/45 hover:border-indigo-400"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              {isScanning ? (
                <div className="flex items-center gap-2 text-xs font-extrabold text-indigo-950">
                  <Loader2 className="size-4 shrink-0 animate-spin text-indigo-700" />
                  <span>קורא ומפענח את החשבונית באמצעות AI — ממלא ספק, סכום, מע״מ, תאריך וקטגוריה…</span>
                </div>
              ) : pendingFile ? (
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs font-extrabold text-emerald-950">
                    <CheckCircle2 className="size-4 shrink-0 text-emerald-600" />
                    <span className="truncate">{pendingFile.file_name}</span>
                    {aiFilled ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-200/80 px-2 py-0.5 text-[10px] font-black text-emerald-950">
                        <Sparkles className="size-2.5" /> פוענח אוטומטית
                      </span>
                    ) : null}
                  </div>
                  <p className="text-[11px] font-medium text-emerald-900/80">
                    בדוק שהנתונים שחולצו מדויקים ולחץ על ״שמור הוצאה״
                  </p>
                </div>
              ) : (
                <div className="space-y-0.5">
                  <p className="flex items-center gap-1.5 text-xs font-extrabold text-indigo-950">
                    <Sparkles className="size-4 shrink-0 text-indigo-700" />
                    <span>מילוי אוטומטי חכם מחשבונית (PDF או תמונה)</span>
                  </p>
                  <p className="text-[11px] font-medium text-muted-foreground">
                    בחר או גרור לכאן קובץ חשבונית / צילום קבלה — המערכת תחלץ ספק, ח.פ., מס׳ חשבונית, תאריך, סכום, מע״מ וקטגוריה
                  </p>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {pendingFile ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 bg-white px-2.5 text-xs font-bold"
                    onClick={() => setShowDocPreview((v) => !v)}
                  >
                    {showDocPreview ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                    {showDocPreview ? "הסתר מסמך" : "הצג מסמך"}
                  </Button>

                  {expense && lastExtracted ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 bg-white px-2.5 text-xs font-bold text-indigo-900"
                      onClick={() => {
                        applyExtractedFields(lastExtracted, true);
                        toast.success("כל שדות הטופס עודכנו לפי נתוני החשבונית");
                      }}
                    >
                      <RefreshCw className="size-3.5" /> החל סכום ותאריך מהחשבונית
                    </Button>
                  ) : null}
                </>
              ) : null}

              <Button
                type="button"
                size="sm"
                disabled={isScanning}
                onClick={() => fileInputRef.current?.click()}
                className="h-8 bg-indigo-700 px-3 text-xs font-extrabold text-white hover:bg-indigo-800"
              >
                {isScanning ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Sparkles className="size-3.5" />
                )}
                {pendingFile ? "החלף חשבונית" : "צרף חשבונית ומלא אוטומטית"}
              </Button>
            </div>
          </div>

          {aiWarning ? (
            <p className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-bold text-amber-950">
              ⚠️ {aiWarning}
            </p>
          ) : null}

          {duplicateNotice ? (
            <p className="mt-2 rounded-lg border border-rose-300 bg-rose-50 px-2.5 py-1.5 text-[11px] font-extrabold text-rose-900">
              ⚠️ שימו לב: חשבונית מס׳ {duplicateNotice.invoice_number} כבר קיימת ביומן ({duplicateNotice.vendor_name} ·{" "}
              {dateShort(duplicateNotice.expense_date)} · {money(duplicateNotice.amount_gross)})
            </p>
          ) : null}

          {pendingFile && showDocPreview ? (
            <div className="mt-3 overflow-hidden rounded-lg border border-border bg-white p-2">
              {pendingFile.mime.includes("pdf") ? (
                <iframe
                  src={pendingFile.data_url}
                  title={pendingFile.file_name}
                  className="h-72 w-full rounded border border-border"
                />
              ) : (
                <img
                  src={pendingFile.data_url}
                  alt={pendingFile.file_name}
                  className="mx-auto max-h-72 w-auto rounded object-contain"
                />
              )}
            </div>
          ) : null}
        </div>

        {/* שורה 1: ספק, אסמכתא וח.פ. */}
        <div className="grid gap-3 sm:grid-cols-4">
          <div className="sm:col-span-2">
            <Field label="שם ספק / בית עסק *" htmlFor="ex-vendor">
              <Input
                id="ex-vendor"
                value={vendorName}
                onChange={(e) => setVendorName(e.target.value)}
                placeholder="לדוגמה: סונול / גבריאל-טק / כביש 6"
                className="h-10 font-semibold"
              />
            </Field>
          </div>
          <Field label="מס׳ חשבונית / אסמכתא" htmlFor="ex-inv">
            <Input
              id="ex-inv"
              value={invoiceNumber}
              onChange={(e) => setInvoiceNumber(e.target.value)}
              placeholder="לדוגמה: 104892"
              className="num h-10"
            />
          </Field>
          <Field label="ח.פ. / ע.מ. ספק" htmlFor="ex-tax">
            <Input
              id="ex-tax"
              dir="ltr"
              value={vendorTaxId}
              onChange={(e) => setVendorTaxId(e.target.value)}
              placeholder="אופציונלי"
              className="num h-10"
            />
          </Field>
        </div>

        {/* שורה 2: קטגוריה, תת-קטגוריה וקבוצת עלות */}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="קטגוריה ראשית *" htmlFor="ex-cat">
            <Select id="ex-cat" value={category} onChange={(e) => handleCategoryChange(e.target.value)}>
              {EXPENSE_CATEGORIES_TREE.map((cat) => (
                <option key={cat.key} value={cat.key}>
                  {cat.label}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="תת-קטגוריה" htmlFor="ex-subcat">
            <Select id="ex-subcat" value={subcategory} onChange={(e) => handleSubcategoryChange(e.target.value)}>
              {currentCatDef.subcategories.map((sub) => (
                <option key={sub} value={sub}>
                  {sub}
                </option>
              ))}
              {subcategory && !currentCatDef.subcategories.includes(subcategory) ? (
                <option value={subcategory}>{subcategory}</option>
              ) : null}
            </Select>
          </Field>

          <Field label="סיווג בדוח רווח והפסד" htmlFor="ex-group">
            <Select
              id="ex-group"
              value={costGroup}
              onChange={(e) => setCostGroup(e.target.value as ExpenseCostGroup)}
            >
              {(Object.keys(COST_GROUP_LABELS) as ExpenseCostGroup[]).map((grp) => (
                <option key={grp} value={grp}>
                  {COST_GROUP_LABELS[grp]}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        {/* שורה 3: סכום וחישוב מע״מ */}
        <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3">
          <div className="grid gap-3 sm:grid-cols-4">
            <Field label="סכום ההוצאה (₪) *" htmlFor="ex-amount">
              <Input
                id="ex-amount"
                type="number"
                min="0"
                step="any"
                inputMode="decimal"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                placeholder="0.00"
                className="num h-10 bg-white text-base font-black"
              />
            </Field>

            <Field label="הסכום שהזנת הוא" htmlFor="ex-in-mode">
              <Select
                id="ex-in-mode"
                value={inputMode}
                disabled={vatMode !== "standard"}
                onChange={(e) => setInputMode(e.target.value as "gross" | "net")}
                className="bg-white"
              >
                <option value="gross">כולל מע״מ (כמו בחיוב בנק/אשראי)</option>
                <option value="net">לפני מע״מ (+ מע״מ)</option>
              </Select>
            </Field>

            <Field label="יחס מע״מ בעסקה" htmlFor="ex-vat-mode">
              <Select
                id="ex-vat-mode"
                value={vatMode}
                onChange={(e) => {
                  const next = e.target.value as ExpenseVatMode;
                  setVatMode(next);
                  if (next === "exempt") {
                    setRequiresInvoice(false);
                  } else {
                    if (Number(vatRate) <= 0) setVatRate("18");
                    setRequiresInvoice(true);
                  }
                }}
                className="bg-white"
              >
                <option value="standard">
                  חייב מע״מ רגיל ({Number(vatRate) === 17 ? "17%" : "18%"})
                </option>
                <option value="exempt">0% פטור / ללא מע״מ (ביטוח, שכר, אגרה)</option>
                <option value="custom">מע״מ חלקי / הזנה ידנית</option>
              </Select>
            </Field>

            {vatMode === "custom" ? (
              <Field label="סכום המע״מ בחשבונית (₪)" htmlFor="ex-custom-vat">
                <Input
                  id="ex-custom-vat"
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  value={customVatAmount}
                  onChange={(e) => setCustomVatAmount(e.target.value)}
                  className="num h-10 bg-white font-bold"
                />
              </Field>
            ) : (
              <div className="flex flex-col justify-center rounded-lg border border-indigo-200 bg-white px-3 py-2 text-xs">
                <span className="text-[10.5px] font-bold text-muted-foreground">פירוט מחושב:</span>
                <span className="num font-bold text-foreground">לפני מע״מ: {money(previewAmounts.net)}</span>
                <span className="num font-extrabold text-emerald-700">מע״מ: {money(previewAmounts.vat)}</span>
                <span className="num font-black text-rose-700">כולל: {money(previewAmounts.gross)}</span>
              </div>
            )}
          </div>
        </div>

        {/* שורה 4: שיוך למרכז עלות (רכב / אירוע / עובד) */}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="שיוך לרכב חברה (אופציונלי)" htmlFor="ex-vehicle">
            <Select id="ex-vehicle" value={vehicleId} onChange={(e) => setVehicleId(e.target.value)}>
              <option value="">— ללא רכב —</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>
                  🚛 {v.name}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="שיוך לאירוע (אופציונלי)" htmlFor="ex-event">
            <Select id="ex-event" value={eventId} onChange={(e) => setEventId(e.target.value)}>
              <option value="">— הוצאה שוטפת ללא אירוע —</option>
              {sortedEvents.slice(0, 120).map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.title} · {dateShort(ev.event_date)}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="שיוך לאיש צוות (אופציונלי)" htmlFor="ex-crew">
            <Select id="ex-crew" value={crewMemberId} onChange={(e) => setCrewMemberId(e.target.value)}>
              <option value="">— ללא איש צוות —</option>
              {crewMembers.map((cm) => (
                <option key={cm.id} value={cm.id}>
                  {cm.full_name}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        {/* שורה 5: תאריכים ואמצעי תשלום */}
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="תאריך עסקה / חשבונית" htmlFor="ex-date">
            <Input
              id="ex-date"
              type="date"
              value={expenseDate}
              onChange={(e) => {
                setExpenseDate(e.target.value);
                if (chargeDate === expenseDate) setChargeDate(e.target.value);
              }}
              className="h-10"
            />
          </Field>

          <Field label="תאריך חיוב בבנק / אשראי" htmlFor="ex-charge-date">
            <Input
              id="ex-charge-date"
              type="date"
              value={chargeDate}
              onChange={(e) => setChargeDate(e.target.value)}
              className="h-10"
            />
          </Field>

          <Field label="אמצעי תשלום" htmlFor="ex-pay-method">
            <Select
              id="ex-pay-method"
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value as ExpensePaymentMethod)}
            >
              {(Object.keys(PAYMENT_METHOD_LABELS) as ExpensePaymentMethod[]).map((m) => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABELS[m]}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="4 ספרות כרטיס / צ׳ק" htmlFor="ex-pay-ref">
            <Input
              id="ex-pay-ref"
              value={paymentRef}
              onChange={(e) => setPaymentRef(e.target.value)}
              placeholder="לדוגמה: 4580"
              className="num h-10"
            />
          </Field>
        </div>

        <Field label="פירוט ההוצאה / הערות" htmlFor="ex-desc">
          <Textarea
            id="ex-desc"
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="מה נרכש, עבור מה ההוצאה או הערה לרואה החשבון…"
          />
        </Field>

        {/* שורת הכפתור התחתונה: צירוף ופיענוח חשבונית + דגלי בקרה */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/25 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isScanning}
              onClick={() => fileInputRef.current?.click()}
              className="border-indigo-300 bg-background font-bold text-indigo-950 hover:bg-indigo-50"
            >
              {isScanning ? (
                <Loader2 className="size-4 animate-spin text-indigo-700" />
              ) : (
                <Sparkles className="size-4 text-indigo-700" />
              )}
              {isScanning
                ? "מפענח חשבונית…"
                : pendingFile
                  ? `נבחר: ${pendingFile.file_name}`
                  : expense?.has_invoice_file
                    ? "הוסף / סרוק חשבונית נוספת"
                    : "צרף חשבונית (PDF או תמונה) — מילוי חכם"}
            </Button>

            {pendingFile && !isScanning ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-8 px-2 text-xs font-bold text-indigo-800"
                onClick={() => void runSmartExtract(pendingFile, rawPdfText, true)}
                title="הרץ שוב פענוח חכם ודרוס את כל השדות בטופס"
              >
                <RefreshCw className="size-3.5" /> סרוק מחדש
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs font-bold text-foreground">
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={requiresInvoice}
                onChange={(e) => setRequiresInvoice(e.target.checked)}
                className="size-4 rounded accent-indigo-600"
              />
              <span>נדרשת חשבונית מס</span>
            </label>

            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={bankReconciled}
                onChange={(e) => setBankReconciled(e.target.checked)}
                className="size-4 rounded accent-sky-600"
              />
              <span>מותאם לבנק</span>
            </label>

            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={sentToCpa}
                onChange={(e) => setSentToCpa(e.target.checked)}
                className="size-4 rounded accent-emerald-600"
              />
              <span>הועבר לרו״ח</span>
            </label>
          </div>
        </div>

        {error ? (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

function ExpenseFilesDialog({
  expense,
  onOpenChange,
  onUpdated,
}: {
  expense: AccountingExpenseRow | null;
  onOpenChange: (v: boolean) => void;
  onUpdated: () => void;
}) {
  const qc = useQueryClient();
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);

  const filesQ = useQuery({
    queryKey: ["accounting_expense_files", expense?.id],
    enabled: Boolean(expense?.id),
    queryFn: async () => {
      const res = await authedExpensesFetch(`/api/accounting/expenses/${expense!.id}/files`);
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) throw new Error(data?.message || "שגיאה בטעינת קבצים");
      return (data.files ?? []) as ExpenseAttachedFileRow[];
    },
  });

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !expense) return;
    setUploading(true);
    const prepared = await prepareExpenseFilePayload(file);
    if ("error" in prepared) {
      setUploading(false);
      toast.error(prepared.error);
      return;
    }
    const res = await authedExpensesFetch(`/api/accounting/expenses/${expense.id}/files`, {
      method: "POST",
      body: JSON.stringify(prepared),
    });
    const data = await res.json().catch(() => null);
    setUploading(false);
    if (!res.ok || !data?.ok) {
      toast.error(data?.message || "העלאת החשבונית נכשלה");
      return;
    }
    toast.success("קובץ החשבונית צורף להוצאה");
    void qc.invalidateQueries({ queryKey: ["accounting_expense_files", expense.id] });
    onUpdated();
  }

  async function handleDeleteFile(fileId: string) {
    if (!expense) return;
    const res = await authedExpensesFetch(`/api/accounting/expenses/files/${fileId}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      toast.error("מחיקת הקובץ נכשלה");
      return;
    }
    toast.success("הקובץ הוסר");
    void qc.invalidateQueries({ queryKey: ["accounting_expense_files", expense.id] });
    onUpdated();
  }

  const files = filesQ.data ?? [];

  return (
    <Dialog
      open={Boolean(expense)}
      onOpenChange={onOpenChange}
      title={expense ? `חשבוניות ומסמכים — ${expense.vendor_name}` : "חשבוניות"}
      description={expense ? `${dateShort(expense.expense_date)} · ${money(expense.amount_gross)}` : undefined}
      size="lg"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <input
              ref={uploadInputRef}
              type="file"
              accept="application/pdf,image/*"
              onChange={handleUpload}
              className="hidden"
            />
            <Button
              type="button"
              size="sm"
              disabled={uploading}
              onClick={() => uploadInputRef.current?.click()}
            >
              {uploading ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
              {uploading ? "מעלה…" : "העלה חשבונית (PDF / תמונה)"}
            </Button>
          </div>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            סגירה
          </Button>
        </div>
      }
    >
      {filesQ.isLoading ? (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> טוען מסמכים…
        </div>
      ) : files.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border py-10 text-center">
          <FileText className="mx-auto mb-2 size-7 text-muted-foreground" />
          <p className="text-sm font-bold text-foreground">טרם צורפה חשבונית להוצאה זו</p>
          <p className="mt-1 text-xs text-muted-foreground">
            לחץ על הכפתור למטה להעלאת קובץ PDF או צילום קבלה מהטלפון
          </p>
        </div>
      ) : (
        <div className="max-h-[65vh] space-y-4 overflow-y-auto pe-1">
          {files.map((f) => (
            <div key={f.id} className="space-y-2 rounded-xl border border-border bg-muted/20 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-foreground">
                  <FileCheck2 className="size-4 text-emerald-600" />
                  {f.file_name}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button asChild size="sm" variant="outline" className="h-7 text-xs">
                    <a href={f.data_url} download={f.file_name}>
                      <Download className="size-3.5" /> הורד
                    </a>
                  </Button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteFile(f.id)}
                    className="rounded p-1.5 text-muted-foreground hover:bg-red-50 hover:text-red-700"
                    title="הסר קובץ"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              </div>

              {f.mime.includes("pdf") ? (
                <iframe
                  src={f.data_url}
                  title={f.file_name}
                  className="h-[440px] w-full rounded-lg border border-border bg-white"
                />
              ) : (
                <img
                  src={f.data_url}
                  alt={f.file_name}
                  className="mx-auto max-h-[440px] w-auto rounded-lg object-contain"
                />
              )}
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}
// END OF FILE - src/components/finance/expenses-ledger-panel.tsx
