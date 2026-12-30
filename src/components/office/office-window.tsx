import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  Ban, CalendarDays, Camera, Car, Check, Clock, Copy, Edit3,
  MessageCircle, PackagePlus, Phone, PhoneOff, RefreshCw, Send, Trash2, Truck,
} from "lucide-react";
import { toast } from "sonner";
import { db, dataApiToken } from "@/integrations/neon/client";
import { currentUser, getAccessToken, refreshSession } from "@/integrations/neon/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox, Field } from "@/components/ui/controls";
import { Dialog } from "@/components/ui/overlay";
import { EmptyState } from "@/components/shared";
import { dateShort, timeShort, todayISO, weekdayShort } from "@/lib/format";
import { CHANGE_TYPE_META } from "@/lib/event-report";
import type {
  CompanyVehicle,
  CrewMember,
  CrewUnavailability,
  DispatchTask,
  DispatchTaskCrew,
  DispatchTaskType,
  EquipmentChangeType,
  EventRow,
  Profile,
} from "@/lib/types";

export const TASK_TYPE_META: Record<
  DispatchTaskType,
  { label: string; watermark: string; border: string; badge: string; strongBadge: string; watermarkTone: string; dot: string }
> = {
  setup: {
    label: "הקמה",
    watermark: "הקמה",
    border: "border-r-4 border-r-orange-500 bg-orange-50/40",
    badge: "bg-orange-100 text-orange-800",
    strongBadge: "border-orange-300 bg-orange-100/95 text-orange-950",
    watermarkTone: "text-orange-700/[0.17]",
    dot: "bg-orange-500",
  },
  operation: {
    label: "הפעלה",
    watermark: "הפעלה",
    border: "border-r-4 border-r-blue-600 bg-blue-50/40",
    badge: "bg-blue-100 text-blue-800",
    strongBadge: "border-blue-300 bg-blue-100/95 text-blue-950",
    watermarkTone: "text-blue-700/[0.17]",
    dot: "bg-blue-600",
  },
  sub_zone: {
    label: "תת-זירה",
    watermark: "זירה",
    border: "border-r-4 border-r-amber-500 bg-amber-50/45",
    badge: "bg-amber-100 text-amber-900",
    strongBadge: "border-amber-300 bg-amber-100/95 text-amber-950",
    watermarkTone: "text-amber-700/[0.17]",
    dot: "bg-amber-500",
  },
  teardown: {
    label: "פירוק",
    watermark: "פירוק",
    border: "border-r-4 border-r-rose-500 bg-rose-50/35",
    badge: "bg-rose-100 text-rose-800",
    strongBadge: "border-rose-300 bg-rose-100/95 text-rose-950",
    watermarkTone: "text-rose-700/[0.17]",
    dot: "bg-rose-500",
  },
  rollover: {
    label: "גלגול ציוד",
    watermark: "גלגול",
    border: "border-r-4 border-r-purple-600 bg-purple-50/40",
    badge: "bg-purple-100 text-purple-800",
    strongBadge: "border-purple-300 bg-purple-100/95 text-purple-950",
    watermarkTone: "text-purple-700/[0.17]",
    dot: "bg-purple-600",
  },
};

export const TASK_TYPE_ORDER: DispatchTaskType[] = [
  "setup",
  "operation",
  "sub_zone",
  "teardown",
  "rollover",
];

const VALID_TASK_TYPES = new Set<string>(TASK_TYPE_ORDER);
const OPS_TYPES_PREFIX_RE = /^\[\[types:([a-z_,]+)\]\](?:\r?\n)?/;

export function parseTaskOpsMeta(opsNotes: string | null | undefined): {
  types: DispatchTaskType[] | null;
  cleanNotes: string;
} {
  const raw = String(opsNotes ?? "");
  const m = raw.match(OPS_TYPES_PREFIX_RE);
  if (!m) return { types: null, cleanNotes: raw };
  const parsed = m[1]
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is DispatchTaskType => VALID_TASK_TYPES.has(s));
  const ordered = TASK_TYPE_ORDER.filter((t) => parsed.includes(t));
  return {
    types: ordered.length > 0 ? ordered : null,
    cleanNotes: raw.slice(m[0].length),
  };
}

export function cleanTaskOpsNotes(opsNotes: string | null | undefined): string {
  return parseTaskOpsMeta(opsNotes).cleanNotes;
}

export function getTaskTypes(task: Pick<DispatchTask, "task_type" | "ops_notes">): DispatchTaskType[] {
  const { types } = parseTaskOpsMeta(task.ops_notes);
  if (types && types.length > 0) return types;
  return VALID_TASK_TYPES.has(task.task_type) ? [task.task_type] : ["setup"];
}

export function encodeTaskOpsNotes(
  types: DispatchTaskType[],
  cleanNotes: string,
): { primaryType: DispatchTaskType; encodedOpsNotes: string | null } {
  const ordered = TASK_TYPE_ORDER.filter((t) => types.includes(t));
  const normalized = ordered.length > 0 ? ordered : (["setup"] as DispatchTaskType[]);
  const trimmed = cleanNotes.trim();
  if (normalized.length === 1) {
    return { primaryType: normalized[0], encodedOpsNotes: trimmed || null };
  }
  const header = `[[types:${normalized.join(",")}]]`;
  return {
    primaryType: normalized[0],
    encodedOpsNotes: trimmed ? `${header}\n${trimmed}` : header,
  };
}

export function formatTaskTypesLabel(types: DispatchTaskType[]): string {
  return types.map((t) => TASK_TYPE_META[t].label).join(" + ");
}

export function formatTaskWatermark(types: DispatchTaskType[]): string {
  return types.map((t) => TASK_TYPE_META[t].watermark).join(" · ");
}

export const TASK_ROLE_OPTIONS = [
  "ראש צוות - הקמה",
  "עובד הקמה",
  "מפעיל",
  "ראש צוות - פירוק",
  "עובד פירוק",
  "נהג",
  "מסכים",
  "במות",
  "תאורה",
  "הגברה",
] as const;

const TASK_ROLE_SET = new Set<string>(TASK_ROLE_OPTIONS);

export function buildShortDispatchNoticeMessage(params: {
  task: DispatchTask;
  crewRows: DispatchTaskCrew[];
  eventsMap: Map<string, EventRow>;
  crewMap: Map<string, CrewMember>;
}): string {
  const { task, crewRows, eventsMap, crewMap } = params;
  const ev = task.event_id ? eventsMap.get(task.event_id) : undefined;

  const eventName =
    ev?.title?.trim() ||
    ev?.venue?.trim() ||
    task.title_override?.trim() ||
    "אירוע";

  const datePart = `${weekdayShort(task.task_date)} ${dateShort(task.task_date)}`;
  const timeParts = [
    task.warehouse_time ? `מחסן ${timeShort(task.warehouse_time)}` : null,
    task.start_time ? `התחלה ${timeShort(task.start_time)}` : null,
    task.end_time ? `סיום ${timeShort(task.end_time)}` : null,
  ].filter(Boolean);
  const whenLabel = timeParts.length ? `${datePart} (${timeParts.join(" · ")})` : datePart;

  const crewLines = crewRows.map((row) => {
    const memberName = crewMap.get(row.crew_member_id)?.full_name?.trim() || "איש צוות";
    const matchedRoles = (row.task_roles ?? []).filter((r) => TASK_ROLE_SET.has(r));
    const roleLabel = matchedRoles.length ? matchedRoles.join(", ") : "ללא תפקיד מוגדר";
    return `${memberName} - ${roleLabel}`;
  });

  return [
    `לארוע ${eventName} שמתקיים בזמן ${whenLabel}`,
    "שובצעו העובדים",
    ...(crewLines.length ? crewLines : ["טרם שובצו עובדים"]),
  ].join("\n");
}

