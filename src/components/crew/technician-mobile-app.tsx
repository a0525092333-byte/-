import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Building2,
  CalendarDays,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  List,
  LogOut,
  MapPin,
  Navigation,
  Phone,
  Play,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Search,
  Square,
  Trash2,
  Truck,
  Users,
  X,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "@/hooks/use-session";
import { getAccessToken, signOut } from "@/integrations/neon/auth";
import { db } from "@/integrations/neon/client";
import { fetchEventReport, type EventReport } from "@/lib/event-report";
import { notifyDataChanged } from "@/lib/data-events";

export type TechnicianTab = "attendance" | "assignments" | "venues" | "hours";

type CrewMobileDay = {
  id: string;
  event_id: string;
  day_date: string;
  warehouse_time: string | null;
  ready_time: string | null;
  start_time: string | null;
  end_time: string | null;
  notes: string | null;
  sort_order: number;
};

type CrewAssignedEvent = {
  id: string;
  quote_id: string | null;
  title: string;
  event_type: string;
  event_date: string;
  start_date: string | null;
  end_date: string | null;
  warehouse_time: string | null;
  ready_time: string | null;
  start_time: string | null;
  end_time: string | null;
  venue: string | null;
  address: string | null;
  waze_query: string | null;
  waze_source: "event_address" | "quote_address" | "venue" | "none";
  contact_name: string;
  contact_phone: string | null;
  my_role: string;
  docs_count: number;
  days: CrewMobileDay[];
};

type CrewTimeEntry = {
  id: string;
  user_id: string;
  work_date: string;
  start_time: string | null;
  end_time: string | null;
  break_minutes: number | null;
  day_type: string | null;
  shift_type: string | null;
  travel_km?: number | null;
  travel_amount?: number | null;
  event_id: string | null;
  event_title?: string | null;
  event_venue?: string | null;
  note: string | null;
  status: string | null;
  approved_at: string | null;
  entry_source: string | null;
};

type CrewExpenseItem = {
  id: string;
  time_entry_id: string | null;
  event_id: string | null;
  work_date: string;
  amount: number | string;
  description: string | null;
  file_name: string | null;
  mime: string | null;
  data_url?: string | null;
  status: string;
  created_at: string;
};

type CrewPersonalDoc = {
  id: string;
  crew_member_id: string;
  doc_type: string | null;
  file_url: string | null;
  file_name: string | null;
  mime: string | null;
  expiry_date: string | null;
  uploaded_at: string | null;
};

type BootstrapResponse = {
  ok: boolean;
  todayISO: string;
  monthKey: string;
  profile: {
    id: string;
    full_name: string;
    first_name: string;
    email: string;
    phone: string | null;
    role: string;
  };
  activeEntry: CrewTimeEntry | null;
  monthEntries: CrewTimeEntry[];
  assignedEvents: CrewAssignedEvent[];
  myDocuments: CrewPersonalDoc[];
  expenses: CrewExpenseItem[];
};

type EventAttachmentRow = {
  id: string;
  file_name?: string | null;
  title?: string | null;
  file_url?: string | null;
  data_url?: string | null;
  mime?: string | null;
};

