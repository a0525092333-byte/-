import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { BookOpen, ChevronDown, ChevronUp, Copy, FileText, History, ImagePlus, Plus, Printer, Save, Trash2, UserPlus, X } from "lucide-react";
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
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ClientPicker } from "@/components/clients/client-picker";
import { clientPickerCopy } from "@/content/client-picker";
import { Field, Select, Textarea } from "@/components/ui/controls";
import { ConfirmDialog, Dialog } from "@/components/ui/overlay";
import { ErrorState, isolateLtrText, LtrText, NoAccess, PageHeader, PageSkeleton, stripBidiMarks } from "@/components/shared";
import { dateShort, dateTime, todayISO } from "@/lib/format";
import { fetchQuoteFieldNotes, restoreQuoteVersion, saveQuote } from "@/lib/quote-save";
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
import type { ClientContact, DiscountType, PriceCatalogItem, QuoteItem, QuoteSection, QuoteStatus, QuoteVersion } from "@/lib/types";

type QuoteForm = {
  quote_number: string;
  client_id: string;
  client_name: string;
  client_address: string;
  venue: string;
  event_address: string;
  event_contact_id: string;
  event_contact_name: string;
  event_contact_phone: string;
  subject: string;
  event_id: string;
  event_date: string;
  quote_date: string;
  valid_until: string;
  status: QuoteStatus;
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
    quote_number: "", client_id: "", client_name: "", client_address: "", venue: "", event_address: "",
    event_contact_id: "", event_contact_name: "", event_contact_phone: "", subject: "", event_id: "",
    event_date: todayISO(), quote_date: todayISO(), valid_until: "", status: "draft", currency: "ILS",
    discount_type: "percent", discount_value: "0", vat_rate: "18", notes: "", termsText: DEFAULT_TERMS.join("\n"),
  };
}

