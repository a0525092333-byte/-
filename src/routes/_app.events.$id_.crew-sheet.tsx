import { Fragment, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight, Camera, PackagePlus, Paperclip, PhoneOff, Printer, Truck, X } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/hooks/use-session";
import { useCompanySettings } from "@/hooks/use-data";
import { db } from "@/integrations/neon/client";
import { subscribeDataChanged } from "@/lib/data-events";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/overlay";
import { ErrorState, LtrText, NoAccess, PageSkeleton } from "@/components/shared";
import { dateLong, dateShort, num, sameDisplayName, timeShort, weekdayShort } from "@/lib/format";
import {
  CHANGE_STATUS_META,
  CHANGE_TYPE_META,
  compressFieldPhoto,
  fetchEventReport,
  type EventReport,
  type EventReportImage,
} from "@/lib/event-report";
import { EquipmentChangeDialog } from "@/components/office/office-window";
import {
  TechnicalSpecsAlertBanner,
  TechnicalSpecsManager,
  useEventTechnicalSpecs,
} from "@/components/specs/technical-specs";
import { isMultiDayEvent } from "@/lib/events";
import type { EventEquipmentChange, EventFieldPhoto } from "@/lib/types";

export const Route = createFileRoute("/_app/events/$id_/crew-sheet")({ component: EventReportPage });

type DispatchReportCrewItem = {
  member_id: string;
  name: string;
  phone?: string | null;
  no_smartphone?: boolean;
  role: string | null;
  ride?: string | null;
  personal_note?: string | null;
};

type DispatchReportTask = {
  id: string;
  task_date: string;
  task_type: string;
  task_type_label: string;
  sub_location: string | null;
  title_override: string | null;
  warehouse_time: string | null;
  start_time: string | null;
  end_time: string | null;
  vehicles: string[];
  equipment_notes: string | null;
  ops_notes: string | null;
  crew: DispatchReportCrewItem[];
};

type ExtendedEventReport = EventReport & {
  images?: EventReportImage[];
  dispatch_tasks?: DispatchReportTask[];
  crew: Array<{
    name: string;
    role: string | null;
    phone?: string | null;
    no_smartphone?: boolean;
  }>;
};

function isSectionHeaderItem(name: string, quantity: number): boolean {
  if (quantity !== 0) return false;
  const clean = String(name || "").trim();
  if (!clean) return false;
  return clean.endsWith(":") || /^(אולם|חדר|זירה|מתחם|איזור|אזור)\b/.test(clean);
}

