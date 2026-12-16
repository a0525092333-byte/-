import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, ArrowRight, Building2, Calendar, Camera, Check, CheckSquare,
  ChevronLeft, ChevronRight, Clock, FileText, List, Loader2, Lock, LogOut,
  MapPin, Navigation, Phone, Play, Plus, Printer, Receipt, RefreshCw,
  Search, Square, Trash2, Users, X,
} from "lucide-react";
import { toast } from "sonner";
import { dataApiToken, db } from "@/integrations/neon/client";
import { notifyDataChanged } from "@/lib/data-events";
import type { Profile } from "@/lib/types";

type TechTab = "attendance" | "assignments" | "venues" | "hours";

type CrewAssignedDay = {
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
  contact_name: string | null;
  contact_phone: string | null;
  my_role: string;
  docs_count: number;
  days: CrewAssignedDay[];
};

type CrewTimeEntry = {
  id: string;
  user_id: string;
  work_date: string;
  start_time: string | null;
  end_time: string | null;
  break_minutes: number | null;
  day_type: string;
  shift_type: string;
  event_id: string | null;
  event_title?: string | null;
  event_venue?: string | null;
  note: string | null;
  status: string;
  approved_at: string | null;
};

type CrewExpense = {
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

type CrewDocumentRow = {
  id: string;
  crew_member_id: string;
  doc_type: string;
  file_url: string;
  file_name: string | null;
  mime: string | null;
  expiry_date: string | null;
  uploaded_at: string;
};

type CrewBootstrapResponse = {
  ok: boolean;
  todayISO: string;
  monthKey: string;
  profile: { id: string; full_name: string; first_name: string; email: string; phone: string | null; role: string };
  activeEntry: CrewTimeEntry | null;
  monthEntries: CrewTimeEntry[];
  assignedEvents: CrewAssignedEvent[];
  myDocuments: CrewDocumentRow[];
  expenses: CrewExpense[];
};

type FullEventReportData = {
  event: {
    id: string;
    title: string;
    event_type: string;
    event_date: string;
    start_date: string | null;
    end_date: string | null;
    start_time: string | null;
    end_time: string | null;
    warehouse_time: string | null;
    ready_time: string | null;
    venue: string | null;
    address: string | null;
    guest_count: number | null;
    notes: string | null;
    field_notes?: string | null;
    contact_name?: string | null;
    contact_phone?: string | null;
    client_name: string | null;
  };
  days: Array<{
    day_date: string;
    warehouse_time: string | null;
    ready_time: string | null;
    start_time: string | null;
    end_time: string | null;
    notes: string | null;
    sort_order: number;
  }>;
  sections: Array<{
    name: string | null;
    items: Array<{ name: string; description: string | null; quantity: number; unit: string | null; is_optional: boolean; sort_order: number }>;
  }>;
  crew: Array<{ name: string; role: string | null }>;
  attachments: Array<{ id: string; title: string; file_url: string; mime: string | null }>;
};

const pad2 = (v: number) => String(Math.max(0, Math.floor(v))).padStart(2, "0");

function currentMonthKey(): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit" })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}`;
}

function shiftMonthKey(monthKey: string, delta: number): string {
  const [y, m] = monthKey.split("-").map(Number);
  const d = new Date(y, (m || 1) - 1 + delta, 1);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

function monthLabelHe(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  return !y || !m ? monthKey : new Intl.DateTimeFormat("he-IL", { month: "long", year: "numeric" }).format(new Date(y, m - 1, 1));
}

function fullHebrewTodayLabel(): string {
  return new Intl.DateTimeFormat("he-IL", {
    timeZone: "Asia/Jerusalem",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(new Date());
}

function shortDateHe(iso: string | null | undefined): string {
  if (!iso) return "—";
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  return !y || !m || !d ? String(iso).slice(0, 10) : `${pad2(d)}/${pad2(m)}/${y}`;
}

function weekdayHe(iso: string | null | undefined): string {
  if (!iso) return "";
  const dt = new Date(`${String(iso).slice(0, 10)}T12:00:00`);
  return Number.isNaN(dt.getTime()) ? "" : new Intl.DateTimeFormat("he-IL", { weekday: "long" }).format(dt);
}

const shortTime = (t: string | null | undefined) => (t ? String(t).slice(0, 5) : "—");

function calcEntryMinutes(start: string | null, end: string | null, breakMins?: number | null): number {
  if (!start || !end) return 0;
  const a = start.split(":").map(Number);
  const b = end.split(":").map(Number);
  if (a.length < 2 || b.length < 2 || Number.isNaN(a[0]) || Number.isNaN(b[0])) return 0;
  let mins = b[0] * 60 + (b[1] || 0) - (a[0] * 60 + (a[1] || 0));
  if (mins < 0) mins += 24 * 60;
  return Math.max(0, mins - Math.max(0, Number(breakMins || 0)));
}

function formatHoursMinutes(totalMinutes: number): string {
  const m = Math.max(0, Math.round(totalMinutes));
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
}

function calcLiveElapsedSeconds(workDate: string | null | undefined, startTime: string | null | undefined, nowMs: number): number {
  if (!startTime) return 0;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Jerusalem",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    })
      .formatToParts(new Date(nowMs))
      .map((p) => [p.type, p.value]),
  );
  const curH = parts.hour === "24" ? 0 : Number(parts.hour);
  const todayStr = `${parts.year}-${parts.month}-${parts.day}`;
  const [sh, sm, ss] = String(startTime).split(":").map((x) => Number(x) || 0);
  const startSec = sh * 3600 + sm * 60 + ss;
  const curSec = curH * 3600 + Number(parts.minute) * 60 + Number(parts.second);
  const cleanWorkDate = workDate ? String(workDate).slice(0, 10) : todayStr;
  const dayDiff = Math.max(
    0,
    Math.round((new Date(`${todayStr}T12:00:00Z`).getTime() - new Date(`${cleanWorkDate}T12:00:00Z`).getTime()) / 86_400_000),
  );
  let diff = dayDiff * 86_400 + (curSec - startSec);
  if (diff < 0) diff += 86_400;
  return Math.max(0, diff);
}

function formatTimerHMS(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${pad2(Math.floor(s / 3600))}:${pad2(Math.floor((s % 3600) / 60))}:${pad2(s % 60)}`;
}

function eventOccursOnDate(ev: CrewAssignedEvent, dateISO: string): boolean {
  if (ev.event_date === dateISO) return true;
  if (ev.days?.some((d) => String(d.day_date).slice(0, 10) === dateISO)) return true;
  const start = ev.start_date || ev.event_date;
  const end = ev.end_date || start;
  return Boolean(start && end && dateISO >= start && dateISO <= end);
}

function buildWazeUrl(query: string | null | undefined): string | null {
  const q = String(query || "").trim();
  return q ? `https://waze.com/ul?q=${encodeURIComponent(q)}&navigate=yes` : null;
}

function docTypeLabelHe(docType: string): string {
  const map: Record<string, string> = {
    id_card: "תעודת זהות",
    driver_license: "רישיון נהיגה",
    height_permit: "אישור עבודה בגובה",
    safety_cert: "תעודת בטיחות",
    insurance: "ביטוח",
    contract: "חוזה / הסכם",
  };
  return map[docType] || docType || "מסמך אישי";
}

async function compressReceiptFile(file: File): Promise<{ dataUrl: string; mime: string; fileName: string }> {
  if (!file.type.startsWith("image/")) {
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ dataUrl: String(reader.result || ""), mime: file.type || "application/octet-stream", fileName: file.name });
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
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return {
    dataUrl: canvas.toDataURL("image/jpeg", 0.82),
    mime: "image/jpeg",
    fileName: file.name.replace(/\.[a-z0-9]+$/i, ".jpg"),
  };
}

function NsBrandVectorLogo({ className = "h-9 w-auto" }: { className?: string }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 330 82" fill="none" className={className} aria-label="N&S Multimedia">
      <defs>
        <linearGradient id="nsBrandGold" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#F8D66D" />
          <stop offset="50%" stopColor="#D9A72E" />
          <stop offset="100%" stopColor="#A97B15" />
        </linearGradient>
      </defs>
      <g stroke="url(#nsBrandGold)" strokeWidth="6.5" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="76,14 56,34 76,54" />
        <polyline points="54,14 34,34 54,54" />
        <polyline points="32,14 12,34 32,54" />
      </g>
      <text x="165" y="50" textAnchor="middle" fill="#0F172A" fontFamily="Heebo, system-ui, sans-serif" fontWeight="900" fontSize="45" letterSpacing="1">
        N&amp;S
      </text>
      <g stroke="url(#nsBrandGold)" strokeWidth="6.5" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="254,14 274,34 254,54" />
        <polyline points="276,14 296,34 276,54" />
        <polyline points="298,14 318,34 298,54" />
      </g>
      <text x="165" y="74" textAnchor="middle" fill="#9A6F12" fontFamily="Heebo, system-ui, sans-serif" fontWeight="800" fontSize="13.5" letterSpacing="5">
        MULTIMEDIA
      </text>
    </svg>
  );
}

