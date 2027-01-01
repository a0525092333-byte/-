import { QuoteConfidentialBox } from "@/components/quotes/quote-confidential-box";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { BookOpen, ChevronDown, ChevronUp, Copy, Cpu, FileText, History, ImagePlus, Lock, Plus, Save, Send, Trash2, UserPlus, X } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/hooks/use-session";
import {
  useClients,
  useCompanySettings,
  useEvents,
  usePriceCatalog,
  useQuote,
  useQuoteImages,
  useQuoteItems,
  useQuoteSections,
  useQuoteVersions,
  useQuotes,
} from "@/hooks/use-data";
import { db } from "@/integrations/neon/client";
import { notifyDataChanged } from "@/lib/data-events";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ClientPicker } from "@/components/clients/client-picker";
import { clientPickerCopy } from "@/content/client-picker";
import { Field, Select, Textarea } from "@/components/ui/controls";
import { ConfirmDialog, Dialog } from "@/components/ui/overlay";
import { ErrorState, isolateLtrText, LtrText, NoAccess, PageHeader, PageSkeleton, stripBidiMarks } from "@/components/shared";
import { dateShort, dateTime, todayISO } from "@/lib/format";
import { fetchQuoteFieldNotes, restoreQuoteVersion, saveQuote } from "@/lib/quote-save";
import { resolveEventDescriptionFromType, syncQuoteDetailsToEventAndDispatch } from "@/lib/event-quote-sync";
import { listContacts } from "@/lib/client-contacts";
import { SearchPicker } from "@/components/quotes/search-picker";
import { DEFAULT_TERMS, computeQuoteTotals, lineTotal, money0, money2, nextQuoteNumber, quoteTermsText } from "@/lib/quotes";
import {
  TechnicalSpecsAlertBanner,
  TechnicalSpecsManager,
  flushPendingQuoteSpecs,
  useQuoteTechnicalSpecs,
  type PendingTechnicalSpec,
} from "@/components/specs/technical-specs";
import { LedSketchRobotDialog, isLedRobotOwner } from "@/components/quotes/led-sketch-robot";
import { useRegisterBeforeBack } from "@/lib/nav-memory";
import type { ClientContact, DiscountType, PriceCatalogItem, QuoteItem, QuoteSection, QuoteStatus, QuoteVersion } from "@/lib/types";

type ExtendedQuoteStatus = QuoteStatus | "pending_approval";

const QUOTE_EVENT_STATUS_OPTIONS: readonly ExtendedQuoteStatus[] = [
  "draft",
  "pending_approval",
  "sent",
  "approved",
  "rejected",
  "cancelled",
];

const QUOTE_EVENT_STATUS_LABELS: Record<string, string> = {
  draft: "טיוטה",
  pending_approval: "ממתין לאישור מנהל",
  sent: "ממתין לסגירה",
  approved: "נסגר",
  rejected: "נדחה",
  cancelled: "בוטל",
};

type QuoteForm = {
  quote_number: string;
  client_id: string;
  client_name: string;
  venue: string;
  event_address: string;
  event_contact_id: string;
  event_contact_name: string;
  event_contact_phone: string;
  event_type: string;
  subject: string;
  description_manually_edited: boolean;
  event_id: string;
  event_date: string;
  start_time: string;
  end_time: string;
  warehouse_time: string;
  ready_time: string;
  guests_count: string;
  quote_date: string;
  valid_until: string;
  status: ExtendedQuoteStatus;
  currency: string;
  discount_type: DiscountType;
  discount_value: string;
  vat_rate: string;
  notes: string;
  termsText: string;
};

type SectionDraft = { id: string; name: string; show_section_totals: boolean };
type ItemDraft = { id: string; section_id: string | null; name: string; description: string; qty: string; unit: string; unit_price: string; is_optional: boolean };
type ImageDraft = { id: string; data_url: string; mime: string; caption: string };

const MAX_QUOTE_IMAGES = 12;
const MAX_IMAGE_BYTES = 400 * 1024;

function makeQuoteSnapshot(
  f: QuoteForm,
  sec: SectionDraft[],
  itm: ItemDraft[],
  img: ImageDraft[],
): string {
  return JSON.stringify({
    f,
    sec,
    itm,
    img: img.map((x) => ({
      mime: x.mime,
      caption: x.caption,
      len: x.data_url.length,
      head: x.data_url.slice(0, 64),
      tail: x.data_url.slice(-32),
    })),
  });
}

async function compressQuoteImage(file: File): Promise<{ dataUrl: string; mime: string } | { error: string }> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1400 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bmp.width * scale));
    canvas.height = Math.max(1, Math.round(bmp.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return { error: "לא הצלחנו לעבד את התמונה" };
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    let q = 0.82;
    let dataUrl = canvas.toDataURL("image/jpeg", q);
    while (dataUrl.length > MAX_IMAGE_BYTES * 1.37 && q > 0.4) {
      q -= 0.08;
      dataUrl = canvas.toDataURL("image/jpeg", q);
    }
    return dataUrl.length > MAX_IMAGE_BYTES * 1.37
      ? { error: "התמונה גדולה מדי גם לאחר דחיסה — נסה תמונה אחרת" }
      : { dataUrl, mime: "image/jpeg" };
  } catch {
    return { error: "לא הצלחנו לקרוא את התמונה — נסה תמונה אחרת" };
  }
}

function emptyForm(): QuoteForm {
  return {
    quote_number: "",
    client_id: "",
    client_name: "",
    venue: "",
    event_address: "",
    event_contact_id: "",
    event_contact_name: "",
    event_contact_phone: "",
    event_type: "",
    subject: "",
    description_manually_edited: false,
    event_id: "",
    event_date: todayISO(),
    start_time: "",
    end_time: "",
    warehouse_time: "",
    ready_time: "",
    guests_count: "",
    quote_date: todayISO(),
    valid_until: "",
    status: "draft",
    currency: "ILS",
    discount_type: "percent",
    discount_value: "0",
    vat_rate: "18",
    notes: "",
    termsText: DEFAULT_TERMS.join("\n"),
  };
}