export function QuoteBuilder({ quoteId, initialDate, initialEventId }: { quoteId?: string; initialDate?: string; initialEventId?: string }) {
  const { user, profile, can } = useSession();
  const canEdit = can("quotes", "edit");
  const navigate = useNavigate();
  const qc = useQueryClient();
  const quoteQ = useQuote(quoteId);
  const sectionsQ = useQuoteSections(quoteId);
  const itemsQ = useQuoteItems(quoteId);
  const imagesQ = useQuoteImages(quoteId);
  const quotesQ = useQuotes(canEdit);
  const clientsQ = useClients(canEdit || can("clients") || can("quotes"));
  const eventsQ = useEvents(canEdit || can("clients") || can("calendar") || can("quotes"));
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
  const [pendingSpecs, setPendingSpecs] = useState<PendingTechnicalSpec[]>([]);
  const [specsOpen, setSpecsOpen] = useState(false);
  const specsSectionRef = useRef<HTMLDetailsElement>(null);

  const versionsQ = useQuoteVersions(savedId, !!savedId);
  const specsQ = useQuoteTechnicalSpecs(savedId ?? quoteId, form.event_id || initialEventId, true);
  const contactsQ = useQuery({ queryKey: ["client_contacts", form.client_id], queryFn: () => listContacts(form.client_id), enabled: !!form.client_id, retry: 0 });
  const fieldNotesQ = useQuery({ queryKey: ["quote_field_notes", quoteId], queryFn: () => fetchQuoteFieldNotes(quoteId as string), enabled: !!quoteId && canEdit, retry: 1, staleTime: 0 });

  useEffect(() => {
    if (!fieldNotesReady && quoteId && fieldNotesQ.data !== undefined) {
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
      setForm({
        quote_number: q.quote_number, client_id: q.client_id ?? "", client_name: q.client_name,
        client_address: q.client_address ?? "", venue: q.venue ?? "", event_address: q.event_address ?? "",
        event_contact_id: q.event_contact_id ?? "", event_contact_name: q.event_contact_name ?? "",
        event_contact_phone: q.event_contact_phone ?? "", subject: q.subject ?? "", event_id: q.event_id ?? "",
        event_date: q.event_date ?? todayISO(), quote_date: q.issue_date ?? q.quote_date ?? todayISO(),
        valid_until: q.valid_until ?? "", status: q.status, currency: q.currency ?? "ILS",
        discount_type: q.discount_type === "fixed" ? "amount" : q.discount_type,
        discount_value: String(q.discount_value ?? 0), vat_rate: String(q.vat_rate ?? 18),
        notes: q.notes ?? "", termsText: quoteTermsText(q),
      });
      setSections((sectionsQ.data ?? []).map((s) => ({ id: s.id, name: s.name, show_section_totals: s.show_section_totals })));
      const loaded = (itemsQ.data ?? []).map((it) => ({
        id: it.id, section_id: it.section_id, name: it.name, description: it.description ?? "",
        qty: String(it.qty ?? 1), unit: it.unit ?? "", unit_price: String(it.unit_price ?? 0), is_optional: it.is_optional,
      }));
      setItems(loaded);
      const exp: Record<string, boolean> = {};
      for (const it of loaded) if (it.description.trim()) exp[it.id] = true;
      setExpandedDescIds(exp);
      setImages((imagesQ.data ?? []).map((img) => ({ id: String(img.id), data_url: img.data_url, mime: img.mime, caption: img.caption ?? "" })));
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
    const ev = initialEventId ? (eventsQ.data ?? []).find((e) => e.id === initialEventId) : undefined;
    const cl = ev?.client_id ? (clientsQ.data ?? []).find((c) => c.id === ev.client_id) : undefined;
    setEventNotice(initialEventId && !ev ? "האירוע לא נטען — ייתכן שאין הרשאה או שהאירוע נמחק." : null);
    const sid = crypto.randomUUID();
    setForm({
      ...emptyForm(),
      quote_number: nextQuoteNumber((quotesQ.data ?? []).map((q) => q.quote_number), s?.quote_number_prefix ?? ""),
      vat_rate: String(s?.default_vat_rate ?? 18), notes: s?.default_notes ?? "",
      termsText: s?.default_terms_text ?? DEFAULT_TERMS.join("\n"),
      event_id: ev?.id ?? "", event_date: ev?.event_date ?? initialDate ?? todayISO(),
      venue: ev?.venue || ev?.title || "", event_address: ev?.address || "", subject: ev?.title ?? "",
      client_id: cl?.id ?? "", client_name: cl?.name || ev?.title || "", client_address: cl?.address || ev?.address || "",
    });
    setSections([{ id: sid, name: "כללי", show_section_totals: true }]);
    setItems([]);
    setInitialized(true);
  }, [
    initialized, quoteId, quoteQ.isLoading, quoteQ.data, sectionsQ.isLoading, sectionsQ.data,
    itemsQ.isLoading, itemsQ.data, imagesQ.isLoading, imagesQ.data, settingsQ.isLoading, settingsQ.data,
    quotesQ.isLoading, quotesQ.data, initialDate, initialEventId, eventsQ.isLoading, eventsQ.isFetching,
    eventsQ.data, clientsQ.isLoading, clientsQ.isFetching, clientsQ.data, navigate,
  ]);

  const clients = clientsQ.data ?? [];
  const catalog = catalogQ.data ?? [];
  const quotes = quotesQ.data ?? [];
  const copyableQuotes = quotes.filter((it) => it.id !== savedId && it.id !== quoteId);
  const settings = settingsQ.data;
  const totals = computeQuoteTotals(
    items.map((it) => ({ qty: Number(it.qty) || 0, unit_price: Number(it.unit_price) || 0 })),
    form.discount_type, Number(form.discount_value) || 0, Number(form.vat_rate) || 0,
  );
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
  const defaultSectionId = sections[0]?.id ?? null;
  const updateForm = (patch: Partial<QuoteForm>) => setForm((cur) => ({ ...cur, ...patch }));
  const updateItem = (id: string, patch: Partial<ItemDraft>) => setItems((cur) => cur.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  const nextSaveStatus = (cur: QuoteStatus): QuoteStatus => (cur === "rejected" || cur === "cancelled" ? cur : "approved");

  function onClientChange(id: string) {
    const cl = clients.find((it) => it.id === id);
    setForm((cur) => ({
      ...cur,
      event_contact_id: cur.client_id === id ? cur.event_contact_id : "",
      event_contact_name: cur.client_id === id ? cur.event_contact_name : "",
      event_contact_phone: cur.client_id === id ? cur.event_contact_phone : "",
      client_id: id, client_name: cl?.name ?? cur.client_name, client_address: cl?.address ?? cur.client_address,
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
      unit: it.unit ?? "", unit_price: String(it.unit_price ?? 0), is_optional: it.is_optional,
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
    if (!cleanName && !(Number(quickDraft.unit_price) > 0)) { quickNameRef.current?.focus(); return; }
    const newId = crypto.randomUUID();
    const cleanDesc = stripBidiMarks(quickDraft.description).trim();
    setItems((cur) => [...cur, {
      id: newId, section_id: defaultSectionId, name: cleanName, description: cleanDesc,
      qty: quickDraft.qty.trim() || "1", unit: "", unit_price: quickDraft.unit_price.trim() || "0", is_optional: false,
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
      qty: "1", unit: item.unit ?? "", unit_price: String(item.default_price ?? 0), is_optional: false,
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

  async function save(status: QuoteStatus) {
    setError(null);
    if (!form.quote_number.trim()) { setError("נא להזין מספר הצעה."); return; }
    if (!form.client_name.trim()) { setError("נא להזין שם לקוח."); return; }

    let effItems = items;
    if (quickDraft.name.trim() || Number(quickDraft.unit_price) > 0) {
      effItems = [...items, {
        id: crypto.randomUUID(), section_id: defaultSectionId,
        name: stripBidiMarks(quickDraft.name).trim(), description: stripBidiMarks(quickDraft.description).trim(),
        qty: quickDraft.qty.trim() || "1", unit: "", unit_price: quickDraft.unit_price.trim() || "0", is_optional: false,
      }];
      setItems(effItems);
      setQuickDraft({ name: "", unit_price: "", qty: "1", description: "" });
    }

    const effTotals = computeQuoteTotals(
      effItems.map((it) => ({ qty: Number(it.qty) || 0, unit_price: Number(it.unit_price) || 0 })),
      form.discount_type, Number(form.discount_value) || 0, Number(form.vat_rate) || 0,
    );

    setSaving(true);
    const id
