import { useEffect, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { ArrowRight, Loader2, LogOut, ShieldAlert, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/hooks/use-session";
import { useAutoBackup } from "@/hooks/use-auto-backup";
import { signOut } from "@/integrations/neon/auth";
import { dataApiToken, db } from "@/integrations/neon/client";
import { subscribeDataChanged } from "@/lib/data-events";
import { AppShell } from "@/components/app-shell";
import { TechnicianMobileApp } from "@/components/crew/technician-mobile-app";
import { ErrorState } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { site } from "@/content/site";
import { isFullScope } from "@/lib/scope";
import { canAccessPath } from "@/lib/permissions";
import { NoAccessScreen } from "@/components/require-full-scope";
import { useNavigationMemory, useStepBack } from "@/lib/nav-memory";

export const Route = createFileRoute("/_app")({ component: AppLayout });

function FullScreenLoader() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <div className="flex flex-col items-center gap-3 text-muted-foreground">
        <Loader2 className="size-6 animate-spin text-foreground" />
        <p className="text-sm font-semibold">טוען את המערכת…</p>
      </div>
    </div>
  );
}

function GlobalSmartBackBar() {
  const { target, saving, goStepBack } = useStepBack();
  if (!target) return null;

  return (
    <div className="print-hidden mb-3 flex items-center">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={saving}
        onClick={() => void goStepBack()}
        className="h-10 gap-1.5 rounded-xl border-border bg-card px-3.5 text-xs font-bold text-foreground shadow-2xs hover:bg-slate-100 sm:text-sm dark:hover:bg-slate-800"
      >
        {saving ? (
          <Loader2 className="size-4 animate-spin text-foreground" />
        ) : (
          <ArrowRight className="size-4 text-foreground" />
        )}
        <span>{saving ? "שומר שינויים…" : target.label}</span>
      </Button>
    </div>
  );
}

const DEPARTMENT_MANAGER_ALLOWED_PREFIXES = [
  "/calendar",
  "/events",
  "/crew",
  "/equipment",
  "/quotes",
  "/office",
  "/attendance",
  "/attendance-report",
  "/my-documents",
  "/settings",
];

