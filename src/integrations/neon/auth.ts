const AUTH_URL = "/api/auth";

export type NeonUser = {
  id: string;
  email: string;
  name?: string | null;
  image?: string | null;
  role?: string | null;
};

async function req(path: string, init: RequestInit = {}): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25_000);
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
    return typeof exp === "number" ? exp * 1000 : Date.now() + 5 * 60_000;
  } catch {
    return Date.now() + 5 * 60_000;
  }
}

let user: NeonUser | null = null;
let signedIn = false;
let sessionBootstrapped = false;
let inflightSession: Promise<NeonUser | null> | null = null;
let jwt: { token: string; expMs: number } | null = null;
let inflightToken: Promise<string | null> | null = null;
let tokenCooldownUntil = 0;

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

/**
 * מוחק את הטוקן מהזיכרון רק אם הוא באמת הטוקן שנכשל.
 * מונע מצב שבו 10 בקשות מקבילות שנכשלו עם טוקן ישן מוחקות זו לזו את הטוקן החדש שכבר נשלף.
 */
export function invalidateAccessToken(failedToken?: string): void {
  if (!failedToken || !jwt || jwt.token === failedToken) {
    jwt = null;
  }
}

async function doRefreshSession(): Promise<NeonUser | null> {
  let response: Response | null = null;
  try {
    response = await req("/get-session");
  } catch {
    try {
      await new Promise((resolve) => setTimeout(resolve, 350));
      response = await req("/get-session");
    } catch {
      response = null;
    }
  }

  if (!response) {
    sessionBootstrapped = true;
    return user;
  }

  // בשגיאת שרת זמנית (5xx / 429) שומרים על המשתמש הפעיל ולא מנתקים אותו
  if (!response.ok && response.status !== 401 && response.status !== 403) {
    sessionBootstrapped = true;
    return user;
  }

  try {
    const json = response.ok ? await response.json() : null;
    const nextUser = (json?.user as NeonUser) ?? null;
    const prevId = user?.id ?? null;
    user = nextUser;
    signedIn = Boolean(nextUser);
    sessionBootstrapped = true;
    if (!signedIn || (prevId && nextUser?.id !== prevId)) {
      jwt = null;
    }
    emit();
    return user;
  } catch {
    sessionBootstrapped = true;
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

async function fetchFreshJwt(): Promise<string | null> {
  if (Date.now() < tokenCooldownUntil) {
    return jwt && jwt.expMs > Date.now() ? jwt.token : null;
  }
  try {
    const r = await req("/token");
    if (r.ok) {
      const data = (await r.json()) as { token?: string };
      if (data?.token) {
        jwt = { token: data.token, expMs: jwtExpMs(data.token) };
        tokenCooldownUntil = 0;
        return data.token;
      }
    }
    if (r.status === 401 || r.status === 403) {
      const refreshed = await refreshSession();
      if (refreshed) {
        const retryRes = await req("/token");
        if (retryRes.ok) {
          const data = (await retryRes.json()) as { token?: string };
          if (data?.token) {
            jwt = { token: data.token, expMs: jwtExpMs(data.token) };
            tokenCooldownUntil = 0;
            return data.token;
          }
        }
      } else {
        jwt = null;
        return null;
      }
    }
  } catch {
    /* יטופל למטה באמצעות השהיה קצרה */
  }

  tokenCooldownUntil = Date.now() + 2500;
  return jwt && jwt.expMs > Date.now() ? jwt.token : null;
}

export async function getAccessToken(forceRefresh = false): Promise<string | null> {
  if (!sessionBootstrapped) {
    await refreshSession();
  }
  if (!signedIn) return null;
  if (!forceRefresh && jwt && jwt.expMs - 15_000 > Date.now()) {
    return jwt.token;
  }
  if (inflightToken) return inflightToken;
  inflightToken = fetchFreshJwt().finally(() => {
    inflightToken = null;
  });
  return inflightToken;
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
  tokenCooldownUntil = 0;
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
  tokenCooldownUntil = 0;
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
    tokenCooldownUntil = 0;
    emit();
  }
}
// END OF FILE - src/integrations/neon/auth.ts
