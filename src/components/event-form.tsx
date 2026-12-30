import { useState } from "react";
import { toast } from "sonner";
import { db } from "@/integrations/neon/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Select } from "@/components/ui/controls";
import { Dialog } from "@/components/ui/overlay";
import { todayISO } from "@/lib/format";
import type { Client, EventRow, Profile } from "@/lib/types";

type EventFormProps = {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  event: EventRow | null;
  defaultDate?: string;
  clients: Client[];
  profiles: Profile[];
  currentProfile?: Profile | null;
  isAdmin?: boolean;
  canEditStatus?: boolean;
  onSaved: (savedEvent?: { id: string; event_type: string }) => void;
};

const EVENT_TYPE_OPTIONS = [
  "כנס חברה",
  "השקה / תערוכה",
  "אירוע פרטי / חתונה",
  "הופעה / פסטיבל",
  "הפקת שטח / עירייה",
  "אחר",
] as const;

export function EventForm({
  open,
  onOpenChange,
  event,
  defaultDate,
  clients,
  onSaved,
}: EventFormProps) {
  const [title, setTitle] = useState(event?.title ?? "");
  const [eventType, setEventType] = useState(
    (event as (EventRow & { event_type?: string | null }) | null)?.event_type ?? EVENT_TYPE_OPTIONS[0],
  );
  const [clientId, setClientId] = useState(event?.client_id ?? "");
  const [startDate, setStartDate] = useState(event?.start_date ?? event?.event_date ?? defaultDate ?? todayISO());
  const [endDate, setEndDate] = useState(event?.end_date ?? event?.event_date ?? defaultDate ?? todayISO());
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    if (!title.trim() && !eventType.trim()) {
      toast.error("נא להזין שם אירוע או לבחור סוג אירוע");
      return;
    }
    setSaving(true);
    const id = event?.id ?? crypto.randomUUID();
    const payload = {
      id,
      title: title.trim() || eventType,
      event_type: eventType,
      client_id: clientId || null,
      event_date: startDate,
      start_date: startDate,
      end_date: endDate && endDate >= startDate ? endDate : startDate,
    };

    const { error } = await db.from("events").upsert(payload);
    setSaving(false);
    if (error) {
      toast.error("לא הצלחנו לשמור את האירוע");
      return;
    }
    toast.success(event ? "האירוע עודכן" : "האירוע נוצר");
    onSaved({ id, event_type: eventType });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!saving) onOpenChange(v);
      }}
      title={event ? "עריכת אירוע" : "אירוע חדש"}
      description="שעות, מיקום, כתובת, סטטוס, משתתפים ותקציב מנוהלים בכרטיסיית הצעת המחיר"
      size="md"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            ביטול
          </Button>
          <Button type="button" disabled={saving} onClick={() => void handleSave()}>
            {saving ? "שומר…" : "שמירה"}
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <Field label="שם אירוע *" htmlFor="ev-title">
          <Input id="ev-title" value={title} onChange={(e) => setTitle(e.target.value)} className="h-9" />
        </Field>

        <Field label="סוג אירוע" htmlFor="ev-type">
          <Select id="ev-type" value={eventType} onChange={(e) => setEventType(e.target.value)}>
            {EVENT_TYPE_OPTIONS.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </Select>
        </Field>

        <Field label="לקוח" htmlFor="ev-client">
          <Select id="ev-client" value={clientId} onChange={(e) => setClientId(e.target.value)}>
            <option value="">— ללא לקוח —</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>

        <div className="grid grid-cols-2 gap-2.5">
          <Field label="תאריך התחלה" htmlFor="ev-start-date">
            <Input
              id="ev-start-date"
              type="date"
              value={startDate}
              onChange={(e) => {
                const next = e.target.value;
                setStartDate(next);
                if (endDate < next) setEndDate(next);
              }}
              className="h-9"
            />
          </Field>
          <Field label="תאריך סיום" htmlFor="ev-end-date">
            <Input
              id="ev-end-date"
              type="date"
              min={startDate}
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="h-9"
            />
          </Field>
        </div>
      </div>
    </Dialog>
  );
}
