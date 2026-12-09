import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Copy, ExternalLink, FileText, Loader2, MessageCircle, Send, Share2 } from "lucide-react";
import { toast } from "sonner";
import { dataApiToken } from "@/integrations/neon/client";
import { Dialog } from "@/components/ui/overlay";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Select, Textarea } from "@/components/ui/controls";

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
  return `${greeting}\nמצורף ${docTitle}${evPart}.\nנשמח לעמוד לרשותכם בכל שאלה.\nבברכה,\nנס מולטימדיה`;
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

  // הכנת קישור ה-PDF מראש ברקע כדי שפתיחת WhatsApp Web תתבצע מיד ללא חסימת חלונות קופצים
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
      return;
    }
    setPhone(initialPhone?.trim() || "");
    setRecipientName(initialRecipientName?.trim() || clientName?.trim() || "");
    setSelectedDocKey(preloadedDoc?.key || "");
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

  async function handleOpenLocalWhatsapp() {
    if (!selectedDoc) {
      toast.error("לא נבחר מסמך לשליחה");
      return;
    }
    const digits = normalizeWaDigits(phone);
    if (!digits) {
      toast.error("נא להזין מספר טלפון תקין של הלקוח");
      return;
    }

    // אם הקישור כבר מוכן — פותח מיד סינכרונית ללא חסימת Pop-up
    if (preparedLinkQ.data?.shareUrl) {
      const fullText = `${message.trim()}\n\n📄 לצפייה והורדת המסמך (PDF):\n${preparedLinkQ.data.shareUrl}`;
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
    const fullText = `${message.trim()}\n\n📄 לצפייה והורדת המסמך (PDF):\n${shareUrl}`;
    const waUrl = `https://wa.me/${digits}?text=${encodeURIComponent(fullText)}`;
    if (popup) popup.location.href = waUrl;
    else window.open(waUrl, "_blank", "noopener,noreferrer");
    toast.success("נפתחה שיחת וואטסאפ עם הקישור למסמך");
  }

  async function handleSendDirectGreenApi() {
    if (!selectedDoc) {
      toast.error("לא נבחר מסמך לשליחה");
      return;
    }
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
    const shareUrl = await ensureShareUrl();
    if (!shareUrl || !selectedDoc) {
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
        /* אם המשתמש ביטל או שהדפדפן לא תומך בשיתוף קובץ — נעתיק קישור */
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

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!sendingGreen) onOpenChange(next);
      }}
      title="שליחת מסמך ללקוח בוואטסאפ"
      description={
        [clientName, eventTitle].filter(Boolean).join(" · ") ||
        "בחר מסמך, בדוק את מספר הטלפון ושלח ללקוח כקישור PDF או כקובץ מצורף"
      }
      size="lg"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!selectedDoc || sharingNative || preparedLinkQ.isLoading}
              onClick={handleNativeShareOrCopy}
              title="בנייד משתף את קובץ ה-PDF עצמו לאפליקציות, ובמחשב מעתיק קישור ישיר ל-PDF"
            >
              {sharingNative ? <Loader2 className="size-3.5 animate-spin" /> : <Share2 className="size-3.5" />}
              שתף קובץ / העתק קישור
            </Button>
            {preparedLinkQ.data?.shareUrl ? (
              <Button asChild variant="ghost" size="sm">
                <a href={preparedLinkQ.data.shareUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="size-3.5" /> תצוגת ה-PDF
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
                disabled={!selectedDoc || sendingGreen}
                onClick={handleSendDirectGreenApi}
                className="border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
              >
                {sendingGreen ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4 text-emerald-700" />}
                {sendingGreen ? "שולח קובץ…" : "שלח קובץ PDF אוטומטית (Green-API)"}
              </Button>
            ) : null}

            <Button
              type="button"
              disabled={!selectedDoc || sendingGreen}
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
      <div className="space-y-4">
        {docsQ.isLoading && !documents.length ? (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> טוען מסמכים ואנשי קשר…
          </div>
        ) : !documents.length ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            לא נמצאו עדיין מסמכים שמורים לאירוע זה (הצעת מחיר, מסמך Paperless או קובץ הנה״ח מצורף).
          </div>
        ) : (
          <>
            <Field label="המסמך לשליחה" htmlFor="wa-doc-select">
              {documents.length === 1 ? (
                <div className="flex items-center gap-2.5 rounded-xl border border-border bg-muted/30 px-3 py-2.5">
                  <FileText className="size-4 shrink-0 text-primary" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold text-foreground">{documents[0].title}</p>
                    {documents[0].subtitle ? (
                      <p className="truncate text-xs text-muted-foreground">{documents[0].subtitle}</p>
                    ) : null}
                  </div>
                  <span className="rounded-md bg-primary/10 px-2 py-0.5 text-[11px] font-bold text-primary">
                    {documents[0].docKindLabel}
                  </span>
                </div>
              ) : (
                <Select
                  id="wa-doc-select"
                  value={selectedDoc?.key ?? ""}
                  onChange={(e) => setSelectedDocKey(e.target.value)}
                >
                  {documents.map((doc) => (
                    <option key={doc.key} value={doc.key}>
                      [{doc.docKindLabel}] {doc.title}{doc.subtitle ? ` — ${doc.subtitle}` : ""}
                    </option>
                  ))}
                </Select>
              )}
            </Field>

            {contacts.length > 0 ? (
              <div className="space-y-1.5">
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
              hint="בשליחה דרך ה-WhatsApp שלך יצורף אוטומטית בסוף ההודעה קישור ישיר לצפייה והורדת ה-PDF"
            >
              <Textarea
                id="wa-client-message"
                rows={4}
                value={message}
                onChange={(e) => {
                  setMessageTouched(true);
                  setMessage(e.target.value);
                }}
                className="text-sm"
              />
            </Field>

            {preparedLinkQ.data?.shareUrl ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/25 px-3 py-2 text-xs">
                <span className="truncate text-muted-foreground">
                  קובץ מוכן לשליחה: <strong className="text-foreground">{preparedLinkQ.data.fileName}</strong>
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
