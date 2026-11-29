import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Download,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FileText,
  FileUp,
  Image as ImageIcon,
  Paperclip,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { db } from "@/integrations/neon/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dateShort } from "@/lib/format";

export type TechnicalSpecMeta = {
  id: string;
  quote_id: string | null;
  event_id: string | null;
  title: string;
  notes: string | null;
  file_name: string;
  mime_type: string;
  file_size: number;
  show_on_quote_print: boolean;
  uploaded_by: string | null;
  uploaded_by_name: string | null;
  created_at: string;
};

export type PendingTechnicalSpec = {
  tempId: string;
  title: string;
  notes: string;
  file_name: string;
  mime_type: string;
  file_size: number;
  data_url: string;
  show_on_quote_print: boolean;
};

const META_COLUMNS =
  "id, quote_id, event_id, title, notes, file_name, mime_type, file_size, show_on_quote_print, uploaded_by, uploaded_by_name, created_at";

const MAX_SPEC_BYTES = 6 * 1024 * 1024; // 6MB

export const SPEC_ACCEPT =
  ".pdf,.xlsx,.xls,.csv,.doc,.docx,.jpg,.jpeg,.png,.webp,application/pdf,image/*";

function inferMimeType(file: File): string {
  if (file.type && file.type !== "application/octet-stream") return file.type;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf") return "application/pdf";
  if (ext === "xlsx") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (ext === "xls") return "application/vnd.ms-excel";
  if (ext === "csv") return "text/csv";
  if (ext === "docx") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (ext === "doc") return "application/msword";
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "webp") return "image/webp";
  return "application/octet-stream";
}

export function specTypeLabel(mime: string, fileName: string): string {
  const lower = fileName.toLowerCase();
  if (mime === "application/pdf" || lower.endsWith(".pdf")) return "PDF";
  if (mime.includes("spreadsheet") || mime.includes("excel") || lower.endsWith(".xlsx") || lower.endsWith(".xls") || lower.endsWith(".csv")) {
    return "Excel";
  }
  if (mime.includes("word") || lower.endsWith(".docx") || lower.endsWith(".doc")) return "Word";
  if (mime.startsWith("image/")) return "סקיצה / תמונה";
  return "קובץ מפרט";
}

export function isPreviewableSpec(mime: string, fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return mime === "application/pdf" || lower.endsWith(".pdf") || mime.startsWith("image/");
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function stripExtension(fileName: string): string {
  return fileName.replace(/\.[^/.]+$/, "").trim() || fileName;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("קריאת הקובץ נכשלה"));
    reader.readAsDataURL(file);
  });
}

export async function prepareSpecFile(
  file: File,
): Promise<{ dataUrl: string; mime: string; size: number } | { error: string }> {
  const mime = inferMimeType(file);
  if (file.size > MAX_SPEC_BYTES && !mime.startsWith("image/")) {
    return { error: "הקובץ גדול מ-6MB — נא לכווץ את ה-PDF או לפצל לשני קבצים." };
  }

  if (mime.startsWith("image/") && file.size > 1.6 * 1024 * 1024) {
    try {
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, 2200 / Math.max(bmp.width, bmp.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bmp.width * scale));
      canvas.height = Math.max(1, Math.round(bmp.height * scale));
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.86);
        const approxBytes = Math.round((dataUrl.length * 3) / 4);
        return { dataUrl, mime: "image/jpeg", size: approxBytes };
      }
    } catch {
      /* fallback to raw read */
    }
  }

  if (file.size > MAX_SPEC_BYTES) {
    return { error: "הקובץ גדול מ-6MB — נא לבחור קובץ קטן יותר." };
  }

  try {
    const dataUrl = await readFileAsDataUrl(file);
    return { dataUrl, mime, size: file.size };
  } catch {
    return { error: "לא הצלחנו לקרוא את הקובץ — נסה שוב." };
  }
}

function dataUrlToBlob(dataUrl: string, fallbackMime: string): Blob {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx === -1) return new Blob([], { type: fallbackMime });
  const header = dataUrl.slice(0, commaIdx);
  const base64 = dataUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/data:([^;]+)/);
  const mime = mimeMatch?.[1] || fallbackMime || "application/octet-stream";
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

