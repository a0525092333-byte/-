import { Fragment, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "@tanstack/react-router";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, ArrowLeft, Ban, Car, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight,
  Clock, Crown, FileText, Maximize2, MessageCircle, Minimize2, PackagePlus,
  PanelLeftClose, PanelLeftOpen, Plus, RefreshCw, Trash2, Truck, X,
} from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/hooks/use-session";
import { ensureLiveQuerySync, useClients, useCrewMembers, useEvents, useProfiles } from "@/hooks/use-data";
import { db } from "@/integrations/neon/client";
import { isLiveSyncConnected, setEditingActive, subscribeLiveStatus } from "@/lib/data-events";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox, Field, Select, Textarea } from "@/components/ui/controls";
import { ConfirmDialog } from "@/components/ui/overlay";
import { ErrorState, NoAccess, PageSkeleton } from "@/components/shared";
import { dateKey, dateShort, sameDisplayName, timeShort, todayISO, weekdayShort } from "@/lib/format";
import { isFullScope } from "@/lib/scope";
import { assignableCrew } from "@/lib/crew";
import {
  CrewMemberScheduleDialog, CrewSelfServiceView, DailyWhatsappDialog, EquipmentChangeDialog,
  TASK_ROLE_OPTIONS, TASK_TYPE_META, TASK_TYPE_ORDER, UnavailabilityDialog,
  buildWorkerDayWhatsappMessage, cleanTaskOpsNotes, crewBoardDisplayName,
  encodeTaskOpsNotes, formatTaskTypesLabel, getTaskTypes,
  normalizeWaPhone, taskDisplayTitle,
} from "./office-window";
import { TaskDayOverviewPanel, TaskTopResourcesBar } from "./task-day-panel";
import type {
  CompanyVehicle, CrewMember, CrewUnavailability, DispatchTask, DispatchTaskCrew, DispatchTaskType, EventRow,
} from "@/lib/types";

type LanePalette = {
  ring: string;
  headerBg: string;
  arrowPill: string;
  bridgeLine: string;
};

const LANE_PALETTES: LanePalette[] = [
  {
    ring: "border-indigo-400/90 ring-1 ring-indigo-300/60",
    headerBg: "bg-indigo-50/80 border-b border-indigo-200/70",
    arrowPill: "border-indigo-300 bg-indigo-50/90 text-indigo-700",
    bridgeLine: "border-indigo-300/80 bg-indigo-50/40 text-indigo-800",
  },
  {
    ring: "border-teal-400/90 ring-1 ring-teal-300/60",
    headerBg: "bg-teal-50/80 border-b border-teal-200/70",
    arrowPill: "border-teal-300 bg-teal-50/90 text-teal-700",
    bridgeLine: "border-teal-300/80 bg-teal-50/40 text-teal-800",
  },
  {
    ring: "border-purple-400/90 ring-1 ring-purple-300/60",
    headerBg: "bg-purple-50/80 border-b border-purple-200/70",
    arrowPill: "border-purple-300 bg-purple-50/90 text-purple-700",
    bridgeLine: "border-purple-300/80 bg-purple-50/40 text-purple-800",
  },
  {
    ring: "border-amber-400/90 ring-1 ring-amber-300/60",
    headerBg: "bg-amber-50/80 border-b border-amber-200/70",
    arrowPill: "border-amber-300 bg-amber-50/90 text-amber-800",
    bridgeLine: "border-amber-300/80 bg-amber-50/40 text-amber-900",
  },
  {
    ring: "border-sky-400/90 ring-1 ring-sky-300/60",
    headerBg: "bg-sky-50/80 border-b border-sky-200/70",
    arrowPill: "border-sky-300 bg-sky-50/90 text-sky-700",
    bridgeLine: "border-sky-300/80 bg-sky-50/40 text-sky-800",
  },
];

type DayEventGroup = {
  groupKey: string;
  eventId: string | null;
  dayDate: string;
  tasks: DispatchTask[];
  primaryTime: string;
};

type LaneCell =
  | {
      kind: "card";
      group: DayEventGroup;
      palette: LanePalette;
      showLeftArrow: boolean;
      daySeq: number;
      totalSpanDays: number;
    }
  | {
      kind: "single";
      group: DayEventGroup;
    }
  | {
      kind: "bridge";
      eventId: string;
      title: string;
      palette: LanePalette;
    }
  | null;

function startOfWeekSunday(d: Date): Date {
  const c = new Date(d);
  c.setHours(0, 0, 0, 0);
  c.setDate(c.getDate() - c.getDay());
  return c;
}