function AppLayout() {
  useNavigationMemory();
  const qc = useQueryClient();

  useEffect(() => {
    return subscribeDataChanged((scopes) => {
      const list = Array.isArray(scopes) ? scopes : [];
      const hasAll = list.includes("all");
      const touchesClient = hasAll || list.includes("clients");
      const touchesEvent = hasAll || list.includes("events");
      const touchesQuote = hasAll || list.includes("quotes");
      const touchesCrewOrAttendance = hasAll || list.includes("crew") || list.includes("attendance" as any);

      if (touchesClient || touchesQuote) {
        void qc.invalidateQueries({ queryKey: ["clients"] });
        void qc.invalidateQueries({ queryKey: ["client_contacts"] });
      }
      if (touchesEvent || touchesQuote || touchesClient) {
        void qc.invalidateQueries({ queryKey: ["events"] });
        void qc.invalidateQueries({ queryKey: ["event_days"] });
        void qc.invalidateQueries({ queryKey: ["event_report"] });
        void qc.invalidateQueries({ queryKey: ["crew_event_report"] });
      }
      if (touchesQuote || touchesClient || touchesEvent) {
        void qc.invalidateQueries({ queryKey: ["quotes"] });
        void qc.invalidateQueries({ queryKey: ["quote"] });
      }
      if (hasAll || list.includes("finance")) {
        void qc.invalidateQueries({ queryKey: ["finance_entries"] });
      }
      if (hasAll || list.includes("equipment")) {
        void qc.invalidateQueries({ queryKey: ["equipment_items"] });
        void qc.invalidateQueries({ queryKey: ["equipment_assignments"] });
      }
      if (touchesCrewOrAttendance || touchesEvent || touchesQuote) {
        void qc.invalidateQueries({ queryKey: ["crew_members"] });
        void qc.invalidateQueries({ queryKey: ["shifts"] });
        void qc.invalidateQueries({ queryKey: ["crew_mobile_bootstrap"] });
      }
    });
  }, [qc]);

  const {
    user,
    authLoading,
    profile,
    profileLoading,
    profileError,
    permsLoading,
    adminLoading,
    superAdminLoading,
    isAdmin,
    isSuperAdmin,
    can,
    refetchProfile,
  } = useSession();
  useAutoBackup();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location?.pathname ?? "/" });

  const userId = user?.id ? String(user.id) : "";

  const passwordStatusQ = useQuery({
    queryKey: ["password_status", userId],
    enabled: Boolean(userId),
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const token = await dataApiToken();
      const res = await fetch("/api/account/password-status", {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) return { mustChangePassword: false };
      return (await res.json().catch(() => ({ mustChangePassword: false }))) as {
        mustChangePassword?: boolean;
      };
    },
  });

  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [fullNameState, setFullNameState] = useState("");

  useEffect(() => {
    if (!authLoading && !user) {
      navigate({ to: "/login", search: { invite: undefined } });
    }
  }, [authLoading, user, navigate]);

  useEffect(() => {
    if (!userId || !profile) return;
    if (profile?.approval_status !== "approved" || profile?.is_active === false) return;
    if (passwordStatusQ.data?.mustChangePassword !== true) return;
    if (pathname === "/set-password") return;
    navigate({ to: "/set-password", replace: true });
  }, [userId, profile, passwordStatusQ.data, pathname, navigate]);

  async function logout() {
    await signOut();
    navigate({ to: "/login", search: { invite: undefined } });
  }

  async function createProfile() {
    if (!userId) return;
    setCreating(true);
    setCreateError(null);
    const userMeta = user as { id?: string; email?: string | null; name?: string | null };
    const emailStr = String(userMeta?.email ?? "").trim();
    const fallbackName = String(userMeta?.name ?? "").trim() || emailStr.split("@")[0] || "משתמש חדש";
    const fullName = (fullNameState.trim() || fallbackName).trim();

    const { error } = await db.from("profiles").insert({
      id: userId,
      email: emailStr,
      full_name: fullName,
      role: "sales",
      is_active: true,
    });
    if (error) {
      setCreating(false);
      setCreateError("לא הצלחנו ליצור את פרופיל המשתמש — נסה שוב.");
      return;
    }
    await refetchProfile();
    setCreating(false);
    toast.success("הפרופיל נוצר ונשלח לאישור מנהל");
  }

  if (authLoading || (user && (profileLoading || permsLoading || adminLoading || superAdminLoading))) {
    return <FullScreenLoader />;
  }

  if (!user || !userId) {
    return <FullScreenLoader />;
  }

  if (profileError) {
    return (
      <div dir="rtl" className="flex min-h-screen items-center justify-center bg-background p-4">
        <div className="w-full max-w-md space-y-3">
          <ErrorState
            message="לא הצלחנו לטעון את פרופיל המשתמש. בדוק את החיבור ונסה שוב."
            onRetry={() => void refetchProfile()}
          />
          <div className="flex justify-center">
            <Button type="button" variant="outline" size="sm" onClick={() => void logout()}>
              <LogOut className="size-4" /> התנתקות
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (!profile) {
    return (
      <div dir="rtl" className="flex min-h-screen items-center justify-center bg-background p-4">
        <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6 text-center shadow-sm">
          <div className="mx-auto mb-4 flex size-14 items-center justify-center rounded-2xl bg-amber-100 text-amber-900">
            <UserPlus className="size-6" aria-hidden="true" />
          </div>
          <p className="text-xs font-bold text-muted-foreground">{site.name}</p>
          <h1 className="mt-1 text-lg font-extrabold text-foreground">השלמת יצירת פרופיל</h1>
          <p className="mt-1.5 text-sm font-medium text-muted-foreground">הזן את שמך המלא כדי לשלוח בקשת גישה למנהל המערכת.</p>

          <input
            type="text"
            value={fullNameState}
            onChange={(e) => setFullNameState(e.target.value)}
            placeholder="שם מלא"
            className="mt-4 h-11 w-full rounded-xl border border-input bg-background px-3.5 text-sm font-medium text-foreground outline-none transition focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/35"
          />
          {createError ? <p className="mt-2 text-xs font-bold text-destructive">{createError}</p> : null}

          <div className="mt-4 flex flex-col gap-2">
            <Button type="button" onClick={() => void createProfile()} disabled={creating}>
              {creating ? "יוצר פרופיל…" : "שליחה לאישור מנהל"}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => void logout()} disabled={creating}>
              <LogOut className="size-4" /> התנתקות
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const disabled = profile.is_active === false;
  const rejected = profile.approval_status === "rejected";
  if (!isSuperAdmin && !isAdmin && (disabled || profile.approval_status !== "approved")) {
    return (
      <div dir="rtl" className="flex min-h-screen items-center justify-center bg-background p-4">
        <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6 text-center shadow-sm">
          <div
            className={`mx-auto mb-4 flex size-14 items-center justify-center rounded-2xl ${
              disabled || rejected ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-900"
            }`}
          >
            <ShieldAlert className="size-6" aria-hidden="true" />
          </div>
          <p className="text-xs font-bold text-muted-foreground">{site.name}</p>
          <h1 className="mt-1 text-lg font-extrabold text-foreground">
            {disabled ? "החשבון הושבת" : rejected ? "בקשת הגישה נדחתה" : "החשבון ממתין לאישור מנהל"}
          </h1>
          <p className="mt-2 text-sm font-medium text-muted-foreground">
            {disabled
              ? "הגישה לחשבון זה הושבתה על ידי מנהל המערכת."
              : rejected
                ? "פנה למנהל המערכת לקבלת הרשאת גישה."
                : "חשבונך נוצר בהצלחה וממתין לאישור מנהל לפני כניסה למערכת."}
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => void refetchProfile()}>
              בדיקה מחדש
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => void logout()}>
              <LogOut className="size-4" /> התנתקות
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (pathname === "/set-password") {
    return <Outlet />;
  }

  const safeCan = typeof can === "function" ? can : () => false;
  const isDepartmentManager = (profile.role as string) === "department_manager";

  const forceCrewPreview =
    typeof window !== "undefined" && new URLSearchParams(window.location.search).get("crew_ui") === "1";

  const isPlainCrewTechnician =
    (profile.role === "crew" && !isAdmin && !isSuperAdmin) || forceCrewPreview;

  if (isPlainCrewTechnician) {
    return <TechnicianMobileApp initialTab="attendance" />;
  }

  const fullScope = isFullScope(profile, Boolean(isAdmin || isSuperAdmin)) || isDepartmentManager;
  const isDeptAllowedPath =
    pathname === "/" ||
    DEPARTMENT_MANAGER_ALLOWED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));

  const blocked = fullScope
    ? isDepartmentManager && !isAdmin && !isSuperAdmin
      ? !isDeptAllowedPath || !canAccessPath(pathname, safeCan)
      : !canAccessPath(pathname, safeCan)
    : pathname === "/clients" ||
      pathname.startsWith("/clients/") ||
      pathname === "/finance" ||
      pathname.startsWith("/finance/") ||
      pathname === "/quotes" ||
      pathname.startsWith("/quotes/") ||
      pathname === "/backup" ||
      pathname.startsWith("/backup/") ||
      pathname === "/users" ||
      pathname.startsWith("/users/");

  return (
    <AppShell profile={profile} isAdmin={Boolean(isAdmin)} isSuperAdmin={Boolean(isSuperAdmin)} can={safeCan} onLogout={logout}>
      {blocked ? (
        <NoAccessScreen />
      ) : (
        <>
          <GlobalSmartBackBar />
          <Outlet />
        </>
      )}
    </AppShell>
  );
}
