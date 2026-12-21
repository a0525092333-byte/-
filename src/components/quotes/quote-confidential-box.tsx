import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Briefcase,
  CheckCircle2,
  Clock,
  ExternalLink,
  History,
  Lock,
  Plus,
  ShieldAlert,
  Trash2,
  UserCheck,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/hooks/use-session";
import { dataApiToken } from "@/integrations/neon/client";
import { notifyDataChanged, subscribeDataChanged } from "@/lib/data-events";
import { dateShort, dateTime, todayISO } from "@/lib/format";
import { money0, money2 } from "@/lib/quotes";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox, Field, Select, Textarea } from "@/components/ui/controls";
import { Dialog } from "@/components/ui/overlay";

export type CommissionMode = "spread" | "fixed" | "percent";
export type ProducerPaymentStatus = "pending" | "approved_to_pay" | "paid";
export type SubcontractorVatMode = "plus_vat" | "included" | "exempt";

export type QuoteConfidentialRecord = {
  quote_id: string;
  quote_number: string | null;
  quote_total_before_vat: number;
  quote_vat_rate: number;
  has_producer: boolean;
  producer_name: string;
  producer_phone: string;
  commission_mode: CommissionMode;
  agreed_supplier_net: number | null;
  commission_value: number | null;
  computed_commission_net: number;
  computed_commission_gross: number;
  agreement_terms: string;
  internal_notes: string;
  payment_status: ProducerPaymentStatus;
  producer_invoice_number: string;
  paid_at: string;
  created_by_name?: string | null;
  updated_by_name?: string | null;
  updated_at?: string | null;
};

export type QuoteConfidentialAuditEntry = {
  id: string;
  quote_id: string;
  actor_name: string;
  actor_role?: string | null;
  action_summary: string;
  created_at: string;
};

export type SubcontractorDirectoryOption = {
  id: string;
  name: string;
  contact_name: string;
  phone: string;
  tax_id: string;
  specialty: string;
  is_active: boolean;
};

export type QuoteSubcontractorAssignment = {
  id: string;
  quote_id: string;
  quote_number: string | null;
  event_id: string | null;
  event_status: string | null;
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
  payment_status: ProducerPaymentStatus;
  subcontractor_invoice_number: string;
  paid_at: string;
  finance_entry_id: string | null;
  notes: string;
};

type SubcontractorDraftRow = {
  localKey: string;
  id?: string;
  subcontractor_id: string;
  amount_input: string;
  vat_mode: SubcontractorVatMode;
  service_description: string;
  notes: string;
  payment_status?: ProducerPaymentStatus;
  subcontractor_invoice_number?: string;
  paid_at?: string;
  client_paid?: boolean;
  event_status?: string | null;
};

type ConfidentialApiResponse = {
  ok: boolean;
  message?: string;
  record: QuoteConfidentialRecord | null;
  quoteSubcontractors?: QuoteSubcontractorAssignment[];
  subcontractorsDirectory?: SubcontractorDirectoryOption[];
  quoteMeta?: { quote_number: string | null; total_before_vat: number; vat_rate: number; event_id?: string | null };
  audit: QuoteConfidentialAuditEntry[];
  permissions: { canEditAgreement: boolean; canEditPayment: boolean };
};

export function useCanAccessQuoteConfidential(): boolean {
  const { isSuperAdmin, isAdmin, profile, can } = useSession();
  if (isSuperAdmin || isAdmin) return true;
  const role = String(profile?.role || "");
  if (role === "crew" || role === "warehouse") return false;
  return role === "sales" || role === "accounting" || can("quotes", "view") || can("finance", "view");
}

