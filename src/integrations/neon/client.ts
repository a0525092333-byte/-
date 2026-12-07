import { getAccessToken, invalidateAccessToken, isUserSignedIn, refreshSession } from "./auth";
import { notifyDataChanged, scopeForTable } from "@/lib/data-events";

const DATA_API_URL: string = import.meta.env.VITE_NEON_DATA_API_URL;
const AUTH_URL = "/api/auth";

const configured = Boolean(DATA_API_URL && AUTH_URL);

const TRANSIENT_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * מערכת פנימית מאובטחת — לעולם לא שולחים שאילתות עם טוקן אנונימי!
 * טוקן אנונימי גורם ל-RLS להחזיר 200 OK עם מערך ריק ([]) שמוחק את היומן ואנשי הקשר מהמסך.
 * אם הטוקן טרם מוכן או פג, מנסים לשחזר אימות ואם עדיין אין טוקן זורקים שגיאה כדי ש-React Query
 * ישמור את הנתונים הקיימים על המסך וינסה שוב אוטומטית.
 */
export async function dataApiToken(forceRefresh = false): Promise<string> {
  const userToken = await getAccessToken(forceRefresh);
  if (userToken) return userToken;

  const recoveredUser = await refreshSession();
  if (recoveredUser) {
    const retriedToken = await getAccessToken(true);
    if (retriedToken) return retriedToken;
  }

  if (isUserSignedIn()) {
    throw new Error("מחבר מחדש את אימות המשתמש — מנסה שוב אוטומטית…");
  }
  throw new Error("נא להתחבר למערכת כדי לטעון נתונים.");
}

const enc = encodeURIComponent;
export type Result<T> = { data: T | null; error: { message: string; code?: string } | null };
type Method = "GET" | "POST" | "PATCH" | "DELETE";

function isJwtAuthFailure(status: number, bodyText: string): boolean {
  if (status === 401) return true;
  if (status === 403 && /jwt|expired|token|PGRST301|PGRST302/i.test(bodyText)) return true;
  return false;
}

class Query<T = any> implements PromiseLike<Result<T>> {
  private _filters: string[] = [];
  private _select = "*";
  private _order?: string;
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
    return this;
  }
  in(col: string, vals: unknown[]) {
    this._filters.push(`${col}=in.(${vals.map((v) => enc(String(v))).join(",")})`);
    return this;
  }

  select(cols = "*") {
    this._select = cols;
    if (this._method !== "GET") this._prefer.push("return=representation");
    return this;
  }
  order(col: string, opts?: { ascending?: boolean }) {
    this._order = `${col}.${opts?.ascending === false ? "desc" : "asc"}`;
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
    if (this._order) parts.push(`order=${this._order}`);
    if (this._limit != null) parts.push(`limit=${this._limit}`);
    if (this._offset != null) parts.push(`offset=${this._offset}`);
    return `${DATA_API_URL}/${this.table}${parts.length ? `?${parts.join("&")}` : ""}`;
  }

  private async runOnce(forceFreshToken: boolean, signal: AbortSignal): Promise<{ res: Response; text: string }> {
    const token = await dataApiToken(forceFreshToken);
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      accept: this._single ? "application/vnd.pgrst.object+json" : "application/json",
    };
    if (this._body !== undefined) headers["content-type"] = "application/json";
    if (this._prefer.length) headers["prefer"] = [...new Set(this._prefer)].join(",");
    const res = await fetch(this.buildUrl(), {
      method: this._method,
      headers,
      cache: "no-store",
      body: this._body !== undefined ? JSON.stringify(this._body) : undefined,
      signal,
    });
    const text = await res.text();
    return { res, text };
  }

  private async exec(): Promise<Result<T>> {
    if (!configured) return { data: null, error: { message: "Backend not configured yet (preview)." } };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    if (this._signal) {
      if (this._signal.aborted) ctrl.abort();
      else this._signal.addEventListener("abort", () => ctrl.abort(), { once: true });
    }

    const canAutoRetry = this._method === "GET";
    const maxAttempts = canAutoRetry ? 3 : 2;

    try {
      let forceFresh = false;
      let lastRes: Response | null = null;
      let lastText = "";

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          const { res, text } = await this.runOnce(forceFresh, ctrl.signal);
          lastRes = res;
          lastText = text;

          if (isJwtAuthFailure(res.status, text) && attempt < maxAttempts - 1) {
            invalidateAccessToken();
            forceFresh = true;
            continue;
          }

          if (canAutoRetry && TRANSIENT_HTTP_STATUSES.has(res.status) && attempt < maxAttempts - 1) {
            await sleep(attempt === 0 ? 450 : 1100);
            continue;
          }

          break;
        } catch (fetchErr: any) {
          if (fetchErr?.name === "AbortError" || attempt >= maxAttempts - 1 || !canAutoRetry) {
            throw fetchErr;
          }
          await sleep(attempt === 0 ? 450 : 1100);
        }
      }

      if (!lastRes) {
        return { data: null, error: { message: "לא הצלחנו להתחבר לנתונים — בדוק את החיבור ונסה שוב." } };
      }

      let json: any = null;
      try {
        json = lastText ? JSON.parse(lastText) : null;
      } catch {
        json = null;
      }

      if (!lastRes.ok) {
        return { data: null, error: { message: json?.message || lastRes.statusText, code: json?.code } };
      }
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

export async function rpc<T = unknown>(
  fn: string,
  args?: Record<string, unknown>,
): Promise<Result<T>> {
  if (!configured) return { data: null, error: { message: "המערכת עדיין לא מחוברת לנתונים. נסה שוב מאוחר יותר." } };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    let forceFresh = false;
    let lastRes: Response | null = null;
    let lastText = "";

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const token = await dataApiToken(forceFresh);
        const res = await fetch(`${DATA_API_URL}/rpc/${fn}`, {
          method: "POST",
          cache: "no-store",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify(args ?? {}),
          signal: ctrl.signal,
        });
        const text = await res.text();
        lastRes = res;
        lastText = text;

        if (isJwtAuthFailure(res.status, text) && attempt < 2) {
          invalidateAccessToken();
          forceFresh = true;
          continue;
        }
        if (TRANSIENT_HTTP_STATUSES.has(res.status) && attempt < 2) {
          await sleep(attempt === 0 ? 400 : 1000);
          continue;
        }
        break;
      } catch (fetchErr: any) {
        if (fetchErr?.name === "AbortError" || attempt >= 2) throw fetchErr;
        await sleep(attempt === 0 ? 400 : 1000);
      }
    }

    if (!lastRes) {
      return { data: null, error: { message: "לא הצלחנו להתחבר לנתונים — בדוק את החיבור ונסה שוב." } };
    }

    let json: any = null;
    try {
      json = lastText ? JSON.parse(lastText) : null;
    } catch {
      json = null;
    }
    if (!lastRes.ok) return { data: null, error: { message: json?.message || lastRes.statusText, code: json?.code } };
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
