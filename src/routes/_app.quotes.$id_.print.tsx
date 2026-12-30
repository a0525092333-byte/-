import { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { CalendarPlus, Copy, ExternalLink, Mail, Pencil, Printer } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/hooks/use-session";
import {
  useClients,
  useCompanySettings,
  useEvents,
  useQuote,
  useQuoteImages,
  useQuoteItems,
  useQuoteSections,
  useQuotes,
} from "@/hooks/use-data";
import { db } from "@/integrations/neon/client";
import { Button } from "@/components/ui/button";
import { ErrorState, LtrText, NoAccess, PageSkeleton, StatusPill } from "@/components/shared";
import { sameDisplayName, timeShort, todayISO } from "@/lib/format";
import {
  QUOTE_STATUS_LABELS,
  computeQuoteTotals,
  dateShortYY,
  money0,
  money2,
  nextQuoteNumber,
  quoteIssueDate,
  quoteItemLineTotal,
  quoteItemQuantity,
  quoteTermsText,
  splitLines,
  weekdayLetter,
} from "@/lib/quotes";
import { OFFICE_EMAIL, OFFICE_PHONE, OFFICE_WHATSAPP_URL } from "@/lib/quote-email";
import { QuoteEmailDialog } from "@/components/quotes/quote-email-dialog";
import { ClientDocumentWhatsappDialog } from "@/components/whatsapp/client-document-whatsapp-dialog";
import { useQuoteTechnicalSpecs } from "@/components/specs/technical-specs";
import { QuoteConfidentialBox } from "@/components/quotes/quote-confidential-box";

export const Route = createFileRoute("/_app/quotes/$id_/print")({ component: QuotePrintPage });

function WhatsappLogoIcon({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91C21.95 6.45 17.5 2 12.04 2Zm5.82 14.01c-.24.68-1.41 1.3-1.95 1.38-.5.08-1.13.11-1.83-.11-.42-.14-.97-.32-1.66-.62-2.92-1.26-4.83-4.2-4.98-4.39-.14-.19-1.19-1.58-1.19-3.02 0-1.44.75-2.14 1.02-2.44.27-.29.59-.37.79-.37.2 0 .39 0 .57.01.18.01.43-.07.67.51.24.59.83 2.03.9 2.18.07.15.12.32.02.51-.1.2-.15.32-.29.49-.15.17-.31.38-.44.51-.15.15-.3.31-.13.6.17.29.76 1.25 1.63 2.02 1.12 1 2.06 1.31 2.35 1.46.29.15.46.12.63-.07.17-.2.73-.85.92-1.14.2-.29.39-.24.66-.15.27.1 1.71.81 2 .95.29.15.49.22.56.34.07.12.07.71-.17 1.39Z" />
    </svg>
  );
}

function OfficialWhatsappBadge() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-label="WhatsApp"
      className="inline-block size-3.5 shrink-0 align-[-2px]"
      style={{ printColorAdjust: "exact", WebkitPrintColorAdjust: "exact" }}
    >
      <circle cx="12" cy="12" r="11" fill="#25D366" />
      <path
        fill="#FFFFFF"
        d="M17.47 14.38c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.16-.17.2-.35.22-.64.07-.3-.15-1.26-.46-2.39-1.47-.88-.79-1.48-1.76-1.65-2.06-.17-.3-.02-.46.13-.6.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.03-.52-.07-.15-.67-1.61-.92-2.21-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48s1.07 2.88 1.21 3.07c.15.2 2.1 3.2 5.08 4.49.71.31 1.26.49 1.69.63.71.23 1.36.2 1.87.12.57-.09 1.76-.72 2.01-1.41.25-.69.25-1.29.17-1.41-.07-.13-.27-.2-.57-.35Z"
      />
    </svg>
  );
}

