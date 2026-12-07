import { useEffect, useState } from "react";
import { Clock, Play, Square } from "lucide-react";
import { diffCalendarDays, elapsedSeconds, formatDuration, pad2 } from "@/lib/attendance";
import { dateShort, todayISO, weekdayShort } from "@/lib/format";
import type { TimeEntry } from "@/lib/types";

export function ClockCard({
  openEntry,
  employeeName,
  busy,
  onClockIn,
  onRequestClockOut,
}: {
  openEntry: TimeEntry | null;
  employeeName?: string | null;
  busy: boolean;
  onClockIn: () => void;
  onRequestClockOut: () => void;
}) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const dateLabel = new Intl.DateTimeFormat("he-IL", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(now);

  const currentClock = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  const elapsed = openEntry ? elapsedSeconds(openEntry.start_time, now, openEntry.work_date) : 0;
  const startedPreviousDay = openEntry ? diffCalendarDays(openEntry.work_date, todayISO()) > 0 : false;

  return (
    <div className="flex min-h-[58vh] flex-col items-center justify-center px-4 py-8 text-center select-none">
      {/* כותרת נקייה ועדינה */}
      <div className="mb-8 space-y-1">
        {employeeName ? (
          <p className="text-base font-semibold text-foreground">שלום, {employeeName}</p>
        ) : null}
        <p className="text-xs font-medium text-muted-foreground">
          {dateLabel} · <span className="num">{currentClock}</span>
        </p>
      </div>

      {/* לחצן עגול מרכזי יחיד — כניסה / יציאה */}
      <div className="relative flex items-center justify-center">
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute -inset-3 rounded-full transition-all duration-500 ${
            openEntry
              ? "animate-pulse bg-rose-500/15 ring-2 ring-rose-400/30"
              : "bg-emerald-500/12 ring-2 ring-emerald-400/25"
          }`}
        />

        <button
          type="button"
          disabled={busy}
          onClick={openEntry ? onRequestClockOut : onClockIn}
          aria-label={openEntry ? "יציאה ממשמרת" : "כניסה למשמרת"}
          className={`relative flex size-48 cursor-pointer flex-col items-center justify-center gap-2 rounded-full text-white shadow-xl transition-all duration-200 active:scale-95 disabled:cursor-not-allowed disabled:opacity-60 sm:size-56 ${
            openEntry
              ? "bg-gradient-to-b from-rose-500 to-rose-600 ring-8 ring-rose-500/15 hover:from-rose-600 hover:to-rose-700"
              : "bg-gradient-to-b from-emerald-500 to-emerald-600 ring-8 ring-emerald-500/15 hover:from-emerald-600 hover:to-emerald-700"
          }`}
        >
          {openEntry ? (
            <Square className="size-8 fill-white/90 text-white" aria-hidden="true" />
          ) : (
            <Play className="size-9 fill-white/90 text-white" aria-hidden="true" />
          )}
          <span className="text-3xl font-black tracking-tight sm:text-4xl">
            {busy ? "מעדכן…" : openEntry ? "יציאה" : "כניסה"}
          </span>
        </button>
      </div>

      {/* שעון רץ שסופר שעות מתחת לכפתור (נפתח בזמן משמרת פעילה, כולל 24+ שעות ברצף) */}
      {openEntry ? (
        <div className="mt-8 w-full max-w-xs rounded-2xl border border-rose-200/80 bg-card px-6 py-4 shadow-sm">
          <div className="flex items-center justify-center gap-1.5 text-xs font-bold text-rose-700">
            <Clock className="size-3.5 animate-spin [animation-duration:8s]" />
            <span>זמן משמרת פעילה</span>
          </div>
          <p dir="ltr" className="num mt-1 text-4xl font-black tracking-wider text-foreground sm:text-5xl">
            {formatDuration(elapsed)}
          </p>
          <p className="mt-1.5 text-xs font-medium text-muted-foreground">
            {startedPreviousDay
              ? `כניסה: ${weekdayShort(openEntry.work_date)} ${dateShort(openEntry.work_date)} בשעה ${openEntry.start_time?.slice(0, 5)}`
              : `כניסה בשעה ${openEntry.start_time?.slice(0, 5)}`}
          </p>
          {elapsed >= 86_400 ? (
            <span className="mt-2 inline-block rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold text-amber-900">
              משמרת רציפה מעל 24 שעות — כל השעות מחוברות יחד
            </span>
          ) : null}
        </div>
      ) : (
        <p className="mt-6 text-sm font-medium text-muted-foreground">
          לחץ על כניסה לתחילת ספירת שעות העבודה
        </p>
      )}
    </div>
  );
}
