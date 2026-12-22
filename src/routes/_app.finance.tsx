import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowUpDown,
  Briefcase,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FileCheck2,
  FileSpreadsheet,
  Loader2,
  Lock,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Plus,
  Printer,
  Receipt,
  RotateCcw,
  Scale,
  Search,
  ShieldAlert,
  Trash2,
  TrendingDown,
  UserCheck,
  Users,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/hooks/use-session";
import {
  useClients,
  useCrewMembers,
  useEvents,
  useFinance,
  useProfiles,
  useQuotes,
} from "@/hooks/use-data";
import { dataApiToken, db } from "@/integrations/neon/client";
import { notifyDataChanged } from "@/lib/data-events";
import { dateShort, money, num, todayISO, weekdayShort } from "@/lib/format";
import { EVENT_STATUSES, formatStatusLabel } from "@/lib/status-labels";
import { EmptyState, ErrorState, NoAccess, PageSkeleton, StatusPill } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox, Field, Select, Textarea } from "@/components/ui/controls";
import { ConfirmDialog, Dialog } from "@/components/ui/overlay";
import { EventForm } from "@/components/event-form";
import { ClientForm } from "@/components/clients/client-form";
import { QuoteImportButton } from "@/components/quotes/quote-import-window";
import { ClientDocumentWhatsappDialog } from "@/components/whatsapp/client-document-whatsapp-dialog";
import {
  AccountingDocumentEmailDialog,
  AccountingIssueVerifyDialog,
  hasValidIsraeliTaxId,
  type ClientWithTax,
  type PaperlessIssuedDocRow,
} from "@/components/quotes/accounting-hub-dialogs";
import {
  ExpensesLedgerPanel,
  type AccountingExpenseRow,
  type AccountingExpenseRule,
  type AccountingVehicleOption,
} from "@/components/finance/expenses-ledger-panel";
import { ExpensesEmployeesPanel } from "@/components/finance/expenses-employees-panel";
import { ExpensesImportPanel } from "@/components/finance/expenses-import-panel";
import { VendorReconciliationPanel } from "@/components/finance/vendor-reconciliation-panel";
import type { EventRow, Quote } from "@/lib/types";

export const Route = createFileRoute("/_app/finance")({ component: AccountingHubPage });

type AccountingMainTab = "income" | "expenses" | "subcontractors" | "reconciliation";
type ExpensesSubView = "ledger" | "employees" | "import";
type SubcontractorSubView = "assignments" | "directory";
type SubcontractorVatMode = "plus_vat" | "included" | "exempt";

type SubcontractorDirectoryRow = {
  id: string;
  name: string;
  contact_name: string;
  phone: string;
  email: string;
  tax_id: string;
  specialty: string;
  payment_terms: string;
  notes: string;
  is_active: boolean;
  assignments_count: number;
  unpaid_gross: number;
  paid_gross: number;
  ready_to_pay_gross: number;
};

type SubcontractorAssignmentRow = {
  id: string;
  quote_id: string;
  quote_number: string | null;
  quote_status: string | null;
  quote_grand_total: number;
  quote_vat_rate: number;
  event_id: string | null;
  event_title: string | null;
  event_date: string | null;
  event_venue: string | null;
  event_status: string | null;
  client_id: string | null;
  client_name: string;
  client_paid: boolean;
  can_pay_subcontractor: boolean;
  subcontractor_id: string;
  subcontractor_name: string;
  subcontractor_contact_name: string;
  subcontractor_phone: string;
  subcontractor_tax_id: string;
  subcontractor_specialty: string;
  service_description: string;
  amount_input: number;
  vat_mode: SubcontractorVatMode;
  amount_net: number;
  amount_gross: number;
  payment_status: "pending" | "approved_to_pay" | "paid";
  subcontractor_invoice_number: string;
  paid_at: string;
  finance_entry_id: string | null;
  notes: string;
};

