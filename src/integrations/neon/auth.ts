const AUTH_URL = "/api/auth";
const STORAGE_USER_KEY = "nsmm.auth.user.v1";

export type NeonUser = {
  id: string;
  email: string;
  name?: string | null;
  image?: string | null;
  role?: string | null;
};

function readStoredUser(): NeonUser | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as NeonUser | null;
    if (parsed && typeof parsed.id === "string" && parsed.id && typeof parsed.email === "string") {
      return parsed;
    }
  } catch {
    /* ignore storage errors */
  }
  return null;
}

function writeStoredUser(next: NeonUser | null): void {
  if (typeof window === "undefined") return;
  try {
    if (next) window.localStorage.setItem(STORAGE_USER_KEY, JSON.stringify(next));
    else window.localStorage.removeItem(STORAGE_USER_KEY);
  } catch {
    /* ignore storage errors */
  }
}

async function req(path: string, init: RequestInit = {}, timeoutMs = 20_000): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(`${AUTH_URL}${path}`, {
      ...init,
      credentials: "include",
      cache: "no-store",
      signal: ctrl.signal,
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        ...(init.headers || {}),
      },
    });
  } catch (e: any) {
    if (e?.name === "AbortError") throw new Error("הבקשה ארכה יותר מדי. בדוק את החיבור ונסה שוב.");
    throw new Error("לא הצלחנו להתחבר לשירות ההתחברות — בדוק את החיבור ונסה שוב.");
  } finally {
    clearTimeout(timer);
  }
}

function jwtExpMs(token: string): number {
  try {
    const base64 = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const { exp } = JSON.parse(atob(base64));
    return typeof exp === "number" ? exp * 1000 : Date.now() + 10 * 60_000;
  } catch {
    return Date.now() + 10 * 60_000;
  }
}

const initialStoredUser = readStoredUser();
let user: NeonUser | null = initialStoredUser;
let signedIn = Boolean(initialStoredUser);
let sessionBootstrapped = false;
let inflightSession: Promise<NeonUser | null> | null = null;
let jwt: { token: string; expMs: number } | null = null;
let inflightToken: Promise<string | null> | null = null;

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function currentUser(): NeonUser | null {
  return user;
}

export function isUserSignedIn(): boolean {
  return signedIn;
}

export function isSessionBootstrapped(): boolean {
  return sessionBootstrapped;
}