function currentMonthISO(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function shiftMonthISO(monthKey: string, delta: number): string {
  const [y, m] = monthKey.split("-").map(Number);
  if (!y || !m) return currentMonthISO();
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function formatMonthLabelHe(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  if (!y || !m) return monthKey;
  const d = new Date(y, m - 1, 1);
  return d.toLocaleDateString("he-IL", { month: "long", year: "numeric" });
}

function formatHebrewTodayHeader(isoDate?: string): string {
  const base = isoDate ? new Date(`${isoDate}T12:00:00`) : new Date();
  if (Number.isNaN(base.getTime())) return "";
  return base.toLocaleDateString("he-IL", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function formatShortDateHe(isoDate?: string | null): string {
  if (!isoDate) return "—";
  const clean = String(isoDate).slice(0, 10);
  const d = new Date(`${clean}T12:00:00`);
  if (Number.isNaN(d.getTime())) return clean;
  return d.toLocaleDateString("he-IL", {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
  });
}

function shortTime(t?: string | null): string {
  if (!t) return "—";
  const m = /^(\d{1,2}:\d{2})/.exec(String(t).trim());
  return m ? m[1].padStart(5, "0") : String(t).slice(0, 5);
}

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, "0");
}

function formatHMS(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
}

function computeElapsedSeconds(workDate?: string | null, startTime?: string | null, nowMs = Date.now()): number {
  if (!startTime) return 0;
  const datePart = (workDate ? String(workDate).slice(0, 10) : new Date().toISOString().slice(0, 10)).trim();
  const timePart = String(startTime).trim().slice(0, 8);
  const normalizedTime = /^\d{2}:\d{2}$/.test(timePart) ? `${timePart}:00` : timePart;
  const parsed = new Date(`${datePart}T${normalizedTime}`);
  if (!Number.isNaN(parsed.getTime())) {
    return Math.max(0, Math.floor((nowMs - parsed.getTime()) / 1000));
  }
  return 0;
}

function calcEntryHours(entry: CrewTimeEntry): number {
  if (!entry.start_time || !entry.end_time) return 0;
  const [sh, sm] = String(entry.start_time).split(":").map(Number);
  const [eh, em] = String(entry.end_time).split(":").map(Number);
  if ([sh, sm, eh, em].some((x) => Number.isNaN(x))) return 0;
  let mins = eh * 60 + em - (sh * 60 + sm);
  if (mins < 0) mins += 24 * 60;
  mins = Math.max(0, mins - (Number(entry.break_minutes) || 0));
  return Math.round((mins / 60) * 100) / 100;
}

function buildWazeUrl(query?: string | null): string | null {
  const clean = String(query || "").trim();
  if (!clean) return null;
  return `https://waze.com/ul?q=${encodeURIComponent(clean)}&navigate=yes`;
}

function eventOccursOnDate(ev: CrewAssignedEvent, targetISO: string): boolean {
  if (ev.event_date === targetISO) return true;
  if (ev.days?.some((d) => String(d.day_date).slice(0, 10) === targetISO)) return true;
  if (ev.start_date && ev.end_date && ev.start_date <= targetISO && targetISO <= ev.end_date) return true;
  return false;
}

function formatEventBannerLine(ev: CrewAssignedEvent): string {
  const title = ev.title.trim();
  const venue = (ev.venue || "").trim();
  if (venue && !title.includes(venue)) {
    return `${title} — ${venue}`;
  }
  return title;
}

async function compressReceiptPhoto(file: File): Promise<{ dataUrl: string; mime: string }> {
  if (!file.type.startsWith("image/")) {
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ dataUrl: String(reader.result || ""), mime: file.type || "application/pdf" });
      reader.onerror = () => reject(new Error("לא הצלחנו לקרוא את הקובץ"));
      reader.readAsDataURL(file);
    });
  }
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1400 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("שגיאה בעיבוד התמונה");
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return {
    dataUrl: canvas.toDataURL("image/jpeg", 0.82),
    mime: "image/jpeg",
  };
}

async function authedApiFetch<T = any>(input: string, init: RequestInit = {}): Promise<T> {
  const token = await getAccessToken();
  const headers: Record<string, string> = {
    accept: "application/json",
    ...(init.body ? { "content-type": "application/json" } : {}),
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  const res = await fetch(input, { ...init, headers });
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.ok === false) {
    throw new Error(data?.message || `בקשה נכשלה (${res.status})`);
  }
  return data as T;
}

