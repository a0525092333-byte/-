import { useEffect, useSyncExternalStore } from "react";
import { keepPreviousData, QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { db } from "@/integrations/neon/client";
import { currentUser, isSessionBootstrapped, refreshSession, subscribe } from "@/integrations/neon/auth";
import { DataScope, isEditingActive, subscribeDataChanged, subscribeEditing } from "@/lib/data-events";
import type {
  Client,
  CompanySettings,
  CrewDocument,
  CrewMember,
  DocumentRow,
  EquipmentAssignment,
  EquipmentItem,
  EventDay,
  EventDayCrew,
  EventRow,
  EventWithBudget,
  FinanceEntry,
  Invite,
  Meeting,
  PaperlessDocument,
  PriceCatalogItem,
  Profile,
  Quote,
  QuoteImage,
  QuoteItem,
  QuoteSection,
  QuoteVersion,
  Shift,
  TimeEntry,
  TimeEntryAddition,
  UserPermission,
} from "@/lib/types";

const SCOPE_TO_QUERY_KEYS: Record<Exclude<DataScope, "all">, string[][]> = {
  office: [
    ["dispatch_tasks"],
    ["dispatch_task_crew"],
    ["crew_unavailability"],
    ["company_vehicles"],
    ["event_equipment_changes"],
    ["pending_equipment_changes"],
    ["event_field_photos"],
    ["calendar_dispatch_tasks"],
    ["calendar_dispatch_task_crew"],
    ["event_crew_sheet"],
  ],
  events: [
    ["events"],
    ["event_days"],
    ["event_day_crew"],
    ["event_day_crew_names"],
    ["event_crew_sheet"],
  ],
  crew: [
    ["crew_members"],
    ["crew_documents"],
    ["shifts"],
    ["user_linked_crew"],
    ["event_crew_sheet"],
  ],
  clients: [
    ["clients"],
    ["client_contacts"],
  ],
  quotes: [
    ["quotes"],
    ["quote"],
    ["quote_sections"],
    ["quote_items"],
    ["quote_items_all"],
    ["quote_versions"],
    ["quote_images"],
    ["technical_specs"],
    ["events", "with-budget"],
    ["event_crew_sheet"],
  ],
  equipment: [
    ["equipment_items"],
    ["equipment_assignments"],
  ],
  attendance: [
    ["time_entries"],
    ["time_entry_additions"],
  ],
  finance: [
    ["finance_entries"],
    ["paperless_documents"],
    ["event_accounting"],
  ],
  meetings: [
    ["meetings"],
  ],
  documents: [
    ["documents"],
  ],
  catalog: [
    ["price_catalog"],
  ],
  users: [
    ["profiles"],
    ["all_permissions"],
    ["invites"],
    ["user_documents"],
  ],
};

const wiredClients = new WeakSet<QueryClient>();

function invalidateScopesOnClient(qc: QueryClient, scopes: DataScope[]) {
  if (scopes.includes("all")) {
    void qc.invalidateQueries();
    return;
  }
  const seen = new Set<string>();
  for (const s of scopes) {
    const keys = SCOPE_TO_QUERY_KEYS[s as Exclude<DataScope, "all">] ?? [];
    for (const k of keys) {
      const sig = k.join("::");
      if (seen.has(sig)) continue;
      seen.add(sig);
      void qc.invalidateQueries({ queryKey: k });
    }
  }
}

export function ensureLiveQuerySync(qc: QueryClient) {
  if (typeof window === "undefined" || wiredClients.has(qc)) return;
  wiredClients.add(qc);

  const deferred = new Set<DataScope>();

  subscribeDataChanged((scopes) => {
    if (isEditingActive()) {
      for (const s of scopes) deferred.add(s);
      return;
    }
    invalidateScopesOnClient(qc, scopes);
  });

  subscribeEditing((active) => {
    if (!active && deferred.size > 0) {
      const batch = Array.from(deferred);
      deferred.clear();
      invalidateScopesOnClient(qc, batch);
    }
  });
}

const DEFAULT_RETRY_COUNT = 3;
const defaultRetryDelay = (attempt: number) => Math.min(800 * 2 ** attempt, 5000);
const CORE_STALE_TIME = 20_000;
const CORE_GC_TIME = 30 * 60_000;

function useLiveSyncBinding(): string | null {
  const qc = useQueryClient();
  ensureLiveQuerySync(qc);

  const uid = useSyncExternalStore(
    subscribe,
    () => currentUser()?.id ?? null,
    () => null,
  );

  useEffect(() => {
    if (!isSessionBootstrapped()) {
      void refreshSession();
    }
  }, []);

  return uid;
}

function rows<T>(data: T[] | null, error: { message: string } | null): T[] {
  if (error) throw new Error(error.message);
  return data ?? [];
}

type DbError = { message: string; code?: string };

function isSchemaCacheError(error: DbError | null): boolean {
  if (!error) return false;
  return (
    error.code === "PGRST205" ||
    /schema cache/i.test(error.message) ||
    /Could not find the table/i.test(error.message)
  );
}

async function withSchemaCacheRetry<T>(
  run: () => Promise<{ data: T[] | null; error: DbError | null }>,
): Promise<T[]> {
  let result = await run();
  if (result.error && isSchemaCacheError(result.error)) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    result = await run();
  }
  if (result.error) {
    if (isSchemaCacheError(result.error)) {
      throw new Error("מודול שעון הנוכחות עדיין בהקמה — נסה שוב בעוד דקה");
    }
    throw new Error(result.error.message);
  }
  return result.data ?? [];
}

