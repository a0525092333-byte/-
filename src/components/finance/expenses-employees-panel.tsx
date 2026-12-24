import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  Briefcase,
  CalendarDays,
  Car,
  CheckCircle2,
  Clock,
  ExternalLink,
  Eye,
  FileText,
  Loader2,
  Paperclip,
  Pencil,
  Plus,
  Receipt,
  RotateCcw,
  Search,
  Users,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { notifyDataChanged } from "@/lib/data-events";
import { dateShort, money, num, todayISO } from "@/lib/format";
import { EmptyState } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Select, Textarea } from "@/components/ui/controls";
import { Dialog } from "@/components/ui/overlay";
import {
  authedExpensesFetch,
  GREGORIAN_MONTHS_LIST,
  PAYMENT_METHOD_LABELS,
  prepareExpenseFilePayload,
  type ExpensePaymentMethod,
} from "@/components/finance/expenses-ledger-panel";
import type { CrewMember, DailyMinimumType, EventRow } from "@/lib/types";

export type WorkerEmploymentType = "payslip" | "freelancer_vat" | "freelancer_exempt";

export type SavedWorkerPayroll = {
  id: string;
  month_key: string;
  worker_key: string;
  user_id: string | null;
  crew_member_id: string | null;
  worker_name: string;
  employment_type: WorkerEmploymentType;
  reported_hours: number;
  reported_shifts: number;
  reported_km: number;
  hourly_rate: number | null;
  minimum_type?: DailyMinimumType | null;
  min_daily_hours?: number | null;
  min_daily_pay?: number | null;
  base_gross: number;
  employer_cost: number;
  travel_and_additions: number;
  total_cost: number;
  invoice_number: string | null;
  status: "draft" | "posted";
  expense_id: string | null;
  notes: string | null;
  updated_by_name: string | null;
  updated_at: string | null;
};

export type EmployeeMonthlyRow = {
  worker_key: string;
  user_id: string | null;
  crew_member_id: string | null;
  worker_name: string;
  role_label: string;
  phone: string | null;
  is_active: boolean;
  hourly_rate: number;
  minimum_type?: DailyMinimumType;
  min_daily_hours?: number;
  min_daily_pay: number;
  km_rate: number;
  reported_hours: number;
  reported_shifts: number;
  approved_shifts: number;
  dispatch_days: number;
  dispatch_events: string[];
  reported_km: number;
  estimated_hourly_pay?: number;
  estimated_minimum_topup?: number;
  minimum_days_count?: number;
  estimated_base_pay: number;
  estimated_travel_and_additions: number;
  payroll: SavedWorkerPayroll | null;
};

export type EmployeeReimbursementRow = {
  id: string;
  source_addition_id: string | null;
  time_entry_id: string | null;
  user_id: string | null;
  crew_member_id: string | null;
  employee_name: string;
  expense_date: string;
  category_label: string;
  description: string | null;
  amount_gross: number;
  has_tax_invoice: boolean;
  invoice_number: string | null;
  event_id: string | null;
  attendance_receipt_id: string | null;
  status: "pending" | "reimbursed" | "included_in_payroll" | "dismissed";
  reimbursed_at: string | null;
  expense_id: string | null;
  notes: string | null;
  event_title: string | null;
  event_venue: string | null;
};

type AttendanceReceiptPayload = {
  id: string;
  entry_id: string | null;
  amount: number;
  description: string;
  image_data_url: string | null;
};

const EMPLOYMENT_TYPE_LABELS: Record<WorkerEmploymentType, string> = {
  payslip: "תלוש שכר (0% ללא מע״מ)",
  freelancer_vat: "פרילנסר — חשבונית מס (+18% מע״מ)",
  freelancer_exempt: "פרילנסר — עוסק פטור (0% מע״מ)",
};

function computeDailyFloor(
  minType: DailyMinimumType,
  hourlyRate: number,
  minDailyHours: number,
  minDailyPay: number,
): number {
  if (minType === "hours") {
    return hourlyRate > 0 ? Math.max(0, minDailyHours) * hourlyRate : 0;
  }
  if (minType === "amount") {
    return Math.max(0, minDailyPay);
  }
  return 0;
}

