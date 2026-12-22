import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  Car,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  ExternalLink,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Truck,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/hooks/use-session";
import { db } from "@/integrations/neon/client";
import { notifyDataChanged } from "@/lib/data-events";
import { num } from "@/lib/format";
import { EmptyState, ErrorState, NoAccess, PageHeader, PageSkeleton } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox, Field, Select, Textarea } from "@/components/ui/controls";
import { ConfirmDialog, Dialog } from "@/components/ui/overlay";
import type { CompanyVehicle, DispatchTask } from "@/lib/types";

export const Route = createFileRoute("/_app/vehicles")({ component: VehiclesPage });

type VehicleTypeOption = {
  value: string;
  label: string;
  badgeClass: string;
};

const VEHICLE_TYPE_OPTIONS: VehicleTypeOption[] = [
  {
    value: "truck",
    label: "משאית",
    badgeClass: "border-indigo-200 bg-indigo-50 text-indigo-900",
  },
  {
    value: "van",
    label: "מסחרי / וואן",
    badgeClass: "border-sky-200 bg-sky-50 text-sky-900",
  },
  {
    value: "car",
    label: "רכב פרטי / טכנאים",
    badgeClass: "border-emerald-200 bg-emerald-50 text-emerald-900",
  },
  {
    value: "motorcycle",
    label: "דו-גלגלי / קטנוע",
    badgeClass: "border-amber-200 bg-amber-50 text-amber-950",
  },
  {
    value: "other",
    label: "נגרר / אחר",
    badgeClass: "border-slate-200 bg-slate-100 text-slate-800",
  },
];

function getVehicleTypeMeta(rawType: string | null | undefined): VehicleTypeOption {
  const clean = String(rawType ?? "").trim().toLowerCase();
  if (clean === "truck" || clean.includes("משאית")) return VEHICLE_TYPE_OPTIONS[0];
  if (clean === "van" || clean === "commercial" || clean.includes("מסחרי") || clean.includes("וואן")) {
    return VEHICLE_TYPE_OPTIONS[1];
  }
  if (clean === "car" || clean === "private" || clean.includes("פרטי")) return VEHICLE_TYPE_OPTIONS[2];
  if (clean === "motorcycle" || clean === "bike" || clean.includes("אופנוע") || clean.includes("קטנוע")) {
    return VEHICLE_TYPE_OPTIONS[3];
  }
  if (clean === "other" || clean === "trailer" || clean.includes("נגרר")) return VEHICLE_TYPE_OPTIONS[4];
  return {
    value: rawType || "van",
    label: rawType || "מסחרי / וואן",
    badgeClass: "border-slate-200 bg-slate-100 text-slate-800",
  };
}

function normalizeVehicleTypeForForm(rawType: string | null | undefined): string {
  const meta = getVehicleTypeMeta(rawType);
  return VEHICLE_TYPE_OPTIONS.some((o) => o.value === meta.value) ? meta.value : "van";
}

