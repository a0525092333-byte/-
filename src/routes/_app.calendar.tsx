import { cn } from "@/lib/utils";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { addMonths, format, subMonths } from "date-fns";
import { ChevronLeft, ChevronRight, Clock, MapPin, Plus, Printer, Star, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/hooks/use-session";
import { useClients, useCrewMembers, useEventDayCrew, useEventDays, useEvents, useMeetings, useProfiles, useShifts } from "@/hooks/use-data";
import { db } from "@/integrations/neon/client";
import { dateKey, dateLong, dateShort, monthLabel, sameDisplayName, timeShort, todayISO } from "@/lib/format";
import { calendarContent } from "@/content/calendar";
import { isFullScope } from "@/lib/scope";
import { calendarScopeForRole } from "@/lib/calendar-scope";
import { getHebrewDate, getHebrewMonthLabel, getHolidays, type HolidayCategory } from "@/lib/hebrew-calendar";
import { ErrorState, NoAccess, PageHeader, PageSkeleton, StatusPill } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Dialog, Sheet } from "@/components/ui/overlay";
import { Field, Select, Switch, Textarea } from "@/components/ui/controls";
import { Input } from "@/components/ui/input";
import { EVENT_STATUS_CARD, formatStatusLabel } from "@/lib/status-labels";
import { calendarItemColor, MonthGrid, type MonthGridItem } from "@/components/calendar/month-grid";
import { EventForm } from "@/components/event-form";
import { EventAccountingButton } from "@/components/events/event-accounting-button";
import { accountingCopy } from "@/content/event-accounting";
import { accountingSummaryText, useAccountingAccess, useAccountingSummaries } from "@/hooks/use-event-accounting";
import { EventQuoteButton } from "@/components/events/event-quotes";
import { QuoteImportButton } from "@/components/quotes/quote-import-window";
import { TASK_TYPE_META } from "@/components/office/office-window";
import type { DispatchTask, DispatchTaskCrew, EventRow } from "@/lib/types";

export const Route = createFileRoute("/_app/calendar")({
  validateSearch: (search: Record<string, unknown>) => ({
    new: typeof search.new === "string" ? search.new : undefined,
  }),
  component: CalendarPage,
});

const HOLIDAY_TEXT: Record<HolidayCategory, string> = {
  chag: "text-primary",
  tzom: "text-slate-600",
  moed: "text-amber-700",
  modern: "text-sky-700",
  rosh_chodesh: "text-muted-foreground",
};
const HOLIDAY_LABEL: Record<HolidayCategory, string> = {
  chag: "חג",
  tzom: "יום צום",
  moed: "מועד",
  modern: "יום לאומי",
  rosh_chodesh: "ראש חודש",
};

type CalItem = MonthGridItem & {
  isMyAssignment?: boolean;
  myTaskSummary?: string | null;
};

function enumerateRange(start: string, end: string | null | undefined, cap = 60): string[] {
  if (!start) return [];
  const s = new Date(`${start}T00:00:00`);
  if (Number.isNaN(s.getTime())) return [];
  const e = end ? new Date(`${end}T00:00:00`) : s;
  const last = !Number.isNaN(e.getTime()) && e >= s ? e : s;
  const out: string[] = [];
  const cur = new Date(s);
  let guard = 0;
  while (cur <= last && guard < cap) {
    out.push(
      `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, "0")}-${String(cur.getDate()).padStart(2, "0")}`,
    );
    cur.setDate(cur.getDate() + 1);
    guard += 1;
  }
  return out;
}

