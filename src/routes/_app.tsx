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
        <Loader2 className="size-6 animate-spin text-primary" />
        <p className="text-sm">טוען את המערכת…</p>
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
        className="h-9 gap-1.5 rounded-lg border-border bg-card px-3.5 text-xs font-semibold text-foreground shadow-xs hover:border-primary/40 hover:bg-accent sm:text-sm"
      >
        {saving ? (
          <Loader2 className="size-4 animate-spin text-primary" />
        ) : (
          <ArrowRight className="size-4 text-primary" />
        )}
        <span>{saving ? "שומר שינויים…" : target.label}</span>
      </Button>
    </div>
  );
}

function AppLayout() {
  useNavigationMemory();
  const qc = useQueryClient();

  useEffect(() => {
    return subscribeDataChanged((scopes) => {
      const hasAll = scopes.includes("all");
      const touchesClient = hasAll || scopes.includes("clients");
      const touchesEvent = hasAll || scopes.includes("events");
      const touchesQuote = hasAll || scopes.includes("quotes");
      const touchesCrewOrAttendance = hasAll || scopes.includes("crew") || scopes.includes("attendance" as any);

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
      if (hasAll || scopes.includes("finance")) {
        void qc.invalidateQueries({ queryKey: ["finance_entries"] });
      }
      if (hasAll || scopes.includes("equipment")) {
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
  const pathname = useRouterState({ select: (state) => state.location.pathname });

  const passwordStatusQ = useQuery({
    queryKey: ["password_status", user?.id],
    enabled: !!user?.id,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const token = await dataApiToken();
      const res = await fetch