export function TechnicianMobileApp({
  profile,
  initialPathname,
  onLogout,
}: {
  profile: Profile;
  initialPathname?: string;
  onLogout: () => Promise<void> | void;
}) {
  const qc = useQueryClient();
  const [activeTab, setActiveTab] = useState<TechTab>("attendance");
  const [selectedMonth, setSelectedMonth] = useState<string>(() => currentMonthKey());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const [openReportEventId, setOpenReportEventId] = useState<string | null>(() => {
    const m = String(initialPathname || "").match(/^\/events\/([0-9a-fA-F-]{16,})/);
    return m ? m[1] : null;
  });
  const [checkedItems, setCheckedItems] = useState<Record<string, boolean>>({});
  const [clockBusy, setClockBusy] = useState(false);
  const [clockOutModalOpen, setClockOutModalOpen] = useState(false);
  const [clockOutNote, setClockOutNote] = useState("");

  const [expenseModalOpen, setExpenseModalOpen] = useState(false);
  const [expenseAmount, setExpenseAmount] = useState("");
  const [expenseDesc, setExpenseDesc] = useState("");
  const [expenseFile, setExpenseFile] = useState<{ dataUrl: string; mime: string; fileName: string } | null>(null);
  const [expenseBusy, setExpenseBusy] = useState(false);
  const receiptInputRef = useRef<HTMLInputElement>(null);

  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [manualDate, setManualDate] = useState("");
  const [manualStart, setManualStart] = useState("08:00");
  const [manualEnd, setManualEnd] = useState("17:00");
  const [manualEventId, setManualEventId] = useState("");
  const [manualNote, setManualNote] = useState("");
  const [manualBusy, setManualBusy] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<CrewTimeEntry | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const [assignmentsView, setAssignmentsView] = useState<"agenda" | "month">("agenda");
  const [showPastAssignments, setShowPastAssignments] = useState(false);
  const [calendarMonth, setCalendarMonth] = useState<string>(() => currentMonthKey());
  const [venueSearch, setVenueSearch] = useState("");
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);

  const bootstrapQ = useQuery({
    queryKey: ["crew_mobile_bootstrap", profile.id, selectedMonth],
    queryFn: async (): Promise<CrewBootstrapResponse> => {
      const token = await dataApiToken();
      const res = await fetch(`/api/crew-mobile/bootstrap?month=${encodeURIComponent(selectedMonth)}`, {
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) throw new Error(data?.message || "לא הצלחנו לטעון את נתוני האפליקציה");
      return data as CrewBootstrapResponse;
    },
    staleTime: 20_000,
    refetchInterval: 60_000,
  });

  const activeEntry = bootstrapQ.data?.activeEntry ?? null;
  const todayISO = bootstrapQ.data?.todayISO ?? new Date().toISOString().slice(0, 10);
  const assignedEvents = bootstrapQ.data?.assignedEvents ?? [];
  const monthEntries = bootstrapQ.data?.monthEntries ?? [];
  const expenses = bootstrapQ.data?.expenses ?? [];
  const myDocuments = bootstrapQ.data?.myDocuments ?? [];

  useEffect(() => {
    if (!activeEntry) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeEntry?.id, activeEntry?.start_time]);

  const { todayEvents, nextUpcomingEvent, upcomingAssignments, pastAssignments } = useMemo(() => {
    const todayList = assignedEvents.filter((ev) => eventOccursOnDate(ev, todayISO));
    const upcoming = assignedEvents.filter((ev) => (ev.end_date || ev.event_date) >= todayISO);
    const past = assignedEvents.filter((ev) => Boolean((ev.end_date || ev.event_date) && (ev.end_date || ev.event_date) < todayISO)).reverse();
    const nextAfterToday = upcoming.find((ev) => !todayList.some((t) => t.id === ev.id)) ?? null;
    return { todayEvents: todayList, nextUpcomingEvent: nextAfterToday, upcomingAssignments: upcoming, pastAssignments: past };
  }, [assignedEvents, todayISO]);

  const [selectedTodayIdx, setSelectedTodayIdx] = useState(0);
  const primaryTodayEvent = todayEvents[selectedTodayIdx] ?? todayEvents[0] ?? null;
  const featuredHomeEvent = primaryTodayEvent ?? nextUpcomingEvent;

  const reportQ = useQuery({
    queryKey: ["crew_event_report", openReportEventId],
    enabled: Boolean(openReportEventId),
    queryFn: async (): Promise<FullEventReportData> => {
      const eventId = openReportEventId as string;
      const token = await dataApiToken();
      const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/report`, {
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) throw new Error(data?.message || "לא הצלחנו לטעון את דוח האירוע המלא");

      const [specsRes, docsRes] = await Promise.all([
        Promise.resolve(db.from<any[]>("technical_specs").select("*").eq("event_id", eventId)).catch(() => ({ data: [] as any[] })),
        Promise.resolve(db.from<any[]>("documents").select("*").eq("event_id", eventId)).catch(() => ({ data: [] as any[] })),
      ]);

      const attachments: FullEventReportData["attachments"] = [];
      for (const sp of specsRes?.data ?? []) {
        const url = sp.file_url || sp.data_url || sp.url || "";
        if (url) attachments.push({ id: String(sp.id), title: String(sp.title || sp.name || sp.file_name || sp.caption || "סקיצה / מפרט טכני"), file_url: String(url), mime: sp.mime || null });
      }
      for (const dc of docsRes?.data ?? []) {
        const dUrl = dc.file_url || dc.data_url || dc.url || "";
        if (dUrl) attachments.push({ id: String(dc.id), title: String(dc.title || dc.name || dc.file_name || "מסמך אירוע"), file_url: String(dUrl), mime: dc.mime || null });
      }
      return {
        event: data.event,
        days: Array.isArray(data.days) ? data.days : [],
        sections: Array.isArray(data.sections) ? data.sections : [],
        crew: Array.isArray(data.crew) ? data.crew : [],
        attachments,
      };
    },
    staleTime: 15_000,
  });

  const firstName = useMemo(() => {
    if (bootstrapQ.data?.profile?.first_name) return bootstrapQ.data.profile.first_name;
    const raw = String(profile.full_name || profile.email || "עובד").trim();
    return raw.split(/\s+/)[0] || raw;
  }, [bootstrapQ.data?.profile?.first_name, profile.full_name, profile.email]);

  const liveSeconds = activeEntry ? calcLiveElapsedSeconds(activeEntry.work_date, activeEntry.start_time, nowMs) : 0;

  const monthSummary = useMemo(() => {
    let totalMinutes = 0;
    let completedCount = 0;
    for (const e of monthEntries) {
      if (e.start_time && e.end_time) {
        totalMinutes += calcEntryMinutes(e.start_time, e.end_time, e.break_minutes);
        completedCount += 1;
      }
    }
    const totalExpenses = expenses.reduce((sum, ex) => sum + (Number(ex.amount) || 0), 0);
    return { totalMinutes, formattedHours: formatHoursMinutes(totalMinutes), completedCount, totalExpenses };
  }, [monthEntries, expenses]);

  const derivedVenues = useMemo(() => {
    const map = new Map<string, { name: string; address: string | null; wazeQuery: string | null }>();
    for (const ev of assignedEvents) {
      const name = String(ev.venue || "").trim();
      if (!name) continue;
      const key = name.toLowerCase();
      const prev = map.get(key);
      if (prev) {
        if (!prev.address && ev.address) prev.address = ev.address;
        if (!prev.wazeQuery && ev.waze_query) prev.wazeQuery = ev.waze_query;
      } else {
        map.set(key, { name, address: ev.address, wazeQuery: ev.waze_query });
      }
    }
    const q = venueSearch.trim().toLowerCase();
    const list = Array.from(map.values());
    return q ? list.filter((v) => `${v.name} ${v.address ?? ""}`.toLowerCase().includes(q)) : list;
  }, [assignedEvents, venueSearch]);

  async function handleClockIn() {
    if (clockBusy) return;
    setClockBusy(true);
    try {
      const token = await dataApiToken();
      const res = await fetch("/api/crew-mobile/clock-in", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ event_id: primaryTodayEvent?.id || null }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        toast.error(data?.message || "לא הצלחנו לפתוח משמרת");
        return;
      }
      setNowMs(Date.now());
      await qc.invalidateQueries({ queryKey: ["crew_mobile_bootstrap"] });
      notifyDataChanged("crew");
      toast.success("נכנסת למשמרת — עבודה נעימה!");
    } catch {
      toast.error("שגיאת תקשורת בפתיחת המשמרת");
    } finally {
      setClockBusy(false);
    }
  }

  async function confirmClockOut() {
    if (!activeEntry || clockBusy) return;
    setClockBusy(true);
    try {
      const token = await dataApiToken();
      const res = await fetch("/api/crew-mobile/clock-out", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ entry_id: activeEntry.id, note: clockOutNote.trim() || undefined }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        toast.error(data?.message || "לא הצלחנו לסיים את המשמרת");
        return;
      }
      setClockOutModalOpen(false);
      setClockOutNote("");
      await qc.invalidateQueries({ queryKey: ["crew_mobile_bootstrap"] });
      notifyDataChanged("crew");
      toast.success("המשמרת הסתיימה ונשמרה בהצלחה");
    } catch {
      toast.error("שגיאת תקשורת בסיום המשמרת");
    } finally {
      setClockBusy(false);
    }
  }

  async function confirmDeleteShift() {
    if (!deleteTarget || deleteBusy) return;
    const targetId = deleteTarget.id;
    setDeleteBusy(true);
    try {
      const token = await dataApiToken();
      const res = await fetch(`/api/shifts/${encodeURIComponent(targetId)}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        toast.error(data?.message || "לא ניתן למחוק את המשמרת");
        return;
      }
      qc.setQueryData<CrewBootstrapResponse | undefined>(["crew_mobile_bootstrap", profile.id, selectedMonth], (prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          activeEntry: prev.activeEntry?.id === targetId ? null : prev.activeEntry,
          monthEntries: prev.monthEntries.filter((e) => e.id !== targetId),
        };
      });
      setDeleteTarget(null);
      notifyDataChanged("crew");
      void qc.invalidateQueries({ queryKey: ["crew_mobile_bootstrap"] });
      toast.success("דיווח המשמרת נמחק בהצלחה");
    } catch {
      toast.error("שגיאת תקשורת במחיקת המשמרת");
    } finally {
      setDeleteBusy(false);
    }
  }

  async function handleSaveManualShift() {
    if (manualBusy) return;
    if (!manualStart || !manualEnd) {
      toast.error("נא להזין שעת כניסה ושעת יציאה");
      return;
    }
    setManualBusy(true);
    try {
      const token = await dataApiToken();
      const res = await fetch("/api/crew-mobile/manual-entry", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          work_date: manualDate || todayISO,
          start_time: manualStart,
          end_time: manualEnd,
          event_id: manualEventId || null,
          note: manualNote.trim() || null,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        toast.error(data?.message || "לא הצלחנו לשמור את המשמרת");
        return;
      }
      setManualModalOpen(false);
      setManualNote("");
      await qc.invalidateQueries({ queryKey: ["crew_mobile_bootstrap"] });
      notifyDataChanged("crew");
      toast.success("המשמרת הידנית נוספה בהצלחה");
    } catch {
      toast.error("שגיאת תקשורת בשמירת המשמרת");
    } finally {
      setManualBusy(false);
    }
  }

  async function handleSaveExpense() {
    if (expenseBusy) return;
    const amountNum = Number(expenseAmount) || 0;
    if (amountNum <= 0 && !expenseFile) {
      toast.error("נא להזין סכום או לצלם קבלה");
      return;
    }
    setExpenseBusy(true);
    try {
      const token = await dataApiToken();
      const res = await fetch("/api/crew-mobile/expenses", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          work_date: activeEntry?.work_date || todayISO,
          time_entry_id: activeEntry?.id || monthEntries[0]?.id || null,
          event_id: activeEntry?.event_id || primaryTodayEvent?.id || null,
          amount: amountNum,
          description: expenseDesc.trim() || null,
          data_url: expenseFile?.dataUrl || null,
          mime: expenseFile?.mime || null,
          file_name: expenseFile?.fileName || null,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        toast.error(data?.message || "לא הצלחנו לשמור את הקבלה");
        return;
      }
      setExpenseModalOpen(false);
      setExpenseAmount("");
      setExpenseDesc("");
      setExpenseFile(null);
      await qc.invalidateQueries({ queryKey: ["crew_mobile_bootstrap"] });
      toast.success("הקבלה / ההוצאה נשמרה בהצלחה");
    } catch {
      toast.error("שגיאת תקשורת בשמירת הקבלה");
    } finally {
      setExpenseBusy(false);
    }
  }

  async function handleDeleteExpense(expId: string) {
    try {
      const token = await dataApiToken();
      const res = await fetch(`/api/crew-mobile/expenses/${encodeURIComponent(expId)}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        toast.error(data?.message || "לא ניתן למחוק הוצאה זו");
        return;
      }
      await qc.invalidateQueries({ queryKey: ["crew_mobile_bootstrap"] });
      toast.success("ההוצאה נמחקה");
    } catch {
      toast.error("שגיאת תקשורת במחיקת ההוצאה");
    }
  }

  const homeEventBoxText = useMemo(() => {
    if (primaryTodayEvent) {
      return primaryTodayEvent.venue ? `${primaryTodayEvent.title} — ${primaryTodayEvent.venue}` : primaryTodayEvent.title;
    }
    if (nextUpcomingEvent) {
      const loc = nextUpcomingEvent.venue ? ` — ${nextUpcomingEvent.venue}` : "";
      return `אין שיבוץ להיום · הבא (${shortDateHe(nextUpcomingEvent.event_date)}): ${nextUpcomingEvent.title}${loc}`;
    }
    return "אין שיבוץ אירוע להיום";
  }, [primaryTodayEvent, nextUpcomingEvent]);

  const homeWazeUrl = buildWazeUrl(featuredHomeEvent?.waze_query);
  const reportAssignedMeta = useMemo(() => assignedEvents.find((e) => e.id === openReportEventId) ?? null, [assignedEvents, openReportEventId]);

  const monthGridDays = useMemo(() => {
    const [y, m] = calendarMonth.split("-").map(Number);
    if (!y || !m) return [];
    const startWeekday = new Date(y, m - 1, 1).getDay();
    const daysInMonth = new Date(y, m, 0).getDate();
    const cells: Array<{ iso: string | null; dayNum: number | null; events: CrewAssignedEvent[] }> = [];
    for (let i = 0; i < startWeekday; i++) cells.push({ iso: null, dayNum: null, events: [] });
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${y}-${pad2(m)}-${pad2(d)}`;
      cells.push({ iso, dayNum: d, events: assignedEvents.filter((ev) => eventOccursOnDate(ev, iso)) });
    }
    return cells;
  }, [calendarMonth, assignedEvents]);

  return (
    <div dir="rtl" className="min-h-[100dvh] bg-slate-50 font-sans text-slate-900">
      {openReportEventId ? (
        <div className="min-h-[100dvh] bg-slate-50 pb-10 print:bg-white print:pb-0">
          <header className="sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-950 px-4 py-3 text-white shadow-sm print:hidden">
            <button type="button" onClick={() => setOpenReportEventId(null)} className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-white/10 px-3 text-sm font-bold text-white active:scale-95">
              <ArrowRight className="size-4" />
              <span>חזרה</span>
            </button>
            <span className="truncate text-sm font-bold text-amber-300">דוח אירוע מלא לצוות</span>
            <button
              type="button"
              onClick={() => window.print()}
              disabled={reportQ.isLoading || Boolean(reportQ.error)}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-amber-400 px-3.5 text-sm font-extrabold text-slate-950 shadow-xs active:scale-95 disabled:opacity-50"
            >
              <Printer className="size-4" />
              <span>הדפסה / PDF</span>
            </button>
          </header>

          {reportQ.isLoading ? (
            <div className="flex flex-col items-center justify-center py-24 text-slate-500 print:hidden">
              <Loader2 className="mb-3 size-7 animate-spin text-emerald-600" />
              <p className="text-base font-medium">טוען דוח אירוע ומפרט ציוד…</p>
            </div>
          ) : reportQ.error || !reportQ.data ? (
            <div className="mx-auto max-w-md p-6 text-center print:hidden">
              <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-red-800">
                <p className="text-base font-bold">{(reportQ.error as Error)?.message || "לא הצלחנו לטעון את דוח האירוע"}</p>
                <button type="button" onClick={() => void reportQ.refetch()} className="mt-4 inline-flex h-11 items-center gap-2 rounded-xl bg-red-600 px-5 text-sm font-bold text-white">
                  <RefreshCw className="size-4" /> נסה שוב
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="mx-auto max-w-xl space-y-3.5 p-4 print:hidden">
                <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-emerald-700">
                    <span className="rounded-full bg-emerald-50 px-2.5 py-0.5">
                      {shortDateHe(reportQ.data.event.event_date)} {weekdayHe(reportQ.data.event.event_date) ? `· ${weekdayHe(reportQ.data.event.event_date)}` : ""}
                    </span>
                    {reportQ.data.event.event_type ? <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-slate-700">{reportQ.data.event.event_type}</span> : null}
                    {reportQ.data.event.guest_count ? <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-slate-700">{reportQ.data.event.guest_count} אורחים</span> : null}
                  </div>
                  <h1 className="mt-2 text-xl font-extrabold leading-snug text-slate-950">{reportQ.data.event.title}</h1>
                  {reportQ.data.event.client_name ? (
                    <p className="mt-1 text-sm font-medium text-slate-600">
                      לקוח: <strong className="text-slate-900">{reportQ.data.event.client_name}</strong>
                    </p>
                  ) : null}

                  <div className="mt-3 space-y-1.5 rounded-xl bg-slate-50 p-3 text-sm">
                    <div className="flex items-start gap-2">
                      <MapPin className="mt-0.5 size-4 shrink-0 text-emerald-600" />
                      <div>
                        <p className="font-bold text-slate-900">{reportQ.data.event.venue || "לא צוין שם אולם"}</p>
                        {reportQ.data.event.address || reportAssignedMeta?.address ? (
                          <p className="text-slate-600">{reportQ.data.event.address || reportAssignedMeta?.address}</p>
                        ) : null}
                      </div>
                    </div>
                    {(reportQ.data.event.contact_name || reportQ.data.event.contact_phone || reportAssignedMeta?.contact_phone) ? (
                      <div className="flex items-center gap-2 border-t border-slate-200/80 pt-2">
                        <Phone className="size-4 shrink-0 text-blue-600" />
                        <span className="font-medium text-slate-800">
                          איש קשר בשטח: <strong>{reportQ.data.event.contact_name || reportAssignedMeta?.contact_name || "אחראי אירוע"}</strong>
                          {reportQ.data.event.contact_phone || reportAssignedMeta?.contact_phone ? ` (${reportQ.data.event.contact_phone || reportAssignedMeta?.contact_phone})` : ""}
                        </span>
                      </div>
                    ) : null}
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-2.5">
                    {(() => {
                      const url = buildWazeUrl(reportQ.data.event.address || reportAssignedMeta?.waze_query || reportQ.data.event.venue || "");
                      return url ? (
                        <a href={url} target="_blank" rel="noopener noreferrer" className="flex h-12 items-center justify-center gap-2 rounded-xl bg-sky-600 px-3 text-sm font-bold text-white shadow-xs active:scale-[0.98]">
                          <Navigation className="size-4" />
                          <span>ניווט ב-Waze</span>
                        </a>
                      ) : (
                        <div className="flex h-12 items-center justify-center rounded-xl border border-slate-200 bg-slate-100 px-3 text-xs font-medium text-slate-400">לא הוזנה כתובת</div>
                      );
                    })()}
                    {(() => {
                      const phone = reportQ.data.event.contact_phone || reportAssignedMeta?.contact_phone;
                      return phone ? (
                        <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className="flex h-12 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold text-slate-900 shadow-xs active:scale-[0.98]">
                          <Phone className="size-4 text-emerald-600" />
                          <span>חיוג לאחראי</span>
                        </a>
                      ) : (
                        <div className="flex h-12 items-center justify-center rounded-xl border border-slate-200 bg-slate-100 px-3 text-xs font-medium text-slate-400">אין טלפון</div>
                      );
                    })()}
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                  <h2 className="mb-2.5 flex items-center gap-2 text-base font-extrabold text-slate-900">
                    <Clock className="size-4 text-amber-600" />
                    <span>לו״ז תפעולי ושעות התייצבות</span>
                  </h2>
                  {(reportQ.data.days.length > 0
                    ? reportQ.data.days
                    : [{
                        day_date: reportQ.data.event.event_date,
                        warehouse_time: reportQ.data.event.warehouse_time,
                        ready_time: reportQ.data.event.ready_time,
                        start_time: reportQ.data.event.start_time,
                        end_time: reportQ.data.event.end_time,
                        notes: null,
                        sort_order: 0,
                      }]
                  ).map((day, idx) => (
                    <div key={`${day.day_date}-${idx}`} className={idx > 0 ? "mt-3 border-t border-slate-200 pt-3" : ""}>
                      {reportQ.data.days.length > 1 ? (
                        <p className="mb-2 text-xs font-bold text-slate-700">יום {idx + 1} · {shortDateHe(day.day_date)} ({weekdayHe(day.day_date)})</p>
                      ) : null}
                      <div className="grid grid-cols-4 gap-2 text-center">
                        <div className="rounded-xl bg-amber-50 p-2">
                          <p className="text-[11px] font-semibold text-amber-900">מחסן</p>
                          <p className="mt-0.5 text-sm font-extrabold tabular-nums text-amber-950">{shortTime(day.warehouse_time)}</p>
                        </div>
                        <div className="rounded-xl bg-emerald-50 p-2">
                          <p className="text-[11px] font-semibold text-emerald-900">מוכנות</p>
                          <p className="mt-0.5 text-sm font-extrabold tabular-nums text-emerald-950">{shortTime(day.ready_time)}</p>
                        </div>
                        <div className="rounded-xl bg-slate-100 p-2">
                          <p className="text-[11px] font-semibold text-slate-600">תחילה</p>
                          <p className="mt-0.5 text-sm font-extrabold tabular-nums text-slate-900">{shortTime(day.start_time)}</p>
                        </div>
                        <div className="rounded-xl bg-slate-100 p-2">
                          <p className="text-[11px] font-semibold text-slate-600">סיום</p>
                          <p className="mt-0.5 text-sm font-extrabold tabular-nums text-slate-900">{shortTime(day.end_time)}</p>
                        </div>
                      </div>
                      {day.notes ? <p className="mt-2 rounded-lg bg-slate-50 px-3 py-1.5 text-xs text-slate-700">{day.notes}</p> : null}
                    </div>
                  ))}
                </div>

                {(reportQ.data.event.field_notes || reportQ.data.event.notes) ? (
                  <div className="rounded-2xl border-2 border-amber-300 bg-amber-50/80 p-4 shadow-xs">
                    <h2 className="mb-1.5 flex items-center gap-2 text-base font-extrabold text-amber-950">
                      <AlertTriangle className="size-4 text-amber-700" />
                      <span>דגשים והערות פנימיות לצוות ומחסן</span>
                    </h2>
                    {reportQ.data.event.field_notes ? <p className="whitespace-pre-line text-sm font-medium leading-relaxed text-amber-950">{reportQ.data.event.field_notes}</p> : null}
                    {reportQ.data.event.notes ? (
                      <p className={`whitespace-pre-line text-sm leading-relaxed text-slate-800 ${reportQ.data.event.field_notes ? "mt-2 border-t border-amber-200 pt-2" : ""}`}>
                        {reportQ.data.event.notes}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                  <div className="mb-3 flex items-center justify-between">
                    <h2 className="flex items-center gap-2 text-base font-extrabold text-slate-900">
                      <CheckSquare className="size-4 text-emerald-600" />
                      <span>מפרט ציוד להעמסה והקמה</span>
                    </h2>
                    <span className="text-xs font-semibold text-slate-500">סימון אישי בשטח</span>
                  </div>
                  {reportQ.data.sections.length === 0 ? (
                    <p className="py-4 text-center text-sm text-slate-500">טרם הוזנו שורות מפרט ציוד בהצעת המחיר של האירוע.</p>
                  ) : (
                    <div className="space-y-4">
                      {reportQ.data.sections.map((sec, sIdx) => (
                        <div key={sIdx} className="space-y-2">
                          {sec.name ? <h3 className="rounded-lg bg-slate-100 px-3 py-1 text-xs font-extrabold text-slate-700">{sec.name}</h3> : null}
                          <div className="divide-y divide-slate-100">
                            {sec.items.map((item, iIdx) => {
                              const checkKey = `${openReportEventId}-${sIdx}-${iIdx}`;
                              const isChecked = Boolean(checkedItems[checkKey]);
                              return (
                                <button
                                  key={checkKey}
                                  type="button"
                                  onClick={() => setCheckedItems((p) => ({ ...p, [checkKey]: !p[checkKey] }))}
                                  className="flex w-full items-start justify-between gap-3 py-2.5 text-start"
                                >
                                  <div className="flex min-w-0 items-start gap-2.5">
                                    <span className={`mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md border ${isChecked ? "border-emerald-600 bg-emerald-600 text-white" : "border-slate-300 bg-white"}`}>
                                      {isChecked ? <Check className="size-3.5" /> : null}
                                    </span>
                                    <div className="min-w-0">
                                      <p className={`text-base font-bold leading-snug ${isChecked ? "text-slate-400 line-through" : "text-slate-900"}`}>
                                        {item.name}
                                        {item.is_optional ? <span className="ms-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-bold text-amber-800">אופציונלי</span> : null}
                                      </p>
                                      {item.description ? <p className="mt-0.5 whitespace-pre-line text-xs leading-relaxed text-slate-600">{item.description}</p> : null}
                                    </div>
                                  </div>
                                  <span className="shrink-0 rounded-lg bg-slate-100 px-2.5 py-1 text-sm font-extrabold tabular-nums text-slate-900">
                                    {item.quantity} {item.unit || "יח׳"}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                  <h2 className="mb-2.5 flex items-center gap-2 text-base font-extrabold text-slate-900">
                    <Users className="size-4 text-indigo-600" />
                    <span>צוות משובץ לאירוע ({reportQ.data.crew.length})</span>
                  </h2>
                  {reportQ.data.crew.length === 0 ? (
                    <p className="text-sm text-slate-500">טרם פורסמה רשימת צוות נוספת לאירוע.</p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {reportQ.data.crew.map((c, i) => (
                        <div key={`${c.name}-${i}`} className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm">
                          <span className="font-bold text-slate-900">{c.name}</span>
                          {c.role ? <span className="text-xs text-slate-500"> · {c.role}</span> : null}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {reportQ.data.attachments.length > 0 ? (
                  <div className="rounded-2xl border border-indigo-200 bg-indigo-50/50 p-4 shadow-xs">
                    <h2 className="mb-2.5 flex items-center gap-2 text-base font-extrabold text-indigo-950">
                      <FileText className="size-4 text-indigo-700" />
                      <span>סקיצות ומפרטים מצורפים ({reportQ.data.attachments.length})</span>
                    </h2>
                    <div className="space-y-2">
                      {reportQ.data.attachments.map((att) => (
                        <a
                          key={att.id}
                          href={att.file_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          download={att.file_url.startsWith("data:") ? att.title : undefined}
                          className="flex items-center justify-between rounded-xl border border-indigo-200 bg-white px-3.5 py-2.5 text-sm font-bold text-indigo-900 shadow-2xs"
                        >
                          <span className="truncate">{att.title}</span>
                          <span className="shrink-0 text-xs text-indigo-600">פתיחה ↗</span>
                        </a>
                      ))}
                    </div>
                  </div>
                ) : null}

                <button
                  type="button"
                  onClick={() => window.print()}
                  className="flex h-14 w-full items-center justify-center gap-2 rounded-2xl bg-slate-950 text-base font-extrabold text-amber-300 shadow-md active:scale-[0.99]"
                >
                  <Printer className="size-5" />
                  <span>הדפסת דוח אירוע / שמירה כ-PDF</span>
                </button>
              </div>

              <div className="hidden bg-white p-6 text-black print:block">
                <div className="flex items-center justify-between border-b-2 border-black pb-3">
                  <div>
                    <h1 className="text-2xl font-black">דוח אירוע ומפרט העמסה לצוות — נס מולטימדיה</h1>
                    <p className="text-sm">תאריך האירוע: <strong>{shortDateHe(reportQ.data.event.event_date)}</strong> ({weekdayHe(reportQ.data.event.event_date)})</p>
                  </div>
                  <NsBrandVectorLogo className="h-11 w-auto" />
                </div>
                <div className="mt-4 grid grid-cols-2 gap-3 rounded-lg border border-black p-3 text-sm">
                  <div>
                    <p><strong>שם האירוע:</strong> {reportQ.data.event.title}</p>
                    <p><strong>מקום / אולם:</strong> {reportQ.data.event.venue || "—"}</p>
                    <p><strong>כתובת:</strong> {reportQ.data.event.address || reportAssignedMeta?.address || "—"}</p>
                  </div>
                  <div>
                    <p><strong>לקוח:</strong> {reportQ.data.event.client_name || "—"}</p>
                    <p>
                      <strong>איש קשר בשטח:</strong> {reportQ.data.event.contact_name || reportAssignedMeta?.contact_name || "—"}{" "}
                      {reportQ.data.event.contact_phone || reportAssignedMeta?.contact_phone ? `(${reportQ.data.event.contact_phone || reportAssignedMeta?.contact_phone})` : ""}
                    </p>
                    <p>
                      <strong>שעות:</strong> מחסן {shortTime(reportQ.data.event.warehouse_time)} | מוכנות {shortTime(reportQ.data.event.ready_time)} | תחילה {shortTime(reportQ.data.event.start_time)} | סיום {shortTime(reportQ.data.event.end_time)}
                    </p>
                  </div>
                </div>
                {(reportQ.data.event.field_notes || reportQ.data.event.notes) ? (
                  <div className="mt-3 rounded-lg border border-black bg-slate-50 p-3 text-sm">
                    <p className="font-bold underline">הערות ודגשים לצוות שטח ומחסן:</p>
                    {reportQ.data.event.field_notes ? <p className="mt-1 whitespace-pre-line">{reportQ.data.event.field_notes}</p> : null}
                    {reportQ.data.event.notes ? <p className="mt-1 whitespace-pre-line">{reportQ.data.event.notes}</p> : null}
                  </div>
                ) : null}
                {reportQ.data.crew.length > 0 ? (
                  <div className="mt-3 text-sm">
                    <strong>צוות משובץ: </strong>
                    {reportQ.data.crew.map((c) => `${c.name}${c.role ? ` (${c.role})` : ""}`).join(" · ")}
                  </div>
                ) : null}
                <table className="mt-4 w-full border-collapse border border-black text-sm">
                  <thead>
                    <tr className="bg-slate-100">
                      <th className="w-10 border border-black px-2 py-1.5 text-center">✓</th>
                      <th className="border border-black px-2.5 py-1.5 text-start">פריט ומפרט טכני</th>
                      <th className="w-24 border border-black px-2 py-1.5 text-center">כמות</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportQ.data.sections.flatMap((sec) =>
                      sec.items.map((it, idx) => (
                        <tr key={`${sec.name || "s"}-${idx}`}>
                          <td className="border border-black px-2 py-1.5 text-center text-base">☐</td>
                          <td className="border border-black px-2.5 py-1.5">
                            <div className="font-bold">{it.name} {it.is_optional ? "(אופציונלי)" : ""}</div>
                            {it.description ? <div className="whitespace-pre-line text-xs text-slate-700">{it.description}</div> : null}
                          </td>
                          <td className="border border-black px-2 py-1.5 text-center font-bold tabular-nums">{it.quantity} {it.unit || "יח׳"}</td>
                        </tr>
                      )),
                    )}
                  </tbody>
                </table>
                <div className="mt-8 flex justify-between border-t border-black pt-4 text-xs">
                  <span>חתימת אחראי העמסה במחסן: ______________________</span>
                  <span>חתימת ראש צוות בשטח: ______________________</span>
                </div>
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="mx-auto flex min-h-[100dvh] max-w-md flex-col bg-white shadow-xs">
          <header className="flex items-center justify-between border-b border-slate-100 bg-white px-4 py-3">
            <div className="min-w-0">
              <h1 className="truncate text-lg font-extrabold text-slate-950">שלום, {firstName}</h1>
              <p className="text-xs font-medium text-slate-500">{fullHebrewTodayLabel()}</p>
            </div>
            <div className="shrink-0">
              <NsBrandVectorLogo className="h-9 w-auto" />
            </div>
          </header>

          <main className="flex-1 overflow-y-auto pb-24">
            {bootstrapQ.isLoading && !bootstrapQ.data ? (
              <div className="flex flex-col items-center justify-center py-24 text-slate-400">
                <Loader2 className="mb-2.5 size-7 animate-spin text-emerald-500" />
                <p className="text-sm font-medium">טוען נתונים…</p>
              </div>
            ) : bootstrapQ.error && !bootstrapQ.data ? (
              <div className="p-6 text-center">
                <p className="text-sm font-bold text-red-600">{(bootstrapQ.error as Error)?.message || "שגיאה בטעינת הנתונים"}</p>
                <button type="button" onClick={() => void bootstrapQ.refetch()} className="mt-3 inline-flex h-10 items-center gap-1.5 rounded-xl bg-slate-900 px-4 text-sm font-bold text-white">
                  <RefreshCw className="size-4" /> נסה שוב
                </button>
              </div>
            ) : (
              <>
                {activeTab === "attendance" ? (
                  <div className="flex flex-col items-center px-5 pt-6 pb-4">
                    {activeEntry ? (
                      <div className="inline-flex items-center gap-2 rounded-full bg-emerald-50 px-3.5 py-1 text-sm font-bold text-emerald-700">
                        <span className="size-2.5 animate-pulse rounded-full bg-emerald-500" />
                        <span>במשמרת פעילה מ-{shortTime(activeEntry.start_time)}</span>
                      </div>
                    ) : (
                      <p className="text-base font-semibold text-slate-400">לא במשמרת</p>
                    )}

                    <div dir="ltr" className={`mt-2 text-5xl font-extrabold tracking-tight tabular-nums ${activeEntry ? "text-slate-900" : "text-slate-500"}`}>
                      {activeEntry ? formatTimerHMS(liveSeconds) : "00:00:00"}
                    </div>

                    <div className="my-7 flex items-center justify-center">
                      {!activeEntry ? (
                        <button
                          type="button"
                          disabled={clockBusy}
                          onClick={() => void handleClockIn()}
                          className="flex size-40 flex-col items-center justify-center gap-2 rounded-full bg-[#38C96A] text-white shadow-[0_0_42px_rgba(56,201,106,0.45)] transition active:scale-95 disabled:opacity-60"
                        >
                          {clockBusy ? <Loader2 className="size-9 animate-spin" /> : <Play className="size-10 fill-white ms-1" />}
                          <span className="text-base font-extrabold tracking-wide">כניסה למשמרת</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={clockBusy}
                          onClick={() => setClockOutModalOpen(true)}
                          className="flex size-40 flex-col items-center justify-center gap-2 rounded-full bg-rose-500 text-white shadow-[0_0_42px_rgba(244,63,94,0.4)] transition active:scale-95 disabled:opacity-60"
                        >
                          <Square className="size-9 fill-white" />
                          <span className="text-base font-extrabold tracking-wide">סיום משמרת</span>
                        </button>
                      )}
                    </div>

                    {todayEvents.length > 1 ? (
                      <div className="mb-2 flex flex-wrap justify-center gap-1.5">
                        {todayEvents.map((ev, idx) => (
                          <button
                            key={ev.id}
                            type="button"
                            onClick={() => setSelectedTodayIdx(idx)}
                            className={`rounded-full px-3 py-1 text-xs font-bold ${idx === selectedTodayIdx ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600"}`}
                          >
                            אירוע {idx + 1} להיום
                          </button>
                        ))}
                      </div>
                    ) : null}

                    <div className="w-full rounded-2xl bg-slate-100 px-4 py-4 text-center">
                      <p className="text-base font-bold leading-snug text-slate-800">{homeEventBoxText}</p>
                    </div>

                    <div className="mt-3 w-full space-y-2.5">
                      {featuredHomeEvent ? (
                        <button
                          type="button"
                          onClick={() => setOpenReportEventId(featuredHomeEvent.id)}
                          className="flex h-14 w-full items-center justify-center gap-2 rounded-2xl bg-slate-950 px-4 text-base font-extrabold text-white shadow-sm active:scale-[0.99]"
                        >
                          <FileText className="size-5 text-amber-400" />
                          <span>דוח אירוע מלא ומפרט ציוד</span>
                        </button>
                      ) : null}

                      <div className="grid grid-cols-3 gap-2">
                        {homeWazeUrl ? (
                          <a href={homeWazeUrl} target="_blank" rel="noopener noreferrer" className="flex h-12 items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 px-2 text-xs font-bold text-sky-900 active:scale-95">
                            <Navigation className="size-4 text-sky-600" />
                            <span>ניווט Waze</span>
                          </a>
                        ) : (
                          <button type="button" disabled className="flex h-12 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2 text-xs font-medium text-slate-400">
                            <Navigation className="size-4" />
                            <span>אין כתובת</span>
                          </button>
                        )}
                        {featuredHomeEvent?.contact_phone ? (
                          <a href={`tel:${featuredHomeEvent.contact_phone.replace(/[^\d+]/g, "")}`} className="flex h-12 items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-2 text-xs font-bold text-emerald-900 active:scale-95">
                            <Phone className="size-4 text-emerald-600" />
                            <span>ראש צוות</span>
                          </a>
                        ) : (
                          <button type="button" disabled className="flex h-12 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2 text-xs font-medium text-slate-400">
                            <Phone className="size-4" />
                            <span>אין טלפון</span>
                          </button>
                        )}
                        <button type="button" onClick={() => setExpenseModalOpen(true)} className="flex h-12 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2 text-xs font-bold text-slate-800 active:scale-95">
                          <Camera className="size-4 text-amber-600" />
                          <span>+ קבלה</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}

                {activeTab === "assignments" ? (
                  <div className="space-y-3.5 p-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <h2 className="text-lg font-extrabold text-slate-950">השיבוצים שלי</h2>
                        <p className="text-xs text-slate-500">אירועים ומשמרות המשויכים אליך בלבד</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setAssignmentsView((v) => (v === "agenda" ? "month" : "agenda"))}
                        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-700"
                      >
                        {assignmentsView === "agenda" ? <><Calendar className="size-3.5" /><span>חודשי</span></> : <><List className="size-3.5" /><span>רשימה</span></>}
                      </button>
                    </div>

                    {assignmentsView === "month" ? (
                      <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs">
                        <div className="mb-3 flex items-center justify-between">
                          <button type="button" onClick={() => setCalendarMonth((m) => shiftMonthKey(m, -1))} className="flex size-9 items-center justify-center rounded-lg border border-slate-200" aria-label="חודש קודם"><ChevronRight className="size-4" /></button>
                          <span className="text-sm font-extrabold">{monthLabelHe(calendarMonth)}</span>
                          <button type="button" onClick={() => setCalendarMonth((m) => shiftMonthKey(m, 1))} className="flex size-9 items-center justify-center rounded-lg border border-slate-200" aria-label="חודש הבא"><ChevronLeft className="size-4" /></button>
                        </div>
                        <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-bold text-slate-400">
                          {["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳"].map((d) => <div key={d} className="py-1">{d}</div>)}
                        </div>
                        <div className="mt-1 grid grid-cols-7 gap-1">
                          {monthGridDays.map((cell, idx) => {
                            if (!cell.iso) return <div key={`empty-${idx}`} className="h-11" />;
                            const hasEv = cell.events.length > 0;
                            const isToday = cell.iso === todayISO;
                            return (
                              <button
                                key={cell.iso}
                                type="button"
                                disabled={!hasEv}
                                onClick={() => { if (cell.events[0]) setOpenReportEventId(cell.events[0].id); }}
                                className={`flex h-11 flex-col items-center justify-center rounded-xl text-xs font-bold ${hasEv ? "bg-emerald-600 text-white shadow-2xs" : isToday ? "border border-slate-900 bg-slate-100 text-slate-900" : "bg-slate-50 text-slate-600"}`}
                              >
                                <span>{cell.dayNum}</span>
                                {hasEv ? <span className="mt-0.5 size-1.5 rounded-full bg-amber-300" /> : null}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ) : null}

                    {upcomingAssignments.length === 0 ? (
                      <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50 px-4 py-10 text-center">
                        <Calendar className="mx-auto mb-2 size-7 text-slate-400" />
                        <p className="text-base font-bold text-slate-800">אין שיבוצים קרובים ביומן</p>
                        <p className="mt-1 text-xs text-slate-500">כאשר תשובץ לאירוע חדש הוא יופיע כאן אוטומטית.</p>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {upcomingAssignments.map((ev) => {
                          const isToday = eventOccursOnDate(ev, todayISO);
                          const wazeUrl = buildWazeUrl(ev.waze_query);
                          return (
                            <div key={ev.id} className={`rounded-2xl border p-4 shadow-xs ${isToday ? "border-emerald-400 bg-emerald-50/40" : "border-slate-200 bg-white"}`}>
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5">
                                  {isToday ? <span className="rounded-full bg-emerald-600 px-2.5 py-0.5 text-xs font-extrabold text-white">היום</span> : null}
                                  <span className="text-xs font-extrabold text-slate-700">{weekdayHe(ev.event_date)} · {shortDateHe(ev.event_date)}</span>
                                </div>
                                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-700">{ev.my_role}</span>
                              </div>
                              <h3 className="mt-2 text-lg font-extrabold leading-snug text-slate-950">{ev.title}</h3>
                              {(ev.venue || ev.address) ? (
                                <p className="mt-1 flex items-start gap-1.5 text-sm text-slate-600">
                                  <MapPin className="mt-0.5 size-4 shrink-0 text-slate-400" />
                                  <span>{[ev.venue, ev.address].filter(Boolean).join(" · ")}</span>
                                </p>
                              ) : null}
                              <div className="mt-3 grid grid-cols-4 gap-1.5 rounded-xl bg-slate-100/90 p-2 text-center text-xs">
                                <div><span className="block text-[10px] text-slate-500">מחסן</span><strong className="tabular-nums text-slate-900">{shortTime(ev.warehouse_time)}</strong></div>
                                <div><span className="block text-[10px] text-slate-500">מוכנות</span><strong className="tabular-nums text-emerald-800">{shortTime(ev.ready_time)}</strong></div>
                                <div><span className="block text-[10px] text-slate-500">תחילה</span><strong className="tabular-nums text-slate-900">{shortTime(ev.start_time)}</strong></div>
                                <div><span className="block text-[10px] text-slate-500">סיום</span><strong className="tabular-nums text-slate-900">{shortTime(ev.end_time)}</strong></div>
                              </div>
                              <div className="mt-3 flex items-center gap-2">
                                <button type="button" onClick={() => setOpenReportEventId(ev.id)} className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-950 px-3 text-sm font-bold text-white active:scale-[0.98]">
                                  <FileText className="size-4 text-amber-400" />
                                  <span>דוח אירוע מלא</span>
                                </button>
                                {wazeUrl ? (
                                  <a href={wazeUrl} target="_blank" rel="noopener noreferrer" className="flex h-11 items-center justify-center gap-1 rounded-xl border border-sky-200 bg-sky-50 px-3 text-xs font-bold text-sky-900">
                                    <Navigation className="size-4 text-sky-600" /><span>Waze</span>
                                  </a>
                                ) : null}
                                {ev.contact_phone ? (
                                  <a href={`tel:${ev.contact_phone.replace(/[^\d+]/g, "")}`} className="flex size-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-emerald-600" aria-label="חיוג לאחראי">
                                    <Phone className="size-4" />
                                  </a>
                                ) : null}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {pastAssignments.length > 0 ? (
                      <div className="pt-2">
                        <button type="button" onClick={() => setShowPastAssignments((v) => !v)} className="text-xs font-bold text-slate-500 underline">
                          {showPastAssignments ? "הסתר אירועים קודמים" : `הצג אירועים קודמים (${pastAssignments.length})`}
                        </button>
                        {showPastAssignments ? (
                          <div className="mt-2.5 space-y-2">
                            {pastAssignments.slice(0, 12).map((ev) => (
                              <button key={ev.id} type="button" onClick={() => setOpenReportEventId(ev.id)} className="flex w-full items-center justify-between rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-start text-sm">
                                <div className="min-w-0">
                                  <p className="truncate font-bold text-slate-800">{ev.title}</p>
                                  <p className="text-xs text-slate-500">{shortDateHe(ev.event_date)} {ev.venue ? `· ${ev.venue}` : ""}</p>
                                </div>
                                <span className="shrink-0 text-xs font-bold text-slate-600">דוח ←</span>
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {activeTab === "venues" ? (
                  <div className="space-y-4 p-4">
                    <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4">
                      <div className="flex items-center justify-between gap-2">
                        <h2 className="text-lg font-extrabold text-slate-950">מאגר אולמות</h2>
                        <span className="rounded-full bg-amber-400/30 px-2.5 py-0.5 text-[11px] font-extrabold text-amber-950">פונקציה חדשה — בקרוב</span>
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-slate-700">
                        כאן ירוכז מידע שטח קבוע על כל אולם ולוקיישן: שער פריקה למשאית, מיקום שקעי תלת-פאזי 32A/63A, מידות במה וגובה תקרה, ואנשי קשר טכניים של האולם.
                      </p>
                    </div>
                    <div className="relative">
                      <Search className="pointer-events-none absolute start-3.5 top-3.5 size-4 text-slate-400" />
                      <input
                        value={venueSearch}
                        onChange={(e) => setVenueSearch(e.target.value)}
                        placeholder="חיפוש אולם מתוך האירועים שלך…"
                        className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 ps-10 pe-3 text-sm outline-none focus:border-slate-400 focus:bg-white"
                      />
                    </div>
                    {derivedVenues.length > 0 ? (
                      <div className="space-y-2.5">
                        <p className="text-xs font-bold text-slate-500">מיקומים מתוך השיבוצים שלך:</p>
                        {derivedVenues.map((v) => {
                          const wazeUrl = buildWazeUrl(v.wazeQuery || v.address || v.name);
                          return (
                            <div key={v.name} className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs">
                              <div className="min-w-0">
                                <p className="font-extrabold text-slate-900">{v.name}</p>
                                <p className="truncate text-xs text-slate-500">{v.address || "ניווט לפי שם האולם"}</p>
                              </div>
                              {wazeUrl ? (
                                <a href={wazeUrl} target="_blank" rel="noopener noreferrer" className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-sky-50 px-3 text-xs font-bold text-sky-900">
                                  <Navigation className="size-3.5 text-sky-600" /><span>Waze</span>
                                </a>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {activeTab === "hours" ? (
                  <div className="space-y-4 p-4">
                    <div className="flex items-center justify-between rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2">
                      <button type="button" onClick={() => setSelectedMonth((m) => shiftMonthKey(m, -1))} className="flex size-9 items-center justify-center rounded-xl bg-white shadow-2xs" aria-label="חודש קודם"><ChevronRight className="size-4" /></button>
                      <span className="text-base font-extrabold text-slate-900">{monthLabelHe(selectedMonth)}</span>
                      <button type="button" onClick={() => setSelectedMonth((m) => shiftMonthKey(m, 1))} className="flex size-9 items-center justify-center rounded-xl bg-white shadow-2xs" aria-label="חודש הבא"><ChevronLeft className="size-4" /></button>
                    </div>

                    <div className="grid grid-cols-3 gap-2.5 text-center">
                      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-2xs">
                        <p className="text-[11px] font-semibold text-slate-500">סה״כ שעות</p>
                        <p className="mt-1 text-lg font-extrabold tabular-nums text-slate-950">{monthSummary.formattedHours}</p>
                      </div>
                      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-2xs">
                        <p className="text-[11px] font-semibold text-slate-500">משמרות</p>
                        <p className="mt-1 text-lg font-extrabold tabular-nums text-slate-950">{monthSummary.completedCount}</p>
                      </div>
                      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-2xs">
                        <p className="text-[11px] font-semibold text-slate-500">קבלות / הוצ׳</p>
                        <p className="mt-1 text-lg font-extrabold tabular-nums text-emerald-700">₪{Math.round(monthSummary.totalExpenses)}</p>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        onClick={() => { setManualDate(todayISO); setManualEventId(primaryTodayEvent?.id || ""); setManualModalOpen(true); }}
                        className="flex h-11 items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 text-xs font-bold text-white active:scale-95"
                      >
                        <Plus className="size-4" /><span>משמרת ידנית</span>
                      </button>
                      <button type="button" onClick={() => setExpenseModalOpen(true)} className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-900 active:scale-95">
                        <Receipt className="size-4 text-amber-600" /><span>+ צילום קבלה</span>
                      </button>
                    </div>

                    <div className="space-y-2.5">
                      <h3 className="text-sm font-extrabold text-slate-900">פירוט משמרות ({monthEntries.length})</h3>
                      {monthEntries.length === 0 ? (
                        <div className="rounded-2xl border border-dashed border-slate-200 py-8 text-center text-sm text-slate-400">אין דיווחי שעות בחודש זה.</div>
                      ) : (
                        monthEntries.map((entry, idx) => {
                          const isApproved = entry.status === "approved" || Boolean(entry.approved_at);
                          const isOpen = !entry.end_time;
                          const mins = calcEntryMinutes(entry.start_time, entry.end_time, entry.break_minutes);
                          return (
                            <div key={entry.id} className={`flex items-center justify-between gap-3 rounded-2xl border p-3.5 shadow-2xs ${idx === 0 ? "border-slate-300 bg-slate-50/70" : "border-slate-200 bg-white"}`}>
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {idx === 0 ? <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-bold text-white">אחרונה</span> : null}
                                  <span className="text-sm font-extrabold text-slate-950">{shortDateHe(entry.work_date)}</span>
                                  <span className="text-xs text-slate-500">({weekdayHe(entry.work_date)})</span>
                                  {isApproved ? (
                                    <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800"><Lock className="size-2.5" /> אושר</span>
                                  ) : isOpen ? (
                                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">במשמרת כעת</span>
                                  ) : null}
                                </div>
                                <p className="mt-1 text-sm font-bold tabular-nums text-slate-700">
                                  {shortTime(entry.start_time)} – {isOpen ? "פעיל" : shortTime(entry.end_time)}
                                  {!isOpen ? <span className="ms-2 text-emerald-700">({formatHoursMinutes(mins)} שע׳)</span> : null}
                                </p>
                                {(entry.event_title || entry.note) ? <p className="mt-0.5 truncate text-xs text-slate-500">{[entry.event_title, entry.note].filter(Boolean).join(" · ")}</p> : null}
                              </div>
                              {!isApproved ? (
                                <button
                                  type="button"
                                  onClick={() => setDeleteTarget(entry)}
                                  className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-red-200 bg-red-50 text-red-600 active:scale-95"
                                  aria-label={`מחיקת משמרת מתאריך ${shortDateHe(entry.work_date)}`}
                                >
                                  <Trash2 className="size-4" />
                                </button>
                              ) : (
                                <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-400" title="משמרת אושרה על ידי מנהל">
                                  <Lock className="size-4" />
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>

                    {expenses.length > 0 ? (
                      <div className="space-y-2 pt-2">
                        <h3 className="text-sm font-extrabold text-slate-900">קבלות והוצאות שהוגשו</h3>
                        {expenses.map((ex) => (
                          <div key={ex.id} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm">
                            <div className="min-w-0">
                              <p className="font-bold text-slate-900">₪{Number(ex.amount) || 0} · {ex.description || ex.file_name || "קבלה"}</p>
                              <p className="text-xs text-slate-500">{shortDateHe(ex.work_date)}</p>
                            </div>
                            <div className="flex items-center gap-2">
                              {ex.data_url ? <a href={ex.data_url} target="_blank" rel="noopener noreferrer" className="text-xs font-bold text-indigo-600">צפייה</a> : null}
                              {ex.status !== "approved" ? (
                                <button type="button" onClick={() => void handleDeleteExpense(ex.id)} className="rounded-lg p-1.5 text-red-600 hover:bg-red-50" aria-label="מחיקת קבלה">
                                  <Trash2 className="size-4" />
                                </button>
                              ) : null}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : null}

                    <div className="space-y-2 pt-2">
                      <h3 className="text-sm font-extrabold text-slate-900">המסמכים שלי</h3>
                      {myDocuments.length === 0 ? (
                        <p className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs text-slate-500">אין מסמכים אישיים משויכים בתיק העובד.</p>
                      ) : (
                        myDocuments.map((doc) => (
                          <a key={doc.id} href={doc.file_url} target="_blank" rel="noopener noreferrer" className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm">
                            <div className="min-w-0">
                              <p className="truncate font-bold text-slate-900">{docTypeLabelHe(doc.doc_type)} {doc.file_name ? `· ${doc.file_name}` : ""}</p>
                              {doc.expiry_date ? <p className="text-xs text-slate-500">תוקף: {shortDateHe(doc.expiry_date)}</p> : null}
                            </div>
                            <span className="shrink-0 text-xs font-bold text-emerald-700">פתיחה ↗</span>
                          </a>
                        ))
                      )}
                    </div>

                    <div className="border-t border-slate-200 pt-5 pb-4">
                      <button
                        type="button"
                        onClick={() => setLogoutConfirmOpen(true)}
                        className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl border border-red-200 bg-red-50/70 text-sm font-extrabold text-red-700 active:scale-[0.99]"
                      >
                        <LogOut className="size-4" />
                        <span>התנתקות מהמערכת</span>
                      </button>
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </main>

          <nav aria-label="ניווט ראשי לטכנאי" className="fixed inset-x-0 bottom-0 z-20 mx-auto max-w-md border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md">
            <div className="grid h-16 grid-cols-4">
              {(
                [
                  { id: "attendance", label: "נוכחות", Icon: Clock },
                  { id: "assignments", label: "השיבוצים שלי", Icon: Calendar },
                  { id: "venues", label: "מאגר אולמות", Icon: Building2 },
                  { id: "hours", label: "השעות שלי", Icon: Receipt },
                ] as const
              ).map(({ id, label, Icon }) => {
                const selected = activeTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setActiveTab(id)}
                    className={`flex flex-col items-center justify-center gap-1 text-xs transition ${selected ? "font-extrabold text-emerald-700" : "font-medium text-slate-400"}`}
                  >
                    <Icon className={`size-5 ${selected ? "stroke-[2.5]" : "stroke-2"}`} />
                    <span className="truncate">{label}</span>
                  </button>
                );
              })}
            </div>
          </nav>
        </div>
      )}

      {clockOutModalOpen && activeEntry ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3 sm:items-center">
          <div className="w-full max-w-md rounded-3xl bg-white p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-extrabold text-slate-950">סיום משמרת</h3>
              <button type="button" onClick={() => setClockOutModalOpen(false)} className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100"><X className="size-5" /></button>
            </div>
            <div className="mt-3 rounded-2xl bg-slate-100 p-4 text-center">
              <p className="text-xs font-semibold text-slate-500">סה״כ זמן עבודה שחושב במשמרת</p>
              <p dir="ltr" className="mt-1 text-3xl font-black tabular-nums text-slate-950">{formatTimerHMS(liveSeconds)}</p>
              <p className="mt-1 text-xs text-slate-500">שעת כניסה: {shortTime(activeEntry.start_time)}</p>
            </div>
            <div className="mt-3">
              <input value={clockOutNote} onChange={(e) => setClockOutNote(e.target.value)} placeholder="הערה למשמרת (לא חובה)…" className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-slate-400" />
            </div>
            <button
              type="button"
              onClick={() => { setClockOutModalOpen(false); setExpenseModalOpen(true); }}
              className="mt-2.5 flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-amber-300 bg-amber-50/60 text-xs font-bold text-amber-900"
            >
              <Camera className="size-4" /><span>שכחת לצרף קבלה / הוצאה למשמרת? לחץ כאן</span>
            </button>
            <div className="mt-4 grid grid-cols-2 gap-2.5">
              <button type="button" onClick={() => setClockOutModalOpen(false)} disabled={clockBusy} className="h-12 rounded-2xl border border-slate-200 bg-white text-sm font-bold text-slate-700">ביטול</button>
              <button type="button" onClick={() => void confirmClockOut()} disabled={clockBusy} className="flex h-12 items-center justify-center gap-2 rounded-2xl bg-rose-600 text-sm font-extrabold text-white shadow-sm">
                {clockBusy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}<span>אשר וסיים משמרת</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {expenseModalOpen ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3 sm:items-center">
          <div className="w-full max-w-md rounded-3xl bg-white p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-extrabold text-slate-950">דיווח הוצאה / צילום קבלה</h3>
              <button type="button" onClick={() => setExpenseModalOpen(false)} className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100"><X className="size-5" /></button>
            </div>
            <input
              ref={receiptInputRef}
              type="file"
              accept="image/*,application/pdf"
              capture="environment"
              className="hidden"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                try {
                  setExpenseFile(await compressReceiptFile(f));
                } catch (err: any) {
                  toast.error(err?.message || "שגיאה בקריאת הקובץ");
                }
              }}
            />
            <div className="mt-3 space-y-3">
              <button type="button" onClick={() => receiptInputRef.current?.click()} className="flex w-full flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50 py-5 text-sm font-bold text-slate-700">
                <Camera className="size-6 text-amber-600" />
                <span>{expenseFile ? `נבחר: ${expenseFile.fileName}` : "צלם קבלה או בחר תמונה מהגלריה"}</span>
              </button>
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">סכום הקבלה (₪)</label>
                <input type="number" min="0" step="any" inputMode="decimal" value={expenseAmount} onChange={(e) => setExpenseAmount(e.target.value)} placeholder="0" className="h-11 w-full rounded-xl border border-slate-200 px-3 text-base font-bold tabular-nums outline-none focus:border-slate-400" />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">פירוט קצר (חניה / דלק / אוכל / ציוד)</label>
                <input value={expenseDesc} onChange={(e) => setExpenseDesc(e.target.value)} placeholder="לדוגמה: חניון באירוע" className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-slate-400" />
              </div>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2.5">
              <button type="button" onClick={() => setExpenseModalOpen(false)} disabled={expenseBusy} className="h-12 rounded-2xl border border-slate-200 text-sm font-bold text-slate-700">ביטול</button>
              <button type="button" onClick={() => void handleSaveExpense()} disabled={expenseBusy} className="flex h-12 items-center justify-center gap-2 rounded-2xl bg-emerald-600 text-sm font-extrabold text-white">
                {expenseBusy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}<span>שמור קבלה</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {manualModalOpen ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3 sm:items-center">
          <div className="w-full max-w-md rounded-3xl bg-white p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-extrabold text-slate-950">הוספת משמרת ידנית</h3>
              <button type="button" onClick={() => setManualModalOpen(false)} className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100"><X className="size-5" /></button>
            </div>
            <div className="mt-3 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">תאריך משמרת</label>
                <input type="date" value={manualDate} onChange={(e) => setManualDate(e.target.value)} className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-bold" />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-600">שעת כניסה</label>
                  <input type="time" value={manualStart} onChange={(e) => setManualStart(e.target.value)} className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-bold" />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-600">שעת יציאה</label>
                  <input type="time" value={manualEnd} onChange={(e) => setManualEnd(e.target.value)} className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-bold" />
                </div>
              </div>
              {assignedEvents.length > 0 ? (
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-600">שיוך לאירוע (אופציונלי)</label>
                  <select value={manualEventId} onChange={(e) => setManualEventId(e.target.value)} className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm">
                    <option value="">ללא שיוך לאירוע</option>
                    {assignedEvents.map((ev) => <option key={ev.id} value={ev.id}>{shortDateHe(ev.event_date)} · {ev.title}</option>)}
                  </select>
                </div>
              ) : null}
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">הערה</label>
                <input value={manualNote} onChange={(e) => setManualNote(e.target.value)} placeholder="לדוגמה: העמסת לילה במחסן" className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm" />
              </div>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2.5">
              <button type="button" onClick={() => setManualModalOpen(false)} disabled={manualBusy} className="h-12 rounded-2xl border border-slate-200 text-sm font-bold text-slate-700">ביטול</button>
              <button type="button" onClick={() => void handleSaveManualShift()} disabled={manualBusy} className="flex h-12 items-center justify-center gap-2 rounded-2xl bg-slate-950 text-sm font-extrabold text-white">
                {manualBusy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}<span>שמור משמרת</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {deleteTarget ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white p-5 shadow-2xl">
            <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-2xl bg-red-50 text-red-600">
              <Trash2 className="size-6" />
            </div>
            <h3 className="text-center text-lg font-extrabold text-slate-950">האם למחוק את המשמרת מתאריך {shortDateHe(deleteTarget.work_date)}?</h3>
            <p className="mt-1.5 text-center text-xs leading-relaxed text-slate-500">
              הפעולה תמחק את דיווח השעות שלך בלבד ({shortTime(deleteTarget.start_time)} – {shortTime(deleteTarget.end_time)}) ולא תמחק את האירוע או את השיבוץ ביומן.
            </p>
            <div className="mt-5 grid grid-cols-2 gap-2.5">
              <button type="button" onClick={() => setDeleteTarget(null)} disabled={deleteBusy} className="h-11 rounded-2xl border border-slate-200 text-sm font-bold text-slate-700">ביטול</button>
              <button type="button" onClick={() => void confirmDeleteShift()} disabled={deleteBusy} className="flex h-11 items-center justify-center gap-1.5 rounded-2xl bg-red-600 text-sm font-extrabold text-white">
                {deleteBusy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}<span>מחק משמרת</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {logoutConfirmOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white p-5 shadow-2xl">
            <h3 className="text-center text-lg font-extrabold text-slate-950">התנתקות מהמערכת</h3>
            <p className="mt-1.5 text-center text-sm text-slate-500">האם אתה בטוח שברצונך להתנתק מחשבונך באפליקציה?</p>
            <div className="mt-5 grid grid-cols-2 gap-2.5">
              <button type="button" onClick={() => setLogoutConfirmOpen(false)} disabled={logoutBusy} className="h-11 rounded-2xl border border-slate-200 text-sm font-bold text-slate-700">ביטול</button>
              <button
                type="button"
                onClick={async () => { setLogoutBusy(true); await onLogout(); }}
                disabled={logoutBusy}
                className="flex h-11 items-center justify-center gap-1.5 rounded-2xl bg-red-600 text-sm font-extrabold text-white"
              >
                {logoutBusy ? <Loader2 className="size-4 animate-spin" /> : <LogOut className="size-4" />}<span>התנתק</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
// END OF FILE - src/components/crew/technician-mobile-app.tsx
