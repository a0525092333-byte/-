import { useMemo, useState } from "react";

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
    rate: "תעריף",
    commute: "הוצאות נסיעה",
    bonus: "בונוס",
    notes: "הערות",
    notesPlaceholder: "הוסף הערה למשמרת...",
    addBreak: "הוסף הפסקה",
    deleteEntry: "מחק דיווח",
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
    rate: "Rate",
    commute: "Commute Expense",
    bonus: "Bonus",
    notes: "Notes",
    notesPlaceholder: "Add shift notes...",
    addBreak: "Add Break",
    deleteEntry: "Delete Entry",
  },
} as const;

function formatDateBadge(isoDate: string, lang: "he" | "en"): string {
  if (!isoDate) return "";
  const d = new Date(`${isoDate}T12:00:00`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString(lang === "en" ? "en-GB" : "he-IL", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function parseMinutesBetween(
  startTime: string | null | undefined,
  endTime: string | null | undefined,
  breakMinutes: number,
): number {
  if (!startTime || !endTime) return 0;
  const [sh, sm] = String(startTime).split(":").map(Number);
  const [eh, em] = String(endTime).split(":").map(Number);
  if ([sh, sm, eh, em].some((n) => Number.isNaN(n))) return 0;
  let startTotal = sh * 60 + sm;
  let endTotal = eh * 60 + em;
  if (endTotal < startTotal) endTotal += 24 * 60;
  return Math.max(0, endTotal - startTotal - (Number(breakMinutes) || 0));
}

export function ShiftEditModal({
  entry,
  lang = "he",
  hourlyRate = 0,
  onClose,
  onSave,
  onDelete,
}: {
  entry: ShiftEditEntry;
  lang?: "he" | "en" | string;
  hourlyRate?: number;
  onClose: () => void;
  onSave: (payload: ShiftEditPayload) => Promise<void> | void;
  onDelete?: (entryId: string) => Promise<void> | void;
}) {
  const normalizedLang: "he" | "en" = String(lang || "he").toLowerCase().startsWith("en") ? "en" : "he";
  const t = LABELS[normalizedLang];
  const dir = normalizedLang === "en" ? "ltr" : "rtl";

  const [workDate, setWorkDate] = useState(String(entry?.work_date || "").slice(0, 10));
  const [endDate, setEndDate] = useState(String(entry?.end_date || entry?.work_date || "").slice(0, 10));
  const [startTime, setStartTime] = useState(String(entry?.start_time || "08:00").slice(0, 5));
  const [endTime, setEndTime] = useState(entry?.end_time ? String(entry.end_time).slice(0, 5) : "");
  const [breakMinutes, setBreakMinutes] = useState(Number(entry?.break_minutes) || 0);
  const [ratePercent, setRatePercent] = useState<number>(100);
  const [commuteExpense, setCommuteExpense] = useState<number>(Number(entry?.travel_amount) || 0);
  const [bonusAmount, setBonusAmount] = useState<number>(0);
  const [notes, setNotes] = useState(String(entry?.note || ""));
  const [saving, setSaving] = useState(false);

  const workedMinutes = useMemo(
    () => parseMinutesBetween(startTime, endTime, breakMinutes),
    [startTime, endTime, breakMinutes],
  );

  const workedText = useMemo(() => {
    const h = Math.floor(workedMinutes / 60);
    const m = workedMinutes % 60;
    return `${h}h ${m}m`;
  }, [workedMinutes]);

  const earningsValue = useMemo(() => {
    const hours = workedMinutes / 60;
    const basePay = hours * (Number(hourlyRate) || 0) * (ratePercent / 100);
    return basePay + (Number(commuteExpense) || 0) + (Number(bonusAmount) || 0);
  }, [workedMinutes, hourlyRate, ratePercent, commuteExpense, bonusAmount]);

  async function handleSaveClick() {
    if (saving) return;
    setSaving(true);
    try {
      await onSave({
        entry_id: entry.id,
        work_date: workDate,
        end_date: endDate,
        start_time: startTime,
        end_time: endTime || null,
        break_minutes: breakMinutes,
        rate_percent: ratePercent,
        commute_expense: Number(commuteExpense) || 0,
        bonus_amount: Number(bonusAmount) || 0,
        note: notes,
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div dir={dir} className="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-[#F2F4F8] pb-28 text-[#111827]">
      <div className="sticky top-0 z-10 flex items-center justify-between bg-[#F2F4F8]/95 px-4 py-3 backdrop-blur">
        <button
          type="button"
          onClick={onClose}
          className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-lg font-bold shadow-sm"
          aria-label="Back"
        >
          {normalizedLang === "en" ? "‹" : "›"}
        </button>
        <h2 className="text-lg font-bold">{t.title}</h2>
        <button
          type="button"
          onClick={handleSaveClick}
          disabled={saving}
          className="rounded-full bg-white px-4 py-2 text-sm font-semibold text-[#111827] shadow-sm disabled:opacity-50"
        >
          {saving ? "..." : t.save}
        </button>
      </div>

      <div className="mx-auto w-full max-w-xl space-y-5 px-4">
        <div className="grid grid-cols-3 divide-x divide-x-reverse divide-gray-100 rounded-3xl bg-white px-2 py-4 text-center shadow-sm">
          <div>
            <div className="text-base font-extrabold text-[#16A34A]">₪{earningsValue.toFixed(2)}</div>
            <div className="mt-0.5 text-xs text-gray-400">{t.earnings}</div>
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
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold">{t.entered}</span>
              <div className="flex items-center gap-2">
                <label className="cursor-pointer rounded-xl bg-gray-100 px-3 py-1.5 text-sm font-medium">
                  <span>{formatDateBadge(workDate, normalizedLang)}</span>
                  <input
                    type="date"
                    value={workDate}
                    onChange={(e) => setWorkDate(e.target.value)}
                    className="sr-only"
                  />
                </label>
                <input
                  type="time"
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
                  className="rounded-xl bg-gray-100 px-3 py-1.5 text-center text-sm font-semibold"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-gray-100 pt-3">
              <span className="text-sm font-semibold">{t.left}</span>
              <div className="flex items-center gap-2">
                <label className="cursor-pointer rounded-xl bg-gray-100 px-3 py-1.5 text-sm font-medium">
                  <span>{endTime ? formatDateBadge(endDate || workDate, normalizedLang) : t.notEnded}</span>
                  <input
                    type="date"
                    value={endDate || workDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="sr-only"
                  />
                </label>
                <input
                  type="time"
                  value={endTime}
                  onChange={(e) => setEndTime(e.target.value)}
                  className="rounded-xl bg-gray-100 px-3 py-1.5 text-center text-sm font-semibold"
                />
              </div>
            </div>
          </div>
        </div>

        <div>
          <div className="mb-2 px-1 text-sm font-medium text-gray-500">{t.rate}</div>
          <div className="grid grid-cols-4 gap-1 rounded-2xl bg-gray-200/80 p-1">
            {[100, 125, 150, 200].map((pct) => {
              const active = ratePercent === pct;
              return (
                <button
                  key={pct}
                  type="button"
                  onClick={() => setRatePercent(pct)}
                  className={`rounded-xl py-2 text-sm font-semibold transition ${
                    active ? "bg-white text-[#111827] shadow-sm" : "text-gray-600"
                  }`}
                >
                  {pct}%
                </button>
              );
            })}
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
      </div>

      <div className="pointer-events-none fixed inset-x-0 bottom-5 flex items-center justify-center gap-3 px-4">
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
