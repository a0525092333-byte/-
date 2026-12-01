import {
  addDays,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  startOfMonth,
  startOfWeek,
} from "date-fns";
import { cn } from "@/lib/utils";
import { EVENT_STATUS_SOLID } from "@/lib/status-labels";
import { getHebrewDate, getHolidays, type HolidayCategory } from "@/lib/hebrew-calendar";

const HOLIDAY_TEXT: Record<HolidayCategory, string> = {
  chag: "text-primary",
  tzom: "text-slate-600",
  moed: "text-amber-700",
  modern: "text-sky-700",
  rosh_chodesh: "text-muted-foreground/70",
};
const HOLIDAY_DOT: Record<HolidayCategory, string> = {
  chag: "bg-primary",
  tzom: "bg-slate-500",
  moed: "bg-amber-500",
  modern: "bg-sky-500",
  rosh_chodesh: "bg-muted-foreground/50",
};

const GREGORIAN_MONTHS_HE = [
  "ינואר",
  "פברואר",
  "מרץ",
  "אפריל",
  "מאי",
  "יוני",
  "יולי",
  "אוגוסט",
  "ספטמבר",
  "אוקטובר",
  "נובמבר",
  "דצמבר",
] as const;

export type CalendarViewMode = "detailed" | "summary";

export type MonthGridItem = {
  id: string;
  kind: "event" | "meeting";
  title: string;
  date: string;
  time: string | null;
  status: string;
  eventId?: string;
  location?: string | null;
  clientName?: string | null;
  accountingSummary?: string;
};

export function calendarItemColor(
  item: Pick<MonthGridItem, "kind" | "status">,
  restricted = false,
): string {
  if (item.kind === "meeting") return "bg-sky-50 text-sky-800 border-sky-200";
  if (restricted) {
    return item.status === "נסגר"
      ? EVENT_STATUS_SOLID["נסגר"]
      : EVENT_STATUS_SOLID["ממתין לסגירה"];
  }
  return EVENT_STATUS_SOLID[item.status] ?? "bg-muted text-foreground border-border";
}

export type MonthGridLabels = {
  weekdays: readonly string[];
  more: string;
  allDay: string;
  event: string;
  meeting?: string;
};

const SUMMARY_BADGES: Array<{
  status: string;
  label: (count: number) => string;
  pillClass: string;
  dotClass: string;
}> = [
  {
    status: "שולם",
    label: (n) => (n === 1 ? "שולם" : "שולמו"),
    pillClass: "border-green-300 bg-green-100 text-green-950",
    dotClass: "bg-green-600",
  },
  {
    status: "ממתין לתשלום",
    label: (n) => (n === 1 ? "ממתין לתשלום" : "ממתינים לתשלום"),
    pillClass: "border-red-300 bg-red-100 text-red-900",
    dotClass: "bg-red-600",
  },
  {
    status: "נסגר",
    label: (n) => (n === 1 ? "נסגר" : "נסגרו"),
    pillClass: "border-blue-300 bg-blue-100 text-blue-950",
    dotClass: "bg-blue-600",
  },
  {
    status: "ממתין לסגירה",
    label: (n) => (n === 1 ? "ממתין לסגירה" : "לא נסגרו"),
    pillClass: "border-amber-300 bg-amber-100 text-amber-950",
    dotClass: "bg-amber-500",
  },
];

