import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { History, Loader2 } from "lucide-react";
import { fetchTimeEntryAuditLogs, type TimeEntryAuditLog } from "@/lib/attendance-audit";

export type DailyMinimumType = "none" | "hours" | "amount";

export type DailyMinimumConfig = {
  minimumType: DailyMinimumType;
  minDailyHours: number;
  minDailyPay: number;
  floorPay?: number;
  minimumApplied?: boolean;
  topupPay?: number;
};

export type ShiftEditPayload = {
  entry_id: string;
  work_date: string;
  end_date?: string;
  start_time: string;
  end_time: string | null;
  break_minutes: number;
  rate_percent: number;
  commute_expense: number;
  bonus_amount: number;
  note: string;
};

export type ShiftEditEntry = {
  id: string;
  work_date: string;
  end_date?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  break_minutes?: number | null;
  travel_amount?: number | null;
  note?: string | null;
  status?: string | null;
};

const LABELS = {
  he: {
    title: "עריכת דיווח",
    save: "שמור",
    earnings: "רווח משוער",
    worked: "זמן עבודה",
    breakLabel: "הפסקה",
    clockTimes: "שעות וזמנים",
    entered: "כניסה",
    left: "יציאה",
    notEnded: "טרם הסתיים",
    commute: "הוצאות נסיעה",
    bonus: "בונוס",
    notes: "הערות",
    notesPlaceholder: "הוסף הערה למשמרת...",
    addBreak: "הוסף הפסקה",
    deleteEntry: "מחק דיווח",
    reset: "Reset",
    selectStartTime: "בחירת שעת כניסה",
    selectEndTime: "בחירת שעת יציאה",
    minHoursBadge: (hrs: number) => `שכר מינימום יומי (${hrs} שעות)`,
    minAmountBadge: (amt: number) => `שכר מינימום יומי (₪${amt.toFixed(0)})`,
    historyTitle: "היסטוריית שינויים (מנהל בלבד)",
    historyEmpty: "אין שינויים מתועדים למשמרת זו.",
    historyLoading: "טוען היסטוריה…",
    historyActionUpdate: "עדכון",
    historyActionDelete: "מחיקה",
    historyActionApprove: "אישור",
  },
  en: {
    title: "Edit Entry",
    save: "Save",
    earnings: "Earnings",
    worked: "Worked",
    breakLabel: "Break",
    clockTimes: "Clock Times",
    entered: "Entered",
    left: "Left",
    notEnded: "Active",
    commute: "Commute Expense",
    bonus: "Bonus",
    notes: "Notes",
    notesPlaceholder: "Add shift notes...",
    addBreak: "Add Break",
    deleteEntry: "Delete Entry",
    reset: "Reset",
    selectStartTime: "Select Start Time",
    selectEndTime: "Select End Time",
    minHoursBadge: (hrs: number) => `Daily minimum (${hrs}h)`,
    minAmountBadge: (amt: number) => `Daily minimum (₪${amt.toFixed(0)})`,
    historyTitle: "Change History (Admin only)",
    historyEmpty: "No recorded changes for this shift.",
    historyLoading: "Loading history…",
    historyActionUpdate: "Update",
    historyActionDelete: "Delete",
    historyActionApprove: "Approve",
  },
} as const;

function parseMinutesBetween(
  startTime: string | null | undefined,
  endTime: string | null | undefined,
  breakMinutes: number,
  workDate?: string,
  endDate?: string,
): number {
  if (!startTime || !endTime) return 0;
  const [sh, sm] = String(startTime).split(":").map(Number);
  const [eh, em] = String(endTime).split(":").map(Number);
  if ([sh, sm, eh, em].some((n) => Number.isNaN(n))) return 0;

  let dayDiff = 0;
  if (workDate && endDate && /^\d{4}-\d{2}-\d{2}$/.test(workDate) && /^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    const d1 = Date.parse(`${workDate}T00:00:00Z`);
    const d2 = Date.parse(`${endDate}T00:00:00Z`);
    if (Number.isFinite(d1) && Number.isFinite(d2) && d2 >= d1) {
      dayDiff = Math.round((d2 - d1) / 86_400_000);
    }
  }

  const startTotal = sh * 60 + sm;
  let endTotal = eh * 60 + em + dayDiff * 24 * 60;
  if (dayDiff === 0 && endTotal < startTotal) endTotal += 24 * 60;
  return Math.max(0, endTotal - startTotal - (Number(breakMinutes) || 0));
}

