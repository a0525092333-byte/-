import * as React from "react";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Bell,
  Boxes,
  CalendarDays,
  Check,
  ClipboardList,
  Clock,
  DatabaseBackup,
  ExternalLink,
  FileText,
  HardHat,
  KeyRound,
  LayoutDashboard,
  LogOut,
  MoreHorizontal,
  PanelRightOpen,
  PartyPopper,
  Search,
  Settings,
  ShieldCheck,
  Truck,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { site } from "@/content/site";
import { useEvents, useProfiles, useQuotes } from "@/hooks/use-data";
import { db } from "@/integrations/neon/client";
import { ROLE_LABELS } from "@/lib/permissions";
import { homeRouteFor } from "@/lib/roles";
import { isFullScope } from "@/lib/scope";
import { dateShort, num, todayISO } from "@/lib/format";
import { CHANGE_TYPE_META } from "@/lib/event-report";
import type { EquipmentChangeStatus, EventEquipmentChange, Module, Profile } from "@/lib/types";
import { BrandLogo } from "@/components/brand-logo";
import { Avatar } from "@/components/shared";
import { Dialog, Sheet } from "@/components/ui/overlay";
import { Button } from "@/components/ui/button";

const ICONS: Record<string, LucideIcon> = {
  dashboard: LayoutDashboard,
  calendar: CalendarDays,
  office: ClipboardList,
  backup: DatabaseBackup,
  clock: Clock,
  report: FileText,
  events: PartyPopper,
  clients: Users,
  finance: Wallet,
  crew: HardHat,
  equipment: Boxes,
  vehicles: Truck,
  users: ShieldCheck,
  settings: Settings,
};

type VehiclesNavEntry = {
  readonly to: "/vehicles";
  readonly label: string;
  readonly icon: string;
  readonly module: Module;
};

type NavEntry = (typeof site.nav)[number] | VehiclesNavEntry;

const RESTRICTED_LABELS: Record<string, string> = {
  "/": "הסיכום שלי",
  "/calendar": "היומן שלי",
  "/office": "המשמרות שלי",
  "/attendance": "הנוכחות שלי",
  "/attendance-report": "הדוח החודשי שלי",
  "/my-documents": "המסמכים שלי",
  "/crew": "הכרטיס שלי",
};

const DEPARTMENT_MANAGER_ALLOWED_ROUTES = new Set([
  "/",
  "/calendar",
  "/events",
  "/crew",
  "/equipment",
  "/vehicles",
  "/quotes",
  "/office",
  "/attendance",
  "/attendance-report",
  "/my-documents",
  "/settings",
]);

