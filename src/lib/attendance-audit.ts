import { db } from "@/integrations/neon/client";
import { cleanEntryNote, extractEntryEndDate, n } from "@/lib/attendance";
import type { TimeEntry } from "@/lib/types";

export type AuditFieldChange = {
  field: string;
  label: string;
  from: string;
  to: string;
};

export type TimeEntryAuditLog = {
  id: string;
  entry_id: string;
  changed_by: string | null;
  changed_by_name: string | null;
  action: "update" | "delete" | "approve" | string;
  changes: AuditFieldChange[];
  created_at: string;
};

export type ShiftEditAuditInput = {
  work_date: string;
  end_date?: string;
  start_time: string;
  end_time: string | null;
  break_minutes: number;
  commute_expense: number;
  bonus_amount: number;
  note: string;
};

function hm(val: string | null | undefined): string {
  return (val ?? "").trim().slice(0, 5) || "—";
}

export function diffShiftChanges(before: TimeEntry, next: ShiftEditAuditInput): AuditFieldChange[] {
  const changes: AuditFieldChange[] = [];

  const prevDate = (before.work_date ?? "").slice(0, 10);
  if (prevDate !== next.work_date) {
    changes.push({ field: "work_date", label: "תאריך משמרת", from: prevDate || "—", to: next.work_date || "—" });
  }

  const prevEndDate = extractEntryEndDate(before) ?? prevDate;
  const nextEndDate = next.end_date ?? next.work_date;
  if (prevEndDate !== nextEndDate) {
    changes.push({ field: "end_date", label: "תאריך סיום", from: prevEndDate || "—", to: nextEndDate || "—" });
  }

  const prevStart = hm(before.start_time);
  const nextStart = hm(next.start_time);
  if (prevStart !== nextStart) {
    changes.push({ field: "start_time", label: "שעת התחלה", from: prevStart, to: nextStart });
  }

  const prevEnd = hm(before.end_time);
  const nextEnd = hm(next.end_time);
  if (prevEnd !== nextEnd) {
    changes.push({ field: "end_time", label: "שעת סיום", from: prevEnd, to: nextEnd });
  }

  const prevBreak = Math.max(0, Math.round(n(before.break_minutes)));
  const nextBreak = Math.max(0, Math.round(n(next.break_minutes)));
  if (prevBreak !== nextBreak) {
    changes.push({ field: "break_minutes", label: "הפסקה (דקות)", from: String(prevBreak), to: String(nextBreak) });
  }

  const prevCommute = Math.round(n(before.travel_amount) * 100) / 100;
  const nextCommute = Math.round(n(next.commute_expense) * 100) / 100;
  if (prevCommute !== nextCommute) {
    changes.push({ field: "travel_amount", label: "נסיעות (₪)", from: String(prevCommute), to: String(nextCommute) });
  }

  const bonus = Math.round(n(next.bonus_amount) * 100) / 100;
  if (bonus > 0) {
    changes.push({ field: "bonus", label: "תוספת / בונוס", from: "0", to: `+${bonus} ₪` });
  }

  const prevNote = cleanEntryNote(before.note).trim();
  const nextNote = cleanEntryNote(next.note).trim();
  if (prevNote !== nextNote) {
    changes.push({ field: "note", label: "הערה", from: prevNote || "—", to: nextNote || "—" });
  }

  return changes;
}

export async function recordTimeEntryAudit(params: {
  entryId: string;
  action: "update" | "delete" | "approve";
  changes: AuditFieldChange[];
  changedBy?: string | null;
  changedByName?: string | null;
}): Promise<void> {
  if (!params.changes.length) return;
  const { error } = await db.from("time_entry_audit_logs").insert({
    id: crypto.randomUUID(),
    entry_id: params.entryId,
    changed_by: params.changedBy ?? null,
    changed_by_name: params.changedByName ?? null,
    action: params.action,
    changes: params.changes,
  });
  if (error) {
    console.warn("Failed to write time_entry_audit_logs:", error.message);
  }
}

export async function fetchTimeEntryAuditLogs(entryId: string): Promise<TimeEntryAuditLog[]> {
  const { data, error } = await db
    .from<TimeEntryAuditLog[]>("time_entry_audit_logs")
    .select("*")
    .eq("entry_id", entryId)
    .order("created_at", { ascending: false });
  if (error) return [];
  return data ?? [];
}
