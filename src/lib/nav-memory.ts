import { useEffect } from "react";
import { useRouter, useRouterState } from "@tanstack/react-router";
import type { CalendarViewMode } from "@/components/calendar/month-grid";

export type NavTarget = {
  href: string;
  pathname: string;
  hash: string;
  label: string;
};

export type CalendarMemoryState = {
  monthIso: string; // YYYY-MM-01
  viewMode?: CalendarViewMode;
  assignmentFilter?: "all" | "mine";
  openSheetDate?: string | null; // YYYY-MM-DD
  focusedDate?: string | null;   // YYYY-MM-DD
};

const CAL_STATE_KEY = "nsmm.calendar.state.v1";
const EVENT_TAB_PREFIX = "nsmm.event.tab.v1:";
const SCROLL_MAP_KEY = "nsmm.nav.scrollMap.v1";
const RETURN_RESTORE_KEY = "nsmm.nav.pendingScrollRestore.v1";
const LAST_LOC_KEY = "nsmm.nav.lastLoc.v1";

const HUB_ORIGIN_KEY = "nsmm.nav.hubOrigin.v1";
const EVENT_RETURN_KEY = "nsmm.nav.eventReturn.v1";
const SUB_EVENT_RETURN_KEY = "nsmm.nav.subEventReturn.v1";
const QUOTE_RETURN_KEY = "nsmm.nav.quoteReturn.v1";

const HEBREW_MONTHS = [
  "ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני",
  "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר",
];

function safeGetSession<T>(key: string): T | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function safeSetSession(key: string, value: unknown): void {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore storage quota errors */
  }
}

function normalizePath(p: string): string {
  if (!p || p === "/") return "/";
  return p.endsWith("/") ? p.slice(0, -1) : p;
}

export function readCalendarMemory(): CalendarMemoryState | null {
  return safeGetSession<CalendarMemoryState>(CAL_STATE_KEY);
}

export function formatCalendarBackLabel(monthIso?: string | null): string {
  const iso = monthIso || readCalendarMemory()?.monthIso || "";
  const m = /^(\d{4})-(\d{2})/.exec(iso);
  if (!m) return "חזרה ליומן";
  const year = Number(m[1]);
  const monthIdx = Number(m[2]) - 1;
  if (monthIdx < 0 || monthIdx > 11) return "חזרה ליומן";
  const now = new Date();
  if (now.getFullYear() === year && now.getMonth() === monthIdx) {
    return "חזרה ליומן";
  }
  return `חזרה ליומן (${HEBREW_MONTHS[monthIdx]} ${year})`;
}

export function writeCalendarMemory(patch: Partial<CalendarMemoryState>): void {
  const prev = readCalendarMemory() ?? { monthIso: "" };
  const next: CalendarMemoryState = { ...prev, ...patch };
  safeSetSession(CAL_STATE_KEY, next);

  const calLabel = formatCalendarBackLabel(next.monthIso);
  for (const key of [HUB_ORIGIN_KEY, EVENT_RETURN_KEY, SUB_EVENT_RETURN_KEY, QUOTE_RETURN_KEY]) {
    const saved = safeGetSession<NavTarget>(key);
    if (saved && normalizePath(saved.pathname) === "/calendar") {
      safeSetSession(key, { ...saved, label: calLabel });
    }
  }
}

export function readEventTabMemory(eventId: string): string | null {
  if (typeof window === "undefined" || !eventId) return null;
  try {
    return sessionStorage.getItem(`${EVENT_TAB_PREFIX}${eventId}`);
  } catch {
    return null;
  }
}

export function writeEventTabMemory(eventId: string, tab: string): void {
  if (typeof window === "undefined" || !eventId) return;
  try {
    sessionStorage.setItem(`${EVENT_TAB_PREFIX}${eventId}`, tab);
  } catch {
    /* ignore */
  }
}

type RouteCategory =
  | "hub"
  | "event_detail"
  | "event_sub"
  | "quote_detail"
  | "other";

function classifyPath(rawPath: string): RouteCategory {
  const p = normalizePath(rawPath);
  if (
    p === "/" ||
    p === "/calendar" ||
    p === "/office" ||
    p === "/events" ||
    p === "/quotes" ||
    p === "/finance" ||
    p === "/clients" ||
    p === "/attendance" ||
    p === "/monthly-report" ||
    p === "/equipment" ||
    p === "/crew" ||
    p === "/documents" ||
    p === "/users" ||
    p === "/settings" ||
    p === "/backup"
  ) {
    return "hub";
  }
  if (/^\/events\/[^/]+\/(crew-sheet|accounting)$/.test(p)) {
    return "event_sub";
  }
  if (/^\/events\/[^/]+$/.test(p)) {
    return "event_detail";
  }
  if (p === "/quotes/new" || /^\/quotes\/[^/]+(\/print)?$/.test(p)) {
    return "quote_detail";
  }
  return "other";
}