function CalendarPage() {
  const { user, profile, can, isAdmin, isSuperAdmin } = useSession();
  const { new: newParam } = Route.useSearch();
  const navigate = useNavigate();

  const canViewCalendar = isSuperAdmin || can("calendar", "view");
  const canEditCalendar = isSuperAdmin || can("calendar", "edit");
  const fullScope = isFullScope(profile, isSuperAdmin);
  const hasDeptFullAccess = Boolean(profile?.full_calendar_access) || can("office", "edit");
  const scope = isSuperAdmin ? "all" : calendarScopeForRole(profile?.role, hasDeptFullAccess);

  const isFieldOrDeptViewer =
    Boolean(profile?.full_calendar_access) ||
    profile?.role === "crew" ||
    profile?.role === "warehouse";
  const trackMyAssignments = canViewCalendar && (scope === "assigned" || isFieldOrDeptViewer);

  const canOpenManagementEvent =
    isSuperAdmin ||
    can("clients", "view") ||
    can("quotes", "view") ||
    can("finance", "view") ||
    canEditCalendar;

  const eventsQ = useEvents(canViewCalendar);
  const meetingsQ = useMeetings(canViewCalendar);
  const profilesQ = useProfiles(canViewCalendar && (can("finance") || can("clients") || isSuperAdmin));
  const clientsQ = useClients(canViewCalendar && (can("clients") || scope === "all"));
  const eventDaysQ = useEventDays(undefined, canViewCalendar);
  const crewQ = useCrewMembers(trackMyAssignments);
  const shiftsQ = useShifts(trackMyAssignments);
  const eventDayCrewQ = useEventDayCrew(trackMyAssignments);

  const dispatchTasksQ = useQuery({
    queryKey: ["calendar_dispatch_tasks", user?.id, scope],
    enabled: trackMyAssignments && Boolean(user?.id),
    queryFn: async () => {
      const { data, error } = await db
        .from<DispatchTask[]>("dispatch_tasks")
        .select("*")
        .order("task_date", { ascending: true })
        .order("sort_order", { ascending: true });
      if (error) return [];
      return data ?? [];
    },
  });

  const dispatchCrewQ = useQuery({
    queryKey: ["calendar_dispatch_task_crew", user?.id, scope],
    enabled: trackMyAssignments && Boolean(user?.id),
    queryFn: async () => {
      const { data, error } = await db.from<DispatchTaskCrew[]>("dispatch_task_crew").select("*");
      if (error) return [];
      return data ?? [];
    },
  });

  const accountingAccess = useAccountingAccess();
  const accountingQ = useAccountingSummaries(
    (eventsQ.data ?? []).map((event) => event.id),
    canViewCalendar && accountingAccess.canView,
    accountingAccess.userId,
  );
  const accountingByEvent = new Map<string, string>();
  if (accountingAccess.canView && accountingQ.isSuccess) {
    for (const row of accountingQ.data ?? []) {
      if (!accountingByEvent.has(row.event_id)) {
        accountingByEvent.set(
          row.event_id,
          accountingSummaryText((accountingQ.data ?? []).filter((item) => item.event_id === row.event_id)),
        );
      }
    }
  }

  const [cursor, setCursor] = useState(new Date());
  const [repFilter, setRepFilter] = useState("all");
  const [assignmentFilter, setAssignmentFilter] = useState<"all" | "mine">("all");
  const [daySheet, setDaySheet] = useState<Date | null>(null);
  const [meetingOpen, setMeetingOpen] = useState(false);
  const [meetingDate, setMeetingDate] = useState(todayISO());
  const [eventOpen, setEventOpen] = useState(false);
  const [eventDate, setEventDate] = useState(todayISO());
  const [showHebrewDate, setShowHebrewDate] = useState(() => {
    try {
      return localStorage.getItem("calendar.showHebrewDate") !== "0";
    } catch {
      return true;
    }
  });
  const [showHolidays, setShowHolidays] = useState(() => {
    try {
      return localStorage.getItem("calendar.showHolidays") !== "0";
    } catch {
      return true;
    }
  });

  useEffect(() => {
    if (newParam === "meeting" && canEditCalendar) {
      setMeetingDate(todayISO());
      setMeetingOpen(true);
    }
  }, [newParam, canEditCalendar]);

  useEffect(() => {
    try {
      localStorage.setItem("calendar.showHebrewDate", showHebrewDate ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [showHebrewDate]);

  useEffect(() => {
    try {
      localStorage.setItem("calendar.showHolidays", showHolidays ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [showHolidays]);

  const clientById = useMemo(
    () => new Map((clientsQ.data ?? []).map((c) => [c.id, c.name])),
    [clientsQ.data],
  );

  const eventsById = useMemo(
    () => new Map((eventsQ.data ?? []).map((e) => [e.id, e])),
    [eventsQ.data],
  );

  const myCrewIds = useMemo(() => {
    const emailNorm = profile?.email?.trim().toLowerCase() ?? "";
    const nameNorm = profile?.full_name?.trim().toLowerCase() ?? "";
    return new Set(
      (crewQ.data ?? [])
        .filter(
          (m) =>
            m.user_id === user?.id ||
            (Boolean(emailNorm) && Boolean(m.email) && m.email!.trim().toLowerCase() === emailNorm) ||
            (Boolean(nameNorm) && m.full_name.trim().toLowerCase() === nameNorm),
        )
        .map((m) => m.id),
    );
  }, [crewQ.data, user?.id, profile?.email, profile?.full_name]);

  const { assignedEventIds, mySummaryByEventDay, mySummaryByEvent } = useMemo(() => {
    const evIds = new Set<string>();
    const byEvDay = new Map<string, string[]>();
    const byEv = new Map<string, string[]>();

    const taskMap = new Map((dispatchTasksQ.data ?? []).map((t) => [t.id, t]));
    for (const row of dispatchCrewQ.data ?? []) {
      if (!myCrewIds.has(row.crew_member_id)) continue;
      const t = taskMap.get(row.task_id);
      if (!t) continue;
      const typeLabel = TASK_TYPE_META[t.task_type]?.label ?? "משמרת";
      const hm = timeShort(t.warehouse_time || t.start_time);
      const roles = row.task_roles?.length ? ` (${row.task_roles.join(" · ")})` : "";
      const summary = `${typeLabel}${hm ? ` ${hm}` : ""}${roles}`;

      if (t.event_id) {
        evIds.add(t.event_id);
        const dayKeyStr = `${t.event_id}:${t.task_date}`;
        byEvDay.set(dayKeyStr, [...(byEvDay.get(dayKeyStr) ?? []), summary]);
        byEv.set(t.event_id, [...(byEv.get(t.event_id) ?? []), `${dateShort(t.task_date).slice(0, 5)} ${summary}`]);
      }
      if (t.rollover_to_event_id) {
        evIds.add(t.rollover_to_event_id);
      }
    }

    for (const s of shiftsQ.data ?? []) {
      if (!myCrewIds.has(s.crew_member_id) || !s.event_id) continue;
      evIds.add(s.event_id);
      const dKey = String(s.starts_at ?? "").slice(0, 10);
      const label = s.role_title || "משובץ";
      if (dKey) {
        const dayKeyStr = `${s.event_id}:${dKey}`;
        if (!byEvDay.has(dayKeyStr)) byEvDay.set(dayKeyStr, [label]);
      }
      if (!byEv.has(s.event_id)) byEv.set(s.event_id, [label]);
    }

    const dayIdToEvent = new Map((eventDaysQ.data ?? []).map((d) => [d.id, d]));
    for (const dc of eventDayCrewQ.data ?? []) {
      if (!myCrewIds.has(dc.crew_member_id)) continue;
      const ed = dayIdToEvent.get(dc.event_day_id);
      if (!ed) continue;
      evIds.add(ed.event_id);
      const dayKeyStr = `${ed.event_id}:${ed.day_date}`;
      const label = dc.role_text || "משובץ";
      if (!byEvDay.has(dayKeyStr)) byEvDay.set(dayKeyStr, [label]);
      if (!byEv.has(ed.event_id)) byEv.set(ed.event_id, [label]);
    }

    return { assignedEventIds: evIds, mySummaryByEventDay: byEvDay, mySummaryByEvent: byEv };
  }, [dispatchTasksQ.data, dispatchCrewQ.data, shiftsQ.data, eventDaysQ.data, eventDayCrewQ.data, myCrewIds]);

  const daySpanByEvent = useMemo(() => {
    const map = new Map<string, { min: string; max: string }>();
    for (const d of eventDaysQ.data ?? []) {
      const cur = map.get(d.event_id);
      if (!cur) map.set(d.event_id, { min: d.day_date, max: d.day_date });
      else {
        if (d.day_date < cur.min) cur.min = d.day_date;
        if (d.day_date > cur.max) cur.max = d.day_date;
      }
    }
    return map;
  }, [eventDaysQ.data]);

  const showDeptAssignmentControls = scope === "all" && (isFieldOrDeptViewer || assignedEventIds.size > 0);
  const effectivePersonalOnly = scope === "assigned" || (showDeptAssignmentControls && assignmentFilter === "mine");

  const items = useMemo<CalItem[]>(() => {
    const meetings = (meetingsQ.data ?? []).filter((m) => {
      if (effectivePersonalOnly) return m.user_id === user?.id;
      if (repFilter !== "all") return m.user_id === repFilter;
      return true;
    });

    if (effectivePersonalOnly) {
      const crewByTask = new Map<string, DispatchTaskCrew[]>();
      for (const row of dispatchCrewQ.data ?? []) {
        const list = crewByTask.get(row.task_id) ?? [];
        list.push(row);
        crewByTask.set(row.task_id, list);
      }

      const personalItems: CalItem[] = [];
      const coveredEventDays = new Set<string>();

      for (const task of dispatchTasksQ.data ?? []) {
        const mine = (crewByTask.get(task.id) ?? []).find((c) => myCrewIds.has(c.crew_member_id));
        if (!mine) continue;

        const ev = task.event_id ? eventsById.get(task.event_id) : undefined;
        const clientName = ev?.client_id ? clientById.get(ev.client_id) ?? null : null;
        const typeLabel = TASK_TYPE_META[task.task_type]?.label ?? "משמרת";
        const baseTitle =
          task.title_override?.trim() ||
          clientName ||
          ev?.title?.trim() ||
          ev?.venue?.trim() ||
          "משימת תפעול";
        const locParts = [
          ev?.venue?.trim(),
          task.sub_location?.trim(),
          mine.task_roles?.length ? mine.task_roles.join(" · ") : null,
        ].filter(Boolean);

        if (task.event_id) {
          coveredEventDays.add(`${task.event_id}:${task.task_date}`);
        }

        personalItems.push({
          id: `dispatch-cal:${task.id}`,
          kind: "event" as const,
          title: `★ ${typeLabel} · ${baseTitle}`,
          date: task.task_date,
          time: task.warehouse_time || task.start_time || null,
          status: ev?.status ?? "נסגר",
          eventId: task.event_id ?? undefined,
          location: locParts.join(" · ") || null,
          clientName: null,
          isMyAssignment: true,
          myTaskSummary: `${typeLabel}${mine.task_roles?.length ? ` · ${mine.task_roles.join(" · ")}` : ""}`,
        });
      }

      for (const s of shiftsQ.data ?? []) {
        if (String(s.id).startsWith("dispatch")) continue;
        if (!myCrewIds.has(s.crew_member_id)) continue;
        const dKey = String(s.starts_at ?? "").slice(0, 10);
        if (!dKey || coveredEventDays.has(`${s.event_id}:${dKey}`)) continue;
        const ev = eventsById.get(s.event_id);
        if (!ev) continue;
        personalItems.push({
          id: `shift-cal:${s.id}`,
          kind: "event" as const,
          title: `★ ${s.role_title ? `${s.role_title} · ` : ""}${ev.title}`,
          date: dKey,
          time: timeShort(s.starts_at),
          status: ev.status,
          eventId: ev.id,
          location: ev.venue,
          clientName: null,
          isMyAssignment: true,
          myTaskSummary: s.role_title || "משובץ לאירוע",
        });
      }

      const list: CalItem[] = [
        ...personalItems,
        ...meetings.map((m) => ({
          id: m.id,
          kind: "meeting" as const,
          title: m.title,
          date: dateKey(m.starts_at),
          time: timeShort(m.starts_at),
          status: m.kind,
          eventId: m.event_id ?? undefined,
          location: m.location,
        })),
      ];
      return list.sort((a, b) => `${a.date}${a.time ?? ""}`.localeCompare(`${b.date}${b.time ?? ""}`));
    }

    const events = (eventsQ.data ?? []).filter((e) => {
      if (repFilter !== "all") return e.sales_rep_id === repFilter;
      return true;
    });

    const eventItems: CalItem[] = events.flatMap((e) => {
      const span = daySpanByEvent.get(e.id);
      const start = e.start_date ?? span?.min ?? e.event_date;
      const end = e.end_date && e.end_date >= start ? e.end_date : span ? span.max : start;
      const clientName = e.client_id ? clientById.get(e.client_id) ?? null : null;
      const isMyEv = assignedEventIds.has(e.id);

      return enumerateRange(start, end).map((date) => {
        const dayTasks = mySummaryByEventDay.get(`${e.id}:${date}`);
        const overallTasks = mySummaryByEvent.get(e.id);
        const isMyDayOrEvent = Boolean(dayTasks?.length) || isMyEv;
        const summaryText = dayTasks?.join(" | ") || overallTasks?.join(" | ") || null;

        const gridTitle =
          showDeptAssignmentControls && isMyDayOrEvent
            ? `★ משובץ · ${e.title}`
            : e.title;

        return {
          id: `${e.id}:${date}`,
          kind: "event" as const,
          title: gridTitle,
          date,
          time: e.start_time,
          status: e.status,
          eventId: e.id,
          location: e.venue,
          clientName,
          isMyAssignment: isMyDayOrEvent,
          myTaskSummary: summaryText,
          accountingSummary: accountingAccess.canView
            ? accountingQ.isError
              ? accountingCopy.unavailable
              : !accountingQ.isSuccess
                ? accountingCopy.loading
                : accountingByEvent.get(e.id) ?? accountingCopy.empty
            : undefined,
        };
      });
    });

    const list: CalItem[] = [
      ...eventItems,
      ...meetings.map((m) => ({
        id: m.id,
        kind: "meeting" as const,
        title: m.title,
        date: dateKey(m.starts_at),
        time: timeShort(m.starts_at),
        status: m.kind,
        eventId: m.event_id ?? undefined,
        location: m.location,
      })),
    ];
    return list.sort((a, b) => `${a.date}${a.time ?? ""}`.localeCompare(`${b.date}${b.time ?? ""}`));
  }, [
    effectivePersonalOnly,
    showDeptAssignmentControls,
    eventsQ.data,
    meetingsQ.data,
    dispatchTasksQ.data,
    dispatchCrewQ.data,
    shiftsQ.data,
    myCrewIds,
    assignedEventIds,
    mySummaryByEventDay,
    mySummaryByEvent,
    eventsById,
    repFilter,
    clientById,
    daySpanByEvent,
    user?.id,
    accountingAccess.canView,
    accountingQ.data,
    accountingQ.isSuccess,
    accountingQ.isError,
  ]);

  const byDate = useMemo(() => {
    const map = new Map<string, CalItem[]>();
    for (const item of items) {
      const arr = map.get(item.date) ?? [];
      arr.push(item);
      map.set(item.date, arr);
    }
    return map;
  }, [items]);

  const monthPrefix = format(cursor, "yyyy-MM");
  const myMonthCount = useMemo(() => {
    const seen = new Set<string>();
    for (const t of dispatchTasksQ.data ?? []) {
      if (!t.task_date.startsWith(monthPrefix)) continue;
      const hasMe = (dispatchCrewQ.data ?? []).some((c) => c.task_id === t.id && myCrewIds.has(c.crew_member_id));
      if (hasMe) seen.add(`${t.event_id ?? t.id}:${t.task_date}`);
    }
    for (const s of shiftsQ.data ?? []) {
      const d = String(s.starts_at ?? "").slice(0, 10);
      if (d.startsWith(monthPrefix) && myCrewIds.has(s.crew_member_id)) seen.add(`${s.event_id}:${d}`);
    }
    return seen.size;
  }, [dispatchTasksQ.data, dispatchCrewQ.data, shiftsQ.data, myCrewIds, monthPrefix]);

  if (!canViewCalendar) return <NoAccess moduleLabel="היומן" />;

  const loading =
    eventsQ.isLoading ||
    meetingsQ.isLoading ||
    (scope === "assigned" && (crewQ.isLoading || dispatchTasksQ.isLoading || dispatchCrewQ.isLoading));
  const error = eventsQ.error || meetingsQ.error;

  const reps = (profilesQ.data ?? []).filter((p) => p.role === "sales" || p.role === "admin");

  if (loading) return <PageSkeleton />;
  if (error) {
    return (
      <ErrorState
        message={(error as Error).message}
        onRetry={() => {
          eventsQ.refetch();
          meetingsQ.refetch();
          dispatchTasksQ.refetch();
          dispatchCrewQ.refetch();
        }}
      />
    );
  }

  function shift(direction: -1 | 1) {
    setCursor((c) => (direction === 1 ? addMonths(c, 1) : subMonths(c, 1)));
  }

  function openMeeting(date?: string) {
    setMeetingDate(date ?? todayISO());
    setMeetingOpen(true);
  }

  function openEvent(date?: string) {
    setEventDate(date ?? todayISO());
    setEventOpen(true);
  }

  function handleNavigateEvent(eventId: string) {
    if (canOpenManagementEvent) {
      navigate({ to: "/events/$id", params: { id: eventId } });
    } else {
      navigate({ to: "/events/$id/crew-sheet", params: { id: eventId } });
    }
  }

  return (
    <div>
      <PageHeader
        title={scope === "assigned" ? "היומן שלי" : calendarContent.title}
        description={
          scope === "assigned"
            ? "המשמרות והאירועים ששובצת אליהם בלוח התפעול"
            : showDeptAssignmentControls
              ? "תצוגת כלל האירועים לחלוקת ציוד ומלאי — האירועים שבהם אתה משובץ בפועל מסומנים ב-★"
              : calendarContent.descriptionAll
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {can("quotes", "edit") ? <QuoteImportButton /> : null}
            {canEditCalendar ? (
              <Button size="sm" onClick={() => openMeeting()}>
                <Plus className="size-4" />
                {calendarContent.newMeeting}
              </Button>
            ) : null}
          </div>
        }
      />

      {showDeptAssignmentControls ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200/80 bg-indigo-50/40 px-3 py-2">
          <div className="inline-flex rounded-lg border border-border bg-background p-0.5 shadow-2xs">
            <button
              type="button"
              onClick={() => setAssignmentFilter("all")}
              className={`rounded-md px-3 py-1.5 text-xs font-bold transition-colors ${
                assignmentFilter === "all"
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              כל אירועי החברה והמחסן
            </button>
            <button
              type="button"
              onClick={() => setAssignmentFilter("mine")}
              className={`inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-xs font-bold transition-colors ${
                assignmentFilter === "mine"
                  ? "bg-amber-500 text-amber-950"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Star className="size-3.5 fill-current" />
              רק השיבוצים שלי בשטח ({myMonthCount})
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 font-bold text-amber-950">
              ★ משובץ · אירוע שאתה משובץ אליו בפועל
            </span>
            <span className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2.5 py-0.5 font-medium text-muted-foreground">
              ללא ★ · אירוע מחסן כללי (לחלוקת ציוד)
            </span>
          </div>
        </div>
      ) : null}

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-1.5">
          <Button type="button" variant="outline" size="icon" onClick={() => shift(-1)} aria-label={calendarContent.prevMonth}>
            <ChevronRight className="size-4" />
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => setCursor(new Date())}>
            {calendarContent.today}
          </Button>
          <Button type="button" variant="outline" size="icon" onClick={() => shift(1)} aria-label={calendarContent.nextMonth}>
            <ChevronLeft className="size-4" />
          </Button>
          <div className="ms-2">
            <h2 className="text-lg font-semibold text-foreground">{monthLabel(cursor)}</h2>
            {showHebrewDate ? (
              <p className="text-xs text-muted-foreground">{getHebrewMonthLabel(cursor)}</p>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <Switch checked={showHebrewDate} onCheckedChange={setShowHebrewDate} label="הצגת תאריך עברי" />
            תאריך עברי
          </label>
          <label className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <Switch checked={showHolidays} onCheckedChange={setShowHolidays} label="הצגת חגי ישראל" />
            חגי ישראל
          </label>
        </div>

        {(can("finance") || can("clients") || isSuperAdmin) && reps.length > 0 ? (
          <div className="flex items-center gap-1.5">
            <Users className="size-4 text-muted-foreground" aria-hidden="true" />
            <Select
              aria-label={calendarContent.repFilterLabel}
              value={repFilter}
              onChange={(e) => setRepFilter(e.target.value)}
              className="h-11 w-44 text-xs"
            >
              <option value="all">{calendarContent.allReps}</option>
              {reps.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.full_name}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
      </div>

      <div className="mb-3 space-y-1.5">
        <div className="flex flex-wrap gap-2">
          {(canEditCalendar
            ? calendarContent.colorLegend
            : calendarContent.colorLegend.filter((entry) => entry.status === "ממתין לסגירה" || entry.status === "נסגר")
          ).map((entry) => (
            <span key={entry.label} className={cn("rounded-full border px-2.5 py-1 text-xs font-medium", calendarItemColor({ kind: "event", status: entry.status }))}>
              {entry.label}
            </span>
          ))}
        </div>
        <p className="text-xs text-muted-foreground" role="status">
          {calendarContent.colorNote}
        </p>
      </div>

      <MonthGrid
        month={cursor}
        items={items}
        onDayClick={setDaySheet}
        onEventClick={handleNavigateEvent}
        onAccountingClick={(id) => navigate({ to: "/events/$id/accounting", params: { id } })}
        labels={{
          weekdays: calendarContent.weekdays,
          more: calendarContent.more,
          allDay: calendarContent.allDay,
          event: calendarContent.event,
          meeting: calendarContent.meeting,
        }}
        dayLabel={dateLong}
        ariaLabel={calendarContent.dayAria}
        showHebrewDate={showHebrewDate}
        showHolidays={showHolidays}
        restrictedStatusColors={!canEditCalendar}
      />

      <Sheet
        open={!!daySheet}
        onOpenChange={(v) => !v && setDaySheet(null)}
        title={daySheet ? dateLong(daySheet) : ""}
        description={
          daySheet
            ? calendarContent.dayItemsLabel((byDate.get(format(daySheet, "yyyy-MM-dd")) ?? []).length)
            : ""
        }
        footer={
          daySheet ? (
            <div className="flex flex-col gap-2">
              {canEditCalendar ? (
                <Button type="button" className="w-full" onClick={() => openMeeting(format(daySheet, "yyyy-MM-dd"))}>
                  <Plus className="size-4" />
                  {calendarContent.addMeetingOnDay}
                </Button>
              ) : null}
              {fullScope && can("clients", "edit") ? (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  onClick={() => openEvent(format(daySheet, "yyyy-MM-dd"))}
                >
                  <Plus className="size-4" />
                  {calendarContent.addEventOnDay}
                </Button>
              ) : null}
            </div>
          ) : null
        }
      >
        {daySheet ? (
          <div className="mb-3 rounded-lg border border-border bg-muted/30 p-3">
            <p className="text-sm font-semibold text-foreground">{getHebrewDate(daySheet).formatted}</p>
            {getHolidays(daySheet).length ? (
              <ul className="mt-1 space-y-0.5">
                {getHolidays(daySheet).map((holiday, index) => (
                  <li key={`${holiday.name}-${index}`} className={`text-xs ${HOLIDAY_TEXT[holiday.category]}`}>
                    {holiday.name} <span className="text-muted-foreground">· {HOLIDAY_LABEL[holiday.category]}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        {daySheet ? (
          <DayAgenda
            items={byDate.get(format(daySheet, "yyyy-MM-dd")) ?? []}
            restrictedStatusColors={!canEditCalendar}
            showAssignmentBadges={showDeptAssignmentControls}
            canOpenManagementEvent={canOpenManagementEvent}
            canCreateQuote={can("quotes", "edit")}
            canViewReport={(eventId) =>
              isSuperAdmin ||
              hasDeptFullAccess ||
              can("office", "view") ||
              can("clients", "view") ||
              can("quotes", "view") ||
              assignedEventIds.has(eventId)
            }
            onEvent={(id) => {
              setDaySheet(null);
              handleNavigateEvent(id);
            }}
            onDeleteMeeting={async (id) => {
              const { error } = await db.from("meetings").delete().eq("id", id);
              if (error) {
                toast.error(calendarContent.meetingDeleteError);
                return;
              }
              toast.success(calendarContent.meetingDeleted);
              meetingsQ.refetch();
            }}
          />
        ) : null}
      </Sheet>

      <MeetingDialog
        open={meetingOpen}
        onOpenChange={setMeetingOpen}
        defaultDate={meetingDate}
        events={eventsQ.data ?? []}
        userId={user?.id}
        onSaved={() => {
          meetingsQ.refetch();
          setMeetingOpen(false);
        }}
      />

      <EventForm
        open={eventOpen}
        onOpenChange={setEventOpen}
        event={null}
        defaultDate={eventDate}
        clients={clientsQ.data ?? []}
        profiles={profilesQ.data ?? []}
        currentProfile={profile}
        isAdmin={isAdmin}
        canEditStatus={canEditCalendar}
        onSaved={() => {
          eventsQ.refetch();
          setEventOpen(false);
        }}
      />
    </div>
  );
}

function DayAgenda({
  items,
  restrictedStatusColors = false,
  showAssignmentBadges = false,
  canOpenManagementEvent,
  canCreateQuote,
  canViewReport,
  onEvent,
  onDeleteMeeting,
}: {
  items: CalItem[];
  restrictedStatusColors?: boolean;
  showAssignmentBadges?: boolean;
  canOpenManagementEvent: boolean;
  canCreateQuote: boolean;
  canViewReport: (eventId: string) => boolean;
  onEvent: (id: string) => void;
  onDeleteMeeting: (id: string) => void;
}) {
  if (!items.length) {
    return <p className="py-8 text-center text-sm text-muted-foreground">{calendarContent.noItemsInDay}</p>;
  }
  return (
    <ul className="space-y-2">
      {items.map((item) => {
        const baseCardClass =
          item.kind === "event"
            ? EVENT_STATUS_CARD[
                restrictedStatusColors ? (item.status === "נסגר" ? "נסגר" : "ממתין לסגירה") : item.status
              ] ?? "border-border bg-card"
            : "border-border bg-card";
        const assignmentRing =
          showAssignmentBadges && item.kind === "event"
            ? item.isMyAssignment
              ? "ring-2 ring-amber-500/80 shadow-xs"
              : "opacity-90"
            : "";

        return (
          <li key={`${item.kind}-${item.id}`} className={`rounded-xl border p-3 ${baseCardClass} ${assignmentRing}`}>
            {showAssignmentBadges && item.kind === "event" ? (
              <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                {item.isMyAssignment ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-200/90 px-2.5 py-0.5 text-[11px] font-extrabold text-amber-950">
                    <Star className="size-3 fill-current" /> משובץ בפועל{item.myTaskSummary ? ` · ${item.myTaskSummary}` : ""}
                  </span>
                ) : (
                  <span className="inline-flex items-center rounded-full bg-background/85 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                    אירוע מחסן / כללי (ללא שיבוץ אישי)
                  </span>
                )}
              </div>
            ) : null}

            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                {item.kind === "event" ? (
                  <>
                    <p className="truncate text-sm font-semibold text-foreground">
                      {item.title.replace(/^★\s*משובץ\s*·\s*/, "")}
                    </p>
                    {item.clientName && !sameDisplayName(item.title, item.clientName) ? (
                      <p className="mt-0.5 truncate text-xs text-current opacity-80">{item.clientName}</p>
                    ) : null}
                    {item.location ? (
                      <p className="mt-0.5 truncate text-xs text-current opacity-80">{item.location}</p>
                    ) : null}
                    {item.accountingSummary && item.eventId ? (
                      <Link
                        to="/events/$id/accounting"
                        params={{ id: item.eventId }}
                        className="mt-1 block min-h-11 max-w-full break-words py-2 text-xs font-medium underline underline-offset-2"
                      >
                        {item.accountingSummary}
                      </Link>
                    ) : null}
                  </>
                ) : (
                  <>
                    <p className="text-sm font-semibold text-foreground">{item.title}</p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="size-3" />
                        {item.time ? timeShort(item.time) : calendarContent.allDay}
                      </span>
                      {item.location ? (
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="size-3" />
                          {item.location}
                        </span>
                      ) : null}
                    </p>
                  </>
                )}
              </div>
              {restrictedStatusColors ? (
                <span className="text-xs font-medium text-foreground">{formatStatusLabel(item.status)}</span>
              ) : (
                <StatusPill status={item.status} />
              )}
            </div>
            <div className="mt-2 flex items-center gap-2">
              {item.kind === "event" && item.eventId ? (
                <div className="flex flex-wrap items-center gap-2">
                  {canOpenManagementEvent ? (
                    <Button type="button" size="sm" variant="outline" onClick={() => onEvent(item.eventId!)}>
                      {calendarContent.openEvent}
                    </Button>
                  ) : null}
                  <EventQuoteButton eventId={item.eventId} canCreate={canCreateQuote} />
                  {canViewReport(item.eventId) ? (
                    <Button asChild type="button" size="sm" variant="outline">
                      <Link to="/events/$id/crew-sheet" params={{ id: item.eventId }}>
                        <Printer className="size-4" />
                        דוח אירוע ומפרט ציוד
                      </Link>
                    </Button>
                  ) : null}
                  <EventAccountingButton eventId={item.eventId} />
                </div>
              ) : null}
              {item.kind === "meeting" ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-destructive hover:text-destructive"
                  onClick={() => onDeleteMeeting(item.id)}
                >
                  <Trash2 className="size-4" />
                  {calendarContent.deleteMeeting}
                </Button>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function MeetingDialog({
  open,
  onOpenChange,
  defaultDate,
  events,
  userId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  defaultDate: string;
  events: EventRow[];
  userId?: string;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState("");
  const [date, setDate] = useState(defaultDate);
  const [start, setStart] = useState("10:00");
  const [end, setEnd] = useState("11:00");
  const [kind, setKind] = useState<string>(calendarContent.meetingKinds[0]);
  const [location, setLocation] = useState("");
  const [eventId, setEventId] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [lastDefault, setLastDefault] = useState(defaultDate);
  if (open && defaultDate !== lastDefault) {
    setLastDefault(defaultDate);
    setDate(defaultDate);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!title.trim()) {
      setError(calendarContent.titleRequired);
      return;
    }
    if (!date || !start) {
      setError(calendarContent.dateRequired);
      return;
    }
    if (!userId) {
      setError(calendarContent.userRequired);
      return;
    }
    setBusy(true);
    const { error: dbError } = await db.from("meetings").insert({
      title: title.trim(),
      user_id: userId,
      starts_at: new Date(`${date}T${start}:00`).toISOString(),
      ends_at: end ? new Date(`${date}T${end}:00`).toISOString() : null,
      location: location.trim() || null,
      kind,
      event_id: eventId || null,
      notes: notes.trim() || null,
      done: false,
    });
    setBusy(false);
    if (dbError) {
      setError(calendarContent.meetingSaveError);
      return;
    }
    toast.success(calendarContent.meetingSaved);
    setTitle("");
    setLocation("");
    setNotes("");
    setEventId("");
    onSaved();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={calendarContent.meetingDialogTitle}
      description={calendarContent.meetingDialogDescription}
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {calendarContent.cancel}
          </Button>
          <Button type="submit" form="meeting-form" disabled={busy}>
            {busy ? calendarContent.saving : calendarContent.save}
          </Button>
        </div>
      }
    >
      <form id="meeting-form" onSubmit={save} className="space-y-4">
        <Field label={calendarContent.titleLabel} htmlFor="meeting-title">
          <Input
            id="meeting-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={calendarContent.titlePlaceholder}
            className="h-11"
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={calendarContent.dateLabel} htmlFor="meeting-date">
            <Input id="meeting-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className="h-11" />
          </Field>
          <Field label={calendarContent.typeLabel} htmlFor="meeting-kind">
            <Select id="meeting-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
              {calendarContent.meetingKinds.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label={calendarContent.startLabel} htmlFor="meeting-start">
            <Input id="meeting-start" type="time" value={start} onChange={(e) => setStart(e.target.value)} className="h-11" />
          </Field>
          <Field label={calendarContent.endLabel} htmlFor="meeting-end">
            <Input id="meeting-end" type="time" value={end} onChange={(e) => setEnd(e.target.value)} className="h-11" />
          </Field>
        </div>
        <Field label={calendarContent.locationLabel} htmlFor="meeting-location">
          <Input
            id="meeting-location"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder={calendarContent.locationPlaceholder}
            className="h-11"
          />
        </Field>
        <Field label={calendarContent.linkedEventLabel} htmlFor="meeting-event">
          <Select id="meeting-event" value={eventId} onChange={(e) => setEventId(e.target.value)}>
            <option value="">{calendarContent.noLinkedEvent}</option>
            {events.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.title} · {dateShort(ev.event_date)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={calendarContent.notesLabel} htmlFor="meeting-notes">
          <Textarea
            id="meeting-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={calendarContent.notesPlaceholder}
          />
        </Field>
        {error ? (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}
// END OF FILE - src/routes/_app.calendar.tsx
