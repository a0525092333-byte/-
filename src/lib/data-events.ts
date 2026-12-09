export type DataScope =
  | "events"
  | "office"
  | "crew"
  | "clients"
  | "quotes"
  | "equipment"
  | "attendance"
  | "finance"
  | "meetings"
  | "documents"
  | "catalog"
  | "users"
  | "all";

const DATA_ONLY_SCOPES: DataScope[] = [
  "events",
  "office",
  "crew",
  "clients",
  "quotes",
  "equipment",
  "attendance",
  "finance",
  "meetings",
  "documents",
  "catalog",
];

const CHANNEL = "nes-data";
const DATA_EVENT = "nes:data-changed";
const EDITING_EVENT = "nes:editing-changed";
const LIVE_STATUS_EVENT = "nes:live-status";

const TAB_ID =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `tab-${Math.random().toString(36).slice(2)}`;

const editing = new Set<string>();
let liveConnected = false;
let lastSeenSeq = 0;
let sseStarted = false;
let notifyTimer: ReturnType<typeof setTimeout> | null = null;
let localEmitTimer: ReturnType<typeof setTimeout> | null = null;
const pendingLocalScopes = new Set<DataScope>();
const pendingRemoteScopes = new Set<DataScope>();

function emitLocalDebounced(scopes: DataScope[]) {
  if (typeof window === "undefined") return;
  const normalized = scopes.includes("all") ? DATA_ONLY_SCOPES : scopes;
  for (const s of normalized) pendingLocalScopes.add(s);
  if (localEmitTimer) return;
  localEmitTimer = setTimeout(() => {
    localEmitTimer = null;
    const batch = Array.from(pendingLocalScopes);
    pendingLocalScopes.clear();
    if (!batch.length) return;
    try {
      window.dispatchEvent(new CustomEvent(DATA_EVENT, { detail: { scopes: batch } }));
    } catch {
      /* window unavailable */
    }
  }, 180);
}

function setLiveConnected(next: boolean) {
  if (liveConnected === next) return;
  liveConnected = next;
  try {
    window.dispatchEvent(new CustomEvent(LIVE_STATUS_EVENT, { detail: { connected: next } }));
  } catch {
    /* ignore */
  }
}

export function isLiveSyncConnected(): boolean {
  return liveConnected;
}

export function subscribeLiveStatus(handler: (connected: boolean) => void): () => void {
  ensureServerLiveStream();
  const onStatus = (e: Event) => {
    const detail = (e as CustomEvent<{ connected?: boolean }>).detail;
    handler(Boolean(detail?.connected));
  };
  if (typeof window !== "undefined") {
    window.addEventListener(LIVE_STATUS_EVENT, onStatus);
  }
  return () => {
    if (typeof window !== "undefined") {
      window.removeEventListener(LIVE_STATUS_EVENT, onStatus);
    }
  };
}

function scheduleRemoteBroadcast(scopes: DataScope[]) {
  if (typeof window === "undefined") return;
  for (const s of scopes) pendingRemoteScopes.add(s);
  if (notifyTimer) return;
  notifyTimer = setTimeout(() => {
    notifyTimer = null;
    const batch = Array.from(pendingRemoteScopes);
    pendingRemoteScopes.clear();
    fetch("/api/live-sync/notify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ scopes: batch, senderId: TAB_ID }),
    }).catch(() => {});
  }, 150);
}

function ensureServerLiveStream() {
  if (sseStarted || typeof window === "undefined" || typeof EventSource === "undefined") return;
  sseStarted = true;

  let es: EventSource | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = () => {
    try {
      es = new EventSource("/api/live-sync/stream");
      es.onopen = () => {
        setLiveConnected(true);
      };
      es.onmessage = (ev) => {
        setLiveConnected(true);
        try {
          const data = JSON.parse(ev.data || "{}");
          if (typeof data.seq === "number") {
            if (data.type === "hello") {
              if (lastSeenSeq === 0) {
                lastSeenSeq = data.seq;
              } else if (data.seq !== lastSeenSeq) {
                lastSeenSeq = data.seq;
                emitLocalDebounced(DATA_ONLY_SCOPES);
              }
              return;
            }
            if (data.seq <= lastSeenSeq) return;
            lastSeenSeq = data.seq;
          }
          if (data.senderId && data.senderId === TAB_ID) return;
          const scopes: DataScope[] =
            Array.isArray(data.scopes) && data.scopes.length ? data.scopes : DATA_ONLY_SCOPES;
          emitLocalDebounced(scopes);
        } catch {
          /* ignore malformed frame */
        }
      };
      es.onerror = () => {
        setLiveConnected(false);
        try {
          es?.close();
        } catch {
          /* ignore */
        }
        es = null;
        if (!reconnectTimer) {
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connect();
          }, 5000);
        }
      };
    } catch {
      setLiveConnected(false);
    }
  };

  connect();

  setInterval(async () => {
    if (liveConnected) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    try {
      const res = await fetch("/api/live-sync/state", { cache: "no-store", credentials: "include" });
      if (!res.ok) return;
      const data = await res.json();
      if (typeof data?.seq === "number") {
        if (lastSeenSeq === 0) {
          lastSeenSeq = data.seq;
        } else if (data.seq > lastSeenSeq) {
          lastSeenSeq = data.seq;
          if (data.senderId !== TAB_ID) {
            emitLocalDebounced(Array.isArray(data.scopes) && data.scopes.length ? data.scopes : DATA_ONLY_SCOPES);
          }
        }
      }
    } catch {
      /* ignore */
    }
  }, 45_000);
}