function buildQuoteFileTitle(
  clientName?: string | null,
  eventDate?: string | null,
  venue?: string | null,
  quoteNumber?: string | null,
): string {
  const isoDate = String(eventDate ?? "").slice(0, 10);
  const formattedDate = /^\d{4}-\d{2}-\d{2}$/.test(isoDate)
    ? `${isoDate.slice(8, 10)}.${isoDate.slice(5, 7)}.${isoDate.slice(0, 4)}`
    : "";
  const parts = [clientName, formattedDate, venue]
    .map((p) =>
      String(p ?? "")
        .replace(/[\\/:*?"<>|\u0000-\u001F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(Boolean);
  return parts.length ? parts.join(" ") : `הצעת-מחיר-${quoteNumber || "quote"}`;
}

function QuotePrintPage() {
  const { id } = Route.useParams();
  const { user, profile, can } = useSession();
  const navigate = useNavigate();
  const canView = can("quotes");
  const canEdit = can("quotes", "edit");
  const canCreateEvent = canEdit && can("clients", "edit");
  const quoteQ = useQuote(id);
  const itemsQ = useQuoteItems(id);
  const imagesQ = useQuoteImages(id);
  const sectionsQ = useQuoteSections(id);
  const specsQ = useQuoteTechnicalSpecs(id, quoteQ.data?.event_id ?? undefined, canView);
  const settingsQ = useCompanySettings(true);
  const quotesQ = useQuotes(canEdit);
  const clientsQ = useClients(canView);
  const eventsQ = useEvents(canView);
  const [busy, setBusy] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [whatsappOpen, setWhatsappOpen] = useState(false);

  const quote = quoteQ.data;
  const items = itemsQ.data ?? [];
  const images = imagesQ.data ?? [];
  const sections = sectionsQ.data ?? [];
  const printableSpecs = (specsQ.data ?? []).filter((s) => s.show_on_quote_print !== false);
  const settings = settingsQ.data;
  const quotes = quotesQ.data ?? [];

  const event = (eventsQ.data ?? []).find((e) => e.id === quote?.event_id) ?? null;
  const effectiveClientId = quote?.client_id || event?.client_id || null;
  const client = effectiveClientId ? (clientsQ.data ?? []).find((c) => c.id === effectiveClientId) ?? null : null;

  const eventMeta = event as
    | (typeof event & {
        venue?: string | null;
        address?: string | null;
        event_date?: string | null;
        start_date?: string | null;
        event_type?: string | null;
        start_time?: string | null;
        end_time?: string | null;
        warehouse_time?: string | null;
        ready_time?: string | null;
        guests_count?: number | null;
      })
    | null;

  const quoteMeta = quote as
    | (typeof quote & {
        event_address?: string | null;
        venue?: string | null;
        start_time?: string | null;
        end_time?: string | null;
        warehouse_time?: string | null;
        ready_time?: string | null;
        guests_count?: number | null;
      })
    | null;

  const resolvedClientName = client?.name?.trim() || quote?.client_name || "";
  const eventAddress = eventMeta?.address?.trim() || quoteMeta?.event_address?.trim() || null;
  const resolvedVenue = eventMeta?.venue?.trim() || quoteMeta?.venue?.trim() || null;
  const resolvedEventDate = eventMeta?.event_date || eventMeta?.start_date || quote?.event_date || null;
  const resolvedEventType = eventMeta?.event_type?.trim() || null;
  const resolvedDescription = quote?.subject?.trim() || resolvedEventType || null;

  const startTime = quoteMeta?.start_time || eventMeta?.start_time || null;
  const endTime = quoteMeta?.end_time || eventMeta?.end_time || null;
  const warehouseTime = quoteMeta?.warehouse_time || eventMeta?.warehouse_time || null;
  const readyTime = quoteMeta?.ready_time || eventMeta?.ready_time || null;
  const guestsCount = quoteMeta?.guests_count ?? eventMeta?.guests_count ?? null;

  const timingParts = [
    startTime ? `התחלה: ${timeShort(startTime)}` : null,
    endTime ? `סיום: ${timeShort(endTime)}` : null,
    warehouseTime ? `הגעה למחסן: ${timeShort(warehouseTime)}` : null,
    readyTime ? `מוכנות אירוע: ${timeShort(readyTime)}` : null,
  ].filter(Boolean);

  const pdfFileTitle = useMemo(
    () => (quote ? buildQuoteFileTitle(resolvedClientName, resolvedEventDate, resolvedVenue, quote.quote_number) : ""),
    [quote, resolvedClientName, resolvedEventDate, resolvedVenue],
  );

  useEffect(() => {
    if (!pdfFileTitle) return;
    const prevTitle = document.title;
    document.title = pdfFileTitle;
    return () => {
      document.title = prevTitle;
    };
  }, [pdfFileTitle]);

  const totals = useMemo(
    () =>
      computeQuoteTotals(
        items,
        quote?.discount_type ?? "percent",
        quote?.discount_value ?? 0,
        quote?.vat_rate ?? 18,
      ),
    [items, quote?.discount_type, quote?.discount_value, quote?.vat_rate],
  );

  const vatRateNum = Math.max(0, Number(quote?.vat_rate ?? 18) || 0);
  const vatFactor = 1 + vatRateNum / 100;
  const termLines = splitLines(quote ? quoteTermsText(quote) : "");
  const noteLines = splitLines(quote?.notes);
  const issueDate = quote ? quoteIssueDate(quote) : "";

  if (!canView) return <NoAccess moduleLabel="מודול הצעות המחיר" />;
  if (quoteQ.isLoading || itemsQ.isLoading || imagesQ.isLoading || sectionsQ.isLoading) return <PageSkeleton />;
  if (quoteQ.error || itemsQ.error || sectionsQ.error) {
    return (
      <ErrorState
        message="לא הצלחנו לטעון את ההצעה. נסה שוב."
        onRetry={() => {
          quoteQ.refetch();
          itemsQ.refetch();
          sectionsQ.refetch();
        }}
      />
    );
  }
  if (!quote) return <ErrorState message="ההצעה לא נמצאה." onRetry={() => quoteQ.refetch()} />;

  function handlePrintPdf() {
    const prevTitle = document.title;
    document.title = pdfFileTitle;
    window.print();
    window.setTimeout(() => {
      document.title = prevTitle;
    }, 1000);
  }

  async function duplicateQuote() {
    if (!quote) return;
    setBusy(true);
    const newId = crypto.randomUUID();
    const newNumber = nextQuoteNumber(quotes.map((it) => it.quote_number), settings?.quote_number_prefix ?? "");
    const { error } = await db.from("quotes").insert({
      id: newId,
      quote_number: newNumber,
      client_id: effectiveClientId,
      client_name: resolvedClientName,
      client_address: null,
      venue: resolvedVenue,
      event_address: eventAddress,
      subject: resolvedDescription,
      event_id: null,
      event_date: resolvedEventDate,
      quote_date: todayISO(),
      issue_date: todayISO(),
      valid_until: quote.valid_until,
      print_date: todayISO(),
      currency: "ILS",
      status: "draft",
      discount_type: quote.discount_type,
      discount_value: quote.discount_value,
      vat_rate: quote.vat_rate,
      notes: quote.notes,
      terms: quote.terms,
      terms_text: quote.terms_text,
      subtotal: totals.subtotal,
      discount_amount: totals.discountAmount,
      total_before_vat: totals.afterDiscount,
      vat_amount: totals.vatAmount,
      grand_total: totals.grandTotal,
      created_by: user?.id ?? null,
    });
    if (error) {
      setBusy(false);
      toast.error("לא הצלחנו לשכפל את ההצעה");
      return;
    }

    const sectionMap = new Map<string, string>();
    const newSections = sections.map((section, index) => {
      const sectionId = crypto.randomUUID();
      sectionMap.set(section.id, sectionId);
      return {
        id: sectionId,
        quote_id: newId,
        name: section.name,
        sort_order: index,
        show_section_totals: section.show_section_totals,
      };
    });
    if (newSections.length) {
      const { error: sectionError } = await db.from("quote_sections").insert(newSections);
      if (sectionError) {
        setBusy(false);
        toast.error("לא הצלחנו לשכפל את ההצעה");
        return;
      }
    }
    const newItems = items.map((item, index) => ({
      id: crypto.randomUUID(),
      quote_id: newId,
      section_id: item.section_id ? sectionMap.get(item.section_id) ?? null : null,
      sort_order: index,
      name: item.name,
      description: item.description,
      qty: quoteItemQuantity(item),
      quantity: quoteItemQuantity(item),
      unit: item.unit,
      unit_price: item.unit_price,
      line_total: quoteItemLineTotal(item),
      is_optional: item.is_optional,
    }));
    if (newItems.length) {
      const { error: itemError } = await db.from("quote_items").insert(newItems);
      if (itemError) {
        setBusy(false);
        toast.error("לא הצלחנו לשכפל את ההצעה");
        return;
      }
    }
    setBusy(false);
    toast.success("ההצעה שוכפלה כהצעה עצמאית ללא שיוך לאירוע");
    navigate({ to: "/quotes/$id", params: { id: newId } });
  }

  async function createEvent() {
    if (!quote || quote.status !== "approved" || quote.event_id) return;
    setBusy(true);
    const { data, error } = await db
      .from<{ id: string }>("events")
      .insert({
        title: resolvedDescription || resolvedVenue || `אירוע ${quote.quote_number}`,
        client_id: effectiveClientId,
        event_type: resolvedEventType || "אחר",
        event_date: resolvedEventDate || todayISO(),
        venue: resolvedVenue,
        address: eventAddress,
        start_time: startTime,
        end_time: endTime,
        warehouse_time: warehouseTime,
        ready_time: readyTime,
        guests_count: guestsCount,
        status: "נסגר",
        sales_rep_id: user?.id ?? null,
        sales_rep_name: profile?.full_name ?? null,
        notes: quote.notes,
        total_amount: totals.grandTotal,
      })
      .select("id")
      .single();
    if (error || !data?.id) {
      setBusy(false);
      toast.error("לא הצלחנו ליצור אירוע מההצעה");
      return;
    }
    await db.from("quotes").update({ event_id: data.id }).eq("id", quote.id);
    setBusy(false);
    toast.success("האירוע נוצר");
    navigate({ to: "/events/$id", params: { id: data.id } });
  }

  return (
    <div>
      <div className="print-hidden mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill status={QUOTE_STATUS_LABELS[quote.status]} />
          <Button asChild variant="outline" size="sm">
            <Link to="/quotes">לכל ההצעות</Link>
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canEdit ? (
            <Button asChild variant="outline">
              <Link to="/quotes/$id" params={{ id: quote.id }}>
                <Pencil className="size-4" /> עריכה
              </Link>
            </Button>
          ) : null}
          {canEdit ? (
            <Button type="button" variant="outline" onClick={duplicateQuote} disabled={busy || quotesQ.isLoading}>
              <Copy className="size-4" /> שכפול
            </Button>
          ) : null}
          {canCreateEvent && quote.status === "approved" && !quote.event_id ? (
            <Button type="button" onClick={createEvent} disabled={busy}>
              <CalendarPlus className="size-4" /> צור אירוע מהצעה
            </Button>
          ) : null}
          {quote.event_id ? (
            <Button asChild variant="outline">
              <Link to="/events/$id" params={{ id: quote.event_id }}>פתח אירוע</Link>
            </Button>
          ) : null}
          {(quote as { paperless_url?: string | null }).paperless_url ? (
            <Button asChild variant="outline">
              <a
                href={(quote as { paperless_url?: string | null }).paperless_url ?? "#"}
                target="_blank"
                rel="noreferrer"
              >
                <ExternalLink className="size-4" /> צפה במסמך{" "}
                {(quote as { paperless_document_number?: string | null }).paperless_document_number ?? ""}
              </a>
            </Button>
          ) : null}

          <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200/90 bg-slate-50/80 p-1 shadow-2xs">
            <button
              type="button"
              disabled={!canEdit}
              onClick={() => setWhatsappOpen(true)}
              aria-label="שליחת הצעה בוואטסאפ"
              title="שליחת הצעת המחיר בוואטסאפ"
              className="inline-flex size-8 items-center justify-center rounded-lg border border-emerald-200/90 bg-emerald-50 text-[#16a34a] transition-all hover:border-emerald-400 hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <WhatsappLogoIcon className="size-4" />
            </button>
            <button
              type="button"
              disabled={!canEdit}
              onClick={() => setEmailOpen(true)}
              aria-label="שליחת הצעה במייל"
              title="שליחת הצעת המחיר ללקוח במייל"
              className="inline-flex size-8 items-center justify-center rounded-lg border border-indigo-200/90 bg-indigo-50/80 text-indigo-700 transition-all hover:border-indigo-400 hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Mail className="size-4" />
            </button>
            <button
              type="button"
              onClick={handlePrintPdf}
              aria-label="הדפסה / PDF"
              title="הדפסה או שמירה כ-PDF"
              className="inline-flex size-8 items-center justify-center rounded-lg border border-slate-200/90 bg-white text-slate-700 transition-all hover:border-slate-400 hover:bg-slate-100 hover:text-slate-950"
            >
              <Printer className="size-4" />
            </button>
          </div>
        </div>
      </div>

      <div className="quote-document mx-auto max-w-[210mm] bg-white p-6 text-black shadow-sm sm:p-10 print:max-w-none print:p-0 print:shadow-none">
        <div className="border-b-2 border-black pb-3">
          <div className="flex justify-center">
            {settings?.logo_url ? (
              <img src={settings.logo_url} alt="" className="brand-logo-print-lg" />
            ) : (
              <img src="/brand/logo-print.png" alt="" className="brand-logo-print-lg" />
            )}
          </div>
          <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div className="text-start">
              <h1 className="text-xl font-bold">{settings?.company_name || "נס מולטימדיה"}</h1>
              <div className="mt-1 space-y-0.5 text-xs text-gray-700">
                {settings?.tax_id ? <p>ח.פ/ע.מ: {settings.tax_id}</p> : null}
                <p className="flex items-center gap-1.5">
                  <span>טלפון:</span>
                  <a
                    href={OFFICE_WHATSAPP_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-gray-800 no-underline hover:underline"
                    title="טלפון ווואטסאפ המשרד"
                  >
                    <span dir="ltr">{OFFICE_PHONE}</span>
                    <OfficialWhatsappBadge />
                  </a>
                </p>
                <p>
                  <span>אימייל: </span>
                  <span dir="ltr" className="font-medium text-gray-800">
                    {OFFICE_EMAIL}
                  </span>
                </p>
              </div>
            </div>
            <div className="text-start sm:text-end">
              <p className="text-lg font-bold">הצעת מחיר מס׳ {quote.quote_number}</p>
              <p className="mt-1 text-sm">תאריך הצעה: {dateShortYY(issueDate)}</p>
              <p className="text-sm">תאריך הדפסה: {dateShortYY(quote.print_date ?? todayISO())}</p>
            </div>
          </div>
        </div>

        <div className="mt-5 space-y-1 text-sm">
          <p>
            <span className="font-semibold">לכבוד:</span> {resolvedClientName}
          </p>
          {resolvedVenue ? (
            <p>
              <span className="font-semibold">
                {resolvedVenue.startsWith("ב") ? "עבור אירוע " : "עבור אירוע ב"}
              </span>
              {resolvedVenue}
            </p>
          ) : null}
          {eventAddress ? (
            <p>
              <span className="font-semibold">כתובת האירוע:</span> {eventAddress}
            </p>
          ) : null}
          {resolvedEventDate ? (
            <p>
              <span className="font-semibold">בתאריך:</span> יום {weekdayLetter(resolvedEventDate)},{" "}
              {dateShortYY(resolvedEventDate)}
            </p>
          ) : null}
          {timingParts.length ? (
            <p>
              <span className="font-semibold">שעות האירוע:</span> {timingParts.join(" · ")}
            </p>
          ) : null}
          {guestsCount != null ? (
            <p>
              <span className="font-semibold">מספר משתתפים:</span> {guestsCount}
            </p>
          ) : null}
          {quote.event_contact_name ? (
            <p>
              <span className="font-semibold">איש קשר באירוע:</span> {quote.event_contact_name}
              {quote.event_contact_phone ? (
                <>
                  {" "}
                  · <span dir="ltr">{quote.event_contact_phone}</span>
                </>
              ) : null}
            </p>
          ) : null}
          {resolvedDescription && !sameDisplayName(resolvedDescription, resolvedClientName) ? (
            <p>
              <span className="font-semibold">תיאור הארוע:</span> {resolvedDescription}
            </p>
          ) : null}
        </div>

        <table className="mt-6 w-full border-collapse text-sm">
          <thead>
            <tr className="border-y border-black bg-gray-100">
              <th className="w-8 px-2 py-2 text-start">מס׳</th>
              <th className="px-2 py-2 text-start">פריט / תיאור</th>
              <th className="w-28 px-2 py-2 text-start">מחיר יחידה ללא מע״מ</th>
              <th className="w-16 px-2 py-2 text-start">כמות</th>
              <th className="w-28 px-2 py-2 text-start">מחיר יחידה כולל מע״מ</th>
              <th className="w-28 px-2 py-2 text-start">כולל מע״מ ({vatRateNum}%)</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item, index) => {
              const unitGross = Math.round(item.unit_price * vatFactor * 100) / 100;
              const lineGross = Math.round(quoteItemLineTotal(item) * vatFactor * 100) / 100;
              return (
                <tr key={item.id} className="border-b border-gray-200 align-top">
                  <td className="px-2 py-2 text-xs text-gray-600">{index + 1}</td>
                  <td className="px-2 py-2">
                    {item.name ? (
                      <p className="font-medium">
                        <LtrText>{item.name}</LtrText>
                      </p>
                    ) : null}
                    {splitLines(item.description).map((line, lineIndex) => (
                      <p key={lineIndex} className="mt-0.5 text-xs text-gray-600">
                        <LtrText>{line}</LtrText>
                      </p>
                    ))}
                    {item.is_optional ? <p className="mt-0.5 text-[10px] text-gray-500">אופציונלי</p> : null}
                  </td>
                  <td className="num px-2 py-2 text-xs">{money2(item.unit_price)}</td>
                  <td className="px-2 py-2 text-xs">
                    {quoteItemQuantity(item)} {item.unit ?? ""}
                  </td>
                  <td className="num px-2 py-2 text-xs">{money2(unitGross)}</td>
                  <td className="num px-2 py-2 text-xs font-bold text-black">{money2(lineGross)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {images.length ? (
          <div className="mt-6">
            <h2 className="mb-2 text-base font-bold">תמונות</h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {images.map((image) => (
                <figure key={image.id} className="break-inside-avoid">
                  <img
                    src={image.data_url}
                    alt={image.caption ?? ""}
                    className="w-full rounded border border-gray-200 object-contain"
                  />
                  {image.caption ? <figcaption className="mt-1 text-xs text-gray-600">{image.caption}</figcaption> : null}
                </figure>
              ))}
            </div>
          </div>
        ) : null}

        <div className="quote-totals mt-4 flex justify-end">
          <table className="w-full max-w-sm text-sm">
            <tbody>
              <tr>
                <td className="py-1 text-gray-700">סך הכול לפני הנחה</td>
                <td className="num py-1 text-end">{money2(totals.subtotal)}</td>
              </tr>
              {totals.discountAmount > 0 ? (
                <tr>
                  <td className="py-1 text-gray-700">
                    הנחה {quote.discount_type === "percent" ? `${Number(quote.discount_value)}%` : ""}
                  </td>
                  <td className="num py-1 text-end">{money2(totals.discountAmount)}</td>
                </tr>
              ) : null}
              <tr>
                <td className="py-1 text-gray-700">מחיר לפני מע״מ</td>
                <td className="num py-1 text-end">{money2(totals.afterDiscount)}</td>
              </tr>
              <tr>
                <td className="py-1 text-gray-700">מע״מ {Number(quote.vat_rate)}%</td>
                <td className="num py-1 text-end">{money2(totals.vatAmount)}</td>
              </tr>
              <tr className="border-t-2 border-black">
                <td className="py-2 font-bold">סה״כ לתשלום</td>
                <td className="num py-2 text-end font-bold">{money0(totals.grandTotal)}</td>
              </tr>
            </tbody>
          </table>
        </div>

        {printableSpecs.length ? (
          <div className="mt-6 rounded border border-gray-300 bg-gray-50 p-3 text-xs">
            <p className="font-bold">נספחים ומפרטים טכניים המצורפים להצעה זו:</p>
            <ul className="mt-1 list-disc space-y-0.5 pe-4">
              {printableSpecs.map((sp) => (
                <li key={sp.id}>
                  <span className="font-semibold">{sp.title}</span> ({sp.file_name})
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {noteLines.length ? (
          <div className="mt-6">
            <h2 className="mb-2 text-base font-bold">הערות</h2>
            <div className="space-y-1 text-sm">
              {noteLines.map((line, index) => (
                <p key={index}>{line}</p>
              ))}
            </div>
          </div>
        ) : null}

        {termLines.length ? (
          <div className="mt-6">
            <h2 className="mb-2 text-base font-bold">תנאים / הסכם</h2>
            <ol className="list-decimal space-y-1 pe-5 text-sm">
              {termLines.map((line, index) => (
                <li key={index}>{line.replace(/^\s*(?:\.?\d+\s*[.)]?\s*)+/, "")}</li>
              ))}
            </ol>
          </div>
        ) : null}

        <div className="mt-10 grid gap-8 sm:grid-cols-2">
          <div>
            <p className="text-sm font-semibold">המזמין</p>
            <div className="mt-8 border-t border-black pt-1 text-xs text-gray-600">חתימה :</div>
            <div className="mt-6 border-t border-black pt-1 text-xs text-gray-600">תאריך :</div>
          </div>
          <div>
            <p className="text-sm font-semibold">{settings?.company_name || "החברה"}</p>
            {settings?.address ? <p className="mt-0.5 text-xs text-gray-600">{settings.address}</p> : null}
            <div className="mt-8 border-t border-black pt-1 text-xs text-gray-600">חתימה :</div>
            <div className="mt-6 border-t border-black pt-1 text-xs text-gray-600">תאריך :</div>
          </div>
        </div>
      </div>

      <div className="print-hidden mx-auto mt-4 max-w-[210mm]">
        <QuoteConfidentialBox
          quoteId={quote.id}
          quoteNetBeforeVat={totals.afterDiscount}
          vatRate={vatRateNum}
          compact
        />
      </div>

      <QuoteEmailDialog open={emailOpen} onOpenChange={setEmailOpen} quote={quote} defaultEmail={client?.email ?? ""} />
      <ClientDocumentWhatsappDialog
        open={whatsappOpen}
        onOpenChange={setWhatsappOpen}
        quoteId={quote.id}
        eventId={quote.event_id ?? null}
        clientId={effectiveClientId}
        clientName={resolvedClientName || null}
        eventTitle={resolvedVenue || resolvedDescription || event?.title || null}
        initialPhone={quote.event_contact_phone || client?.phone || null}
        initialRecipientName={quote.event_contact_name || resolvedClientName || null}
      />
    </div>
  );
}
