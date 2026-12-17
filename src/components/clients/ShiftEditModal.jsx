import React, { useMemo, useState } from "react";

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
};

function formatDateBadge(isoDate, lang) {
  if (!isoDate) return "";
  const d = new Date(`${isoDate}T12:00:00`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString(lang === "en" ? "en-GB" : "he-IL", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function parseMinutesBetween(startTime, endTime, breakMinutes) {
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
}) {
  const normalizedLang = String(lang || "he").toLowerCase().startsWith("en") ? "en" : "he";
  const t = LABELS[normalizedLang];
  const dir = normalizedLang === "en" ? "ltr" : "rtl";

  const [workDate, setWorkDate] = useState(String(entry?.work_date || "").slice(0, 10));
  const [endDate, setEndDate] = useState(String(entry?.end_date || entry?.work_date || "").slice(0, 10));
  const [startTime, setStartTime] = useState(String(entry?.start_time || "08:00").slice(0, 5));
  const [endTime, setEndTime] = useState(entry?.end_time ? String(entry.end_time).slice(0, 5) : "");
  const [breakMinutes, setBreakMinutes] = useState(Number(entry?.break_minutes) || 0);
  const [ratePercent, setRatePercent] = useState(Number(entry?.rate_percent) || 100);
  const [commuteExpense, setCommuteExpense] = useState(Number(entry?.commute_expense) || 0);
  const [bonusAmount, setBonusAmount] = useState(Number(entry?.bonus_amount) || 0);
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
    <div dir={dir} className="fixed inset-0 z-50 flex flex-col bg-[#F2F4F8] text-[#111827] overflow-y-auto pb-28">
      {/* כותרת עליונה */}
      <div className="sticky top-0 z-10 flex items-center justify-between px-4 py-3 bg-[#F2F4F8]/95 backdrop-blur">
        <button
          type="button"
          onClick={onClose}
          className="w-10 h-10 rounded-full bg-white shadow-sm flex items-center justify-center text-lg font-bold"
          aria-label="Back"
        >
          {normalizedLang === "en" ? "‹" : "›"}
        </button>
        <h2 className="text-lg font-bold">{t.title}</h2>
        <button
          type="button"
          onClick={handleSaveClick}
          disabled={saving}
          className="px-4 py-2 rounded-full bg-white shadow-sm font-semibold text-sm text-[#111827] disabled:opacity-50"
        >
          {saving ? "..." : t.save}
        </button>
      </div>

      <div className="px-4 space-y-5 max-w-xl w-full mx-auto">
        {/* כרטיס סיכום עליון */}
        <div className="grid grid-cols-3 bg-white rounded-3xl py-4 px-2 shadow-sm text-center divide-x divide-x-reverse divide-gray-100">
          <div>
            <div className="text-base font-extrabold text-[#16A34A]">₪{earningsValue.toFixed(2)}</div>
            <div className="text-xs text-gray-400 mt-0.5">{t.earnings}</div>
          </div>
          <div>
            <div className="text-base font-extrabold text-[#111827]">{workedText}</div>
            <div className="text-xs text-gray-400 mt-0.5">{t.worked}</div>
          </div>
          <div>
            <div className="text-base font-extrabold text-[#EA580C]">{breakMinutes}m</div>
            <div className="text-xs text-gray-400 mt-0.5">{t.breakLabel}</div>
          </div>
        </div>

        {/* Clock Times */}
        <div>
          <div className="text-sm font-medium text-gray-500 mb-2 px-1">{t.clockTimes}</div>
          <div className="bg-white rounded-3xl p-4 shadow-sm space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-sm">{t.entered}</span>
              <div className="flex items-center gap-2">
                <label className="bg-gray-100 rounded-xl px-3 py-1.5 text-sm font-medium cursor-pointer">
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
                  className="bg-gray-100 rounded-xl px-3 py-1.5 text-sm font-semibold text-center"
                />
              </div>
            </div>

            <div className="border-t border-gray-100 pt-3 flex items-center justify-between gap-2">
              <span className="font-semibold text-sm">{t.left}</span>
              <div className="flex items-center gap-2">
                <label className="bg-gray-100 rounded-xl px-3 py-1.5 text-sm font-medium cursor-pointer">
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
                  className="bg-gray-100 rounded-xl px-3 py-1.5 text-sm font-semibold text-center"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Rate */}
        <div>
          <div className="text-sm font-medium text-gray-500 mb-2 px-1">{t.rate}</div>
          <div className="bg-gray-200/80 p-1 rounded-2xl grid grid-cols-4 gap-1">
            {[100, 125, 150, 200].map((pct) => {
              const active = ratePercent === pct;
              return (
                <button
                  key={pct}
                  type="button"
                  onClick={() => setRatePercent(pct)}
                  className={`py-2 rounded-xl text-sm font-semibold transition ${
                    active ? "bg-white text-[#111827] shadow-sm" : "text-gray-600"
                  }`}
                >
                  {pct}%
                </button>
              );
            })}
          </div>
        </div>

        {/* Commute Expense */}
        <div>
          <div className="text-sm font-medium text-gray-500 mb-2 px-1">{t.commute}</div>
          <div className="bg-white rounded-2xl px-4 py-3 shadow-sm flex items-center gap-2">
            <span className="text-gray-400 font-bold">₪</span>
            <input
              type="number"
              step="0.01"
              min="0"
              value={commuteExpense}
              onChange={(e) => setCommuteExpense(e.target.value)}
              className="w-full text-sm font-semibold bg-transparent outline-none"
            />
          </div>
        </div>

        {/* Bonus */}
        <div>
          <div className="text-sm font-medium text-gray-500 mb-2 px-1">{t.bonus}</div>
          <div className="bg-white rounded-2xl px-4 py-3 shadow-sm flex items-center gap-2">
            <span className="text-gray-400 font-bold">₪</span>
            <input
              type="number"
              step="0.01"
              min="0"
              value={bonusAmount}
              onChange={(e) => setBonusAmount(e.target.value)}
              className="w-full text-sm font-semibold bg-transparent outline-none"
            />
          </div>
        </div>

        {/* Notes */}
        <div>
          <div className="text-sm font-medium text-gray-500 mb-2 px-1">{t.notes}</div>
          <textarea
            rows={4}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={t.notesPlaceholder}
            className="w-full bg-white rounded-3xl p-4 shadow-sm text-sm outline-none resize-none"
          />
        </div>
      </div>

      {/* סרגל פעולות תחתון צף */}
      <div className="fixed bottom-5 inset-x-0 flex items-center justify-center gap-3 px-4 pointer-events-none">
        <div className="flex items-center gap-3 pointer-events-auto">
          <button
            type="button"
            onClick={() => setBreakMinutes((prev) => Number(prev || 0) + 15)}
            className="flex items-center gap-2 bg-white px-5 py-3.5 rounded-full shadow-lg font-semibold text-sm text-[#0284C7]"
          >
            <span className="w-6 h-6 rounded-full bg-[#0284C7] text-white flex items-center justify-center text-base leading-none">
              +
            </span>
            <span>{t.addBreak}</span>
          </button>

          {onDelete && entry?.id && (
            <button
              type="button"
              onClick={() => onDelete(entry.id)}
              aria-label={t.deleteEntry}
              className="w-12 h-12 rounded-full bg-white shadow-lg flex items-center justify-center text-red-500 text-lg"
            >
              🗑
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