export function notifyDataChanged(scope: DataScope | DataScope[] = "all") {
  const scopes = Array.isArray(scope) ? scope : [scope];
  emitLocalDebounced(scopes);
  try {
    const channel = new BroadcastChannel(CHANNEL);
    channel.postMessage({ scopes, senderId: TAB_ID });
    channel.close();
  } catch {
    /* BroadcastChannel unavailable */
  }
  scheduleRemoteBroadcast(scopes);
}

export function subscribeDataChanged(handler: (scopes: DataScope[]) => void): () => void {
  ensureServerLiveStream();
  const onLocal = (event: Event) => {
    const detail = (event as CustomEvent<{ scopes?: DataScope[] }>).detail;
    handler(detail?.scopes?.length ? detail.scopes : DATA_ONLY_SCOPES);
  };
  window.addEventListener(DATA_EVENT, onLocal);
  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (event: MessageEvent<{ scopes?: DataScope[]; senderId?: string }>) => {
      if (event.data?.senderId === TAB_ID) return;
      handler(event.data?.scopes?.length ? event.data.scopes : DATA_ONLY_SCOPES);
    };
  } catch {
    channel = null;
  }
  return () => {
    window.removeEventListener(DATA_EVENT, onLocal);
    channel?.close();
  };
}

export function setEditingActive(id: string, active: boolean) {
  if (active) editing.add(id);
  else editing.delete(id);
  try {
    window.dispatchEvent(new CustomEvent(EDITING_EVENT, { detail: { active: editing.size > 0 } }));
  } catch {
    /* window unavailable */
  }
}

export function isEditingActive(): boolean {
  return editing.size > 0;
}

export function subscribeEditing(handler: (active: boolean) => void): () => void {
  const onLocal = (event: Event) => {
    const detail = (event as CustomEvent<{ active?: boolean }>).detail;
    handler(Boolean(detail?.active));
  };
  window.addEventListener(EDITING_EVENT, onLocal);
  return () => window.removeEventListener(EDITING_EVENT, onLocal);
}

export function scopeForTable(table: string): DataScope {
  if (
    table === "dispatch_tasks" ||
    table === "dispatch_task_crew" ||
    table === "crew_unavailability" ||
    table === "company_vehicles" ||
    table === "event_equipment_changes" ||
    table === "event_field_photos"
  ) {
    return "office";
  }
  if (table === "events" || table === "event_days" || table === "event_day_crew") return "events";
  if (table === "shifts" || table === "crew_members" || table === "crew_documents") return "crew";
  if (table === "clients" || table === "client_contacts") return "clients";
  if (
    table === "quotes" ||
    table === "quote_items" ||
    table === "quote_sections" ||
    table === "quote_versions" ||
    table === "quote_images" ||
    table === "technical_specs"
  ) {
    return "quotes";
  }
  if (table === "equipment_items" || table === "equipment_assignments") return "equipment";
  if (table === "time_entries" || table === "time_entry_additions") return "attendance";
  if (table === "finance_entries" || table === "paperless_documents" || table === "event_accounting_references") {
    return "finance";
  }
  if (table === "meetings") return "meetings";
  if (table === "documents") return "documents";
  if (table === "price_catalog") return "catalog";
  if (table === "profiles" || table === "user_permissions" || table === "invites" || table === "user_documents") {
    return "users";
  }
  return "all";
}
// END OF FILE - src/lib/data-events.ts
