import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  AlertTriangle, ArrowUpDown, CalendarDays, CheckCircle2, ChevronDown,
  ChevronUp, Download, ExternalLink, FileCheck2, Mail, MapPin,
  Pencil, Plus, Printer, Receipt, RotateCcw, Search,
  ShieldAlert, UserCheck, Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/hooks/use-session";
import { useClients, useEvents, useFinance, useProfiles, useQuotes } from "@/hooks/use-data";
import { dataApiToken, db } from "@/integrations/neon/client";
import { notifyDataChanged } from "@/lib/data-events";
import { dateShort, money, num, todayISO, weekdayShort } from "@/lib/format";
import { EVENT_STATUSES, formatStatusLabel } from "@/lib/status-labels";
import { EmptyState, ErrorState, NoAccess, PageSkeleton, StatusPill } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Select, Textarea } from "@/components/ui/controls";
import { Dialog } from "@/components/ui/overlay";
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
import type { EventRow, Quote } from "@/lib/types";

export const Route = createFileRoute("/_app/finance")({ component: AccountingHubPage });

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
  const { user, profile, isAdmin, isSuperAdmin } = useSession();
  const qc = useQueryClient();

  // גישה אך ורק למנהל ולהנהלת חשבונות
  const canAccessAccounting = isSuperAdmin || isAdmin || profile?.role === "accounting";

  const eventsQ = useEvents(canAccessAccounting);
  const clientsQ = useClients(canAccessAccounting);
  const quotesQ = useQuotes(canAccessAccounting);
  const financeQ = useFinance(canAccessAccounting);
  const profilesQ = useProfiles(canAccessAccounting);

  const hubMetaQ = useQuery({
    queryKey: ["accounting_hub_meta"],
    enabled: canAccessAccounting,
    staleTime: 10_000,
    queryFn: async () => {
      const token = await dataApiToken();
      const res = await fetch("/api/accounting/hub-meta", {
        headers: { authorization: `Bearer ${token}` },
      });
      if (!res.ok) return { paperlessDocuments: [] as PaperlessIssuedDocRow[], extraFilesByEvent: {} as Record<string, number> };
      const data = await res.json().catch(() => null);
      return {
        paperlessDocuments: (data?.paperlessDocuments ?? []) as PaperlessIssuedDocRow[],
        extraFilesByEvent: (data?.extraFilesByEvent ?? {}) as Record<string, number>,
      };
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

  const [issueTarget, setIssueTarget] = useState<{
    mode: "proforma" | "tax_invoice";
    row: AccountingRow;
  } | null>(null);

  const [waTarget, setWaTarget] = useState<AccountingRow | null>(null);
  const [emailTarget, setEmailTarget] = useState<AccountingRow | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const headerCardRef = useRef<HTMLDivElement>(null);
  const tableZoneRef = useRef<HTMLDivElement>(null);
  const desktopScrollRef = useRef<HTMLDivElement>(null);
  const mobileScrollRef = useRef<HTMLDivElement>(null);
  const [tableHeight, setTableHeight] = useState<number | null>(null);

  // נעילת החלק העליון במקומו וחישוב מדויק של גובה אזור הגלילה של טבלת האירועים בלבד
  useLayoutEffect(() => {
    if (!canAccessAccounting || eventsQ.isLoading || clientsQ.isLoading || quotesQ.isLoading) return;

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
  }, [canAccessAccounting, eventsQ.isLoading, clientsQ.isLoading, quotesQ.isLoading]);

  // איפוס גלילת הטבלה לראש הרשימה בעת מעבר בין חודשים / שנים / סינון
  useEffect(() => {
    desktopScrollRef.current?.scrollTo({ top: 0 });
    mobileScrollRef.current?.scrollTo({ top: 0 });
  }, [selectedYear, selectedMonth, statusFilter, search, sortDir]);

  const events = eventsQ.data ?? [];
  const clients = (clientsQ.data ?? []) as ClientWithTax[];
  const quotes = (quotesQ.data ?? []) as QuoteWithPaperless[];
  const finance = financeQ.data ?? [];
  const profiles = profilesQ.data ?? [];
  const paperlessDocs = hubMetaQ.data?.paperlessDocuments ?? [];
  const extraFilesByEvent = hubMetaQ.data?.extraFilesByEvent ?? {};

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
    return Array.from(yearSet).sort((a, b) => b.localeCompare(a));
  }, [events, currentYear]);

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
      list.sort((a, b) => String(b.updated_at ?? b.created_at ?? "").localeCompare(String(a.updated_at ?? a.created_at ?? "")));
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
      const manualReceived = entries.filter((f) => f.kind === "תשלום" && f.status === "שולם").reduce((s, f) => s + Number(f.amount ?? 0), 0);

      const isPaidStatus = event.status === "שולם";
      const received = isPaidStatus ? (eventAmount > 0 ? eventAmount : manualReceived) : manualReceived;
      const due = isPaidStatus ? 0 : Math.max(0, (invoiced || eventAmount) - manualReceived);

      const evPaperless = paperlessDocs.filter(
        (pd) => pd.event_id === event.id || (latestQuote && pd.quote_id === latestQuote.id),
      );
      const proformaDoc = evPaperless.find((pd) => pd.doc_type === "payment_request") ?? null;
      const taxInvoiceDoc = evPaperless.find((pd) => pd.doc_type !== "payment_request") ?? null;

      const legacyQuotePaperless =
        !proformaDoc && !taxInvoiceDoc && (latestQuote?.paperless_document_number || latestQuote?.paperless_url) ? 1 : 0;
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
    const list = statusFilter === "all"
      ? [...periodRows]
      : periodRows.filter((r) => r.event.status === statusFilter);
    return list.sort((a, b) =>
      sortDir === "asc"
        ? a.event.event_date.localeCompare(b.event.event_date)
        : b.event.event_date.localeCompare(a.event.event_date),
    );
  }, [periodRows, statusFilter, sortDir]);

  if (!canAccessAccounting) return <NoAccess moduleLabel="הנהלת חשבונות" />;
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
    for (const k of [["events"], ["clients"], ["quotes"], ["finance"], ["accounting_hub_meta"], ["wa_client_docs"], ["email_client_docs"]]) {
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
    toast.success(`סטטוס האירוע עודכן ל-"${formatStatusLabel(nextStatus)}"`);
    notifyDataChanged("events");
    void eventsQ.refetch();
  }

  function exportCsv() {
    const header = [
      "תאריך", "שם לקוח", "ח.פ./ע.מ.", "מיקום האירוע", "סטטוס",
      "סכום האירוע", "נגבה", "יתרה", "מס׳ הצעה", "חשבון עסקה", "חשבונית מס",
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
    a.download = `הנהלת-חשבונות-${todayISO()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("קובץ האקסל (CSV) הורד בהצלחה");
  }

  const fixedBoxStyle = tableHeight ? { height: `${tableHeight}px` } : undefined;

  return (
    <div ref={rootRef} className="flex flex-col gap-2.5 lg:-mb-9">
      {/* חלק עליון קבוע (אינו נגלל לעולם): סרגל סיכום, חיפוש, שנים ו-12 חודשים */}
      <div ref={headerCardRef} className="shrink-0 rounded-xl border border-border bg-card px-3 py-2 shadow-2xs">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 pe-1">
            <h1 className="whitespace-nowrap text-base font-black tracking-tight text-foreground">
              הנהלת חשבונות
            </h1>
            <span className="num rounded-full bg-muted px-2 py-0.5 text-[11px] font-extrabold text-muted-foreground">
              {num(filtered.length)}
            </span>
          </div>

          {/* חלונית 1 מימין: רק אירועים בסטטוס "ממתין לתשלום" */}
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

          {/* חלונית 2 מימין: נגבה בפועל — נשאב ישירות מסטטוס "שולם" */}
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

          {/* חיפוש, סינון סטטוס וכפתורי פעולה בצד שמאל של השורה הראשונה */}
          <div className="ms-auto flex flex-wrap items-center gap-1.5">
            <div className="relative">
              <Search className="pointer-events-none absolute end-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="חיפוש לקוח, ח.פ., מיקום, מס׳…"
                className="h-8 w-44 pe-8 text-xs xl:w-52"
                aria-label="חיפוש בהנהלת חשבונות"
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
                <option key={s} value={s}>{formatStatusLabel(s)}</option>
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

            <Button type="button" size="sm" variant="outline" className="h-8 px-2.5 text-xs" onClick={exportCsv} title="ייצוא התצוגה הנוכחית לקובץ CSV">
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

        {/* שורה 2: לחצן רשימת שנים לבחירה + כל השנה + 12 לחצני חודשי השנה הלועזיים */}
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

      {/* אזור טבלת האירועים: הכותרת הכהה קבועה בראש הטבלה והגלילה מתבצעת אך ורק בשורות האירועים */}
      <div ref={tableZoneRef} className="min-h-0 flex-1">
        {/* טבלת הנהלת חשבונות לדסקטופ — כותרות נקיות ללא מספור, הצעת מחיר רחבה ו-3 לחצני סמל בסוף כל שורה */}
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
                            <Button type="button" size="sm" onClick={() => { setEditingEvent(null); setEventFormOpen(true); }}>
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

                    return (
                      <tr key={r.event.id} className="transition-colors hover:bg-muted/35">
                        {/* תאריך */}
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

                        {/* שם לקוח עם קישור לכרטיס לקוח */}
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

                        {/* מיקום האירוע */}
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

                        {/* סטטוס עם שינוי מיידי */}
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

                        {/* סכום האירוע */}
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
                        </td>

                        {/* הפק חשבון עסקה */}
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

                        {/* הפק חשבונית מס מפייפרלס */}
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
                              title={!r.hasTaxId ? "חסר ח.פ. ללקוח — לחיצה תפתח חלון להשלמת ח.פ. ובדיקת המסמך" : "בדיקת מסמך והפקת חשבונית מס ב-Paperless"}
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

                        {/* הצעת מחיר — כפתור מוגדל עם הכיתוב המלא "הצעת מחיר + מספר" */}
                        <td className="border-b border-border/70 px-2.5 py-2.5 text-center align-middle">
                          {r.latestQuote ? (
                            <Button
                              asChild
                              size="sm"
                              variant="outline"
                              className="h-8 whitespace-nowrap rounded-full border-slate-300 bg-slate-50/85 px-3.5 text-xs font-extrabold text-slate-900 shadow-2xs hover:border-indigo-300 hover:bg-indigo-50/70 hover:text-indigo-950"
                            >
                              <Link to="/quotes/$id" params={{ id: r.latestQuote.id }} title="תיקון ועריכת נתונים בהצעת המחיר">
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

                        {/* סוף השורה: 3 לחצני סמל צמודים — וואטסאפ / מייל / הדפסה */}
                        <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 text-center align-middle">
                          <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200/90 bg-slate-50/80 p-1 shadow-2xs">
                            {/* 1. לוגו וואטסאפ */}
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

                            {/* 2. סמל מייל */}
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

                            {/* 3. סמל הדפסה */}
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

        {/* תצוגת מובייל / טאבלט — גלילה פנימית בלבד תחת הסרגל הקבוע */}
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
                    <Button type="button" size="sm" onClick={() => { setEditingEvent(null); setEventFormOpen(true); }}>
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
              {filtered.map((r) => (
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
                    <Button type="button" size="sm" variant="secondary" className="h-8 text-xs font-bold" onClick={() => setIssueTarget({ mode: "proforma", row: r })}>
                      <FileCheck2 className="size-3.5" /> {r.proformaDoc ? `עסקה #${r.proformaDoc.doc_number}` : "הפק חשבון עסקה"}
                    </Button>
                    <Button type="button" size="sm" className="h-8 text-xs font-bold" onClick={() => setIssueTarget({ mode: "tax_invoice", row: r })}>
                      <Receipt className="size-3.5" /> {r.taxInvoiceDoc ? `חשבונית #${r.taxInvoiceDoc.doc_number}` : "הפק חשבונית מס"}
                    </Button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2 text-xs">
                    <div className="flex items-center gap-2">
                      {r.latestQuote ? (
                        <Button asChild size="sm" variant="outline" className="h-8 rounded-full px-3 text-xs font-extrabold">
                          <Link to="/quotes/$id" params={{ id: r.latestQuote.id }}>
                            <Pencil className="size-3.5 text-indigo-600" />
                            <span>הצעת מחיר</span>
                            <span dir="ltr" className="num font-black">#{r.latestQuote.quote_number}</span>
                          </Link>
                        </Button>
                      ) : (
                        <Button asChild size="sm" variant="outline" className="h-8 rounded-full border-dashed px-3 text-xs">
                          <Link to="/quotes/new" search={{ event: r.event.id, date: r.event.event_date }}>
                            <Plus className="size-3" /> צור הצעת מחיר
                          </Link>
                        </Button>
                      )}
                      <Link to="/events/$id" params={{ id: r.event.id }} className="font-semibold text-muted-foreground hover:text-primary">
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
              ))}
            </>
          )}
        </div>
      </div>

      {/* חלון יומן תנועות ותקבולים ידניים */}
      <Dialog
        open={ledgerOpen}
        onOpenChange={setLedgerOpen}
        title={`יומן תנועות ותקבולים ידניים (${finance.length})`}
        description="תיעוד תקבולים, העברות בנקאיות והוצאות ידניות המשויכות לאירועים"
        size="lg"
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setLedgerOpen(false);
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
          <p className="py-6 text-center text-sm text-muted-foreground">אין תנועות כספיות ידניות מתועדות.</p>
        ) : (
          <ul className="max-h-[55vh] divide-y divide-border/60 overflow-y-auto">
            {finance.slice(0, 30).map((f) => {
              const ev = events.find((e) => e.id === f.event_id);
              return (
                <li key={f.id} className="flex items-center justify-between gap-3 px-2 py-2.5 text-xs">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-foreground">{f.kind} · {ev?.title ?? "אירוע"}</p>
                    <p className="text-muted-foreground">{f.doc_number || "ללא אסמכתא"} · {dateShort(f.issued_at ?? f.created_at)}</p>
                  </div>
                  <div className="flex items-center gap-2">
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
        onOpenChange={(next) => { if (!next) setEditingClient(null); }}
        client={editingClient}
        onSaved={refreshAllAccounting}
      />

      <AccountingIssueVerifyDialog
        open={Boolean(issueTarget)}
        onOpenChange={(next) => { if (!next) setIssueTarget(null); }}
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
        onOpenChange={(next) => { if (!next) setWaTarget(null); }}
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
        onOpenChange={(next) => { if (!next) setEmailTarget(null); }}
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
        onSaved={refreshAllAccounting}
      />
    </div>
  );
}

function FinanceEntryDialog({
  open,
  onOpenChange,
  events,
  userId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  events: EventRow[];
  userId?: string;
  onSaved: () => void;
}) {
  const [eventId, setEventId] = useState("");
  const [kind, setKind] = useState("תשלום");
  const [amount, setAmount] = useState("");
  const [status, setStatus] = useState("שולם");
  const [docNumber, setDocNumber] = useState("");
  const [issuedAt, setIssuedAt] = useState(todayISO());
  const [dueAt, setDueAt] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!eventId) { setError("נא לבחור אירוע."); return; }
    const value = Number(amount);
    if (!value || value <= 0) { setError("נא להזין סכום גדול מאפס."); return; }
    setBusy(true);
    const { error: dbError } = await db.from("finance_entries").insert({
      event_id: eventId,
      kind,
      amount: value,
      status,
      doc_number: docNumber.trim() || null,
      issued_at: issuedAt || null,
      due_at: dueAt || null,
      paid_at: status === "שולם" ? todayISO() : null,
      notes: notes.trim() || null,
      created_by: userId ?? null,
    });
    setBusy(false);
    if (dbError) { setError("לא הצלחנו לשמור את התנועה. נסה שוב."); return; }
    toast.success("התנועה הכספית נשמרה");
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
      title="רישום תנועה כספית / תקבול"
      description="תיעוד תשלום שהתקבל, הוצאה או אסמכתא ידנית לאירוע"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>ביטול</Button>
          <Button type="submit" form="acc-finance-entry-form" disabled={busy}>{busy ? "שומר…" : "שמירה"}</Button>
        </div>
      }
    >
      <form id="acc-finance-entry-form" onSubmit={save} className="space-y-4">
        <Field label="אירוע" htmlFor="fp-event">
          <Select id="fp-event" value={eventId} onChange={(e) => setEventId(e.target.value)}>
            <option value="">בחירת אירוע</option>
            {events.map((ev) => (
              <option key={ev.id} value={ev.id}>{ev.title} · {dateShort(ev.event_date)}</option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="סוג תנועה" htmlFor="fp-kind">
            <Select id="fp-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
              {["תשלום", "חשבונית", "הוצאה", "הצעת מחיר", "חוזה"].map((k) => <option key={k} value={k}>{k}</option>)}
            </Select>
          </Field>
          <Field label="סטטוס" htmlFor="fp-status">
            <Select id="fp-status" value={status} onChange={(e) => setStatus(e.target.value)}>
              {["שולם", "ממתין", "באיחור"].map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="סכום (₪)" htmlFor="fp-amount">
            <Input id="fp-amount" type="number" min={1} step="any" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className="h-11" />
          </Field>
          <Field label="מספר אסמכתא" htmlFor="fp-doc">
            <Input id="fp-doc" value={docNumber} onChange={(e) => setDocNumber(e.target.value)} placeholder="לדוגמה: 2026-1042" className="h-11" />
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
          <Textarea id="fp-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="אמצעי תשלום, העברה בנקאית, הערות להנה״ח" />
        </Field>
        {error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
      </form>
    </Dialog>
  );
}
// END OF FILE - src/routes/_app.finance.tsx