function EventReportPage() {
  const { id } = Route.useParams();
  const qc = useQueryClient();
  const { user, profile, can, isAdmin, isSuperAdmin } = useSession();
  const settingsQ = useCompanySettings(true);
  const [zoomImage, setZoomImage] = useState<EventReportImage | null>(null);
  const [specsDialogOpen, setSpecsDialogOpen] = useState(false);
  const [eqChangeOpen, setEqChangeOpen] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const photoInputRef = useRef<HTMLInputElement>(null);

  const reportQ = useQuery({
    queryKey: ["event_report", id],
    queryFn: async () => {
      const result = await fetchEventReport(id);
      if (!result.ok) {
        const error = new Error(result.message) as Error & { status?: number };
        error.status = result.status;
        throw error;
      }
      return result.report as ExtendedEventReport;
    },
    retry: 0,
  });

  useEffect(() => {
    return subscribeDataChanged((scopes) => {
      if (
        scopes.includes("all") ||
        scopes.includes("office") ||
        scopes.includes("events") ||
        scopes.includes("quotes") ||
        scopes.includes("crew")
      ) {
        void qc.invalidateQueries({ queryKey: ["event_report", id] });
        void qc.invalidateQueries({ queryKey: ["event_equipment_changes", id] });
        void qc.invalidateQueries({ queryKey: ["event_field_photos", id] });
      }
    });
  }, [id, qc]);

  const specsQ = useEventTechnicalSpecs(id, Boolean(user?.id));

  const eqChangesQ = useQuery({
    queryKey: ["event_equipment_changes", id],
    enabled: Boolean(user?.id),
    queryFn: async () => {
      const { data, error } = await db
        .from<EventEquipmentChange[]>("event_equipment_changes")
        .select("*")
        .eq("event_id", id)
        .order("created_at", { ascending: false });
      if (error) return [];
      return data ?? [];
    },
  });

  const fieldPhotosQ = useQuery({
    queryKey: ["event_field_photos", id],
    enabled: Boolean(user?.id),
    queryFn: async () => {
      const { data, error } = await db
        .from<EventFieldPhoto[]>("event_field_photos")
        .select("*")
        .eq("event_id", id)
        .order("created_at", { ascending: false });
      if (error) return [];
      return data ?? [];
    },
  });

  if (reportQ.isLoading) return <PageSkeleton />;
  if (reportQ.error) {
    const status = (reportQ.error as Error & { status?: number }).status;
    if (status === 401 || status === 403) return <NoAccess moduleLabel="דוח אירוע" />;
    return <ErrorState message={reportQ.error.message} onRetry={() => reportQ.refetch()} />;
  }
  const report = reportQ.data;
  if (!report) return <ErrorState message="דוח האירוע לא נמצא." onRetry={() => reportQ.refetch()} />;

  const event = report.event;
  const days = report.days ?? [];
  const dispatchTasks = report.dispatch_tasks ?? [];
  const sections = report.sections ?? [];
  const crew = report.crew ?? [];
  const images = report.images ?? [];
  const specs = specsQ.data ?? [];
  const eqChanges = eqChangesQ.data ?? [];
  const fieldPhotos = fieldPhotosQ.data ?? [];
  const settings = settingsQ.data;
  const canCreateQuote = can("quotes", "edit");
  const canOpenEventCard = isSuperAdmin || can("clients", "view") || can("quotes", "view") || can("finance", "view");
  const canManageSpecs =
    isSuperAdmin ||
    isAdmin ||
    can("quotes", "edit") ||
    can("clients", "edit") ||
    can("office", "edit");

  const multiDay = isMultiDayEvent(event, days);
  const scheduleDays = days.length
    ? days
    : [
        {
          day_date: event.event_date,
          warehouse_time: event.warehouse_time,
          ready_time: event.ready_time,
          start_time: event.start_time,
          end_time: event.end_time,
          notes: null,
          sort_order: 0,
          crew: [],
        },
      ];
  const itemCount = sections.reduce((total, section) => total + section.items.length, 0);

  async function handleFieldPhotoUpload(files: FileList | null) {
    if (!files?.length) return;
    setUploadingPhoto(true);
    try {
      for (const file of Array.from(files)) {
        const { dataUrl, mime } = await compressFieldPhoto(file);
        const { error } = await db.from("event_field_photos").insert({
          id: crypto.randomUUID(),
          event_id: id,
          data_url: dataUrl,
          mime,
          caption: null,
          uploaded_by: user?.id ?? null,
          uploaded_by_name: profile?.full_name ?? null,
        });
        if (error) throw new Error(error.message);
      }
      toast.success("תמונת השטח נשמרה בתיעוד האירוע");
      fieldPhotosQ.refetch();
    } catch {
      toast.error("העלאת התמונה נכשלה");
    } finally {
      setUploadingPhoto(false);
    }
  }

  let runningItemNumber = 0;

  return (
    <div>
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          void handleFieldPhotoUpload(e.target.files);
          e.target.value = "";
        }}
      />

      <div className="print-hidden mb-4 flex flex-wrap items-center justify-between gap-2">
        {canOpenEventCard ? (
          <Button asChild variant="outline">
            <Link to="/events/$id" params={{ id }}>
              <ArrowRight className="size-4" /> חזרה לאירוע
            </Link>
          </Button>
        ) : (
          <Button asChild variant="outline">
            <Link to="/calendar">
              <ArrowRight className="size-4" /> חזרה ליומן
            </Link>
          </Button>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {(canManageSpecs || specs.length > 0) ? (
            <Button
              type="button"
              variant={specs.length > 0 ? "default" : "outline"}
              size="sm"
              onClick={() => setSpecsDialogOpen(true)}
            >
              <Paperclip className="size-4" />
              מפרטים מצורפים ({specs.length})
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" onClick={() => setEqChangeOpen(true)}>
            <PackagePlus className="size-4 text-indigo-600" />
            שינוי ציוד בשטח (+/-)
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={uploadingPhoto}
            onClick={() => photoInputRef.current?.click()}
          >
            <Camera className="size-4 text-emerald-600" />
            {uploadingPhoto ? "מעלה…" : `צילום מהשטח${fieldPhotos.length ? ` (${fieldPhotos.length})` : ""}`}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => window.print()}>
            <Printer className="size-4" /> הדפסה / שמירה כ-PDF
          </Button>
        </div>
      </div>

      <div className="quote-document mx-auto max-w-[210mm] bg-white p-6 text-black shadow-sm sm:p-10 print:max-w-none print:p-0 print:shadow-none">
        <div className="border-b-2 border-black pb-3">
          <div className="flex justify-center">
            {settings?.logo_url ? (
              <img src={settings.logo_url} alt="" className="brand-logo-print-lg" />
            ) : (
              <img src="/brand/logo-print.png" alt="" className="brand-logo-print-lg" />
            )}
          </div>
          <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div className="text-start">
              <h1 className="text-xl font-bold">{settings?.company_name || "נס מולטימדיה"}</h1>
              <p className="mt-1 text-sm font-semibold">דוח אירוע ומפרט ביצוע</p>
            </div>
            <div className="text-start sm:text-end">
              <p className="text-lg font-bold">{event.title}</p>
              <p className="mt-1 text-sm">
                {multiDay && event.start_date && event.end_date
                  ? `${dateLong(event.start_date)} – ${dateLong(event.end_date)}`
                  : dateLong(event.event_date)}
              </p>
            </div>
          </div>
        </div>

        <TechnicalSpecsAlertBanner specs={specs} context="event-report" />

        <div className="mt-4 grid gap-3 rounded border border-gray-300 bg-gray-50/60 p-3 sm:grid-cols-2 print:bg-white">
          <div>
            <p className="text-xs font-semibold text-gray-600">מקום / אולם</p>
            <p className="text-sm font-bold">{event.venue || "—"}</p>
          </div>
          <div>
            <p className="text-xs font-semibold text-gray-600">כתובת האירוע (ניווט)</p>
            <p className="text-sm font-semibold">{event.address || "—"}</p>
          </div>
          {event.contact_name || event.contact_phone ? (
            <div>
              <p className="text-xs font-semibold text-gray-600">איש קשר בשטח</p>
              <p className="text-sm font-medium">
                {event.contact_name || "—"}
                {event.contact_phone ? (
                  <>
                    {" · "}
                    <span dir="ltr" className="font-semibold">{event.contact_phone}</span>
                  </>
                ) : null}
              </p>
            </div>
          ) : null}
          {event.client_name && !sameDisplayName(event.client_name, event.title) ? (
            <div>
              <p className="text-xs font-semibold text-gray-600">לקוח מזמין</p>
              <p className="text-sm">{event.client_name}</p>
            </div>
          ) : null}
          <div>
            <p className="text-xs font-semibold text-gray-600">סוג אירוע</p>
            <p className="text-sm">{event.event_type || "—"}</p>
          </div>
          {event.guest_count ? (
            <div>
              <p className="text-xs font-semibold text-gray-600">מספר משתתפים</p>
              <p className="text-sm">{num(event.guest_count)}</p>
            </div>
          ) : null}
        </div>

        <div className="mt-5">
          <h2 className="mb-2 text-base font-bold">לוח זמנים</h2>
          <div className="space-y-3">
            {scheduleDays.map((day, index) => (
              <div key={`${day.day_date}-${index}`} className="rounded border border-gray-300 p-3">
                <p className="mb-1 text-sm font-bold">
                  {weekdayShort(day.day_date)} · {dateLong(day.day_date)}
                </p>
                <table className="w-full border-collapse text-sm">
                  <tbody>
                    <tr className="border-b border-gray-200">
                      <td className="py-1 font-medium">שעת הגעה למחסן</td>
                      <td className="py-1 text-end font-semibold">{day.warehouse_time ? timeShort(day.warehouse_time) : "—"}</td>
                    </tr>
                    {day.ready_time ? (
                      <tr className="border-b border-gray-200">
                        <td className="py-1 font-medium">שעת מוכנות האירוע</td>
                        <td className="py-1 text-end font-semibold">{timeShort(day.ready_time)}</td>
                      </tr>
                    ) : null}
                    <tr className="border-b border-gray-200">
                      <td className="py-1 font-medium">שעת התחלה</td>
                      <td className="py-1 text-end font-semibold">{day.start_time ? timeShort(day.start_time) : "—"}</td>
                    </tr>
                    <tr className="border-b border-gray-200">
                      <td className="py-1 font-medium">שעת סיום משוערת</td>
                      <td className="py-1 text-end font-semibold">{day.end_time ? timeShort(day.end_time) : "—"}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        </div>

        {dispatchTasks.length > 0 ? (
          <div className="mt-5">
            <h2 className="mb-2 text-base font-bold">סבבי תפעול, רכבים ושיבוץ צוות</h2>
            <div className="space-y-2.5">
              {dispatchTasks.map((dt) => {
                const timeParts = [
                  dt.warehouse_time ? `מחסן: ${timeShort(dt.warehouse_time)}` : null,
                  dt.start_time ? `התחלה: ${timeShort(dt.start_time)}` : null,
                  dt.end_time ? `סיום: ${timeShort(dt.end_time)}` : null,
                ].filter(Boolean);

                return (
                  <div key={dt.id} className="break-inside-avoid rounded border border-gray-300 p-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 pb-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-gray-900 px-2 py-0.5 text-xs font-bold text-white print:border print:border-black print:bg-gray-100 print:text-black">
                          {dt.task_type_label}
                        </span>
                        <span className="font-bold">
                          {weekdayShort(dt.task_date)} {dateShort(dt.task_date)}
                        </span>
                        {dt.sub_location ? (
                          <span className="font-semibold text-gray-700">· {dt.sub_location}</span>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-xs font-semibold">
                        {timeParts.length > 0 ? <span>{timeParts.join(" | ")}</span> : null}
                        {dt.vehicles.length > 0 ? (
                          <span className="inline-flex items-center gap-1 rounded bg-gray-100 px-2 py-0.5">
                            <Truck className="size-3.5" /> {dt.vehicles.join(" + ")}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {dt.crew.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                        {dt.crew.map((c, idx) => (
                          <span key={`${c.member_id}-${idx}`} className="inline-flex items-center gap-1">
                            <strong className="text-sm">{c.name}</strong>
                            {c.role ? <span className="text-gray-700">({c.role})</span> : null}
                            {c.ride ? <span className="text-gray-600">· {c.ride}</span> : null}
                            {c.personal_note ? <span className="font-semibold text-gray-900">[{c.personal_note}]</span> : null}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="mt-1.5 text-xs text-gray-500">טרם שובצו עובדים לסבב זה</p>
                    )}

                    {dt.equipment_notes ? (
                      <p className="mt-1.5 text-xs font-medium text-gray-800">ציוד / תצורה: {dt.equipment_notes}</p>
                    ) : null}
                    {dt.ops_notes ? (
                      <p className="mt-1 text-xs text-gray-700">דגשים תפעוליים: {dt.ops_notes}</p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        <div className="mt-5">
          <h2 className="mb-2 text-base font-bold">פריטים לאירוע</h2>
          {itemCount ? (
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-gray-300">
                  <th className="w-10 py-1.5 text-start">#</th>
                  <th className="py-1.5 text-start">פריט</th>
                  <th className="w-16 py-1.5 text-start">כמות</th>
                  <th className="w-20 py-1.5 text-start">יחידה</th>
                </tr>
              </thead>
              <tbody>
                {sections.map((section, sectionIndex) => (
                  <Fragment key={`${section.name ?? "all"}-${sectionIndex}`}>
                    {sections.length > 1 || section.name ? (
                      <tr className="bg-gray-100">
                        <td colSpan={4} className="px-2 py-1.5 font-bold">
                          {section.name || "כללי"}
                        </td>
                      </tr>
                    ) : null}
                    {section.items.map((item, itemIndex) => {
                      if (isSectionHeaderItem(item.name, item.quantity)) {
                        return (
                          <tr
                            key={`${sectionIndex}-hdr-${item.sort_order}-${itemIndex}`}
                            className="border-b border-gray-300 bg-gray-100/85"
                          >
                            <td colSpan={4} className="px-2 py-1.5 font-bold text-gray-900">
                              <LtrText>{item.name}</LtrText>
                              {item.description ? (
                                <span className="ms-1.5 text-xs font-semibold text-gray-700">
                                  <LtrText>{item.description}</LtrText>
                                </span>
                              ) : null}
                            </td>
                          </tr>
                        );
                      }

                      runningItemNumber += 1;
                      return (
                        <tr key={`${sectionIndex}-${item.sort_order}-${item.name}-${itemIndex}`} className="border-b border-gray-200">
                          <td className="py-1.5">{runningItemNumber}</td>
                          <td className="py-1.5">
                            <span className="font-semibold"><LtrText>{item.name}</LtrText></span>
                            {item.is_optional ? (
                              <span className="ms-1 rounded bg-gray-200 px-1 py-0.5 text-[10px] font-medium">אופציונלי</span>
                            ) : null}
                            {item.description ? (
                              <p className="mt-0.5 text-xs text-gray-600"><LtrText>{item.description}</LtrText></p>
                            ) : null}
                          </td>
                          <td className="py-1.5 font-semibold">{item.quantity > 0 ? num(item.quantity) : "—"}</td>
                          <td className="py-1.5">{item.unit || "—"}</td>
                        </tr>
                      );
                    })}
                  </Fragment>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="rounded border border-gray-300 p-3 text-sm text-gray-700">
              {canCreateQuote ? "אין עדיין פריטים להצגה — צור הצעת מחיר לאירוע" : "אין פריטים לאירוע"}
            </p>
          )}
        </div>

        {eqChanges.length > 0 ? (
          <div className="mt-5 rounded border-2 border-indigo-700 bg-indigo-50/40 p-3 print:border-black print:bg-white">
            <h2 className="mb-2 text-base font-bold">עדכוני ושינויי ציוד מהמחסן / שטח (+/-)</h2>
            <ul className="space-y-1.5 text-sm">
              {eqChanges.map((ch) => {
                const meta = CHANGE_TYPE_META[ch.change_type];
                const st = CHANGE_STATUS_META[ch.status];
                return (
                  <li key={ch.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 pb-1 last:border-b-0">
                    <div>
                      <span className="font-bold">{meta.sign} {ch.item_name} × {num(ch.quantity)} {ch.unit || ""}</span>
                      {ch.reason ? <span className="ms-2 text-xs text-gray-700">({ch.reason})</span> : null}
                    </div>
                    <span className="text-xs font-semibold text-gray-700">{st.label}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        {images.length ? (
          <div className="mt-5">
            <h2 className="mb-2 text-base font-bold">תמונות וסקיצות לאירוע</h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {images.map((image, index) => (
                <figure key={image.id || index} className="break-inside-avoid rounded border border-gray-300 p-1.5">
                  <button
                    type="button"
                    onClick={() => setZoomImage(image)}
                    className="block w-full cursor-zoom-in print:cursor-default"
                    aria-label={image.caption || `הגדלת תמונה ${index + 1}`}
                  >
                    <img
                      src={image.data_url}
                      alt={image.caption || `תמונה ${index + 1}`}
                      className="max-h-52 w-full rounded object-contain print:max-h-60"
                    />
                  </button>
                  {image.caption ? (
                    <figcaption className="mt-1 text-center text-xs text-gray-700">{image.caption}</figcaption>
                  ) : null}
                </figure>
              ))}
            </div>
          </div>
        ) : null}

        {fieldPhotos.length > 0 ? (
          <div className="mt-5">
            <h2 className="mb-2 text-base font-bold">תיעוד וצילומים מהשטח ({fieldPhotos.length})</h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {fieldPhotos.map((photo, idx) => (
                <figure key={photo.id} className="break-inside-avoid rounded border border-gray-300 p-1.5">
                  <button
                    type="button"
                    onClick={() => setZoomImage({ id: idx, data_url: photo.data_url, caption: photo.caption ?? photo.uploaded_by_name ?? null, mime: photo.mime })}
                    className="block w-full cursor-zoom-in print:cursor-default"
                  >
                    <img
                      src={photo.data_url}
                      alt={photo.caption || `צילום שטח ${idx + 1}`}
                      className="max-h-48 w-full rounded object-cover"
                    />
                  </button>
                  {photo.uploaded_by_name ? (
                    <figcaption className="mt-1 text-center text-[11px] text-gray-600">צולם ע״י {photo.uploaded_by_name}</figcaption>
                  ) : null}
                </figure>
              ))}
            </div>
          </div>
        ) : null}

        {event.field_notes ? (
          <div className="mt-5 rounded border-2 border-gray-800 p-3">
            <h2 className="mb-2 text-base font-bold">הערות לצוות שטח ומחסנאי</h2>
            <p className="whitespace-pre-line text-sm">{event.field_notes}</p>
          </div>
        ) : null}

        {event.notes ? (
          <div className="mt-5">
            <h2 className="mb-2 text-base font-bold">הערות לאירוע</h2>
            <p className="whitespace-pre-line text-sm">{event.notes}</p>
          </div>
        ) : null}

        <div className="mt-5">
          <h2 className="mb-2 text-base font-bold">צוות משובץ לאירוע ({crew.length})</h2>
          {crew.length ? (
            <ul className="grid gap-1.5 text-sm sm:grid-cols-2">
              {crew.map((member, index) => (
                <li key={`${member.name}-${index}`} className="flex flex-wrap items-center justify-between gap-1 border-b border-gray-200 py-1.5">
                  <div>
                    <span className="font-bold">{member.name}</span>
                    {member.role ? <span className="text-gray-700"> · {member.role}</span> : null}
                  </div>
                  <div className="flex items-center gap-1.5 text-xs text-gray-600">
                    {member.no_smartphone ? (
                      <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 print:border print:border-gray-400 print:bg-white print:text-black">
                        <PhoneOff className="size-3" /> ללא וואטסאפ
                      </span>
                    ) : null}
                    {member.phone ? <span dir="ltr">{member.phone}</span> : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-gray-700">לא שובץ צוות לאירוע</p>
          )}
        </div>
      </div>

      <Dialog
        open={specsDialogOpen}
        onOpenChange={setSpecsDialogOpen}
        title="מפרטים טכניים מצורפים לאירוע"
        description="כל קובץ שנטען כאן או בהצעת המחיר מסתנכרן אוטומטית לשני המקומות"
        size="lg"
      >
        <TechnicalSpecsManager
          eventId={id}
          specs={specs}
          canEdit={canManageSpecs}
          userId={user?.id}
          userName={profile?.full_name}
        />
      </Dialog>

      <EquipmentChangeDialog
        open={eqChangeOpen}
        onOpenChange={setEqChangeOpen}
        eventId={id}
        eventTitle={event.title}
        source={profile?.role === "warehouse" ? "warehouse" : "field"}
        userId={user?.id}
        userName={profile?.full_name}
        onSaved={() => {
          eqChangesQ.refetch();
          qc.invalidateQueries({ queryKey: ["pending_equipment_changes"] });
        }}
      />

      {zoomImage ? (
        <div
          role="dialog"
          aria-modal="true"
          className="print-hidden fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => setZoomImage(null)}
        >
          <div className="relative max-h-[90vh] max-w-4xl" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setZoomImage(null)}
              className="absolute -top-10 end-0 inline-flex items-center gap-1 rounded-md bg-white/90 px-2.5 py-1 text-xs font-semibold text-black hover:bg-white"
            >
              <X className="size-4" /> סגירה
            </button>
            <img
              src={zoomImage.data_url}
              alt={zoomImage.caption || "תמונה מוגדלת"}
              className="max-h-[82vh] w-auto rounded-lg bg-white object-contain shadow-xl"
            />
            {zoomImage.caption ? (
              <p className="mt-2 text-center text-sm font-medium text-white">{zoomImage.caption}</p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
// END OF FILE - src/routes/_app.events.$id_.crew-sheet.tsx
