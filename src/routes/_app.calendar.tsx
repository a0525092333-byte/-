import { cn } from "@/lib/utils";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { addMonths, format, subMonths } from "date-fns";
import { BarChart3, ChevronLeft, ChevronRight, FilePlus2, LayoutGrid, Plus, Printer, Star } from "lucide-react";
import { useSession } from "@/hooks/use-session";
import { useClients, useCrewMembers, useEventDayCrew, useEventDays, useEvents, useProfiles, useShifts } from "@/hooks/use-data";
import { db } from "@/integrations/neon/client";
import { dateLong, dateShort, monthLabel, sameDisplayName, timeShort, todayISO } from "@/lib/format";
import { calendarContent } from "@/content/calendar";
import { isFullScope } from "@/lib/scope";
import { calendarScopeForRole } from "@/lib/calendar-scope";
import { getHebrewDate, getHebrewMonthLabel, getHolidays, type HolidayCategory } from "@/lib/hebrew-calendar";
import { ErrorState, NoAccess, PageSkeleton, StatusPill } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/overlay";
import { Switch } from "@/components/ui/controls";
import { EVENT_STATUS_CARD, formatStatusLabel } from "@/lib/status-labels";
import { calendarItemColor, MonthGrid, type CalendarViewMode, type MonthGridItem } from "@/components/calendar/month-grid";
import { EventForm } from "@/components/event-form";
import { EventAccountingButton } from "@/components/events/event-accounting-button";
import { accountingCopy } from "@/content/event-accounting";
import { accountingSummaryText, useAccountingAccess, useAccountingSummaries } from "@/hooks/use-event-accounting";
import { EventQuoteButton } from "@/components/events/event-quotes";
import { QuoteImportButton } from "@/components/quotes/quote-import-window";
import { formatTaskTypesLabel, getTaskTypes, TASK_TYPE_META } from "@/components/office/office-window";
import { readCalendarMemory, restoreSavedScrollIfPending, writeCalendarMemory } from "@/lib/nav-memory";
import type { DispatchTask, DispatchTaskCrew } from "@/lib/types";