async function fetchSpecDataUrl(specId: string): Promise<{ data_url: string; mime_type: string; file_name: string } | null> {
  const { data, error } = await db
    .from<{ data_url: string; mime_type: string; file_name: string }[]>("technical_specs")
    .select("data_url, mime_type, file_name")
    .eq("id", specId)
    .limit(1);
  if (error || !data?.[0]) return null;
  return data[0];
}

export function useQuoteTechnicalSpecs(quoteId?: string, eventId?: string, enabled = true) {
  return useQuery({
    queryKey: ["technical_specs", "quote", quoteId ?? "none", eventId ?? "none"],
    enabled: enabled && Boolean(quoteId || eventId),
    queryFn: async () => {
      const merged = new Map<string, TechnicalSpecMeta>();
      if (quoteId) {
        const { data } = await db
          .from<TechnicalSpecMeta[]>("technical_specs")
          .select(META_COLUMNS)
          .eq("quote_id", quoteId)
          .order("created_at", { ascending: false });
        for (const row of data ?? []) merged.set(row.id, row);
      }
      if (eventId) {
        const rpcRes = await db.rpc<TechnicalSpecMeta[]>("list_event_technical_specs", { p_event: eventId });
        if (!rpcRes.error && Array.isArray(rpcRes.data)) {
          for (const row of rpcRes.data) merged.set(row.id, row);
        } else {
          const { data } = await db
            .from<TechnicalSpecMeta[]>("technical_specs")
            .select(META_COLUMNS)
            .eq("event_id", eventId)
            .order("created_at", { ascending: false });
          for (const row of data ?? []) merged.set(row.id, row);
        }
      }
      return Array.from(merged.values()).sort((a, b) => b.created_at.localeCompare(a.created_at));
    },
  });
}

export function useEventTechnicalSpecs(eventId?: string, enabled = true) {
  return useQuery({
    queryKey: ["technical_specs", "event", eventId ?? "none"],
    enabled: enabled && Boolean(eventId),
    queryFn: async () => {
      if (!eventId) return [] as TechnicalSpecMeta[];
      const rpcRes = await db.rpc<TechnicalSpecMeta[]>("list_event_technical_specs", { p_event: eventId });
      if (!rpcRes.error && Array.isArray(rpcRes.data)) {
        return rpcRes.data.sort((a, b) => b.created_at.localeCompare(a.created_at));
      }
      const { data } = await db
        .from<TechnicalSpecMeta[]>("technical_specs")
        .select(META_COLUMNS)
        .eq("event_id", eventId)
        .order("created_at", { ascending: false });
      return data ?? [];
    },
  });
}

export async function flushPendingQuoteSpecs(params: {
  quoteId: string;
  eventId?: string | null;
  pendingSpecs: PendingTechnicalSpec[];
  userId?: string | null;
  userName?: string | null;
}): Promise<void> {
  if (!params.pendingSpecs.length) return;
  const rows = params.pendingSpecs.map((sp) => ({
    id: crypto.randomUUID(),
    quote_id: params.quoteId,
    event_id: params.eventId || null,
    title: sp.title.trim() || stripExtension(sp.file_name),
    notes: sp.notes.trim() || null,
    file_name: sp.file_name,
    mime_type: sp.mime_type,
    file_size: sp.file_size,
    data_url: sp.data_url,
    show_on_quote_print: sp.show_on_quote_print,
    uploaded_by: params.userId ?? null,
    uploaded_by_name: params.userName ?? null,
  }));
  const { error } = await db.from("technical_specs").insert(rows);
  if (error) {
    toast.error("ההצעה נשמרה, אך שמירת קובץ המפרט נכשלה — ודא שהרצת את ה-SQL של נושא 5 ב-Neon");
  }
}

function SpecFileIcon({ mime, fileName }: { mime: string; fileName: string }) {
  const kind = specTypeLabel(mime, fileName);
  if (kind === "Excel") return <FileSpreadsheet className="size-4 shrink-0 text-emerald-700" />;
  if (kind === "סקיצה / תמונה") return <ImageIcon className="size-4 shrink-0 text-sky-700" />;
  return <FileText className="size-4 shrink-0 text-red-700" />;
}

type PreviewTarget = {
  title: string;
  notes: string | null;
  fileName: string;
  mime: string;
  blobUrl: string;
};

