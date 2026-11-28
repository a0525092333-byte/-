import { useMemo } from "react";
import { CalendarDays } from "lucide-react";
import { useCrewMembers, useEventDayCrew, useEventDays, useEvents, useShifts } from "@/hooks/use-data";
import { assignedEventIdsFor, calendarScopeForRole, eventMatchesCalendarScope } from "@/lib/calendar-scope";
import { dateShort } from "@/lib/format";
import type { Profile } from "@/lib/types";

export function UserCalendarPreview({ profile }: { profile: Profile }) {
  const eventsQ = useEvents(true);
  const crewQ = useCrewMembers(true);
  const shiftsQ = useShifts(true);
  const eventDaysQ = useEventDays(undefined, true);
  const eventDayCrewQ = useEventDayCrew(true);

  const scope = calendarScopeForRole(profile.role);

  const myCrewIds = useMemo(() => {
    const emailNorm = profile.email?.trim().toLowerCase() ?? "";
    return new Set(
      (crewQ.data ?? [])
        .filter(
          (m) =>
            m.user_id === profile.id ||
            (Boolean(emailNorm) && Boolean(m.email) && m.email!.trim().toLowerCase() === emailNorm),
        )
        .map((m) => m.id),
    );
  }, [crewQ.data, profile.id, profile.email]);

  const assignedEventIds = useMemo(
    () =>
      assignedEventIdsFor(
        profile.id,
        crewQ.data ?? [],
        shiftsQ.data ?? [],
        eventDaysQ.data ?? [],
        eventDayCrewQ.data ?? [],
      ),
    [profile.id, crewQ.data, shiftsQ.data, eventDaysQ.data, eventDayCrewQ.data],
  );

  const previewRows = useMemo(() => {
    const evMap = new Map((eventsQ.data ?? []).map((e) => [e.id, e]));
    if (scope === "assigned") {
      const rows: { key: string; label: string; date: string }[] = [];
      for (const s of shiftsQ.data ?? []) {
        if (!myCrewIds.has(s.crew_member_id)) continue;
        const ev = evMap.get(s.event_id);
        if (!ev) continue;
        const dKey = String(s.starts_at ?? "").slice(0, 10) || ev.event_date;
        rows.push({
          key: `${s.id}-${dKey}`,
          label: `${s.role_title ? `${s.role_title} · ` : ""}${ev.title}`,
          date: dKey,
        });
      }
      return rows.sort((a, b) => a.date.localeCompare(b.date)).slice(0, 10);
    }

    return (eventsQ.data ?? [])
      .filter((event) => eventMatchesCalendarScope(event, scope, profile.id, assignedEventIds))
      .sort((a, b) => (a.event_date ?? "").localeCompare(b.event_date ?? ""))
      .slice(0, 8)
      .map((event) => ({
        key: event.id,
        label: event.title,
        date: event.event_date,
      }));
  }, [eventsQ.data, shiftsQ.data, myCrewIds, scope, profile.id, assignedEventIds]);

  const loading =
    eventsQ.isLoading ||
    crewQ.isLoading ||
    shiftsQ.isLoading ||
    eventDaysQ.isLoading ||
    eventDayCrewQ.isLoading;

  return (
    <div className="rounded-xl border border-border bg-muted/30 p-3">
      <div className="flex items-center gap-2">
        <CalendarDays className="size-4 text-muted-foreground" />
        <p className="text-sm font-medium text-foreground">היומן של {profile.full_name}</p>
      </div>
      {loading ? (
        <p className="mt-2 text-xs text-muted-foreground">טוען יומן…</p>
      ) : previewRows.length === 0 ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {scope === "assigned" ? "לא שובצו למשתמש משימות." : "אין אירועים להצגה."}
        </p>
      ) : (
        <ul className="mt-2 space-y-1.5">
          {previewRows.map((row) => (
            <li key={row.key} className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate text-foreground">{row.label}</span>
              <span className="shrink-0 text-muted-foreground">{dateShort(row.date)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
// END OF FILE - src/components/users/user-calendar-preview.tsx