export function NsBrandLogo({ className = "h-10 w-auto", darkText = true }: { className?: string; darkText?: boolean }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 88" fill="none" className={className} aria-label="N&S Multimedia">
      <defs>
        <linearGradient id="nsBrandGold" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#FFE07D" />
          <stop offset="50%" stopColor="#E5B842" />
          <stop offset="100%" stopColor="#B8891E" />
        </linearGradient>
      </defs>
      <g stroke="url(#nsBrandGold)" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="82,16 62,36 82,56" />
        <polyline points="60,16 40,36 60,56" />
        <polyline points="38,16 18,36 38,56" />
      </g>
      <text
        x="180"
        y="53"
        textAnchor="middle"
        fill={darkText ? "#0F172A" : "#F8FAFC"}
        fontFamily="Heebo, system-ui, -apple-system, sans-serif"
        fontWeight="900"
        fontSize="48"
        letterSpacing="1"
      >
        N&amp;S
      </text>
      <g stroke="url(#nsBrandGold)" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="278,16 298,36 278,56" />
        <polyline points="300,16 320,36 300,56" />
        <polyline points="322,16 342,36 322,56" />
      </g>
      <text
        x="180"
        y="78"
        textAnchor="middle"
        fill={darkText ? "#926C15" : "#EAB93E"}
        fontFamily="Heebo, system-ui, -apple-system, sans-serif"
        fontWeight="800"
        fontSize="14.5"
        letterSpacing="5.5"
      >
        MULTIMEDIA
      </text>
    </svg>
  );
}

