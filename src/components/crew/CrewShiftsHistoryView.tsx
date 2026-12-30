import { useMemo, useState } from "react";
import { ArrowUpDown, MoreHorizontal, SlidersHorizontal } from "lucide-react";

export type ShiftHistoryEntry = {
  id: string;
  work_date: string; // YYYY-MM-DD
  start_time: string | null; // HH:MM:SS
  end_time: string | null; // HH:MM:SS
  break_minutes?: number | null;
  note?: string | null;
  status?: string | null;
  travel_amount?: number | null;
  event_title?: string | null;
  event_venue?: string | null;
};

const HEBREW_MONTHS = [
  "ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני",
  "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר",
];

const DAY_BADGE = ["יום א", "יום ב", "יום ג", "יום ד", "יום ה", "יום ו", "שבת"];

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function toMinutes(t: string | null | undefined): number | null {
  if (!t) return null;
  const [h, m] = t.split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

function computeDurationMinutes(entry: ShiftHistoryEntry): { mins: number; crossesMidnight: boolean } {
  const s = toMinutes(entry.start_time);
  const e = toMinutes(entry.end_time);
  if (s === null || e === null) return { mins: 0, crossesMidnight: false };
  const crossesMidnight = e < s;
  const raw = crossesMidnight ? e + 24 * 60 - s : e - s;
  const brk = Math.max(0, Number(entry.break_minutes) || 0);
  return { mins: Math.max(0, raw - brk), crossesMidnight };
}

function formatHM(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${pad2(h)}:${pad2(m)}`;
}

function formatDayMonth(dateISO: string, addDays = 0): string {
  const [y, m, d] = dateISO.slice(0, 10).split("-").map(Number);
  const dt = new Date(y, m - 1, d + addDays);
  return `${dt.getDate()}/${dt.getMonth() + 1}`;
}

function parseShiftMetaFromNote(note: string | null | undefined): {
  ratePct: number;
  commute: number;
  bonus: number;
} {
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

export function CrewShiftsHistoryView({
  monthKey,
  onChangeMonth,
  entries,
  hourlyRate,
  headerTitle = "נס מולטימדיה",
  onSelectEntry,
  onOpenQuickActions,
  onOpenFilter,
}: {
  monthKey: string;
  onChangeMonth: (nextMonthKey: string) => void;
  entries: ShiftHistoryEntry[];
  hourlyRate: number;
  headerTitle?: string;
  onSelectEntry?: (entry: ShiftHistoryEntry) => void;
  onOpenQuickActions?: () => void;
  onOpenFilter?: () => void;
}) {
  const [sortDesc, setSortDesc] = useState(false);

  const [yearNum, monthNum] = useMemo(() => {
    const [y, m] = monthKey.split("-").map(Number);
    return [y || new Date().getFullYear(), m || new Date().getMonth() + 1];
  }, [monthKey]);

  const rows = useMemo(() => {
    const mapped = entries.map((entry) => {
      const [y, m, d] = entry.work_date.slice(0, 10).split("-").map(Number);
      const dayIdx = new Date(y, m - 1, d).getDay();
      const { mins, crossesMidnight } = computeDurationMinutes(entry);
      const meta = parseShiftMetaFromNote(entry.note);
      const baseWage = (mins / 60) * (hourlyRate || 0) * (meta.ratePct / 100);
      const travel = Number(entry.travel_amount) || meta.commute;
      const wage = Math.round(baseWage + travel + meta.bonus);

      return {
        entry,
        dayIdx,
        isShabbat: dayIdx === 6,
        dayLabel: DAY_BADGE[dayIdx] ?? "",
        dateLabel: formatDayMonth(entry.work_date, 0),
        nextDateLabel: crossesMidnight ? formatDayMonth(entry.work_date, 1) : null,
        startLabel: entry.start_time ? entry.start_time.slice(0, 5) : "—",
        endLabel: entry.end_time ? entry.end_time.slice(0, 5) : "פתוח",
        hoursLabel: entry.end_time ? formatHM(mins) : "—",
        mins,
        wage,
        hasNote: Boolean(entry.note && entry.note.trim()),
      };
    });

    return mapped.sort((a, b) => {
      const ka = `${a.entry.work_date} ${a.entry.start_time ?? ""}`;
      const kb = `${b.entry.work_date} ${b.entry.start_time ?? ""}`;
      return sortDesc ? kb.localeCompare(ka) : ka.localeCompare(kb);
    });
  }, [entries, hourlyRate, sortDesc]);

  const totals = useMemo(() => {
    let totalMins = 0;
    let totalWage = 0;
    for (const r of rows) {
      totalMins += r.mins;
      totalWage += r.wage;
    }
    return {
      count: rows.length,
      hoursLabel: formatHM(totalMins),
      wageLabel: totalWage.toLocaleString("he-IL"),
    };
  }, [rows]);

  const today = new Date();

  return (
    <div dir="rtl" className="relative flex min-h-dvh flex-col bg-background text-foreground">
      <header className="sticky top-0 z-20 border-b border-border bg-card">
        <div className="flex items-center justify-between px-4 py-3">
          <span className="num text-sm font-semibold text-muted-foreground">
            {today.getDate()}/{today.getMonth() + 1}
          </span>
          <h1 className="text-base font-bold tracking-tight">{headerTitle}</h1>
          <button
            type="button"
            onClick={onOpenFilter}
            className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted"
            aria-label="סינון והגדרות"
          >
            <SlidersHorizontal className="size-4" />
          </button>
        </div>

        <div className="flex items-center gap-2 border-t border-border/60 px-3 py-2">
          <span className="num shrink-0 rounded-full border border-border px-2.5 py-0.5 text-xs font-bold">
            {yearNum}
          </span>
          <div className="no-scrollbar flex flex-1 items-center gap-1.5 overflow-x-auto">
            {HEBREW_MONTHS.map((name, idx) => {
              const m = idx + 1;
              const active = m === monthNum;
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => onChangeMonth(`${yearNum}-${pad2(m)}`)}
                  className={`shrink-0 rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                    active
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  {name}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => setSortDesc((v) => !v)}
            className="shrink-0 rounded-lg p-1.5 text-muted-foreground hover:bg-muted"
            aria-label="היפוך מיון"
            title={sortDesc ? "חדש לישן" : "ישן לחדש"}
          >
            <ArrowUpDown className="size-4" />
          </button>
        </div>

        <div className="grid grid-cols-[1.45fr_0.85fr_0.85fr_0.85fr_1fr] items-center border-t border-border bg-muted/40 px-3 py-2 text-xs font-bold text-muted-foreground">
          <span className="text-start">תאריך</span>
          <span className="text-center">כניסה</span>
          <span className="text-center">יציאה</span>
          <span className="text-center">שעות</span>
          <span className="text-end">שכר</span>
        </div>
      </header>

      <main className="flex-1 divide-y divide-border/60 pb-20">
        {!rows.length ? (
          <p className="py-12 text-center text-sm text-muted-foreground">
            אין משמרות מדווחות לחודש זה.
          </p>
        ) : (
          rows.map((r) => (
            <button
              key={r.entry.id}
              type="button"
              onClick={() => onSelectEntry?.(r.entry)}
              className={`grid w-full grid-cols-[1.45fr_0.85fr_0.85fr_0.85fr_1fr] items-center px-3 py-3 text-start transition-colors hover:bg-muted/40 ${
                r.isShabbat ? "bg-amber-500/10" : "odd:bg-card even:bg-muted/15"
              }`}
            >
              <div className="flex items-center gap-2">
                <span className="relative flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-[10px] font-bold">
                  {r.dayLabel}
                  {r.hasNote ? (
                    <span
                      className="absolute -bottom-0.5 -left-0.5 size-2.5 rounded-xs border border-card bg-amber-400"
                      aria-label="יש הערה"
                    />
                  ) : null}
                </span>
                <div className="flex flex-col leading-tight text-xs font-medium text-foreground">
                  {r.nextDateLabel ? (
                    <>
                      <span className="num text-[11px] text-muted-foreground">{r.nextDateLabel}</span>
                      <span className="num">{r.dateLabel}</span>
                    </>
                  ) : (
                    <span className="num text-sm">{r.dateLabel}</span>
                  )}
                </div>
              </div>

              <span className="num text-center text-sm text-muted-foreground">{r.startLabel}</span>
              <span className="num text-center text-sm text-muted-foreground">{r.endLabel}</span>
              <span className="num text-center text-sm font-medium">{r.hoursLabel}</span>
              <span className="num text-end text-sm font-bold text-foreground">
                ₪{r.wage.toLocaleString("he-IL")}
              </span>
            </button>
          ))
        )}
      </main>

      {onOpenQuickActions ? (
        <button
          type="button"
          onClick={onOpenQuickActions}
          className="fixed right-4 bottom-16 z-30 flex size-12 items-center justify-center rounded-full border border-border bg-primary text-primary-foreground shadow-lg"
          aria-label="פעולות נוספות"
        >
          <MoreHorizontal className="size-5" />
        </button>
      ) : null}

      <footer className="fixed inset-x-0 bottom-0 z-20 flex items-center justify-between border-t border-border bg-card px-4 py-3 text-sm font-bold">
        <span>דיווחים: <span className="num">{totals.count}</span></span>
        <span>שעות: <span className="num">{totals.hoursLabel}</span></span>
        <span>שכר: <span className="num">₪{totals.wageLabel}</span></span>
      </footer>
    </div>
  );
}