export function useEvents(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["events", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    staleTime: CORE_STALE_TIME,
    gcTime: CORE_GC_TIME,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<EventRow[]>("events")
        .select("*")
        .order("event_date", { ascending: true });
      return rows(data, error);
    },
  });
}

export function useEventsWithBudget(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["events", "with-budget", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    staleTime: CORE_STALE_TIME,
    gcTime: CORE_GC_TIME,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<EventWithBudget[]>("events")
        .select("*, quotes!quotes_event_id_fkey(grand_total, created_at)")
        .order("event_date", { ascending: true });
      return rows(data, error);
    },
  });
}

export function useEventsRange(startDate: string, endDate: string, enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["events", "range", startDate, endDate, uid],
    enabled: enabled && Boolean(uid && startDate && endDate),
    placeholderData: keepPreviousData,
    staleTime: CORE_STALE_TIME,
    gcTime: CORE_GC_TIME,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<EventRow[]>("events")
        .select("*")
        .gte("event_date", startDate)
        .lte("event_date", endDate)
        .order("event_date", { ascending: true });
      return rows(data, error);
    },
  });
}

export function useClients(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["clients", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    staleTime: CORE_STALE_TIME,
    gcTime: CORE_GC_TIME,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const pageSize = 1000;
      const all: Client[] = [];
      for (let offset = 0; offset < 200_000; offset += pageSize) {
        const { data, error } = await db
          .from<Client[]>("clients")
          .select("*")
          .order("id", { ascending: true })
          .limit(pageSize)
          .offset(offset);
        if (error) throw new Error(error.message);
        const page = data ?? [];
        all.push(...page);
        if (page.length < pageSize) break;
      }
      return all.sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? ""), "he"));
    },
  });
}

export function useMeetings(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["meetings", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    staleTime: CORE_STALE_TIME,
    gcTime: CORE_GC_TIME,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<Meeting[]>("meetings")
        .select("*")
        .order("starts_at", { ascending: true });
      return rows(data, error);
    },
  });
}

export function useFinance(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["finance_entries", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    staleTime: CORE_STALE_TIME,
    gcTime: CORE_GC_TIME,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<FinanceEntry[]>("finance_entries")
        .select("*")
        .order("issued_at", { ascending: false });
      return rows(data, error);
    },
  });
}

export function useCrewMembers(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["crew_members", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    staleTime: CORE_STALE_TIME,
    gcTime: CORE_GC_TIME,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<CrewMember[]>("crew_members")
        .select("*")
        .order("full_name", { ascending: true });
      return rows(data, error);
    },
  });
}

export function useCrewDocuments(crewMemberId?: string | null, enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["crew_documents", crewMemberId ?? "all", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      let query = db
        .from<CrewDocument[]>("crew_documents")
        .select("*")
        .order("uploaded_at", { ascending: false });
      if (crewMemberId) query = query.eq("crew_member_id", crewMemberId);
      const { data, error } = await query;
      return rows(data, error);
    },
  });
}

export function useShifts(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["shifts", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    staleTime: CORE_STALE_TIME,
    gcTime: CORE_GC_TIME,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<Shift[]>("shifts")
        .select("*")
        .order("starts_at", { ascending: true });
      return rows(data, error);
    },
  });
}