export function TechnicianMobileApp({ initialTab = "attendance" }: { initialTab?: TechnicianTab }) {
  const { profile } = useSession();
  const qc = useQueryClient();

  const [tab, setTab] = useState<TechnicianTab>(initialTab);
  const [monthKey, setMonthKey] = useState<string>(() => currentMonthISO());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [clockBusy, setClockBusy] = useState(false);

  const [clockOutSheetOpen, setClockOutSheetOpen] = useState(false);
  const [clockOutNote, setClockOutNote] = useState("");
  const [expenseModalOpen, setExpenseModalOpen] = useState(false);
  const [expenseAmount, setExpenseAmount] = useState("");
  const [expenseDesc, setExpenseDesc] = useState("");
  const [expenseFile, setExpenseFile] = useState<{ name: string; mime: string; dataUrl: string } | null>(null);
  const [expenseBusy, setExpenseBusy] = useState(false);

  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [manualDate, setManualDate] = useState("");
  const [manualStart, setManualStart] = useState("08:00");
  const [manualEnd, setManualEnd] = useState("17:00");
  const [manualEventId, setManualEventId] = useState("");
  const [manualNote, setManualNote] = useState("");
  const [manualBusy, setManualBusy] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<CrewTimeEntry | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);

  const [assignmentsView, setAssignmentsView] = useState<"agenda" | "month">("agenda");
  const [showPastEvents, setShowPastEvents] = useState(false);
  const [venueQuery, setVenueQuery] = useState("");

  const [reportEventId, setReportEventId] = useState<string | null>(null);
  const receiptInputRef = useRef<HTMLInputElement>(null);

  const profileId = profile?.id ? String(profile.id) : "";

  const bootstrapQ = useQuery({
    queryKey: ["crew_mobile_bootstrap", profileId, monthKey],
    queryFn: () => authedApiFetch<BootstrapResponse>(`/api/crew-mobile/bootstrap?month=${encodeURIComponent(monthKey)}`),
    refetchInterval: 45_000,
    staleTime: 10_000,
  });

  const data = bootstrapQ.data;
  const activeEntry = data?.activeEntry ?? null;
  const todayISO = data?.todayISO || new Date().toISOString().slice(0, 10);

  useEffect(() => {
    if (!manualDate && todayISO) setManualDate(todayISO);
  }, [todayISO, manualDate]);

  useEffect(() => {
    if (!activeEntry) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [activeEntry]);

  const elapsedSec = useMemo(() => {
    if (!activeEntry) return 0;
    return computeElapsedSeconds(activeEntry.work_date, activeEntry.start_time, nowMs);
  }, [activeEntry, nowMs]);

  const assignedEvents = data?.assignedEvents ?? [];

  const todayEvent = useMemo(() => {
    return assignedEvents.find((ev) => eventOccursOnDate(ev, todayISO)) ?? null;
  }, [assignedEvents, todayISO]);

  const nextUpcomingEvent = useMemo(() => {
    return (
      assignedEvents.find((ev) => {
        const endOrDate = ev.end_date || ev.event_date;
        return endOrDate > todayISO;
      }) ?? null
    );
  }, [assignedEvents, todayISO]);

  const primaryHomeEvent = todayEvent ?? nextUpcomingEvent;

  const filteredAgendaEvents = useMemo(() => {
    if (showPastEvents) return assignedEvents;
    return assignedEvents.filter((ev) => (ev.end_date || ev.event_date) >= todayISO);
  }, [assignedEvents, showPastEvents, todayISO]);

  const monthEntries = data?.monthEntries ?? [];
  const totalMonthHours = useMemo(() => {
    return Math.round(monthEntries.reduce((acc, e) => acc + calcEntryHours(e), 0) * 100) / 100;
  }, [monthEntries]);

  const reportQ = useQuery({
    queryKey: ["event_report", reportEventId],
    enabled: Boolean(reportEventId),
    queryFn: async () => {
      const res = await fetchEventReport(reportEventId as string);
      if (!res.ok) throw new Error(res.message);
      return res.report;
    },
  });

  const attachmentsQ = useQuery({
    queryKey: ["crew_event_attachments", reportEventId],
    enabled: Boolean(reportEventId),
    queryFn: async () => {
      const [docsRes, specsRes] = await Promise.all([
        db.from<EventAttachmentRow[]>("documents").select("*").eq("event_id", reportEventId as string),
        db.from<EventAttachmentRow[]>("technical_specs").select("*").eq("event_id", reportEventId as string),
      ]);
      const docs = Array.isArray(docsRes?.data) ? docsRes.data : [];
      const specs = Array.isArray(specsRes?.data) ? specsRes.data : [];
      return [...specs, ...docs];
    },
  });

  const refreshAll = useCallback(async () => {
    await qc.invalidateQueries({ queryKey: ["crew_mobile_bootstrap"] });
    notifyDataChanged("attendance");
  }, [qc]);

  async function handleClockIn() {
    if (clockBusy) return;
    setClockBusy(true);
    try {
      await authedApiFetch("/api/crew-mobile/clock-in", {
        method: "POST",
        body: JSON.stringify({ event_id: todayEvent?.id || null }),
      });
      await refreshAll();
      toast.success("נכנסת למשמרת בהצלחה");
    } catch (err: any) {
      toast.error(err?.message || "לא הצלחנו לפתוח משמרת");
    } finally {
      setClockBusy(false);
    }
  }

  async function confirmClockOut() {
    if (!activeEntry || clockBusy) return;
    setClockBusy(true);
    try {
      await authedApiFetch("/api/crew-mobile/clock-out", {
        method: "POST",
        body: JSON.stringify({
          entry_id: activeEntry.id,
          note: clockOutNote.trim() || undefined,
        }),
      });
      setClockOutSheetOpen(false);
      setClockOutNote("");
      await refreshAll();
      toast.success("המשמרת הסתיימה ונשמרה");
    } catch (err: any) {
      toast.error(err?.message || "לא הצלחנו לסיים את המשמרת");
    } finally {
      setClockBusy(false);
    }
  }

  async function handleReceiptFileChange(file: File | null | undefined) {
    if (!file) return;
    try {
      const compressed = await compressReceiptPhoto(file);
      setExpenseFile({ name: file.name, mime: compressed.mime, dataUrl: compressed.dataUrl });
    } catch (err: any) {
      toast.error(err?.message || "שגיאה בקריאת הקובץ");
    }
  }

  async function submitExpense() {
    if (expenseBusy) return;
    const amt = Number(expenseAmount) || 0;
    if (amt <= 0 && !expenseFile) {
      toast.error("נא להזין סכום או לצלם קבלה");
      return;
    }
    setExpenseBusy(true);
    try {
      await authedApiFetch("/api/crew-mobile/expenses", {
        method: "POST",
        body: JSON.stringify({
          amount: amt,
          description: expenseDesc.trim() || null,
          work_date: activeEntry?.work_date || todayISO,
          time_entry_id: activeEntry?.id || null,
          event_id: todayEvent?.id || activeEntry?.event_id || null,
          file_name: expenseFile?.name || null,
          mime: expenseFile?.mime || null,
          data_url: expenseFile?.dataUrl || null,
        }),
      });
      setExpenseAmount("");
      setExpenseDesc("");
      setExpenseFile(null);
      setExpenseModalOpen(false);
      await refreshAll();
      toast.success("ההוצאה / הקבלה נשמרה");
    } catch (err: any) {
      toast.error(err?.message || "שמירת הקבלה נכשלה");
    } finally {
      setExpenseBusy(false);
    }
  }

  async function submitManualShift() {
    if (manualBusy) return;
    if (!manualDate || !manualStart || !manualEnd) {
      toast.error("נא למלא תאריך, שעת כניסה ושעת יציאה");
      return;
    }
    setManualBusy(true);
    try {
      await authedApiFetch("/api/crew-mobile/manual-entry", {
        method: "POST",
        body: JSON.stringify({
          work_date: manualDate,
          start_time: manualStart,
          end_time: manualEnd,
          event_id: manualEventId || null,
          note: manualNote.trim() || null,
        }),
      });
      setManualModalOpen(false);
      setManualNote("");
      await refreshAll();
      toast.success("דיווח המשמרת נוסף");
    } catch (err: any) {
      toast.error(err?.message || "הוספת המשמרת נכשלה");
    } finally {
      setManualBusy(false);
    }
  }

  async function confirmDeleteShift() {
    if (!deleteTarget || deleteBusy) return;
    setDeleteBusy(true);
    const targetId = deleteTarget.id;
    try {
      await authedApiFetch(`/api/shifts/${encodeURIComponent(targetId)}`, {
        method: "DELETE",
      });
      qc.setQueryData<BootstrapResponse | undefined>(["crew_mobile_bootstrap", profileId, monthKey], (prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          activeEntry: prev.activeEntry?.id === targetId ? null : prev.activeEntry,
          monthEntries: prev.monthEntries.filter((e) => e.id !== targetId),
        };
      });
      setDeleteTarget(null);
      notifyDataChanged("attendance");
      toast.success("דיווח המשמרת נמחק");
    } catch (err: any) {
      toast.error(err?.message || "מחיקת המשמרת נכשלה");
    } finally {
      setDeleteBusy(false);
    }
  }

  async function handleConfirmLogout() {
    if (logoutBusy) return;
    setLogoutBusy(true);
    try {
      await signOut();
      window.location.href = "/login";
    } catch {
      setLogoutBusy(false);
    }
  }

  const firstName = useMemo(() => {
    const raw = data?.profile?.first_name || profile?.full_name || "טכנאי";
    return String(raw).trim().split(/\s+/)[0] || "טכנאי";
  }, [data?.profile?.first_name, profile?.full_name]);

  const homeWazeUrl = buildWazeUrl(primaryHomeEvent?.waze_query);
  const homePhone = primaryHomeEvent?.contact_phone || null;

  const knownVenuesPreview = useMemo(() => {
    const map = new Map<string, { name: string; address: string | null; waze: string | null }>();
    for (const ev of assignedEvents) {
      const vName = (ev.venue || "").trim();
      if (!vName) continue;
      if (!map.has(vName)) {
        map.set(vName, {
          name: vName,
          address: ev.address,
          waze: buildWazeUrl(ev.waze_query),
        });
      }
    }
    const list = Array.from(map.values());
    const q = venueQuery.trim().toLowerCase();
    return q ? list.filter((v) => `${v.name} ${v.address || ""}`.toLowerCase().includes(q)) : list;
  }, [assignedEvents, venueQuery]);

  const miniMonthCells = useMemo(() => {
    const [y, m] = monthKey.split("-").map(Number);
    if (!y || !m) return [];
    const firstDow = new Date(y, m - 1, 1).getDay();
    const totalDays = new Date(y, m, 0).getDate();
    const cells: Array<{ day: number | null; iso: string | null; events: CrewAssignedEvent[] }> = [];
    for (let i = 0; i < firstDow; i++) cells.push({ day: null, iso: null, events: [] });
    for (let d = 1; d <= totalDays; d++) {
      const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const evs = assignedEvents.filter((ev) => eventOccursOnDate(ev, iso));
      cells.push({ day: d, iso, events: evs });
    }
    return cells;
  }, [monthKey, assignedEvents]);

  return (
    <div dir="rtl" className="min-h-[100dvh] bg-white text-slate-900 flex flex-col select-none print:bg-white">
      <header className="sticky top-0 z-20 flex items-center justify-between border-b border-slate-100 bg-white/95 px-4 py-3 backdrop-blur-xs print:hidden">
        <div className="min-w-0">
          <h1 className="truncate text-lg font-extrabold tracking-tight text-slate-900">שלום, {firstName}</h1>
          <p className="text-xs font-medium text-slate-500">{formatHebrewTodayHeader(todayISO)}</p>
        </div>
        <div className="shrink-0 ps-3">
          <NsBrandLogo className="h-10 w-auto" darkText />
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 pb-24 pt-3 print:hidden">
        {bootstrapQ.isLoading ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 py-16 text-slate-400">
            <RefreshCw className="size-7 animate-spin text-emerald-600" />
            <p className="text-base font-medium">טוען נתוני שטח…</p>
          </div>
        ) : bootstrapQ.isError ? (
          <div className="my-auto rounded-2xl border border-red-200 bg-red-50 p-5 text-center">
            <p className="text-base font-bold text-red-800">לא הצלחנו לטעון את הנתונים</p>
            <p className="mt-1 text-sm text-red-600">{(bootstrapQ.error as Error)?.message || "בדוק חיבור אינטרנט"}</p>
            <button
              type="button"
              onClick={() => void bootstrapQ.refetch()}
              className="mt-4 inline-flex h-11 items-center gap-2 rounded-xl bg-red-600 px-5 text-sm font-bold text-white"
            >
              <RefreshCw className="size-4" /> נסה שוב
            </button>
          </div>
        ) : null}

        {!bootstrapQ.isLoading && !bootstrapQ.isError && tab === "attendance" ? (
          <div className="flex flex-1 flex-col justify-between py-2">
            <div className="my-auto flex flex-col items-center justify-center py-4 text-center">
              {activeEntry ? (
                <div className="inline-flex items-center gap-2 rounded-full bg-emerald-50 px-3.5 py-1 text-sm font-bold text-emerald-700">
                  <span className="size-2.5 animate-pulse rounded-full bg-emerald-500" />
                  <span>במשמרת פעילה מ-{shortTime(activeEntry.start_time)}</span>
                </div>
              ) : (
                <p className="text-base font-semibold text-slate-400">לא במשמרת</p>
              )}

              <div
                dir="ltr"
                className={`mt-3 font-mono text-[54px] leading-none font-extrabold tracking-tight tabular-nums ${
                  activeEntry ? "text-slate-900" : "text-slate-400"
                }`}
              >
                {activeEntry ? formatHMS(elapsedSec) : "00:00:00"}
              </div>

              <div className="mt-7">
                {activeEntry ? (
                  <button
                    type="button"
                    disabled={clockBusy}
                    onClick={() => setClockOutSheetOpen(true)}
                    className="flex size-[156px] flex-col items-center justify-center gap-2 rounded-full bg-rose-500 text-white shadow-[0_14px_38px_rgba(244,63,94,0.38)] transition-transform active:scale-95 disabled:opacity-60"
                  >
                    <Square className="size-9 fill-white" />
                    <span className="text-base font-extrabold">סיום משמרת</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={clockBusy}
                    onClick={() => void handleClockIn()}
                    className="flex size-[156px] flex-col items-center justify-center gap-2 rounded-full bg-[#34C759] text-white shadow-[0_16px_40px_rgba(52,199,89,0.38)] transition-transform active:scale-95 disabled:opacity-60"
                  >
                    <Play className="size-10 fill-white ms-1" />
                    <span className="text-base font-extrabold">{clockBusy ? "פותח…" : "כניסה למשמרת"}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-2.5 pt-2">
              <div className="rounded-2xl bg-slate-100/90 px-4 py-3.5 text-center">
                {todayEvent ? (
                  <p className="text-base font-bold leading-snug text-slate-800">{formatEventBannerLine(todayEvent)}</p>
                ) : nextUpcomingEvent ? (
                  <div>
                    <p className="text-sm font-bold text-slate-500">אין שיבוץ להיום</p>
                    <p className="mt-0.5 text-sm font-semibold text-slate-800">
                      השיבוץ הבא ({formatShortDateHe(nextUpcomingEvent.event_date)}): {formatEventBannerLine(nextUpcomingEvent)}
                    </p>
                  </div>
                ) : (
                  <p className="text-base font-semibold text-slate-500">אין שיבוץ להיום</p>
                )}
              </div>

              {primaryHomeEvent ? (
                <button
                  type="button"
                  onClick={() => setReportEventId(primaryHomeEvent.id)}
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 text-base font-bold text-white shadow-xs transition active:scale-[0.99]"
                >
                  <FileText className="size-5 text-amber-400" />
                  <span>דוח אירוע מלא ומפרט ציוד</span>
                </button>
              ) : null}

              <div className="grid grid-cols-3 gap-2">
                {homeWazeUrl ? (
                  <a
                    href={homeWazeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex h-12 items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 px-2 text-sm font-bold text-sky-900 active:bg-sky-100"
                  >
                    <Navigation className="size-4 shrink-0 text-sky-600" />
                    <span>Waze</span>
                  </a>
                ) : (
                  <button
                    type="button"
                    disabled
                    className="flex h-12 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-2 text-xs font-semibold text-slate-400"
                  >
                    <Navigation className="size-4 shrink-0" />
                    <span>ללא כתובת</span>
                  </button>
                )}

                {homePhone ? (
                  <a
                    href={`tel:${homePhone}`}
                    className="flex h-12 items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-2 text-sm font-bold text-emerald-900 active:bg-emerald-100"
                  >
                    <Phone className="size-4 shrink-0 text-emerald-600" />
                    <span>ראש צוות</span>
                  </a>
                ) : (
                  <button
                    type="button"
                    disabled
                    className="flex h-12 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-2 text-xs font-semibold text-slate-400"
                  >
                    <Phone className="size-4 shrink-0" />
                    <span>ללא טלפון</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setExpenseModalOpen(true)}
                  className="flex h-12 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2 text-sm font-bold text-slate-700 active:bg-slate-50"
                >
                  <Camera className="size-4 shrink-0 text-amber-600" />
                  <span>+ קבלה</span>
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {!bootstrapQ.isLoading && !bootstrapQ.isError && tab === "assignments" ? (
          <div className="space-y-3 pt-1">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-extrabold text-slate-900">השיבוצים שלי</h2>
                <p className="text-xs text-slate-500">אירועים ומשמרות ששובצת אליהם</p>
              </div>
              <div className="flex items-center gap-1.5">
                {assignmentsView === "agenda" ? (
                  <button
                    type="button"
                    onClick={() => setShowPastEvents((v) => !v)}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-bold ${
                      showPastEvents ? "border-slate-800 bg-slate-800 text-white" : "border-slate-200 bg-slate-50 text-slate-600"
                    }`}
                  >
                    {showPastEvents ? "כולל עבר" : "קרובים בלבד"}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => setAssignmentsView((v) => (v === "agenda" ? "month" : "agenda"))}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-bold text-slate-700"
                  aria-label="החלפת תצוגת שיבוצים"
                >
                  {assignmentsView === "agenda" ? (
                    <>
                      <CalendarDays className="size-4 text-slate-600" /> חודשי
                    </>
                  ) : (
                    <>
                      <List className="size-4 text-slate-600" /> רשימה
                    </>
                  )}
                </button>
              </div>
            </div>

            {assignmentsView === "month" ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-2xs">
                <div className="mb-3 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => setMonthKey((m) => shiftMonthISO(m, -1))}
                    className="flex size-9 items-center justify-center rounded-lg border border-slate-200"
                    aria-label="חודש קודם"
                  >
                    <ChevronRight className="size-4" />
                  </button>
                  <span className="text-sm font-extrabold text-slate-900">{formatMonthLabelHe(monthKey)}</span>
                  <button
                    type="button"
                    onClick={() => setMonthKey((m) => shiftMonthISO(m, 1))}
                    className="flex size-9 items-center justify-center rounded-lg border border-slate-200"
                    aria-label="חודש הבא"
                  >
                    <ChevronLeft className="size-4" />
                  </button>
                </div>
                <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-bold text-slate-400 mb-1">
                  <span>א׳</span>
                  <span>ב׳</span>
                  <span>ג׳</span>
                  <span>ד׳</span>
                  <span>ה׳</span>
                  <span>ו׳</span>
                  <span>ש׳</span>
                </div>
                <div className="grid grid-cols-7 gap-1">
                  {miniMonthCells.map((c, idx) => {
                    if (!c.day || !c.iso) return <div key={idx} className="h-11" />;
                    const hasEv = c.events.length > 0;
                    const isToday = c.iso === todayISO;
                    return (
                      <button
                        key={c.iso}
                        type="button"
                        disabled={!hasEv}
                        onClick={() => {
                          if (c.events[0]) setReportEventId(c.events[0].id);
                        }}
                        className={`flex h-11 flex-col items-center justify-center rounded-xl text-xs font-bold transition ${
                          hasEv
                            ? "border border-amber-300 bg-amber-50 text-slate-900"
                            : isToday
                              ? "border border-slate-300 bg-slate-100 text-slate-800"
                              : "text-slate-400"
                        }`}
                      >
                        <span>{c.day}</span>
                        {hasEv ? <span className="mt-0.5 size-1.5 rounded-full bg-amber-500" /> : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : !filteredAgendaEvents.length ? (
              <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50/70 px-4 py-12 text-center">
                <CalendarDays className="mx-auto mb-2 size-8 text-slate-400" />
                <p className="text-base font-bold text-slate-700">אין שיבוצים קרובים ביומן שלך</p>
                <p className="mt-1 text-xs text-slate-500">ברגע שתשובץ לאירוע הוא יופיע כאן אוטומטית</p>
              </div>
            ) : (
              <div className="space-y-3">
                {filteredAgendaEvents.map((ev) => {
                  const isToday = eventOccursOnDate(ev, todayISO);
                  const wazeUrl = buildWazeUrl(ev.waze_query);
                  const firstDay = ev.days?.[0];
                  const whTime = shortTime(firstDay?.warehouse_time ?? ev.warehouse_time);
                  const rdTime = shortTime(firstDay?.ready_time ?? ev.ready_time);
                  const stTime = shortTime(firstDay?.start_time ?? ev.start_time);
                  const enTime = shortTime(firstDay?.end_time ?? ev.end_time);

                  return (
                    <div
                      key={ev.id}
                      className={`rounded-2xl border p-4 shadow-2xs ${
                        isToday ? "border-emerald-300 bg-emerald-50/30" : "border-slate-200 bg-white"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span
                          className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-extrabold ${
                            isToday ? "bg-emerald-600 text-white" : "bg-slate-100 text-slate-700"
                          }`}
                        >
                          {isToday ? "היום · " : ""}
                          {formatShortDateHe(ev.event_date)}
                        </span>
                        <span className="rounded-lg bg-amber-50 px-2.5 py-0.5 text-xs font-bold text-amber-900">
                          {ev.my_role}
                        </span>
                      </div>

                      <h3 className="mt-2 text-
