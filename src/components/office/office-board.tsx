import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "@tanstack/react-router";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, ArrowLeft, Ban, Car, Check, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight,
  Clock, Copy, Crown, ExternalLink, FileText, Loader2, Maximize2, MessageCircle, Minimize2, PackagePlus,
  PanelLeftClose, PanelLeftOpen, Pencil, Phone, PhoneOff, Plus, RefreshCw, RotateCcw, Send, Trash2, Truck, Users, X,
} from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/hooks/use-session";
import { ensureLiveQuerySync, useClients, useCrewMembers, useEvents, useProfiles } from "@/hooks/use-data";
import { dataApiToken, db } from "@/integrations/neon/client";
import { currentUser, getAccessToken, refreshSession } from "@/integrations/neon/auth";
import { isLiveSyncConnected, setEditingActive, subscribeLiveStatus } from "@/lib/data-events";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox, Field, Select, Textarea } from "@/components/ui/controls";
import { ConfirmDialog, Dialog } from "@/components/ui/overlay";
import { ErrorState, NoAccess, PageSkeleton } from "@/components/shared";
import { dateKey, dateShort, sameDisplayName, timeShort, todayISO, weekdayShort } from "@/lib/format";
import { isFullScope } from "@/lib/scope";
import { assignableCrew } from "@/lib/crew";
import {
  CrewMemberScheduleDialog, CrewSelfServiceView, DailyWhatsappDialog, EquipmentChangeDialog,
  TASK_ROLE_OPTIONS, TASK_TYPE_META, TASK_TYPE_ORDER, UnavailabilityDialog,
  WORKER_OFFICE_HOURS_FOOTER, buildShortDispatchNoticeMessage, buildWorkerDayWhatsappMessage, cleanTaskOpsNotes, crewBoardDisplayName,
  encodeTaskOpsNotes, formatTaskTypesLabel, getTaskTypes,
  normalizeWaPhone, taskDisplayTitle,
} from "./office-window";
import { TaskDayOverviewPanel, TaskTopResourcesBar } from "./task-day-panel";
import type {
  CompanyVehicle, CrewMember, CrewUnavailability, DispatchTask, DispatchTaskCrew, DispatchTaskType, EventRow, Profile,
} from "@/lib/types";

type LanePalette = {
  ring: string;
  headerBg: string;
  arrowPill: string;
  bridgeLine: string;
};

const LANE_PALETTES: LanePalette[] = [
  {
    ring: "border-indigo-400/90 ring-1 ring-indigo-300/60",
    headerBg: "bg-indigo-50/80 border-b border-indigo-200/70",
    arrowPill: "border-indigo-300 bg-indigo-50/90 text-indigo-700",
    bridgeLine: "border-indigo-300/80 bg-indigo-50/40 text-indigo-800",
  },
  {
    ring: "border-teal-400/90 ring-1 ring-teal-300/60",
    headerBg: "bg-teal-50/80 border-b border-teal-200/70",
    arrowPill: "border-teal-300 bg-teal-50/90 text-teal-700",
    bridgeLine: "border-teal-300/80 bg-teal-50/40 text-teal-800",
  },
  {
    ring: "border-purple-400/90 ring-1 ring-purple-300/60",
    headerBg: "bg-purple-50/80 border-b border-purple-200/70",
    arrowPill: "border-purple-300 bg-purple-50/90 text-purple-700",
    bridgeLine: "border-purple-300/80 bg-purple-50/40 text-purple-800",
  },
  {
    ring: "border-amber-400/90 ring-1 ring-amber-300/60",
    headerBg: "bg-amber-50/80 border-b border-amber-200/70",
    arrowPill: "border-amber-300 bg-amber-50/90 text-amber-800",
    bridgeLine: "border-amber-300/80 bg-amber-50/40 text-amber-900",
  },
  {
    ring: "border-sky-400/90 ring-1 ring-sky-300/60",
    headerBg: "bg-sky-50/80 border-b border-sky-200/70",
    arrowPill: "border-sky-300 bg-sky-50/90 text-sky-700",
    bridgeLine: "border-sky-300/80 bg-sky-50/40 text-sky-800",
  },
];

type DayEventGroup = {
  groupKey: string;
  eventId: string | null;
  dayDate: string;
  tasks: DispatchTask[];
  primaryTime: string;
};

type LaneCell =
  | {
      kind: "card";
      group: DayEventGroup;
      palette: LanePalette;
      showLeftArrow: boolean;
      daySeq: number;
      totalSpanDays: number;
    }
  | {
      kind: "single";
      group: DayEventGroup;
    }
  | {
      kind: "bridge";
      eventId: string;
      title: string;
      palette: LanePalette;
    }
  | null;

type NoticeTarget = {
  id: string;
  name: string;
  phone: string;
  isManager?: boolean;
};

const DEFAULT_NOTICE_MATCHERS = ["נתי", "גור אריה"] as const;
const FALLBACK_NOTICE_TARGETS: NoticeTarget[] = [
  { id: "", name: "נתי גור אריה", phone: "972528815995", isManager: true },
];

function isManagerProfile(p: Profile): boolean {
  const role = String(p.role ?? "").toLowerCase();
  return (
    role.includes("admin") ||
    role.includes("manager") ||
    role.includes("owner") ||
    role.includes("מנהל") ||
    role.includes("office")
  );
}

function resolveDefaultNoticeRecipients(
  crewMap: Map<string, CrewMember>,
  profiles: Profile[],
): NoticeTarget[] {
  const byPhone = new Map<string, NoticeTarget>();

  const tryAdd = (id: string, name: string, rawPhone: string | null | undefined, isManager = false) => {
    const norm = normalizeWaPhone(rawPhone);
    if (!norm || byPhone.has(norm)) return;
    byPhone.set(norm, { id, name: name.trim() || norm, phone: rawPhone?.trim() || norm, isManager });
  };

  try {
    const saved = localStorage.getItem("office.defaultNoticePhones") ?? "";
    for (const part of saved.split(/[\s,;]+/)) {
      const clean = part.trim();
      if (clean) tryAdd("", clean, clean, true);
    }
  } catch { /* ignore */ }

  for (const p of profiles) {
    const full = p.full_name?.trim() ?? "";
    if (DEFAULT_NOTICE_MATCHERS.some((m) => full.includes(m))) {
      tryAdd(p.id, full, (p as Profile & { phone?: string | null }).phone, true);
    }
  }

  for (const [id, member] of crewMap.entries()) {
    if (member.no_smartphone) continue;
    const full = member.full_name?.trim() ?? "";
    if (DEFAULT_NOTICE_MATCHERS.some((m) => full.includes(m))) {
      tryAdd(id, full, member.phone, true);
    }
  }

  for (const fb of FALLBACK_NOTICE_TARGETS) {
    tryAdd(fb.id, fb.name, fb.phone, fb.isManager);
  }

  return Array.from(byPhone.values());
}

function startOfWeekSunday(d: Date): Date {
  const c = new Date(d);
  c.setHours(0, 0, 0, 0);
  c.setDate(c.getDate() - c.getDay());
  return c;
}

function addDays(d: Date, n: number): Date {
  const c = new Date(d);
  c.setDate(c.getDate() + n);
  return c;
}

