import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  FileText,
  FileUp,
  MessageCircle,
  Phone,
  Save,
  Trash2,
  Upload,
  UserCheck,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { db } from "@/integrations/neon/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dateShort, todayISO } from "@/lib/format";
import { normalizeWaPhone } from "@/components/office/office-window";
import type { CrewDocType, CrewDocument, CrewMember, Profile } from "@/lib/types";

export type UserExtraDocument = {
  id: string;
  user_id: string;
  title: string;
  file_name: string;
  mime_type: string;
  file_size: number;
  data_url?: string;
  expiry_date: string | null;
  uploaded_by: string | null;
  created_at: string;
};

const CREW_DOC_SLOTS: { type: CrewDocType; label: string; hasExpiry: boolean }[] = [
  { type: "id_card", label: "תעודת זהות", hasExpiry: false },
  { type: "driver_license", label: "רישיון נהיגה", hasExpiry: true },
  { type: "height_license", label: "אישור עבודה בגובה", hasExpiry: true },
];

const MAX_FILE_BYTES = 6 * 1024 * 1024;
const DOC_ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xlsx,.xls,application/pdf,image/*";

function inferMime(file: File): string {
  if (file.type && file.type !== "application/octet-stream") return file.type;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf") return "application/pdf";
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "webp") return "image/webp";
  if (ext === "docx") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (ext === "doc") return "application/msword";
  if (ext === "xlsx") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  return "application/octet-stream";
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ""));
    r.onerror = () => reject(new Error("קריאת הקובץ נכשלה"));
    r.readAsDataURL(file);
  });
}

async function prepareUserDocFile(file: File): Promise<{ dataUrl: string; mime: string; size: number } | { error: string }> {
  const mime = inferMime(file);
  if (mime.startsWith("image/") && file.size > 1.2 * 1024 * 1024) {
    try {
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bmp.width * scale));
      canvas.height = Math.max(1, Math.round(bmp.height * scale));
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
        return { dataUrl, mime: "image/jpeg", size: Math.round((dataUrl.length * 3) / 4) };
      }
    } catch {
      /* fallback */
    }
  }
  if (file.size > MAX_FILE_BYTES) {
    return { error: "הקובץ גדול מ-6MB — נא לבחור קובץ קטן יותר או לכווץ את ה-PDF." };
  }
  try {
    const dataUrl = await readAsDataUrl(file);
    return { dataUrl, mime, size: file.size };
  } catch {
    return { error: "לא הצלחנו לקרוא את הקובץ." };
  }
}

function dataUrlToBlobUrl(dataUrl: string, fallbackMime: string): string {
  if (!dataUrl.startsWith("data:")) return dataUrl;
  const idx = dataUrl.indexOf(",");
  if (idx === -1) return dataUrl;
  const header = dataUrl.slice(0, idx);
  const b64 = dataUrl.slice(idx + 1);
  const mime = header.match(/data:([^;]+)/)?.[1] || fallbackMime || "application/octet-stream";
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: mime }));
}

function isPreviewable(mime: string | null | undefined, fileName: string | null | undefined): boolean {
  const m = (mime ?? "").toLowerCase();
  const n = (fileName ?? "").toLowerCase();
  return m === "application/pdf" || n.endsWith(".pdf") || m.startsWith("image/") || /\.(jpg|jpeg|png|webp)$/.test(n);
}

type PreviewState = { title: string; fileName: string; mime: string; url: string; revoke: boolean };

function DocPreviewModal({ target, onClose }: { target: PreviewState | null; onClose: () => void }) {
  useEffect(() => {
    return () => {
      if (target?.revoke && target.url) URL.revokeObjectURL(target.url);
    };
  }, [target]);

  if (!target) return null;
  const isPdf = target.mime === "application/pdf" || target.fileName.toLowerCase().endsWith(".pdf");

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-white text-black shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 bg-gray-50 px-4 py-2.5">
          <div className="min-w-0">
            <p className="truncate text-sm font-bold">{target.title}</p>
            <p className="truncate text-xs text-gray-600">{target.fileName}</p>
          </div>
          <div className="flex items-center gap-2">
            <a
              href={target.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-gray-900 hover:bg-gray-100"
            >
              <ExternalLink className="size-3.5" /> פתח בלשונית
            </a>
            <a
              href={target.url}
              download={target.fileName}
              className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              <Download className="size-3.5" /> הורדה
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
        <div className="min-h-0 flex-1 overflow-auto bg-gray-100 p-3">
          {isPdf ? (
            <iframe src={target.url} title={target.title} className="h-[72vh] w-full rounded border border-gray-300 bg-white" />
          ) : (
            <img src={target.url} alt={target.title} className="mx-auto max-h-[72vh] w-auto rounded bg-white object-contain shadow" />
          )}
        </div>
      </div>
    </div>
  );
}