function useVisibleNav(
  can: (m: Module, a?: "view" | "edit") => boolean,
  isAdmin: boolean,
  isSuperAdmin: boolean,
  fullScope: boolean,
  role: Profile["role"],
) {
  const isAccountingManager = isSuperAdmin || isAdmin || role === "accounting";
  const isDepartmentManager = (role as string) === "department_manager";

  return React.useMemo(() => {
    const unifiedBase: NavEntry[] = site.nav
      .filter((item) => item.to !== "/events" || isDepartmentManager)
      .map((item) =>
        item.to === "/finance"
          ? ({ ...item, label: "הנהלת חשבונות" } as unknown as NavEntry)
          : (item as NavEntry),
      );

    if (!unifiedBase.some((item) => item.to === "/vehicles")) {
      const vehiclesEntry: VehiclesNavEntry = {
        to: "/vehicles",
        label: "רכבים",
        icon: "vehicles",
        module: "office",
      };
      const eqIdx = unifiedBase.findIndex((item) => item.to === "/equipment");
      const officeIdx = unifiedBase.findIndex((item) => item.to === "/office");
      const insertAt = eqIdx !== -1 ? eqIdx + 1 : officeIdx !== -1 ? officeIdx + 1 : unifiedBase.length;
      unifiedBase.splice(insertAt, 0, vehiclesEntry);
    }

    if (isSuperAdmin) return unifiedBase;

    if (isDepartmentManager && !isAdmin) {
      return unifiedBase
        .filter((item) => DEPARTMENT_MANAGER_ALLOWED_ROUTES.has(item.to))
        .map((item) => ({
          ...item,
          label: item.to === "/office" ? "לוח תפעול ושיבוץ" : item.label,
        })) as unknown as NavEntry[];
    }

    if (!fullScope) {
      const allowed = new Set([
        "/",
        "/calendar",
        "/office",
        "/attendance",
        "/attendance-report",
        "/my-documents",
        "/crew",
        "/settings",
      ]);
      return unifiedBase
        .filter((item) => {
          if (item.to === "/finance") return false;
          if (item.to === "/vehicles") {
            return role === "warehouse" || can("office", "edit") || can("equipment", "edit");
          }
          return allowed.has(item.to) || (item.to === "/equipment" && can("equipment", "view"));
        })
        .map((item) => ({
          ...item,
          label:
            item.to === "/office" && (role === "warehouse" || can("office", "edit"))
              ? "לוח תפעול ושיבוץ"
              : (RESTRICTED_LABELS[item.to] ?? item.label),
        })) as unknown as NavEntry[];
    }

    return unifiedBase.filter((item) => {
      if (item.module === "dashboard" || item.module === "settings") return true;
      if (item.to === "/vehicles") {
        return isAccountingManager || can("office", "view") || can("equipment", "view") || can("finance", "view");
      }
      if (item.to === "/finance") return isAccountingManager || can("finance", "view");
      if (item.module === "users") return can("users", "view");
      return can(item.module as Module, "view");
    });
  }, [can, isAdmin, isSuperAdmin, fullScope, role, isAccountingManager, isDepartmentManager]);
}

function NavLink({ item, onNavigate, badge }: { item: NavEntry; onNavigate?: () => void; badge?: number }) {
  const Icon = ICONS[item.icon] ?? LayoutDashboard;
  return (
    <Link
      to={item.to}
      onClick={onNavigate}
      activeOptions={{ exact: item.to === "/" }}
      className="group flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-semibold text-muted-foreground transition-colors hover:bg-slate-100 hover:text-foreground dark:hover:bg-slate-800"
      activeProps={{
        className:
          "bg-slate-900 text-white shadow-xs hover:bg-slate-800 hover:text-white dark:bg-slate-100 dark:text-slate-900",
      }}
    >
      <Icon className="size-[18px] shrink-0" aria-hidden="true" />
      <span className="truncate">{item.label}</span>
      {badge ? (
        <span className="ms-auto inline-flex min-w-5 items-center justify-center rounded-full bg-amber-400 px-1.5 py-0.5 text-[10px] font-extrabold text-slate-950">
          {badge}
        </span>
      ) : null}
    </Link>
  );
}