function shiftIsoDate(iso: string, deltaDays: number): string {
  const base = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T00:00:00`) : new Date();
  base.setHours(0, 0, 0, 0);
  return dateKey(addDays(base, deltaDays));
}

function normalizeHm(t: string | null | undefined): string | null {
  if (!t) return null;
  const clean = String(t).trim().slice(0, 5);
  return /^\d{2}:\d{2}$/.test(clean) ? clean : null;
}

function toMinutes(hm: string): number {
  const [h, m] = hm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

function taskPrimaryTime(task: DispatchTask): string | null {
  return normalizeHm(task.warehouse_time) ?? normalizeHm(task.start_time) ?? normalizeHm(task.end_time);
}

function compareTasksBySchedule(a: DispatchTask, b: DispatchTask): number {
  const aStart = taskPrimaryTime(a) ?? "99:99";
  const bStart = taskPrimaryTime(b) ?? "99:99";
  if (aStart !== bStart) return aStart.localeCompare(bStart);
  const aEnd = normalizeHm(a.end_time) ?? "99:99";
  const bEnd = normalizeHm(b.end_time) ?? "99:99";
  if (aEnd !== bEnd) return aEnd.localeCompare(bEnd);
  if ((a.sort_order ?? 0) !== (b.sort_order ?? 0)) return (a.sort_order ?? 0) - (b.sort_order ?? 0);
  return (a.created_at || "").localeCompare(b.created_at || "");
}

function formatTaskScheduleHeader(task: DispatchTask): string | null {
  const wh = normalizeHm(task.warehouse_time);
  const st = normalizeHm(task.start_time);
  const en = normalizeHm(task.end_time);
  const first = wh ?? st;
  if (first && en) return `${first}–${en}`;
  if (wh && st && wh !== st) return `${wh} (${st})`;
  if (first) return first;
  if (en) return `עד ${en}`;
  return null;
}

function timesOverlap(aStart: string | null, aEnd: string | null, bStart: string | null, bEnd: string | null): boolean {
  const s1Str = normalizeHm(aStart);
  const s2Str = normalizeHm(bStart);
  if (!s1Str || !s2Str) return false;
  const s1 = toMinutes(s1Str);
  const e1 = aEnd && normalizeHm(aEnd) ? Math.max(s1 + 15, toMinutes(normalizeHm(aEnd)!)) : s1 + 120;
  const s2 = toMinutes(s2Str);
  const e2 = bEnd && normalizeHm(bEnd) ? Math.max(s2 + 15, toMinutes(normalizeHm(bEnd)!)) : s2 + 120;
  return s1 < e2 && s2 < e1;
}

function groupDayTasksByEvent(dayTasks: DispatchTask[], dayDate: string): DayEventGroup[] {
  const byKey = new Map<string, DayEventGroup>();
  for (const task of dayTasks) {
    const gKey = task.event_id ? `event:${task.event_id}` : `standalone:${task.id}`;
    const existing = byKey.get(gKey);
    if (existing) {
      existing.tasks.push(task);
    } else {
      byKey.set(gKey, {
        groupKey: gKey,
        eventId: task.event_id ?? null,
        dayDate,
        tasks: [task],
        primaryTime: taskPrimaryTime(task) ?? "99:99",
      });
    }
  }
  const out = Array.from(byKey.values());
  for (const g of out) {
    g.tasks.sort(compareTasksBySchedule);
    g.primaryTime = taskPrimaryTime(g.tasks[0]) ?? "99:99";
  }
  out.sort((a, b) => a.primaryTime.localeCompare(b.primaryTime));
  return out;
}

async function resolveWhatsappAuthToken(): Promise<string | null> {
  let token = await getAccessToken().catch(() => null);
  if (!token && !currentUser()) {
    await refreshSession().catch(() => null);
    token = await getAccessToken().catch(() => null);
  }
  return token ?? (await dataApiToken().catch(() => null));
}

type WhatsappApiStatus = {
  loading: boolean;
  configured: boolean;
  authorized: boolean;
  state: string;
  message: string;
};

type BulkRecipientPayload = {
  member_id: string;
  member_name: string;
  phone: string;
  message: string;
  task_ids: string[];
};

type BulkSendItemResult = {
  member_id: string;
  member_name: string;
  ok: boolean;
  error?: string;
};

async function sendTaskWhatsappBulkViaServer(recipients: BulkRecipientPayload[]): Promise<{
  ok: boolean;
  queued?: boolean;
  sentCount: number;
  failedCount: number;
  results: BulkSendItemResult[];
  errorMessage?: string;
}> {
  try {
    const token = await resolveWhatsappAuthToken();
    const headers = new Headers({
      "content-type": "application/json",
      accept: "application/json",
    });
    if (token) headers.set("authorization", `Bearer ${token}`);

    const res = await fetch("/api/whatsapp/send-bulk", {
      method: "POST",
      headers,
      credentials: "include",
      body: JSON.stringify({ recipients }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        sentCount: 0,
        failedCount: recipients.length,
        results: [],
        errorMessage: data?.message || `השליחה האוטומטית נכשלה (קוד ${res.status})`,
      };
    }

    const items: BulkSendItemResult[] = Array.isArray(data.results) ? data.results : [];
    return {
      ok: true,
      queued: Boolean(data.queued),
      sentCount: Number(data.sentCount || 0),
      failedCount: Number(data.failedCount || 0),
      results: items,
    };
  } catch (err) {
    return {
      ok: false,
      sentCount: 0,
      failedCount: recipients.length,
      results: [],
      errorMessage: err instanceof Error ? err.message : "שגיאת תקשורת מול שרת הוואטסאפ",
    };
  }
}

function buildConsolidatedTaskWhatsappMessage(params: {
  task: DispatchTask;
  crewRows: DispatchTaskCrew[];
  eventsMap: Map<string, EventRow>;
  clientsMap: Map<string, string>;
  crewMap: Map<string, CrewMember>;
  vehicleMap: Map<string, CompanyVehicle>;
  origin: string;
}): string {
  const { task, crewRows, eventsMap, clientsMap, crewMap, vehicleMap, origin } = params;
  const taskTypes = getTaskTypes(task);
  const typesLabel = formatTaskTypesLabel(taskTypes);
  const linkedEvent = task.event_id ? eventsMap.get(task.event_id) : undefined;
  const rolloverEvent = task.rollover_to_event_id ? eventsMap.get(task.rollover_to_event_id) : undefined;

  const baseTitle = taskDisplayTitle(task, eventsMap);
  const clientName = linkedEvent?.client_id ? clientsMap.get(linkedEvent.client_id)?.trim() || "" : "";
  const venue = linkedEvent?.venue?.trim() || "";
  const address = linkedEvent?.address?.trim() || "";
  const subLoc = task.sub_location?.trim() || "";

  const wh = normalizeHm(task.warehouse_time);
  const st = normalizeHm(task.start_time);
  const en = normalizeHm(task.end_time);

  const primaryVehicleName = task.vehicle_id ? vehicleMap.get(task.vehicle_id)?.name || "" : "";
  const vehicleNames = [
    primaryVehicleName || null,
    ...(task.extra_vehicle_ids ?? []).map((vid) => vehicleMap.get(vid)?.name || null),
  ].filter((v): v is string => Boolean(v));

  const lines: string[] = [
    "📋 *סידור עבודה למשימה — נס מולטימדיה*",
    `📅 *${weekdayShort(task.task_date)} · ${dateShort(task.task_date)}*`,
    `🔧 *סוג משימה:* ${typesLabel}`,
    `📌 *אירוע / משימה:* ${baseTitle}${clientName && !sameDisplayName(clientName, baseTitle) ? ` (${clientName})` : ""}`,
  ];

  const locationParts = [
    venue && !sameDisplayName(venue, baseTitle) ? venue : null,
    subLoc && !sameDisplayName(subLoc, venue) && !sameDisplayName(subLoc, baseTitle) ? subLoc : null,
  ].filter(Boolean);
  if (locationParts.length > 0) {
    lines.push(`📍 *מיקום / זירה:* ${locationParts.join(" · ")}`);
  }
  if (address) {
    lines.push(`🧭 *כתובת:* ${address}`);
  }
  if (rolloverEvent) {
    lines.push(
      `🔄 *גלגול ציוד אל:* ${rolloverEvent.title || rolloverEvent.venue || "אירוע יעד"} (${dateShort(rolloverEvent.event_date)})`,
    );
  }

  if (wh || st || en) {
    lines.push("", "⏰ *לו״ז משימה:*");
    if (wh) lines.push(`• הגעה למחסן: *${wh}*`);
    if (st) lines.push(`• תחילת עבודה/אירוע: *${st}*`);
    if (en) lines.push(`• סיום משוער: *${en}*`);
  }

  if (vehicleNames.length > 0) {
    lines.push("", `🚚 *רכבים:* ${vehicleNames.join(" + ")}`);
  }

  if (crewRows.length > 0) {
    const sortedCrew = [...crewRows].sort((a, b) => {
      const aLead = a.task_roles?.some((r) => r.includes("ראש צוות")) ? 1 : 0;
      const bLead = b.task_roles?.some((r) => r.includes("ראש צוות")) ? 1 : 0;
      if (bLead !== aLead) return bLead - aLead;
      const aName = crewMap.get(a.crew_member_id)?.full_name ?? "";
      const bName = crewMap.get(b.crew_member_id)?.full_name ?? "";
      return aName.localeCompare(bName, "he");
    });

    lines.push("", `👥 *צוות המשימה (${sortedCrew.length}):*`);
    for (const row of sortedCrew) {
      const member = crewMap.get(row.crew_member_id);
      const name = member?.full_name || "איש צוות";
      const kosherTag = member?.no_smartphone ? " [ללא וואטסאפ]" : "";
      const isLead = row.task_roles?.some((r) => r.includes("ראש צוות"));
      const roles = row.task_roles?.length ? ` (${row.task_roles.join(" · ")})` : "";
      let rideNote = "";
      if (row.uses_personal_car) {
        rideNote = " · 🚗 רכב אישי";
      } else if (row.rides_with_member_id) {
        const driverName = crewMap.get(row.rides_with_member_id)?.full_name;
        if (driverName) rideNote = ` · נוסע עם ${driverName}`;
      } else if (row.assigned_vehicle_id) {
        const assignedVeh = vehicleMap.get(row.assigned_vehicle_id)?.name;
        if (assignedVeh) rideNote = ` · נוסע ב-${assignedVeh}`;
      } else if (primaryVehicleName && vehicleNames.length > 1) {
        rideNote = ` · נוסע ב-${primaryVehicleName}`;
      }
      const pNote = row.personal_note?.trim() ? ` — דגש: ${row.personal_note.trim()}` : "";
      lines.push(`• ${isLead ? "★ " : ""}${name}${kosherTag}${roles}${rideNote}${pNote}`);
    }
  }

  const eqNotes = task.equipment_notes?.trim();
  const opsNotes = cleanTaskOpsNotes(task.ops_notes).trim();
  if (eqNotes || opsNotes) {
    lines.push("");
    if (eqNotes) lines.push(`📦 *דגשי ציוד:* ${eqNotes}`);
    if (opsNotes) lines.push(`📝 *הערות תפעול:* ${opsNotes}`);
  }

  if (task.event_id) {
    lines.push("", `📄 דוח אירוע: ${origin}/events/${task.event_id}/crew-sheet`);
  }

  lines.push("", WORKER_OFFICE_HOURS_FOOTER);
  return lines.join("\n");
}

function formatSentTimeShort(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "נשלח";
  return d.toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" });
}

type CrewDraftRow = {
  crew_member_id: string;
  task_roles: string[];
  uses_personal_car: boolean;
  assigned_vehicle_id: string;
  rides_with_member_id: string;
  personal_note: string;
};

type TaskForm = {
  id?: string;
  event_id: string;
  rollover_to_event_id: string;
  task_date: string;
  task_type: DispatchTaskType;
  task_types: DispatchTaskType[];
  title_override: string;
  sub_location: string;
  warehouse_time: string;
  start_time: string;
  end_time: string;
  vehicle_id: string;
  extra_vehicle_ids: string[];
  equipment_notes: string;
  ops_notes: string;
  crew: CrewDraftRow[];
};

function serializeTaskForm(f: TaskForm): string {
  return JSON.stringify({
    id: f.id ?? "",
    event_id: f.event_id,
    rollover_to_event_id: f.rollover_to_event_id,
    task_date: f.task_date,
    task_types: f.task_types,
    title_override: f.title_override.trim(),
    sub_location: f.sub_location.trim(),
    warehouse_time: f.warehouse_time,
    start_time: f.start_time,
    end_time: f.end_time,
    vehicle_id: f.vehicle_id,
    extra_vehicle_ids: [...f.extra_vehicle_ids].sort(),
    equipment_notes: f.equipment_notes.trim(),
    ops_notes: f.ops_notes.trim(),
    crew: f.crew.map((c) => ({
      id: c.crew_member_id,
      roles: [...c.task_roles].sort(),
      car: c.uses_personal_car,
      veh: c.assigned_vehicle_id,
      rides: c.rides_with_member_id,
      note: c.personal_note.trim(),
    })),
  });
}

function emptyTaskForm(date: string, event?: EventRow | null, types: DispatchTaskType[] = ["setup"]): TaskForm {
  const ordered = TASK_TYPE_ORDER.filter((t) => types.includes(t));
  const safeTypes: DispatchTaskType[] = ordered.length > 0 ? ordered : ["setup"];
  return {
    event_id: event?.id ?? "",
    rollover_to_event_id: "",
    task_date: date,
    task_type: safeTypes[0],
    task_types: safeTypes,
    title_override: "",
    sub_location: "",
    warehouse_time: event?.warehouse_time?.slice(0, 5) ?? "",
    start_time: event?.start_time?.slice(0, 5) ?? "",
    end_time: event?.end_time?.slice(0, 5) ?? "",
    vehicle_id: "",
    extra_vehicle_ids: [],
    equipment_notes: "",
    ops_notes: "",
    crew: [],
  };
}

function defaultRolesForTypes(types: DispatchTaskType[]): string[] {
  const roles: string[] = [];
  if (types.includes("setup")) roles.push("עובד הקמה");
  if (types.includes("operation")) roles.push("מפעיל");
  if (types.includes("teardown") || types.includes("rollover")) roles.push("עובד פירוק");
  return roles;
}

type PendingSwitchAction =
  | { kind: "edit"; task: DispatchTask }
  | { kind: "new"; dayDate: string };

export function OfficeBoard() {
  const { can, isSuperAdmin, profile, user } = useSession();
  const qc = useQueryClient();
  ensureLiveQuerySync(qc);

  const canAccess = isSuperAdmin || can("office", "view");
  const canEditBoard = isSuperAdmin || can("office", "edit");
  const fullScope = isFullScope(profile, isSuperAdmin);
  const isBoardViewer =
    isSuperAdmin ||
    canEditBoard ||
    (can("office", "view") && (fullScope || Boolean(profile?.full_calendar_access)));

  type BoardViewMode = "four_days" | "week" | "two_weeks";
  const [viewMode, setViewMode] = useState<BoardViewMode>(() => {
    try {
      const saved = localStorage.getItem("office.boardViewMode");
      if (saved === "four_days" || saved === "week" || saved === "two_weeks") return saved;
    } catch { /* ignore */ }
    return "week";
  });
  const [weekStart, setWeekStart] = useState<Date>(() => {
    try {
      const savedWeek = sessionStorage.getItem("office.weekStart");
      if (savedWeek && /^\d{4}-\d{2}-\d{2}$/.test(savedWeek)) {
        const parsed = new Date(`${savedWeek}T00:00:00`);
        if (!Number.isNaN(parsed.getTime())) {
          parsed.setHours(0, 0, 0, 0);
          return parsed;
        }
      }
    } catch { /* ignore */ }
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    const isMobileViewport = typeof window !== "undefined" && window.matchMedia("(max-width: 1023px)").matches;
    if (isMobileViewport) return now;
    try {
      if (localStorage.getItem("office.boardViewMode") === "four_days") return now;
    } catch { /* ignore */ }
    return startOfWeekSunday(now);
  });
  const [selectedDay, setSelectedDay] = useState<string>(() => {
    try {
      const savedDay = sessionStorage.getItem("office.selectedDay");
      if (savedDay && /^\d{4}-\d{2}-\d{2}$/.test(savedDay)) return savedDay;
    } catch { /* ignore */ }
    return todayISO();
  });

  useEffect(() => {
    try { sessionStorage.setItem("office.weekStart", dateKey(weekStart)); } catch { /* ignore */ }
  }, [weekStart]);

  useEffect(() => {
    try { sessionStorage.setItem("office.selectedDay", selectedDay); } catch { /* ignore */ }
  }, [selectedDay]);
  const [bankOpen, setBankOpen] = useState(true);
  const [onlyUnscheduled, setOnlyUnscheduled] = useState(false);
  const [highlightEventDate, setHighlightEventDate] = useState<string | null>(null);
  const [hoveredEventId, setHoveredEventId] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [liveConnected, setLiveConnected] = useState(() => isLiveSyncConnected());
  const [manualSpin, setManualSpin] = useState(false);

  const [editorOpen, setEditorOpen] = useState(false);
  const [form, setForm] = useState<TaskForm>(() => emptyTaskForm(todayISO()));
  const [initialFormSig, setInitialFormSig] = useState<string>("");
  const [mobileModalPane, setMobileModalPane] = useState<"form" | "day">("form");
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitchAction | null>(null);

  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<DispatchTask | null>(null);
  const [waDialogOpen, setWaDialogOpen] = useState(false);
  const [taskWaTargetId, setTaskWaTargetId] = useState<string | null>(null);
  const [taskWaFallback, setTaskWaFallback] = useState<{
    task: DispatchTask;
    crew: DispatchTaskCrew[];
  } | null>(null);
  const [unavailOpen, setUnavailOpen] = useState(false);
  const [unavailMemberId, setUnavailMemberId] = useState<string | null>(null);
  const [inspectMember, setInspectMember] = useState<CrewMember | null>(null);
  const [eqChangeEvent, setEqChangeEvent] = useState<{ id: string; title: string } | null>(null);

  useEffect(() => {
    setEditingActive(
      "office-board-modal",
      editorOpen || waDialogOpen || Boolean(taskWaTargetId) || unavailOpen || Boolean(eqChangeEvent),
    );
    return () => setEditingActive("office-board-modal", false);
  }, [editorOpen, waDialogOpen, taskWaTargetId, unavailOpen, eqChangeEvent]);

  useEffect(() => {
    if (!editorOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving && !taskWaTargetId) {
        setPendingSwitch(null);
        setEditorOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKey);
    };
  }, [editorOpen, saving, taskWaTargetId]);

  useEffect(() => {
    setLiveConnected(isLiveSyncConnected());
    return subscribeLiveStatus(setLiveConnected);
  }, []);

  function switchViewMode(next: BoardViewMode) {
    setViewMode(next);
    try { localStorage.setItem("office.boardViewMode", next); } catch { /* ignore */ }
    const baseDate = selectedDay ? new Date(`${selectedDay}T00:00:00`) : new Date();
    baseDate.setHours(0, 0, 0, 0);
    setWeekStart(next === "four_days" ? baseDate : startOfWeekSunday(baseDate));
  }

  useEffect(() => {
    const onFsState = (e: Event) => {
      const detail = (e as CustomEvent<{ fullscreen?: boolean }>).detail;
      if (typeof detail?.fullscreen === "boolean") setFullscreen(detail.fullscreen);
    };
    window.addEventListener("nsmm:dispatch-fullscreen-state", onFsState);
    return () => window.removeEventListener("nsmm:dispatch-fullscreen-state", onFsState);
  }, []);

  function toggleFullscreen() {
    const next = !fullscreen;
    setFullscreen(next);
    window.dispatchEvent(new CustomEvent("nsmm:dispatch-fullscreen", { detail: { fullscreen: next } }));
  }

  const dayCount = viewMode === "two_weeks" ? 14 : viewMode === "four_days" ? 4 : 7;
  const boardDays = useMemo(() => Array.from({ length: dayCount }, (_, i) => addDays(weekStart, i)), [weekStart, dayCount]);
  const mobileOrderedDays = useMemo(() => {
    const today = todayISO();
    const todayIdx = boardDays.findIndex((d) => dateKey(d) === today);
    if (todayIdx <= 0) return boardDays;
    return [...boardDays.slice(todayIdx), ...boardDays.slice(0, todayIdx)];
  }, [boardDays]);
  const rangeStart = dateKey(boardDays[0]);
  const bankEnd = dateKey(addDays(boardDays[boardDays.length - 1], 4));

  const eventsQ = useEvents(canAccess);
  const crewQ = useCrewMembers(canAccess);
  const clientsQ = useClients(canAccess && isBoardViewer);
  const profilesQ = useProfiles(canAccess && isBoardViewer && (isSuperAdmin || can("users", "view") || can("crew", "view") || fullScope));

  const vehiclesQ = useQuery({
    queryKey: ["company_vehicles", user?.id ?? "authed"],
    enabled: canAccess,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error } = await db.from<CompanyVehicle[]>("company_vehicles").select("*").eq("is_active", true).order("sort_order", { ascending: true });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const tasksQ = useQuery({
    queryKey: ["dispatch_tasks", isBoardViewer ? rangeStart : "crew", user?.id ?? "authed"],
    enabled: canAccess,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      let q = db.from<DispatchTask[]>("dispatch_tasks").select("*").order("task_date", { ascending: true }).order("sort_order", { ascending: true });
      q = isBoardViewer ? q.gte("task_date", dateKey(addDays(weekStart, -7))).lte("task_date", bankEnd) : q.gte("task_date", todayISO());
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const taskCrewQ = useQuery({
    queryKey: ["dispatch_task_crew", user?.id ?? "authed"],
    enabled: canAccess,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error } = await db.from<DispatchTaskCrew[]>("dispatch_task_crew").select("*");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const unavailQ = useQuery({
    queryKey: ["crew_unavailability", user?.id ?? "authed"],
    enabled: canAccess,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error } = await db.from<CrewUnavailability[]>("crew_unavailability").select("*").gte("unavailable_date", dateKey(addDays(weekStart, -2)));
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const refreshAll = useCallback(() => {
    for (const k of [
      ["dispatch_tasks"],
      ["dispatch_task_crew"],
      ["crew_unavailability"],
      ["company_vehicles"],
      ["events"],
      ["clients"],
      ["crew_members"],
      ["profiles"],
      ["pending_equipment_changes"],
      ["event_equipment_changes"],
    ]) {
      void qc.invalidateQueries({ queryKey: k });
    }
  }, [qc]);

  function handleManualRefresh() {
    setManualSpin(true);
    refreshAll();
    setTimeout(() => setManualSpin(false), 700);
  }

  useEffect(() => {
    const onWake = () => {
      if (document.visibilityState === "visible" && !editorOpen && !taskWaTargetId) {
        refreshAll();
      }
    };
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      window.removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [editorOpen, taskWaTargetId, refreshAll]);

  const initialLoading =
    (!eventsQ.data && eventsQ.isLoading) ||
    (!crewQ.data && crewQ.isLoading) ||
    (!vehiclesQ.data && vehiclesQ.isLoading) ||
    (!tasksQ.data && tasksQ.isLoading) ||
    (!taskCrewQ.data && taskCrewQ.isLoading);

  const backgroundSyncing =
    manualSpin ||
    tasksQ.isFetching ||
    taskCrewQ.isFetching ||
    eventsQ.isFetching ||
    clientsQ.isFetching;

  if (!canAccess) return <NoAccess moduleLabel="לוח תפעול ושיבוץ" />;
  if (initialLoading) return <PageSkeleton />;
  if ((vehiclesQ.error && !vehiclesQ.data) || (tasksQ.error && !tasksQ.data)) {
    return <ErrorState message="לא הצלחנו לטעון את לוח התפעול — בדוק את החיבור ולחץ נסה שוב." onRetry={refreshAll} />;
  }

  const allEvents = eventsQ.data ?? [];
  const eventsMap = new Map(allEvents.map((e) => [e.id, e]));
  const clientsMap = new Map((clientsQ.data ?? []).map((c) => [c.id, c.name]));
  const rawCrew = crewQ.data ?? [];
  const profileList = profilesQ.data ?? [];
  const profileByUserId = new Map(profileList.map((p) => [p.id, p]));
  const activeCrew = isBoardViewer
    ? (profileList.length > 0 ? assignableCrew(rawCrew, profileList) : rawCrew).filter((c) => c.is_active)
    : rawCrew;
  const crewMap = new Map(rawCrew.map((c) => [c.id, c]));
  const shortNameOf = (memberId: string): string => {
    const m = crewMap.get(memberId);
    return m ? crewBoardDisplayName(m, activeCrew, profileByUserId) : "";
  };
  const vehicles = vehiclesQ.data ?? [];
  const vehicleMap = new Map(vehicles.map((v) => [v.id, v]));
  const tasks = tasksQ.data ?? [];
  const taskCrew = taskCrewQ.data ?? [];
  const unavail = unavailQ.data ?? [];

  if (!isBoardViewer) {
    const emailNorm = profile?.email?.trim().toLowerCase() ?? "";
    const myMember =
      rawCrew.find((c) => c.user_id === user?.id) ??
      rawCrew.find((c) => Boolean(emailNorm) && c.email?.trim().toLowerCase() === emailNorm) ??
      null;
    return (
      <CrewSelfServiceView
        myMember={myMember} tasks={tasks} taskCrew={taskCrew} unavailability={unavail}
        eventsMap={eventsMap} crewMap={crewMap} vehicleMap={vehicleMap}
        userId={user?.id} userName={profile?.full_name} onRefresh={refreshAll}
      />
    );
  }

  const crewByTask = new Map<string, DispatchTaskCrew[]>();
  for (const row of taskCrew) {
    const list = crewByTask.get(row.task_id) ?? [];
    list.push(row);
    crewByTask.set(row.task_id, list);
  }

  const tasksByDay = new Map<string, DispatchTask[]>();
  for (const t of tasks) {
    const list = tasksByDay.get(t.task_date) ?? [];
    list.push(t);
    tasksByDay.set(t.task_date, list);
  }
  for (const list of tasksByDay.values()) list.sort(compareTasksBySchedule);

  const tasksByEvent = new Map<string, DispatchTask[]>();
  for (const t of tasks) {
    if (!t.event_id) continue;
    const list = tasksByEvent.get(t.event_id) ?? [];
    list.push(t);
    tasksByEvent.set(t.event_id, list);
  }

  const selectedDayTasks = tasksByDay.get(selectedDay) ?? [];
  const selectedDayUnavail = unavail.filter((u) => u.unavailable_date === selectedDay);

  const bankEvents = allEvents
    .filter((ev) => {
      const s = ev.start_date ?? ev.event_date;
      const e = ev.end_date ?? s;
      if (e < rangeStart || s > bankEnd) return false;
      if (onlyUnscheduled && (tasksByEvent.get(ev.id)?.length ?? 0) > 0) return false;
      return true;
    })
    .sort((a, b) => `${a.event_date} ${a.start_time ?? ""}`.localeCompare(`${b.event_date} ${b.start_time ?? ""}`));

  const bankByDate = new Map<string, EventRow[]>();
  for (const ev of bankEvents) {
    const key = ev.start_date ?? ev.event_date;
    const list = bankByDate.get(key) ?? [];
    list.push(ev);
    bankByDate.set(key, list);
  }

  function buildFormFromTask(task: DispatchTask): TaskForm {
    const tc = crewByTask.get(task.id) ?? [];
    const parsedTypes = getTaskTypes(task);
    const cleanedOps = cleanTaskOpsNotes(task.ops_notes);
    return {
      id: task.id,
      event_id: task.event_id ?? "",
      rollover_to_event_id: task.rollover_to_event_id ?? "",
      task_date: task.task_date,
      task_type: parsedTypes[0],
      task_types: parsedTypes,
      title_override: task.title_override ?? "",
      sub_location: task.sub_location ?? "",
      warehouse_time: task.warehouse_time?.slice(0, 5) ?? "",
      start_time: task.start_time?.slice(0, 5) ?? "",
      end_time: task.end_time?.slice(0, 5) ?? "",
      vehicle_id: task.vehicle_id ?? "",
      extra_vehicle_ids: task.extra_vehicle_ids ?? [],
      equipment_notes: task.equipment_notes ?? "",
      ops_notes: cleanedOps,
      crew: tc.map((c) => ({
        crew_member_id: c.crew_member_id,
        task_roles: c.task_roles ?? [],
        uses_personal_car: c.uses_personal_car ?? false,
        assigned_vehicle_id: c.assigned_vehicle_id ?? "",
        rides_with_member_id: c.rides_with_member_id ?? "",
        personal_note: c.personal_note ?? "",
      })),
    };
  }

  function applyFormLoad(nextForm: TaskForm) {
    setForm(nextForm);
    setInitialFormSig(serializeTaskForm(nextForm));
    setPendingSwitch(null);
    setMobileModalPane("form");
  }

  function openNewTask(dayDate: string, event?: EventRow | null, types: DispatchTaskType | DispatchTaskType[] = "setup") {
    if (!canEditBoard) return;
    setSelectedDay(dayDate);
    const arr = Array.isArray(types) ? types : [types];
    applyFormLoad(emptyTaskForm(dayDate, event, arr));
    setEditorOpen(true);
  }

  function openEditTask(task: DispatchTask) {
    setSelectedDay(task.task_date);
    applyFormLoad(buildFormFromTask(task));
    setEditorOpen(true);
  }

  function openTaskWaDialog(task: DispatchTask) {
    if (!canEditBoard) return;
    setSelectedDay(task.task_date);
    setTaskWaFallback(null);
    setTaskWaTargetId(task.id);
  }

  const isFormDirty = editorOpen && serializeTaskForm(form) !== initialFormSig;

  function requestSwitchInModal(action: PendingSwitchAction) {
    if (saving) return;
    if (action.kind === "edit" && action.task.id === form.id) return;
    if (!isFormDirty || !canEditBoard) {
      if (action.kind === "edit") {
        setSelectedDay(action.task.task_date);
        applyFormLoad(buildFormFromTask(action.task));
      } else {
        setSelectedDay(action.dayDate);
        applyFormLoad(emptyTaskForm(action.dayDate));
      }
      return;
    }
    setPendingSwitch(action);
  }

  function executePendingSwitchWithoutSave() {
    if (!pendingSwitch) return;
    if (pendingSwitch.kind === "edit") {
      setSelectedDay(pendingSwitch.task.task_date);
      applyFormLoad(buildFormFromTask(pendingSwitch.task));
    } else {
      setSelectedDay(pendingSwitch.dayDate);
      applyFormLoad(emptyTaskForm(pendingSwitch.dayDate));
    }
  }

  function toggleTaskTypeInForm(typeKey: DispatchTaskType) {
    if (!canEditBoard) return;
    setForm((cur) => {
      const exists = cur.task_types.includes(typeKey);
      let nextTypes: DispatchTaskType[];
      if (exists) {
        if (cur.task_types.length === 1) return cur;
        nextTypes = cur.task_types.filter((t) => t !== typeKey);
      } else {
        nextTypes = TASK_TYPE_ORDER.filter((t) => cur.task_types.includes(t) || t === typeKey);
      }
      return { ...cur, task_types: nextTypes, task_type: nextTypes[0] };
    });
  }

  function applyTaskTypesPreset(preset: DispatchTaskType[]) {
    if (!canEditBoard) return;
    const ordered = TASK_TYPE_ORDER.filter((t) => preset.includes(t));
    if (!ordered.length) return;
    setForm((cur) => ({ ...cur, task_types: ordered, task_type: ordered[0] }));
  }

  function toggleCrewMemberInForm(memberId: string) {
    if (!canEditBoard) return;
    setForm((cur) => {
      const exists = cur.crew.some((c) => c.crew_member_id === memberId);
      if (exists) {
        return {
          ...cur,
          crew: cur.crew.filter((c) => c.crew_member_id !== memberId).map((c) => (c.rides_with_member_id === memberId ? { ...c, rides_with_member_id: "" } : c)),
        };
      }
      const defaultRoles = defaultRolesForTypes(cur.task_types);
      return {
        ...cur,
        crew: [
          ...cur.crew,
          {
            crew_member_id: memberId,
            task_roles: defaultRoles,
            uses_personal_car: false,
            assigned_vehicle_id: "",
            rides_with_member_id: "",
            personal_note: "",
          },
        ],
      };
    });
  }

  function patchCrewRow(memberId: string, patch: Partial<CrewDraftRow>) {
    if (!canEditBoard) return;
    setForm((cur) => ({ ...cur, crew: cur.crew.map((c) => (c.crew_member_id === memberId ? { ...c, ...patch } : c)) }));
  }

  function toggleCrewRole(memberId: string, role: string) {
    if (!canEditBoard) return;
    setForm((cur) => ({
      ...cur,
      crew: cur.crew.map((c) => {
        if (c.crew_member_id !== memberId) return c;
        const has = c.task_roles.includes(role);
        return { ...c, task_roles: has ? c.task_roles.filter((r) => r !== role) : [...c.task_roles, role] };
      }),
    }));
  }

  async function saveTask(
    afterSaveSwitch?: PendingSwitchAction | null,
    opts?: { openWhatsappAfter?: boolean },
  ): Promise<boolean> {
    if (!canEditBoard) return false;
    if (!form.event_id && !form.title_override.trim()) {
      toast.error("נא לבחור אירוע מהרשימה או להזין כותרת משימה חופשית");
      return false;
    }
    setSaving(true);
    const id = form.id ?? crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const { primaryType, encodedOpsNotes } = encodeTaskOpsNotes(form.task_types, form.ops_notes);
    const hasRollover = form.task_types.includes("rollover");

    const prevTask = form.id ? tasks.find((t) => t.id === form.id) ?? null : null;
    const prevCrewByMember = new Map(
      (form.id ? crewByTask.get(form.id) ?? [] : []).map((r) => [r.crew_member_id, r]),
    );
    const sameCoreSchedule =
      Boolean(prevTask) &&
      prevTask!.task_date === form.task_date &&
      (prevTask!.event_id ?? "") === (form.event_id || "") &&
      normalizeHm(prevTask!.warehouse_time) === normalizeHm(form.warehouse_time) &&
      normalizeHm(prevTask!.start_time) === normalizeHm(form.start_time) &&
      normalizeHm(prevTask!.end_time) === normalizeHm(form.end_time) &&
      (prevTask!.sub_location?.trim() || "") === form.sub_location.trim();

    const payload = {
      id,
      event_id: form.event_id || null,
      rollover_to_event_id: hasRollover && form.rollover_to_event_id ? form.rollover_to_event_id : null,
      task_date: form.task_date,
      task_type: primaryType,
      title_override: form.title_override.trim() || null,
      sub_location: form.sub_location.trim() || null,
      warehouse_time: form.warehouse_time || null,
      start_time: form.start_time || null,
      end_time: form.end_time || null,
      vehicle_id: form.vehicle_id || null,
      extra_vehicle_ids: form.extra_vehicle_ids.filter((v) => v && v !== form.vehicle_id),
      equipment_notes: form.equipment_notes.trim() || null,
      ops_notes: encodedOpsNotes,
      updated_at: nowIso,
      ...(form.id ? {} : { created_by: user?.id ?? null }),
    };

    const { error: taskErr } = await db.from("dispatch_tasks").upsert(payload);
    if (taskErr) { setSaving(false); toast.error("לא הצלחנו לשמור את המשימה"); return false; }

    await db.from("dispatch_task_crew").delete().eq("task_id", id);
    let insertedCrewObjects: DispatchTaskCrew[] = [];
    if (form.crew.length) {
      const crewRows = form.crew.map((c) => {
        const prevRow = prevCrewByMember.get(c.crew_member_id);
        const keepSentStamp =
          sameCoreSchedule &&
          prevRow?.whatsapp_sent_at &&
          Boolean(prevRow.uses_personal_car) === Boolean(c.uses_personal_car) &&
          (prevRow.personal_note?.trim() || "") === c.personal_note.trim()
            ? prevRow.whatsapp_sent_at
            : null;
        return {
          id: crypto.randomUUID(),
          task_id: id,
          crew_member_id: c.crew_member_id,
          task_roles: c.task_roles,
          uses_personal_car: c.uses_personal_car,
          assigned_vehicle_id: !c.uses_personal_car && !c.rides_with_member_id && c.assigned_vehicle_id ? c.assigned_vehicle_id : null,
          rides_with_member_id: !c.uses_personal_car && c.rides_with_member_id ? c.rides_with_member_id : null,
          personal_note: c.personal_note.trim() || null,
          whatsapp_sent_at: keepSentStamp,
        };
      });
      const { error: crewErr } = await db.from("dispatch_task_crew").insert(crewRows);
      if (crewErr) { setSaving(false); toast.error("המשימה נשמרה אך שמירת הצוות נכשלה"); return false; }
      insertedCrewObjects = crewRows.map((r) => ({ ...r, created_at: nowIso }));
    }

    const savedTaskObj: DispatchTask = {
      id,
      event_id: payload.event_id,
      rollover_to_event_id: payload.rollover_to_event_id,
      task_date: payload.task_date,
      task_type: payload.task_type,
      title_override: payload.title_override,
      sub_location: payload.sub_location,
      warehouse_time: payload.warehouse_time,
      start_time: payload.start_time,
      end_time: payload.end_time,
      vehicle_id: payload.vehicle_id,
      extra_vehicle_ids: payload.extra_vehicle_ids,
      route_group_id: prevTask?.route_group_id ?? null,
      route_order: prevTask?.route_order ?? 0,
      equipment_notes: payload.equipment_notes,
      ops_notes: payload.ops_notes,
      sort_order: prevTask?.sort_order ?? 0,
      created_by: prevTask?.created_by ?? user?.id ?? null,
      created_at: prevTask?.created_at ?? nowIso,
      updated_at: nowIso,
    };

    const defaultRecipients = resolveDefaultNoticeRecipients(crewMap, profileList)
      .map((t) => ({ ...t, normPhone: normalizeWaPhone(t.phone) }))
      .filter((t): t is NoticeTarget & { normPhone: string } => Boolean(t.normPhone));

    if (defaultRecipients.length > 0) {
      const shortNoticeMsg = buildShortDispatchNoticeMessage({
        task: savedTaskObj,
        crewRows: insertedCrewObjects,
        eventsMap,
        crewMap,
      });
      void sendTaskWhatsappBulkViaServer(
        defaultRecipients.map((t) => ({
          member_id: t.id,
          member_name: t.name,
          phone: t.normPhone,
          message: shortNoticeMsg,
          task_ids: [id],
        })),
      ).then((res) => {
        if (!res.ok || res.sentCount === 0) {
          toast.warning(res.errorMessage || "המשימה נשמרה, אך שליחת ההודעה הקצרה ליעדי ברירת המחדל נכשלה");
        }
      });
    }

    setSaving(false);
    toast.success(form.id ? "משימת התפעול עודכנה" : "משימת התפעול נוספה ללוח");
    refreshAll();

    if (opts?.openWhatsappAfter) {
      setSelectedDay(payload.task_date);
      setPendingSwitch(null);
      setEditorOpen(false);
      setTaskWaFallback({ task: savedTaskObj, crew: insertedCrewObjects });
      setTaskWaTargetId(id);
      return true;
    }

    if (afterSaveSwitch) {
      if (afterSaveSwitch.kind === "edit") {
        setSelectedDay(afterSaveSwitch.task.task_date);
        applyFormLoad(buildFormFromTask(afterSaveSwitch.task));
      } else {
        setSelectedDay(afterSaveSwitch.dayDate);
        applyFormLoad(emptyTaskForm(afterSaveSwitch.dayDate));
      }
    } else {
      setPendingSwitch(null);
      setEditorOpen(false);
    }
    return true;
  }

  async function confirmDeleteTask() {
    if (!deleteTarget || !canEditBoard) return;
    const { error } = await db.from("dispatch_tasks").delete().eq("id", deleteTarget.id);
    setDeleteTarget(null);
    if (error) { toast.error("לא הצלחנו למחוק את המשימה"); return; }
    toast.success("המשימה הוסרה מהלוח");
    refreshAll();
  }

  function handleOpenWaFromModal() {
    if (!canEditBoard || saving) return;
    if (form.id && !isFormDirty) {
      const existing = tasks.find((t) => t.id === form.id);
      if (existing) {
        setEditorOpen(false);
        openTaskWaDialog(existing);
        return;
      }
    }
    void saveTask(null, { openWhatsappAfter: true });
  }

  function hasTaskConflict(task: DispatchTask): boolean {
    const sameDayOthers = (tasksByDay.get(task.task_date) ?? []).filter((t) => t.id !== task.id);
    const tStart = task.warehouse_time || task.start_time;
    const myVehicles = new Set([task.vehicle_id, ...(task.extra_vehicle_ids ?? [])].filter(Boolean));
    const myMembers = new Set((crewByTask.get(task.id) ?? []).map((c) => c.crew_member_id));
    for (const other of sameDayOthers) {
      if (!timesOverlap(tStart, task.end_time, other.warehouse_time || other.start_time, other.end_time)) continue;
      const otherVehicles = [other.vehicle_id, ...(other.extra_vehicle_ids ?? [])].filter(Boolean);
      if (otherVehicles.some((v) => myVehicles.has(v))) return true;
      if ((crewByTask.get(other.id) ?? []).some((c) => myMembers.has(c.crew_member_id))) return true;
    }
    return false;
  }

  function buildSliceLayout(weekSlice: Date[]) {
    const colKeys = weekSlice.map((d) => dateKey(d));
    const groupsByCol = colKeys.map((dKey) => groupDayTasksByEvent(tasksByDay.get(dKey) ?? [], dKey));

    const colsByEvent = new Map<string, number[]>();
    const earliestByEvent = new Map<string, string>();
    const groupLookup = new Map<string, DayEventGroup>();

    groupsByCol.forEach((groups, colIdx) => {
      for (const g of groups) {
        if (!g.eventId) continue;
        groupLookup.set(`${g.eventId}:${colIdx}`, g);
        const cols = colsByEvent.get(g.eventId) ?? [];
        cols.push(colIdx);
        colsByEvent.set(g.eventId, cols);
        const curMin = earliestByEvent.get(g.eventId);
        if (!curMin || g.primaryTime < curMin) earliestByEvent.set(g.eventId, g.primaryTime);
      }
    });

    const multiDayEventIds = Array.from(colsByEvent.entries())
      .filter(([, cols]) => cols.length >= 2)
      .sort((a, b) => {
        const firstDiff = a[1][0] - b[1][0];
        if (firstDiff !== 0) return firstDiff;
        const timeA = earliestByEvent.get(a[0]) ?? "99:99";
        const timeB = earliestByEvent.get(b[0]) ?? "99:99";
        if (timeA !== timeB) return timeA.localeCompare(timeB);
        return a[0].localeCompare(b[0]);
      })
      .map(([evId]) => evId);

    const multiDaySet = new Set(multiDayEventIds);
    const laneCells: LaneCell[][] = [];

    multiDayEventIds.forEach((evId, paletteSeed) => {
      const cols = colsByEvent.get(evId)!;
      const firstCol = cols[0];
      const lastCol = cols[cols.length - 1];
      const palette = LANE_PALETTES[paletteSeed % LANE_PALETTES.length];
      const ev = eventsMap.get(evId);
      const evTitle = ev?.title?.trim() || ev?.venue?.trim() || "המשך אירוע";

      let chosenLane = laneCells.findIndex((row) => {
        for (let c = firstCol; c <= lastCol; c++) {
          if (row[c] !== null) return false;
        }
        return true;
      });
      if (chosenLane === -1) {
        chosenLane = laneCells.length;
        laneCells.push(Array.from({ length: colKeys.length }, () => null));
      }

      for (let c = firstCol; c <= lastCol; c++) {
        const g = groupLookup.get(`${evId}:${c}`);
        if (g) {
          const seqIdx = cols.indexOf(c);
          laneCells[chosenLane][c] = {
            kind: "card",
            group: g,
            palette,
            showLeftArrow: c < lastCol,
            daySeq: seqIdx + 1,
            totalSpanDays: cols.length,
          };
        } else {
          laneCells[chosenLane][c] = {
            kind: "bridge",
            eventId: evId,
            title: evTitle,
            palette,
          };
        }
      }
    });

    const singleGroupsByCol: DayEventGroup[][] = colKeys.map(() => []);
    groupsByCol.forEach((groups, colIdx) => {
      const singles = groups.filter((g) => !g.eventId || !multiDaySet.has(g.eventId));
      for (const g of singles) {
        let freeLane = -1;
        for (let l = 0; l < laneCells.length; l++) {
          if (laneCells[l][colIdx] === null) {
            freeLane = l;
            break;
          }
        }
        if (freeLane !== -1) {
          laneCells[freeLane][colIdx] = {
            kind: "single",
            group: g,
          };
        } else {
          singleGroupsByCol[colIdx].push(g);
        }
      }
    });

    return { colKeys, groupsByCol, laneCells, singleGroupsByCol };
  }

  function renderUnifiedGroupCard(
    group: DayEventGroup,
    opts?: { palette?: LanePalette; daySeq?: number; totalSpanDays?: number; stretchHeight?: boolean },
  ) {
    const linkedEvent = group.eventId ? eventsMap.get(group.eventId) : undefined;
    const firstTask = group.tasks[0];
    const firstTypes = getTaskTypes(firstTask);
    const primaryMeta = TASK_TYPE_META[firstTypes[0]];
    const isMultiRoundSameDay = group.tasks.length > 1;
    const isHovered = Boolean(group.eventId && hoveredEventId === group.eventId);

    const baseTitle = linkedEvent
      ? linkedEvent.venue?.trim() || linkedEvent.title?.trim() || taskDisplayTitle(firstTask, eventsMap)
      : taskDisplayTitle(firstTask, eventsMap);

    const rawClient =
      (linkedEvent?.client_id ? clientsMap.get(linkedEvent.client_id)?.trim() : "") ||
      linkedEvent?.title?.trim() ||
      "";
    const clientLine =
      rawClient && !sameDisplayName(rawClient, baseTitle) && !sameDisplayName(rawClient, linkedEvent?.venue ?? "")
        ? rawClient
        : null;

    const allDayWatermarks = Array.from(
      new Set(group.tasks.flatMap((t) => getTaskTypes(t)).map((tp) => TASK_TYPE_META[tp].watermark)),
    ).join(" · ");

    const hasSpanBadge = Boolean(opts?.totalSpanDays && opts.totalSpanDays > 1);
    const hasHeaderTopRow = hasSpanBadge || Boolean(group.eventId);

    return (
      <div
        key={group.groupKey}
        onMouseEnter={() => { if (group.eventId) setHoveredEventId(group.eventId); }}
        onMouseLeave={() => { if (group.eventId) setHoveredEventId(null); }}
        onClick={(e) => {
          if (!isMultiRoundSameDay) {
            e.stopPropagation();
            openEditTask(firstTask);
          }
        }}
        className={`group relative min-w-0 overflow-hidden rounded-lg border bg-card transition-all ${
          !isMultiRoundSameDay ? "cursor-pointer hover:shadow-sm" : ""
        } ${
          opts?.palette
            ? `${opts.palette.ring} ${isHovered ? "shadow-md ring-2" : ""}`
            : `border-border/85 ${primaryMeta.border}`
        } ${opts?.stretchHeight ? "flex h-full flex-col" : ""}`}
      >
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute bottom-0.5 left-1.5 select-none text-[25px] leading-none font-black tracking-tight ${primaryMeta.watermarkTone}`}
        >
          {allDayWatermarks}
        </span>

        <div
          className={`relative flex flex-col gap-1 px-2 pt-1.5 pb-1 ${
            opts?.palette ? opts.palette.headerBg : "border-b border-border/50 bg-background/45"
          }`}
        >
          {hasHeaderTopRow ? (
            <div className="flex items-center justify-between gap-1">
              {hasSpanBadge ? (
                <span className="rounded bg-white/90 px-1 py-0.2 text-[9.5px] font-extrabold text-foreground/80 shadow-2xs">
                  יום {opts!.daySeq}/{opts!.totalSpanDays}
                </span>
              ) : null}

              {group.eventId ? (
                <div className="ms-auto flex shrink-0 items-center gap-0.5">
                  <Link
                    to="/events/$id/crew-sheet"
                    params={{ id: group.eventId }}
                    onClick={(e) => e.stopPropagation()}
                    title="פתח דוח אירוע מלא"
                    className="inline-flex items-center gap-0.5 rounded border border-indigo-200 bg-white/95 px-1.5 py-0.5 text-[10px] font-extrabold text-indigo-800 shadow-2xs transition-colors hover:bg-indigo-100"
                  >
                    <FileText className="size-2.5" />
                    דוח
                  </Link>
                  {canEditBoard ? (
                    <>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEqChangeEvent({ id: group.eventId!, title: baseTitle });
                        }}
                        className="rounded p-0.5 text-indigo-700 hover:bg-indigo-100"
                        title="עדכון / שינוי ציוד לאירוע (+/-) והתראה למשרד"
                      >
                        <PackagePlus className="size-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openNewTask(group.dayDate, linkedEvent ?? null, "operation");
                        }}
                        className="rounded p-0.5 text-muted-foreground hover:bg-white hover:text-primary"
                        title="הוסף סבב נוסף לאירוע זה באותו יום"
                      >
                        <Plus className="size-3" />
                      </button>
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="min-w-0 w-full space-y-0.5">
            {clientLine ? (
              <p
                title={clientLine}
                className="whitespace-normal break-words text-[11px] font-extrabold leading-tight text-indigo-950"
              >
                {clientLine}
              </p>
            ) : null}
            <p
              title={baseTitle}
              className="whitespace-normal break-words text-xs font-extrabold leading-snug text-foreground"
            >
              {baseTitle}
            </p>
          </div>
        </div>

        <div className={`relative flex-1 divide-y divide-border/60 px-2 py-1 ${isMultiRoundSameDay ? "space-y-1.5" : ""}`}>
          {group.tasks.map((task, idx) => {
            const taskTypes = getTaskTypes(task);
            const roundMeta = TASK_TYPE_META[taskTypes[0]];
            const tc = crewByTask.get(task.id) ?? [];
            const waTargetRows = tc.filter((c) => !crewMap.get(c.crew_member_id)?.no_smartphone);
            const effectiveRowsForBadge = waTargetRows.length > 0 ? waTargetRows : tc;
            const sentCount = effectiveRowsForBadge.filter((c) => Boolean(c.whatsapp_sent_at)).length;
            const allSent = effectiveRowsForBadge.length > 0 && sentCount === effectiveRowsForBadge.length;
            const someSent = sentCount > 0 && sentCount < effectiveRowsForBadge.length;
            const vNames = [
              task.vehicle_id ? vehicleMap.get(task.vehicle_id)?.name : null,
              ...(task.extra_vehicle_ids ?? []).map((vid) => vehicleMap.get(vid)?.name),
            ].filter(Boolean);
            const conflict = hasTaskConflict(task);
            const scheduleHeader = formatTaskScheduleHeader(task);
            const cleanOps = cleanTaskOpsNotes(task.ops_notes).trim();
            const subLabel =
              task.sub_location?.trim() ||
              (task.title_override?.trim() && !sameDisplayName(task.title_override.trim(), baseTitle)
                ? task.title_override.trim()
                : null);

            return (
              <div
                key={task.id}
                onClick={(e) => {
                  e.stopPropagation();
                  openEditTask(task);
                }}
                className={`relative cursor-pointer space-y-1 ${idx > 0 ? "pt-1.5" : ""} ${
                  isMultiRoundSameDay
                    ? `rounded-md pr-2 transition-colors hover:bg-muted/40 ${roundMeta.border}`
                    : ""
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <div className="flex flex-wrap items-center gap-1">
                    {taskTypes.map((tp) => (
                      <span
                        key={tp}
                        className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[13px] leading-tight font-black shadow-2xs ${TASK_TYPE_META[tp].strongBadge}`}
                      >
                        {TASK_TYPE_META[tp].label}
                      </span>
                    ))}
                  </div>

                  <div className="flex items-center gap-1">
                    {conflict ? (
                      <span title="חפיפת שעות של רכב או איש צוות במשימה אחרת באותו יום">
                        <AlertTriangle className="size-3.5 shrink-0 text-red-600" />
                      </span>
                    ) : null}
                    {scheduleHeader ? (
                      <span
                        dir="ltr"
                        className="num inline-flex items-center gap-0.5 rounded bg-background/95 px-1.5 py-0.5 text-[10.5px] font-extrabold leading-none text-foreground shadow-2xs ring-1 ring-border/60"
                      >
                        <Clock className="size-2.5 text-muted-foreground" />
                        {scheduleHeader}
                      </span>
                    ) : null}
                    {canEditBoard ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openTaskWaDialog(task);
                        }}
                        className={`inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 text-[10px] font-extrabold shadow-2xs transition-colors ${
                          allSent
                            ? "border-emerald-300 bg-emerald-100 text-emerald-900 hover:bg-emerald-200"
                            : someSent
                              ? "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                              : "border-emerald-200 bg-emerald-50/90 text-emerald-800 hover:bg-emerald-100"
                        }`}
                        title={
                          tc.length === 0
                            ? "שליחת סידור עבודה אוטומטית בוואטסאפ למשימה זו"
                            : allSent
                              ? `סידור המשימה נשלח בוואטסאפ לכל הצוות (${sentCount}/${effectiveRowsForBadge.length}) — לחץ לשליחה חוזרת`
                              : `שלח סידור עבודה אוטומטית בוואטסאפ למשימה זו (${sentCount}/${effectiveRowsForBadge.length} נשלחו)`
                        }
                      >
                        <MessageCircle className="size-2.5" />
                        <span>
                          {allSent ? "נשלח ✓" : someSent ? `${sentCount}/${effectiveRowsForBadge.length}` : "וואטסאפ"}
                        </span>
                      </button>
                    ) : null}
                  </div>
                </div>

                {subLabel ? (
                  <p title={subLabel} className="whitespace-normal break-words text-[11px] font-bold leading-snug text-indigo-900">
                    📍 {subLabel}
                  </p>
                ) : null}

                {vNames.length > 0 ? (
                  <p className="text-[11px] font-semibold leading-tight text-foreground/85">
                    🚚 {vNames.join(" + ")}
                  </p>
                ) : null}

                {tc.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    {tc.map((c) => {
                      const label = shortNameOf(c.crew_member_id);
                      const full = crewMap.get(c.crew_member_id)?.full_name ?? label;
                      const isLead = c.task_roles.some((r) => r.includes("ראש צוות"));
                      const carFlag = c.uses_personal_car ? " 🚗" : "";
                      const sentFlag = c.whatsapp_sent_at ? " ✓" : "";
                      return (
                        <span
                          key={c.id}
                          title={`${full}${c.task_roles.length ? ` — ${c.task_roles.join(" · ")}` : ""}${
                            c.whatsapp_sent_at ? ` (נשלח וואטסאפ ${formatSentTimeShort(c.whatsapp_sent_at)})` : ""
                          }`}
                          className={`inline-flex items-center rounded px-1.5 py-0.2 text-[10.5px] font-semibold leading-snug ${
                            isLead
                              ? "bg-amber-100/95 text-amber-950 ring-1 ring-amber-300/70"
                              : "bg-background/90 text-foreground/90 ring-1 ring-border/50"
                          }`}
                        >
                          {isLead ? "★ " : ""}
                          {label}
                          {carFlag}
                          {sentFlag ? <span className="ms-0.5 text-[9.5px] font-black text-emerald-700">✓</span> : null}
                        </span>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-[11px] italic text-amber-700">ללא צוות</p>
                )}

                {task.equipment_notes ? (
                  <p className="line-clamp-1 text-[10px] font-semibold text-purple-900">{task.equipment_notes}</p>
                ) : null}
                {cleanOps ? (
                  <p className="line-clamp-1 text-[10px] text-muted-foreground">{cleanOps}</p>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  const personalCarDriversInForm = form.crew.filter((c) => c.uses_personal_car);
  const modalDayDate = form.task_date || selectedDay || todayISO();
  const modalDayTasks = tasksByDay.get(modalDayDate) ?? [];
  const modalDayUnavail = unavail.filter((u) => u.unavailable_date === modalDayDate);

  const activeWaTask = taskWaTargetId
    ? tasks.find((t) => t.id === taskWaTargetId) ??
      (taskWaFallback?.task.id === taskWaTargetId ? taskWaFallback.task : null)
    : null;
  const activeWaCrew = taskWaTargetId
    ? (crewByTask.get(taskWaTargetId)?.length
        ? crewByTask.get(taskWaTargetId)!
        : taskWaFallback?.task.id === taskWaTargetId
          ? taskWaFallback.crew
          : [])
    : [];
  const activeWaDayTasks = activeWaTask
    ? (() => {
        const dayList = tasksByDay.get(activeWaTask.task_date) ?? [];
        return dayList.some((t) => t.id === activeWaTask.id) ? dayList : [activeWaTask, ...dayList];
      })()
    : [];

  return (
    <div className="space-y-2">
      <div className="sticky top-0 z-30 space-y-1.5 bg-background/95 pb-1 backdrop-blur-xs">
        <div className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2 shadow-xs ${fullscreen ? "lg:ps-24" : ""}`}>
          <div className="flex flex-wrap items-center gap-1.5">
            <h1 className="me-1 text-base font-extrabold text-foreground">לוח תפעול ושיבוץ</h1>
            <span
              title={liveConnected ? "מסונכרן חי אוטומטית בין כל המחשבים ומסך הטאץ׳" : "מתחבר לסנכרון חי…"}
              className={`me-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                liveConnected ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900"
              }`}
            >
              <span className={`size-1.5 rounded-full ${liveConnected ? "bg-emerald-600" : "animate-pulse bg-amber-500"}`} />
              {liveConnected ? "חי" : "מסנכרן"}
            </span>

            {viewMode === "four_days" ? (
              <Button type="button" variant="outline" size="icon" className="size-8" onClick={() => setWeekStart((d) => addDays(d, -4))} title="4 ימים אחורה" aria-label="4 ימים אחורה">
                <ChevronsRight className="size-4" />
              </Button>
            ) : null}
            <Button type="button" variant="outline" size="icon" className="size-8" onClick={() => setWeekStart((d) => addDays(d, viewMode === "four_days" ? -1 : -7))} title={viewMode === "four_days" ? "יום אחד אחורה" : "שבוע קודם"} aria-label={viewMode === "four_days" ? "יום קודם" : "שבוע קודם"}>
              <ChevronRight className="size-4" />
            </Button>
            <Button type="button" variant="outline" size="sm" className="h-8 px-2.5 text-xs" onClick={() => {
              const now = new Date();
              now.setHours(0, 0, 0, 0);
              const isMobileViewport = typeof window !== "undefined" && window.matchMedia("(max-width: 1023px)").matches;
              setWeekStart(viewMode === "four_days" || isMobileViewport ? now : startOfWeekSunday(now));
              setSelectedDay(todayISO());
            }}>
              היום
            </Button>
            <Button type="button" variant="outline" size="icon" className="size-8" onClick={() => setWeekStart((d) => addDays(d, viewMode === "four_days" ? 1 : 7))} title={viewMode === "four_days" ? "יום אחד קדימה" : "שבוע הבא"} aria-label={viewMode === "four_days" ? "יום הבא" : "שבוע הבא"}>
              <ChevronLeft className="size-4" />
            </Button>
            {viewMode === "four_days" ? (
              <Button type="button" variant="outline" size="icon" className="size-8" onClick={() => setWeekStart((d) => addDays(d, 4))} title="4 ימים קדימה" aria-label="4 ימים קדימה">
                <ChevronsLeft className="size-4" />
              </Button>
            ) : null}
            <span className="px-1 text-xs font-semibold text-muted-foreground" dir="ltr">
              {dateShort(boardDays[0])} – {dateShort(boardDays[boardDays.length - 1])}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
              <button type="button" onClick={() => switchViewMode("four_days")} className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${viewMode === "four_days" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                4 ימים
              </button>
              <button type="button" onClick={() => switchViewMode("week")} className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${viewMode === "week" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                תצוגת שבוע
              </button>
              <button type="button" onClick={() => switchViewMode("two_weeks")} className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${viewMode === "two_weeks" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                תצוגת שבועיים
              </button>
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={handleManualRefresh}
              title="רענון מיידי של הנתונים (גם במסך מלא)"
            >
              <RefreshCw className={`size-3.5 ${backgroundSyncing ? "animate-spin" : ""}`} />
              רענן
            </Button>

            <Button type="button" variant="outline" size="sm" className="hidden h-8 text-xs lg:inline-flex" onClick={toggleFullscreen}>
              {fullscreen ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
              {fullscreen ? "הצג תפריט" : "מסך מלא"}
            </Button>

            <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={() => setBankOpen((v) => !v)}>
              {bankOpen ? <PanelLeftClose className="size-3.5" /> : <PanelLeftOpen className="size-3.5" />}
              בנק אירועים ({bankEvents.length})
            </Button>

            {canEditBoard ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 border-emerald-300 bg-emerald-50/85 text-xs font-extrabold text-emerald-900 hover:bg-emerald-100"
                onClick={() => {
                  if (!selectedDayTasks.length) {
                    toast.info("אין משימות משובצות ביום הנבחר — לחץ על וואטסאפ בכרטיס של כל משימה בלוח");
                    return;
                  }
                  openTaskWaDialog(selectedDayTasks[0]);
                }}
                title="שליחת סידור עבודה אוטומטית בוואטסאפ לכל משימה בנפרד"
              >
                <MessageCircle className="size-3.5 text-emerald-700" /> סידור לפי משימה ({selectedDayTasks.length})
              </Button>
            ) : null}

            {canEditBoard ? (
              <Button type="button" size="sm" className="h-8 bg-emerald-600 text-xs text-white hover:bg-emerald-700" onClick={() => setWaDialogOpen(true)}>
                <MessageCircle className="size-3.5" /> שלח סידור יומי ({weekdayShort(selectedDay)} {dateShort(selectedDay).slice(0, 5)})
              </Button>
            ) : null}

            {canEditBoard ? (
              <Button type="button" size="sm" className="h-8 text-xs" onClick={() => openNewTask(selectedDay)}>
                <Plus className="size-3.5" /> משימה חדשה
              </Button>
            ) : null}
          </div>
        </div>

        <div className="space-y-1.5 rounded-xl border border-border bg-card px-2.5 py-1.5 shadow-xs lg:px-3 lg:py-2">
          <div className="flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden lg:flex-wrap lg:overflow-visible lg:pb-0">
            <span className="shrink-0 text-[10.5px] font-bold text-muted-foreground lg:text-[11px]">רכבים ({weekdayShort(selectedDay)} {dateShort(selectedDay).slice(0, 5)}):</span>
            {vehicles.map((v) => {
              const vTasks = selectedDayTasks.filter((t) => t.vehicle_id === v.id || (t.extra_vehicle_ids ?? []).includes(v.id));
              const busy = vTasks.length > 0;
              const summary = vTasks.map((t) => `${taskDisplayTitle(t, eventsMap)}${t.warehouse_time ? ` (${timeShort(t.warehouse_time)})` : ""}`).join(" · ");
              return (
                <span key={v.id} title={busy ? summary : "פנוי בחצר"} className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold lg:px-2.5 lg:text-[11px] ${vTasks.length > 1 ? "bg-amber-100 text-amber-900 ring-1 ring-amber-300" : busy ? "bg-orange-100 text-orange-900" : "bg-emerald-100 text-emerald-900"}`}>
                  <Truck className="size-3" />
                  {v.name} — {busy ? `${vTasks.length > 1 ? `${vTasks.length} סבבים` : "בשטח"}` : "פנוי"}
                </span>
              );
            })}
          </div>

          <div className="flex flex-nowrap items-center gap-1 overflow-x-auto border-t border-border/60 pt-1 pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden lg:flex-wrap lg:overflow-visible lg:pt-1.5 lg:pb-0">
            <span className="shrink-0 text-[10.5px] font-bold text-muted-foreground lg:text-[11px]" title="לחץ על שם עובד לצפייה בכל השיבוצים והשעות שלו">צוות ({activeCrew.length}):</span>
            {activeCrew.map((m) => {
              const sName = shortNameOf(m.id);
              const mUnavail = selectedDayUnavail.find((u) => u.crew_member_id === m.id);
              const mTasks = selectedDayTasks.filter((t) => (crewByTask.get(t.id) ?? []).some((c) => c.crew_member_id === m.id));
              const tip = mUnavail
                ? `${m.full_name} — לא זמין: ${mUnavail.reason || "חופש/אילוץ"}${!mUnavail.all_day ? ` (${timeShort(mUnavail.from_time)}–${timeShort(mUnavail.to_time)})` : ""} (לחץ לפירוט)`
                : mTasks.length
                  ? `${m.full_name} — ${mTasks.map((t) => `${formatTaskTypesLabel(getTaskTypes(t))}: ${taskDisplayTitle(t, eventsMap)}`).join(" | ")} (לחץ לפירוט)`
                  : `${m.full_name} — פנוי לשיבוץ (לחץ לפירוט השבוע)`;
              return (
                <button
                  key={m.id} type="button" title={tip} onClick={() => setInspectMember(m)}
                  className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold transition-all hover:ring-2 hover:ring-primary/40 lg:px-2.5 lg:text-[11px] ${mUnavail ? "bg-red-100 text-red-900 line-through decoration-red-500/70" : mTasks.length ? "bg-orange-100 text-orange-900" : "bg-emerald-100 text-emerald-900"}`}
                >
                  <span>{sName}</span>
                  {mUnavail ? (
                    <span className="no-underline text-[9.5px] font-bold lg:text-[10px]">({mUnavail.reason || "חסום"})</span>
                  ) : mTasks.length > 0 ? (
                    <span className="no-underline text-[9.5px] font-extrabold lg:text-[10px]">×{mTasks.length}</span>
                  ) : null}
                </button>
              );
            })}
            {canEditBoard ? (
              <button type="button" onClick={() => { setUnavailMemberId(null); setUnavailOpen(true); }} className="ms-auto inline-flex shrink-0 items-center gap-1 rounded-md border border-border px-2 py-0.5 text-[10.5px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground lg:text-[11px]">
                <Ban className="size-3 text-red-600" /> + אילוץ
              </button>
            ) : null}
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-2.5 xl:flex-row">
        <div className="min-w-0 flex-1 space-y-2.5">
          <div className="flex flex-row gap-2 overflow-x-auto pb-1.5 snap-x snap-mandatory [scrollbar-width:none] [&::-webkit-scrollbar]:hidden lg:hidden">
            {mobileOrderedDays.map((d) => {
              const dKey = dateKey(d);
              const isToday = dKey === todayISO();
              const isSelected = dKey === selectedDay;
              const isHighlighted = dKey === highlightEventDate;
              const dayTasks = tasksByDay.get(dKey) ?? [];
              const dayGroups = groupDayTasksByEvent(dayTasks, dKey);

              return (
                <div
                  key={`mob-${dKey}`}
                  onClick={() => setSelectedDay(dKey)}
                  className={`flex max-h-[74vh] min-h-[280px] w-[calc(50%-0.25rem)] min-w-[162px] shrink-0 snap-start flex-col overflow-hidden rounded-xl border bg-card transition-colors ${
                    isHighlighted
                      ? "border-indigo-500 ring-2 ring-indigo-400/50"
                      : isSelected
                        ? "border-primary ring-1 ring-primary/30"
                        : "border-border"
                  }`}
                >
                  <div
                    className={`flex shrink-0 items-center justify-between gap-1 border-b px-2 py-1.5 ${
                      isToday ? "bg-primary/10" : "bg-muted/35"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-1">
                      <span className="truncate text-[11.5px] font-extrabold text-foreground">
                        {weekdayShort(dKey)}
                      </span>
                      <span className="num shrink-0 text-[10.5px] font-semibold text-muted-foreground">
                        {dateShort(dKey).slice(0, 5)}
                      </span>
                      {isToday ? (
                        <span className="shrink-0 rounded bg-emerald-600 px-1 py-0.2 text-[9px] font-extrabold text-white">
                          היום
                        </span>
                      ) : null}
                      {dayTasks.length > 0 ? (
                        <span className="shrink-0 rounded-full bg-background px-1 text-[9.5px] font-bold text-muted-foreground">
                          {dayTasks.length}
                        </span>
                      ) : null}
                    </div>
                    {canEditBoard ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openNewTask(dKey);
                        }}
                        className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-background hover:text-primary"
                        title="הוסף משימה ליום זה"
                      >
                        <Plus className="size-3.5" />
                      </button>
                    ) : null}
                  </div>

                  <div className="flex-1 space-y-1.5 overflow-y-auto p-1 text-[11px]">
                    {dayGroups.length > 0 ? (
                      dayGroups.map((group) => renderUnifiedGroupCard(group))
                    ) : (
                      <p className="py-8 text-center text-[11px] text-muted-foreground">
                        אין משימות
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {(viewMode === "two_weeks" ? [boardDays.slice(0, 7), boardDays.slice(7, 14)] : [boardDays]).map((weekSlice, rowIdx) => {
            const { colKeys, laneCells, singleGroupsByCol } = buildSliceLayout(weekSlice);
            const hasOverflowSingles = singleGroupsByCol.some((groups) => groups.length > 0);
            const totalGridRows = laneCells.length + 2;

            return (
              <Fragment key={rowIdx}>
                <div
                  style={{
                    gridTemplateRows:
                      laneCells.length > 0
                        ? `auto repeat(${laneCells.length}, auto) 1fr`
                        : "auto 1fr",
                  }}
                  className={`hidden lg:grid ${
                    viewMode === "four_days" ? "lg:grid-cols-4 gap-x-2" : "lg:grid-cols-7 gap-x-2"
                  } gap-y-1.5`}
                >
                  {colKeys.map((dKey, colIdx) => {
                    const isSelected = dKey === selectedDay;
                    const isHighlighted = dKey === highlightEventDate;
                    return (
                      <div
                        key={`bg-${dKey}`}
                        style={{ gridColumn: colIdx + 1, gridRow: `1 / span ${totalGridRows}` }}
                        onClick={() => setSelectedDay(dKey)}
                        className={`min-h-[260px] rounded-xl border bg-card transition-colors ${
                          isHighlighted
                            ? "border-indigo-500 ring-2 ring-indigo-400/50"
                            : isSelected
                              ? "border-primary ring-1 ring-primary/30"
                              : "border-border"
                        }`}
                      />
                    );
                  })}

                  {colKeys.map((dKey, colIdx) => {
                    const isToday = dKey === todayISO();
                    const dayTasks = tasksByDay.get(dKey) ?? [];
                    return (
                      <div
                        key={`hdr-${dKey}`}
                        style={{ gridColumn: colIdx + 1, gridRow: 1 }}
                        onClick={() => setSelectedDay(dKey)}
                        className={`z-10 flex min-w-0 items-center justify-between rounded-t-xl border-b px-2 py-1.5 ${
                          isToday ? "bg-primary/10" : "bg-muted/35"
                        }`}
                      >
                        <div className="flex items-center gap-1">
                          <span className="text-xs font-extrabold text-foreground">{weekdayShort(dKey)}</span>
                          <span className="num text-[11px] font-semibold text-muted-foreground">{dateShort(dKey).slice(0, 5)}</span>
                          {dayTasks.length > 0 ? (
                            <span className="rounded-full bg-background px-1.5 text-[10px] font-bold text-muted-foreground">
                              {dayTasks.length}
                            </span>
                          ) : null}
                        </div>
                        {canEditBoard ? (
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); openNewTask(dKey); }}
                            className="rounded p-0.5 text-muted-foreground hover:bg-background hover:text-primary"
                            title="הוסף משימה ליום זה"
                            aria-label={`הוספת משימה ליום ${dateShort(dKey)}`}
                          >
                            <Plus className="size-3.5" />
                          </button>
                        ) : null}
                      </div>
                    );
                  })}

                  {laneCells.map((rowCells, laneIdx) =>
                    rowCells.map((cell, colIdx) => {
                      const dKey = colKeys[colIdx];
                      if (!cell) return null;

                      if (cell.kind === "bridge") {
                        const activeHover = hoveredEventId === cell.eventId;
                        return (
                          <div
                            key={`bridge-${laneIdx}-${dKey}`}
                            style={{ gridColumn: colIdx + 1, gridRow: laneIdx + 2 }}
                            onMouseEnter={() => setHoveredEventId(cell.eventId)}
                            onMouseLeave={() => setHoveredEventId(null)}
                            onClick={() => setSelectedDay(dKey)}
                            className="relative z-10 flex min-w-0 items-center px-1.5 py-1"
                          >
                            <div
                              title={`המשך: ${cell.title}`}
                              className={`flex w-full min-w-0 items-center justify-center gap-1 rounded-lg border border-dashed px-2 py-1.5 text-[10px] font-bold transition-opacity ${
                                activeHover ? "opacity-95" : "opacity-55"
                              } ${cell.palette.bridgeLine}`}
                            >
                              <span className="truncate">המשך: {cell.title}</span>
                              <ArrowLeft className="size-3 shrink-0" />
                            </div>
                          </div>
                        );
                      }

                      if (cell.kind === "single") {
                        return (
                          <div
                            key={`single-lane-${laneIdx}-${dKey}`}
                            style={{ gridColumn: colIdx + 1, gridRow: laneIdx + 2 }}
                            onClick={() => setSelectedDay(dKey)}
                            className="relative z-10 flex min-w-0 flex-col px-1 py-0.5"
                          >
                            {renderUnifiedGroupCard(cell.group)}
                          </div>
                        );
                      }

                      const activeHover = Boolean(cell.group.eventId && hoveredEventId === cell.group.eventId);
                      return (
                        <div
                          key={`lane-${laneIdx}-${dKey}`}
                          style={{ gridColumn: colIdx + 1, gridRow: laneIdx + 2 }}
                          onClick={() => setSelectedDay(dKey)}
                          className="relative z-10 flex min-w-0 flex-col px-1 py-0.5"
                        >
                          {renderUnifiedGroupCard(cell.group, {
                            palette: cell.palette,
                            daySeq: cell.daySeq,
                            totalSpanDays: cell.totalSpanDays,
                            stretchHeight: true,
                          })}

                          {cell.showLeftArrow ? (
                            <div
                              aria-hidden="true"
                              title="ממשיך ברצף ליום הבא"
                              className={`pointer-events-none absolute -left-4 top-1/2 z-30 flex size-6 -translate-y-1/2 items-center justify-center rounded-full border shadow-xs backdrop-blur-[1px] transition-all ${
                                activeHover ? "scale-110 opacity-95" : "opacity-60"
                              } ${cell.palette.arrowPill}`}
                            >
                              <ArrowLeft className="size-3.5 stroke-[2.7]" />
                            </div>
                          ) : null}
                        </div>
                      );
                    }),
                  )}

                  {colKeys.map((dKey, colIdx) => {
                    const singles = singleGroupsByCol[colIdx];
                    if (!hasOverflowSingles && laneCells.length > 0) {
                      return (
                        <div
                          key={`singles-${dKey}`}
                          style={{ gridColumn: colIdx + 1, gridRow: laneCells.length + 2 }}
                          onClick={() => setSelectedDay(dKey)}
                          className="z-10 min-w-0 pb-1"
                        />
                      );
                    }
                    return (
                      <div
                        key={`singles-${dKey}`}
                        style={{ gridColumn: colIdx + 1, gridRow: laneCells.length + 2 }}
                        onClick={() => setSelectedDay(dKey)}
                        className="z-10 min-w-0 space-y-1.5 px-1 pt-0.5 pb-1.5"
                      >
                        {singles.map((group) => renderUnifiedGroupCard(group))}
                      </div>
                    );
                  })}
                </div>
              </Fragment>
            );
          })}
        </div>

        {bankOpen ? (
          <aside className="w-full shrink-0 rounded-xl border border-border bg-card p-2.5 shadow-xs xl:w-80">
            <div className="mb-2 flex items-center justify-between gap-1 border-b-2 border-border pb-2 xl:mb-2.5">
              <div>
                <h2 className="text-xs font-extrabold text-foreground">בנק אירועים מהמשרד</h2>
                <p className="text-[10px] text-muted-foreground">לחיצה מדגישה את היום בלוח ופותחת שיבוץ</p>
              </div>
              <button
                type="button"
                onClick={() => setOnlyUnscheduled((v) => !v)}
                className={`rounded-md px-2 py-0.5 text-[10px] font-bold transition-colors ${
                  onlyUnscheduled ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"
                }`}
              >
                {onlyUnscheduled ? "רק לא משובצים" : "הכל"}
              </button>
            </div>

            {!bankEvents.length ? (
              <p className="py-6 text-center text-xs text-muted-foreground">אין אירועים בטווח זה.</p>
            ) : (
              <div className="flex flex-row gap-2.5 overflow-x-auto pb-1.5 snap-x snap-mandatory xl:block xl:max-h-[72vh] xl:space-y-3 xl:overflow-x-visible xl:overflow-y-auto xl:pb-0 xl:pe-0.5 xl:snap-none">
                {Array.from(bankByDate.entries()).map(([dayDate, evList], dayIdx) => {
                  const isDayToday = dayDate === todayISO();
                  const isDaySelected = dayDate === selectedDay;
                  const dayHeaderTone = isDayToday
                    ? "border-emerald-700 bg-emerald-700 text-white shadow-sm"
                    : isDaySelected
                      ? "border-indigo-700 bg-indigo-900 text-white shadow-sm"
                      : "border-slate-700 bg-slate-800 text-white shadow-xs";

                  return (
                    <div
                      key={dayDate}
                      className={`flex shrink-0 flex-row gap-2 xl:block xl:space-y-1.5 ${dayIdx > 0 ? "xl:mt-3.5 xl:border-t-2 xl:border-slate-300 xl:pt-3" : ""}`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedDay(dayDate);
                          setHighlightEventDate(dayDate);
                        }}
                        className={`flex w-28 shrink-0 cursor-pointer flex-col justify-between rounded-lg border px-2 py-1.5 text-start transition-colors snap-start xl:sticky xl:top-0 xl:z-10 xl:w-full xl:flex-row xl:items-center xl:px-2.5 ${dayHeaderTone}`}
                      >
                        <div className="flex flex-col gap-0.5 xl:flex-row xl:items-center xl:gap-1.5">
                          <span className="text-[11px] font-black tracking-wide xl:text-xs">
                            {weekdayShort(dayDate)} · {dateShort(dayDate).slice(0, 5)}
                          </span>
                          {isDayToday ? (
                            <span className="w-fit rounded bg-white/25 px-1.5 py-0.2 text-[9.5px] font-extrabold text-white">
                              היום
                            </span>
                          ) : null}
                        </div>
                        <span className="mt-1 w-fit rounded-full bg-white/20 px-1.5 py-0.5 text-[10px] font-extrabold text-white xl:mt-0 xl:px-2 xl:text-[10.5px]">
                          {evList.length === 1 ? "אירוע 1" : `${evList.length} אירועים`}
                        </span>
                      </button>

                      {evList.map((ev) => {
                        const evTasks = tasksByEvent.get(ev.id) ?? [];
                        const allScheduledTypes = new Set(evTasks.flatMap((t) => getTaskTypes(t)));
                        const hasSetup = allScheduledTypes.has("setup");
                        const hasOp = allScheduledTypes.has("operation");
                        const hasTd = allScheduledTypes.has("teardown") || allScheduledTypes.has("rollover");
                        const multiDay = ev.end_date && ev.end_date > (ev.start_date ?? ev.event_date);
                        const clName = ev.client_id ? clientsMap.get(ev.client_id)?.trim() || null : null;
                        const evTitle = ev.title?.trim() || "";
                        const primaryClientName = clName || evTitle || "ללא שם לקוח";
                        const showSecondaryTitle = Boolean(clName && evTitle && !sameDisplayName(clName, evTitle));

                        return (
                          <div
                            key={ev.id}
                            onMouseEnter={() => { setHighlightEventDate(ev.event_date); setHoveredEventId(ev.id); }}
                            onMouseLeave={() => { setHighlightEventDate(null); setHoveredEventId(null); }}
                            onClick={() => { setHighlightEventDate(ev.event_date); setSelectedDay(ev.event_date); }}
                            className="w-[74vw] max-w-[290px] shrink-0 snap-start rounded-lg border border-border/90 bg-background p-2.5 shadow-2xs transition-all hover:border-primary/70 hover:shadow-xs xl:w-full xl:max-w-none xl:shrink"
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="num rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-800">
                                {weekdayShort(ev.event_date)} {dateShort(ev.event_date).slice(0, 5)}
                                {ev.start_time ? ` · ${timeShort(ev.start_time)}` : ""}
                                {multiDay ? ` עד ${dateShort(ev.end_date).slice(0, 5)}` : ""}
                              </span>
                              <div className="flex items-center gap-1">
                                {canEditBoard ? (
                                  <button
                                    type="button"
                                    onClick={(e) => { e.stopPropagation(); setEqChangeEvent({ id: ev.id, title: ev.title }); }}
                                    className="text-muted-foreground hover:text-indigo-600"
                                    title="עדכון / שינוי ציוד לאירוע (+/-)"
                                  >
                                    <PackagePlus className="size-3.5" />
                                  </button>
                                ) : null}
                                <Link
                                  to="/events/$id/crew-sheet"
                                  params={{ id: ev.id }}
                                  onClick={(e) => e.stopPropagation()}
                                  className="text-muted-foreground hover:text-primary"
                                  title="דוח אירוע"
                                >
                                  <FileText className="size-3.5" />
                                </Link>
                              </div>
                            </div>

                            <div className="mt-1.5 flex items-center gap-1.5 rounded-md border border-indigo-200/90 bg-indigo-50/90 px-2 py-1">
                              <span className="shrink-0 text-[10px] font-bold text-indigo-700">לקוח:</span>
                              <p className="truncate text-[13px] leading-snug font-black text-indigo-950" title={primaryClientName}>
                                {primaryClientName}
                              </p>
                            </div>

                            {showSecondaryTitle ? (
                              <p className="mt-1 truncate text-xs font-bold text-foreground" title={evTitle}>
                                {evTitle}
                              </p>
                            ) : null}

                            <p className="mt-0.5 truncate text-[11px] font-semibold text-muted-foreground">
                              {ev.venue?.trim() ? `📍 ${ev.venue.trim()}` : "ללא מיקום"}
                            </p>

                            <div className="mt-2 flex items-center justify-between gap-1">
                              <div className="flex items-center gap-1 text-[10px]">
                                <span className={`rounded px-1.5 py-0.2 font-bold ${hasSetup ? "bg-emerald-100 text-emerald-800" : "bg-muted text-muted-foreground"}`}>הקמה</span>
                                <span className={`rounded px-1.5 py-0.2 font-bold ${hasOp ? "bg-emerald-100 text-emerald-800" : "bg-muted text-muted-foreground"}`}>הפעלה</span>
                                <span className={`rounded px-1.5 py-0.2 font-bold ${hasTd ? "bg-emerald-100 text-emerald-800" : "bg-muted text-muted-foreground"}`}>פירוק</span>
                              </div>
                              {canEditBoard ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-6 px-2 text-[10px] font-bold"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openNewTask(selectedDay || ev.event_date, ev, !hasSetup ? "setup" : !hasOp ? "operation" : "teardown");
                                  }}
                                >
                                  <Plus className="size-3" /> שבץ ל-{dateShort(selectedDay).slice(0, 5)}
                                </Button>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            )}
          </aside>
        ) : null}
      </div>

      {editorOpen && typeof document !== "undefined"
        ? createPortal(
            <div className="fixed inset-0 z-50 flex h-[100dvh] items-end justify-center sm:items-center sm:p-2.5 lg:p-4">
              <div
                className="absolute inset-0 bg-black/40 backdrop-blur-[2px]"
                onClick={() => {
                  if (!saving) {
                    setPendingSwitch(null);
                    setEditorOpen(false);
                  }
                }}
                aria-hidden="true"
              />

              <div
                role="dialog"
                aria-modal="true"
                aria-label={!canEditBoard ? "פרטי משימת תפעול" : form.id ? "עריכת משימת תפעול ושיבוץ" : "משימת תפעול חדשה בלוח"}
                className="relative z-10 flex max-h-[95dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-border bg-card shadow-2xl sm:max-w-7xl sm:rounded-2xl"
              >
                <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-4 py-2.5 sm:px-5">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                    <h2 className="text-base font-extrabold text-foreground">
                      {!canEditBoard ? "פרטי משימת תפעול" : form.id ? "עריכת משימת תפעול ושיבוץ" : "משימת תפעול חדשה בלוח"}
                    </h2>
                    <span className="hidden text-[11px] text-muted-foreground md:inline">
                      לחיצה על עובד או רכב בשורה העליונה משבצת מיד · לחיצה על משימה בטבלה הימנית עוברת לעריכה שלה
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      setPendingSwitch(null);
                      setEditorOpen(false);
                    }}
                    aria-label="סגירה"
                    className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <X className="size-4" />
                  </button>
                </div>

                <TaskTopResourcesBar
                  form={form}
                  dayTasks={modalDayTasks}
                  dayUnavail={modalDayUnavail}
                  activeCrew={activeCrew}
                  shortNameOf={shortNameOf}
                  crewByTask={crewByTask}
                  vehicles={vehicles}
                  eventsMap={eventsMap}
                  canEdit={canEditBoard}
                  onToggleCrewMember={(memberId) => toggleCrewMemberInForm(memberId)}
                  onTogglePrimaryVehicle={(vid) =>
                    setForm((c) => ({
                      ...c,
                      vehicle_id: c.vehicle_id === vid ? "" : vid,
                      extra_vehicle_ids: c.extra_vehicle_ids.filter((x) => x !== vid),
                    }))
                  }
                  onToggleExtraVehicle={(vid) =>
                    setForm((c) => ({
                      ...c,
                      extra_vehicle_ids: c.extra_vehicle_ids.includes(vid)
                        ? c.extra_vehicle_ids.filter((x) => x !== vid)
                        : [...c.extra_vehicle_ids, vid],
                    }))
                  }
                />

                <div className="grid shrink-0 grid-cols-2 gap-1 border-b border-border bg-muted/40 p-1.5 lg:hidden">
                  <button
                    type="button"
                    onClick={() => setMobileModalPane("form")}
                    className={`rounded-lg py-1.5 text-xs font-bold transition-colors ${
                      mobileModalPane === "form" ? "bg-card text-foreground shadow-2xs" : "text-muted-foreground"
                    }`}
                  >
                    פרטי משימה ושיבוץ
                  </button>
                  <button
                    type="button"
                    onClick={() => setMobileModalPane("day")}
                    className={`rounded-lg py-1.5 text-xs font-bold transition-colors ${
                      mobileModalPane === "day" ? "bg-card text-foreground shadow-2xs" : "text-muted-foreground"
                    }`}
                  >
                    טבלת משימות היום ({modalDayTasks.filter((t) => t.id !== form.id).length + 1})
                  </button>
                </div>

                {pendingSwitch ? (
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-950">
                    <span className="font-bold">
                      בוצעו שינויים במשימה הנוכחית שטרם נשמרו — איך תרצה לעבור למשימה שבחרת?
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        className="h-7 px-2.5 text-xs"
                        disabled={saving}
                        onClick={() => void saveTask(pendingSwitch)}
                      >
                        {saving ? "שומר…" : "שמור שינויים ועבור"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 bg-white px-2.5 text-xs"
                        disabled={saving}
                        onClick={executePendingSwitchWithoutSave}
                      >
                        עבור ללא שמירה
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs"
                        disabled={saving}
                        onClick={() => setPendingSwitch(null)}
                      >
                        ביטול
                      </Button>
                    </div>
                  </div>
                ) : null}

                <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-12">
                  <aside
                    className={`${
                      mobileModalPane === "day" ? "flex" : "hidden"
                    } min-h-0 flex-col border-border bg-card lg:col-span-5 lg:flex lg:border-e`}
                  >
                    <TaskDayOverviewPanel
                      form={form}
                      dayTasks={modalDayTasks}
                      crewMap={crewMap}
                      shortNameOf={shortNameOf}
                      crewByTask={crewByTask}
                      vehicleMap={vehicleMap}
                      eventsMap={eventsMap}
                      clientsMap={clientsMap}
                      canEdit={canEditBoard}
                      onShiftDate={(delta) => setForm((c) => ({ ...c, task_date: shiftIsoDate(modalDayDate, delta) }))}
                      onSelectOtherTask={(otherTask) => requestSwitchInModal({ kind: "edit", task: otherTask })}
                      onCreateNewOnDay={() => requestSwitchInModal({ kind: "new", dayDate: modalDayDate })}
                    />
                  </aside>

                  <div
                    className={`${
                      mobileModalPane === "form" ? "block" : "hidden"
                    } min-h-0 overflow-y-auto p-4 sm:p-5 lg:col-span-7 lg:block`}
                  >
                    <fieldset disabled={!canEditBoard} className="space-y-3.5">
                      <div>
                        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-bold text-muted-foreground">
                            סוגי פעולה במשימה:{" "}
                            <strong className="text-foreground">{formatTaskTypesLabel(form.task_types)}</strong>
                          </p>
                          {canEditBoard ? (
                            <div className="flex flex-wrap items-center gap-1">
                              <button
                                type="button"
                                onClick={() => applyTaskTypesPreset(["setup", "operation", "teardown"])}
                                className="rounded-md border border-border bg-muted/50 px-2 py-0.5 text-[11px] font-bold text-foreground hover:bg-muted"
                              >
                                הקמה + הפעלה + פירוק
                              </button>
                              <button
                                type="button"
                                onClick={() => applyTaskTypesPreset(["setup", "operation"])}
                                className="rounded-md border border-border bg-muted/50 px-2 py-0.5 text-[11px] font-bold text-foreground hover:bg-muted"
                              >
                                הקמה + הפעלה
                              </button>
                              <button
                                type="button"
                                onClick={() => applyTaskTypesPreset(["operation", "teardown"])}
                                className="rounded-md border border-border bg-muted/50 px-2 py-0.5 text-[11px] font-bold text-foreground hover:bg-muted"
                              >
                                הפעלה + פירוק
                              </button>
                            </div>
                          ) : null}
                        </div>

                        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
                          {TASK_TYPE_ORDER.map((typeKey) => {
                            const m = TASK_TYPE_META[typeKey];
                            const active = form.task_types.includes(typeKey);
                            return (
                              <button
                                key={typeKey}
                                type="button"
                                onClick={() => toggleTaskTypeInForm(typeKey)}
                                className={`rounded-lg border px-2.5 py-1.5 text-sm font-black transition-all ${
                                  active
                                    ? `${m.strongBadge} ring-2 ring-primary/35 shadow-xs`
                                    : "border-border bg-background text-muted-foreground hover:bg-muted"
                                }`}
                              >
                                {active ? "✓ " : ""}{m.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="שיוך לאירוע מהמשרד" htmlFor="task-event">
                          <Select id="task-event" value={form.event_id} onChange={(e) => {
                            const ev = eventsMap.get(e.target.value);
                            setForm((c) => ({
                              ...c, event_id: e.target.value,
                              warehouse_time: c.warehouse_time || ev?.warehouse_time?.slice(0, 5) || "",
                              start_time: c.start_time || ev?.start_time?.slice(0, 5) || "",
                              end_time: c.end_time || ev?.end_time?.slice(0, 5) || "",
                            }));
                          }}>
                            <option value="">— משימה עצמאית ללא אירוע —</option>
                            {allEvents.slice().sort((a, b) => b.event_date.localeCompare(a.event_date)).map((ev) => (
                              <option key={ev.id} value={ev.id}>{dateShort(ev.event_date)} · {ev.title} {ev.venue ? `(${ev.venue})` : ""}</option>
                            ))}
                          </Select>
                        </Field>
                        <Field label="תאריך ביצוע המשימה בלוח *" htmlFor="task-date">
                          <Input id="task-date" type="date" value={form.task_date} onChange={(e) => setForm((c) => ({ ...c, task_date: e.target.value }))} className="h-9" />
                        </Field>
                      </div>

                      {form.task_types.includes("rollover") ? (
                        <Field label="גלגול ציוד לאירוע יעד (של לקוח/יום אחר)" htmlFor="task-rollover-target">
                          <Select id="task-rollover-target" value={form.rollover_to_event_id} onChange={(e) => setForm((c) => ({ ...c, rollover_to_event_id: e.target.value }))}>
                            <option value="">בחר אירוע יעד שאליו הציוד מתגלגל…</option>
                            {allEvents.slice().sort((a, b) => b.event_date.localeCompare(a.event_date)).map((ev) => (
                              <option key={ev.id} value={ev.id}>{dateShort(ev.event_date)} · {ev.title} {ev.venue ? `(${ev.venue})` : ""}</option>
                            ))}
                          </Select>
                        </Field>
                      ) : null}

                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="תת-מיקום / זירה ספציפית" htmlFor="task-subloc">
                          <Input id="task-subloc" value={form.sub_location} onChange={(e) => setForm((c) => ({ ...c, sub_location: e.target.value }))} placeholder="לדוגמה: חוף ביאנקיני / אולם המלך דוד" className="h-9" />
                        </Field>
                        <Field label="כותרת חלופית (אם אין אירוע או לשם מקוצר)" htmlFor="task-title">
                          <Input id="task-title" value={form.title_override} onChange={(e) => setForm((c) => ({ ...c, title_override: e.target.value }))} placeholder="לדוגמה: סבב פירוקים צפון" className="h-9" />
                        </Field>
                      </div>

                      <div className="grid grid-cols-3 gap-2.5">
                        <Field label="הגעה למחסן" htmlFor="task-wh-time">
                          <Input id="task-wh-time" type="time" value={form.warehouse_time} onChange={(e) => setForm((c) => ({ ...c, warehouse_time: e.target.value }))} className="h-9" />
                        </Field>
                        <Field label="תחילת עבודה/אירוע" htmlFor="task-start-time">
                          <Input id="task-start-time" type="time" value={form.start_time} onChange={(e) => setForm((c) => ({ ...c, start_time: e.target.value }))} className="h-9" />
                        </Field>
                        <Field label="סיום משוער" htmlFor="task-end-time">
                          <Input id="task-end-time" type="time" value={form.end_time} onChange={(e) => setForm((c) => ({ ...c, end_time: e.target.value }))} className="h-9" />
                        </Field>
                      </div>

                      <div className="rounded-xl border border-border bg-muted/20 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-bold text-foreground">
                            הגדרת תפקידים והסעות לצוות במשימה ({form.crew.length} נבחרו)
                          </p>
                          {form.vehicle_id ? (
                            <span className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-2 py-0.5 text-[11px] font-bold text-primary">
                              <Truck className="size-3" />
                              {[
                                vehicleMap.get(form.vehicle_id)?.name,
                                ...form.extra_vehicle_ids.map((vid) => vehicleMap.get(vid)?.name),
                              ]
                                .filter(Boolean)
                                .join(" + ")}
                            </span>
                          ) : null}
                        </div>

                        {form.crew.length === 0 ? (
                          <p className="mt-1.5 text-xs text-muted-foreground">
                            לחץ על שמות העובדים הפנויים בסרגל העליון כדי לשבץ אותם למשימה זו ולהגדיר להם תפקיד או רכב אישי.
                          </p>
                        ) : (
                          <div className="mt-2.5 space-y-2">
                            {form.crew.map((row) => {
                              const member = crewMap.get(row.crew_member_id);
                              if (!member) return null;
                              const otherCarDrivers = personalCarDriversInForm.filter((d) => d.crew_member_id !== row.crew_member_id);
                              return (
                                <div key={row.crew_member_id} className="rounded-lg border border-border bg-background p-2.5">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex items-center gap-1.5">
                                      <span className="text-sm font-bold text-foreground">
                                        {row.task_roles.some((r) => r.includes("ראש צוות")) ? <Crown className="me-1 inline size-3.5 text-amber-500" /> : null}
                                        {member.full_name}
                                      </span>
                                      {canEditBoard ? (
                                        <button
                                          type="button"
                                          onClick={() => toggleCrewMemberInForm(row.crew_member_id)}
                                          title="הסר מהמשימה"
                                          className="rounded px-1.5 py-0.2 text-[10.5px] font-semibold text-muted-foreground hover:bg-rose-50 hover:text-rose-700"
                                        >
                                          הסר ✕
                                        </button>
                                      ) : null}
                                    </div>
                                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-50/70 px-2 py-0.5 text-xs font-semibold text-indigo-900">
                                      <Checkbox
                                        checked={row.uses_personal_car}
                                        disabled={!canEditBoard}
                                        onCheckedChange={(val) => patchCrewRow(row.crew_member_id, { uses_personal_car: val, rides_with_member_id: val ? "" : row.rides_with_member_id })}
                                        label={`רכב אישי ל${member.full_name}`}
                                      />
                                      <Car className="size-3.5" /> יוצא עם רכב אישי (דיווח ק״מ בשעון)
                                    </label>
                                  </div>

                                  <div className="mt-1.5 flex flex-wrap gap-1">
                                    {TASK_ROLE_OPTIONS.map((roleOpt) => {
                                      const on = row.task_roles.includes(roleOpt);
                                      return (
                                        <button key={roleOpt} type="button" onClick={() => toggleCrewRole(row.crew_member_id, roleOpt)} className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition-colors ${on ? "border-indigo-600 bg-indigo-600 text-white" : "border-border bg-muted/40 text-muted-foreground hover:text-foreground"}`}>
                                          {roleOpt}
                                        </button>
                                      );
                                    })}
                                  </div>

                                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                                    {!row.uses_personal_car && (otherCarDrivers.length > 0 || form.extra_vehicle_ids.length > 0) ? (
                                      <select
                                        value={row.rides_with_member_id ? `member:${row.rides_with_member_id}` : row.assigned_vehicle_id ? `veh:${row.assigned_vehicle_id}` : ""}
                                        onChange={(e) => {
                                          const val = e.target.value;
                                          if (val.startsWith("member:")) patchCrewRow(row.crew_member_id, { rides_with_member_id: val.slice(7), assigned_vehicle_id: "" });
                                          else if (val.startsWith("veh:")) patchCrewRow(row.crew_member_id, { assigned_vehicle_id: val.slice(4), rides_with_member_id: "" });
                                          else patchCrewRow(row.crew_member_id, { assigned_vehicle_id: "", rides_with_member_id: "" });
                                        }}
                                        className="h-8 rounded-md border border-border bg-background px-2 text-xs"
                                      >
                                        <option value="">נוסע ברכב הראשי ({form.vehicle_id ? vehicleMap.get(form.vehicle_id)?.name : "ברירת מחדל"})</option>
                                        {form.extra_vehicle_ids.map((vid) => <option key={vid} value={`veh:${vid}`}>נוסע ב-{vehicleMap.get(vid)?.name}</option>)}
                                        {otherCarDrivers.map((d) => <option key={d.crew_member_id} value={`member:${d.crew_member_id}`}>נוסע עם {crewMap.get(d.crew_member_id)?.full_name} (ברכבו האישי)</option>)}
                                      </select>
                                    ) : null}

                                    <Input value={row.personal_note} onChange={(e) => patchCrewRow(row.crew_member_id, { personal_note: e.target.value })} placeholder={`דגש אישי ל-${member.full_name} (אופציונלי)`} className="h-8 text-xs" />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="שינויי ציוד / השלמות / תצורת גלגול" htmlFor="task-eq-notes">
                          <Textarea id="task-eq-notes" value={form.equipment_notes} onChange={(e) => setForm((c) => ({ ...c, equipment_notes: e.target.value }))} placeholder="לדוגמה: הלדים נשארים באולם — לשנות מ-5x4 ל-2 מסכי צד 4x2.5 ולהביא פרוססור שני" rows={2} className="min-h-16 text-xs" />
                        </Field>
                        <Field label="הערות תפעול כלליות למשימה" htmlFor="task-ops-notes">
                          <Textarea id="task-ops-notes" value={form.ops_notes} onChange={(e) => setForm((c) => ({ ...c, ops_notes: e.target.value }))} placeholder="לדוגמה: פריקה מהשער הדרומי, לתאם כניסה עם הקב״ט" rows={2} className="min-h-16 text-xs" />
                        </Field>
                      </div>
                    </fieldset>
                  </div>
                </div>

                <div className="shrink-0 border-t border-border bg-muted/40 px-4 pt-2.5 pb-[calc(0.75rem_+_env(safe-area-inset-bottom))] sm:px-5 sm:pb-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {form.id && canEditBoard ? (
                        <Button type="button" variant="ghost" className="text-red-700 hover:bg-red-50" onClick={() => {
                          const target = tasks.find((t) => t.id === form.id) ?? null;
                          setPendingSwitch(null);
                          setEditorOpen(false);
                          setDeleteTarget(target);
                        }}>
                          <Trash2 className="size-4" /> מחיקת משימה
                        </Button>
                      ) : null}
                      {form.event_id ? (
                        <Button asChild variant="outline">
                          <Link to="/events/$id/crew-sheet" params={{ id: form.event_id }}>
                            <FileText className="size-4 text-indigo-600" /> פתח דוח אירוע
                          </Link>
                        </Button>
                      ) : null}
                      {form.event_id && canEditBoard ? (
                        <Button type="button" variant="outline" onClick={() => {
                          const ev = eventsMap.get(form.event_id);
                          setEqChangeEvent({ id: form.event_id, title: ev?.title ?? "אירוע" });
                        }}>
                          <PackagePlus className="size-4 text-indigo-600" /> עדכון מפרט ציוד (+/-)
                        </Button>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                          setPendingSwitch(null);
                          setEditorOpen(false);
                        }}
                        disabled={saving}
                      >
                        {canEditBoard ? "ביטול" : "סגירה"}
                      </Button>
                      {canEditBoard ? (
                        <Button
                          type="button"
                          variant="outline"
                          className="border-emerald-300 bg-emerald-50 font-extrabold text-emerald-900 hover:bg-emerald-100"
                          onClick={handleOpenWaFromModal}
                          disabled={saving}
                          title="שליחת סידור עבודה אוטומטית בוואטסאפ למשימה זו בלבד"
                        >
                          <MessageCircle className="size-4 text-emerald-700" />
                          {!form.id || isFormDirty ? "שמור ושלח סידור למשימה" : "שלח סידור למשימה"}
                        </Button>
                      ) : null}
                      {canEditBoard ? (
                        <Button type="button" onClick={() => void saveTask(null)} disabled={saving}>
                          {saving ? "שומר…" : "שמירת שיבוץ"}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}

      <SingleTaskWhatsappDialog
        task={activeWaTask}
        crewRows={activeWaCrew}
        sameDayTasks={activeWaDayTasks}
        crewByTask={crewByTask}
        eventsMap={eventsMap}
        clientsMap={clientsMap}
        crewMap={crewMap}
        profiles={profileList}
        vehicleMap={vehicleMap}
        onSelectTask={(nextTask) => {
          setTaskWaFallback(null);
          setTaskWaTargetId(nextTask.id);
        }}
        onEditTask={(targetTask) => {
          setTaskWaTargetId(null);
          setTaskWaFallback(null);
          openEditTask(targetTask);
        }}
        onClose={() => {
          setTaskWaTargetId(null);
          setTaskWaFallback(null);
        }}
        onRefresh={refreshAll}
        onMarkedSent={(assignmentIds, sent) => {
          if (taskWaFallback && activeWaTask && taskWaFallback.task.id === activeWaTask.id) {
            const stamp = sent ? new Date().toISOString() : null;
            setTaskWaFallback((prev) =>
              prev
                ? {
                    ...prev,
                    crew: prev.crew.map((r) =>
                      assignmentIds.includes(r.id) ? { ...r, whatsapp_sent_at: stamp } : r,
                    ),
                  }
                : null,
            );
          }
          refreshAll();
        }}
      />

      <DailyWhatsappDialog
        open={waDialogOpen} onOpenChange={setWaDialogOpen} dayDate={selectedDay} dayTasks={selectedDayTasks}
        crewByTask={crewByTask} eventsMap={eventsMap} crewMap={crewMap} vehicleMap={vehicleMap} onMarkedSent={refreshAll}
      />

      <CrewMemberScheduleDialog
        member={inspectMember}
        shortName={inspectMember ? shortNameOf(inspectMember.id) : ""}
        selectedDay={selectedDay}
        boardRangeLabel={`${dateShort(boardDays[0])} – ${dateShort(boardDays[boardDays.length - 1])}`}
        boardDayKeys={boardDays.map((d) => dateKey(d))}
        tasks={tasks} crewByTask={crewByTask} unavailability={unavail}
        eventsMap={eventsMap} crewMap={crewMap} vehicleMap={vehicleMap}
        canEdit={canEditBoard} onClose={() => setInspectMember(null)}
        onSelectEditTask={(task) => openEditTask(task)}
        onOpenAddUnavail={(mId) => { setUnavailMemberId(mId); setUnavailOpen(true); }}
        onRefresh={refreshAll}
      />

      <UnavailabilityDialog
        open={unavailOpen} onOpenChange={setUnavailOpen} crewMembers={activeCrew}
        initialMemberId={unavailMemberId} defaultDate={selectedDay} userId={user?.id} onSaved={refreshAll}
      />

      <EquipmentChangeDialog
        open={!!eqChangeEvent} onOpenChange={(v) => { if (!v) setEqChangeEvent(null); }}
        eventId={eqChangeEvent?.id ?? null} eventTitle={eqChangeEvent?.title}
        source="warehouse" userId={user?.id} userName={profile?.full_name} onSaved={refreshAll}
      />

      <ConfirmDialog
        open={!!deleteTarget} onOpenChange={(v) => { if (!v) setDeleteTarget(null); }}
        title="למחוק את משימת התפעול?"
        description="המשימה תוסר מלוח התפעול בלבד. האירוע המקורי ביומן המשרד אינו נפגע."
        confirmLabel="מחק משימה" onConfirm={confirmDeleteTask}
      />
    </div>
  );
}

function SingleTaskWhatsappDialog({
  task,
  crewRows,
  sameDayTasks,
  crewByTask,
  eventsMap,
  clientsMap,
  crewMap,
  profiles,
  vehicleMap,
  onSelectTask,
  onEditTask,
  onClose,
  onRefresh,
  onMarkedSent,
}: {
  task: DispatchTask | null;
  crewRows: DispatchTaskCrew[];
  sameDayTasks: DispatchTask[];
  crewByTask: Map<string, DispatchTaskCrew[]>;
  eventsMap: Map<string, EventRow>;
  clientsMap: Map<string, string>;
  crewMap: Map<string, CrewMember>;
  profiles: Profile[];
  vehicleMap: Map<string, CompanyVehicle>;
  onSelectTask: (t: DispatchTask) => void;
  onEditTask: (t: DispatchTask) => void;
  onClose: () => void;
  onRefresh: () => void;
  onMarkedSent: (assignmentIds: string[], sent: boolean) => void;
}) {
  const [apiStatus, setApiStatus] = useState<WhatsappApiStatus>({
    loading: false,
    configured: false,
    authorized: false,
    state: "idle",
    message: "",
  });
  const [mode, setMode] = useState<"personal" | "consolidated">("personal");
  const [summaryKind, setSummaryKind] = useState<"full" | "short_dispatch">("short_dispatch");
  const [sendShortNoticeOnDispatch, setSendShortNoticeOnDispatch] = useState(false);
  const [shortNoticeTargets, setShortNoticeTargets] = useState<NoticeTarget[]>([]);
  const [shortNoticePickerId, setShortNoticePickerId] = useState("");
  const [manualTargetInput, setManualTargetInput] = useState("");
  const [expandedMemberId, setExpandedMemberId] = useState<string | null>(null);
  const [customWorkerTexts, setCustomWorkerTexts] = useState<Record<string, string>>({});
  const [consolidatedText, setConsolidatedText] = useState("");
  const [consolidatedPhone, setConsolidatedPhone] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [sendingRowId, setSendingRowId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [sendingConsolidated, setSendingConsolidated] = useState(false);
  const [markingBusy, setMarkingBusy] = useState(false);
  const [localSentStamps, setLocalSentStamps] = useState<Record<string, string | null>>({});
  const [queuedRowIds, setQueuedRowIds] = useState<Record<string, boolean>>({});
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});

  const origin = typeof window !== "undefined" ? window.location.origin : "https://www.nsmm.work";

  const checkApiStatus = useCallback(async () => {
    setApiStatus((s) => ({ ...s, loading: true }));
    try {
      const token = await resolveWhatsappAuthToken();
      const headers: Record<string, string> = { accept: "application/json" };
      if (token) headers.authorization = `Bearer ${token}`;
      const res = await fetch("/api/whatsapp/status", { method: "GET", headers, credentials: "include" });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        setApiStatus({
          loading: false,
          configured: Boolean(data.configured),
          authorized: Boolean(data.authorized),
          state: String(data.state || ""),
          message: String(data.message || ""),
        });
      } else {
        setApiStatus({
          loading: false,
          configured: false,
          authorized: false,
          state: "error",
          message: data?.message || "לא הצלחנו לבדוק את חיבור ה-API",
        });
      }
    } catch {
      setApiStatus({
        loading: false,
        configured: false,
        authorized: false,
        state: "error",
        message: "לא הצלחנו להגיע לשרת הוואטסאפ",
      });
    }
  }, []);

  useEffect(() => {
    if (task) {
      void checkApiStatus();
    }
  }, [Boolean(task), checkApiStatus]);

  const effectiveCrewMapForTask = useMemo(() => {
    const next = new Map(crewByTask);
    if (task) next.set(task.id, crewRows);
    return next;
  }, [crewByTask, task, crewRows]);

  const sortedCrewRows = useMemo(() => {
    return [...crewRows].sort((a, b) => {
      const aLead = a.task_roles?.some((r) => r.includes("ראש צוות")) ? 1 : 0;
      const bLead = b.task_roles?.some((r) => r.includes("ראש צוות")) ? 1 : 0;
      if (bLead !== aLead) return bLead - aLead;
      const aName = crewMap.get(a.crew_member_id)?.full_name ?? "";
      const bName = crewMap.get(b.crew_member_id)?.full_name ?? "";
      return aName.localeCompare(bName, "he");
    });
  }, [crewRows, crewMap]);

  const companyContacts = useMemo<NoticeTarget[]>(() => {
    const byPhone = new Map<string, NoticeTarget>();
    const assignedIds = new Set(sortedCrewRows.map((r) => r.crew_member_id));

    for (const p of profiles) {
      const phoneRaw = (p as Profile & { phone?: string | null }).phone || "";
      const clean = normalizeWaPhone(phoneRaw);
      if (!clean) continue;
      const mgr = isManagerProfile(p);
      byPhone.set(clean, {
        id: `mgr:${p.id}`,
        name: p.full_name || "מנהל",
        phone: phoneRaw,
        isManager: mgr,
      });
    }

    for (const [id, m] of crewMap.entries()) {
      const clean = normalizeWaPhone(m.phone);
      if (!clean || m.no_smartphone) continue;
      const existing = byPhone.get(clean);
      byPhone.set(clean, {
        id,
        name: m.full_name,
        phone: m.phone || "",
        isManager: existing?.isManager ?? false,
      });
    }

    return Array.from(byPhone.values()).sort((a, b) => {
      if (Boolean(a.isManager) !== Boolean(b.isManager)) return a.isManager ? -1 : 1;
      const aAssigned = assignedIds.has(a.id) ? 0 : 1;
      const bAssigned = assignedIds.has(b.id) ? 0 : 1;
      if (aAssigned !== bAssigned) return aAssigned - bAssigned;
      return a.name.localeCompare(b.name, "he");
    });
  }, [profiles, crewMap, sortedCrewRows]);

  const defaultConsolidatedMessage = useMemo(() => {
    if (!task) return "";
    return buildConsolidatedTaskWhatsappMessage({
      task,
      crewRows: sortedCrewRows,
      eventsMap,
      clientsMap,
      crewMap,
      vehicleMap,
      origin,
    });
  }, [task, sortedCrewRows, eventsMap, clientsMap, crewMap, vehicleMap, origin]);

  const shortDispatchMessage = useMemo(() => {
    if (!task) return "";
    return buildShortDispatchNoticeMessage({
      task,
      crewRows: sortedCrewRows,
      eventsMap,
      crewMap,
    });
  }, [task, sortedCrewRows, eventsMap, crewMap]);

  const leadRow = useMemo(
    () =>
      sortedCrewRows.find((r) => {
        const m = crewMap.get(r.crew_member_id);
        return !m?.no_smartphone && r.task_roles?.some((role) => role.includes("ראש צוות"));
      }) ??
      sortedCrewRows.find((r) => !crewMap.get(r.crew_member_id)?.no_smartphone) ??
      sortedCrewRows[0] ??
      null,
    [sortedCrewRows, crewMap],
  );
  const leadMember = leadRow ? crewMap.get(leadRow.crew_member_id) ?? null : null;

  useEffect(() => {
    const defaultTargets = resolveDefaultNoticeRecipients(crewMap, profiles);
    setExpandedMemberId(null);
    setCustomWorkerTexts({});
    setSummaryKind("short_dispatch");
    setSendShortNoticeOnDispatch(false);
    setShortNoticeTargets(defaultTargets);
    setShortNoticePickerId("");
    setManualTargetInput("");
    setConsolidatedText(shortDispatchMessage || defaultConsolidatedMessage);
    setConsolidatedPhone(leadMember?.phone ?? defaultTargets[0]?.phone ?? "");
    setCopiedKey(null);
    setLocalSentStamps({});
    setQueuedRowIds({});
    setRowErrors({});
  }, [task?.id, shortDispatchMessage, defaultConsolidatedMessage, leadMember?.phone, crewMap, profiles]);

  const hasActiveQueuedRows = useMemo(
    () =>
      sortedCrewRows.some(
        (r) => queuedRowIds[r.id] && !r.whatsapp_sent_at && !localSentStamps[r.id],
      ),
    [sortedCrewRows, queuedRowIds, localSentStamps],
  );

  useEffect(() => {
    if (!task || !hasActiveQueuedRows) return;
    const timer = setInterval(() => {
      onRefresh();
      void checkApiStatus();
    }, 6000);
    return () => clearInterval(timer);
  }, [task, hasActiveQueuedRows, onRefresh, checkApiStatus]);

  if (!task) return null;

  const currentTask: DispatchTask = task;
  const isAnySending = Boolean(sendingRowId || bulkBusy || sendingConsolidated || markingBusy);

  function effectiveSentAt(row: DispatchTaskCrew): string | null {
    if (row.whatsapp_sent_at) return row.whatsapp_sent_at;
    if (Object.prototype.hasOwnProperty.call(localSentStamps, row.id)) {
      return localSentStamps[row.id] ?? null;
    }
    return null;
  }

  function switchSummaryKind(nextKind: "full" | "short_dispatch") {
    setSummaryKind(nextKind);
    setConsolidatedText(nextKind === "short_dispatch" ? shortDispatchMessage : defaultConsolidatedMessage);
  }

  function addCompanyContactToShortNotice(contactId: string) {
    const found = companyContacts.find((c) => c.id === contactId);
    if (!found) return;
    const norm = normalizeWaPhone(found.phone);
    if (!norm) return;
    setShortNoticeTargets((prev) =>
      prev.some((t) => normalizeWaPhone(t.phone) === norm)
        ? prev
        : [...prev, { id: found.id, name: found.name, phone: found.phone, isManager: found.isManager }],
    );
    setShortNoticePickerId("");
  }

  function addManualShortNoticeTarget() {
    const raw = manualTargetInput.trim();
    const norm = normalizeWaPhone(raw);
    if (!norm) {
      toast.error("הזן מספר טלפון תקין או בחר משתמש מהמאגר");
      return;
    }
    setShortNoticeTargets((prev) =>
      prev.some((t) => normalizeWaPhone(t.phone) === norm)
        ? prev
        : [...prev, { id: "", name: raw, phone: raw }],
    );
    setManualTargetInput("");
  }

  function removeShortNoticeTarget(phone: string) {
    const norm = normalizeWaPhone(phone);
    setShortNoticeTargets((prev) => prev.filter((t) => normalizeWaPhone(t.phone) !== norm));
  }

  const taskTitle = taskDisplayTitle(currentTask, eventsMap);
  const taskTypesLabel = formatTaskTypesLabel(getTaskTypes(currentTask));
  const scheduleStr = formatTaskScheduleHeader(currentTask);

  const sendableRows = sortedCrewRows.filter((r) => {
    const m = crewMap.get(r.crew_member_id);
    return Boolean(normalizeWaPhone(m?.phone)) && !m?.no_smartphone;
  });
  const offlineCount = sortedCrewRows.filter((r) => Boolean(crewMap.get(r.crew_member_id)?.no_smartphone)).length;
  const sentCount = sendableRows.filter((r) => Boolean(effectiveSentAt(r))).length;
  const unsentSendableRows = sendableRows.filter((r) => !effectiveSentAt(r) && !queuedRowIds[r.id]);

  function getWorkerMessage(member: CrewMember): string {
    if (customWorkerTexts[member.id] !== undefined) {
      return customWorkerTexts[member.id];
    }
    return buildWorkerDayWhatsappMessage({
      member,
      dayDate: currentTask.task_date,
      tasks: [currentTask],
      crewByTask: effectiveCrewMapForTask,
      eventsMap,
      crewMap,
      vehicleMap,
      origin,
    });
  }

  async function persistSentFlag(assignmentIds: string[], sent: boolean) {
    const cleanIds = assignmentIds.filter(Boolean);
    if (!cleanIds.length) return;
    setMarkingBusy(true);
    const stamp = sent ? new Date().toISOString() : null;
    setLocalSentStamps((prev) => {
      const next = { ...prev };
      for (const id of cleanIds) next[id] = stamp;
      return next;
    });
    if (!sent) {
      setQueuedRowIds({});
    }
    const { error } = await db
      .from("dispatch_task_crew")
      .update({ whatsapp_sent_at: stamp })
      .in("id", cleanIds);
    setMarkingBusy(false);
    if (error) {
      toast.error("לא הצלחנו לעדכן את סימון השליחה במסד הנתונים");
      return;
    }
    onMarkedSent(cleanIds, sent);
  }

  async function handleSendPersonalAuto(row: DispatchTaskCrew, member: CrewMember) {
    const waPhone = normalizeWaPhone(member.phone);
    if (!waPhone) {
      toast.error(`ל-${member.full_name} אין מספר טלפון תקין בכרטיס העובד`);
      return;
    }
    if (member.no_smartphone) {
      toast.info(`${member.full_name} מסומן כטלפון כשר / ללא וואטסאפ`);
      return;
    }

    setSendingRowId(row.id);
    setRowErrors((prev) => {
      const copy = { ...prev };
      delete copy[row.id];
      return copy;
    });

    const msg = getWorkerMessage(member);
    const res = await sendTaskWhatsappBulkViaServer([
      {
        member_id: member.id,
        member_name: member.full_name,
        phone: waPhone,
        message: msg,
        task_ids: [currentTask.id],
      },
    ]);
    setSendingRowId(null);

    if (!res.ok) {
      const errMsg = res.errorMessage || "שליחה נכשלה";
      setRowErrors((prev) => ({ ...prev, [row.id]: errMsg }));
      toast.error(`שליחה ל-${member.full_name} נכשלה: ${errMsg}`);
      return;
    }

    const itemRes = res.results[0];
    if (res.sentCount === 0 || (itemRes && !itemRes.ok)) {
      const errMsg = itemRes?.error || "השליחה נכשלה מול Green-API";
      setRowErrors((prev) => ({ ...prev, [row.id]: errMsg }));
      toast.error(`שליחה ל-${member.full_name} נכשלה: ${errMsg}`);
      return;
    }

    const nowStamp = new Date().toISOString();
    setLocalSentStamps((prev) => ({ ...prev, [row.id]: nowStamp }));
    toast.success(`סידור המשימה נשלח אוטומטית בוואטסאפ ל-${member.full_name}`);
    onMarkedSent([row.id], true);
  }

  async function handleSendAllTaskCrewAuto(onlyUnsent: boolean) {
    const targets = onlyUnsent ? unsentSendableRows : sendableRows;
    if (!targets.length) {
      toast.info("אין אנשי צוות עם וואטסאפ פעיל לשליחה במשימה זו");
      return;
    }

    const recipientsPayload: BulkRecipientPayload[] = [];
    const rowIdByMemberId = new Map<string, string>();

    for (const row of targets) {
      const member = crewMap.get(row.crew_member_id);
      const waPhone = normalizeWaPhone(member?.phone);
      if (!member || !waPhone || member.no_smartphone) continue;
      rowIdByMemberId.set(member.id, row.id);
      recipientsPayload.push({
        member_id: member.id,
        member_name: member.full_name,
        phone: waPhone,
        message: getWorkerMessage(member),
        task_ids: [currentTask.id],
      });
    }

    if (!recipientsPayload.length) return;

    setBulkBusy(true);
    setRowErrors({});
    const res = await sendTaskWhatsappBulkViaServer(recipientsPayload);
    setBulkBusy(false);

    if (!res.ok) {
      toast.error(res.errorMessage || "השליחה האוטומטית נכשלה");
      return;
    }

    const nextErrors: Record<string, string> = {};
    const succeededRowIds: string[] = [];
    for (const r of res.results) {
      const rId = rowIdByMemberId.get(r.member_id);
      if (!rId) continue;
      if (r.ok) {
        succeededRowIds.push(rId);
      } else if (r.error) {
        nextErrors[rId] = r.error;
      }
    }
    if (Object.keys(nextErrors).length > 0) {
      setRowErrors(nextErrors);
    }

    if (res.queued) {
      setQueuedRowIds((prev) => {
        const next = { ...prev };
        for (const rId of succeededRowIds) next[rId] = true;
        return next;
      });
      toast.success(
        `${res.sentCount} הודעות למשימה נכנסו לתור שליחה בטוח ברקע (יגיעו לצוות בהדרגה בדקות הקרובות)`,
      );
      void checkApiStatus();
    } else if (res.sentCount > 0 && res.failedCount === 0) {
      const nowStamp = new Date().toISOString();
      setLocalSentStamps((prev) => {
        const next = { ...prev };
        for (const rId of succeededRowIds) next[rId] = nowStamp;
        return next;
      });
      toast.success(`סידור המשימה נשלח אוטומטית ל-${res.sentCount} אנשי צוות!`);
      onMarkedSent(succeededRowIds, true);
    } else if (res.sentCount > 0 && res.failedCount > 0) {
      toast.warning(`נשלחו ${res.sentCount} הודעות, ו-${res.failedCount} נכשלו`);
      onRefresh();
    } else {
      toast.error("אף הודעה לא נשלחה — בדוק את חיבור ה-Green-API ומספרי הטלפון");
    }
  }

  async function handleSendShortNoticeManual() {
    const validTargets = shortNoticeTargets
      .map((t) => ({ ...t, normPhone: normalizeWaPhone(t.phone) }))
      .filter((t): t is NoticeTarget & { normPhone: string } => Boolean(t.normPhone));

    if (!validTargets.length) {
      toast.error("בחר מנהל או עובד מהמאגר או הוסף מספר טלפון לשליחת ההודעה הקצרה");
      return;
    }

    setSendingConsolidated(true);
    const res = await sendTaskWhatsappBulkViaServer(
      validTargets.map((t) => ({
        member_id: t.id,
        member_name: t.name,
        phone: t.normPhone,
        message: shortDispatchMessage,
        task_ids: [currentTask.id],
      })),
    );
    setSendingConsolidated(false);
    if (!res.ok || res.sentCount === 0) {
      toast.error(res.errorMessage || "שליחת ההודעה הקצרה נכשלה");
      return;
    }
    toast.success(`ההודעה הקצרה על השיבוץ נשלחה ל-${res.sentCount} נמענים`);
  }

  async function handleOpenManualExternal(row: DispatchTaskCrew | null, phone: string | null | undefined, text: string) {
    const cleanPhone = normalizeWaPhone(phone);
    const url = cleanPhone
      ? `https://wa.me/${cleanPhone}?text=${encodeURIComponent(text)}`
      : `https://wa.me/?text=${encodeURIComponent(text)}`;
    window.open(url, "_blank", "noopener,noreferrer");
    if (row && cleanPhone) {
      await persistSentFlag([row.id], true);
    }
  }

  async function handleCopyText(key: string, text: string, successToast: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast.success(successToast);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
    } catch {
      toast.error("לא הצלחנו להעתיק ללוח");
    }
  }

  async function handleSendConsolidatedAuto() {
    const cleanPhone = normalizeWaPhone(consolidatedPhone);
    if (!cleanPhone) {
      toast.error("נא להזין או לבחור מספר טלפון תקין לשליחה אוטומטית");
      return;
    }

    const matchedRow = sortedCrewRows.find((r) => {
      const m = crewMap.get(r.crew_member_id);
      return normalizeWaPhone(m?.phone) === cleanPhone;
    });
    const matchedMember = matchedRow ? crewMap.get(matchedRow.crew_member_id) : null;

    setSendingConsolidated(true);
    const res = await sendTaskWhatsappBulkViaServer([
      {
        member_id: matchedMember?.id ?? "",
        member_name: matchedMember?.full_name ?? "נמען מרוכז",
        phone: cleanPhone,
        message: consolidatedText,
        task_ids: matchedMember ? [currentTask.id] : [],
      },
    ]);
    setSendingConsolidated(false);

    if (!res.ok) {
      toast.error(res.errorMessage || "השליחה האוטומטית נכשלה");
      return;
    }

    const itemRes = res.results[0];
    if (res.sentCount === 0 || (itemRes && !itemRes.ok)) {
      toast.error(`השליחה האוטומטית נכשלה: ${itemRes?.error || "שגיאת Green-API"}`);
      return;
    }

    toast.success(
      matchedMember
        ? `סידור המשימה המרוכז נשלח אוטומטית ל-${matchedMember.full_name}`
        : "סידור המשימה המרוכז נשלח אוטומטית בוואטסאפ",
    );

    if (matchedRow) {
      const nowStamp = new Date().toISOString();
      setLocalSentStamps((prev) => ({ ...prev, [matchedRow.id]: nowStamp }));
      onMarkedSent([matchedRow.id], true);
    }
  }

  return (
    <Dialog
      open={Boolean(task)}
      onOpenChange={(v) => {
        if (!v && !isAnySending) onClose();
      }}
      title={`שליחת סידור למשימה — ${taskTitle}`}
      description={`${weekdayShort(currentTask.task_date)} ${dateShort(currentTask.task_date)} · ${taskTypesLabel}${scheduleStr ? ` · ${scheduleStr}` : ""}`}
      size="lg"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isAnySending}
              onClick={() => onEditTask(currentTask)}
            >
              <Pencil className="size-3.5" /> עריכת משימה וצוות
            </Button>
            {sortedCrewRows.length > 0 && sentCount > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={isAnySending}
                onClick={() => void persistSentFlag(sortedCrewRows.map((r) => r.id), false)}
                title="איפוס סימוני נשלח למשימה זו"
              >
                <RotateCcw className="size-3.5" /> אפס סימוני שליחה
              </Button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" disabled={isAnySending} onClick={onClose}>
              סגירה
            </Button>
          </div>
        </div>
      }
    >
      <div className="max-h-[72vh] space-y-3 overflow-y-auto pe-1">
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 ${
            apiStatus.authorized
              ? "border-emerald-300 bg-emerald-50/65"
              : "border-amber-200 bg-amber-50/60"
          }`}
        >
          <div className="flex items-center gap-2 text-xs">
            <span
              className={`size-2.5 shrink-0 rounded-full ${
                apiStatus.loading
                  ? "animate-pulse bg-slate-400"
                  : apiStatus.authorized
                    ? "bg-emerald-600"
                    : "bg-amber-500"
              }`}
            />
            <span className="font-bold text-foreground">
              {apiStatus.loading
                ? "בודק חיבור לוואטסאפ המשרדי…"
                : apiStatus.message || "סטטוס חיבור לא ידוע"}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              onRefresh();
              void checkApiStatus();
            }}
            disabled={apiStatus.loading || isAnySending}
            className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-semibold text-foreground hover:bg-muted"
          >
            <RefreshCw className={`size-3 ${apiStatus.loading ? "animate-spin" : ""}`} /> רענן חיבור
          </button>
        </div>

        {sameDayTasks.length > 1 ? (
          <div className="rounded-xl border border-border bg-muted/30 p-2">
            <p className="mb-1.5 text-[11px] font-bold text-muted-foreground">
              משימות ביום {weekdayShort(currentTask.task_date)} {dateShort(currentTask.task_date).slice(0, 5)} (בחר משימה לשליחה נפרדת):
            </p>
            <div className="flex flex-wrap gap-1.5">
              {sameDayTasks.map((tItem, idx) => {
                const isActive = tItem.id === currentTask.id;
                const tCrewRaw = tItem.id === currentTask.id ? sortedCrewRows : crewByTask.get(tItem.id) ?? [];
                const tCrewEligible = tCrewRaw.filter((c) => !crewMap.get(c.crew_member_id)?.no_smartphone);
                const tTarget = tCrewEligible.length > 0 ? tCrewEligible : tCrewRaw;
                const tSent =
                  tItem.id === currentTask.id
                    ? sentCount
                    : tTarget.filter((c) => Boolean(c.whatsapp_sent_at)).length;
                const tAllSent = tTarget.length > 0 && tSent === tTarget.length;
                const tSched = formatTaskScheduleHeader(tItem);
                return (
                  <button
                    key={tItem.id}
                    type="button"
                    disabled={isAnySending}
                    onClick={() => onSelectTask(tItem)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-bold transition-all ${
                      isActive
                        ? "border-emerald-600 bg-emerald-600 text-white shadow-xs"
                        : "border-border bg-card text-foreground hover:border-emerald-400 hover:bg-emerald-50/50"
                    }`}
                  >
                    <span>
                      {idx + 1}. {formatTaskTypesLabel(getTaskTypes(tItem))} · {taskDisplayTitle(tItem, eventsMap)}
                    </span>
                    {tSched ? <span className="num text-[10.5px] opacity-85">({tSched})</span> : null}
                    {tAllSent ? (
                      <span
                        className={`rounded px-1 text-[10px] font-black ${
                          isActive ? "bg-white/25 text-white" : "bg-emerald-100 text-emerald-800"
                        }`}
                      >
                        ✓
                      </span>
                    ) : tTarget.length > 0 ? (
                      <span
                        className={`num rounded px-1 text-[10px] font-bold ${
                          isActive ? "bg-white/20 text-white" : "bg-muted text-muted-foreground"
                        }`}
                      >
                        {tSent}/{tTarget.length}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        <div className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-muted/45 p-1">
          <button
            type="button"
            disabled={isAnySending}
            onClick={() => setMode("personal")}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-extrabold transition-all ${
              mode === "personal"
                ? "bg-card text-emerald-900 shadow-xs ring-1 ring-emerald-300"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <MessageCircle className="size-3.5 text-emerald-600" />
            שליחה אוטומטית לצוות המשימה ({sentCount}/{sendableRows.length})
          </button>
          <button
            type="button"
            disabled={isAnySending}
            onClick={() => setMode("consolidated")}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-extrabold transition-all ${
              mode === "consolidated"
                ? "bg-card text-indigo-950 shadow-xs ring-1 ring-indigo-300"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Users className="size-3.5 text-indigo-600" />
            הודעה מרוכזת למשימה (ר״צ / קבוצה)
          </button>
        </div>

        {mode === "personal" ? (
          sortedCrewRows.length === 0 ? (
            <div className="rounded-xl border border-dashed border-amber-300 bg-amber-50/60 p-6 text-center">
              <p className="text-sm font-bold text-amber-950">טרם שובצו אנשי צוות למשימה זו</p>
              <p className="mt-1 text-xs text-amber-800">
                ניתן לשבץ עובדים למשימה או לעבור ללשונית ״הודעה מרוכזת למשימה״.
              </p>
              <Button
                type="button"
                size="sm"
                className="mt-3"
                onClick={() => onEditTask(currentTask)}
              >
                <Plus className="size-3.5" /> שבץ צוות למשימה
              </Button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {sendableRows.length > 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2">
                  <div className="text-xs">
                    <span className="font-extrabold text-emerald-950">
                      שליחה אוטומטית למשימה זו בלבד דרך הוואטסאפ המשרדי
                    </span>
                    <p className="text-[11px] text-emerald-800">
                      נשלחו {sentCount} מתוך {sendableRows.length} עובדים עם וואטסאפ
                      {offlineCount > 0 ? ` · ${offlineCount} ללא וואטסאפ (תזכורת לראש צוות)` : ""}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {unsentSendableRows.length > 0 ? (
                      <Button
                        type="button"
                        size="sm"
                        disabled={isAnySending || !apiStatus.authorized}
                        className="h-8 bg-emerald-600 text-xs font-extrabold text-white hover:bg-emerald-700"
                        onClick={() => void handleSendAllTaskCrewAuto(true)}
                      >
                        {bulkBusy ? (
                          <>
                            <Loader2 className="size-3.5 animate-spin" />
                            שולח…
                          </>
                        ) : (
                          <>
                            <Send className="size-3.5" />
                            {sentCount > 0
                              ? `שלח אוטומטית למי שטרם נשלח (${unsentSendableRows.length})`
                              : `שלח אוטומטית לכל צוות המשימה (${unsentSendableRows.length})`}
                          </>
                        )}
                      </Button>
                    ) : null}

                    {unsentSendableRows.length < sendableRows.length ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isAnySending || !apiStatus.authorized}
                        className="h-8 border-emerald-300 bg-white text-xs font-bold text-emerald-900 hover:bg-emerald-100"
                        onClick={() => void handleSendAllTaskCrewAuto(false)}
                      >
                        {bulkBusy ? (
                          <>
                            <Loader2 className="size-3.5 animate-spin" />
                            שולח…
                          </>
                        ) : (
                          <>
                            <Send className="size-3.5" />
                            שלח שוב לכולם ({sendableRows.length})
                          </>
                        )}
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {sortedCrewRows.map((row) => {
                const member = crewMap.get(row.crew_member_id);
                if (!member) return null;
                const phone = normalizeWaPhone(member.phone);
                const noWhatsapp = Boolean(member.no_smartphone);
                const canReceiveWa = Boolean(phone) && !noWhatsapp;
                const isLead = row.task_roles?.some((r) => r.includes("ראש צוות"));
                const rowSentStamp = effectiveSentAt(row);
                const isSent = Boolean(rowSentStamp);
                const isQueued = Boolean(queuedRowIds[row.id]) && !isSent;
                const rowError = rowErrors[row.id];
                const isExpanded = expandedMemberId === member.id;
                const isRowSending = sendingRowId === row.id;
                const msgText = getWorkerMessage(member);

                return (
                  <div
                    key={row.id}
                    className={`rounded-xl border p-3 transition-colors ${
                      noWhatsapp
                        ? "border-amber-200 bg-amber-50/35"
                        : rowError
                          ? "border-red-300 bg-red-50/35"
                          : isSent
                            ? "border-emerald-200 bg-emerald-50/35"
                            : isQueued
                              ? "border-sky-200 bg-sky-50/35"
                              : "border-border bg-card"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-extrabold text-foreground">
                            {isLead ? <Crown className="me-1 inline size-3.5 text-amber-500" /> : null}
                            {member.full_name}
                          </span>
                          {row.task_roles?.map((role) => (
                            <span
                              key={role}
                              className="rounded-full bg-indigo-50 px-2 py-0.2 text-[10.5px] font-bold text-indigo-900 ring-1 ring-indigo-200/80"
                            >
                              {role}
                            </span>
                          ))}
                          {row.uses_personal_car ? (
                            <span className="rounded-full bg-sky-50 px-2 py-0.2 text-[10.5px] font-bold text-sky-900 ring-1 ring-sky-200">
                              🚗 רכב אישי
                            </span>
                          ) : null}
                          {noWhatsapp ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.2 text-[10px] font-bold text-amber-950">
                              <PhoneOff className="size-3" /> טלפון כשר / ללא וואטסאפ (מתוזכר לראש צוות)
                            </span>
                          ) : isSent ? (
                            <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-100 px-2 py-0.2 text-[10px] font-extrabold text-emerald-900">
                              <Check className="size-3" /> נשלח ({formatSentTimeShort(rowSentStamp)})
                            </span>
                          ) : isQueued ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2 py-0.2 text-[10px] font-extrabold text-sky-900">
                              <Loader2 className="size-3 animate-spin" /> בתור שליחה…
                            </span>
                          ) : null}
                          {rowError ? (
                            <span className="rounded-full bg-red-100 px-2 py-0.2 text-[10px] font-bold text-red-800">
                              נכשל: {rowError}
                            </span>
                          ) : null}
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          {member.phone ? `טלפון: ${member.phone}` : "ללא טלפון מוגדר בכרטיס העובד"}
                          {row.personal_note ? ` · דגש: ${row.personal_note}` : ""}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-8 px-2 text-xs"
                          disabled={isAnySending}
                          onClick={() => setExpandedMemberId(isExpanded ? null : member.id)}
                        >
                          {isExpanded ? "הסתר הודעה" : "צפה / ערוך"}
                        </Button>

                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-8 px-2 text-xs"
                          disabled={isAnySending}
                          onClick={() =>
                            void handleCopyText(
                              `worker:${member.id}`,
                              msgText,
                              `סידור המשימה של ${member.full_name} הועתק`,
                            )
                          }
                          title="העתק הודעה אישית ללוח"
                        >
                          {copiedKey === `worker:${member.id}` ? (
                            <Check className="size-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="size-3.5" />
                          )}
                        </Button>

                        {noWhatsapp ? (
                          member.phone ? (
                            <Button
                              asChild
                              variant="outline"
                              size="sm"
                              className="h-8 border-amber-300 bg-white text-xs text-amber-950 hover:bg-amber-50"
                            >
                              <a href={`tel:${member.phone}`}>
                                <Phone className="size-3.5 text-amber-700" /> חיוג
                              </a>
                            </Button>
                          ) : null
                        ) : apiStatus.authorized && canReceiveWa ? (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-8 px-2 text-xs text-muted-foreground"
                              disabled={isAnySending}
                              onClick={() => void handleOpenManualExternal(row, member.phone, msgText)}
                              title="פתיחה ידנית באפליקציית וואטסאפ חיצונית (גיבוי)"
                            >
                              <ExternalLink className="size-3.5" />
                            </Button>

                            <Button
                              type="button"
                              size="sm"
                              disabled={isAnySending}
                              className={`h-8 text-xs font-bold text-white ${
                                isSent
                                  ? "bg-emerald-700 hover:bg-emerald-800"
                                  : "bg-emerald-600 hover:bg-emerald-700"
                              }`}
                              onClick={() => void handleSendPersonalAuto(row, member)}
                            >
                              {isRowSending ? (
                                <>
                                  <Loader2 className="size-3.5 animate-spin" />
                                  שולח…
                                </>
                              ) : (
                                <>
                                  <Send className="size-3.5" />
                                  {isSent ? "שלח שוב אוטומטית" : "שלח אוטומטית"}
                                </>
                              )}
                            </Button>
                          </>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            disabled={!phone || isAnySending}
                            className="h-8 bg-emerald-600 text-xs font-bold text-white hover:bg-emerald-700"
                            onClick={() => void handleOpenManualExternal(row, member.phone, msgText)}
                          >
                            <MessageCircle className="size-3.5" /> פתח בוואטסאפ
                          </Button>
                        )}
                      </div>
                    </div>

                    {isExpanded ? (
                      <div className="mt-2.5 space-y-1.5 border-t border-border/60 pt-2.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-bold text-muted-foreground">
                            תוכן ההודעה ל-{member.full_name} (עבור משימה זו בלבד):
                          </span>
                          {customWorkerTexts[member.id] !== undefined ? (
                            <button
                              type="button"
                              onClick={() =>
                                setCustomWorkerTexts((prev) => {
                                  const copy = { ...prev };
                                  delete copy[member.id];
                                  return copy;
                                })
                              }
                              className="text-[11px] font-bold text-indigo-700 hover:underline"
                            >
                              איפוס לנוסח אוטומטי
                            </button>
                          ) : null}
                        </div>
                        <Textarea
                          rows={6}
                          value={msgText}
                          onChange={(e) =>
                            setCustomWorkerTexts((prev) => ({
                              ...prev,
                              [member.id]: e.target.value,
                            }))
                          }
                          className="text-xs leading-relaxed"
                        />
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )
        ) : (
          <div className="space-y-3 rounded-xl border border-border bg-card p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 p-2">
              <div className="inline-flex rounded-md border border-border bg-background p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => switchSummaryKind("full")}
                  className={`rounded px-2.5 py-1 font-bold ${
                    summaryKind === "full" ? "bg-primary text-primary-foreground" : "text-muted-foreground"
                  }`}
                >
                  סידור מלא
                </button>
                <button
                  type="button"
                  onClick={() => switchSummaryKind("short_dispatch")}
                  className={`rounded px-2.5 py-1 font-bold ${
                    summaryKind === "short_dispatch" ? "bg-primary text-primary-foreground" : "text-muted-foreground"
                  }`}
                >
                  הודעה קצרה לשיבוץ
                </button>
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-xs font-bold text-foreground">
                <input
                  type="checkbox"
                  checked={sendShortNoticeOnDispatch}
                  onChange={(e) => setSendShortNoticeOnDispatch(e.target.checked)}
                  className="size-4 rounded border-border"
                />
                שליחה מרובה של הודעה קצרה לנמענים נבחרים
              </label>
            </div>

            {sendShortNoticeOnDispatch ? (
              <div className="space-y-2.5 rounded-lg border border-indigo-200 bg-indigo-50/50 p-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  {shortNoticeTargets.map((t) => (
                    <span
                      key={`${t.phone}-${t.name}`}
                      className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-white px-2.5 py-0.5 text-[11px] font-bold text-indigo-950"
                    >
                      {t.isManager ? "★ " : ""}{t.name} ({t.phone})
                      <button
                        type="button"
                        onClick={() => removeShortNoticeTarget(t.phone)}
                        className="text-indigo-600 hover:text-red-600"
                        aria-label={`הסר את ${t.name}`}
                      >
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                </div>

                <div className="flex flex-wrap items-end gap-2">
                  {companyContacts.length > 0 ? (
                    <div className="min-w-[220px] flex-1">
                      <label htmlFor="short-notice-user-picker" className="mb-1 block text-[11px] font-bold text-indigo-950">
                        הוסף מנהל או עובד לפי שם ממאגר החברה והמנהלים:
                      </label>
                      <select
                        id="short-notice-user-picker"
                        value={shortNoticePickerId}
                        onChange={(e) => {
                          const val = e.target.value;
                          setShortNoticePickerId(val);
                          if (val) addCompanyContactToShortNotice(val);
                        }}
                        className="h-8 w-full rounded-md border border-indigo-200 bg-white px-2 text-xs font-semibold text-foreground"
                      >
                        <option value="">— בחר מנהל או עובד להוספה —</option>
                        {companyContacts.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.isManager ? "[מנהל] " : ""}{c.name} ({c.phone})
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : null}

                  <div className="min-w-[160px] flex-1">
                    <label htmlFor="short-notice-manual-phone" className="mb-1 block text-[11px] font-bold text-indigo-950">
                      או הוסף מספר ידני:
                    </label>
                    <Input
                      id="short-notice-manual-phone"
                      dir="ltr"
                      value={manualTargetInput}
                      onChange={(e) => setManualTargetInput(e.target.value)}
                      placeholder="05X-XXXXXXX"
                      className="h-8 bg-white text-xs"
                    />
                  </div>

                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 border-indigo-300 bg-white text-xs font-bold text-indigo-950"
                    onClick={addManualShortNoticeTarget}
                  >
                    + הוסף מספר
                  </Button>

                  <Button
                    type="button"
                    size="sm"
                    disabled={isAnySending || !apiStatus.authorized || shortNoticeTargets.length === 0}
                    className="h-8 bg-indigo-700 text-xs font-extrabold text-white hover:bg-indigo-800"
                    onClick={() => void handleSendShortNoticeManual()}
                  >
                    <Send className="size-3.5" />
                    שלח קצרה ל־{shortNoticeTargets.length}
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-extrabold text-foreground">
                  {summaryKind === "short_dispatch"
                    ? "הודעה קצרה לשיבוץ (אירוע, זמן, עובדים ותפקידים)"
                    : "סידור עבודה מרוכז למשימה (לשליחה אוטומטית לראש הצוות / מנהל או להעתקה לקבוצה)"}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  ניתן לערוך חופשית לפני השליחה או ההעתקה
                </p>
              </div>
              {consolidatedText !== (summaryKind === "short_dispatch" ? shortDispatchMessage : defaultConsolidatedMessage) ? (
                <button
                  type="button"
                  onClick={() =>
                    setConsolidatedText(summaryKind === "short_dispatch" ? shortDispatchMessage : defaultConsolidatedMessage)
                  }
                  className="text-xs font-bold text-indigo-700 hover:underline"
                >
                  איפוס לנוסח אוטומטי
                </button>
              ) : null}
            </div>

            {companyContacts.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-bold text-muted-foreground">בחר ממאגר המנהלים והצוות:</span>
                <select
                  aria-label="בחירת מנהל או איש צוות ממאגר החברה"
                  value={
                    companyContacts.find((c) => normalizeWaPhone(c.phone) === normalizeWaPhone(consolidatedPhone))?.id ?? ""
                  }
                  onChange={(e) => {
                    const chosen = companyContacts.find((c) => c.id === e.target.value);
                    if (chosen) {
                      setConsolidatedPhone(chosen.phone);
                      addCompanyContactToShortNotice(chosen.id);
                    }
                  }}
                  className="h-8 max-w-[300px] rounded-md border border-border bg-background px-2 text-xs font-semibold text-foreground"
                >
                  <option value="">— בחר מנהל / עובד / מספר ידני —</option>
                  {companyContacts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.isManager ? "[מנהל] " : ""}{c.name} ({c.phone})
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            <div className="flex flex-wrap items-end gap-2 rounded-lg border border-emerald-200 bg-emerald-50/50 p-2.5">
              <div className="min-w-[190px] flex-1">
                <label htmlFor="consolidated-wa-phone" className="mb-1 block text-[11px] font-bold text-emerald-950">
                  מספר טלפון לשליחה אוטומטית מהמערכת:
                </label>
                <Input
                  id="consolidated-wa-phone"
                  dir="ltr"
                  value={consolidatedPhone}
                  onChange={(e) => setConsolidatedPhone(e.target.value)}
                  placeholder="05X-XXXXXXX"
                  className="h-8 bg-white text-xs"
                />
              </div>
              <Button
                type="button"
                size="sm"
                disabled={!normalizeWaPhone(consolidatedPhone) || isAnySending || !apiStatus.authorized}
                className="h-8 bg-emerald-600 text-xs font-extrabold text-white hover:bg-emerald-700"
                onClick={() => void handleSendConsolidatedAuto()}
              >
                {sendingConsolidated ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" />
                    שולח אוטומטית…
                  </>
                ) : (
                  <>
                    <Send className="size-3.5" />
                    שלח מרוכז אוטומטית
                  </>
                )}
              </Button>
            </div>

            <Textarea
              rows={10}
              value={consolidatedText}
              onChange={(e) => setConsolidatedText(e.target.value)}
              className="font-sans text-xs leading-relaxed"
            />

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="text-xs font-bold"
                onClick={() =>
                  void handleCopyText(
                    "consolidated",
                    consolidatedText,
                    summaryKind === "short_dispatch"
                      ? "ההודעה הקצרה הועתקה ללוח"
                      : "סידור המשימה המרוכז הועתק — מוכן להדבקה בקבוצת וואטסאפ",
                  )
                }
              >
                {copiedKey === "consolidated" ? (
                  <Check className="size-3.5 text-emerald-600" />
                ) : (
                  <Copy className="size-3.5" />
                )}
                {copiedKey === "consolidated" ? "הועתק ללוח" : "העתק הודעה להדבקה בקבוצה"}
              </Button>

              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="text-xs text-muted-foreground"
                onClick={() => void handleOpenManualExternal(null, null, consolidatedText)}
              >
                <ExternalLink className="size-3.5" />
                פתיחה ידנית בוואטסאפ חיצוני
              </Button>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
// END OF FILE - src/components/office/office-board.tsx