export function UserIdentityAndPhoneFields({
  profile,
  disabled,
  onSaved,
}: {
  profile: Profile;
  disabled?: boolean;
  onSaved: (patch: Partial<Profile>) => void;
}) {
  const qc = useQueryClient();
  const [fullName, setFullName] = useState(profile.full_name ?? "");
  const [phone, setPhone] = useState(profile.phone ?? "");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setFullName(profile.full_name ?? "");
    setPhone(profile.phone ?? "");
  }, [profile.id, profile.full_name, profile.phone]);

  const waPhone = normalizeWaPhone(phone);

  async function saveIdentity() {
    const cleanName = fullName.trim();
    if (!cleanName) {
      toast.error("שם המשתמש אינו יכול להיות ריק");
      return;
    }
    const cleanPhone = phone.trim() || null;
    setSaving(true);

    const { error } = await db
      .from("profiles")
      .update({ full_name: cleanName, phone: cleanPhone })
      .eq("id", profile.id);

    if (error) {
      setSaving(false);
      toast.error("לא הצלחנו לשמור את פרטי המשתמש");
      return;
    }

    await db
      .from("crew_members")
      .update({ full_name: cleanName, phone: cleanPhone })
      .eq("user_id", profile.id);

    setSaving(false);
    toast.success("שם המשתמש והטלפון לוואטסאפ נשמרו וסונכרנו ללוח השיבוץ");
    onSaved({ full_name: cleanName, phone: cleanPhone });
    qc.invalidateQueries({ queryKey: ["profiles"] });
    qc.invalidateQueries({ queryKey: ["crew_members"] });
  }

  return (
    <div className="space-y-3 rounded-xl border border-indigo-200/80 bg-indigo-50/30 p-3">
      <div>
        <label htmlFor={`uname-${profile.id}`} className="mb-1 block text-xs font-semibold text-foreground">
          שם מלא של המשתמש
        </label>
        <Input
          id={`uname-${profile.id}`}
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          disabled={disabled || saving}
          className="h-10 bg-background text-sm"
        />
      </div>

      <div>
        <div className="mb-1 flex items-center justify-between gap-1">
          <label htmlFor={`uphone-${profile.id}`} className="text-xs font-semibold text-foreground">
            טלפון לשליחת וואטסאפ (סידור עבודה)
          </label>
          {waPhone ? (
            <a
              href={`https://wa.me/${waPhone}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 hover:underline"
              onClick={(e) => e.stopPropagation()}
            >
              <MessageCircle className="size-3.5" /> פתח צ׳אט
            </a>
          ) : null}
        </div>
        <div className="relative">
          <Phone className="pointer-events-none absolute end-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            id={`uphone-${profile.id}`}
            type="tel"
            dir="ltr"
            inputMode="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void saveIdentity();
              }
            }}
            placeholder="050-0000000"
            disabled={disabled || saving}
            className="h-10 bg-background pe-8 text-start text-sm font-medium"
          />
        </div>
        {!phone.trim() ? (
          <p className="mt-1 text-[11px] font-medium text-amber-800">
            לא מוגדר טלפון — הזן מספר נייד כדי לאפשר שליחת סידור עבודה בוואטסאפ.
          </p>
        ) : null}
      </div>

      <Button
        type="button"
        size="sm"
        className="h-9 w-full"
        onClick={saveIdentity}
        disabled={disabled || saving}
      >
        <Save className="size-3.5" />
        {saving ? "שומר פרטים…" : "שמור שם וטלפון לוואטסאפ"}
      </Button>
    </div>
  );
}

export function UserDocumentsPanel({
  profile,
  canEdit,
  currentUserId,
}: {
  profile: Profile;
  canEdit: boolean;
  currentUserId?: string | null;
}) {
  const qc = useQueryClient();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [extraTitle, setExtraTitle] = useState("");
  const [extraExpiry, setExtraExpiry] = useState("");
  const slotInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const extraInputRef = useRef<HTMLInputElement>(null);

  const crewMemberQ = useQuery({
    queryKey: ["user_linked_crew", profile.id, profile.email],
    queryFn: async () => {
      const byUser = await db
        .from<CrewMember[]>("crew_members")
        .select("*")
        .eq("user_id", profile.id)
        .limit(1);
      if (byUser.data?.[0]) return byUser.data[0];

      if (profile.email) {
        const byEmail = await db
          .from<CrewMember[]>("crew_members")
          .select("*")
          .eq("email", profile.email)
          .limit(1);
        if (byEmail.data?.[0]) return byEmail.data[0];
      }
      return null;
    },
  });

  const crewMember = crewMemberQ.data ?? null;

  const crewDocsQ = useQuery({
    queryKey: ["crew_documents", crewMember?.id ?? "none"],
    enabled: Boolean(crewMember?.id),
    queryFn: async () => {
      if (!crewMember?.id) return [] as CrewDocument[];
      const { data, error } = await db
        .from<CrewDocument[]>("crew_documents")
        .select("*")
        .eq("crew_member_id", crewMember.id);
      if (error) return [] as CrewDocument[];
      return data ?? [];
    },
  });

  const extraDocsQ = useQuery({
    queryKey: ["user_documents", profile.id],
    queryFn: async () => {
      const { data, error } = await db
        .from<UserExtraDocument[]>("user_documents")
        .select("id, user_id, title, file_name, mime_type, file_size, expiry_date, uploaded_by, created_at")
        .eq("user_id", profile.id)
        .order("created_at", { ascending: false });
      if (error) return [] as UserExtraDocument[];
      return data ?? [];
    },
  });

  async function ensureCrewMemberForDocs(): Promise<CrewMember | null> {
    if (crewMember) {
      if (!crewMember.user_id) {
        await db.from("crew_members").update({ user_id: profile.id, phone: profile.phone ?? crewMember.phone }).eq("id", crewMember.id);
      }
      return crewMember;
    }
    const newId = crypto.randomUUID();
    const payload = {
      id: newId,
      full_name: profile.full_name,
      nickname: profile.nickname ?? null,
      phone: profile.phone ?? null,
      role_title: profile.role === "warehouse" ? "מחסן" : "איש צוות",
      crew_roles: [],
      hourly_rate: profile.hourly_rate ?? null,
      is_active: profile.is_active,
      user_id: profile.id,
      email: profile.email || null,
    };
    const { error } = await db.from("crew_members").insert(payload);
    if (error) {
      toast.error("לא הצלחנו לקשר כרטיס איש צוות למשתמש");
      return null;
    }
    await crewMemberQ.refetch();
    qc.invalidateQueries({ queryKey: ["crew_members"] });
    return payload as CrewMember;
  }

  async function uploadCrewSlotDoc(docType: CrewDocType, file: File | undefined, currentExpiry?: string | null) {
    if (!file) return;
    setBusyKey(docType);
    try {
      const prep = await prepareUserDocFile(file);
      if ("error" in prep) {
        toast.error(prep.error);
        return;
      }
      const member = await ensureCrewMemberForDocs();
      if (!member) return;

      const existing = (crewDocsQ.data ?? []).find((d) => d.doc_type === docType);
      const now = new Date().toISOString();
      if (existing) {
        const { error } = await db
          .from("crew_documents")
          .update({
            file_url: prep.dataUrl,
            file_name: file.name,
            mime: prep.mime,
            size: prep.size,
            expiry_date: currentExpiry || existing.expiry_date || null,
            uploaded_by: currentUserId ?? null,
            updated_at: now,
          })
          .eq("id", existing.id);
        if (error) {
          toast.error("שמירת המסמך נכשלה");
          return;
        }
      } else {
        const { error } = await db.from("crew_documents").insert({
          id: crypto.randomUUID(),
          crew_member_id: member.id,
          doc_type: docType,
          file_url: prep.dataUrl,
          file_name: file.name,
          mime: prep.mime,
          size: prep.size,
          expiry_date: currentExpiry || null,
          uploaded_by: currentUserId ?? null,
          uploaded_at: now,
          updated_at: now,
        });
        if (error) {
          toast.error("העלאת המסמך נכשלה");
          return;
        }
      }
      toast.success("המסמך נשמר בכרטיס העובד");
      await crewDocsQ.refetch();
      qc.invalidateQueries({ queryKey: ["crew_documents"] });
    } finally {
      setBusyKey(null);
    }
  }

  async function updateSlotExpiry(doc: CrewDocument, expiryDate: string) {
    setBusyKey(`exp-${doc.id}`);
    const { error } = await db
      .from("crew_documents")
      .update({ expiry_date: expiryDate || null, updated_at: new Date().toISOString() })
      .eq("id", doc.id);
    setBusyKey(null);
    if (error) {
      toast.error("לא הצלחנו לעדכן את תאריך התוקף");
      return;
    }
    toast.success("תאריך התוקף עודכן");
    void crewDocsQ.refetch();
  }

  async function deleteCrewSlotDoc(doc: CrewDocument) {
    setBusyKey(doc.id);
    const { error } = await db.from("crew_documents").delete().eq("id", doc.id);
    setBusyKey(null);
    if (error) {
      toast.error("לא הצלחנו למחוק את המסמך");
      return;
    }
    toast.success("המסמך הוסר");
    void crewDocsQ.refetch();
  }

  function openCrewDoc(doc: CrewDocument, label: string, mode: "view" | "download") {
    const fileName = doc.file_name || `${label}.jpg`;
    const mime = doc.mime || "image/jpeg";
    const url = dataUrlToBlobUrl(doc.file_url, mime);
    const revoke = url !== doc.file_url;
    if (mode === "view" && isPreviewable(mime, fileName)) {
      setPreview({ title: `${profile.full_name} — ${label}`, fileName, mime, url, revoke });
      return;
    }
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (revoke) setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  async function uploadExtraDoc(file: File | undefined) {
    if (!file) return;
    setBusyKey("extra");
    try {
      const prep = await prepareUserDocFile(file);
      if ("error" in prep) {
        toast.error(prep.error);
        return;
      }
      const cleanTitle = extraTitle.trim() || file.name.replace(/\.[^/.]+$/, "");
      const { error } = await db.from("user_documents").insert({
        id: crypto.randomUUID(),
        user_id: profile.id,
        title: cleanTitle,
        file_name: file.name,
        mime_type: prep.mime,
        file_size: prep.size,
        data_url: prep.dataUrl,
        expiry_date: extraExpiry || null,
        uploaded_by: currentUserId ?? null,
      });
      if (error) {
        toast.error("שמירת המסמך נכשלה — ודא שהרצת את סקריפט ה-SQL החדש ב-Neon ולחצת Refresh schema");
        return;
      }
      setExtraTitle("");
      setExtraExpiry("");
      toast.success(`המסמך "${cleanTitle}" נוסף למשתמש`);
      await extraDocsQ.refetch();
    } finally {
      setBusyKey(null);
    }
  }

  async function openExtraDoc(doc: UserExtraDocument, mode: "view" | "download") {
    setBusyKey(doc.id);
    try {
      const { data, error } = await db
        .from<{ data_url: string }[]>("user_documents")
        .select("data_url")
        .eq("id", doc.id)
        .limit(1);
      if (error || !data?.[0]?.data_url) {
        toast.error("לא הצלחנו לטעון את הקובץ");
        return;
      }
      const url = dataUrlToBlobUrl(data[0].data_url, doc.mime_type);
      const revoke = url !== data[0].data_url;
      if (mode === "view" && isPreviewable(doc.mime_type, doc.file_name)) {
        setPreview({ title: `${profile.full_name} — ${doc.title}`, fileName: doc.file_name, mime: doc.mime_type, url, revoke });
        return;
      }
      const a = document.createElement("a");
      a.href = url;
      a.download = doc.file_name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (revoke) setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } finally {
      setBusyKey(null);
    }
  }

  async function deleteExtraDoc(id: string) {
    setBusyKey(id);
    const { error } = await db.from("user_documents").delete().eq("id", id);
    setBusyKey(null);
    if (error) {
      toast.error("לא הצלחנו למחוק את המסמך");
      return;
    }
    toast.success("המסמך נמחק");
    void extraDocsQ.refetch();
  }

  const today = todayISO();
  const crewDocs = crewDocsQ.data ?? [];
  const extraDocs = extraDocsQ.data ?? [];

  return (
    <div className="rounded-xl border border-border bg-card p-3.5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-foreground">מסמכי עובד ורישיונות</h3>
          <p className="text-xs text-muted-foreground">
            תעודת זהות, רישיון נהיגה, אישור גובה ומסמכי העסקה — מסתנכרן אוטומטית עם כרטיס הצוות והמסמכים האישיים של העובד
          </p>
        </div>
        {crewMember ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-900">
            <UserCheck className="size-3.5" /> מקושר לכרטיס צוות
          </span>
        ) : null}
      </div>

      <div className="grid gap-2.5 sm:grid-cols-3">
        {CREW_DOC_SLOTS.map((slot) => {
          const doc = crewDocs.find((d) => d.doc_type === slot.type);
          const isExpired = Boolean(doc?.expiry_date && doc.expiry_date < today);
          const isBusy = busyKey === slot.type || (doc && busyKey === doc.id);

          return (
            <div
              key={slot.type}
              className={`flex flex-col justify-between rounded-xl border p-3 ${
                isExpired
                  ? "border-red-300 bg-red-50/50"
                  : doc
                    ? "border-emerald-200 bg-emerald-50/30"
                    : "border-border bg-muted/20"
              }`}
            >
              <div>
                <input
                  ref={(el) => { slotInputRefs.current[slot.type] = el; }}
                  type="file"
                  accept={DOC_ACCEPT}
                  className="hidden"
                  onChange={(e) => {
                    void uploadCrewSlotDoc(slot.type, e.target.files?.[0], doc?.expiry_date);
                    e.target.value = "";
                  }}
                />
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-bold text-foreground">{slot.label}</span>
                  {doc ? (
                    isExpired ? (
                      <span className="inline-flex items-center gap-0.5 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-800">
                        <AlertTriangle className="size-3" /> פג תוקף
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-0.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                        <CheckCircle2 className="size-3" /> קיים
                      </span>
                    )
                  ) : (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">חסר</span>
                  )}
                </div>

                {doc ? (
                  <p className="mt-1 truncate text-[11px] text-muted-foreground" title={doc.file_name ?? ""}>
                    {doc.file_name || "קובץ שמור"} · {dateShort(doc.updated_at || doc.uploaded_at)}
                  </p>
                ) : (
                  <p className="mt-1 text-[11px] text-muted-foreground">טרם הועלה קובץ</p>
                )}

                {slot.hasExpiry && doc ? (
                  <div className="mt-2">
                    <label className="mb-0.5 block text-[10px] font-medium text-muted-foreground">תוקף רישיון</label>
                    <Input
                      type="date"
                      value={doc.expiry_date ?? ""}
                      disabled={!canEdit || busyKey === `exp-${doc.id}`}
                      onChange={(e) => void updateSlotExpiry(doc, e.target.value)}
                      className="h-7 bg-background px-2 text-xs"
                    />
                  </div>
                ) : null}
              </div>

              <div className="mt-2.5 flex flex-wrap items-center gap-1 border-t border-border/50 pt-2">
                {doc ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 flex-1 bg-background px-2 text-[11px]"
                      onClick={() => openCrewDoc(doc, slot.label, isPreviewable(doc.mime, doc.file_name) ? "view" : "download")}
                    >
                      <Eye className="size-3" /> צפייה
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 bg-background px-2 text-[11px]"
                      onClick={() => openCrewDoc(doc, slot.label, "download")}
                      title="הורדה"
                    >
                      <Download className="size-3" />
                    </Button>
                  </>
                ) : null}
                {canEdit ? (
                  <Button
                    type="button"
                    size="sm"
                    variant={doc ? "ghost" : "outline"}
                    className="h-7 flex-1 px-2 text-[11px]"
                    disabled={Boolean(isBusy)}
                    onClick={() => slotInputRefs.current[slot.type]?.click()}
                  >
                    <Upload className="size-3" /> {isBusy ? "מעלה…" : doc ? "החלף" : "העלה קובץ"}
                  </Button>
                ) : null}
                {doc && canEdit ? (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-7 text-red-700 hover:bg-red-50"
                    disabled={Boolean(isBusy)}
                    onClick={() => void deleteCrewSlotDoc(doc)}
                    aria-label={`מחיקת ${slot.label}`}
                  >
                    <Trash2 className="size-3" />
                  </Button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-3.5 border-t border-border pt-3">
        <p className="mb-2 text-xs font-bold text-foreground">מסמכים נוספים של המשתמש (טופס 101 / חוזה / אישורים)</p>

        {canEdit ? (
          <div className="mb-2.5 grid gap-2 rounded-lg border border-dashed border-border bg-muted/20 p-2.5 sm:grid-cols-12 sm:items-end">
            <input
              ref={extraInputRef}
              type="file"
              accept={DOC_ACCEPT}
              className="hidden"
              onChange={(e) => {
                void uploadExtraDoc(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <div className="sm:col-span-5">
              <label className="mb-1 block text-[11px] font-medium text-muted-foreground">תיאור המסמך</label>
              <Input
                value={extraTitle}
                onChange={(e) => setExtraTitle(e.target.value)}
                placeholder="לדוגמה: טופס 101 / חוזה העסקה / רישיון מלגזה"
                className="h-8 bg-background text-xs"
              />
            </div>
            <div className="sm:col-span-4">
              <label className="mb-1 block text-[11px] font-medium text-muted-foreground">תאריך תוקף (לא חובה)</label>
              <Input
                type="date"
                value={extraExpiry}
                onChange={(e) => setExtraExpiry(e.target.value)}
                className="h-8 bg-background text-xs"
              />
            </div>
            <div className="sm:col-span-3">
              <Button
                type="button"
                size="sm"
                className="h-8 w-full text-xs"
                disabled={busyKey === "extra"}
                onClick={() => extraInputRef.current?.click()}
              >
                <FileUp className="size-3.5" /> {busyKey === "extra" ? "מעלה…" : "בחר והעלה קובץ"}
              </Button>
            </div>
          </div>
        ) : null}

        {extraDocs.length > 0 ? (
          <ul className="space-y-1.5">
            {extraDocs.map((doc) => {
              const expired = Boolean(doc.expiry_date && doc.expiry_date < today);
              return (
                <li
                  key={doc.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <FileText className="size-4 shrink-0 text-indigo-600" />
                    <div className="min-w-0">
                      <p className="truncate font-bold text-foreground">{doc.title}</p>
                      <p className="truncate text-[11px] text-muted-foreground">
                        {doc.file_name} · הועלה ב־{dateShort(doc.created_at)}
                        {doc.expiry_date ? (
                          <span className={expired ? "ms-1.5 font-bold text-red-700" : "ms-1.5"}>
                            · תוקף: {dateShort(doc.expiry_date)}{expired ? " (פג תוקף!)" : ""}
                          </span>
                        ) : null}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    {isPreviewable(doc.mime_type, doc.file_name) ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-[11px]"
                        disabled={busyKey === doc.id}
                        onClick={() => void openExtraDoc(doc, "view")}
                      >
                        <Eye className="size-3" /> צפייה
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-[11px]"
                      disabled={busyKey === doc.id}
                      onClick={() => void openExtraDoc(doc, "download")}
                    >
                      <Download className="size-3" /> הורדה
                    </Button>
                    {canEdit ? (
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="size-7 text-red-700 hover:bg-red-50"
                        disabled={busyKey === doc.id}
                        onClick={() => void deleteExtraDoc(doc.id)}
                        aria-label="מחיקת מסמך"
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">אין מסמכים נוספים שמורים למשתמש זה.</p>
        )}
      </div>

      <DocPreviewModal target={preview} onClose={() => setPreview(null)} />
    </div>
  );
}
// END OF FILE - src/components/users/user-edit-sections.tsx
