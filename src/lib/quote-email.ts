import { getAccessToken } from "@/integrations/neon/auth";

export const OFFICE_EMAIL = "office@nessled.com";
export const OFFICE_PHONE = "02-5001138";
export const OFFICE_PHONE_DIGITS = "025001138";
export const OFFICE_WHATSAPP_URL = "https://wa.me/97225001138";

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type ReplyAgent = {
  id: string;
  name: string;
  email: string;
};

export function parseEmailInput(raw: string): string[] {
  return raw
    .split(/[,;\s]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

export function uniqueEmails(list: string[], excludeEmail?: string): string[] {
  const excluded = excludeEmail?.trim().toLowerCase() || "";
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const clean = item.trim().toLowerCase();
    if (!clean || (excluded && clean === excluded) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

async function buildQuoteAuthHeaders(jsonContentType = false): Promise<Record<string, string>> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (jsonContentType) headers["content-type"] = "application/json";
  let token = await getAccessToken().catch(() => null);
  if (!token) {
    try {
      const res = await fetch("/api/auth/token", { credentials: "include" });
      if (res.ok) {
        const data = (await res.json()) as { token?: string };
        if (data?.token) token = data.token;
      }
    } catch {
      // ignore fallback error
    }
  }
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

export async function fetchQuoteCcEmails(): Promise<string[]> {
  try {
    const headers = await buildQuoteAuthHeaders(false);
    const res = await fetch("/api/quotes/cc-settings", {
      method: "GET",
      cache: "no-store",
      credentials: "include",
      headers,
    });
    if (!res.ok) return [];
    const data = await res.json().catch(() => null);
    return Array.isArray(data?.emails) ? uniqueEmails(data.emails.map(String)) : [];
  } catch {
    return [];
  }
}

export async function saveQuoteCcEmails(
  emails: string[],
): Promise<{ ok: true; emails: string[] } | { ok: false; message: string }> {
  try {
    const headers = await buildQuoteAuthHeaders(true);
    const res = await fetch("/api/quotes/cc-settings", {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify({ emails: uniqueEmails(emails) }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      return { ok: false, message: data?.message || "לא הצלחנו לשמור את רשימת הנמענים הקבועים" };
    }
    return {
      ok: true,
      emails: Array.isArray(data.emails) ? uniqueEmails(data.emails.map(String)) : uniqueEmails(emails),
    };
  } catch {
    return { ok: false, message: "לא הצלחנו לשמור את רשימת הנמענים הקבועים — בדוק את החיבור ונסה שוב" };
  }
}

export async function fetchReplyAgents(): Promise<ReplyAgent[]> {
  try {
    const headers = await buildQuoteAuthHeaders(false);
    const res = await fetch("/api/office-mail/reply-agents", {
      method: "GET",
      cache: "no-store",
      credentials: "include",
      headers,
    });
    if (!res.ok) return [];
    const data = await res.json().catch(() => null);
    if (!Array.isArray(data?.agents)) return [];
    return data.agents
      .map((a: any) => ({
        id: String(a?.id || ""),
        name: String(a?.name || "").trim(),
        email: String(a?.email || "").trim().toLowerCase(),
      }))
      .filter((a: ReplyAgent) => a.id && a.name && EMAIL_REGEX.test(a.email));
  } catch {
    return [];
  }
}

export async function saveReplyAgents(
  agents: ReplyAgent[],
): Promise<{ ok: true; agents: ReplyAgent[] } | { ok: false; message: string }> {
  try {
    const headers = await buildQuoteAuthHeaders(true);
    const res = await fetch("/api/office-mail/reply-agents", {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify({ agents }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      return { ok: false, message: data?.message || "לא הצלחנו לשמור את רשימת הסוכנים למענה" };
    }
    return {
      ok: true,
      agents: Array.isArray(data.agents) ? data.agents : agents,
    };
  } catch {
    return { ok: false, message: "לא הצלחנו לשמור את רשימת הסוכנים — בדוק את החיבור ונסה שוב" };
  }
}

export async function sendQuoteEmail(
  quoteId: string,
  to: string,
  message: string,
  cc?: string[],
  replyAgent?: { name: string; email: string } | null,
): Promise<{ ok: true; to: string; cc: string[]; replyTo: string[] } | { ok: false; message: string }> {
  try {
    const headers = await buildQuoteAuthHeaders(true);
    const res = await fetch(`/api/quotes/${quoteId}/send-email`, {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify({
        to,
        message,
        ...(cc !== undefined ? { cc } : {}),
        replyAgentEmail: replyAgent?.email || null,
        replyAgentName: replyAgent?.name || null,
      }),
    });
    const text = await res.text();
    let data: { ok?: boolean; to?: string; cc?: string[]; replyTo?: string[]; message?: string } | null = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok || !data?.ok) {
      return { ok: false, message: data?.message || "שליחת ההצעה נכשלה" };
    }
    return {
      ok: true,
      to: data.to || to,
      cc: Array.isArray(data.cc) ? data.cc : [],
      replyTo: Array.isArray(data.replyTo) ? data.replyTo : [OFFICE_EMAIL],
    };
  } catch {
    return { ok: false, message: "לא הצלחנו לשלוח את ההצעה — בדוק את החיבור ונסה שוב" };
  }
}
// END OF FILE - src/lib/quote-email.ts