export type EventCrewSheetData = {
  items: {
    section_name: string | null;
    name?: string;
    description: string;
    quantity: number;
    unit?: string | null;
    is_optional?: boolean;
    sort_order: number;
  }[];
  crew: string[];
};

export function useEventCrewSheet(eventId: string | undefined, enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["event_crew_sheet", eventId, uid],
    enabled: enabled && Boolean(uid && eventId),
    placeholderData: keepPreviousData,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db.rpc<EventCrewSheetData>("event_crew_sheet", { p_event: eventId });
      if (error) throw new Error(error.message);
      return data ?? { items: [], crew: [] };
    },
  });
}

export function useEquipment(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["equipment_items", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    staleTime: CORE_STALE_TIME,
    gcTime: CORE_GC_TIME,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<EquipmentItem[]>("equipment_items")
        .select("*")
        .order("name", { ascending: true });
      return rows(data, error);
    },
  });
}

export function useAssignments(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["equipment_assignments", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    staleTime: CORE_STALE_TIME,
    gcTime: CORE_GC_TIME,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<EquipmentAssignment[]>("equipment_assignments")
        .select("*")
        .order("out_at", { ascending: false });
      return rows(data, error);
    },
  });
}

export function useDocuments(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["documents", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<DocumentRow[]>("documents")
        .select("*")
        .order("created_at", { ascending: false });
      return rows(data, error);
    },
  });
}

export function useProfiles(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["profiles", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    staleTime: CORE_STALE_TIME,
    gcTime: CORE_GC_TIME,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db.from<Profile[]>("profiles").select("*").order("full_name", { ascending: true });
      return rows(data, error);
    },
  });
}

export function useAllPermissions(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["all_permissions", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    staleTime: CORE_STALE_TIME,
    gcTime: CORE_GC_TIME,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db.from<UserPermission[]>("user_permissions").select("*");
      return rows(data, error);
    },
  });
}

export function useInvites(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["invites", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<Invite[]>("invites")
        .select("*")
        .eq("status", "pending")
        .order("created_at", { ascending: false });
      return rows(data, error);
    },
  });
}

export function useTimeEntries(
  enabled = true,
  range?: { from: string; to: string },
  userId?: string | null,
) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["time_entries", range?.from ?? "all", range?.to ?? "all", userId ?? "all", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    retry: 2,
    retryDelay: defaultRetryDelay,
    queryFn: async () =>
      withSchemaCacheRetry(async () => {
        let query = db.from<TimeEntry[]>("time_entries").select("*");
        if (range) query = query.gte("work_date", range.from).lte("work_date", range.to);
        if (userId) query = query.eq("user_id", userId);
        return await query.order("work_date", { ascending: false });
      }),
  });
}

export function useTimeEntryAdditions(enabled = true, userId?: string | null) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["time_entry_additions", userId ?? "all", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    retry: 2,
    retryDelay: defaultRetryDelay,
    queryFn: async () =>
      withSchemaCacheRetry(async () => {
        let query = db.from<TimeEntryAddition[]>("time_entry_additions").select("*");
        if (userId) {
          const own = await db.from<{ id: string }[]>("time_entries").select("id").eq("user_id", userId);
          if (own.error) return { data: null, error: own.error };
          const ids = (own.data ?? []).map((e) => e.id);
          if (!ids.length) return { data: [], error: null };
          query = query.in("entry_id", ids);
        }
        return await query.order("created_at", { ascending: true });
      }),
  });
}

export function useQuotes(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["quotes", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    staleTime: CORE_STALE_TIME,
    gcTime: CORE_GC_TIME,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db.from<Quote[]>("quotes").select("*").order("created_at", { ascending: false });
      return rows(data, error);
    },
  });
}

export function useQuote(id: string | undefined, enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["quote", id, uid],
    enabled: enabled && Boolean(uid && id),
    placeholderData: keepPreviousData,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db.from<Quote[]>("quotes").select("*").eq("id", id).limit(1);
      if (error) throw new Error(error.message);
      return data?.[0] ?? null;
    },
  });
}

export function useQuoteSections(quoteId: string | undefined, enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["quote_sections", quoteId, uid],
    enabled: enabled && Boolean(uid && quoteId),
    placeholderData: keepPreviousData,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<QuoteSection[]>("quote_sections")
        .select("*")
        .eq("quote_id", quoteId)
        .order("sort_order", { ascending: true });
      return rows(data, error);
    },
  });
}

