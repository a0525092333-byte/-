import { useMemo, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  CalendarDays, Camera, Car, ChevronDown, ChevronUp, CircleDollarSign, ClipboardList, Clock,
  ExternalLink, FileText, Loader2, Pencil, Plus, Receipt, X,
} from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/hooks/use-session";
import { useCrewMembers, useEvents, useProfiles, useTimeEntries, useTimeEntryAdditions } from "@/hooks/use-data";
import { db } from "@/integrations/neon/client";
import { ClockCard } from "@/components/attendance/clock-card";
import { EntryDialog } from "@/components/attendance/entry-dialog";
import { ShiftEditModal } from "@/components/attendance/ShiftEditModal";
import { AttendanceTable } from "@/components/attendance/attendance-table";
import { ManualFlags } from "@/components/attendance/manual-flags";
import { EmptyState, ErrorState, PageSkeleton, SectionCard, StatCard, StatusPill } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/controls";
import { Dialog } from "@/components/ui/overlay";
import { dateShort, money, todayISO, weekdayShort } from "@/lib/format";
import {
  DAY_TYPE_LABELS,
  ENTRY_STATUS_LABELS,
  cleanEntryNote,
  compressReceiptImage,
  encodeEntryEndDateInNote,
  entryMinutes,
  extractEntryEndDate,
  fetchAttendanceReceiptImage,
  fetchAttendanceReceipts,
  formatMinutes,
  minutesBetween,
  monthKeyOf,
  n,
  nowTime,
  uploadAttendanceReceipt,
  type TimeEntryReceiptMeta,
} from "@/lib/attendance";
import { diffShiftChanges, recordTimeEntryAudit } from "@/lib/attendance-audit";
import type {
  AdditionType,
  DailyMinimumType,
  DispatchTask,
  DispatchTaskCrew,
  TimeEntry,
} from "@/lib/types";

export const Route = createFileRoute("/_app/attendance")({ component: AttendancePage });

type ExpenseCategory = {
  key: "meal" | "travel" | "other";
  label: string;
  addType: AdditionType;
  prefix: string;
};

const EXPENSE_CATEGORIES: ExpenseCategory[] = [
  { key: "meal", label: "אש״ל / ארוחה", addType: "meal", prefix: "אש״ל" },
  { key: "travel", label: "חניה / נסיעה", addType: "travel", prefix: "חניה/נסיעה" },
  { key: "other", label: "הוצאה אחרת בשטח", addType: "other", prefix: "הוצאה בשטח" },
];

