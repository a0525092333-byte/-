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
  Pencil,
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
import { ShiftEditModal, type ShiftEditPayload } from "@/components/attendance/ShiftEditModal";
import { BrandLoader } from "@/components/brand-loader";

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
    hourly_rate?: number | null;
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

const HEBREW_MONTHS_SHORT = [
  "ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני",
  "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר",
];

const DAY_BADGE_HE = ["יום א", "יום ב", "יום ג", "יום ד", "יום ה", "יום ו", "שבת"];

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

function formatDayMonthNumeric(isoDate: string, addDays = 0): string {
  const [y, m, d] = String(isoDate).slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return isoDate;
  const dt = new Date(y, m - 1, d + addDays);
  return `${dt.getDate()}/${dt.getMonth() + 1}`;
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

function formatHMFromMinutes(totalMinutes: number): string {
  const m = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return `${pad2(h)}:${pad2(rem)}`;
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

function computeEntryMinutesAndMidnight(entry: CrewTimeEntry): { mins: number; crossesMidnight: boolean } {
  if (!entry.start_time || !entry.end_time) return { mins: 0, crossesMidnight: false };
  const [sh, sm] = String(entry.start_time).split(":").map(Number);
  const [eh, em] = String(entry.end_time).split(":").map(Number);
  if ([sh, sm, eh, em].some((x) => Number.isNaN(x))) return { mins: 0, crossesMidnight: false };
  const s = sh * 60 + sm;
  const e = eh * 60 + em;
  const crossesMidnight = e < s;
  const raw = crossesMidnight ? e + 24 * 60 - s : e - s;
  const brk = Math.max(0, Number(entry.break_minutes) || 0);
  return { mins: Math.max(0, raw - brk), crossesMidnight };
}

function parseEntryMetaFromNote(note?: string | null): { ratePct: number; commute: number; bonus: number } {
  const txt = String(note ?? "");
  const rateMatch = txt.match(/\[תעריף\s+(100|125|150|200)%\]/);
  const commuteMatch = txt.match(/\[נסיעות\s*₪([\d.]+)\]/);
  const bonusMatch = txt.match(/\[בונוס\s*₪([\d.]+)\]/);
  return {
    ratePct: rateMatch ? Number(rateMatch[1]) : 100,
    commute: commuteMatch ? Number(commuteMatch[1]) || 0 : 0,
    bonus: bonusMatch ? Number(bonusMatch[1]) || 0 : 0,
  };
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

  const [editingEntry, setEditingEntry] = useState<CrewTimeEntry | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CrewTimeEntry | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);

  const [assignmentsView, setAssignmentsView] = useState<"agenda" | "month">("agenda");
  const [showPastEvents, setShowPastEvents] = useState(false);
  const [venueQuery, setVenueQuery] = useState("");
  const [hoursSortDesc, setHoursSortDesc] = useState(false);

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
  const expensesList = data?.expenses ?? [];

  const effectiveHourlyRate =
    Number(data?.profile?.hourly_rate) ||
    Number((profile as { hourly_rate?: number | null } | null)?.hourly_rate) ||
    0;

  const hoursViewMeta = useMemo(() => {
    const [y, m] = monthKey.split("-").map(Number);
    return {
      yearNum: y || new Date().getFullYear(),
      monthNum: m || new Date().getMonth() + 1,
    };
  }, [monthKey]);

  const hoursRows = useMemo(() => {
    const mapped = monthEntries.map((entry) => {
      const [y, m, d] = String(entry.work_date).slice(0, 10).split("-").map(Number);
      const dayIdx = new Date(y, m - 1, d).getDay();
      const { mins, crossesMidnight } = computeEntryMinutesAndMidnight(entry);
      const meta = parseEntryMetaFromNote(entry.note);
      const linkedExpense = expensesList.find((ex) => ex.time_entry_id === entry.id);
      const wage = Math.round(
        (mins / 60) * effectiveHourlyRate * (meta.ratePct / 100) +
          (Number(entry.travel_amount) || meta.commute) +
          meta.bonus,
      );

      return {
        entry,
        isShabbat: dayIdx === 6,
        dayLabel: DAY_BADGE_HE[dayIdx] ?? "",
        dateLabel: formatDayMonthNumeric(entry.work_date, 0),
        nextDateLabel: crossesMidnight ? formatDayMonthNumeric(entry.work_date, 1) : null,
        startLabel: shortTime(entry.start_time),
        endLabel: entry.end_time ? shortTime(entry.end_time) : "פעיל",
        hoursLabel: entry.end_time ? formatHMFromMinutes(mins) : "—",
        mins,
        wage,
        hasNote: Boolean(entry.note && entry.note.trim()),
        hasReceipt: Boolean(linkedExpense?.data_url),
        receiptHref: linkedExpense?.data_url || null,
        isApproved: entry.status === "approved" || Boolean(entry.approved_at),
        isManual: entry.entry_source === "manual",
      };
    });

    return mapped.sort((a, b) => {
      const ka = `${a.entry.work_date} ${a.entry.start_time ?? ""}`;
      const kb = `${b.entry.work_date} ${b.entry.start_time ?? ""}`;
      return hoursSortDesc ? kb.localeCompare(ka) : ka.localeCompare(kb);
    });
  }, [monthEntries, expensesList, effectiveHourlyRate, hoursSortDesc]);

  const hoursTotals = useMemo(() => {
    let totalMins = 0;
    let totalWage = 0;
    for (const r of hoursRows) {
      totalMins += r.mins;
      totalWage += r.wage;
    }
    return {
      count: hoursRows.length,
      hoursLabel: formatHMFromMinutes(totalMins),
      wageLabel: totalWage.toLocaleString("he-IL"),
    };
  }, [hoursRows]);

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

  async function handleSaveEditedShift(payload: ShiftEditPayload) {
    try {
      await authedApiFetch("/api/crew-mobile/update-entry", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setEditingEntry(null);
      await refreshAll();
      toast.success("הדיווח עודכן בהצלחה");
    } catch (err: any) {
      toast.error(err?.message || "לא הצלחנו לשמור את השינויים");
    }
  }

  async function handleDeleteFromModal(entryId: string) {
    if (!entryId) return;
    try {
      await authedApiFetch(`/api/shifts/${encodeURIComponent(entryId)}`, {
        method: "DELETE",
      });
      setEditingEntry(null);
      await refreshAll();
      toast.success("דיווח המשמרת נמחק");
    } catch (err: any) {
      toast.error(err?.message || "מחיקת המשמרת נכשלה");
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
    <div dir="rtl" className="min-h-[100dvh] bg-[#F4F5F7] text-slate-900 flex flex-col select-none print:bg-white">
      <header className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-slate-200/80 bg-white/95 px-4 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-3 backdrop-blur-xs print:hidden">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-extrabold tracking-tight text-slate-900">שלום, {firstName}</h1>
          <p className="truncate text-xs font-semibold text-slate-500">{formatHebrewTodayHeader(todayISO)}</p>
        </div>
        <div className="shrink-0">
          <NsBrandLogo className="h-9 w-auto" darkText />
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 pb-28 pt-4 print:hidden">
        {bootstrapQ.isLoading ? (
          <BrandLoader label="טוען נתוני שטח…" className="flex-1" />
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
              <div className="rounded-2xl bg-white px-4 py-3.5 text-center shadow-2xs">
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
                    className="flex h-12 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-400"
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
                    className="flex h-12 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-400"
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
                      showPastEvents ? "border-slate-800 bg-slate-800 text-white" : "border-slate-200 bg-white text-slate-600"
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
                <div className="mb-1 grid grid-cols-7 gap-1 text-center text-[11px] font-bold text-slate-400">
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
              <div className="rounded-2xl border border-dashed border-slate-200 bg-white px-4 py-12 text-center">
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
                        isToday ? "border-emerald-300 bg-emerald-50/40" : "border-slate-200/80 bg-white"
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

                      <h3 className="mt-2 text-base font-extrabold leading-snug text-slate-900">{ev.title}</h3>

                      {ev.venue || ev.address ? (
                        <p className="mt-1 flex items-start gap-1.5 text-sm font-medium text-slate-600">
                          <MapPin className="mt-0.5 size-4 shrink-0 text-slate-400" />
                          <span>{[ev.venue, ev.address].filter(Boolean).join(" · ")}</span>
                        </p>
                      ) : null}

                      <div className="mt-3 grid grid-cols-4 gap-1.5 rounded-xl bg-slate-100/90 p-2 text-center">
                        <div>
                          <p className="text-[10px] font-semibold text-slate-500">מחסן</p>
                          <p className="font-mono text-xs font-extrabold text-slate-900">{whTime}</p>
                        </div>
                        <div>
                          <p className="text-[10px] font-semibold text-slate-500">מוכנות</p>
                          <p className="font-mono text-xs font-extrabold text-slate-900">{rdTime}</p>
                        </div>
                        <div>
                          <p className="text-[10px] font-semibold text-slate-500">תחילה</p>
                          <p className="font-mono text-xs font-extrabold text-slate-900">{stTime}</p>
                        </div>
                        <div>
                          <p className="text-[10px] font-semibold text-slate-500">סיום</p>
                          <p className="font-mono text-xs font-extrabold text-slate-900">{enTime}</p>
                        </div>
                      </div>

                      <div className="mt-3 space-y-2">
                        <button
                          type="button"
                          onClick={() => setReportEventId(ev.id)}
                          className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-3 text-sm font-bold text-white"
                        >
                          <FileText className="size-4 text-amber-400" />
                          <span>דוח אירוע מלא, מפרט ציוד וסקיצות</span>
                        </button>
                        <div className="grid grid-cols-2 gap-2">
                          {wazeUrl ? (
                            <a
                              href={wazeUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 text-sm font-bold text-sky-900"
                            >
                              <Navigation className="size-4 text-sky-600" /> ניווט ב-Waze
                            </a>
                          ) : (
                            <span className="flex h-11 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-400">
                              ללא כתובת
                            </span>
                          )}
                          {ev.contact_phone ? (
                            <a
                              href={`tel:${ev.contact_phone}`}
                              className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 text-sm font-bold text-emerald-900"
                            >
                              <Phone className="size-4 text-emerald-600" /> {ev.contact_name}
                            </a>
                          ) : (
                            <span className="flex h-11 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-400">
                              ללא טלפון
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}

        {!bootstrapQ.isLoading && !bootstrapQ.isError && tab === "venues" ? (
          <div className="space-y-3 pt-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-extrabold text-slate-900">מאגר אולמות</h2>
                <p className="text-xs text-slate-500">מידע טכני, דרכי פריקה, חשמל ואנשי קשר באולמות</p>
              </div>
              <span className="rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-[11px] font-extrabold text-amber-900">
                בקרוב · בבנייה
              </span>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute start-3 top-3.5 size-4 text-slate-400" />
              <input
                type="search"
                value={venueQuery}
                onChange={(e) => setVenueQuery(e.target.value)}
                placeholder="חיפוש אולם או מיקום…"
                className="h-11 w-full rounded-xl border border-slate-200 bg-white ps-9 pe-3 text-base outline-none focus:border-slate-400"
              />
            </div>

            <div className="rounded-2xl border border-slate-200/80 bg-white p-3.5 text-xs leading-relaxed text-slate-800 shadow-2xs">
              <p className="font-extrabold">מה יופיע כאן בהפעלת המודול?</p>
              <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] font-medium text-slate-600">
                <span className="flex items-center gap-1.5">
                  <Truck className="size-3.5 shrink-0 text-slate-500" /> גישת פריקה למשאית ושער ספקים
                </span>
                <span className="flex items-center gap-1.5">
                  <Zap className="size-3.5 shrink-0 text-amber-600" /> מיקום שקעי תלת-פאזי 32A / 63A
                </span>
                <span className="flex items-center gap-1.5">
                  <Building2 className="size-3.5 shrink-0 text-slate-500" /> מידות במה, גובה תקרה ותלייה
                </span>
                <span className="flex items-center gap-1.5">
                  <Phone className="size-3.5 shrink-0 text-emerald-600" /> טלפון מנהל טכני ואיש אחזקה
                </span>
              </div>
            </div>

            {knownVenuesPreview.length > 0 ? (
              <div className="space-y-2">
                <p className="text-xs font-bold text-slate-500">אולמות מתוך השיבוצים שלך ({knownVenuesPreview.length})</p>
                {knownVenuesPreview.map((v) => (
                  <div key={v.name} className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-2xs">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-extrabold text-slate-900">{v.name}</p>
                      <p className="truncate text-xs text-slate-500">{v.address || "מפרט טכני יתווסף בהמשך"}</p>
                    </div>
                    {v.waze ? (
                      <a
                        href={v.waze}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 px-3 text-xs font-bold text-sky-900"
                      >
                        <Navigation className="size-3.5 text-sky-600" /> Waze
                      </a>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {!bootstrapQ.isLoading && !bootstrapQ.isError && tab === "hours" ? (
          <div className="-mx-4 -mt-4 flex flex-1 flex-col">
            {/* פס שנה, חודשים ומיון */}
            <div className="sticky top-[calc(3.85rem+env(safe-area-inset-top))] z-10 border-b border-slate-200/80 bg-white">
              <div className="flex items-center gap-2 px-3 py-2">
                <span className="shrink-0 rounded-full border border-slate-200 bg-[#F4F5F7] px-2.5 py-0.5 text-xs font-extrabold text-slate-900">
                  {hoursViewMeta.yearNum}
                </span>
                <div className="no-scrollbar flex flex-1 items-center gap-1.5 overflow-x-auto">
                  {HEBREW_MONTHS_SHORT.map((name, idx) => {
                    const m = idx + 1;
                    const active = m === hoursViewMeta.monthNum;
                    return (
                      <button
                        key={name}
                        type="button"
                        onClick={() => setMonthKey(`${hoursViewMeta.yearNum}-${pad2(m)}`)}
                        className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold transition ${
                          active
                            ? "bg-slate-900 text-amber-400 shadow-2xs"
                            : "text-slate-500 hover:bg-[#F4F5F7] hover:text-slate-900"
                        }`}
                      >
                        {name}
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={() => setHoursSortDesc((v) => !v)}
                  className="flex size-8 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-700 shadow-2xs"
                  aria-label="היפוך מיון"
                  title={hoursSortDesc ? "חדש לישן" : "ישן לחדש"}
                >
                  <RefreshCw className={`size-3.5 transition-transform ${hoursSortDesc ? "rotate-180" : ""}`} />
                </button>
              </div>

              {/* כותרות עמודות לפי הסדר המבוקש */}
              <div className="grid grid-cols-[1.45fr_0.82fr_0.82fr_0.82fr_0.95fr] items-center border-t border-slate-100 bg-[#F4F5F7]/90 px-3 py-2 text-xs font-bold text-slate-500">
                <span className="text-start">תאריך</span>
                <span className="text-center">כניסה</span>
                <span className="text-center">יציאה</span>
                <span className="text-center">שעות</span>
                <span className="text-end">שכר</span>
              </div>
            </div>

            {/* רשימת דיווחים מעוצבת בכרטיסים בהירים */}
            <div className="flex-1 space-y-2.5 px-3 py-3 pb-24">
              {!hoursRows.length ? (
                <div className="rounded-2xl border border-slate-200/80 bg-white py-12 text-center text-sm font-semibold text-slate-500 shadow-2xs">
                  אין דיווחי שעות בחודש זה
                </div>
              ) : (
                hoursRows.map((r) => {
                  const canEditShift = !r.isApproved;
                  return (
                    <div
                      key={r.entry.id}
                      className={`rounded-2xl border px-3 py-2.5 shadow-2xs transition ${
                        r.isShabbat
                          ? "border-amber-200 bg-amber-50/70"
                          : "border-slate-200/80 bg-white"
                      }`}
                    >
                      <div className="grid grid-cols-[1.45fr_0.82fr_0.82fr_0.82fr_0.95fr] items-center">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="relative flex size-9 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-[#F4F5F7] text-[10px] font-extrabold text-slate-800">
                            {r.dayLabel}
                            {r.hasNote ? (
                              <span
                                className="absolute -bottom-0.5 -left-0.5 size-2.5 rounded-xs border border-white bg-amber-400"
                                aria-label="יש הערה"
                              />
                            ) : null}
                          </span>
                          <div className="flex flex-col leading-tight font-bold text-slate-900">
                            {r.nextDateLabel ? (
                              <>
                                <span className="font-mono text-[11px] text-slate-500">{r.nextDateLabel}</span>
                                <span className="font-mono text-xs">{r.dateLabel}</span>
                              </>
                            ) : (
                              <span className="font-mono text-sm">{r.dateLabel}</span>
                            )}
                          </div>
                        </div>

                        <span className="font-mono text-center text-sm font-semibold text-slate-600">{r.startLabel}</span>
                        <span className="font-mono text-center text-sm font-semibold text-slate-600">{r.endLabel}</span>
                        <span className="font-mono text-center text-sm font-bold text-slate-800">{r.hoursLabel}</span>
                        <span className="font-mono text-end text-sm font-extrabold text-slate-900">
                          ₪{r.wage.toLocaleString("he-IL")}
                        </span>
                      </div>

                      <div className="mt-2 flex items-center justify-between gap-2 border-t border-slate-100 pt-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {r.isApproved ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700">
                              <CheckCircle2 className="size-3" /> אושר
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 text-[11px] font-bold text-sky-700">
                              <span className="size-1.5 rounded-full bg-sky-500" /> הוגש
                            </span>
                          )}
                          {r.isManual ? (
                            <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-bold text-rose-700">
                              שונה ידנית
                            </span>
                          ) : null}
                          {r.entry.event_title ? (
                            <span className="max-w-[160px] truncate text-[11px] text-slate-500">
                              {r.entry.event_title}
                            </span>
                          ) : null}
                        </div>

                        <div className="flex items-center gap-1.5">
                          {r.hasReceipt && r.receiptHref ? (
                            <a
                              href={r.receiptHref}
                              download={expensesList.find((ex) => ex.time_entry_id === r.entry.id)?.file_name || "receipt.jpg"}
                              className="inline-flex h-8 items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 text-[11px] font-bold text-emerald-800"
                            >
                              <Receipt className="size-3" /> קבלה
                            </a>
                          ) : null}
                          {canEditShift ? (
                            <>
                              <button
                                type="button"
                                onClick={() => setEditingEntry(r.entry)}
                                className="flex size-8 items-center justify-center rounded-full border border-slate-200 bg-[#F4F5F7] text-slate-700 active:bg-slate-200/70"
                                aria-label="עריכת דיווח"
                              >
                                <Pencil className="size-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeleteTarget(r.entry)}
                                className="flex size-8 items-center justify-center rounded-full border border-red-100 bg-red-50 text-red-600 active:bg-red-100"
                                aria-label="מחיקת דיווח משמרת"
                              >
                                <Trash2 className="size-3.5" />
                              </button>
                            </>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}

              <div className="space-y-2.5 pt-2">
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setManualModalOpen(true)}
                    className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 text-sm font-bold text-white"
                  >
                    <Plus className="size-4 text-amber-400" /> משמרת ידנית
                  </button>
                  <button
                    type="button"
                    onClick={() => setExpenseModalOpen(true)}
                    className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-800"
                  >
                    <Receipt className="size-4 text-amber-600" /> + קבלה / הוצאה
                  </button>
                </div>

                {expensesList.length > 0 ? (
                  <div className="space-y-2">
                    <h3 className="text-xs font-extrabold text-slate-700">קבלות והוצאות החודש ({expensesList.length})</h3>
                    {expensesList.map((ex) => (
                      <div key={ex.id} className="flex items-center justify-between gap-2 rounded-2xl border border-slate-200/80 bg-white p-2.5 shadow-2xs">
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-900">
                            ₪{Number(ex.amount || 0).toFixed(0)} · {formatShortDateHe(ex.work_date)}
                          </p>
                          {ex.description ? <p className="truncate text-[11px] text-slate-500">{ex.description}</p> : null}
                        </div>
                        {ex.data_url ? (
                          <a
                            href={ex.data_url}
                            download={ex.file_name || "receipt.jpg"}
                            className="rounded-lg border border-slate-200 bg-[#F4F5F7] px-2.5 py-1 text-[11px] font-bold text-slate-700"
                          >
                            צפייה בקבלה
                          </a>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}

                {(data?.myDocuments?.length ?? 0) > 0 ? (
                  <div className="space-y-2">
                    <h3 className="text-xs font-extrabold text-slate-700">המסמכים שלי ({data!.myDocuments.length})</h3>
                    {data!.myDocuments.map((doc) => (
                      <div key={doc.id} className="flex items-center justify-between gap-2 rounded-2xl border border-slate-200/80 bg-white p-2.5 shadow-2xs">
                        <div className="min-w-0">
                          <p className="truncate text-xs font-bold text-slate-900">{doc.file_name || doc.doc_type || "מסמך אישי"}</p>
                          {doc.expiry_date ? (
                            <p className="text-[11px] text-slate-500">תוקף: {String(doc.expiry_date).slice(0, 10)}</p>
                          ) : null}
                        </div>
                        {doc.file_url ? (
                          <a
                            href={doc.file_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rounded-lg border border-slate-200 bg-[#F4F5F7] px-2.5 py-1 text-[11px] font-bold text-slate-700"
                          >
                            פתיחה
                          </a>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}

                <button
                  type="button"
                  onClick={() => setLogoutConfirmOpen(true)}
                  className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-red-200 bg-red-50/80 text-sm font-extrabold text-red-700"
                >
                  <LogOut className="size-4" />
                  <span>התנתקות מהמערכת</span>
                </button>
              </div>
            </div>

            {/* פס סיכום תחתון קבוע מעל סרגל הניווט */}
            <div className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-20 border-t border-slate-200/90 bg-white/95 backdrop-blur-xs">
              <div className="mx-auto flex max-w-md items-center justify-between px-4 py-2.5 text-sm font-extrabold text-slate-900">
                <span>דיווחים: <span className="font-mono text-amber-700">{hoursTotals.count}</span></span>
                <span>שעות: <span className="font-mono text-amber-700">{hoursTotals.hoursLabel}</span></span>
                <span>שכר: <span className="font-mono text-amber-700">₪{hoursTotals.wageLabel}</span></span>
              </div>
            </div>
          </div>
        ) : null}
      </main>

      <nav
        aria-label="ניווט תחתון לטכנאי"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-xs print:hidden"
      >
        <div className="mx-auto grid max-w-md grid-cols-4">
          {(
            [
              { id: "attendance", label: "נוכחות", Icon: Clock },
              { id: "assignments", label: "השיבוצים שלי", Icon: CalendarDays },
              { id: "venues", label: "מאגר אולמות", Icon: Building2 },
              { id: "hours", label: "השעות שלי", Icon: FileText },
            ] as const
          ).map(({ id, label, Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`flex h-16 flex-col items-center justify-center gap-1 text-xs font-extrabold transition ${
                  active ? "text-slate-900" : "text-slate-400"
                }`}
              >
                <Icon className={`size-5 ${active ? "text-amber-600 stroke-[2.5]" : "stroke-[1.8]"}`} />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {editingEntry ? (
        <ShiftEditModal
          entry={editingEntry}
          lang="he"
          hourlyRate={effectiveHourlyRate}
          onClose={() => setEditingEntry(null)}
          onSave={handleSaveEditedShift}
          onDelete={
            editingEntry.status === "approved" || Boolean(editingEntry.approved_at)
              ? undefined
              : handleDeleteFromModal
          }
        />
      ) : null}

      {clockOutSheetOpen && activeEntry ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3 print:hidden">
          <div className="w-full max-w-md rounded-3xl bg-white p-5 shadow-2xl">
            <h3 className="text-lg font-extrabold text-slate-900">סיום משמרת</h3>
            <p className="mt-1 text-sm text-slate-600">
              זמן משמרת שנצבר: <strong className="font-mono text-base text-slate-900">{formatHMS(elapsedSec)}</strong>
            </p>

            <input
              type="text"
              value={clockOutNote}
              onChange={(e) => setClockOutNote(e.target.value)}
              placeholder="הערה למשמרת (לא חובה)…"
              className="mt-3 h-11 w-full rounded-xl border border-slate-200 px-3 text-base"
            />

            <button
              type="button"
              onClick={() => {
                setClockOutSheetOpen(false);
                setExpenseModalOpen(true);
              }}
              className="mt-2.5 flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-amber-300 bg-amber-50 text-sm font-bold text-amber-900"
            >
              <Camera className="size-4" /> שכחת לצרף קבלה / הוצאה למשמרת?
            </button>

            <div className="mt-4 grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setClockOutSheetOpen(false)}
                disabled={clockBusy}
                className="h-12 rounded-xl border border-slate-200 text-base font-bold text-slate-700"
              >
                ביטול
              </button>
              <button
                type="button"
                onClick={() => void confirmClockOut()}
                disabled={clockBusy}
                className="h-12 rounded-xl bg-rose-600 text-base font-extrabold text-white"
              >
                {clockBusy ? "שומר…" : "אשר וסיים משמרת"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {expenseModalOpen ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3 sm:items-center print:hidden">
          <div className="w-full max-w-md rounded-3xl bg-white p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-extrabold text-slate-900">דיווח הוצאה / צילום קבלה</h3>
              <button type="button" onClick={() => setExpenseModalOpen(false)} className="rounded-lg p-1 text-slate-400">
                <X className="size-5" />
              </button>
            </div>

            <div className="mt-3 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">סכום בש״ח</label>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  value={expenseAmount}
                  onChange={(e) => setExpenseAmount(e.target.value)}
                  placeholder="לדוגמה: 65"
                  className="h-12 w-full rounded-xl border border-slate-200 px-3 text-base font-bold"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">פירוט קצר</label>
                <input
                  type="text"
                  value={expenseDesc}
                  onChange={(e) => setExpenseDesc(e.target.value)}
                  placeholder="חניה / דלק / ציוד מתכלה…"
                  className="h-12 w-full rounded-xl border border-slate-200 px-3 text-base"
                />
              </div>

              <input
                ref={receiptInputRef}
                type="file"
                accept="image/*,application/pdf"
                capture="environment"
                className="hidden"
                onChange={(e) => {
                  void handleReceiptFileChange(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />

              <button
                type="button"
                onClick={() => receiptInputRef.current?.click()}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 text-sm font-bold text-slate-700"
              >
                <Camera className="size-5 text-amber-600" />
                <span>{expenseFile ? `נבחר: ${expenseFile.name}` : "צלם קבלה או בחר קובץ"}</span>
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setExpenseModalOpen(false)}
                disabled={expenseBusy}
                className="h-12 rounded-xl border border-slate-200 text-base font-bold text-slate-700"
              >
                ביטול
              </button>
              <button
                type="button"
                onClick={() => void submitExpense()}
                disabled={expenseBusy}
                className="h-12 rounded-xl bg-slate-900 text-base font-extrabold text-white"
              >
                {expenseBusy ? "שומר…" : "שמור קבלה"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {manualModalOpen ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3 sm:items-center print:hidden">
          <div className="w-full max-w-md rounded-3xl bg-white p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-extrabold text-slate-900">הוספת משמרת ידנית</h3>
              <button type="button" onClick={() => setManualModalOpen(false)} className="rounded-lg p-1 text-slate-400">
                <X className="size-5" />
              </button>
            </div>

            <div className="mt-3 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">תאריך משמרת</label>
                <input
                  type="date"
                  value={manualDate}
                  onChange={(e) => setManualDate(e.target.value)}
                  className="h-11 w-full rounded-xl border border-slate-200 px-3 text-base"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-600">שעת כניסה</label>
                  <input
                    type="time"
                    value={manualStart}
                    onChange={(e) => setManualStart(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-200 px-3 text-base"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-600">שעת יציאה</label>
                  <input
                    type="time"
                    value={manualEnd}
                    onChange={(e) => setManualEnd(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-200 px-3 text-base"
                  />
                </div>
              </div>
              {assignedEvents.length > 0 ? (
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-600">שיוך לאירוע (אופציונלי)</label>
                  <select
                    value={manualEventId}
                    onChange={(e) => setManualEventId(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                  >
                    <option value="">ללא שיוך לאירוע</option>
                    {assignedEvents.map((ev) => (
                      <option key={ev.id} value={ev.id}>
                        {formatShortDateHe(ev.event_date)} · {ev.title}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">הערה</label>
                <input
                  type="text"
                  value={manualNote}
                  onChange={(e) => setManualNote(e.target.value)}
                  placeholder="מחסן / הקמה / פירוק…"
                  className="h-11 w-full rounded-xl border border-slate-200 px-3 text-base"
                />
              </div>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setManualModalOpen(false)}
                disabled={manualBusy}
                className="h-12 rounded-xl border border-slate-200 text-base font-bold text-slate-700"
              >
                ביטול
              </button>
              <button
                type="button"
                onClick={() => void submitManualShift()}
                disabled={manualBusy}
                className="h-12 rounded-xl bg-slate-900 text-base font-extrabold text-white"
              >
                {manualBusy ? "שומר…" : "שמור משמרת"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {deleteTarget ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 print:hidden">
          <div className="w-full max-w-sm rounded-3xl bg-white p-5 shadow-2xl">
            <h3 className="text-lg font-extrabold text-slate-900">
              האם למחוק את המשמרת מתאריך {formatShortDateHe(deleteTarget.work_date)}?
            </h3>
            <p className="mt-1.5 text-sm text-slate-600">
              יימחק רק דיווח השעות שלך ({shortTime(deleteTarget.start_time)}–{shortTime(deleteTarget.end_time)}). האירוע והשיבוץ ביומן אינם נפגעים.
            </p>
            <div className="mt-4 grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={deleteBusy}
                className="h-11 rounded-xl border border-slate-200 text-sm font-bold text-slate-700"
              >
                ביטול
              </button>
              <button
                type="button"
                onClick={() => void confirmDeleteShift()}
                disabled={deleteBusy}
                className="h-11 rounded-xl bg-red-600 text-sm font-extrabold text-white"
              >
                {deleteBusy ? "מוחק…" : "מחק משמרת"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {logoutConfirmOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 print:hidden">
          <div className="w-full max-w-sm rounded-3xl bg-white p-5 shadow-2xl">
            <h3 className="text-lg font-extrabold text-slate-900">התנתקות מהמערכת</h3>
            <p className="mt-1.5 text-sm text-slate-600">האם אתה בטוח שברצונך להתנתק מחשבונך במכשיר זה?</p>
            <div className="mt-4 grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setLogoutConfirmOpen(false)}
                disabled={logoutBusy}
                className="h-11 rounded-xl border border-slate-200 text-sm font-bold text-slate-700"
              >
                ביטול
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmLogout()}
                disabled={logoutBusy}
                className="h-11 rounded-xl bg-red-600 text-sm font-extrabold text-white"
              >
                {logoutBusy ? "מתנתק…" : "כן, התנתק"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {reportEventId ? (
        <FullEventReportOverlay
          report={reportQ.data ?? null}
          loading={reportQ.isLoading}
          errorMessage={reportQ.isError ? (reportQ.error as Error)?.message || "שגיאה בטעינת הדוח" : null}
          attachments={attachmentsQ.data ?? []}
          onRetry={() => void reportQ.refetch()}
          onClose={() => setReportEventId(null)}
        />
      ) : null}
    </div>
  );
}

function FullEventReportOverlay({
  report,
  loading,
  errorMessage,
  attachments,
  onRetry,
  onClose,
}: {
  report: EventReport | null;
  loading: boolean;
  errorMessage: string | null;
  attachments: EventAttachmentRow[];
  onRetry: () => void;
  onClose: () => void;
}) {
  const ev = report?.event;
  const wazeUrl = buildWazeUrl(ev?.address || ev?.venue || "");

  return (
    <div dir="rtl" className="fixed inset-0 z-50 flex flex-col bg-white overflow-y-auto print:static print:overflow-visible">
      <div className="sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-950 px-4 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-3 text-white print:hidden">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-white/10 px-3 text-sm font-bold text-white"
        >
          <ChevronRight className="size-4" /> חזרה
        </button>
        <span className="truncate text-sm font-extrabold">דוח אירוע לצוות ומחסן</span>
        <button
          type="button"
          onClick={() => window.print()}
          disabled={!report}
          className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-amber-400 px-3.5 text-sm font-extrabold text-slate-950 shadow-xs disabled:opacity-50"
        >
          <Printer className="size-4" /> הדפסה / PDF
        </button>
      </div>

      <div className="mx-auto w-full max-w-3xl flex-1 p-4 pb-12 print:max-w-none print:p-6">
        {loading ? (
          <BrandLoader label="טוען דוח אירוע מלא ומפרט ציוד…" className="py-16" />
        ) : errorMessage || !report || !ev ? (
          <div className="my-8 rounded-2xl border border-red-200 bg-red-50 p-5 text-center print:hidden">
            <p className="text-base font-extrabold text-red-800">{errorMessage || "דוח האירוע לא נמצא"}</p>
            <button
              type="button"
              onClick={onRetry}
              className="mt-3 inline-flex h-10 items-center gap-2 rounded-xl bg-red-600 px-4 text-sm font-bold text-white"
            >
              <RefreshCw className="size-4" /> נסה שוב
            </button>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="hidden items-center justify-between border-b-2 border-slate-900 pb-3 print:flex">
              <div>
                <h1 className="text-2xl font-black text-slate-900">דוח אירוע ומפרט העמסה לצוות</h1>
                <p className="text-sm font-semibold text-slate-600">נס מולטימדיה — N&amp;S Multimedia</p>
              </div>
              <NsBrandLogo className="h-12 w-auto" darkText />
            </div>

            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 print:rounded-lg print:bg-white">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-xl font-black text-slate-900">{ev.title}</h2>
                  {ev.client_name ? <p className="text-sm font-semibold text-slate-600">לקוח: {ev.client_name}</p> : null}
                </div>
                <span className="rounded-xl bg-slate-900 px-3 py-1 text-xs font-extrabold text-amber-400 print:border print:border-slate-900 print:bg-white print:text-slate-900">
                  {formatShortDateHe(ev.event_date)}
                </span>
              </div>

              <div className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
                <div>
                  <span className="font-bold text-slate-500">מקום האירוע: </span>
                  <span className="font-extrabold text-slate-900">{ev.venue || "—"}</span>
                </div>
                <div>
                  <span className="font-bold text-slate-500">כתובת: </span>
                  <span className="font-bold text-slate-800">{ev.address || "—"}</span>
                </div>
                {ev.contact_name || ev.contact_phone ? (
                  <div>
                    <span className="font-bold text-slate-500">איש קשר בשטח: </span>
                    <span className="font-extrabold text-slate-900">
                      {[ev.contact_name, ev.contact_phone].filter(Boolean).join(" · ")}
                    </span>
                  </div>
                ) : null}
                {ev.guest_count ? (
                  <div>
                    <span className="font-bold text-slate-500">כמות משתתפים: </span>
                    <span className="font-bold text-slate-800">{ev.guest_count}</span>
                  </div>
                ) : null}
              </div>

              <div className="mt-3 flex flex-wrap gap-2 print:hidden">
                {wazeUrl ? (
                  <a
                    href={wazeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 px-3.5 text-xs font-extrabold text-sky-900"
                  >
                    <Navigation className="size-4 text-sky-600" /> ניווט ב-Waze
                  </a>
                ) : null}
                {ev.contact_phone ? (
                  <a
                    href={`tel:${ev.contact_phone}`}
                    className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 text-xs font-extrabold text-emerald-900"
                  >
                    <Phone className="size-4 text-emerald-600" /> חיוג לאיש קשר
                  </a>
                ) : null}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 print:rounded-lg">
              <h3 className="mb-2.5 text-sm font-black text-slate-900">לו״ז תפעולי ושעות התייצבות</h3>
              {(report.days?.length ?? 0) > 0 ? (
                <div className="space-y-2.5">
                  {report.days.map((d, idx) => (
                    <div key={idx} className="rounded-xl border border-slate-100 bg-slate-50 p-3 print:bg-white">
                      <p className="mb-2 text-xs font-extrabold text-slate-700">{formatShortDateHe(d.day_date)}</p>
                      <div className="grid grid-cols-4 gap-2 text-center">
                        <div className="rounded-lg border border-slate-200 bg-white p-1.5">
                          <p className="text-[10px] font-bold text-slate-500">מחסן</p>
                          <p className="font-mono text-sm font-extrabold">{shortTime(d.warehouse_time ?? ev.warehouse_time)}</p>
                        </div>
                        <div className="rounded-lg border border-slate-200 bg-white p-1.5">
                          <p className="text-[10px] font-bold text-slate-500">מוכנות</p>
                          <p className="font-mono text-sm font-extrabold">{shortTime(d.ready_time ?? ev.ready_time)}</p>
                        </div>
                        <div className="rounded-lg border border-slate-200 bg-white p-1.5">
                          <p className="text-[10px] font-bold text-slate-500">תחילה</p>
                          <p className="font-mono text-sm font-extrabold">{shortTime(d.start_time ?? ev.start_time)}</p>
                        </div>
                        <div className="rounded-lg border border-slate-200 bg-white p-1.5">
                          <p className="text-[10px] font-bold text-slate-500">סיום</p>
                          <p className="font-mono text-sm font-extrabold">{shortTime(d.end_time ?? ev.end_time)}</p>
                        </div>
                      </div>
                      {d.notes ? <p className="mt-2 text-xs font-medium text-slate-600">הערות יום: {d.notes}</p> : null}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-4 gap-2 text-center">
                  <div className="rounded-xl border border-slate-200 p-2">
                    <p className="text-[11px] font-bold text-slate-500">מחסן</p>
                    <p className="font-mono text-sm font-extrabold">{shortTime(ev.warehouse_time)}</p>
                  </div>
                  <div className="rounded-xl border border-slate-200 p-2">
                    <p className="text-[11px] font-bold text-slate-500">מוכנות</p>
                    <p className="font-mono text-sm font-extrabold">{shortTime(ev.ready_time)}</p>
                  </div>
                  <div className="rounded-xl border border-slate-200 p-2">
                    <p className="text-[11px] font-bold text-slate-500">תחילה</p>
                    <p className="font-mono text-sm font-extrabold">{shortTime(ev.start_time)}</p>
                  </div>
                  <div className="rounded-xl border border-slate-200 p-2">
                    <p className="text-[11px] font-bold text-slate-500">סיום</p>
                    <p className="font-mono text-sm font-extrabold">{shortTime(ev.end_time)}</p>
                  </div>
                </div>
              )}
            </div>

            {ev.field_notes || ev.notes ? (
              <div className="rounded-2xl border-2 border-amber-300 bg-amber-50/70 p-4 print:rounded-lg print:bg-white">
                <h3 className="text-sm font-black text-amber-950">דגשים והערות לצוות שטח ומחסן</h3>
                {ev.field_notes ? (
                  <p className="mt-1.5 whitespace-pre-line text-sm font-semibold leading-relaxed text-slate-900">
                    {ev.field_notes}
                  </p>
                ) : null}
                {ev.notes ? (
                  <p className="mt-1.5 whitespace-pre-line text-sm leading-relaxed text-slate-700">{ev.notes}</p>
                ) : null}
              </div>
            ) : null}

            {(report.crew?.length ?? 0) > 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-4 print:rounded-lg">
                <h3 className="mb-2.5 flex items-center gap-1.5 text-sm font-black text-slate-900">
                  <Users className="size-4 text-slate-600" /> צוות משובץ לאירוע ({report.crew.length})
                </h3>
                <div className="flex flex-wrap gap-2">
                  {report.crew.map((c, idx) => (
                    <span
                      key={idx}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-800"
                    >
                      <span>{c.name}</span>
                      {c.role ? <span className="text-slate-500">· {c.role}</span> : null}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="rounded-2xl border border-slate-200 bg-white p-4 print:rounded-lg">
              <h3 className="mb-3 text-sm font-black text-slate-900">מפרט ציוד והעמסה (ללא מחירים)</h3>
              {!(report.sections?.length ?? 0) ? (
                <p className="py-4 text-center text-sm text-slate-500">טרם הוזנו פריטי ציוד בהצעה המשויכת לאירוע זה.</p>
              ) : (
                <div className="space-y-4">
                  {report.sections.map((sec, sIdx) => (
                    <div key={sIdx}>
                      {sec.name ? (
                        <h4 className="mb-2 border-b border-slate-200 pb-1 text-xs font-black uppercase text-slate-600">
                          {sec.name}
                        </h4>
                      ) : null}
                      <table className="w-full border-collapse text-sm">
                        <thead>
                          <tr className="border-b border-slate-200 bg-slate-50 text-xs font-bold text-slate-500">
                            <th className="w-8 px-2 py-1.5 text-center">✓</th>
                            <th className="px-2 py-1.5 text-start">פריט ומפרט טכני</th>
                            <th className="w-20 px-2 py-1.5 text-center">כמות</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {sec.items.map((item, iIdx) => (
                            <tr key={iIdx} className="align-top">
                              <td className="px-2 py-2 text-center font-mono text-base text-slate-400">☐</td>
                              <td className="px-2 py-2">
                                <p className="font-extrabold text-slate-900">
                                  {item.name}
                                  {item.is_optional ? (
                                    <span className="ms-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                                      אופציונלי
                                    </span>
                                  ) : null}
                                </p>
                                {item.description ? (
                                  <p className="mt-0.5 whitespace-pre-line text-xs leading-relaxed text-slate-600">
                                    {item.description}
                                  </p>
                                ) : null}
                              </td>
                              <td className="px-2 py-2 text-center font-mono text-sm font-black text-slate-900">
                                {item.quantity} {item.unit || "יח׳"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {attachments.length > 0 ? (
              <div className="rounded-2xl border border-indigo-200 bg-indigo-50/40 p-4 print:hidden">
                <h3 className="mb-2.5 text-sm font-black text-indigo-950">סקיצות ומפרטים מצורפים ({attachments.length})</h3>
                <div className="space-y-2">
                  {attachments.map((att) => {
                    const href = att.file_url || att.data_url || null;
                    const label = att.title || att.file_name || "קובץ מצורף";
                    return (
                      <div key={att.id} className="flex items-center justify-between gap-2 rounded-xl border border-indigo-100 bg-white p-3">
                        <span className="truncate text-xs font-bold text-slate-800">{label}</span>
                        {href ? (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            download={att.file_name || undefined}
                            className="shrink-0 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white"
                          >
                            פתיחה / הורדה
                          </a>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div className="hidden border-t-2 border-slate-900 pt-4 text-xs font-bold text-slate-700 print:flex print:justify-between">
              <span>אישור העמסה במחסן: ______________________</span>
              <span>אישור החזרה ובדיקת שלמות ציוד: ______________________</span>
            </div>

            <div className="pt-2 print:hidden">
              <button
                type="button"
                onClick={() => window.print()}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-amber-400 text-base font-extrabold text-slate-950 shadow-xs"
              >
                <Printer className="size-5" /> הדפסת דוח אירוע / שמירה כ-PDF
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