export function useQuoteItems(quoteId: string | undefined, enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["quote_items", quoteId, uid],
    enabled: enabled && Boolean(uid && quoteId),
    placeholderData: keepPreviousData,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<QuoteItem[]>("quote_items")
        .select("*")
        .eq("quote_id", quoteId)
        .order("sort_order", { ascending: true });
      return rows(data, error);
    },
  });
}

export function useQuoteVersions(quoteId: string | undefined, enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["quote_versions", quoteId, uid],
    enabled: enabled && Boolean(uid && quoteId),
    placeholderData: keepPreviousData,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<QuoteVersion[]>("quote_versions")
        .select("*")
        .eq("quote_id", quoteId)
        .order("version_number", { ascending: false });
      return rows(data, error);
    },
  });
}

export function useAllQuoteItems(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["quote_items_all", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db.from<QuoteItem[]>("quote_items").select("*");
      return rows(data, error);
    },
  });
}

export function usePriceCatalog(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["price_catalog", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    staleTime: CORE_STALE_TIME,
    gcTime: CORE_GC_TIME,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<PriceCatalogItem[]>("price_catalog")
        .select("*")
        .eq("is_active", true)
        .order("section", { ascending: true })
        .order("name", { ascending: true });
      return rows(data, error);
    },
  });
}

export function useCompanySettings(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["company_settings", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    staleTime: CORE_STALE_TIME,
    gcTime: CORE_GC_TIME,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<CompanySettings[]>("company_settings")
        .select("id, company_name, logo_url, tax_id, address, phone, email, default_vat_rate, default_terms, default_terms_text, default_notes, quote_number_prefix, paperless_environment, paperless_base_url, paperless_auth_style, paperless_document_path, backup_drive_enabled, backup_drive_url, backup_drive_folder, updated_at")
        .eq("id", 1)
        .limit(1);
      if (error) throw new Error(error.message);
      return data?.[0] ?? null;
    },
  });
}

export function usePaperlessDocuments(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["paperless_documents", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<PaperlessDocument[]>("paperless_documents")
        .select("*")
        .order("created_at", { ascending: false });
      return rows(data, error);
    },
  });
}

export function useQuoteImages(quoteId: string | undefined, enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["quote_images", quoteId, uid],
    enabled: enabled && Boolean(uid && quoteId),
    placeholderData: keepPreviousData,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<QuoteImage[]>("quote_images")
        .select("*")
        .eq("quote_id", quoteId)
        .order("position", { ascending: true });
      return rows(data, error);
    },
  });
}

export function useEventDays(eventId?: string | null, enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["event_days", eventId ?? "all", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    staleTime: CORE_STALE_TIME,
    gcTime: CORE_GC_TIME,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      let query = db
        .from<EventDay[]>("event_days")
        .select("*")
        .order("day_date", { ascending: true });
      if (eventId) query = query.eq("event_id", eventId);
      const { data, error } = await query;
      return rows(data, error);
    },
  });
}

export function useEventDayCrew(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["event_day_crew", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    staleTime: CORE_STALE_TIME,
    gcTime: CORE_GC_TIME,
    retry: DEFAULT_RETRY_COUNT,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<EventDayCrew[]>("event_day_crew")
        .select("*")
        .order("created_at", { ascending: true });
      return rows(data, error);
    },
  });
}

export type EventDayCrewName = { name: string; role: string | null };

export function useEventDayCrewNames(eventId: string | undefined, enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["event_day_crew_names", eventId, uid],
    enabled: enabled && Boolean(uid && eventId),
    placeholderData: keepPreviousData,
    retry: 1,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db.rpc<Record<string, EventDayCrewName[]>>("event_day_crew_names", {
        p_event: eventId,
      });
      if (error) return {};
      return data ?? {};
    },
  });
}

export type PasswordResetRow = {
  id: string;
  admin_id: string | null;
  target_user_id: string | null;
  target_email: string | null;
  method: string;
  created_at: string;
};

export function usePasswordResets(enabled = true) {
  const uid = useLiveSyncBinding();
  return useQuery({
    queryKey: ["password_resets", uid],
    enabled: enabled && Boolean(uid),
    placeholderData: keepPreviousData,
    retry: 1,
    retryDelay: defaultRetryDelay,
    queryFn: async () => {
      const { data, error } = await db
        .from<PasswordResetRow[]>("password_resets")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(20);
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
}
// END OF FILE - src/hooks/use-data.ts