function SpecPreviewModal({
  target,
  onClose,
}: {
  target: PreviewTarget | null;
  onClose: () => void;
}) {
  useEffect(() => {
    return () => {
      if (target?.blobUrl) URL.revokeObjectURL(target.blobUrl);
    };
  }, [target]);

  if (!target) return null;
  const isPdf = target.mime === "application/pdf" || target.fileName.toLowerCase().endsWith(".pdf");

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="print-hidden fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl bg-white text-black shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 bg-gray-50 px-4 py-2.5">
          <div className="min-w-0">
            <p className="truncate text-sm font-bold">{target.title}</p>
            <p className="truncate text-xs text-gray-600">{target.fileName}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={target.blobUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-gray-900 hover:bg-gray-100"
            >
              <ExternalLink className="size-3.5" /> פתח בלשונית חדשה
            </a>
            <a
              href={target.blobUrl}
              download={target.fileName}
              className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              <Download className="size-3.5" /> הורד קובץ
            </a>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1 rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-100"
            >
              <X className="size-3.5" /> סגירה
            </button>
          </div>
        </div>
        {target.notes ? (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-950">
            דגשים למפרט: {target.notes}
          </div>
        ) : null}
        <div className="min-h-0 flex-1 overflow-auto bg-gray-100 p-2 sm:p-4">
          {isPdf ? (
            <iframe
              src={target.blobUrl}
              title={target.title}
              className="h-[74vh] w-full rounded border border-gray-300 bg-white"
            />
          ) : (
            <img
              src={target.blobUrl}
              alt={target.title}
              className="mx-auto max-h-[74vh] w-auto rounded bg-white object-contain shadow"
            />
          )}
        </div>
      </div>
    </div>
  );
}

