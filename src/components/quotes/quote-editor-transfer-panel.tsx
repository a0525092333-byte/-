import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Select } from "@/components/ui/controls";
import { resolveEventDescriptionFromType, syncQuoteDetailsToEventAndDispatch } from "@/lib/event-quote-sync";
import type { EventTransferredDetails } from "@/types/event-quote-transfer";

const EVENT_STATUS_OPTIONS = [
  "טיוטה",
  "ממתין לסגירה",
  "נסגר",
  "בוטל",
] as const;

export function QuoteEditorTransferPanel({
  eventId,
  quoteId,
  initialValue,
  onChange,
  onSynced,
}: {
  eventId?: string | null;
  quoteId?: string | null;
  initialValue: EventTransferredDetails;
  onChange: (next: EventTransferredDetails) => void;
  onSynced?: () => void;
}) {
  const [state, setState] = useState<EventTransferredDetails>(initialValue);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const nextDescription = resolveEventDescriptionFromType(
      initialValue.eventType,
      initialValue.eventDescription,
      initialValue.descriptionManuallyEdited,
    );
    const merged: EventTransferredDetails = {
      ...initialValue,
      eventDescription: nextDescription,
    };
    setState(merged);
  }, [
    initialValue.eventType,
    initialValue.eventDescription,
    initialValue.descriptionManuallyEdited,
    initialValue.startTime,
    initialValue.endTime,
    initialValue.warehouseTime,
    initialValue.readyTime,
    initialValue.venue,
    initialValue.address,
    initialValue.status,
    initialValue.guestsCount,
  ]);

  function updateField<K extends keyof EventTransferredDetails>(key: K, value: EventTransferredDetails[K]) {
    const next: EventTransferredDetails = { ...state, [key]: value };
    setState(next);
    onChange(next);
  }

  function handleDescriptionChange(value: string) {
    const next: EventTransferredDetails = {
      ...state,
      eventDescription: value,
      descriptionManuallyEdited: true,
    };
    setState(next);
    onChange(next);
  }

  function handleResetDescriptionToEventType() {
    const next: EventTransferredDetails = {
      ...state,
      eventDescription: state.eventType || "",
      descriptionManuallyEdited: false,
    };
    setState(next);
    onChange(next);
  }

  async function handleSyncNow() {
    if (!eventId || !quoteId) {
      toast.info("הפרטים יסונכרנו אוטומטית בעת שמירת הצעת המחיר");
      return;
    }
    setSaving(true);
    const res = await syncQuoteDetailsToEventAndDispatch({
      eventId,
      quoteId,
      eventDescription: state.eventDescription,
      startTime: state.startTime,
      endTime: state.endTime,
      warehouseTime: state.warehouseTime,
      readyTime: state.readyTime,
      venue: state.venue,
      address: state.address,
      status: state.status,
      guestsCount: state.guestsCount,
    });
    setSaving(false);
    if (!res.ok) {
      toast.error(res.error || "סנכרון פרטי האירוע נכשל");
      return;
    }
    toast.success("הפרטים והזמנים סונכרנו לאירוע וללוח התפעול");
    onSynced?.();
  }

  return (
    <div className="space-y-4 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2.5">
        <div>
          <h3 className="text-sm font-extrabold text-foreground">פרטים נוספים, מיקום וזמני אירוע</h3>
          <p className="text-xs text-muted-foreground">
            שעות ההתחלה והסיום מסונכרנות מול לוח התפעול והשיבוץ
          </p>
        </div>
        {eventId && quoteId ? (
          <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => void handleSyncNow()}>
            {saving ? "מסנכרן…" : "סנכרן זמנים ללוח תפעול"}
          </Button>
        ) : null}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="תיאור הארוע" htmlFor="quote-event-description">
          <div className="space-y-1">
            <Input
              id="quote-event-description"
              value={state.eventDescription}
              onChange={(e) => handleDescriptionChange(e.target.value)}
              placeholder={state.eventType || "הזן תיאור אירוע"}
              className="h-9"
            />
            {state.descriptionManuallyEdited && state.eventType ? (
              <button
                type="button"
                onClick={handleResetDescriptionToEventType}
                className="text-[11px] font-bold text-indigo-700 hover:underline"
              >
                החזר לסוג האירוע ({state.eventType})
              </button>
            ) : null}
          </div>
        </Field>

        <Field label="סטטוס" htmlFor="quote-event-status">
          <Select
            id="quote-event-status"
            value={state.status ?? ""}
            onChange={(e) => updateField("status", e.target.value || null)}
          >
            <option value="">— בחר סטטוס —</option>
            {EVENT_STATUS_OPTIONS.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="שעת התחלה" htmlFor="quote-start-time">
          <Input
            id="quote-start-time"
            type="time"
            value={state.startTime ?? ""}
            onChange={(e) => updateField("startTime", e.target.value || null)}
            className="h-9"
          />
        </Field>
        <Field label="שעת סיום" htmlFor="quote-end-time">
          <Input
            id="quote-end-time"
            type="time"
            value={state.endTime ?? ""}
            onChange={(e) => updateField("endTime", e.target.value || null)}
            className="h-9"
          />
        </Field>
        <Field label="שעת הגעה למחסן" htmlFor="quote-warehouse-time">
          <Input
            id="quote-warehouse-time"
            type="time"
            value={state.warehouseTime ?? ""}
            onChange={(e) => updateField("warehouseTime", e.target.value || null)}
            className="h-9"
          />
        </Field>
        <Field label="שעת מוכנות האירוע" htmlFor="quote-ready-time">
          <Input
            id="quote-ready-time"
            type="time"
            value={state.readyTime ?? ""}
            onChange={(e) => updateField("readyTime", e.target.value || null)}
            className="h-9"
          />
        </Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="מיקום" htmlFor="quote-venue">
          <Input
            id="quote-venue"
            value={state.venue ?? ""}
            onChange={(e) => updateField("venue", e.target.value || null)}
            placeholder="שם אולם / מתחם"
            className="h-9"
          />
        </Field>
        <Field label="כתובת" htmlFor="quote-address">
          <Input
            id="quote-address"
            value={state.address ?? ""}
            onChange={(e) => updateField("address", e.target.value || null)}
            placeholder="רחוב ומספר"
            className="h-9"
          />
        </Field>
        <Field label="מספר משתתפים" htmlFor="quote-guests-count">
          <Input
            id="quote-guests-count"
            type="number"
            min="0"
            value={state.guestsCount ?? ""}
            onChange={(e) => {
              const raw = e.target.value;
              updateField("guestsCount", raw === "" ? null : Math.max(0, Number(raw) || 0));
            }}
            placeholder="0"
            className="h-9"
          />
        </Field>
      </div>
    </div>
  );
}
