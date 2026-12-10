import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Clock, History, Lock, ShieldAlert, UserCheck, Wallet } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/hooks/use-session";
import { dataApiToken } from "@/integrations/neon/client";
import { notifyDataChanged, subscribeDataChanged } from "@/lib/data-events";
import { dateTime, money, money0, todayISO } from "@/lib/format";

function money2(val: number | null | undefined): string {
  const n = Number(val ?? 0) || 0;
  if (!Number.isFinite(n)) return money(0);
  const hasCents = Math.abs(Math.round(n * 100) - Math.round(n) * 100) > 0;
  return hasCents
    ? `₪${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : money(n);
}
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox, Field, Select, Textarea } from "@/components/ui/controls";

export type CommissionMode = "spread" | "fixed" | "percent";
export type ProducerPaymentStatus = "pending" | "approved_to_pay" | "paid";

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

type ConfidentialApiResponse = {
  ok: boolean;
  message?: string;
  record: QuoteConfidentialRecord | null;
  quoteMeta?: { quote_number: string | null; total_before_vat: number; vat_rate: number };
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

async function fetchQuoteConfidential(quoteId: string): Promise<ConfidentialApiResponse | null> {
  const token = await dataApiToken();
  const res = await fetch(`/api/quotes/${encodeURIComponent(quoteId)}/confidential`, {
    headers: { authorization: `Bearer ${token}` },
  });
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
    const rec = q.data?.record;
    if (!rec) {
      if (q.data && !dirty) {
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
      }
      return;
    }
    if (dirty) return;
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
  }, [q.data, dirty]);

  if (!allowed) return null;

  if (!quoteId) {
    return (
      <div className="print-hidden rounded-xl border border-amber-300/90 bg-amber-50/50 p-3.5 text-xs text-amber-950">
        <div className="flex items-center gap-2 font-extrabold">
          <Lock className="size-4 shrink-0 text-amber-800" />
          <span>תיבה מסווגת — הסכם מפיק / עמלה והערות פנימיות (לסוכנים, הנה״ח ומנהל בלבד)</span>
        </div>
        <p className="mt-1 text-amber-900/85">
          שמור תחילה את הצעת המחיר — מיד לאחר השמירה תוכל לתעד כאן הסכם מפיק, עמלה לפני מע״מ והערות פנימיות שאינן מופיעות ללקוח.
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
  const auditList = q.data?.audit ?? [];

  async function saveConfidential() {
    if (!quoteId || saving) return;
    if (hasProducer && !producerName.trim()) {
      toast.error("נא להזין שם מפיק / גורם מתווך כשמסומן שיש מפיק בעסקה");
      return;
    }

    setSaving(true);
    try {
      const token = await dataApiToken();
      const res = await fetch(`/api/quotes/${encodeURIComponent(quoteId)}/confidential`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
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
        }),
      });
      const data = (await res.json().catch(() => null)) as ConfidentialApiResponse | null;
      if (!res.ok || !data?.ok) {
        toast.error(data?.message || "לא הצלחנו לשמור את התיעוד המסווג");
        return;
      }
      setDirty(false);
      qc.setQueryData(["quote_confidential", quoteId], data);
      notifyDataChanged(["quotes", "finance"]);
      void qc.invalidateQueries({ queryKey: ["event_confidential"] });
      toast.success("התיעוד המסווג נשמר ותועד ביומן הביקורת");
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
                סיווג מוגבל — הסכם מפיק / עמלה והערות פנימיות
              </h3>
              <span className="rounded-full border border-red-300 bg-red-100 px-2 py-0.5 text-[10px] font-extrabold text-red-900">
                לסוכנים, הנה״ח ומנהל בלבד · לא מופיע ללקוח
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-amber-900/85">
              כל העמלות והפערים מסוכמים <strong>לפני מע״מ</strong> ומשולמים למפיק בתוספת מע״מ כנגד חשבונית מס שלו.
            </p>
          </div>
        </div>

        {q.data?.record?.updated_by_name ? (
          <div className="text-start text-[11px] text-amber-950/80 sm:text-end">
            <p className="font-bold">עודכן ע״י {q.data.record.updated_by_name}</p>
            {q.data.record.updated_at ? <p dir="ltr">{dateTime(q.data.record.updated_at)}</p> : null}
          </div>
        ) : null}
      </div>

      {q.isLoading ? (
        <p className="py-4 text-center text-xs text-amber-900">טוען תיעוד מסווג…</p>
      ) : q.error ? (
        <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
          <span>{(q.error as Error).message}</span>
          <Button type="button" size="sm" variant="outline" onClick={() => void q.refetch()}>
            נסה שוב
          </Button>
        </div>
      ) : (
        <div className="mt-3 space-y-3">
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
                אופציונלי — סמן רק כאשר קיים מפיק/עמלה, או מלא הערה פנימית למטה.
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

              {/* בקרת תשלום עמלה להנהלת חשבונות */}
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

          <Field
            label="הערות מסווגות על ההצעה (סוכנים, הנה״ח ומנהל בלבד)"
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
              placeholder="רשום כאן כל סיכום בעל-פה, פרטים על המפיק/הלקוח או הערה חשובה להנה״ח ולמנהל…"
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
                className="h-8 px-3.5 text-xs font-bold"
              >
                {saving ? "שומר…" : dirty ? "שמור תיעוד מסווג" : "נשמר"}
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
    </section>
  );
}

export function EventConfidentialSummaryCard({ eventId }: { eventId: string }) {
  const allowed = useCanAccessQuoteConfidential();
  const qc = useQueryClient();

  const q = useQuery({
    queryKey: ["event_confidential", eventId],
    enabled: allowed && Boolean(eventId),
    queryFn: async () => {
      const token = await dataApiToken();
      const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/confidential`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (res.status === 403 || res.status === 401) return { items: [] as Array<QuoteConfidentialRecord & { audit?: QuoteConfidentialAuditEntry[] }> };
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) throw new Error(data?.message || "שגיאה בטעינת עמלות מפיקים");
      return data as { items: Array<QuoteConfidentialRecord & { audit?: QuoteConfidentialAuditEntry[] }> };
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
    <div className="rounded-xl border-2 border-amber-400/90 bg-amber-50/55 p-4 shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-300/80 pb-2">
        <div className="flex items-center gap-2">
          <Lock className="size-4 text-amber-900" />
          <h3 className="text-sm font-black text-amber-950">
            תיעוד מסווג להנה״ח — הסכמי מפיקים, עמלות והערות פנימיות
          </h3>
        </div>
        <span className="rounded-full bg-amber-900 px-2 py-0.5 text-[10px] font-bold text-amber-50">
          לסוכנים, הנה״ח ומנהל בלבד
        </span>
      </div>

      <div className="mt-3 space-y-2.5">
        {items.map((rec) => {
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
            <div key={rec.quote_id} className="rounded-lg border border-amber-300 bg-white p-3 text-xs">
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
                  ) : (
                    <span className="font-bold text-foreground">הערות מסווגות על ההצעה</span>
                  )}
                </div>
                <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-extrabold ${payBadge}`}>
                  {payText}
                </span>
              </div>

              {rec.has_producer ? (
                <div className="mt-2 flex flex-wrap items-center gap-3 rounded-md bg-indigo-50/70 px-2.5 py-1.5 font-bold text-indigo-950">
                  <span>עמלת מפיק (לפני מע״מ): {money0(rec.computed_commission_net)}</span>
                  <span>כולל מע״מ ({rec.quote_vat_rate}%): {money2(rec.computed_commission_gross)}</span>
                  {rec.commission_mode === "spread" && rec.agreed_supplier_net !== null ? (
                    <span className="text-[11px] font-semibold text-indigo-900">
                      (הצעה {money0(rec.quote_total_before_vat)} − ספק {money0(rec.agreed_supplier_net)})
                    </span>
                  ) : null}
                </div>
              ) : null}

              {rec.agreement_terms ? (
                <p className="mt-1.5 whitespace-pre-wrap text-foreground">
                  <strong>תנאי ההסכם:</strong> {rec.agreement_terms}
                </p>
              ) : null}

              {rec.internal_notes ? (
                <p className="mt-1 whitespace-pre-wrap text-foreground">
                  <strong>הערה מסווגת:</strong> {rec.internal_notes}
                </p>
              ) : null}

              {rec.updated_by_name ? (
                <p className="mt-1.5 text-[10.5px] text-muted-foreground">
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