export const Route = createFileRoute("/_app/calendar")({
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

function parseSavedIsoDate(iso?: string | null): Date | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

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
  const navigate = useNavigate();

  const canViewCalendar = isSuperAdmin || can("calendar", "view");
  const canEditCalendar = isSuperAdmin || can("calendar", "edit");
  const canCreateQuote = isSuperAdmin || isAdmin || can("quotes", "edit");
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

  const [cursor, setCursor] = useState<Date>(() => {
    const saved = parseSavedIsoDate(readCalendarMemory()?.monthIso);
    return saved ?? new Date();
  });
  const [viewMode, setViewMode] = useState<CalendarViewMode>(() => {
    try {
      return localStorage.getItem("calendar.viewMode") === "summary" ? "summary" : "detailed";
    } catch {
      return "detailed";
    }
  });
  const [assignmentFilter, setAssignmentFilter] = useState<"all" | "mine">(() => {
    return readCalendarMemory()?.assignmentFilter === "mine" ? "mine" : "all";
  });
  const [daySheet, setDaySheet] = useState<Date | null>(() => {
    return parseSavedIsoDate(readCalendarMemory()?.openSheetDate);
  });
  const [focusedDateKey, setFocusedDateKey] = useState<string | null>(() => {
    return readCalendarMemory()?.focusedDate ?? null;
  });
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
    writeCalendarMemory({ monthIso: `${format(cursor, "yyyy-MM")}-01` });
  }, [cursor]);

  useEffect(() => {
    writeCalendarMemory({ assignmentFilter });
  }, [assignmentFilter]);

  useEffect(() => {
    const openIso = daySheet ? format(daySheet, "yyyy-MM-dd") : null;
    if (openIso) setFocusedDateKey(openIso);
    writeCalendarMemory({
      openSheetDate: openIso,
      ...(openIso ? { focusedDate: openIso } : {}),
    });
  }, [daySheet]);

  useEffect(() => {
    try {
      localStorage.setItem("calendar.viewMode", viewMode);
    } catch {
      /* ignore */
    }
  }, [viewMode]);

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
      const typesLabel = formatTaskTypesLabel(getTaskTypes(t));
      const hm = timeShort(t.warehouse_time || t.start_time);
      const roles = row.task_roles?.length ? ` (${row.task_roles.join(" · ")})` : "";
      const summary = `${typesLabel}${hm ? ` ${hm}` : ""}${roles}`;

      if (t.event_id) {
        evIds.add(t.event_id);
        const dayKeyStr = `${t.event_id}:${t.task_date}`;
        const dayList = byEvDay.get(dayKeyStr) ?? [];
        if (!dayList.includes(summary)) byEvDay.set(dayKeyStr, [...dayList, summary]);

        const evSummary = `${dateShort(t.task_date).slice(0, 5)} ${summary}`;
        const evList = byEv.get(t.event_id) ?? [];
        if (!evList.includes(evSummary)) byEv.set(t.event_id, [...evList, evSummary]);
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
        const dayList = byEvDay.get(dayKeyStr) ?? [];
        if (!dayList.includes(label)) byEvDay.set(dayKeyStr, [...dayList, label]);
      }
      const evList = byEv.get(s.event_id) ?? [];
      if (!evList.includes(label)) byEv.set(s.event_id, [...evList, label]);
    }

    const dayIdToEvent = new Map((eventDaysQ.data ?? []).map((d) => [d.id, d]));
    for (const dc of eventDayCrewQ.data ?? []) {
      if (!myCrewIds.has(dc.crew_member_id)) continue;
      const ed = dayIdToEvent.get(dc.event_day_id);
      if (!ed) continue;
      evIds.add(ed.event_id);
      const dayKeyStr = `${ed.event_id}:${ed.day_date}`;
      const label = dc.role_text || "משובץ";
      const dayList = byEvDay.get(dayKeyStr) ?? [];
      if (!dayList.includes(label)) byEvDay.set(dayKeyStr, [...dayList, label]);
      const evList = byEv.get(ed.event_id) ?? [];
      if (!evList.includes(label)) byEv.set(ed.event_id, [...evList, label]);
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
        const taskTypes = getTaskTypes(task);
        const typesLabel = formatTaskTypesLabel(taskTypes);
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
          title: `★ ${typesLabel} · ${baseTitle}`,
          date: task.task_date,
          time: task.warehouse_time || task.start_time || null,
          status: taskTypes.includes("teardown") && !taskTypes.includes("setup") ? "נסגר" : (ev?.status ?? "נסגר"),
          eventId: task.event_id ?? undefined,
          location: locParts.join(" · ") || null,
          clientName: null,
          isMyAssignment: true,
          myTaskSummary: `${typesLabel}${mine.task_roles?.length ? ` · ${mine.task_roles.join(" · ")}` : ""}`,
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

      return personalItems.sort((a, b) => `${a.date}${a.time ?? ""}`.localeCompare(`${b.date}${b.time ?? ""}`));
    }

    const eventItems: CalItem[] = (eventsQ.data ?? []).flatMap((e) => {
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
          location: showDeptAssignmentControls && isMyDayOrEvent ? `★ ${e.venue || "משובץ"}` : e.venue,
          clientName: showDeptAssignmentControls && isMyDayOrEvent && clientName ? `★ ${clientName}` : clientName,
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

    return eventItems.sort((a, b) => `${a.date}${a.time ?? ""}`.localeCompare(`${b.date}${b.time ?? ""}`));
  }, [
    effectivePersonalOnly,
    showDeptAssignmentControls,
    eventsQ.data,
    dispatchTasksQ.data,
    dispatchCrewQ.data,
    shiftsQ.data,
    myCrewIds,
    assignedEventIds,
    mySummaryByEventDay,
    mySummaryByEvent,
    eventsById,
    clientById,
    daySpanByEvent,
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
  const isCurrentMonth = monthPrefix === format(new Date(), "yyyy-MM");

  const myMonthCount = useMemo(() => {
    const seen = new Set<string>();
    for (const t of dispatchTasksQ.data ?? []) {
      if (!t.task_date.startsWith(monthPrefix)) continue;
      const hasMe = (dispatchCrewQ.data ?? []).some((c) => c.task_id === t.id && myCrewIds.has(c.crew_member_id));
      if (hasMe) seen.add(`task:${t.id}`);
    }
    for (const s of shiftsQ.data ?? []) {
      const d = String(s.starts_at ?? "").slice(0, 10);
      if (d.startsWith(monthPrefix) && myCrewIds.has(s.crew_member_id)) seen.add(`shift:${s.id}`);
    }
    return seen.size;
  }, [dispatchTasksQ.data, dispatchCrewQ.data, shiftsQ.data, myCrewIds, monthPrefix]);

  const loading =
    eventsQ.isLoading ||
    (scope === "assigned" && (crewQ.isLoading || dispatchTasksQ.isLoading || dispatchCrewQ.isLoading));

  useEffect(() => {
    if (!loading && canViewCalendar) {
      restoreSavedScrollIfPending("/calendar", false);
    }
  }, [loading, canViewCalendar]);

  if (!canViewCalendar) return <NoAccess moduleLabel="היומן" />;

  const error = eventsQ.error;

  if (loading) return <PageSkeleton />;
  if (error) {
    return (
      <ErrorState
        message={(error as Error).message}
        onRetry={() => {
          eventsQ.refetch();
          dispatchTasksQ.refetch();
          dispatchCrewQ.refetch();
        }}
      />
    );
  }

  function shift(direction: -1 | 1) {
    setCursor((c) => (direction === 1 ? addMonths(c, 1) : subMonths(c, 1)));
  }

  function jumpToToday() {
    const now = new Date();
    setCursor(now);
    setFocusedDateKey(todayISO());
    setDaySheet(null);
    writeCalendarMemory({
      monthIso: `${format(now, "yyyy-MM")}-01`,
      openSheetDate: null,
      focusedDate: todayISO(),
    });
  }

  function openEvent(date?: string) {
    setEventDate(date ?? todayISO());
    setEventOpen(true);
  }

  function handleAddQuoteForDay(dateISO: string) {
    setDaySheet(null);
    writeCalendarMemory({ openSheetDate: null, focusedDate: dateISO });
    navigate({
      to: "/quotes/new",
      search: { date: dateISO },
    });
  }

  function handleNavigateEvent(eventId: string) {
    const ev = eventsById.get(eventId);
    if (ev?.event_date) {
      setFocusedDateKey(ev.event_date);
      writeCalendarMemory({ focusedDate: ev.event_date });
    }
    if (canOpenManagementEvent) {
      navigate({ to: "/events/$id", params: { id: eventId } });
    } else {
      navigate({ to: "/events/$id/crew-sheet", params: { id: eventId } });
    }
  }

  const selectedDateKey = daySheet
    ? format(daySheet, "yyyy-MM-dd")
    : focusedDateKey && focusedDateKey.startsWith(monthPrefix)
      ? focusedDateKey
      : null;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-1.5 shadow-2xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <h1 className="me-1 text-base font-extrabold text-foreground">
            {scope === "assigned" ? "היומן שלי" : calendarContent.title}
          </h1>

          <Button type="button" variant="outline" size="icon" className="size-8" onClick={() => shift(-1)} aria-label={calendarContent.prevMonth}>
            <ChevronRight className="size-4" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={cn(
              "h-8 px-2.5 text-xs",
              !isCurrentMonth && "border-primary/50 bg-primary/10 font-bold text-primary hover:bg-primary/15",
            )}
            onClick={jumpToToday}
          >
            {calendarContent.today}
          </Button>
          <Button type="button" variant="outline" size="icon" className="size-8" onClick={() => shift(1)} aria-label={calendarContent.nextMonth}>
            <ChevronLeft className="size-4" />
          </Button>

          <div className="ms-1 flex items-baseline gap-2">
            <h2 className="text-sm font-bold text-foreground sm:text-base">{monthLabel(cursor)}</h2>
            {showHebrewDate ? (
              <span className="text-[11px] font-medium text-muted-foreground">{getHebrewMonthLabel(cursor)}</span>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("detailed")}
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors",
                viewMode === "detailed" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <LayoutGrid className="size-3.5" />
              תצוגה מפורטת
            </button>
            <button
              type="button"
              onClick={() => setViewMode("summary")}
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors",
                viewMode === "summary" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <BarChart3 className="size-3.5" />
              סיכום יומי (מספרים)
            </button>
          </div>

          {canCreateQuote ? <QuoteImportButton /> : null}
          {fullScope && can("clients", "edit") ? (
            <Button type="button" size="sm" className="h-8 text-xs" onClick={() => openEvent()}>
              <Plus className="size-3.5" /> אירוע חדש
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {(canEditCalendar
            ? calendarContent.colorLegend
            : calendarContent.colorLegend.filter((entry) => entry.status === "ממתין לסגירה" || entry.status === "נסגר")
          ).map((entry) => (
            <span
              key={entry.label}
              className={cn(
                "rounded-full border px-2 py-0.5 text-[10.5px] font-semibold",
                calendarItemColor({ kind: "event", status: entry.status }),
              )}
            >
              {entry.label}
            </span>
          ))}

          {showDeptAssignmentControls ? (
            <div className="ms-1 inline-flex rounded-lg border border-indigo-200 bg-indigo-50/60 p-0.5">
              <button
                type="button"
                onClick={() => setAssignmentFilter("all")}
                className={cn(
                  "rounded px-2 py-0.5 text-[11px] font-bold transition-colors",
                  assignmentFilter === "all" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                כל אירועי החברה
              </button>
              <button
                type="button"
                onClick={() => setAssignmentFilter("mine")}
                className={cn(
                  "inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-bold transition-colors",
                  assignmentFilter === "mine" ? "bg-amber-500 text-amber-950" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Star className="size-3 fill-current" /> רק השיבוצים שלי ({myMonthCount})
              </button>
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <Switch checked={showHebrewDate} onCheckedChange={setShowHebrewDate} label="הצגת תאריך עברי" />
            תאריך עברי
          </label>
          <label className="flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <Switch checked={showHolidays} onCheckedChange={setShowHolidays} label="הצגת חגי ישראל" />
            חגי ישראל
          </label>
        </div>
      </div>

      <MonthGrid
        month={cursor}
        items={items}
        viewMode={viewMode}
        selectedDateKey={selectedDateKey}
        onDayClick={setDaySheet}
        onEventClick={handleNavigateEvent}
        onAccountingClick={(id) => navigate({ to: "/events/$id/accounting", params: { id } })}
        labels={{
          weekdays: calendarContent.weekdays,
          more: calendarContent.more,
          allDay: calendarContent.allDay,
          event: calendarContent.event,
        }}
        dayLabel={dateLong}
        ariaLabel={calendarContent.dayAria}
        showHebrewDate={showHebrewDate}
        showHolidays={showHolidays}
        restrictedStatusColors={!canEditCalendar}
      />

      <Sheet
        open={!!daySheet}
        onOpenChange={(v) => {
          if (!v) {
            setDaySheet(null);
            writeCalendarMemory({ openSheetDate: null });
          }
        }}
        title={daySheet ? dateLong(daySheet) : ""}
        description={
          daySheet
            ? `${(byDate.get(format(daySheet, "yyyy-MM-dd")) ?? []).length} אירועים ביום זה`
            : ""
        }
        footer={
          daySheet && (canCreateQuote || (fullScope && can("clients", "edit"))) ? (
            <div className="flex flex-col gap-2 sm:flex-row">
              {canCreateQuote ? (
                <Button
                  type="button"
                  variant={fullScope && can("clients", "edit") ? "outline" : "default"}
                  className="w-full"
                  onClick={() => handleAddQuoteForDay(format(daySheet, "yyyy-MM-dd"))}
                >
                  <FilePlus2 className="size-4 text-amber-600" />
                  הוסף הצעת מחיר ליום זה
                </Button>
              ) : null}
              {fullScope && can("clients", "edit") ? (
                <Button
                  type="button"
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
          <div className="mb-3 rounded-lg border border-border bg-muted/30 px-3 py-2">
            <p className="text-xs font-semibold text-foreground">{getHebrewDate(daySheet).formatted}</p>
            {getHolidays(daySheet).length ? (
              <ul className="mt-0.5 space-y-0.5">
                {getHolidays(daySheet).map((holiday, index) => (
                  <li key={`${holiday.name}-${index}`} className={`text-[11px] ${HOLIDAY_TEXT[holiday.category]}`}>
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
            canCreateQuote={canCreateQuote}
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
              writeCalendarMemory({ openSheetDate: null });
              handleNavigateEvent(id);
            }}
          />
        ) : null}
      </Sheet>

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
}: {
  items: CalItem[];
  restrictedStatusColors?: boolean;
  showAssignmentBadges?: boolean;
  canOpenManagementEvent: boolean;
  canCreateQuote: boolean;
  canViewReport: (eventId: string) => boolean;
  onEvent: (id: string) => void;
}) {
  if (!items.length) {
    return <p className="py-8 text-center text-sm text-muted-foreground">אין אירועים ביום זה.</p>;
  }
  return (
    <ul className="space-y-2">
      {items.map((item) => {
        const cleanTitle = item.title.replace(/^★\s*משובץ\s*·\s*/, "");
        const cleanClient = item.clientName ? item.clientName.replace(/^★\s*/, "") : null;
        const cleanLocation = item.location ? item.location.replace(/^★\s*/, "") : null;
        const baseCardClass =
          EVENT_STATUS_CARD[
            restrictedStatusColors ? (item.status === "נסגר" ? "נסגר" : "ממתין לסגירה") : item.status
          ] ?? "border-border bg-card";
        const assignmentRing =
          showAssignmentBadges
            ? item.isMyAssignment
              ? "ring-2 ring-amber-500/80 shadow-xs"
              : "opacity-90"
            : "";

        return (
          <li key={`${item.kind}-${item.id}`} className={`rounded-xl border p-3 ${baseCardClass} ${assignmentRing}`}>
            {showAssignmentBadges ? (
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
                <p className="truncate text-sm font-semibold text-foreground">{cleanTitle}</p>
                {cleanClient && !sameDisplayName(cleanTitle, cleanClient) ? (
                  <p className="mt-0.5 truncate text-xs text-current opacity-80">{cleanClient}</p>
                ) : null}
                {cleanLocation ? (
                  <p className="mt-0.5 truncate text-xs text-current opacity-80">{cleanLocation}</p>
                ) : null}
                {item.accountingSummary && item.eventId ? (
                  <Link
                    to="/events/$id/accounting"
                    params={{ id: item.eventId }}
                    className="mt-1 block max-w-full break-words py-1 text-xs font-medium underline underline-offset-2"
                  >
                    {item.accountingSummary}
                  </Link>
                ) : null}
              </div>
              {restrictedStatusColors ? (
                <span className="text-xs font-medium text-foreground">{formatStatusLabel(item.status)}</span>
              ) : (
                <StatusPill status={item.status} />
              )}
            </div>
            {item.eventId ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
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
          </li>
        );
      })}
    </ul>
  );
}
// END OF FILE - src/routes/_app.calendar.tsx