export function QuoteBuilder({ quoteId, initialDate, initialEventId }: { quoteId?: string; initialDate?: string; initialEventId?: string }) {
  const { user, profile, can, isAdmin } = useSession();
  const canEdit = can("quotes", "edit");
  const navigate = useNavigate();
  const qc = useQueryClient();
  const quoteQ = useQuote(quoteId);
  const sectionsQ = useQuoteSections(quoteId);
  const itemsQ = useQuoteItems(quoteId);
  const imagesQ = useQuoteImages(quoteId);
  const quotesQ = useQuotes(canEdit);
  const canLoadClients = canEdit || can("clients") || can("quotes");
  const canLoadEvents = canEdit || can("clients") || can("calendar") || can("quotes");
  const clientsQ = useClients(canLoadClients);
  const eventsQ = useEvents(canLoadEvents);
  const catalogQ = usePriceCatalog(canEdit);
  const settingsQ = useCompanySettings(true);

  const [form, setForm] = useState<QuoteForm>(() => emptyForm());
  const [sections, setSections] = useState<SectionDraft[]>([]);
  const [items, setItems] = useState<ItemDraft[]>([]);
  const [images, setImages] = useState<ImageDraft[]>([]);
  const [imageBusy, setImageBusy] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const quickNameRef = useRef<HTMLInputElement>(null);
  const baselineSnapRef = useRef<string | null>(null);
  const initialFieldNotesRef = useRef<string>("");
  const touchedFieldsRef = useRef<Set<keyof QuoteForm>>(new Set());
  const [initialized, setInitialized] = useState(false);
  const [savedId, setSavedId] = useState<string | undefined>(quoteId);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [eventNotice, setEventNotice] = useState<string | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState("");
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [previewVersion, setPreviewVersion] = useState<QuoteVersion | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<QuoteVersion | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [copySourceId, setCopySourceId] = useState("");
  const [copyBusy, setCopyBusy] = useState(false);
  const [copyConfirmOpen, setCopyConfirmOpen] = useState(false);
  const [pendingCopyId, setPendingCopyId] = useState<string | null>(null);
  const [copyBarOpen, setCopyBarOpen] = useState(false);
  const [copyPickerValue, setCopyPickerValue] = useState("");
  const [fieldNotes, setFieldNotes] = useState("");
  const [fieldNotesReady, setFieldNotesReady] = useState(!quoteId);
  const [contactDialogOpen, setContactDialogOpen] = useState(false);
  const [newContact, setNewContact] = useState({ full_name: "", phone: "", role: "", email: "" });
  const [contactSaving, setContactSaving] = useState(false);
  const [expandedDescIds, setExpandedDescIds] = useState<Record<string, boolean>>({});
  const [quickDraft, setQuickDraft] = useState({ name: "", unit_price: "", qty: "1", description: "" });
  const [activeGrossEdit, setActiveGrossEdit] = useState<{ id: string; value: string } | null>(null);
  const [pendingSpecs, setPendingSpecs] = useState<PendingTechnicalSpec[]>([]);
  const [specsOpen, setSpecsOpen] = useState(false);
  const [ledRobotOpen, setLedRobotOpen] = useState(false);
  const showOwnerLedRobot = isLedRobotOwner(user?.email, profile?.email);
  const specsSectionRef = useRef<HTMLDetailsElement>(null);

  const versionsQ = useQuoteVersions(savedId, !!savedId);
  const specsQ = useQuoteTechnicalSpecs(savedId ?? quoteId, form.event_id || initialEventId, true);
  const contactsQ = useQuery({ queryKey: ["client_contacts", form.client_id], queryFn: () => listContacts(form.client_id), enabled: !!form.client_id, retry: 0 });
  const fieldNotesQ = useQuery({ queryKey: ["quote_field_notes", quoteId], queryFn: () => fetchQuoteFieldNotes(quoteId as string), enabled: !!quoteId && canEdit, retry: 1, staleTime: 0 });

  useEffect(() => {
    if (!quoteId) return;
    void quoteQ.refetch();
    if (canLoadClients) void clientsQ.refetch();
    if (canLoadEvents) void eventsQ.refetch();
  }, [quoteId]);

  useEffect(() => {
    if (!fieldNotesReady && quoteId && fieldNotesQ.data !== undefined) {
      initialFieldNotesRef.current = fieldNotesQ.data;
      setFieldNotes(fieldNotesQ.data);
      setFieldNotesReady(true);
    }
  }, [fieldNotesQ.data, fieldNotesReady, quoteId]);

  useEffect(() => {
    if (initialized) return;
    if (quoteId) {
      if (quoteQ.isLoading || sectionsQ.isLoading || itemsQ.isLoading || imagesQ.isLoading) return;
      const q = quoteQ.data;
      if (!q) return;
      if (q.event_id && canLoadEvents && eventsQ.isLoading) return;
      if ((q.client_id || q.event_id) && canLoadClients && clientsQ.isLoading) return;

      const linkedEv = q.event_id
        ? (eventsQ.data ?? []).find((e) => e.id === q.event_id) as
            | (typeof eventsQ.data extends (infer U)[] | undefined ? U : never) & {
                event_type?: string | null;
                start_time?: string | null;
                end_time?: string | null;
                warehouse_time?: string | null;
                ready_time?: string | null;
                guests_count?: number | null;
              }
            | undefined
        : undefined;
      const effectiveClientId = q.client_id || linkedEv?.client_id || "";
      const linkedCl = effectiveClientId ? (clientsQ.data ?? []).find((c) => c.id === effectiveClientId) : undefined;

      const resolvedClientName = linkedCl?.name?.trim() || q.client_name;
      const resolvedVenue = linkedEv?.venue?.trim() || q.venue || "";
      const resolvedEventAddress = linkedEv
        ? linkedEv.address?.trim() || q.event_address || ""
        : q.event_address ?? "";
      const resolvedEventDate = linkedEv?.event_date || q.event_date || todayISO();
      const eventType = linkedEv?.event_type?.trim() || "";
      const resolvedSubject = resolveEventDescriptionFromType({
        eventType,
        currentValue: q.subject ?? "",
        manuallyEdited: Boolean(q.subject && eventType && q.subject.trim() !== eventType),
      });

      const rawDbForm: QuoteForm = {
        quote_number: q.quote_number,
        client_id: q.client_id ?? "",
        client_name: q.client_name,
        venue: q.venue ?? "",
        event_address: q.event_address ?? "",
        event_contact_id: q.event_contact_id ?? "",
        event_contact_name: q.event_contact_name ?? "",
        event_contact_phone: q.event_contact_phone ?? "",
        event_type: eventType,
        subject: q.subject ?? "",
        description_manually_edited: Boolean(q.subject && eventType && q.subject.trim() !== eventType),
        event_id: q.event_id ?? "",
        event_date: q.event_date ?? todayISO(),
        start_time: linkedEv?.start_time?.slice(0, 5) ?? "",
        end_time: linkedEv?.end_time?.slice(0, 5) ?? "",
        warehouse_time: linkedEv?.warehouse_time?.slice(0, 5) ?? "",
        ready_time: linkedEv?.ready_time?.slice(0, 5) ?? "",
        guests_count: linkedEv?.guests_count != null ? String(linkedEv.guests_count) : "",
        quote_date: q.issue_date ?? q.quote_date ?? todayISO(),
        valid_until: q.valid_until ?? "",
        status: q.status,
        currency: q.currency ?? "ILS",
        discount_type: q.discount_type === "fixed" ? "amount" : q.discount_type,
        discount_value: String(q.discount_value ?? 0),
        vat_rate: String(q.vat_rate ?? 18),
        notes: q.notes ?? "",
        termsText: quoteTermsText(q),
      };

      const loadedForm: QuoteForm = {
        ...rawDbForm,
        client_id: effectiveClientId,
        client_name: resolvedClientName,
        venue: resolvedVenue,
        event_address: resolvedEventAddress,
        event_date: resolvedEventDate,
        subject: resolvedSubject,
      };

      const loadedSections: SectionDraft[] = (sectionsQ.data ?? []).map((s) => ({
        id: s.id, name: s.name, show_section_totals: s.show_section_totals,
      }));
      const loadedItems: ItemDraft[] = (itemsQ.data ?? []).map((it) => ({
        id: it.id, section_id: it.section_id, name: it.name, description: it.description ?? "",
        qty: String(it.qty ?? 1), unit: it.unit ?? "", unit_price: String(it.unit_price ?? 0), is_optional: it.is_optional,
      }));
      const loadedImages: ImageDraft[] = (imagesQ.data ?? []).map((img) => ({
        id: String(img.id), data_url: img.data_url, mime: img.mime, caption: img.caption ?? "",
      }));

      touchedFieldsRef.current.clear();
      setForm(loadedForm);
      setSections(loadedSections);
      setItems(loadedItems);
      const exp: Record<string, boolean> = {};
      for (const it of loadedItems) if (it.description.trim()) exp[it.id] = true;
      setExpandedDescIds(exp);
      setImages(loadedImages);
      baselineSnapRef.current = makeQuoteSnapshot(rawDbForm, loadedSections, loadedItems, loadedImages);
      setInitialized(true);
      return;
    }

    if (settingsQ.isLoading || quotesQ.isLoading) return;
    if (initialEventId) {
      const existing = (quotesQ.data ?? []).find((it) => it.event_id === initialEventId);
      if (existing) { navigate({ to: "/quotes/$id", params: { id: existing.id }, replace: true }); return; }
    }
    if (initialEventId && (eventsQ.isLoading || eventsQ.isFetching || clientsQ.isLoading || clientsQ.isFetching)) return;
    const s = settingsQ.data;
    const ev = initialEventId
      ? (eventsQ.data ?? []).find((e) => e.id === initialEventId) as
          | (typeof eventsQ.data extends (infer U)[] | undefined ? U : never) & {
              event_type?: string | null;
              start_time?: string | null;
              end_time?: string | null;
              warehouse_time?: string | null;
              ready_time?: string | null;
              guests_count?: number | null;
            }
          | undefined
      : undefined;
    const cl = ev?.client_id ? (clientsQ.data ?? []).find((c) => c.id === ev.client_id) : undefined;
    setEventNotice(initialEventId && !ev ? "האירוע לא נטען — ייתכן שאין הרשאה או שהאירוע נמחק." : null);
    const sid = crypto.randomUUID();
    const evType = ev?.event_type?.trim() ?? "";
    const initForm: QuoteForm = {
      ...emptyForm(),
      quote_number: nextQuoteNumber((quotesQ.data ?? []).map((q) => q.quote_number), s?.quote_number_prefix ?? ""),
      vat_rate: String(s?.default_vat_rate ?? 18),
      notes: s?.default_notes ?? "",
      termsText: s?.default_terms_text ?? DEFAULT_TERMS.join("\n"),
      event_id: ev?.id ?? "",
      event_date: ev?.event_date ?? initialDate ?? todayISO(),
      start_time: ev?.start_time?.slice(0, 5) ?? "",
      end_time: ev?.end_time?.slice(0, 5) ?? "",
      warehouse_time: ev?.warehouse_time?.slice(0, 5) ?? "",
      ready_time: ev?.ready_time?.slice(0, 5) ?? "",
      guests_count: ev?.guests_count != null ? String(ev.guests_count) : "",
      venue: ev?.venue || ev?.title || "",
      event_address: ev?.address?.trim() ?? "",
      event_type: evType,
      subject: evType || ev?.title || "",
      description_manually_edited: false,
      client_id: cl?.id ?? "",
      client_name: cl?.name || ev?.title || "",
      status: isAdmin ? "draft" : "pending_approval",
    };
    const initSections: SectionDraft[] = [{ id: sid, name: "כללי", show_section_totals: true }];
    touchedFieldsRef.current.clear();
    setForm(initForm);
    setSections(initSections);
    setItems([]);
    setImages([]);
    initialFieldNotesRef.current = "";
    baselineSnapRef.current = makeQuoteSnapshot(initForm, initSections, [], []);
    setInitialized(true);
  }, [
    initialized, quoteId, quoteQ.isLoading, quoteQ.data, sectionsQ.isLoading, sectionsQ.data,
    itemsQ.isLoading, itemsQ.data, imagesQ.isLoading, imagesQ.data, settingsQ.isLoading, settingsQ.data,
    quotesQ.isLoading, quotesQ.data, initialDate, initialEventId, eventsQ.isLoading, eventsQ.isFetching,
    eventsQ.data, clientsQ.isLoading, clientsQ.isFetching, clientsQ.data, canLoadClients, canLoadEvents, navigate, isAdmin,
  ]);

  useEffect(() => {
    if (!initialized) return;
    const linkedEv = form.event_id
      ? (eventsQ.data ?? []).find((e) => e.id === form.event_id) as
          | (typeof eventsQ.data extends (infer U)[] | undefined ? U : never) & {
              event_type?: string | null;
              start_time?: string | null;
              end_time?: string | null;
              warehouse_time?: string | null;
              ready_time?: string | null;
              guests_count?: number | null;
            }
          | undefined
      : undefined;
    const effClientId = form.client_id || linkedEv?.client_id || "";
    const linkedCl = effClientId ? (clientsQ.data ?? []).find((c) => c.id === effClientId) : undefined;
    if (!linkedEv && !linkedCl) return;

    setForm((cur) => {
      const touched = touchedFieldsRef.current;
      let changed = false;
      const next = { ...cur };

      if (!touched.has("client_id") && !cur.client_id && effClientId) {
        next.client_id = effClientId;
        changed = true;
      }
      if (linkedCl) {
        const liveClName = linkedCl.name?.trim() || "";
        if (!touched.has("client_name") && liveClName && cur.client_name !== liveClName) {
          next.client_name = liveClName;
          changed = true;
        }
      }
      if (linkedEv) {
        const liveVenue = linkedEv.venue?.trim() || (quoteQ.data?.venue?.trim() ?? "");
        const liveEvAddr = linkedEv.address?.trim() || (quoteQ.data?.event_address?.trim() ?? "");
        const liveEvDate = linkedEv.event_date || quoteQ.data?.event_date || "";
        const liveEvType = linkedEv.event_type?.trim() || "";
        if (!touched.has("venue") && liveVenue && cur.venue !== liveVenue) {
          next.venue = liveVenue;
          changed = true;
        }
        if (!touched.has("event_address") && cur.event_address !== liveEvAddr) {
          next.event_address = liveEvAddr;
          changed = true;
        }
        if (!touched.has("event_date") && liveEvDate && cur.event_date !== liveEvDate) {
          next.event_date = liveEvDate;
          changed = true;
        }
        if (liveEvType && cur.event_type !== liveEvType) {
          next.event_type = liveEvType;
          changed = true;
        }
        if (!cur.description_manually_edited && !touched.has("subject") && liveEvType && cur.subject !== liveEvType) {
          next.subject = liveEvType;
          changed = true;
        }
        if (!touched.has("start_time") && !cur.start_time && linkedEv.start_time) {
          next.start_time = linkedEv.start_time.slice(0, 5);
          changed = true;
        }
        if (!touched.has("end_time") && !cur.end_time && linkedEv.end_time) {
          next.end_time = linkedEv.end_time.slice(0, 5);
          changed = true;
        }
        if (!touched.has("warehouse_time") && !cur.warehouse_time && linkedEv.warehouse_time) {
          next.warehouse_time = linkedEv.warehouse_time.slice(0, 5);
          changed = true;
        }
        if (!touched.has("ready_time") && !cur.ready_time && linkedEv.ready_time) {
          next.ready_time = linkedEv.ready_time.slice(0, 5);
          changed = true;
        }
        if (!touched.has("guests_count") && !cur.guests_count && linkedEv.guests_count != null) {
          next.guests_count = String(linkedEv.guests_count);
          changed = true;
        }
      }
      return changed ? next : cur;
    });
  }, [initialized, clientsQ.data, eventsQ.data, quoteQ.data, form.client_id, form.event_id]);

  useEffect(() => {
    if (!initialized || !quoteId || !quoteQ.data || touchedFieldsRef.current.size > 0) return;
    const q = quoteQ.data;
    const rawDbForm: QuoteForm = {
      ...emptyForm(),
      quote_number: q.quote_number,
      client_id: q.client_id ?? "",
      client_name: q.client_name,
      venue: q.venue ?? "",
      event_address: q.event_address ?? "",
      event_contact_id: q.event_contact_id ?? "",
      event_contact_name: q.event_contact_name ?? "",
      event_contact_phone: q.event_contact_phone ?? "",
      subject: q.subject ?? "",
      event_id: q.event_id ?? "",
      event_date: q.event_date ?? todayISO(),
      quote_date: q.issue_date ?? q.quote_date ?? todayISO(),
      valid_until: q.valid_until ?? "",
      status: q.status,
      currency: q.currency ?? "ILS",
      discount_type: q.discount_type === "fixed" ? "amount" : q.discount_type,
      discount_value: String(q.discount_value ?? 0),
      vat_rate: String(q.vat_rate ?? 18),
      notes: q.notes ?? "",
      termsText: quoteTermsText(q),
    };
    baselineSnapRef.current = makeQuoteSnapshot(rawDbForm, sections, items, images);
  }, [initialized, quoteId, quoteQ.data]);

  const clients = clientsQ.data ?? [];
  const catalog = catalogQ.data ?? [];
  const quotes = quotesQ.data ?? [];
  const copyableQuotes = quotes.filter((it) => it.id !== savedId && it.id !== quoteId);
  const settings = settingsQ.data;
  const vatRateNum = Math.max(0, Number(form.vat_rate) || 0);
  const vatFactor = 1 + vatRateNum / 100;
  const defaultSectionId = sections[0]?.id ?? null;

  const nextSaveStatus = (cur: ExtendedQuoteStatus): ExtendedQuoteStatus => {
    if (!isAdmin) return "pending_approval";
    return cur === "rejected" || cur === "cancelled" ? cur : "approved";
  };

  const totals = computeQuoteTotals(
    items.map((it) => ({
      qty: Number(it.qty) || 0,
      unit_price: isAdmin ? Number(it.unit_price) || 0 : 0,
    })),
    isAdmin ? form.discount_type : "percent",
    isAdmin ? Number(form.discount_value) || 0 : 0,
    vatRateNum,
  );

  function hasUnsavedChanges(): boolean {
    if (!canEdit || !initialized || baselineSnapRef.current === null) return false;
    const hasQuick =
      Boolean(stripBidiMarks(quickDraft.name).trim()) ||
      Boolean(stripBidiMarks(quickDraft.description).trim()) ||
      (isAdmin && Number(quickDraft.unit_price) > 0);
    if (hasQuick) return true;
    if (pendingSpecs.length > 0) return true;
    if (fieldNotesReady && fieldNotes !== initialFieldNotesRef.current) return true;
    return makeQuoteSnapshot(form, sections, items, images) !== baselineSnapRef.current;
  }

  async function ensureEventForAdminPublish(quoteIdToLink: string, grandTotal: number): Promise<string | null> {
    if (!isAdmin) return null;
    if (form.event_id) {
      await db.from("events").update({
        title: form.client_name.trim(),
        event_date: form.event_date || todayISO(),
        start_date: form.event_date || todayISO(),
        end_date: form.event_date || todayISO(),
        venue: form.venue.trim() || null,
        address: form.event_address.trim() || null,
        total_amount: grandTotal,
        notes: form.notes.trim() || null,
      }).eq("id", form.event_id);
      return form.event_id;
    }

    const newEventId = crypto.randomUUID();
    const { error: evErr } = await db.from("events").insert({
      id: newEventId,
      title: form.client_name.trim(),
      client_id: form.client_id || null,
      event_date: form.event_date || todayISO(),
      start_date: form.event_date || todayISO(),
      end_date: form.event_date || todayISO(),
      start_time: form.start_time || null,
      end_time: form.end_time || null,
      warehouse_time: form.warehouse_time || null,
      ready_time: form.ready_time || null,
      guest_count: form.guests_count.trim() === "" ? null : Math.max(0, Number(form.guests_count) || 0),
      venue: form.venue.trim() || null,
      address: form.event_address.trim() || null,
      status: "ממתין לסגירה",
      total_amount: grandTotal,
      notes: form.notes.trim() || null,
    });
    if (evErr) {
      toast.warning("ההצעה נשמרה, אך יצירת האירוע בבנק האירועים נכשלה");
      return null;
    }
    setForm((cur) => ({ ...cur, event_id: newEventId }));
    return newEventId;
  }

  async function performSave(
    requestedStatus: ExtendedQuoteStatus,
    opts: { navigateToPrint: boolean; silentAutoSave?: boolean },
  ): Promise<boolean> {
    setError(null);
    if (!form.quote_number.trim()) {
      const msg = "נא להזין מספר הצעה לפני השמירה.";
      setError(msg);
      if (opts.silentAutoSave) toast.error(msg);
      return false;
    }
    if (!form.client_name.trim()) {
      const msg = "נא להזין שם לקוח לפני השמירה.";
      setError(msg);
      if (opts.silentAutoSave) toast.error(msg);
      return false;
    }

    const effectiveStatus: ExtendedQuoteStatus = isAdmin ? requestedStatus : "pending_approval";

    let effItems = items;
    if (stripBidiMarks(quickDraft.name).trim() || (isAdmin && Number(quickDraft.unit_price) > 0)) {
      effItems = [...items, {
        id: crypto.randomUUID(), section_id: defaultSectionId,
        name: stripBidiMarks(quickDraft.name).trim(), description: stripBidiMarks(quickDraft.description).trim(),
        qty: quickDraft.qty.trim() || "1", unit: "",
        unit_price: isAdmin ? quickDraft.unit_price.trim() || "0" : "0",
        is_optional: false,
      }];
      setItems(effItems);
      setQuickDraft({ name: "", unit_price: "", qty: "1", description: "" });
    }

    const effTotals = computeQuoteTotals(
      effItems.map((it) => ({
        qty: Number(it.qty) || 0,
        unit_price: isAdmin ? Number(it.unit_price) || 0 : 0,
      })),
      isAdmin ? form.discount_type : "percent",
      isAdmin ? Number(form.discount_value) || 0 : 0,
      vatRateNum,
    );

    setSaving(true);
    const id = savedId ?? crypto.randomUUID();

    let linkedEventId = form.event_id || null;
    if (isAdmin && effectiveStatus === "approved" && !opts.silentAutoSave) {
      linkedEventId = await ensureEventForAdminPublish(id, effTotals.grandTotal);
    }

    const nextFormSnapshot: QuoteForm = { ...form, status: effectiveStatus, event_id: linkedEventId ?? "" };
    const res = await saveQuote({
      quote: {
        id,
        quote_number: form.quote_number.trim(),
        client_id: form.client_id || null,
        client_name: form.client_name.trim(),
        client_address: null,
        venue: form.venue.trim() || null,
        event_address: form.event_address.trim() || null,
        event_contact_id: form.event_contact_id || null,
        event_contact_name: form.event_contact_name.trim() || null,
        event_contact_phone: form.event_contact_phone.trim() || null,
        subject: form.subject.trim() || null,
        event_id: isAdmin ? linkedEventId : null,
        event_date: form.event_date || null,
        quote_date: form.quote_date || todayISO(),
        issue_date: form.quote_date || todayISO(),
        valid_until: form.valid_until || null,
        print_date: todayISO(),
        currency: form.currency || "ILS",
        status: effectiveStatus as QuoteStatus,
        discount_type: isAdmin ? form.discount_type : "percent",
        discount_value: isAdmin ? Number(form.discount_value) || 0 : 0,
        vat_rate: vatRateNum,
        notes: form.notes.trim() || null,
        terms: form.termsText.split("\n").map((t) => t.trim()).filter(Boolean),
        terms_text: form.termsText.trim() || null,
        subtotal: effTotals.subtotal,
        discount_amount: effTotals.discountAmount,
        total_before_vat: effTotals.afterDiscount,
        vat_amount: effTotals.vatAmount,
        grand_total: effTotals.grandTotal,
      },
      sections: sections.map((s, idx) => ({ id: s.id, name: s.name.trim() || "סעיף", sort_order: idx, show_section_totals: s.show_section_totals })),
      items: effItems.map((it, idx) => {
        const priceNum = isAdmin ? Number(it.unit_price) || 0 : 0;
        const qtyNum = Number(it.qty) || 0;
        return {
          id: it.id, section_id: it.section_id, sort_order: idx, name: it.name.trim() || "פריט",
          description: it.description.trim() || null, qty: qtyNum, quantity: qtyNum,
          unit: it.unit.trim() || null, unit_price: priceNum,
          line_total: lineTotal({ qty: qtyNum, unit_price: priceNum }), is_optional: it.is_optional,
        };
      }),
      images: images.map((img, idx) => ({ position: idx, mime: img.mime, data_url: img.data_url, caption: img.caption.trim() || null })),
      ...(fieldNotesReady ? { fieldNotes } : {}),
    });

    if (!res.ok) {
      setSaving(false);
      if (res.error === "event_has_quote" && res.existingId) {
        toast.error("לאירוע זה כבר קיימת הצעת מחיר — נפתחת ההצעה הקיימת");
        if (opts.navigateToPrint) {
          navigate({ to: "/quotes/$id", params: { id: res.existingId }, replace: true });
        }
        return false;
      }
      setError(res.message);
      if (opts.silentAutoSave) toast.error(res.message);
      return false;
    }

    if (isAdmin && linkedEventId) {
      const syncRes = await syncQuoteDetailsToEventAndDispatch({
        eventId: linkedEventId,
        quoteId: id,
        eventDescription: form.subject.trim() || form.event_type.trim() || form.venue.trim(),
        startTime: form.start_time || null,
        endTime: form.end_time || null,
        warehouseTime: form.warehouse_time || null,
        readyTime: form.ready_time || null,
        venue: form.venue || null,
        address: form.event_address || null,
        status: QUOTE_EVENT_STATUS_LABELS[effectiveStatus] ?? effectiveStatus,
        guestsCount: form.guests_count.trim() === "" ? null : Math.max(0, Number(form.guests_count) || 0),
      });
      if (!syncRes.ok) {
        toast.warning(syncRes.error || "ההצעה נשמרה, אך סנכרון הזמנים ללוח התפעול נכשל");
      }
    }

    setSaving(false);
    if (!savedId) setSavedId(id);
    setForm(nextFormSnapshot);
    touchedFieldsRef.current.clear();
    if (pendingSpecs.length > 0) {
      await flushPendingQuoteSpecs({
        quoteId: id,
        eventId: isAdmin ? linkedEventId : null,
        pendingSpecs,
        userId: user?.id ?? null,
        userName: profile?.full_name ?? null,
      });
      setPendingSpecs([]);
    }
    baselineSnapRef.current = makeQuoteSnapshot(nextFormSnapshot, sections, effItems, images);
    if (fieldNotesReady) initialFieldNotesRef.current = fieldNotes;

    notifyDataChanged("all");
    for (const k of [["quotes"], ["quote", id], ["quote_sections", id], ["quote_items", id], ["quote_images", id], ["quote_versions", id], ["quote_field_notes", id], ["technical_specs"], ["events"], ["dispatch_tasks"], ["clients"], ["event_report"]]) {
      void qc.invalidateQueries({ queryKey: k });
    }

    if (opts.silentAutoSave) {
      toast.success("השינויים בהצעה נשמרו אוטומטית");
    } else if (!isAdmin) {
      toast.success("הצעת המחיר נשלחה למנהל לאישור והוספת תמחור");
      navigate({ to: "/quotes" });
      return true;
    } else {
      toast.success(savedId ? "ההצעה עודכנה ופורסמה לבנק האירועים" : "ההצעה נשמרה ונוספה לבנק האירועים");
    }

    if (opts.navigateToPrint) {
      navigate({ to: "/quotes/$id/print", params: { id } });
    }
    return true;
  }

  useRegisterBeforeBack(async () => {
    if (saving) return { status: "blocked" };
    if (!hasUnsavedChanges()) return { status: "clean" };
    const ok = await performSave(nextSaveStatus(form.status), {
      navigateToPrint: false,
      silentAutoSave: true,
    });
    return ok ? { status: "saved" } : { status: "blocked" };
  });

  function formatGrossInputFromNet(netStr: string): string {
    if (netStr.trim() === "") return "";
    const n = Number(netStr);
    if (!Number.isFinite(n)) return "";
    const gross = Math.round(n * vatFactor * 100) / 100;
    return Number.isInteger(gross) ? String(gross) : gross.toFixed(2);
  }

  function updateItemFromGross(id: string, rawVal: string) {
    setActiveGrossEdit({ id, value: rawVal });
    const trimmed = rawVal.trim();
    if (trimmed === "") {
      updateItem(id, { unit_price: "" });
      return;
    }
    const g = Number(trimmed);
    if (!Number.isFinite(g)) return;
    if (vatFactor <= 0) {
      updateItem(id, { unit_price: trimmed });
      return;
    }
    const rawNet = g / vatFactor;
    const twoDec = Math.round(rawNet * 100) / 100;
    const netNum = Math.abs(Math.round(twoDec * vatFactor * 100) / 100 - Math.round(g * 100) / 100) < 0.005
      ? twoDec
      : Math.round(rawNet * 10000) / 10000;
    updateItem(id, { unit_price: String(netNum) });
  }

  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    return q ? catalog.filter((it) => `${it.name} ${it.section ?? ""} ${it.description ?? ""}`.toLowerCase().includes(q)) : catalog;
  }, [catalog, catalogSearch]);

  if (!canEdit) return <NoAccess moduleLabel="מודול הצעות המחיר" />;
  if (quoteId && (quoteQ.isLoading || sectionsQ.isLoading || itemsQ.isLoading)) return <PageSkeleton />;
  if (!quoteId && (settingsQ.isLoading || quotesQ.isLoading)) return <PageSkeleton />;
  if (settingsQ.error) return <ErrorState message="לא הצלחנו לטעון את פרטי החברה. נסה שוב." onRetry={() => settingsQ.refetch()} />;
  if (quotesQ.error) return <ErrorState message="לא הצלחנו לטעון את מספרי ההצעות. נסה שוב." onRetry={() => quotesQ.refetch()} />;
  if (quoteId && (quoteQ.error || sectionsQ.error || itemsQ.error)) {
    return <ErrorState message="לא הצלחנו לטעון את ההצעה. נסה שוב." onRetry={() => { quoteQ.refetch(); sectionsQ.refetch(); itemsQ.refetch(); }} />;
  }
  if (quoteId && !quoteQ.isLoading && !quoteQ.data) return <ErrorState message="ההצעה לא נמצאה." onRetry={() => quoteQ.refetch()} />;
  if (!initialized) return <PageSkeleton />;

  const contacts: ClientContact[] = contactsQ.data ?? [];
  const updateForm = (patch: Partial<QuoteForm>) => {
    for (const k of Object.keys(patch) as Array<keyof QuoteForm>) {
      touchedFieldsRef.current.add(k);
    }
    setForm((cur) => ({ ...cur, ...patch }));
  };
  const updateItem = (id: string, patch: Partial<ItemDraft>) => setItems((cur) => cur.map((it) => (it.id === id ? { ...it, ...patch } : it)));

  function onClientChange(id: string) {
    const cl = clients.find((it) => it.id === id);
    touchedFieldsRef.current.add("client_id");
    touchedFieldsRef.current.add("client_name");
    setForm((cur) => ({
      ...cur,
      event_contact_id: cur.client_id === id ? cur.event_contact_id : "",
      event_contact_name: cur.client_id === id ? cur.event_contact_name : "",
      event_contact_phone: cur.client_id === id ? cur.event_contact_phone : "",
      client_id: id,
      client_name: cl ? cl.name : cur.client_name,
    }));
  }

  async function onImageFiles(files: FileList | null) {
    if (!files?.length) return;
    setImageError(null);
    const rem = MAX_QUOTE_IMAGES - images.length;
    if (rem <= 0) { setImageError(`אפשר להוסיף עד ${MAX_QUOTE_IMAGES} תמונות להצעה`); return; }
    if (files.length > rem) setImageError(`אפשר להוסיף עד ${MAX_QUOTE_IMAGES} תמונות להצעה — נוספו ${rem}`);
    setImageBusy(true);
    const next: ImageDraft[] = [];
    for (const f of Array.from(files).slice(0, rem)) {
      const res = await compressQuoteImage(f);
      if ("error" in res) { setImageError(res.error); continue; }
      next.push({ id: crypto.randomUUID(), data_url: res.dataUrl, mime: res.mime, caption: "" });
    }
    setImages((cur) => [...cur, ...next].slice(0, MAX_QUOTE_IMAGES));
    setImageBusy(false);
  }

  function moveInList<T extends { id: string }>(setter: React.Dispatch<React.SetStateAction<T[]>>, id: string, dir: -1 | 1) {
    setter((cur) => {
      const i = cur.findIndex((x) => x.id === id);
      const t = i + dir;
      if (i === -1 || t < 0 || t >= cur.length) return cur;
      const copy = [...cur];
      [copy[i], copy[t]] = [copy[t], copy[i]];
      return copy;
    });
  }

  async function applyCopy(sourceId: string) {
    const src = quotes.find((it) => it.id === sourceId);
    if (!src) return;
    setCopyBusy(true);
    const [secRes, itmRes] = await Promise.all([
      db.from<QuoteSection[]>("quote_sections").select("*").eq("quote_id", sourceId).order("sort_order", { ascending: true }),
      db.from<QuoteItem[]>("quote_items").select("*").eq("quote_id", sourceId).order("sort_order", { ascending: true }),
    ]);
    setCopyBusy(false);
    if (secRes.error || itmRes.error) { toast.error("לא הצלחנו לטעון את ההצעה להעתקה"); return; }
    const secMap = new Map<string, string>();
    const nextSec: SectionDraft[] = (secRes.data ?? []).map((s) => {
      const id = crypto.randomUUID();
      secMap.set(s.id, id);
      return { id, name: s.name, show_section_totals: s.show_section_totals };
    });
    let fb = nextSec[0]?.id ?? null;
    if (!fb) { fb = crypto.randomUUID(); nextSec.push({ id: fb, name: "כללי", show_section_totals: true }); }
    const nextItm: ItemDraft[] = (itmRes.data ?? []).map((it) => ({
      id: crypto.randomUUID(), section_id: it.section_id ? secMap.get(it.section_id) ?? fb : fb,
      name: it.name, description: it.description ?? "", qty: String(it.qty ?? 1),
      unit: it.unit ?? "", unit_price: isAdmin ? String(it.unit_price ?? 0) : "0", is_optional: it.is_optional,
    }));
    const exp: Record<string, boolean> = {};
    for (const it of nextItm) if (it.description.trim()) exp[it.id] = true;
    setExpandedDescIds(exp);
    setSections(nextSec);
    setItems(nextItm);
    setCopySourceId("");
    setCopyPickerValue("");
    setCopyBarOpen(false);
    toast.success(`הפריטים הועתקו מההצעה ${src.quote_number}`);
  }

  function requestCopy() {
    if (!copySourceId) return;
    if (items.some((it) => it.name.trim() || Number(it.unit_price) > 0)) {
      setPendingCopyId(copySourceId);
      setCopyConfirmOpen(true);
      return;
    }
    void applyCopy(copySourceId);
  }

  function commitQuickDraft() {
    const cleanName = stripBidiMarks(quickDraft.name).trim();
    if (!cleanName && !(isAdmin && Number(quickDraft.unit_price) > 0)) { quickNameRef.current?.focus(); return; }
    const newId = crypto.randomUUID();
    const cleanDesc = stripBidiMarks(quickDraft.description).trim();
    setItems((cur) => [...cur, {
      id: newId, section_id: defaultSectionId, name: cleanName, description: cleanDesc,
      qty: quickDraft.qty.trim() || "1", unit: "", unit_price: isAdmin ? quickDraft.unit_price.trim() || "0" : "0", is_optional: false,
    }]);
    if (cleanDesc) setExpandedDescIds((prev) => ({ ...prev, [newId]: true }));
    setQuickDraft({ name: "", unit_price: "", qty: "1", description: "" });
    requestAnimationFrame(() => quickNameRef.current?.focus());
  }

  function onQuickKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") { e.preventDefault(); commitQuickDraft(); }
  }

  function insertCatalogItem(item: PriceCatalogItem) {
    const newId = crypto.randomUUID();
    const desc = item.description ?? "";
    setItems((cur) => [...cur, {
      id: newId, section_id: defaultSectionId, name: item.name, description: desc,
      qty: "1", unit: item.unit ?? "", unit_price: isAdmin ? String(item.default_price ?? 0) : "0", is_optional: false,
    }]);
    if (desc.trim()) setExpandedDescIds((prev) => ({ ...prev, [newId]: true }));
    setCatalogOpen(false);
    setCatalogSearch("");
    toast.success("הפריט נוסף להצעה");
  }

  async function addContact() {
    const fullName = newContact.full_name.trim();
    if (!fullName) { toast.error("נא להזין שם איש קשר"); return; }
    if (!form.client_id) {
      updateForm({ event_contact_id: "", event_contact_name: fullName, event_contact_phone: newContact.phone.trim() });
      setContactDialogOpen(false);
      setNewContact({ full_name: "", phone: "", role: "", email: "" });
      return;
    }
    setContactSaving(true);
    const id = crypto.randomUUID();
    const { error: insErr } = await db.from("client_contacts").insert({
      id, client_id: form.client_id, full_name: fullName, phone: newContact.phone.trim() || null,
      role: newContact.role.trim() || null, email: newContact.email.trim() || null, sort_order: contacts.length,
    });
    setContactSaving(false);
    if (insErr) {
      updateForm({ event_contact_id: "", event_contact_name: fullName, event_contact_phone: newContact.phone.trim() });
      toast.error("לא ניתן היה לשמור את איש הקשר ברשימת הלקוח — הוא נשמר בהצעה זו בלבד");
    } else {
      await qc.invalidateQueries({ queryKey: ["client_contacts", form.client_id] });
      updateForm({ event_contact_id: id, event_contact_name: fullName, event_contact_phone: newContact.phone.trim() });
      toast.success("איש הקשר נוסף לרשימת הלקוח");
    }
    setContactDialogOpen(false);
    setNewContact({ full_name: "", phone: "", role: "", email: "" });
  }

  async function save(status: ExtendedQuoteStatus) {
    await performSave(status, { navigateToPrint: isAdmin, silentAutoSave: false });
  }

  async function duplicateCurrent() {
    if (!savedId) return;
    setSaving(true);
    const newId = crypto.randomUUID();
    const newNumber = nextQuoteNumber(quotes.map((q) => q.quote_number), settings?.quote_number_prefix ?? "");
    const { error: qErr } = await db.from("quotes").insert({
      id: newId, quote_number: newNumber, client_id: form.client_id || null, client_name: form.client_name.trim(),
      client_address: null, venue: form.venue.trim() || null,
      event_address: form.event_address.trim() || null, event_contact_id: form.event_contact_id || null,
      event_contact_name: form.event_contact_name.trim() || null, event_contact_phone: form.event_contact_phone.trim() || null,
      subject: form.subject.trim() || null, event_id: null, event_date: form.event_date || null,
      quote_date: todayISO(), issue_date: todayISO(), valid_until: form.valid_until || null, print_date: todayISO(),
      currency: form.currency || "ILS", status: isAdmin ? "draft" : "pending_approval",
      discount_type: form.discount_type,
      discount_value: isAdmin ? Number(form.discount_value) || 0 : 0, vat_rate: vatRateNum,
      notes: form.notes.trim() || null, terms: form.termsText.split("\n").map((t) => t.trim()).filter(Boolean),
      terms_text: form.termsText.trim() || null, subtotal: totals.subtotal, discount_amount: totals.discountAmount,
      total_before_vat: totals.afterDiscount, vat_amount: totals.vatAmount, grand_total: totals.grandTotal,
      created_by: user?.id ?? null,
    });
    if (qErr) { setSaving(false); toast.error("לא הצלחנו לשכפל את ההצעה"); return; }
    const secMap = new Map<string, string>();
    const newSec = sections.map((s, idx) => {
      const sid = crypto.randomUUID();
      secMap.set(s.id, sid);
      return { id: sid, quote_id: newId, name: s.name, sort_order: idx, show_section_totals: s.show_section_totals };
    });
    if (newSec.length) {
      const { error: sErr } = await db.from("quote_sections").insert(newSec);
      if (sErr) { setSaving(false); toast.error("לא הצלחנו לשכפל את ההצעה"); return; }
    }
    const newItm = items.map((it, idx) => ({
      id: crypto.randomUUID(), quote_id: newId, section_id: it.section_id ? secMap.get(it.section_id) ?? null : null,
      sort_order: idx, name: it.name, description: it.description, qty: Number(it.qty) || 0, quantity: Number(it.qty) || 0,
      unit: it.unit, unit_price: isAdmin ? Number(it.unit_price) || 0 : 0,
      line_total: lineTotal({ qty: Number(it.qty) || 0, unit_price: isAdmin ? Number(it.unit_price) || 0 : 0 }), is_optional: it.is_optional,
    }));
    if (newItm.length) {
      const { error: iErr } = await db.from("quote_items").insert(newItm);
      if (iErr) { setSaving(false); toast.error("לא הצלחנו לשכפל את ההצעה"); return; }
    }
    setSaving(false);
    toast.success("ההצעה שוכפלה כהצעה עצמאית ללא שיוך לאירוע");
    qc.invalidateQueries({ queryKey: ["quotes"] });
    baselineSnapRef.current = null;
    navigate({ to: "/quotes/$id", params: { id: newId } });
  }

  async function confirmRestore() {
    if (!restoreTarget || !savedId) return;
    setRestoring(true);
    const res = await restoreQuoteVersion(savedId, restoreTarget.id);
    if (!res.ok) { setRestoring(false); toast.error(res.message); return; }
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["quote", savedId] }),
      qc.invalidateQueries({ queryKey: ["quote_sections", savedId] }),
      qc.invalidateQueries({ queryKey: ["quote_items", savedId] }),
      qc.invalidateQueries({ queryKey: ["quote_versions", savedId] }),
    ]);
    setRestoring(false);
    setRestoreTarget(null);
    setPreviewVersion(null);
    setVersionsOpen(false);
    baselineSnapRef.current = null;
    setInitialized(false);
    toast.success("הגרסה שוחזרה — המצב הקודם נשמר כגרסה חדשה");
  }

  return (
    <div className="space-y-3">
      <PageHeader
        title={quoteId ? "עריכת הצעת מחיר" : "הצעת מחיר חדשה"}
        description={isAdmin ? "לקוח, אירוע, פריטים ומחירים" : "לקוח, אירוע ומפרט פריטים (תמחור ואישור ע״י מנהל)"}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {savedId ? <Button type="button" variant="outline" size="sm" className="h-9" onClick={() => setVersionsOpen(true)}><History className="size-4" /> גרסאות</Button> : null}
            {savedId ? <Button type="button" variant="outline" size="sm" className="h-9" onClick={duplicateCurrent} disabled={saving || quotesQ.isLoading}><Copy className="size-4" /> שכפול</Button> : null}
            <Button type="button" size="sm" className="h-9 px-4" onClick={() => void save(nextSaveStatus(form.status))} disabled={saving}>
              {isAdmin ? <Save className="size-4" /> : <Send className="size-4" />}
              {saving ? "שומר…" : isAdmin ? "פרסם ושמור לבנק האירועים" : "שלח לאישור ותמחור מנהל"}
            </Button>
          </div>
        }
      />

      {error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
      {eventNotice ? <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">{eventNotice}</p> : null}
      {!isAdmin ? (
        <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
          ההצעה תישלח למנהל בסטטוס „ממתין לאישור מנהל” ללא תמחור מצדך; לאחר הוספת סכום ואישור המנהל היא תתווסף לבנק האירועים.
        </p>
      ) : null}

      <TechnicalSpecsAlertBanner
        specs={specsQ.data ?? []}
        pendingSpecs={pendingSpecs}
        context="quote"
        onJumpToManage={() => {
          setSpecsOpen(true);
          if (specsSectionRef.current) {
            specsSectionRef.current.open = true;
            specsSectionRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
          }
        }}
      />

      <div className="rounded-xl border border-border bg-card p-3 shadow-xs">
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-12">
          <div className="lg:col-span-2">
            <label htmlFor="quote-number" className="mb-1 block text-[11px] font-medium text-muted-foreground">מס׳ הצעה</label>
            <Input id="quote-number" value={form.quote_number} onChange={(e) => updateForm({ quote_number: e.target.value })} dir="ltr" className="num h-9 text-center text-sm font-bold" />
          </div>
          <div className="lg:col-span-3">
            <label htmlFor="quote-client" className="mb-1 block text-[11px] font-medium text-muted-foreground">בחירה מרשימת לקוחות</label>
            <ClientPicker id="quote-client" clients={clients} value={form.client_id} onChange={onClientChange} emptyLabel={clientPickerCopy.manual} />
          </div>
          <div className="lg:col-span-3">
            <label htmlFor="quote-client-name" className="mb-1 block text-[11px] font-medium text-muted-foreground">שם לקוח *</label>
            <Input id="quote-client-name" value={form.client_name} onChange={(e) => updateForm({ client_name: e.target.value })} placeholder="שם הלקוח בהצעה" className="h-9 text-sm" />
          </div>
          <div className="lg:col-span-2">
            <label htmlFor="quote-date" className="mb-1 block text-[11px] font-medium text-muted-foreground">תאריך הצעה</label>
            <Input id="quote-date" type="date" value={form.quote_date} onChange={(e) => updateForm({ quote_date: e.target.value })} className="h-9 text-sm" />
          </div>
          <div className="lg:col-span-2">
            <label htmlFor="quote-valid-until" className="mb-1 block text-[11px] font-medium text-muted-foreground">תוקף הצעה</label>
            <Input id="quote-valid-until" type="date" value={form.valid_until} onChange={(e) => updateForm({ valid_until: e.target.value })} className="h-9 text-sm" />
          </div>
        </div>

        <div className="mt-2.5 grid gap-2.5 border-t border-border/60 pt-2.5 sm:grid-cols-2 lg:grid-cols-12">
          <div className="lg:col-span-3">
            <label htmlFor="quote-venue" className="mb-1 block text-[11px] font-medium text-muted-foreground">מקום האירוע</label>
            <Input id="quote-venue" value={form.venue} onChange={(e) => updateForm({ venue: e.target.value })} placeholder="אולם / מיקום" className="h-9 text-sm" />
          </div>
          <div className="lg:col-span-2">
            <label htmlFor="quote-event-date" className="mb-1 block text-[11px] font-medium text-muted-foreground">תאריך האירוע</label>
            <Input id="quote-event-date" type="date" value={form.event_date} onChange={(e) => updateForm({ event_date: e.target.value })} className="h-9 text-sm" />
          </div>
          <div className="lg:col-span-3">
            <label htmlFor="quote-event-address" className="mb-1 block text-[11px] font-medium text-muted-foreground">כתובת האירוע</label>
            <Input id="quote-event-address" value={form.event_address} onChange={(e) => updateForm({ event_address: e.target.value })} placeholder="עיר / רחוב" className="h-9 text-sm" />
          </div>
          <div className="lg:col-span-2">
            <div className="mb-1 flex items-center justify-between gap-1">
              <label htmlFor="quote-contact-name" className="text-[11px] font-medium text-muted-foreground">איש קשר בשטח</label>
              <button type="button" onClick={() => setContactDialogOpen(true)} className="inline-flex items-center gap-0.5 text-[11px] font-medium text-primary hover:underline">
                <UserPlus className="size-3" /> חדש
              </button>
            </div>
            {form.client_id && contacts.length > 0 ? (
              <div className="space-y-1">
                <SearchPicker
                  id="quote-contact-picker"
                  options={contacts.map((c) => ({ id: c.id, label: c.full_name, sub: [c.role, c.phone].filter(Boolean).join(" · ") || null, search: c.email ?? "" }))}
                  value={form.event_contact_id}
                  onChange={(cid) => {
                    const c = contacts.find((x) => x.id === cid);
                    if (!c) updateForm({ event_contact_id: "" });
                    else updateForm({ event_contact_id: c.id, event_contact_name: c.full_name, event_contact_phone: c.phone ?? "" });
                  }}
                  placeholder={form.event_contact_name || "בחר או הקלד איש קשר"}
                  emptyText="אין אנשי קשר תואמים"
                  ariaLabel="בחירת איש קשר מרשימת הלקוח"
                  displayValue={form.event_contact_id ? form.event_contact_name : ""}
                />
                {!form.event_contact_id ? (
                  <Input id="quote-contact-name" value={form.event_contact_name} onChange={(e) => updateForm({ event_contact_name: e.target.value, event_contact_id: "" })} placeholder="או הקלד שם ידנית" className="h-8 text-xs" />
                ) : null}
              </div>
            ) : (
              <Input id="quote-contact-name" value={form.event_contact_name} onChange={(e) => updateForm({ event_contact_name: e.target.value, event_contact_id: "" })} placeholder="שם איש קשר" className="h-9 text-sm" />
            )}
          </div>
          <div className="lg:col-span-2">
            <label htmlFor="quote-contact-phone" className="mb-1 block text-[11px] font-medium text-muted-foreground">טלפון איש קשר</label>
            <Input id="quote-contact-phone" type="tel" dir="ltr" inputMode="tel" value={form.event_contact_phone} onChange={(e) => updateForm({ event_contact_phone: e.target.value })} placeholder="050-0000000" className="h-9 text-start text-sm" />
          </div>
        </div>

        <div className="mt-2.5 grid gap-2.5 border-t border-border/60 pt-2.5 sm:grid-cols-3 lg:grid-cols-5">
          <div>
            <label htmlFor="quote-start-time" className="mb-1 block text-[11px] font-medium text-muted-foreground">שעת התחלה</label>
            <Input id="quote-start-time" type="time" value={form.start_time} onChange={(e) => updateForm({ start_time: e.target.value })} className="h-9 text-sm" />
          </div>
          <div>
            <label htmlFor="quote-end-time" className="mb-1 block text-[11px] font-medium text-muted-foreground">שעת סיום</label>
            <Input id="quote-end-time" type="time" value={form.end_time} onChange={(e) => updateForm({ end_time: e.target.value })} className="h-9 text-sm" />
          </div>
          <div>
            <label htmlFor="quote-warehouse-time" className="mb-1 block text-[11px] font-medium text-muted-foreground">שעת הגעה למחסן</label>
            <Input id="quote-warehouse-time" type="time" value={form.warehouse_time} onChange={(e) => updateForm({ warehouse_time: e.target.value })} className="h-9 text-sm" />
          </div>
          <div>
            <label htmlFor="quote-ready-time" className="mb-1 block text-[11px] font-medium text-muted-foreground">שעת מוכנות האירוע</label>
            <Input id="quote-ready-time" type="time" value={form.ready_time} onChange={(e) => updateForm({ ready_time: e.target.value })} className="h-9 text-sm" />
          </div>
          <div>
            <label htmlFor="quote-guests-count" className="mb-1 block text-[11px] font-medium text-muted-foreground">מספר משתתפים</label>
            <Input id="quote-guests-count" type="number" min="0" value={form.guests_count} onChange={(e) => updateForm({ guests_count: e.target.value })} placeholder="0" className="h-9 text-sm" />
          </div>
        </div>

        <details className="mt-2 border-t border-border/50 pt-2" open={Boolean(form.subject.trim())}>
          <summary className="cursor-pointer select-none text-xs font-medium text-muted-foreground hover:text-foreground">פרטים נוספים (תיאור הארוע וסטטוס)</summary>
          <div className="mt-2 grid gap-2.5 sm:grid-cols-2">
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <label htmlFor="quote-subject" className="text-[11px] font-medium text-muted-foreground">תיאור הארוע</label>
                {form.description_manually_edited && form.event_type ? (
                  <button
                    type="button"
                    onClick={() => updateForm({ subject: form.event_type, description_manually_edited: false })}
                    className="text-[11px] font-bold text-indigo-700 hover:underline"
                  >
                    החזר לסוג האירוע ({form.event_type})
                  </button>
                ) : null}
              </div>
              <Input
                id="quote-subject"
                value={form.subject}
                onChange={(e) => updateForm({ subject: e.target.value, description_manually_edited: true })}
                placeholder={form.event_type || "תיאור הארוע"}
                className="h-9 text-sm"
              />
            </div>
            <div>
              <label htmlFor="quote-status" className="mb-1 block text-[11px] font-medium text-muted-foreground">סטטוס</label>
              {isAdmin ? (
                <Select
                  id="quote-status"
                  value={form.status}
                  onChange={(e) => updateForm({ status: e.target.value as ExtendedQuoteStatus })}
                  className="h-9 text-sm"
                >
                  {QUOTE_EVENT_STATUS_OPTIONS.map((st) => (
                    <option key={st} value={st}>
                      {QUOTE_EVENT_STATUS_LABELS[st] ?? st}
                    </option>
                  ))}
                </Select>
              ) : (
                <div id="quote-status" className="flex h-9 items-center rounded-md border border-amber-200 bg-amber-50 px-3 text-xs font-bold text-amber-900">
                  ממתין לאישור מנהל
                </div>
              )}
            </div>
          </div>
        </details>
      </div>

      <div className="rounded-xl border border-border bg-card shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2.5">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-bold text-foreground">פריטים בהצעה</h2>
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground">{items.length} שורות</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {showOwnerLedRobot ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 border-indigo-300 bg-indigo-50/80 text-xs font-semibold text-indigo-900 hover:bg-indigo-100"
                onClick={() => setLedRobotOpen(true)}
                title="חשוף לחשבון הבעלים בלבד"
              >
                <Cpu className="size-3.5 text-indigo-700" /> רובוט סקיצות לדים (ניסוי)
              </Button>
            ) : null}
            <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={() => { setCatalogSearch(""); setCatalogOpen(true); }}>
              <BookOpen className="size-3.5" /> בחר מהמחירון
            </Button>
            <Button type="button" variant={copyBarOpen ? "secondary" : "outline"} size="sm" className="h-8 text-xs" onClick={() => setCopyBarOpen((v) => !v)}>
              <Copy className="size-3.5" /> העתקה מהצעה קיימת
            </Button>
            <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={() => setItems((cur) => [...cur, { id: crypto.randomUUID(), section_id: defaultSectionId, name: "", description: "", qty: "1", unit: "", unit_price: "0", is_optional: false }])}>
              <Plus className="size-3.5" /> שורה ריקה
            </Button>
          </div>
        </div>

        {copyBarOpen ? (
          <div className="border-b border-border bg-muted/30 px-3 py-2.5">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <SearchPicker
                  id="quote-copy-source"
                  options={copyableQuotes.map((it) => ({
                    id: it.id, label: `${it.quote_number} · ${it.client_name}`,
                    sub: `${it.event_date ? dateShort(it.event_date) : "—"}${isAdmin ? ` · ${money0(it.grand_total)}` : ""}${it.venue ? ` · ${it.venue}` : ""}`,
                    search: [it.subject, it.venue].filter(Boolean).join(" "),
                  }))}
                  value={copyPickerValue}
                  onChange={(id) => { setCopyPickerValue(id); setCopySourceId(id); }}
                  placeholder="חיפוש הצעה להעתקה לפי מספר, לקוח או מקום…"
                  emptyText="לא נמצאו הצעות"
                  ariaLabel="בחירת הצעה להעתקה"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <Button type="button" size="sm" className="h-9" disabled={!copySourceId || copyBusy} onClick={requestCopy}>
                  <Copy className="size-3.5" /> {copyBusy ? "מעתיק…" : "העתק פריטים"}
                </Button>
                <Button type="button" variant="ghost" size="icon" className="size-8" onClick={() => setCopyBarOpen(false)} aria-label="סגירת העתקה"><X className="size-4" /></Button>
              </div>
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">מועתקים הפריטים בלבד — פרטי הלקוח והאירוע למעלה אינם משתנים.</p>
          </div>
        ) : null}

        <div className="border-b border-indigo-200/70 bg-indigo-50/40 px-3 py-2">
          <div className="grid gap-2 sm:grid-cols-12 sm:items-center">
            <div className={isAdmin ? "sm:col-span-5" : "sm:col-span-6"}>
              <Input ref={quickNameRef} value={isolateLtrText(quickDraft.name)} onChange={(e) => setQuickDraft((d) => ({ ...d, name: stripBidiMarks(e.target.value) }))} onKeyDown={onQuickKeyDown} placeholder="הוספה מהירה: הקלד שם פריט ולחץ Enter…" className="h-9 bg-background text-sm" aria-label="שם פריט להוספה מהירה" />
            </div>
            <div className={isAdmin ? "sm:col-span-3" : "sm:col-span-4"}>
              <Input value={isolateLtrText(quickDraft.description)} onChange={(e) => setQuickDraft((d) => ({ ...d, description: stripBidiMarks(e.target.value) }))} onKeyDown={onQuickKeyDown} placeholder="פירוט קצר (אופציונלי)" className="h-9 bg-background text-xs" aria-label="פירוט פריט להוספה מהירה" />
            </div>
            <div className={`grid grid-cols-3 gap-2 sm:flex sm:items-center ${isAdmin ? "sm:col-span-4" : "sm:col-span-2"}`}>
              {isAdmin ? (
                <Input type="number" min="0" step="any" inputMode="decimal" value={quickDraft.unit_price} onChange={(e) => setQuickDraft((d) => ({ ...d, unit_price: e.target.value }))} onKeyDown={onQuickKeyDown} placeholder="מחיר ללא מע״מ" className="num h-9 bg-background text-sm sm:w-28" aria-label="מחיר יחידה להוספה מהירה" />
              ) : null}
              <Input type="number" min="0" step="any" inputMode="decimal" value={quickDraft.qty} onChange={(e) => setQuickDraft((d) => ({ ...d, qty: e.target.value }))} onKeyDown={onQuickKeyDown} placeholder="כמות" className="num h-9 bg-background text-center text-sm sm:w-20" aria-label="כמות להוספה מהירה" />
              <Button type="button" size="sm" className="h-9 shrink-0 px-3" onClick={commitQuickDraft}><Plus className="size-4" /> הוסף</Button>
            </div>
          </div>
        </div>

        {!items.length ? (
          <div className="px-4 py-8 text-center text-sm text-muted-foreground">אין עדיין פריטים בהצעה — הקלד פריט בשורת ההוספה המהירה למעלה או בחר מהמחירון.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className={`w-full border-collapse text-sm ${isAdmin ? "min-w-[820px]" : "min-w-[540px]"}`}>
              <thead>
                <tr className="border-b border-border bg-muted/40 text-xs font-semibold text-muted-foreground">
                  <th className="w-9 px-2 py-2 text-center">#</th>
                  <th className="px-2 py-2 text-start">שם הפריט</th>
                  {isAdmin ? <th className="w-36 px-2 py-2 text-start">מחיר יחידה ללא מע״מ</th> : null}
                  <th className="w-20 px-2 py-2 text-center">כמות</th>
                  {isAdmin ? <th className="w-36 px-2 py-2 text-start">מחיר יחידה כולל מע״מ</th> : null}
                  {isAdmin ? <th className="w-32 px-2 py-2 text-end">כולל מע״מ ({vatRateNum}%)</th> : null}
                  <th className="w-28 px-2 py-2 text-center">פעולות</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {items.map((item, idx) => {
                  const rowSum = lineTotal({ qty: Number(item.qty) || 0, unit_price: Number(item.unit_price) || 0 });
                  const rowGross = Math.round(rowSum * vatFactor * 100) / 100;
                  const grossDisplay =
                    activeGrossEdit?.id === item.id
                      ? activeGrossEdit.value
                      : formatGrossInputFromNet(item.unit_price);
                  const descOpen = Boolean(expandedDescIds[item.id]);
                  const hasDesc = Boolean(item.description.trim());
                  return (
                    <Fragment key={item.id}>
                      <tr className="group hover:bg-muted/25">
                        <td className="num px-2 py-1.5 text-center text-xs font-semibold text-muted-foreground">{idx + 1}</td>
                        <td className="px-2 py-1.5">
                          <Input value={isolateLtrText(item.name)} onChange={(e) => updateItem(item.id, { name: stripBidiMarks(e.target.value).replace(/\s*\n+\s*/g, " ") })} placeholder="שם הפריט" className="h-8 border-transparent bg-transparent px-2 text-sm font-medium hover:border-border focus:border-border focus:bg-background" aria-label={`שם הפריט ${idx + 1}`} />
                        </td>
                        {isAdmin ? (
                          <td className="px-2 py-1.5">
                            <Input
                              id={`price-${item.id}`}
                              type="number"
                              min="0"
                              step="any"
                              inputMode="decimal"
                              value={item.unit_price}
                              onChange={(e) => {
                                if (activeGrossEdit?.id === item.id) setActiveGrossEdit(null);
                                updateItem(item.id, { unit_price: e.target.value });
                              }}
                              className="num h-8 px-2 text-sm"
                              aria-label={`מחיר יחידה ללא מע״מ שורה ${idx + 1}`}
                            />
                          </td>
                        ) : null}
                        <td className="px-2 py-1.5">
                          <Input id={`qty-${item.id}`} type="number" min="0" step="any" inputMode="decimal" value={item.qty} onChange={(e) => updateItem(item.id, { qty: e.target.value })} className="num h-8 px-2 text-center text-sm" aria-label={`כמות שורה ${idx + 1}`} />
                        </td>
                        {isAdmin ? (
                          <td className="px-2 py-1.5">
                            <Input
                              id={`price-gross-${item.id}`}
                              type="number"
                              min="0"
                              step="any"
                              inputMode="decimal"
                              value={grossDisplay}
                              onFocus={() => setActiveGrossEdit({ id: item.id, value: formatGrossInputFromNet(item.unit_price) })}
                              onBlur={() => {
                                if (activeGrossEdit?.id === item.id) setActiveGrossEdit(null);
                              }}
                              onChange={(e) => updateItemFromGross(item.id, e.target.value)}
                              className="num h-8 border-indigo-200/80 bg-indigo-50/25 px-2 text-sm focus:bg-background"
                              aria-label={`מחיר יחידה כולל מע״מ שורה ${idx + 1}`}
                            />
                          </td>
                        ) : null}
                        {isAdmin ? <td className="num px-2 py-1.5 text-end text-sm font-bold text-primary">{money2(rowGross)}</td> : null}
                        <td className="px-2 py-1.5">
                          <div className="flex items-center justify-center gap-0.5">
                            <Button type="button" variant={descOpen || hasDesc ? "secondary" : "ghost"} size="icon" className="size-7" onClick={() => setExpandedDescIds((p) => ({ ...p, [item.id]: !p[item.id] }))} title="פירוט לשורה" aria-label={`פירוט שורה ${idx + 1}`}><FileText className="size-3.5" /></Button>
                            <Button type="button" variant="ghost" size="icon" className="size-7 text-muted-foreground" onClick={() => moveInList(setItems, item.id, -1)} disabled={idx === 0} aria-label={`הזזת שורה ${idx + 1} למעלה`}><ChevronUp className="size-3.5" /></Button>
                            <Button type="button" variant="ghost" size="icon" className="size-7 text-muted-foreground" onClick={() => moveInList(setItems, item.id, 1)} disabled={idx === items.length - 1} aria-label={`הזזת שורה ${idx + 1} למטה`}><ChevronDown className="size-3.5" /></Button>
                            <Button type="button" variant="ghost" size="icon" className="size-7 text-muted-foreground hover:bg-red-50 hover:text-red-700" onClick={() => setItems((cur) => cur.filter((x) => x.id !== item.id))} aria-label={`מחיקת שורה ${idx + 1}`}><Trash2 className="size-3.5" /></Button>
                          </div>
                        </td>
                      </tr>
                      {descOpen ? (
                        <tr className="bg-muted/20">
                          <td />
                          <td colSpan={isAdmin ? 6 : 3} className="px-2 pb-2 pt-0.5">
                            <Textarea value={isolateLtrText(item.description)} onChange={(e) => updateItem(item.id, { description: stripBidiMarks(e.target.value) })} placeholder="פירוט לפריט (לא חובה — כל שורה תודפס כנקודה מתחת לפריט)" rows={2} className="min-h-12 bg-background text-xs" aria-label={`פירוט פריט ${idx + 1}`} />
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="grid gap-3 lg:grid-cols-12 lg:items-start">
        <div className={`space-y-2.5 ${isAdmin ? "lg:col-span-7" : "lg:col-span-12"}`}>
          <details className="group rounded-xl border border-border bg-card px-3.5 py-2.5" open={Boolean(form.notes.trim())}>
            <summary className="flex cursor-pointer list-none items-center justify-between text-sm font-semibold text-foreground">
              <span>הערות ותנאים להדפסה בהצעה</span>
              <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" />
            </summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field label="הערות להצעה" htmlFor="quote-notes" hint="כל שורה תודפס כנקודה"><Textarea id="quote-notes" value={form.notes} onChange={(e) => updateForm({ notes: e.target.value })} rows={4} className="min-h-24 text-xs" /></Field>
              <Field label="תנאים / הסכם" htmlFor="quote-terms" hint="שורה אחת לכל תנאי"><Textarea id="quote-terms" value={form.termsText} onChange={(e) => updateForm({ termsText: e.target.value })} rows={4} className="min-h-24 text-xs" /></Field>
            </div>
          </details>

          <details className="group rounded-xl border border-border bg-card px-3.5 py-2.5" open={Boolean(fieldNotes.trim())}>
            <summary className="flex cursor-pointer list-none items-center justify-between text-sm font-semibold text-foreground">
              <span>הערות פנימיות לצוות שטח ומחסנאי <span className="text-xs font-normal text-muted-foreground">(לא מודפס ללקוח)</span></span>
              <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" />
            </summary>
            <div className="mt-3">
              {quoteId && !fieldNotesReady && fieldNotesQ.isError ? (
                <div role="alert" className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  לא הצלחנו לטעון את ההערות הקיימות — הן לא יידרסו בשמירה.
                  <Button type="button" variant="outline" size="sm" onClick={() => fieldNotesQ.refetch()}>נסה שוב</Button>
                </div>
              ) : null}
              <Textarea id="quote-field-notes" value={fieldNotes} onChange={(e) => setFieldNotes(e.target.value)} disabled={!fieldNotesReady} placeholder={fieldNotesReady ? "לדוגמה: כניסה מהחניה האחורית, להביא כבל 30 מ׳, פריקה עד 14:00" : "טוען…"} rows={3} className="min-h-20 text-xs" />
            </div>
          </details>

          <details
            ref={specsSectionRef}
            className="group rounded-xl border border-indigo-200 bg-card px-3.5 py-2.5"
            open={specsOpen || (specsQ.data?.length ?? 0) > 0 || pendingSpecs.length > 0}
          >
            <summary className="flex cursor-pointer list-none items-center justify-between text-sm font-semibold text-foreground">
              <span>
                מפרטים טכניים וסקיצות מצורפים (PDF / Excel / תמונה){" "}
                <span className="text-xs font-normal text-muted-foreground">
                  ({(specsQ.data?.length ?? 0) + pendingSpecs.length} קבצים · מתריע בדוח האירוע)
                </span>
              </span>
              <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" />
            </summary>
            <div className="mt-3">
              <TechnicalSpecsManager
                quoteId={savedId ?? quoteId}
                eventId={form.event_id || undefined}
                specs={specsQ.data ?? []}
                pendingSpecs={pendingSpecs}
                onPendingChange={setPendingSpecs}
                canEdit={canEdit}
                userId={user?.id}
                userName={profile?.full_name}
                onAppendQuoteNote={(line) => {
                  updateForm({
                    notes: form.notes.trim()
                      ? form.notes.includes(line)
                        ? form.notes
                        : `${form.notes.trim()}\n${line}`
                      : line,
                  });
                  toast.success("שורת האזכור נוספה להערות המודפסות ללקוח");
                }}
              />
            </div>
          </details>

          <details className="group rounded-xl border border-border bg-card px-3.5 py-2.5" open={images.length > 0}>
            <summary className="flex cursor-pointer list-none items-center justify-between text-sm font-semibold text-foreground">
              <span>תמונות מצורפות להצעה <span className="text-xs font-normal text-muted-foreground">({images.length}/{MAX_QUOTE_IMAGES})</span></span>
              <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" />
            </summary>
            <div className="mt-3 space-y-2.5">
              <input ref={imageInputRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => { onImageFiles(e.target.files); e.target.value = ""; }} />
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => imageInputRef.current?.click()} disabled={imageBusy || images.length >= MAX_QUOTE_IMAGES}>
                  <ImagePlus className="size-4" /> {imageBusy ? "מעבד…" : "הוספת תמונות"}
                </Button>
                {images.length >= MAX_QUOTE_IMAGES ? <span className="text-xs text-amber-700">הגעת למגבלת {MAX_QUOTE_IMAGES} התמונות.</span> : null}
              </div>
              {imageError ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{imageError}</p> : null}
              {images.length ? (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                  {images.map((img, idx) => (
                    <div key={img.id} className="rounded-lg border border-border bg-muted/30 p-2">
                      <div className="relative">
                        <img src={img.data_url} alt={img.caption || `תמונה ${idx + 1}`} className="h-24 w-full rounded object-contain" />
                        <Button type="button" variant="ghost" size="icon" className="absolute end-1 top-1 size-7 bg-background/80 text-red-700 hover:bg-red-50" onClick={() => setImages((cur) => cur.filter((x) => x.id !== img.id))} aria-label={`הסרת תמונה ${idx + 1}`}><X className="size-3.5" /></Button>
                      </div>
                      <Input value={img.caption} onChange={(e) => setImages((cur) => cur.map((x) => (x.id === img.id ? { ...x, caption: e.target.value } : x)))} placeholder="כיתוב (לא חובה)" className="mt-1.5 h-8 text-xs" aria-label={`כיתוב לתמונה ${idx + 1}`} />
                      <div className="mt-1 flex items-center justify-between">
                        <Button type="button" variant="ghost" size="icon" className="size-7" onClick={() => moveInList(setImages, img.id, -1)} disabled={idx === 0} aria-label={`הזזת תמונה ${idx + 1} למעלה`}><ChevronUp className="size-3.5" /></Button>
                        <span className="text-[10px] text-muted-foreground">{idx + 1}</span>
                        <Button type="button" variant="ghost" size="icon" className="size-7" onClick={() => moveInList(setImages, img.id, 1)} disabled={idx === images.length - 1} aria-label={`הזזת תמונה ${idx + 1} למטה`}><ChevronDown className="size-3.5" /></Button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </details>
        </div>

        {isAdmin ? (
          <div className="rounded-xl border border-border bg-card p-4 shadow-xs lg:col-span-5">
            <div className="space-y-2.5 text-sm">
              <div className="flex items-center justify-between"><span className="text-muted-foreground">סך הכול לפני הנחה</span><span className="num font-medium">{money2(totals.subtotal)}</span></div>
              <div className="flex items-center justify-between gap-2">
                <span className="shrink-0 text-xs text-muted-foreground">הנחה</span>
                <div className="flex items-center gap-1.5">
                  <Select id="discount-type" value={form.discount_type} onChange={(e) => updateForm({ discount_type: e.target.value as DiscountType })} className="h-8 w-24 text-xs" aria-label="סוג הנחה">
                    <option value="percent">אחוז %</option>
                    <option value="amount">סכום ₪</option>
                  </Select>
                  <Input id="discount-value" type="number" min="0" step="any" inputMode="decimal" value={form.discount_value} onChange={(e) => updateForm({ discount_value: e.target.value })} className="num h-8 w-24 text-sm" aria-label="ערך הנחה" />
                </div>
              </div>
              {totals.discountAmount > 0 ? <div className="flex items-center justify-between text-xs text-amber-800"><span>סכום הנחה</span><span className="num font-medium">-{money2(totals.discountAmount)}</span></div> : null}
              <div className="flex items-center justify-between border-t border-border/60 pt-2"><span className="text-muted-foreground">מחיר לפני מע״מ</span><span className="num font-medium">{money2(totals.afterDiscount)}</span></div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <label htmlFor="vat-rate" className="text-xs text-muted-foreground">מע״מ %</label>
                  <Input id="vat-rate" type="number" min="0" step="any" inputMode="decimal" value={form.vat_rate} onChange={(e) => updateForm({ vat_rate: e.target.value })} className="num h-7 w-16 px-2 text-center text-xs" />
                </div>
                <span className="num font-medium">{money2(totals.vatAmount)}</span>
              </div>
              <div className="flex items-center justify-between border-t-2 border-border pt-2.5 text-base">
                <span className="font-bold text-foreground">סה״כ לתשלום</span>
                <span className="num text-lg font-bold text-primary">{money0(totals.grandTotal)}</span>
              </div>
            </div>
            <Button type="button" className="mt-3.5 h-10 w-full text-sm font-semibold" onClick={() => void save(nextSaveStatus(form.status))} disabled={saving}>
              <Save className="size-4" /> {saving ? "שומר…" : "פרסם ושמור לבנק האירועים"}
            </Button>
          </div>
        ) : (
          <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 shadow-xs lg:col-span-12">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2.5">
                <Lock className="size-4 text-amber-700" />
                <div>
                  <p className="text-sm font-bold text-amber-950">תמחור ופרסום לבנק האירועים מתבצעים ע״י מנהל</p>
                  <p className="text-xs text-amber-800">שלח את ההצעה לאישור — המנהל יוסיף סכום כסף ויפרסם אותה.</p>
                </div>
              </div>
              <Button type="button" className="h-10 px-5 text-sm font-semibold" onClick={() => void save("pending_approval")} disabled={saving}>
                <Send className="size-4" /> {saving ? "שולח…" : "שלח לאישור ותמחור מנהל"}
              </Button>
            </div>
          </div>
        )}
      </div>

      {isAdmin ? (
        <QuoteConfidentialBox
          quoteId={savedId ?? quoteId}
          quoteNetBeforeVat={totals.afterDiscount}
          vatRate={vatRateNum}
        />
      ) : null}

      <Dialog open={contactDialogOpen} onOpenChange={(o) => { if (!contactSaving) setContactDialogOpen(o); }} title="איש קשר חדש" description={form.client_id ? "יתווסף לרשימת אנשי הקשר של הלקוח וייבחר לאירוע" : "יישמר בהצעה זו (לא נבחר לקוח מהרשימה)"} size="sm" footer={<div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" onClick={() => setContactDialogOpen(false)} disabled={contactSaving}>ביטול</Button><Button type="button" onClick={addContact} disabled={contactSaving}>{contactSaving ? "שומר…" : "הוספה"}</Button></div>}>
        <div className="grid gap-3">
          <Field label="שם מלא" htmlFor="new-contact-name"><Input id="new-contact-name" value={newContact.full_name} onChange={(e) => setNewContact((c) => ({ ...c, full_name: e.target.value }))} className="h-11" /></Field>
          <Field label="טלפון" htmlFor="new-contact-phone"><Input id="new-contact-phone" type="tel" dir="ltr" inputMode="tel" value={newContact.phone} onChange={(e) => setNewContact((c) => ({ ...c, phone: e.target.value }))} className="h-11 text-start" /></Field>
          <Field label="תפקיד" htmlFor="new-contact-role"><Input id="new-contact-role" value={newContact.role} onChange={(e) => setNewContact((c) => ({ ...c, role: e.target.value }))} placeholder="לדוגמה: מנהל שטח" className="h-11" /></Field>
          <Field label="אימייל" htmlFor="new-contact-email"><Input id="new-contact-email" type="email" dir="ltr" value={newContact.email} onChange={(e) => setNewContact((c) => ({ ...c, email: e.target.value }))} className="h-11 text-start" /></Field>
        </div>
      </Dialog>

      <Dialog open={catalogOpen} onOpenChange={setCatalogOpen} title="בחירה מהמחירון" description="פריטים עם מחיר ברירת מחדל" size="lg">
        <div className="space-y-3">
          <Input value={catalogSearch} onChange={(e) => setCatalogSearch(e.target.value)} placeholder="חיפוש פריט, סעיף או תיאור" className="h-11" />
          <div className="max-h-[50vh] space-y-2 overflow-y-auto">
            {filteredCatalog.map((it) => (
              <button key={it.id} type="button" onClick={() => insertCatalogItem(it)} className="flex w-full items-center justify-between gap-3 rounded-lg border border-border p-3 text-start hover:bg-muted/50">
                <div className="min-w-0"><p className="truncate text-sm font-medium text-foreground">{it.name}</p><p className="truncate text-xs text-muted-foreground">{it.section || "כללי"} · {it.unit || "יח׳"}</p></div>
                {isAdmin ? <span className="num shrink-0 text-sm font-semibold text-foreground">{money2(it.default_price)}</span> : null}
              </button>
            ))}
            {!filteredCatalog.length ? <p className="py-6 text-center text-sm text-muted-foreground">לא נמצאו פריטים במחירון.</p> : null}
          </div>
        </div>
      </Dialog>

      <Dialog open={versionsOpen} onOpenChange={(o) => { setVersionsOpen(o); if (!o) setPreviewVersion(null); }} title="היסטוריית גרסאות" description="נשמרת אוטומטית לפני כל עדכון של ההצעה" size="lg">
        <div className="space-y-3">
          {versionsQ.isLoading ? <p className="py-6 text-center text-sm text-muted-foreground">טוען גרסאות…</p> : versionsQ.error ? <p className="py-6 text-center text-sm text-red-700">לא הצלחנו לטעון את הגרסאות. נסה שוב.</p> : !(versionsQ.data ?? []).length ? (
            <div className="rounded-xl border border-dashed border-border px-4 py-8 text-center">
              <History className="mx-auto mb-2 size-6 text-muted-foreground" />
              <p className="text-sm font-medium text-foreground">אין עדיין גרסאות</p>
              <p className="mt-1 text-sm text-muted-foreground">ברגע שתעדכנו את ההצעה, המצב הקודם יישמר כאן אוטומטית.</p>
            </div>
          ) : (
            <ul className="space-y-2">
              {(versionsQ.data ?? []).map((v) => (
                <li key={v.id}>
                  <button type="button" onClick={() => setPreviewVersion(v)} className="flex w-full items-center justify-between gap-3 rounded-lg border border-border p-3 text-start hover:bg-muted/50">
                    <div className="min-w-0"><p className="text-sm font-medium text-foreground">גרסה {v.version_number}</p><p className="truncate text-xs text-muted-foreground">{dateTime(v.created_at)}{v.label ? ` · ${v.label}` : ""}</p></div>
                    {isAdmin ? <span className="num shrink-0 text-sm font-semibold text-foreground">{money0(v.total)}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Dialog>

      <Dialog open={!!previewVersion} onOpenChange={(o) => { if (!o) setPreviewVersion(null); }} title={previewVersion ? `גרסה ${previewVersion.version_number} — תצוגה מקדימה` : "תצוגה מקדימה"} description={previewVersion ? dateTime(previewVersion.created_at) : undefined} size="lg" footer={previewVersion ? <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" onClick={() => setPreviewVersion(null)}>סגירה</Button><Button type="button" onClick={() => setRestoreTarget(previewVersion)}>שחזר גרסה זו</Button></div> : null}>
        {previewVersion ? (
          <div className="space-y-4">
            <div className="rounded-lg border border-border p-3 text-sm">
              <p className="font-medium text-foreground">{previewVersion.snapshot?.quote?.client_name || "ללא לקוח"}</p>
              <p className="text-muted-foreground">הצעה {previewVersion.snapshot?.quote?.quote_number || "—"}{previewVersion.snapshot?.quote?.event_date ? ` · ${previewVersion.snapshot.quote.event_date}` : ""}</p>
            </div>
            <div className="space-y-2">
              {(previewVersion.snapshot?.items ?? []).map((it) => (
                <div key={it.id} className="flex items-start justify-between gap-3 border-b border-border pb-2 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-foreground"><LtrText>{it.name}</LtrText></p>
                    {it.description ? <p className="truncate text-xs text-muted-foreground"><LtrText>{it.description}</LtrText></p> : null}
                    <p className="text-xs text-muted-foreground">{it.qty}{isAdmin ? ` × ${money2(it.unit_price)}` : ""}</p>
                  </div>
                  {isAdmin ? <span className="num shrink-0 font-medium text-foreground">{money2(it.line_total ?? it.qty * it.unit_price)}</span> : null}
                </div>
              ))}
              {!(previewVersion.snapshot?.items ?? []).length ? <p className="py-4 text-center text-sm text-muted-foreground">אין פריטים בגרסה זו.</p> : null}
            </div>
            {isAdmin ? (
              <div className="space-y-1.5 rounded-lg bg-muted/40 p-3 text-sm">
                <div className="flex justify-between"><span className="text-muted-foreground">סך הכול לפני הנחה</span><span className="num">{money2(previewVersion.snapshot?.quote?.subtotal)}</span></div>
                {Number(previewVersion.snapshot?.quote?.discount_amount) > 0 ? <div className="flex justify-between"><span className="text-muted-foreground">הנחה</span><span className="num">{money2(previewVersion.snapshot?.quote?.discount_amount)}</span></div> : null}
                <div className="flex justify-between"><span className="text-muted-foreground">מע״מ</span><span className="num">{money2(previewVersion.snapshot?.quote?.vat_amount)}</span></div>
                <div className="flex justify-between border-t border-border pt-1.5 text-base"><span className="font-semibold">סה״כ לתשלום</span><span className="num font-bold text-primary">{money0(previewVersion.snapshot?.quote?.grand_total ?? previewVersion.total)}</span></div>
              </div>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      <Dialog open={!!restoreTarget} onOpenChange={(o) => { if (!o && !restoring) setRestoreTarget(null); }} title="שחזור גרסה" description={restoreTarget ? `גרסה ${restoreTarget.version_number}` : undefined} size="sm" footer={<div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" onClick={() => setRestoreTarget(null)} disabled={restoring}>ביטול</Button><Button type="button" onClick={confirmRestore} disabled={restoring}>{restoring ? "משחזר…" : "שחזר גרסה זו"}</Button></div>}>
        <p className="text-sm text-foreground">המצב הנוכחי של ההצעה יישמר אוטומטית כגרסה חדשה, ואז תוחל הגרסה הנבחרת. הפעולה אינה מוחקת נתונים.</p>
      </Dialog>

      <ConfirmDialog
        open={copyConfirmOpen}
        onOpenChange={(o) => { setCopyConfirmOpen(o); if (!o) setPendingCopyId(null); }}
        title="להחליף את התוכן הקיים?"
        description="בהצעה הזו כבר יש פריטים. ההעתקה תחליף אותם בפריטים של ההצעה הנבחרת. ההצעה המקורית לא משתנה."
        confirmLabel="החלף תוכן"
        busy={copyBusy}
        onConfirm={() => {
          const sid = pendingCopyId;
          setCopyConfirmOpen(false);
          setPendingCopyId(null);
          if (sid) void applyCopy(sid);
        }}
      />

      {showOwnerLedRobot ? (
        <LedSketchRobotDialog
          open={ledRobotOpen}
          onOpenChange={setLedRobotOpen}
          catalog={catalog}
          quoteImages={images}
          onInjectToQuote={({ items: robotItems, customerPowerNote, crewFieldNotesBlock }) => {
            if (robotItems.length > 0) {
              const newDrafts: ItemDraft[] = robotItems.map((ri) => ({
                id: crypto.randomUUID(),
                section_id: defaultSectionId,
                name: ri.name,
                description: ri.description,
                qty: String(ri.qty),
                unit: ri.unit,
                unit_price: isAdmin ? String(ri.unitPrice) : "0",
                is_optional: false,
              }));
              setItems((cur) => [...cur, ...newDrafts]);
              setExpandedDescIds((prev) => {
                const next = { ...prev };
                for (const d of newDrafts) {
                  if (d.description.trim()) next[d.id] = true;
                }
                return next;
              });
            }
            if (customerPowerNote) {
              const curNotes = form.notes.trim();
              if (!curNotes.includes(customerPowerNote)) {
                updateForm({ notes: curNotes ? `${curNotes}\n${customerPowerNote}` : customerPowerNote });
              }
            }
            if (crewFieldNotesBlock && fieldNotesReady) {
              setFieldNotes((cur) => (cur.trim() ? `${cur.trim()}\n\n${crewFieldNotesBlock}` : crewFieldNotesBlock));
            }
            toast.success("נתוני רובוט הלדים הוזרמו לטיוטת ההצעה");
          }}
        />
      ) : null}
    </div>
  );
}
// END OF FILE - src/components/quotes/quote-builder.tsx
