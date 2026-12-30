import { db } from "@/integrations/neon/client";

export type QuoteEventSyncInput = {
  eventId: string | null | undefined;
  quoteId?: string | null;
  eventDescription: string;
  startTime: string | null | undefined;
  endTime: string | null | undefined;
  warehouseTime: string | null | undefined;
  readyTime: string | null | undefined;
  venue: string | null | undefined;
  address: string | null | undefined;
  status: string | null | undefined;
  guestsCount: number | null | undefined;
};

function normTime(v: string | null | undefined): string | null {
  const s = String(v ?? "").trim();
  return s ? s.slice(0, 5) : null;
}

function normText(v: string | null | undefined): string | null {
  const s = String(v ?? "").trim();
  return s || null;
}

export function resolveEventDescriptionFromType(params: {
  eventType?: string | null;
  currentValue?: string | null;
  manuallyEdited: boolean;
}): string {
  const current = String(params.currentValue ?? "").trim();
  if (params.manuallyEdited) return current;
  const eventType = String(params.eventType ?? "").trim();
  return eventType || current;
}

export async function syncQuoteDetailsToEventAndDispatch(
  input: QuoteEventSyncInput,
): Promise<{ ok: boolean; error?: string }> {
  if (!input.eventId) return { ok: true };

  const startTime = normTime(input.startTime);
  const endTime = normTime(input.endTime);
  const warehouseTime = normTime(input.warehouseTime);
  const readyTime = normTime(input.readyTime);
  const venue = normText(input.venue);
  const address = normText(input.address);
  const status = normText(input.status);
  const description = String(input.eventDescription ?? "").trim();
  const guestsCount =
    input.guestsCount == null || (input.guestsCount as unknown) === ""
      ? null
      : Math.max(0, Math.round(Number(input.guestsCount) || 0));

  const eventPatch: Record<string, unknown> = {
    start_time: startTime,
    end_time: endTime,
    warehouse_time: warehouseTime,
    ready_time: readyTime,
    venue,
    address,
    guests_count: guestsCount,
  };
  if (description) eventPatch.title = description;
  if (status) eventPatch.status = status;

  const { error: evErr } = await db
    .from("events")
    .update(eventPatch)
    .eq("id", input.eventId);

  if (evErr) {
    return { ok: false, error: evErr.message || "עדכון פרטי האירוע נכשל" };
  }

  const { error: taskErr } = await db
    .from("dispatch_tasks")
    .update({
      start_time: startTime,
      end_time: endTime,
      warehouse_time: warehouseTime,
    })
    .eq("event_id", input.eventId);

  if (taskErr) {
    return { ok: false, error: taskErr.message || "סנכרון הזמנים ללוח התפעול נכשל" };
  }

  return { ok: true };
}
