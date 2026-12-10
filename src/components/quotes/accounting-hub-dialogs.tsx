import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle, Building2, CheckCircle2, ExternalLink, Eye, FileCheck2,
  FileText, Loader2, Mail, Paperclip, Pencil, Plus, Receipt, ShieldAlert,
  UserCheck, Users, X,
} from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/hooks/use-session";
import { dataApiToken, db } from "@/integrations/neon/client";
import { notifyDataChanged } from "@/lib/data-events";
import { dateShort } from "@/lib/format";
import { computeQuoteTotals, money0, money2, quoteItemLineTotal, quoteItemQuantity } from "@/lib/quotes";
import { PAPERLESS_DOC_LABELS, issuePaperlessDocument, type PaperlessDocType } from "@/lib/paperless";
import {
  EMAIL_REGEX, OFFICE_EMAIL, fetchQuoteCcEmails, fetchReplyAgents,
  parseEmailInput, sendQuoteEmail, uniqueEmails, type ReplyAgent,
} from "@/lib/quote-email";
import { Dialog } from "@/components/ui/overlay";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox, Field, Select, Textarea } from "@/components/ui/controls";
import { LtrText } from "@/components/shared";
import type { SendableClientDocument } from "@/components/whatsapp/client-document-whatsapp-dialog";
import type { Client, EventRow, Quote, QuoteItem } from "@/lib/types";

export type ClientWithTax = Client & { tax_id?: string | null };

export type PaperlessIssuedDocRow = {
  id: string;
  quote_id: string | null;
  event_id: string | null;
  client_id: string | null;
  doc_type: string;
  doc_number: string | null;
  doc_url: string | null;
  amount: number | null;
  status: string;
  created_at: string;
};

export function hasValidIsraeliTaxId(taxId?: string | null): boolean {
  const digits = String(taxId ?? "").replace(/\D/g, "");
  return digits.length >= 8 && digits.length <= 9;
}

type QuotePreviewPayload = {
  ok: boolean;
  quote: Quote & {
    paperless_document_number?: string | null;
    paperless_url?: string | null;
    paperless_document_id?: string | null;
  };
  items: QuoteItem[];
  event: EventRow | null;
  client: ClientWithTax | null;
};