export function normalizeWaPhone(phone: string | null | undefined): string | null {
  const digits = String(phone ?? "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("972")) return digits;
  if (digits.startsWith("0")) return `972${digits.slice(1)}`;
  return digits.length >= 9 ? `972${digits}` : null;
}

export function taskDisplayTitle(task: DispatchTask, eventsMap: Map<string, EventRow>): string {
  const ev = task.event_id ? eventsMap.get(task.event_id) : undefined;
  const base = task.title_override?.trim() || ev?.venue?.trim() || ev?.title?.trim() || "משימת תפעול";
  return task.sub_location?.trim() ? `${base} · ${task.sub_location.trim()}` : base;
}

export function describeRideForMember(
  assignment: DispatchTaskCrew,
  allTaskCrew: DispatchTaskCrew[],
  task: DispatchTask,
  crewMap: Map<string, CrewMember>,
  vehicleMap: Map<string, CompanyVehicle>,
): string {
  const primaryVehicle = task.vehicle_id ? vehicleMap.get(task.vehicle_id)?.name : null;
  if (assignment.uses_personal_car) {
    const passengers = allTaskCrew
      .filter((c) => c.rides_with_member_id === assignment.crew_member_id && c.crew_member_id !== assignment.crew_member_id)
      .map((c) => crewMap.get(c.crew_member_id)?.full_name)
      .filter(Boolean);
    return passengers.length
      ? `יוצא עם רכבך האישי — אתה מסיע איתך את ${passengers.join(", ")} (השלמת מקום למשאית)`
      : "יוצא עם רכבך האישי (אל תשכח לדווח ק״מ בסיום המשמרת)";
  }
  if (assignment.rides_with_member_id) {
    const driverName = crewMap.get(assignment.rides_with_member_id)?.full_name ?? "איש צוות";
    return `נוסע עם ${driverName} ברכבו האישי (השלמת מקום למשאית)`;
  }
  if (assignment.assigned_vehicle_id) {
    const vName = vehicleMap.get(assignment.assigned_vehicle_id)?.name ?? primaryVehicle ?? "רכב חברה";
    const isDriver = assignment.task_roles.includes("נהג");
    return isDriver ? `${vName} (נהג)` : `נוסע ב-${vName}`;
  }
  if (primaryVehicle) {
    const isDriver = assignment.task_roles.includes("נהג");
    const splitRiders = allTaskCrew
      .filter((c) => c.uses_personal_car || c.rides_with_member_id)
      .map((c) => crewMap.get(c.crew_member_id)?.full_name)
      .filter(Boolean);
    const suffix = isDriver && splitRiders.length ? ` (${splitRiders.join(", ")} נוסעים ברכב משלים)` : "";
    return `${primaryVehicle}${isDriver ? " (נהג)" : ""}${suffix}`;
  }
  return "הגעה עצמאית / יתואם במחסן";
}

export const WORKER_OFFICE_HOURS_FOOTER = [
  "───────────────",
  "🕘 הודעה זו נשלחה מהמשרד של נס מולטימדיה (המשרד פעיל בין השעות 09:00–15:30).",
  "לכל שינוי או שאלה נא להתקשר או לשלוח הודעה:",
  "",
  "• נתי גור אריה",
  "📞 חיוג: 052-8815995",
  "💬 וואטסאפ: https://wa.me/972528815995",
  "",
  "• ישי תשובה",
  "📞 חיוג: 055-9540574",
  "💬 וואטסאפ: https://wa.me/972559540574",
].join("\n");

export function buildWorkerDayWhatsappMessage({
  member,
  dayDate,
  tasks,
  crewByTask,
  eventsMap,
  crewMap,
  vehicleMap,
  origin,
}: {
  member: CrewMember;
  dayDate: string;
  tasks: DispatchTask[];
  crewByTask: Map<string, DispatchTaskCrew[]>;
  eventsMap: Map<string, EventRow>;
  crewMap: Map<string, CrewMember>;
  vehicleMap: Map<string, CompanyVehicle>;
  origin: string;
}): string {
  const sorted = [...tasks].sort((a, b) =>
    (a.warehouse_time || a.start_time || "99:99").localeCompare(b.warehouse_time || b.start_time || "99:99"),
  );
  const lines: string[] = [
    `היי ${member.full_name}, סידור עבודה ל${weekdayShort(dayDate)} (${dateShort(dayDate)}):`,
    "",
  ];
  sorted.forEach((task, idx) => {
    const tc = crewByTask.get(task.id) ?? [];
    const mine = tc.find((c) => c.crew_member_id === member.id);
    if (!mine) return;
    const taskTypes = getTaskTypes(task);
    const typesLabel = formatTaskTypesLabel(taskTypes);
    const cleanOps = cleanTaskOpsNotes(task.ops_notes).trim();
    const title = taskDisplayTitle(task, eventsMap);
    const otherCrewRows = tc.filter((c) => c.crew_member_id !== member.id);
    const teammates = otherCrewRows
      .map((c) => crewMap.get(c.crew_member_id)?.full_name)
      .filter(Boolean);

    const offlineTeammates = otherCrewRows
      .map((c) => ({ row: c, cm: crewMap.get(c.crew_member_id) }))
      .filter((x): x is { row: DispatchTaskCrew; cm: CrewMember } => Boolean(x.cm && x.cm.no_smartphone));

    const hasAnyLeadOnTask = tc.some(
      (c) =>
        c.task_roles.some((r) => r.includes("ראש צוות")) &&
        !crewMap.get(c.crew_member_id)?.no_smartphone,
    );
    const amILead = mine.task_roles.some((r) => r.includes("ראש צוות"));
    const amIDriver = mine.task_roles.includes("נהג") || mine.uses_personal_car;
    const shouldRemindOffline =
      offlineTeammates.length > 0 &&
      (amILead ||
        offlineTeammates.some((x) => x.row.rides_with_member_id === member.id) ||
        (!hasAnyLeadOnTask && amIDriver) ||
        !hasAnyLeadOnTask);

    const times = [
      task.warehouse_time ? `מחסן: ${timeShort(task.warehouse_time)}` : null,
      task.start_time ? `התחלה: ${timeShort(task.start_time)}` : null,
      task.end_time ? `סיום משוער: ${timeShort(task.end_time)}` : null,
    ].filter(Boolean);
    const rolloverEv = task.rollover_to_event_id ? eventsMap.get(task.rollover_to_event_id) : null;

    lines.push(`${sorted.length > 1 ? `תחנה ${idx + 1} — ` : ""}${typesLabel}: ${title}`);
    if (times.length) lines.push(`שעות: ${times.join(" | ")}`);
    if (mine.task_roles.length) lines.push(`תפקידך באירוע: ${mine.task_roles.join(" · ")}`);
    lines.push(`רכב והסעה: ${describeRideForMember(mine, tc, task, crewMap, vehicleMap)}`);
    if (teammates.length) lines.push(`צוות איתך: ${teammates.join(", ")}`);
    if (shouldRemindOffline) {
      const offlineDesc = offlineTeammates
        .map(({ cm }) => `${cm.full_name}${cm.phone ? ` (${cm.phone})` : ""}`)
        .join(", ");
      lines.push(`📞 שים לב (ללא וואטסאפ בצוות — נא לוודא טלפונית): ${offlineDesc}`);
    }
    if (rolloverEv) lines.push(`גלגול ציוד ליעד: ${rolloverEv.title} (${dateShort(rolloverEv.event_date)})`);
    if (task.equipment_notes?.trim()) lines.push(`ציוד/תצורה: ${task.equipment_notes.trim()}`);
    if (cleanOps) lines.push(`דגשים: ${cleanOps}`);
    if (mine.personal_note?.trim()) lines.push(`דגש אישי: ${mine.personal_note.trim()}`);
    if (task.event_id) lines.push(`דוח אירוע וסקיצות: ${origin}/events/${task.event_id}/crew-sheet`);
    lines.push("");
  });
  lines.push(WORKER_OFFICE_HOURS_FOOTER);
  return lines.join("\n").trim();
}

export function EquipmentChangeDialog({
  open,
  onOpenChange,
  eventId,
  eventTitle,
  source,
  userId,
  userName,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  eventId: string | null;
  eventTitle?: string | null;
  source: "warehouse" | "field";
  userId?: string | null;
  userName?: string | null;
  onSaved: () => void;
}) {
  const [changeType, setChangeType] = useState<EquipmentChangeType>("add");
  const [itemName, setItemName] = useState("");
  const [qty, setQty] = useState("1");
  const [unit, setUnit] = useState("יח׳");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  async function save() {
    if (!eventId) {
      toast.error("נא לבחור אירוע תחילה");
      return;
    }
    if (!itemName.trim()) {
      toast.error("נא להזין את שם הפריט שהשתנה");
      return;
    }
    setBusy(true);
    const { error } = await db.from("event_equipment_changes").insert({
      id: crypto.randomUUID(),
      event_id: eventId,
      change_type: changeType,
      item_name: itemName.trim(),
      quantity: Math.max(0.5, Number(qty) || 1),
      unit: unit.trim() || null,
      reason: reason.trim() || null,
      source,
      status: "pending",
      reported_by: userId ?? null,
      reported_by_name: userName ?? null,
    });
    setBusy(false);
    if (error) {
      toast.error("לא הצלחנו לשמור את שינוי הציוד");
      return;
    }
    toast.success("שינוי הציוד עודכן בדוח האירוע ונשלחה התראה למשרד לעדכון ההצעה");
    setItemName("");
    setQty("1");
    setReason("");
    onOpenChange(false);
    onSaved();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => { if (!busy) onOpenChange(v); }}
      title={`עדכון מפרט ציוד (+/-)${eventTitle ? ` — ${eventTitle}` : ""}`}
      description="מעדכן מיד את דוח הציוד של הצוות בשטח ושולח התראה לסוכן המכירות / מנהל לעדכון הצעת המחיר"
      size="sm"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>ביטול</Button>
          <Button type="button" onClick={save} disabled={busy}>{busy ? "שומר…" : "שמירה והתראה למשרד"}</Button>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="grid grid-cols-3 gap-1.5">
          {(["add", "remove", "swap"] as EquipmentChangeType[]).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setChangeType(t)}
              className={`rounded-lg border px-2 py-2 text-xs font-bold ${
                changeType === t ? `${CHANGE_TYPE_META[t].tone} ring-2 ring-primary/30` : "border-border bg-background text-muted-foreground"
              }`}
            >
              {CHANGE_TYPE_META[t].label}
            </button>
          ))}
        </div>
        <Field label="שם הפריט *" htmlFor="eq-chg-name">
          <Input
            id="eq-chg-name"
            value={itemName}
            onChange={(e) => setItemName(e.target.value)}
            placeholder="לדוגמה: מדונה אלחוטית / מוניטור במה / מסך לד"
            className="h-10"
          />
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="כמות" htmlFor="eq-chg-qty">
            <Input id="eq-chg-qty" type="number" min="0.5" step="0.5" value={qty} onChange={(e) => setQty(e.target.value)} className="h-10" />
          </Field>
          <Field label="יחידה" htmlFor="eq-chg-unit">
            <Input id="eq-chg-unit" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="יח׳ / מ״ר / סט" className="h-10" />
          </Field>
        </div>
        <Field label="סיבת השינוי / מי ביקש" htmlFor="eq-chg-reason">
          <Input
            id="eq-chg-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="לדוגמה: סיכום טלפוני נוסף עם הלקוח / תוספת בשטח"
            className="h-10"
          />
        </Field>
      </div>
    </Dialog>
  );
}