export function invalidateAccessToken(): void {
  jwt = null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function doRefreshSession(): Promise<NeonUser | null> {
  const delays = [0, 450, 1100];
  let lastResponse: Response | null = null;

  for (let attempt = 0; attempt < delays.length; attempt++) {
    if (delays[attempt] > 0) await sleep(delays[attempt]);
    try {
      const r = await req("/get-session");
      lastResponse = r;
      // רק תשובה תקינה (200) או דחיית הרשאה מפורשת (401/403) קובעות את מצב ההתחברות.
      // בשגיאת שרת זמנית (500/502/503/504/429) מנסים שוב ולעולם לא מנתקים משתמש פעיל.
      if (r.ok || r.status === 401 || r.status === 403) {
        break;
      }
    } catch {
      lastResponse = null;
    }
  }

  if (!lastResponse) {
    // כשל רשת זמני — שומרים על המשתמש הקיים בזיכרון ולא נועלים מצב מנותק
    return user;
  }

  if (lastResponse.status === 401 || lastResponse.status === 403) {
    const changed = user !== null || signedIn !== false;
    user = null;
    signedIn = false;
    jwt = null;
    sessionBootstrapped = true;
    writeStoredUser(null);
    if (changed) emit();
    return null;
  }

  if (!lastResponse.ok) {
    // שגיאת 5xx/429 זמנית בשרת האימות — לא מאפסים את המשתמש המחובר!
    return user;
  }

  try {
    const json = await lastResponse.json();
    const nextUser = (json?.user as NeonUser) ?? null;
    const prevId = user?.id ?? null;
    const nextId = nextUser?.id ?? null;
    user = nextUser;
    signedIn = Boolean(nextUser);
    sessionBootstrapped = true;
    writeStoredUser(nextUser);
    if (!signedIn) {
      jwt = null;
    } else if (prevId && nextId && prevId !== nextId) {
      jwt = null;
    }
    emit();
    return user;
  } catch {
    return user;
  }
}

export async function refreshSession(): Promise<NeonUser | null> {
  if (inflightSession) return inflightSession;
  inflightSession = doRefreshSession().finally(() => {
    inflightSession = null;
  });
  return inflightSession;
}

async function ensureSessionBootstrapped(): Promise<void> {
  if (sessionBootstrapped) return;
  await refreshSession();
}

async function fetchFreshJwt(): Promise<string | null> {
  const delays = [0, 400, 1000];
  for (let attempt = 0; attempt < delays.length; attempt++) {
    if (delays[attempt] > 0) await sleep(delays[attempt]);
    try {
      const r = await req("/token");
      if (r.status === 401 || r.status === 403) {
        const refreshed = await refreshSession();
        if (!refreshed) {
          jwt = null;
          return null;
        }
        continue;
      }
      if (r.ok) {
        const data = (await r.json()) as { token?: string };
        if (data?.token) {
          jwt = { token: data.token, expMs: jwtExpMs(data.token) };
          return data.token;
        }
      }
    } catch {
      /* נסיון חוזר בלולאה */
    }
  }
  // אם חידוש הטוקן נכשל רגעית אך הטוקן הנוכחי עדיין בתוקף — נשתמש בו במקום להפיל את הבקשה
  if (jwt && jwt.expMs - 5_000 > Date.now()) {
    return jwt.token;
  }
  return null;
}

/**
 * מחזיר טוקן מאומת של המשתמש בלבד.
 * מחדש את הטוקן מראש (2 דקות לפני פקיעה) ומאחד בקשות מקבילות לבקשה אחת.
 */
export async function getAccessToken(forceRefresh = false): Promise<string | null> {
  await ensureSessionBootstrapped();
  if (!signedIn) {
    // ניסיון התאוששות אחרון אם בדיקת ה-Session הקודמת נתקלה בשגיאת רשת זמנית
    const recovered = await refreshSession();
    if (!recovered) return null;
  }
  if (!forceRefresh && jwt && jwt.expMs - 120_000 > Date.now()) {
    return jwt.token;
  }
  if (inflightToken) return inflightToken;
  inflightToken = fetchFreshJwt().finally(() => {
    inflightToken = null;
  });
  return inflightToken;
}

// רענון שקט ברקע לפני שהטוקן פג ובעת חזרה לחלון / חיבור אינטרנט מחדש
if (typeof window !== "undefined") {
  const keepTokenWarm = () => {
    if (!signedIn) return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    if (!jwt || jwt.expMs - 180_000 <= Date.now()) {
      void getAccessToken(false);
    }
  };
  window.setInterval(keepTokenWarm, 120_000);
  window.addEventListener("focus", keepTokenWarm);
  window.addEventListener("online", () => {
    if (signedIn || readStoredUser()) {
      void refreshSession().then((u) => {
        if (u) void getAccessToken(true);
      });
    }
  });
}

async function errMessage(r: Response): Promise<string> {
  try {
    return (await r.json())?.message || `Request failed (${r.status})`;
  } catch {
    return `Request failed (${r.status})`;
  }
}

export async function signUp(email: string, password: string, name?: string): Promise<void> {
  const r = await req("/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ email, password, name: name || email.split("@")[0] }),
  });
  if (!r.ok) {
    const error = new Error(await errMessage(r)) as Error & { status?: number };
    error.status = r.status;
    throw error;
  }
  jwt = null;
  sessionBootstrapped = false;
  await refreshSession();
}

export async function signIn(email: string, password: string): Promise<void> {
  const r = await req("/sign-in/email", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  if (!r.ok) {
    const error = new Error(await errMessage(r)) as Error & { status?: number };
    error.status = r.status;
    throw error;
  }
  jwt = null;
  sessionBootstrapped = false;
  await refreshSession();
}

export async function adminSetUserPassword(userId: string, newPassword: string): Promise<void> {
  const r = await req("/admin/set-user-password", {
    method: "POST",
    body: JSON.stringify({ userId, newPassword }),
  });
  if (!r.ok) throw new Error(await errMessage(r));
}

export async function signOut(): Promise<void> {
  try {
    await req("/sign-out", { method: "POST", body: "{}" });
  } finally {
    user = null;
    signedIn = false;
    sessionBootstrapped = true;
    jwt = null;
    writeStoredUser(null);
    emit();
  }
}
// END OF FILE - src/integrations/neon/auth.ts
