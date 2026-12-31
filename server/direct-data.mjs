import crypto from "node:crypto";

const OWNER_EMAIL = "a0525092333@gmail.com";
const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

const ALLOWED_TABLES = new Set([
  "events",
  "event_days",
  "event_day_crew",
  "event_equipment_changes",
  "event_field_photos",
  "event_accounting_references",
  "clients",
  "client_contacts",
  "quotes",
  "quote_sections",
  "quote_items",
  "quote_versions",
  "quote_images",
  "quote_cc_settings",
  "technical_specs",
  "dispatch_tasks",
  "dispatch_task_crew",
  "crew_unavailability",
  "company_vehicles",
  "crew_members",
  "crew_documents",
  "shifts",
  "equipment_items",
  "equipment_assignments",
  "time_entries",
  "time_entry_additions",
  "finance_entries",
  "paperless_documents",
  "meetings",
  "documents",
  "price_catalog",
  "company_settings",
  "profiles",
  "user_permissions",
  "invites",
  "user_documents",
  "password_resets",
]);

let neonAuthMetaCache = null;
let publicSchemaCache = null;
let publicSchemaCachedAt = 0;
let jwksCache = null;
let jwksCachedAt = 0;

const sessionTokenCache = new Map();
const callerContextCache = new Map();

export function invalidateDirectDataCallerCache(userId) {
  if (userId) callerContextCache.delete(String(userId));
  else callerContextCache.clear();
}