export function UnavailabilityDialog({
  open,
  onOpenChange,
  crewMembers,
  fixedMemberId,
  initialMemberId,
  defaultDate,
  userId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  crewMembers: CrewMember[];
  fixedMemberId?: string | null;
  initialMemberId?: string | null;
  defaultDate?: string | null;
  userId?: string | null;
  onSaved: () => void;
}) {
  const [memberId, setMemberId] = useState(fixedMemberId || initialMemberId || crewMembers[0]?.id || "");
  const [date, setDate] = useState(defaultDate || todayISO());
  const [prevInitKey, setPrevInitKey] = useState(`${initialMemberId ?? ""}:${defaultDate ?? ""}`);
  const curInitKey = `${initialMemberId ?? ""}:${defaultDate ?? ""}`;
  if (open && curInitKey !== prevInitKey) {
    setPrevInitKey(curInitKey);
    if (initialMemberId) setMemberId(initialMemberId);
    if (defaultDate) setDate(defaultDate);
  }
  const [allDay, setAllDay] = useState(true);
  const [fromTime, setFromTime] = useState("08:00");
  const [toTime, setToTime] = useState("16:00");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const targetMember = fixedMemberId || memberId;

  async function save() {
    if (!targetMember || !date) {
      toast.error("נא לבחור עובד ותאריך");
      return;
    }
    setBusy(true);
    const { error } = await db.from("crew_unavailability").insert({
      id: crypto.randomUUID(),
      crew_member_id: targetMember,
      unavailable_date: date,
      all_day: allDay,
      from_time: allDay ? null : fromTime,
      to_time: allDay ? null : toTime,
      reason: reason.trim() || null,
      created_by: userId ?? null,
    });
    setBusy(false);
    if (error) {
      toast.error("לא הצלחנו לשמור את העדכון");
      return;
    }
    toast.success("אי-הזמינות עודכנה בלוח השיבוץ");
    setReason("");
    onOpenChange(false);
    onSaved();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="דיווח אי-זמינות / בקשת חופש"
      description="יופיע מיד באדום בסרגל זמינות הצוות של מנהל השיבוץ"
      size="sm"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>ביטול</Button>
          <Button type="button" onClick={save} disabled={busy}>{busy ? "שומר…" : "שמירת אילוץ"}</Button>
        </div>
      }
    >
      <div className="space-y-3">
        {!fixedMemberId ? (
          <Field label="עובד" htmlFor="unavail-member">
            <select
              id="unavail-member"
              value={memberId}
              onChange={(e) => setMemberId(e.target.value)}
              className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm"
            >
              <option value="">בחר איש צוות…</option>
              {crewMembers.map((m) => (
                <option key={m.id} value={m.id}>{m.full_name}</option>
              ))}
            </select>
          </Field>
        ) : null}
        <Field label="תאריך" htmlFor="unavail-date">
          <Input id="unavail-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className="h-10" />
        </Field>
        <div className="flex items-center gap-2">
          <Checkbox checked={allDay} onCheckedChange={setAllDay} label="לא זמין כל היום" />
          <span className="text-sm text-foreground">לא זמין כל היום</span>
        </div>
        {!allDay ? (
          <div className="grid grid-cols-2 gap-2">
            <Field label="משעה" htmlFor="unavail-from">
              <Input id="unavail-from" type="time" value={fromTime} onChange={(e) => setFromTime(e.target.value)} className="h-10" />
            </Field>
            <Field label="עד שעה" htmlFor="unavail-to">
              <Input id="unavail-to" type="time" value={toTime} onChange={(e) => setToTime(e.target.value)} className="h-10" />
            </Field>
          </div>
        ) : null}
        <Field label="סיבה קצרה (חופש / מילואים / לימודים)" htmlFor="unavail-reason">
          <Input id="unavail-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="לדוגמה: מילואים / אירוע משפחתי" className="h-10" />
        </Field>
      </div>
    </Dialog>
  );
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