export function ExpensesEmployeesPanel({
  events,
  crewMembers,
  availableYears,
  selectedYear,
  selectedMonth,
  onYearChange,
  onMonthChange,
  onRefreshExpenses,
}: {
  events: EventRow[];
  crewMembers: CrewMember[];
  availableYears: string[];
  selectedYear: string;
  selectedMonth: string;
  onYearChange: (yr: string) => void;
  onMonthChange: (m: string) => void;
  onRefreshExpenses: () => void;
}) {
  const qc = useQueryClient();

  const nowIso = todayISO();
  const fallbackYear = nowIso.slice(0, 4);
  const fallbackMonth = nowIso.slice(5, 7);

  const effectiveYear = /^\d{4}$/.test(selectedYear) ? selectedYear : fallbackYear;
  const effectiveMonth = /^\d{2}$/.test(selectedMonth) ? selectedMonth : fallbackMonth;
  const monthKey = `${effectiveYear}-${effectiveMonth}`;

  const [subView, setSubView] = useState<"payroll" | "reimbursements">("payroll");
  const [search, setSearch] = useState("");
  const [showInactiveWorkers, setShowInactiveWorkers] = useState(false);
  const [reimbFilter, setReimbFilter] = useState<"pending" | "all">("pending");

  const [editingWorker, setEditingWorker] = useState<EmployeeMonthlyRow | null>(null);
  const [manualReimbOpen, setManualReimbOpen] = useState(false);
  const [payingReimb, setPayingReimb] = useState<EmployeeReimbursementRow | null>(null);
  const [viewingReceiptId, setViewingReceiptId] = useState<string | null>(null);
  const [busyReimbId, setBusyReimbId] = useState<string | null>(null);

  const employeesQ = useQuery({
    queryKey: ["accounting_expenses_employees", monthKey],
    queryFn: async () => {
      const res = await authedExpensesFetch(
        `/api/accounting/expenses/employees?month=${encodeURIComponent(monthKey)}`,
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        throw new Error(data?.message || "לא הצלחנו לטעון את נתוני השכר וההחזרים");
      }
      return {
        month: String(data.month || monthKey),
        workers: (data.workers ?? []) as EmployeeMonthlyRow[],
        reimbursements: (data.reimbursements ?? []) as EmployeeReimbursementRow[],
      };
    },
    staleTime: 10_000,
  });

  const receiptPreviewQ = useQuery({
    queryKey: ["accounting_attendance_receipt", viewingReceiptId],
    enabled: Boolean(viewingReceiptId),
    queryFn: async () => {
      const res = await authedExpensesFetch(
        `/api/accounting/attendance-receipt/${encodeURIComponent(viewingReceiptId!)}`,
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        throw new Error(data?.message || "לא הצלחנו לטעון את צילום הקבלה");
      }
      return data.receipt as AttendanceReceiptPayload;
    },
  });

  const workers = employeesQ.data?.workers ?? [];
  const reimbursements = employeesQ.data?.reimbursements ?? [];

  const kpis = useMemo(() => {
    let postedPayrollTotal = 0;
    let postedCount = 0;
    let totalHours = 0;
    let totalShifts = 0;
    let totalKm = 0;
    let waitingClosureCount = 0;
    let totalMinimumTopup = 0;

    for (const w of workers) {
      totalHours += w.reported_hours;
      totalShifts += w.reported_shifts;
      totalKm += w.reported_km;
      totalMinimumTopup += Number(w.estimated_minimum_topup || 0);

      if (w.payroll?.status === "posted") {
        postedPayrollTotal += w.payroll.total_cost;
        postedCount += 1;
      } else if (w.reported_shifts > 0 || w.dispatch_days > 0 || w.payroll) {
        waitingClosureCount += 1;
      }
    }

    let pendingReimbSum = 0;
    let pendingReimbCount = 0;
    let paidReimbSum = 0;

    for (const r of reimbursements) {
      if (r.status === "pending") {
        pendingReimbSum += r.amount_gross;
        pendingReimbCount += 1;
      } else if (r.status === "reimbursed") {
        paidReimbSum += r.amount_gross;
      }
    }

    return {
      postedPayrollTotal,
      postedCount,
      totalHours: Math.round(totalHours * 10) / 10,
      totalShifts,
      totalKm: Math.round(totalKm * 10) / 10,
      waitingClosureCount,
      totalMinimumTopup: Math.round(totalMinimumTopup * 100) / 100,
      pendingReimbSum,
      pendingReimbCount,
      paidReimbSum,
    };
  }, [workers, reimbursements]);

  const activeThisMonthCount = useMemo(
    () =>
      workers.filter((w) => w.reported_shifts > 0 || w.dispatch_days > 0 || Boolean(w.payroll))
        .length,
    [workers],
  );

  const filteredWorkers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return workers.filter((w) => {
      const hasActivity = w.reported_shifts > 0 || w.dispatch_days > 0 || Boolean(w.payroll);
      if (!q && !showInactiveWorkers && activeThisMonthCount > 0 && !hasActivity) {
        return false;
      }
      if (q) {
        const hay = [
          w.worker_name,
          w.role_label,
          w.phone ?? "",
          ...w.dispatch_events,
          w.payroll?.invoice_number ?? "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [workers, search, showInactiveWorkers, activeThisMonthCount]);

  const filteredReimbursements = useMemo(() => {
    const q = search.trim().toLowerCase();
    return reimbursements.filter((r) => {
      if (reimbFilter === "pending" && r.status !== "pending") return false;
      if (q) {
        const hay = [
          r.employee_name,
          r.category_label,
          r.description ?? "",
          r.event_title ?? "",
          r.event_venue ?? "",
          r.invoice_number ?? "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [reimbursements, reimbFilter, search]);

  function refreshAll() {
    void qc.invalidateQueries({ queryKey: ["accounting_expenses_employees"] });
    void qc.invalidateQueries({ queryKey: ["accounting_expenses"] });
    void qc.invalidateQueries({ queryKey: ["crew_members"] });
    void qc.invalidateQueries({ queryKey: ["profiles"] });
    notifyDataChanged("finance");
    onRefreshExpenses();
  }

  async function quickUpdateReimbursementStatus(
    row: EmployeeReimbursementRow,
    nextStatus: "pending" | "included_in_payroll" | "dismissed",
  ) {
    setBusyReimbId(row.id);
    const res = await authedExpensesFetch("/api/accounting/expenses/employees/reimbursements", {
      method: "POST",
      body: JSON.stringify({
        id: row.id,
        status: nextStatus,
      }),
    });
    const data = await res.json().catch(() => null);
    setBusyReimbId(null);

    if (!res.ok || !data?.ok) {
      toast.error(data?.message || "לא הצלחנו לעדכן את סטטוס ההחזר");
      return;
    }

    if (nextStatus === "included_in_payroll") {
      toast.success("סומן כ״נכלל בתלוש השכר״ (ללא רישום הוצאה כפולה)");
    } else if (nextStatus === "pending") {
      toast.success("ההחזר הוחזר למצב ממתין וההוצאה המקושרת הוסרה");
    } else {
      toast.success("בקשת ההחזר בוטלה");
    }
    refreshAll();
  }

  const monthLabelHe =
    GREGORIAN_MONTHS_LIST.find((m) => m.num === effectiveMonth)?.label || effectiveMonth;

  return (
    <div className="space-y-3">
      {/* 4 כרטיסי סיכום לשכר והחזרי צוות */}
      <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
        <button
          type="button"
          onClick={() => setSubView("payroll")}
          className="flex flex-col justify-between rounded-xl border border-indigo-200 bg-card p-3 text-start transition-colors hover:border-indigo-400"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-indigo-950">
              שכר ופרילנסרים שנרשמו ({monthLabelHe})
            </span>
            <Wallet className="size-4 text-indigo-600" />
          </div>
          <p className="num mt-1 text-xl font-black text-indigo-900">
            {money(kpis.postedPayrollTotal)}
          </p>
          <p className="mt-1 text-[11px] font-semibold text-muted-foreground">
            {num(kpis.postedCount)} עובדים/פרילנסרים הועברו ליומן ההוצאות
          </p>
        </button>

        <div className="flex flex-col justify-between rounded-xl border border-border bg-card p-3 text-start">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-foreground">
              נתוני שעון נוכחות ({monthLabelHe} {effectiveYear})
            </span>
            <Clock className="size-4 text-slate-600" />
          </div>
          <p className="num mt-1 text-xl font-black text-foreground">
            {kpis.totalHours.toLocaleString("he-IL")} שעות
          </p>
          <p className="num mt-1 text-[11px] font-semibold text-muted-foreground">
            {num(kpis.totalShifts)} משמרות · {kpis.totalKm.toLocaleString("he-IL")} ק״מ ברכב אישי
          </p>
        </div>

        <button
          type="button"
          onClick={() => setSubView("payroll")}
          className={`flex flex-col justify-between rounded-xl border p-3 text-start transition-colors ${
            kpis.waitingClosureCount > 0
              ? "border-amber-300 bg-amber-50/70 hover:bg-amber-100/60"
              : "border-emerald-200 bg-emerald-50/50"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-amber-950">
              ממתינים לסגירת תלוש / חשבונית
            </span>
            <Users className="size-4 text-amber-700" />
          </div>
          <p
            className={`num mt-1 text-xl font-black ${
              kpis.waitingClosureCount > 0 ? "text-amber-900" : "text-emerald-700"
            }`}
          >
            {kpis.waitingClosureCount > 0 ? `${num(kpis.waitingClosureCount)} עובדים` : "הכל סגור ✓"}
          </p>
          <p className="num mt-1 text-[11px] font-semibold text-muted-foreground">
            {kpis.totalMinimumTopup > 0
              ? `כולל השלמות מינימום יומי: ${money(kpis.totalMinimumTopup)}`
              : "עובדים עם שעות או שיבוץ שטרם נרשמו בהוצאות"}
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setSubView("reimbursements");
            setReimbFilter("pending");
          }}
          className={`flex flex-col justify-between rounded-xl border p-3 text-start transition-colors ${
            kpis.pendingReimbCount > 0
              ? "border-rose-300 bg-rose-50/75 hover:bg-rose-100/60"
              : "border-border bg-card hover:bg-muted/40"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className={`text-xs font-extrabold ${
                kpis.pendingReimbCount > 0 ? "text-rose-950" : "text-foreground"
              }`}
            >
              קופת החזרים פתוחה לעובדים
            </span>
            {kpis.pendingReimbCount > 0 ? (
              <AlertTriangle className="size-4 text-rose-600" />
            ) : (
              <Receipt className="size-4 text-emerald-600" />
            )}
          </div>
          <p
            className={`num mt-1 text-xl font-black ${
              kpis.pendingReimbCount > 0 ? "text-rose-700" : "text-emerald-700"
            }`}
          >
            {money(kpis.pendingReimbSum)}
          </p>
          <p className="num mt-1 text-[11px] font-semibold text-muted-foreground">
            {kpis.pendingReimbCount > 0
              ? `${num(kpis.pendingReimbCount)} הוצאות שטח ממתינות להחזר`
              : `הוחזר החודש: ${money(kpis.paidReimbSum)}`}
          </p>
        </button>
      </div>

      {/* סרגל ניווט תת-תצוגות + בחירת חודש שכר */}
      <div className="rounded-xl border border-border bg-card p-3 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
              <button
                type="button"
                onClick={() => setSubView("payroll")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-extrabold transition-colors ${
                  subView === "payroll"
                    ? "bg-indigo-700 text-white shadow-2xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Users className="size-3.5" />
                <span>תלושי שכר ופרילנסרים ({num(filteredWorkers.length)})</span>
              </button>

              <button
                type="button"
                onClick={() => setSubView("reimbursements")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-extrabold transition-colors ${
                  subView === "reimbursements"
                    ? "bg-indigo-700 text-white shadow-2xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Receipt className="size-3.5" />
                <span>קופת החזרים לעובדים</span>
                {kpis.pendingReimbCount > 0 ? (
                  <span
                    className={`num rounded-full px-1.5 py-0.2 text-[10px] font-black ${
                      subView === "reimbursements"
                        ? "bg-amber-300 text-slate-950"
                        : "bg-rose-100 text-rose-900"
                    }`}
                  >
                    {kpis.pendingReimbCount}
                  </span>
                ) : null}
              </button>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute end-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={
                  subView === "payroll"
                    ? "חיפוש שם עובד, תפקיד, אירוע…"
                    : "חיפוש עובד, אש״ל, חניה, אירוע…"
                }
                className="h-8 w-52 pe-8 text-xs"
              />
            </div>

            {subView === "payroll" && activeThisMonthCount > 0 && workers.length > activeThisMonthCount ? (
              <button
                type="button"
                onClick={() => setShowInactiveWorkers((v) => !v)}
                className={`h-8 rounded-lg border px-2.5 text-xs font-bold transition-colors ${
                  showInactiveWorkers
                    ? "border-slate-800 bg-slate-900 text-white"
                    : "border-border bg-muted/40 text-muted-foreground hover:text-foreground"
                }`}
              >
                {showInactiveWorkers
                  ? `מוצג כל הצוות (${workers.length})`
                  : `הצג גם עובדים ללא שעון החודש (${workers.length - activeThisMonthCount})`}
              </button>
            ) : null}

            {subView === "reimbursements" ? (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setReimbFilter("pending")}
                  className={`h-8 rounded-lg border px-2.5 text-xs font-bold ${
                    reimbFilter === "pending"
                      ? "border-rose-500 bg-rose-100 text-rose-950"
                      : "border-border bg-background text-muted-foreground"
                  }`}
                >
                  ממתינים להחזר ({kpis.pendingReimbCount})
                </button>
                <button
                  type="button"
                  onClick={() => setReimbFilter("all")}
                  className={`h-8 rounded-lg border px-2.5 text-xs font-bold ${
                    reimbFilter === "all"
                      ? "border-slate-800 bg-slate-900 text-white"
                      : "border-border bg-background text-muted-foreground"
                  }`}
                >
                  כל ההיסטוריה ({reimbursements.length})
                </button>
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button asChild size="sm" variant="outline" className="h-8 text-xs font-bold">
              <Link to="/attendance">
                <Clock className="size-3.5 text-indigo-700" /> שעון נוכחות <ExternalLink className="size-3" />
              </Link>
            </Button>

            <Button
              type="button"
              size="sm"
              className="h-8 bg-indigo-700 text-xs font-extrabold text-white hover:bg-indigo-800"
              onClick={() => setManualReimbOpen(true)}
            >
              <Plus className="size-3.5" /> החזר הוצאה לעובד
            </Button>
          </div>
        </div>

        {/* בחירת חודש השכר */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2 lg:flex-nowrap">
          <div className="relative inline-flex shrink-0 items-center">
            <CalendarDays className="pointer-events-none absolute start-2.5 size-3.5 text-indigo-700" />
            <select
              aria-label="שנת שכר"
              value={effectiveYear}
              onChange={(e) => onYearChange(e.target.value)}
              className="h-7 cursor-pointer rounded-md border border-indigo-300 bg-indigo-50/90 pe-2 ps-7 text-xs font-black text-indigo-950"
            >
              {availableYears.map((yr) => (
                <option key={yr} value={yr} className="bg-white text-foreground">
                  {yr}
                </option>
              ))}
            </select>
          </div>

          <div className="grid min-w-0 flex-1 grid-cols-4 gap-1 sm:grid-cols-6 lg:grid-cols-12">
            {GREGORIAN_MONTHS_LIST.map((m) => {
              const active = effectiveMonth === m.num;
              return (
                <button
                  key={m.num}
                  type="button"
                  onClick={() => {
                    onYearChange(effectiveYear);
                    onMonthChange(m.num);
                  }}
                  className={`inline-flex h-7 items-center justify-center rounded-md border px-1 text-[11px] font-bold transition-colors ${
                    active
                      ? "border-indigo-700 bg-indigo-700 text-white shadow-2xs"
                      : "border-border bg-background text-foreground hover:border-indigo-300 hover:bg-indigo-50/50"
                  }`}
                >
                  <span className="truncate">{m.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* טעינה או תוכן */}
      {employeesQ.isLoading ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-border bg-card py-12 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> טוען נתוני שעות, שיבוצים והחזרי עובדים…
        </div>
      ) : subView === "payroll" ? (
        <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
          {!filteredWorkers.length ? (
            <div className="py-10">
              <EmptyState
                icon={Users}
                title="אין פעילות שכר או משמרות להצגה בחודש זה"
                description="לחץ על הצגת כל הצוות כדי להזין משכורת חודשית קבועה או חשבונית פרילנסר."
                action={
                  workers.length > 0 && !showInactiveWorkers ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setShowInactiveWorkers(true)}
                    >
                      הצג את כל אנשי הצוות ({workers.length})
                    </Button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1040px] border-separate border-spacing-0 text-xs">
                <thead>
                  <tr className="bg-slate-900 text-[11.5px] font-extrabold text-white">
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">עובד / טכנאי</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">שעות ומשמרות בשעון</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">ימי שיבוץ וק״מ</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">תחשיב / סכום סופי</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-center">סטטוס ביומן הוצאות</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-center">פעולה</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredWorkers.map((w) => {
                    const p = w.payroll;
                    const empType = p?.employment_type || "payslip";
                    const estimatedTotal = w.estimated_base_pay + w.estimated_travel_and_additions;
                    const minTopup = Number(w.estimated_minimum_topup || 0);
                    const minDays = Number(w.minimum_days_count || 0);
                    const minType: DailyMinimumType = p?.minimum_type || w.minimum_type || "none";
                    const minHours = Number(p?.min_daily_hours ?? w.min_daily_hours ?? 0) || 0;
                    const minPay = Number(p?.min_daily_pay ?? w.min_daily_pay ?? 0) || 0;

                    const minLabel =
                      minType === "hours" && minHours > 0
                        ? `מינימום ${minHours} שעות/יום`
                        : minType === "amount" && minPay > 0
                          ? `מינימום ${money(minPay)}/יום`
                          : minPay > 0
                            ? `מינימום ${money(minPay)}/יום`
                            : "";

                    return (
                      <tr key={w.worker_key} className="transition-colors hover:bg-muted/35">
                        <td className="border-b border-border/70 px-3 py-2.5 align-middle">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-extrabold text-foreground">{w.worker_name}</span>
                            {empType !== "payslip" ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-purple-200 bg-purple-50 px-2 py-0.2 text-[10px] font-extrabold text-purple-900">
                                <Briefcase className="size-2.5" />
                                {empType === "freelancer_vat" ? "פרילנסר + מע״מ" : "פרילנסר פטור"}
                              </span>
                            ) : (
                              <span className="rounded-full border border-slate-200 bg-slate-100 px-2 py-0.2 text-[10px] font-bold text-slate-700">
                                תלוש שכר
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-[11px] text-muted-foreground">
                            {w.role_label}
                            {w.hourly_rate > 0 ? ` · ${money(w.hourly_rate)}/שעה` : ""}
                            {minLabel ? ` · ${minLabel}` : ""}
                          </p>
                        </td>

                        <td className="border-b border-border/70 px-3 py-2.5 align-middle">
                          {w.reported_shifts > 0 ? (
                            <div>
                              <p className="num font-extrabold text-foreground">
                                {w.reported_hours.toLocaleString("he-IL")} שעות
                              </p>
                              <p className="text-[10.5px] text-muted-foreground">
                                {w.reported_shifts} משמרות ({w.approved_shifts} מאושרות)
                              </p>
                            </div>
                          ) : (
                            <span className="text-[11px] text-muted-foreground">ללא החתמת שעון החודש</span>
                          )}
                        </td>

                        <td className="max-w-[250px] border-b border-border/70 px-3 py-2.5 align-middle">
                          <div className="space-y-0.5">
                            {w.dispatch_days > 0 ? (
                              <p
                                className="truncate text-[11px] font-bold text-indigo-900"
                                title={w.dispatch_events.join(" · ")}
                              >
                                📅 שובץ ב-{w.dispatch_days} ימים
                                {w.dispatch_events.length > 0
                                  ? ` (${w.dispatch_events.slice(0, 2).join(", ")}${w.dispatch_events.length > 2 ? "…" : ""})`
                                  : ""}
                              </p>
                            ) : null}
                            {w.reported_km > 0 ? (
                              <p className="num inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700">
                                <Car className="size-3 text-indigo-600" />
                                {w.reported_km.toLocaleString("he-IL")} ק״מ ברכב אישי
                              </p>
                            ) : null}
                            {w.dispatch_days === 0 && w.reported_km === 0 ? (
                              <span className="text-muted-foreground">—</span>
                            ) : null}
                          </div>
                        </td>

                        <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 align-middle">
                          {p ? (
                            <div>
                              <p className="num text-xs font-black text-rose-700">{money(p.total_cost)}</p>
                              <p className="num text-[10.5px] text-muted-foreground">
                                {p.employment_type === "payslip"
                                  ? `ברוטו ותוספות: ${money(p.base_gross + p.travel_and_additions)}${
                                      p.employer_cost > 0 ? ` + מעסיק: ${money(p.employer_cost)}` : ""
                                    }`
                                  : `חשבונית${p.invoice_number ? ` #${p.invoice_number}` : ""}`}
                              </p>
                            </div>
                          ) : estimatedTotal > 0 ? (
                            <div>
                              <p className="num font-bold text-slate-800">~ {money(estimatedTotal)}</p>
                              {minTopup > 0 ? (
                                <p className="num text-[10px] font-extrabold text-amber-800">
                                  כולל {money(minTopup)} השלמת מינימום ({minDays} ימים)
                                </p>
                              ) : (
                                <p className="text-[10px] text-muted-foreground">הערכה משעות וק״מ (לפני עלות מעסיק)</p>
                              )}
                            </div>
                          ) : (
                            <span className="text-[11px] text-muted-foreground">ממתין להזנת סכום</span>
                          )}
                        </td>

                        <td className="border-b border-border/70 px-3 py-2.5 text-center align-middle">
                          {p?.status === "posted" ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-extrabold text-emerald-900">
                              <CheckCircle2 className="size-3.5 text-emerald-600" />
                              נרשם ביומן ההוצאות
                            </span>
                          ) : p?.status === "draft" ? (
                            <span className="inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-950">
                              טיוטה שמורה
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600">
                              טרם נסגר לחודש זה
                            </span>
                          )}
                        </td>

                        <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 text-center align-middle">
                          <Button
                            type="button"
                            size="sm"
                            variant={p?.status === "posted" ? "outline" : "default"}
                            className={`h-8 px-3 text-xs font-extrabold ${
                              p?.status === "posted"
                                ? ""
                                : "bg-indigo-700 text-white hover:bg-indigo-800"
                            }`}
                            onClick={() => setEditingWorker(w)}
                          >
                            {p?.status === "posted" ? (
                              <>
                                <Pencil className="size-3.5" /> עדכן תלוש / חשבונית
                              </>
                            ) : (
                              <>
                                <FileText className="size-3.5" /> סגירת שכר / רישום הוצאה
                              </>
                            )}
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
          {!filteredReimbursements.length ? (
            <div className="py-10">
              <EmptyState
                icon={Receipt}
                title={
                  reimbFilter === "pending"
                    ? "אין כרגע בקשות החזר פתוחות לעובדים"
                    : "לא נמצאו החזרי הוצאות לעובדים"
                }
                description="הוצאות שעובדים מדווחים בסיום משמרת בשעון הנוכחות מופיעות כאן אוטומטית, וניתן גם להוסיף החזר ידני."
                action={
                  <Button type="button" size="sm" onClick={() => setManualReimbOpen(true)}>
                    <Plus className="size-4" /> הוסף החזר הוצאה לעובד
                  </Button>
                }
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[980px] border-separate border-spacing-0 text-xs">
                <thead>
                  <tr className="bg-slate-900 text-[11.5px] font-extrabold text-white">
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">תאריך ועובד</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">סוג ופירוט ההוצאה בשטח</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">אירוע משויך</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-center">צילום קבלה</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">סכום להחזר</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-center">סטטוס ופעולות</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredReimbursements.map((r) => (
                    <tr key={r.id} className="transition-colors hover:bg-muted/35">
                      <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 align-middle">
                        <p className="font-extrabold text-foreground">{r.employee_name}</p>
                        <p className="num text-[10.5px] text-muted-foreground">{dateShort(r.expense_date)}</p>
                      </td>

                      <td className="max-w-[280px] border-b border-border/70 px-3 py-2.5 align-middle">
                        <p className="font-bold text-foreground">{r.category_label}</p>
                        {r.description ? (
                          <p className="mt-0.5 truncate text-[11px] text-muted-foreground" title={r.description}>
                            {r.description}
                          </p>
                        ) : null}
                      </td>

                      <td className="border-b border-border/70 px-3 py-2.5 align-middle">
                        {r.event_id ? (
                          <Link
                            to="/events/$id"
                            params={{ id: r.event_id }}
                            className="font-bold text-indigo-900 hover:underline"
                          >
                            {r.event_venue || r.event_title || "תיק אירוע"}
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>

                      <td className="border-b border-border/70 px-3 py-2.5 text-center align-middle">
                        {r.attendance_receipt_id ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 border-emerald-300 bg-emerald-50 px-2.5 text-[11px] font-bold text-emerald-900 hover:bg-emerald-100"
                            onClick={() => setViewingReceiptId(r.attendance_receipt_id)}
                          >
                            <Eye className="size-3.5" /> צפה בקבלה
                          </Button>
                        ) : (
                          <span className="text-[11px] text-muted-foreground">ללא צילום</span>
                        )}
                      </td>

                      <td className="num whitespace-nowrap border-b border-border/70 px-3 py-2.5 text-xs font-black text-rose-700 align-middle">
                        {money(r.amount_gross)}
                      </td>

                      <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 text-center align-middle">
                        {r.status === "pending" ? (
                          <div className="inline-flex flex-wrap items-center justify-center gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              className="h-8 bg-emerald-600 px-2.5 text-xs font-extrabold text-white hover:bg-emerald-700"
                              onClick={() => setPayingReimb(r)}
                            >
                              <CheckCircle2 className="size-3.5" /> החזר ורשום הוצאה
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busyReimbId === r.id}
                              className="h-8 px-2 text-[11px] font-bold"
                              title="סמן שההחזר שולם בתוך תלוש השכר החודשי (ללא רישום שורת הוצאה נפרדת)"
                              onClick={() => void quickUpdateReimbursementStatus(r, "included_in_payroll")}
                            >
                              נכלל בתלוש
                            </Button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-2">
                            <span
                              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-extrabold ${
                                r.status === "reimbursed"
                                  ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                                  : r.status === "included_in_payroll"
                                    ? "border-indigo-300 bg-indigo-50 text-indigo-900"
                                    : "border-slate-300 bg-slate-100 text-slate-600"
                              }`}
                            >
                              {r.status === "reimbursed"
                                ? `הוחזר ונרשם בהוצאות${r.reimbursed_at ? ` (${dateShort(r.reimbursed_at)})` : ""}`
                                : r.status === "included_in_payroll"
                                  ? "נכלל בתלוש השכר"
                                  : "בוטל"}
                            </span>
                            <button
                              type="button"
                              disabled={busyReimbId === r.id}
                              onClick={() => void quickUpdateReimbursementStatus(r, "pending")}
                              title="החזר למצב ממתין"
                              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                            >
                              <RotateCcw className="size-3.5" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <WorkerPayrollDialog
        worker={editingWorker}
        monthKey={monthKey}
        monthLabelHe={`${monthLabelHe} ${effectiveYear}`}
        onOpenChange={(v) => {
          if (!v) setEditingWorker(null);
        }}
        onSaved={refreshAll}
      />

      <ApproveReimbursementDialog
        reimbursement={payingReimb}
        onOpenChange={(v) => {
          if (!v) setPayingReimb(null);
        }}
        onSaved={refreshAll}
      />

      <ManualReimbursementDialog
        open={manualReimbOpen}
        onOpenChange={setManualReimbOpen}
        crewMembers={crewMembers}
        events={events}
        onSaved={refreshAll}
      />

      <Dialog
        open={Boolean(viewingReceiptId)}
        onOpenChange={(v) => {
          if (!v) setViewingReceiptId(null);
        }}
        title="צילום קבלה משעון הנוכחות"
        description={
          receiptPreviewQ.data
            ? `${receiptPreviewQ.data.description || "הוצאה במשמרת"}${
                receiptPreviewQ.data.amount > 0 ? ` · ${money(receiptPreviewQ.data.amount)}` : ""
              }`
            : undefined
        }
        size="md"
        footer={
          <div className="flex justify-between gap-2">
            {receiptPreviewQ.data?.image_data_url ? (
              <Button asChild size="sm" variant="outline">
                <a href={receiptPreviewQ.data.image_data_url} download={`receipt-${viewingReceiptId}.jpg`}>
                  <ExternalLink className="size-3.5" /> הורד תמונה
                </a>
              </Button>
            ) : (
              <span />
            )}
            <Button type="button" onClick={() => setViewingReceiptId(null)}>
              סגירה
            </Button>
          </div>
        }
      >
        <div className="flex min-h-48 items-center justify-center rounded-xl border border-border bg-muted/20 p-3">
          {receiptPreviewQ.isLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> טוען צילום קבלה…
            </div>
          ) : receiptPreviewQ.data?.image_data_url ? (
            <img
              src={receiptPreviewQ.data.image_data_url}
              alt="קבלה של עובד"
              className="max-h-[65vh] w-auto rounded-lg object-contain"
            />
          ) : (
            <p className="text-sm text-muted-foreground">לא נמצאה תמונת קבלה.</p>
          )}
        </div>
      </Dialog>
    </div>
  );
}

function WorkerPayrollDialog({
  worker,
  monthKey,
  monthLabelHe,
  onOpenChange,
  onSaved,
}: {
  worker: EmployeeMonthlyRow | null;
  monthKey: string;
  monthLabelHe: string;
  onOpenChange: (v: boolean) => void;
  onSaved: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [employmentType, setEmploymentType] = useState<WorkerEmploymentType>("payslip");
  const [hourlyRateInput, setHourlyRateInput] = useState("");
  const [minimumTypeInput, setMinimumTypeInput] = useState<DailyMinimumType>("none");
  const [minDailyHoursInput, setMinDailyHoursInput] = useState("");
  const [minDailyPayInput, setMinDailyPayInput] = useState("");
  const [saveWorkerRates, setSaveWorkerRates] = useState(true);
  const [baseGross, setBaseGross] = useState("");
  const [employerCost, setEmployerCost] = useState("");
  const [travelAndAdditions, setTravelAndAdditions] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [expenseDate, setExpenseDate] = useState(`${monthKey}-28`);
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
    if (!worker) return;
    setError(null);
    setPendingFile(null);
    const p = worker.payroll;
    const initRate = p?.hourly_rate && p.hourly_rate > 0 ? p.hourly_rate : worker.hourly_rate;
    const initHours =
      p?.min_daily_hours !== undefined && p?.min_daily_hours !== null
        ? Number(p.min_daily_hours)
        : Number(worker.min_daily_hours || 0);
    const initMin =
      p?.min_daily_pay !== undefined && p?.min_daily_pay !== null
        ? Number(p.min_daily_pay)
        : Number(worker.min_daily_pay || 0);

    let initType: DailyMinimumType = p?.minimum_type || worker.minimum_type || "none";
    if (initType === "none") {
      if (initHours > 0) initType = "hours";
      else if (initMin > 0) initType = "amount";
    }

    setEmploymentType(p?.employment_type || "payslip");
    setHourlyRateInput(initRate > 0 ? String(initRate) : "");
    setMinimumTypeInput(initType);
    setMinDailyHoursInput(initHours > 0 ? String(initHours) : "");
    setMinDailyPayInput(initMin > 0 ? String(initMin) : "");
    setSaveWorkerRates(true);

    setBaseGross(
      p
        ? String(p.base_gross)
        : worker.estimated_base_pay > 0
          ? String(worker.estimated_base_pay)
          : "",
    );
    setEmployerCost(p && p.employer_cost > 0 ? String(p.employer_cost) : "");
    setTravelAndAdditions(
      p
        ? String(p.travel_and_additions)
        : worker.estimated_travel_and_additions > 0
          ? String(worker.estimated_travel_and_additions)
          : "",
    );
    setInvoiceNumber(p?.invoice_number ?? "");
    setExpenseDate(todayISO().startsWith(monthKey) ? todayISO() : `${monthKey}-28`);
    setNotes(p?.notes ?? "");
  }, [worker, monthKey]);

  function recalculateFromRates() {
    if (!worker) return;
    const r = Math.max(0, Number(hourlyRateInput) || 0);
    const minHours = Math.max(0, Number(minDailyHoursInput) || 0);
    const minPay = Math.max(0, Number(minDailyPayInput) || 0);
    const hrs = Number(worker.reported_hours || 0);
    const shifts = Math.max(1, Number(worker.reported_shifts || 0));

    const hourlyTotal = r > 0 ? hrs * r : 0;
    const floorPerShift = computeDailyFloor(minimumTypeInput, r, minHours, minPay);
    const avgHoursPerShift = shifts > 0 ? hrs / shifts : 0;
    const avgHourlyPayPerShift = avgHoursPerShift * r;
    const topup =
      floorPerShift > 0 && shifts > 0 && avgHourlyPayPerShift < floorPerShift
        ? (floorPerShift - avgHourlyPayPerShift) * shifts
        : 0;
    const calcBase = Math.round((hourlyTotal + topup) * 100) / 100;
    setBaseGross(String(calcBase));
    toast.success(
      topup > 0
        ? `חושב ${money(calcBase)} (כולל ~${money(topup)} השלמת מינימום יומי)`
        : `חושב ${money(calcBase)} לפי ${hrs} שעות × ${money(r)} (ללא השלמת מינימום)`,
    );
  }

  const totals = useMemo(() => {
    const base = Math.max(0, Number(baseGross) || 0);
    const emp = employmentType === "payslip" ? Math.max(0, Number(employerCost) || 0) : 0;
    const adds = Math.max(0, Number(travelAndAdditions) || 0);
    const net = Math.round((base + emp + adds) * 100) / 100;
    const vat = employmentType === "freelancer_vat" ? Math.round(net * 0.18 * 100) / 100 : 0;
    const gross = Math.round((net + vat) * 100) / 100;
    return { net, vat, gross };
  }, [baseGross, employerCost, travelAndAdditions, employmentType]);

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

  async function submitPayroll(postToExpenses: boolean) {
    if (!worker) return;
    setError(null);
    if (postToExpenses && totals.gross <= 0) {
      setError("נא להזין סכום שכר או חשבונית גדול מאפס לפני רישום בהוצאות");
      return;
    }

    setBusy(true);
    const res = await authedExpensesFetch("/api/accounting/expenses/employees/payroll", {
      method: "POST",
      body: JSON.stringify({
        month_key: monthKey,
        worker_key: worker.worker_key,
        worker_name: worker.worker_name,
        user_id: worker.user_id,
        crew_member_id: worker.crew_member_id,
        employment_type: employmentType,
        reported_hours: worker.reported_hours,
        reported_shifts: worker.reported_shifts,
        reported_km: worker.reported_km,
        hourly_rate: hourlyRateInput !== "" ? Number(hourlyRateInput) : worker.hourly_rate,
        minimum_type: minimumTypeInput,
        min_daily_hours: minDailyHoursInput !== "" ? Number(minDailyHoursInput) : 0,
        min_daily_pay: minDailyPayInput !== "" ? Number(minDailyPayInput) : 0,
        save_worker_rates: saveWorkerRates,
        base_gross: Number(baseGross) || 0,
        employer_cost: employmentType === "payslip" ? Number(employerCost) || 0 : 0,
        travel_and_additions: Number(travelAndAdditions) || 0,
        invoice_number: invoiceNumber.trim(),
        expense_date: expenseDate,
        notes: notes.trim(),
        post_to_expenses: postToExpenses,
      }),
    });
    const data = await res.json().catch(() => null);

    if (!res.ok || !data?.ok) {
      setBusy(false);
      setError(data?.message || "לא הצלחנו לשמור את נתוני השכר");
      return;
    }

    if (pendingFile && data.expenseId) {
      await authedExpensesFetch(`/api/accounting/expenses/${data.expenseId}/files`, {
        method: "POST",
        body: JSON.stringify(pendingFile),
      }).catch(() => null);
    }

    setBusy(false);
    toast.success(
      postToExpenses
        ? `הוצאת השכר / החשבונית של "${worker.worker_name}" נרשמה ביומן ההוצאות`
        : "טיוטת השכר נשמרה",
    );
    onSaved();
    onOpenChange(false);
  }

  return (
    <Dialog
      open={Boolean(worker)}
      onOpenChange={(v) => {
        if (!busy && !fileBusy) onOpenChange(v);
      }}
      title={worker ? `סגירת שכר / חשבונית — ${worker.worker_name} (${monthLabelHe})` : "סגירת שכר"}
      description="שכר תלוש נרשם ב-0% פטור ממע״מ; חשבונית פרילנסר מורשה מחלצת אוטומטית 18% מע״מ מוכר"
      size="lg"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            ביטול
          </Button>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={busy || fileBusy}
              onClick={() => void submitPayroll(false)}
            >
              שמור כטיוטה
            </Button>
            <Button
              type="button"
              className="bg-indigo-700 text-white hover:bg-indigo-800"
              disabled={busy || fileBusy}
              onClick={() => void submitPayroll(true)}
            >
              {busy ? "שומר…" : "אשר ורשום ביומן ההוצאות"}
            </Button>
          </div>
        </div>
      }
    >
      {worker ? (
        <div className="space-y-4">
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 text-xs text-indigo-950">
            <div className="flex flex-wrap items-center justify-between gap-2 font-extrabold">
              <span>סיכום נתוני החודש במערכת עבור {worker.worker_name}:</span>
              <span className="num">
                {worker.reported_hours} שעות · {worker.reported_shifts} משמרות · {worker.reported_km} ק״מ
              </span>
            </div>
            {worker.estimated_minimum_topup && worker.estimated_minimum_topup > 0 ? (
              <p className="num mt-1 font-extrabold text-amber-900">
                ⚡ זוהו {worker.minimum_days_count || 1} ימים מתחת למינימום היומי — השלמה אוטומטית: {money(worker.estimated_minimum_topup)}
              </p>
            ) : null}
            {worker.dispatch_days > 0 ? (
              <p className="mt-1 text-[11px] font-semibold text-indigo-900">
                ימי שיבוץ בלוח התפעול ({worker.dispatch_days}): {worker.dispatch_events.join(" · ")}
              </p>
            ) : null}
          </div>

          <div className="space-y-2.5 rounded-xl border border-amber-200 bg-amber-50/50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-black text-amber-950">
                הסכם שכר לעובד (תעריף שעתי ומסלול מינימום יומי)
              </span>
              {worker.reported_hours > 0 ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 bg-white text-[11px] font-extrabold"
                  onClick={recalculateFromRates}
                >
                  חשב מחדש משעות החודש
                </Button>
              ) : null}
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="תעריף שעתי (₪)" htmlFor="wp-rate">
                <Input
                  id="wp-rate"
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  value={hourlyRateInput}
                  onChange={(e) => setHourlyRateInput(e.target.value)}
                  placeholder="לדוגמה: 55"
                  className="num h-9 bg-white font-bold"
                />
              </Field>
              <Field label="סוג מינימום יומי" htmlFor="wp-min-type">
                <Select
                  id="wp-min-type"
                  value={minimumTypeInput}
                  onChange={(e) => setMinimumTypeInput(e.target.value as DailyMinimumType)}
                  className="h-9 bg-white font-bold"
                >
                  <option value="none">ללא מינימום יומי</option>
                  <option value="hours">מינימום שעות ליום</option>
                  <option value="amount">מינימום סכום ליום (₪)</option>
                </Select>
              </Field>
              {minimumTypeInput === "hours" ? (
                <Field
                  label="מינימום שעות ליום"
                  htmlFor="wp-min-hours"
                  hint={
                    Number(hourlyRateInput) > 0 && Number(minDailyHoursInput) > 0
                      ? `רצפה: ${money(Number(hourlyRateInput) * Number(minDailyHoursInput))}`
                      : undefined
                  }
                >
                  <Input
                    id="wp-min-hours"
                    type="number"
                    min="0"
                    step="any"
                    inputMode="decimal"
                    value={minDailyHoursInput}
                    onChange={(e) => setMinDailyHoursInput(e.target.value)}
                    placeholder="לדוגמה: 6"
                    className="num h-9 bg-white font-bold"
                  />
                </Field>
              ) : minimumTypeInput === "amount" ? (
                <Field label="מינימום ליום עבודה (₪)" htmlFor="wp-min-day">
                  <Input
                    id="wp-min-day"
                    type="number"
                    min="0"
                    step="any"
                    inputMode="decimal"
                    value={minDailyPayInput}
                    onChange={(e) => setMinDailyPayInput(e.target.value)}
                    placeholder="לדוגמה: 300"
                    className="num h-9 bg-white font-bold"
                  />
                </Field>
              ) : (
                <div className="flex items-center rounded-lg border border-amber-200/80 bg-white/70 px-3 text-[11px] text-muted-foreground">
                  חישוב לפי שעות בפועל בלבד
                </div>
              )}
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-bold text-amber-950">
              <input
                type="checkbox"
                checked={saveWorkerRates}
                onChange={(e) => setSaveWorkerRates(e.target.checked)}
                className="size-3.5 rounded accent-indigo-600"
              />
              <span>שמור הסכם זה בכרטיס העובד לחודשים הבאים</span>
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="סוג התקשרות ומסלול מע״מ *" htmlFor="wp-type">
              <Select
                id="wp-type"
                value={employmentType}
                onChange={(e) => setEmploymentType(e.target.value as WorkerEmploymentType)}
              >
                {(Object.keys(EMPLOYMENT_TYPE_LABELS) as WorkerEmploymentType[]).map((k) => (
                  <option key={k} value={k}>
                    {EMPLOYMENT_TYPE_LABELS[k]}
                  </option>
                ))}
              </Select>
            </Field>

            <Field label="תאריך רישום / תשלום בהוצאות" htmlFor="wp-date">
              <Input
                id="wp-date"
                type="date"
                value={expenseDate}
                onChange={(e) => setExpenseDate(e.target.value)}
                className="h-10"
              />
            </Field>
          </div>

          {employmentType === "payslip" ? (
            <div className="grid gap-3 sm:grid-cols-3">
              <Field
                label="שכר ברוטו בתלוש (₪) *"
                htmlFor="wp-base"
                hint={
                  worker.estimated_base_pay > 0
                    ? `לפי שעון ומינימום: ${money(worker.estimated_base_pay)}`
                    : undefined
                }
              >
                <Input
                  id="wp-base"
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  value={baseGross}
                  onChange={(e) => setBaseGross(e.target.value)}
                  placeholder="0"
                  className="num h-10 font-bold"
                />
              </Field>

              <Field
                label="נסיעות / ק״מ ותוספות (₪)"
                htmlFor="wp-adds"
                hint={
                  worker.estimated_travel_and_additions > 0
                    ? `לפי ק״מ ובונוסים: ${money(worker.estimated_travel_and_additions)}`
                    : undefined
                }
              >
                <Input
                  id="wp-adds"
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  value={travelAndAdditions}
                  onChange={(e) => setTravelAndAdditions(e.target.value)}
                  placeholder="0"
                  className="num h-10 font-bold"
                />
              </Field>

              <Field
                label="עלות מעסיק נוספת מתלוש רו״ח (₪)"
                htmlFor="wp-emp-cost"
                hint="בט״ל מעסיק, פנסיה ופיצויים"
              >
                <Input
                  id="wp-emp-cost"
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  value={employerCost}
                  onChange={(e) => setEmployerCost(e.target.value)}
                  placeholder="0"
                  className="num h-10 font-bold"
                />
              </Field>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-3">
              <Field
                label={
                  employmentType === "freelancer_vat"
                    ? "סכום החשבונית לפני מע״מ (₪) *"
                    : "סכום הקבלה לתשלום (₪) *"
                }
                htmlFor="wp-free-base"
              >
                <Input
                  id="wp-free-base"
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  value={baseGross}
                  onChange={(e) => setBaseGross(e.target.value)}
                  placeholder="0"
                  className="num h-10 font-bold"
                />
              </Field>

              <Field label="נסיעות / תוספות נוספות לפני מע״מ (₪)" htmlFor="wp-free-adds">
                <Input
                  id="wp-free-adds"
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  value={travelAndAdditions}
                  onChange={(e) => setTravelAndAdditions(e.target.value)}
                  placeholder="0"
                  className="num h-10 font-bold"
                />
              </Field>

              <Field label="מס׳ חשבונית / קבלה של הטכנאי" htmlFor="wp-inv">
                <Input
                  id="wp-inv"
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                  placeholder="לדוגמה: 2048"
                  className="num h-10"
                />
              </Field>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
            <div className="space-y-0.5">
              <span className="font-extrabold text-slate-900">סה״כ יירשם ביומן ההוצאות:</span>
              <p className="text-[11px] text-muted-foreground">
                {employmentType === "freelancer_vat"
                  ? `לפני מע״מ: ${money(totals.net)} + מע״מ מוכר לקיזוז: ${money(totals.vat)}`
                  : "0% פטור ממע״מ (לא משפיע על דוח המע״מ)"}
              </p>
            </div>
            <span className="num text-lg font-black text-rose-700">{money(totals.gross)}</span>
          </div>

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
                  : employmentType === "payslip"
                    ? "צרף ריכוז תלוש PDF (אופציונלי)"
                    : "צרף חשבונית פרילנסר (PDF / תמונה)"}
              </Button>
            </div>
          </div>

          <Field label="הערות פנימיות להנה״ח" htmlFor="wp-notes">
            <Textarea
              id="wp-notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="פירוט אירועים, בונוס מיוחד או הערה לתלוש…"
            />
          </Field>

          {error ? (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}

function ApproveReimbursementDialog({
  reimbursement,
  onOpenChange,
  onSaved,
}: {
  reimbursement: EmployeeReimbursementRow | null;
  onOpenChange: (v: boolean) => void;
  onSaved: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<ExpensePaymentMethod>("bit_paybox");
  const [reimbursedAt, setReimbursedAt] = useState(todayISO());
  const [hasTaxInvoice, setHasTaxInvoice] = useState(false);
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [pendingFile, setPendingFile] = useState<{
    file_name: string;
    mime: string;
    data_url: string;
  } | null>(null);
  const [fileBusy, setFileBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!reimbursement) return;
    setError(null);
    setPendingFile(null);
    setPaymentMethod("bit_paybox");
    setReimbursedAt(todayISO());
    setHasTaxInvoice(reimbursement.has_tax_invoice);
    setInvoiceNumber(reimbursement.invoice_number ?? "");
  }, [reimbursement]);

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
  }

  async function handleConfirm(e: React.FormEvent) {
    e.preventDefault();
    if (!reimbursement) return;
    setError(null);
    setBusy(true);

    const res = await authedExpensesFetch("/api/accounting/expenses/employees/reimbursements", {
      method: "POST",
      body: JSON.stringify({
        id: reimbursement.id,
        status: "reimbursed",
        payment_method: paymentMethod,
        reimbursed_at: reimbursedAt || todayISO(),
        has_tax_invoice: hasTaxInvoice,
        invoice_number: invoiceNumber.trim(),
      }),
    });
    const data = await res.json().catch(() => null);

    if (!res.ok || !data?.ok) {
      setBusy(false);
      setError(data?.message || "אישור ההחזר נכשל");
      return;
    }

    if (pendingFile && data.expenseId) {
      await authedExpensesFetch(`/api/accounting/expenses/${data.expenseId}/files`, {
        method: "POST",
        body: JSON.stringify(pendingFile),
      }).catch(() => null);
    }

    setBusy(false);
    toast.success(`ההחזר ל"${reimbursement.employee_name}" אושר ונרשם אוטומטית ביומן ההוצאות`);
    onSaved();
    onOpenChange(false);
  }

  return (
    <Dialog
      open={Boolean(reimbursement)}
      onOpenChange={onOpenChange}
      title="אישור החזר הוצאה לעובד ורישום ביומן ההוצאות"
      description={
        reimbursement
          ? `${reimbursement.employee_name} · ${reimbursement.category_label} (${money(reimbursement.amount_gross)})`
          : undefined
      }
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            ביטול
          </Button>
          <Button
            type="submit"
            form="approve-reimb-form"
            className="bg-emerald-600 text-white hover:bg-emerald-700"
            disabled={busy || fileBusy}
          >
            {busy ? "מעדכן…" : "אשר החזר ורשום הוצאה"}
          </Button>
        </div>
      }
    >
      {reimbursement ? (
        <form id="approve-reimb-form" onSubmit={handleConfirm} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label="איך הוחזר הכסף לעובד?" htmlFor="ar-method">
              <Select
                id="ar-method"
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

            <Field label="תאריך ביצוע ההחזר" htmlFor="ar-date">
              <Input
                id="ar-date"
                type="date"
                value={reimbursedAt}
                onChange={(e) => setReimbursedAt(e.target.value)}
                className="h-10"
              />
            </Field>
          </div>

          <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-extrabold text-foreground">
              <input
                type="checkbox"
                checked={hasTaxInvoice}
                onChange={(e) => setHasTaxInvoice(e.target.checked)}
                className="size-4 rounded accent-indigo-600"
              />
              <span>קיימת חשבונית מס ע״ש החברה (לחילוץ 18% מע״מ מוכר לקיזוז)</span>
            </label>

            {hasTaxInvoice ? (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Input
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                  placeholder="מספר חשבונית מס"
                  className="num h-9 w-44 bg-white text-xs"
                />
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
                  className="bg-white text-xs"
                >
                  <Paperclip className="size-3.5" />
                  {pendingFile ? pendingFile.file_name : "צרף קובץ חשבונית"}
                </Button>
              </div>
            ) : (
              <p className="text-[11px] text-muted-foreground">
                ללא חשבונית מס — ההחזר יירשם ביומן ההוצאות ב-0% מע״מ.
              </p>
            )}
          </div>

          {error ? (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          ) : null}
        </form>
      ) : null}
    </Dialog>
  );
}

function ManualReimbursementDialog({
  open,
  onOpenChange,
  crewMembers,
  events,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  crewMembers: CrewMember[];
  events: EventRow[];
  onSaved: () => void;
}) {
  const [crewMemberId, setCrewMemberId] = useState("");
  const [employeeName, setEmployeeName] = useState("");
  const [expenseDate, setExpenseDate] = useState(todayISO());
  const [categoryLabel, setCategoryLabel] = useState("אש״ל / ארוחה במשמרת");
  const [amountGross, setAmountGross] = useState("");
  const [description, setDescription] = useState("");
  const [eventId, setEventId] = useState("");
  const [hasTaxInvoice, setHasTaxInvoice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setCrewMemberId("");
    setEmployeeName("");
    setExpenseDate(todayISO());
    setCategoryLabel("אש״ל / ארוחה במשמרת");
    setAmountGross("");
    setDescription("");
    setEventId("");
    setHasTaxInvoice(false);
  }, [open]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const chosenCrew = crewMembers.find((c) => c.id === crewMemberId);
    const finalName = chosenCrew?.full_name || employeeName.trim();
    const amt = Number(amountGross);
    if (!finalName) {
      setError("נא לבחור איש צוות או להזין שם עובד");
      return;
    }
    if (!Number.isFinite(amt) || amt <= 0) {
      setError("נא להזין סכום החזר גדול מאפס");
      return;
    }

    setBusy(true);
    const res = await authedExpensesFetch("/api/accounting/expenses/employees/reimbursements", {
      method: "POST",
      body: JSON.stringify({
        crew_member_id: chosenCrew?.id || null,
        user_id: chosenCrew?.user_id || null,
        employee_name: finalName,
        expense_date: expenseDate,
        category_label: categoryLabel,
        amount_gross: amt,
        description: description.trim(),
        event_id: eventId || null,
        has_tax_invoice: hasTaxInvoice,
      }),
    });
    const data = await res.json().catch(() => null);
    setBusy(false);

    if (!res.ok || !data?.ok) {
      setError(data?.message || "שמירת בקשת ההחזר נכשלה");
      return;
    }

    toast.success("בקשת ההחזר נוספה לקופת ההחזרים לעובדים");
    onSaved();
    onOpenChange(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="רישום בקשת החזר הוצאה לעובד"
      description="עבור עובד ששילם מכיסו בשטח (חניה, דלק, אש״ל או קניית ציוד דחוף) ושלח קבלה"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            ביטול
          </Button>
          <Button type="submit" form="manual-reimb-form" disabled={busy}>
            {busy ? "שומר…" : "הוסף לקופת ההחזרים"}
          </Button>
        </div>
      }
    >
      <form id="manual-reimb-form" onSubmit={handleSave} className="space-y-3.5">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="בחירת איש צוות *" htmlFor="mr-crew">
            <Select
              id="mr-crew"
              value={crewMemberId}
              onChange={(e) => {
                const id = e.target.value;
                setCrewMemberId(id);
                const cm = crewMembers.find((c) => c.id === id);
                if (cm) setEmployeeName(cm.full_name);
              }}
            >
              <option value="">— בחר מהרשימה או הקלד ידנית —</option>
              {crewMembers.map((cm) => (
                <option key={cm.id} value={cm.id}>
                  {cm.full_name}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="שם העובד" htmlFor="mr-name">
            <Input
              id="mr-name"
              value={employeeName}
              onChange={(e) => setEmployeeName(e.target.value)}
              placeholder="שם העובד להחזר"
              className="h-10"
            />
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="סכום ששולם (₪) *" htmlFor="mr-amount">
            <Input
              id="mr-amount"
              type="number"
              min="0"
              step="any"
              inputMode="decimal"
              value={amountGross}
              onChange={(e) => setAmountGross(e.target.value)}
              placeholder="0"
              className="num h-10 font-bold"
            />
          </Field>

          <Field label="סוג ההוצאה" htmlFor="mr-cat">
            <Select id="mr-cat" value={categoryLabel} onChange={(e) => setCategoryLabel(e.target.value)}>
              <option value="אש״ל / ארוחה במשמרת">אש״ל / ארוחה במשמרת</option>
              <option value="חניה / נסיעה באירוע">חניה / נסיעה באירוע</option>
              <option value="הוצאה בשטח (ציוד/מתכלים)">הוצאה בשטח (ציוד/מתכלים)</option>
              <option value="תדלוק / שטיפת רכב חברה">תדלוק / שטיפת רכב חברה</option>
            </Select>
          </Field>

          <Field label="תאריך ההוצאה" htmlFor="mr-date">
            <Input
              id="mr-date"
              type="date"
              value={expenseDate}
              onChange={(e) => setExpenseDate(e.target.value)}
              className="h-10"
            />
          </Field>
        </div>

        <Field label="שיוך לאירוע (אופציונלי)" htmlFor="mr-event">
          <Select id="mr-event" value={eventId} onChange={(e) => setEventId(e.target.value)}>
            <option value="">— ללא אירוע ספציפי —</option>
            {events.slice(0, 100).map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.title} · {dateShort(ev.event_date)}
              </option>
            ))}
          </Select>
        </Field>

        <Field label="פירוט" htmlFor="mr-desc">
          <Input
            id="mr-desc"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="לדוגמה: חניון מרכז הקונגרסים / כבל HDMI דחוף באירוע"
            className="h-10"
          />
        </Field>

        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-bold text-foreground">
          <input
            type="checkbox"
            checked={hasTaxInvoice}
            onChange={(e) => setHasTaxInvoice(e.target.checked)}
            className="size-4 rounded accent-indigo-600"
          />
          <span>העובד מסר חשבונית מס ע״ש החברה</span>
        </label>

        {error ? (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}
// END OF FILE - src/components/finance/expenses-employees-panel.tsx
