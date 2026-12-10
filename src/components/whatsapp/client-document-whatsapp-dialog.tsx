import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Copy, ExternalLink, Eye, FileText, Loader2, MessageCircle, Send, Share2 } from "lucide-react";
import { toast } from "sonner";
import { dataApiToken } from "@/integrations/neon/client";
import { Dialog } from "@/components/ui/overlay";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox, Field, Textarea } from "@/components/ui/controls";

export type SendableClientDocument = {
  key: string;
  sourceType: "quote" | "accounting_file" | "paperless" | "document_url";
  sourceId: string;
  docKindLabel: string;
  title: string;
  subtitle?: string | null;
  fileName: string;
  externalUrl?: string | null;
};

type ContactOption = {
  name: string;
  phone: string;
  role?: string | null;
};

const OFFICE_FOOTER_DIVIDER = "───────────────";

export const CLIENT_OFFICE_HOURS_FOOTER = [
  OFFICE_FOOTER_DIVIDER,
  "🕘 הודעה זו נשלחה מהמשרד של נס מולטימדיה (המשרד פעיל בין השעות 09:00–15:30).",
  "להערות, שינויים ותוספות דחופות נא להתקשר או לשלוח הודעה:",
  "",
  "• נתי גור אריה",
  "📞 חיוג: 052-8815995",
  "💬 וואטסאפ: https://wa.me/972528815995",
  "",
  "• ישי תשובה",
  "📞 חיוג: 055-9540574",
  "💬 וואטסאפ: https://wa.me/972559540574",
].join("\n");

function normalizeWaDigits(phone: string): string | null {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("972")) return digits;
  if (digits.startsWith("0")) return `972${digits.slice(1)}`;
  return digits.length >= 9 ? `972${digits}` : null;
}

function buildDefaultMessage(opts: {
  recipientName?: string;
  doc?: SendableClientDocument | null;
  eventTitle?: string | null;
}): string {
  const greeting = opts.recipientName?.trim() ? `שלום ${opts.recipientName.trim()},` : "שלום רב,";
  const docTitle = opts.doc?.title || "המסמך";
  const evPart = opts.eventTitle?.trim() ? ` עבור ${opts.eventTitle.trim()}` : "";
  return `${greeting}\nמצורף ${docTitle}${evPart}.\nנשמח לעמוד לרשותכם בכל שאלה.\nבברכה,\nנס מולטימדיה\n\n${CLIENT_OFFICE_HOURS_FOOTER}`;
}

function composeLocalWhatsappText(rawMessage: string, shareUrl: string): string {
  const trimmed = rawMessage.trim();
  const pdfBlock = `📄 לצפייה והורדת המסמך (PDF):\n${shareUrl}`;
  const dividerIdx = trimmed.indexOf(OFFICE_FOOTER_DIVIDER);
  if (dividerIdx > 0) {
    const bodyPart = trimmed.slice(0, dividerIdx).trimEnd();
    const footerPart = trimmed.slice(dividerIdx);
    return `${bodyPart}\n\n${pdfBlock}\n\n${footerPart}`;
  }
  return `${trimmed}\n\n${pdfBlock}`;
}

