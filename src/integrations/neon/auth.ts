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
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    return await fetch(`${AUTH_URL}${path}`, {
      ...init,
      credentials: "include",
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
    const { exp } = JSON.parse(atob(token.split(".")[1]));
    return typeof exp === "number" ? exp * 1000 : Date.now() + 10 * 60_000;
  } catch {
    return Date.now() + 10 * 60_000;
  }
}

let user: NeonUser | null = null;
let signedIn = false;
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

export function invalidateAccessToken(): void {
  jwt = null;
}

async function doRefreshSession(): Promise<NeonUser | null> {
  let response: Response | null = null;
  try {
    response = await req("/get-session");
  } catch {
    try {
      await new Promise((resolve) => setTimeout(resolve, 400));
      response = await req("/get-session");
    } catch {
      response = null;
    }
  }
  if (!response) {
    sessionBootstrapped = true;
    return user;
  }
  try {
    const json = response.ok ? await response.json() : null;
    user = (json?.user as NeonUser) ?? null;
  } catch {
    sessionBootstrapped = true;
    return user;
  }
  signedIn = !!user;
  sessionBootstrapped = true;
  if (!signedIn) jwt = null;
  emit();
  return user;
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
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await req("/token");
      if (r.status === 401) {
        const refreshed = await refreshSession();
        if (!refreshed) {
          jwt = null;
          return null;
        }
      }
      if (r.ok) {
        const { token } = (await r.json()) as { token: string };
        if (token) {
          jwt = { token, expMs: jwtExpMs(token) };
          return token;
        }
      }
    } catch {
      /* retry once below */
    }
    if (attempt === 0) {
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
  }
  return null;
}

/**
 * מחכה לסיום בדיקת ה-Session הראשונית בעליית הדף כך ששאילתות מוקדמות
 * לעולם לא יישלחו עם טוקן אנונימי ולא יאפסו את רשימת הלקוחות או הצוות.
 */
export async function getAccessToken(forceRefresh = false): Promise<string | null> {
  await ensureSessionBootstrapped();
  if (!signedIn) return null;
  if (!forceRefresh && jwt && jwt.expMs - 45_000 > Date.now()) {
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
    emit();
  }
}
// END OF FILE - src/integrations/neon/auth.ts