type ShiftModalPayload = {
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

type WorkerPayAgreement = {
  hourlyRate: number;
  minimumType: DailyMinimumType;
  minDailyHours: number;
  minDailyPay: number;
};

function computeDailyFloor(agreement: WorkerPayAgreement): number {
  const rate = Math.max(0, Number(agreement.hourlyRate) || 0);
  if (agreement.minimumType === "hours") {
    const hrs = Math.max(0, Number(agreement.minDailyHours) || 0);
    return rate > 0 ? Math.round(hrs * rate * 100) / 100 : 0;
  }
  if (agreement.minimumType === "amount") {
    return Math.max(0, Number(agreement.minDailyPay) || 0);
  }
  return 0;
}

function AttendancePage() {
  const { user, profile, can, isAdmin } = useSession();
  const canManage = can("attendance", "edit");
  const canEditOthers = can("attendance", "edit");
  const entriesQ = useTimeEntries(!!user?.id, undefined, isAdmin ? undefined : user?.id);
  const additionsQ = useTimeEntryAdditions(!!user?.id, isAdmin ? undefined : user?.id);
  const profilesQ = useProfiles(can("attendance", "view"));
  const eventsQ = useEvents(Boolean(user?.id));
  const crewQ = useCrewMembers(Boolean(user?.id));

  const receiptsQ = useQuery({
    queryKey: ["attendance_receipts", user?.id],
    enabled: Boolean(user?.id),
    queryFn: fetchAttendanceReceipts,
  });

  const detailsRef = useRef<HTMLDivElement | null>(null);
  const receiptInputRef = useRef<HTMLInputElement | null>(null);

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [tab, setTab] = useState<"clock" | "team">("clock");
  const [busy, setBusy] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<TimeEntry | null>(null);
  const [shiftEditEntry, setShiftEditEntry] = useState<TimeEntry | null>(null);
  const [month, setMonth] = useState(() => monthKeyOf(new Date()));

  const [clockOutOpen, setClockOutOpen] = useState(false);
  const [breakInput, setBreakInput] = useState("0");
  const [kmInput, setKmInput] = useState("");
  const [routeInput, setRouteInput] = useState("");
  const [expenseCategory, setExpenseCategory] = useState<ExpenseCategory["key"]>("meal");
  const [expenseAmount, setExpenseAmount] = useState("");
  const [expenseDesc, setExpenseDesc] = useState("");
  const [receiptDataUrl, setReceiptDataUrl] = useState<string | null>(null);
  const [receiptCompressing, setReceiptCompressing] = useState(false);

  const [viewingReceiptId, setViewingReceiptId] = useState<string | null>(null);
  const receiptImageQ = useQuery({
    queryKey: ["attendance_receipt_img", viewingReceiptId],
    enabled: Boolean(viewingReceiptId),
    queryFn: async () => (viewingReceiptId ? await fetchAttendanceReceiptImage(viewingReceiptId) : null),
  });

  const entries = entriesQ.data ?? [];
  const additions = additionsQ.data ?? [];
  const profiles = profilesQ.data ?? [];
  const events = eventsQ.data ?? [];
  const receipts = receiptsQ.data ?? [];

  const receiptsByEntry = useMemo(() => {
    const map: Record<string, TimeEntryReceiptMeta[]> = {};
    for (const r of receipts) (map[r.entry_id] ??= []).push(r);
    return map;
  }, [receipts]);

  const myCrewMember = useMemo(() => {
    const list = crewQ.data ?? [];
    const emailNorm = profile?.email?.trim().toLowerCase() ?? "";
    return (
      list.find((c) => c.user_id === user?.id) ??
      list.find((c) => Boolean(emailNorm) && c.email?.trim().toLowerCase() === emailNorm) ??
      null
    );
  }, [crewQ.data, user?.id, profile?.email]);

  const activePayAgreement = useMemo<WorkerPayAgreement>(() => {
    const pRate = Number(profile?.hourly_rate ?? 0) || 0;
    const cRate = Number(myCrewMember?.hourly_rate ?? 0) || 0;
    const hourlyRate = pRate > 0 ? pRate : cRate;

    const minDailyHours =
      Number(profile?.min_daily_hours ?? myCrewMember?.min_daily_hours ?? 0) || 0;
    const minDailyPay =
      Number(profile?.min_daily_pay ?? myCrewMember?.min_daily_pay ?? 0) || 0;

    const rawType = profile?.minimum_type ?? myCrewMember?.minimum_type ?? "none";
    let minimumType: DailyMinimumType =
      rawType === "hours" || rawType === "amount" || rawType === "none" ? rawType : "none";
    if (minimumType === "none") {
      if (minDailyHours > 0) minimumType = "hours";
      else if (minDailyPay > 0) minimumType = "amount";
    }

    return { hourlyRate, minimumType, minDailyHours, minDailyPay };
  }, [profile, myCrewMember]);

  const shiftEditDailyMinimum = useMemo(() => {
    if (!shiftEditEntry) return null;
    const floorPay = computeDailyFloor(activePayAgreement);
    const workedHours = entryMinutes(shiftEditEntry) / 60;
    const hourlyPay = Math.round(workedHours * activePayAgreement.hourlyRate * 100) / 100;
    const minimumApplied =
      shiftEditEntry.day_type === "work" &&
      activePayAgreement.hourlyRate > 0 &&
      floorPay > hourlyPay;

    return {
      minimumType: activePayAgreement.minimumType,
      minDailyHours: activePayAgreement.minDailyHours,
      minDailyPay: activePayAgreement.minDailyPay,
      floorPay,
      minimumApplied,
      topupPay: minimumApplied ? Math.round((floorPay - hourlyPay) * 100) / 100 : 0,
    };
  }, [shiftEditEntry, activePayAgreement]);

  const myEntries = useMemo(
    () => entries.filter((entry) => entry.user_id === user?.id),
    [entries, user?.id],
  );

  const openEntry = useMemo(
    () =>
      myEntries
        .filter((entry) => Boolean(entry.start_time) && !entry.end_time)
        .sort((a, b) => `${b.work_date} ${b.start_time ?? ""}`.localeCompare(`${a.work_date} ${a.start_time ?? ""}`))[0] ?? null,
    [myEntries],
  );

  const personalCarDispatchQ = useQuery({
    queryKey: ["my_personal_car_dispatch", myCrewMember?.id, openEntry?.work_date, todayISO()],
    enabled: Boolean(myCrewMember?.id && openEntry?.work_date),
    queryFn: async () => {
      if (!myCrewMember || !openEntry) {
        return { usesPersonalCar: false, suggestedRoute: "", primaryEventId: null as string | null };
      }
      const { data: crewRows } = await db
        .from<DispatchTaskCrew[]>("dispatch_task_crew")
        .select("*")
        .eq("crew_member_id", myCrewMember.id)
        .eq("uses_personal_car", true);
      const taskIds = (crewRows ?? []).map((r) => r.task_id);
      if (!taskIds.length) {
        return { usesPersonalCar: false, suggestedRoute: "", primaryEventId: null as string | null };
      }
      const today = todayISO();
      const fromDate = openEntry.work_date <= today ? openEntry.work_date : today;
      const toDate = openEntry.work_date >= today ? openEntry.work_date : today;
      const { data: taskRows } = await db
        .from<DispatchTask[]>("dispatch_tasks")
        .select("*")
        .gte("task_date", fromDate)
        .lte("task_date", toDate)
        .in("id", taskIds);
      const shiftTasks = (taskRows ?? []).sort((a, b) => a.task_date.localeCompare(b.task_date));
      if (!shiftTasks.length) {
        return { usesPersonalCar: false, suggestedRoute: "", primaryEventId: null as string | null };
      }
      const stops = Array.from(
        new Set(
          shiftTasks
            .map((t) => {
              const ev = events.find((e) => e.id === t.event_id);
              return t.sub_location?.trim() || ev?.venue?.trim() || t.title_override?.trim() || ev?.title?.trim() || "";
            })
            .filter(Boolean),
        ),
      );
      const suggestedRoute = stops.length ? `מחסן ← ${stops.join(" ← ")} ← חזרה` : "";
      return {
        usesPersonalCar: true,
        suggestedRoute,
        primaryEventId: shiftTasks[0]?.event_id ?? null,
      };
    },
  });

  const recent = useMemo(() => {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 30);
    const key = monthKeyOf(cutoff) + "-" + String(cutoff.getDate()).padStart(2, "0");
    return myEntries
      .filter((entry) => entry.work_date >= key)
      .sort((a, b) => b.work_date.localeCompare(a.work_date));
  }, [myEntries]);

  const monthEntries = useMemo(
    () => myEntries.filter((entry) => (entry.work_date ?? "").startsWith(month)),
    [myEntries, month],
  );
  const monthMinutes = monthEntries.reduce((sum, entry) => sum + entryMinutes(entry), 0);
  const monthAdditions = additions
    .filter((a) => monthEntries.some((entry) => entry.id === a.entry_id))
    .reduce((sum, a) => sum + n(a.amount), 0);
  const monthTravelKm = monthEntries.reduce((sum, entry) => sum + n(entry.travel_km), 0);

  const kmRate = Number((profile as { km_rate?: number | null } | null)?.km_rate) > 0
    ? Number((profile as { km_rate?: number | null }).km_rate)
    : 1.8;

  const spentSoFarSummary = useMemo(() => {
    const rate = Math.max(0, Number(activePayAgreement.hourlyRate) || 0);
    const floorPay = computeDailyFloor(activePayAgreement);

    let wagesAmount = 0;
    for (const entry of monthEntries) {
      const mins = entryMinutes(entry);
      const hourlyPay = rate > 0 ? (mins / 60) * rate : 0;
      const entryFloor = entry.day_type === "work" && rate > 0 ? floorPay : 0;
      wagesAmount += Math.max(hourlyPay, entryFloor);
    }

    const travelRefundAmount = monthEntries.reduce((sum, entry) => {
      const storedTravel = n(entry.travel_amount);
      if (storedTravel > 0) return sum + storedTravel;
      return sum + n(entry.travel_km) * kmRate;
    }, 0);

    const roundedWages = Math.round(wagesAmount * 100) / 100;
    const roundedAdditions = Math.round(monthAdditions * 100) / 100;
    const roundedTravel = Math.round(travelRefundAmount * 100) / 100;
    const totalSpent = Math.round((roundedWages + roundedAdditions + roundedTravel) * 100) / 100;

    return {
      hasHourlyRate: rate > 0,
      wagesAmount: roundedWages,
      additionsAmount: roundedAdditions,
      travelRefundAmount: roundedTravel,
      totalSpent,
    };
  }, [monthEntries, activePayAgreement, monthAdditions, kmRate]);

  if (entriesQ.isLoading || additionsQ.isLoading || (canManage && profilesQ.isLoading)) return <PageSkeleton />;
  if (entriesQ.error || additionsQ.error || (canManage && profilesQ.error)) {
    return (
      <ErrorState
        message={((entriesQ.error || additionsQ.error || (canManage ? profilesQ.error : null)) as Error).message}
        onRetry={() => {
          entriesQ.refetch();
          additionsQ.refetch();
          if (canManage) profilesQ.refetch();
        }}
      />
    );
  }

  async function clockIn() {
    if (!user?.id) return;
    if (openEntry) {
      toast.error("כבר יש משמרת פעילה");
      return;
    }
    setBusy(true);
    const now = new Date();
    const { error } = await db.from("time_entries").insert({
      id: crypto.randomUUID(),
      user_id: user.id,
      work_date: todayISO(),
      start_time: nowTime(),
      break_minutes: 0,
      day_type: "work",
      shift_type: now.getHours() >= 18 ? "evening" : "day",
      travel_km: 0,
      travel_amount: 0,
      status: "submitted",
      entry_source: "clock",
      created_by: user.id,
    });
    setBusy(false);
    if (error) {
      toast.error("לא הצלחנו להתחיל משמרת. נסה שוב.");
      return;
    }
    toast.success("המשמרת התחילה — עבודה נעימה!");
    entriesQ.refetch();
  }

  function openClockOutModal() {
    if (!openEntry) return;
    setBreakInput("0");
    setKmInput("");
    setRouteInput(personalCarDispatchQ.data?.suggestedRoute || "");
    setExpenseCategory("meal");
    setExpenseAmount("");
    setExpenseDesc("");
    setReceiptDataUrl(null);
    setClockOutOpen(true);
  }

  async function handleReceiptFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast.error("נא לבחור קובץ תמונה של הקבלה");
      return;
    }
    setReceiptCompressing(true);
    try {
      const compressed = await compressReceiptImage(file);
      setReceiptDataUrl(compressed);
    } catch {
      toast.error("לא הצלחנו לעבד את תמונת הקבלה — נסה תמונה אחרת");
    } finally {
      setReceiptCompressing(false);
    }
  }

  async function confirmClockOut() {
    if (!openEntry) return;
    const endDate = todayISO();
    const endTime = nowTime();
    const breakMinutes = Math.max(0, Math.round(Number(breakInput) || 0));
    const totalShiftMinutes = minutesBetween(openEntry.start_time, endTime, openEntry.work_date, endDate);

    if (totalShiftMinutes != null && totalShiftMinutes > 0 && breakMinutes >= totalShiftMinutes) {
      toast.error("דקות ההפסקה גדולות מסך שעות המשמרת");
      return;
    }

    const approvedPersonalCar = Boolean(personalCarDispatchQ.data?.usesPersonalCar);
    const cleanKm = approvedPersonalCar ? Math.max(0, Number(kmInput) || 0) : 0;
    const cleanRoute = approvedPersonalCar ? routeInput.trim() : "";
    const travelAmount = cleanKm > 0 ? Math.round(cleanKm * kmRate * 100) / 100 : n(openEntry.travel_amount);

    const cleanExpAmt = Math.max(0, Math.round((Number(expenseAmount) || 0) * 100) / 100);
    const cleanExpText = expenseDesc.trim();
    const chosenCat = EXPENSE_CATEGORIES.find((c) => c.key === expenseCategory) ?? EXPENSE_CATEGORIES[0];
    const hasExpenseEntry = cleanExpAmt > 0 || Boolean(cleanExpText) || Boolean(receiptDataUrl);

    const noteParts = [cleanEntryNote(openEntry.note)].filter(Boolean);
    if (cleanKm > 0 && cleanRoute) {
      noteParts.push(`נסיעה ברכב אישי (${cleanKm} ק״מ): ${cleanRoute}`);
    }
    if (hasExpenseEntry) {
      const expSummary = `${chosenCat.prefix}${cleanExpAmt > 0 ? ` (${cleanExpAmt} ₪)` : ""}${cleanExpText ? `: ${cleanExpText}` : ""}${receiptDataUrl ? " [קבלה מצורפת]" : ""}`;
      noteParts.push(expSummary);
    }

    const finalNote = encodeEntryEndDateInNote(noteParts.join(" | "), openEntry.work_date, endDate);

    const basePatch: Record<string, unknown> = {
      end_time: endTime,
      break_minutes: breakMinutes,
      note: finalNote,
    };

    if (cleanKm > 0) {
      basePatch.travel_km = cleanKm;
      basePatch.travel_amount = travelAmount;
      if (!openEntry.event_id && personalCarDispatchQ.data?.primaryEventId) {
        basePatch.event_id = personalCarDispatchQ.data.primaryEventId;
      }
    }

    setBusy(true);

    let updateRes = await db
      .from("time_entries")
      .update(cleanKm > 0 ? { ...basePatch, travel_route: cleanRoute || null } : basePatch)
      .eq("id", openEntry.id);

    if (updateRes.error && cleanKm > 0) {
      updateRes = await db.from("time_entries").update(basePatch).eq("id", openEntry.id);
    }

    if (updateRes.error) {
      setBusy(false);
      toast.error("לא הצלחנו לסיים את המשמרת. נסה שוב.");
      return;
    }

    if (cleanExpAmt > 0 || cleanExpText) {
      const additionNote = [
        chosenCat.prefix,
        cleanExpText || null,
        receiptDataUrl ? "(קבלה מצורפת)" : null,
      ]
        .filter(Boolean)
        .join(" — ");

      const { error: addErr } = await db.from("time_entry_additions").insert({
        id: crypto.randomUUID(),
        entry_id: openEntry.id,
        add_type: chosenCat.addType,
        hours: 0,
        rate: 1,
        amount: cleanExpAmt,
        note: additionNote || null,
      });
      if (addErr) {
        toast.warning("המשמרת נסגרה, אך שמירת שורת התוספת הכספית נכשלה");
      }
    }

    if (receiptDataUrl) {
      const rcpRes = await uploadAttendanceReceipt({
        entry_id: openEntry.id,
        amount: cleanExpAmt,
        description: [chosenCat.prefix, cleanExpText].filter(Boolean).join(": "),
        image_data_url: receiptDataUrl,
      });
      if (!rcpRes.ok) {
        toast.warning(`המשמרת נסגרה, אך העלאת תמונת הקבלה נכשלה (${rcpRes.message})`);
      } else {
        void receiptsQ.refetch();
      }
    }

    setBusy(false);
    setClockOutOpen(false);
    toast.success("המשמרת הסתיימה ונשמרה בהצלחה!");
    entriesQ.refetch();
    additionsQ.refetch();
  }

  async function handleSaveShiftModal(payload: ShiftModalPayload) {
    if (!shiftEditEntry) return;
    if (shiftEditEntry.status === "approved" && !canEditOthers) {
      toast.error("יום מאושר אינו ניתן לעריכה. פנה למנהל.");
      return;
    }

    setBusy(true);
    const tags: string[] = [];
    if (Number(payload.commute_expense) > 0) {
      tags.push(`[נסיעות ₪${Number(payload.commute_expense).toFixed(2)}]`);
    }
    if (Number(payload.bonus_amount) > 0) {
      tags.push(`[בונוס ₪${Number(payload.bonus_amount).toFixed(2)}]`);
    }
    const cleanNoteBase = cleanEntryNote(payload.note || "").trim();
    const combinedNote = [cleanNoteBase, ...tags].filter(Boolean).join(" · ") || null;
    const finalNote = payload.end_date
      ? encodeEntryEndDateInNote(combinedNote || "", payload.work_date, payload.end_date)
      : combinedNote;

    const { error } = await db
      .from("time_entries")
      .update({
        work_date: payload.work_date,
        start_time: payload.start_time || null,
        end_time: payload.end_time || null,
        break_minutes: Math.max(0, Math.round(Number(payload.break_minutes) || 0)),
        travel_amount: Math.max(0, Number(payload.commute_expense) || 0),
        note: finalNote,
      })
      .eq("id", shiftEditEntry.id);

    if (error) {
      setBusy(false);
      toast.error("לא הצלחנו לשמור את השינויים. בדוק הרשאות ונסה שוב.");
      return;
    }

    if (isAdmin) {
      const changes = diffShiftChanges(shiftEditEntry, payload);
      await recordTimeEntryAudit({
        entryId: shiftEditEntry.id,
        action: "update",
        changes,
        changedBy: user?.id ?? null,
        changedByName: profile?.full_name ?? null,
      });
    }

    if (Number(payload.bonus_amount) > 0) {
      await db.from("time_entry_additions").insert({
        id: crypto.randomUUID(),
        entry_id: shiftEditEntry.id,
        add_type: "bonus",
        hours: 0,
        rate: 1,
        amount: Number(payload.bonus_amount),
        note: "בונוס משמרת",
      });
    }

    setBusy(false);
    setShiftEditEntry(null);
    toast.success("הדיווח עודכן");
    entriesQ.refetch();
    additionsQ.refetch();
  }

  async function handleDeleteShiftModal(entryId: string) {
    if (!entryId) return;
    if (shiftEditEntry?.status === "approved" && !canEditOthers) {
      toast.error("לא ניתן למחוק משמרת שכבר אושרה");
      return;
    }
    setBusy(true);
    if (isAdmin && shiftEditEntry) {
      await recordTimeEntryAudit({
        entryId,
        action: "delete",
        changes: [
          {
            field: "entry",
            label: "מחיקת משמרת",
            from: `${shiftEditEntry.work_date} (${shiftEditEntry.start_time ?? "—"}–${shiftEditEntry.end_time ?? "—"})`,
            to: "נמחק",
          },
        ],
        changedBy: user?.id ?? null,
        changedByName: profile?.full_name ?? null,
      });
    }
    await db.from("time_entry_additions").delete().eq("entry_id", entryId);
    const { error } = await db.from("time_entries").delete().eq("id", entryId);
    setBusy(false);
    if (error) {
      toast.error("לא הצלחנו למחוק את המשמרת");
      return;
    }
    setShiftEditEntry(null);
    toast.success("המשמרת נמחקה");
    entriesQ.refetch();
    additionsQ.refetch();
  }

  async function setApproval(entry: TimeEntry, approved: boolean) {
    if (!can("attendance", "edit")) {
      toast.error("אין לך הרשאה לאשר דיווחי שעות");
      return;
    }
    setBusy(true);
    const { error } = await db
      .from("time_entries")
      .update({
        status: approved ? "approved" : "submitted",
        approved_by: approved ? user?.id : null,
        approved_at: approved ? new Date().toISOString() : null,
      })
      .eq("id", entry.id);
    setBusy(false);
    if (error) {
      toast.error("לא הצלחנו לעדכן את האישור");
      return;
    }
    toast.success(approved ? "היום אושר" : "האישור בוטל");
    entriesQ.refetch();
  }

  function openNew() {
    setEditing(null);
    setDialogOpen(true);
  }

  function openEdit(entry: TimeEntry) {
    if (entry.status !== "approved" || canEditOthers) {
      setShiftEditEntry(entry);
      return;
    }
    setEditing(entry);
    setDialogOpen(true);
  }

  function additionsFor(entryId: string) {
    return additions.filter((a) => a.entry_id === entryId);
  }

  function toggleDetailsPanel() {
    const next = !detailsOpen;
    setDetailsOpen(next);
    if (next) {
      setTimeout(() => {
        detailsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 60);
    }
  }

  const previewShiftMinutes = openEntry
    ? minutesBetween(openEntry.start_time, nowTime(), openEntry.work_date, todayISO()) ?? 0
    : 0;
  const approvedPersonalCar = Boolean(personalCarDispatchQ.data?.usesPersonalCar);
  const currentLang = document?.documentElement?.lang === "en" ? "en" : "he";

  return (
    <div className="mx-auto max-w-4xl space-y-6 pb-10">
      <ClockCard
        openEntry={openEntry}
        employeeName={profile?.full_name}
        busy={busy}
        onClockIn={clockIn}
        onRequestClockOut={openClockOutModal}
      />

      <div className="flex justify-center border-t border-border/60 pt-4">
        <Button
          type="button"
          variant="outline"
          onClick={toggleDetailsPanel}
          className="h-11 rounded-full px-6 text-sm font-semibold shadow-2xs"
        >
          {detailsOpen ? (
            <>
              <ChevronUp className="size-4" /> הסתר פירוט שעות ופעולות נוספות
            </>
          ) : (
            <>
              <ChevronDown className="size-4" /> לפירוט שעות, דוחות ופעולות נוספות
            </>
          )}
        </Button>
      </div>

      {detailsOpen ? (
        <div ref={detailsRef} className="space-y-5 pt-2">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-card p-3 shadow-2xs">
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant={tab === "clock" ? "default" : "outline"} onClick={() => setTab("clock")}>
                <Clock className="size-4" /> הדיווחים שלי
              </Button>
              {canManage ? (
                <Button type="button" size="sm" variant={tab === "team" ? "default" : "outline"} onClick={() => setTab("team")}>
                  <CalendarDays className="size-4" /> כל העובדים
                </Button>
              ) : null}
              <Button asChild size="sm" variant="outline">
                <Link to="/office">
                  <ClipboardList className="size-4" /> {isAdmin ? "לוח תפעול ושיבוץ" : "הסידור והזמינות שלי"}
                </Link>
              </Button>
              <Button asChild size="sm" variant="outline">
                <Link to="/attendance-report">
                  <FileText className="size-4" /> דוח חודשי
                </Link>
              </Button>
              <Button asChild size="sm" variant="outline">
                <Link to="/my-documents">
                  <FileText className="size-4" /> המסמכים שלי
                </Link>
              </Button>
            </div>

            {can("attendance", "edit") ? (
              <Button type="button" size="sm" onClick={openNew}>
                <Plus className="size-4" /> הוספת דיווח ידני
              </Button>
            ) : null}
          </div>

          {tab === "clock" || !canManage ? (
            <div className="space-y-5">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <StatCard label="שעות בחודש" value={formatMinutes(monthMinutes)} icon={Clock} />
                <StatCard label="תוספות והחזרי הוצאות" value={money(monthAdditions)} icon={FileText} tone="amber" />
                <StatCard label="קילומטרים ברכב אישי" value={`${monthTravelKm.toLocaleString("he-IL")} ק"מ`} icon={Car} tone="blue" />
                <StatCard
                  label="יצא עד עכשיו (החודש)"
                  value={money(spentSoFarSummary.totalSpent)}
                  icon={CircleDollarSign}
                  tone="green"
                  hint={
                    spentSoFarSummary.hasHourlyRate
                      ? `שכר ${money(spentSoFarSummary.wagesAmount)} · תוספות ${money(spentSoFarSummary.additionsAmount)} · נסיעות ${money(spentSoFarSummary.travelRefundAmount)}`
                      : `תוספות ${money(spentSoFarSummary.additionsAmount)} · נסיעות ${money(spentSoFarSummary.travelRefundAmount)} (ללא תעריף שעתי)`
                  }
                />
              </div>

              <SectionCard
                title="הימים האחרונים"
                description={profile ? `הדיווחים של ${profile.full_name} ב-30 הימים האחרונים` : "30 הימים האחרונים"}
              >
                {recent.length === 0 ? (
                  <EmptyState
                    icon={Clock}
                    title="עוד אין דיווחים"
                    description="לחץ על כפתור הכניסה למעלה כדי להתחיל משמרת."
                  />
                ) : (
                  <div className="space-y-2.5">
                    {recent.map((entry) => {
                      const adds = additionsFor(entry.id);
                      const entryReceipts = receiptsByEntry[entry.id] ?? [];
                      const endDate = extractEntryEndDate(entry);
                      const cleanedNote = cleanEntryNote(entry.note);
                      const travelRoute = (entry as TimeEntry & { travel_route?: string | null }).travel_route;
                      const isEditableEntry = entry.status !== "approved" || canEditOthers;

                      return (
                        <div
                          key={entry.id}
                          role={isEditableEntry ? "button" : undefined}
                          tabIndex={isEditableEntry ? 0 : undefined}
                          onClick={() => {
                            if (isEditableEntry) openEdit(entry);
                          }}
                          onKeyDown={(e) => {
                            if (isEditableEntry && (e.key === "Enter" || e.key === " ")) {
                              e.preventDefault();
                              openEdit(entry);
                            }
                          }}
                          className={`flex w-full flex-col gap-2 rounded-2xl border border-border/80 bg-card p-3.5 text-start transition-colors sm:flex-row sm:items-center sm:justify-between ${
                            isEditableEntry ? "cursor-pointer hover:border-slate-300 hover:bg-muted/40 active:scale-[0.995]" : ""
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="text-sm font-extrabold text-foreground">{dateShort(entry.work_date)}</p>
                              <span className="text-xs font-semibold text-muted-foreground">{weekdayShort(entry.work_date)}</span>
                              {endDate ? (
                                <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-bold text-indigo-800">
                                  עד {dateShort(endDate)}
                                </span>
                              ) : null}
                              <StatusPill status={ENTRY_STATUS_LABELS[entry.status]} />
                            </div>
                            <p className="mt-1 text-xs text-muted-foreground">
                              {DAY_TYPE_LABELS[entry.day_type]} ·{" "}
                              <strong className="num text-foreground">{formatMinutes(entryMinutes(entry))}</strong> שעות
                              {entry.start_time ? ` (${entry.start_time.slice(0, 5)}–${entry.end_time?.slice(0, 5) ?? "פעיל"})` : ""}
                              {adds.length ? ` · ${adds.length} תוספות` : ""}
                              {n(entry.travel_km) ? ` · ${n(entry.travel_km)} ק"מ ברכב אישי` : ""}
                            </p>
                            {travelRoute ? <p className="mt-0.5 text-xs text-indigo-700">מסלול: {travelRoute}</p> : null}
                            {cleanedNote ? <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{cleanedNote}</p> : null}
                            <ManualFlags entry={entry} profiles={isAdmin ? profiles : profile ? [profile] : []} />
                          </div>

                          <div
                            className="flex shrink-0 flex-wrap items-center gap-2"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {entryReceipts.map((rcp, idx) => (
                              <Button
                                key={rcp.id}
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-9 border-emerald-200 bg-emerald-50 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
                                onClick={() => setViewingReceiptId(rcp.id)}
                              >
                                <Receipt className="size-3.5" />
                                קבלה{entryReceipts.length > 1 ? ` ${idx + 1}` : ""}
                              </Button>
                            ))}
                            {isEditableEntry ? (
                              <span
                                aria-hidden="true"
                                className="flex size-9 items-center justify-center rounded-xl border border-border bg-slate-50 text-slate-700"
                              >
                                <Pencil className="size-4" />
                              </span>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </SectionCard>
            </div>
          ) : (
            <AttendanceTable
              entries={entries}
              additions={additions}
              profiles={profiles}
              month={month}
              onMonthChange={setMonth}
              onApprove={setApproval}
              onEdit={(entry) => {
                setEditing(entry);
                setDialogOpen(true);
              }}
              busy={busy}
              canEdit={canEditOthers}
              receiptsByEntry={receiptsByEntry}
              onViewReceipt={(id) => setViewingReceiptId(id)}
            />
          )}
        </div>
      ) : null}

      <Dialog
        open={clockOutOpen}
        onOpenChange={(v) => { if (!busy && !receiptCompressing) setClockOutOpen(v); }}
        title="סיום משמרת"
        description={
          openEntry
            ? `כניסה: ${dateShort(openEntry.work_date)} בשעה ${openEntry.start_time?.slice(0, 5)} · סה״כ משמרת: ${formatMinutes(previewShiftMinutes)} שעות`
            : undefined
        }
        size="md"
        footer={
          <div className="flex flex-wrap justify-between gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy || receiptCompressing}
              onClick={() => setClockOutOpen(false)}
            >
              ביטול
            </Button>
            <Button
              type="button"
              disabled={busy || receiptCompressing}
              className="bg-rose-600 text-white hover:bg-rose-700"
              onClick={confirmClockOut}
            >
              {busy ? "שומר ומסיים משמרת…" : "אישור וסיום משמרת"}
            </Button>
          </div>
        }
      >
        <div className="max-h-[70vh] space-y-4 overflow-y-auto pe-1">
          {approvedPersonalCar ? (
            <div className="space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/60 p-3.5">
              <div className="flex items-center gap-2 text-sm font-bold text-indigo-950">
                <Car className="size-4 text-indigo-700" />
                <span>דיווח רכב אישי (אושר בלוח השיבוצים)</span>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="כמה ק״מ נסעת לטובת האירוע?" htmlFor="clockout-km">
                  <Input
                    id="clockout-km"
                    type="number"
                    min="0"
                    step="1"
                    inputMode="numeric"
                    value={kmInput}
                    onChange={(e) => setKmInput(e.target.value)}
                    placeholder="לדוגמה: 85"
                    className="num h-10 bg-white font-bold"
                  />
                </Field>
                <Field label="מסלול נסיעה" htmlFor="clockout-route">
                  <Input
                    id="clockout-route"
                    value={routeInput}
                    onChange={(e) => setRouteInput(e.target.value)}
                    placeholder="מחסן ← אירוע ← חזרה"
                    className="h-10 bg-white text-xs"
                  />
                </Field>
              </div>
            </div>
          ) : null}

          <div className="space-y-3 rounded-xl border border-border bg-muted/25 p-3.5">
            <div>
              <p className="text-sm font-bold text-foreground">הוצאות נוספות במשמרת (אופציונלי)</p>
              <p className="text-xs text-muted-foreground">אם שילמת על אש״ל, חניה או קנייה בשטח — הזן סכום וצרף צילום קבלה</p>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {EXPENSE_CATEGORIES.map((cat) => (
                <button
                  key={cat.key}
                  type="button"
                  onClick={() => setExpenseCategory(cat.key)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-bold transition-colors ${
                    expenseCategory === cat.key
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="סכום ההוצאה (₪)" htmlFor="clockout-exp-amount">
                <Input
                  id="clockout-exp-amount"
                  type="number"
                  min="0"
                  step="0.5"
                  inputMode="decimal"
                  value={expenseAmount}
                  onChange={(e) => setExpenseAmount(e.target.value)}
                  placeholder="0"
                  className="num h-10 bg-background font-bold"
                />
              </Field>
              <Field label="פירוט ההוצאה" htmlFor="clockout-exp-desc">
                <Input
                  id="clockout-exp-desc"
                  value={expenseDesc}
                  onChange={(e) => setExpenseDesc(e.target.value)}
                  placeholder="לדוגמה: חניון האולם / ארוחת ערב"
                  className="h-10 bg-background text-sm"
                />
              </Field>
            </div>

            <div>
              <input
                ref={receiptInputRef}
                type="file"
                accept="image/*"
                onChange={handleReceiptFileChange}
                className="hidden"
              />
              {receiptDataUrl ? (
                <div className="relative inline-block overflow-hidden rounded-xl border border-emerald-300 bg-background p-1.5 shadow-2xs">
                  <img
                    src={receiptDataUrl}
                    alt="תצוגה מקדימה של הקבלה"
                    className="max-h-40 w-auto rounded-lg object-contain"
                  />
                  <button
                    type="button"
                    onClick={() => setReceiptDataUrl(null)}
                    className="absolute top-2.5 end-2.5 inline-flex items-center gap-1 rounded-full bg-black/75 px-2 py-0.5 text-[11px] font-bold text-white hover:bg-black"
                  >
                    <X className="size-3" /> הסר
                  </button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={receiptCompressing}
                  onClick={() => receiptInputRef.current?.click()}
                  className="bg-background"
                >
                  {receiptCompressing ? <Loader2 className="size-4 animate-spin" /> : <Camera className="size-4 text-emerald-600" />}
                  {receiptCompressing ? "מעבד תמונה…" : "צלם או צרף תמונה של קבלה"}
                </Button>
              )}
            </div>
          </div>

          <Field label="הפסקה בדקות (אופציונלי)" htmlFor="clockout-break">
            <Input
              id="clockout-break"
              type="number"
              min="0"
              step="1"
              inputMode="numeric"
              value={breakInput}
              onChange={(e) => setBreakInput(e.target.value)}
              className="num h-10 w-36"
            />
          </Field>
        </div>
      </Dialog>

      <Dialog
        open={Boolean(viewingReceiptId)}
        onOpenChange={(v) => { if (!v) setViewingReceiptId(null); }}
        title="תמונת קבלה מצורפת"
        description={
          receiptImageQ.data
            ? `${receiptImageQ.data.description || "הוצאה במשמרת"}${receiptImageQ.data.amount > 0 ? ` · ${receiptImageQ.data.amount.toLocaleString("he-IL")} ₪` : ""}`
            : undefined
        }
        size="md"
        footer={
          <div className="flex justify-between gap-2">
            {receiptImageQ.data?.image_data_url ? (
              <Button asChild variant="outline" size="sm">
                <a href={receiptImageQ.data.image_data_url} download={`receipt-${receiptImageQ.data.id.slice(0, 8)}.jpg`}>
                  <ExternalLink className="size-3.5" /> הורד תמונה
                </a>
              </Button>
            ) : <span />}
            <Button type="button" onClick={() => setViewingReceiptId(null)}>
              סגירה
            </Button>
          </div>
        }
      >
        <div className="flex min-h-48 items-center justify-center rounded-xl border border-border bg-muted/20 p-3">
          {receiptImageQ.isLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> טוען קבלה…
            </div>
          ) : receiptImageQ.data?.image_data_url ? (
            <img
              src={receiptImageQ.data.image_data_url}
              alt="קבלה"
              className="max-h-[65vh] w-auto rounded-lg object-contain"
            />
          ) : (
            <p className="text-sm text-muted-foreground">לא הצלחנו לטעון את תמונת הקבלה.</p>
          )}
        </div>
      </Dialog>

      {shiftEditEntry ? (
        <ShiftEditModal
          entry={{
            ...shiftEditEntry,
            end_date: extractEntryEndDate(shiftEditEntry) ?? shiftEditEntry.work_date,
          }}
          lang={currentLang}
          hourlyRate={activePayAgreement.hourlyRate}
          dailyMinimum={shiftEditDailyMinimum ?? undefined}
          isAdmin={isAdmin}
          onClose={() => setShiftEditEntry(null)}
          onSave={handleSaveShiftModal}
          onDelete={shiftEditEntry.status === "approved" && !canEditOthers ? undefined : handleDeleteShiftModal}
        />
      ) : null}

      <EntryDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        entry={editing}
        additions={editing ? additionsFor(editing.id) : []}
        employees={isAdmin ? profiles : profile ? [profile] : []}
        canManageOthers={can("attendance", "edit")}
        currentUserId={user?.id ?? ""}
        events={events}
        onSaved={() => {
          entriesQ.refetch();
          additionsQ.refetch();
        }}
      />
    </div>
  );
}
// END OF FILE - src/routes/_app.attendance.tsx