export function AppShell({
  profile,
  isAdmin,
  isSuperAdmin,
  can,
  onLogout,
  children,
}: {
  profile: Profile;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  can: (m: Module, a?: "view" | "edit") => boolean;
  onLogout: () => void;
  children: React.ReactNode;
}) {
  const [moreOpen, setMoreOpen] = React.useState(false);
  const [alertsOpen, setAlertsOpen] = React.useState(false);
  const [missingPriceOpen, setMissingPriceOpen] = React.useState(false);
  const [resolvingId, setResolvingId] = React.useState<string | null>(null);
  const [boardFullscreen, setBoardFullscreen] = React.useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const isDispatchRoute = location.pathname === "/office" || location.pathname.startsWith("/office/");
  const isAccountingRoute = location.pathname === "/finance";
  const isAccountingManager = isSuperAdmin || isAdmin || profile.role === "accounting";
  const isManagerForPriceAlert = isSuperAdmin || isAdmin;

  React.useEffect(() => {
    const onToggle = (e: Event) => {
      const detail = (e as CustomEvent<{ fullscreen?: boolean }>).detail;
      setBoardFullscreen((prev) => (typeof detail?.fullscreen === "boolean" ? detail.fullscreen : !prev));
    };
    window.addEventListener("nsmm:dispatch-fullscreen", onToggle);
    return () => window.removeEventListener("nsmm:dispatch-fullscreen", onToggle);
  }, []);

  React.useEffect(() => {
    if (!isDispatchRoute && boardFullscreen) {
      setBoardFullscreen(false);
    }
  }, [isDispatchRoute, boardFullscreen]);

  const fullScope = isFullScope(profile, isAdmin);
  const canSearch = can("search");
  const canHandleAlerts =
    isSuperAdmin ||
    isAdmin ||
    profile.role === "accounting" ||
    (fullScope && (can("quotes", "edit") || can("finance", "edit") || can("clients", "edit")));

  const pendingChangesQ = useQuery({
    queryKey: ["pending_equipment_changes"],
    enabled: canHandleAlerts,
    refetchInterval: 30000,
    queryFn: async () => {
      const { data, error } = await db
        .from<EventEquipmentChange[]>("event_equipment_changes")
        .select("*")
        .eq("status", "pending")
        .order("created_at", { ascending: false });
      if (error) return [];
      return data ?? [];
    },
  });
  const alertEventsQ = useEvents(canHandleAlerts || isManagerForPriceAlert);
  const alertQuotesQ = useQuotes(canHandleAlerts && (can("quotes", "view") || isAccountingManager || isManagerForPriceAlert));

  // בדיקה יומית למנהל: אירועים עם ציוד משויך אבל ללא הצעת מחיר / מחיר > 0
  const eqAssignQ = useQuery({
    queryKey: ["missing_price_eq_assignments"],
    enabled: isManagerForPriceAlert,
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await db
        .from<Array<{ event_id?: string | null }>>("equipment_assignments")
        .select("event_id");
      if (error) return [];
      return data ?? [];
    },
  });

  const pendingChanges = pendingChangesQ.data ?? [];
  const alertEventsMap = React.useMemo(
    () => new Map((alertEventsQ.data ?? []).map((e) => [e.id, e])),
    [alertEventsQ.data],
  );
  const quotesByEvent = React.useMemo(() => {
    const m = new Map<string, string>();
    for (const q of alertQuotesQ.data ?? []) {
      if (q.event_id && !m.has(q.event_id)) m.set(q.event_id, q.id);
    }
    return m;
  }, [alertQuotesQ.data]);

  const eventsWithEquipmentNoPrice = React.useMemo(() => {
    if (!isManagerForPriceAlert) return [];
    const eqEventIds = new Set<string>();
    for (const a of eqAssignQ.data ?? []) {
      if (a.event_id) eqEventIds.add(String(a.event_id));
    }
    for (const ch of pendingChanges) {
      if (ch.event_id) eqEventIds.add(String(ch.event_id));
    }
    const quoteAmountByEvent = new Map<string, number>();
    for (const q of alertQuotesQ.data ?? []) {
      if (!q.event_id) continue;
      const total = Number(
        (q as { total?: number | null; subtotal?: number | null }).total ??
          (q as { subtotal?: number | null }).subtotal ??
          0,
      );
      quoteAmountByEvent.set(q.event_id, (quoteAmountByEvent.get(q.event_id) ?? 0) + total);
    }
    return (alertEventsQ.data ?? []).filter((ev) => {
      if (!eqEventIds.has(ev.id)) return false;
      const qTotal = quoteAmountByEvent.get(ev.id) ?? 0;
      const evBudget = Number(
        (ev as { total_amount?: number | null; budget?: number | null }).total_amount ??
          (ev as { budget?: number | null }).budget ??
          0,
      );
      return qTotal <= 0 && evBudget <= 0;
    });
  }, [isManagerForPriceAlert, eqAssignQ.data, pendingChanges, alertQuotesQ.data, alertEventsQ.data]);

  React.useEffect(() => {
    if (!isManagerForPriceAlert || !profile?.id) return;
    if (eventsWithEquipmentNoPrice.length === 0) return;
    const key = `nsmm_missing_price_alert_${profile.id}_${todayISO()}`;
    try {
      if (localStorage.getItem(key) === "shown") return;
      localStorage.setItem(key, "shown");
      setMissingPriceOpen(true);
    } catch {
      setMissingPriceOpen(true);
    }
  }, [isManagerForPriceAlert, profile?.id, eventsWithEquipmentNoPrice.length]);

  async function resolveAlert(change: EventEquipmentChange, status: EquipmentChangeStatus) {
    setResolvingId(change.id);
    const { error } = await db
      .from("event_equipment_changes")
      .update({
        status,
        resolved_by: profile.id,
        resolved_at: new Date().toISOString(),
      })
      .eq("id", change.id);
    setResolvingId(null);
    if (error) {
      toast.error("לא הצלחנו לעדכן את סטטוס ההתראה");
      return;
    }
    toast.success(status === "updated_quote" ? "סומן שעודכן בהצעת המחיר" : "ההתראה נסגרה ללא חיוב נוסף");
    qc.invalidateQueries({ queryKey: ["pending_equipment_changes"] });
    qc.invalidateQueries({ queryKey: ["event_equipment_changes"] });
  }

  const visibleNav = useVisibleNav(can, isAdmin, isSuperAdmin, fullScope, profile.role);
  const rawHome = homeRouteFor(profile.role);
  const home = rawHome === "/events" ? (isAccountingManager ? "/finance" : "/calendar") : rawHome;
  const safeHome =
    home === "/finance" && isAccountingManager
      ? "/finance"
      : can(home === "/attendance" ? "attendance" : "calendar", "view")
        ? home
        : isAccountingManager
          ? "/finance"
          : can("calendar", "view")
            ? "/calendar"
            : can("attendance", "view")
              ? "/attendance"
              : "/";

  const nav = React.useMemo(() => {
    const hasRealHome = visibleNav.some((item) => item.module !== "dashboard" && item.to === safeHome);
    return visibleNav
      .filter((item) => item.module !== "dashboard" || !hasRealHome)
      .map((item) => {
        if (item.module !== "dashboard") return item;
        return {
          ...item,
          to: safeHome,
          label: fullScope
            ? safeHome === "/finance"
              ? "הנהלת חשבונות"
              : item.label
            : (RESTRICTED_LABELS[safeHome] ?? item.label),
        } as unknown as NavEntry;
      });
  }, [visibleNav, safeHome, fullScope]);

  const canUsers = can("users", "view");
  const profilesQ = useProfiles(canUsers);
  const pendingCount = canUsers
    ? (profilesQ.data ?? []).filter((p) => p.approval_status === "pending").length
    : 0;

  const primaryModule: Module = !fullScope
    ? "calendar"
    : (["finance", "clients", "calendar", "quotes", "crew", "equipment", "office", "attendance", "search", "users", "backup"] as Module[])
        .find((m) => (m === "finance" ? isAccountingManager : can(m, "view"))) ?? "calendar";

  const mobileNav = React.useMemo(() => {
    const priority = [
      safeHome,
      "/office",
      "/equipment",
      "/calendar",
      "/attendance",
      "/finance",
      "/my-documents",
      `/${primaryModule === "clients" ? "clients" : primaryModule}`,
      "/clients",
      "/crew",
      "/users",
    ];
    const picked: NavEntry[] = [];
    for (const path of priority) {
      const found = nav.find((n) => n.to === path);
      if (found && !picked.some((p) => p.to === found.to)) picked.push(found);
      if (picked.length === 4) break;
    }
    return picked;
  }, [nav, primaryModule, safeHome]);

  const logout = () => {
    onLogout();
    navigate({ to: "/login", search: { invite: undefined } });
  };

  const hideSidebar = isDispatchRoute && boardFullscreen;
  const roleLabel =
    isAdmin
      ? ROLE_LABELS.admin
      : (profile.role as string) === "department_manager"
        ? "מנהל מחלקה"
        : (ROLE_LABELS[profile.role] ?? profile.role);

  return (
    <div className="min-h-dvh bg-background">
      {!hideSidebar ? (
        <aside className="fixed inset-y-0 right-0 z-30 hidden w-64 flex-col border-l border-border bg-card lg:flex">
          <div className="flex flex-col items-start gap-1.5 border-b border-border/70 px-5 py-4">
            <BrandLogo className="h-9 w-auto" darkText />
            <p className="truncate text-[11px] font-medium text-muted-foreground">{site.tagline}</p>
          </div>

          {canSearch ? (
            <div className="px-3 pt-3 pb-1.5">
              <Link
                to="/search"
                className="flex min-h-11 items-center gap-2 rounded-xl border border-border bg-slate-50 px-3 text-sm font-medium text-muted-foreground transition-colors hover:border-slate-400 hover:bg-slate-100 hover:text-foreground dark:bg-slate-900/50 dark:hover:bg-slate-800"
              >
                <Search className="size-4" />
                <span className="truncate">חיפוש בכל המערכת…</span>
              </Link>
            </div>
          ) : null}

          {canHandleAlerts && pendingChanges.length > 0 ? (
            <div className="px-3 pb-1.5">
              <button
                type="button"
                onClick={() => setAlertsOpen(true)}
                className="flex min-h-10 w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-start text-xs font-extrabold text-red-900 transition-colors hover:bg-red-100"
              >
                <span className="flex items-center gap-2 truncate">
                  <Bell className="size-4 shrink-0 text-red-600" />
                  <span className="truncate">שינויי ציוד מהשטח</span>
                </span>
                <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-extrabold text-white">
                  {pendingChanges.length}
                </span>
              </button>
            </div>
          ) : null}

          <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-2" aria-label="ניווט ראשי">
            {nav.map((item) => (
              <NavLink
                key={item.to}
                item={item}
                badge={
                  item.to === "/users"
                    ? pendingCount
                    : item.to === "/finance" && canHandleAlerts
                      ? pendingChanges.length || undefined
                      : undefined
                }
              />
            ))}
          </nav>

          <div className="border-t border-border p-3">
            <div className="flex items-center gap-2.5 rounded-xl border border-border/70 bg-slate-50 p-2.5 dark:bg-slate-900/50">
              <Avatar name={profile.full_name} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-bold text-foreground">{profile.full_name}</p>
                <p className="truncate text-xs font-medium text-muted-foreground">{roleLabel}</p>
              </div>
              <button
                type="button"
                onClick={logout}
                aria-label="התנתקות"
                className="flex size-10 cursor-pointer items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-red-50 hover:text-destructive focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/45"
              >
                <LogOut className="size-4" />
              </button>
            </div>
            <Link
              to="/set-password"
              className="mt-2 flex min-h-10 items-center gap-2 rounded-xl px-2.5 text-sm font-semibold text-muted-foreground transition-colors hover:bg-slate-100 hover:text-foreground dark:hover:bg-slate-800"
            >
              <KeyRound className="size-4" />
              שינוי סיסמה
            </Link>
          </div>
        </aside>
      ) : (
        <button
          type="button"
          onClick={() => {
            setBoardFullscreen(false);
            window.dispatchEvent(new CustomEvent("nsmm:dispatch-fullscreen-state", { detail: { fullscreen: false } }));
          }}
          className="fixed right-2 top-2 z-40 hidden cursor-pointer items-center gap-1.5 rounded-xl border border-border bg-card/95 px-3 py-1.5 text-xs font-bold text-foreground shadow-sm hover:bg-slate-100 lg:inline-flex"
          title="הצג תפריט צד"
        >
          <PanelRightOpen className="size-4" />
          תפריט
        </button>
      )}

      <header className="sticky top-0 z-20 flex items-center justify-between border-b border-border bg-card/95 px-4 pt-[calc(0.625rem+env(safe-area-inset-top))] pb-2.5 backdrop-blur lg:hidden">
        <div className="flex min-w-0 items-center gap-2.5">
          <BrandLogo className="h-8 w-auto shrink-0" darkText />
          <p className="truncate text-xs font-bold text-muted-foreground">{profile.full_name}</p>
        </div>
        <div className="flex items-center gap-1">
          {canHandleAlerts && pendingChanges.length > 0 ? (
            <button
              type="button"
              onClick={() => setAlertsOpen(true)}
              aria-label="התראות שינויי ציוד"
              className="relative flex size-10 items-center justify-center rounded-xl text-red-600 hover:bg-red-50"
            >
              <Bell className="size-5" />
              <span className="absolute end-0.5 top-0.5 inline-flex min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-extrabold text-white">
                {pendingChanges.length}
              </span>
            </button>
          ) : null}
          {canSearch ? (
            <Link
              to="/search"
              aria-label="חיפוש בכל המערכת"
              className="flex size-10 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-slate-100 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/45"
            >
              <Search className="size-5" />
            </Link>
          ) : null}
          <button
            type="button"
            onClick={logout}
            aria-label="התנתקות"
            className="flex size-10 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-red-50 hover:text-destructive focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/45"
          >
            <LogOut className="size-5" />
          </button>
        </div>
      </header>

      <main className={`pb-[calc(var(--bottom-nav-height)+1rem)] lg:pb-6 ${hideSidebar ? "lg:pr-0" : "lg:pr-64"}`}>
        <div
          className={
            isDispatchRoute
              ? "mx-auto w-full max-w-none px-2.5 py-3 sm:px-4 lg:px-4 lg:py-3"
              : isAccountingRoute
                ? "mx-auto w-full max-w-[1600px] px-3 py-5 sm:px-5 lg:px-6 lg:py-6"
                : "mx-auto w-full max-w-6xl px-4 py-5 sm:px-6 lg:px-8 lg:py-8"
          }
        >
          {children}
        </div>
      </main>

      <nav
        className="safe-bottom fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card/95 backdrop-blur lg:hidden"
        aria-label="ניווט תחתון"
      >
        <div className="flex w-full">
          {mobileNav.map((item) => {
            const Icon = ICONS[item.icon] ?? LayoutDashboard;
            return (
              <Link
                key={item.to}
                to={item.to}
                activeOptions={{ exact: item.to === "/" }}
                className="flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-0.5 text-[10px] font-bold leading-tight text-muted-foreground"
                activeProps={{ className: "text-foreground [&_svg]:text-amber-600" }}
              >
                <Icon className="size-5 shrink-0" aria-hidden="true" />
                <span className="w-full truncate text-center leading-tight">{item.label}</span>
              </Link>
            );
          })}
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            className="flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-0.5 text-[10px] font-bold leading-tight text-muted-foreground"
          >
            <MoreHorizontal className="size-5 shrink-0" aria-hidden="true" />
            <span className="w-full truncate text-center leading-tight">עוד</span>
          </button>
        </div>
      </nav>

      <Sheet open={moreOpen} onOpenChange={setMoreOpen} title="כל המודולים" description={site.tagline}>
        <div className="space-y-1">
          {nav.map((item) => (
            <NavLink
              key={item.to}
              item={item}
              badge={
                item.to === "/users"
                  ? pendingCount
                  : item.to === "/finance" && canHandleAlerts
                    ? pendingChanges.length || undefined
                    : undefined
              }
              onNavigate={() => setMoreOpen(false)}
            />
          ))}
        </div>
        <div className="mt-4 border-t border-border pt-4">
          <Link
            to="/set-password"
            onClick={() => setMoreOpen(false)}
            className="mb-2 flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-semibold text-muted-foreground transition-colors hover:bg-slate-100 hover:text-foreground dark:hover:bg-slate-800"
          >
            <KeyRound className="size-4" />
            שינוי סיסמה
          </Link>
          <Button type="button" variant="outline" className="w-full" onClick={logout}>
            <LogOut className="size-4" />
            התנתקות
          </Button>
        </div>
      </Sheet>

      <Dialog
        open={alertsOpen}
        onOpenChange={setAlertsOpen}
        title={`שינויי ציוד מהמחסן והשטח (${pendingChanges.length})`}
        description="דיווחים שממתינים לבדיקת סוכן מכירות / מנהל לעדכון הצעת המחיר או סגירה"
        size="lg"
        footer={
          <div className="flex justify-end">
            <Button type="button" variant="outline" onClick={() => setAlertsOpen(false)}>סגירה</Button>
          </div>
        }
      >
        {!pendingChanges.length ? (
          <p className="py-6 text-center text-sm font-medium text-muted-foreground">אין התראות פתוחות כרגע.</p>
        ) : (
          <div className="max-h-[65vh] space-y-2.5 overflow-y-auto pe-1">
            {pendingChanges.map((ch) => {
              const ev = alertEventsMap.get(ch.event_id);
              const meta = CHANGE_TYPE_META[ch.change_type];
              const qId = ch.quote_id || quotesByEvent.get(ch.event_id) || null;
              return (
                <div key={ch.id} className="rounded-2xl border border-border bg-slate-50/70 p-3.5 dark:bg-slate-900/50">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`rounded-md border px-2 py-0.5 text-[11px] font-bold ${meta.tone}`}>
                          {meta.label}
                        </span>
                        <span className="text-xs font-bold text-foreground">
                          {ev ? `${ev.title} (${dateShort(ev.event_date)})` : "אירוע"}
                        </span>
                        <span className="text-[11px] font-medium text-muted-foreground">
                          · דווח מ{ch.source === "warehouse" ? "לוח השיבוץ/מחסן" : "השטח"} ע״י {ch.reported_by_name || "צוות"}
                        </span>
                      </div>
                      <p className="mt-1.5 text-sm font-bold text-foreground">
                        {meta.sign} {ch.item_name} × {num(ch.quantity)} {ch.unit || ""}
                      </p>
                      {ch.reason ? <p className="mt-0.5 text-xs font-medium text-muted-foreground">הערה: {ch.reason}</p> : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {qId && (can("quotes", "edit") || isAccountingManager) ? (
                        <Button asChild size="sm" variant="outline" onClick={() => setAlertsOpen(false)}>
                          <Link to="/quotes/$id" params={{ id: qId }}>
                            <ExternalLink className="size-3.5" /> פתח הצעה
                          </Link>
                        </Button>
                      ) : (
                        <Button asChild size="sm" variant="outline" onClick={() => setAlertsOpen(false)}>
                          <Link to="/events/$id" params={{ id: ch.event_id }}>
                            <ExternalLink className="size-3.5" /> לאירוע
                          </Link>
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        disabled={resolvingId === ch.id}
                        onClick={() => resolveAlert(ch, "updated_quote")}
                      >
                        <Check className="size-3.5" /> עודכן בהצעה
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={resolvingId === ch.id}
                        onClick={() => resolveAlert(ch, "no_charge")}
                      >
                        ללא חיוב
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Dialog>

      <Dialog
        open={missingPriceOpen}
        onOpenChange={setMissingPriceOpen}
        title={`תזכורת יומית: אירועים עם ציוד וללא מחיר (${eventsWithEquipmentNoPrice.length})`}
        description="האירועים הבאים משובצים עם ציוד אך טרם הוגדרה להם הצעת מחיר / מחיר"
        size="md"
        footer={
          <div className="flex justify-end">
            <Button type="button" onClick={() => setMissingPriceOpen(false)}>הבנתי, סגירה להיום</Button>
          </div>
        }
      >
        <div className="max-h-[60vh] space-y-2 overflow-y-auto pe-1">
          {eventsWithEquipmentNoPrice.map((ev) => (
            <div key={ev.id} className="flex items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/70 p-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <AlertTriangle className="size-4 shrink-0 text-amber-700" />
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-slate-900">{ev.title}</p>
                  <p className="text-xs font-medium text-slate-600">{dateShort(ev.event_date)}</p>
                </div>
              </div>
              <Button asChild size="sm" variant="outline" onClick={() => setMissingPriceOpen(false)}>
                <Link to="/events/$id" params={{ id: ev.id }}>
                  <ExternalLink className="size-3.5" /> פתיחת אירוע
                </Link>
              </Button>
            </div>
          ))}
        </div>
      </Dialog>
    </div>
  );
}
// END OF FILE - src/components/app-shell.tsx