export function labelForPath(rawPath: string): string {
  const p = normalizePath(rawPath);
  if (p === "/calendar") return formatCalendarBackLabel();
  if (p === "/office") return "חזרה ללוח תפעול";
  if (p === "/events") return "חזרה לאירועים";
  if (p === "/quotes") return "חזרה להצעות";
  if (p === "/finance") return "חזרה לכספים";
  if (p === "/clients") return "חזרה ללקוחות";
  if (p === "/attendance") return "חזרה לשעון נוכחות";
  if (p === "/monthly-report") return "חזרה לדוח חודשי";
  if (p === "/equipment") return "חזרה לציוד ומחסן";
  if (p === "/crew") return "חזרה לצוות בשטח";
  if (p === "/documents") return "חזרה למסמכים";
  if (p === "/") return "חזרה לדף הבית";
  if (/^\/events\/[^/]+\/accounting$/.test(p)) return "חזרה להנה״ח האירוע";
  if (/^\/events\/[^/]+\/crew-sheet$/.test(p)) return "חזרה לדוח האירוע";
  if (/^\/events\/[^/]+$/.test(p)) return "חזרה לאירוע";
  if (/^\/quotes\/[^/]+/.test(p)) return "חזרה להצעה";
  return "חזור לאחור";
}

type LocSnapshot = { pathname: string; href: string; hash: string };

function syncNavigationTrail(pathname: string, href: string, hash: string): void {
  if (typeof window === "undefined") return;
  const curNorm = normalizePath(pathname);
  const curCat = classifyPath(curNorm);
  const prev = safeGetSession<LocSnapshot>(LAST_LOC_KEY);

  if (prev && normalizePath(prev.pathname) !== curNorm) {
    const prevNorm = normalizePath(prev.pathname);
    const prevCat = classifyPath(prevNorm);
    const prevTarget: NavTarget = {
      href: prev.href || prevNorm,
      pathname: prevNorm,
      hash: prev.hash || "",
      label: labelForPath(prevNorm),
    };

    if (prevCat === "hub") {
      safeSetSession(HUB_ORIGIN_KEY, prevTarget);
    }
    if (curCat === "event_detail" && prevCat === "hub") {
      safeSetSession(EVENT_RETURN_KEY, prevTarget);
    }
    if (curCat === "event_sub" && prevCat !== "event_sub") {
      safeSetSession(SUB_EVENT_RETURN_KEY, prevTarget);
    }
    if (curCat === "quote_detail" && prevCat !== "quote_detail") {
      safeSetSession(QUOTE_RETURN_KEY, prevTarget);
    }
  }

  if (curCat === "hub") {
    safeSetSession(HUB_ORIGIN_KEY, {
      href: href || curNorm,
      pathname: curNorm,
      hash: hash || "",
      label: labelForPath(curNorm),
    });
  }

  safeSetSession(LAST_LOC_KEY, {
    pathname: curNorm,
    href: href || curNorm,
    hash: hash || "",
  });
}

type ScrollSnapshot = { winY: number; containerY: number };

function findPrimaryScrollContainer(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const candidates = document.querySelectorAll<HTMLElement>("main, [data-scroll-container]");
  for (const el of Array.from(candidates)) {
    const style = window.getComputedStyle(el);
    if (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 4) {
      return el;
    }
  }
  return null;
}

function saveScrollPosition(pathname: string, snap: ScrollSnapshot): void {
  const key = normalizePath(pathname);
  const map = safeGetSession<Record<string, ScrollSnapshot>>(SCROLL_MAP_KEY) ?? {};
  map[key] = snap;
  safeSetSession(SCROLL_MAP_KEY, map);
}

export function markPendingScrollRestore(pathname: string): void {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.setItem(RETURN_RESTORE_KEY, normalizePath(pathname));
  } catch {
    /* ignore */
  }
}

