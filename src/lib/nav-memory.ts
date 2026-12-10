import { useEffect, useRef, useState } from "react";
import { useRouter, useRouterState } from "@tanstack/react-router";
import type { CalendarViewMode } from "@/components/calendar/month-grid";

export type NavTarget = {
  href: string;
  pathname: string;
  hash: string;
  label: string;
};

export type NavStackEntry = {
  pathname: string;
  href: string;
  hash: string;
  enteredAt: number;
};

export type CalendarMemoryState = {
  monthIso: string; // YYYY-MM-01
  viewMode?: CalendarViewMode;
  assignmentFilter?: "all" | "mine";
  openSheetDate?: string | null; // YYYY-MM-DD
  focusedDate?: string | null;   // YYYY-MM-DD
};

export type BeforeBackOutcome =
  | { status: "clean" }
  | { status: "saved" }
  | { status: "blocked"; message?: string };

export type BeforeBackHandler = () => Promise<BeforeBackOutcome> | BeforeBackOutcome;

const CAL_STATE_KEY = "nsmm.calendar.state.v1";
const EVENT_TAB_PREFIX = "nsmm.event.tab.v1:";
const SCROLL_MAP_KEY = "nsmm.nav.scrollMap.v1";
const RETURN_RESTORE_KEY = "nsmm.nav.pendingScrollRestore.v1";
const NAV_STACK_KEY = "nsmm.nav.stack.v2";
const NAV_MEM_EVENT = "nsmm:nav-memory-updated";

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

function emitNavMemoryUpdated(): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new Event(NAV_MEM_EVENT));
  } catch {
    /* ignore */
  }
}