function splitHHMM(hhmm: string | null | undefined, fallback: string): { h: number; m: number } {
  const src = String(hhmm || fallback).slice(0, 5);
  const [hRaw, mRaw] = src.split(":").map(Number);
  return {
    h: Number.isNaN(hRaw) ? 8 : Math.min(23, Math.max(0, hRaw)),
    m: Number.isNaN(mRaw) ? 0 : Math.min(59, Math.max(0, mRaw)),
  };
}

function formatHHMM(h: number, m: number): string {
  return `${String(Math.min(23, Math.max(0, h))).padStart(2, "0")}:${String(Math.min(59, Math.max(0, m))).padStart(2, "0")}`;
}

function WheelColumn({
  values,
  selected,
  onSelect,
  formatItem,
}: {
  values: number[];
  selected: number;
  onSelect: (val: number) => void;
  formatItem: (val: number) => string;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const itemHeight = 40;

  useEffect(() => {
    const idx = values.indexOf(selected);
    if (idx >= 0 && listRef.current) {
      listRef.current.scrollTop = idx * itemHeight;
    }
  }, [selected, values]);

  function handleScroll() {
    if (!listRef.current) return;
    const idx = Math.round(listRef.current.scrollTop / itemHeight);
    const clamped = Math.min(values.length - 1, Math.max(0, idx));
    if (values[clamped] !== undefined && values[clamped] !== selected) {
      onSelect(values[clamped]);
    }
  }

  return (
    <div className="relative h-[160px] w-24 overflow-hidden">
      <div className="pointer-events-none absolute inset-x-0 top-[60px] z-10 h-[40px] rounded-xl bg-gray-200/75" />
      <div
        ref={listRef}
        onScroll={handleScroll}
        className="relative z-20 h-full snap-y snap-mandatory overflow-y-auto py-[60px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {values.map((val) => {
          const dist = Math.abs(val - selected);
          const isSelected = val === selected;
          return (
            <button
              key={val}
              type="button"
              onClick={() => {
                onSelect(val);
                const idx = values.indexOf(val);
                if (idx >= 0 && listRef.current) {
                  listRef.current.scrollTo({ top: idx * itemHeight, behavior: "smooth" });
                }
              }}
              style={{
                opacity: isSelected ? 1 : dist === 1 ? 0.55 : dist === 2 ? 0.3 : 0.16,
              }}
              className={`flex h-[40px] w-full snap-center items-center justify-center transition ${
                isSelected ? "text-xl font-extrabold text-[#111827]" : "text-base font-medium text-gray-500"
              }`}
            >
              {formatItem(val)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function TimeWheelModal({
  title,
  initialHHMM,
  resetHHMM,
  resetLabel,
  onConfirm,
  onClose,
}: {
  title: string;
  initialHHMM: string;
  resetHHMM: string;
  resetLabel: string;
  onConfirm: (nextHHMM: string) => void;
  onClose: () => void;
}) {
  const initial = splitHHMM(initialHHMM, "08:00");
  const [hour, setHour] = useState(initial.h);
  const [minute, setMinute] = useState(initial.m);

  const hours = useMemo(() => Array.from({ length: 24 }, (_, i) => i), []);
  const minutes = useMemo(() => Array.from({ length: 60 }, (_, i) => i), []);

  function handleReset() {
    const r = splitHHMM(resetHHMM, "08:00");
    setHour(r.h);
    setMinute(r.m);
  }

  return (
    <div
      dir="ltr"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[300px] rounded-[28px] bg-[#F4F5F7] p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="mb-2 text-center text-xs font-bold text-gray-500">{title}</p>

        <div className="flex items-center justify-center gap-4 py-1">
          <WheelColumn
            values={hours}
            selected={hour}
            onSelect={setHour}
            formatItem={(v) => String(v)}
          />
          <WheelColumn
            values={minutes}
            selected={minute}
            onSelect={setMinute}
            formatItem={(v) => String(v).padStart(2, "0")}
          />
        </div>

        <div className="mt-4 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={handleReset}
            className="rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-[#111827] shadow-sm active:scale-95"
          >
            {resetLabel}
          </button>
          <button
            type="button"
            onClick={() => onConfirm(formatHHMM(hour, minute))}
            aria-label="Confirm time"
            className="flex h-12 w-12 items-center justify-center rounded-full bg-[#2563EB] text-xl font-bold text-white shadow-md active:scale-95"
          >
            ✓
          </button>
        </div>
      </div>
    </div>
  );
}

export function ShiftEditModal({
  entry,
  lang = "he",
  hourlyRate = 0,
  dailyMinimum,
  isAdmin = false,
  onClose,
  onSave,
  onDelete,
}: {
  entry: ShiftEditEntry;
  lang?: "he" | "en" | string;
  hourlyRate?: number;
  dailyMinimum?: DailyMinimumConfig;
  isAdmin?: boolean;
  onClose: () => void;
  onSave: (payload: ShiftEditPayload) => Promise<void> | void;
  onDelete?: (entryId: string) => Promise<void> | void;
}) {
  const normalizedLang: "he" | "en" = String(lang || "he").toLowerCase().startsWith("en") ? "en" : "he";
  const t = LABELS[normalizedLang];
  const dir = normalizedLang === "en" ? "ltr" : "rtl";

  const initialStart = entry?.start_time ? String(entry.start_time).slice(0, 5) : "08:00";
  const initialEnd = entry?.end_time ? String(entry.end_time).slice(0, 5) : "";

  const [workDate, setWorkDate] = useState(String(entry?.work_date || "").slice(0, 10));
  const [endDate, setEndDate] = useState(String(entry?.end_date || entry?.work_date || "").slice(0, 10));
  const [startTime, setStartTime] = useState(initialStart);
  const [endTime, setEndTime] = useState(initialEnd);
  const [breakMinutes, setBreakMinutes] = useState(Number(entry?.break_minutes) || 0);
  const [commuteExpense, setCommuteExpense] = useState<number>(Number(entry?.travel_amount) || 0);
  const [bonusAmount, setBonusAmount] = useState<number>(0);
  const [notes, setNotes] = useState(String(entry?.note || ""));
  const [saving, setSaving] = useState(false);
  const [pickerTarget, setPickerTarget] = useState<"start" | "end" | null>(null);

  const auditLogsQ = useQuery({
    queryKey: ["time_entry_audit_logs", entry?.id],
    enabled: Boolean(isAdmin && entry?.id),
    queryFn: () => fetchTimeEntryAuditLogs(entry.id),
  });

  const effectiveEndDate = endDate && endDate >= workDate ? endDate : workDate;

  const workedMinutes = useMemo(
    () => parseMinutesBetween(startTime, endTime, breakMinutes, workDate, effectiveEndDate),
    [startTime, endTime, breakMinutes, workDate, effectiveEndDate],
  );

  const workedText = useMemo(() => {
    const h = Math.floor(workedMinutes / 60);
    const m = workedMinutes % 60;
    return `${h}h ${m}m`;
  }, [workedMinutes]);

  const payBreakdown = useMemo(() => {
    const rate = Math.max(0, Number(hourlyRate) || 0);
    const hours = workedMinutes / 60;
    const hourlyPay = Math.round(hours * rate * 100) / 100;

    const minType: DailyMinimumType = dailyMinimum?.minimumType ?? "none";
    const minHours = Math.max(0, Number(dailyMinimum?.minDailyHours) || 0);
    const minPay = Math.max(0, Number(dailyMinimum?.minDailyPay) || 0);

    let floorPay = 0;
    if (rate > 0 && hours > 0) {
      if (minType === "hours" && minHours > 0) {
        floorPay = Math.round(minHours * rate * 100) / 100;
      } else if (minType === "amount" && minPay > 0) {
        floorPay = minPay;
      }
    }

    const minimumApplied = floorPay > hourlyPay;
    const basePay = Math.max(hourlyPay, floorPay);
    const extras = (Number(commuteExpense) || 0) + (Number(bonusAmount) || 0);

    return {
      total: basePay + extras,
      minimumApplied,
      minType,
      minHours,
      minPay,
    };
  }, [workedMinutes, hourlyRate, commuteExpense, bonusAmount, dailyMinimum]);

  async function handleSaveClick() {
    if (saving) return;
    setSaving(true);
    try {
      await onSave({
        entry_id: entry.id,
        work_date: workDate,
        end_date: effectiveEndDate,
        start_time: startTime,
        end_time: endTime || null,
        break_minutes: breakMinutes,
        rate_percent: 100,
        commute_expense: Number(commuteExpense) || 0,
        bonus_amount: Number(bonusAmount) || 0,
        note: notes,
      });
    } finally {
      setSaving(false);
    }
  }

  function formatActionLabel(action: string): string {
    if (action === "delete") return t.historyActionDelete;
    if (action === "approve") return t.historyActionApprove;
    return t.historyActionUpdate;
  }

  return (
    <div dir={dir} className="fixed inset-0 z-50 flex flex-col bg-[#F2F4F8] text-[#111827]">
      <div className="fixed inset-x-0 top-0 z-30 flex items-center justify-between border-b border-slate-200/80 bg-[#F2F4F8]/95 px-4 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-3 backdrop-blur">
        <button
          type="button"
          onClick={onClose}
          className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-lg font-bold text-slate-900 shadow-sm active:scale-95"
          aria-label="Back"
        >
          {normalizedLang === "en" ? "‹" : "›"}
        </button>
        <h2 className="text-lg font-extrabold text-slate-900">{t.title}</h2>
        <button
          type="button"
          onClick={handleSaveClick}
          disabled={saving}
          className="rounded-full bg-slate-900 px-4 py-2 text-sm font-bold text-white shadow-sm active:scale-95 disabled:opacity-50"
        >
          {saving ? "..." : t.save}
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 pt-[calc(4.75rem+env(safe-area-inset-top))] pb-28">
        <div className="mx-auto w-full max-w-xl space-y-5">
          <div className="grid grid-cols-3 divide-x divide-x-reverse divide-gray-100 rounded-3xl bg-white px-2 py-4 text-center shadow-sm">
            <div>
              <div className="text-base font-extrabold text-[#16A34A]">₪{payBreakdown.total.toFixed(2)}</div>
              <div className="mt-0.5 text-xs text-gray-400">{t.earnings}</div>
              {payBreakdown.minimumApplied ? (
                <div className="mt-1 inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                  {payBreakdown.minType === "hours"
                    ? t.minHoursBadge(payBreakdown.minHours)
                    : t.minAmountBadge(payBreakdown.minPay)}
                </div>
              ) : null}
            </div>
            <div>
              <div className="text-base font-extrabold text-[#111827]">{workedText}</div>
              <div className="mt-0.5 text-xs text-gray-400">{t.worked}</div>
            </div>
            <div>
              <div className="text-base font-extrabold text-[#EA580C]">{breakMinutes}m</div>
              <div className="mt-0.5 text-xs text-gray-400">{t.breakLabel}</div>
            </div>
          </div>

          <div>
            <div className="mb-2 px-1 text-sm font-medium text-gray-500">{t.clockTimes}</div>
            <div className="space-y-3 rounded-3xl bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-semibold">{t.entered}</span>
                <div className="flex items-center gap-2">
                  <input
                    type="date"
                    aria-label={t.entered}
                    value={workDate}
                    onChange={(e) => {
                      const next = e.target.value;
                      if (!next) return;
                      setWorkDate(next);
                      if (!endDate || endDate < next) setEndDate(next);
                    }}
                    className="rounded-xl border border-gray-200 bg-gray-100 px-3 py-1.5 text-sm font-medium text-[#111827] outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    onClick={() => setPickerTarget("start")}
                    className="rounded-xl bg-gray-100 px-3 py-1.5 text-center text-sm font-semibold hover:bg-gray-200/70"
                  >
                    {startTime || "08:00"}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3">
                <span className="text-sm font-semibold">{t.left}</span>
                <div className="flex items-center gap-2">
                  <input
                    type="date"
                    aria-label={t.left}
                    value={effectiveEndDate}
                    min={workDate || undefined}
                    onChange={(e) => {
                      const next = e.target.value;
                      if (!next) return;
                      setEndDate(next < workDate ? workDate : next);
                    }}
                    className="rounded-xl border border-gray-200 bg-gray-100 px-3 py-1.5 text-sm font-medium text-[#111827] outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    onClick={() => setPickerTarget("end")}
                    className="rounded-xl bg-gray-100 px-3 py-1.5 text-center text-sm font-semibold hover:bg-gray-200/70"
                  >
                    {endTime || "17:00"}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div>
            <div className="mb-2 px-1 text-sm font-medium text-gray-500">{t.commute}</div>
            <div className="flex items-center gap-2 rounded-2xl bg-white px-4 py-3 shadow-sm">
              <span className="font-bold text-gray-400">₪</span>
              <input
                type="number"
                step="0.01"
                min="0"
                value={commuteExpense}
                onChange={(e) => setCommuteExpense(Number(e.target.value) || 0)}
                className="w-full bg-transparent text-sm font-semibold outline-none"
              />
            </div>
          </div>

          <div>
            <div className="mb-2 px-1 text-sm font-medium text-gray-500">{t.bonus}</div>
            <div className="flex items-center gap-2 rounded-2xl bg-white px-4 py-3 shadow-sm">
              <span className="font-bold text-gray-400">₪</span>
              <input
                type="number"
                step="0.01"
                min="0"
                value={bonusAmount}
                onChange={(e) => setBonusAmount(Number(e.target.value) || 0)}
                className="w-full bg-transparent text-sm font-semibold outline-none"
              />
            </div>
          </div>

          <div>
            <div className="mb-2 px-1 text-sm font-medium text-gray-500">{t.notes}</div>
            <textarea
              rows={4}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t.notesPlaceholder}
              className="w-full resize-none rounded-3xl bg-white p-4 text-sm shadow-sm outline-none"
            />
          </div>

          {isAdmin ? (
            <div>
              <div className="mb-2 flex items-center gap-1.5 px-1 text-sm font-medium text-gray-500">
                <History className="size-4 text-slate-600" />
                <span>{t.historyTitle}</span>
              </div>
              <div className="space-y-2.5 rounded-3xl bg-white p-4 shadow-sm">
                {auditLogsQ.isLoading ? (
                  <div className="flex items-center gap-2 text-xs text-gray-500">
                    <Loader2 className="size-3.5 animate-spin" />
                    <span>{t.historyLoading}</span>
                  </div>
                ) : !(auditLogsQ.data ?? []).length ? (
                  <p className="text-xs text-gray-400">{t.historyEmpty}</p>
                ) : (
                  (auditLogsQ.data ?? []).map((log: TimeEntryAuditLog) => (
                    <div
                      key={log.id}
                      className="rounded-2xl border border-gray-100 bg-[#F8FAFC] p-3 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 font-bold text-slate-900">
                        <span>
                          {log.changed_by_name || "מנהל"} · {formatActionLabel(log.action)}
                        </span>
                        <span className="text-[11px] font-medium text-gray-400">
                          {new Date(log.created_at).toLocaleString("he-IL")}
                        </span>
                      </div>
                      <ul className="mt-1.5 space-y-1 text-gray-600">
                        {(log.changes ?? []).map((change, idx) => (
                          <li key={`${log.id}-${idx}`}>
                            <strong className="text-slate-800">{change.label}:</strong>{" "}
                            <span dir="ltr">{change.from}</span> ←{" "}
                            <strong dir="ltr" className="text-slate-900">{change.to}</strong>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {pickerTarget === "start" ? (
        <TimeWheelModal
          title={t.selectStartTime}
          initialHHMM={startTime || "08:00"}
          resetHHMM={initialStart}
          resetLabel={t.reset}
          onConfirm={(nextHHMM) => {
            setStartTime(nextHHMM);
            setPickerTarget(null);
          }}
          onClose={() => setPickerTarget(null)}
        />
      ) : null}

      {pickerTarget === "end" ? (
        <TimeWheelModal
          title={t.selectEndTime}
          initialHHMM={endTime || "17:00"}
          resetHHMM={initialEnd || "17:00"}
          resetLabel={t.reset}
          onConfirm={(nextHHMM) => {
            setEndTime(nextHHMM);
            setPickerTarget(null);
          }}
          onClose={() => setPickerTarget(null)}
        />
      ) : null}

      <div className="pointer-events-none fixed inset-x-0 bottom-5 z-20 flex items-center justify-center gap-3 px-4">
        <div className="pointer-events-auto flex items-center gap-3">
          <button
            type="button"
            onClick={() => setBreakMinutes((prev) => Number(prev || 0) + 15)}
            className="flex items-center gap-2 rounded-full bg-white px-5 py-3.5 text-sm font-semibold text-[#0284C7] shadow-lg"
          >
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#0284C7] text-base leading-none text-white">
              +
            </span>
            <span>{t.addBreak}</span>
          </button>

          {onDelete && entry?.id && (
            <button
              type="button"
              onClick={() => onDelete(entry.id)}
              aria-label={t.deleteEntry}
              className="flex h-12 w-12 items-center justify-center rounded-full bg-white text-lg text-red-500 shadow-lg"
            >
              🗑
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
