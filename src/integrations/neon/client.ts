import { getAccessToken, invalidateAccessToken, isUserSignedIn } from "./auth";
import { notifyDataChanged, scopeForTable } from "@/lib/data-events";

const DATA_API_URL: string = import.meta.env.VITE_NEON_DATA_API_URL;
const AUTH_URL = "/api/auth";

const configured = Boolean(DATA_API_URL && AUTH_URL);

export async function dataApiToken(forceRefresh = false): Promise<string> {
  const userToken = await getAccessToken(forceRefresh);
  if (userToken) return userToken;
  if (isUserSignedIn()) {
    throw new Error("מחדש חיבור לשרת הנתונים — נסה שוב בעוד רגע.");
  }
  throw new Error("נא להתחבר למערכת.");
}

const enc = encodeURIComponent;
export type Result<T> = { data: T | null; error: { message: string; code?: string } | null };
type Method = "GET" | "POST" | "PATCH" | "DELETE";
type StructuredFilter = { col: string; op: string; val: unknown };
type StructuredOrder = { col: string; ascending: boolean };

class Query<T = any> implements PromiseLike<Result<T>> {
  private _filters: string[] = [];
  private _structuredFilters: StructuredFilter[] = [];
  private _select = "*";
  private _orders: string[] = [];
  private _structuredOrders: StructuredOrder[] = [];
  private _limit?: number;
  private _offset?: number;
  private _single = false;
  private _signal?: AbortSignal;
  private _method: Method = "GET";
  private _body?: unknown;
  private _prefer: string[] = [];

  constructor(private table: string) {}

  private f(col: string, op: string, val: unknown) {
    this._filters.push(`${col}=${op}.${enc(String(val))}`);
    this._structuredFilters.push({ col, op, val });
    return this;
  }
  eq(col: string, val: unknown) { return this.f(col, "eq", val); }
  neq(col: string, val: unknown) { return this.f(col, "neq", val); }
  gt(col: string, val: unknown) { return this.f(col, "gt", val); }
  gte(col: string, val: unknown) { return this.f(col, "gte", val); }
  lt(col: string, val: unknown) { return this.f(col, "lt", val); }
  lte(col: string, val: unknown) { return this.f(col, "lte", val); }
  like(col: string, val: string) { return this.f(col, "like", val); }
  ilike(col: string, val: string) { return this.f(col, "ilike", val); }
  is(col: string, val: "null" | "true" | "false") {
    this._filters.push(`${col}=is.${val}`);
    this._structuredFilters.push({ col, op: "is", val });
    return this;
  }
  in(col: string, vals: unknown[]) {
    this._filters.push(`${col}=in.(${vals.map((v) => enc(String(v))).join(",")})`);
    this._structuredFilters.push({ col, op: "in", val: vals });
    return this;
  }

  select(cols = "*") {
    this._select = cols;
    if (this._method !== "GET") this._prefer.push("return=representation");
    return this;
  }
  order(col: string, opts?: { ascending?: boolean }) {
    const asc = opts?.ascending !== false;
    this._orders.push(`${col}.${asc ? "asc" : "desc"}`);
    this._structuredOrders.push({ col, ascending: asc });
    return this;
  }
  limit(n: number) { this._limit = n; return this; }
  offset(n: number) { this._offset = n; return this; }
  single() { this._single = true; return this; }
  signal(signal: AbortSignal) { this._signal = signal; return this; }

  insert(values: unknown) { this._method = "POST"; this._body = values; return this; }
  update(values: unknown) { this._method = "PATCH"; this._body = values; return this; }
  upsert(values: unknown) {
    this._method = "POST";
    this._body = values;
    this._prefer.push("resolution=merge-duplicates");
    return this;
  }
  delete() { this._method = "DELETE"; return this; }

  private buildUrl(): string {
    const parts: string[] = [];
    const wantsRows = this._method === "GET" || this._prefer.includes("return=representation");
    if (wantsRows && this._select) {
      parts.push(`select=${this._select.split(",").map((c) => enc(c.trim())).join(",")}`);
    }
    parts.push(...this._filters);
    if (this._orders.length) parts.push(`order=${this._orders.join(",")}`);
    if (this._limit != null) parts.push(`limit=${this._limit}`);
    if (this._offset != null) parts.push(`offset=${this._offset}`);
    return `${DATA_API_URL}/${this.table}${parts.length ? `?${parts.join("&")}` : ""}`;
  }

  private async runDirectGet(signal: AbortSignal): Promise<{ handled: true; result: Result<T> } | { handled: false }> {
    const payload = JSON.stringify({
      table: this.table,
      select: this._select,
      filters: this._structuredFilters,
      orders: this._structuredOrders,
      limit: this._limit ?? null,
      offset: this._offset ?? null,
      single: this._single,
    });

    let res = await fetch("/api/direct-data/query", {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: payload,
      signal,
    });

    if (res.status === 401 && isUserSignedIn()) {
      const token = await getAccessToken(false).catch(() => null);
      if (token) {
        res = await fetch("/api/direct-data/query", {
          method: "POST",
          credentials: "include",
          cache: "no-store",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            authorization: `Bearer ${token}`,
          },
          body: payload,
          signal,
        });
      }
    }

    const text = await res.text();
    const json = text ? JSON.parse(text) : null;