function VehiclesPage() {
  const { profile, isAdmin, isSuperAdmin, can } = useSession();
  const qc = useQueryClient();

  const role = String(profile?.role ?? "");
  const canViewVehicles =
    isSuperAdmin ||
    isAdmin ||
    role === "department_manager" ||
    role === "accounting" ||
    can("office", "view") ||
    can("equipment", "view") ||
    can("finance", "view") ||
    can("calendar", "view");

  const canEditVehicles =
    isSuperAdmin ||
    isAdmin ||
    role === "department_manager" ||
    role === "accounting" ||
    can("office", "edit") ||
    can("equipment", "edit") ||
    can("finance", "edit");

  const vehiclesQ = useQuery({
    queryKey: ["company_vehicles"],
    enabled: canViewVehicles,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error } = await db
        .from<CompanyVehicle[]>("company_vehicles")
        .select("*")
        .order("sort_order", { ascending: true })
        .order("name", { ascending: true });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const usageQ = useQuery({
    queryKey: ["company_vehicles_usage"],
    enabled: canViewVehicles,
    staleTime: 20_000,
    queryFn: async () => {
      const { data, error } = await db
        .from<Pick<DispatchTask, "id" | "vehicle_id" | "extra_vehicle_ids" | "task_date">[]>(
          "dispatch_tasks",
        )
        .select("id, vehicle_id, extra_vehicle_ids, task_date");
      if (error) return {} as Record<string, number>;
      const counts: Record<string, number> = {};
      for (const t of data ?? []) {
        if (t.vehicle_id) {
          counts[t.vehicle_id] = (counts[t.vehicle_id] || 0) + 1;
        }
        if (Array.isArray(t.extra_vehicle_ids)) {
          for (const extraId of t.extra_vehicle_ids) {
            if (extraId) counts[extraId] = (counts[extraId] || 0) + 1;
          }
        }
      }
      return counts;
    },
  });

  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive">("all");

  const [formOpen, setFormOpen] = useState(false);
  const [editingVehicle, setEditingVehicle] = useState<CompanyVehicle | null>(null);
  const [deletingVehicle, setDeletingVehicle] = useState<CompanyVehicle | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [rowBusyId, setRowBusyId] = useState<string | null>(null);

  const vehicles = vehiclesQ.data ?? [];
  const usageByVehicleId = usageQ.data ?? {};

  const kpis = useMemo(() => {
    let activeCount = 0;
    let inactiveCount = 0;
    let trucksAndVans = 0;
    for (const v of vehicles) {
      if (v.is_active !== false) activeCount += 1;
      else inactiveCount += 1;
      const meta = getVehicleTypeMeta(v.vehicle_type);
      if (meta.value === "truck" || meta.value === "van") trucksAndVans += 1;
    }
    return {
      total: vehicles.length,
      activeCount,
      inactiveCount,
      trucksAndVans,
    };
  }, [vehicles]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return vehicles.filter((v) => {
      const isActive = v.is_active !== false;
      if (statusFilter === "active" && !isActive) return false;
      if (statusFilter === "inactive" && isActive) return false;
      const meta = getVehicleTypeMeta(v.vehicle_type);
      if (typeFilter !== "all" && meta.value !== typeFilter) return false;
      if (q) {
        const hay = `${v.name} ${meta.label} ${v.notes ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [vehicles, search, typeFilter, statusFilter]);

  if (!canViewVehicles) return <NoAccess moduleLabel="רכבי חברה" />;
  if (vehiclesQ.isLoading) return <PageSkeleton />;
  if (vehiclesQ.error) {
    return (
      <ErrorState
        message={(vehiclesQ.error as Error).message}
        onRetry={() => void vehiclesQ.refetch()}
      />
    );
  }

  function refreshVehiclesData() {
    void qc.invalidateQueries({ queryKey: ["company_vehicles"] });
    void qc.invalidateQueries({ queryKey: ["company_vehicles_usage"] });
    void qc.invalidateQueries({ queryKey: ["accounting_expenses"] });
    notifyDataChanged(["office", "finance"]);
  }

  async function toggleVehicleActive(vehicle: CompanyVehicle) {
    if (!canEditVehicles) return;
    const nextActive = vehicle.is_active === false;
    setRowBusyId(vehicle.id);
    const { error } = await db
      .from("company_vehicles")
      .update({ is_active: nextActive })
      .eq("id", vehicle.id);
    setRowBusyId(null);

    if (error) {
      toast.error("לא הצלחנו לעדכן את סטטוס הרכב");
      return;
    }
    toast.success(nextActive ? `הרכב "${vehicle.name}" הופעל מחדש` : `הרכב "${vehicle.name}" סומן כלא פעיל`);
    refreshVehiclesData();
  }

  async function moveVehicleOrder(vehicle: CompanyVehicle, direction: -1 | 1) {
    if (!canEditVehicles) return;
    const idx = vehicles.findIndex((v) => v.id === vehicle.id);
    const swapIdx = idx + direction;
    if (idx === -1 || swapIdx < 0 || swapIdx >= vehicles.length) return;

    const current = vehicles[idx];
    const target = vehicles[swapIdx];
    const orderA = idx * 10;
    const orderB = swapIdx * 10;

    setRowBusyId(vehicle.id);
    const [res1, res2] = await Promise.all([
      db.from("company_vehicles").update({ sort_order: orderB }).eq("id", current.id),
      db.from("company_vehicles").update({ sort_order: orderA }).eq("id", target.id),
    ]);
    setRowBusyId(null);

    if (res1.error || res2.error) {
      toast.error("לא הצלחנו לשנות את סדר הרכבים");
      return;
    }
    refreshVehiclesData();
  }

  async function confirmRemoveVehicle() {
    if (!deletingVehicle || !canEditVehicles) return;
    const target = deletingVehicle;
    setDeleteBusy(true);

    // ניתוק בטוח של הרכב ממשימות שיבוץ כדי למנוע שגיאת מפתח זר במחיקה
    await db
      .from("dispatch_tasks")
      .update({ vehicle_id: null })
      .eq("vehicle_id", target.id);

    await db
      .from("dispatch_task_crew")
      .update({ assigned_vehicle_id: null })
      .eq("assigned_vehicle_id", target.id);

    const tasksWithExtras = await db
      .from<Pick<DispatchTask, "id" | "extra_vehicle_ids">[]>("dispatch_tasks")
      .select("id, extra_vehicle_ids");

    if (!tasksWithExtras.error && tasksWithExtras.data?.length) {
      for (const t of tasksWithExtras.data) {
        if (Array.isArray(t.extra_vehicle_ids) && t.extra_vehicle_ids.includes(target.id)) {
          const cleaned = t.extra_vehicle_ids.filter((id) => id !== target.id);
          await db.from("dispatch_tasks").update({ extra_vehicle_ids: cleaned }).eq("id", t.id);
        }
      }
    }

    const { error } = await db.from("company_vehicles").delete().eq("id", target.id);
    setDeleteBusy(false);
    setDeletingVehicle(null);

    if (error) {
      // אם מסד הנתונים חוסם מחיקה קשיחה בגלל רשומות היסטוריות מוגנות, משביתים את הרכב
      const fallback = await db
        .from("company_vehicles")
        .update({ is_active: false })
        .eq("id", target.id);
      if (!fallback.error) {
        toast.warning(
          `לרכב "${target.name}" קיימות רשומות היסטוריות מוגנות — הרכב הושבת והוסתר מרשימות השיבוץ הפעילות.`,
        );
        refreshVehiclesData();
        return;
      }
      toast.error(`לא הצלחנו להסיר את הרכב (${error.message})`);
      return;
    }

    toast.success(`הרכב "${target.name}" הוסר מהרשימה`);
    refreshVehiclesData();
  }

  const hasFilters =
    typeFilter !== "all" || statusFilter !== "all" || Boolean(search.trim());

  const nextDefaultSortOrder =
    vehicles.length > 0
      ? Math.max(...vehicles.map((v) => Number(v.sort_order) || 0)) + 10
      : 10;

  return (
    <div className="space-y-3.5 pb-6">
      <PageHeader
        title="רכבי חברה"
        description="ניהול צי הרכבים והמשאיות לשיבוץ בלוח התפעול ולמעקב הוצאות שוטפות"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" size="sm" className="h-9 text-xs font-bold">
              <Link to="/office">
                <ClipboardList className="size-4 text-indigo-700" /> לוח תפעול ושיבוץ
              </Link>
            </Button>

            {(isSuperAdmin || isAdmin || role === "accounting") ? (
              <Button
                asChild
                variant="outline"
                size="sm"
                className="h-9 text-xs font-bold"
                onClick={() => {
                  try {
                    sessionStorage.setItem("accounting.activeTab", "expenses");
                  } catch {
                    /* ignore */
                  }
                }}
              >
                <Link to="/finance">
                  <Wallet className="size-4 text-rose-700" /> הוצאות רכבים <ExternalLink className="size-3" />
                </Link>
              </Button>
            ) : null}

            {canEditVehicles ? (
              <Button
                type="button"
                size="sm"
                className="h-9 px-3.5 text-xs font-extrabold"
                onClick={() => {
                  setEditingVehicle(null);
                  setFormOpen(true);
                }}
              >
                <Plus className="size-4" /> הוסף רכב חדש
              </Button>
            ) : null}
          </div>
        }
      />

      {/* כרטיסי סיכום צי הרכבים */}
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => {
            setStatusFilter("all");
            setTypeFilter("all");
          }}
          className={`flex items-center justify-between rounded-xl border p-3 text-start transition-all ${
            statusFilter === "all" && typeFilter === "all"
              ? "border-slate-900 bg-slate-900 text-white shadow-xs"
              : "border-border bg-card text-foreground hover:border-slate-400"
          }`}
        >
          <div>
            <p className={`text-xs font-bold ${statusFilter === "all" && typeFilter === "all" ? "text-slate-300" : "text-muted-foreground"}`}>
              סה״כ רכבים ברשימה
            </p>
            <p className="num mt-0.5 text-2xl font-black">{num(kpis.total)}</p>
          </div>
          <Truck className={`size-6 ${statusFilter === "all" && typeFilter === "all" ? "text-indigo-300" : "text-indigo-600"}`} />
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter((c) => (c === "active" ? "all" : "active"))}
          className={`flex items-center justify-between rounded-xl border p-3 text-start transition-all ${
            statusFilter === "active"
              ? "border-emerald-600 bg-emerald-50 ring-2 ring-emerald-500/25"
              : "border-emerald-200/80 bg-card hover:bg-emerald-50/40"
          }`}
        >
          <div>
            <p className="text-xs font-bold text-emerald-950">פעילים לשיבוץ</p>
            <p className="num mt-0.5 text-2xl font-black text-emerald-700">{num(kpis.activeCount)}</p>
          </div>
          <CheckCircle2 className="size-6 text-emerald-600" />
        </button>

        <div className="flex items-center justify-between rounded-xl border border-indigo-200/80 bg-card p-3">
          <div>
            <p className="text-xs font-bold text-indigo-950">משאיות ומסחריות</p>
            <p className="num mt-0.5 text-2xl font-black text-indigo-800">{num(kpis.trucksAndVans)}</p>
          </div>
          <Car className="size-6 text-indigo-600" />
        </div>

        <button
          type="button"
          onClick={() => setStatusFilter((c) => (c === "inactive" ? "all" : "inactive"))}
          className={`flex items-center justify-between rounded-xl border p-3 text-start transition-all ${
            statusFilter === "inactive"
              ? "border-amber-500 bg-amber-50 ring-2 ring-amber-500/25"
              : "border-border bg-card hover:bg-muted/40"
          }`}
        >
          <div>
            <p className="text-xs font-bold text-muted-foreground">מושבתים / לא פעילים</p>
            <p className="num mt-0.5 text-2xl font-black text-slate-700">{num(kpis.inactiveCount)}</p>
          </div>
          <AlertTriangle className="size-6 text-amber-600" />
        </button>
      </div>

      {/* סרגל חיפוש וסינון */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3 shadow-2xs">
        <div className="relative">
          <Search className="pointer-events-none absolute end-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="חיפוש לפי שם רכב, מספר רישוי או הערות…"
            className="h-9 w-64 pe-8 text-xs sm:w-72"
          />
        </div>

        <select
          aria-label="סינון לפי סוג רכב"
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="h-9 rounded-lg border border-border bg-background px-2.5 text-xs font-bold text-foreground"
        >
          <option value="all">כל סוגי הרכבים</option>
          {VEHICLE_TYPE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>

        <select
          aria-label="סינון לפי סטטוס"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as "all" | "active" | "inactive")}
          className="h-9 rounded-lg border border-border bg-background px-2.5 text-xs font-bold text-foreground"
        >
          <option value="all">כל הסטטוסים</option>
          <option value="active">פעילים בלבד</option>
          <option value="inactive">מושבתים בלבד</option>
        </select>

        {hasFilters ? (
          <button
            type="button"
            onClick={() => {
              setSearch("");
              setTypeFilter("all");
              setStatusFilter("all");
            }}
            className="inline-flex h-9 items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 text-xs font-bold text-red-700 hover:bg-red-100"
          >
            <RotateCcw className="size-3.5" /> נקה סינון
          </button>
        ) : null}
      </div>

      {/* טבלת הרכבים */}
      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        {!filtered.length ? (
          <div className="py-12">
            <EmptyState
              icon={Truck}
              title={vehicles.length === 0 ? "עדיין לא הוגדרו רכבים במערכת" : "לא נמצאו רכבים לפי הסינון שנבחר"}
              description="הוסף לכאן את המשאיות ורכבי החברה כדי לשבץ אותם לאירועים ולשייך אליהם הוצאות דלק, מוסך וביטוח."
              action={
                canEditVehicles ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      setEditingVehicle(null);
                      setFormOpen(true);
                    }}
                  >
                    <Plus className="size-4" /> הוסף רכב ראשון
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <>
            {/* תצוגת מחשב */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[820px] border-separate border-spacing-0 text-xs">
                <thead>
                  <tr className="bg-slate-900 text-[11.5px] font-extrabold text-white">
                    <th className="w-20 border-b-2 border-slate-800 px-3 py-2.5 text-center">סדר</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">שם הרכב ומספר רישוי</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">סוג רכב</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">פרטים והערות (דלק / נהג / טסט)</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-center">שיבוצים</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-center">סטטוס</th>
                    {canEditVehicles ? (
                      <th className="border-b-2 border-slate-800 px-3 py-2.5 text-center">פעולות</th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((v) => {
                    const meta = getVehicleTypeMeta(v.vehicle_type);
                    const isActive = v.is_active !== false;
                    const fullIdx = vehicles.findIndex((x) => x.id === v.id);
                    const assignedCount = usageByVehicleId[v.id] || 0;
                    const busy = rowBusyId === v.id;

                    return (
                      <tr
                        key={v.id}
                        className={`transition-colors hover:bg-muted/35 ${!isActive ? "bg-muted/20 opacity-75" : ""}`}
                      >
                        <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 text-center align-middle">
                          {canEditVehicles && !hasFilters ? (
                            <div className="inline-flex items-center gap-0.5">
                              <button
                                type="button"
                                disabled={busy || fullIdx <= 0}
                                onClick={() => void moveVehicleOrder(v, -1)}
                                title="הזז למעלה"
                                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
                              >
                                <ChevronUp className="size-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={busy || fullIdx === -1 || fullIdx >= vehicles.length - 1}
                                onClick={() => void moveVehicleOrder(v, 1)}
                                title="הזז למטה"
                                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
                              >
                                <ChevronDown className="size-3.5" />
                              </button>
                            </div>
                          ) : (
                            <span className="num font-bold text-muted-foreground">{fullIdx + 1}</span>
                          )}
                        </td>

                        <td className="border-b border-border/70 px-3 py-2.5 align-middle">
                          <div className="flex items-center gap-2">
                            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
                              {meta.value === "truck" ? <Truck className="size-4" /> : <Car className="size-4" />}
                            </span>
                            <span className="text-sm font-black text-foreground">{v.name}</span>
                          </div>
                        </td>

                        <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 align-middle">
                          <span
                            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-extrabold ${meta.badgeClass}`}
                          >
                            {meta.label}
                          </span>
                        </td>

                        <td className="max-w-[280px] border-b border-border/70 px-3 py-2.5 align-middle">
                          {v.notes ? (
                            <p className="truncate font-medium text-foreground/90" title={v.notes}>
                              {v.notes}
                            </p>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>

                        <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 text-center align-middle">
                          <span className="num rounded-full bg-muted px-2.5 py-0.5 text-[11px] font-bold text-foreground">
                            {num(assignedCount)} משימות
                          </span>
                        </td>

                        <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 text-center align-middle">
                          <button
                            type="button"
                            disabled={!canEditVehicles || busy}
                            onClick={() => void toggleVehicleActive(v)}
                            title={canEditVehicles ? "לחץ להפעלה / השבתה של הרכב" : undefined}
                            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-extrabold transition-colors ${
                              isActive
                                ? "border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                                : "border-slate-300 bg-slate-100 text-slate-600 hover:bg-slate-200"
                            }`}
                          >
                            {isActive ? "פעיל ✓" : "לא פעיל"}
                          </button>
                        </td>

                        {canEditVehicles ? (
                          <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 text-center align-middle">
                            <div className="inline-flex items-center gap-1">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-7 px-2.5 text-[11px] font-bold"
                                onClick={() => {
                                  setEditingVehicle(v);
                                  setFormOpen(true);
                                }}
                              >
                                <Pencil className="size-3" /> עריכה
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-7 border-red-200 bg-red-50/60 px-2.5 text-[11px] font-bold text-red-700 hover:bg-red-100"
                                onClick={() => setDeletingVehicle(v)}
                              >
                                <Trash2 className="size-3" /> הסרה
                              </Button>
                            </div>
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* תצוגת מובייל */}
            <div className="divide-y divide-border/70 md:hidden">
              {filtered.map((v) => {
                const meta = getVehicleTypeMeta(v.vehicle_type);
                const isActive = v.is_active !== false;
                const assignedCount = usageByVehicleId[v.id] || 0;

                return (
                  <div key={v.id} className="space-y-2.5 p-3.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-black text-foreground">{v.name}</span>
                          <span className={`rounded-full border px-2 py-0.2 text-[10px] font-extrabold ${meta.badgeClass}`}>
                            {meta.label}
                          </span>
                        </div>
                        {v.notes ? (
                          <p className="mt-1 text-muted-foreground">{v.notes}</p>
                        ) : null}
                      </div>

                      <button
                        type="button"
                        disabled={!canEditVehicles || rowBusyId === v.id}
                        onClick={() => void toggleVehicleActive(v)}
                        className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[10.5px] font-extrabold ${
                          isActive
                            ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                            : "border-slate-300 bg-slate-100 text-slate-600"
                        }`}
                      >
                        {isActive ? "פעיל ✓" : "לא פעיל"}
                      </button>
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <span className="num text-[11px] font-semibold text-muted-foreground">
                        שיבוצים בלוח: {num(assignedCount)}
                      </span>

                      {canEditVehicles ? (
                        <div className="flex items-center gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 px-2.5 text-[11px] font-bold"
                            onClick={() => {
                              setEditingVehicle(v);
                              setFormOpen(true);
                            }}
                          >
                            <Pencil className="size-3" /> ערוך
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 border-red-200 bg-red-50/70 px-2.5 text-[11px] font-bold text-red-700"
                            onClick={() => setDeletingVehicle(v)}
                          >
                            <Trash2 className="size-3" /> הסר
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* חלון הוספה / עריכה של רכב */}
      <VehicleFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        vehicle={editingVehicle}
        defaultSortOrder={nextDefaultSortOrder}
        onSaved={refreshVehiclesData}
      />

      {/* אישור הסרת רכב */}
      <ConfirmDialog
        open={Boolean(deletingVehicle)}
        onOpenChange={(v) => {
          if (!v && !deleteBusy) setDeletingVehicle(null);
        }}
        title={deletingVehicle ? `להסיר את "${deletingVehicle.name}" מרשימת הרכבים?` : "הסרת רכב"}
        description={
          deletingVehicle && (usageByVehicleId[deletingVehicle.id] || 0) > 0
            ? `רכב זה משויך ל-${usageByVehicleId[deletingVehicle.id]} משימות שיבוץ. הסרתו תנתק אותו מהמשימות בלי למחוק את האירועים עצמם (לחלופין ניתן לסמן אותו כ"לא פעיל" בעריכה).`
            : "הרכב יימחק מרשימת הרכבים של החברה."
        }
        confirmLabel="הסר רכב"
        busy={deleteBusy}
        onConfirm={() => void confirmRemoveVehicle()}
      />
    </div>
  );
}

function VehicleFormDialog({
  open,
  onOpenChange,
  vehicle,
  defaultSortOrder,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  vehicle: CompanyVehicle | null;
  defaultSortOrder: number;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [licensePlate, setLicensePlate] = useState("");
  const [vehicleType, setVehicleType] = useState("truck");
  const [notes, setNotes] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);

    if (vehicle) {
      // הפרדה חכמה אם השם כבר מכיל מספר רישוי בסוגריים או אחרי נקודה
      const plateMatch = /^(.*?)\s*(?:·|-|\()\s*(\d[\d-]{5,10})\)?$/.exec(vehicle.name.trim());
      if (plateMatch) {
        setName(plateMatch[1].trim());
        setLicensePlate(plateMatch[2].trim());
      } else {
        setName(vehicle.name);
        setLicensePlate("");
      }
      setVehicleType(normalizeVehicleTypeForForm(vehicle.vehicle_type));
      setNotes(vehicle.notes ?? "");
      setIsActive(vehicle.is_active !== false);
    } else {
      setName("");
      setLicensePlate("");
      setVehicleType("truck");
      setNotes("");
      setIsActive(true);
    }
  }, [open, vehicle]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const cleanBaseName = name.trim();
    const cleanPlate = licensePlate.trim();
    if (!cleanBaseName) {
      setError("נא להזין את שם או דגם הרכב");
      return;
    }

    const combinedName = cleanPlate
      ? cleanBaseName.includes(cleanPlate)
        ? cleanBaseName
        : `${cleanBaseName} · ${cleanPlate}`
      : cleanBaseName;

    setBusy(true);

    const trySave = async (typeToSave: string) => {
      if (vehicle) {
        return await db
          .from("company_vehicles")
          .update({
            name: combinedName,
            vehicle_type: typeToSave,
            is_active: isActive,
            notes: notes.trim() || null,
          })
          .eq("id", vehicle.id);
      }
      return await db.from("company_vehicles").insert({
        id: crypto.randomUUID(),
        name: combinedName,
        vehicle_type: typeToSave,
        sort_order: defaultSortOrder,
        is_active: isActive,
        notes: notes.trim() || null,
      });
    };

    let res = await trySave(vehicleType);
    // הגנה למקרה שקיים אילוץ CHECK במסד הנתונים שמכיר רק truck / van / car
    if (res.error && (vehicleType === "motorcycle" || vehicleType === "other")) {
      res = await trySave("car");
    }

    setBusy(false);

    if (res.error) {
      setError(`לא הצלחנו לשמור את הרכב: ${res.error.message}`);
      return;
    }

    toast.success(vehicle ? "פרטי הרכב עודכנו" : `הרכב "${combinedName}" נוסף לרשימה`);
    onSaved();
    onOpenChange(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!busy) onOpenChange(v);
      }}
      title={vehicle ? "עריכת רכב חברה" : "הוספת רכב חדש"}
      description="הרכב יופיע לבחירה בלוח התפעול והשיבוץ ובשיוך הוצאות רכב ודלק"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            ביטול
          </Button>
          <Button type="submit" form="company-vehicle-form" disabled={busy}>
            {busy ? "שומר…" : vehicle ? "שמירת שינויים" : "הוסף רכב"}
          </Button>
        </div>
      }
    >
      <form id="company-vehicle-form" onSubmit={handleSave} className="space-y-3.5">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="שם / דגם הרכב *" htmlFor="veh-name">
            <Input
              id="veh-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="לדוגמה: מרצדס אטגו / מיצובישי קאנטר"
              className="h-10 font-bold"
            />
          </Field>

          <Field label="מספר רכב / רישוי (אופציונלי)" htmlFor="veh-plate">
            <Input
              id="veh-plate"
              dir="ltr"
              value={licensePlate}
              onChange={(e) => setLicensePlate(e.target.value)}
              placeholder="לדוגמה: 33-103-604"
              className="num h-10 text-start font-bold"
            />
          </Field>
        </div>

        <Field label="סוג הרכב" htmlFor="veh-type">
          <Select id="veh-type" value={vehicleType} onChange={(e) => setVehicleType(e.target.value)}>
            {VEHICLE_TYPE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
        </Field>

        <Field label="הערות ופרטים נוספים (סוג דלק, נהג קבוע, תוקף טסט/ביטוח)" htmlFor="veh-notes">
          <Textarea
            id="veh-notes"
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="לדוגמה: סולר + אוריאה, כרטיס דלקן פז, משקל 7.5 טון…"
          />
        </Field>

        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-bold text-foreground">
          <Checkbox checked={isActive} onCheckedChange={setIsActive} label="רכב פעיל לשיבוץ בלוח התפעול" />
          <span>רכב פעיל לשיבוץ בלוח התפעול</span>
        </label>

        {error ? (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}
// END OF FILE - src/routes/_app.vehicles.tsx
