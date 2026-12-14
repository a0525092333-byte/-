import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import handler from "./routes.mjs";
import { handleWhatsappApi } from "./whatsapp.mjs";
import { handleEventReportApi } from "./event-report.mjs";
import { handleBackupApi } from "./backup.mjs";
import { handlePaperlessApi } from "./paperless.mjs";
import { handleAttendanceReceiptsApi } from "./attendance-receipts.mjs";
import {
  OFFICIAL_OFFICE_EMAIL,
  handleOfficeMailApi,
  injectWhatsappBadgeIntoQuotePdf,
  syncOfficialOfficeSettings,
} from "./office-mail.mjs";
import { initEntitySync } from "./entity-sync.mjs";
import { ensureQuoteConfidentialTables, handleQuoteConfidentialApi } from "./quote-confidential.mjs";
import {
  guardPaperlessTaxInvoice,
  handleAccountingHubApi,
  syncAccountingRolePermissions,
} from "./accounting-hub.mjs";
import { handleLedRobotRoute } from "./led-robot.mjs";

const directDataMod = await import("./direct-data.mjs").catch(() => null);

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
process.env.INVITE_FROM_EMAIL = OFFICIAL_OFFICE_EMAIL;

for (const oid of [1082, 1083]) {
  pg.types.setTypeParser(oid, (val) => val);
}

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

const db = {
  async query(text, params = []) {
    const res = await pool.query(text, params);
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

void syncOfficialOfficeSettings(db);
void initEntitySync(db);
void syncAccountingRolePermissions(db);
void ensureQuoteConfidentialTables(db).catch((err) =>
  console.error("[quote-confidential] table init warning:", err?.message || err),
);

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
      try { body = json() || {}; } catch { body = {}; }
      if (
        directDataMod?.invalidateDirectDataCallerCache &&
        Array.isArray(body.scopes) &&
        (body.scopes.includes("users") || body.scopes.includes("crew") || body.scopes.includes("all"))
      ) {
        directDataMod.invalidateDirectDataCallerCache();
      }
      broadcastLiveSync(body.scopes, body.senderId);
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: true, seq: liveSyncSeq }));
      return;
    }

    const reqCtx = {
      method: req.method || "GET",
      path: url.pathname,
      url,
      headers: req.headers,
      rawBody,
      json,
      env: process.env,
      db,
      pool,
    };

    const eventReportMatch = req.method === "GET" ? url.pathname.match(/^\/api\/events\/([^/]+)\/report$/) : null;

    let result;
    try {
      const accountingHubRes = await handleAccountingHubApi(reqCtx);
      if (accountingHubRes) {
        result = accountingHubRes;
      } else {
        const confidentialRes = await handleQuoteConfidentialApi(reqCtx);
        if (confidentialRes) {
          result = confidentialRes;
        } else {
          const officeMailRes = await handleOfficeMailApi(reqCtx);
          if (officeMailRes) {
            result = officeMailRes;
          } else if (url.pathname.startsWith("/api/led-robot/")) {
            result = (await handleLedRobotRoute(reqCtx)) || {
              status: 404,
              body: { ok: false, error: "not_found", message: "נתיב רובוט הלדים לא נמצא" },
            };
          } else if (url.pathname.startsWith("/api/direct-data/")) {
            result = directDataMod?.handleDirectDataApi
              ? await directDataMod.handleDirectDataApi(reqCtx)
              : { status: 404, body: { ok: false, fallback: true, message: "Direct data gateway not installed" } };
          } else if (url.pathname.startsWith("/api/attendance/receipts")) {
            result = await handleAttendanceReceiptsApi(reqCtx);
          } else if (eventReportMatch) {
            result = await handleEventReportApi({ headers: req.headers, env: process.env, db, id: eventReportMatch[1] });
          } else if (url.pathname.startsWith("/api/backup/")) {
            result = await handleBackupApi({ ...reqCtx, fallbackHandler: handler, reqCtx });
          } else if (url.pathname.startsWith("/api/paperless/")) {
            const taxIdBlock =
              req.method === "POST" && url.pathname === "/api/paperless/issue"
                ? await guardPaperlessTaxInvoice(reqCtx)
                : null;
            result = taxIdBlock || (await handlePaperlessApi(reqCtx));
          } else if (url.pathname.startsWith("/api/whatsapp/")) {
            result = await handleWhatsappApi(reqCtx);
            if (
              url.pathname.startsWith("/api/whatsapp/doc/") &&
              Buffer.isBuffer(result?.body) &&
              String(result?.headers?.["content-type"] || "").includes("application/pdf")
            ) {
              result = { ...result, body: injectWhatsappBadgeIntoQuotePdf(result.body) };
            }
          } else {
            result = await handler(reqCtx);
          }
        }
      }
    } catch (err) {
      console.error("[server] unhandled error", url.pathname, err);
      result = { status: 500, body: { ok: false, error: "server", message: err?.message || "שגיאת שרת פנימית" } };
    }

    if (
      directDataMod?.invalidateDirectDataCallerCache &&
      req.method === "POST" &&
      (result.status || 200) < 400 &&
      url.pathname === "/api/users/permission-reset"
    ) {
      directDataMod.invalidateDirectDataCallerCache();
    }
    if (req.method === "POST" && (result.status || 200) < 400 && url.pathname.startsWith("/api/whatsapp/send")) {
      broadcastLiveSync(["office"], "server-wa");
    }
    if (req.method === "POST" && (result.status || 200) < 400 && url.pathname === "/api/quotes/save") {
      broadcastLiveSync(["quotes", "events", "clients", "office"], "server-quote");
    }
    if (req.method === "POST" && (result.status || 200) < 400 && url.pathname === "/api/paperless/issue") {
      broadcastLiveSync(["quotes", "events", "finance"], "server-paperless");
    }
    if (req.method === "POST" && (result.status || 200) < 400 && /^\/api\/quotes\/[^/]+\/confidential$/.test(url.pathname)) {
      broadcastLiveSync(["quotes", "events", "finance"], "server-confidential");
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