function cleanEnvUrl(value) {
  return String(value || "")
    .replace(/\s+/g, "")
    .replace(/^["']+|["']+$/g, "")
    .replace(/\/+$/, "");
}

function resolveNeonAuthBase(env) {
  const explicit = cleanEnvUrl(env.NEON_AUTH_URL || env.VITE_NEON_AUTH_URL);
  if (explicit && !explicit.includes("ep-xxx")) return explicit;
  const data = cleanEnvUrl(env.NEON_DATA_API_URL || env.VITE_NEON_DATA_API_URL);
  const match = data.match(/^https:\/\/([^.]+)\.apirest\.([^/]+)\/([^/]+)\/rest\/v1\/?$/);
  if (match && !match[1].includes("ep-xxx")) {
    return `https://${match[1]}.neonauth.${match[2]}/${match[3]}/auth`;
  }
  return null;
}

function parseCookieTokens(cookieHeader) {
  if (!cookieHeader || typeof cookieHeader !== "string") return [];
  const candidates = [];
  const seen = new Set();
  const add = (val) => {
    const clean = String(val || "").trim();
    if (clean && clean.length >= 12 && !seen.has(clean)) {
      seen.add(clean);
      candidates.push(clean);
    }
  };

  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const rawName = part.slice(0, eq).trim();
    const rawVal = part.slice(eq + 1).trim();
    if (!rawVal || !/session/i.test(rawName)) continue;

    let decoded = rawVal;
    try {
      decoded = decodeURIComponent(rawVal);
    } catch {
      decoded = rawVal;
    }
    decoded = decoded.replace(/^"|"$/g, "");
    add(decoded);
    const dotIdx = decoded.indexOf(".");
    if (dotIdx > 0) {
      add(decoded.slice(0, dotIdx));
    }
  }
  return candidates;
}

async function getNeonAuthMeta(pool) {
  if (neonAuthMetaCache) return neonAuthMetaCache;
  try {
    const res = await pool.query(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'neon_auth'
         AND table_name IN ('session', 'user', 'jwks')`,
    );
    if (!res.rows.length) return null;
    const byTable = new Map();
    for (const r of res.rows) {
      const t = String(r.table_name);
      if (!byTable.has(t)) byTable.set(t, new Set());
      byTable.get(t).add(String(r.column_name));
    }
    const sCols = byTable.get("session");
    const uCols = byTable.get("user");
    if (!sCols || !uCols) return null;

    const pick = (set, camel, snake) =>
      set.has(camel) ? `"${camel}"` : set.has(snake) ? `"${snake}"` : null;

    const sessionUserId = pick(sCols, "userId", "user_id");
    const sessionToken = sCols.has("token") ? '"token"' : null;
    const sessionExpires = pick(sCols, "expiresAt", "expires_at");
    if (!sessionUserId || !sessionToken || !sessionExpires) return null;

    const jCols = byTable.get("jwks");
    const jwksPubCol = jCols ? pick(jCols, "publicKey", "public_key") : null;

    neonAuthMetaCache = {
      sessionUserId,
      sessionToken,
      sessionExpires,
      userHasRole: uCols.has("role"),
      hasJwks: Boolean(jCols && jwksPubCol),
      jwksPubCol,
    };
    return neonAuthMetaCache;
  } catch {
    return null;
  }
}

async function getJwksMap(pool) {
  if (jwksCache && Date.now() - jwksCachedAt < 5 * 60_000) return jwksCache;
  const meta = await getNeonAuthMeta(pool);
  if (!meta?.hasJwks || !meta.jwksPubCol) return null;
  try {
    const res = await pool.query(`SELECT id, ${meta.jwksPubCol} AS pub FROM neon_auth.jwks`);
    const map = new Map();
    for (const row of res.rows) {
      if (!row.pub) continue;
      const jwk = typeof row.pub === "string" ? JSON.parse(row.pub) : row.pub;
      const keyObj = crypto.createPublicKey({ key: jwk, format: "jwk" });
      map.set(String(row.id), keyObj);
    }
    if (map.size > 0) {
      jwksCache = map;
      jwksCachedAt = Date.now();
      return map;
    }
  } catch {
    /* fallback to cookie / auth endpoint */
  }
  return null;
}

async function verifyBearerJwt(token, pool) {
  if (!token) return null;
  const parts = String(token).split(".");
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (typeof payload.exp === "number" && payload.exp * 1000 <= Date.now()) return null;
    const jwksMap = await getJwksMap(pool);
    if (!jwksMap) return null;

    const candidates =
      header.kid && jwksMap.has(String(header.kid))
        ? [jwksMap.get(String(header.kid))]
        : Array.from(jwksMap.values());
    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`);
    const signature = Buffer.from(parts[2], "base64url");

    for (const keyObj of candidates) {
      let valid = false;
      if (header.alg === "EdDSA" || keyObj.asymmetricKeyType === "ed25519") {
        valid = crypto.verify(null, signingInput, keyObj, signature);
      } else if (header.alg === "ES256" || keyObj.asymmetricKeyType === "ec") {
        valid = crypto.verify("sha256", signingInput, { key: keyObj, dsaEncoding: "ieee-p1363" }, signature);
      } else if (header.alg === "RS256" || keyObj.asymmetricKeyType === "rsa") {
        valid = crypto.verify("sha256", signingInput, keyObj, signature);
      }
      if (valid) {
        const userId = payload.sub || payload.user_id || payload.id;
        if (!userId) return null;
        return {
          userId: String(userId),
          email: payload.email ? String(payload.email) : "",
          authRole: payload.role ? String(payload.role) : null,
        };
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function authenticateCaller(headers, env, pool) {
  const cookieHeader = headers.cookie || headers.Cookie || "";
  const cookieTokens = parseCookieTokens(cookieHeader);

  // שכבה 1: אימות ישיר מול טבלת neon_auth.session במסד הנתונים
  for (const tok of cookieTokens) {
    const cached = sessionTokenCache.get(tok);
    if (cached && cached.cacheUntil > Date.now()) {
      return cached.identity;
    }
  }

  if (cookieTokens.length > 0) {
    const meta = await getNeonAuthMeta(pool);
    if (meta) {
      try {
        const roleSelect = meta.userHasRole ? 'u."role"::text AS auth_role' : "NULL::text AS auth_role";
        const res = await pool.query(
          `SELECT s.${meta.sessionToken}::text AS matched_token,
                  s.${meta.sessionUserId}::text AS user_id,
                  s.${meta.sessionExpires} AS expires_at,
                  u."email"::text AS email,
                  ${roleSelect}
           FROM neon_auth.session s
           JOIN neon_auth."user" u ON u."id"::text = s.${meta.sessionUserId}::text
           WHERE s.${meta.sessionToken}::text = ANY($1::text[])
             AND s.${meta.sessionExpires} > now()
           LIMIT 1`,
          [cookieTokens],
        );
        const row = res.rows[0];
        if (row?.user_id) {
          const identity = {
            userId: String(row.user_id),
            email: String(row.email || ""),
            authRole: row.auth_role ? String(row.auth_role) : null,
          };
          const expMs = row.expires_at ? new Date(row.expires_at).getTime() : Date.now() + 60_000;
          const cacheUntil = Math.min(expMs, Date.now() + 60_000);
          sessionTokenCache.set(String(row.matched_token), { identity, cacheUntil });
          return identity;
        }
      } catch {
        /* מעבר לשכבה 2 */
      }
    }
  }

  // שכבה 2: אימות קריפטוגרפי של Bearer JWT מול המפתחות הציבוריים ב-neon_auth.jwks
  const authHeader = headers.authorization || headers.Authorization || "";
  const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (bearerToken) {
    const verifiedJwt = await verifyBearerJwt(bearerToken, pool);
    if (verifiedJwt) return verifiedJwt;
  }

  // שכבה 3: גיבוי מול שרת Neon Auth עם העוגייה של הדפדפן
  const neonAuthUrl = resolveNeonAuthBase(env);
  if (neonAuthUrl && cookieHeader) {
    const cacheKey = `cookie:${crypto.createHash("sha256").update(cookieHeader).digest("hex")}`;
    const cached = sessionTokenCache.get(cacheKey);
    if (cached && cached.cacheUntil > Date.now()) {
      return cached.identity;
    }
    try {
      const res = await fetch(`${neonAuthUrl}/get-session`, {
        method: "GET",
        headers: { cookie: cookieHeader, accept: "application/json" },
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.user?.id) {
          const identity = {
            userId: String(data.user.id),
            email: String(data.user.email || ""),
            authRole: data.user.role ? String(data.user.role) : null,
          };
          sessionTokenCache.set(cacheKey, { identity, cacheUntil: Date.now() + 60_000 });
          return identity;
        }
      }
    } catch {
      /* ignore */
    }
  }

  return null;
}

async function resolveCallerContext(headers, env, pool) {
  const identity = await authenticateCaller(headers, env, pool);
  if (!identity) return null;

  const cached = callerContextCache.get(identity.userId);
  if (cached && cached.cacheUntil > Date.now()) {
    return cached.ctx;
  }

  const [profRes, permRes, crewRes] = await Promise.all([
    pool.query(`SELECT * FROM public.profiles WHERE id::text = $1 LIMIT 1`, [identity.userId]),
    pool.query(`SELECT module, can_view, can_edit FROM public.user_permissions WHERE user_id::text = $1`, [identity.userId]),
    pool.query(
      `SELECT id::text AS id FROM public.crew_members
       WHERE user_id::text = $1 OR (LOWER(TRIM(COALESCE(email, ''))) <> '' AND LOWER(TRIM(email)) = LOWER(TRIM($2)))`,
      [identity.userId, identity.email || ""],
    ),
  ]);

  const profile = profRes.rows[0] || null;
  const effectiveEmail = String(identity.email || profile?.email || "").trim().toLowerCase();
  const isSuperAdmin = effectiveEmail === OWNER_EMAIL;
  const isAdmin =
    isSuperAdmin ||
    identity.authRole === "admin" ||
    (profile?.role === "admin" && profile?.is_active !== false);
  const isApproved =
    isAdmin || (Boolean(profile) && profile.is_active !== false && profile.approval_status === "approved");

  const perms = new Map();
  for (const row of permRes.rows) {
    perms.set(String(row.module), {
      view: Boolean(row.can_view || row.can_edit),
      edit: Boolean(row.can_edit),
    });
  }

  const hasPerm = (mod, action = "view") => {
    if (isSuperAdmin || isAdmin) return true;
    const p = perms.get(mod);
    if (!p) return false;
    return action === "edit" ? p.edit : p.view;
  };

  const role = isAdmin ? "admin" : String(profile?.role || "sales");
  const fullScope = isAdmin || role === "admin" || role === "sales" || role === "accounting";
  const fullCalendar = isAdmin || Boolean(profile?.full_calendar_access) || role === "accounting";
  const crewMemberIds = crewRes.rows.map((r) => String(r.id));

  const ctx = {
    userId: identity.userId,
    email: effectiveEmail,
    profile,
    role,
    isSuperAdmin,
    isAdmin,
    isApproved,
    fullScope,
    fullCalendar,
    hasPerm,
    crewMemberIds,
  };

  callerContextCache.set(identity.userId, { ctx, cacheUntil: Date.now() + 10_000 });
  return ctx;
}

async function getPublicSchema(pool, forceRefresh = false) {
  if (!forceRefresh && publicSchemaCache && Date.now() - publicSchemaCachedAt < 60_000) {
    return publicSchemaCache;
  }
  const res = await pool.query(
    `SELECT table_name, column_name, data_type, udt_name
     FROM information_schema.columns
     WHERE table_schema = 'public'`,
  );
  const tables = new Map();
  for (const r of res.rows) {
    const tName = String(r.table_name);
    if (!tables.has(tName)) {
      tables.set(tName, { cols: new Set(), arrayCols: new Set() });
    }
    const entry = tables.get(tName);
    const cName = String(r.column_name);
    entry.cols.add(cName);
    if (String(r.data_type) === "ARRAY" || String(r.udt_name || "").startsWith("_")) {
      entry.arrayCols.add(cName);
    }
  }
  publicSchemaCache = tables;
  publicSchemaCachedAt = Date.now();
  return tables;
}

function parsePgArrayLiteral(str) {
  if (str === "{}") return [];
  const inner = str.slice(1, -1);
  const out = [];
  let cur = "";
  let inQuotes = false;
  let quotedToken = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (inQuotes) {
      if (ch === "\\" && i + 1 < inner.length) {
        cur += inner[++i];
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
      quotedToken = true;
    } else if (ch === ",") {
      out.push(!quotedToken && cur === "NULL" ? null : cur);
      cur = "";
      quotedToken = false;
    } else {
      cur += ch;
    }
  }
  out.push(!quotedToken && cur === "NULL" ? null : cur);
  return out;
}

function normalizePgRows(res, arrayCols) {
  const rows = res.rows || [];
  if (!rows.length) return [];

  const numericCols = [];
  const bigintCols = [];
  const numericArrayCols = [];

  for (const field of res.fields || []) {
    if (field.dataTypeID === 1700) numericCols.push(field.name);
    else if (field.dataTypeID === 20) bigintCols.push(field.name);
    else if (field.dataTypeID === 1231) numericArrayCols.push(field.name);
  }

  const hasSpecialArrayCols = arrayCols && arrayCols.size > 0;
  if (!numericCols.length && !bigintCols.length && !numericArrayCols.length && !hasSpecialArrayCols) {
    return rows;
  }

  return rows.map((row) => {
    const copy = { ...row };
    for (const c of numericCols) {
      if (copy[c] != null && typeof copy[c] === "string") {
        const n = Number(copy[c]);
        if (Number.isFinite(n)) copy[c] = n;
      }
    }
    for (const c of bigintCols) {
      if (copy[c] != null && typeof copy[c] === "string") {
        const n = Number(copy[c]);
        if (Number.isSafeInteger(n)) copy[c] = n;
      }
    }
    for (const c of numericArrayCols) {
      if (Array.isArray(copy[c])) {
        copy[c] = copy[c].map((v) => (v == null ? null : Number(v)));
      }
    }
    if (hasSpecialArrayCols) {
      for (const c of arrayCols) {
        const v = copy[c];
        if (typeof v === "string" && v.startsWith("{") && v.endsWith("}")) {
          copy[c] = parsePgArrayLiteral(v);
        }
      }
    }
    return copy;
  });
}

function buildAssignedEventSubquery(caller, params) {
  if (!caller.crewMemberIds.length) {
    return `(SELECT NULL::uuid WHERE FALSE)`;
  }
  params.push(caller.crewMemberIds);
  const cIdx = params.length;
  return `(
    SELECT s.event_id FROM public.shifts s
    WHERE s.event_id IS NOT NULL AND s.crew_member_id::text = ANY($${cIdx}::text[])
    UNION
    SELECT ed.event_id FROM public.event_day_crew edc
    JOIN public.event_days ed ON ed.id = edc.event_day_id
    WHERE edc.crew_member_id::text = ANY($${cIdx}::text[])
    UNION
    SELECT dt.event_id FROM public.dispatch_task_crew dtc
    JOIN public.dispatch_tasks dt ON dt.id = dtc.task_id
    WHERE dt.event_id IS NOT NULL AND dtc.crew_member_id::text = ANY($${cIdx}::text[])
  )`;
}

function applyRowAccessScope(table, tableMeta, caller, whereParts, params) {
  if (table === "profiles") {
    if (!caller.isApproved) {
      params.push(caller.userId);
      whereParts.push(`"id"::text = $${params.length}`);
    }
    return { allowed: true };
  }

  if (table === "user_permissions") {
    if (!caller.isAdmin && !caller.hasPerm("users", "view")) {
      params.push(caller.userId);
      whereParts.push(`"user_id"::text = $${params.length}`);
    }
    return { allowed: true };
  }

  if (!caller.isApproved) {
    return { allowed: false, status: 403, message: "החשבון ממתין לאישור מנהל" };
  }

  if (table === "invites" || table === "password_resets") {
    if (!caller.isAdmin && !caller.hasPerm("users", "view")) {
      return { allowed: false, status: 403, message: "אין הרשאה לצפות בנתוני ניהול משתמשים" };
    }
    return { allowed: true };
  }

  if (table === "finance_entries" || table === "paperless_documents" || table === "event_accounting_references") {
    if (!caller.isAdmin && caller.role !== "accounting" && !caller.hasPerm("finance", "view")) {
      return { allowed: false, status: 403, message: "אין הרשאה למודול הכספים" };
    }
    return { allowed: true };
  }

  if (
    table === "quotes" ||
    table === "quote_sections" ||
    table === "quote_items" ||
    table === "quote_versions" ||
    table === "quote_images" ||
    table === "quote_cc_settings"
  ) {
    if (
    !caller.fullScope &&
    !caller.hasPerm("quotes", "view") &&
    !caller.hasPerm("quotes", "edit") &&
    !caller.hasPerm("finance", "view")
  ) {
    return { allowed: false, status: 403, message: "אין הרשאה למודול הצעות המחיר" };
  }
  return { allowed: true };
  }
  if (table === "clients") {
    if (
      caller.fullScope ||
      caller.hasPerm("clients", "view") ||
      caller.hasPerm("quotes", "view") ||
      caller.hasPerm("office", "view") ||
      caller.hasPerm("finance", "view") ||
      caller.hasPerm("calendar", "view")
    ) {
      return { allowed: true };
    }
    const evSub = buildAssignedEventSubquery(caller, params);
    whereParts.push(`"id" IN (SELECT e.client_id FROM public.events e WHERE e.client_id IS NOT NULL AND e.id IN ${evSub})`);
    return { allowed: true };
  }

  if (table === "client_contacts") {
    if (
      caller.fullScope ||
      caller.hasPerm("clients", "view") ||
      caller.hasPerm("quotes", "view") ||
      caller.hasPerm("office", "view") ||
      caller.hasPerm("finance", "view") ||
      caller.hasPerm("calendar", "view")
    ) {
      return { allowed: true };
    }
    const evSub = buildAssignedEventSubquery(caller, params);
    whereParts.push(`"client_id" IN (SELECT e.client_id FROM public.events e WHERE e.client_id IS NOT NULL AND e.id IN ${evSub})`);
    return { allowed: true };
  }

  if (table === "events") {
    if (
      caller.fullCalendar ||
      caller.role === "warehouse" ||
      caller.hasPerm("office", "view") ||
      caller.hasPerm("finance", "view")
    ) {
      return { allowed: true };
    }
    const evSub = buildAssignedEventSubquery(caller, params);
    if (caller.role === "sales") {
      params.push(caller.userId);
      const uIdx = params.length;
      const salesPredicates = [`"sales_rep_id"::text = $${uIdx}`, `"id" IN ${evSub}`];
      if (tableMeta.cols.has("created_by")) {
        salesPredicates.push(`"created_by"::text = $${uIdx}`);
      }
      whereParts.push(`(${salesPredicates.join(" OR ")})`);
      return { allowed: true };
    }
    whereParts.push(`"id" IN ${evSub}`);
    return { allowed: true };
  }

  if (table === "time_entries") {
    if (!caller.isAdmin && caller.role !== "accounting" && !caller.hasPerm("attendance", "edit")) {
      params.push(caller.userId);
      whereParts.push(`"user_id"::text = $${params.length}`);
    }
    return { allowed: true };
  }

  if (table === "time_entry_additions") {
    if (!caller.isAdmin && caller.role !== "accounting" && !caller.hasPerm("attendance", "edit")) {
      params.push(caller.userId);
      whereParts.push(`"entry_id" IN (SELECT id FROM public.time_entries WHERE user_id::text = $${params.length})`);
    }
    return { allowed: true };
  }

  if (table === "user_documents") {
    if (!caller.isAdmin && !caller.hasPerm("users", "view") && !caller.hasPerm("users", "edit")) {
      params.push(caller.userId);
      whereParts.push(`"user_id"::text = $${params.length}`);
    }
    return { allowed: true };
  }

  if (table === "crew_documents") {
    if (!caller.isAdmin && !caller.hasPerm("crew", "view") && !caller.hasPerm("crew", "edit")) {
      if (!caller.crewMemberIds.length) {
        whereParts.push("FALSE");
      } else {
        params.push(caller.crewMemberIds);
        whereParts.push(`"crew_member_id"::text = ANY($${params.length}::text[])`);
      }
    }
    return { allowed: true };
  }

  return { allowed: true };
}

export async function handleDirectDataApi({ method, path, headers, json, env, pool }) {
  if (method !== "POST") {
    return { status: 405, body: { ok: false, message: "Method not allowed" } };
  }

  const caller = await resolveCallerContext(headers, env, pool);
  if (!caller) {
    return {
      status: 401,
      headers: { "cache-control": "no-store" },
      body: { ok: false, error: "unauthorized", message: "פג תוקף החיבור — התחבר מחדש" },
    };
  }

  let body = {};
  try {
    body = json() || {};
  } catch {
    return { status: 400, body: { ok: false, message: "מבנה בקשה לא תקין" } };
  }

  if (path === "/api/direct-data/invalidate-cache") {
    invalidateDirectDataCallerCache(body.all ? null : caller.userId);
    return { status: 200, headers: { "cache-control": "no-store" }, body: { ok: true } };
  }

  if (path === "/api/direct-data/rpc") {
    const fn = String(body.fn || "").trim();
    const args = body.args && typeof body.args === "object" ? body.args : {};

    if (fn === "is_super_admin") {
      return { status: 200, headers: { "cache-control": "no-store" }, body: { ok: true, data: caller.isSuperAdmin } };
    }
    if (fn === "is_admin") {
      return { status: 200, headers: { "cache-control": "no-store" }, body: { ok: true, data: caller.isAdmin } };
    }
    if (fn === "is_approved") {
      return { status: 200, headers: { "cache-control": "no-store" }, body: { ok: true, data: caller.isApproved } };
    }
    if (fn === "has_permission") {
      const mod = String(args.p_module || "");
      const act = String(args.p_action || "view") === "edit" ? "edit" : "view";
      return { status: 200, headers: { "cache-control": "no-store" }, body: { ok: true, data: caller.hasPerm(mod, act) } };
    }

    if (fn === "claim_invite") {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const claimsJson = JSON.stringify({ sub: caller.userId, email: caller.email, role: "authenticated" });
        await client.query(
          `SELECT set_config('request.jwt.claim.sub', $1, true),
                  set_config('request.jwt.claim.email', $2, true),
                  set_config('request.jwt.claims', $3, true)`,
          [caller.userId, caller.email, claimsJson],
        );
        const r = await client.query(`SELECT public.claim_invite() AS claimed`);
        await client.query("COMMIT");
        const claimed = r.rows[0]?.claimed === true;
        if (claimed) invalidateDirectDataCallerCache(caller.userId);
        return { status: 200, headers: { "cache-control": "no-store" }, body: { ok: true, data: claimed } };
      } catch {
        await client.query("ROLLBACK").catch(() => {});
        return { status: 200, headers: { "cache-control": "no-store" }, body: { ok: true, data: false } };
      } finally {
        client.release();
      }
    }

    if (fn === "event_crew_sheet") {
      if (!caller.isApproved) {
        return { status: 403, body: { ok: false, message: "אין הרשאה" } };
      }
      const eventId = String(args.p_event || "").trim();
      if (!eventId) {
        return { status: 200, headers: { "cache-control": "no-store" }, body: { ok: true, data: { items: [], crew: [] } } };
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const claimsJson = JSON.stringify({ sub: caller.userId, email: caller.email, role: "authenticated" });
        await client.query(
          `SELECT set_config('request.jwt.claim.sub', $1, true),
                  set_config('request.jwt.claim.email', $2, true),
                  set_config('request.jwt.claims', $3, true)`,
          [caller.userId, caller.email, claimsJson],
        );
        const r = await client.query(`SELECT public.event_crew_sheet($1::uuid) AS sheet`, [eventId]);
        await client.query("COMMIT");
        return {
          status: 200,
          headers: { "cache-control": "no-store" },
          body: { ok: true, data: r.rows[0]?.sheet ?? { items: [], crew: [] } },
        };
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        return { status: 500, body: { ok: false, message: err?.message || "שגיאה בטעינת דף צוות" } };
      } finally {
        client.release();
      }
    }

    return { status: 404, body: { ok: false, fallback: true, message: "Unknown RPC" } };
  }

  if (path === "/api/direct-data/query") {
    const table = String(body.table || "").trim();
    if (!ALLOWED_TABLES.has(table) || !IDENT_RE.test(table)) {
      return { status: 404, body: { ok: false, fallback: true, message: "Table not handled by direct gateway" } };
    }

    let schema = await getPublicSchema(pool, false);
    let tableMeta = schema.get(table);
    if (!tableMeta) {
      schema = await getPublicSchema(pool, true);
      tableMeta = schema.get(table);
    }
    if (!tableMeta) {
      return { status: 404, body: { ok: false, fallback: true, message: "Table not found in schema" } };
    }

    const rawSelect = String(body.select || "*").trim();
    const wantsEventsQuotesJoin =
      table === "events" && /quotes!quotes_event_id_fkey\s*\(\s*grand_total\s*,\s*created_at\s*\)/i.test(rawSelect);

    let selectSql = "*";
    if (!wantsEventsQuotesJoin && rawSelect !== "*") {
      if (/[()]/.test(rawSelect)) {
        return { status: 404, body: { ok: false, fallback: true, message: "Complex embedded select" } };
      }
      const requestedCols = rawSelect.split(",").map((c) => c.trim()).filter(Boolean);
      if (requestedCols.some((c) => c !== "*" && (!IDENT_RE.test(c) || !tableMeta.cols.has(c)))) {
        schema = await getPublicSchema(pool, true);
        tableMeta = schema.get(table) || tableMeta;
      }
      const safeCols = [];
      for (const c of requestedCols) {
        if (c === "*") {
          safeCols.push("*");
        } else if (IDENT_RE.test(c) && tableMeta.cols.has(c)) {
          safeCols.push(`"${c}"`);
        } else {
          return { status: 400, body: { ok: false, message: `עמודה לא קיימת: ${c}` } };
        }
      }
      selectSql = safeCols.length ? safeCols.join(", ") : "*";
    }

    const whereParts = [];
    const params = [];

    const scopeCheck = applyRowAccessScope(table, tableMeta, caller, whereParts, params);
    if (!scopeCheck.allowed) {
      return { status: scopeCheck.status || 403, body: { ok: false, message: scopeCheck.message || "אין הרשאה" } };
    }

    const filters = Array.isArray(body.filters) ? body.filters : [];
    for (const f of filters) {
      const col = String(f?.col || "").trim();
      const op = String(f?.op || "").trim();
      if (!IDENT_RE.test(col) || !tableMeta.cols.has(col)) {
        return { status: 400, body: { ok: false, message: `סינון לפי עמודה לא חוקית: ${col}` } };
      }

      if (op === "eq") {
        params.push(f.val);
        whereParts.push(`"${col}" = $${params.length}`);
      } else if (op === "neq") {
        params.push(f.val);
        whereParts.push(`"${col}" <> $${params.length}`);
      } else if (op === "gt") {
        params.push(f.val);
        whereParts.push(`"${col}" > $${params.length}`);
      } else if (op === "gte") {
        params.push(f.val);
        whereParts.push(`"${col}" >= $${params.length}`);
      } else if (op === "lt") {
        params.push(f.val);
        whereParts.push(`"${col}" < $${params.length}`);
      } else if (op === "lte") {
        params.push(f.val);
        whereParts.push(`"${col}" <= $${params.length}`);
      } else if (op === "like") {
        params.push(String(f.val ?? ""));
        whereParts.push(`"${col}"::text LIKE $${params.length}`);
      } else if (op === "ilike") {
        params.push(String(f.val ?? ""));
        whereParts.push(`"${col}"::text ILIKE $${params.length}`);
      } else if (op === "is") {
        if (f.val === "null" || f.val === null) whereParts.push(`"${col}" IS NULL`);
        else if (f.val === "true" || f.val === true) whereParts.push(`"${col}" IS TRUE`);
        else if (f.val === "false" || f.val === false) whereParts.push(`"${col}" IS FALSE`);
        else return { status: 400, body: { ok: false, message: "ערך IS לא תקין" } };
      } else if (op === "in") {
        const arr = Array.isArray(f.val) ? f.val : [];
        if (arr.length === 0) {
          whereParts.push("FALSE");
        } else {
          params.push(arr.map((v) => String(v)));
          whereParts.push(`"${col}"::text = ANY($${params.length}::text[])`);
        }
      } else {
        return { status: 404, body: { ok: false, fallback: true, message: `Unsupported filter op: ${op}` } };
      }
    }

    const orderClauses = [];
    const orders = Array.isArray(body.orders) ? body.orders : [];
    for (const o of orders) {
      const col = String(o?.col || "").trim();
      if (!IDENT_RE.test(col) || !tableMeta.cols.has(col)) continue;
      orderClauses.push(`"${col}" ${o?.ascending === false ? "DESC" : "ASC"}`);
    }

    let sql = `SELECT ${selectSql} FROM public."${table}"`;
    if (whereParts.length > 0) sql += ` WHERE ${whereParts.join(" AND ")}`;
    if (orderClauses.length > 0) sql += ` ORDER BY ${orderClauses.join(", ")}`;

    if (body.limit != null && Number.isFinite(Number(body.limit))) {
      params.push(Math.max(0, Math.min(50_000, Math.floor(Number(body.limit)))));
      sql += ` LIMIT $${params.length}`;
    }
    if (body.offset != null && Number.isFinite(Number(body.offset))) {
      params.push(Math.max(0, Math.floor(Number(body.offset))));
      sql += ` OFFSET $${params.length}`;
    }

    const res = await pool.query(sql, params);
    let rows = normalizePgRows(res, tableMeta.arrayCols);

    if (wantsEventsQuotesJoin && rows.length > 0) {
      const eventIds = rows.map((r) => String(r.id)).filter(Boolean);
      const qRes = await pool.query(
        `SELECT event_id::text AS event_id, grand_total, created_at
         FROM public.quotes
         WHERE event_id::text = ANY($1::text[])
         ORDER BY created_at DESC`,
        [eventIds],
      );
      const qRows = normalizePgRows(qRes, null);
      const quotesByEvent = new Map();
      for (const q of qRows) {
        const list = quotesByEvent.get(q.event_id) || [];
        list.push({ grand_total: q.grand_total, created_at: q.created_at });
        quotesByEvent.set(q.event_id, list);
      }
      rows = rows.map((ev) => ({
        ...ev,
        quotes: quotesByEvent.get(String(ev.id)) || [],
      }));
    }

    if (body.single === true) {
      if (!rows.length) {
        return {
          status: 406,
          headers: { "cache-control": "no-store" },
          body: { ok: false, code: "PGRST116", message: "הרשומה המבוקשת לא נמצאה" },
        };
      }
      return {
        status: 200,
        headers: { "cache-control": "no-store" },
        body: { ok: true, data: rows[0] },
      };
    }

    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: { ok: true, data: rows },
    };
  }

  return { status: 404, body: { ok: false, message: "Direct data route not found" } };
}
// END OF FILE - server/direct-data.mjs