function addDays(d: Date, n: number): Date {
  const c = new Date(d);
  c.setDate(c.getDate() + n);
  return c;
}

function shiftIsoDate(iso: string, deltaDays: number): string {
  const base = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T00:00:00`) : new Date();
  base.setHours(0, 0, 0, 0);
  return dateKey(addDays(base, deltaDays));
}

function normalizeHm(t: string | null | undefined): string | null {
  if (!t) return null;
  const clean = String(t).trim().slice(0, 5);
  return /^\d{2}:\d{2}$/.test(clean) ? clean : null;
}

function toMinutes(hm: string): number {
  const [h, m] = hm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

function taskPrimaryTime(task: DispatchTask): string | null {
  return normalizeHm(task.warehouse_time) ?? normalizeHm(task.start_time) ?? normalizeHm(task.end_time);
}

function compareTasksBySchedule(a: DispatchTask, b: DispatchTask): number {
  const aStart = taskPrimaryTime(a) ?? "99:99";
  const bStart = taskPrimaryTime(b) ?? "99:99";
  if (aStart !== bStart) return aStart.localeCompare(bStart);
  const aEnd = normalizeHm(a.end_time) ?? "99:99";
  const bEnd = normalizeHm(b.end_time) ?? "99:99";
  if (aEnd !== bEnd) return aEnd.localeCompare(bEnd);
  if ((a.sort_order ?? 0) !== (b.sort_order ?? 0)) return (a.sort_order ?? 0) - (b.sort_order ?? 0);
  return (a.created_at || "").localeCompare(b.created_at || "");
}

function formatTaskScheduleHeader(task: DispatchTask): string | null {
  const wh = normalizeHm(task.warehouse_time);
  const st = normalizeHm(task.start_time);
  const en = normalizeHm(task.end_time);
  const first = wh ?? st;
  if (first && en) return `${first}–${en}`;
  if (wh && st && wh !== st) return `${wh} (${st})`;
  if (first) return first;
  if (en) return `עד ${en}`;
  return null;
}

function timesOverlap(aStart: string | null, aEnd: string | null, bStart: string | null, bEnd: string | null): boolean {
  const s1Str = normalizeHm(aStart);
  const s2Str = normalizeHm(bStart);
  if (!s1Str || !s2Str) return false;
  const s1 = toMinutes(s1Str);
  const e1 = aEnd && normalizeHm(aEnd) ? Math.max(s1 + 15, toMinutes(normalizeHm(aEnd)!)) : s1 + 120;
  const s2 = toMinutes(s2Str);
  const e2 = bEnd && normalizeHm(bEnd) ? Math.max(s2 + 15, toMinutes(normalizeHm(bEnd)!)) : s2 + 120;
  return s1 < e2 && s2 < e1;
}

function groupDayTasksByEvent(dayTasks: DispatchTask[], dayDate: string): DayEventGroup[] {
  const byKey = new Map<string, DayEventGroup>();
  for (const task of dayTasks) {
    const gKey = task.event_id ? `event:${task.event_id}` : `standalone:${task.id}`;
    const existing = byKey.get(gKey);
    if (existing) {
      existing.tasks.push(task);
    } else {
      byKey.set(gKey, {
        groupKey: gKey,
        eventId: task.event_id ?? null,
        dayDate,
        tasks: [task],
        primaryTime: taskPrimaryTime(task) ?? "99:99",
      });
    }
  }
  const out = Array.from(byKey.values());
  for (const g of out) {
    g.tasks.sort(compareTasksBySchedule);
    g.primaryTime = taskPrimaryTime(g.tasks[0]) ?? "99:99";
  }
  out.sort((a, b) => a.primaryTime.localeCompare(b.primaryTime));
  return out;
}

type CrewDraftRow = {
  crew_member_id: string;
  task_roles: string[];
  uses_personal_car: boolean;
  assigned_vehicle_id: string;
  rides_with_member_id: string;
  personal_note: string;
};

type TaskForm = {
  id?: string;
  event_id: string;
  rollover_to_event_id: string;
  task_date: string;
  task_type: DispatchTaskType;
  task_types: DispatchTaskType[];
  title_override: string;
  sub_location: string;
  warehouse_time: string;
  start_time: string;
  end_time: string;
  vehicle_id: string;
  extra_vehicle_ids: string[];
  equipment_notes: string;
  ops_notes: string;
  crew: CrewDraftRow[];
};

function serializeTaskForm(f: TaskForm): string {
  return JSON.stringify({
    id: f.id ?? "",
    event_id: f.event_id,
    rollover_to_event_id: f.rollover_to_event_id,
    task_date: f.task_date,
    task_types: f.task_types,
    title_override: f.title_