export function normalizePath(p: string): string {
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
  emitNavMemoryUpdated();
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

export function labelForPath(rawPath: string): string {
  const p = normalizePath(rawPath);
  if (p === "/calendar") return formatCalendarBackLabel();
  if (p === "/office") return "חזרה ללוח תפעול";
  if (p === "/events") return "חזרה לאירועים";
  if (p === "/quotes") return "חזרה להצעות";
  if (p === "/finance") return "חזרה לכספים";
  if (p === "/clients") return "חזרה ללקוחות";
  if (p === "/attendance") return "חזרה לשעון נוכחות";
  if (p === "/attendance-report" || p === "/monthly-report") return "חזרה לדוח חודשי";
  if (p === "/equipment") return "חזרה לציוד ומחסן";
  if (p === "/crew") return "חזרה לצוות בשטח";
  if (p === "/my-documents" || p === "/documents") return "חזרה למסמכים";
  if (p === "/users") return "חזרה לניהול משתמשים";
  if (p === "/settings") return "חזרה לפרופיל והגדרות";
  if (p === "/backup") return "חזרה לגיבוי ושחזור";
  if (p === "/search") return "חזרה לחיפוש";
  if (p === "/") return "חזרה לדף הבית";
  if (/^\/events\/[^/]+\/accounting$/.test(p)) return "חזרה להנה״ח האירוע";
  if (/^\/events\/[^/]+\/crew-sheet$/.test(p)) return "חזרה לדוח האירוע";
  if (/^\/events\/[^/]+$/.test(p)) return "חזרה לאירוע";
  if (/^\/quotes\/[^/]+\/print$/.test(p)) return "חזרה לתצוגת ההצעה";
  if (/^\/quotes\/[^/]+$/.test(p)) return "חזרה להצעת המחיר";
  return "חזור שלב אחורה";
}

function fallbackParentForPath(rawPath: string): NavTarget | null {
  const p = normalizePath(rawPath);
  const evSub = /^\/events\/([^/]+)\/(crew-sheet|accounting)$/.exec(p);
  if (evSub) {
    const parentPath = `/events/${evSub[1]}`;
    return { href: parentPath, pathname: parentPath, hash: "", label: labelForPath(parentPath) };
  }
  if (p === "/events/new" || /^\/events\/[^/]+$/.test(p)) {
    return { href: "/calendar", pathname: "/calendar", hash: "", label: formatCalendarBackLabel() };
  }
  if (/^\/quotes\/[^/]+\/print$/.test(p) || /^\/quotes\/[^/]+$/.test(p)) {
    return { href: "/quotes", pathname: "/quotes", hash: "", label: "חזרה להצעות" };
  }
  return null;
}

function readNavStack(): NavStackEntry[] {
  const list = safeGetSession<NavStackEntry[]>(NAV_STACK_KEY);
  return Array.isArray(list) ? list : [];
}

function writeNavStack(stack: NavStackEntry[]): void {
  safeSetSession(NAV_STACK_KEY, stack.slice(-30));
}

function syncNavigationStack(pathname: string, href: string, hash: string): NavStackEntry[] {
  if (typeof window === "undefined") return [];
  const curNorm = normalizePath(pathname);
  if (curNorm === "/login" || curNorm === "/set-password") {
    writeNavStack([]);
    return [];
  }

  const now = Date.now();
  const cleanHref = href || curNorm;
  const cleanHash = hash || "";
  let stack = readNavStack();

  if (stack.length === 0) {
    const first: NavStackEntry = { pathname: curNorm, href: cleanHref, hash: cleanHash, enteredAt: now };
    writeNavStack([first]);
    return [first];
  }

  const top = stack[stack.length - 1];
  if (top.pathname === curNorm) {
    if (top.href !== cleanHref || top.hash !== cleanHash) {
      stack = [...stack.slice(0, -1), { ...top, href: cleanHref, hash: cleanHash }];
      writeNavStack(stack);
    }
    return stack;
  }

  // מניעת צעד סרק בעת הפניה אוטומטית מהירה (למשל /quotes/new -> /quotes/$id או / -> /attendance)
  const isAutoRedirectFromNewQuote = top.pathname === "/quotes/new" && /^\/quotes\/[^/]+$/.test(curNorm);
  const isInstantBootRedirect = top.pathname === "/" && now - top.enteredAt < 450;
  if (isAutoRedirectFromNewQuote || isInstantBootRedirect) {
    stack = [...stack.slice(0, -1), { pathname: curNorm, href: cleanHref, hash: cleanHash, enteredAt: now }];
    writeNavStack(stack);
    return stack;
  }

  const existingIdx = stack.findIndex((entry) => entry.pathname === curNorm);
  if (existingIdx !== -1) {
    stack = [
      ...stack.slice(0, existingIdx),
      { pathname: curNorm, href: cleanHref, hash: cleanHash, enteredAt: stack[existingIdx].enteredAt || now },
    ];
    writeNavStack(stack);
    return stack;
  }

  stack = [...stack, { pathname: curNorm, href: cleanHref, hash: cleanHash, enteredAt: now }];
  writeNavStack(stack);
  return stack;
}

// ============================================================================
// מנגנון שמירה אוטומטית לפני חזרה שלב אחורה
// ============================================================================
const beforeBackHandlers = new Set<BeforeBackHandler>();
const savingListeners = new Set<(saving: boolean) => void>();
let isSavingBeforeBack = false;

function setSavingBeforeBack(next: boolean): void {
  if (isSavingBeforeBack === next) return;
  isSavingBeforeBack = next;
  savingListeners.forEach((fn) => fn(next));
}

/**
 * כל מסך עם שדות עריכה רושם כאן פונקציית שמירה אוטומטית:
 * אם לא בוצע שינוי — מחזיר { status: "clean" } וחוזרים מיד אחורה.
 * אם בוצע שינוי — שומר את השינוי ומחזיר { status: "saved" } ואז חוזרים שלב אחורה.
 */
export function useRegisterBeforeBack(handler: BeforeBackHandler): void {
  const ref = useRef<BeforeBackHandler>(handler);
  ref.current = handler;

  useEffect(() => {
    const wrapper: BeforeBackHandler = () => ref.current();
    beforeBackHandlers.add(wrapper);
    return () => {
      beforeBackHandlers.delete(wrapper);
    };
  }, []);
}

async function runAllBeforeBackHandlers(): Promise<boolean> {
  if (beforeBackHandlers.size === 0) return true;
  if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
  const handlers = Array.from(beforeBackHandlers);
  setSavingBeforeBack(true);
  try {
    for (const fn of handlers) {
      const res = await fn();
      if (res?.status === "blocked") {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  } finally {
    setSavingBeforeBack(false);
  }
}

// ============================================================================
// שמירת ושחזור מיקום גלילה בכל שלב
// ============================================================================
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

  syncNavigationStack(location.pathname, location.href, location.hash);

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

export function useStepBack(): {
  target: NavTarget | null;
  saving: boolean;
  goStepBack: () => Promise<void>;
} {
  const router = useRouter();
  const location = useRouterState({
    select: (s) => ({
      pathname: s.location.pathname,
      href: s.location.href,
      hash: s.location.hash,
    }),
  });
  const [saving, setSaving] = useState(isSavingBeforeBack);
  const [, setTick] = useState(0);

  useEffect(() => {
    const onSaveChange = (v: boolean) => setSaving(v);
    const onMemUpdate = () => setTick((t) => t + 1);
    savingListeners.add(onSaveChange);
    if (typeof window !== "undefined") {
      window.addEventListener(NAV_MEM_EVENT, onMemUpdate);
    }
    return () => {
      savingListeners.delete(onSaveChange);
      if (typeof window !== "undefined") {
        window.removeEventListener(NAV_MEM_EVENT, onMemUpdate);
      }
    };
  }, []);

  const stack = syncNavigationStack(location.pathname, location.href, location.hash);
  const curNorm = normalizePath(location.pathname);

  let target: NavTarget | null = null;
  if (stack.length >= 2) {
    const prev = stack[stack.length - 2];
    target = {
      href: prev.href || prev.pathname,
      pathname: prev.pathname,
      hash: prev.hash || "",
      label: labelForPath(prev.pathname),
    };
  } else {
    target = fallbackParentForPath(curNorm);
  }

  async function goStepBack(): Promise<void> {
    if (!target || isSavingBeforeBack) return;
    const canProceed = await runAllBeforeBackHandlers();
    if (!canProceed) return;

    const currentStack = readNavStack();
    if (currentStack.length >= 2) {
      writeNavStack(currentStack.slice(0, -1));
    }

    const destPath = normalizePath(target.pathname);
    markPendingScrollRestore(destPath);
    router.history.push(target.href || destPath);
  }

  return { target, saving, goStepBack };
}

export function useSmartBack(
  _kind: "quote" | "event" | "sub-event",
  fallbackPathname: string,
  fallbackLabel?: string,
): {
  primary: NavTarget;
  hubShortcut: NavTarget | null;
  goBack: () => void;
  goToHubShortcut: () => void;
} {
  const { target, goStepBack } = useStepBack();
  const fbNorm = normalizePath(fallbackPathname);
  const primary: NavTarget = target ?? {
    href: fbNorm,
    pathname: fbNorm,
    hash: "",
    label: fallbackLabel || labelForPath(fbNorm),
  };

  return {
    primary,
    hubShortcut: null,
    goBack: () => {
      void goStepBack();
    },
    goToHubShortcut: () => {},
  };
}
// END OF FILE - src/lib/nav-memory.ts
