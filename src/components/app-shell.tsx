import * as React from "react";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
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
import { dateShort, num } from "@/lib/format";
import { CHANGE_TYPE_META } from "@/lib/event-report";
import type { EquipmentChangeStatus, EventEquipmentChange, Module, Profile } from "@/lib/types";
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
  users: ShieldCheck,
  settings: Settings,
};

type NavEntry = (typeof site.nav)[number];

const RESTRICTED_LABELS: Record<string, string> = {
  "/": "הסיכום שלי",
  "/calendar": "היומן שלי",
  "/office": "המשמרות שלי",
  "/attendance": "הנוכחות שלי",
  "/attendance-report": "הדוח החודשי שלי",
  "/my-documents": "המסמכים שלי",
  "/crew": "הכרטיס שלי",
};

function useVisibleNav(
  can: (m: Module, a?: "view" | "edit") => boolean,
  isAdmin: boolean,
  isSuperAdmin: boolean,
  fullScope: boolean,
  role: Profile["role"],
) {
  const isAccountingManager = isSuperAdmin || isAdmin || role === "accounting";

  return React.useMemo(() => {
    // איחוד הלשוניות "אירועים" ו"כספים" ללשונית אחת: "הנהלת חשבונות" (למנהל והנה״ח בלבד)
    const unifiedBase = site.nav
      .filter((item) => item.to !== "/events")
      .map((item) =>
        item.to === "/finance"
          ? ({ ...item, label: "הנהלת חשבונות" } as unknown as NavEntry)
          : item,
      );

    if (isSuperAdmin) return unifiedBase;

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
      if (item.to === "/finance") return isAccountingManager;
      if (item.module === "dashboard" || item.module === "settings") return true;
      if (item.module === "users") return can("users", "view");
      return can(item.module as Module, "view");
    });
  }, [can, isAdmin, isSuperAdmin, fullScope, role, isAccountingManager]);
}

