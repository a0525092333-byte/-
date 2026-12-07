import crypto from "node:crypto";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATA_IMAGE_RE = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\s]+$/i;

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

async function ensureReceiptsTable(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS public.time_entry_receipts (
      id uuid PRIMARY KEY,
      entry_id uuid NOT NULL REFERENCES public.time_entries(id) ON DELETE CASCADE,
      user_id uuid NOT NULL,
      amount numeric(10,2) NOT NULL DEFAULT 0,
      description text,
      mime text NOT NULL DEFAULT 'image/jpeg',
      image_data_url text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_time_entry_receipts_entry ON public.time_entry_receipts(entry_id);
    CREATE INDEX IF NOT EXISTS idx_time_entry_receipts_user ON public.time_entry_receipts(user_id);
    ALTER TABLE public.time_entry_receipts ENABLE ROW LEVEL SECURITY;
  `);
}

async function resolveCaller(headers, db) {
  const userId = userIdFromAuth(headers);
  if (!userId || !UUID_RE.test(userId)) {
    return { ok: false, status: 401, message: "פג תוקף החיבור — התחבר מחדש" };
  }
  const profRows = await db.query(
    `SELECT id, email, role, is_active, approval_status FROM public.profiles WHERE id::text = $1 LIMIT 1`,
    [userId],
  );
  const prof = profRows[0];
  if (!prof) {
    return { ok: false, status: 403, message: "משתמש לא נמצא במערכת" };
  }
  const isOwner = String(prof.email || "").trim().toLowerCase() === "a0525092333@gmail.com";
  if (!isOwner && (!prof.is_active || prof.approval_status !== "approved")) {
    return { ok: false, status: 403, message: "החשבון אינו פעיל" };
  }
  let canViewAll = isOwner || prof.role === "admin";
  let canEditAll = isOwner || prof.role === "admin";
  if (!isOwner) {
    const permRows = await db.query(
      `SELECT can_view, can_edit FROM public.user_permissions WHERE user_id = $1 AND module = 'attendance' LIMIT 1`,
      [prof.id],
    );
    const perm = permRows[0];
    if (perm?.can_view || perm?.can_edit) canViewAll = true;
    if (perm?.can_edit) canEditAll = true;
  }
  return { ok: true, userId: String(prof.id), canViewAll, canEditAll };
}

export async function handleAttendanceReceiptsApi({ method, path, headers, json, db }) {
  const caller = await resolveCaller(headers, db);
  if (!caller.ok) {
    return { status: caller.status, body: { ok: false, message: caller.message } };
  }

  await ensureReceiptsTable(db);

  if (path === "/api/attendance/receipts" && method === "GET") {
    const rows = caller.canViewAll
      ? await db.query(
          `SELECT id, entry_id, user_id, amount, description, mime, created_at
           FROM public.time_entry_receipts
           ORDER BY created_at DESC
           LIMIT 1000`,
        )
      : await db.query(
          `SELECT id, entry_id, user_id, amount, description, mime, created_at
           FROM public.time_entry_receipts
           WHERE user_id = $1
           ORDER BY created_at DESC
           LIMIT 500`,
          [caller.userId],
        );
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        ok: true,
        receipts: rows.map((r) => ({
          id: r.id,
          entry_id: r.entry_id,
          user_id: r.user_id,
          amount: Number(r.amount ?? 0),
          description: r.description ?? null,
          mime: r.mime ?? "image/jpeg",
          created_at: r.created_at,
        })),
      },
    };
  }

  const singleMatch = path.match(/^\/api\/attendance\/receipts\/([^/]+)$/);
  if (singleMatch && method === "GET") {
    const id = singleMatch[1];
    if (!UUID_RE.test(id)) {
      return { status: 400, body: { ok: false, message: "מזהה קבלה אינו תקין" } };
    }
    const rows = await db.query(
      `SELECT id, entry_id, user_id, amount, description, mime, image_data_url, created_at
       FROM public.time_entry_receipts WHERE id = $1 LIMIT 1`,
      [id],
    );
    const receipt = rows[0];
    if (!receipt) {
      return { status: 404, body: { ok: false, message: "הקבלה לא נמצאה" } };
    }
    if (!caller.canViewAll && String(receipt.user_id) !== caller.userId) {
      return { status: 403, body: { ok: false, message: "אין הרשאה לצפות בקבלה זו" } };
    }
    return {
      status: 200,
      headers: { "cache-control": "private, max-age=300" },
      body: {
        ok: true,
        receipt: {
          id: receipt.id,
          entry_id: receipt.entry_id,
          user_id: receipt.user_id,
          amount: Number(receipt.amount ?? 0),
          description: receipt.description ?? null,
          mime: receipt.mime ?? "image/jpeg",
          image_data_url: receipt.image_data_url,
          created_at: receipt.created_at,
        },
      },
    };
  }

  if (singleMatch && method === "DELETE") {
    const id = singleMatch[1];
    if (!UUID_RE.test(id)) {
      return { status: 400, body: { ok: false, message: "מזהה קבלה אינו תקין" } };
    }
    const rows = await db.query(`SELECT id, user_id FROM public.time_entry_receipts WHERE id = $1 LIMIT 1`, [id]);
    if (!rows[0]) {
      return { status: 404, body: { ok: false, message: "הקבלה לא נמצאה" } };
    }
    if (!caller.canEditAll && String(rows[0].user_id) !== caller.userId) {
      return { status: 403, body: { ok: false, message: "אין הרשאה למחוק קבלה זו" } };
    }
    await db.query(`DELETE FROM public.time_entry_receipts WHERE id = $1`, [id]);
    return { status: 200, body: { ok: true } };
  }

  if (path === "/api/attendance/receipts" && method === "POST") {
    const body = json() || {};
    const entryId = String(body.entry_id || "").trim();
    const imageDataUrl = String(body.image_data_url || "").trim();
    const description = body.description ? String(body.description).trim().slice(0, 300) : null;
    const rawAmount = Number(body.amount ?? 0);
    const amount = Number.isFinite(rawAmount) && rawAmount >= 0 ? Math.round(rawAmount * 100) / 100 : 0;

    if (!UUID_RE.test(entryId)) {
      return { status: 400, body: { ok: false, message: "מזהה משמרת אינו תקין" } };
    }
    if (!DATA_IMAGE_RE.test(imageDataUrl) || imageDataUrl.length > 2_800_000) {
      return { status: 400, body: { ok: false, message: "קובץ התמונה אינו תקין או גדול מדי" } };
    }

    const entryRows = await db.query(
      `SELECT id, user_id FROM public.time_entries WHERE id = $1 LIMIT 1`,
      [entryId],
    );
    const entry = entryRows[0];
    if (!entry) {
      return { status: 404, body: { ok: false, message: "דיווח המשמרת לא נמצא" } };
    }
    if (!caller.canEditAll && String(entry.user_id) !== caller.userId) {
      return { status: 403, body: { ok: false, message: "אין הרשאה לצרף קבלה למשמרת זו" } };
    }

    const mimeMatch = imageDataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,/i);
    const mime = mimeMatch ? mimeMatch[1].toLowerCase() : "image/jpeg";
    const id = crypto.randomUUID();

    const inserted = await db.query(
      `INSERT INTO public.time_entry_receipts (id, entry_id, user_id, amount, description, mime, image_data_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, entry_id, user_id, amount, description, mime, created_at`,
      [id, entryId, entry.user_id, amount, description, mime, imageDataUrl],
    );

    const row = inserted[0];
    return {
      status: 200,
      body: {
        ok: true,
        receipt: {
          id: row.id,
          entry_id: row.entry_id,
          user_id: row.user_id,
          amount: Number(row.amount ?? 0),
          description: row.description ?? null,
          mime: row.mime ?? "image/jpeg",
          created_at: row.created_at,
        },
      },
    };
  }

  return { status: 405, body: { ok: false, message: "שיטת הבקשה אינה נתמכת" } };
}
// END OF FILE - server/attendance-receipts.mjs