const GREGORIAN_MONTHS = [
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

async function authedApiFetch(url: string, init?: RequestInit): Promise<Response> {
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

function vatModeLabel(mode: SubcontractorVatMode): string {
  if (mode === "included") return "כולל מע״מ";
  if (mode === "exempt") return "פטור / ללא מע״מ";
  return "+ מע״מ";
}

function WhatsappLogoIcon({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91C21.95 6.45 17.5 2 12.04 2Zm5.82 14.01c-.24.68-1.41 1.3-1.95 1.38-.5.08-1.13.11-1.83-.11-.42-.14-.97-.32-1.66-.62-2.92-1.26-4.83-4.2-4.98-4.39-.14-.19-1.19-1.58-1.19-3.02 0-1.44.75-2.14 1.02-2.44.27-.29.59-.37.79-.37.2 0 .39 0 .57.01.18.01.43-.07.67.51.24.59.83 2.03.9 2.18.07.15.12.32.02.51-.1.2-.15.32-.29.49-.15.17-.31.38-.44.51-.15.15-.3.31-.13.6.17.29.76 1.25 1.63 2.02 1.12 1 2.06 1.31 2.35 1.46.29.15.46.12.63-.07.17-.2.73-.85.92-1.14.2-.29.39-.24.66-.15.27.1 1.71.81 2 .95.29.15.49.22.56.34.07.12.07.71-.17 1.39Z" />
    </svg>
  );
}

type QuoteWithPaperless = Quote & {
  updated_at?: string | null;
  paperless_document_number?: string | null;
  paperless_url?: string | null;
  paperless_document_id?: string | null;
};

type AccountingRow = {
  event: EventRow;
  evYear: string;
  evMonth: string;
  client: ClientWithTax | null;
  clientName: string;
  hasTaxId: boolean;
  latestQuote: QuoteWithPaperless | null;
  eventAmount: number;
  received: number;
  due: number;
  proformaDoc: PaperlessIssuedDocRow | null;
  taxInvoiceDoc: PaperlessIssuedDocRow | null;
  totalLinkedDocs: number;
};

function statusSelectTone(status: string): string {
  if (status === "שולם" || status === "הושלם") return "border-emerald-300 bg-emerald-50 text-emerald-900";
  if (status === "ממתין לתשלום") return "border-rose-300 bg-rose-50 text-rose-900";
  if (status === "נסגר" || status === "מאושר") return "border-indigo-300 bg-indigo-50 text-indigo-900";
  if (status === "בוטל") return "border-slate-300 bg-slate-100 text-slate-600";
  return "border-amber-300 bg-amber-50 text-amber-950";
}

function AccountingHubPage() {
  const { user, profile, isAdmin, isSuperAdmin, can } = useSession();
  const qc = useQueryClient();

  // חסימה מוחלטת לצוות שטח ומחסן
  const isFieldOrWarehouse =
    !isSuperAdmin && !isAdmin && (profile?.role === "crew" || profile?.role === "warehouse");
  // גישה מלאה להכנסות, הוצאות והתחשבנות ספקים: מנהל והנהלת חשבונות בלבד
  const canAccessFullAccounting =
    !isFieldOrWarehouse && (isSuperAdmin || isAdmin || profile?.role === "accounting");
  // גישה ללשונית קבלני משנה: מנהל, הנהלת חשבונות וצוות המשרד
  const canAccessSubcontractorsTab =
    !isFieldOrWarehouse &&
    (canAccessFullAccounting || profile?.role === "sales" || can("quotes", "edit") || can("finance", "view"));

  const [activeTab, setActiveTab] = useState<AccountingMainTab>(() => {
    try {
      const saved = sessionStorage.getItem("accounting.activeTab");
      if (
        saved === "income" ||
        saved === "expenses" ||
        saved === "subcontractors" ||
        saved === "reconciliation"
      ) {
        return saved;
      }
    } catch {
      /* ignore */
    }
    return "income";
  });

  const effectiveTab: AccountingMainTab = canAccessFullAccounting ? activeTab : "subcontractors";

  function switchMainTab(next: AccountingMainTab) {
    if (!canAccessFullAccounting && next !== "subcontractors") return;
    setActiveTab(next);
    try {
      sessionStorage.setItem("accounting.activeTab", next);
    } catch {
      /* ignore */
    }
  }

  const eventsQ = useEvents(canAccessSubcontractorsTab);
  const clientsQ = useClients(canAccessSubcontractorsTab);
  const quotesQ = useQuotes(canAccessSubcontractorsTab);
  const financeQ = useFinance(canAccessFullAccounting);
  const profilesQ = useProfiles(canAccessFullAccounting);
  const crewQ = useCrewMembers(canAccessFullAccounting);

  const hubMetaQ = useQuery({
    queryKey: ["accounting_hub_meta"],
    enabled: canAccessFullAccounting,
    staleTime: 10_000,
    queryFn: async () => {
      const res = await authedApiFetch("/api/accounting/hub-meta");
      if (!res.ok) {
        return {
          paperlessDocuments: [] as PaperlessIssuedDocRow[],
          extraFilesByEvent: {} as Record<string, number>,
        };
      }
      const data = await res.json().catch(() => null);
      return {
        paperlessDocuments: (data?.paperlessDocuments ?? []) as PaperlessIssuedDocRow[],
        extraFilesByEvent: (data?.extraFilesByEvent ?? {}) as Record<string, number>,
      };
    },
  });

  const accountingExpensesQ = useQuery({
    queryKey: ["accounting_expenses"],
    enabled: canAccessFullAccounting,
    staleTime: 10_000,
    queryFn: async () => {
      const res = await authedApiFetch("/api/accounting/expenses?year=all&month=all");
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        throw new Error(data?.message || "לא הצלחנו לטעון את מרכז ההוצאות");
      }
      return {
        expenses: (data.expenses ?? []) as AccountingExpenseRow[],
        rules: (data.rules ?? []) as AccountingExpenseRule[],
        vehicles: (data.vehicles ?? []) as AccountingVehicleOption[],
      };
    },
  });

  const reconOverviewQ = useQuery({
    queryKey: ["accounting_reconciliations", "overview"],
    enabled: canAccessFullAccounting,
    staleTime: 15_000,
    queryFn: async () => {
      const res = await authedApiFetch("/api/accounting/reconciliations");
      if (!res.ok) return { accountsCount: 0 };
      const data = await res.json().catch(() => null);
      const list = Array.isArray(data?.accounts) ? data.accounts : [];
      return { accountsCount: list.length };
    },
  });

  const subcontractorsQ = useQuery({
    queryKey: ["subcontractors"],
    enabled: canAccessSubcontractorsTab,
    staleTime: 10_000,
    queryFn: async () => {
      const res = await authedApiFetch("/api/subcontractors");
      if (!res.ok) throw new Error("לא הצלחנו לטעון את מאגר קבלני המשנה");
      const data = await res.json();
      return {
        subcontractors: (data?.subcontractors ?? []) as SubcontractorDirectoryRow[],
        permissions: (data?.permissions ?? { canEditAgreement: false, canEditPayment: false }) as {
          canEditAgreement: boolean;
          canEditPayment: boolean;
        },
      };
    },
  });

  const subAssignmentsQ = useQuery({
    queryKey: ["subcontractor_assignments"],
    enabled: canAccessSubcontractorsTab,
    staleTime: 10_000,
    queryFn: async () => {
      const res = await authedApiFetch("/api/subcontractors/assignments");
      if (!res.ok) throw new Error("לא הצלחנו לטעון את חיובי קבלני המשנה");
      const data = await res.json();
      return (data?.assignments ?? []) as SubcontractorAssignmentRow[];
    },
  });

  const currentYear = String(new Date().getFullYear());
  const [selectedYear, setSelectedYear] = useState<string>(currentYear);
  const [selectedMonth, setSelectedMonth] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [updatingStatusId, setUpdatingStatusId] = useState<string | null>(null);

  const [eventFormOpen, setEventFormOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<EventRow | null>(null);
  const [editingClient, setEditingClient] = useState<ClientWithTax | null>(null);
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const [entryOpen, setEntryOpen] = useState(false);
  const [entryDefaultKind, setEntryDefaultKind] = useState<string>("תשלום");

  // מצבי תצוגה וסינון ללשונית הוצאות
  const [expensesSubView, setExpensesSubView] = useState<ExpensesSubView>("ledger");
  const [expenseYear, setExpenseYear] = useState<string>(currentYear);
  const [expenseMonth, setExpenseMonth] = useState<string>("all");

  // מצבי סינון ועריכה ללשונית קבלני משנה
  const [subView, setSubView] = useState<SubcontractorSubView>("assignments");
  const [subYear, setSubYear] = useState<string>("all");
  const [subSearch, setSubSearch] = useState("");
  const [subFilterContractorId, setSubFilterContractorId] = useState<string>("all");
  const [subFilterEventId, setSubFilterEventId] = useState<string>("all");
  const [subPayFilter, setSubPayFilter] = useState<"all" | "ready_to_pay" | "waiting_client" | "paid">("all");

  const [contractorModalOpen, setContractorModalOpen] = useState(false);
  const [editingContractor, setEditingContractor] = useState<SubcontractorDirectoryRow | null>(null);
  const [deletingContractor, setDeletingContractor] = useState<SubcontractorDirectoryRow | null>(null);

  const [assignModalOpen, setAssignModalOpen] = useState(false);
  const [editingAssignment, setEditingAssignment] = useState<SubcontractorAssignmentRow | null>(null);
  const [deletingAssignment, setDeletingAssignment] = useState<SubcontractorAssignmentRow | null>(null);
  const [payModalTarget, setPayModalTarget] = useState<SubcontractorAssignmentRow | null>(null);

  const [issueTarget, setIssueTarget] = useState<{
    mode: "proforma" | "tax_invoice";
    row: AccountingRow;
  } | null>(null);

  const [waTarget, setWaTarget] = useState<AccountingRow | null>(null);
  const [emailTarget, setEmailTarget] = useState<AccountingRow | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const tabsBarRef = useRef<HTMLDivElement>(null);
  const headerCardRef = useRef<HTMLDivElement>(null);
  const tableZoneRef = useRef<HTMLDivElement>(null);
  const desktopScrollRef = useRef<HTMLDivElement>(null);
  const mobileScrollRef = useRef<HTMLDivElement>(null);
  const [tableHeight, setTableHeight] = useState<number | null>(null);

  // נעילת החלק העליון במקומו וחישוב מדויק של גובה אזור הגלילה של טבלת ההכנסות בלבד
  useLayoutEffect(() => {
    if (
      !canAccessFullAccounting ||
      effectiveTab !== "income" ||
      eventsQ.isLoading ||
      clientsQ.isLoading ||
      quotesQ.isLoading
    ) {
      document.documentElement.style.overflowY = "";
      document.body.style.overflowY = "";
      return;
    }

    function updateHeight() {
      const zone = tableZoneRef.current;
      if (!zone) return;
      if (window.scrollY !== 0 && window.innerHeight >= 520) {
        window.scrollTo(0, 0);
      }
      const vh = window.visualViewport?.height ?? window.innerHeight;
      const zoneTop = zone.getBoundingClientRect().top;
      const isDesktop = window.innerWidth >= 1024;
      const bottomClearance = isDesktop ? 14 : 76;
      const nextH = Math.max(240, Math.floor(vh - zoneTop - bottomClearance));
      setTableHeight((prev) => (prev === nextH ? prev : nextH));
    }

    updateHeight();
    const raf = requestAnimationFrame(updateHeight);

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateHeight) : null;
    if (ro && tabsBarRef.current) ro.observe(tabsBarRef.current);
    if (ro && headerCardRef.current) ro.observe(headerCardRef.current);
    if (ro && rootRef.current?.parentElement) ro.observe(rootRef.current.parentElement);

    window.addEventListener("resize", updateHeight);
    window.visualViewport?.addEventListener("resize", updateHeight);

    const prevHtmlOverflow = document.documentElement.style.overflowY;
    const prevBodyOverflow = document.body.style.overflowY;
    if (window.innerHeight >= 520) {
      document.documentElement.style.overflowY = "hidden";
      document.body.style.overflowY = "hidden";
    }

    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener("resize", updateHeight);
      window.visualViewport?.removeEventListener("resize", updateHeight);
      document.documentElement.style.overflowY = prevHtmlOverflow;
      document.body.style.overflowY = prevBodyOverflow;
    };
  }, [canAccessFullAccounting, effectiveTab, eventsQ.isLoading, clientsQ.isLoading, quotesQ.isLoading]);

  useEffect(() => {
    desktopScrollRef.current?.scrollTo({ top: 0 });
    mobileScrollRef.current?.scrollTo({ top: 0 });
  }, [selectedYear, selectedMonth, statusFilter, search, sortDir]);

  const events = eventsQ.data ?? [];
  const clients = (clientsQ.data ?? []) as ClientWithTax[];
  const quotes = (quotesQ.data ?? []) as QuoteWithPaperless[];
  const finance = financeQ.data ?? [];
  const profiles = profilesQ.data ?? [];
  const crewMembers = crewQ.data ?? [];
  const paperlessDocs = hubMetaQ.data?.paperlessDocuments ?? [];
  const extraFilesByEvent = hubMetaQ.data?.extraFilesByEvent ?? {};

  const allAccountingExpenses = accountingExpensesQ.data?.expenses ?? [];
  const expenseRules = accountingExpensesQ.data?.rules ?? [];
  const companyVehicles = accountingExpensesQ.data?.vehicles ?? [];
  const reconAccountsCount = reconOverviewQ.data?.accountsCount ?? 0;

  const subcontractors = subcontractorsQ.data?.subcontractors ?? [];
  const subAssignmentsRaw = subAssignmentsQ.data ?? [];

  const canEditSubAgreement =
    canAccessFullAccounting || Boolean(subcontractorsQ.data?.permissions?.canEditAgreement);
  const canEditSubPayment =
    canAccessFullAccounting || Boolean(subcontractorsQ.data?.permissions?.canEditPayment);

  const eventById = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);

  // סנכרון חי בין סטטוס האירוע בלשונית ההכנסות לבין מצב החוב לקבלן המשנה
  const subAssignments = useMemo(() => {
    return subAssignmentsRaw.map((a) => {
      const liveEv = a.event_id ? eventById.get(a.event_id) : undefined;
      const liveStatus = liveEv ? liveEv.status : a.event_status;
      const livePaid = liveStatus === "שולם";
      return {
        ...a,
        event_status: liveStatus,
        client_paid: livePaid,
        can_pay_subcontractor: livePaid,
      };
    });
  }, [subAssignmentsRaw, eventById]);

  const subAssignmentsByEventId = useMemo(() => {
    const map = new Map<string, SubcontractorAssignmentRow[]>();
    for (const a of subAssignments) {
      if (!a.event_id) continue;
      const list = map.get(a.event_id) ?? [];
      list.push(a);
      map.set(a.event_id, list);
    }
    return map;
  }, [subAssignments]);

  const availableYears = useMemo(() => {
    const baseNum = Number(currentYear) || 2026;
    const yearSet = new Set<string>([
      String(baseNum + 1),
      String(baseNum),
      String(baseNum - 1),
      String(baseNum - 2),
    ]);
    for (const ev of events) {
      const y = String(ev.event_date ?? "").slice(0, 4);
      if (/^\d{4}$/.test(y)) yearSet.add(y);
    }
    for (const exp of allAccountingExpenses) {
      const y = String(exp.charge_date || exp.expense_date || "").slice(0, 4);
      if (/^\d{4}$/.test(y)) yearSet.add(y);
    }
    return Array.from(yearSet).sort((a, b) => b.localeCompare(a));
  }, [events, allAccountingExpenses, currentYear]);

  const rows = useMemo<AccountingRow[]>(() => {
    const clientById = new Map(clients.map((c) => [c.id, c]));
    const quotesByEvent = new Map<string, QuoteWithPaperless[]>();
    for (const q of quotes) {
      if (!q.event_id) continue;
      const list = quotesByEvent.get(q.event_id) ?? [];
      list.push(q);
      quotesByEvent.set(q.event_id, list);
    }
    for (const list of quotesByEvent.values()) {
      list.sort((a, b) =>
        String(b.updated_at ?? b.created_at ?? "").localeCompare(String(a.updated_at ?? a.created_at ?? "")),
      );
    }

    return events.map((event) => {
      const iso = String(event.event_date ?? "");
      const evYear = iso.slice(0, 4);
      const evMonth = iso.slice(5, 7);

      const evQuotes = quotesByEvent.get(event.id) ?? [];
      const latestQuote = evQuotes[0] ?? null;
      const effClientId = event.client_id || latestQuote?.client_id || null;
      const client = effClientId ? clientById.get(effClientId) ?? null : null;
      const clientName = client?.name?.trim() || latestQuote?.client_name?.trim() || event.title || "—";
      const hasTaxId = hasValidIsraeliTaxId(client?.tax_id);

      const quoteAmount = latestQuote ? Number(latestQuote.grand_total ?? 0) || 0 : 0;
      const eventAmount = quoteAmount > 0 ? quoteAmount : Number(event.total_amount ?? 0) || 0;

      const entries = finance.filter((f) => f.event_id === event.id);
      const invoiced = entries.filter((f) => f.kind === "חשבונית").reduce((s, f) => s + Number(f.amount ?? 0), 0);
      const manualReceived = entries
        .filter((f) => f.kind === "תשלום" && f.status === "שולם")
        .reduce((s, f) => s + Number(f.amount ?? 0), 0);

      const isPaidStatus = event.status === "שולם";
      const received = isPaidStatus ? (eventAmount > 0 ? eventAmount : manualReceived) : manualReceived;
      const due = isPaidStatus ? 0 : Math.max(0, (invoiced || eventAmount) - manualReceived);

      const evPaperless = paperlessDocs.filter(
        (pd) => pd.event_id === event.id || (latestQuote && pd.quote_id === latestQuote.id),
      );
      const proformaDoc = evPaperless.find((pd) => pd.doc_type === "payment_request") ?? null;
      const taxInvoiceDoc = evPaperless.find((pd) => pd.doc_type !== "payment_request") ?? null;

      const legacyQuotePaperless =
        !proformaDoc && !taxInvoiceDoc && (latestQuote?.paperless_document_number || latestQuote?.paperless_url)
          ? 1
          : 0;
      const totalLinkedDocs =
        evQuotes.length + evPaperless.length + legacyQuotePaperless + (extraFilesByEvent[event.id] || 0);

      return {
        event,
        evYear,
        evMonth,
        client,
        clientName,
        hasTaxId,
        latestQuote,
        eventAmount,
        received,
        due,
        proformaDoc,
        taxInvoiceDoc,
        totalLinkedDocs,
      };
    });
  }, [events, clients, quotes, finance, paperlessDocs, extraFilesByEvent]);

  const yearAndSearchRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (selectedYear !== "all" && r.evYear !== selectedYear) return false;
      if (q) {
        const hay = [
          r.clientName,
          r.client?.tax_id ?? "",
          r.event.title,
          r.event.venue ?? "",
          r.event.address ?? "",
          r.latestQuote?.quote_number ?? "",
          r.proformaDoc?.doc_number ?? "",
          r.taxInvoiceDoc?.doc_number ?? "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rows, selectedYear, search]);

  const monthCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    let totalInYear = 0;
    for (const r of yearAndSearchRows) {
      if (statusFilter !== "all" && r.event.status !== statusFilter) continue;
      totalInYear += 1;
      if (r.evMonth) counts[r.evMonth] = (counts[r.evMonth] || 0) + 1;
    }
    return { counts, totalInYear };
  }, [yearAndSearchRows, statusFilter]);

  const periodRows = useMemo(() => {
    if (selectedMonth === "all") return yearAndSearchRows;
    return yearAndSearchRows.filter((r) => r.evMonth === selectedMonth);
  }, [yearAndSearchRows, selectedMonth]);

  const kpis = useMemo(() => {
    let waitingSum = 0;
    let waitingCount = 0;
    let paidSum = 0;
    let paidCount = 0;
    for (const r of periodRows) {
      if (r.event.status === "ממתין לתשלום") {
        waitingSum += r.eventAmount;
        waitingCount += 1;
      } else if (r.event.status === "שולם") {
        paidSum += r.eventAmount > 0 ? r.eventAmount : r.received;
        paidCount += 1;
      }
    }
    return { waitingSum, waitingCount, paidSum, paidCount };
  }, [periodRows]);

  const filtered = useMemo(() => {
    const list =
      statusFilter === "all"
        ? [...periodRows]
        : periodRows.filter((r) => r.event.status === statusFilter);
    return list.sort((a, b) =>
      sortDir === "asc"
        ? a.event.event_date.localeCompare(b.event.event_date)
        : b.event.event_date.localeCompare(a.event.event_date),
    );
  }, [periodRows, statusFilter, sortDir]);

  // סינון חי של יומן ההוצאות לפי השנה והחודש שנבחרו בלשונית הוצאות
  const periodExpenses = useMemo(() => {
    return allAccountingExpenses.filter((e) => {
      const eff = String(e.charge_date || e.expense_date || "");
      const yr = eff.slice(0, 4);
      const mo = eff.slice(5, 7);
      if (expenseYear !== "all" && yr !== expenseYear) return false;
      if (expenseMonth !== "all" && mo !== expenseMonth) return false;
      return true;
    });
  }, [allAccountingExpenses, expenseYear, expenseMonth]);

  // השוואה תזרימית מהירה בין הכנסות שנגבו בפועל להוצאות באותה תקופה
  const cashflowComparison = useMemo(() => {
    let collectedIncome = 0;
    for (const r of rows) {
      if (expenseYear !== "all" && r.evYear !== expenseYear) continue;
      if (expenseMonth !== "all" && r.evMonth !== expenseMonth) continue;
      if (r.event.status === "שולם") {
        collectedIncome += r.eventAmount > 0 ? r.eventAmount : r.received;
      }
    }
    const totalOut = periodExpenses.reduce((sum, e) => sum + e.amount_gross, 0);
    const missingInvoices = periodExpenses.filter((e) => e.requires_invoice && !e.has_invoice_file).length;
    return {
      collectedIncome,
      totalOut,
      netBalance: Math.round((collectedIncome - totalOut) * 100) / 100,
      missingInvoices,
    };
  }, [rows, periodExpenses, expenseYear, expenseMonth]);

  // נתוני לשונית קבלני משנה
  const subKpis = useMemo(() => {
    let readySum = 0;
    let readyCount = 0;
    let waitingClientSum = 0;
    let waitingClientCount = 0;
    let paidSum = 0;
    let paidCount = 0;

    for (const a of subAssignments) {
      const evYear = String(a.event_date ?? "").slice(0, 4);
      if (subYear !== "all" && evYear && evYear !== subYear) continue;
      if (subFilterContractorId !== "all" && a.subcontractor_id !== subFilterContractorId) continue;
      if (subFilterEventId !== "all" && a.event_id !== subFilterEventId) continue;

      if (a.payment_status === "paid") {
        paidSum += a.amount_gross;
        paidCount += 1;
      } else if (a.client_paid) {
        readySum += a.amount_gross;
        readyCount += 1;
      } else {
        waitingClientSum += a.amount_gross;
        waitingClientCount += 1;
      }
    }
    return { readySum, readyCount, waitingClientSum, waitingClientCount, paidSum, paidCount };
  }, [subAssignments, subYear, subFilterContractorId, subFilterEventId]);

  const filteredSubAssignments = useMemo(() => {
    const q = subSearch.trim().toLowerCase();
    return subAssignments.filter((a) => {
      const evYear = String(a.event_date ?? "").slice(0, 4);
      if (subYear !== "all" && evYear && evYear !== subYear) return false;
      if (subFilterContractorId !== "all" && a.subcontractor_id !== subFilterContractorId) return false;
      if (subFilterEventId !== "all" && a.event_id !== subFilterEventId) return false;
      if (subPayFilter === "ready_to_pay" && (a.payment_status === "paid" || !a.client_paid)) return false;
      if (subPayFilter === "waiting_client" && (a.payment_status === "paid" || a.client_paid)) return false;
      if (subPayFilter === "paid" && a.payment_status !== "paid") return false;
      if (q) {
        const hay = [
          a.subcontractor_name,
          a.subcontractor_specialty,
          a.subcontractor_tax_id,
          a.service_description,
          a.client_name,
          a.event_venue ?? "",
          a.event_title ?? "",
          a.quote_number ?? "",
          a.subcontractor_invoice_number,
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [subAssignments, subYear, subFilterContractorId, subFilterEventId, subPayFilter, subSearch]);

  const filteredDirectory = useMemo(() => {
    const q = subSearch.trim().toLowerCase();
    if (!q) return subcontractors;
    return subcontractors.filter((s) =>
      [s.name, s.contact_name, s.phone, s.email, s.tax_id, s.specialty, s.notes]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }, [subcontractors, subSearch]);

  if (!canAccessSubcontractorsTab) return <NoAccess moduleLabel="הנהלת חשבונות" />;
  if (eventsQ.isLoading || clientsQ.isLoading || quotesQ.isLoading) return <PageSkeleton />;
  if (eventsQ.error || clientsQ.error) {
    return (
      <ErrorState
        message={((eventsQ.error || clientsQ.error) as Error).message}
        onRetry={() => {
          void eventsQ.refetch();
          void clientsQ.refetch();
          void quotesQ.refetch();
        }}
      />
    );
  }

  const hasActiveFilters =
    selectedMonth !== "all" || statusFilter !== "all" || Boolean(search.trim()) || selectedYear !== currentYear;

  function resetFilters() {
    setSelectedYear(currentYear);
    setSelectedMonth("all");
    setStatusFilter("all");
    setSearch("");
  }

  function refreshAllAccounting() {
    for (const k of [
      ["events"],
      ["clients"],
      ["quotes"],
      ["finance"],
      ["accounting_hub_meta"],
      ["accounting_expenses"],
      ["accounting_expenses_employees"],
      ["accounting_reconciliations"],
      ["subcontractors"],
      ["subcontractor_assignments"],
      ["wa_client_docs"],
      ["email_client_docs"],
    ]) {
      void qc.invalidateQueries({ queryKey: k });
    }
  }

  async function handleStatusChange(ev: EventRow, nextStatus: string) {
    if (!nextStatus || nextStatus === ev.status) return;
    setUpdatingStatusId(ev.id);
    const { error } = await db.from("events").update({ status: nextStatus }).eq("id", ev.id);
    setUpdatingStatusId(null);
    if (error) {
      toast.error("לא הצלחנו לעדכן את סטטוס האירוע");
      return;
    }
    const unpaidSubsOnEvent = (subAssignmentsByEventId.get(ev.id) ?? []).filter(
      (a) => a.payment_status !== "paid",
    );
    if (nextStatus === "שולם" && unpaidSubsOnEvent.length > 0) {
      toast.success(
        `האירוע סומן כ"שולם" — נפתחה אפשרות התשלום עבור ${unpaidSubsOnEvent.length} קבלני משנה של האירוע`,
      );
    } else {
      toast.success(`סטטוס האירוע עודכן ל-"${formatStatusLabel(nextStatus)}"`);
    }
    notifyDataChanged("events");
    refreshAllAccounting();
  }

  async function handleRevertSubcontractorPayment(assignment: SubcontractorAssignmentRow) {
    const res = await authedApiFetch(`/api/subcontractors/assignments/${assignment.id}/pay`, {
      method: "POST",
      body: JSON.stringify({ payment_status: "pending" }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      toast.error(data?.message || "לא הצלחנו לבטל את סימון התשלום");
      return;
    }
    toast.success("סימון התשלום בוטל וההוצאה המקושרת הוסרה מיומן ההוצאות");
    notifyDataChanged("finance");
    refreshAllAccounting();
  }

  async function confirmDeleteAssignment() {
    if (!deletingAssignment) return;
    const target = deletingAssignment;
    setDeletingAssignment(null);
    const res = await authedApiFetch(`/api/subcontractors/assignments/${target.id}`, {
      method: "DELETE",
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      toast.error(data?.message || "לא הצלחנו להסיר את שיוך קבלן המשנה");
      return;
    }
    toast.success("שיוך קבלן המשנה הוסר");
    refreshAllAccounting();
  }

  async function confirmDeleteContractor() {
    if (!deletingContractor) return;
    const target = deletingContractor;
    setDeletingContractor(null);
    const res = await authedApiFetch(`/api/subcontractors/${target.id}`, {
      method: "DELETE",
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      toast.error(data?.message || "לא ניתן למחוק קבלן משנה זה");
      return;
    }
    toast.success("כרטיס קבלן המשנה נמחק");
    refreshAllAccounting();
  }

  function exportCsv() {
    const header = [
      "תאריך",
      "שם לקוח",
      "ח.פ./ע.מ.",
      "מיקום האירוע",
      "סטטוס",
      "סכום האירוע",
      "נגבה",
      "יתרה",
      "מס׳ הצעה",
      "חשבון עסקה",
      "חשבונית מס",
    ];
    const lines = filtered.map((r) => [
      dateShort(r.event.event_date),
      r.clientName,
      r.client?.tax_id ?? "חסר",
      r.event.venue || r.event.address || "—",
      formatStatusLabel(r.event.status),
      r.eventAmount,
      r.received,
      r.due,
      r.latestQuote?.quote_number ?? "—",
      r.proformaDoc?.doc_number ?? "—",
      r.taxInvoiceDoc?.doc_number ?? "—",
    ]);
    const csv = [header, ...lines]
      .map((line) => line.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `הנהלת-חשבונות-הכנסות-${todayISO()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("קובץ האקסל (CSV) הורד בהצלחה");
  }

  const fixedBoxStyle = tableHeight ? { height: `${tableHeight}px` } : undefined;
  const totalUnpaidSubCount = subAssignments.filter((a) => a.payment_status !== "paid").length;
  const totalReadySubCount = subAssignments.filter((a) => a.payment_status !== "paid" && a.client_paid).length;
  const totalMissingInvoicesAll = allAccountingExpenses.filter(
    (e) => e.requires_invoice && !e.has_invoice_file,
  ).length;

  return (
    <div ref={rootRef} className={`flex flex-col gap-2.5 ${effectiveTab === "income" ? "lg:-mb-9" : "pb-6"}`}>
      {/* סרגל הלשוניות הראשי של הנהלת חשבונות: הכנסות | הוצאות | קבלני משנה | התחשבנות ספקים */}
      <div
        ref={tabsBarRef}
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2 shadow-2xs"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {canAccessFullAccounting ? (
            <>
              <button
                type="button"
                onClick={() => switchMainTab("income")}
                className={`inline-flex h-9 items-center gap-2 rounded-lg border px-3.5 text-xs font-extrabold transition-all ${
                  effectiveTab === "income"
                    ? "border-slate-900 bg-slate-900 text-white shadow-xs"
                    : "border-border bg-muted/35 text-foreground hover:bg-muted"
                }`}
              >
                <Wallet className="size-3.5" />
                <span>הכנסות</span>
                <span
                  className={`num rounded-full px-1.5 py-0.2 text-[10.5px] font-black ${
                    effectiveTab === "income" ? "bg-white/20 text-white" : "bg-background text-muted-foreground"
                  }`}
                >
                  {num(rows.length)}
                </span>
              </button>

              <button
                type="button"
                onClick={() => switchMainTab("expenses")}
                className={`inline-flex h-9 items-center gap-2 rounded-lg border px-3.5 text-xs font-extrabold transition-all ${
                  effectiveTab === "expenses"
                    ? "border-rose-700 bg-rose-700 text-white shadow-xs"
                    : "border-border bg-muted/35 text-foreground hover:bg-muted"
                }`}
              >
                <TrendingDown className="size-3.5" />
                <span>הוצאות</span>
                <span
                  className={`num rounded-full px-1.5 py-0.2 text-[10.5px] font-black ${
                    effectiveTab === "expenses" ? "bg-white/20 text-white" : "bg-background text-muted-foreground"
                  }`}
                >
                  {num(allAccountingExpenses.length)}
                </span>
                {totalMissingInvoicesAll > 0 ? (
                  <span
                    title={`${totalMissingInvoicesAll} הוצאות ממתינות להשלמת קובץ חשבונית מס`}
                    className={`num rounded-full px-1.5 py-0.2 text-[10px] font-black ${
                      effectiveTab === "expenses"
                        ? "bg-amber-300 text-slate-950"
                        : "bg-rose-100 text-rose-900"
                    }`}
                  >
                    ! {num(totalMissingInvoicesAll)}
                  </span>
                ) : null}
              </button>
            </>
          ) : null}

          <button
            type="button"
            onClick={() => switchMainTab("subcontractors")}
            className={`inline-flex h-9 items-center gap-2 rounded-lg border px-3.5 text-xs font-extrabold transition-all ${
              effectiveTab === "subcontractors"
                ? "border-indigo-700 bg-indigo-700 text-white shadow-xs"
                : "border-border bg-muted/35 text-foreground hover:bg-muted"
            }`}
          >
            <Briefcase className="size-3.5" />
            <span>קבלני משנה</span>
            {totalReadySubCount > 0 ? (
              <span
                title={`${totalReadySubCount} חיובי קבלני משנה שבהם הלקוח כבר שילם וניתן לשלם לקבלן`}
                className={`num rounded-full px-1.5 py-0.2 text-[10.5px] font-black ${
                  effectiveTab === "subcontractors"
                    ? "bg-emerald-400 text-slate-950"
                    : "bg-emerald-100 text-emerald-900"
                }`}
              >
                {num(totalReadySubCount)} מוכן לתשלום
              </span>
            ) : (
              <span
                className={`num rounded-full px-1.5 py-0.2 text-[10.5px] font-black ${
                  effectiveTab === "subcontractors" ? "bg-white/20 text-white" : "bg-background text-muted-foreground"
                }`}
              >
                {num(totalUnpaidSubCount)}
              </span>
            )}
          </button>

          {canAccessFullAccounting ? (
            <button
              type="button"
              onClick={() => switchMainTab("reconciliation")}
              className={`inline-flex h-9 items-center gap-2 rounded-lg border px-3.5 text-xs font-extrabold transition-all ${
                effectiveTab === "reconciliation"
                  ? "border-teal-700 bg-teal-700 text-white shadow-xs"
                  : "border-border bg-muted/35 text-foreground hover:bg-muted"
              }`}
            >
              <Scale className="size-3.5" />
              <span>התחשבנות ספקים</span>
              <span
                className={`num rounded-full px-1.5 py-0.2 text-[10.5px] font-black ${
                  effectiveTab === "reconciliation"
                    ? "bg-white/20 text-white"
                    : "bg-background text-muted-foreground"
                }`}
              >
                {num(reconAccountsCount)}
              </span>
            </button>
          ) : null}
        </div>

        <p className="hidden text-[11px] font-semibold text-muted-foreground xl:block">
          הכנסות, הוצאות, קבלני משנה וכרטסות התחשבנות מסונכרנים יחד
        </p>
      </div>

      {/* ===================================================================== */}
      {/* לשונית 1: הכנסות (גבייה מלקוחות, חשבונות עסקה וחשבוניות מס)           */}
      {/* ===================================================================== */}
      {effectiveTab === "income" && canAccessFullAccounting ? (
        <>
          <div ref={headerCardRef} className="shrink-0 rounded-xl border border-border bg-card px-3 py-2 shadow-2xs">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 pe-1">
                <h1 className="whitespace-nowrap text-base font-black tracking-tight text-foreground">
                  הכנסות וגבייה
                </h1>
                <span className="num rounded-full bg-muted px-2 py-0.5 text-[11px] font-extrabold text-muted-foreground">
                  {num(filtered.length)}
                </span>
              </div>

              <button
                type="button"
                onClick={() => setStatusFilter((cur) => (cur === "ממתין לתשלום" ? "all" : "ממתין לתשלום"))}
                title="לחץ לסינון אירועים שממתינים לתשלום בלבד"
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-all ${
                  statusFilter === "ממתין לתשלום"
                    ? "border-rose-500 bg-rose-100/90 ring-2 ring-rose-500/25"
                    : "border-rose-200 bg-rose-50/70 hover:bg-rose-100/60"
                }`}
              >
                <span className="size-2 shrink-0 rounded-full bg-rose-600" />
                <span className="whitespace-nowrap font-bold text-rose-950">ממתין לתשלום:</span>
                <span className="num whitespace-nowrap text-sm font-black text-rose-700">
                  {money(kpis.waitingSum)}
                </span>
                <span className="num text-[10.5px] font-bold text-rose-800/80">
                  ({num(kpis.waitingCount)})
                </span>
              </button>

              <button
                type="button"
                onClick={() => setStatusFilter((cur) => (cur === "שולם" ? "all" : "שולם"))}
                title="לחץ לסינון אירועים ששולמו"
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-all ${
                  statusFilter === "שולם"
                    ? "border-emerald-600 bg-emerald-100/90 ring-2 ring-emerald-600/25"
                    : "border-emerald-200 bg-emerald-50/70 hover:bg-emerald-100/60"
                }`}
              >
                <span className="size-2 shrink-0 rounded-full bg-emerald-600" />
                <span className="whitespace-nowrap font-bold text-emerald-950">נגבה (שולם):</span>
                <span className="num whitespace-nowrap text-sm font-black text-emerald-700">
                  {money(kpis.paidSum)}
                </span>
                <span className="num text-[10.5px] font-bold text-emerald-800/80">
                  ({num(kpis.paidCount)})
                </span>
              </button>

              <div className="ms-auto flex flex-wrap items-center gap-1.5">
                <div className="relative">
                  <Search className="pointer-events-none absolute end-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="חיפוש לקוח, ח.פ., מיקום, מס׳…"
                    className="h-8 w-44 pe-8 text-xs xl:w-52"
                    aria-label="חיפוש בהכנסות"
                  />
                </div>

                <select
                  aria-label="סינון לפי סטטוס"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="h-8 cursor-pointer rounded-lg border border-border bg-background px-2 text-xs font-bold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
                >
                  <option value="all">כל הסטטוסים</option>
                  {EVENT_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {formatStatusLabel(s)}
                    </option>
                  ))}
                </select>

                <QuoteImportButton />

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 px-2.5 text-xs"
                  onClick={() => setLedgerOpen(true)}
                  title="יומן תנועות ותקבולים ידניים"
                >
                  <Wallet className="size-3.5" /> תנועות ({finance.length})
                </Button>

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 px-2.5 text-xs"
                  onClick={exportCsv}
                  title="ייצוא התצוגה הנוכחית לקובץ CSV"
                >
                  <Download className="size-3.5" /> CSV
                </Button>

                <Button
                  type="button"
                  size="sm"
                  className="h-8 px-2.5 text-xs font-bold"
                  onClick={() => {
                    setEditingEvent(null);
                    setEventFormOpen(true);
                  }}
                >
                  <Plus className="size-3.5" /> אירוע חדש
                </Button>
              </div>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2 lg:flex-nowrap">
              <div className="relative inline-flex shrink-0 items-center">
                <CalendarDays className="pointer-events-none absolute start-2.5 size-3.5 text-indigo-700" />
                <select
                  aria-label="בחירת שנה"
                  value={selectedYear}
                  onChange={(e) => setSelectedYear(e.target.value)}
                  className="h-7 cursor-pointer rounded-md border border-indigo-300 bg-indigo-50/90 pe-2 ps-7 text-xs font-black text-indigo-950 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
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
                onClick={() => setSelectedMonth("all")}
                className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2.5 text-[11px] font-extrabold transition-colors ${
                  selectedMonth === "all"
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-border bg-muted/40 text-foreground hover:bg-muted"
                }`}
              >
                <span>כל השנה</span>
                <span className={`num text-[10px] ${selectedMonth === "all" ? "text-slate-300" : "text-muted-foreground"}`}>
                  ({num(monthCounts.totalInYear)})
                </span>
              </button>

              <div className="grid min-w-0 flex-1 grid-cols-4 gap-1 sm:grid-cols-6 lg:grid-cols-12">
                {GREGORIAN_MONTHS.map((m) => {
                  const active = selectedMonth === m.num;
                  const cnt = monthCounts.counts[m.num] || 0;
                  return (
                    <button
                      key={m.num}
                      type="button"
                      onClick={() => setSelectedMonth((cur) => (cur === m.num ? "all" : m.num))}
                      className={`inline-flex h-7 items-center justify-center gap-1 rounded-md border px-1 text-[11px] font-bold transition-colors ${
                        active
                          ? "border-indigo-700 bg-indigo-700 text-white shadow-2xs"
                          : cnt > 0
                            ? "border-border bg-background text-foreground hover:border-indigo-300 hover:bg-indigo-50/50"
                            : "border-border/60 bg-muted/25 text-muted-foreground hover:bg-muted/60"
                      }`}
                    >
                      <span className="truncate">{m.label}</span>
                      {cnt > 0 ? (
                        <span
                          className={`num text-[10px] font-extrabold ${
                            active ? "text-amber-200" : "text-indigo-700"
                          }`}
                        >
                          {cnt}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>

              {hasActiveFilters ? (
                <button
                  type="button"
                  onClick={resetFilters}
                  title="איפוס סינון לחודש/סטטוס/חיפוש"
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2 text-[11px] font-bold text-red-700 hover:bg-red-100"
                >
                  <RotateCcw className="size-3" /> איפוס
                </button>
              ) : null}
            </div>
          </div>

          <div ref={tableZoneRef} className="min-h-0 flex-1">
            <div className="hidden overflow-hidden rounded-xl border border-border bg-card shadow-xs lg:block">
              <div
                ref={desktopScrollRef}
                style={fixedBoxStyle}
                className="overflow-auto overscroll-contain"
              >
                <table className="w-full min-w-[1180px] border-separate border-spacing-0 text-xs">
                  <thead>
                    <tr className="text-[11.5px] font-extrabold text-white">
                      <th className="sticky top-0 z-20 border-b-2 border-slate-800 bg-slate-900 px-3 py-2.5 text-start">
                        <button
                          type="button"
                          onClick={() => setSortDir((d) => (d === "asc" ? "desc" : "asc"))}
                          className="inline-flex items-center gap-1 hover:text-indigo-200"
                          title="לחץ להיפוך סדר המיון לפי תאריך"
                        >
                          <span>תאריך</span>
                          {sortDir === "asc" ? (
                            <ChevronUp className="size-3.5 text-indigo-300" />
                          ) : (
                            <ChevronDown className="size-3.5 text-indigo-300" />
                          )}
                        </button>
                      </th>
                      <th className="sticky top-0 z-20 border-b-2 border-slate-800 bg-slate-900 px-3 py-2.5 text-start">שם לקוח</th>
                      <th className="sticky top-0 z-20 border-b-2 border-slate-800 bg-slate-900 px-3 py-2.5 text-start">מיקום האירוע</th>
                      <th className="sticky top-0 z-20 border-b-2 border-slate-800 bg-slate-900 px-2.5 py-2.5 text-start">סטטוס</th>
                      <th className="sticky top-0 z-20 border-b-2 border-slate-800 bg-slate-900 px-2.5 py-2.5 text-start">סכום האירוע</th>
                      <th className="sticky top-0 z-20 border-b-2 border-slate-800 bg-slate-900 px-2.5 py-2.5 text-center">הפק חשבון עסקה</th>
                      <th className="sticky top-0 z-20 border-b-2 border-slate-800 bg-slate-900 px-2.5 py-2.5 text-center">הפק חשבונית מס</th>
                      <th className="sticky top-0 z-20 border-b-2 border-slate-800 bg-slate-900 px-2.5 py-2.5 text-center">הצעת מחיר</th>
                      <th className="sticky top-0 z-20 border-b-2 border-slate-800 bg-slate-900 px-3 py-2.5 text-center">שליחה והדפסה</th>
                    </tr>
                  </thead>
                  <tbody>
                    {!filtered.length ? (
                      <tr>
                        <td colSpan={9} className="px-4 py-12">
                          <EmptyState
                            icon={Wallet}
                            title="לא נמצאו אירועים בתקופה שנבחרה"
                            description={
                              hasActiveFilters
                                ? "אין אירועים התואמים לסינון השנה / החודש / הסטטוס הנוכחי."
                                : "עדיין לא נוצרו אירועים במערכת."
                            }
                            action={
                              <div className="flex flex-wrap items-center justify-center gap-2">
                                {hasActiveFilters ? (
                                  <Button type="button" size="sm" variant="outline" onClick={resetFilters}>
                                    <RotateCcw className="size-4" /> הצג את כל השנה
                                  </Button>
                                ) : null}
                                <Button
                                  type="button"
                                  size="sm"
                                  onClick={() => {
                                    setEditingEvent(null);
                                    setEventFormOpen(true);
                                  }}
                                >
                                  <Plus className="size-4" /> אירוע חדש
                                </Button>
                              </div>
                            }
                          />
                        </td>
                      </tr>
                    ) : (
                      filtered.map((r) => {
                        const statusOptions = EVENT_STATUSES.includes(r.event.status as (typeof EVENT_STATUSES)[number])
                          ? EVENT_STATUSES
                          : [r.event.status, ...EVENT_STATUSES];
                        const eventSubs = subAssignmentsByEventId.get(r.event.id) ?? [];
                        const eventSubsGross = eventSubs.reduce((sum, s) => sum + s.amount_gross, 0);
                        const allSubsPaid =
                          eventSubs.length > 0 && eventSubs.every((s) => s.payment_status === "paid");

                        return (
                          <tr key={r.event.id} className="transition-colors hover:bg-muted/35">
                            <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 align-middle">
                              <Link
                                to="/events/$id"
                                params={{ id: r.event.id }}
                                className="group inline-flex flex-col"
                                title="לחיצה לפתיחת תיק האירוע המלא"
                              >
                                <span className="num text-xs font-extrabold text-foreground group-hover:text-primary">
                                  {dateShort(r.event.event_date)}
                                </span>
                                <span className="text-[10.5px] text-muted-foreground">
                                  {weekdayShort(r.event.event_date)}
                                </span>
                              </Link>
                            </td>

                            <td className="max-w-[195px] border-b border-border/70 px-3 py-2.5 align-middle">
                              {r.client ? (
                                <button
                                  type="button"
                                  onClick={() => setEditingClient(r.client)}
                                  title="לחץ לפתיחת ועריכת כרטיס הלקוח (ח.פ., טלפון, אימייל וכתובת)"
                                  className="group flex max-w-full flex-col items-start text-start"
                                >
                                  <span className="inline-flex max-w-full items-center gap-1 truncate text-xs font-extrabold text-indigo-950 underline decoration-indigo-300 underline-offset-2 group-hover:text-primary">
                                    <UserCheck className="size-3.5 shrink-0 text-indigo-600" />
                                    <span className="truncate">{r.clientName}</span>
                                  </span>
                                  {r.hasTaxId ? (
                                    <span className="num mt-0.5 text-[10.5px] font-semibold text-emerald-700">
                                      ח.פ: {r.client.tax_id}
                                    </span>
                                  ) : (
                                    <span className="mt-0.5 inline-flex items-center gap-0.5 rounded bg-red-100 px-1.5 py-0.2 text-[10px] font-extrabold text-red-800">
                                      <AlertTriangle className="size-2.5" /> חסר ח.פ. — לחץ להשלמה
                                    </span>
                                  )}
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingEvent(r.event);
                                    setEventFormOpen(true);
                                  }}
                                  className="flex flex-col items-start text-start"
                                  title="האירוע לא משויך לכרטיס לקוח — לחץ לשיוך לקוח"
                                >
                                  <span className="truncate font-bold text-foreground">{r.clientName}</span>
                                  <span className="mt-0.5 rounded bg-amber-100 px-1.5 py-0.2 text-[10px] font-extrabold text-amber-900">
                                    לא משויך כרטיס לקוח
                                  </span>
                                </button>
                              )}
                            </td>

                            <td className="max-w-[185px] border-b border-border/70 px-3 py-2.5 align-middle">
                              <div className="flex items-start justify-between gap-1">
                                <div className="min-w-0">
                                  <p className="truncate font-semibold text-foreground" title={r.event.venue || ""}>
                                    {r.event.venue || "—"}
                                  </p>
                                  {r.event.address ? (
                                    <p className="truncate text-[10.5px] text-muted-foreground" title={r.event.address}>
                                      {r.event.address}
                                    </p>
                                  ) : null}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingEvent(r.event);
                                    setEventFormOpen(true);
                                  }}
                                  title="עריכת פרטי אירוע ומיקום"
                                  className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                                >
                                  <Pencil className="size-3" />
                                </button>
                              </div>
                            </td>

                            <td className="border-b border-border/70 px-2.5 py-2.5 align-middle">
                              <select
                                aria-label={`סטטוס אירוע ${r.clientName}`}
                                value={r.event.status}
                                disabled={updatingStatusId === r.event.id}
                                onChange={(e) => void handleStatusChange(r.event, e.target.value)}
                                className={`h-7 max-w-[138px] cursor-pointer rounded-full border px-2.5 text-[11px] font-extrabold transition-colors focus:outline-none focus:ring-2 focus:ring-primary/40 ${statusSelectTone(r.event.status)}`}
                              >
                                {statusOptions.map((st) => (
                                  <option key={st} value={st} className="bg-white text-foreground">
                                    {formatStatusLabel(st)}
                                  </option>
                                ))}
                              </select>
                            </td>

                            <td className="whitespace-nowrap border-b border-border/70 px-2.5 py-2.5 align-middle">
                              <p className="num text-xs font-black text-foreground">
                                {r.eventAmount > 0 ? money(r.eventAmount) : "—"}
                              </p>
                              {r.event.status === "שולם" ? (
                                <p className="text-[10px] font-bold text-emerald-700">שולם</p>
                              ) : r.event.status === "ממתין לתשלום" && r.due > 0 ? (
                                <p className="num text-[10px] font-semibold text-rose-700">
                                  לתשלום: {money(r.due)}
                                </p>
                              ) : r.received > 0 ? (
                                <p className="num text-[10px] font-bold text-emerald-700">
                                  נגבה: {money(r.received)}
                                </p>
                              ) : null}
                              {eventSubs.length > 0 ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSubView("assignments");
                                    setSubFilterEventId(r.event.id);
                                    setSubFilterContractorId("all");
                                    setSubPayFilter("all");
                                    setSubYear("all");
                                    switchMainTab("subcontractors");
                                  }}
                                  title="לחץ למעבר לחיובי קבלני המשנה של אירוע זה"
                                  className={`mt-0.5 inline-flex items-center gap-1 rounded px-1.5 py-0.2 text-[10px] font-extrabold transition-colors ${
                                    allSubsPaid
                                      ? "bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                                      : r.event.status === "שולם"
                                        ? "bg-indigo-100 text-indigo-900 hover:bg-indigo-200"
                                        : "bg-amber-50 text-amber-900 hover:bg-amber-100"
                                  }`}
                                >
                                  <Briefcase className="size-2.5" />
                                  <span>קבלן: {money(eventSubsGross)}</span>
                                </button>
                              ) : null}
                            </td>

                            <td className="border-b border-border/70 px-2.5 py-2.5 text-center align-middle">
                              <div className="flex flex-col items-center gap-0.5">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={r.proformaDoc ? "outline" : "secondary"}
                                  className="h-8 whitespace-nowrap px-3 text-[11px] font-extrabold"
                                  onClick={() => setIssueTarget({ mode: "proforma", row: r })}
                                >
                                  <FileCheck2 className="size-3.5 text-indigo-700" />
                                  {r.proformaDoc ? "הפק שוב" : "הפק חשבון עסקה"}
                                </Button>
                                {r.proformaDoc ? (
                                  r.proformaDoc.doc_url ? (
                                    <a
                                      href={r.proformaDoc.doc_url}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="inline-flex items-center gap-0.5 text-[10px] font-extrabold text-emerald-700 hover:underline"
                                    >
                                      <CheckCircle2 className="size-2.5" /> #{r.proformaDoc.doc_number || "צפה"}
                                    </a>
                                  ) : (
                                    <span className="text-[10px] font-bold text-emerald-700">
                                      #{r.proformaDoc.doc_number}
                                    </span>
                                  )
                                ) : null}
                              </div>
                            </td>

                            <td className="border-b border-border/70 px-2.5 py-2.5 text-center align-middle">
                              <div className="flex flex-col items-center gap-0.5">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={r.taxInvoiceDoc ? "outline" : "default"}
                                  className={`h-8 whitespace-nowrap px-3 text-[11px] font-extrabold ${
                                    !r.hasTaxId && !r.taxInvoiceDoc
                                      ? "border border-red-300 bg-red-50 text-red-900 hover:bg-red-100"
                                      : ""
                                  }`}
                                  onClick={() => setIssueTarget({ mode: "tax_invoice", row: r })}
                                  title={
                                    !r.hasTaxId
                                      ? "חסר ח.פ. ללקוח — לחיצה תפתח חלון להשלמת ח.פ. ובדיקת המסמך"
                                      : "בדיקת מסמך והפקת חשבונית מס ב-Paperless"
                                  }
                                >
                                  {!r.hasTaxId && !r.taxInvoiceDoc ? (
                                    <ShieldAlert className="size-3.5 text-red-600" />
                                  ) : (
                                    <Receipt className="size-3.5" />
                                  )}
                                  {r.taxInvoiceDoc ? "הפק נוספת" : "הפק חשבונית מס"}
                                </Button>
                                {r.taxInvoiceDoc ? (
                                  r.taxInvoiceDoc.doc_url ? (
                                    <a
                                      href={r.taxInvoiceDoc.doc_url}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="inline-flex items-center gap-0.5 text-[10px] font-extrabold text-emerald-700 hover:underline"
                                    >
                                      <CheckCircle2 className="size-2.5" /> #{r.taxInvoiceDoc.doc_number || "צפה"}
                                    </a>
                                  ) : (
                                    <span className="text-[10px] font-bold text-emerald-700">
                                      #{r.taxInvoiceDoc.doc_number}
                                    </span>
                                  )
                                ) : null}
                              </div>
                            </td>

                            <td className="border-b border-border/70 px-2.5 py-2.5 text-center align-middle">
                              {r.latestQuote ? (
                                <Button
                                  asChild
                                  size="sm"
                                  variant="outline"
                                  className="h-8 whitespace-nowrap rounded-full border-slate-300 bg-slate-50/85 px-3.5 text-xs font-extrabold text-slate-900 shadow-2xs hover:border-indigo-300 hover:bg-indigo-50/70 hover:text-indigo-950"
                                >
                                  <Link
                                    to="/quotes/$id"
                                    params={{ id: r.latestQuote.id }}
                                    title="תיקון ועריכת נתונים בהצעת המחיר"
                                  >
                                    <Pencil className="size-3.5 shrink-0 text-indigo-600" />
                                    <span>הצעת מחיר</span>
                                    <span dir="ltr" className="num font-black text-indigo-950">
                                      #{r.latestQuote.quote_number}
                                    </span>
                                  </Link>
                                </Button>
                              ) : (
                                <Button
                                  asChild
                                  size="sm"
                                  variant="outline"
                                  className="h-8 whitespace-nowrap rounded-full border-dashed px-3.5 text-xs font-bold"
                                >
                                  <Link to="/quotes/new" search={{ event: r.event.id, date: r.event.event_date }}>
                                    <Plus className="size-3.5" /> צור הצעת מחיר
                                  </Link>
                                </Button>
                              )}
                            </td>

                            <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 text-center align-middle">
                              <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200/90 bg-slate-50/80 p-1 shadow-2xs">
                                <button
                                  type="button"
                                  onClick={() => setWaTarget(r)}
                                  aria-label="שליחת מסמכים בוואטסאפ"
                                  title={`שליחת מסמכים ללקוח בוואטסאפ${r.totalLinkedDocs > 0 ? ` (${r.totalLinkedDocs} מסמכים)` : ""}`}
                                  className="relative inline-flex size-8 items-center justify-center rounded-lg border border-emerald-200/90 bg-emerald-50 text-[#16a34a] transition-all hover:border-emerald-400 hover:bg-emerald-100"
                                >
                                  <WhatsappLogoIcon className="size-4" />
                                  {r.totalLinkedDocs > 1 ? (
                                    <span className="num pointer-events-none absolute -start-1 -top-1 inline-flex min-w-4 items-center justify-center rounded-full bg-emerald-600 px-1 text-[9px] font-black leading-4 text-white shadow-2xs">
                                      {r.totalLinkedDocs}
                                    </span>
                                  ) : null}
                                </button>

                                <button
                                  type="button"
                                  onClick={() => setEmailTarget(r)}
                                  aria-label="שליחת מסמכים במייל"
                                  title={`שליחת מסמכים ללקוח במייל${r.totalLinkedDocs > 0 ? ` (${r.totalLinkedDocs} מסמכים)` : ""}`}
                                  className="relative inline-flex size-8 items-center justify-center rounded-lg border border-indigo-200/90 bg-indigo-50/80 text-indigo-700 transition-all hover:border-indigo-400 hover:bg-indigo-100"
                                >
                                  <Mail className="size-4" />
                                  {r.totalLinkedDocs > 1 ? (
                                    <span className="num pointer-events-none absolute -start-1 -top-1 inline-flex min-w-4 items-center justify-center rounded-full bg-indigo-600 px-1 text-[9px] font-black leading-4 text-white shadow-2xs">
                                      {r.totalLinkedDocs}
                                    </span>
                                  ) : null}
                                </button>

                                {r.latestQuote ? (
                                  <Link
                                    to="/quotes/$id/print"
                                    params={{ id: r.latestQuote.id }}
                                    aria-label="הדפסת הצעת מחיר"
                                    title={`תצוגת הדפסה / PDF של הצעת מחיר #${r.latestQuote.quote_number}`}
                                    className="inline-flex size-8 items-center justify-center rounded-lg border border-slate-200/90 bg-white text-slate-700 transition-all hover:border-slate-400 hover:bg-slate-100 hover:text-slate-950"
                                  >
                                    <Printer className="size-4" />
                                  </Link>
                                ) : (
                                  <button
                                    type="button"
                                    disabled
                                    aria-label="אין הצעת מחיר להדפסה"
                                    title="טרם נוצרה הצעת מחיר להדפסה"
                                    className="inline-flex size-8 cursor-not-allowed items-center justify-center rounded-lg border border-slate-200/60 bg-white/60 text-slate-300"
                                  >
                                    <Printer className="size-4" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div
              ref={mobileScrollRef}
              style={fixedBoxStyle}
              className="space-y-2.5 overflow-y-auto overscroll-contain pe-0.5 lg:hidden"
            >
              {!filtered.length ? (
                <div className="rounded-xl border border-border bg-card">
                  <EmptyState
                    icon={Wallet}
                    title="לא נמצאו אירועים בתקופה שנבחרה"
                    description={
                      hasActiveFilters
                        ? "אין אירועים התואמים לסינון השנה / החודש / הסטטוס הנוכחי."
                        : "עדיין לא נוצרו אירועים במערכת."
                    }
                    action={
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        {hasActiveFilters ? (
                          <Button type="button" size="sm" variant="outline" onClick={resetFilters}>
                            <RotateCcw className="size-4" /> הצג את כל השנה
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => {
                            setEditingEvent(null);
                            setEventFormOpen(true);
                          }}
                        >
                          <Plus className="size-4" /> אירוע חדש
                        </Button>
                      </div>
                    }
                  />
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-end">
                    <button
                      type="button"
                      onClick={() => setSortDir((d) => (d === "asc" ? "desc" : "asc"))}
                      className="inline-flex items-center gap-1 text-xs font-bold text-muted-foreground"
                    >
                      <ArrowUpDown className="size-3.5" />
                      {sortDir === "asc" ? "תאריך: מהקרוב לרחוק" : "תאריך: מהרחוק לקרוב"}
                    </button>
                  </div>
                  {filtered.map((r) => {
                    const eventSubs = subAssignmentsByEventId.get(r.event.id) ?? [];
                    const eventSubsGross = eventSubs.reduce((sum, s) => sum + s.amount_gross, 0);

                    return (
                      <div key={r.event.id} className="space-y-2.5 rounded-xl border border-border bg-card p-3 shadow-2xs">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="num rounded bg-slate-100 px-2 py-0.5 text-xs font-extrabold text-slate-900">
                                {dateShort(r.event.event_date)}
                              </span>
                              {r.client ? (
                                <button
                                  type="button"
                                  onClick={() => setEditingClient(r.client)}
                                  className="truncate text-sm font-black text-indigo-950 underline"
                                >
                                  {r.clientName}
                                </button>
                              ) : (
                                <span className="truncate text-sm font-black text-foreground">{r.clientName}</span>
                              )}
                            </div>
                            <p className="mt-1 flex items-center gap-1 truncate text-xs text-muted-foreground">
                              <MapPin className="size-3.5 shrink-0" />
                              {r.event.venue || r.event.address || "ללא מיקום"}
                            </p>
                            {!r.hasTaxId ? (
                              <span className="mt-1 inline-flex items-center gap-1 rounded bg-red-100 px-2 py-0.5 text-[10.5px] font-extrabold text-red-800">
                                <AlertTriangle className="size-3" /> חסר ח.פ. בכרטיס לקוח
                              </span>
                            ) : null}
                            {eventSubs.length > 0 ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setSubView("assignments");
                                  setSubFilterEventId(r.event.id);
                                  switchMainTab("subcontractors");
                                }}
                                className="mt-1 inline-flex items-center gap-1 rounded bg-indigo-50 px-2 py-0.5 text-[10.5px] font-extrabold text-indigo-900"
                              >
                                <Briefcase className="size-3" /> קבלני משנה: {money(eventSubsGross)}
                              </button>
                            ) : null}
                          </div>

                          <div className="text-end">
                            <p className="num text-sm font-black text-foreground">
                              {r.eventAmount > 0 ? money(r.eventAmount) : "—"}
                            </p>
                            <select
                              value={r.event.status}
                              onChange={(e) => void handleStatusChange(r.event, e.target.value)}
                              className={`mt-1 h-7 rounded-full border px-2 text-[11px] font-bold ${statusSelectTone(r.event.status)}`}
                            >
                              {EVENT_STATUSES.map((st) => (
                                <option key={st} value={st} className="bg-white text-foreground">
                                  {formatStatusLabel(st)}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-1.5 border-t border-border/60 pt-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            className="h-8 text-xs font-bold"
                            onClick={() => setIssueTarget({ mode: "proforma", row: r })}
                          >
                            <FileCheck2 className="size-3.5" />{" "}
                            {r.proformaDoc ? `עסקה #${r.proformaDoc.doc_number}` : "הפק חשבון עסקה"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            className="h-8 text-xs font-bold"
                            onClick={() => setIssueTarget({ mode: "tax_invoice", row: r })}
                          >
                            <Receipt className="size-3.5" />{" "}
                            {r.taxInvoiceDoc ? `חשבונית #${r.taxInvoiceDoc.doc_number}` : "הפק חשבונית מס"}
                          </Button>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2 text-xs">
                          <div className="flex items-center gap-2">
                            {r.latestQuote ? (
                              <Button
                                asChild
                                size="sm"
                                variant="outline"
                                className="h-8 rounded-full px-3 text-xs font-extrabold"
                              >
                                <Link to="/quotes/$id" params={{ id: r.latestQuote.id }}>
                                  <Pencil className="size-3.5 text-indigo-600" />
                                  <span>הצעת מחיר</span>
                                  <span dir="ltr" className="num font-black">
                                    #{r.latestQuote.quote_number}
                                  </span>
                                </Link>
                              </Button>
                            ) : (
                              <Button
                                asChild
                                size="sm"
                                variant="outline"
                                className="h-8 rounded-full border-dashed px-3 text-xs"
                              >
                                <Link to="/quotes/new" search={{ event: r.event.id, date: r.event.event_date }}>
                                  <Plus className="size-3" /> צור הצעת מחיר
                                </Link>
                              </Button>
                            )}
                            <Link
                              to="/events/$id"
                              params={{ id: r.event.id }}
                              className="font-semibold text-muted-foreground hover:text-primary"
                            >
                              תיק אירוע <ExternalLink className="inline size-3" />
                            </Link>
                          </div>

                          <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200/90 bg-slate-50/80 p-1">
                            <button
                              type="button"
                              onClick={() => setWaTarget(r)}
                              aria-label="שליחת מסמכים בוואטסאפ"
                              className="relative inline-flex size-8 items-center justify-center rounded-lg border border-emerald-200 bg-emerald-50 text-[#16a34a]"
                            >
                              <WhatsappLogoIcon className="size-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEmailTarget(r)}
                              aria-label="שליחת מסמכים במייל"
                              className="relative inline-flex size-8 items-center justify-center rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700"
                            >
                              <Mail className="size-4" />
                            </button>
                            {r.latestQuote ? (
                              <Link
                                to="/quotes/$id/print"
                                params={{ id: r.latestQuote.id }}
                                aria-label="הדפסת הצעת מחיר"
                                className="inline-flex size-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700"
                              >
                                <Printer className="size-4" />
                              </Link>
                            ) : (
                              <button
                                type="button"
                                disabled
                                aria-label="אין הצעת מחיר להדפסה"
                                className="inline-flex size-8 cursor-not-allowed items-center justify-center rounded-lg border border-slate-200/60 bg-white/60 text-slate-300"
                              >
                                <Printer className="size-4" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          </div>
        </>
      ) : null}

      {/* ===================================================================== */}
      {/* לשונית 2: מרכז הוצאות (יומן הוצאות, שכר והחזרי עובדים, ייבוא בנק/AI)  */}
      {/* ===================================================================== */}
      {effectiveTab === "expenses" && canAccessFullAccounting ? (
        <div className="space-y-3">
          {/* סרגל ניווט פנימי של מרכז ההוצאות + השוואה תזרימית מול הכנסות שנגבו */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2 shadow-2xs">
            <div className="inline-flex flex-wrap rounded-lg border border-border bg-muted/40 p-0.5">
              <button
                type="button"
                onClick={() => setExpensesSubView("ledger")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-extrabold transition-colors ${
                  expensesSubView === "ledger"
                    ? "bg-rose-700 text-white shadow-2xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <TrendingDown className="size-3.5" />
                <span>יומן הוצאות ובקרה ({num(periodExpenses.length)})</span>
                {cashflowComparison.missingInvoices > 0 ? (
                  <span
                    className={`num rounded-full px-1.5 py-0.2 text-[10px] font-black ${
                      expensesSubView === "ledger"
                        ? "bg-amber-300 text-slate-950"
                        : "bg-rose-100 text-rose-900"
                    }`}
                  >
                    {num(cashflowComparison.missingInvoices)} ללא חשבונית
                  </span>
                ) : null}
              </button>

              <button
                type="button"
                onClick={() => setExpensesSubView("employees")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-extrabold transition-colors ${
                  expensesSubView === "employees"
                    ? "bg-indigo-700 text-white shadow-2xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Users className="size-3.5" />
                <span>שכר והחזרי עובדים</span>
              </button>

              <button
                type="button"
                onClick={() => setExpensesSubView("import")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-extrabold transition-colors ${
                  expensesSubView === "import"
                    ? "bg-emerald-700 text-white shadow-2xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <FileSpreadsheet className="size-3.5" />
                <span>ייבוא בנק/אשראי וסריקת חשבוניות</span>
              </button>
            </div>

            {/* מדד תזרים חי לתקופה הנבחרת (הכנסות שנגבו מול הוצאות) */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1 font-bold text-emerald-950">
                נגבה בתקופה: <strong className="num text-emerald-700">{money(cashflowComparison.collectedIncome)}</strong>
              </span>
              <span className="rounded-lg border border-rose-200 bg-rose-50/70 px-2.5 py-1 font-bold text-rose-950">
                הוצאות: <strong className="num text-rose-700">{money(cashflowComparison.totalOut)}</strong>
              </span>
              <span
                className={`rounded-lg border px-2.5 py-1 font-extrabold ${
                  cashflowComparison.netBalance >= 0
                    ? "border-emerald-300 bg-emerald-100/80 text-emerald-950"
                    : "border-rose-300 bg-rose-100/80 text-rose-950"
                }`}
              >
                תזרים נטו: <span className="num">{money(cashflowComparison.netBalance)}</span>
              </span>
            </div>
          </div>

          {accountingExpensesQ.isLoading ? (
            <div className="flex items-center justify-center gap-2 rounded-xl border border-border bg-card py-14 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> טוען את מרכז ההוצאות…
            </div>
          ) : accountingExpensesQ.error ? (
            <ErrorState
              message={(accountingExpensesQ.error as Error).message}
              onRetry={() => void accountingExpensesQ.refetch()}
            />
          ) : expensesSubView === "ledger" ? (
            <ExpensesLedgerPanel
              expenses={periodExpenses}
              vehicles={companyVehicles}
              events={events}
              crewMembers={crewMembers}
              availableYears={availableYears}
              selectedYear={expenseYear}
              selectedMonth={expenseMonth}
              onYearChange={setExpenseYear}
              onMonthChange={setExpenseMonth}
              onRefresh={refreshAllAccounting}
              onOpenImportTab={() => setExpensesSubView("import")}
              onOpenEmployeesTab={() => setExpensesSubView("employees")}
              onNavigateSubcontractors={() => {
                setSubView("assignments");
                switchMainTab("subcontractors");
              }}
            />
          ) : expensesSubView === "employees" ? (
            <ExpensesEmployeesPanel
              events={events}
              crewMembers={crewMembers}
              availableYears={availableYears}
              selectedYear={expenseYear}
              selectedMonth={expenseMonth}
              onYearChange={setExpenseYear}
              onMonthChange={setExpenseMonth}
              onRefreshExpenses={refreshAllAccounting}
            />
          ) : (
            <ExpensesImportPanel
              expenses={allAccountingExpenses}
              rules={expenseRules}
              vehicles={companyVehicles}
              events={events}
              onRefresh={refreshAllAccounting}
              onBackToLedger={() => setExpensesSubView("ledger")}
            />
          )}
        </div>
      ) : null}

      {/* ===================================================================== */}
      {/* לשונית 3: קבלני משנה (מאגר קבלנים + מעקב חובות מותנה בגבייה מהלקוח)   */}
      {/* ===================================================================== */}
      {effectiveTab === "subcontractors" ? (
        <div className="space-y-3">
          {/* כרטיסי סיכום ומצב חובות לקבלני משנה */}
          <div className="rounded-xl border border-border bg-card p-3 shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
                  <button
                    type="button"
                    onClick={() => setSubView("assignments")}
                    className={`rounded-md px-3 py-1.5 text-xs font-extrabold transition-colors ${
                      subView === "assignments"
                        ? "bg-primary text-primary-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    חיובים ותשלומים לפי אירוע ({subAssignments.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setSubView("directory")}
                    className={`rounded-md px-3 py-1.5 text-xs font-extrabold transition-colors ${
                      subView === "directory"
                        ? "bg-primary text-primary-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    מאגר קבלני משנה ({subcontractors.length})
                  </button>
                </div>

                {subView === "assignments" ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setSubPayFilter((c) => (c === "ready_to_pay" ? "all" : "ready_to_pay"))}
                      title="אירועים שבהם הלקוח כבר שילם (סטטוס שולם) וניתן לשלם לקבלן המשנה"
                      className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-all ${
                        subPayFilter === "ready_to_pay"
                          ? "border-indigo-600 bg-indigo-100 ring-2 ring-indigo-500/25"
                          : "border-indigo-200 bg-indigo-50/80 hover:bg-indigo-100/70"
                      }`}
                    >
                      <span className="size-2 rounded-full bg-indigo-600" />
                      <span className="font-bold text-indigo-950">מוכן לתשלום (הלקוח שילם):</span>
                      <span className="num text-sm font-black text-indigo-700">{money(subKpis.readySum)}</span>
                      <span className="num text-[10.5px] font-bold text-indigo-800">({subKpis.readyCount})</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setSubPayFilter((c) => (c === "waiting_client" ? "all" : "waiting_client"))}
                      title="אירועים שבהם הלקוח טרם שילם — התשלום לקבלן המשנה ממתין לגבייה"
                      className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-all ${
                        subPayFilter === "waiting_client"
                          ? "border-amber-500 bg-amber-100 ring-2 ring-amber-500/25"
                          : "border-amber-200 bg-amber-50/80 hover:bg-amber-100/70"
                      }`}
                    >
                      <Lock className="size-3 text-amber-700" />
                      <span className="font-bold text-amber-950">ממתין לתשלום לקוח:</span>
                      <span className="num text-sm font-black text-amber-800">{money(subKpis.waitingClientSum)}</span>
                      <span className="num text-[10.5px] font-bold text-amber-800">({subKpis.waitingClientCount})</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setSubPayFilter((c) => (c === "paid" ? "all" : "paid"))}
                      title="תשלומים שכבר שולמו לקבלני משנה ונרשמו כהוצאה"
                      className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-all ${
                        subPayFilter === "paid"
                          ? "border-emerald-600 bg-emerald-100 ring-2 ring-emerald-500/25"
                          : "border-emerald-200 bg-emerald-50/80 hover:bg-emerald-100/70"
                      }`}
                    >
                      <CheckCircle2 className="size-3.5 text-emerald-700" />
                      <span className="font-bold text-emerald-950">שולם לקבלנים:</span>
                      <span className="num text-sm font-black text-emerald-700">{money(subKpis.paidSum)}</span>
                      <span className="num text-[10.5px] font-bold text-emerald-800">({subKpis.paidCount})</span>
                    </button>
                  </>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {canEditSubAgreement ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 text-xs font-bold"
                      onClick={() => {
                        setEditingAssignment(null);
                        setAssignModalOpen(true);
                      }}
                    >
                      <Plus className="size-3.5" /> שיוך קבלן להצעה
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      className="h-8 text-xs font-bold"
                      onClick={() => {
                        setEditingContractor(null);
                        setContractorModalOpen(true);
                      }}
                    >
                      <Plus className="size-3.5" /> קבלן משנה חדש
                    </Button>
                  </>
                ) : null}
              </div>
            </div>

            {/* שורת סינון וחיפוש ללשונית קבלני משנה */}
            <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-border/60 pt-2.5">
              <div className="relative">
                <Search className="pointer-events-none absolute end-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={subSearch}
                  onChange={(e) => setSubSearch(e.target.value)}
                  placeholder={
                    subView === "directory"
                      ? "חיפוש שם קבלן, ח.פ., טלפון, תחום…"
                      : "חיפוש קבלן, לקוח, מיקום, מס׳ הצעה…"
                  }
                  className="h-8 w-56 pe-8 text-xs"
                />
              </div>

              {subView === "assignments" ? (
                <>
                  <select
                    aria-label="סינון לפי קבלן משנה"
                    value={subFilterContractorId}
                    onChange={(e) => setSubFilterContractorId(e.target.value)}
                    className="h-8 rounded-lg border border-border bg-background px-2.5 text-xs font-bold text-foreground"
                  >
                    <option value="all">כל קבלני המשנה</option>
                    {subcontractors.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label="סינון לפי שנת אירוע"
                    value={subYear}
                    onChange={(e) => setSubYear(e.target.value)}
                    className="h-8 rounded-lg border border-border bg-background px-2.5 text-xs font-bold text-foreground"
                  >
                    <option value="all">כל השנים</option>
                    {availableYears.map((yr) => (
                      <option key={yr} value={yr}>
                        {yr}
                      </option>
                    ))}
                  </select>

                  {subFilterContractorId !== "all" ||
                  subFilterEventId !== "all" ||
                  subPayFilter !== "all" ||
                  subYear !== "all" ||
                  Boolean(subSearch.trim()) ? (
                    <button
                      type="button"
                      onClick={() => {
                        setSubFilterContractorId("all");
                        setSubFilterEventId("all");
                        setSubPayFilter("all");
                        setSubYear("all");
                        setSubSearch("");
                      }}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 text-xs font-bold text-red-700 hover:bg-red-100"
                    >
                      <RotateCcw className="size-3" /> נקה סינון
                    </button>
                  ) : null}
                </>
              ) : null}
            </div>
          </div>

          {/* תת-תצוגה א': טבלת חיובים ותשלומים לקבלני משנה */}
          {subView === "assignments" ? (
            <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
              {!filteredSubAssignments.length ? (
                <div className="py-10">
                  <EmptyState
                    icon={Briefcase}
                    title={
                      subAssignments.length === 0
                        ? "טרם דווחו חיובי קבלני משנה"
                        : "לא נמצאו חיובים לפי הסינון שנבחר"
                    }
                    description="הוסף קבלני משנה למאגר ושייך אותם מתוך חלונית ״סיווג גבוה״ בהצעת המחיר (או דרך כפתור ״שיוך קבלן להצעה״ כאן למעלה)."
                    action={
                      canEditSubAgreement ? (
                        <div className="flex flex-wrap justify-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setEditingContractor(null);
                              setContractorModalOpen(true);
                            }}
                          >
                            <Plus className="size-4" /> הוספת קבלן משנה למאגר
                          </Button>
                          {subcontractors.length > 0 ? (
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => {
                                setEditingAssignment(null);
                                setAssignModalOpen(true);
                              }}
                            >
                              <Plus className="size-4" /> שיוך קבלן להצעת מחיר
                            </Button>
                          ) : null}
                        </div>
                      ) : undefined
                    }
                  />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[1060px] border-separate border-spacing-0 text-xs">
                    <thead>
                      <tr className="bg-slate-900 text-[11.5px] font-extrabold text-white">
                        <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">תאריך ואירוע</th>
                        <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">קבלן משנה ופירוט</th>
                        <th className="border-b-2 border-slate-800 px-3 py-2.5 text-center">מצב גבייה מהלקוח</th>
                        <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">מגיע לקבלן</th>
                        <th className="border-b-2 border-slate-800 px-3 py-2.5 text-center">סטטוס תשלום לקבלן</th>
                        <th className="border-b-2 border-slate-800 px-3 py-2.5 text-center">פעולות</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredSubAssignments.map((a) => {
                        const contractorObj = subcontractors.find((s) => s.id === a.subcontractor_id) ?? null;
                        return (
                          <tr key={a.id} className="transition-colors hover:bg-muted/35">
                            <td className="border-b border-border/70 px-3 py-2.5 align-middle">
                              <div className="flex flex-col gap-0.5">
                                <div className="flex items-center gap-1.5">
                                  <span className="num font-extrabold text-foreground">
                                    {a.event_date ? dateShort(a.event_date) : "—"}
                                  </span>
                                  {a.quote_number ? (
                                    <Link
                                      to="/quotes/$id"
                                      params={{ id: a.quote_id }}
                                      className="rounded bg-slate-100 px-1.5 py-0.2 text-[10.5px] font-extrabold text-indigo-800 hover:bg-indigo-100"
                                    >
                                      הצעה #{a.quote_number}
                                    </Link>
                                  ) : null}
                                </div>
                                {a.event_id ? (
                                  <Link
                                    to="/events/$id"
                                    params={{ id: a.event_id }}
                                    className="font-bold text-foreground hover:text-primary"
                                  >
                                    {a.client_name}
                                  </Link>
                                ) : (
                                  <span className="font-bold text-foreground">{a.client_name}</span>
                                )}
                                {a.event_venue ? (
                                  <span className="text-[10.5px] text-muted-foreground">📍 {a.event_venue}</span>
                                ) : null}
                              </div>
                            </td>

                            <td className="max-w-[260px] border-b border-border/70 px-3 py-2.5 align-middle">
                              <button
                                type="button"
                                onClick={() => {
                                  if (contractorObj && canEditSubAgreement) {
                                    setEditingContractor(contractorObj);
                                    setContractorModalOpen(true);
                                  }
                                }}
                                className="text-start font-extrabold text-indigo-950 underline decoration-indigo-300 underline-offset-2 hover:text-primary"
                              >
                                {a.subcontractor_name}
                              </button>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-muted-foreground">
                                {a.subcontractor_specialty ? <span>{a.subcontractor_specialty}</span> : null}
                                {a.subcontractor_tax_id ? <span className="num">ח.פ: {a.subcontractor_tax_id}</span> : null}
                                {a.subcontractor_phone ? <span className="num">{a.subcontractor_phone}</span> : null}
                              </div>
                              {a.service_description ? (
                                <p className="mt-0.5 text-[11px] font-semibold text-foreground/90">
                                  {a.service_description}
                                </p>
                              ) : null}
                            </td>

                            <td className="border-b border-border/70 px-3 py-2.5 text-center align-middle">
                              {a.client_paid ? (
                                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[11px] font-extrabold text-emerald-900">
                                  <CheckCircle2 className="size-3.5 text-emerald-600" />
                                  הלקוח שילם
                                </span>
                              ) : (
                                <div className="inline-flex flex-col items-center gap-0.5">
                                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-extrabold text-amber-950">
                                    <AlertTriangle className="size-3 text-amber-600" />
                                    לקוח טרם שילם
                                  </span>
                                  <span className="text-[10px] font-semibold text-muted-foreground">
                                    סטטוס אירוע: {formatStatusLabel(a.event_status || "ממתין")}
                                  </span>
                                </div>
                              )}
                            </td>

                            <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 align-middle">
                              <p className="num text-xs font-black text-foreground">{money(a.amount_gross)}</p>
                              <p className="num text-[10.5px] text-muted-foreground">
                                {a.vat_mode === "exempt"
                                  ? "ללא מע״מ / פטור"
                                  : `${money(a.amount_net)} לפני מע״מ (${vatModeLabel(a.vat_mode)})`}
                              </p>
                            </td>

                            <td className="border-b border-border/70 px-3 py-2.5 text-center align-middle">
                              {a.payment_status === "paid" ? (
                                <div className="inline-flex flex-col items-center gap-0.5">
                                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400 bg-emerald-100 px-2.5 py-0.5 text-[11px] font-black text-emerald-950">
                                    <CheckCircle2 className="size-3 text-emerald-700" /> שולם לקבלן
                                  </span>
                                  <span className="num text-[10px] font-semibold text-muted-foreground">
                                    {a.paid_at ? dateShort(a.paid_at) : ""}
                                    {a.subcontractor_invoice_number ? ` · חש׳ ${a.subcontractor_invoice_number}` : ""}
                                  </span>
                                  {canAccessFullAccounting ? (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setExpensesSubView("ledger");
                                        if (a.paid_at && /^\d{4}/.test(a.paid_at)) {
                                          setExpenseYear(a.paid_at.slice(0, 4));
                                        }
                                        setExpenseMonth("all");
                                        switchMainTab("expenses");
                                      }}
                                      className="text-[10px] font-extrabold text-rose-700 underline hover:text-rose-900"
                                    >
                                      צפה ביומן ההוצאות ↗
                                    </button>
                                  ) : null}
                                </div>
                              ) : a.client_paid ? (
                                <span className="inline-flex items-center rounded-full border border-indigo-300 bg-indigo-50 px-2.5 py-0.5 text-[11px] font-extrabold text-indigo-900">
                                  זמין לתשלום
                                </span>
                              ) : (
                                <span className="inline-flex items-center rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-[11px] font-bold text-slate-700">
                                  בהמתנה לגבייה
                                </span>
                              )}
                            </td>

                            <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 text-center align-middle">
                              <div className="inline-flex items-center gap-1.5">
                                {canEditSubPayment ? (
                                  a.payment_status !== "paid" ? (
                                    a.client_paid ? (
                                      <Button
                                        type="button"
                                        size="sm"
                                        className="h-8 bg-emerald-600 px-3 text-xs font-extrabold text-white hover:bg-emerald-700"
                                        onClick={() => setPayModalTarget(a)}
                                      >
                                        <CheckCircle2 className="size-3.5" /> שלם לקבלן
                                      </Button>
                                    ) : (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        className="h-8 border-amber-300 bg-amber-50/70 px-2.5 text-[11px] font-bold text-amber-900 hover:bg-amber-100"
                                        onClick={() =>
                                          toast.warning(
                                            `האירוע של "${a.client_name}" טרם סומן כ"שולם" בלשונית ההכנסות — לא משלמים לקבלן משנה לפני גבייה מהלקוח.`,
                                          )
                                        }
                                        title="התשלום נעול עד שהאירוע יסומן כ״שולם״ בלשונית ההכנסות"
                                      >
                                        <Lock className="size-3.5" /> ממתין ללקוח
                                      </Button>
                                    )
                                  ) : (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      className="h-7 px-2 text-[11px] font-bold"
                                      onClick={() => void handleRevertSubcontractorPayment(a)}
                                      title="ביטול סימון תשלום והסרת ההוצאה האוטומטית"
                                    >
                                      <RotateCcw className="size-3" /> בטל תשלום
                                    </Button>
                                  )
                                ) : null}

                                {canEditSubAgreement && a.payment_status !== "paid" ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingAssignment(a);
                                        setAssignModalOpen(true);
                                      }}
                                      title="עריכת סכום ופירוט קבלן משנה"
                                      className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                                    >
                                      <Pencil className="size-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setDeletingAssignment(a)}
                                      title="הסרת שיוך קבלן משנה מההצעה"
                                      className="rounded-md p-1.5 text-muted-foreground hover:bg-red-50 hover:text-red-700"
                                    >
                                      <Trash2 className="size-3.5" />
                                    </button>
                                  </>
                                ) : null}
                              </div>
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
            /* תת-תצוגה ב': מאגר קבלני משנה */
            <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
              {!filteredDirectory.length ? (
                <div className="py-10">
                  <EmptyState
                    icon={Briefcase}
                    title="מאגר קבלני המשנה ריק"
                    description="הזן כאן את פרטי קבלני המשנה שלך (שם, ח.פ/ע.מ, טלפון ותחום), כדי שתוכל לבחור אותם בקלות מתוך חלונית ״סיווג גבוה״ בכל הצעת מחיר."
                    action={
                      canEditSubAgreement ? (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => {
                            setEditingContractor(null);
                            setContractorModalOpen(true);
                          }}
                        >
                          <Plus className="size-4" /> קבלן משנה חדש
                        </Button>
                      ) : undefined
                    }
                  />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[920px] border-separate border-spacing-0 text-xs">
                    <thead>
                      <tr className="bg-slate-900 text-[11.5px] font-extrabold text-white">
                        <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">שם קבלן משנה</th>
                        <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">תחום</th>
                        <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">איש קשר וטלפון</th>
                        <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">ח.פ. / ע.מ.</th>
                        <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">יתרה לתשלום</th>
                        <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">מוכן לתשלום (לקוח שילם)</th>
                        <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">שולם סה״כ</th>
                        <th className="border-b-2 border-slate-800 px-3 py-2.5 text-center">פעולות</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredDirectory.map((s) => (
                        <tr key={s.id} className="hover:bg-muted/35">
                          <td className="border-b border-border/70 px-3 py-2.5">
                            <div className="flex items-center gap-1.5">
                              <span className="font-extrabold text-foreground">{s.name}</span>
                              {!s.is_active ? (
                                <span className="rounded bg-slate-200 px-1.5 py-0.2 text-[10px] font-bold text-slate-700">
                                  לא פעיל
                                </span>
                              ) : null}
                            </div>
                            {s.payment_terms ? (
                              <p className="text-[10.5px] text-muted-foreground">תנאים: {s.payment_terms}</p>
                            ) : null}
                          </td>
                          <td className="border-b border-border/70 px-3 py-2.5 font-semibold text-foreground">
                            {s.specialty || "—"}
                          </td>
                          <td className="border-b border-border/70 px-3 py-2.5">
                            <div className="space-y-0.5">
                              {s.contact_name ? <p className="font-semibold text-foreground">{s.contact_name}</p> : null}
                              {s.phone ? (
                                <p className="num inline-flex items-center gap-1 text-muted-foreground">
                                  <Phone className="size-3" /> {s.phone}
                                </p>
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </div>
                          </td>
                          <td className="num border-b border-border/70 px-3 py-2.5 font-semibold text-foreground">
                            {s.tax_id || "—"}
                          </td>
                          <td className="num border-b border-border/70 px-3 py-2.5 font-extrabold text-amber-800">
                            {s.unpaid_gross > 0 ? money(s.unpaid_gross) : "₪0"}
                          </td>
                          <td className="num border-b border-border/70 px-3 py-2.5 font-extrabold text-indigo-700">
                            {s.ready_to_pay_gross > 0 ? money(s.ready_to_pay_gross) : "₪0"}
                          </td>
                          <td className="num border-b border-border/70 px-3 py-2.5 font-extrabold text-emerald-700">
                            {s.paid_gross > 0 ? money(s.paid_gross) : "₪0"}
                          </td>
                          <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 text-center">
                            <div className="inline-flex items-center gap-1">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-7 px-2 text-[11px] font-bold"
                                onClick={() => {
                                  setSubFilterContractorId(s.id);
                                  setSubFilterEventId("all");
                                  setSubView("assignments");
                                }}
                              >
                                אירועים ({s.assignments_count})
                              </Button>
                              {canEditSubAgreement ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingContractor(s);
                                      setContractorModalOpen(true);
                                    }}
                                    title="עריכת פרטי קבלן"
                                    className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                                  >
                                    <Pencil className="size-3.5" />
                                  </button>
                                  {s.assignments_count === 0 ? (
                                    <button
                                      type="button"
                                      onClick={() => setDeletingContractor(s)}
                                      title="מחיקת קבלן משנה"
                                      className="rounded-md p-1.5 text-muted-foreground hover:bg-red-50 hover:text-red-700"
                                    >
                                      <Trash2 className="size-3.5" />
                                    </button>
                                  ) : null}
                                </>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      ) : null}

      {/* ===================================================================== */}
      {/* לשונית 4: התחשבנות ספקים (כרטסת הדדית — הזמנות ציוד מול ביצוע אירועים) */}
      {/* ===================================================================== */}
      {effectiveTab === "reconciliation" && canAccessFullAccounting ? (
        <VendorReconciliationPanel
          clients={clientsQ.data ?? []}
          availableYears={availableYears}
          onRefreshAll={refreshAllAccounting}
        />
      ) : null}

      {/* חלון יומן תנועות ותקבולים ידניים */}
      <Dialog
        open={ledgerOpen}
        onOpenChange={setLedgerOpen}
        title={`יומן תנועות ותקבולים (${finance.length})`}
        description="תיעוד תקבולים, העברות בנקאיות והוצאות המשויכות לאירועים"
        size="lg"
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setLedgerOpen(false);
                setEntryDefaultKind("תשלום");
                setEntryOpen(true);
              }}
            >
              <Plus className="size-4" /> תנועה ידנית חדשה
            </Button>
            <Button type="button" variant="outline" onClick={() => setLedgerOpen(false)}>
              סגירה
            </Button>
          </div>
        }
      >
        {!finance.length ? (
          <p className="py-6 text-center text-sm text-muted-foreground">אין תנועות כספיות מתועדות.</p>
        ) : (
          <ul className="max-h-[55vh] divide-y divide-border/60 overflow-y-auto">
            {finance.slice(0, 40).map((f) => {
              const ev = events.find((e) => e.id === f.event_id);
              return (
                <li key={f.id} className="flex items-center justify-between gap-3 px-2 py-2.5 text-xs">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-foreground">
                      {f.kind} · {ev?.title ?? "ללא אירוע"}
                    </p>
                    <p className="truncate text-muted-foreground">
                      {f.notes ? `${f.notes} · ` : ""}
                      {f.doc_number || "ללא אסמכתא"} · {dateShort(f.issued_at ?? f.created_at)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="num font-bold text-foreground">{money(f.amount)}</span>
                    <StatusPill status={f.status} />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Dialog>

      {/* חלונות עריכת אירוע, כרטיס לקוח, הפקה מבוקרת, וואטסאפ ומייל */}
      <EventForm
        open={eventFormOpen}
        onOpenChange={setEventFormOpen}
        event={editingEvent}
        clients={clients}
        profiles={profiles}
        currentProfile={profile}
        isAdmin={isAdmin || isSuperAdmin}
        onSaved={refreshAllAccounting}
      />

      <ClientForm
        open={Boolean(editingClient)}
        onOpenChange={(next) => {
          if (!next) setEditingClient(null);
        }}
        client={editingClient}
        onSaved={refreshAllAccounting}
      />

      <AccountingIssueVerifyDialog
        open={Boolean(issueTarget)}
        onOpenChange={(next) => {
          if (!next) setIssueTarget(null);
        }}
        mode={issueTarget?.mode ?? "proforma"}
        quoteId={issueTarget?.row.latestQuote?.id ?? null}
        event={issueTarget?.row.event ?? null}
        client={issueTarget?.row.client ?? null}
        existingIssuedDocs={
          issueTarget
            ? paperlessDocs.filter(
                (pd) =>
                  pd.event_id === issueTarget.row.event.id ||
                  (issueTarget.row.latestQuote && pd.quote_id === issueTarget.row.latestQuote.id),
              )
            : []
        }
        onOpenClientCard={(cl) => setEditingClient(cl)}
        onOpenEventEdit={(ev) => {
          setEditingEvent(ev);
          setEventFormOpen(true);
        }}
        onIssued={refreshAllAccounting}
      />

      <ClientDocumentWhatsappDialog
        open={Boolean(waTarget)}
        onOpenChange={(next) => {
          if (!next) setWaTarget(null);
        }}
        quoteId={waTarget?.latestQuote?.id ?? null}
        eventId={waTarget?.event.id ?? null}
        clientId={waTarget?.client?.id ?? waTarget?.event.client_id ?? null}
        clientName={waTarget?.clientName !== "—" ? waTarget?.clientName : null}
        eventTitle={waTarget?.event.venue || waTarget?.event.title || null}
        initialPhone={waTarget?.latestQuote?.event_contact_phone || waTarget?.client?.phone || null}
        initialRecipientName={waTarget?.latestQuote?.event_contact_name || waTarget?.clientName || null}
      />

      <AccountingDocumentEmailDialog
        open={Boolean(emailTarget)}
        onOpenChange={(next) => {
          if (!next) setEmailTarget(null);
        }}
        quoteId={emailTarget?.latestQuote?.id ?? null}
        eventId={emailTarget?.event.id ?? null}
        clientId={emailTarget?.client?.id ?? emailTarget?.event.client_id ?? null}
        clientName={emailTarget?.clientName !== "—" ? emailTarget?.clientName : null}
        defaultEmail={emailTarget?.client?.email ?? ""}
        eventTitle={emailTarget?.event.venue || emailTarget?.event.title || null}
      />

      <FinanceEntryDialog
        open={entryOpen}
        onOpenChange={setEntryOpen}
        events={events}
        userId={user?.id}
        defaultKind={entryDefaultKind}
        onSaved={refreshAllAccounting}
      />

      {/* חלונות ניהול קבלני משנה, שיוך להצעה ואישור תשלום המקושר להוצאות */}
      <SubcontractorFormDialog
        open={contractorModalOpen}
        onOpenChange={setContractorModalOpen}
        contractor={editingContractor}
        onSaved={refreshAllAccounting}
      />

      <AssignSubcontractorDialog
        open={assignModalOpen}
        onOpenChange={setAssignModalOpen}
        subcontractors={subcontractors}
        quotes={quotes}
        events={events}
        assignment={editingAssignment}
        onOpenNewContractor={() => {
          setEditingContractor(null);
          setContractorModalOpen(true);
        }}
        onSaved={refreshAllAccounting}
      />

      <PaySubcontractorDialog
        assignment={payModalTarget}
        onOpenChange={(v) => {
          if (!v) setPayModalTarget(null);
        }}
        onPaid={() => {
          notifyDataChanged("finance");
          refreshAllAccounting();
        }}
      />

      <ConfirmDialog
        open={Boolean(deletingAssignment)}
        onOpenChange={(v) => {
          if (!v) setDeletingAssignment(null);
        }}
        title="להסיר את שיוך קבלן המשנה?"
        description="החיוב לקבלן המשנה יוסר מהצעת המחיר."
        confirmLabel="הסר שיוך"
        onConfirm={() => void confirmDeleteAssignment()}
      />

      <ConfirmDialog
        open={Boolean(deletingContractor)}
        onOpenChange={(v) => {
          if (!v) setDeletingContractor(null);
        }}
        title="למחוק את כרטיס קבלן המשנה?"
        description="הקבלן יימחק מהמאגר לצמיתות."
        confirmLabel="מחק קבלן"
        onConfirm={() => void confirmDeleteContractor()}
      />
    </div>
  );
}

function SubcontractorFormDialog({
  open,
  onOpenChange,
  contractor,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  contractor: SubcontractorDirectoryRow | null;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [contactName, setContactName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [taxId, setTaxId] = useState("");
  const [specialty, setSpecialty] = useState("");
  const [paymentTerms, setPaymentTerms] = useState("");
  const [notes, setNotes] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setName(contractor?.name ?? "");
    setContactName(contractor?.contact_name ?? "");
    setPhone(contractor?.phone ?? "");
    setEmail(contractor?.email ?? "");
    setTaxId(contractor?.tax_id ?? "");
    setSpecialty(contractor?.specialty ?? "");
    setPaymentTerms(contractor?.payment_terms ?? "");
    setNotes(contractor?.notes ?? "");
    setIsActive(contractor ? contractor.is_active !== false : true);
  }, [open, contractor]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError("נא להזין את שם קבלן המשנה");
      return;
    }
    setBusy(true);
    const url = contractor ? `/api/subcontractors/${contractor.id}` : "/api/subcontractors";
    const res = await authedApiFetch(url, {
      method: contractor ? "PATCH" : "POST",
      body: JSON.stringify({
        name: name.trim(),
        contact_name: contactName.trim(),
        phone: phone.trim(),
        email: email.trim(),
        tax_id: taxId.trim(),
        specialty: specialty.trim(),
        payment_terms: paymentTerms.trim(),
        notes: notes.trim(),
        is_active: isActive,
      }),
    });
    const data = await res.json().catch(() => null);
    setBusy(false);
    if (!res.ok || !data?.ok) {
      setError(data?.message || "לא הצלחנו לשמור את כרטיס קבלן המשנה");
      return;
    }
    toast.success(contractor ? "פרטי קבלן המשנה עודכנו" : "קבלן המשנה נוסף למאגר");
    onSaved();
    onOpenChange(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={contractor ? "עריכת כרטיס קבלן משנה" : "הוספת קבלן משנה למאגר"}
      description="מידע פנימי ומסווג למשרד ולהנהלת חשבונות בלבד — אינו חשוף ללקוחות או לצוות השטח"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            ביטול
          </Button>
          <Button type="submit" form="subcontractor-card-form" disabled={busy}>
            {busy ? "שומר…" : "שמירת קבלן"}
          </Button>
        </div>
      }
    >
      <form id="subcontractor-card-form" onSubmit={handleSave} className="space-y-3.5">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="שם הקבלן / חברה *" htmlFor="sub-name">
            <Input
              id="sub-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="לדוגמה: א.ב. מסכי לד בע״מ"
              className="h-10"
            />
          </Field>
          <Field label="תחום התמחות" htmlFor="sub-spec">
            <Input
              id="sub-spec"
              value={specialty}
              onChange={(e) => setSpecialty(e.target.value)}
              placeholder="לדוגמה: מסכי לד / הגברה / גנרטורים / במות"
              className="h-10"
            />
          </Field>
          <Field label="איש קשר" htmlFor="sub-contact">
            <Input id="sub-contact" value={contactName} onChange={(e) => setContactName(e.target.value)} className="h-10" />
          </Field>
          <Field label="טלפון" htmlFor="sub-phone">
            <Input id="sub-phone" value={phone} onChange={(e) => setPhone(e.target.value)} dir="ltr" className="h-10" />
          </Field>
          <Field label="ח.פ. / ע.מ." htmlFor="sub-tax">
            <Input id="sub-tax" value={taxId} onChange={(e) => setTaxId(e.target.value)} dir="ltr" className="h-10" />
          </Field>
          <Field label="אימייל" htmlFor="sub-email">
            <Input id="sub-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} dir="ltr" className="h-10" />
          </Field>
        </div>

        <Field label="תנאי תשלום מוסכמים" htmlFor="sub-terms">
          <Input
            id="sub-terms"
            value={paymentTerms}
            onChange={(e) => setPaymentTerms(e.target.value)}
            placeholder="לדוגמה: לאחר גביית תשלום מהלקוח / שוטף + 30"
            className="h-10"
          />
        </Field>

        <Field label="הערות פנימיות" htmlFor="sub-notes">
          <Textarea
            id="sub-notes"
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="פרטי בנק להעברה, דגשים להנהלת חשבונות…"
          />
        </Field>

        {contractor ? (
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-foreground">
            <Checkbox checked={isActive} onCheckedChange={setIsActive} label="קבלן פעיל לבחירה בהצעות מחיר" />
            <span>קבלן פעיל לבחירה בהצעות מחיר</span>
          </label>
        ) : null}

        {error ? (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

function AssignSubcontractorDialog({
  open,
  onOpenChange,
  subcontractors,
  quotes,
  events,
  assignment,
  onOpenNewContractor,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  subcontractors: SubcontractorDirectoryRow[];
  quotes: Quote[];
  events: EventRow[];
  assignment: SubcontractorAssignmentRow | null;
  onOpenNewContractor: () => void;
  onSaved: () => void;
}) {
  const [quoteId, setQuoteId] = useState("");
  const [subcontractorId, setSubcontractorId] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [vatMode, setVatMode] = useState<SubcontractorVatMode>("plus_vat");
  const [serviceDescription, setServiceDescription] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const eventsMap = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);
  const sortedQuotes = useMemo(
    () =>
      [...quotes].sort((a, b) =>
        String(b.event_date ?? b.quote_date ?? "").localeCompare(String(a.event_date ?? a.quote_date ?? "")),
      ),
    [quotes],
  );

  useEffect(() => {
    if (!open) return;
    setError(null);
    setQuoteId(assignment?.quote_id ?? "");
    setSubcontractorId(assignment?.subcontractor_id ?? "");
    setAmountInput(assignment ? String(assignment.amount_input) : "");
    setVatMode(assignment?.vat_mode ?? "plus_vat");
    setServiceDescription(assignment?.service_description ?? "");
    setNotes(assignment?.notes ?? "");
  }, [open, assignment]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!quoteId) {
      setError("נא לבחור הצעת מחיר");
      return;
    }
    if (!subcontractorId) {
      setError("נא לבחור קבלן משנה מהמאגר");
      return;
    }
    const amt = Number(amountInput);
    if (!Number.isFinite(amt) || amt <= 0) {
      setError("נא להזין סכום גדול מאפס");
      return;
    }
    setBusy(true);
    const res = await authedApiFetch("/api/subcontractors/assignments", {
      method: "POST",
      body: JSON.stringify({
        id: assignment?.id,
        quote_id: quoteId,
        subcontractor_id: subcontractorId,
        amount_input: amt,
        vat_mode: vatMode,
        service_description: serviceDescription.trim(),
        notes: notes.trim(),
      }),
    });
    const data = await res.json().catch(() => null);
    setBusy(false);
    if (!res.ok || !data?.ok) {
      setError(data?.message || "לא הצלחנו לשמור את שיוך קבלן המשנה");
      return;
    }
    toast.success(assignment ? "שיוך קבלן המשנה עודכן" : "קבלן המשנה שויך להצעת המחיר");
    onSaved();
    onOpenChange(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={assignment ? "עריכת חיוב קבלן משנה" : "שיוך קבלן משנה להצעת מחיר"}
      description="החיוב נשמר תחת סיווג גבוה בלבד ומקושר אוטומטית למצב הגבייה של האירוע"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            ביטול
          </Button>
          <Button type="submit" form="assign-sub-form" disabled={busy}>
            {busy ? "שומר…" : "שמירת שיוך"}
          </Button>
        </div>
      }
    >
      <form id="assign-sub-form" onSubmit={handleSave} className="space-y-3.5">
        <Field label="הצעת מחיר / אירוע *" htmlFor="as-quote">
          <Select id="as-quote" value={quoteId} onChange={(e) => setQuoteId(e.target.value)} disabled={Boolean(assignment)}>
            <option value="">בחירת הצעת מחיר…</option>
            {sortedQuotes.map((q) => {
              const ev = q.event_id ? eventsMap.get(q.event_id) : undefined;
              const dt = ev?.event_date || q.event_date || q.quote_date;
              return (
                <option key={q.id} value={q.id}>
                  #{q.quote_number} · {q.client_name} {ev?.venue || q.venue ? `(${ev?.venue || q.venue})` : ""}{" "}
                  {dt ? `· ${dateShort(dt)}` : ""}
                </option>
              );
            })}
          </Select>
        </Field>

        <Field label="קבלן משנה *" htmlFor="as-sub">
          <div className="flex gap-2">
            <Select id="as-sub" value={subcontractorId} onChange={(e) => setSubcontractorId(e.target.value)} className="flex-1">
              <option value="">בחירת קבלן משנה…</option>
              {subcontractors
                .filter((s) => s.is_active || s.id === subcontractorId)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} {s.specialty ? `(${s.specialty})` : ""}
                  </option>
                ))}
            </Select>
            <Button type="button" variant="outline" onClick={onOpenNewContractor} className="shrink-0 text-xs">
              <Plus className="size-3.5" /> קבלן חדש
            </Button>
          </div>
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="סכום שמגיע לקבלן (₪) *" htmlFor="as-amount">
            <Input
              id="as-amount"
              type="number"
              min={0}
              step="any"
              inputMode="decimal"
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              className="h-10"
            />
          </Field>
          <Field label="יחס מע״מ" htmlFor="as-vat">
            <Select id="as-vat" value={vatMode} onChange={(e) => setVatMode(e.target.value as SubcontractorVatMode)}>
              <option value="plus_vat">לפני מע״מ (+ מע״מ)</option>
              <option value="included">כולל מע״מ</option>
              <option value="exempt">פטור / ללא מע״מ</option>
            </Select>
          </Field>
        </div>

        <Field label="מה הקבלן סיפק באירוע" htmlFor="as-desc">
          <Input
            id="as-desc"
            value={serviceDescription}
            onChange={(e) => setServiceDescription(e.target.value)}
            placeholder="לדוגמה: מסך לד חוץ + מפעיל / גנרטור מושתק 60KVA"
            className="h-10"
          />
        </Field>

        <Field label="הערות פנימיות להנה״ח" htmlFor="as-notes">
          <Textarea id="as-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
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

function PaySubcontractorDialog({
  assignment,
  onOpenChange,
  onPaid,
}: {
  assignment: SubcontractorAssignmentRow | null;
  onOpenChange: (v: boolean) => void;
  onPaid: () => void;
}) {
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [paidAt, setPaidAt] = useState(todayISO());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!assignment) return;
    setError(null);
    setInvoiceNumber(assignment.subcontractor_invoice_number || "");
    setPaidAt(assignment.paid_at || todayISO());
  }, [assignment]);

  async function confirmPay(e: React.FormEvent) {
    e.preventDefault();
    if (!assignment) return;
    setError(null);
    setBusy(true);
    const res = await authedApiFetch(`/api/subcontractors/assignments/${assignment.id}/pay`, {
      method: "POST",
      body: JSON.stringify({
        payment_status: "paid",
        subcontractor_invoice_number: invoiceNumber.trim(),
        paid_at: paidAt || todayISO(),
      }),
    });
    const data = await res.json().catch(() => null);
    setBusy(false);
    if (!res.ok || !data?.ok) {
      setError(data?.message || "לא הצלחנו לאשר את התשלום לקבלן המשנה");
      return;
    }
    toast.success(`התשלום ל"${assignment.subcontractor_name}" אושר ונרשם אוטומטית ביומן ההוצאות`);
    onPaid();
    onOpenChange(false);
  }

  return (
    <Dialog
      open={Boolean(assignment)}
      onOpenChange={onOpenChange}
      title="אישור תשלום לקבלן משנה ורישום הוצאה"
      description={
        assignment
          ? `${assignment.subcontractor_name} · אירוע: ${assignment.client_name} (${money(assignment.amount_gross)})`
          : ""
      }
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            ביטול
          </Button>
          <Button
            type="submit"
            form="pay-subcontractor-form"
            className="bg-emerald-600 text-white hover:bg-emerald-700"
            disabled={busy}
          >
            {busy ? "מעדכן…" : "אשר תשלום ורשום הוצאה"}
          </Button>
        </div>
      }
    >
      {assignment ? (
        <form id="pay-subcontractor-form" onSubmit={confirmPay} className="space-y-4">
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 p-3 text-xs text-emerald-950">
            <p className="font-extrabold">✓ האירוע של &quot;{assignment.client_name}&quot; מסומן כ״שולם״ על ידי הלקוח.</p>
            <p className="mt-1">
              אישור התשלום יסמן את החוב לקבלן כמשולם ויוסיף אוטומטית שורת הוצאה על סך{" "}
              <strong className="num">{money(assignment.amount_gross)}</strong> ביומן ההוצאות.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field label="מס׳ חשבונית קבלן / אסמכתא" htmlFor="ps-inv">
              <Input
                id="ps-inv"
                value={invoiceNumber}
                onChange={(e) => setInvoiceNumber(e.target.value)}
                placeholder="לדוגמה: חשבונית מס 4082"
                className="h-10"
              />
            </Field>
            <Field label="תאריך תשלום" htmlFor="ps-date">
              <Input
                id="ps-date"
                type="date"
                value={paidAt}
                onChange={(e) => setPaidAt(e.target.value)}
                className="h-10"
              />
            </Field>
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

function FinanceEntryDialog({
  open,
  onOpenChange,
  events,
  userId,
  defaultKind = "תשלום",
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  events: EventRow[];
  userId?: string;
  defaultKind?: string;
  onSaved: () => void;
}) {
  const [eventId, setEventId] = useState("");
  const [kind, setKind] = useState(defaultKind);
  const [amount, setAmount] = useState("");
  const [status, setStatus] = useState("שולם");
  const [docNumber, setDocNumber] = useState("");
  const [issuedAt, setIssuedAt] = useState(todayISO());
  const [dueAt, setDueAt] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setKind(defaultKind);
      setError(null);
    }
  }, [open, defaultKind]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!eventId && kind !== "הוצאה") {
      setError("נא לבחור אירוע.");
      return;
    }
    const value = Number(amount);
    if (!value || value <= 0) {
      setError("נא להזין סכום גדול מאפס.");
      return;
    }
    setBusy(true);
    const { error: dbError } = await db.from("finance_entries").insert({
      event_id: eventId || null,
      kind,
      amount: value,
      status,
      doc_number: docNumber.trim() || null,
      issued_at: issuedAt || null,
      due_at: dueAt || null,
      paid_at: status === "שולם" ? issuedAt || todayISO() : null,
      notes: notes.trim() || null,
      created_by: userId ?? null,
    });
    setBusy(false);
    if (dbError) {
      setError("לא הצלחנו לשמור את התנועה. נסה שוב.");
      return;
    }
    toast.success(kind === "הוצאה" ? "ההוצאה נשמרה ונסנכרנה ליומן ההוצאות" : "התנועה הכספית נשמרה");
    notifyDataChanged("finance");
    setAmount("");
    setDocNumber("");
    setNotes("");
    onSaved();
    onOpenChange(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={kind === "הוצאה" ? "רישום הוצאה ידנית" : "רישום תנועה כספית / תקבול"}
      description="תיעוד תשלום, הוצאה או אסמכתא ידנית במערכת הנהלת החשבונות"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            ביטול
          </Button>
          <Button type="submit" form="acc-finance-entry-form" disabled={busy}>
            {busy ? "שומר…" : "שמירה"}
          </Button>
        </div>
      }
    >
      <form id="acc-finance-entry-form" onSubmit={save} className="space-y-4">
        <Field label={kind === "הוצאה" ? "שיוך לאירוע (אופציונלי)" : "אירוע"} htmlFor="fp-event">
          <Select id="fp-event" value={eventId} onChange={(e) => setEventId(e.target.value)}>
            <option value="">{kind === "הוצאה" ? "— הוצאה כללית ללא אירוע —" : "בחירת אירוע"}</option>
            {events.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.title} · {dateShort(ev.event_date)}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="סוג תנועה" htmlFor="fp-kind">
            <Select id="fp-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
              {["תשלום", "חשבונית", "הוצאה", "הצעת מחיר", "חוזה"].map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="סטטוס" htmlFor="fp-status">
            <Select id="fp-status" value={status} onChange={(e) => setStatus(e.target.value)}>
              {["שולם", "ממתין", "באיחור"].map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="סכום (₪)" htmlFor="fp-amount">
            <Input
              id="fp-amount"
              type="number"
              min={1}
              step="any"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="h-11"
            />
          </Field>
          <Field label="מספר אסמכתא" htmlFor="fp-doc">
            <Input
              id="fp-doc"
              value={docNumber}
              onChange={(e) => setDocNumber(e.target.value)}
              placeholder="לדוגמה: 2026-1042"
              className="h-11"
            />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="תאריך" htmlFor="fp-issued">
            <Input id="fp-issued" type="date" value={issuedAt} onChange={(e) => setIssuedAt(e.target.value)} className="h-11" />
          </Field>
          <Field label="תאריך פירעון" htmlFor="fp-due">
            <Input id="fp-due" type="date" value={dueAt} onChange={(e) => setDueAt(e.target.value)} className="h-11" />
          </Field>
        </div>
        <Field label="הערות" htmlFor="fp-notes">
          <Textarea
            id="fp-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="פירוט ההוצאה, אמצעי תשלום, העברה בנקאית"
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
// END OF FILE - src/routes/_app.finance.tsx