function NavLink({ item, onNavigate, badge }: { item: NavEntry; onNavigate?: () => void; badge?: number }) {
  const Icon = ICONS[item.icon] ?? LayoutDashboard;
  return (
    <Link
      to={item.to}
      onClick={onNavigate}
      activeOptions={{ exact: item.to === "/" }}
      className="group flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      activeProps={{ className: "bg-accent text-accent-foreground hover:bg-accent hover:text-accent-foreground" }}
    >
      <Icon className="size-[18px] shrink-0" aria-hidden="true" />
      <span className="truncate">{item.label}</span>
      {badge ? (
        <span className="ms-auto inline-flex min-w-5 items-center justify-center rounded-full bg-amber-500 px-1.5 text-[10px] font-bold text-white">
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
  const [resolvingId, setResolvingId] = React.useState<string | null>(null);
  const [boardFullscreen, setBoardFullscreen] = React.useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const isDispatchRoute = location.pathname === "/office" || location.pathname.startsWith("/office/");
  const isAccountingRoute = location.pathname === "/finance";
  const isAccountingManager = isSuperAdmin || isAdmin || profile.role === "accounting";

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
  const alertEventsQ = useEvents(canHandleAlerts);
  const alertQuotesQ = useQuotes(canHandleAlerts && (can("quotes", "view") || isAccountingManager));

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
      "/attendance",
      "/calendar",
      "/finance",
      "/my-documents",
      `/${primaryModule === "clients" ? "clients" : primaryModule}`,
      "/clients",
      "/crew",
      "/equipment",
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

  return (
    <div className="min-h-dvh bg-background">
      {!hideSidebar ? (
        <aside className="fixed inset-y-0 right-0 z-30 hidden w-64 flex-col border-l border-border bg-card lg:flex">
          <div className="flex items-center gap-2.5 px-5 py-5">
            <img src="/brand/logo.jpeg" alt="" className="h-8 w-auto shrink-0 rounded object-contain" />
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-foreground">{site.name}</p>
              <p className="truncate text-[11px] text-muted-foreground">{site.tagline}</p>
            </div>
          </div>
          {canSearch ? (
            <div className="px-3 pb-2">
              <Link
                to="/search"
                className="flex min-h-11 items-center gap-2 rounded-xl border border-border bg-muted/40 px-3 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <Search className="size-4" />
                <span className="truncate">חיפוש בכל המערכת…</span>
              </Link>
            </div>
          ) : null}
          {canHandleAlerts && pendingChanges.length > 0 ? (
            <div className="px-3 pb-2">
              <button
                type="button"
                onClick={() => setAlertsOpen(true)}
                className="flex min-h-10 w-full items-center justify-between gap-2 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-start text-xs font-bold text-red-900 transition-colors hover:bg-red-100"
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
            <div className="flex items-center gap-2.5 rounded-xl bg-muted/60 p-2.5">
              <Avatar name={profile.full_name} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-foreground">{profile.full_name}</p>
                <p className="truncate text-xs text-muted-foreground">{ROLE_LABELS[isAdmin ? "admin" : profile.role] ?? profile.role}</p>
              </div>
              <button
                type="button"
                onClick={logout}
                aria-label="התנתקות"
                className="flex size-11 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-card hover:text-destructive focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
              >
                <LogOut className="size-4" />
              </button>
            </div>
            <Link
              to="/set-password"
              className="mt-2 flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-card hover:text-foreground"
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
          className="fixed right-2 top-2 z-40 hidden items-center gap-1.5 rounded-lg border border-border bg-card/95 px-2.5 py-1.5 text-xs font-medium text-foreground shadow-sm hover:bg-muted lg:inline-flex"
          title="הצג תפריט צד"
        >
          <PanelRightOpen className="size-4" />
          תפריט
        </button>
      )}

      <header className="sticky top-0 z-20 flex items-center justify-between border-b border-border bg-background/90 px-4 py-2.5 backdrop-blur lg:hidden">
        <div className="flex items-center gap-2">
          <img src="/brand/logo.jpeg" alt="" className="h-8 w-auto shrink-0 rounded object-contain" />
          <div className="min-w-0">
            <p className="truncate text-sm font-bold leading-tight text-foreground">{site.name}</p>
            <p className="truncate text-[10px] leading-tight text-muted-foreground">{profile.full_name}</p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          {canHandleAlerts && pendingChanges.length > 0 ? (
            <button
              type="button"
              onClick={() => setAlertsOpen(true)}
              aria-label="התראות שינויי ציוד"
              className="relative flex size-11 items-center justify-center rounded-lg text-red-600 hover:bg-red-50"
            >
              <Bell className="size-5" />
              <span className="absolute end-1 top-1 inline-flex min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white">
                {pendingChanges.length}
              </span>
            </button>
          ) : null}
          {canSearch ? (
            <Link
              to="/search"
              aria-label="חיפוש בכל המערכת"
              className="flex size-11 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
            >
              <Search className="size-5" />
            </Link>
          ) : null}
          <button
            type="button"
            onClick={logout}
            aria-label="התנתקות"
            className="flex size-11 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-destructive focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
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
                className="flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-0.5 text-[10px] font-medium leading-tight text-muted-foreground"
                activeProps={{ className: "text-primary" }}
              >
                <Icon className="size-5 shrink-0" aria-hidden="true" />
                <span className="w-full truncate text-center leading-tight">{item.label}</span>
              </Link>
            );
          })}
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            className="flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-0.5 text-[10px] font-medium leading-tight text-muted-foreground"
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
            className="mb-2 flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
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
          <p className="py-6 text-center text-sm text-muted-foreground">אין התראות פתוחות כרגע.</p>
        ) : (
          <div className="max-h-[65vh] space-y-2.5 overflow-y-auto pe-1">
            {pendingChanges.map((ch) => {
              const ev = alertEventsMap.get(ch.event_id);
              const meta = CHANGE_TYPE_META[ch.change_type];
              const qId = ch.quote_id || quotesByEvent.get(ch.event_id) || null;
              return (
                <div key={ch.id} className="rounded-xl border border-border bg-muted/20 p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`rounded-md border px-2 py-0.5 text-[11px] font-bold ${meta.tone}`}>
                          {meta.label}
                        </span>
                        <span className="text-xs font-bold text-foreground">
                          {ev ? `${ev.title} (${dateShort(ev.event_date)})` : "אירוע"}
                        </span>
                        <span className="text-[11px] text-muted-foreground">
                          · דווח מ{ch.source === "warehouse" ? "לוח השיבוץ/מחסן" : "השטח"} ע״י {ch.reported_by_name || "צוות"}
                        </span>
                      </div>
                      <p className="mt-1.5 text-sm font-bold text-foreground">
                        {meta.sign} {ch.item_name} × {num(ch.quantity)} {ch.unit || ""}
                      </p>
                      {ch.reason ? <p className="mt-0.5 text-xs text-muted-foreground">הערה: {ch.reason}</p> : null}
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
    </div>
  );
}
// END OF FILE - src/components/app-shell.tsx