export function TechnicalSpecsAlertBanner({
  specs,
  pendingSpecs = [],
  context,
  onJumpToManage,
}: {
  specs: TechnicalSpecMeta[];
  pendingSpecs?: PendingTechnicalSpec[];
  context: "quote" | "event-report";
  onJumpToManage?: () => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewTarget | null>(null);

  const totalCount = specs.length + pendingSpecs.length;
  if (totalCount === 0) return null;

  async function handleAction(
    item:
      | { kind: "saved"; spec: TechnicalSpecMeta }
      | { kind: "pending"; spec: PendingTechnicalSpec },
    mode: "view" | "download",
  ) {
    const key = item.kind === "saved" ? item.spec.id : item.spec.tempId;
    setBusyId(key);
    try {
      let dataUrl = "";
      let mime = item.spec.mime_type;
      let fileName = item.spec.file_name;

      if (item.kind === "pending") {
        dataUrl = item.spec.data_url;
      } else {
        const row = await fetchSpecDataUrl(item.spec.id);
        if (!row) {
          toast.error("לא הצלחנו לטעון את קובץ המפרט");
          return;
        }
        dataUrl = row.data_url;
        mime = row.mime_type || mime;
        fileName = row.file_name || fileName;
      }

      const blob = dataUrlToBlob(dataUrl, mime);
      const blobUrl = URL.createObjectURL(blob);

      if (mode === "view" && isPreviewableSpec(mime, fileName)) {
        setPreview({
          title: item.spec.title,
          notes: item.spec.notes || null,
          fileName,
          mime,
          blobUrl,
        });
        return;
      }

      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);
    } finally {
      setBusyId(null);
    }
  }

  if (context === "event-report") {
    return (
      <>
        <div className="my-4 rounded-lg border-2 border-red-600 bg-amber-50 p-3.5 text-black print:border-2 print:border-black print:bg-white">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 size-5 shrink-0 text-red-600 print:text-black" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-extrabold text-red-950 print:text-black">
                שים לב! לאירוע זה מצורף מפרט טכני מחייב ({totalCount} {totalCount === 1 ? "קובץ" : "קבצים"}) — חובה לפתוח ולעבור עליו לפני העמסה והקמה!
              </p>
              <ul className="mt-2.5 space-y-2">
                {specs.map((sp) => {
                  const canPrev = isPreviewableSpec(sp.mime_type, sp.file_name);
                  const isBusy = busyId === sp.id;
                  return (
                    <li
                      key={sp.id}
                      className="flex flex-col gap-2 rounded-md border border-amber-300 bg-white p-2.5 sm:flex-row sm:items-center sm:justify-between print:border-gray-400"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <SpecFileIcon mime={sp.mime_type} fileName={sp.file_name} />
                          <span className="text-sm font-bold">{sp.title}</span>
                          <span className="rounded bg-gray-200 px-1.5 py-0.5 text-[10px] font-bold">
                            {specTypeLabel(sp.mime_type, sp.file_name)}
                          </span>
                          <span className="text-xs text-gray-600">({sp.file_name})</span>
                        </div>
                        {sp.notes ? (
                          <p className="mt-1 text-xs font-semibold text-red-800 print:text-black">
                            דגש: {sp.notes}
                          </p>
                        ) : null}
                      </div>
                      <div className="print-hidden flex shrink-0 flex-wrap items-center gap-1.5">
                        {canPrev ? (
                          <Button
                            type="button"
                            size="sm"
                            className="h-8 bg-red-600 text-xs text-white hover:bg-red-700"
                            disabled={isBusy}
                            onClick={() => void handleAction({ kind: "saved", spec: sp }, "view")}
                          >
                            <Eye className="size-3.5" /> {isBusy ? "פותח…" : "צפייה במפרט"}
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-8 bg-white text-xs"
                          disabled={isBusy}
                          onClick={() => void handleAction({ kind: "saved", spec: sp }, "download")}
                        >
                          <Download className="size-3.5" /> הורדה
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </div>
        <SpecPreviewModal target={preview} onClose={() => setPreview(null)} />
      </>
    );
  }

  return (
    <>
      <div className="rounded-xl border border-amber-300 bg-amber-50/90 px-3.5 py-2.5 text-amber-950">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="size-4 shrink-0 text-amber-700" />
            <span className="text-xs font-bold sm:text-sm">
              שים לב: להצעה זו מצורפים {totalCount} מפרטים טכניים חיצוניים (יופיעו אוטומטית עם התראה בדוח האירוע לצוות ולמחסן)
            </span>
          </div>
          {onJumpToManage ? (
            <Button type="button" size="sm" variant="outline" className="h-7 bg-white text-xs" onClick={onJumpToManage}>
              <Paperclip className="size-3.5" /> ניהול מפרטים
            </Button>
          ) : null}
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {specs.map((sp) => (
            <button
              key={sp.id}
              type="button"
              disabled={busyId === sp.id}
              onClick={() =>
                void handleAction(
                  { kind: "saved", spec: sp },
                  isPreviewableSpec(sp.mime_type, sp.file_name) ? "view" : "download",
                )
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs font-semibold text-foreground hover:bg-amber-100"
            >
              <SpecFileIcon mime={sp.mime_type} fileName={sp.file_name} />
              <span>{sp.title}</span>
              <span className="text-[10px] text-muted-foreground">({specTypeLabel(sp.mime_type, sp.file_name)})</span>
            </button>
          ))}
          {pendingSpecs.map((sp) => (
            <button
              key={sp.tempId}
              type="button"
              onClick={() =>
                void handleAction(
                  { kind: "pending", spec: sp },
                  isPreviewableSpec(sp.mime_type, sp.file_name) ? "view" : "download",
                )
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-amber-400 bg-white px-2.5 py-1 text-xs font-semibold text-foreground"
            >
              <SpecFileIcon mime={sp.mime_type} fileName={sp.file_name} />
              <span>{sp.title}</span>
              <span className="text-[10px] text-amber-800">(יישמר עם ההצעה)</span>
            </button>
          ))}
        </div>
      </div>
      <SpecPreviewModal target={preview} onClose={() => setPreview(null)} />
    </>
  );
}

export function TechnicalSpecsManager({
  quoteId,
  eventId,
  specs,
  pendingSpecs = [],
  onPendingChange,
  canEdit,
  userId,
  userName,
  onAppendQuoteNote,
}: {
  quoteId?: string;
  eventId?: string;
  specs: TechnicalSpecMeta[];
  pendingSpecs?: PendingTechnicalSpec[];
  onPendingChange?: React.Dispatch<React.SetStateAction<PendingTechnicalSpec[]>>;
  canEdit: boolean;
  userId?: string | null;
  userName?: string | null;
  onAppendQuoteNote?: (line: string) => void;
}) {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [uploading, setUploading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewTarget | null>(null);

  async function invalidateSpecs() {
    await qc.invalidateQueries({ queryKey: ["technical_specs"] });
  }

  async function onPickFile(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const prep = await prepareSpecFile(file);
      if ("error" in prep) {
        toast.error(prep.error);
        return;
      }
      const cleanTitle = title.trim() || stripExtension(file.name);
      const cleanNotes = notes.trim();

      if (quoteId || eventId) {
        const { error } = await db.from("technical_specs").insert({
          id: crypto.randomUUID(),
          quote_id: quoteId || null,
          event_id: eventId || null,
          title: cleanTitle,
          notes: cleanNotes || null,
          file_name: file.name,
          mime_type: prep.mime,
          file_size: prep.size,
          data_url: prep.dataUrl,
          show_on_quote_print: true,
          uploaded_by: userId ?? null,
          uploaded_by_name: userName ?? null,
        });
        if (error) {
          toast.error("שמירת המפרט נכשלה — ודא שהרצת את ה-SQL של נושא 5 ב-Neon ולחצת Refresh schema");
          return;
        }
        await invalidateSpecs();
        toast.success("המפרט הטכני צורף — תופיע התראה בהצעה ובדוח האירוע");
      } else if (onPendingChange) {
        onPendingChange((cur) => [
          ...cur,
          {
            tempId: crypto.randomUUID(),
            title: cleanTitle,
            notes: cleanNotes,
            file_name: file.name,
            mime_type: prep.mime,
            file_size: prep.size,
            data_url: prep.dataUrl,
            show_on_quote_print: true,
          },
        ]);
        toast.success("המפרט הוכן — יישמר אוטומטית בלחיצה על עדכון ושמירה של ההצעה");
      }

      setTitle("");
      setNotes("");
    } finally {
      setUploading(false);
    }
  }

  async function openSpec(
    item:
      | { kind: "saved"; spec: TechnicalSpecMeta }
      | { kind: "pending"; spec: PendingTechnicalSpec },
    mode: "view" | "download",
  ) {
    const key = item.kind === "saved" ? item.spec.id : item.spec.tempId;
    setBusyId(key);
    try {
      let dataUrl = "";
      let mime = item.spec.mime_type;
      let fileName = item.spec.file_name;

      if (item.kind === "pending") {
        dataUrl = item.spec.data_url;
      } else {
        const row = await fetchSpecDataUrl(item.spec.id);
        if (!row) {
          toast.error("לא הצלחנו לטעון את הקובץ");
          return;
        }
        dataUrl = row.data_url;
        mime = row.mime_type || mime;
        fileName = row.file_name || fileName;
      }

      const blob = dataUrlToBlob(dataUrl, mime);
      const blobUrl = URL.createObjectURL(blob);

      if (mode === "view" && isPreviewableSpec(mime, fileName)) {
        setPreview({
          title: item.spec.title,
          notes: item.spec.notes || null,
          fileName,
          mime,
          blobUrl,
        });
        return;
      }

      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);
    } finally {
      setBusyId(null);
    }
  }

  async function removeSaved(id: string) {
    setBusyId(id);
    const { error } = await db.from("technical_specs").delete().eq("id", id);
    setBusyId(null);
    if (error) {
      toast.error("לא הצלחנו למחוק את המפרט");
      return;
    }
    toast.success("המפרט הוסר");
    await invalidateSpecs();
  }

  const totalCount = specs.length + pendingSpecs.length;

  return (
    <div className="space-y-3">
      {canEdit ? (
        <div className="rounded-lg border border-dashed border-indigo-300 bg-indigo-50/40 p-3">
          <input
            ref={fileRef}
            type="file"
            accept={SPEC_ACCEPT}
            className="hidden"
            onChange={(e) => {
              void onPickFile(e.target.files);
              e.target.value = "";
            }}
          />
          <div className="grid gap-2 sm:grid-cols-12 sm:items-end">
            <div className="sm:col-span-4">
              <label className="mb-1 block text-[11px] font-semibold text-foreground">
                שם המפרט (אופציונלי — יושלם משם הקובץ)
              </label>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="לדוגמה: ריידר להקה / תוכנית במות"
                className="h-9 bg-background text-xs"
              />
            </div>
            <div className="sm:col-span-5">
              <label className="mb-1 block text-[11px] font-semibold text-foreground">
                הערת דגש לצוות ולמחסן (אופציונלי)
              </label>
              <Input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="לדוגמה: לשים לב לעמוד 2 — 18 מיקרופונים אלחוטיים"
                className="h-9 bg-background text-xs"
              />
            </div>
            <div className="sm:col-span-3">
              <Button
                type="button"
                size="sm"
                className="h-9 w-full"
                disabled={uploading}
                onClick={() => fileRef.current?.click()}
              >
                <FileUp className="size-4" />
                {uploading ? "טוען קובץ…" : "בחר קובץ מפרט"}
              </Button>
            </div>
          </div>
          <p className="mt-1.5 text-[11px] text-muted-foreground">
            תומך ב-PDF, Excel, Word ותמונות/סקיצות (עד 6MB). מסתנכרן אוטומטית בין ההצעה לדוח האירוע בשטח.
          </p>
        </div>
      ) : null}

      {totalCount === 0 ? (
        <p className="text-xs text-muted-foreground">לא צורפו קובצי מפרט חיצוניים.</p>
      ) : (
        <ul className="space-y-2">
          {specs.map((sp) => {
            const canPrev = isPreviewableSpec(sp.mime_type, sp.file_name);
            const isBusy = busyId === sp.id;
            return (
              <li
                key={sp.id}
                className="flex flex-col gap-2 rounded-lg border border-border bg-muted/25 p-2.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <SpecFileIcon mime={sp.mime_type} fileName={sp.file_name} />
                    <span className="truncate text-xs font-bold text-foreground sm:text-sm">{sp.title}</span>
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                      {specTypeLabel(sp.mime_type, sp.file_name)}
                      {sp.file_size ? ` · ${formatBytes(sp.file_size)}` : ""}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                    {sp.file_name} · נוסף ב־{dateShort(sp.created_at)}
                    {sp.uploaded_by_name ? ` ע״י ${sp.uploaded_by_name}` : ""}
                  </p>
                  {sp.notes ? <p className="mt-0.5 text-xs font-semibold text-amber-900">דגש: {sp.notes}</p> : null}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  {onAppendQuoteNote ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-8 text-xs text-indigo-700 hover:bg-indigo-50"
                      onClick={() => onAppendQuoteNote(`המפרט הטכני המצורף ("${sp.title}") מהווה חלק בלתי נפרד מההצעה`)}
                    >
                      <Plus className="size-3.5" /> אזכר בהערות ללקוח
                    </Button>
                  ) : null}
                  {canPrev ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 text-xs"
                      disabled={isBusy}
                      onClick={() => void openSpec({ kind: "saved", spec: sp }, "view")}
                    >
                      <Eye className="size-3.5" /> צפייה
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs"
                    disabled={isBusy}
                    onClick={() => void openSpec({ kind: "saved", spec: sp }, "download")}
                  >
                    <Download className="size-3.5" /> הורדה
                  </Button>
                  {canEdit ? (
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-8 text-muted-foreground hover:bg-red-50 hover:text-red-700"
                      disabled={isBusy}
                      onClick={() => void removeSaved(sp.id)}
                      aria-label="מחיקת מפרט"
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}

          {pendingSpecs.map((sp) => (
            <li
              key={sp.tempId}
              className="flex flex-col gap-2 rounded-lg border border-dashed border-amber-400 bg-amber-50/40 p-2.5 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <SpecFileIcon mime={sp.mime_type} fileName={sp.file_name} />
                  <span className="truncate text-xs font-bold text-foreground sm:text-sm">{sp.title}</span>
                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                    ממתין לשמירת ההצעה
                  </span>
                </div>
                {sp.notes ? <p className="mt-0.5 text-xs font-semibold text-amber-900">דגש: {sp.notes}</p> : null}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {onAppendQuoteNote ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-8 text-xs text-indigo-700 hover:bg-indigo-50"
                    onClick={() => onAppendQuoteNote(`המפרט הטכני המצורף ("${sp.title}") מהווה חלק בלתי נפרד מההצעה`)}
                  >
                    <Plus className="size-3.5" /> אזכר בהערות ללקוח
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs"
                  onClick={() =>
                    void openSpec(
                      { kind: "pending", spec: sp },
                      isPreviewableSpec(sp.mime_type, sp.file_name) ? "view" : "download",
                    )
                  }
                >
                  <Eye className="size-3.5" /> בדיקה
                </Button>
                {onPendingChange ? (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-8 text-red-700 hover:bg-red-50"
                    onClick={() => onPendingChange((cur) => cur.filter((x) => x.tempId !== sp.tempId))}
                    aria-label="הסרת מפרט"
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      <SpecPreviewModal target={preview} onClose={() => setPreview(null)} />
    </div>
  );
}
// END OF FILE - src/components/specs/technical-specs.tsx
