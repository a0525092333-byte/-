import { useState } from "react";
import {
  AlertTriangle, CalendarDays, Check, ChevronLeft, ChevronRight,
  LayoutList, Plus, Table2, Truck, Users,
} from "lucide-react";
import { toast } from "sonner";
import { dateShort, sameDisplayName, timeShort, weekdayShort } from "@/lib/format";
import {
  TASK_TYPE_META, cleanTaskOpsNotes, encodeTaskOpsNotes,
  getTaskTypes, taskDisplayTitle,
} from "./office-window";
import type {
  CompanyVehicle, CrewMember, CrewUnavailability, DispatchTask,
  DispatchTaskCrew, DispatchTaskType, EventRow,
} from "@/lib/types";

export type TaskDayDraftShape = {
  id?: string;
  event_id: string;
  task_date: string;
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
  crew: {
    crew_member_id: string;
    task_roles: string[];
    uses_personal_car: boolean;
  }[];
};

function normalizeHm(t: string | null | undefined): string | null {
  if (!t) return null;
  const clean = String(t).trim().slice(0, 5);
  return /^\d{2}:\d{2}$/.test(clean) ? clean : null;
}

function toMinutes(hm: string): number {
  const [h, m] = hm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

function formatSchedule(task: { warehouse_time?: string | null; start_time?: string | null; end_time?: string | null }): string | null {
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

/**
 * סרגל עליון קבוע (מתחת לכותרת החלון) לרוחב כל המודאל —
 * מציג תמיד את זמינות כל העובדים והרכבים של אותו יום בלי שייעלמו בגלילה,
 * ומשחרר את מלוא הגובה של העמודה הימנית עבור טבלת משימות היום.
 */
export function TaskTopResourcesBar({
  form,
  dayTasks,
  dayUnavail,
  activeCrew,
  shortNameOf,
  crewByTask,
  vehicles,
  eventsMap,
  canEdit,
  onToggleCrewMember,
  onTogglePrimaryVehicle,
  onToggleExtraVehicle,
}: {
  form: TaskDayDraftShape;
  dayTasks: DispatchTask[];
  dayUnavail: CrewUnavailability[];
  activeCrew: CrewMember[];
  shortNameOf: (memberId: string) => string;
  crewByTask: Map<string, DispatchTaskCrew[]>;
  vehicles: CompanyVehicle[];
  eventsMap: Map<string, EventRow>;
  canEdit: boolean;
  onToggleCrewMember: (memberId: string) => void;
  onTogglePrimaryVehicle: (vehicleId: string) => void;
  onToggleExtraVehicle: (vehicleId: string) => void;
}) {
  const otherTasks = dayTasks.filter((t) => t.id !== form.id);
  const formStartHm = normalizeHm(form.warehouse_time) ?? normalizeHm(form.start_time);
  const formEndHm = normalizeHm(form.end_time);

  const crewStatuses = activeCrew.map((m) => {
    const selectedInForm = form.crew.some((c) => c.crew_member_id === m.id);
    const blocked = dayUnavail.find((u) => u.crew_member_id === m.id);
    const memberOther = otherTasks
      .filter((t) => (crewByTask.get(t.id) ?? []).some((c) => c.crew_member_id === m.id))
      .map((t) => ({
        title: taskDisplayTitle(t, eventsMap),
        hours: formatSchedule(t),
        overlaps: timesOverlap(formStartHm, formEndHm, t.warehouse_time || t.start_time, t.end_time),
      }));
    const hasOverlap = memberOther.some((x) => x.overlaps);
    const kind = selectedInForm
      ? "selected"
      : blocked
        ? "blocked"
        : hasOverlap
          ? "conflict"
          : memberOther.length > 0
            ? "free_in_window"
            : "free_all_day";
    return { member: m, shortName: shortNameOf(m.id), selectedInForm, blocked, memberOther, kind } as const;
  });

  const freeAllDayCount = crewStatuses.filter((c) => c.kind === "free_all_day").length;
  const freeInWindowCount = crewStatuses.filter((c) => c.kind === "free_in_window").length;

  return (
    <div className="shrink-0 space-y-1.5 border-b border-border bg-muted/25 px-3.5 py-2 sm:px-5">
      {/* שורה 1: רשימת עובדים וזמינות יומית */}
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 text-[11.5px] font-extrabold text-foreground">
              <Users className="size-3.5 text-emerald-600" />
              צוות היום ({weekdayShort(form.task_date)} {dateShort(form.task_date).slice(0, 5)}):
            </span>
            <span className="text-[11px] font-bold text-emerald-700">
              {freeAllDayCount} פנויים כל היום
              {freeInWindowCount > 0 ? ` · ${freeInWindowCount} פנויים בשעה זו` : ""}
              {form.crew.length > 0 ? ` · ${form.crew.length} משובצים למשימה` : ""}
            </span>
          </div>

          <div className="hidden flex-wrap items-center gap-2.5 text-[10px] font-semibold text-muted-foreground sm:flex">
            <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-emerald-500" /> פנוי כל היום</span>
            <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-sky-500" /> פנוי בשעה זו</span>
            <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-rose-500" /> חפיפת שעות</span>
            <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-primary" /> משובץ כאן</span>
          </div>
        </div>

        <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto pe-0.5">
          {crewStatuses.map((st) => {
            const otherSummary = st.memberOther
              .map((ot) => `${ot.title}${ot.hours ? ` (${ot.hours})` : ""}`)
              .join(" | ");

            const tip =
              st.kind === "selected"
                ? `${st.member.full_name} — משובץ למשימה זו${otherSummary ? ` | בנוסף היום: ${otherSummary}` : ""} (לחץ להסרה)`
                : st.kind === "blocked"
                  ? `${st.member.full_name} — לא זמין: ${st.blocked?.reason || "חופש/אילוץ"}${st.blocked && !st.blocked.all_day ? ` (${timeShort(st.blocked.from_time)}–${timeShort(st.blocked.to_time)})` : ""}`
                  : st.kind === "conflict"
                    ? `⚠ חפיפת שעות! ${st.member.full_name} כבר משובץ ב: ${otherSummary}`
                    : st.kind === "free_in_window"
                      ? `${st.member.full_name} — משובץ בשעה אחרת היום (${otherSummary}) ופנוי בחלון הזמן שלך`
                      : `${st.member.full_name} — פנוי כל היום לשיבוץ`;

            const pillClass =
              st.kind === "selected"
                ? "border-primary bg-primary text-primary-foreground shadow-2xs"
                : st.kind === "free_all_day"
                  ? "border-emerald-300 bg-emerald-50 text-emerald-950 hover:bg-emerald-100"
                  : st.kind === "free_in_window"
                    ? "border-sky-300 bg-sky-50 text-sky-950 hover:bg-sky-100"
                    : st.kind === "conflict"
                      ? "border-rose-300 bg-rose-50 text-rose-900 hover:bg-rose-100"
                      : "border-red-200 bg-red-50/70 text-red-800 line-through opacity-75";

            return (
              <button
                key={st.member.id}
                type="button"
                disabled={!canEdit}
                title={tip}
                onClick={() => {
                  if (st.blocked && !st.selectedInForm) {
                    toast.warning(`שים לב: ${st.member.full_name} דיווח אי-זמינות (${st.blocked.reason || "ללא סיבה"})`);
                  } else if (st.kind === "conflict" && !st.selectedInForm) {
                    toast.warning(`שים לב: ל-${st.member.full_name} יש חפיפת שעות עם ${otherSummary}`);
                  }
                  onToggleCrewMember(st.member.id);
                }}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-bold transition-all disabled:cursor-default ${pillClass}`}
              >
                {st.selectedInForm ? <Check className="size-3 shrink-0" /> : null}
                {st.kind === "conflict" ? <AlertTriangle className="size-3 shrink-0 text-rose-600" /> : null}
                <span>{st.shortName}</span>
                {!st.selectedInForm && st.memberOther.length > 0 ? (
                  <span dir="ltr" className="num rounded bg-white/85 px-1 text-[9.5px] font-extrabold text-foreground/80">
                    {st.memberOther[0]?.hours || `×${st.memberOther.length}`}
                  </span>
                ) : null}
                {st.blocked ? <span className="no-underline text-[9.5px]">⛔</span> : null}
              </button>
            );
          })}
        </div>
      </div>

      {/* שורה 2: רשימת רכבים קבועה לבחירת רכב ראשי / משלים */}
      <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-1.5">
        <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-muted-foreground">
          <Truck className="size-3.5 text-foreground/75" />
          רכבים היום (לחיצה = רכב ראשי):
        </span>

        {vehicles.map((v) => {
          const isPrimary = form.vehicle_id === v.id;
          const isExtra = form.extra_vehicle_ids.includes(v.id);
          const vOther = otherTasks.filter((t) => t.vehicle_id === v.id || (t.extra_vehicle_ids ?? []).includes(v.id));
          const vOverlaps = vOther.some((t) =>
            timesOverlap(formStartHm, formEndHm, t.warehouse_time || t.start_time, t.end_time),
          );
          const vHours = vOther.map((t) => formatSchedule(t)).filter(Boolean).join(", ");
          return (
            <button
              key={v.id}
              type="button"
              disabled={!canEdit}
              onClick={() => onTogglePrimaryVehicle(v.id)}
              title={
                vOther.length
                  ? `${v.name} — משובץ גם ב: ${vOther.map((t) => `${taskDisplayTitle(t, eventsMap)} (${formatSchedule(t) || "ללא שעה"})`).join(" · ")}`
                  : `${v.name} — פנוי כל היום`
              }
              className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-0.5 text-[11px] font-bold transition-colors disabled:cursor-default ${
                isPrimary
                  ? "border-primary bg-primary text-primary-foreground shadow-2xs"
                  : isExtra
                    ? "border-indigo-500 bg-indigo-100 text-indigo-950"
                    : vOverlaps
                      ? "border-rose-300 bg-rose-50 text-rose-900 hover:bg-rose-100"
                      : vOther.length > 0
                        ? "border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100"
                        : "border-emerald-300 bg-emerald-50 text-emerald-950 hover:bg-emerald-100"
              }`}
            >
              {isPrimary ? <Check className="size-3 shrink-0" /> : <Truck className="size-3 shrink-0" />}
              <span>{v.name}</span>
              {isExtra ? <span className="text-[9.5px] font-extrabold">(משלים)</span> : null}
              {!isPrimary && !isExtra && vOther.length > 0 ? (
                <span dir="ltr" className="num text-[9.5px] opacity-85">({vHours || vOther.length})</span>
              ) : null}
            </button>
          );
        })}

        {form.vehicle_id && canEdit ? (
          <div className="ms-1 flex flex-wrap items-center gap-1 border-s border-border ps-2">
            <span className="text-[10.5px] font-semibold text-muted-foreground">+ משלים:</span>
            {vehicles
              .filter((v) => v.id !== form.vehicle_id)
              .map((v) => {
                const checked = form.extra_vehicle_ids.includes(v.id);
                return (
                  <button
                    key={`extra-${v.id}`}
                    type="button"
                    onClick={() => onToggleExtraVehicle(v.id)}
                    className={`rounded-md border px-1.5 py-0.2 text-[10.5px] font-bold transition-colors ${
                      checked
                        ? "border-indigo-500 bg-indigo-100 text-indigo-950"
                        : "border-border bg-background text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    +{v.name}
                  </button>
                );
              })}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * עמודה ימנית נקייה ומרווחת — מוקדשת ב-100% מהגובה שלה לטבלת משימות היום!
 */
export function TaskDayOverviewPanel({
  form,
  dayTasks,
  crewMap,
  shortNameOf,
  crewByTask,
  vehicleMap,
  eventsMap,
  clientsMap,
  canEdit,
  onShiftDate,
  onSelectOtherTask,
  onCreateNewOnDay,
}: {
  form: TaskDayDraftShape;
  dayTasks: DispatchTask[];
  crewMap: Map<string, CrewMember>;
  shortNameOf: (memberId: string) => string;
  crewByTask: Map<string, DispatchTaskCrew[]>;
  vehicleMap: Map<string, CompanyVehicle>;
  eventsMap: Map<string, EventRow>;
  clientsMap: Map<string, string>;
  canEdit: boolean;
  onShiftDate: (deltaDays: number) => void;
  onSelectOtherTask: (task: DispatchTask) => void;
  onCreateNewOnDay: () => void;
}) {
  const [mode, setMode] = useState<"table" | "cards">("table");

  const dayDate = form.task_date;
  const otherTasks = dayTasks.filter((t) => t.id !== form.id);

  const draftEncoded = encodeTaskOpsNotes(form.task_types, form.ops_notes);
  const draftEvent = form.event_id ? eventsMap.get(form.event_id) : undefined;
  const draftBaseTitle =
    form.title_override.trim() ||
    draftEvent?.venue?.trim() ||
    draftEvent?.title?.trim() ||
    "משימה חדשה (בעריכה)";
  const draftRawClient =
    (draftEvent?.client_id ? clientsMap.get(draftEvent.client_id)?.trim() : "") ||
    draftEvent?.title?.trim() ||
    "";
  const draftClientLine = draftRawClient && !sameDisplayName(draftRawClient, draftBaseTitle) ? draftRawClient : null;
  const draftVehicleIds = [
    form.vehicle_id,
    ...form.extra_vehicle_ids.filter((v) => v && v !== form.vehicle_id),
  ].filter(Boolean);

  const rawItems = [
    ...otherTasks.map((t) => {
      const ev = t.event_id ? eventsMap.get(t.event_id) : undefined;
      const base = t.title_override?.trim() || ev?.venue?.trim() || ev?.title?.trim() || "משימת תפעול";
      const rawCl = (ev?.client_id ? clientsMap.get(ev.client_id)?.trim() : "") || ev?.title?.trim() || "";
      const vIds = [t.vehicle_id, ...(t.extra_vehicle_ids ?? [])].filter((x): x is string => Boolean(x));
      const tc = crewByTask.get(t.id) ?? [];
      const wh = normalizeHm(t.warehouse_time);
      const st = normalizeHm(t.start_time);
      const en = normalizeHm(t.end_time);
      return {
        id: t.id,
        isCurrent: false,
        sourceTask: t as DispatchTask | null,
        types: getTaskTypes(t),
        title: base,
        clientLine: rawCl && !sameDisplayName(rawCl, base) ? rawCl : null,
        subLoc: t.sub_location?.trim() || null,
        wh,
        st,
        en,
        scheduleText: formatSchedule(t),
        primarySortTime: wh ?? st ?? en ?? "99:99",
        vehicleIds: vIds,
        vehicleNames: vIds.map((vid) => vehicleMap.get(vid)?.name).filter((x): x is string => Boolean(x)),
        crewRows: tc.map((c) => ({
          memberId: c.crew_member_id,
          shortName: shortNameOf(c.crew_member_id),
          fullName: crewMap.get(c.crew_member_id)?.full_name ?? shortNameOf(c.crew_member_id),
          isLead: c.task_roles.some((r) => r.includes("ראש צוות")),
          usesPersonalCar: Boolean(c.uses_personal_car),
          roles: c.task_roles ?? [],
        })),
        equipmentNotes: t.equipment_notes?.trim() || null,
        opsNotes: cleanTaskOpsNotes(t.ops_notes).trim() || null,
      };
    }),
    {
      id: form.id ?? "__draft__",
      isCurrent: true,
      sourceTask: null as DispatchTask | null,
      types: form.task_types.length ? form.task_types : [draftEncoded.primaryType],
      title: draftBaseTitle,
      clientLine: draftClientLine,
      subLoc: form.sub_location.trim() || null,
      wh: normalizeHm(form.warehouse_time),
      st: normalizeHm(form.start_time),
      en: normalizeHm(form.end_time),
      scheduleText: formatSchedule(form),
      primarySortTime:
        normalizeHm(form.warehouse_time) ??
        normalizeHm(form.start_time) ??
        normalizeHm(form.end_time) ??
        "99:99",
      vehicleIds: draftVehicleIds,
      vehicleNames: draftVehicleIds.map((vid) => vehicleMap.get(vid)?.name).filter((x): x is string => Boolean(x)),
      crewRows: form.crew.map((c) => ({
        memberId: c.crew_member_id,
        shortName: shortNameOf(c.crew_member_id),
        fullName: crewMap.get(c.crew_member_id)?.full_name ?? shortNameOf(c.crew_member_id),
        isLead: c.task_roles.some((r) => r.includes("ראש צוות")),
        usesPersonalCar: c.uses_personal_car,
        roles: c.task_roles,
      })),
      equipmentNotes: form.equipment_notes.trim() || null,
      opsNotes: form.ops_notes.trim() || null,
    },
  ].sort((a, b) => {
    if (a.primarySortTime !== b.primarySortTime) return a.primarySortTime.localeCompare(b.primarySortTime);
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? 1 : -1;
    return a.title.localeCompare(b.title, "he");
  });

  const dayItems = rawItems.map((item) => {
    const iStart = item.wh ?? item.st;
    const myVeh = new Set(item.vehicleIds);
    const myCrew = new Set(item.crewRows.map((c) => c.memberId));
    let hasConflict = false;
    for (const other of rawItems) {
      if (other.id === item.id) continue;
      if (!timesOverlap(iStart, item.en, other.wh ?? other.st, other.en)) continue;
      if (other.vehicleIds.some((v) => myVeh.has(v)) || other.crewRows.some((c) => myCrew.has(c.memberId))) {
        hasConflict = true;
        break;
      }
    }
    return { ...item, hasConflict };
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2">
        <div className="flex items-center gap-1.5">
          <CalendarDays className="size-4 text-primary" />
          <span className="text-xs font-extrabold text-foreground">
            משימות היום — {weekdayShort(dayDate)} {dateShort(dayDate)}
          </span>
          <span className="rounded-full bg-primary/10 px-2 py-0.2 text-[10.5px] font-extrabold text-primary">
            {dayItems.length}
          </span>
        </div>

        <div className="flex items-center gap-1">
          {canEdit && form.id ? (
            <button
              type="button"
              onClick={onCreateNewOnDay}
              className="inline-flex items-center gap-0.5 rounded-md border border-border bg-background px-2 py-0.5 text-[10.5px] font-bold text-primary hover:bg-muted"
              title="הוסף משימה חדשה ליום זה"
            >
              <Plus className="size-3" /> משימה
            </button>
          ) : null}

          {canEdit ? (
            <>
              <button
                type="button"
                title="העבר תאריך משימה ליום הקודם"
                onClick={() => onShiftDate(-1)}
                className="rounded border border-border bg-background p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <ChevronRight className="size-3.5" />
              </button>
              <button
                type="button"
                title="העבר תאריך משימה ליום הבא"
                onClick={() => onShiftDate(1)}
                className="rounded border border-border bg-background p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <ChevronLeft className="size-3.5" />
              </button>
            </>
          ) : null}

          <div className="ms-0.5 inline-flex rounded-lg border border-border bg-background p-0.5">
            <button
              type="button"
              onClick={() => setMode("table")}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-bold ${
                mode === "table" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Table2 className="size-3" /> טבלה
            </button>
            <button
              type="button"
              onClick={() => setMode("cards")}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-bold ${
                mode === "cards" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <LayoutList className="size-3" /> פירוט
            </button>
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto bg-card">
        {mode === "table" ? (
          <table className="w-full text-xs">
            <thead className="sticky top-0 z-10 bg-muted/90 backdrop-blur-xs">
              <tr className="border-b border-border text-[10.5px] font-bold text-muted-foreground">
                <th className="px-2.5 py-2 text-start">שעות</th>
                <th className="px-2 py-2 text-start">אירוע ופעולה</th>
                <th className="px-2 py-2 text-start">רכב</th>
                <th className="px-2.5 py-2 text-start">צוות משובץ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {dayItems.map((item) => (
                <tr
                  key={item.id}
                  onClick={() => { if (!item.isCurrent && item.sourceTask) onSelectOtherTask(item.sourceTask); }}
                  title={item.isCurrent ? "המשימה שבעריכה כעת" : "לחץ למעבר לעריכת משימה זו"}
                  className={`align-top transition-colors ${
                    item.isCurrent
                      ? "bg-primary/[0.08] ring-1 ring-inset ring-primary/40"
                      : "cursor-pointer hover:bg-muted/50"
                  }`}
                >
                  <td className="whitespace-nowrap px-2.5 py-2">
                    <div className="flex items-center gap-1">
                      {item.hasConflict ? (
                        <span title="חפיפת שעות של עובד או רכב!">
                          <AlertTriangle className="size-3.5 shrink-0 text-rose-600" />
                        </span>
                      ) : null}
                      <span dir="ltr" className="num text-[11px] font-extrabold text-foreground">
                        {item.scheduleText || "ללא שעה"}
                      </span>
                    </div>
                    {item.isCurrent ? (
                      <span className="mt-1 inline-block rounded bg-primary px-1.5 py-0.2 text-[9.5px] font-extrabold text-primary-foreground">
                        בעריכה כעת
                      </span>
                    ) : null}
                  </td>

                  <td className="min-w-[130px] px-2 py-2">
                    <div className="mb-0.5 flex flex-wrap gap-0.5">
                      {item.types.map((tp) => (
                        <span key={tp} className={`rounded border px-1.5 py-0.2 text-[10px] font-black ${TASK_TYPE_META[tp].strongBadge}`}>
                          {TASK_TYPE_META[tp].label}
                        </span>
                      ))}
                    </div>
                    {item.clientLine ? <p className="truncate text-[10.5px] font-extrabold text-indigo-950">{item.clientLine}</p> : null}
                    <p className="line-clamp-2 text-[11.5px] font-bold leading-snug text-foreground">{item.title}</p>
                    {item.subLoc && !item.title.includes(item.subLoc) ? (
                      <p className="text-[10px] font-semibold text-indigo-800">📍 {item.subLoc}</p>
                    ) : null}
                  </td>

                  <td className="whitespace-nowrap px-2 py-2 text-[11px] font-semibold text-foreground/85">
                    {item.vehicleNames.length ? item.vehicleNames.join(" + ") : <span className="text-muted-foreground">—</span>}
                  </td>

                  <td className="min-w-[120px] px-2.5 py-2">
                    {item.crewRows.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {item.crewRows.map((c) => (
                          <span
                            key={c.memberId}
                            title={`${c.fullName}${c.roles.length ? ` (${c.roles.join(" · ")})` : ""}`}
                            className={`inline-flex items-center rounded px-1.5 py-0.2 text-[10.5px] font-bold ${
                              c.isLead ? "bg-amber-100 text-amber-950 ring-1 ring-amber-300/70" : "bg-muted text-foreground"
                            }`}
                          >
                            {c.isLead ? "★ " : ""}{c.shortName}{c.usesPersonalCar ? " 🚗" : ""}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span className="inline-block rounded bg-amber-100/80 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-900">
                        חסר צוות
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="divide-y divide-border/60">
            {dayItems.map((item) => (
              <div
                key={item.id}
                onClick={() => { if (!item.isCurrent && item.sourceTask) onSelectOtherTask(item.sourceTask); }}
                className={`space-y-1.5 p-2.5 transition-colors ${
                  item.isCurrent ? "bg-primary/[0.08] ring-1 ring-inset ring-primary/40" : "cursor-pointer hover:bg-muted/40"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <div className="flex flex-wrap items-center gap-1">
                    {item.isCurrent ? (
                      <span className="rounded bg-primary px-1.5 py-0.2 text-[9.5px] font-extrabold text-primary-foreground">
                        בעריכה כעת
                      </span>
                    ) : null}
                    {item.types.map((tp) => (
                      <span key={tp} className={`rounded border px-1.5 py-0.2 text-[10.5px] font-black ${TASK_TYPE_META[tp].strongBadge}`}>
                        {TASK_TYPE_META[tp].label}
                      </span>
                    ))}
                  </div>
                  <span dir="ltr" className="num text-[11px] font-extrabold text-foreground">
                    {item.hasConflict ? "⚠ " : ""}{item.scheduleText || "ללא שעה"}
                  </span>
                </div>
                <p className="text-xs font-extrabold text-foreground">
                  {item.clientLine ? `${item.clientLine} · ` : ""}{item.title}{item.subLoc ? ` (${item.subLoc})` : ""}
                </p>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  {item.vehicleNames.length > 0 ? <span className="font-semibold text-foreground/85">🚚 {item.vehicleNames.join(" + ")}</span> : null}
                  {item.crewRows.length > 0 ? (
                    item.crewRows.map((c) => (
                      <span key={c.memberId} className={`rounded px-1.5 py-0.2 text-[10.5px] font-bold ${c.isLead ? "bg-amber-100 text-amber-950" : "bg-muted text-foreground"}`}>
                        {c.isLead ? "★ " : ""}{c.shortName}{c.usesPersonalCar ? " 🚗" : ""}
                      </span>
                    ))
                  ) : (
                    <span className="rounded bg-amber-100 px-1.5 py-0.2 text-[10px] font-bold text-amber-900">חסר צוות</span>
                  )}
                </div>
                {item.equipmentNotes ? <p className="text-[10.5px] font-semibold text-purple-900">ציוד: {item.equipmentNotes}</p> : null}
                {item.opsNotes ? <p className="text-[10.5px] text-muted-foreground">דגשים: {item.opsNotes}</p> : null}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
// END OF FILE - src/components/office/task-day-panel.tsx
