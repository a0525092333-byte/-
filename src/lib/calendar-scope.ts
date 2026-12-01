import type { EventRow, Role } from "./types";

/**
 * One source of truth for which events a user may see in the calendar:
 * - Super-admin / admin / accounting / sales → all company events (when granted `calendar` permission)
 * - Department / ops managers (`fullCalendarAccess = true`) → all company events
 * - Regular crew / warehouse without `fullCalendarAccess` → only events they are personally assigned to
 */
export type CalendarScope = "all" | "assigned" | "own";

export function calendarScopeForRole(
  role: Role | null | undefined,
  fullCalendarAccess?: boolean | null,
): CalendarScope {
  if (fullCalendarAccess) return "all";
  if (role === "admin" || role === "sales" || role === "accounting") return "all";
  return "assigned";
}

export function eventMatchesCalendarScope(
  event: Pick<EventRow, "id" | "sales_rep_id">,
  scope: CalendarScope,
  userId: string | null | undefined,
  assignedEventIds: Set<string>,
): boolean {
  if (scope === "all") return true;
  if (scope === "own") return Boolean(userId) && event.sales_rep_id === userId;
  return assignedEventIds.has(event.id);
}

export function assignedEventIdsFor(
  userId: string | null | undefined,
  crew: Array<{ id: string; user_id: string | null }>,
  shifts: Array<{ event_id: string; crew_member_id: string }>,
  eventDays: Array<{ id: string; event_id: string }>,
  eventDayCrew: Array<{ event_day_id: string; crew_member_id: string }>,
): Set<string> {
  const ids = new Set<string>();
  if (!userId) return ids;
  const myCrewIds = new Set(crew.filter((member) => member.user_id === userId).map((member) => member.id));
  if (!myCrewIds.size) return ids;
  for (const shift of shifts) {
    if (myCrewIds.has(shift.crew_member_id)) ids.add(shift.event_id);
  }
  const dayToEvent = new Map(eventDays.map((day) => [day.id, day.event_id]));
  for (const assignment of eventDayCrew) {
    if (!myCrewIds.has(assignment.crew_member_id)) continue;
    const eventId = dayToEvent.get(assignment.event_day_id);
    if (eventId) ids.add(eventId);
  }
  return ids;
}
// END OF FILE - src/lib/calendar-scope.ts
