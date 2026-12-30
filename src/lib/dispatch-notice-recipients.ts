import { normalizeWaPhone } from "@/components/office/office-window";
import type { CrewMember, Profile } from "@/lib/types";

export type NoticeTarget = {
  id: string;
  name: string;
  phone: string;
  isManager?: boolean;
  isExternal?: boolean;
};

export const DISPATCH_NOTICE_RECIPIENTS_STORAGE_KEY = "office.dispatchNoticeRecipients.v1";
export const LEGACY_NOTICE_PHONES_STORAGE_KEY = "office.defaultNoticePhones";

export const NATI_DEFAULT_RECIPIENT: NoticeTarget = {
  id: "default:nati-gur-arie",
  name: "נתי גור אריה",
  phone: "0528815995",
  isManager: true,
};

const EXCLUDED_DEFAULT_NAMES = ["ברוך גור אריה"];
const NATI_MATCHERS = ["נתי", "גור אריה"];

export function isExcludedDefaultRecipient(name: string | null | undefined): boolean {
  const clean = String(name ?? "").trim();
  if (!clean) return false;
  return EXCLUDED_DEFAULT_NAMES.some((ex) => clean.includes(ex));
}

export function isManagerProfile(p: Profile): boolean {
  const role = String(p.role ?? "").toLowerCase();
  return (
    role.includes("admin") ||
    role.includes("manager") ||
    role.includes("owner") ||
    role.includes("מנהל") ||
    role.includes("office")
  );
}

export function loadSavedNoticeRecipients(): NoticeTarget[] | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(DISPATCH_NOTICE_RECIPIENTS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;

    const byPhone = new Map<string, NoticeTarget>();
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const name = String((item as NoticeTarget).name ?? "").trim();
      const phone = String((item as NoticeTarget).phone ?? "").trim();
      const norm = normalizeWaPhone(phone);
      if (!norm) continue;
      if (isExcludedDefaultRecipient(name)) continue;
      if (byPhone.has(norm)) continue;
      byPhone.set(norm, {
        id: String((item as NoticeTarget).id ?? `saved:${norm}`),
        name: name || phone,
        phone,
        isManager: Boolean((item as NoticeTarget).isManager),
        isExternal: Boolean((item as NoticeTarget).isExternal),
      });
    }
    return Array.from(byPhone.values());
  } catch {
    return null;
  }
}

export function saveNoticeRecipients(targets: NoticeTarget[]): NoticeTarget[] {
  const byPhone = new Map<string, NoticeTarget>();
  for (const t of targets) {
    const cleanName = String(t.name ?? "").trim();
    const cleanPhone = String(t.phone ?? "").trim();
    const norm = normalizeWaPhone(cleanPhone);
    if (!norm || byPhone.has(norm)) continue;
    byPhone.set(norm, {
      id: t.id || `target:${norm}`,
      name: cleanName || cleanPhone,
      phone: cleanPhone,
      isManager: Boolean(t.isManager),
      isExternal: Boolean(t.isExternal),
    });
  }
  const normalizedList = Array.from(byPhone.values());
  if (typeof window !== "undefined") {
    try {
      localStorage.setItem(DISPATCH_NOTICE_RECIPIENTS_STORAGE_KEY, JSON.stringify(normalizedList));
    } catch {
      /* ignore */
    }
  }
  return normalizedList;
}

export function resolveDefaultNoticeRecipients(
  crewMap: Map<string, CrewMember>,
  profiles: Profile[],
): NoticeTarget[] {
  const saved = loadSavedNoticeRecipients();
  if (saved !== null) {
    return saved;
  }

  const byPhone = new Map<string, NoticeTarget>();
  const tryAdd = (target: NoticeTarget) => {
    const norm = normalizeWaPhone(target.phone);
    if (!norm || byPhone.has(norm)) return;
    if (isExcludedDefaultRecipient(target.name)) return;
    byPhone.set(norm, { ...target, phone: target.phone.trim() || norm });
  };

  // תמיכה לאחור ברשימת מספרים ישנה אם הוגדרה
  if (typeof window !== "undefined") {
    try {
      const legacy = localStorage.getItem(LEGACY_NOTICE_PHONES_STORAGE_KEY) ?? "";
      for (const part of legacy.split(/[\s,;]+/)) {
        const clean = part.trim();
        if (clean) tryAdd({ id: `legacy:${clean}`, name: clean, phone: clean, isManager: true, isExternal: true });
      }
    } catch {
      /* ignore */
    }
  }

  // ניסיון לעדכן את הטלפון של נתי גור אריה אם קיים במאגרים (עם ברירת מחדל 0528815995)
  let natiTarget: NoticeTarget = { ...NATI_DEFAULT_RECIPIENT };
  for (const p of profiles) {
    const full = p.full_name?.trim() ?? "";
    if (NATI_MATCHERS.some((m) => full.includes(m)) && !isExcludedDefaultRecipient(full)) {
      const pPhone = (p as Profile & { phone?: string | null }).phone;
      if (normalizeWaPhone(pPhone)) {
        natiTarget = { id: p.id, name: full, phone: String(pPhone).trim(), isManager: true };
        break;
      }
    }
  }
  if (natiTarget.phone === NATI_DEFAULT_RECIPIENT.phone) {
    for (const [id, m] of crewMap.entries()) {
      if (m.no_smartphone) continue;
      const full = m.full_name?.trim() ?? "";
      if (NATI_MATCHERS.some((mt) => full.includes(mt)) && !isExcludedDefaultRecipient(full)) {
        if (normalizeWaPhone(m.phone)) {
          natiTarget = { id, name: full, phone: String(m.phone).trim(), isManager: true };
          break;
        }
      }
    }
  }

  tryAdd(natiTarget);
  return Array.from(byPhone.values());
}
