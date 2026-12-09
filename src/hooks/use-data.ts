import { keepPreviousData, QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { db } from "@/integrations/neon/client";
import { currentUser, subscribe } from "@/integrations/neon/auth";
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
  let lastKnownUserId: string | null = currentUser()?.id ?? null;

  subscribe(() => {
    const nextId = currentUser()?.id ?? null;
    if (lastKnownUserId && nextId !== lastKnownUserId) {
      qc.clear();
    }
    lastKnownUserId = nextId;
  });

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

function useLiveSyncBinding() {
  const qc = useQueryClient();
  ensureLiveQuerySync(qc);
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["events"],
    enabled,
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["events", "with-budget"],
    enabled,
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["events", "range", startDate, endDate],
    enabled: enabled && Boolean(startDate && endDate),
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["clients"],
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["meetings"],
    enabled,
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["finance_entries"],
    enabled,
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["crew_members"],
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["crew_documents", crewMemberId ?? "all"],
    enabled,
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["shifts"],
    enabled,
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["event_crew_sheet", eventId],
    enabled: enabled && Boolean(eventId),
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error } = await db.rpc<EventCrewSheetData>("event_crew_sheet", { p_event: eventId });
      if (error) throw new Error(error.message);
      return data ?? { items: [], crew: [] };
    },
  });
}

export function useEquipment(enabled = true) {
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["equipment_items"],
    enabled,
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["equipment_assignments"],
    enabled,
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["documents"],
    enabled,
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["profiles"],
    enabled,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error } = await db.from<Profile[]>("profiles").select("*").order("full_name", { ascending: true });
      return rows(data, error);
    },
  });
}

export function useAllPermissions(enabled = true) {
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["all_permissions"],
    enabled,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error } = await db.from<UserPermission[]>("user_permissions").select("*");
      return rows(data, error);
    },
  });
}

export function useInvites(enabled = true) {
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["invites"],
    enabled,
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["time_entries", range?.from ?? "all", range?.to ?? "all", userId ?? "all"],
    enabled,
    placeholderData: keepPreviousData,
    retry: 1,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["time_entry_additions", userId ?? "all"],
    enabled,
    placeholderData: keepPreviousData,
    retry: 1,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["quotes"],
    enabled,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error } = await db.from<Quote[]>("quotes").select("*").order("created_at", { ascending: false });
      return rows(data, error);
    },
  });
}

export function useQuote(id: string | undefined, enabled = true) {
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["quote", id],
    enabled: enabled && !!id,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error } = await db.from<Quote[]>("quotes").select("*").eq("id", id).limit(1);
      if (error) throw new Error(error.message);
      return data?.[0] ?? null;
    },
  });
}

export function useQuoteSections(quoteId: string | undefined, enabled = true) {
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["quote_sections", quoteId],
    enabled: enabled && !!quoteId,
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["quote_items", quoteId],
    enabled: enabled && !!quoteId,
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["quote_versions", quoteId],
    enabled: enabled && !!quoteId,
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["quote_items_all"],
    enabled,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error } = await db.from<QuoteItem[]>("quote_items").select("*");
      return rows(data, error);
    },
  });
}

export function usePriceCatalog(enabled = true) {
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["price_catalog"],
    enabled,
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["company_settings"],
    enabled,
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["paperless_documents"],
    enabled,
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["quote_images", quoteId],
    enabled: enabled && !!quoteId,
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["event_days", eventId ?? "all"],
    enabled,
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["event_day_crew"],
    enabled,
    placeholderData: keepPreviousData,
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["event_day_crew_names", eventId],
    enabled: enabled && Boolean(eventId),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: 0,
    queryFn: async () => {
      if (!eventId) return {};
      const daysRes = await db
        .from<EventDay[]>("event_days")
        .select("id, day_date")
        .eq("event_id", eventId);
      if (daysRes.error || !daysRes.data?.length) return {};
      const dayIds = daysRes.data.map((d) => d.id);
      const [dcRes, cmRes] = await Promise.all([
        db.from<EventDayCrew[]>("event_day_crew").select("*").in("event_day_id", dayIds),
        db.from<CrewMember[]>("crew_members").select("id, full_name, role_title, crew_roles"),
      ]);
      if (dcRes.error || !dcRes.data?.length) return {};
      const memberMap = new Map((cmRes.data ?? []).map((m) => [m.id, m]));
      const out: Record<string, EventDayCrewName[]> = {};
      for (const d of daysRes.data) {
        const list: EventDayCrewName[] = [];
        for (const row of dcRes.data) {
          if (row.event_day_id !== d.id) continue;
          const m = memberMap.get(row.crew_member_id);
          if (!m) continue;
          const role =
            row.role_text?.trim() ||
            (Array.isArray(m.crew_roles) && m.crew_roles.length ? m.crew_roles.join(", ") : null) ||
            m.role_title ||
            null;
          list.push({ name: m.full_name, role });
        }
        if (list.length) {
          out[d.id] = list;
          if (d.day_date) out[String(d.day_date).slice(0, 10)] = list;
        }
      }
      return out;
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
  useLiveSyncBinding();
  return useQuery({
    queryKey: ["password_resets"],
    enabled,
    placeholderData: keepPreviousData,
    retry: 0,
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
