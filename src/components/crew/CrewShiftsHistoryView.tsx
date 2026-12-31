import { useMemo, useState } from "react";
import {
  ArrowUpDown,
  CheckCircle2,
  MoreHorizontal,
  Pencil,
  Receipt,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import {
  calculateDailyMinimumPay,
  type DailyMinimumType,
} from "@/lib/daily-minimum";
import type { TimeEntryReceiptMeta } from "@/lib/attendance";

export type ShiftHistoryEntry = {
  id: string;
  work_date: string; // YYYY-MM-DD
  start_time: string | null; // HH:MM:SS
  end_time: string | null; // HH:MM:SS
  break_minutes?: number | null;
  day_type?: string | null;
  note?: string | null;
  status?: string | null;
  approved_at?: string | null;
  entry_source?: string | null;
  travel_amount?: number | null;
  event_title?: string | null;
  event_venue?: string | null;
};

export type PayAgreementConfig = {
  hourlyRate: number;
  minimumType?: DailyMinimumType | null;
  minDailyHours?: number | null;
  minDailyPay?: number | null;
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
  payAgreement,
  receiptsByEntry,
  onViewReceipt,
  onDeleteEntry,
  headerTitle = "נס מולטימדיה",
  onSelectEntry,
  onOpenQuickActions,
  onOpenFilter,
}: {
  monthKey: string;
  onChangeMonth: (nextMonthKey: string) => void;
  entries: ShiftHistoryEntry[];
  hourlyRate: number;
  payAgreement?: PayAgreementConfig;
  receiptsByEntry?: Record<string, TimeEntryReceiptMeta[]>;
  onViewReceipt?: (receiptId: string) => void;
  onDeleteEntry?: (entry: ShiftHistoryEntry) => void;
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

  const effectiveAgreement: PayAgreementConfig = useMemo(
    () => ({
      hourlyRate: payAgreement?.hourlyRate ?? hourlyRate ?? 0,
      minimumType: payAgreement?.minimumType ?? "none",
      minDailyHours: payAgreement?.minDailyHours ?? 0,
      minDailyPay: payAgreement?.minDailyPay ?? 0,
    }),
    [payAgreement, hourlyRate],
  );

  const rows = useMemo(() => {
    const mapped = entries.map((entry) => {
      const [y, m, d] = entry.work_date.slice(0, 10).split("-").map(Number);
      const dayIdx = new Date(y, m - 1, d).getDay();
      const { mins, crossesMidnight } = computeDurationMinutes(entry);
      const meta = parseShiftMetaFromNote(entry.note);
      const hoursWorked = mins / 60;
      const effectiveRate = (effectiveAgreement.hourlyRate || 0) * (meta.ratePct / 100);
      const isWorkDay = (entry.day_type ?? "work") === "work";

      const payCalc = calculateDailyMinimumPay({
        hoursWorked,
        hourlyRate: effectiveRate,
        minimumType: effectiveAgreement.minimumType,
        minDailyHours: effectiveAgreement.minDailyHours,
        minDailyPay: effectiveAgreement.minDailyPay,
        isWorkDay,
      });

      const travel = Number(entry.travel_amount) || meta.commute;
      const wage = Math.round(payCalc.finalPay + travel + meta.bonus);
      const entryReceipts = receiptsByEntry?.[entry.id] ?? [];
      const isApproved = entry.status === "approved" || Boolean(entry.approved_at);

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
        minimumApplied: payCalc.minimumApplied,
        hasNote: Boolean(entry.note && entry.note.trim()),
        entryReceipts,
        isApproved,
        isManual: entry.entry_source === "manual",
      };
    });

    return mapped.sort((a, b) => {
      const ka = `${a.entry.work_date} ${a.entry.start_time ?? ""}`;
      const kb = `${b.entry.work_date} ${b.entry.start_time ?? ""}`;
      return sortDesc ? kb.localeCompare(ka) : ka.localeCompare(kb);
    });
  }, [entries, effectiveAgreement, receiptsByEntry, sortDesc]);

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
    <div dir="rtl" className="relative flex min-h-dvh flex-col bg-[#F4F5F7] text-slate-900">
      <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white">
        <div className="flex items-center justify-between px-4 py-3">
          <span className="num text-sm font-semibold text-slate-500">
            {today.getDate()}/{today.getMonth() + 1}
          </span>
          <h1 className="text-base font-extrabold tracking-tight text-slate-900">{headerTitle}</h1>
          <button
            type="button"
            onClick={onOpenFilter}
            className="rounded-lg p-1.5 text-slate-600 hover:bg-[#F4F5F7]"
            aria-label="סינון והגדרות"
          >
            <SlidersHorizontal className="size-4" />
          </button>
        </div>

        <div className="flex items-center gap-2 border-t border-slate-100 px-3 py-2">
          <span className="num shrink-0 rounded-full border border-slate-200 bg-[#F4F5F7] px-2.5 py-0.5 text-xs font-extrabold text-slate-900">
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
                  className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold transition-colors ${
                    active
                      ? "bg-slate-900 text-amber-400"
                      : "text-slate-500 hover:bg-[#F4F5F7] hover:text-slate-900"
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
            className="shrink-0 rounded-lg p-1.5 text-slate-600 hover:bg-[#F4F5F7]"
            aria-label="היפוך מיון"
            title={sortDesc ? "חדש לישן" : "ישן לחדש"}
          >
            <ArrowUpDown className="size-4" />
          </button>
        </div>

        <div className="grid grid-cols-[1.45fr_0.85fr_0.85fr_0.85fr_1fr] items-center border-t border-slate-100 bg-[#F4F5F7]/90 px-3 py-2 text-xs font-bold text-slate-500">
          <span className="text-start">תאריך</span>
          <span className="text-center">כניסה</span>
          <span className="text-center">יציאה</span>
          <span className="text-center">שעות</span>
          <span className="text-end">שכר</span>
        </div>
      </header>

      <main className="flex-1 space-y-2.5 px-3 py-3 pb-24">
        {!rows.length ? (
          <div className="rounded-2xl border border-slate-200/80 bg-white py-12 text-center text-sm font-semibold text-slate-500">
            אין משמרות מדווחות לחודש זה.
          </div>
        ) : (
          rows.map((r) => (
            <div
              key={r.entry.id}
              className={`rounded-2xl border px-3 py-2.5 shadow-2xs transition ${
                r.isShabbat
                  ? "border-amber-200 bg-amber-50/70"
                  : "border-slate-200/80 bg-white"
              }`}
            >
              <button
                type="button"
                onClick={() => onSelectEntry?.(r.entry)}
                className="grid w-full grid-cols-[1.45fr_0.85fr_0.85fr_0.85fr_1fr] items-center text-start"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="relative flex size-9 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-[#F4F5F7] text-[10px] font-extrabold text-slate-800">
                    {r.dayLabel}
                    {r.hasNote ? (
                      <span
                        className="absolute -bottom-0.5 -left-0.5 size-2.5 rounded-xs border border-white bg-amber-400"
                        aria-label="יש הערה"
                      />
                    ) : null}
                  </span>
                  <div className="flex flex-col leading-tight font-bold text-slate-900">
                    {r.nextDateLabel ? (
                      <>
                        <span className="num text-[11px] text-slate-500">{r.nextDateLabel}</span>
                        <span className="num text-xs">{r.dateLabel}</span>
                      </>
                    ) : (
                      <span className="num text-sm">{r.dateLabel}</span>
                    )}
                  </div>
                </div>

                <span className="num text-center text-sm font-semibold text-slate-600">{r.startLabel}</span>
                <span className="num text-center text-sm font-semibold text-slate-600">{r.endLabel}</span>
                <span className="num text-center text-sm font-bold text-slate-800">{r.hoursLabel}</span>
                <span className="num text-end text-sm font-extrabold text-slate-900">
                  ₪{r.wage.toLocaleString("he-IL")}
                </span>
              </button>

              <div className="mt-2 flex items-center justify-between gap-2 border-t border-slate-100 pt-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {r.isApproved ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700">
                      <CheckCircle2 className="size-3" /> אושר
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                      <span className="size-1.5 rounded-full bg-amber-500" /> הוגש
                    </span>
                  )}
                  {r.minimumApplied ? (
                    <span className="rounded-full bg-amber-100/80 px-2 py-0.5 text-[11px] font-bold text-amber-900">
                      מינימום יומי
                    </span>
                  ) : null}
                  {r.isManual ? (
                    <span className="rounded-full bg-[#F4F5F7] px-2 py-0.5 text-[11px] font-bold text-slate-700">
                      שונה ידנית
                    </span>
                  ) : null}
                </div>

                <div className="flex items-center gap-1.5">
                  {r.entryReceipts.length > 0 && onViewReceipt ? (
                    <button
                      type="button"
                      onClick={() => onViewReceipt(r.entryReceipts[0].id)}
                      className="inline-flex h-8 items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 text-[11px] font-bold text-emerald-800"
                    >
                      <Receipt className="size-3" /> קבלה
                    </button>
                  ) : null}
                  {onSelectEntry && !r.isApproved ? (
                    <button
                      type="button"
                      onClick={() => onSelectEntry(r.entry)}
                      className="flex size-8 items-center justify-center rounded-full border border-slate-200 bg-[#F4F5F7] text-slate-700"
                      aria-label="עריכת דיווח"
                    >
                      <Pencil className="size-3.5" />
                    </button>
                  ) : null}
                  {onDeleteEntry && !r.isApproved ? (
                    <button
                      type="button"
                      onClick={() => onDeleteEntry(r.entry)}
                      className="flex size-8 items-center justify-center rounded-full border border-red-100 bg-red-50 text-red-600"
                      aria-label="מחיקת דיווח"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          ))
        )}
      </main>

      {onOpenQuickActions ? (
        <button
          type="button"
          onClick={onOpenQuickActions}
          className="fixed right-4 bottom-16 z-30 flex size-12 items-center justify-center rounded-full border border-slate-200 bg-slate-900 text-amber-400 shadow-lg"
          aria-label="פעולות נוספות"
        >
          <MoreHorizontal className="size-5" />
        </button>
      ) : null}

      <footer className="fixed inset-x-0 bottom-0 z-20 flex items-center justify-between border-t border-slate-200/90 bg-white/95 px-4 py-3 text-sm font-extrabold text-slate-900 backdrop-blur-xs">
        <span>דיווחים: <span className="num text-amber-700">{totals.count}</span></span>
        <span>שעות: <span className="num text-amber-700">{totals.hoursLabel}</span></span>
        <span>שכר: <span className="num text-amber-700">₪{totals.wageLabel}</span></span>
      </footer>
    </div>
  );
}
