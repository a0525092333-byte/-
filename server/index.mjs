import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import handler from "./routes.mjs";
import { handleWhatsappApi } from "./whatsapp.mjs";
import { handleEventReportApi } from "./event-report.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.resolve(rootDir, "dist");

for (const envFile of [".env.local", ".env"]) {
  const fullPath = path.join(rootDir, envFile);
  if (fs.existsSync(fullPath)) {
    const lines = fs.readFileSync(fullPath, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, "");
      if (!(key in process.env)) process.env[key] = val;
    }
  }
}

process.env.NEON_DATA_API_URL = process.env.NEON_DATA_API_URL || process.env.VITE_NEON_DATA_API_URL || "";

// משאירים רק date (1082) ו-time (1083) כמחרוזות; timestamp/timestamptz חוזרים כ-Date תקני עבור מנוע הגיבוי
for (const oid of [1082, 1083]) {
  pg.types.setTypeParser(oid, (val) => val);
}

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

function normalizeBackupRow(table, row) {
  const r = { ...row };
  if (table === "events") {
    if (r.total_amount == null) r.total_amount = 0;
    if (!r.event_type) r.event_type = "אחר";
    if (!["ממתין לסגירה", "נסגר", "ממתין לתשלום", "שולם"].includes(r.status)) r.status = "ממתין לסגירה";
  } else if (table === "crew_members") {
    if (r.role_title == null) r.role_title = "";
    if (!Array.isArray(r.crew_roles)) r.crew_roles = [];
    if (r.is_active == null) r.is_active = true;
  } else if (table === "company_settings") {
    if (!Array.isArray(r.default_terms)) r.default_terms = [];
    if (r.quote_number_prefix == null) r.quote_number_prefix = "";
    if (r.default_vat_rate == null) r.default_vat_rate = 18;
  } else if (table === "quotes") {
    if (!Array.isArray(r.terms)) r.terms = [];
    if (r.discount_value == null) r.discount_value = 0;
    if (r.vat_rate == null) r.vat_rate = 18;
    if (!r.currency) r.currency = "ILS";
  } else if (table === "profiles") {
    if (!r.full_name) r.full_name = r.email || "משתמש";
  }
  return r;
}

const db = {
  async query(text, params = []) {
    const res = await pool.query(text, params);
    const snapMatch =
      params.length === 0 && typeof text === "string"
        ? text.match(/^SELECT "[^"]+".*FROM public\."([a-z_]+)"$/)
        : null;
    if (snapMatch) {
      const tbl = snapMatch[1];
      return res.rows.map((row) => normalizeBackupRow(tbl, row));
    }
    return res.rows;
  },
  async transaction(statements) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const results = [];
      for (const stmt of statements) {
        const res = await client.query(stmt.text, stmt.params ?? []);
        results.push(res.rows);
      }
      await client.query("COMMIT");
      return results;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  },
};

const sseClients = new Set();
let liveSyncSeq = 1;
let lastSyncPayload = { seq: liveSyncSeq, scopes: ["all"], senderId: "boot", ts: Date.now() };

function broadcastLiveSync(scopes, senderId) {
  liveSyncSeq += 1;
  const cleanScopes = Array.isArray(scopes) && scopes.length
    ? scopes.map((s) => String(s || "all").slice(0, 32)).slice(0, 12)
    : ["all"];
  lastSyncPayload = {
    seq: liveSyncSeq,
    scopes: cleanScopes,
    senderId: String(senderId || "").slice(0, 64),
    ts: Date.now(),
  };
  const frame = `data: ${JSON.stringify(lastSyncPayload)}\n\n`;
  for (const clientRes of sseClients) {
    try {
      clientRes.write(frame);
    } catch {
      sseClients.delete(clientRes);
    }
  }
}

setInterval(() => {
  if (!sseClients.size) return;
  for (const clientRes of sseClients) {
    try {
      clientRes.write(`: ping ${Date.now()}\n\n`);
    } catch {
      sseClients.delete(clientRes);
    }
  }
}, 20_000).unref();

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const server = http.createServer(async (req, res) => {
  const proto = req.headers["x-forwarded-proto"] || "http";
  const host = req.headers.host || "localhost:3000";
  const url = new URL(req.url || "/", `${proto}://${host}`);

  if (req.method === "GET" && url.pathname === "/api/live-sync/stream") {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write(`data: ${JSON.stringify({ type: "hello", seq: liveSyncSeq, ts: Date.now() })}\n\n`);
    sseClients.add(res);
    req.on("close", () => {
      sseClients.delete(res);
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/live-sync/state") {
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(JSON.stringify(lastSyncPayload));
    return;
  }

  if (url.pathname.startsWith("/api/")) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks);
    const json = () => (rawBody.length ? JSON.parse(rawBody.toString("utf8")) : {});

    if (req.method === "POST" && url.pathname === "/api/live-sync/notify") {
      let body = {};
      try {
        body = json() || {};
      } catch {
        body = {};
      }
      broadcastLiveSync(body.scopes, body.senderId);
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: true, seq: liveSyncSeq }));
      return;
    }

    const eventReportMatch = req.method === "GET" ? url.pathname.match(/^\/api\/events\/([^/]+)\/report$/) : null;

    const result = eventReportMatch
      ? await handleEventReportApi({
          headers: req.headers,
          env: process.env,
          db,
          id: eventReportMatch[1],
        })
      : url.pathname.startsWith("/api/whatsapp/")
        ? await handleWhatsappApi({
            method: req.method || "GET",
            path: url.pathname,
            url,
            headers: req.headers,
            rawBody,
            json,
            env: process.env,
            db,
          })
        : await handler({
            method: req.method || "GET",
            path: url.pathname,
            url,
            headers: req.headers,
            rawBody,
            json,
            env: process.env,
            db,
          });

    if (req.method === "POST" && (result.status || 200) < 400 && url.pathname.startsWith("/api/whatsapp/send")) {
      broadcastLiveSync(["office"], "server-wa");
    }
    if (req.method === "POST" && (result.status || 200) < 400 && url.pathname === "/api/quotes/save") {
      broadcastLiveSync(["quotes", "events", "office"], "server-quote");
    }

    const outHeaders = { ...(result.headers || {}) };
    const isRaw = typeof result.body === "string" || Buffer.isBuffer(result.body);
    if (!outHeaders["content-type"] && !outHeaders["Content-Type"]) {
      outHeaders["content-type"] = "application/json; charset=utf-8";
    }
    res.writeHead(result.status || 200, outHeaders);
    res.end(isRaw ? result.body : JSON.stringify(result.body ?? {}));
    return;
  }

  let filePath = path.join(distDir, url.pathname === "/" ? "index.html" : url.pathname);
  if (!filePath.startsWith(distDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(distDir, "index.html");
  }
  if (!fs.existsSync(filePath)) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Build dist/ not found. Run pnpm build first.");
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { "content-type": MIME_TYPES[ext] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
});

const port = Number(process.env.PORT || 3000);
server.listen(port, () => {
  console.log(`Nes Multimedia server running on port ${port}`);
});
// END OF FILE - server/index.mjs