type BulkSendItemResult = {
  member_id: string;
  member_name: string;
  ok: boolean;
  error?: string;
};

export function DailyWhatsappDialog({
  open,
  onOpenChange,
  dayDate,
  dayTasks,
  crewByTask,
  eventsMap,
  crewMap,
  vehicleMap,
  onMarkedSent,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  dayDate: string;
  dayTasks: DispatchTask[];
  crewByTask: Map<string, DispatchTaskCrew[]>;
  eventsMap: Map<string, EventRow>;
  crewMap: Map<string, CrewMember>;
  vehicleMap: Map<string, CompanyVehicle>;
  onMarkedSent: () => void;
}) {
  const origin = typeof window !== "undefined" ? window.location.origin : "https://www.nsmm.work";
  const [apiStatus, setApiStatus] = useState<WhatsappApiStatus>({
    loading: false,
    configured: false,
    authorized: false,
    state: "idle",
    message: "",
  });
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [initKey, setInitKey] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [singleBusyId, setSingleBusyId] = useState<string | null>(null);
  const [lastResults, setLastResults] = useState<Record<string, { ok: boolean; error?: string }>>({});

  const workerBundles = useMemo(() => {
    const byMember = new Map<string, { tasks: DispatchTask[]; rows: DispatchTaskCrew[] }>();
    for (const task of dayTasks) {
      for (const c of crewByTask.get(task.id) ?? []) {
        const entry = byMember.get(c.crew_member_id) ?? { tasks: [], rows: [] };
        entry.tasks.push(task);
        entry.rows.push(c);
        byMember.set(c.crew_member_id, entry);
      }
    }
    return Array.from(byMember.entries())
      .map(([memberId, { tasks, rows }]) => {
        const member = crewMap.get(memberId);
        if (!member) return null;
        const message = buildWorkerDayWhatsappMessage({
          member,
          dayDate,
          tasks,
          crewByTask,
          eventsMap,
          crewMap,
          vehicleMap,
          origin,
        });
        const waPhone = normalizeWaPhone(member.phone);
        const noWhatsapp = Boolean(member.no_smartphone);
        const canReceiveWa = Boolean(waPhone) && !noWhatsapp;
        const allSent = rows.length > 0 && rows.every((r) => Boolean(r.whatsapp_sent_at));
        const someSent = rows.some((r) => Boolean(r.whatsapp_sent_at));
        const latestSentAt = rows
          .map((r) => r.whatsapp_sent_at)
          .filter((x): x is string => Boolean(x))
          .sort()
          .pop() ?? null;
        return {
          member,
          tasks,
          message,
          waPhone,
          noWhatsapp,
          canReceiveWa,
          allSent,
          someSent,
          latestSentAt,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x))
      .sort((a, b) => a.member.full_name.localeCompare(b.member.full_name, "he"));
  }, [dayTasks, crewByTask, crewMap, dayDate, eventsMap, vehicleMap, origin]);

  const currentKey = `${open ? "1" : "0"}:${dayDate}:${workerBundles.map((w) => w.member.id).join(",")}`;
  if (open && currentKey !== initKey) {
    setInitKey(currentKey);
    const nextSel: Record<string, boolean> = {};
    const hasUnsentEligible = workerBundles.some((w) => w.canReceiveWa && !w.allSent);
    for (const w of workerBundles) {
      nextSel[w.member.id] = w.canReceiveWa && (hasUnsentEligible ? !w.allSent : true);
    }
    setSelectedIds(nextSel);
    setLastResults({});
  }

  async function checkApiStatus() {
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
  }

  useEffect(() => {
    if (open) {
      void checkApiStatus();
    }
  }, [open]);

  async function sendViaApi(targets: typeof workerBundles, isSingle = false) {
    const eligible = targets.filter((w) => w.canReceiveWa);
    if (!eligible.length) {
      toast.error("לא נבחרו עובדים עם וואטסאפ פעיל לשליחה");
      return;
    }
    if (isSingle) setSingleBusyId(eligible[0].member.id);
    else setBulkBusy(true);

    try {
      const token = await resolveWhatsappAuthToken();
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "application/json",
      };
      if (token) headers.authorization = `Bearer ${token}`;

      const res = await fetch("/api/whatsapp/send-bulk", {
        method: "POST",
        headers,
        credentials: "include",
        body: JSON.stringify({
          recipients: eligible.map((w) => ({
            member_id: w.member.id,
            member_name: w.member.full_name,
            phone: w.waPhone,
            message: w.message,
            task_ids: w.tasks.map((t) => t.id),
          })),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        toast.error(data?.message || "השליחה האוטומטית נכשלה");
        return;
      }

      const items: BulkSendItemResult[] = Array.isArray(data.results) ? data.results : [];
      setLastResults((prev) => {
        const next = { ...prev };
        for (const r of items) {
          next[r.member_id] = { ok: r.ok, error: r.error };
        }
        return next;
      });

      const sent = Number(data.sentCount || 0);
      const failed = Number(data.failedCount || 0);
      if (sent > 0 && failed === 0) {
        toast.success(
          isSingle
            ? `ההודעה נשלחה אוטומטית ל-${eligible[0].member.full_name}`
            : data.queued
              ? `${sent} הודעות נכנסו לתור שליחה בטוח ברקע (יגיעו לצוות בהדרגה בדקות הקרובות)`
              : `נשלחו בהצלחה ${sent} הודעות וואטסאפ אוטומטיות!`,
        );
      } else if (sent > 0 && failed > 0) {
        toast.warning(`נשלחו ${sent} הודעות, ו-${failed} נכשלו (בדוק פירוט ברשימה)`);
      } else {
        toast.error("אף הודעה לא נשלחה — בדוק את מספרי הטלפון או חיבור ה-QR ב-Green-API");
      }
      onMarkedSent();
    } catch {
      toast.error("שגיאת תקשורת מול השרת בשליחת הוואטסאפ");
    } finally {
      setBulkBusy(false);
      setSingleBusyId(null);
    }
  }

  async function openManualWa(memberId: string, waPhone: string | null, message: string, taskIds: string[]) {
    if (!waPhone) {
      await navigator.clipboard.writeText(message).catch(() => {});
      toast.error("לעובד זה לא מוגדר טלפון — ההודעה הועתקה ללוח");
      return;
    }
    window.open(`https://wa.me/${waPhone}?text=${encodeURIComponent(message)}`, "_blank", "noopener,noreferrer");
    await db
      .from("dispatch_task_crew")
      .update({ whatsapp_sent_at: new Date().toISOString() })
      .eq("crew_member_id", memberId)
      .in("task_id", taskIds);
    onMarkedSent();
  }

  async function copyGroupSummary() {
    const lines = [`סידור עבודה מרוכז — ${weekdayShort(dayDate)} ${dateShort(dayDate)}:`, ""];
    for (const task of dayTasks) {
      const typesLabel = formatTaskTypesLabel(getTaskTypes(task));
      const title = taskDisplayTitle(task, eventsMap);
      const vNames = [
        task.vehicle_id ? vehicleMap.get(task.vehicle_id)?.name : null,
        ...(task.extra_vehicle_ids ?? []).map((vid) => vehicleMap.get(vid)?.name),
      ].filter(Boolean);
      const tc = crewByTask.get(task.id) ?? [];
      const names = tc
        .map((c) => {
          const cm = crewMap.get(c.crew_member_id);
          const n = cm?.full_name ?? "";
          const kosherTag = cm?.no_smartphone ? " [ללא וואטסאפ]" : "";
          if (c.uses_personal_car) return `${n} (רכב אישי)${kosherTag}`;
          if (c.rides_with_member_id) return `${n} (נוסע עם ${crewMap.get(c.rides_with_member_id)?.full_name ?? ""})${kosherTag}`;
          return `${n}${kosherTag}`;
        })
        .filter(Boolean);
      lines.push(`• [${typesLabel}] ${title}`);
      lines.push(`  מחסן: ${timeShort(task.warehouse_time)} | התחלה: ${timeShort(task.start_time)} | רכב: ${vNames.join(" + ") || "—"}`);
      lines.push(`  צוות: ${names.join(", ") || "טרם שובץ"}`);
      lines.push("");
    }
    lines.push(WORKER_OFFICE_HOURS_FOOTER);
    await navigator.clipboard.writeText(lines.join("\n").trim());
    toast.success("הסידור המרוכז הועתק — אפשר להדביק בקבוצת הוואטסאפ");
  }

  const selectedBundles = workerBundles.filter((w) => selectedIds[w.member.id] && w.canReceiveWa);
  const eligibleCount = workerBundles.filter((w) => w.canReceiveWa).length;
  const offlineOrKosherCount = workerBundles.filter((w) => w.noWhatsapp).length;
  const missingPhoneCount = workerBundles.filter((w) => !w.waPhone && !w.noWhatsapp).length;

  function selectAllEligible() {
    const next: Record<string, boolean> = {};
    for (const w of workerBundles) next[w.member.id] = w.canReceiveWa;
    setSelectedIds(next);
  }

  function selectOnlyUnsent() {
    const next: Record<string, boolean> = {};
    for (const w of workerBundles) next[w.member.id] = w.canReceiveWa && !w.allSent;
    setSelectedIds(next);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => { if (!bulkBusy) onOpenChange(v); }}
      title={`שליחת סידור עבודה — ${weekdayShort(dayDate)} ${dateShort(dayDate)}`}
      description="שליחה אוטומטית בלחיצה אחת לכל הצוות דרך הוואטסאפ המשרדי (לעובדים ללא וואטסאפ מתווספת תזכורת לראש הצוות)"
      size="lg"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button type="button" variant="outline" onClick={copyGroupSummary} disabled={!dayTasks.length || bulkBusy}>
            <Copy className="size-4" /> העתק סידור מרוכז לקבוצה
          </Button>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={bulkBusy}>
            סגירה
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <div
          className={`rounded-xl border p-3 ${
            apiStatus.authorized
              ? "border-emerald-300 bg-emerald-50/60"
              : "border-amber-200 bg-amber-50/50"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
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
              onClick={() => void checkApiStatus()}
              disabled={apiStatus.loading || bulkBusy}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-semibold text-foreground hover:bg-muted"
            >
              <RefreshCw className={`size-3 ${apiStatus.loading ? "animate-spin" : ""}`} /> רענן חיבור
            </button>
          </div>

          {workerBundles.length > 0 ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={selectAllEligible}
                  disabled={bulkBusy}
                  className="rounded-md border border-border bg-background px-2 py-1 font-semibold hover:bg-muted"
                >
                  בחר הכל ({eligibleCount})
                </button>
                <button
                  type="button"
                  onClick={selectOnlyUnsent}
                  disabled={bulkBusy}
                  className="rounded-md border border-border bg-background px-2 py-1 font-semibold hover:bg-muted"
                >
                  רק מי שטרם נשלח לו
                </button>
                {offlineOrKosherCount > 0 ? (
                  <span className="text-[11px] font-semibold text-amber-900">
                    · {offlineOrKosherCount} ללא וואטסאפ (תזכורת לראש צוות)
                  </span>
                ) : null}
                {missingPhoneCount > 0 ? (
                  <span className="text-[11px] font-semibold text-red-700">
                    · {missingPhoneCount} חסר טלפון
                  </span>
                ) : null}
              </div>

              <Button
                type="button"
                className="bg-emerald-600 font-bold text-white hover:bg-emerald-700"
                disabled={bulkBusy || !apiStatus.authorized || selectedBundles.length === 0}
                onClick={() => void sendViaApi(selectedBundles, false)}
              >
                <Send className="size-4" />
                {bulkBusy
                  ? `מכניס לתור שליחה…`
                  : `שלח עכשיו אוטומטית (${selectedBundles.length} עובדים)`}
              </Button>
            </div>
          ) : null}
        </div>

        {!workerBundles.length ? (
          <p className="py-6 text-center text-sm text-muted-foreground">עדיין לא שובצו עובדים למשימות ביום זה.</p>
        ) : (
          <div className="max-h-[52vh] space-y-2.5 overflow-y-auto pe-1">
            {workerBundles.map((bundle) => {
              const { member, tasks, message, waPhone, noWhatsapp, canReceiveWa, allSent, someSent, latestSentAt } = bundle;
              const checked = Boolean(selectedIds[member.id]) && canReceiveWa;
              const sendRes = lastResults[member.id];
              const sentClock = latestSentAt
                ? new Intl.DateTimeFormat("he-IL", { hour: "2-digit", minute: "2-digit" }).format(new Date(latestSentAt))
                : null;

              return (
                <div
                  key={member.id}
                  className={`rounded-xl border p-3 transition-colors ${
                    noWhatsapp
                      ? "border-amber-200 bg-amber-50/35"
                      : sendRes?.ok
                        ? "border-emerald-300 bg-emerald-50/40"
                        : sendRes && !sendRes.ok
                          ? "border-red-300 bg-red-50/40"
                          : "border-border bg-muted/20"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <Checkbox
                        checked={checked}
                        disabled={!canReceiveWa || bulkBusy}
                        onCheckedChange={(v) => setSelectedIds((cur) => ({ ...cur, [member.id]: v }))}
                        label={`בחר את ${member.full_name} לשליחה אוטומטית`}
                      />
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="text-sm font-bold text-foreground">{member.full_name}</p>
                          {noWhatsapp ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-950">
                              <PhoneOff className="size-3" /> טלפון כשר / ללא וואטסאפ (מתוזכר לראש צוות)
                            </span>
                          ) : sendRes?.ok || allSent ? (
                            <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                              <Check className="size-3" /> נשלח{sentClock ? ` (${sentClock})` : ""}
                            </span>
                          ) : someSent ? (
                            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                              נוספה תחנה מאז השליחה
                            </span>
                          ) : null}
                          {sendRes && !sendRes.ok ? (
                            <span className="rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-bold text-red-800">
                              נכשל: {sendRes.error}
                            </span>
                          ) : null}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {tasks.length} תחנות ביום זה · {member.phone || "ללא טלפון מוגדר"}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={bulkBusy}
                        onClick={async () => {
                          await navigator.clipboard.writeText(message);
                          toast.success(`הסידור של ${member.full_name} הועתק`);
                        }}
                      >
                        <Copy className="size-3.5" /> העתק
                      </Button>

                      {noWhatsapp ? (
                        member.phone ? (
                          <Button asChild variant="outline" size="sm" className="border-amber-300 bg-white text-amber-950 hover:bg-amber-50">
                            <a href={`tel:${member.phone}`}>
                              <Phone className="size-3.5 text-amber-700" /> חיוג
                            </a>
                          </Button>
                        ) : null
                      ) : apiStatus.authorized && canReceiveWa ? (
                        <Button
                          type="button"
                          size="sm"
                          disabled={bulkBusy || singleBusyId === member.id}
                          className="bg-emerald-600 text-white hover:bg-emerald-700"
                          onClick={() => void sendViaApi([bundle], true)}
                        >
                          <Send className="size-3.5" />
                          {singleBusyId === member.id ? "שולח…" : "שלח אוטומטית"}
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          disabled={bulkBusy}
                          className="bg-emerald-600 text-white hover:bg-emerald-700"
                          onClick={() => openManualWa(member.id, waPhone, message, tasks.map((t) => t.id))}
                        >
                          <MessageCircle className="size-4" /> פתח בוואטסאפ
                        </Button>
                      )}
                    </div>
                  </div>

                  <details className="mt-2">
                    <summary className="cursor-pointer select-none text-[11px] font-semibold text-muted-foreground hover:text-foreground">
                      הצג תוכן הסידור ({tasks.length} תחנות)
                    </summary>
                    <pre className="mt-1.5 whitespace-pre-wrap rounded-lg border border-border/60 bg-background p-2.5 font-sans text-xs leading-relaxed text-foreground">
                      {message}
                    </pre>
                  </details>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Dialog>
  );
}

export function CrewSelfServiceView({
  myMember,
  tasks,
  taskCrew,
  unavailability,
  eventsMap,
  crewMap,
  vehicleMap,
  userId,
  userName,
  onRefresh,
}: {
  myMember: CrewMember | null;
  tasks: DispatchTask[];
  taskCrew: DispatchTaskCrew[];
  unavailability: CrewUnavailability[];
  eventsMap: Map<string, EventRow>;
  crewMap: Map<string, CrewMember>;
  vehicleMap: Map<string, CompanyVehicle>;
  userId?: string | null;
  userName?: string | null;
  onRefresh: () => void;
}) {
  const [unavailOpen, setUnavailOpen] = useState(false);
  const [eqChangeTarget, setEqChangeTarget] = useState<{ id: string; title: string } | null>(null);
  const today = todayISO();

  const crewByTask = useMemo(() => {
    const map = new Map<string, DispatchTaskCrew[]>();
    for (const row of taskCrew) {
      const list = map.get(row.task_id) ?? [];
      list.push(row);
      map.set(row.task_id, list);
    }
    return map;
  }, [taskCrew]);

  const myTasks = useMemo(() => {
    if (!myMember) return [];
    return tasks
      .filter((t) => t.task_date >= today && (crewByTask.get(t.id) ?? []).some((c) => c.crew_member_id === myMember.id))
      .sort((a, b) =>
        `${a.task_date} ${a.warehouse_time || a.start_time || ""}`.localeCompare(
          `${b.task_date} ${b.warehouse_time || b.start_time || ""}`,
        ),
      );
  }, [myMember, tasks, crewByTask, today]);

  const myUnavail = useMemo(
    () =>
      myMember
        ? unavailability
            .filter((u) => u.crew_member_id === myMember.id && u.unavailable_date >= today)
            .sort((a, b) => a.unavailable_date.localeCompare(b.unavailable_date))
        : [],
    [myMember, unavailability, today],
  );

  async function removeUnavail(id: string) {
    const { error } = await db.from("crew_unavailability").delete().eq("id", id);
    if (error) {
      toast.error("לא הצלחנו למחוק את האילוץ");
      return;
    }
    toast.success("האילוץ הוסר");
    onRefresh();
  }

  if (!myMember) {
    return (
      <EmptyState
        icon={CalendarDays}
        title="המשתמש שלך טרם קושר לכרטיס איש צוות"
        description="בקש ממנהל המערכת לקשר את המשתמש שלך לכרטיס הצוות כדי לראות משמרות ולדווח זמינות."
      />
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card p-4">
        <div>
          <h1 className="text-lg font-bold text-foreground">הסידור והזמינות שלי — {myMember.full_name}</h1>
          <p className="text-xs text-muted-foreground">כל ההקמות, ההפעלות, הרכבים, התמונות מהשטח והתפקידים שלך</p>
        </div>
        <Button type="button" variant="outline" onClick={() => setUnavailOpen(true)}>
          <Ban className="size-4 text-red-600" /> עדכון אי-זמינות / חופש
        </Button>
      </div>

      {myUnavail.length > 0 ? (
        <div className="rounded-xl border border-red-200 bg-red-50/40 p-3.5">
          <p className="mb-2 text-xs font-bold text-red-900">ימים שדיווחת בהם אי-זמינות למנהל השיבוץ:</p>
          <div className="flex flex-wrap gap-2">
            {myUnavail.map((u) => (
              <span key={u.id} className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs text-red-900">
                <strong>{weekdayShort(u.unavailable_date)} {dateShort(u.unavailable_date)}</strong>
                {!u.all_day ? `(${timeShort(u.from_time)}–${timeShort(u.to_time)})` : "(כל היום)"}
                {u.reason ? `· ${u.reason}` : ""}
                <button type="button" onClick={() => removeUnavail(u.id)} className="text-red-600 hover:text-red-800" aria-label="ביטול חסימה">
                  <Trash2 className="size-3.5" />
                </button>
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {!myTasks.length ? (
        <div className="rounded-xl border border-border bg-card">
          <EmptyState icon={CalendarDays} title="אין משימות קרובות משובצות עבורך" description="ברגע שמנהל הצוות ישבץ אותך להקמה, הפעלה או פירוק, כל הפרטים יופיעו כאן." />
        </div>
      ) : (
        <div className="space-y-3">
          {myTasks.map((task) => {
            const taskTypes = getTaskTypes(task);
            const meta = TASK_TYPE_META[taskTypes[0]];
            const cleanOps = cleanTaskOpsNotes(task.ops_notes).trim();
            const tc = crewByTask.get(task.id) ?? [];
            const mine = tc.find((c) => c.crew_member_id === myMember.id)!;
            const rideText = describeRideForMember(mine, tc, task, crewMap, vehicleMap);
            const title = taskDisplayTitle(task, eventsMap);
            const teammates = tc
              .filter((c) => c.crew_member_id !== myMember.id)
              .map((c) => crewMap.get(c.crew_member_id)?.full_name)
              .filter(Boolean);
            return (
              <div key={task.id} className={`relative overflow-hidden rounded-xl border border-border bg-card p-4 shadow-xs ${meta.border}`}>
                <span className={`pointer-events-none absolute left-3 top-2 select-none text-3xl font-black ${meta.watermarkTone}`}>
                  {formatTaskWatermark(taskTypes)}
                </span>
                <div className="relative space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {taskTypes.map((tp) => (
                        <span key={tp} className={`rounded-md border px-2.5 py-0.5 text-[13px] font-black ${TASK_TYPE_META[tp].strongBadge}`}>
                          {TASK_TYPE_META[tp].label}
                        </span>
                      ))}
                      <span className="text-xs font-semibold text-muted-foreground">
                        {weekdayShort(task.task_date)} · {dateShort(task.task_date)}
                      </span>
                    </div>
                    {task.event_id ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-8 text-xs"
                          onClick={() => setEqChangeTarget({ id: task.event_id!, title })}
                        >
                          <PackagePlus className="size-3.5 text-indigo-600" /> שינוי ציוד (+/-)
                        </Button>
                        <Button asChild size="sm" variant="outline" className="h-8 text-xs">
                          <Link to="/events/$id/crew-sheet" params={{ id: task.event_id }}>
                            <Camera className="size-3.5 text-emerald-600" /> דוח אירוע וצילום שטח
                          </Link>
                        </Button>
                      </div>
                    ) : null}
                  </div>
                  <p className="text-base font-bold text-foreground">{title}</p>
                  <p className="text-xs font-medium text-foreground">
                    {task.warehouse_time ? `התייצבות במחסן: ${timeShort(task.warehouse_time)} · ` : ""}
                    {task.start_time ? `התחלה: ${timeShort(task.start_time)}` : ""}
                    {task.end_time ? ` · סיום משוער: ${timeShort(task.end_time)}` : ""}
                  </p>
                  {mine.task_roles.length ? (
                    <div className="flex flex-wrap gap-1">
                      {mine.task_roles.map((r) => (
                        <span key={r} className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-900">
                          <Check className="me-0.5 inline size-3" /> {r}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <div className="flex items-center gap-1.5 rounded-lg bg-background/80 px-2.5 py-1.5 text-xs font-medium text-foreground">
                    {mine.uses_personal_car ? <Car className="size-4 shrink-0 text-indigo-600" /> : <Truck className="size-4 shrink-0 text-muted-foreground" />}
                    <span>{rideText}</span>
                  </div>
                  {teammates.length ? <p className="text-xs text-muted-foreground">צוות איתך: {teammates.join(", ")}</p> : null}
                  {task.equipment_notes ? <p className="rounded bg-amber-50 px-2.5 py-1 text-xs text-amber-900">ציוד/תצורה: {task.equipment_notes}</p> : null}
                  {cleanOps ? <p className="text-xs text-muted-foreground">הערות תפעול: {cleanOps}</p> : null}
                  {mine.personal_note ? <p className="text-xs font-semibold text-indigo-800">דגש אישי עבורך: {mine.personal_note}</p> : null}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <UnavailabilityDialog
        open={unavailOpen}
        onOpenChange={setUnavailOpen}
        crewMembers={[myMember]}
        fixedMemberId={myMember.id}
        userId={userId}
        onSaved={onRefresh}
      />

      <EquipmentChangeDialog
        open={!!eqChangeTarget}
        onOpenChange={(v) => { if (!v) setEqChangeTarget(null); }}
        eventId={eqChangeTarget?.id ?? null}
        eventTitle={eqChangeTarget?.title}
        source="field"
        userId={userId}
        userName={userName || myMember.full_name}
        onSaved={onRefresh}
      />
    </div>
  );
}

export function crewBoardDisplayName(
  member: CrewMember,
  allCrew: CrewMember[],
  profileByUserId?: Map<string, Profile>,
): string {
  const ownNick = member.nickname?.trim();
  if (ownNick) return ownNick;

  const profNick = member.user_id ? profileByUserId?.get(member.user_id)?.nickname?.trim() : undefined;
  if (profNick) return profNick;

  const parts = member.full_name.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return member.full_name.trim();

  const first = parts[0];
  const sameFirstCount = allCrew.filter((c) => {
    const cNick = c.nickname?.trim() || (c.user_id ? profileByUserId?.get(c.user_id)?.nickname?.trim() : "");
    if (cNick) return false;
    const cFirst = c.full_name.trim().split(/\s+/)[0] ?? "";
    return cFirst === first;
  }).length;

  if (sameFirstCount > 1) {
    const lastInitial = parts[parts.length - 1]?.charAt(0) ?? "";
    return lastInitial ? `${first} ${lastInitial}.` : first;
  }
  return first;
}

export function CrewMemberScheduleDialog({
  member,
  shortName,
  selectedDay,
  boardRangeLabel,
  boardDayKeys,
  tasks,
  crewByTask,
  unavailability,
  eventsMap,
  crewMap,
  vehicleMap,
  canEdit,
  onClose,
  onSelectEditTask,
  onOpenAddUnavail,
  onRefresh,
}: {
  member: CrewMember | null;
  shortName: string;
  selectedDay: string;
  boardRangeLabel: string;
  boardDayKeys: string[];
  tasks: DispatchTask[];
  crewByTask: Map<string, DispatchTaskCrew[]>;
  unavailability: CrewUnavailability[];
  eventsMap: Map<string, EventRow>;
  crewMap: Map<string, CrewMember>;
  vehicleMap: Map<string, CompanyVehicle>;
  canEdit: boolean;
  onClose: () => void;
  onSelectEditTask: (task: DispatchTask) => void;
  onOpenAddUnavail: (memberId: string) => void;
  onRefresh: () => void;
}) {
  if (!member) return null;

  const dayKeySet = new Set(boardDayKeys);
  const memberTasksAll = tasks
    .filter((t) => (crewByTask.get(t.id) ?? []).some((c) => c.crew_member_id === member.id))
    .sort((a, b) =>
      `${a.task_date} ${a.warehouse_time || a.start_time || "99:99"}`.localeCompare(
        `${b.task_date} ${b.warehouse_time || b.start_time || "99:99"}`,
      ),
    );

  const selectedDayTasks = memberTasksAll.filter((t) => t.task_date === selectedDay);
  const otherRangeTasks = memberTasksAll.filter((t) => t.task_date !== selectedDay && dayKeySet.has(t.task_date));
  const memberUnavailDay = unavailability.filter(
    (u) => u.crew_member_id === member.id && u.unavailable_date === selectedDay,
  );
  const memberUnavailRange = unavailability.filter(
    (u) => u.crew_member_id === member.id && u.unavailable_date !== selectedDay && dayKeySet.has(u.unavailable_date),
  );

  async function deleteUnavail(id: string) {
    const { error } = await db.from("crew_unavailability").delete().eq("id", id);
    if (error) {
      toast.error("לא הצלחנו להסיר את האילוץ");
      return;
    }
    toast.success("האילוץ הוסר");
    onRefresh();
  }

  function renderTaskRow(task: DispatchTask, showDate: boolean) {
    const taskTypes = getTaskTypes(task);
    const meta = TASK_TYPE_META[taskTypes[0]];
    const tc = crewByTask.get(task.id) ?? [];
    const mine = tc.find((c) => c.crew_member_id === member!.id);
    const title = taskDisplayTitle(task, eventsMap);
    const ride = mine ? describeRideForMember(mine, tc, task, crewMap, vehicleMap) : "";
    const times = [
      task.warehouse_time ? `מחסן: ${timeShort(task.warehouse_time)}` : null,
      task.start_time ? `התחלה: ${timeShort(task.start_time)}` : null,
      task.end_time ? `סיום: ${timeShort(task.end_time)}` : null,
    ].filter(Boolean);

    return (
      <div
        key={task.id}
        className={`rounded-xl border border-border bg-background p-3 shadow-2xs ${meta.border}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {taskTypes.map((tp) => (
              <span key={tp} className={`rounded-md border px-2 py-0.5 text-xs font-extrabold ${TASK_TYPE_META[tp].strongBadge}`}>
                {TASK_TYPE_META[tp].label}
              </span>
            ))}
            {showDate ? (
              <span className="text-xs font-bold text-foreground">
                {weekdayShort(task.task_date)} · {dateShort(task.task_date)}
              </span>
            ) : null}
            {times.length > 0 ? (
              <span className="inline-flex items-center gap-1 rounded bg-white/90 px-2 py-0.5 text-xs font-semibold text-foreground">
                <Clock className="size-3 text-muted-foreground" />
                {times.join(" | ")}
              </span>
            ) : (
              <span className="text-xs text-muted-foreground">ללא שעה מוגדרת</span>
            )}
          </div>
          {canEdit ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 bg-white px-2.5 text-xs"
              onClick={() => {
                onClose();
                onSelectEditTask(task);
              }}
            >
              <Edit3 className="size-3.5" /> פתח משימה
            </Button>
          ) : null}
        </div>

        <p className="mt-1.5 text-sm font-bold text-foreground">{title}</p>

        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {mine?.task_roles?.length ? (
            <span className="rounded bg-indigo-50 px-2 py-0.5 font-semibold text-indigo-900">
              {mine.task_roles.join(" · ")}
            </span>
          ) : null}
          {ride ? (
            <span className="inline-flex items-center gap-1 text-foreground/85">
              {mine?.uses_personal_car ? <Car className="size-3.5 text-indigo-600" /> : <Truck className="size-3.5 text-muted-foreground" />}
              {ride}
            </span>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <Dialog
      open={Boolean(member)}
      onOpenChange={(v) => { if (!v) onClose(); }}
      title={`${member.full_name}${shortName && shortName !== member.full_name ? ` (${shortName})` : ""}`}
      description={`פירוט שיבוצים, שעות ואילוצים · ${weekdayShort(selectedDay)} ${dateShort(selectedDay)}${member.phone ? ` · ${member.phone}` : ""}${member.no_smartphone ? " · ללא וואטסאפ" : ""}`}
      size="lg"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          {canEdit ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                const id = member.id;
                onClose();
                onOpenAddUnavail(id);
              }}
            >
              <Ban className="size-3.5 text-red-600" /> הוסף אילוץ / חופש לעובד
            </Button>
          ) : <span />}
          <Button type="button" variant="outline" onClick={onClose}>
            סגירה
          </Button>
        </div>
      }
    >
      <div className="max-h-[68vh] space-y-4 overflow-y-auto pe-1">
        {memberUnavailDay.length > 0 ? (
          <div className="rounded-xl border border-red-200 bg-red-50/70 p-3">
            <p className="mb-1.5 text-xs font-extrabold text-red-900">
              חסום / לא זמין ביום הנבחר ({weekdayShort(selectedDay)} {dateShort(selectedDay)}):
            </p>
            <div className="space-y-1.5">
              {memberUnavailDay.map((u) => (
                <div key={u.id} className="flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs text-red-950">
                  <span>
                    <strong>{u.all_day ? "כל היום" : `${timeShort(u.from_time)}–${timeShort(u.to_time)}`}</strong>
                    {u.reason ? ` · ${u.reason}` : ""}
                  </span>
                  {canEdit ? (
                    <button
                      type="button"
                      onClick={() => void deleteUnavail(u.id)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-red-700 hover:bg-red-50"
                    >
                      <Trash2 className="size-3.5" /> הסר
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        ) : null}

        <div>
          <h3 className="mb-2 text-xs font-extrabold text-foreground">
            משימות משובצות ליום הנבחר — {weekdayShort(selectedDay)} {dateShort(selectedDay)} ({selectedDayTasks.length})
          </h3>
          {selectedDayTasks.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border bg-muted/20 px-3 py-4 text-center text-xs text-muted-foreground">
              העובד אינו משובץ לאף משימה ביום זה — פנוי לשיבוץ.
            </p>
          ) : (
            <div className="space-y-2">{selectedDayTasks.map((t) => renderTaskRow(t, false))}</div>
          )}
        </div>

        <div className="border-t border-border pt-3">
          <h3 className="mb-2 text-xs font-extrabold text-muted-foreground">
            שאר השיבוצים והאילוצים בטווח הלוח המוצג ({boardRangeLabel}) — {otherRangeTasks.length} משימות
          </h3>
          {memberUnavailRange.length > 0 ? (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {memberUnavailRange.map((u) => (
                <span key={u.id} className="inline-flex items-center gap-1 rounded-full border border-red-200 bg-red-50 px-2.5 py-0.5 text-[11px] font-semibold text-red-900">
                  ⛔ {weekdayShort(u.unavailable_date)} {dateShort(u.unavailable_date).slice(0, 5)}
                  {!u.all_day ? ` (${timeShort(u.from_time)}–${timeShort(u.to_time)})` : ""}
                  {u.reason ? ` · ${u.reason}` : ""}
                </span>
              ))}
            </div>
          ) : null}

          {otherRangeTasks.length === 0 ? (
            <p className="text-xs text-muted-foreground">אין שיבוצים נוספים בטווח ימים זה.</p>
          ) : (
            <div className="space-y-2">{otherRangeTasks.map((t) => renderTaskRow(t, true))}</div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
// END OF FILE - src/components/office/office-window.tsx
