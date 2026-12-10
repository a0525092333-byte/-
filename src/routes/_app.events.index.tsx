import { useEffect } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useSession } from "@/hooks/use-session";
import { NoAccess, PageSkeleton } from "@/components/shared";

export const Route = createFileRoute("/_app/events/")({ component: EventsIndexRedirect });

function EventsIndexRedirect() {
  const { profile, isAdmin, isSuperAdmin } = useSession();
  const navigate = useNavigate();
  const isAccountingManager = isSuperAdmin || isAdmin || profile?.role === "accounting";

  useEffect(() => {
    if (isAccountingManager) {
      void navigate({ to: "/finance", replace: true });
    }
  }, [isAccountingManager, navigate]);

  if (!profile) return <PageSkeleton />;
  if (isAccountingManager) return <PageSkeleton />;
  return <NoAccess moduleLabel="הנהלת חשבונות" />;
}
// END OF FILE - src/routes/_app.events.index.tsx
