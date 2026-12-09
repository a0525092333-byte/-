import { getAccessToken } from "@/integrations/neon/auth";

export const OFFICIAL_OFFICE_EMAIL = "office@nessled.com";
export const OFFICIAL_OFFICE_PHONE = "02-5001138";
export const OFFICIAL_OFFICE_WA_URL = "https://wa.me/97225001138";

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type ReplyAgent = {
  id: string;
  name: string;
  email: string;
};

export function formatOfficePhoneDisplay(raw?: string | null): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return OFFICIAL_OFFICE_PHONE;
  const digits = trimmed.replace(/\D/g, "");
  if (digits === "025001138" || digits === "97225001138") return "02-5001138";
  return trimmed;
}

export function officeWhatsappHref(rawPhone?: string | null): string {
  const digits = String(rawPhone || "").replace(/\D/g, "");
  if (!digits) return OFFICIAL_OFFICE_WA_URL;
  if (digits.startsWith("972")) return `https://wa.me/${digits}`;
  if (digits.startsWith("0")) return `https://wa.me/972${digits.slice(1)}`;
  return `https://wa.me/972${digits}`;
}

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

export async function fetchReplyAgents(): Promise<{
  officeEmail: string;
  canManage: boolean;
  agents: ReplyAgent[];
}> {
  try {
    const headers = await buildQuoteAuthHeaders(false);
    const res = await fetch("/api/email-settings/reply-agents", {
      method: "GET",
      cache: "no-store",
      credentials: "include",
      headers,
    });
    if (!res.ok) {
      return { officeEmail: OFFICIAL_OFFICE_EMAIL, canManage: false, agents: [] };
    }
    const data = await res.json().catch(() => null);
    const agents: ReplyAgent[] = Array.isArray(data?.agents)
      ? data.agents
          .map((a: any) => ({
            id: String(a?.id ?? ""),
            name: String(a?.name ?? "").trim(),
            email: String(a?.email ?? "").trim().toLowerCase(),
          }))
          .filter((a: ReplyAgent) => Boolean(a.id && a.name && EMAIL_REGEX.test(a.email)))
      : [];
    return {
      officeEmail: typeof data?.officeEmail === "string" && data.officeEmail ? data.officeEmail : OFFICIAL_OFFICE_EMAIL,
      canManage: Boolean(data?.canManage),
      agents,
    };
  } catch {
    return { officeEmail: OFFICIAL_OFFICE_EMAIL, canManage: false, agents: [] };
  }
}

export async function saveReplyAgents(
  agents: { id?: string; name: string; email: string }[],
): Promise<{ ok: true; agents: ReplyAgent[] } | { ok: false; message: string }> {
  try {
    const headers = await buildQuoteAuthHeaders(true);
    const res = await fetch("/api/email-settings/reply-agents", {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify({ agents }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      return { ok: false, message: data?.message || "לא הצלחנו לשמור את רשימת הסוכנים" };
    }
    return {
      ok: true,
      agents: Array.isArray(data.agents) ? (data.agents as ReplyAgent[]) : [],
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
  replyAgentId?: string | null,
): Promise<
  | { ok: true; to: string; cc: string[]; replyTo: string[]; replyAgent: ReplyAgent | null }
  | { ok: false; message: string }
> {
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
        ...(replyAgentId ? { replyAgentId } : {}),
      }),
    });
    const text = await res.text();
    let data: {
      ok?: boolean;
      to?: string;
      cc?: string[];
      replyTo?: string[];
      replyAgent?: ReplyAgent | null;
      message?: string;
    } | null = null;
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
      replyTo: Array.isArray(data.replyTo) ? data.replyTo : [OFFICIAL_OFFICE_EMAIL],
      replyAgent: data.replyAgent ?? null,
    };
  } catch {
    return { ok: false, message: "לא הצלחנו לשלוח את ההצעה — בדוק את החיבור ונסה שוב" };
  }
}
// END OF FILE - src/lib/quote-email.ts