async function authedConfidentialFetch(url: string, init?: RequestInit): Promise<Response> {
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

async function fetchQuoteConfidential(quoteId: string): Promise<ConfidentialApiResponse | null> {
  const res = await authedConfidentialFetch(`/api/quotes/${encodeURIComponent(quoteId)}/confidential`);
  if (res.status === 403 || res.status === 401) return null;
  const data = (await res.json().catch(() => null)) as ConfidentialApiResponse | null;
  if (!res.ok || !data?.ok) {
    throw new Error(data?.message || "לא הצלחנו לטעון את התיעוד המסווג");
  }
  return data;
}

function calcPreviewCommissionNet(
  hasProducer: boolean,
  mode: CommissionMode,
  quoteNet: number,
  supplierNetStr: string,
  commValStr: string,
): number {
  if (!hasProducer) return 0;
  const qNet = Math.max(0, Number(quoteNet) || 0);
  if (mode === "spread") {
    if (supplierNetStr.trim() === "") return 0;
    const sup = Math.max(0, Number(supplierNetStr) || 0);
    return Math.round(Math.max(0, qNet - sup) * 100) / 100;
  }
  if (mode === "fixed") {
    return Math.round(Math.max(0, Number(commValStr) || 0) * 100) / 100;
  }
  const pct = Math.max(0, Number(commValStr) || 0);
  return Math.round(qNet * (pct / 100) * 100) / 100;
}

function calcSubRowAmounts(amountStr: string, vatMode: SubcontractorVatMode, vatRate: number) {
  const raw = Math.max(0, Number(amountStr) || 0);
  const rate = Math.max(0, Number(vatRate) || 18);
  if (vatMode === "included") {
    const gross = Math.round(raw * 100) / 100;
    const net = Math.round((gross / (1 + rate / 100)) * 100) / 100;
    return { net, gross };
  }
  if (vatMode === "exempt") {
    const clean = Math.round(raw * 100) / 100;
    return { net: clean, gross: clean };
  }
  const net = Math.round(raw * 100) / 100;
  const gross = Math.round(net * (1 + rate / 100) * 100) / 100;
  return { net, gross };
}

function mapAssignmentToDraft(a: QuoteSubcontractorAssignment): SubcontractorDraftRow {
  return {
    localKey: a.id,
    id: a.id,
    subcontractor_id: a.subcontractor_id,
    amount_input: String(a.amount_input ?? ""),
    vat_mode: a.vat_mode || "plus_vat",
    service_description: a.service_description || "",
    notes: a.notes || "",
    payment_status: a.payment_status,
    subcontractor_invoice_number: a.subcontractor_invoice_number || "",
    paid_at: a.paid_at || "",
    client_paid: a.client_paid,
    event_status: a.event_status,
  };
}

export function QuoteConfidentialBox({
  quoteId,
  quoteNetBeforeVat,
  vatRate,
  compact = false,
}: {
  quoteId: string | undefined;
  quoteNetBeforeVat: number;
  vatRate: number;
  compact?: boolean;
}) {
  const allowed = useCanAccessQuoteConfidential();
  const qc = useQueryClient();

  const [hasProducer, setHasProducer] = useState(false);
  const [producerName, setProducerName] = useState("");
  const [producerPhone, setProducerPhone] = useState("");
  const [commissionMode, setCommissionMode] = useState<CommissionMode>("spread");
  const [agreedSupplierNet, setAgreedSupplierNet] = useState("");
  const [commissionValue, setCommissionValue] = useState("");
  const [agreementTerms, setAgreementTerms] = useState("");
  const [internalNotes, setInternalNotes] = useState("");
  const [paymentStatus, setPaymentStatus] = useState<ProducerPaymentStatus>("pending");
  const [producerInvoiceNumber, setProducerInvoiceNumber] = useState("");
  const [paidAt, setPaidAt] = useState("");

  const [subRows, setSubRows] = useState<SubcontractorDraftRow[]>([]);
  const [extraDirectoryItems, setExtraDirectoryItems] = useState<SubcontractorDirectoryOption[]>([]);
  const [newSubModalOpen, setNewSubModalOpen] = useState(false);
  const [pendingSelectRowKey, setPendingSelectRowKey] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  const q = useQuery({
    queryKey: ["quote_confidential", quoteId],
    enabled: allowed && Boolean(quoteId),
    queryFn: () => fetchQuoteConfidential(quoteId!),
    staleTime: 15_000,
    retry: 0,
  });

  useEffect(() => {
    if (!allowed || !quoteId) return;
    return subscribeDataChanged((scopes) => {
      if (scopes.includes("all") || scopes.includes("quotes") || scopes.includes("finance")) {
        void qc.invalidateQueries({ queryKey: ["quote_confidential", quoteId] });
      }
    });
  }, [allowed, quoteId, qc]);

  useEffect(() => {
    if (!q.data || dirty) return;
    const rec = q.data.record;
    if (!rec) {
      setHasProducer(false);
      setProducerName("");
      setProducerPhone("");
      setCommissionMode("spread");
      setAgreedSupplierNet("");
      setCommissionValue("");
      setAgreementTerms("");
      setInternalNotes("");
      setPaymentStatus("pending");
      setProducerInvoiceNumber("");
      setPaidAt("");
    } else {
      setHasProducer(Boolean(rec.has_producer));
      setProducerName(rec.producer_name || "");
      setProducerPhone(rec.producer_phone || "");
      setCommissionMode(rec.commission_mode || "spread");
      setAgreedSupplierNet(
        rec.agreed_supplier_net !== null && rec.agreed_supplier_net !== undefined
          ? String(rec.agreed_supplier_net)
          : "",
      );
      setCommissionValue(
        rec.commission_value !== null && rec.commission_value !== undefined
          ? String(rec.commission_value)
          : "",
      );
      setAgreementTerms(rec.agreement_terms || "");
      setInternalNotes(rec.internal_notes || "");
      setPaymentStatus(rec.payment_status || "pending");
      setProducerInvoiceNumber(rec.producer_invoice_number || "");
      setPaidAt(rec.paid_at || "");
    }
    setSubRows((q.data.quoteSubcontractors ?? []).map(mapAssignmentToDraft));
  }, [q.data, dirty]);

  const directoryOptions = useMemo(() => {
    const byId = new Map<string, SubcontractorDirectoryOption>();
    for (const item of q.data?.subcontractorsDirectory ?? []) {
      byId.set(item.id, item);
    }
    for (const item of extraDirectoryItems) {
      byId.set(item.id, item);
    }
    return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name, "he"));
  }, [q.data?.subcontractorsDirectory, extraDirectoryItems]);

  if (!allowed) return null;

  if (!quoteId) {
    return (
      <div className="print-hidden rounded-xl border border-amber-300/90 bg-amber-50/50 p-3.5 text-xs text-amber-950">
        <div className="flex items-center gap-2 font-extrabold">
          <Lock className="size-4 shrink-0 text-amber-800" />
          <span>סיווג גבוה — קבלני משנה, הסכם מפיק והערות פנימיות (לצוות המשרד, הנה״ח ומנהל בלבד)</span>
        </div>
        <p className="mt-1 text-amber-900/85">
          שמור תחילה את הצעת המחיר — מיד לאחר השמירה תוכל לבחור כאן קבלני משנה והעלות שמגיעה להם, לתעד הסכם מפיק ולהוסיף הערות מסווגות שאינן חשופות ללקוח או לצוות השטח.
        </p>
      </div>
    );
  }

  const canEditAgreement = q.data?.permissions?.canEditAgreement ?? true;
  const canEditPayment = q.data?.permissions?.canEditPayment ?? false;
  const lockedByPaid = paymentStatus === "paid" && !canEditPayment;
  const effectiveVat = Math.max(0, Number(vatRate) || 18);
  const effectiveNet = Math.max(0, Number(quoteNetBeforeVat) || 0);
  const previewNet = calcPreviewCommissionNet(
    hasProducer,
    commissionMode,
    effectiveNet,
    agreedSupplierNet,
    commissionValue,
  );
  const previewGross = Math.round(previewNet * (1 + effectiveVat / 100) * 100) / 100;

  const subTotals = subRows.reduce(
    (acc, row) => {
      if (!row.subcontractor_id && !row.amount_input.trim()) return acc;
      const calc = calcSubRowAmounts(row.amount_input, row.vat_mode, effectiveVat);
      acc.net += calc.net;
      acc.gross += calc.gross;
      return acc;
    },
    { net: 0, gross: 0 },
  );
  const remainingQuoteNet = Math.round((effectiveNet - previewNet - subTotals.net) * 100) / 100;
  const auditList = q.data?.audit ?? [];

  function addEmptySubcontractorRow() {
    if (!canEditAgreement) return;
    setSubRows((cur) => [
      ...cur,
      {
        localKey: crypto.randomUUID(),
        subcontractor_id: "",
        amount_input: "",
        vat_mode: "plus_vat",
        service_description: "",
        notes: "",
      },
    ]);
    setDirty(true);
  }

  function patchSubRow(localKey: string, patch: Partial<SubcontractorDraftRow>) {
    setSubRows((cur) => cur.map((r) => (r.localKey === localKey ? { ...r, ...patch } : r)));
    setDirty(true);
  }

  function removeSubRow(localKey: string) {
    setSubRows((cur) => cur.filter((r) => r.localKey !== localKey));
    setDirty(true);
  }

  async function saveConfidential() {
    if (!quoteId || saving) return;
    if (hasProducer && !producerName.trim()) {
      toast.error("נא להזין שם מפיק / גורם מתווך כשמסומן שיש מפיק בעסקה");
      return;
    }

    const nonEmptySubRows = subRows.filter(
      (r) =>
        Boolean(r.id) ||
        Boolean(r.subcontractor_id) ||
        Boolean(r.amount_input.trim()) ||
        Boolean(r.service_description.trim()),
    );

    for (const r of nonEmptySubRows) {
      if (!r.subcontractor_id) {
        toast.error("נא לבחור קבלן משנה מהמאגר בכל השורות שהוספת");
        return;
      }
      const amt = Number(r.amount_input);
      if (r.amount_input.trim() === "" || !Number.isFinite(amt) || amt < 0) {
        toast.error("נא להזין סכום תקין עבור קבלן המשנה");
        return;
      }
    }

    setSaving(true);
    try {
      const res = await authedConfidentialFetch(`/api/quotes/${encodeURIComponent(quoteId)}/confidential`, {
        method: "POST",
        body: JSON.stringify({
          has_producer: hasProducer,
          producer_name: producerName.trim(),
          producer_phone: producerPhone.trim(),
          commission_mode: commissionMode,
          agreed_supplier_net: agreedSupplierNet === "" ? null : Number(agreedSupplierNet),
          commission_value: commissionValue === "" ? null : Number(commissionValue),
          agreement_terms: agreementTerms.trim(),
          internal_notes: internalNotes.trim(),
          payment_status: paymentStatus,
          producer_invoice_number: producerInvoiceNumber.trim(),
          paid_at: paymentStatus === "paid" ? paidAt || todayISO() : "",
          quote_net_override: effectiveNet,
          subcontractors: nonEmptySubRows.map((r) => ({
            id: r.id,
            subcontractor_id: r.subcontractor_id,
            amount_input: Number(r.amount_input) || 0,
            vat_mode: r.vat_mode,
            service_description: r.service_description.trim(),
            notes: r.notes.trim(),
          })),
        }),
      });
      const data = (await res.json().catch(() => null)) as ConfidentialApiResponse | null;
      if (!res.ok || !data?.ok) {
        toast.error(data?.message || "לא הצלחנו לשמור את התיעוד המסווג");
        return;
      }
      setDirty(false);
      if (data.quoteSubcontractors) {
        setSubRows(data.quoteSubcontractors.map(mapAssignmentToDraft));
      }
      qc.setQueryData(["quote_confidential", quoteId], data);
      notifyDataChanged(["quotes", "finance"]);
      for (const key of [["event_confidential"], ["subcontractors"], ["subcontractor_assignments"], ["finance"]]) {
        void qc.invalidateQueries({ queryKey: key });
      }
      toast.success("נתוני סיווג גבוה וקבלני המשנה נשמרו בהצלחה");
    } catch {
      toast.error("שגיאת רשת בשמירת התיעוד המסווג");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      aria-label="תיבה מסווגת להצעת מחיר"
      className="print-hidden rounded-xl border-2 border-amber-400/90 bg-amber-50/45 p-3.5 shadow-xs sm:p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-amber-300/80 pb-2.5">
        <div className="flex items-start gap-2">
          <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-amber-900 text-amber-50">
            <Lock className="size-4" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="text-sm font-black text-amber-950">
                סיווג גבוה — קבלני משנה, הסכם מפיק והערות פנימיות
              </h3>
              <span className="rounded-full border border-red-300 bg-red-100 px-2 py-0.5 text-[10px] font-extrabold text-red-900">
                לצוות המשרד, הנה״ח ומנהל בלבד · חסום ללקוח ולצוות שטח
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-amber-900/85">
              דיווח עלויות קבלני משנה והסכמי מפיקים לצורכי המשרד והנהלת החשבונות בלבד — הנתונים אינם מודפסים בהצעה ואינם חשופים בדוח הטכנאים.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {q.data?.record?.updated_by_name ? (
            <div className="text-start text-[11px] text-amber-950/80 sm:text-end">
              <p className="font-bold">עודכן ע״י {q.data.record.updated_by_name}</p>
              {q.data.record.updated_at ? <p dir="ltr">{dateTime(q.data.record.updated_at)}</p> : null}
            </div>
          ) : null}
        </div>
      </div>

      {q.isLoading ? (
        <p className="py-4 text-center text-xs text-amber-900">טוען נתוני סיווג גבוה…</p>
      ) : q.error ? (
        <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
          <span>{(q.error as Error).message}</span>
          <Button type="button" size="sm" variant="outline" onClick={() => void q.refetch()}>
            נסה שוב
          </Button>
        </div>
      ) : (
        <div className="mt-3 space-y-3.5">
          {/* =============================================================== */}
          {/* בלוק 1: קבלני משנה באירוע / בהצעת המחיר                         */}
          {/* =============================================================== */}
          <div className="space-y-2.5 rounded-xl border border-indigo-200/90 bg-white p-3 shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-black text-indigo-950 sm:text-sm">
                  <Briefcase className="size-4 text-indigo-700" />
                  <span>קבלני משנה באירוע / בהצעה</span>
                </span>
                {subRows.length > 0 ? (
                  <span className="num rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-extrabold text-indigo-900 ring-1 ring-indigo-200">
                    סה״כ: {money2(subTotals.net)} לפני מע״מ ({money2(subTotals.gross)} כולל)
                  </span>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <Link
                  to="/finance"
                  onClick={() => {
                    try {
                      sessionStorage.setItem("accounting.activeTab", "subcontractors");
                    } catch {
                      /* ignore */
                    }
                  }}
                  className="inline-flex h-8 items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50/70 px-2.5 text-[11px] font-extrabold text-indigo-900 hover:bg-indigo-100"
                >
                  <span>לשונית קבלני משנה</span>
                  <ExternalLink className="size-3" />
                </Link>

                {canEditAgreement ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 text-xs font-bold"
                      onClick={() => {
                        setPendingSelectRowKey(null);
                        setNewSubModalOpen(true);
                      }}
                    >
                      <Plus className="size-3.5" /> קבלן חדש למאגר
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      className="h-8 bg-indigo-700 text-xs font-bold text-white hover:bg-indigo-800"
                      onClick={addEmptySubcontractorRow}
                    >
                      <Plus className="size-3.5" /> הוסף קבלן להצעה
                    </Button>
                  </>
                ) : null}
              </div>
            </div>

            {subRows.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border bg-muted/25 px-3 py-2.5 text-xs text-muted-foreground">
                לא דווחו קבלני משנה להצעה זו — אם הזמנת קבלן משנה לאירוע, לחץ על <strong>״+ הוסף קבלן להצעה״</strong> כדי לבחור אותו מהמאגר ולדווח את הסכום שמגיע לו.
              </p>
            ) : (
              <div className="space-y-2">
                {subRows.map((row, idx) => {
                  const rowLocked = row.payment_status === "paid" && !canEditPayment;
                  const calc = calcSubRowAmounts(row.amount_input, row.vat_mode, effectiveVat);
                  return (
                    <div
                      key={row.localKey}
                      className="rounded-lg border border-slate-200 bg-slate-50/75 p-2.5"
                    >
                      <div className="grid gap-2 sm:grid-cols-12 sm:items-end">
                        <div className="sm:col-span-4">
                          <label
                            htmlFor={`sub-pick-${row.localKey}`}
                            className="mb-1 flex items-center justify-between text-[11px] font-bold text-foreground"
                          >
                            <span>קבלן משנה #{idx + 1} *</span>
                            {canEditAgreement && !rowLocked ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setPendingSelectRowKey(row.localKey);
                                  setNewSubModalOpen(true);
                                }}
                                className="text-[10.5px] font-extrabold text-indigo-700 hover:underline"
                              >
                                + הקם קבלן חדש
                              </button>
                            ) : null}
                          </label>
                          <Select
                            id={`sub-pick-${row.localKey}`}
                            value={row.subcontractor_id}
                            disabled={!canEditAgreement || rowLocked}
                            onChange={(e) => patchSubRow(row.localKey, { subcontractor_id: e.target.value })}
                            className="h-9 bg-white text-xs font-bold"
                          >
                            <option value="">בחר קבלן משנה מהמאגר…</option>
                            {directoryOptions
                              .filter((opt) => opt.is_active || opt.id === row.subcontractor_id)
                              .map((opt) => (
                                <option key={opt.id} value={opt.id}>
                                  {opt.name}
                                  {opt.specialty ? ` (${opt.specialty})` : ""}
                                </option>
                              ))}
                          </Select>
                        </div>

                        <div className="sm:col-span-2">
                          <label
                            htmlFor={`sub-amt-${row.localKey}`}
                            className="mb-1 block text-[11px] font-bold text-foreground"
                          >
                            סכום לקבלן (₪) *
                          </label>
                          <Input
                            id={`sub-amt-${row.localKey}`}
                            type="number"
                            min="0"
                            step="any"
                            inputMode="decimal"
                            value={row.amount_input}
                            disabled={!canEditAgreement || rowLocked}
                            onChange={(e) => patchSubRow(row.localKey, { amount_input: e.target.value })}
                            placeholder="0"
                            className="num h-9 bg-white text-sm font-bold"
                          />
                        </div>

                        <div className="sm:col-span-2">
                          <label
                            htmlFor={`sub-vat-${row.localKey}`}
                            className="mb-1 block text-[11px] font-bold text-foreground"
                          >
                            מע״מ
                          </label>
                          <Select
                            id={`sub-vat-${row.localKey}`}
                            value={row.vat_mode}
                            disabled={!canEditAgreement || rowLocked}
                            onChange={(e) =>
                              patchSubRow(row.localKey, { vat_mode: e.target.value as SubcontractorVatMode })
                            }
                            className="h-9 bg-white text-xs font-semibold"
                          >
                            <option value="plus_vat">+ מע״מ</option>
                            <option value="included">כולל מע״מ</option>
                            <option value="exempt">פטור / ללא מע״מ</option>
                          </Select>
                        </div>

                        <div className="sm:col-span-4">
                          <div className="flex items-end gap-1.5">
                            <div className="min-w-0 flex-1">
                              <label
                                htmlFor={`sub-desc-${row.localKey}`}
                                className="mb-1 block text-[11px] font-bold text-foreground"
                              >
                                מה הקבלן סיפק (אופציונלי)
                              </label>
                              <Input
                                id={`sub-desc-${row.localKey}`}
                                value={row.service_description}
                                disabled={!canEditAgreement || rowLocked}
                                onChange={(e) =>
                                  patchSubRow(row.localKey, { service_description: e.target.value })
                                }
                                placeholder="לדוגמה: מסך לד / הגברה / במה"
                                className="h-9 bg-white text-xs"
                              />
                            </div>
                            {canEditAgreement && row.payment_status !== "paid" ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-9 shrink-0 text-muted-foreground hover:bg-red-50 hover:text-red-700"
                                onClick={() => removeSubRow(row.localKey)}
                                title="הסר קבלן משנה זה מההצעה"
                                aria-label="הסר קבלן משנה"
                              >
                                <Trash2 className="size-4" />
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 pt-1.5 text-[11px]">
                        <div className="num flex flex-wrap items-center gap-2.5 font-bold text-slate-700">
                          <span>לפני מע״מ: {money2(calc.net)}</span>
                          <span>·</span>
                          <span className="text-indigo-950">כולל מע״מ: {money2(calc.gross)}</span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {row.payment_status === "paid" ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-100 px-2.5 py-0.5 text-[10.5px] font-extrabold text-emerald-950">
                              <CheckCircle2 className="size-3 text-emerald-700" />
                              שולם לקבלן ונרשם בהוצאות
                              {row.paid_at ? ` (${dateShort(row.paid_at)})` : ""}
                            </span>
                          ) : row.id ? (
                            row.client_paid ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-indigo-300 bg-indigo-50 px-2.5 py-0.5 text-[10.5px] font-extrabold text-indigo-900">
                                <CheckCircle2 className="size-3 text-indigo-700" />
                                הלקוח שילם — זמין לתשלום בלשונית קבלני משנה
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[10.5px] font-bold text-amber-950">
                                <AlertTriangle className="size-3 text-amber-600" />
                                ממתין לתשלום לקוח (טרם סומן כ״שולם״)
                              </span>
                            )
                          ) : (
                            <span className="text-[10.5px] font-semibold text-amber-800">
                              טרם נשמר — לחץ על ״שמור סיווג גבוה״ למטה
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {(subTotals.net > 0 || (hasProducer && previewNet > 0)) && effectiveNet > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-1.5 text-xs">
                <span className="font-bold text-emerald-950">
                  יתרת ההצעה נטו לאחר ניכוי קבלני משנה{hasProducer ? " ועמלת מפיק" : ""}:
                </span>
                <span
                  className={`num text-sm font-black ${
                    remainingQuoteNet >= 0 ? "text-emerald-800" : "text-red-700"
                  }`}
                >
                  {money2(remainingQuoteNet)} לפני מע״מ
                </span>
              </div>
            ) : null}
          </div>

          {/* =============================================================== */}
          {/* בלוק 2: הסכם מפיק / גורם מתווך ועמלה                           */}
          {/* =============================================================== */}
          {lockedByPaid ? (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-950">
              <CheckCircle2 className="size-4 shrink-0 text-emerald-700" />
              <span>
                עמלת המפיק סומנה כ״שולם למפיק״{producerInvoiceNumber ? ` (חשבונית ${producerInvoiceNumber})` : ""} — תנאי העמלה נעולים בפני עריכה רגילה.
              </span>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300/80 bg-white/80 px-3 py-2">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-extrabold text-amber-950 sm:text-sm">
              <Checkbox
                checked={hasProducer}
                disabled={!canEditAgreement || lockedByPaid}
                onCheckedChange={(v) => {
                  setHasProducer(v);
                  setDirty(true);
                  if (v && !paidAt) setPaidAt(todayISO());
                }}
                label="קיים מפיק / גורם מתווך עם עמלה בהצעה זו"
              />
              <UserCheck className="size-4 text-amber-800" />
              <span>יש מפיק / עמלה בהצעה זו</span>
            </label>
            {!hasProducer ? (
              <span className="text-[11px] text-muted-foreground">
                אופציונלי — סמן רק כאשר קיים מפיק/עמלה בעסקה.
              </span>
            ) : null}
          </div>

          {hasProducer ? (
            <div className="space-y-3 rounded-xl border border-amber-300 bg-white p-3">
              <div className="grid gap-2.5 sm:grid-cols-3">
                <Field label="שם המפיק / הגורם המתווך *" htmlFor={`conf-prod-name-${quoteId}`}>
                  <Input
                    id={`conf-prod-name-${quoteId}`}
                    value={producerName}
                    disabled={!canEditAgreement || lockedByPaid}
                    onChange={(e) => {
                      setProducerName(e.target.value);
                      setDirty(true);
                    }}
                    placeholder="שם המפיק או חברת ההפקה"
                    className="h-9 text-sm font-semibold"
                  />
                </Field>
                <Field label="טלפון מפיק (אופציונלי)" htmlFor={`conf-prod-phone-${quoteId}`}>
                  <Input
                    id={`conf-prod-phone-${quoteId}`}
                    type="tel"
                    dir="ltr"
                    value={producerPhone}
                    disabled={!canEditAgreement || lockedByPaid}
                    onChange={(e) => {
                      setProducerPhone(e.target.value);
                      setDirty(true);
                    }}
                    placeholder="050-0000000"
                    className="h-9 text-start text-sm"
                  />
                </Field>
                <Field label="אופן חישוב עמלה (לפני מע״מ)" htmlFor={`conf-mode-${quoteId}`}>
                  <Select
                    id={`conf-mode-${quoteId}`}
                    value={commissionMode}
                    disabled={!canEditAgreement || lockedByPaid}
                    onChange={(e) => {
                      setCommissionMode(e.target.value as CommissionMode);
                      setDirty(true);
                    }}
                    className="h-9 text-xs font-bold"
                  >
                    <option value="spread">פער מול מחיר ספק מוסכם</option>
                    <option value="fixed">סכום קבוע (₪ לפני מע״מ)</option>
                    <option value="percent">אחוז (%) לפני מע״מ</option>
                  </Select>
                </Field>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-3">
                {commissionMode === "spread" ? (
                  <Field
                    label="מחיר ספק שסוכם מול המפיק (₪ לפני מע״מ)"
                    htmlFor={`conf-supplier-net-${quoteId}`}
                    hint={`הצעה ללקוח לפני מע״מ: ${money2(effectiveNet)}`}
                  >
                    <Input
                      id={`conf-supplier-net-${quoteId}`}
                      type="number"
                      min="0"
                      step="any"
                      inputMode="decimal"
                      value={agreedSupplierNet}
                      disabled={!canEditAgreement || lockedByPaid}
                      onChange={(e) => {
                        setAgreedSupplierNet(e.target.value);
                        setDirty(true);
                      }}
                      placeholder="לדוגמה: 10000"
                      className="num h-9 text-sm"
                    />
                  </Field>
                ) : (
                  <Field
                    label={commissionMode === "percent" ? "אחוז עמלה (% לפני מע״מ)" : "סכום עמלה קבוע (₪ לפני מע״מ)"}
                    htmlFor={`conf-comm-val-${quoteId}`}
                  >
                    <Input
                      id={`conf-comm-val-${quoteId}`}
                      type="number"
                      min="0"
                      step="any"
                      inputMode="decimal"
                      value={commissionValue}
                      disabled={!canEditAgreement || lockedByPaid}
                      onChange={(e) => {
                        setCommissionValue(e.target.value);
                        setDirty(true);
                      }}
                      placeholder={commissionMode === "percent" ? "לדוגמה: 15" : "לדוגמה: 2000"}
                      className="num h-9 text-sm"
                    />
                  </Field>
                )}

                <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 p-2.5 sm:col-span-2">
                  <p className="text-[11px] font-bold text-indigo-900">עמלת מפיק מחושבת אוטומטית (סיכום לפני מע״מ):</p>
                  <div className="mt-1 flex flex-wrap items-baseline gap-3">
                    <span className="num text-base font-black text-indigo-950">{money2(previewNet)} לפני מע״מ</span>
                    <span className="num text-xs font-bold text-indigo-800">
                      (כולל מע״מ {effectiveVat}%: {money2(previewGross)} כנגד חשבונית מס מפיק)
                    </span>
                  </div>
                </div>
              </div>

              <Field
                label="תנאי ההסכם מול המפיק (מתי זכאי, מי גובה מהלקוח ומה סוכם)"
                htmlFor={`conf-terms-${quoteId}`}
              >
                <Textarea
                  id={`conf-terms-${quoteId}`}
                  value={agreementTerms}
                  disabled={!canEditAgreement || lockedByPaid}
                  onChange={(e) => {
                    setAgreementTerms(e.target.value);
                    setDirty(true);
                  }}
                  rows={2}
                  placeholder="לדוגמה: ההצעה יצאה על שם הלקוח לבקשת המפיק; העמלה משולמת רק לאחר גבייה מלאה מהלקוח וכנגד חשבונית מס של המפיק."
                  className="min-h-14 bg-background text-xs"
                />
              </Field>

              <div className="rounded-lg border border-slate-200 bg-slate-50/90 p-2.5">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
                  <Wallet className="size-3.5 text-slate-700" />
                  <span>מעקב תשלום עמלת מפיק (הנהלת חשבונות)</span>
                </div>
                <div className="grid gap-2 sm:grid-cols-3">
                  <Field label="סטטוס תשלום למפיק" htmlFor={`conf-pay-status-${quoteId}`}>
                    <Select
                      id={`conf-pay-status-${quoteId}`}
                      value={paymentStatus}
                      disabled={!canEditPayment}
                      onChange={(e) => {
                        const nextSt = e.target.value as ProducerPaymentStatus;
                        setPaymentStatus(nextSt);
                        if (nextSt === "paid" && !paidAt) setPaidAt(todayISO());
                        setDirty(true);
                      }}
                      className="h-9 bg-background text-xs font-bold"
                    >
                      <option value="pending">ממתין לגבייה מהלקוח</option>
                      <option value="approved_to_pay">מאושר לתשלום</option>
                      <option value="paid">שולם למפיק</option>
                    </Select>
                  </Field>
                  <Field label="מס׳ חשבונית מס של המפיק" htmlFor={`conf-prod-inv-${quoteId}`}>
                    <Input
                      id={`conf-prod-inv-${quoteId}`}
                      value={producerInvoiceNumber}
                      disabled={!canEditPayment}
                      onChange={(e) => {
                        setProducerInvoiceNumber(e.target.value);
                        setDirty(true);
                      }}
                      placeholder="לדוגמה: INV-8841"
                      className="h-9 bg-background text-xs"
                    />
                  </Field>
                  <Field label="תאריך תשלום למפיק" htmlFor={`conf-paid-at-${quoteId}`}>
                    <Input
                      id={`conf-paid-at-${quoteId}`}
                      type="date"
                      value={paidAt}
                      disabled={!canEditPayment || paymentStatus !== "paid"}
                      onChange={(e) => {
                        setPaidAt(e.target.value);
                        setDirty(true);
                      }}
                      className="h-9 bg-background text-xs"
                    />
                  </Field>
                </div>
              </div>
            </div>
          ) : null}

          {/* =============================================================== */}
          {/* בלוק 3: הערות מסווגות ושמירה                                    */}
          {/* =============================================================== */}
          <Field
            label="הערות מסווגות על ההצעה (משרד, הנה״ח ומנהל בלבד)"
            htmlFor={`conf-notes-${quoteId}`}
            hint="מתועד ביומן הביקורת עם שם המשתמש ושעת השינוי"
          >
            <Textarea
              id={`conf-notes-${quoteId}`}
              value={internalNotes}
              disabled={!canEditAgreement}
              onChange={(e) => {
                setInternalNotes(e.target.value);
                setDirty(true);
              }}
              rows={compact ? 2 : 3}
              placeholder="רשום כאן כל סיכום בעל-פה, פרטים על קבלן המשנה / המפיק או הערה חשובה להנה״ח ולמנהל…"
              className="min-h-16 bg-white text-xs"
            />
          </Field>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] text-amber-950/80">
              <ShieldAlert className="size-3.5 shrink-0 text-amber-800" />
              <span>אין אפשרות למחוק שורות מיומן התיעוד המסווג.</span>
            </div>
            {canEditAgreement || canEditPayment ? (
              <Button
                type="button"
                size="sm"
                disabled={saving || !dirty}
                onClick={() => void saveConfidential()}
                className="h-9 px-4 text-xs font-extrabold"
              >
                {saving ? "שומר…" : dirty ? "שמור סיווג גבוה וקבלני משנה" : "נשמר"}
              </Button>
            ) : null}
          </div>

          {auditList.length > 0 ? (
            <div className="rounded-lg border border-amber-300/75 bg-white/85 p-2.5">
              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-extrabold text-amber-950">
                <History className="size-3.5 text-amber-800" />
                <span>יומן תיעוד וביקורת ({auditList.length})</span>
              </div>
              <ul className="max-h-36 space-y-1.5 overflow-y-auto pe-1 text-[11px]">
                {auditList.map((entry) => (
                  <li key={entry.id} className="rounded border border-amber-200/70 bg-amber-50/40 px-2 py-1">
                    <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-muted-foreground">
                      <span className="font-bold text-foreground">
                        {entry.actor_name}
                        {entry.actor_role ? ` (${entry.actor_role})` : ""}
                      </span>
                      <span dir="ltr" className="inline-flex items-center gap-0.5">
                        <Clock className="size-2.5" /> {dateTime(entry.created_at)}
                      </span>
                    </div>
                    <p className="mt-0.5 font-medium text-foreground">{entry.action_summary}</p>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      )}

      <QuickNewSubcontractorDialog
        open={newSubModalOpen}
        onOpenChange={setNewSubModalOpen}
        onCreated={(created) => {
          setExtraDirectoryItems((cur) => [...cur.filter((x) => x.id !== created.id), created]);
          void qc.invalidateQueries({ queryKey: ["subcontractors"] });

          setSubRows((cur) => {
            if (pendingSelectRowKey && cur.some((r) => r.localKey === pendingSelectRowKey)) {
              return cur.map((r) =>
                r.localKey === pendingSelectRowKey ? { ...r, subcontractor_id: created.id } : r,
              );
            }
            const emptyIdx = cur.findIndex((r) => !r.subcontractor_id);
            if (emptyIdx !== -1) {
              return cur.map((r, i) => (i === emptyIdx ? { ...r, subcontractor_id: created.id } : r));
            }
            return [
              ...cur,
              {
                localKey: crypto.randomUUID(),
                subcontractor_id: created.id,
                amount_input: "",
                vat_mode: "plus_vat",
                service_description: "",
                notes: "",
              },
            ];
          });
          setPendingSelectRowKey(null);
          setDirty(true);
        }}
      />
    </section>
  );
}

function QuickNewSubcontractorDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onCreated: (created: SubcontractorDirectoryOption) => void;
}) {
  const [name, setName] = useState("");
  const [specialty, setSpecialty] = useState("");
  const [contactName, setContactName] = useState("");
  const [phone, setPhone] = useState("");
  const [taxId, setTaxId] = useState("");
  const [paymentTerms, setPaymentTerms] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setName("");
    setSpecialty("");
    setContactName("");
    setPhone("");
    setTaxId("");
    setPaymentTerms("");
  }, [open]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError("נא להזין את שם קבלן המשנה");
      return;
    }
    setBusy(true);
    try {
      const res = await authedConfidentialFetch("/api/subcontractors", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          specialty: specialty.trim(),
          contact_name: contactName.trim(),
          phone: phone.trim(),
          tax_id: taxId.trim(),
          payment_terms: paymentTerms.trim(),
          is_active: true,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok || !data?.subcontractor) {
        setError(data?.message || "לא הצלחנו להוסיף את קבלן המשנה למאגר");
        setBusy(false);
        return;
      }
      const s = data.subcontractor;
      toast.success(`קבלן המשנה "${s.name}" נוסף למאגר ושובץ בהצעה`);
      onCreated({
        id: String(s.id),
        name: String(s.name || ""),
        contact_name: String(s.contact_name || ""),
        phone: String(s.phone || ""),
        tax_id: String(s.tax_id || ""),
        specialty: String(s.specialty || ""),
        is_active: true,
      });
      onOpenChange(false);
    } catch {
      setError("שגיאת רשת בשמירת קבלן המשנה");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="הוספת קבלן משנה חדש למאגר"
      description="הקבלן יישמר אוטומטית בלשונית ״קבלני משנה״ בהנהלת חשבונות וייבחר בהצעה הנוכחית"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            ביטול
          </Button>
          <Button type="submit" form="quick-new-sub-form" disabled={busy}>
            {busy ? "שומר…" : "שמור ושבץ בהצעה"}
          </Button>
        </div>
      }
    >
      <form id="quick-new-sub-form" onSubmit={handleSubmit} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="שם הקבלן / חברה *" htmlFor="qns-name">
            <Input
              id="qns-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="לדוגמה: א.ב. מסכי לד בע״מ"
              className="h-10"
            />
          </Field>
          <Field label="תחום התמחות" htmlFor="qns-spec">
            <Input
              id="qns-spec"
              value={specialty}
              onChange={(e) => setSpecialty(e.target.value)}
              placeholder="לדוגמה: מסכי לד / הגברה / גנרטור"
              className="h-10"
            />
          </Field>
          <Field label="איש קשר" htmlFor="qns-contact">
            <Input id="qns-contact" value={contactName} onChange={(e) => setContactName(e.target.value)} className="h-10" />
          </Field>
          <Field label="טלפון" htmlFor="qns-phone">
            <Input id="qns-phone" value={phone} onChange={(e) => setPhone(e.target.value)} dir="ltr" className="h-10" />
          </Field>
          <Field label="ח.פ. / ע.מ." htmlFor="qns-tax">
            <Input id="qns-tax" value={taxId} onChange={(e) => setTaxId(e.target.value)} dir="ltr" className="h-10" />
          </Field>
          <Field label="תנאי תשלום" htmlFor="qns-terms">
            <Input
              id="qns-terms"
              value={paymentTerms}
              onChange={(e) => setPaymentTerms(e.target.value)}
              placeholder="לאחר גבייה מהלקוח"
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
    </Dialog>
  );
}

type EventConfidentialItem = Partial<QuoteConfidentialRecord> & {
  quote_id: string;
  quote_number: string | null;
  quote_total_before_vat: number;
  quote_vat_rate: number;
  has_producer: boolean;
  internal_notes: string;
  subcontractors?: QuoteSubcontractorAssignment[];
  audit?: QuoteConfidentialAuditEntry[];
};

export function EventConfidentialSummaryCard({ eventId }: { eventId: string }) {
  const allowed = useCanAccessQuoteConfidential();
  const qc = useQueryClient();

  const q = useQuery({
    queryKey: ["event_confidential", eventId],
    enabled: allowed && Boolean(eventId),
    queryFn: async () => {
      const res = await authedConfidentialFetch(`/api/events/${encodeURIComponent(eventId)}/confidential`);
      if (res.status === 403 || res.status === 401) {
        return { items: [] as EventConfidentialItem[] };
      }
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) throw new Error(data?.message || "שגיאה בטעינת נתוני סיווג גבוה");
      return data as { items: EventConfidentialItem[] };
    },
    staleTime: 15_000,
    retry: 0,
  });

  useEffect(() => {
    if (!allowed || !eventId) return;
    return subscribeDataChanged((scopes) => {
      if (scopes.includes("all") || scopes.includes("quotes") || scopes.includes("finance")) {
        void qc.invalidateQueries({ queryKey: ["event_confidential", eventId] });
      }
    });
  }, [allowed, eventId, qc]);

  if (!allowed) return null;
  const items = q.data?.items ?? [];
  if (!items.length) return null;

  return (
    <div className="print-hidden rounded-xl border-2 border-amber-400/90 bg-amber-50/55 p-4 shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-300/80 pb-2">
        <div className="flex items-center gap-2">
          <Lock className="size-4 text-amber-900" />
          <h3 className="text-sm font-black text-amber-950">
            סיווג גבוה להנה״ח — קבלני משנה, הסכמי מפיקים והערות פנימיות
          </h3>
        </div>
        <span className="rounded-full bg-amber-900 px-2 py-0.5 text-[10px] font-bold text-amber-50">
          למשרד, הנה״ח ומנהל בלבד
        </span>
      </div>

      <div className="mt-3 space-y-2.5">
        {items.map((rec) => {
          const subs = rec.subcontractors ?? [];
          const payBadge =
            rec.payment_status === "paid"
              ? "bg-emerald-100 text-emerald-900 border-emerald-300"
              : rec.payment_status === "approved_to_pay"
                ? "bg-indigo-100 text-indigo-900 border-indigo-300"
                : "bg-amber-100 text-amber-950 border-amber-300";
          const payText =
            rec.payment_status === "paid"
              ? `שולם למפיק${rec.paid_at ? ` (${rec.paid_at})` : ""}${rec.producer_invoice_number ? ` · חשבונית ${rec.producer_invoice_number}` : ""}`
              : rec.payment_status === "approved_to_pay"
                ? "מאושר לתשלום"
                : "ממתין לגבייה מהלקוח";

          return (
            <div key={rec.quote_id} className="space-y-2 rounded-lg border border-amber-300 bg-white p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {rec.quote_number ? (
                    <span className="rounded bg-slate-100 px-2 py-0.5 font-extrabold text-slate-900">
                      הצעה #{rec.quote_number}
                    </span>
                  ) : null}
                  {rec.has_producer ? (
                    <span className="text-sm font-black text-amber-950">
                      מפיק: {rec.producer_name}
                      {rec.producer_phone ? ` (${rec.producer_phone})` : ""}
                    </span>
                  ) : subs.length > 0 ? (
                    <span className="font-bold text-indigo-950">קבלני משנה משויכים ({subs.length})</span>
                  ) : (
                    <span className="font-bold text-foreground">הערות מסווגות על ההצעה</span>
                  )}
                </div>
                {rec.has_producer ? (
                  <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-extrabold ${payBadge}`}>
                    {payText}
                  </span>
                ) : null}
              </div>

              {rec.has_producer ? (
                <div className="flex flex-wrap items-center gap-3 rounded-md bg-indigo-50/70 px-2.5 py-1.5 font-bold text-indigo-950">
                  <span>עמלת מפיק (לפני מע״מ): {money0(rec.computed_commission_net ?? 0)}</span>
                  <span>כולל מע״מ ({rec.quote_vat_rate}%): {money2(rec.computed_commission_gross ?? 0)}</span>
                  {rec.commission_mode === "spread" && rec.agreed_supplier_net !== null && rec.agreed_supplier_net !== undefined ? (
                    <span className="text-[11px] font-semibold text-indigo-900">
                      (הצעה {money0(rec.quote_total_before_vat)} − ספק {money0(rec.agreed_supplier_net)})
                    </span>
                  ) : null}
                </div>
              ) : null}

              {subs.length > 0 ? (
                <div className="space-y-1.5 rounded-lg border border-indigo-200/80 bg-indigo-50/35 p-2.5">
                  <p className="flex items-center gap-1 text-[11px] font-extrabold text-indigo-950">
                    <Briefcase className="size-3.5 text-indigo-700" />
                    <span>קבלני משנה באירוע:</span>
                  </p>
                  {subs.map((s) => (
                    <div
                      key={s.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded border border-indigo-100 bg-white px-2.5 py-1.5"
                    >
                      <div>
                        <span className="font-extrabold text-foreground">{s.subcontractor_name}</span>
                        {s.service_description ? (
                          <span className="text-muted-foreground"> · {s.service_description}</span>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="num font-black text-indigo-950">
                          {money2(s.amount_gross)} כולל ({money2(s.amount_net)} לפני)
                        </span>
                        {s.payment_status === "paid" ? (
                          <span className="rounded-full bg-emerald-100 px-2 py-0.2 text-[10.5px] font-extrabold text-emerald-900">
                            שולם לקבלן
                          </span>
                        ) : s.client_paid ? (
                          <span className="rounded-full bg-indigo-100 px-2 py-0.2 text-[10.5px] font-extrabold text-indigo-900">
                            זמין לתשלום (לקוח שילם)
                          </span>
                        ) : (
                          <span className="rounded-full bg-amber-100 px-2 py-0.2 text-[10.5px] font-bold text-amber-950">
                            ממתין לתשלום לקוח
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}

              {rec.agreement_terms ? (
                <p className="whitespace-pre-wrap text-foreground">
                  <strong>תנאי ההסכם:</strong> {rec.agreement_terms}
                </p>
              ) : null}

              {rec.internal_notes ? (
                <p className="whitespace-pre-wrap text-foreground">
                  <strong>הערה מסווגת:</strong> {rec.internal_notes}
                </p>
              ) : null}

              {rec.updated_by_name ? (
                <p className="text-[10.5px] text-muted-foreground">
                  תועד/עודכן ע״י <strong>{rec.updated_by_name}</strong>
                  {rec.updated_at ? ` · ${dateTime(rec.updated_at)}` : ""}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
// END OF FILE - src/components/quotes/quote-confidential-box.tsx