export function restoreSavedScrollIfPending(pathname: string, force = false): void {
  if (typeof window === "undefined") return;
  const key = normalizePath(pathname);
  let pending: string | null = null;
  try {
    pending = sessionStorage.getItem(RETURN_RESTORE_KEY);
  } catch {
    pending = null;
  }
  const isPersistentBoard = key === "/calendar" || key === "/office";
  if (!force && pending !== key && !isPersistentBoard) return;

  const map = safeGetSession<Record<string, ScrollSnapshot>>(SCROLL_MAP_KEY);
  const snap = map?.[key];
  if (!snap) return;

  if (pending === key) {
    try {
      sessionStorage.removeItem(RETURN_RESTORE_KEY);
    } catch {
      /* ignore */
    }
  }

  const apply = () => {
    if (snap.winY > 0) {
      window.scrollTo({ top: snap.winY, behavior: "instant" as ScrollBehavior });
    }
    const container = findPrimaryScrollContainer();
    if (container && snap.containerY > 0) {
      container.scrollTop = snap.containerY;
    }
  };

  requestAnimationFrame(() => {
    apply();
    window.setTimeout(apply, 80);
  });
}

let activeTrackedPath = "";

export function useNavigationMemory(): void {
  const location = useRouterState({
    select: (s) => ({
      pathname: s.location.pathname,
      href: s.location.href,
      hash: s.location.hash,
    }),
  });

  // סנכרון מיידי בזמן הרינדור כך שכל דף בן יקרא את מסלול החזרה העדכני כבר בפריים הראשון
  syncNavigationTrail(location.pathname, location.href, location.hash);

  useEffect(() => {
    activeTrackedPath = location.pathname;
    restoreSavedScrollIfPending(location.pathname, false);
  }, [location.pathname]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let rafId = 0;
    const onScroll = (e: Event) => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        const pathNow = activeTrackedPath || window.location.pathname;
        const target = e.target;
        if (target instanceof HTMLElement && target.closest("[role='dialog']")) {
          return;
        }
        const container = findPrimaryScrollContainer();
        saveScrollPosition(pathNow, {
          winY: window.scrollY || document.documentElement.scrollTop || 0,
          containerY: container ? container.scrollTop : 0,
        });
      });
    };

    const onPopState = () => {
      markPendingScrollRestore(window.location.pathname);
    };

    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("popstate", onPopState);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", onScroll, { capture: true });
      window.removeEventListener("popstate", onPopState);
    };
  }, []);
}

export function useSmartBack(
  kind: "quote" | "event" | "sub-event",
  fallbackPathname: string,
  fallbackLabel?: string,
): {
  primary: NavTarget;
  hubShortcut: NavTarget | null;
  goBack: () => void;
  goToHubShortcut: () => void;
} {
  const router = useRouter();
  const location = useRouterState({
    select: (s) => ({
      pathname: s.location.pathname,
      href: s.location.href,
      hash: s.location.hash,
    }),
  });

  syncNavigationTrail(location.pathname, location.href, location.hash);
  const curNorm = normalizePath(location.pathname);

  const storageKey =
    kind === "quote"
      ? QUOTE_RETURN_KEY
      : kind === "event"
        ? EVENT_RETURN_KEY
        : SUB_EVENT_RETURN_KEY;

  const saved = safeGetSession<NavTarget>(storageKey);
  const hubSaved = safeGetSession<NavTarget>(HUB_ORIGIN_KEY);

  const fbNorm = normalizePath(fallbackPathname);
  const fallbackTarget: NavTarget = {
    href: fbNorm,
    pathname: fbNorm,
    hash: "",
    label: fallbackLabel || labelForPath(fbNorm),
  };

  let primary = saved && normalizePath(saved.pathname) !== curNorm ? saved : fallbackTarget;
  if (normalizePath(primary.pathname) === "/calendar") {
    primary = { ...primary, label: formatCalendarBackLabel() };
  }

  let hubShortcut: NavTarget | null = null;
  if (
    hubSaved &&
    normalizePath(hubSaved.pathname) !== curNorm &&
    normalizePath(hubSaved.pathname) !== normalizePath(primary.pathname) &&
    (normalizePath(hubSaved.pathname) === "/calendar" ||
      normalizePath(hubSaved.pathname) === "/office" ||
      normalizePath(hubSaved.pathname) === "/finance")
  ) {
    hubShortcut =
      normalizePath(hubSaved.pathname) === "/calendar"
        ? { ...hubSaved, label: formatCalendarBackLabel() }
        : hubSaved;
  }

  function navigateToTarget(target: NavTarget) {
    const destPath = normalizePath(target.pathname);
    markPendingScrollRestore(destPath);
    const cleanHash = target.hash ? target.hash.replace(/^#/, "") : "";
    const destHref = cleanHash ? `${destPath}#${cleanHash}` : destPath;
    router.history.push(destHref);
  }

  return {
    primary,
    hubShortcut,
    goBack: () => navigateToTarget(primary),
    goToHubShortcut: () => {
      if (hubShortcut) navigateToTarget(hubShortcut);
    },
  };
}
// END OF FILE - src/lib/nav-memory.ts
