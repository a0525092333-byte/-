function userIdFromAuth(headers) {
  const auth = headers.authorization || headers.Authorization || "";
  const token = auth.replace(/^Bearer\s+/i, "");
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return payload.sub || payload.user_id || payload.id || null;
  } catch {
    return null;
  }
}

async function rpcBool(base, auth, fn, body = {}) {
  try {
    const res = await fetch(`${base}/rpc/${fn}`, {
      method: "POST",
      headers: { authorization: auth, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) return { status: res.status, ok: false };
    return { status: 200, ok: (await res.json()) === true };
  } catch {
    return { status: 503, ok: false };
  }
}

const TASK_TYPE_LABELS = {
  setup: "הקמה",
  operation: "הפעלה",
  sub_zone: "תת-זירה",
  teardown: "פירוק",
  rollover: "גלגול ציוד",
};
const TASK_TYPE_ORDER = ["setup", "operation", "sub_zone", "teardown", "rollover"];
const OPS_TYPES_PREFIX_RE = /^\[\[types:([a-z_,]+)\]\](?:\r?\n)?/;

function parseDispatchTaskMeta(taskType, opsNotes) {
  const raw = String(opsNotes ?? "");
  const m = raw.match(OPS_TYPES_PREFIX_RE);
  if (!m) {
    const fallback = TASK_TYPE_ORDER.includes(taskType) ? [taskType] : ["setup"];
    return { types: fallback, cleanOpsNotes: raw.trim() || null };
  }
  const parsed = m[1].split(",").map((s) => s.trim()).filter((s) => TASK_TYPE_ORDER.includes(s));
  const ordered = TASK_TYPE_ORDER.filter((t) => parsed.includes(t));
  const clean = raw.slice(m[0].length).trim() || null;
  return { types: ordered.length ? ordered : [taskType || "setup"], cleanOpsNotes: clean };
}

function cleanTime(val) {
  if (!val) return null;
  const s = String(val).trim().slice(0, 5);
  return /^\d{2}:\d{2}$/.test(s) ? s : null;
}

function minTime(times) {
  const valid = times.map(cleanTime).filter(Boolean).sort();
  return valid[0] ?? null;
}

function maxTime(times) {
  const valid = times.map(cleanTime).filter(Boolean).sort();
  return valid.length ? valid[valid.length - 1] : null;
}

export async function handleEventReportApi({ headers, env, db, id }) {
  const auth = headers.authorization || headers.Authorization;
  const userId = userIdFromAuth(headers);
  const base = String(env.NEON_DATA_API_URL || "").replace(/\/+$/, "");

  if (!auth || !userId) {
    return { status: 401, body: { ok: false, error: "unauthorized", message: "פג תוקף ההתחברות — התחבר מחדש" } };
  }
  if (!base) {
    return { status: 503, body: { ok: false, error: "server", message: "שירות האימות אינו זמין כרגע" } };
  }

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!UUID_RE.test(String(id || ""))) {
    return { status: 400, body: { ok: false, error: "invalid_id", message: "מזהה אירוע אינו תקין" } };
  }

  const [superRes, approvedRes, fieldOpsRes, clientsRes, quotesRes, calRes] = await Promise.all([
    rpcBool(base, auth, "is_super_admin"),
    rpcBool(base, auth, "is_approved"),
    rpcBool(base, auth, "can_access_event_field_ops", { p_event: id }),
    rpcBool(base, auth, "has_permission", { p_module: "clients", p_action: "view" }),
    rpcBool(base, auth, "has_permission", { p_module: "quotes", p_action: "view" }),
    rpcBool(base, auth, "has_permission", { p_module: "calendar", p_action: "view" }),
  ]);

  if (superRes.status === 401 || approvedRes.status === 401) {
    return { status: 401, body: { ok: false, error: "unauthorized", message: "פג תוקף ההתחברות — התחבר מחדש" } };
  }

  const eventRows = await db.query(
    `SELECT id, title, event_type, event_date, start_date, end_date, start_time, end_time,
            venue, address, guest_count, status, notes, warehouse_time, ready_time,
            client_id, sales_rep_id
     FROM public.events WHERE id = $1`,
    [id],
  );
  const event = eventRows[0];
  if (!event) {
    return { status: 404, body: { ok: false, error: "not_found", message: "האירוע לא נמצא" } };
  }

  let authorized =
    superRes.ok ||
    (approvedRes.ok &&
      (fieldOpsRes.ok ||
        clientsRes.ok ||
        quotesRes.ok ||
        String(event.sales_rep_id || "") === String(userId)));

  if (!authorized && approvedRes.ok) {
    const profileRows = await db
      .query(`SELECT role, full_calendar_access FROM public.profiles WHERE id::text = $1`, [userId])
      .catch(() => []);
    const prof = profileRows[0];
    if (prof?.full_calendar_access && calRes.ok) {
      authorized = true;
    } else {
      const assignedRows = await db
        .query(
          `SELECT 1 FROM public.dispatch_tasks dt
           JOIN public.dispatch_task_crew dtc ON dtc.task_id = dt.id
           JOIN public.crew_members cm ON cm.id = dtc.crew_member_id
           WHERE (dt.event_id = $1 OR dt.rollover_to_event_id = $1) AND cm.user_id::text = $2
           UNION ALL
           SELECT 1 FROM public.shifts s
           JOIN public.crew_members cm ON cm.id = s.crew_member_id
           WHERE s.event_id = $1 AND cm.user_id::text = $2
           UNION ALL
           SELECT 1 FROM public.event_days d
           JOIN public.event_day_crew dc ON dc.event_day_id = d.id
           JOIN public.crew_members cm ON cm.id = dc.crew_member_id
           WHERE d.event_id = $1 AND cm.user_id::text = $2
           LIMIT 1`,
          [id, userId],
        )
        .catch(() => []);
      authorized = assignedRows.length > 0;
    }
  }

  if (!authorized) {
    return { status: 403, body: { ok: false, error: "forbidden", message: "אין הרשאה לצפות בדוח האירוע" } };
  }

  const [clientRows, quoteRows] = await Promise.all([
    event.client_id
      ? db.query(`SELECT name, contact_name, phone, address FROM public.clients WHERE id = $1`, [event.client_id])
      : Promise.resolve([]),
    db.query(
      `SELECT id, client_name, client_address, venue, event_address, event_contact_name, event_contact_phone, status
       FROM public.quotes
       WHERE event_id = $1
       ORDER BY (status = 'approved') DESC, updated_at DESC NULLS LAST, created_at DESC
       LIMIT 1`,
      [id],
    ),
  ]);

  const client = clientRows[0] || null;
  const quote = quoteRows[0] || null;
  const quoteId = quote?.id ?? null;

  let fieldNotes = null;
  let images = [];
  if (quoteId) {
    const [noteRows, imageRows] = await Promise.all([
      db.query(`SELECT notes FROM public.quote_field_notes WHERE quote_id = $1`, [quoteId]).catch(() => []),
      db
        .query(
          `SELECT id, position, mime, data_url, caption
           FROM public.quote_images
           WHERE quote_id = $1
           ORDER BY position ASC, id ASC`,
          [quoteId],
        )
        .catch(() => []),
    ]);
    fieldNotes = noteRows[0]?.notes ?? null;
    images = imageRows.map((img) => ({
      id: img.id,
      position: img.position,
      mime: img.mime,
      data_url: img.data_url,
      caption: img.caption ?? null,
    }));
  }

  const [sectionRows, itemRows] = quoteId
    ? await Promise.all([
        db.query(`SELECT id, name, sort_order FROM public.quote_sections WHERE quote_id = $1 ORDER BY sort_order`, [quoteId]),
        db.query(
          `SELECT name, description, qty, quantity, unit, is_optional, sort_order, section_id
           FROM public.quote_items WHERE quote_id = $1 ORDER BY sort_order`,
          [quoteId],
        ),
      ])
    : [[], []];

  const grouped = new Map();
  for (const item of itemRows) {
    const key = item.section_id ?? "__none";
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push({
      name: item.name ?? "",
      description: item.description ?? null,
      quantity: Number(item.quantity ?? item.qty ?? 0),
      unit: item.unit ?? null,
      is_optional: item.is_optional === true,
      sort_order: Number(item.sort_order) || 0,
    });
  }
  const sections = [];
  for (const section of sectionRows) {
    const items = grouped.get(section.id) ?? [];
    if (items.length) sections.push({ name: section.name ?? null, items });
  }
  const unsectioned = grouped.get("__none") ?? [];
  if (unsectioned.length) sections.push({ name: null, items: unsectioned });

  const [days, dayCrewRows, shiftCrewRows, dispatchTasks, vehicleRows] = await Promise.all([
    db.query(
      `SELECT id, day_date::text AS day_date, warehouse_time, ready_time, start_time, end_time, notes, sort_order
       FROM public.event_days WHERE event_id = $1 ORDER BY day_date`,
      [id],
    ),
    db.query(
      `SELECT d.id AS event_day_id, d.day_date::text AS day_date, cm.id AS member_id, cm.full_name AS name,
              cm.phone, COALESCE(cm.no_smartphone, false) AS no_smartphone,
              COALESCE(NULLIF(btrim(dc.role_text), ''), NULLIF(array_to_string(cm.crew_roles, ', '), ''), cm.role_title) AS role
       FROM public.event_days d
       JOIN public.event_day_crew dc ON dc.event_day_id = d.id
       JOIN public.crew_members cm ON cm.id = dc.crew_member_id
       WHERE d.event_id = $1`,
      [id],
    ).catch(() => []),
    db.query(
      `SELECT cm.id AS member_id, cm.full_name AS name, cm.phone,
              COALESCE(cm.no_smartphone, false) AS no_smartphone,
              COALESCE(NULLIF(btrim(s.role_title), ''), NULLIF(array_to_string(cm.crew_roles, ', '), ''), cm.role_title) AS role
       FROM public.shifts s
       JOIN public.crew_members cm ON cm.id = s.crew_member_id
       WHERE s.event_id = $1`,
      [id],
    ).catch(() => []),
    db.query(
      `SELECT id, event_id, rollover_to_event_id, task_date::text AS task_date, task_type,
              title_override, sub_location, warehouse_time, start_time, end_time,
              vehicle_id, extra_vehicle_ids, equipment_notes, ops_notes, sort_order
       FROM public.dispatch_tasks
       WHERE event_id = $1 OR rollover_to_event_id = $1
       ORDER BY task_date ASC, COALESCE(warehouse_time::text, start_time::text, '99:99') ASC, sort_order ASC`,
      [id],
    ).catch(() => []),
    db.query(`SELECT id, name FROM public.company_vehicles`).catch(() => []),
  ]);

  const vehicleNameById = new Map(vehicleRows.map((v) => [String(v.id), v.name]));
  const taskIds = dispatchTasks.map((t) => t.id);

  const dispatchCrewRows = taskIds.length
    ? await db
        .query(
          `SELECT dtc.task_id, dtc.crew_member_id AS member_id, dtc.task_roles,
                  dtc.uses_personal_car, dtc.assigned_vehicle_id, dtc.rides_with_member_id, dtc.personal_note,
                  cm.full_name AS name, cm.phone, COALESCE(cm.no_smartphone, false) AS no_smartphone,
                  COALESCE(NULLIF(array_to_string(cm.crew_roles, ', '), ''), cm.role_title) AS base_role
           FROM public.dispatch_task_crew dtc
           JOIN public.crew_members cm ON cm.id = dtc.crew_member_id
           WHERE dtc.task_id = ANY($1::uuid[])
           ORDER BY cm.full_name ASC`,
          [taskIds],
        )
        .catch(() => [])
    : [];

  const memberNameById = new Map();
  for (const r of dispatchCrewRows) memberNameById.set(String(r.member_id), r.name);

  const crewByTaskId = new Map();
  for (const r of dispatchCrewRows) {
    const k = String(r.task_id);
    if (!crewByTaskId.has(k)) crewByTaskId.set(k, []);
    const taskRoles = Array.isArray(r.task_roles) ? r.task_roles.filter(Boolean) : [];
    const roleLabel = taskRoles.length ? taskRoles.join(" · ") : r.base_role || null;
    let rideLabel = null;
    if (r.uses_personal_car) {
      rideLabel = "רכב אישי";
    } else if (r.rides_with_member_id) {
      const driver = memberNameById.get(String(r.rides_with_member_id));
      rideLabel = driver ? `נוסע עם ${driver}` : "רכב משלים";
    } else if (r.assigned_vehicle_id && vehicleNameById.has(String(r.assigned_vehicle_id))) {
      rideLabel = vehicleNameById.get(String(r.assigned_vehicle_id));
    }
    crewByTaskId.get(k).push({
      member_id: r.member_id,
      name: r.name,
      phone: r.phone ?? null,
      no_smartphone: Boolean(r.no_smartphone),
      role: roleLabel,
      ride: rideLabel,
      personal_note: r.personal_note ?? null,
    });
  }

  const formattedDispatchTasks = dispatchTasks.map((t) => {
    const vehicles = [
      t.vehicle_id ? vehicleNameById.get(String(t.vehicle_id)) : null,
      ...(Array.isArray(t.extra_vehicle_ids)
        ? t.extra_vehicle_ids.map((vid) => vehicleNameById.get(String(vid)))
        : []),
    ].filter(Boolean);
    const isRolloverTarget = String(t.rollover_to_event_id || "") === String(id) && String(t.event_id || "") !== String(id);
    const { types: parsedTypes, cleanOpsNotes } = parseDispatchTaskMeta(t.task_type, t.ops_notes);
    const multiLabel = parsedTypes.map((tp) => TASK_TYPE_LABELS[tp]).filter(Boolean).join(" + ");
    return {
      id: t.id,
      task_date: String(t.task_date).slice(0, 10),
      task_type: t.task_type,
      task_types: parsedTypes,
      task_type_label: isRolloverTarget
        ? "גלגול ציוד נכנס מאירוע קודם"
        : multiLabel || TASK_TYPE_LABELS[t.task_type] || "משימת תפעול",
      sub_location: t.sub_location ?? null,
      title_override: t.title_override ?? null,
      warehouse_time: cleanTime(t.warehouse_time),
      start_time: cleanTime(t.start_time),
      end_time: cleanTime(t.end_time),
      vehicles,
      equipment_notes: t.equipment_notes ?? null,
      ops_notes: cleanOpsNotes,
      crew: crewByTaskId.get(String(t.id)) ?? [],
    };
  });

  const tasksByDate = new Map();
  for (const dt of formattedDispatchTasks) {
    if (!tasksByDate.has(dt.task_date)) tasksByDate.set(dt.task_date, []);
    tasksByDate.get(dt.task_date).push(dt);
  }

  const dayCrewByDayId = new Map();
  for (const row of dayCrewRows) {
    if (!dayCrewByDayId.has(row.event_day_id)) dayCrewByDayId.set(row.event_day_id, []);
    dayCrewByDayId.get(row.event_day_id).push({ name: row.name, role: row.role ?? null });
  }

  const allDatesSet = new Set();
  for (const d of days) allDatesSet.add(String(d.day_date).slice(0, 10));
  for (const dt of formattedDispatchTasks) allDatesSet.add(dt.task_date);
  const mainEventDate = String(event.event_date || "").slice(0, 10);
  if (!allDatesSet.size && mainEventDate) allDatesSet.add(mainEventDate);

  const dayRowByDate = new Map(days.map((d) => [String(d.day_date).slice(0, 10), d]));
  const sortedDates = Array.from(allDatesSet).sort();

  const mergedDays = sortedDates.map((dKey, idx) => {
    const existingDay = dayRowByDate.get(dKey);
    const dTasks = tasksByDate.get(dKey) ?? [];
    const isMainDay = dKey === mainEventDate;

    const whTime =
      minTime(dTasks.map((t) => t.warehouse_time)) ??
      cleanTime(existingDay?.warehouse_time) ??
      (isMainDay ? cleanTime(event.warehouse_time) : null);

    const readyTime =
      cleanTime(existingDay?.ready_time) ??
      (isMainDay ? cleanTime(event.ready_time) : null);

    const startTime =
      minTime(dTasks.filter((t) => (t.task_types || [t.task_type]).includes("operation")).map((t) => t.start_time)) ??
      minTime(dTasks.map((t) => t.start_time)) ??
      cleanTime(existingDay?.start_time) ??
      (isMainDay ? cleanTime(event.start_time) : null);

    const endTime =
      maxTime(dTasks.map((t) => t.end_time)) ??
      cleanTime(existingDay?.end_time) ??
      (isMainDay ? cleanTime(event.end_time) : null);

    const dayCrewMap = new Map();
    for (const c of existingDay ? dayCrewByDayId.get(existingDay.id) ?? [] : []) {
      dayCrewMap.set(c.name, new Set(c.role ? [c.role] : []));
    }
    for (const dt of dTasks) {
      for (const c of dt.crew) {
        if (!dayCrewMap.has(c.name)) dayCrewMap.set(c.name, new Set());
        if (c.role) dayCrewMap.get(c.name).add(`${dt.task_type_label}: ${c.role}`);
        else dayCrewMap.get(c.name).add(dt.task_type_label);
      }
    }

    const notesParts = [
      existingDay?.notes ? String(existingDay.notes).trim() : "",
      ...dTasks
        .flatMap((dt) => [
          dt.sub_location ? `${dt.task_type_label} (${dt.sub_location})` : null,
          dt.equipment_notes ? `ציוד: ${dt.equipment_notes}` : null,
          dt.ops_notes ? `דגשים: ${dt.ops_notes}` : null,
        ])
        .filter(Boolean),
    ].filter(Boolean);

    return {
      day_date: dKey,
      warehouse_time: whTime,
      ready_time: readyTime,
      start_time: startTime,
      end_time: endTime,
      notes: notesParts.length ? Array.from(new Set(notesParts)).join(" · ") : null,
      sort_order: existingDay?.sort_order ?? idx,
      crew: Array.from(dayCrewMap.entries()).map(([name, roleSet]) => ({
        name,
        role: Array.from(roleSet).join(" | ") || null,
      })),
    };
  });

  const overallCrewMap = new Map();
  const addCrewEntry = (name, role, phone, noSmartphone) => {
    const cleanName = String(name || "").trim();
    if (!cleanName) return;
    if (!overallCrewMap.has(cleanName)) {
      overallCrewMap.set(cleanName, {
        name: cleanName,
        roles: new Set(),
        phone: phone || null,
        no_smartphone: Boolean(noSmartphone),
      });
    }
    const entry = overallCrewMap.get(cleanName);
    if (role) entry.roles.add(String(role).trim());
    if (!entry.phone && phone) entry.phone = phone;
    if (noSmartphone) entry.no_smartphone = true;
  };

  for (const dt of formattedDispatchTasks) {
    for (const c of dt.crew) {
      const roleWithRound = c.role ? `${c.role}` : dt.task_type_label;
      const fullDesc = c.ride ? `${roleWithRound} (${c.ride})` : roleWithRound;
      addCrewEntry(c.name, fullDesc, c.phone, c.no_smartphone);
    }
  }
  for (const r of shiftCrewRows) {
    addCrewEntry(r.name, r.role, r.phone, r.no_smartphone);
  }
  for (const r of dayCrewRows) {
    addCrewEntry(r.name, r.role, r.phone, r.no_smartphone);
  }

  const mergedCrew = Array.from(overallCrewMap.values())
    .map((c) => ({
      name: c.name,
      role: Array.from(c.roles).join(" · ") || null,
      phone: c.phone,
      no_smartphone: c.no_smartphone,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "he"));

  const syncedAddress =
    (quote?.event_address && String(quote.event_address).trim()) ||
    (event.address && String(event.address).trim()) ||
    (quote?.client_address && String(quote.client_address).trim()) ||
    (client?.address && String(client.address).trim()) ||
    null;

  const syncedVenue =
    (event.venue && String(event.venue).trim()) ||
    (quote?.venue && String(quote.venue).trim()) ||
    null;

  const syncedClientName =
    (client?.name && String(client.name).trim()) ||
    (quote?.client_name && String(quote.client_name).trim()) ||
    null;

  const syncedContactName =
    (quote?.event_contact_name && String(quote.event_contact_name).trim()) ||
    (client?.contact_name && String(client.contact_name).trim()) ||
    null;

  const syncedContactPhone =
    (quote?.event_contact_phone && String(quote.event_contact_phone).trim()) ||
    (client?.phone && String(client.phone).trim()) ||
    null;

  const primaryDay = mergedDays.find((d) => d.day_date === mainEventDate) ?? mergedDays[0] ?? null;

  return {
    status: 200,
    body: {
      ok: true,
      event: {
        id: event.id,
        title: event.title,
        event_type: event.event_type,
        event_date: String(event.event_date || "").slice(0, 10),
        start_date: event.start_date ? String(event.start_date).slice(0, 10) : null,
        end_date: event.end_date ? String(event.end_date).slice(0, 10) : null,
        start_time: primaryDay?.start_time ?? cleanTime(event.start_time),
        end_time: primaryDay?.end_time ?? cleanTime(event.end_time),
        warehouse_time: primaryDay?.warehouse_time ?? cleanTime(event.warehouse_time),
        ready_time: primaryDay?.ready_time ?? cleanTime(event.ready_time),
        venue: syncedVenue,
        address: syncedAddress,
        guest_count: event.guest_count,
        status: event.status,
        notes: event.notes,
        field_notes: fieldNotes,
        contact_name: syncedContactName,
        contact_phone: syncedContactPhone,
        client_name: syncedClientName,
      },
      days: mergedDays,
      dispatch_tasks: formattedDispatchTasks,
      sections,
      crew: mergedCrew,
      images,
    },
  };
}
// END OF FILE - server/event-report.mjs