export function AccountingIssueVerifyDialog({
  open, onOpenChange, mode, quoteId, event, client,
  existingIssuedDocs, onOpenClientCard, onOpenEventEdit, onIssued,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "proforma" | "tax_invoice";
  quoteId: string | null;
  event: EventRow | null;
  client: ClientWithTax | null;
  existingIssuedDocs: PaperlessIssuedDocRow[];
  onOpenClientCard: (cl: ClientWithTax) => void;
  onOpenEventEdit: (ev: EventRow) => void;
  onIssued: () => void;
}) {
  const qc = useQueryClient();

  const taxInvoiceDocTypes = useMemo(() => {
    const allKeys = Object.keys(PAPERLESS_DOC_LABELS) as PaperlessDocType[];
    const filtered = allKeys.filter((k) => k !== "payment_request");
    return filtered.length > 0 ? filtered : allKeys;
  }, []);

  const defaultTaxDocType = useMemo<PaperlessDocType>(() => {
    return (
      taxInvoiceDocTypes.find((k) => k === ("invoice" as PaperlessDocType)) ??
      taxInvoiceDocTypes.find((k) => String(k).includes("invoice")) ??
      taxInvoiceDocTypes[0] ??
      "payment_request"
    );
  }, [taxInvoiceDocTypes]);

  const [docType, setDocType] = useState<PaperlessDocType>("payment_request");
  const [dueDate, setDueDate] = useState("");
  const [verified, setVerified] = useState(false);
  const [confirmReissue, setConfirmReissue] = useState(false);
  const [showPdfFrame, setShowPdfFrame] = useState(false);
  const [quickTaxId, setQuickTaxId] = useState("");
  const [savingTaxId, setSavingTaxId] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issuedResult, setIssuedResult] = useState<{ docNumber: string | null; docUrl: string | null } | null>(null);

  const previewQ = useQuery({
    queryKey: ["accounting_quote_preview", quoteId ?? ""],
    enabled: open && Boolean(quoteId),
    staleTime: 0,
    queryFn: async () => {
      const token = await dataApiToken();
      const res = await fetch(`/api/accounting/quote-preview/${encodeURIComponent(quoteId!)}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const data = (await res.json().catch(() => null)) as (QuotePreviewPayload & { message?: string }) | null;
      if (!res.ok || !data?.ok) throw new Error(data?.message || "לא הצלחנו לטעון את הצעת המחיר לבדיקה");
      return data;
    },
  });

  const pdfLinkQ = useQuery({
    queryKey: ["accounting_quote_pdf_link", quoteId ?? ""],
    enabled: open && showPdfFrame && Boolean(quoteId),
    staleTime: 30_000,
    queryFn: async () => {
      const token = await dataApiToken();
      const res = await fetch("/api/whatsapp/prepare-document-link", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ sourceType: "quote", sourceId: quoteId, fileName: `quote-${quoteId}.pdf` }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) throw new Error(data?.message || "לא הצלחנו לטעון תצוגת PDF");
      return data as { ok: true; shareUrl: string };
    },
  });

  const liveClient: ClientWithTax | null = previewQ.data?.client ?? client ?? null;
  const liveQuote = previewQ.data?.quote ?? null;
  const liveItems = previewQ.data?.items ?? [];

  useEffect(() => {
    if (!open) return;
    setDocType(mode === "proforma" ? "payment_request" : defaultTaxDocType);
    setDueDate("");
    setVerified(false);
    setConfirmReissue(false);
    setShowPdfFrame(false);
    setError(null);
    setIssuedResult(null);
    setQuickTaxId(liveClient?.tax_id?.trim() ?? "");
  }, [open, mode, quoteId, defaultTaxDocType]);

  useEffect(() => {
    if (!open) return;
    if (liveQuote?.valid_until && !dueDate) setDueDate(liveQuote.valid_until);
    if (liveClient?.tax_id && !quickTaxId) setQuickTaxId(liveClient.tax_id);
  }, [open, liveQuote?.valid_until, liveClient?.tax_id]);

  const matchingPreviousDocs = useMemo(
    () => existingIssuedDocs.filter((d) => (mode === "proforma" ? d.doc_type === "payment_request" : d.doc_type !== "payment_request")),
    [existingIssuedDocs, mode],
  );

  const anyPreviousOnQuote = Boolean(
    matchingPreviousDocs.length > 0 ||
      liveQuote?.paperless_document_number ||
      liveQuote?.paperless_url ||
      liveQuote?.paperless_document_id,
  );

  const clientHasTaxId = hasValidIsraeliTaxId(liveClient?.tax_id);
  const taxInvoiceBlocked = mode === "tax_invoice" && (!liveClient || !clientHasTaxId);

  const totals = useMemo(
    () => computeQuoteTotals(liveItems, liveQuote?.discount_type ?? "percent", liveQuote?.discount_value ?? 0, liveQuote?.vat_rate ?? 18),
    [liveItems, liveQuote?.discount_type, liveQuote?.discount_value, liveQuote?.vat_rate],
  );

  const vatRateNum = Math.max(0, Number(liveQuote?.vat_rate ?? 18) || 0);
  const vatFactor = 1 + vatRateNum / 100;

  async function saveInlineTaxId() {
    if (!liveClient) return;
    const digits = quickTaxId.replace(/\D/g, "");
    if (digits.length < 8 || digits.length > 9) {
      toast.error("נא להזין מספר ח.פ. / ע.מ. תקין (8 עד 9 ספרות)");
      return;
    }
    setSavingTaxId(true);
    const { error: upErr } = await db.from("clients").update({ tax_id: digits }).eq("id", liveClient.id);
    setSavingTaxId(false);
    if (upErr) { toast.error("לא הצלחנו לשמור את הח.פ. בכרטיס הלקוח"); return; }
    toast.success("מספר הח.פ. / ע.מ. נשמר בכרטיס הלקוח — החסימה הוסרה");
    notifyDataChanged("clients");
    await Promise.all([qc.invalidateQueries({ queryKey: ["clients"] }), previewQ.refetch()]);
  }

  async function handleConfirmAndIssue() {
    if (!quoteId || !liveQuote) return;
    setError(null);
    if (taxInvoiceBlocked) {
      setError("חסימת הפקה: לא ניתן להפיק חשבונית מס ללא כרטיס לקוח ומספר ח.פ. / ע.מ. תקין (8–9 ספרות).");
      return;
    }
    if (!verified) {
      setError("חובה לבדוק את הצעת המחיר ולסמן אישור בדיקה לפני ביצוע ההפקה.");
      return;
    }
    if (anyPreviousOnQuote && !confirmReissue) {
      setError("להצעה זו כבר הופק מסמך ב-Paperless — סמן אישור הנפקה נוספת כדי להמשיך.");
      return;
    }

    setBusy(true);
    try {
      const token = await dataApiToken();
      const prepRes = await fetch("/api/accounting/prepare-issue", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ quoteId, docType, verified: true }),
      });
      const prepData = await prepRes.json().catch(() => null);
      if (!prepRes.ok || !prepData?.ok) {
        setBusy(false);
        setError(prepData?.message || "בדיקת הקדם להפקת המסמך נכשלה");
        return;
      }

      const res = await issuePaperlessDocument({
        quoteId,
        docType,
        dueDate: dueDate || null,
        confirmReissue: anyPreviousOnQuote ? true : confirmReissue,
      });
      setBusy(false);
      if (!res.ok) { setError(res.message); return; }

      setIssuedResult({ docNumber: res.docNumber, docUrl: res.docUrl });
      notifyDataChanged(["quotes", "finance", "events"]);
      onIssued();
      toast.success(mode === "proforma" ? "חשבון העסקה הופק בהצלחה ב-Paperless" : "חשבונית המס הופקה בהצלחה ב-Paperless");
    } catch {
      setBusy(false);
      setError("שגיאת תקשורת מול השרת בהפקת המסמך");
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => { if (!busy) onOpenChange(next); }}
      title={mode === "proforma" ? "בדיקת הצעת מחיר והפקת חשבון עסקה" : "בדיקת מסמך והפקת חשבונית מס ב-Paperless"}
      description={
        liveQuote
          ? `הצעת מחיר #${liveQuote.quote_number} · ${liveClient?.name || liveQuote.client_name}${event?.event_date ? ` · ${dateShort(event.event_date)}` : ""}`
          : "בדיקה ואישור חובה לפני הפקת המסמך"
      }
      size="lg"
      footer={
        issuedResult ? (
          <div className="flex flex-wrap justify-end gap-2">
            {issuedResult.docUrl ? (
              <Button asChild variant="outline">
                <a href={issuedResult.docUrl} target="_blank" rel="noreferrer"><ExternalLink className="size-4" /> פתיחת המסמך שהופק</a>
              </Button>
            ) : null}
            <Button type="button" onClick={() => onOpenChange(false)}>סגירה</Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              {quoteId ? (
                <Button asChild variant="outline" size="sm" onClick={() => onOpenChange(false)}>
                  <Link to="/quotes/$id" params={{ id: quoteId }}><Pencil className="size-3.5" /> עבור לתיקון נתונים בהצעה</Link>
                </Button>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>ביטול</Button>
              <Button
                type="button"
                disabled={busy || !quoteId || !liveQuote || !verified || taxInvoiceBlocked}
                onClick={() => void handleConfirmAndIssue()}
                className={mode === "tax_invoice" ? "bg-indigo-700 text-white hover:bg-indigo-800" : ""}
              >
                {busy ? <Loader2 className="size-4 animate-spin" /> : mode === "proforma" ? <FileCheck2 className="size-4" /> : <Receipt className="size-4" />}
                {busy ? "מפיק ב-Paperless…" : mode === "proforma" ? "אשר והפק חשבון עסקה" : "אשר והפק חשבונית מס"}
              </Button>
            </div>
          </div>
        )
      }
    >
      {!quoteId ? (
        <div className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <p className="font-bold">לאירוע זה טרם נוצרה הצעת מחיר.</p>
          <p className="text-xs">לפני ההפקה יש ליצור הצעת מחיר לאירוע כדי שיהיה ניתן לבדוק ולאשר את הפריטים והסכומים.</p>
          {event ? (
            <Button asChild size="sm" onClick={() => onOpenChange(false)}>
              <Link to="/quotes/new" search={{ event: event.id, date: event.event_date }}><Plus className="size-4" /> צור הצעת מחיר לאירוע</Link>
            </Button>
          ) : null}
        </div>
      ) : previewQ.isLoading ? (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> טוען את הצעת המחיר הקיימת לבדיקה…
        </div>
      ) : previewQ.error || !liveQuote ? (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          {((previewQ.error as Error | null)?.message) || "לא הצלחנו לטעון את ההצעה."}
        </div>
      ) : issuedResult ? (
        <div className="space-y-3 rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-sm text-emerald-950">
          <div className="flex items-center gap-2 font-extrabold">
            <CheckCircle2 className="size-5 text-emerald-700" />
            <span>{mode === "proforma" ? "חשבון העסקה הופק בהצלחה!" : "חשבונית המס הופקה בהצלחה ב-Paperless!"}</span>
          </div>
          {issuedResult.docNumber ? <p className="font-semibold">מספר מסמך: <span className="num font-black">{issuedResult.docNumber}</span></p> : null}
        </div>
      ) : (
        <div className="space-y-3.5">
          {taxInvoiceBlocked ? (
            <div className="rounded-xl border-2 border-red-400 bg-red-50 p-3.5 text-xs text-red-950">
              <div className="flex items-start gap-2">
                <ShieldAlert className="mt-0.5 size-5 shrink-0 text-red-700" />
                <div className="min-w-0 flex-1 space-y-2">
                  <p className="text-sm font-black text-red-900">חסימת הפקת חשבונית מס — חסרים פרטי לקוח חובה (ח.פ. / ע.מ.)</p>
                  {!liveClient ? (
                    <div className="space-y-2">
                      <p>האירוע אינו משויך לכרטיס לקוח. יש לשייך כרטיס לקוח עם ח.פ. / ע.מ. תקין לפני הפקת חשבונית מס.</p>
                      {event ? (
                        <Button type="button" size="sm" variant="outline" className="bg-white text-red-900" onClick={() => { onOpenChange(false); onOpenEventEdit(event); }}>
                          פתח עריכת אירוע לשיוך לקוח
                        </Button>
                      ) : null}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <p>ללקוח <strong>{liveClient.name}</strong> לא מוגדר מספר ח.פ. / ע.מ. תקין (8–9 ספרות). השלם את המספר לשחרור החסימה:</p>
                      <div className="flex flex-wrap items-center gap-2">
                        <Input value={quickTaxId} onChange={(e) => setQuickTaxId(e.target.value)} dir="ltr" inputMode="numeric" placeholder="הזן ח.פ. / ע.מ. (8–9 ספרות)" className="num h-9 w-52 bg-white text-start text-sm font-bold" />
                        <Button type="button" size="sm" disabled={savingTaxId} onClick={() => void saveInlineTaxId()} className="h-9 bg-red-700 text-white hover:bg-red-800">
                          {savingTaxId ? "שומר…" : "שמור ח.פ. ושחרר חסימה"}
                        </Button>
                        <Button type="button" size="sm" variant="outline" className="h-9 bg-white" onClick={() => onOpenClientCard(liveClient)}>
                          פתח כרטיס לקוח מלא
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : null}

          <div className="rounded-xl border border-border bg-muted/25 p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md bg-primary/10 px-2 py-0.5 text-xs font-black text-primary">הצעה #{liveQuote.quote_number}</span>
                <span className="text-sm font-extrabold text-foreground">{liveClient?.name || liveQuote.client_name}</span>
                {liveClient?.tax_id ? (
                  <span className="num rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-900">ח.פ./ע.מ: {liveClient.tax_id}</span>
                ) : (
                  <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900">ללא ח.פ.</span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <Button type="button" size="sm" variant="outline" className="h-7 px-2.5 text-xs" onClick={() => setShowPdfFrame((v) => !v)}>
                  <Eye className="size-3.5" /> {showPdfFrame ? "הצג טבלת פריטים" : "תצוגת PDF של ההצעה"}
                </Button>
                <Button asChild size="sm" variant="ghost" className="h-7 px-2 text-xs">
                  <Link to="/quotes/$id/print" params={{ id: liveQuote.id }} target="_blank"><ExternalLink className="size-3.5" /> מסמך מלא</Link>
                </Button>
              </div>
            </div>

            <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] text-muted-foreground sm:grid-cols-4">
              <div><span>תאריך: </span><strong className="num text-foreground">{dateShort(event?.event_date || liveQuote.event_date)}</strong></div>
              <div><span>מיקום: </span><strong className="text-foreground">{event?.venue || liveQuote.venue || "—"}</strong></div>
              <div><span>כתובת לקוח: </span><strong className="text-foreground">{liveClient?.address || liveQuote.client_address || "—"}</strong></div>
              <div><span>פריטים: </span><strong className="num text-foreground">{liveItems.length}</strong></div>
            </div>

            {showPdfFrame ? (
              <div className="mt-2.5 overflow-hidden rounded-lg border border-border bg-white">
                {pdfLinkQ.isLoading ? (
                  <div className="flex h-56 items-center justify-center gap-2 text-xs text-muted-foreground">
                    <Loader2 className="size-4 animate-spin" /> טוען תצוגת PDF של ההצעה…
                  </div>
                ) : pdfLinkQ.data?.shareUrl ? (
                  <iframe src={pdfLinkQ.data.shareUrl} title={`הצעה ${liveQuote.quote_number}`} className="h-60 w-full border-0" />
                ) : (
                  <div className="py-8 text-center text-xs text-muted-foreground">לחץ &quot;מסמך מלא&quot; למעלה לפתיחה בטאב חדש.</div>
                )}
              </div>
            ) : (
              <div className="mt-2.5 max-h-52 overflow-y-auto rounded-lg border border-border bg-white">
                {!liveItems.length ? (
                  <p className="py-6 text-center text-xs text-amber-800">אין פריטים בהצעת המחיר — מומלץ לתקן את ההצעה לפני ההפקה.</p>
                ) : (
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-border bg-muted/40 text-[11px] text-muted-foreground">
                        <th className="px-2.5 py-1.5 text-start font-semibold">#</th>
                        <th className="px-2.5 py-1.5 text-start font-semibold">פריט</th>
                        <th className="px-2.5 py-1.5 text-center font-semibold">כמות</th>
                        <th className="px-2.5 py-1.5 text-start font-semibold">יח׳ ללא מע״מ</th>
                        <th className="px-2.5 py-1.5 text-end font-semibold">כולל מע״מ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60">
                      {liveItems.map((it, idx) => {
                        const rowGross = Math.round(quoteItemLineTotal(it) * vatFactor * 100) / 100;
                        return (
                          <tr key={it.id}>
                            <td className="num px-2.5 py-1.5 text-muted-foreground">{idx + 1}</td>
                            <td className="px-2.5 py-1.5 font-medium text-foreground">
                              <LtrText>{it.name}</LtrText>
                              {it.description ? <p className="line-clamp-1 text-[10.5px] text-muted-foreground"><LtrText>{it.description}</LtrText></p> : null}
                            </td>
                            <td className="num px-2.5 py-1.5 text-center">{quoteItemQuantity(it)}</td>
                            <td className="num px-2.5 py-1.5">{money2(it.unit_price)}</td>
                            <td className="num px-2.5 py-1.5 text-end font-bold text-foreground">{money2(rowGross)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            )}

            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-indigo-50/75 px-3 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-3 text-indigo-950">
                <span>לפני מע״מ: <strong className="num">{money2(totals.afterDiscount)}</strong></span>
                <span>מע״מ ({vatRateNum}%): <strong className="num">{money2(totals.vatAmount)}</strong></span>
              </div>
              <div className="text-sm font-black text-indigo-950">
                סה״כ להפקה: <span className="num text-base">{money0(totals.grandTotal)}</span>
              </div>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {mode === "tax_invoice" ? (
              <Field label="סוג מסמך חשבונאי ב-Paperless" htmlFor="acc-issue-doc-type">
                <Select id="acc-issue-doc-type" value={docType} onChange={(e) => setDocType(e.target.value as PaperlessDocType)} className="h-10 text-xs font-bold">
                  {taxInvoiceDocTypes.map((key) => <option key={key} value={key}>{PAPERLESS_DOC_LABELS[key]}</option>)}
                </Select>
              </Field>
            ) : (
              <Field label="סוג מסמך להפקה" htmlFor="acc-issue-proforma-readonly">
                <Input id="acc-issue-proforma-readonly" readOnly value={PAPERLESS_DOC_LABELS.payment_request || "חשבון עסקה / דרישת תשלום"} className="h-10 bg-muted text-xs font-bold" />
              </Field>
            )}
            <Field label="תאריך לתשלום (אופציונלי)" htmlFor="acc-issue-due-date">
              <Input id="acc-issue-due-date" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className="h-10 text-xs" />
            </Field>
          </div>

          {anyPreviousOnQuote ? (
            <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-950">
              <Checkbox checked={confirmReissue} onCheckedChange={setConfirmReissue} label="אישור הפקת מסמך נוסף ב-Paperless" />
              <span>
                להצעה זו כבר הופק מסמך קודם ב-Paperless
                {matchingPreviousDocs[0]?.doc_number ? ` (#${matchingPreviousDocs[0].doc_number})` : liveQuote.paperless_document_number ? ` (#${liveQuote.paperless_document_number})` : ""} — אני מאשר/ת הפקת מסמך נוסף
              </span>
            </label>
          ) : null}

          <label className={`flex cursor-pointer items-center gap-2.5 rounded-xl border-2 px-3.5 py-2.5 text-xs font-extrabold transition-colors ${verified ? "border-emerald-500 bg-emerald-50 text-emerald-950" : "border-amber-400 bg-amber-50/80 text-amber-950"}`}>
            <Checkbox checked={verified} onCheckedChange={setVerified} label="בדקתי ואישרתי את הצעת המחיר הקיימת לפני ההפקה" />
            <span>
              בדקתי את הצעת המחיר הקיימת, הפריטים, הסכום ({money0(totals.grandTotal)}) ופרטי הלקוח — ואני מאשר/ת להפיק {mode === "proforma" ? "חשבון עסקה" : "חשבונית מס"}
            </span>
          </label>

          {error ? (
            <div role="alert" className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">
              <AlertTriangle className="size-4 shrink-0 text-red-600" />
              <span>{error}</span>
            </div>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

type CcItem = { email: string; checked: boolean; permanent: boolean };

export function AccountingDocumentEmailDialog({
  open, onOpenChange, quoteId, eventId, clientId, clientName, defaultEmail, eventTitle,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  quoteId?: string | null;
  eventId?: string | null;
  clientId?: string | null;
  clientName?: string | null;
  defaultEmail?: string | null;
  eventTitle?: string | null;
}) {
  const { profile } = useSession();
  const [selectedDocKey, setSelectedDocKey] = useState("");
  const [verifiedByKey, setVerifiedByKey] = useState<Record<string, boolean>>({});
  const [showInlinePreview, setShowInlinePreview] = useState(true);
  const [to, setTo] = useState("");
  const [agents, setAgents] = useState<ReplyAgent[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [ccItems, setCcItems] = useState<CcItem[]>([]);
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [extraCcInput, setExtraCcInput] = useState("");
  const [ccError, setCcError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentResult, setSentResult] = useState<{ to: string; cc: string[]; replyTo: string[] } | null>(null);

  const docsQ = useQuery({
    queryKey: ["email_client_docs", quoteId ?? "", eventId ?? "", clientId ?? ""],
    enabled: open && Boolean(quoteId || eventId || clientId),
    staleTime: 10_000,
    queryFn: async () => {
      const token = await dataApiToken();
      const params = new URLSearchParams();
      if (quoteId) params.set("quoteId", quoteId);
      if (eventId) params.set("eventId", eventId);
      if (clientId) params.set("clientId", clientId);
      const res = await fetch(`/api/whatsapp/event-documents?${params.toString()}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("לא הצלחנו לטעון את המסמכים המקושרים לאירוע");
      return (await res.json()) as { ok: boolean; documents: SendableClientDocument[] };
    },
  });

  const documents = docsQ.data?.documents ?? [];
  const selectedDoc = useMemo(
    () => documents.find((d) => d.key === selectedDocKey) ?? documents[0] ?? null,
    [documents, selectedDocKey],
  );
  const isCurrentVerified = Boolean(selectedDoc && verifiedByKey[selectedDoc.key]);

  const preparedLinkQ = useQuery({
    queryKey: ["email_prepared_doc_link", selectedDoc?.key ?? ""],
    enabled: open && Boolean(selectedDoc),
    staleTime: 60_000,
    queryFn: async () => {
      if (!selectedDoc) return null;
      const token = await dataApiToken();
      const res = await fetch("/api/whatsapp/prepare-document-link", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          sourceType: selectedDoc.sourceType,
          sourceId: selectedDoc.sourceId,
          fileName: selectedDoc.fileName,
          externalUrl: selectedDoc.externalUrl ?? null,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) throw new Error(data?.message || "שגיאה בהכנת תצוגת המסמך");
      return data as { ok: true; shareUrl: string; fileName: string; mime: string };
    },
  });

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setTo((defaultEmail || "").trim());
    setSelectedDocKey("");
    setVerifiedByKey({});
    setShowInlinePreview(true);
    setMessage("");
    setError(null);
    setCcError(null);
    setExtraCcInput("");
    setSentResult(null);
    setSelectedAgentId("");
    setLoadingMeta(true);

    Promise.all([fetchQuoteCcEmails(), fetchReplyAgents()]).then(([savedCc, savedAgents]) => {
      if (cancelled) return;
      setCcItems(savedCc.filter((addr) => addr.toLowerCase() !== OFFICE_EMAIL).map((email) => ({ email, checked: true, permanent: true })));
      setAgents(savedAgents);
      const myEmail = profile?.email?.trim().toLowerCase() || "";
      const matchingAgent = myEmail ? savedAgents.find((a) => a.email === myEmail) : undefined;
      setSelectedAgentId(matchingAgent ? matchingAgent.id : "");
      setLoadingMeta(false);
    });

    return () => { cancelled = true; };
  }, [open, defaultEmail, profile?.email]);

  useEffect(() => {
    if (!open) return;
    if (!selectedDocKey && documents.length > 0) setSelectedDocKey(documents[0].key);
  }, [open, documents, selectedDocKey]);

  const selectedAgent = useMemo(() => agents.find((a) => a.id === selectedAgentId) ?? null, [agents, selectedAgentId]);

  function handleAddOneTimeCc() {
    setCcError(null);
    const parsed = parseEmailInput(extraCcInput);
    if (!parsed.length) return;
    const invalid = parsed.find((addr) => !EMAIL_REGEX.test(addr));
    if (invalid) { setCcError(`כתובת אימייל לא תקינה: ${invalid}`); return; }
    setCcItems((prev) => {
      const next = [...prev];
      for (const addr of parsed) {
        if (addr === OFFICE_EMAIL) continue;
        const idx = next.findIndex((item) => item.email === addr);
        if (idx >= 0) next[idx] = { ...next[idx], checked: true };
        else next.push({ email: addr, checked: true, permanent: false });
      }
      return next;
    });
    setExtraCcInput("");
  }

  async function handleSend() {
    if (!selectedDoc) { setError("לא נבחר מסמך לשליחה"); return; }
    if (!isCurrentVerified) { setError("חובה לבדוק את המסמך ולסמן אישור בדיקה לפני השליחה במייל"); return; }
    const email = to.trim().toLowerCase();
    if (!EMAIL_REGEX.test(email)) { setError("נא להזין כתובת אימייל תקינה ללקוח"); return; }

    let pendingExtra: string[] = [];
    if (extraCcInput.trim()) {
      pendingExtra = parseEmailInput(extraCcInput);
      const invalid = pendingExtra.find((addr) => !EMAIL_REGEX.test(addr));
      if (invalid) { setCcError(`כתובת אימייל בעותק אינה תקינה: ${invalid}`); return; }
    }

    const selectedCc = uniqueEmails(
      [
        OFFICE_EMAIL,
        ...(selectedAgent ? [selectedAgent.email] : []),
        ...ccItems.filter((item) => item.checked).map((item) => item.email),
        ...pendingExtra,
      ],
      email,
    );

    setBusy(true);
    setError(null);
    setCcError(null);

    try {
      if (selectedDoc.sourceType === "quote") {
        const result = await sendQuoteEmail(
          selectedDoc.sourceId,
          email,
          message,
          selectedCc,
          selectedAgent ? { name: selectedAgent.name, email: selectedAgent.email } : null,
        );
        setBusy(false);
        if (!result.ok) { setError(result.message); return; }
        setSentResult({ to: result.to, cc: result.cc, replyTo: result.replyTo });
        toast.success("המסמך נשלח בהצלחה ללקוח ממייל המשרד");
        return;
      }

      let shareUrl = preparedLinkQ.data?.shareUrl ?? "";
      if (!shareUrl) {
        const refetched = await preparedLinkQ.refetch();
        shareUrl = refetched.data?.shareUrl ?? "";
      }

      const token = await dataApiToken();
      const res = await fetch("/api/accounting/send-document-email", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          to: email,
          cc: selectedCc,
          replyAgent: selectedAgent ? { name: selectedAgent.name, email: selectedAgent.email } : null,
          sourceType: selectedDoc.sourceType,
          sourceId: selectedDoc.sourceId,
          docTitle: selectedDoc.title,
          fileName: preparedLinkQ.data?.fileName || selectedDoc.fileName,
          shareUrl,
          externalUrl: selectedDoc.externalUrl ?? null,
          clientName: clientName || "",
          message,
          verified: true,
        }),
      });
      const data = await res.json().catch(() => null);
      setBusy(false);
      if (!res.ok || !data?.ok) { setError(data?.message || "שליחת המסמך במייל נכשלה"); return; }
      setSentResult({ to: data.to || email, cc: data.cc || selectedCc, replyTo: data.replyTo || [OFFICE_EMAIL] });
      toast.success("המסמך נשלח בהצלחה ללקוח ממייל המשרד");
    } catch {
      setBusy(false);
      setError("שגיאת תקשורת בשליחת המייל");
    }
  }

  const previewUrl = preparedLinkQ.data?.shareUrl || selectedDoc?.externalUrl || null;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => { if (!busy) onOpenChange(next); }}
      title="שליחת מסמכים ללקוח במייל"
      description={[clientName, eventTitle].filter(Boolean).join(" · ") || "בחר מסמך מהמסמכים המקושרים לאירוע, בדוק ואשר אותו ושלח ממייל המשרד"}
      size="lg"
      footer={
        sentResult ? (
          <div className="flex justify-end"><Button type="button" onClick={() => onOpenChange(false)}>סגירה</Button></div>
        ) : (
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>ביטול</Button>
            <Button type="button" onClick={() => void handleSend()} disabled={busy || !selectedDoc || !isCurrentVerified}>
              <Mail className="size-4" /> {busy ? "שולח…" : "שלח מסמך מאושר מהמשרד"}
            </Button>
          </div>
        )
      }
    >
      {sentResult ? (
        <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm">
          <p className="font-extrabold text-emerald-800">המסמך נשלח בהצלחה ממייל המשרד!</p>
          <p className="text-muted-foreground">נשלח אל <span dir="ltr" className="font-semibold text-foreground">{sentResult.to}</span></p>
          <p className="text-xs text-muted-foreground">כתובות למענה: <span dir="ltr" className="font-medium text-foreground">{sentResult.replyTo.join(", ")}</span></p>
          {sentResult.cc.length > 0 ? <p className="text-xs text-muted-foreground">עותק גלוי (CC): <span dir="ltr" className="font-medium text-foreground">{sentResult.cc.join(", ")}</span></p> : null}
        </div>
      ) : docsQ.isLoading && !documents.length ? (
        <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> טוען את המסמכים המקושרים לאירוע…
        </div>
      ) : !documents.length ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          לא נמצאו מסמכים שמורים לאירוע זה (הצעת מחיר, חשבון עסקה, חשבונית מס או קובץ מצורף).
        </div>
      ) : (
        <div className="space-y-3.5">
          <div className="space-y-1.5">
            <p className="text-xs font-extrabold text-foreground">1. בחר איזה מסמך לשלוח במייל מתוך המסמכים המקושרים לאירוע ({documents.length}):</p>
            <div className="grid max-h-40 gap-1.5 overflow-y-auto pe-0.5 sm:grid-cols-2">
              {documents.map((doc) => {
                const active = selectedDoc?.key === doc.key;
                const checked = Boolean(verifiedByKey[doc.key]);
                return (
                  <button
                    key={doc.key}
                    type="button"
                    onClick={() => setSelectedDocKey(doc.key)}
                    className={`flex items-start gap-2 rounded-xl border p-2.5 text-start transition-all ${active ? "border-indigo-600 bg-indigo-50/70 ring-1 ring-indigo-500/40" : "border-border bg-muted/25 hover:bg-muted/60"}`}
                  >
                    <FileText className={`mt-0.5 size-4 shrink-0 ${active ? "text-indigo-700" : "text-muted-foreground"}`} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="rounded bg-background px-1.5 py-0.2 text-[10px] font-extrabold text-primary ring-1 ring-border">{doc.docKindLabel}</span>
                        {checked ? <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-emerald-700"><CheckCircle2 className="size-3" /> נבדק</span> : null}
                      </div>
                      <p className="mt-1 truncate text-xs font-bold text-foreground">{doc.title}</p>
                      {doc.subtitle ? <p className="truncate text-[11px] text-muted-foreground">{doc.subtitle}</p> : null}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {selectedDoc ? (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/35 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-indigo-950">2. בדיקת המסמך לפני שליחה: {selectedDoc.title}</span>
                <div className="flex items-center gap-1.5">
                  <Button type="button" size="sm" variant="outline" className="h-7 bg-white px-2.5 text-xs" onClick={() => setShowInlinePreview((v) => !v)}>
                    <Eye className="size-3.5" /> {showInlinePreview ? "הסתר תצוגה" : "הצג מסמך לבדיקה"}
                  </Button>
                  {previewUrl ? (
                    <Button asChild size="sm" variant="outline" className="h-7 bg-white px-2.5 text-xs">
                      <a href={previewUrl} target="_blank" rel="noopener noreferrer"><ExternalLink className="size-3.5" /> חלון מלא</a>
                    </Button>
                  ) : null}
                </div>
              </div>

              {showInlinePreview ? (
                <div className="mt-2 overflow-hidden rounded-lg border border-border bg-white">
                  {preparedLinkQ.isLoading ? (
                    <div className="flex h-44 items-center justify-center gap-2 text-xs text-muted-foreground">
                      <Loader2 className="size-4 animate-spin" /> מכין תצוגה מקדימה של המסמך לבדיקה…
                    </div>
                  ) : previewUrl ? (
                    preparedLinkQ.data?.mime?.startsWith("image/") ? (
                      <img src={previewUrl} alt={selectedDoc.title} className="max-h-52 w-full object-contain p-2" />
                    ) : (
                      <iframe src={previewUrl} title={`תצוגה — ${selectedDoc.title}`} className="h-48 w-full border-0" />
                    )
                  ) : (
                    <div className="flex h-24 items-center justify-center px-3 text-center text-xs text-muted-foreground">לחץ &quot;חלון מלא&quot; לפתיחת המסמך לבדיקה.</div>
                  )}
                </div>
              ) : null}

              <label className={`mt-2.5 flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs font-extrabold transition-colors ${isCurrentVerified ? "border-emerald-400 bg-emerald-50 text-emerald-950" : "border-amber-300 bg-amber-50 text-amber-950"}`}>
                <Checkbox
                  checked={isCurrentVerified}
                  onCheckedChange={(val) => setVerifiedByKey((prev) => ({ ...prev, [selectedDoc.key]: val }))}
                  label="בדקתי ואישרתי את המסמך לפני שליחה במייל"
                />
                <span>בדקתי את תוכן המסמך ({selectedDoc.docKindLabel}), הסכומים ופרטי הלקוח ואני מאשר/ת שליחה במייל</span>
              </label>
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50/60 px-3 py-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-indigo-950">
              <Building2 className="size-3.5 text-indigo-700" /> נשלח מכתובת המשרד הרשמית:
            </span>
            <span dir="ltr" className="font-bold text-indigo-900">{OFFICE_EMAIL}</span>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="אימייל הלקוח *" htmlFor="acc-doc-email-to" error={error ?? undefined}>
              <Input id="acc-doc-email-to" type="email" dir="ltr" value={to} onChange={(e) => setTo(e.target.value)} className="h-10 text-start" placeholder="client@example.com" />
            </Field>
            <Field label="סוכן למענה חוזר (Reply-To + CC)" htmlFor="acc-doc-reply-agent">
              <Select id="acc-doc-reply-agent" value={selectedAgentId} onChange={(e) => setSelectedAgentId(e.target.value)} disabled={loadingMeta} className="h-10 text-xs">
                <option value="">משרד בלבד ({OFFICE_EMAIL})</option>
                {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name} — {agent.email}</option>)}
              </Select>
            </Field>
          </div>

          {selectedAgent ? (
            <p className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
              <UserCheck className="size-3.5" /> מענה מהלקוח יגיע גם ל-{OFFICE_EMAIL} וגם ל-{selectedAgent.name} ({selectedAgent.email})
            </p>
          ) : null}

          <details className="rounded-lg border border-border bg-muted/25 p-2.5">
            <summary className="flex cursor-pointer items-center justify-between text-xs font-semibold text-foreground">
              <span className="inline-flex items-center gap-1.5"><Users className="size-3.5 text-muted-foreground" /> נמענים בעותק גלוי (CC)</span>
              <span className="text-[11px] text-muted-foreground">לחץ לעריכה</span>
            </summary>
            <div className="mt-2.5 space-y-1.5">
              {ccItems.filter((item) => item.email !== selectedAgent?.email).map((item) => (
                <div key={item.email} className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-background px-2.5 py-1.5 text-xs">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={item.checked}
                      onChange={() => setCcItems((prev) => prev.map((x) => (x.email === item.email ? { ...x, checked: !x.checked } : x)))}
                      className="size-4 cursor-pointer rounded border-border accent-primary"
                    />
                    <span dir="ltr" className={`truncate ${item.checked ? "font-medium" : "text-muted-foreground line-through"}`}>{item.email}</span>
                  </label>
                  {!item.permanent ? (
                    <button type="button" onClick={() => setCcItems((prev) => prev.filter((x) => x.email !== item.email))} className="rounded p-0.5 text-muted-foreground hover:text-red-600">
                      <X className="size-3.5" />
                    </button>
                  ) : null}
                </div>
              ))}
              <div className="flex gap-2 pt-1">
                <Input
                  type="text"
                  inputMode="email"
                  dir="ltr"
                  value={extraCcInput}
                  onChange={(e) => { setExtraCcInput(e.target.value); if (ccError) setCcError(null); }}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleAddOneTimeCc(); } }}
                  placeholder="הוסף כתובת CC חד-פעמית…"
                  className="h-8 flex-1 text-start text-xs"
                />
                <Button type="button" size="sm" variant="outline" onClick={handleAddOneTimeCc} disabled={!extraCcInput.trim()}><Plus className="size-3.5" /> הוסף</Button>
              </div>
              {ccError ? <p className="text-xs font-medium text-red-600">{ccError}</p> : null}
            </div>
          </details>

          <Field label="הודעה מלווה בגוף המייל (אופציונלי)" htmlFor="acc-doc-email-msg">
            <Textarea id="acc-doc-email-msg" rows={2} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="הודעה קצרה שתופיע בגוף המייל מעל המסמך המצורף" className="text-xs" />
          </Field>

          {selectedDoc ? (
            <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              <Paperclip className="size-4 shrink-0" />
              <span className="truncate">מסמך מצורף לשליחה: <strong className="text-foreground">{selectedDoc.fileName}</strong></span>
            </div>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
// END OF FILE - src/components/quotes/accounting-hub-dialogs.tsx