export function MonthGrid({
  month,
  items,
  onDayClick,
  onEventClick,
  onAccountingClick,
  labels,
  dayLabel,
  ariaLabel,
  showHebrewDate = true,
  showHolidays = true,
  restrictedStatusColors = false,
  viewMode = "detailed",
  selectedDateKey = null,
  className,
}: {
  month: Date;
  items: MonthGridItem[];
  onDayClick: (date: Date) => void;
  onEventClick: (eventId: string) => void;
  onAccountingClick?: (eventId: string) => void;
  labels: MonthGridLabels;
  dayLabel: (date: Date) => string;
  ariaLabel: (label: string, count: number) => string;
  showHebrewDate?: boolean;
  showHolidays?: boolean;
  restrictedStatusColors?: boolean;
  viewMode?: CalendarViewMode;
  selectedDateKey?: string | null;
  className?: string;
}) {
  const byDate = new Map<string, MonthGridItem[]>();
  for (const item of items) {
    const arr = byDate.get(item.date) ?? [];
    arr.push(item);
    byDate.set(item.date, arr);
  }

  const gridStart = startOfWeek(startOfMonth(month), { weekStartsOn: 0 });
  const gridEnd = endOfWeek(endOfMonth(month), { weekStartsOn: 0 });
  const days: Date[] = [];
  for (let d = gridStart; d <= gridEnd; d = addDays(d, 1)) days.push(d);

  const today = new Date();
  const isSummary = viewMode === "summary";

  return (
    <div className={cn("overflow-hidden rounded-xl border border-border bg-card", className)}>
      <div className="grid grid-cols-7 border-b border-border bg-muted/40">
        {labels.weekdays.map((label, index) => (
          <div
            key={`${label}-${index}`}
            className={cn(
              "px-1 py-1.5 text-center text-[10px] font-bold text-muted-foreground sm:text-xs",
              index === 6 && "bg-muted/60",
            )}
          >
            {label}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7">
        {days.map((day) => {
          const key = format(day, "yyyy-MM-dd");
          const dayItems = byDate.get(key) ?? [];
          const inMonth = isSameMonth(day, month);
          const isToday = isSameDay(day, today);
          const isSelected = selectedDateKey === key;
          const isSaturday = day.getDay() === 6;
          const label = dayLabel(day);
          const hebrew = showHebrewDate ? getHebrewDate(day) : null;
          const holidays = showHolidays ? getHolidays(day) : [];
          const primaryHoliday = holidays.find((holiday) => holiday.category !== "rosh_chodesh") ?? holidays[0];
          const gregLabel = `${day.getDate()} ${GREGORIAN_MONTHS_HE[day.getMonth()]}`;
          const hebLabel = hebrew ? `${hebrew.dayGematriya} ${hebrew.monthName}` : null;

          const countsByStatus = new Map<string, number>();
          if (isSummary && dayItems.length > 0) {
            for (const item of dayItems) {
              const effectiveStatus = restrictedStatusColors
                ? item.status === "נסגר"
                  ? "נסגר"
                  : "ממתין לסגירה"
                : SUMMARY_BADGES.some((b) => b.status === item.status)
                  ? item.status
                  : "ממתין לסגירה";
              countsByStatus.set(effectiveStatus, (countsByStatus.get(effectiveStatus) ?? 0) + 1);
            }
          }

          return (
            <div
              key={key}
              role="button"
              tabIndex={0}
              onClick={() => onDayClick(day)}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return;
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onDayClick(day);
                }
              }}
              aria-label={ariaLabel(label, dayItems.length)}
              className={cn(
                "group cursor-pointer border-b border-e border-border/70 p-1 text-start align-top transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 sm:px-1.5 sm:py-1",
                isSummary ? "min-h-[82px] sm:min-h-[104px]" : "min-h-[86px] sm:min-h-[124px]",
                !inMonth && "bg-muted/20",
                isSaturday && "bg-muted/30",
                isToday && "bg-accent/30 ring-1 ring-inset ring-primary/35",
                isSelected && "bg-primary/5 ring-2 ring-inset ring-primary",
              )}
            >
              <div className="mx-0.5 mb-1 border-b border-border/85 pb-1">
                <div className="flex flex-wrap items-baseline justify-between gap-x-1 gap-y-0.5 leading-none">
                  <span
                    className={cn(
                      "inline-flex items-center rounded px-1 py-0.5 text-[11.5px] font-bold tracking-tight sm:text-[13px]",
                      isToday
                        ? "bg-primary text-primary-foreground"
                        : inMonth
                          ? "text-foreground"
                          : "text-muted-foreground/60",
                    )}
                  >
                    {gregLabel}
                  </span>
                  {hebLabel ? (
                    <span
                      className={cn(
                        "truncate text-[9px] font-medium sm:text-[10.4px]",
                        inMonth ? "text-muted-foreground" : "text-muted-foreground/55",
                      )}
                    >
                      {hebLabel}
                    </span>
                  ) : null}
                </div>

                {primaryHoliday ? (
                  <span
                    className={cn(
                      "mt-0.5 flex min-w-0 items-center gap-0.5 text-[8.5px] leading-tight sm:text-[9.5px]",
                      HOLIDAY_TEXT[primaryHoliday.category],
                    )}
                  >
                    <span className={cn("size-1.5 shrink-0 rounded-full", HOLIDAY_DOT[primaryHoliday.category])} />
                    <span className="truncate">
                      {primaryHoliday.name}
                      {holidays.length > 1 ? ` +${holidays.length - 1}` : ""}
                    </span>
                  </span>
                ) : null}
              </div>

              {isSummary ? (
                dayItems.length > 0 ? (
                  <div className="space-y-1 pt-0.5">
                    <div className="flex items-center justify-between px-0.5 text-[9.5px] font-bold text-muted-foreground sm:text-[10.5px]">
                      <span>סה״כ {dayItems.length}</span>
                    </div>
                    <div className="flex flex-col gap-0.5">
                      {SUMMARY_BADGES.map((badge) => {
                        const count = countsByStatus.get(badge.status) ?? 0;
                        if (!count) return null;
                        return (
                          <div
                            key={badge.status}
                            className={cn(
                              "flex items-center justify-between gap-1 rounded border px-1.5 py-0.5 text-[9.5px] font-bold leading-tight sm:text-[10.5px]",
                              badge.pillClass,
                            )}
                          >
                            <span className="inline-flex min-w-0 items-center gap-1 truncate">
                              <span className={cn("size-1.5 shrink-0 rounded-full", badge.dotClass)} />
                              <span className="truncate">{badge.label(count)}</span>
                            </span>
                            <span className="shrink-0 font-extrabold">{count}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : null
              ) : (
                <div className="space-y-0.5 sm:space-y-1">
                  {dayItems.slice(0, 4).map((item) => (
                    <div
                      key={`${item.kind}-${item.id}`}
                      className={cn("w-full min-w-0 rounded border", calendarItemColor(item, restrictedStatusColors))}
                    >
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          if (item.eventId) {
                            onEventClick(item.eventId);
                          } else {
                            onDayClick(day);
                          }
                        }}
                        title={`${item.clientName ?? item.title}${item.location ? ` · ${item.location}` : ""}`}
                        className="block w-full min-w-0 rounded px-1 py-0.5 text-start leading-tight transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                      >
                        <span className="block truncate text-[9.5px] font-semibold sm:text-[10.5px]">
                          {item.clientName ?? item.title}
                        </span>
                        {item.location ? (
                          <span className="block truncate text-[8.5px] opacity-95 sm:text-[9.5px]">{item.location}</span>
                        ) : null}
                      </button>
                      {item.eventId && item.accountingSummary && onAccountingClick ? (
                        <button
                          type="button"
                          onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            onAccountingClick(item.eventId!);
                          }}
                          title={item.accountingSummary}
                          className="block w-full min-w-0 truncate rounded px-1 pb-0.5 text-start text-[8.5px] font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 sm:text-[9.5px]"
                        >
                          {item.accountingSummary}
                        </button>
                      ) : null}
                    </div>
                  ))}

                  {dayItems.length > 4 ? (
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        onDayClick(day);
                      }}
                      className="block w-full rounded px-1 text-start text-[9px] font-bold text-primary hover:underline sm:text-[10px]"
                    >
                      +{dayItems.length - 4} {labels.more}
                    </button>
                  ) : null}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
// END OF FILE - src/components/calendar/month-grid.tsx
