import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  AlertTriangle, CheckCircle2, CircleDollarSign, Download, ExternalLink,
  FileCheck2, FileText, Mail, MapPin, MessageCircle, Pencil, Plus,
  Printer, Receipt, Search, ShieldAlert, UserCheck, Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/hooks/use-session";
import { useClients, useEvents, useFinance, useProfiles, useQuotes } from "@/hooks/use-data";
import { dataApiToken, db } from "@/integrations/neon/client";
import { notifyDataChanged } from "@/lib/data-events";
import { dateShort, money, num, todayISO, weekdayShort } from "@/lib/format";
import { EVENT_STATUSES, formatStatusLabel } from "@/lib/status-labels";
import { EmptyState, ErrorState, NoAccess, PageHeader, PageSkeleton, StatCard, StatusPill } from "@/components/shared";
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

type QuoteWithPaperless = Quote & {
  updated_at?: string | null;
  paperless_document_number?: string | null;
  paperless_url?: string | null;
  paperless_document_id?: string | null;
};

type AccountingRow = {
  event: EventRow;
  client: ClientWithTax | null;
  clientName: string;
  hasTaxId: boolean;
  latestQuote: QuoteWithPaperless | null;
  eventAmount: number;
  received: number;
  expenses: number;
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

  // נעילה קשיחה: גישה אך ורק למנהל מערכת ולהנהלת חשבונות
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

  const [search, setSearch] = useState("");
  const [month, setMonth] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [updatingStatusId, setUpdatingStatusId] = useState<string | null>(null);

  const [eventFormOpen, setEventFormOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<EventRow | null>(null);
  const [editingClient, setEditingClient] = useState<ClientWithTax | null>(null);
  const [entryOpen, setEntryOpen] = useState(false);

  const [issueTarget, setIssueTarget] = useState<{
    mode: "proforma" | "tax_invoice";
    row: AccountingRow;
  } | null>(null);

  const [waTarget, setWaTarget] = useState<AccountingRow | null>(null);
  const [emailTarget, setEmailTarget] = useState<AccountingRow | null>(null);

  const events = eventsQ.data ?? [];
  const clients = (clientsQ.data ?? []) as ClientWithTax[];
  const quotes = (quotesQ.data ?? []) as QuoteWithPaperless[];
  const finance = financeQ.data ?? [];
  const profiles = profilesQ.data ?? [];
  const paperlessDocs = hubMetaQ.data?.paperlessDocuments ?? [];
  const extraFilesByEvent = hubMetaQ.data?.extraFilesByEvent ?? {};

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
      const received = entries.filter((f) => f.kind === "תשלום" && f.status === "שולם").reduce((s, f) => s + Number(f.amount ?? 0), 0);
      const expenses = entries.filter((f) => f.kind === "הוצאה").reduce((s, f) => s + Number(f.amount ?? 0), 0);
      const due = Math.max(0, (invoiced || eventAmount) - received);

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
        client,
        clientName,
        hasTaxId,
        latestQuote,
        eventAmount,
        received,
        expenses,
        due,
        proformaDoc,
        taxInvoiceDoc,
        totalLinkedDocs,
      };
    });
  }, [events, clients, quotes, finance, paperlessDocs, extraFilesByEvent]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = rows.filter((r) => {
      if (month && !r.event.event_date.startsWith(month)) return false;
      if (statusFilter !== "all" && r.event.status !== statusFilter) return false;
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
    return list.sort((a, b) =>
      sortDir === "asc"
        ? a.event.event_date.localeCompare(b.event.event_date)
        : b.event.event_date.localeCompare(a.event.event_date),
    );
  }, [rows, search, month, statusFilter, sortDir]);

  const totals = useMemo(() => {
    return filtered.reduce(
      (acc, r) => {
        acc.expected += r.eventAmount;
        acc.received += r.received;
        acc.due += r.due;
        if (!r.hasTaxId) acc.missingTaxId += 1;
        return acc;
      },
      { expected: 0, received: 0, due: 0, missingTaxId: 0 },
    );
  }, [filtered]);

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

  return (
    <div className="space-y-4">
      <PageHeader
        title="הנהלת חשבונות"
        description="ריכוז אירועים, בדיקת מסמכים לפני הפקה, חשבונות עסקה, חשבוניות מס ב-Paperless ושליחה ללקוחות"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <QuoteImportButton />
            <Button type="button" size="sm" variant="outline" onClick={exportCsv}>
              <Download className="size-4" /> ייצוא CSV
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setEntryOpen(true)}>
              <Wallet className="size-4" /> + תנועה כספית
            </Button>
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

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="סכום אירועים בתצוגה" value={money(totals.expected)} icon={Wallet} tone="default" hint={`${num(filtered.length)} אירועים`} />
        <StatCard label="נגבה בפועל" value={money(totals.received)} icon={CircleDollarSign} tone="green" hint="תשלומים שתועדו" />
        <StatCard label="יתרה פתוחה לגבייה" value={money(totals.due)} icon={CircleDollarSign} tone={totals.due > 0 ? "amber" : "green"} hint="לפי אירועים וחשבוניות" />
        <StatCard
          label="אירועים ללא ח.פ. לקוח"
          value={num(totals.missingTaxId)}
          icon={ShieldAlert}
          tone={totals.missingTaxId > 0 ? "red" : "green"}
          hint={totals.missingTaxId > 0 ? "חוסם הפקת חשבונית מס עד השלמה" : "כל הלקוחות עם ח.פ. תקין"}
        />
      </div>

      {/* סרגל חיפוש וסינון */}
      <div className="rounded-xl border border-border bg-card p-3 shadow-2xs">
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-12">
          <div className="relative lg:col-span-5">
            <Search className="pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="חיפוש לפי שם לקוח, ח.פ., מיקום אירוע, מס׳ הצעה או חשבונית…"
              className="h-10 pe-9 text-sm"
              aria-label="חיפוש בהנהלת חשבונות"
            />
          </div>
          <div className="lg:col-span-3">
            <Select
              aria-label="סינון לפי סטטוס"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-10 text-xs font-semibold"
            >
              <option value="all">כל הסטטוסים ({rows.length})</option>
              {EVENT_STATUSES.map((s) => (
                <option key={s} value={s}>{formatStatusLabel(s)}</option>
              ))}
            </Select>
          </div>
          <div className="lg:col-span-2">
            <Input
              aria-label="סינון לפי חודש"
              type="month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              className="h-10 text-xs"
            />
          </div>
          <div className="lg:col-span-2">
            <Select
              aria-label="סדר מיון תאריכים"
              value={sortDir}
              onChange={(e) => setSortDir(e.target.value as "asc" | "desc")}
              className="h-10 text-xs"
            >
              <option value="asc">תאריך: מהקרוב לרחוק</option>
              <option value="desc">תאריך: מהרחוק לקרוב</option>
            </Select>
          </div>
        </div>
      </div>

      {!filtered.length ? (
        <div className="rounded-xl border border-border bg-card">
          <EmptyState
            icon={Wallet}
            title="לא נמצאו אירועים בתצוגת הנהלת חשבונות"
            description="שנה את תנאי החיפוש או הסינון, או פתח אירוע חדש."
            action={
              <Button type="button" size="sm" onClick={() => { setEditingEvent(null); setEventFormOpen(true); }}>
                <Plus className="size-4" /> אירוע חדש
              </Button>
            }
          />
        </div>
      ) : (
        <>
          {/* טבלת 10 העמודות במדויק לפי סדר העבודה של הנהלת החשבונות */}
          <div className="hidden overflow-hidden rounded-xl border border-border bg-card shadow-xs lg:block">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1260px] border-collapse text-xs">
                <thead>
                  <tr className="border-b-2 border-border bg-slate-900 text-[11px] font-extrabold text-white">
                    <th className="px-2.5 py-3 text-start">1. תאריך</th>
                    <th className="px-2.5 py-3 text-start">2. שם לקוח</th>
                    <th className="px-2.5 py-3 text-start">3. מיקום האירוע</th>
                    <th className="px-2.5 py-3 text-start">4. סטטוס</th>
                    <th className="px-2.5 py-3 text-start">5. סכום האירוע</th>
                    <th className="px-2.5 py-3 text-center">6. הפק חשבון עסקה</th>
                    <th className="px-2.5 py-3 text-center">7. הפק חשבונית מס</th>
                    <th className="px-2 py-3 text-center">8. וואטסאפ</th>
                    <th className="px-2 py-3 text-center">9. מייל</th>
                    <th className="px-2.5 py-3 text-center">10. הצעת מחיר</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {filtered.map((r) => {
                    const statusOptions = EVENT_STATUSES.includes(r.event.status as (typeof EVENT_STATUSES)[number])
                      ? EVENT_STATUSES
                      : [r.event.status, ...EVENT_STATUSES];

                    return (
                      <tr key={r.event.id} className="transition-colors hover:bg-muted/35">
                        {/* 1. תאריך */}
                        <td className="whitespace-nowrap px-2.5 py-2.5 align-middle">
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

                        {/* 2. שם לקוח עם קישור לכרטיס לקוח */}
                        <td className="max-w-[180px] px-2.5 py-2.5 align-middle">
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

                        {/* 3. מיקום האירוע */}
                        <td className="max-w-[165px] px-2.5 py-2.5 align-middle">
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

                        {/* 4. סטטוס עם שינוי מיידי */}
                        <td className="px-2.5 py-2.5 align-middle">
                          <select
                            aria-label={`סטטוס אירוע ${r.clientName}`}
                            value={r.event.status}
                            disabled={updatingStatusId === r.event.id}
                            onChange={(e) => void handleStatusChange(r.event, e.target.value)}
                            className={`h-8 max-w-[138px] cursor-pointer rounded-full border px-2.5 text-[11px] font-extrabold transition-colors focus:outline-none focus:ring-2 focus:ring-primary/40 ${statusSelectTone(r.event.status)}`}
                          >
                            {statusOptions.map((st) => (
                              <option key={st} value={st} className="bg-white text-foreground">
                                {formatStatusLabel(st)}
                              </option>
                            ))}
                          </select>
                        </td>

                        {/* 5. סכום האירוע */}
                        <td className="whitespace-nowrap px-2.5 py-2.5 align-middle">
                          <p className="num text-xs font-black text-foreground">
                            {r.eventAmount > 0 ? money(r.eventAmount) : "—"}
                          </p>
                          {r.received > 0 ? (
                            <p className="num text-[10px] font-bold text-emerald-700">
                              נגבה: {money(r.received)}
                            </p>
                          ) : r.eventAmount > 0 ? (
                            <p className="num text-[10px] text-muted-foreground">
                              יתרה: {money(r.due)}
                            </p>
                          ) : null}
                        </td>

                        {/* 6. הפק חשבון עסקה (לאחר פתיחה, בדיקה ואישור הצעת המחיר) */}
                        <td className="px-2.5 py-2.5 text-center align-middle">
                          <div className="flex flex-col items-center gap-1">
                            <Button
                              type="button"
                              size="sm"
                              variant={r.proformaDoc ? "outline" : "secondary"}
                              className="h-8 px-2.5 text-[11px] font-extrabold"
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

                        {/* 7. הפק חשבונית מס מפייפרלס (עם חסימת ח.פ. חסר + בדיקה ואישור) */}
                        <td className="px-2.5 py-2.5 text-center align-middle">
                          <div className="flex flex-col items-center gap-1">
                            <Button
                              type="button"
                              size="sm"
                              variant={r.taxInvoiceDoc ? "outline" : "default"}
                              className={`h-8 px-2.5 text-[11px] font-extrabold ${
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

                        {/* 8. שליחת מסמכים ללקוח בוואטסאפ */}
                        <td className="px-2 py-2.5 text-center align-middle">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setWaTarget(r)}
                            className="h-8 border-emerald-300 bg-emerald-50/75 px-2.5 text-[11px] font-extrabold text-emerald-900 hover:bg-emerald-100"
                          >
                            <MessageCircle className="size-3.5 text-emerald-600" />
                            וואטסאפ
                            {r.totalLinkedDocs > 0 ? (
                              <span className="num rounded-full bg-emerald-200/80 px-1.5 text-[10px] text-emerald-950">
                                {r.totalLinkedDocs}
                              </span>
                            ) : null}
                          </Button>
                        </td>

                        {/* 9. שליחת מסמכים ללקוח במייל */}
                        <td className="px-2 py-2.5 text-center align-middle">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setEmailTarget(r)}
                            className="h-8 border-indigo-200 bg-indigo-50/60 px-2.5 text-[11px] font-extrabold text-indigo-950 hover:bg-indigo-100"
                          >
                            <Mail className="size-3.5 text-indigo-700" />
                            מייל
                            {r.totalLinkedDocs > 0 ? (
                              <span className="num rounded-full bg-indigo-200/70 px-1.5 text-[10px] text-indigo-950">
                                {r.totalLinkedDocs}
                              </span>
                            ) : null}
                          </Button>
                        </td>

                        {/* 10. הצעת מחיר עם גישה לתיקון נתונים בהצעה */}
                        <td className="px-2.5 py-2.5 text-center align-middle">
                          {r.latestQuote ? (
                            <div className="inline-flex items-center gap-1">
                              <Button asChild size="sm" variant="outline" className="h-8 px-2.5 text-[11px] font-extrabold">
                                <Link to="/quotes/$id" params={{ id: r.latestQuote.id }} title="תיקון ועריכת נתונים בהצעת המחיר">
                                  <Pencil className="size-3 text-primary" />
                                  #{r.latestQuote.quote_number}
                                </Link>
                              </Button>
                              <Button asChild size="icon" variant="ghost" className="size-7" title="תצוגת הדפסה / PDF של ההצעה">
                                <Link to="/quotes/$id/print" params={{ id: r.latestQuote.id }}>
                                  <Printer className="size-3.5 text-muted-foreground" />
                                </Link>
                              </Button>
                            </div>
                          ) : (
                            <Button asChild size="sm" variant="outline" className="h-8 border-dashed px-2.5 text-[11px] font-bold">
                              <Link to="/quotes/new" search={{ event: r.event.id, date: r.event.event_date }}>
                                <Plus className="size-3" /> צור הצעה
                              </Link>
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* תצוגת מובייל / טאבלט מותאמת עם כל 10 הפעולות */}
          <div className="grid gap-3 lg:hidden">
            {filtered.map((r) => (
              <div key={r.event.id} className="space-y-3 rounded-xl border border-border bg-card p-3.5 shadow-2xs">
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

                <div className="grid grid-cols-2 gap-1.5 border-t border-border/60 pt-2.5">
                  <Button type="button" size="sm" variant="secondary" className="h-8 text-xs font-bold" onClick={() => setIssueTarget({ mode: "proforma", row: r })}>
                    <FileCheck2 className="size-3.5" /> {r.proformaDoc ? `עסקה #${r.proformaDoc.doc_number}` : "הפק חשבון עסקה"}
                  </Button>
                  <Button type="button" size="sm" className="h-8 text-xs font-bold" onClick={() => setIssueTarget({ mode: "tax_invoice", row: r })}>
                    <Receipt className="size-3.5" /> {r.taxInvoiceDoc ? `חשבונית #${r.taxInvoiceDoc.doc_number}` : "הפק חשבונית מס"}
                  </Button>
                  <Button type="button" size="sm" variant="outline" className="h-8 border-emerald-300 bg-emerald-50/70 text-xs font-bold text-emerald-900" onClick={() => setWaTarget(r)}>
                    <MessageCircle className="size-3.5 text-emerald-600" /> וואטסאפ ({r.totalLinkedDocs})
                  </Button>
                  <Button type="button" size="sm" variant="outline" className="h-8 border-indigo-200 bg-indigo-50/60 text-xs font-bold text-indigo-950" onClick={() => setEmailTarget(r)}>
                    <Mail className="size-3.5 text-indigo-700" /> מייל ({r.totalLinkedDocs})
                  </Button>
                </div>

                <div className="flex items-center justify-between border-t border-border/50 pt-2 text-xs">
                  <Link to="/events/$id" params={{ id: r.event.id }} className="font-semibold text-muted-foreground hover:text-primary">
                    תיק אירוע מלא <ExternalLink className="inline size-3" />
                  </Link>
                  {r.latestQuote ? (
                    <Button asChild size="sm" variant="outline" className="h-7 text-xs font-bold">
                      <Link to="/quotes/$id" params={{ id: r.latestQuote.id }}>
                        <FileText className="size-3.5" /> תיקון הצעה #{r.latestQuote.quote_number}
                      </Link>
                    </Button>
                  ) : (
                    <Button asChild size="sm" variant="outline" className="h-7 border-dashed text-xs">
                      <Link to="/quotes/new" search={{ event: r.event.id, date: r.event.event_date }}>
                        <Plus className="size-3" /> צור הצעה
                      </Link>
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {/* יומן תנועות כספיות אחרונות */}
      <details className="rounded-xl border border-border bg-card">
        <summary className="cursor-pointer px-4 py-3 text-sm font-bold text-foreground">
          יומן תנועות ותשלומים אחרונים ({finance.length})
        </summary>
        <div className="border-t border-border">
          {!finance.length ? (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">אין תנועות כספיות ידניות מתועדות.</p>
          ) : (
            <ul className="divide-y divide-border/60">
              {finance.slice(0, 12).map((f) => {
                const ev = events.find((e) => e.id === f.event_id);
                return (
                  <li key={f.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs">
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
        </div>
      </details>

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