    if (res.status === 404 && json?.fallback === true) {
      return { handled: false };
    }
    if (!res.ok || !json?.ok) {
      return {
        handled: true,
        result: {
          data: null,
          error: { message: json?.message || res.statusText || "שגיאה בטעינת נתונים", code: json?.code },
        },
      };
    }
    return {
      handled: true,
      result: { data: (json.data as T) ?? null, error: null },
    };
  }

  private async runOnce(signal: AbortSignal): Promise<{ res: Response; text: string; usedToken: string }> {
    const token = await dataApiToken(false);
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      accept: this._single ? "application/vnd.pgrst.object+json" : "application/json",
    };
    if (this._body !== undefined) headers["content-type"] = "application/json";
    if (this._prefer.length) headers["prefer"] = [...new Set(this._prefer)].join(",");
    const res = await fetch(this.buildUrl(), {
      method: this._method,
      headers,
      body: this._body !== undefined ? JSON.stringify(this._body) : undefined,
      signal,
    });
    const text = await res.text();
    return { res, text, usedToken: token };
  }

  private async exec(): Promise<Result<T>> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30_000);
    if (this._signal) {
      if (this._signal.aborted) ctrl.abort();
      else this._signal.addEventListener("abort", () => ctrl.abort(), { once: true });
    }
    try {
      if (this._method === "GET") {
        const direct = await this.runDirectGet(ctrl.signal);
        if (direct.handled) return direct.result;
      }

      if (!configured) return { data: null, error: { message: "Backend not configured yet (preview)." } };

      let { res, text } = await this.runOnce(ctrl.signal);
      if (res.status === 401 && isUserSignedIn()) {
        invalidateAccessToken();
        ({ res, text } = await this.runOnce(ctrl.signal));
      }
      const json = text ? JSON.parse(text) : null;
      if (!res.ok) return { data: null, error: { message: json?.message || res.statusText, code: json?.code } };
      if (this._method !== "GET") notifyDataChanged(scopeForTable(this.table));
      return { data: (json as T) ?? null, error: null };
    } catch (e: any) {
      const aborted = e?.name === "AbortError";
      if (aborted && this._signal?.aborted) {
        return { data: null, error: null };
      }
      return {
        data: null,
        error: {
          message: aborted
            ? "הבקשה ארכה יותר מדי. בדוק את החיבור ונסה שוב."
            : e?.message || "לא הצלחנו להתחבר לנתונים — בדוק את החיבור ונסה שוב.",
        },
      };
    } finally {
      clearTimeout(timer);
    }
  }

  then<R1 = Result<T>, R2 = never>(
    onfulfilled?: ((v: Result<T>) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    return this.exec().then(onfulfilled, onrejected);
  }
}

const DIRECT_RPCS = new Set([
  "is_super_admin",
  "is_admin",
  "is_approved",
  "has_permission",
  "claim_invite",
  "event_crew_sheet",
]);

export async function rpc<T = unknown>(
  fn: string,
  args?: Record<string, unknown>,
): Promise<Result<T>> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30_000);
  try {
    if (DIRECT_RPCS.has(fn)) {
      const payload = JSON.stringify({ fn, args: args ?? {} });
      let directRes = await fetch("/api/direct-data/rpc", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: payload,
        signal: ctrl.signal,
      });
      if (directRes.status === 401 && isUserSignedIn()) {
        const token = await getAccessToken(false).catch(() => null);
        if (token) {
          directRes = await fetch("/api/direct-data/rpc", {
            method: "POST",
            credentials: "include",
            cache: "no-store",
            headers: {
              "content-type": "application/json",
              accept: "application/json",
              authorization: `Bearer ${token}`,
            },
            body: payload,
            signal: ctrl.signal,
          });
        }
      }
      const directText = await directRes.text();
      const directJson = directText ? JSON.parse(directText) : null;
      if (!(directRes.status === 404 && directJson?.fallback === true)) {
        if (!directRes.ok || !directJson?.ok) {
          return { data: null, error: { message: directJson?.message || directRes.statusText } };
        }
        return { data: (directJson.data as T) ?? null, error: null };
      }
    }

    if (!configured) return { data: null, error: { message: "המערכת עדיין לא מחוברת לנתונים. נסה שוב מאוחר יותר." } };

    let token = await dataApiToken(false);
    let res = await fetch(`${DATA_API_URL}/rpc/${fn}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(args ?? {}),
      signal: ctrl.signal,
    });
    if (res.status === 401 && isUserSignedIn()) {
      invalidateAccessToken();
      token = await dataApiToken(false);
      res = await fetch(`${DATA_API_URL}/rpc/${fn}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(args ?? {}),
        signal: ctrl.signal,
      });
    }
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok) return { data: null, error: { message: json?.message || res.statusText, code: json?.code } };
    return { data: (json as T) ?? null, error: null };
  } catch (e: any) {
    const aborted = e?.name === "AbortError";
    return {
      data: null,
      error: {
        message: aborted
          ? "הבקשה ארכה יותר מדי. בדוק את החיבור ונסה שוב."
          : e?.message || "לא הצלחנו להתחבר לנתונים — בדוק את החיבור ונסה שוב.",
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

export const db = {
  from<T = any>(table: string) { return new Query<T>(table); },
  rpc,
};
// END OF FILE - src/integrations/neon/client.ts