export function ClientDocumentWhatsappDialog({
  open,
  onOpenChange,
  quoteId,
  eventId,
  clientId,
  clientName,
  eventTitle,
  initialPhone,
  initialRecipientName,
  preloadedDoc,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  quoteId?: string | null;
  eventId?: string | null;
  clientId?: string | null;
  clientName?: string | null;
  eventTitle?: string | null;
  initialPhone?: string | null;
  initialRecipientName?: string | null;
  preloadedDoc?: SendableClientDocument | null;
}) {
  const [selectedDocKey, setSelectedDocKey] = useState<string>("");
  const [verifiedByKey, setVerifiedByKey] = useState<Record<string, boolean>>({});
  const [showInlinePreview, setShowInlinePreview] = useState(true);
  const [phone, setPhone] = useState<string>("");
  const [recipientName, setRecipientName] = useState<string>("");
  const [message, setMessage] = useState<string>("");
  const [messageTouched, setMessageTouched] = useState(false);
  const [sendingGreen, setSendingGreen] = useState(false);
  const [sharingNative, setSharingNative] = useState(false);

  const docsQ = useQuery({
    queryKey: ["wa_client_docs", quoteId ?? "", eventId ?? "", clientId ?? ""],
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
      if (!res.ok) throw new Error("לא הצלחנו לטעון את מסמכי הלקוח");
      return (await res.json()) as {
        ok: boolean;
        documents: SendableClientDocument[];
        contacts: ContactOption[];
      };
    },
  });

  const waStatusQ = useQuery({
    queryKey: ["wa_green_status_client_doc"],
    enabled: open,
    staleTime: 20_000,
    queryFn: async () => {
      const token = await dataApiToken();
      const res = await fetch("/api/whatsapp/status", {
        headers: { authorization: `Bearer ${token}` },
      });
      if (!res.ok) return null;
      return (await res.json()) as { configured?: boolean; authorized?: boolean; message?: string };
    },
  });

  const documents = useMemo(() => {
    const list = [...(docsQ.data?.documents ?? [])];
    if (preloadedDoc && !list.some((d) => d.key === preloadedDoc.key)) {
      list.unshift(preloadedDoc);
    }
    return list;
  }, [docsQ.data?.documents, preloadedDoc]);

  const contacts = useMemo(() => {
    const list = [...(docsQ.data?.contacts ?? [])];
    if (initialPhone?.trim()) {
      const initDigits = normalizeWaDigits(initialPhone);
      if (initDigits && !list.some((c) => normalizeWaDigits(c.phone) === initDigits)) {
        list.unshift({
          name: initialRecipientName?.trim() || clientName?.trim() || "איש קשר",
          phone: initialPhone.trim(),
          role: "מתוך הטופס",
        });
      }
    }
    return list;
  }, [docsQ.data?.contacts, initialPhone, initialRecipientName, clientName]);

  const selectedDoc = useMemo(
    () => documents.find((d) => d.key === selectedDocKey) ?? documents[0] ?? null,
    [documents, selectedDocKey],
  );

  const isCurrentVerified = Boolean(selectedDoc && verifiedByKey[selectedDoc.key]);

  const preparedLinkQ = useQuery({
    queryKey: ["wa_prepared_doc_link", selectedDoc?.key ?? ""],
    enabled: open && Boolean(selectedDoc),
    staleTime: 60_000,
    queryFn: async () => {
      if (!selectedDoc) return null;
      const token = await dataApiToken();
      const res = await fetch("/api/whatsapp/prepare-document-link", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          sourceType: selectedDoc.sourceType,
          sourceId: selectedDoc.sourceId,
          fileName: selectedDoc.fileName,
          externalUrl: selectedDoc.externalUrl ?? null,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) throw new Error(data?.message || "שגיאה בהכנת קישור למסמך");
      return data as { ok: true; shareUrl: string; fileName: string; mime: string };
    },
  });

  useEffect(() => {
    if (!open) {
      setMessageTouched(false);
      setVerifiedByKey({});
      return;
    }
    setPhone(initialPhone?.trim() || "");
    setRecipientName(initialRecipientName?.trim() || clientName?.trim() || "");
    setSelectedDocKey(preloadedDoc?.key || "");
    setVerifiedByKey({});
    setShowInlinePreview(true);
  }, [open, initialPhone, initialRecipientName, clientName, preloadedDoc?.key]);

  useEffect(() => {
    if (!open) return;
    if (!selectedDocKey && documents.length > 0) {
      setSelectedDocKey(documents[0].key);
    }
  }, [open, documents, selectedDocKey]);

  useEffect(() => {
    if (!open) return;
    if (!phone && contacts.length > 0) {
      setPhone(contacts[0].phone);
      if (!recipientName) setRecipientName(contacts[0].name);
    }
  }, [open, contacts, phone, recipientName]);

  useEffect(() => {
    if (!open || messageTouched) return;
    setMessage(
      buildDefaultMessage({
        recipientName: recipientName || clientName || "",
        doc: selectedDoc,
        eventTitle,
      }),
    );
  }, [open, messageTouched, recipientName, clientName, selectedDoc, eventTitle]);

  async function ensureShareUrl(): Promise<string | null> {
    if (preparedLinkQ.data?.shareUrl) return preparedLinkQ.data.shareUrl;
    const refetched = await preparedLinkQ.refetch();
    return refetched.data?.shareUrl ?? null;
  }

  function requireVerified(): boolean {
    if (!selectedDoc) {
      toast.error("לא נבחר מסמך לשליחה");
      return false;
    }
    if (!isCurrentVerified) {
      toast.error("חובה לבדוק את המסמך ולסמן אישור בדיקה לפני השליחה ללקוח");
      return false;
    }
    return true;
  }

  async function handleOpenLocalWhatsapp() {
    if (!requireVerified() || !selectedDoc) return;
    const digits = normalizeWaDigits(phone);
    if (!digits) {
      toast.error("נא להזין מספר טלפון תקין של הלקוח");
      return;
    }

    if (preparedLinkQ.data?.shareUrl) {
      const fullText = composeLocalWhatsappText(message, preparedLinkQ.data.shareUrl);
      window.open(`https://wa.me/${digits}?text=${encodeURIComponent(fullText)}`, "_blank", "noopener,noreferrer");
      toast.success("נפתחה שיחת וואטסאפ עם הקישור למסמך");
      return;
    }

    const popup = window.open("about:blank", "_blank");
    const shareUrl = await ensureShareUrl();
    if (!shareUrl) {
      popup?.close();
      toast.error("לא הצלחנו להכין קישור למסמך — נסה שוב");
      return;
    }
    const fullText = composeLocalWhatsappText(message, shareUrl);
    const waUrl = `https://wa.me/${digits}?text=${encodeURIComponent(fullText)}`;
    if (popup) popup.location.href = waUrl;
    else window.open(waUrl, "_blank", "noopener,noreferrer");
    toast.success("נפתחה שיחת וואטסאפ עם הקישור למסמך");
  }

  async function handleSendDirectGreenApi() {
    if (!requireVerified() || !selectedDoc) return;
    const digits = normalizeWaDigits(phone);
    if (!digits) {
      toast.error("נא להזין מספר טלפון תקין של הלקוח");
      return;
    }

    setSendingGreen(true);
    try {
      const token = await dataApiToken();
      const res = await fetch("/api/whatsapp/send-document", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          phone,
          message: message.trim(),
          sourceType: selectedDoc.sourceType,
          sourceId: selectedDoc.sourceId,
          fileName: selectedDoc.fileName,
          externalUrl: selectedDoc.externalUrl ?? null,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        toast.error(data?.message || "שליחת הקובץ דרך Green-API נכשלה");
        return;
      }
      toast.success("קובץ המסמך נשלח בהצלחה לוואטסאפ של הלקוח!");
      onOpenChange(false);
    } catch {
      toast.error("שגיאת תקשורת בשליחת המסמך");
    } finally {
      setSendingGreen(false);
    }
  }

  async function handleNativeShareOrCopy() {
    if (!requireVerified() || !selectedDoc) return;
    const shareUrl = await ensureShareUrl();
    if (!shareUrl) {
      toast.error("לא הצלחנו להכין את המסמך");
      return;
    }

    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      setSharingNative(true);
      try {
        const fileRes = await fetch(shareUrl);
        if (fileRes.ok) {
          const blob = await fileRes.blob();
          const file = new File([blob], selectedDoc.fileName, { type: blob.type || "application/pdf" });
          if (!navigator.canShare || navigator.canShare({ files: [file] })) {
            await navigator.share({
              title: selectedDoc.title,
              text: message.trim(),
              files: [file],
            });
            setSharingNative(false);
            return;
          }
        }
      } catch {
        /* fallback to clipboard */
      }
      setSharingNative(false);
    }

    try {
      await navigator.clipboard.writeText(shareUrl);
      toast.success("קישור ישיר ל-PDF הועתק ללוח");
    } catch {
      window.open(shareUrl, "_blank", "noopener,noreferrer");
    }
  }

  const greenReady = Boolean(waStatusQ.data?.authorized);
  const previewUrl = preparedLinkQ.data?.shareUrl || selectedDoc?.externalUrl || null;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!sendingGreen) onOpenChange(next);
      }}
      title="שליחת מסמכים ללקוח בוואטסאפ"
      description={
        [clientName, eventTitle].filter(Boolean).join(" · ") ||
        "בחר מסמך מהמסמכים המקושרים לאירוע, בדוק ואשר אותו בתצוגה המקדימה ושלח ללקוח"
      }
      size="lg"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!selectedDoc || !isCurrentVerified || sharingNative || preparedLinkQ.isLoading}
              onClick={handleNativeShareOrCopy}
              title="זמין לאחר בדיקה ואישור המסמך"
            >
              {sharingNative ? <Loader2 className="size-3.5 animate-spin" /> : <Share2 className="size-3.5" />}
              שתף קובץ / העתק קישור
            </Button>
            {previewUrl ? (
              <Button asChild variant="ghost" size="sm">
                <a href={previewUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="size-3.5" /> פתח מסמך בחלון מלא
                </a>
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={sendingGreen}>
              ביטול
            </Button>

            {greenReady ? (
              <Button
                type="button"
                variant="outline"
                disabled={!selectedDoc || !isCurrentVerified || sendingGreen}
                onClick={handleSendDirectGreenApi}
                className="border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
              >
                {sendingGreen ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4 text-emerald-700" />}
                {sendingGreen ? "שולח קובץ…" : "שלח PDF אוטומטית (Green-API)"}
              </Button>
            ) : null}

            <Button
              type="button"
              disabled={!selectedDoc || !isCurrentVerified || sendingGreen}
              onClick={handleOpenLocalWhatsapp}
              className="bg-emerald-600 text-white hover:bg-emerald-700"
            >
              <MessageCircle className="size-4" />
              פתח ב-WhatsApp שלי עם המסמך
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-3.5">
        {docsQ.isLoading && !documents.length ? (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> טוען את המסמכים המקושרים לאירוע…
          </div>
        ) : !documents.length ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            לא נמצאו עדיין מסמכים שמורים לאירוע זה (הצעת מחיר, חשבון עסקה, חשבונית מס או קובץ מצורף).
          </div>
        ) : (
          <>
            <div className="space-y-1.5">
              <p className="text-xs font-extrabold text-foreground">
                1. בחר איזה מסמך לשלוח מתוך המסמכים המקושרים לאירוע ({documents.length}):
              </p>
              <div className="grid max-h-40 gap-1.5 overflow-y-auto pe-0.5 sm:grid-cols-2">
                {documents.map((doc) => {
                  const active = selectedDoc?.key === doc.key;
                  const checked = Boolean(verifiedByKey[doc.key]);
                  return (
                    <button
                      key={doc.key}
                      type="button"
                      onClick={() => setSelectedDocKey(doc.key)}
                      className={`flex items-start gap-2 rounded-xl border p-2.5 text-start transition-all ${
                        active
                          ? "border-emerald-600 bg-emerald-50/70 ring-1 ring-emerald-500/40"
                          : "border-border bg-muted/25 hover:bg-muted/60"
                      }`}
                    >
                      <FileText className={`mt-0.5 size-4 shrink-0 ${active ? "text-emerald-700" : "text-muted-foreground"}`} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1">
                          <span className="rounded bg-background px-1.5 py-0.2 text-[10px] font-extrabold text-primary ring-1 ring-border">
                            {doc.docKindLabel}
                          </span>
                          {checked ? (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-emerald-700">
                              <CheckCircle2 className="size-3" /> נבדק
                            </span>
                          ) : null}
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
                  <span className="text-xs font-extrabold text-indigo-950">
                    2. בדיקת המסמך לפני שליחה: {selectedDoc.title}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 bg-white px-2.5 text-xs"
                      onClick={() => setShowInlinePreview((v) => !v)}
                    >
                      <Eye className="size-3.5" /> {showInlinePreview ? "הסתר תצוגה" : "הצג מסמך לבדיקה"}
                    </Button>
                    {previewUrl ? (
                      <Button asChild size="sm" variant="outline" className="h-7 bg-white px-2.5 text-xs">
                        <a href={previewUrl} target="_blank" rel="noopener noreferrer">
                          <ExternalLink className="size-3.5" /> חלון מלא
                        </a>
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
                        <img src={previewUrl} alt={selectedDoc.title} className="max-h-56 w-full object-contain p-2" />
                      ) : (
                        <iframe
                          src={previewUrl}
                          title={`תצוגה מקדימה — ${selectedDoc.title}`}
                          className="h-52 w-full border-0"
                        />
                      )
                    ) : (
                      <div className="flex h-28 items-center justify-center px-3 text-center text-xs text-muted-foreground">
                        לא ניתן להציג תצוגה מוטמעת — לחץ &quot;חלון מלא&quot; כדי לפתוח ולבדוק את המסמך.
                      </div>
                    )}
                  </div>
                ) : null}

                <label
                  className={`mt-2.5 flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs font-extrabold transition-colors ${
                    isCurrentVerified
                      ? "border-emerald-400 bg-emerald-50 text-emerald-950"
                      : "border-amber-300 bg-amber-50 text-amber-950"
                  }`}
                >
                  <Checkbox
                    checked={isCurrentVerified}
                    onCheckedChange={(val) =>
                      setVerifiedByKey((prev) => ({ ...prev, [selectedDoc.key]: val }))
                    }
                    label="בדקתי ואישרתי את המסמך לפני שליחה"
                  />
                  <span>
                    בדקתי את תוכן המסמך ({selectedDoc.docKindLabel}), הסכומים ופרטי הלקוח ואני מאשר/ת שליחה ללקוח
                  </span>
                </label>
              </div>
            ) : null}

            {contacts.length > 0 ? (
              <div className="space-y-1">
                <p className="text-xs font-semibold text-muted-foreground">בחירה מהירה מאנשי הקשר של הלקוח:</p>
                <div className="flex flex-wrap gap-1.5">
                  {contacts.map((c) => {
                    const active = normalizeWaDigits(phone) === normalizeWaDigits(c.phone);
                    return (
                      <button
                        key={`${c.name}-${c.phone}`}
                        type="button"
                        onClick={() => {
                          setPhone(c.phone);
                          setRecipientName(c.name);
                        }}
                        className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                          active
                            ? "border-emerald-600 bg-emerald-600 text-white"
                            : "border-border bg-muted/40 text-foreground hover:bg-muted"
                        }`}
                      >
                        <span>{c.name}</span>
                        <span dir="ltr" className="num opacity-85">{c.phone}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="טלפון וואטסאפ של הלקוח *" htmlFor="wa-client-phone">
                <Input
                  id="wa-client-phone"
                  type="tel"
                  dir="ltr"
                  inputMode="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="050-0000000"
                  className="h-10 text-start font-semibold"
                />
              </Field>
              <Field label="שם הנמען בהודעה" htmlFor="wa-client-name">
                <Input
                  id="wa-client-name"
                  value={recipientName}
                  onChange={(e) => setRecipientName(e.target.value)}
                  placeholder="שם הלקוח / איש הקשר"
                  className="h-10"
                />
              </Field>
            </div>

            <Field
              label="הודעה מלווה למסמך"
              htmlFor="wa-client-message"
              hint="בשליחה דרך ה-WhatsApp שלך יצורף אוטומטית הקישור לצפייה והורדת ה-PDF מעל חתימת שעות המשרד"
            >
              <Textarea
                id="wa-client-message"
                rows={8}
                value={message}
                onChange={(e) => {
                  setMessageTouched(true);
                  setMessage(e.target.value);
                }}
                className="text-xs leading-relaxed"
              />
            </Field>

            {preparedLinkQ.data?.shareUrl && isCurrentVerified ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/25 px-3 py-2 text-xs">
                <span className="truncate text-muted-foreground">
                  קובץ מאושר לשליחה: <strong className="text-foreground">{preparedLinkQ.data.fileName}</strong>
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(preparedLinkQ.data!.shareUrl);
                    toast.success("הקישור הועתק");
                  }}
                  className="inline-flex shrink-0 items-center gap-1 font-semibold text-primary hover:underline"
                >
                  <Copy className="size-3" /> העתק קישור
                </button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </Dialog>
  );
}
// END OF FILE - src/components/whatsapp/client-document-whatsapp-dialog.tsx
