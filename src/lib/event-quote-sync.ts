import { db } from "@/integrations/neon/client";
import type { QuoteEventDetailsSyncPayload } from "@/types/event-quote-transfer";
import { resolveEventDescriptionFromType, syncQuoteDetailsToEventAndDispatch } from "@/lib/event-quote-sync";
function normalizeTimeValue(val: string | null | undefined): string | null {
  const clean = String(val ?? "").trim();
  if (!clean) return null;
  return clean.slice(0, 5);
}

function normalizeTextValue(val: string | null | undefined): string | null {
  const clean = String(val ?? "").trim();
  return clean || null;
}

export function resolveEventDescriptionFromType(params: {
  eventType?: string | null;
  currentValue?: string | null;
  manuallyEdited: boolean;
}): string {
  const trimmedCurrent = String(params.currentValue ?? "").trim();
  if (params.manuallyEdited) return trimmedCurrent;
  const trimmedType = String(params.eventType ?? "").trim();
  return trimmedType || trimmedCurrent;
}

export async function syncQuoteDetailsToEventAndDispatch(
  payload: QuoteEventDetailsSyncPayload,
): Promise<{ ok: boolean; error?: string }> {
  if (!payload.eventId) return { ok: true };

  const startTime = normalizeTimeValue(payload.startTime);
  const endTime = normalizeTimeValue(payload.endTime);
  const warehouseTime = normalizeTimeValue(payload.warehouseTime);
  const readyTime = normalizeTimeValue(payload.readyTime);
  const venue = normalizeTextValue(payload.venue);
  const address = normalizeTextValue(payload.address);
  const status = normalizeTextValue(payload.status);
  const eventDescription = String(payload.eventDescription ?? "").trim();
  const guestsCount =
    payload.guestsCount == null || Number.isNaN(Number(payload.guestsCount))
      ? null
      : Math.max(0, Math.round(Number(payload.guestsCount)));

  const eventPatch: Record<string, unknown> = {
    start_time: startTime,
    end_time: endTime,
    warehouse_time: warehouseTime,
    ready_time: readyTime,
    venue,
    address,
    guests_count: guestsCount,
  };
  if (eventDescription) eventPatch.title = eventDescription;
  if (status) eventPatch.status = status;

  const { error: eventErr } = await db
    .from("events")
    .update(eventPatch)
    .eq("id", payload.eventId);

  if (eventErr) {
    return { ok: false, error: eventErr.message || "עדכון פרטי האירוע נכשל" };
  }

  const { error: taskErr } = await db
    .from("dispatch_tasks")
    .update({
      start_time: startTime,
      end_time: endTime,
      warehouse_time: warehouseTime,
    })
    .eq("event_id", payload.eventId);

  if (taskErr) {
    return { ok: false, error: taskErr.message || "סנכרון הזמנים ללוח התפעול נכשל" };
  }

  return { ok: true };
}
