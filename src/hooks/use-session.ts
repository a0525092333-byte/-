import { useEffect } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useAuth } from "./use-auth";
import { db } from "@/integrations/neon/client";
import type { Module, Profile, UserPermission } from "@/lib/types";
import { can as canFn, isSuperAdmin as isSuperAdminEmail } from "@/lib/permissions";

const SESSION_STALE_MS = 5 * 60_000;

export function useSession() {
  const { user, loading: authLoading } = useAuth();
  const isOwnerByEmail = isSuperAdminEmail(user?.email);

  const inviteClaimQuery = useQuery({
    queryKey: ["claim_invite", user?.id],
    enabled: !!user?.id,
    queryFn: async () => {
      const { data } = await db.rpc<boolean>("claim_invite");
      return data === true;
    },
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnWindowFocus: false,
    retry: 0,
  });

  const profileQuery = useQuery({
    queryKey: ["profile", user?.id],
    enabled: !!user?.id && !inviteClaimQuery.isLoading,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error } = await db
        .from<Profile[]>("profiles")
        .select("*")
        .eq("id", user!.id);
      if (error) throw new Error(error.message);
      return (data ?? [])[0] ?? null;
    },
    staleTime: SESSION_STALE_MS,
    gcTime: 60 * 60_000,
    retry: 2,
  });

  const permsQuery = useQuery({
    queryKey: ["permissions", user?.id],
    enabled: !!user?.id,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error } = await db
        .from<UserPermission[]>("user_permissions")
        .select("*")
        .eq("user_id", user!.id);
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    staleTime: SESSION_STALE_MS,
    gcTime: 60 * 60_000,
    retry: 2,
  });

  const adminQuery = useQuery({
    queryKey: ["is_admin", user?.id],
    enabled: !!user?.id && !isOwnerByEmail,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error } = await db.rpc<boolean>("is_admin");
      if (error) throw new Error(error.message);
      return data === true;
    },
    staleTime: SESSION_STALE_MS,
    gcTime: 60 * 60_000,
    retry: 2,
  });

  const superAdminQuery = useQuery({
    queryKey: ["is_super_admin", user?.id],
    enabled: !!user?.id && !isOwnerByEmail,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error } = await db.rpc<boolean>("is_super_admin");
      if (error) throw new Error(error.message);
      return data === true;
    },
    staleTime: SESSION_STALE_MS,
    gcTime: 60 * 60_000,
    retry: 2,
  });

  const profile = profileQuery.data ?? null;
  const isSuperAdmin = isOwnerByEmail || superAdminQuery.data === true;
  const isAdmin =
    isSuperAdmin ||
    adminQuery.data === true ||
    (profile?.role === "admin" && profile?.is_active !== false) ||
    user?.role === "admin";
  const effectiveRole = isAdmin ? "admin" : profile?.role ?? "sales";
  const perms = permsQuery.data ?? [];

  useEffect(() => {
    if (adminQuery.data !== true && !isOwnerByEmail) return;
    if (!profile || profile.role === "admin") return;
    let cancelled = false;
    db.from("profiles")
      .update({ role: "admin" })
      .eq("id", profile.id)
      .then(({ error }) => {
        if (!cancelled && !error) profileQuery.refetch();
      });
    return () => {
      cancelled = true;
    };
  }, [adminQuery.data, isOwnerByEmail, profile?.id, profile?.role]);

  const can = (module: Module, action: "view" | "edit" = "view") =>
    canFn(perms, isSuperAdmin, module, action);
  const canView = (module: Module) => canFn(perms, isSuperAdmin, module, "view");
  const canEdit = (module: Module) => canFn(perms, isSuperAdmin, module, "edit");

  const adminLoading = !isOwnerByEmail && !profile && adminQuery.isLoading && !adminQuery.isError;
  const superAdminLoading = !isOwnerByEmail && !profile && superAdminQuery.isLoading && !superAdminQuery.isError;

  return {
    user,
    authLoading,
    profile,
    profileLoading: profileQuery.isLoading,
    profileError: profileQuery.error as Error | null,
    perms,
    permsLoading: permsQuery.isLoading,
    adminLoading,
    superAdminLoading,
    isAdmin,
    isSuperAdmin,
    effectiveRole,
    can,
    canView,
    canEdit,
    refetchProfile: profileQuery.refetch,
    refetchPerms: permsQuery.refetch,
  };
}
// END OF FILE - src/hooks/use-session.ts
