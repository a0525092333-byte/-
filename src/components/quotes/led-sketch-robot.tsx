import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, Copy, Cpu, FileText, Lock, Plus, RefreshCw, Trash2, Upload, X, Zap } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/hooks/use-session";
import { dataApiToken } from "@/integrations/neon/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/controls";
import { money0, money2 } from "@/lib/quotes";
import type { PriceCatalogItem } from "@/lib/types";

export const LED_ROBOT_OWNER_EMAIL = "a0525092333@gmail.com";

export function isLedRobotOwner(userEmail?: string | null, profileEmail?: string | null): boolean {
  const a = String(userEmail ?? "").trim().toLowerCase();
  const b = String(profileEmail ?? "").trim().toLowerCase();
  return a === LED_ROBOT_OWNER_EMAIL || b === LED_ROBOT_OWNER_EMAIL;
}

export type LedSeriesId = "absen_26" | "absen_39" | "unilumin_39" | "yestech_39";
export type MountingMode = "stage" | "hanging";
export type SchpreitzHeightMode = "economy" | "full";
export type SupplierSide = "right" | "left" | "split";
export type FiberDistancePreset = "50" | "100" | "200";

export type ScreenBodyDraft = {
  id: string;
  name: string;
  series: LedSeriesId;
  widthM: number;
  heightM: number;
  manualCounts: boolean;
  full50x50: number;
  full100x50: number;
  halfCircle: number;
  halfTriangle: number;
  corner90: number;
  mounting: MountingMode;
  notesHe: string;
};

export type RobotQuoteItemPayload = {
  name: string;
  description: string;
  qty: number;
  unit: string;
  unitPrice: number;
};

type QaNoteEntry = {
  id: string;
  createdAt: string;
  sketchLabel: string;
  note: string;
};

type SeriesMeta = {
  id: LedSeriesId;
  label: string;
  shortLabel: string;
  envLabel: "Indoor" | "Outdoor";
  pitchMm: string;
  stock50x50: number;
  case50x50: number;
  stock100x50: number;
  case100x50: number;
  maxPowerNominal50: number;
  maxPowerStretch50: number;
  maxData50: number;
  hasBuiltInPowerJumper: boolean;
  dataJumperLabel: string;
  supportsShapes: boolean;
  defaultPricePerSqm: number;
};

const SERIES_META: Record<LedSeriesId, SeriesMeta> = {
  absen_26: {
    id: "absen_26",
    label: "אבזן (Absen) Indoor · פיץ׳ 2.6 מ״מ",
    shortLabel: "אבזן 2.6 אינדור",
    envLabel: "Indoor",
    pitchMm: "2.6",
    stock50x50: 240,
    case50x50: 8,
    stock100x50: 0,
    case100x50: 0,
    maxPowerNominal50: 20,
    maxPowerStretch50: 24,
    maxData50: 20,
    hasBuiltInPowerJumper: false,
    dataJumperLabel: "מגשר רשת 80 ס״מ",
    supportsShapes: false,
    defaultPricePerSqm: 450,
  },
  absen_39: {
    id: "absen_39",
    label: "אבזן (Absen) Indoor · פיץ׳ 3.9 מ״מ",
    shortLabel: "אבזן 3.9 אינדור",
    envLabel: "Indoor",
    pitchMm: "3.9",
    stock50x50: 360,
    case50x50: 6,
    stock100x50: 0,
    case100x50: 0,
    maxPowerNominal50: 20,
    maxPowerStretch50: 24,
    maxData50: 40,
    hasBuiltInPowerJumper: false,
    dataJumperLabel: "מגשר רשת 80 ס״מ",
    supportsShapes: false,
    defaultPricePerSqm: 350,
  },
  unilumin_39: {
    id: "unilumin_39",
    label: "יונילומן (Unilumin) Outdoor · פיץ׳ 3.9 מ״מ",
    shortLabel: "יונילומן 3.9 אאוטדור",
    envLabel: "Outdoor",
    pitchMm: "3.9",
    stock50x50: 80,
    case50x50: 8,
    stock100x50: 400,
    case100x50: 6,
    maxPowerNominal50: 20,
    maxPowerStretch50: 20,
    maxData50: 40,
    hasBuiltInPowerJumper: true,
    dataJumperLabel: "מגשר רשת 1.5 מ׳ (יונילומן)",
    supportsShapes: false,
    defaultPricePerSqm: 400,
  },
  yestech_39: {
    id: "yestech_39",
    label: "יסטק (YesTech) Indoor · פיץ׳ 3.9 מ״מ + צורניות",
    shortLabel: "יסטק 3.9 אינדור",
    envLabel: "Indoor",
    pitchMm: "3.9",
    stock50x50: 200,
    case50x50: 10,
    stock100x50: 0,
    case100x50: 0,
    maxPowerNominal50: 20,
    maxPowerStretch50: 24,
    maxData50: 40,
    hasBuiltInPowerJumper: false,
    dataJumperLabel: "מגשר רשת 80 ס״מ",
    supportsShapes: true,
    defaultPricePerSqm: 380,
  },
};

const YESTECH_SHAPES_STOCK = {
  halfCircle: { label: "קוביית חצי עיגול (יסטק)", stock: 20, perCase: 10 },
  halfTriangle: { label: "קוביית חצי משולש (יסטק)", stock: 40, perCase: 10 },
  corner90: { label: "קוביית זווית 90° (יסטק)", stock: 24, perCase: 12 },
};

const SCHPREITZ_STOCK = { m20: 100, m15: 100, m10: 30 };

const CAT6_CABLES = [
  { lengthM: 5, colorHe: "כחול / צהוב" },
  { lengthM: 10, colorHe: "אדום" },
  { lengthM: 15, colorHe: "כתום" },
  { lengthM: 25, colorHe: "שחור" },
  { lengthM: 30, colorHe: "אפור" },
  { lengthM: 50, colorHe: "לבן" },
];

const PRICE_STORAGE_KEY = "nsmm_led_robot_sqm_prices_v1";
const QA_NOTES_STORAGE_KEY = "nsmm_led_robot_qa_notes_v1";

function autoCabinetsForDimensions(series: LedSeriesId, widthM: number, heightM: number) {
  const safeW = Math.max(0.5, Math.round(widthM * 2) / 2);
  const safeH = Math.max(0.5, Math.round(heightM * 2) / 2);
  const cols = Math.max(1, Math.round(safeW / 0.5));
  if (series === "unilumin_39") {
    const rows1m = Math.floor(safeH / 1.0);
    const remHalf = Math.round((safeH - rows1m * 1.0) / 0.5);
    return { full100x50: cols * rows1m, full50x50: cols * Math.max(0, remHalf) };
  }
  const rows05 = Math.max(1, Math.round(safeH / 0.5));
  return { full100x50: 0, full50x50: cols * rows05 };
}

function makeScreen(
  patch: Partial<ScreenBodyDraft> & { name: string; series: LedSeriesId; widthM: number; heightM: number },
): ScreenBodyDraft {
  const auto = autoCabinetsForDimensions(patch.series, patch.widthM, patch.heightM);
  return {
    id: crypto.randomUUID(),
    name: patch.name,
    series: patch.series,
    widthM: patch.widthM,
    heightM: patch.heightM,
    manualCounts: patch.manualCounts ?? false,
    full50x50: patch.full50x50 ?? auto.full50x50,
    full100x50: patch.full100x50 ?? auto.full100x50,
    halfCircle: patch.halfCircle ?? 0,
    halfTriangle: patch.halfTriangle ?? 0,
    corner90: patch.corner90 ?? 0,
    mounting: patch.mounting ?? "stage",
    notesHe: patch.notesHe ?? "",
  };
}

const PRESET_SKETCHES: Array<{
  id: string;
  label: string;
  warning?: string;
  schpreitzMode?: SchpreitzHeightMode;
  screens: () => ScreenBodyDraft[];
}> = [
  {
    id: "outdoor_5x35",
    label: "1. דוגמת 5×3.5 אאוטדור",
    schpreitzMode: "economy",
    screens: () => [makeScreen({ name: "מסך מרכזי חוץ", series: "unilumin_39", widthM: 5.0, heightM: 3.5 })],
  },
  {
    id: "red_crown",
    label: "2. כתר צורני (יסטק)",
    screens: () => [
      makeScreen({
        name: "מסך כתר צורני",
        series: "yestech_39",
        widthM: 8.0,
        heightM: 3.5,
        manualCounts: true,
        full50x50: 66,
        halfCircle: 10,
        halfTriangle: 8,
      }),
    ],
  },
  {
    id: "resolume_wings",
    label: "3. כנפיים + מרחף (Resolume)",
    screens: () => [
      makeScreen({ name: "כנף ימין מדורגת", series: "yestech_39", widthM: 2.0, heightM: 3.0, manualCounts: true, full50x50: 17, halfTriangle: 2 }),
      makeScreen({ name: "מסך מרכזי + קרניים", series: "yestech_39", widthM: 6.0, heightM: 3.5, manualCounts: true, full50x50: 62, halfTriangle: 4 }),
      makeScreen({ name: "ריבוע עליון מעוגל 3×3", series: "yestech_39", widthM: 1.5, heightM: 1.5, manualCounts: true, full50x50: 5, halfCircle: 4, mounting: "hanging" }),
      makeScreen({ name: "כנף שמאל מדורגת", series: "yestech_39", widthM: 2.0, heightM: 3.0, manualCounts: true, full50x50: 17, halfTriangle: 2 }),
    ],
  },
  {
    id: "chabad_hadera",
    label: "4. חב״ד חדרה 10×4.5",
    warning: "שים לב: במקרא הכתוב בשרטוט צוין 130 מלאות + 8 משולשים, אך בספירת הגריד המצויר מופיעים 128 מלאות + 10 משולשים!",
    screens: () => [
      makeScreen({ name: "מסך 1 — שער חב״ד חדרה", series: "yestech_39", widthM: 10.0, heightM: 4.5, manualCounts: true, full50x50: 128, halfTriangle: 10 }),
    ],
  },
  {
    id: "visualive_dome",
    label: "5. אוהל VISUALiVE 6×3",
    screens: () => [
      makeScreen({ name: "מסך קשת אוהל VISUALiVE", series: "yestech_39", widthM: 6.0, heightM: 3.0, manualCounts: true, full50x50: 56, halfCircle: 6 }),
    ],
  },
  {
    id: "band_stage",
    label: "6. במת נגנים (אבזן 2.6)",
    screens: () => [
      makeScreen({ name: "כנף ימין", series: "absen_26", widthM: 1.5, heightM: 3.0 }),
      makeScreen({ name: "מסך מרכזי", series: "absen_26", widthM: 4.5, heightM: 3.0 }),
      makeScreen({ name: "כנף שמאל", series: "absen_26", widthM: 1.5, heightM: 3.0 }),
    ],
  },
];

function computeCasesWithSpare(needed: number, perCase: number, totalStock: number, minSpare = 2) {
  if (needed <= 0 || perCase <= 0) {
    return { needed: 0, cases: 0, shippedUnits: 0, spareUnits: 0, overStock: false };
  }
  const maxCasesInStock = Math.max(1, Math.floor(totalStock / perCase));
  let cases = Math.ceil(needed / perCase);
  const baseSpare = cases * perCase - needed;
  if (baseSpare < minSpare && cases + 1 <= maxCasesInStock) {
    cases += 1;
  }
  const shippedUnits = cases * perCase;
  return {
    needed,
    cases,
    shippedUnits,
    spareUnits: shippedUnits - needed,
    overStock: needed > totalStock,
  };
}

function roundJumperPacksOf10(needed: number, minSpare = 5) {
  if (needed <= 0) return { needed: 0, packs: 0, totalSent: 0, spare: 0 };
  let packs = Math.ceil(needed / 10);
  if (packs * 10 - needed < minSpare) packs += 1;
  const totalSent = packs * 10;
  return { needed, packs, totalSent, spare: totalSent - needed };
}

function decomposeSchpreitzColumn(targetH: number): { m20: number; m15: number; m10: number; actualH: number } {
  const h = Math.max(1.0, Math.round(targetH * 2) / 2);
  const table: Record<string, { m20: number; m15: number; m10: number }> = {
    "1": { m20: 0, m15: 0, m10: 1 },
    "1.5": { m20: 0, m15: 1, m10: 0 },
    "2": { m20: 1, m15: 0, m10: 0 },
    "2.5": { m20: 0, m15: 1, m10: 1 },
    "3": { m20: 0, m15: 2, m10: 0 },
    "3.5": { m20: 1, m15: 1, m10: 0 },
    "4": { m20: 2, m15: 0, m10: 0 },
    "4.5": { m20: 0, m15: 3, m10: 0 },
    "5": { m20: 1, m15: 2, m10: 0 },
    "5.5": { m20: 2, m15: 1, m10: 0 },
    "6": { m20: 3, m15: 0, m10: 0 },
  };
  const exact = table[String(h)];
  if (exact) return { ...exact, actualH: h };
  const n20 = Math.floor(h / 2);
  const rem = Math.round((h - n20 * 2) * 2) / 2;
  if (rem === 0.5 && n20 >= 1) return { m20: n20 - 1, m15: 1, m10: 1, actualH: h };
  if (rem === 1.5) return { m20: n20, m15: 1, m10: 0, actualH: h };
  if (rem === 1.0) return { m20: n20, m15: 0, m10: 1, actualH: h };
  return { m20: n20, m15: 0, m10: 0, actualH: n20 * 2 };
}

function pickCat6Cable(distanceM: number) {
  for (const c of CAT6_CABLES) {
    if (c.lengthM >= distanceM) return c;
  }
  return CAT6_CABLES[CAT6_CABLES.length - 1];
}

async function prepareUploadPayload(file: File): Promise<{ mime: string; base64: string; previewUrl: string | null }> {
  if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return { mime: "application/pdf", base64: btoa(binary), previewUrl: null };
  }
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 2048 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("לא ניתן לעבד את התמונה בדפדפן");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.88);
  const idx = dataUrl.indexOf(",");
  return { mime: "image/jpeg", base64: idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl, previewUrl: dataUrl };
}

export function LedSketchRobotDialog({
  open,
  onOpenChange,
  catalog,
  quoteImages,
  onInjectToQuote,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  catalog: PriceCatalogItem[];
  quoteImages?: Array<{ id: string; data_url: string; mime: string; caption: string }>;
  onInjectToQuote: (payload: {
    items: RobotQuoteItemPayload[];
    customerPowerNote: string | null;
    crewFieldNotesBlock: string | null;
  }) => void;
}) {
  const { user, profile } = useSession();
  const isOwner = isLedRobotOwner(user?.email, profile?.email);

  const [screens, setScreens] = useState<ScreenBodyDraft[]>(() => PRESET_SKETCHES[0].screens());
  const [schpreitzMode, setSchpreitzMode] = useState<SchpreitzHeightMode>("economy");
  const [supplierSide, setSupplierSide] = useState<SupplierSide>("right");
  const [fiberPreset, setFiberPreset] = useState<FiberDistancePreset>("50");
  const [redundancyBackup, setRedundancyBackup] = useState(false);
  const [activeTab, setActiveTab] = useState<"quote" | "warehouse" | "wiring" | "qa">("quote");

  const [pricesPerSqm, setPricesPerSqm] = useState<Record<LedSeriesId, string>>(() => {
    try {
      const raw = localStorage.getItem(PRICE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          return {
            absen_26: String(parsed.absen_26 ?? SERIES_META.absen_26.defaultPricePerSqm),
            absen_39: String(parsed.absen_39 ?? SERIES_META.absen_39.defaultPricePerSqm),
            unilumin_39: String(parsed.unilumin_39 ?? SERIES_META.unilumin_39.defaultPricePerSqm),
            yestech_39: String(parsed.yestech_39 ?? SERIES_META.yestech_39.defaultPricePerSqm),
          };
        }
      }
    } catch {
      /* ignore */
    }
    return {
      absen_26: String(SERIES_META.absen_26.defaultPricePerSqm),
      absen_39: String(SERIES_META.absen_39.defaultPricePerSqm),
      unilumin_39: String(SERIES_META.unilumin_39.defaultPricePerSqm),
      yestech_39: String(SERIES_META.yestech_39.defaultPricePerSqm),
    };
  });

  const [injectItemsFlag, setInjectItemsFlag] = useState(true);
  const [injectCustomerNoteFlag, setInjectCustomerNoteFlag] = useState(true);
  const [injectFieldNotesFlag, setInjectFieldNotesFlag] = useState(false);

  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [aiSummary, setAiSummary] = useState<string | null>(null);
  const [aiLegendText, setAiLegendText] = useState<string | null>(null);
  const [discrepancyWarning, setDiscrepancyWarning] = useState<string | null>(null);
  const [sketchPreviewUrl, setSketchPreviewUrl] = useState<string | null>(null);
  const [sketchFileName, setSketchFileName] = useState<string>("");
  const [lastPayload, setLastPayload] = useState<{ mime: string; base64: string } | null>(null);
  const [aiHint, setAiHint] = useState("");
  const [serverStatus, setServerStatus] = useState<"checking" | "ready" | "missing_key" | "not_wired">("checking");

  const [qaNotes, setQaNotes] = useState<QaNoteEntry[]>(() => {
    try {
      const raw = localStorage.getItem(QA_NOTES_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as QaNoteEntry[]) : [];
    } catch {
      return [];
    }
  });
  const [qaDraftLabel, setQaDraftLabel] = useState("");
  const [qaDraftText, setQaDraftText] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      localStorage.setItem(PRICE_STORAGE_KEY, JSON.stringify(pricesPerSqm));
    } catch {
      /* ignore */
    }
  }, [pricesPerSqm]);

  useEffect(() => {
    try {
      localStorage.setItem(QA_NOTES_STORAGE_KEY, JSON.stringify(qaNotes));
    } catch {
      /* ignore */
    }
  }, [qaNotes]);

  useEffect(() => {
    if (!open || !isOwner) return;
    let cancelled = false;
    (async () => {
      try {
        setServerStatus("checking");
        const token = await dataApiToken();
        const res = await fetch("/api/led-robot/ping", {
          headers: { authorization: `Bearer ${token}`, accept: "application/json" },
        });
        if (cancelled) return;
        if (res.status === 404) {
          setServerStatus("not_wired");
          return;
        }
        const data = await res.json().catch(() => null);
        if (res.ok && data?.ok) {
          setServerStatus(data.geminiConfigured ? "ready" : "missing_key");
        } else {
          setServerStatus("not_wired");
        }
      } catch {
        if (!cancelled) setServerStatus("not_wired");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, isOwner]);

  async function runAiDecode(mime: string, base64: string, fileNameLabel?: string) {
    setScanning(true);
    setScanError(null);
    try {
      const token = await dataApiToken();
      const res = await fetch("/api/led-robot/decode", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({ mime, data: base64, hint: aiHint.trim() || undefined }),
      });
      if (res.status === 404) {
        setScanError("נתיב השרת /api/led-robot/decode טרם חובר ב-server/index.mjs");
        setScanning(false);
        return;
      }
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok || !data?.decoded) {
        setScanError(data?.message || `פענוח הסקיצה נכשל (HTTP ${res.status})`);
        setScanning(false);
        return;
      }

      const dec = data.decoded;
      const defaultSeries: LedSeriesId = dec.suggestedSeries || "absen_39";
      const nextScreens: ScreenBodyDraft[] = (dec.screens || []).map((s: any, i: number) => {
        const hasShapes = (s.halfCircle || 0) > 0 || (s.halfTriangle || 0) > 0 || (s.corner90 || 0) > 0;
        const series: LedSeriesId = hasShapes ? "yestech_39" : defaultSeries;
        const w = Number(s.widthM) || 3;
        const h = Number(s.heightM) || 2;
        const auto = autoCabinetsForDimensions(series, w, h);
        const totalDetectedStd = (Number(s.full50x50) || 0) + (Number(s.full100x50) || 0);
        const isUniluminAuto = series === "unilumin_39" && Number(s.full100x50) === 0 && !s.isSteppedOrShaped;

        const full100x50 = isUniluminAuto ? auto.full100x50 : Number(s.full100x50) || 0;
        const full50x50 = isUniluminAuto
          ? auto.full50x50
          : totalDetectedStd > 0
            ? Number(s.full50x50) || 0
            : auto.full50x50;

        const expectedGridCells = Math.round(w / 0.5) * Math.round(h / 0.5);
        const manualCounts =
          hasShapes ||
          Boolean(s.isSteppedOrShaped) ||
          (series !== "unilumin_39" && full50x50 !== expectedGridCells);

        return {
          id: crypto.randomUUID(),
          name: String(s.name || `מסך ${i + 1}`),
          series,
          widthM: w,
          heightM: h,
          manualCounts,
          full50x50,
          full100x50,
          halfCircle: Number(s.halfCircle) || 0,
          halfTriangle: Number(s.halfTriangle) || 0,
          corner90: Number(s.corner90) || 0,
          mounting: s.mounting === "hanging" ? "hanging" : "stage",
          notesHe: String(s.notesHe || ""),
        };
      });

      if (nextScreens.length) {
        setScreens(nextScreens);
        if (defaultSeries === "unilumin_39") setSchpreitzMode("full");
      }
      setAiSummary(dec.summaryHe || null);
      setAiLegendText(dec.legendTextFound || null);
      setDiscrepancyWarning(dec.discrepancyWarning || null);
      if (fileNameLabel) setQaDraftLabel(fileNameLabel);
      toast.success(`הסקיצה פוענחה (${nextScreens.length} גופי מסך)`);
    } catch (err: any) {
      setScanError(err?.message || "שגיאת תקשורת בפענוח הסקיצה");
    } finally {
      setScanning(false);
    }
  }

  async function handleFileSelected(file: File | null | undefined) {
    if (!file) return;
    setScanError(null);
    try {
      const prep = await prepareUploadPayload(file);
      setSketchFileName(file.name);
      setSketchPreviewUrl(prep.previewUrl);
      setLastPayload({ mime: prep.mime, base64: prep.base64 });
      await runAiDecode(prep.mime, prep.base64, file.name);
    } catch (err: any) {
      setScanError(err?.message || "לא הצלחנו לקרוא את הקובץ");
    }
  }

  useEffect(() => {
    if (!open || !isOwner) return;
    function onPaste(e: ClipboardEvent) {
      const clipItems = e.clipboardData?.items;
      if (!clipItems) return;
      for (const item of Array.from(clipItems)) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            void handleFileSelected(
              new File([file], `צילום-מסך-${new Date().toTimeString().slice(0, 8)}.png`, { type: file.type }),
            );
            return;
          }
        }
      }
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [open, isOwner, aiHint]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !scanning) onOpenChange(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, scanning, onOpenChange]);

  const calc = useMemo(() => {
    const warnings: string[] = [];
    const bySeries: Record<
      LedSeriesId,
      {
        full50x50: number;
        full100x50: number;
        halfCircle: number;
        halfTriangle: number;
        corner90: number;
        stdAreaSqm: number;
        screenDescriptions: string[];
      }
    > = {
      absen_26: { full50x50: 0, full100x50: 0, halfCircle: 0, halfTriangle: 0, corner90: 0, stdAreaSqm: 0, screenDescriptions: [] },
      absen_39: { full50x50: 0, full100x50: 0, halfCircle: 0, halfTriangle: 0, corner90: 0, stdAreaSqm: 0, screenDescriptions: [] },
      unilumin_39: { full50x50: 0, full100x50: 0, halfCircle: 0, halfTriangle: 0, corner90: 0, stdAreaSqm: 0, screenDescriptions: [] },
      yestech_39: { full50x50: 0, full100x50: 0, halfCircle: 0, halfTriangle: 0, corner90: 0, stdAreaSqm: 0, screenDescriptions: [] },
    };

    let schM20 = 0;
    let schM15 = 0;
    let schM10 = 0;
    let totalSchColumns = 0;
    const schBreakdownLines: string[] = [];
    let hasHangingScreens = false;

    let totalActiveMains = 0;
    let mains5m = 0;
    let mains10m = 0;
    let totalActivePorts = 0;
    const cat6Counts = new Map<number, number>();
    let maxCat6LengthUsed = 5;
    let totalElectrical32AFraction = 0;

    const wiringPlanPerScreen: Array<{
      screenName: string;
      seriesLabel: string;
      powerLines: string[];
      dataLines: string[];
    }> = [];

    screens.forEach((scr, screenIdx) => {
      const hasShapes = scr.halfCircle > 0 || scr.halfTriangle > 0 || scr.corner90 > 0;
      const effSeries: LedSeriesId = hasShapes ? "yestech_39" : scr.series;
      const meta = SERIES_META[effSeries];

      const f50 = Math.max(0, Math.round(scr.full50x50));
      const f100 = effSeries === "unilumin_39" ? Math.max(0, Math.round(scr.full100x50)) : 0;
      const hc = effSeries === "yestech_39" ? Math.max(0, Math.round(scr.halfCircle)) : 0;
      const ht = effSeries === "yestech_39" ? Math.max(0, Math.round(scr.halfTriangle)) : 0;
      const c90 = effSeries === "yestech_39" ? Math.max(0, Math.round(scr.corner90)) : 0;

      const areaSqm = f50 * 0.25 + f100 * 0.5;
      bySeries[effSeries].full50x50 += f50;
      bySeries[effSeries].full100x50 += f100;
      bySeries[effSeries].halfCircle += hc;
      bySeries[effSeries].halfTriangle += ht;
      bySeries[effSeries].corner90 += c90;
      bySeries[effSeries].stdAreaSqm += areaSqm;

      const shapeParts = [
        hc > 0 ? `${hc} חצי עיגול` : "",
        ht > 0 ? `${ht} חצי משולש` : "",
        c90 > 0 ? `${c90} זווית 90°` : "",
      ].filter(Boolean);
      bySeries[effSeries].screenDescriptions.push(
        `${scr.name}: ${scr.widthM}×${scr.heightM} מ׳ (${areaSqm} מ״ר${shapeParts.length ? ` + ${shapeParts.join(", ")}` : ""}${scr.mounting === "hanging" ? " · בתלייה" : ""})`,
      );

      const smallEqLoad = f50 + f100 * 2 + hc + ht + c90;
      totalElectrical32AFraction += smallEqLoad / (meta.maxPowerNominal50 * 6);

      if (scr.mounting === "hanging") {
        hasHangingScreens = true;
        schBreakdownLines.push(`${scr.name}: בתלייה באוויר (ללא שפרייצים — פלייברים להשלמה ידנית)`);
      } else if (scr.heightM >= 1.0) {
        const colsCount = Math.max(1, Math.ceil(scr.widthM));
        const targetH = schpreitzMode === "full" ? scr.heightM : Math.max(1.0, Math.round((scr.heightM - 0.5) * 2) / 2);
        const colSpec = decomposeSchpreitzColumn(targetH);
        totalSchColumns += colsCount;
        schM20 += colSpec.m20 * colsCount;
        schM15 += colSpec.m15 * colsCount;
        schM10 += colSpec.m10 * colsCount;
        const partsStr = [
          colSpec.m20 ? `${colSpec.m20}×2.0מ׳` : "",
          colSpec.m15 ? `${colSpec.m15}×1.5מ׳` : "",
          colSpec.m10 ? `${colSpec.m10}×1.0מ׳` : "",
        ].filter(Boolean).join(" + ");
        schBreakdownLines.push(
          `${scr.name} (רוחב ${scr.widthM} מ׳ × גובה ${scr.heightM} מ׳): ${colsCount} עמודי שפרייץ בגובה ${colSpec.actualH} מ׳ (${partsStr} לעמוד)`,
        );
      }

      const cols = Math.max(1, Math.round(scr.widthM / 0.5));
      const powerLines: string[] = [];
      const dataLines: string[] = [];
      const entrySideLabel =
        supplierSide === "split"
          ? screenIdx % 2 === 0 ? "קצה ימין" : "קצה שמאל"
          : supplierSide === "right" ? "קצה ימין" : "קצה שמאל";
      const isFarWing = screens.length > 1 && supplierSide !== "split" && screenIdx === screens.length - 1;

      if (effSeries === "unilumin_39") {
        const largeRows = cols > 0 ? Math.ceil(f100 / cols) : 0;
        const smallRows = cols > 0 ? Math.ceil(f50 / cols) : 0;
        const largeRowsPerMain = Math.floor(10 / cols);
        if (largeRows > 0) {
          if (largeRowsPerMain >= 1) {
            let r = 1;
            while (r <= largeRows) {
              const rEnd = Math.min(largeRows, r + largeRowsPerMain - 1);
              const cabsInGroup = Math.min(10 * largeRowsPerMain, f100 - (r - 1) * cols);
              totalActiveMains += 1;
              if (isFarWing) mains10m += 1;
              else mains5m += 1;
              powerLines.push(
                `מיין ${totalActiveMains}: שורות ${r}${rEnd > r ? `–${rEnd}` : ""} שלמות (${Math.max(1, cabsInGroup)} קוביות 1.0×0.5) — כניסה מ${entrySideLabel}`,
              );
              r = rEnd + 1;
            }
          } else {
            for (let r = 1; r <= largeRows; r++) {
              const splits = Math.ceil(cols / 10);
              for (let sp = 0; sp < splits; sp++) {
                totalActiveMains += 1;
                if (sp === 0 && !isFarWing) mains5m += 1;
                else mains10m += 1;
                powerLines.push(
                  `מיין ${totalActiveMains}: שורה ${r} (${sp === 0 ? "חצי ימין מקצה ימין" : "חצי שמאל מקצה שמאל"}) — ללא חיבור באמצע מסך`,
                );
              }
            }
          }
        }
        if (smallRows > 0) {
          const smallMains = Math.max(1, Math.ceil(f50 / 20));
          for (let sm = 0; sm < smallMains; sm++) {
            totalActiveMains += 1;
            if (sm === 0 && !isFarWing) mains5m += 1;
            else mains10m += 1;
            powerLines.push(
              `מיין ${totalActiveMains}: שורה עליונה 0.5×0.5 (${Math.min(20, f50 - sm * 20)} קוביות) — כניסה מ${sm === 0 ? entrySideLabel : "קצה נגדי"}`,
            );
          }
        }

        const totalSmallEq = f100 * 2 + f50;
        const rowUnitsList: Array<{ label: string; eq: number }> = [];
        for (let r = 1; r <= largeRows; r++) rowUnitsList.push({ label: `שורה ${r} (1.0×0.5)`, eq: cols * 2 });
        for (let r = 1; r <= smallRows; r++) rowUnitsList.push({ label: `שורה עליונה (0.5×0.5)`, eq: cols });
        if (totalSmallEq > 0) {
          if (cols * 2 <= 40) {
            let acc = 0;
            let labels: string[] = [];
            const flushPort = () => {
              if (!labels.length) return;
              totalActivePorts += 1;
              const dist = isFarWing ? 12 : totalActivePorts <= 2 ? 5 : 9;
              const cable = pickCat6Cable(dist);
              cat6Counts.set(cable.lengthM, (cat6Counts.get(cable.lengthM) ?? 0) + 1);
              if (cable.lengthM > maxCat6LengthUsed) maxCat6LengthUsed = cable.lengthM;
              dataLines.push(`פורט ${totalActivePorts}: ${labels.join(" + ")} — כניסה מ${entrySideLabel} · כבל ${cable.lengthM} מ׳ (${cable.colorHe})`);
              acc = 0;
              labels = [];
            };
            for (const ru of rowUnitsList) {
              if (acc + ru.eq > 40 && labels.length) flushPort();
              acc += ru.eq;
              labels.push(ru.label);
            }
            flushPort();
          } else {
            for (const ru of rowUnitsList) {
              const splits = Math.ceil(ru.eq / 40);
              for (let sp = 0; sp < splits; sp++) {
                totalActivePorts += 1;
                const dist = sp === 0 && !isFarWing ? 5 : Math.min(25, Math.ceil(scr.widthM + 4));
                const cable = pickCat6Cable(dist);
                cat6Counts.set(cable.lengthM, (cat6Counts.get(cable.lengthM) ?? 0) + 1);
                if (cable.lengthM > maxCat6LengthUsed) maxCat6LengthUsed = cable.lengthM;
                dataLines.push(
                  `פורט ${totalActivePorts}: ${ru.label} (${sp === 0 ? "חצי ימין מקצה ימין" : "חצי שמאל מקצה שמאל"}) · כבל ${cable.lengthM} מ׳ (${cable.colorHe})`,
                );
              }
            }
          }
        }
      } else {
        const totalCabs = f50 + hc + ht + c90;
        if (totalCabs > 0) {
          const effRows = Math.max(1, Math.round(scr.heightM / 0.5));
          const cabsPerRow = Math.max(1, Math.ceil(totalCabs / effRows));

          if (totalCabs <= meta.maxPowerStretch50) {
            totalActiveMains += 1;
            if (isFarWing) mains10m += 1;
            else mains5m += 1;
            powerLines.push(`מיין ${totalActiveMains}: כל המסך יחד (${totalCabs} קוביות) — כניסה מ${entrySideLabel}`);
          } else if (cabsPerRow <= meta.maxPowerStretch50) {
            const rowsPerMain = Math.max(1, Math.floor(meta.maxPowerStretch50 / cabsPerRow));
            let r = 1;
            let rem = totalCabs;
            while (r <= effRows && rem > 0) {
              const rEnd = Math.min(effRows, r + rowsPerMain - 1);
              const groupCabs = Math.min(rem, rowsPerMain * cabsPerRow);
              rem -= groupCabs;
              totalActiveMains += 1;
              if (isFarWing || r > 4) mains10m += 1;
              else mains5m += 1;
              powerLines.push(`מיין ${totalActiveMains}: שורות ${r}${rEnd > r ? `–${rEnd}` : ""} שלמות (${groupCabs} קוביות) — כניסה מ${entrySideLabel}`);
              r = rEnd + 1;
            }
          } else {
            for (let r = 1; r <= effRows; r++) {
              const splits = Math.ceil(cabsPerRow / meta.maxPowerStretch50);
              for (let sp = 0; sp < splits; sp++) {
                totalActiveMains += 1;
                if (sp === 0 && !isFarWing) mains5m += 1;
                else mains10m += 1;
                powerLines.push(`מיין ${totalActiveMains}: שורה ${r} (${sp === 0 ? "חצי ימין מקצה ימין" : "חצי שמאל מקצה שמאל"}) — ללא חיבור באמצע מסך`);
              }
            }
          }

          if (totalCabs <= meta.maxData50) {
            totalActivePorts += 1;
            const dist = isFarWing ? 10 : 5;
            const cable = pickCat6Cable(dist);
            cat6Counts.set(cable.lengthM, (cat6Counts.get(cable.lengthM) ?? 0) + 1);
            if (cable.lengthM > maxCat6LengthUsed) maxCat6LengthUsed = cable.lengthM;
            dataLines.push(`פורט ${totalActivePorts}: כל המסך יחד (${totalCabs} קוביות) — כניסה מ${entrySideLabel} · כבל ${cable.lengthM} מ׳ (${cable.colorHe})`);
          } else if (cabsPerRow <= meta.maxData50) {
            const rowsPerPort = Math.max(1, Math.floor(meta.maxData50 / cabsPerRow));
            let r = 1;
            let rem = totalCabs;
            let localPortIdx = 0;
            while (r <= effRows && rem > 0) {
              const rEnd = Math.min(effRows, r + rowsPerPort - 1);
              const groupCabs = Math.min(rem, rowsPerPort * cabsPerRow);
              rem -= groupCabs;
              totalActivePorts += 1;
              localPortIdx += 1;
              const dist = isFarWing ? 12 : localPortIdx <= 2 ? 5 : 10;
              const cable = pickCat6Cable(dist);
              cat6Counts.set(cable.lengthM, (cat6Counts.get(cable.lengthM) ?? 0) + 1);
              if (cable.lengthM > maxCat6LengthUsed) maxCat6LengthUsed = cable.lengthM;
              dataLines.push(
                `פורט ${totalActivePorts}: שורות ${r}${rEnd > r ? `–${rEnd}` : ""} שלמות (${groupCabs} קוביות) — כניסה מ${entrySideLabel} · כבל ${cable.lengthM} מ׳ (${cable.colorHe})`,
              );
              r = rEnd + 1;
            }
          } else {
            for (let r = 1; r <= effRows; r++) {
              const splits = Math.ceil(cabsPerRow / meta.maxData50);
              for (let sp = 0; sp < splits; sp++) {
                totalActivePorts += 1;
                const dist = sp === 0 && !isFarWing ? 5 : Math.min(25, Math.ceil(scr.widthM + 3));
                const cable = pickCat6Cable(dist);
                cat6Counts.set(cable.lengthM, (cat6Counts.get(cable.lengthM) ?? 0) + 1);
                if (cable.lengthM > maxCat6LengthUsed) maxCat6LengthUsed = cable.lengthM;
                dataLines.push(
                  `פורט ${totalActivePorts}: שורה ${r} (${sp === 0 ? "חצי ימין מקצה ימין" : "חצי שמאל מקצה שמאל"}) · כבל ${cable.lengthM} מ׳ (${cable.colorHe})`,
                );
              }
            }
          }
        }
      }

      wiringPlanPerScreen.push({ screenName: scr.name, seriesLabel: meta.shortLabel, powerLines, dataLines });
    });

    let schUpgradedCount = 0;
    while (schM10 > SCHPREITZ_STOCK.m10 && schM15 > 0) {
      schM10 -= 1;
      schM15 += 1;
      schUpgradedCount += 1;
    }
    if (schUpgradedCount > 0) {
      warnings.push(`אופטימיזציית מלאי שפרייצים: ${schUpgradedCount} עמודים שודרגו אוטומטית מ-1.0 מ׳ ל-1.5 מ׳ כדי לא לחרוג ממגבלת 30 יח׳ שפרייץ 1 מ׳ במחסן.`);
    }
    if (schM20 > SCHPREITZ_STOCK.m20) warnings.push(`חריגת מלאי שפרייץ 2.0 מ׳: נדרשים ${schM20} מתוך ${SCHPREITZ_STOCK.m20} במלאי!`);
    if (schM15 > SCHPREITZ_STOCK.m15) warnings.push(`חריגת מלאי שפרייץ 1.5 מ׳: נדרשים ${schM15} מתוך ${SCHPREITZ_STOCK.m15} במלאי!`);
    if (schM10 > SCHPREITZ_STOCK.m10) warnings.push(`חריגת מלאי שפרייץ 1.0 מ׳: נדרשים ${schM10} מתוך ${SCHPREITZ_STOCK.m10} במלאי!`);

    const caseRows: Array<{
      label: string;
      needed: number;
      perCase: number;
      cases: number;
      shipped: number;
      spare: number;
      stock: number;
      overStock: boolean;
    }> = [];

    let indoorPowerJumpersNeeded = 0;
    let indoorData80Needed = 0;
    let outdoorData150Needed = 0;

    (Object.keys(bySeries) as LedSeriesId[]).forEach((sid) => {
      const agg = bySeries[sid];
      const meta = SERIES_META[sid];
      if (agg.full100x50 > 0) {
        const c = computeCasesWithSpare(agg.full100x50, meta.case100x50, meta.stock100x50, 2);
        caseRows.push({
          label: `${meta.shortLabel} — קוביות 1.0×0.5 מ׳`,
          needed: agg.full100x50,
          perCase: meta.case100x50,
          cases: c.cases,
          shipped: c.shippedUnits,
          spare: c.spareUnits,
          stock: meta.stock100x50,
          overStock: c.overStock,
        });
        if (c.overStock) warnings.push(`חריגת מלאי ${meta.shortLabel} (1.0×0.5): נדרשות ${agg.full100x50} מתוך ${meta.stock100x50}!`);
      }
      if (agg.full50x50 > 0) {
        const c = computeCasesWithSpare(agg.full50x50, meta.case50x50, meta.stock50x50, 2);
        caseRows.push({
          label: `${meta.shortLabel} — קוביות 0.5×0.5 מ׳`,
          needed: agg.full50x50,
          perCase: meta.case50x50,
          cases: c.cases,
          shipped: c.shippedUnits,
          spare: c.spareUnits,
          stock: meta.stock50x50,
          overStock: c.overStock,
        });
        if (c.overStock) warnings.push(`חריגת מלאי ${meta.shortLabel} (0.5×0.5): נדרשות ${agg.full50x50} מתוך ${meta.stock50x50}!`);
      }

      if (sid === "yestech_39") {
        for (const key of ["halfCircle", "halfTriangle", "corner90"] as const) {
          const qty = agg[key];
          if (qty > 0) {
            const spec = YESTECH_SHAPES_STOCK[key];
            const c = computeCasesWithSpare(qty, spec.perCase, spec.stock, 2);
            caseRows.push({
              label: spec.label,
              needed: qty,
              perCase: spec.perCase,
              cases: c.cases,
              shipped: c.shippedUnits,
              spare: c.spareUnits,
              stock: spec.stock,
              overStock: c.overStock,
            });
            if (c.overStock) warnings.push(`חריגת מלאי ${spec.label}: נדרשות ${qty} מתוך ${spec.stock} במלאי!`);
          }
        }
      }

      const totalSeriesCabs = agg.full50x50 + agg.full100x50 + agg.halfCircle + agg.halfTriangle + agg.corner90;
      if (sid === "unilumin_39") {
        outdoorData150Needed += totalSeriesCabs;
      } else {
        indoorPowerJumpersNeeded += totalSeriesCabs;
        indoorData80Needed += totalSeriesCabs;
      }
    });

    const powerJumperPack = roundJumperPacksOf10(indoorPowerJumpersNeeded, 5);
    const data80Pack = roundJumperPacksOf10(indoorData80Needed, 5);
    const data150Pack = roundJumperPacksOf10(outdoorData150Needed, 5);

    const minBoardsByMains = Math.max(1, Math.ceil(Math.max(1, totalActiveMains) / 6));
    const boards32A = supplierSide === "split" && totalActiveMains >= 2 ? Math.max(2, minBoardsByMains) : minBoardsByMains;
    const venue32ASockets = Math.max(1, Math.ceil(Math.max(0.01, totalElectrical32AFraction)));
    const canBridgeBoards = boards32A > 1 && venue32ASockets < boards32A;
    const bridgedConnections = Math.max(0, boards32A - venue32ASockets);
    const cables32A_20m = venue32ASockets + bridgedConnections;
    const spareMain10m = totalActiveMains > 0 ? 1 : 0;

    let vx1000Qty = 0;
    let vx2000Qty = 0;
    let cvt10Qty = 0;
    if (totalActivePorts > 0) {
      if (totalActivePorts <= 10 && !redundancyBackup && supplierSide !== "split") {
        vx1000Qty = 1;
        cvt10Qty = 1;
      } else if (totalActivePorts <= 20) {
        vx2000Qty = 1;
        const baseCvt = totalActivePorts > 10 || supplierSide === "split" ? 2 : 1;
        cvt10Qty = redundancyBackup ? Math.min(4, baseCvt * 2) : baseCvt;
      } else {
        vx2000Qty = Math.ceil(totalActivePorts / 20);
        cvt10Qty = Math.ceil(totalActivePorts / 10) * (redundancyBackup ? 2 : 1);
      }
    }
    if (vx1000Qty > 12) warnings.push(`חריגת מלאי VX1000: נדרשים ${vx1000Qty} מתוך 12!`);
    if (vx2000Qty > 4) warnings.push(`חריגת מלאי VX2000: נדרשים ${vx2000Qty} מתוך 4!`);

    const activeFiberReels = cvt10Qty;
    const spareFiberReels = cvt10Qty > 0 ? 1 : 0;

    const cat6Factor = redundancyBackup ? 2 : 1;
    const spareCat6 = pickCat6Cable(maxCat6LengthUsed);
    const cat6Summary = CAT6_CABLES.map((c) => {
      const active = (cat6Counts.get(c.lengthM) ?? 0) * cat6Factor;
      const spare = totalActivePorts > 0 && c.lengthM === spareCat6.lengthM ? 1 : 0;
      return { ...c, active, spare, total: active + spare };
    }).filter((c) => c.total > 0);

    const quoteItems: RobotQuoteItemPayload[] = [];
    (Object.keys(bySeries) as LedSeriesId[]).forEach((sid) => {
      const agg = bySeries[sid];
      const meta = SERIES_META[sid];
      const sqmRate = Math.max(0, Number(pricesPerSqm[sid]) || 0);

      if (agg.stdAreaSqm > 0) {
        quoteItems.push({
          name: `מסך לד ${meta.shortLabel} (פיץ׳ ${meta.pitchMm} מ״מ)`,
          description: agg.screenDescriptions.join("\n"),
          qty: Math.round(agg.stdAreaSqm * 100) / 100,
          unit: "מ״ר",
          unitPrice: sqmRate,
        });
      }

      const totalShapes = agg.halfCircle + agg.halfTriangle + agg.corner90;
      if (totalShapes > 0) {
        const shapeDetails = [
          agg.halfCircle > 0 ? `${agg.halfCircle} × חצי עיגול` : "",
          agg.halfTriangle > 0 ? `${agg.halfTriangle} × חצי משולש` : "",
          agg.corner90 > 0 ? `${agg.corner90} × זווית 90°` : "",
        ].filter(Boolean).join(" · ");
        quoteItems.push({
          name: `קוביות לד צורניות — ${meta.shortLabel}`,
          description: `פירוט יחידות צורניות: ${shapeDetails} (תעריף יחידה: 50% ממחיר מ״ר)`,
          qty: totalShapes,
          unit: "יח׳",
          unitPrice: Math.round(sqmRate * 0.5 * 100) / 100,
        });
      }
    });

    const totalNetPrice = quoteItems.reduce((sum, it) => sum + it.qty * it.unitPrice, 0);
    const totalAreaSqm = (Object.values(bySeries) as Array<{ stdAreaSqm: number }>).reduce((s, a) => s + a.stdAreaSqm, 0);
    const totalCabinetsNet = (
      Object.values(bySeries) as Array<{ full50x50: number; full100x50: number; halfCircle: number; halfTriangle: number; corner90: number }>
    ).reduce((s, a) => s + a.full50x50 + a.full100x50 + a.halfCircle + a.halfTriangle + a.corner90, 0);

    const customerPowerNote =
      venue32ASockets === 1
        ? "דרישת חשמל למסכי לד: שקע תלת-פאזי 32A תקני צמוד לבמה."
        : `דרישת חשמל למסכי לד: ${venue32ASockets} הזנות תלת-פאזי 32A נפרדות צמודות לבמה (ללא גישור על אותו שקע).`;

    const warehouseLines: string[] = [
      "=== מפרט העמסה וחיווט מסכי לד (רובוט לדים) ===",
      ...caseRows.map((r) => `• ${r.label}: ${r.cases} כייסים (${r.shipped} יח׳ סה״כ = ${r.needed} נטו + ${r.spare} ספייר)`),
    ];
    if (totalSchColumns > 0) {
      const schParts = [
        schM20 ? `${schM20} × שפרייץ 2.0 מ׳` : "",
        schM15 ? `${schM15} × שפרייץ 1.5 מ׳` : "",
        schM10 ? `${schM10} × שפרייץ 1.0 מ׳` : "",
      ].filter(Boolean).join(" | ");
      warehouseLines.push(`• שפרייצים (${totalSchColumns} עמודים): ${schParts} + ברגים לבמה ואזיקונים כבדים`);
    }
    if (hasHangingScreens) {
      warehouseLines.push("• תלייה: קיימים גופי מסך בתלייה — יש להשלים פלייברים ואביזרי הרמה ידנית");
    }
    if (powerJumperPack.totalSent > 0) {
      warehouseLines.push(`• מגשרי חשמל לקוביות: ${powerJumperPack.totalSent} יח׳ (${powerJumperPack.packs} חב׳ של 10 · ${powerJumperPack.spare} ספייר)`);
    }
    if (data80Pack.totalSent > 0) {
      warehouseLines.push(`• מגשרי רשת 80 ס״מ: ${data80Pack.totalSent} יח׳ (${data80Pack.packs} חב׳ של 10 · ${data80Pack.spare} ספייר)`);
    }
    if (data150Pack.totalSent > 0) {
      warehouseLines.push(`• מגשרי רשת 1.5 מ׳ (יונילומן): ${data150Pack.totalSent} יח׳ (${data150Pack.packs} חב׳ של 10 · ${data150Pack.spare} ספייר)`);
    }
    warehouseLines.push(
      `• חשמל ראשי: ${boards32A} × לוח חשמל 32A${canBridgeBoards ? " (מגושרים ביניהם על שקע 32A אחד באולם)" : venue32ASockets > 1 ? ` (${venue32ASockets} הזנות 32A נפרדות מהאולם — ללא גישור!)` : ""} | ${cables32A_20m} × כבל תלת-פאזי 32A (20 מ׳)`,
    );
    warehouseLines.push(`• מיינים סיקון 16A: ${mains5m > 0 ? `${mains5m} × מיין 5 מ׳ + ` : ""}${mains10m + spareMain10m} × מיין 10 מ׳ (כולל 1 ספייר)`);
    warehouseLines.push(
      `• פרוססור ושידור: ${vx1000Qty ? `${vx1000Qty} × NovaStar VX1000` : ""}${vx2000Qty ? `${vx2000Qty} × NovaStar VX2000` : ""} + ${cvt10Qty} × CVT10 | ${activeFiberReels + spareFiberReels} × גלגלת סיב אופטי (${fiberPreset} מ׳+ · כולל 1 ספייר)`,
    );
    if (cat6Summary.length) {
      warehouseLines.push(
        `• כבלי רשת ראשיים מה-CVT10: ${cat6Summary.map((c) => `${c.total} × ${c.lengthM} מ׳ (${c.colorHe}${c.spare ? " · כולל ספייר" : ""})`).join(" | ")}`,
      );
    }
    warehouseLines.push("--- מפת חיווט בשורות שלמות ---");
    for (const wp of wiringPlanPerScreen) {
      warehouseLines.push(`[${wp.screenName} — ${wp.seriesLabel}]`);
      wp.powerLines.forEach((l) => warehouseLines.push(`  חשמל: ${l}`));
      wp.dataLines.forEach((l) => warehouseLines.push(`  רשת: ${l}`));
    }

    return {
      warnings,
      caseRows,
      totalAreaSqm,
      totalCabinetsNet,
      sch: { m20: schM20, m15: schM15, m10: schM10, totalColumns: totalSchColumns, breakdown: schBreakdownLines, hasHangingScreens },
      jumpers: { power: powerJumperPack, data80: data80Pack, data150: data150Pack },
      power: {
        totalActiveMains,
        mains5m,
        mains10m,
        spareMain10m,
        boards32A,
        venue32ASockets,
        canBridgeBoards,
        cables32A_20m,
        loadPercentOfSingle32A: Math.round(totalElectrical32AFraction * 100),
      },
      processing: { totalActivePorts, vx1000Qty, vx2000Qty, cvt10Qty, activeFiberReels, spareFiberReels, cat6Summary },
      wiringPlanPerScreen,
      quoteItems,
      totalNetPrice,
      customerPowerNote,
      warehouseTextBlock: warehouseLines.join("\n"),
    };
  }, [screens, schpreitzMode, supplierSide, fiberPreset, redundancyBackup, pricesPerSqm]);

  if (!open || !isOwner) return null;

  function updateScreen(id: string, patch: Partial<ScreenBodyDraft>) {
    setScreens((cur) =>
      cur.map((s) => {
        if (s.id !== id) return s;
        const next = { ...s, ...patch };
        const hasShapes = next.halfCircle > 0 || next.halfTriangle > 0 || next.corner90 > 0;
        if (hasShapes && next.series !== "yestech_39") next.series = "yestech_39";
        const dimsOrSeriesChanged = patch.widthM !== undefined || patch.heightM !== undefined || patch.series !== undefined;
        if (dimsOrSeriesChanged && !next.manualCounts) {
          const auto = autoCabinetsForDimensions(next.series, next.widthM, next.heightM);
          next.full50x50 = auto.full50x50;
          next.full100x50 = auto.full100x50;
        }
        return next;
      }),
    );
  }

  function applySeriesToAll(series: LedSeriesId) {
    setScreens((cur) =>
      cur.map((s) => {
        const hasShapes = s.halfCircle > 0 || s.halfTriangle > 0 || s.corner90 > 0;
        const eff: LedSeriesId = hasShapes ? "yestech_39" : series;
        const auto = autoCabinetsForDimensions(eff, s.widthM, s.heightM);
        return { ...s, series: eff, ...(s.manualCounts ? {} : { full50x50: auto.full50x50, full100x50: auto.full100x50 }) };
      }),
    );
    if (series === "unilumin_39") setSchpreitzMode("full");
  }

  function handleInject() {
    if (!injectItemsFlag && !injectCustomerNoteFlag && !injectFieldNotesFlag) {
      toast.error("סמן לפחות יעד אחד להזרמה להצעת המחיר");
      return;
    }
    onInjectToQuote({
      items: injectItemsFlag ? calc.quoteItems : [],
      customerPowerNote: injectCustomerNoteFlag ? calc.customerPowerNote : null,
      crewFieldNotesBlock: injectFieldNotesFlag ? calc.warehouseTextBlock : null,
    });
    onOpenChange(false);
  }

  function addQaNote() {
    const text = qaDraftText.trim();
    if (!text) {
      toast.error("הקלד הערת בדיקה לפני השמירה");
      return;
    }
    const label = qaDraftLabel.trim() || sketchFileName || `בדיקה ${qaNotes.length + 1}`;
    setQaNotes((cur) => [{ id: crypto.randomUUID(), createdAt: new Date().toLocaleString("he-IL"), sketchLabel: label, note: text }, ...cur]);
    setQaDraftText("");
    toast.success("ההערה נשמרה ביומן הבדיקות שלך");
  }

  const activeSeriesList = Array.from(
    new Set(screens.map((s) => (s.halfCircle > 0 || s.halfTriangle > 0 || s.corner90 > 0 ? "yestech_39" : s.series))),
  );

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-2 backdrop-blur-[2px] sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !scanning) onOpenChange(false);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="רובוט פענוח סקיצות מסכי לדים — ניסוי בעלים"
        className="flex max-h-[93vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-indigo-200 bg-background shadow-2xl"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-indigo-950 px-4 py-3 text-white">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex size-9 items-center justify-center rounded-xl bg-indigo-500/30 text-indigo-200">
              <Cpu className="size-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold">רובוט פענוח סקיצות לדים ותרגום לכמויות</h2>
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-300/40 bg-amber-400/20 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200">
                  <Lock className="size-3" /> ניסוי פרטי — חשוף לך בלבד
                </span>
                {serverStatus === "ready" ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/25 px-2 py-0.5 text-[11px] font-medium text-emerald-200">● מנוע AI מחובר</span>
                ) : serverStatus === "missing_key" ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/25 px-2 py-0.5 text-[11px] font-medium text-amber-200">● חסר GEMINI_API_KEY ב-Render</span>
                ) : serverStatus === "not_wired" ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/25 px-2 py-0.5 text-[11px] font-medium text-rose-200">● ממתין לחיבור server/index.mjs</span>
                ) : null}
              </div>
              <p className="text-xs text-indigo-200/85">העלה תמונת סקיצה / PDF או הדבק צילום מסך ב-Ctrl+V — בדיקה חופשית ללא שמירה בהצעה עד שתלחץ הזרמה</p>
            </div>
          </div>
          <Button type="button" variant="ghost" size="icon" className="size-8 text-indigo-100 hover:bg-white/15 hover:text-white" onClick={() => !scanning && onOpenChange(false)} aria-label="סגירת רובוט לדים">
            <X className="size-5" />
          </Button>
        </div>

        <div className="flex-1 space-y-3.5 overflow-y-auto p-3.5 sm:p-4">
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border bg-muted/35 px-3 py-2">
            <span className="text-xs font-semibold text-muted-foreground">סקיצות ייחוס מהירות:</span>
            {PRESET_SKETCHES.map((pr) => (
              <button
                key={pr.id}
                type="button"
                onClick={() => {
                  setScreens(pr.screens());
                  if (pr.schpreitzMode) setSchpreitzMode(pr.schpreitzMode);
                  setDiscrepancyWarning(pr.warning ?? null);
                  setAiSummary(`נטענה סקיצת ייחוס: ${pr.label}`);
                  setAiLegendText(null);
                  setScanError(null);
                  setQaDraftLabel(pr.label);
                }}
                className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition hover:border-indigo-400 hover:bg-indigo-50"
              >
                {pr.label}
              </button>
            ))}
          </div>

          <div className="grid gap-3 lg:grid-cols-12">
            <div className="rounded-xl border border-indigo-200/90 bg-indigo-50/35 p-3 lg:col-span-5">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf,.pdf"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  void handleFileSelected(f);
                  e.target.value = "";
                }}
              />
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const f = e.dataTransfer.files?.[0];
                  if (f) void handleFileSelected(f);
                }}
                className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-indigo-300 bg-background/90 p-3 text-center"
              >
                {sketchPreviewUrl ? (
                  <div className="w-full space-y-2">
                    <img src={sketchPreviewUrl} alt={sketchFileName || "סקיצה"} className="max-h-40 w-full rounded-lg border border-border object-contain" />
                    <p className="truncate text-xs font-medium text-muted-foreground">{sketchFileName}</p>
                  </div>
                ) : (
                  <div className="py-3">
                    <Upload className="mx-auto mb-1.5 size-6 text-indigo-600" />
                    <p className="text-xs font-bold text-foreground">גרור לכאן סקיצה (תמונה או PDF) או לחץ Ctrl+V להדבקת צילום מסך</p>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">תומך בשרטוטי גריד, מפות Resolume, הדמיות VISUALiVE וסקיצות תלת-ממד</p>
                  </div>
                )}

                <div className="mt-2 flex flex-wrap items-center justify-center gap-1.5">
                  <Button type="button" size="sm" className="h-8 text-xs" disabled={scanning} onClick={() => fileInputRef.current?.click()}>
                    <Upload className="size-3.5" /> {scanning ? "מפענח סקיצה ב-AI…" : "בחר תמונה / PDF"}
                  </Button>
                  {lastPayload ? (
                    <Button type="button" variant="outline" size="sm" className="h-8 text-xs" disabled={scanning} onClick={() => void runAiDecode(lastPayload.mime, lastPayload.base64, sketchFileName)}>
                      <RefreshCw className={`size-3.5 ${scanning ? "animate-spin" : ""}`} /> פענח שוב
                    </Button>
                  ) : null}
                </div>
              </div>

              <div className="mt-2 flex items-center gap-1.5">
                <Input value={aiHint} onChange={(e) => setAiHint(e.target.value)} placeholder="הנחיה אופציונלית ל-AI (למשל: המסך המרכזי 2.6 והכנפיים יסטק)…" className="h-8 bg-background text-xs" />
              </div>

              {quoteImages && quoteImages.length > 0 ? (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-medium text-muted-foreground">מתמונות ההצעה:</span>
                  {quoteImages.slice(0, 4).map((img, i) => (
                    <button
                      key={img.id}
                      type="button"
                      disabled={scanning}
                      onClick={() => {
                        const comma = img.data_url.indexOf(",");
                        const b64 = comma >= 0 ? img.data_url.slice(comma + 1) : img.data_url;
                        setSketchPreviewUrl(img.data_url);
                        setSketchFileName(img.caption || `תמונה מצורפת ${i + 1}`);
                        setLastPayload({ mime: img.mime || "image/jpeg", base64: b64 });
                        void runAiDecode(img.mime || "image/jpeg", b64, img.caption || `תמונה ${i + 1}`);
                      }}
                      className="rounded-md border border-indigo-200 bg-background px-2 py-0.5 text-[11px] font-medium text-indigo-800 hover:bg-indigo-100"
                    >
                      פענח תמונה {i + 1}
                    </button>
                  ))}
                </div>
              ) : null}

              {scanError ? <p role="alert" className="mt-2 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-medium text-red-700">{scanError}</p> : null}
              {aiSummary ? (
                <div className="mt-2 rounded-lg border border-indigo-200 bg-background px-2.5 py-1.5 text-xs text-foreground">
                  <p className="font-semibold text-indigo-950">{aiSummary}</p>
                  {aiLegendText ? <p className="mt-0.5 text-[11px] text-muted-foreground">מקרא שזוהה: {aiLegendText}</p> : null}
                </div>
              ) : null}
            </div>

            <div className="space-y-2.5 rounded-xl border border-border bg-card p-3 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold uppercase tracking-wide text-muted-foreground">הגדרות הנדסה ושטח (חלות על כל הסקיצה)</h3>
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[11px] text-muted-foreground">החל סדרה על הכל:</span>
                  {(Object.keys(SERIES_META) as LedSeriesId[]).map((sid) => (
                    <button key={sid} type="button" onClick={() => applySeriesToAll(sid)} className="rounded-md border border-border bg-muted/50 px-2 py-0.5 text-[11px] font-semibold hover:border-indigo-400 hover:bg-indigo-50">
                      {SERIES_META[sid].shortLabel}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-muted-foreground">גובה שפרייצים (במה)</label>
                  <Select value={schpreitzMode} onChange={(e) => setSchpreitzMode(e.target.value as SchpreitzHeightMode)} className="h-8 text-xs">
                    <option value="economy">חסכוני (-0.5 מ׳ · ברירת מחדל)</option>
                    <option value="full">גובה מסך מלא (רוחות / חוץ)</option>
                  </Select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-muted-foreground">הצבת לוח 32A + CVT10</label>
                  <Select value={supplierSide} onChange={(e) => setSupplierSide(e.target.value as SupplierSide)} className="h-8 text-xs">
                    <option value="right">צד ימין (שורות שלמות מימין)</option>
                    <option value="left">צד שמאל (שורות שלמות משמאל)</option>
                    <option value="split">מפוצל ימין + שמאל (2 לוחות)</option>
                  </Select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-muted-foreground">אורך גלגלת סיב לקונטרול</label>
                  <Select value={fiberPreset} onChange={(e) => setFiberPreset(e.target.value as FiberDistancePreset)} className="h-8 text-xs">
                    <option value="50">50 מ׳ (אולם רגיל)</option>
                    <option value="100">100 מ׳ (אולם גדול)</option>
                    <option value="200">150–250 מ׳ (חוץ / דיליי)</option>
                  </Select>
                </div>
                <div className="flex items-end">
                  <label className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg border border-border bg-muted/30 px-2.5 text-xs font-medium">
                    <input type="checkbox" checked={redundancyBackup} onChange={(e) => setRedundancyBackup(e.target.checked)} className="size-3.5 accent-indigo-600" />
                    <span>גיבוי חם כפול (Backup)</span>
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1 sm:grid-cols-5">
                <div className="rounded-lg border border-border bg-muted/25 px-2.5 py-1.5">
                  <p className="text-[10px] text-muted-foreground">שטח מסכים (נטו)</p>
                  <p className="num text-sm font-bold text-foreground">{calc.totalAreaSqm} מ״ר</p>
                </div>
                <div className="rounded-lg border border-border bg-muted/25 px-2.5 py-1.5">
                  <p className="text-[10px] text-muted-foreground">קוביות נטו / כייסים</p>
                  <p className="num text-sm font-bold text-foreground">{calc.totalCabinetsNet} יח׳ · {calc.caseRows.reduce((s, r) => s + r.cases, 0)} כייסים</p>
                </div>
                <div className="rounded-lg border border-border bg-muted/25 px-2.5 py-1.5">
                  <p className="text-[10px] text-muted-foreground">לוחות 32A / שקעי אולם</p>
                  <p className="num text-sm font-bold text-indigo-700">{calc.power.boards32A} לוח · {calc.power.venue32ASockets}×32A ({calc.power.loadPercentOfSingle32A}%)</p>
                </div>
                <div className="rounded-lg border border-border bg-muted/25 px-2.5 py-1.5">
                  <p className="text-[10px] text-muted-foreground">פרוססור ופורטים</p>
                  <p className="num text-sm font-bold text-foreground">{calc.processing.vx2000Qty ? `${calc.processing.vx2000Qty}×VX2000` : `${calc.processing.vx1000Qty}×VX1000`} ({calc.processing.totalActivePorts} קווים)</p>
                </div>
                <div className="rounded-lg border border-indigo-200 bg-indigo-50/60 px-2.5 py-1.5">
                  <p className="text-[10px] text-indigo-900">סה״כ להצעה (לפני מע״מ)</p>
                  <p className="num text-sm font-bold text-indigo-700">{money0(calc.totalNetPrice)}</p>
                </div>
              </div>
            </div>
          </div>

          {discrepancyWarning ? (
            <div role="alert" className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
              <div>
                <span className="font-bold">התראת הצלבת מקרא מול גריד: </span>
                <span>{discrepancyWarning}</span>
              </div>
            </div>
          ) : null}
          {calc.warnings.length > 0 ? (
            <div role="alert" className="space-y-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
              {calc.warnings.map((w, idx) => (
                <p key={idx} className="flex items-center gap-1.5 font-medium">
                  <AlertTriangle className="size-3.5 shrink-0 text-rose-600" /> {w}
                </p>
              ))}
            </div>
          ) : null}

          <div className="rounded-xl border border-border bg-card shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-bold text-foreground">גופי מסך בסקיצה ({screens.length})</h3>
                <span className="text-[11px] text-muted-foreground">ניתן לשלב סדרות לד שונות באותה במה (קוביות צורניות ננעלות אוטומטית ליסטק 3.9)</span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={() => setScreens((cur) => [...cur, makeScreen({ name: `גוף מסך ${cur.length + 1}`, series: cur[0]?.series ?? "absen_39", widthM: 3.0, heightM: 2.5 })])}
              >
                <Plus className="size-3.5" /> הוסף גוף מסך
              </Button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[920px] border-collapse text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted/40 font-semibold text-muted-foreground">
                    <th className="px-2 py-1.5 text-start">שם הגוף</th>
                    <th className="w-44 px-2 py-1.5 text-start">סדרת לד</th>
                    <th className="w-20 px-2 py-1.5 text-center">רוחב (מ׳)</th>
                    <th className="w-20 px-2 py-1.5 text-center">גובה (מ׳)</th>
                    <th className="w-24 px-2 py-1.5 text-center">0.5×0.5</th>
                    <th className="w-24 px-2 py-1.5 text-center">1.0×0.5 (חוץ)</th>
                    <th className="w-20 px-2 py-1.5 text-center">חצי עיגול</th>
                    <th className="w-20 px-2 py-1.5 text-center">חצי משולש</th>
                    <th className="w-20 px-2 py-1.5 text-center">זווית 90°</th>
                    <th className="w-28 px-2 py-1.5 text-center">הצבה</th>
                    <th className="w-10 px-2 py-1.5 text-center" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {screens.map((scr) => {
                    const hasShapes = scr.halfCircle > 0 || scr.halfTriangle > 0 || scr.corner90 > 0;
                    return (
                      <tr key={scr.id} className="hover:bg-muted/20">
                        <td className="px-2 py-1.5">
                          <Input value={scr.name} onChange={(e) => updateScreen(scr.id, { name: e.target.value })} className="h-7 px-2 text-xs font-medium" />
                        </td>
                        <td className="px-2 py-1.5">
                          <Select value={hasShapes ? "yestech_39" : scr.series} disabled={hasShapes} onChange={(e) => updateScreen(scr.id, { series: e.target.value as LedSeriesId, manualCounts: false })} className="h-7 text-xs">
                            {(Object.keys(SERIES_META) as LedSeriesId[]).map((sid) => (
                              <option key={sid} value={sid}>{SERIES_META[sid].shortLabel}</option>
                            ))}
                          </Select>
                        </td>
                        <td className="px-2 py-1.5">
                          <Input type="number" min="0.5" step="0.5" value={scr.widthM} onChange={(e) => updateScreen(scr.id, { widthM: Math.max(0.5, Number(e.target.value) || 0.5), manualCounts: false })} className="num h-7 px-1.5 text-center text-xs" />
                        </td>
                        <td className="px-2 py-1.5">
                          <Input type="number" min="0.5" step="0.5" value={scr.heightM} onChange={(e) => updateScreen(scr.id, { heightM: Math.max(0.5, Number(e.target.value) || 0.5), manualCounts: false })} className="num h-7 px-1.5 text-center text-xs" />
                        </td>
                        <td className="px-2 py-1.5">
                          <Input type="number" min="0" step="1" value={scr.full50x50} onChange={(e) => updateScreen(scr.id, { full50x50: Math.max(0, Math.round(Number(e.target.value) || 0)), manualCounts: true })} className="num h-7 px-1.5 text-center text-xs" />
                        </td>
                        <td className="px-2 py-1.5">
                          <Input
                            type="number"
                            min="0"
                            step="1"
                            disabled={scr.series !== "unilumin_39" || hasShapes}
                            value={scr.series === "unilumin_39" && !hasShapes ? scr.full100x50 : 0}
                            onChange={(e) => updateScreen(scr.id, { full100x50: Math.max(0, Math.round(Number(e.target.value) || 0)), manualCounts: true })}
                            className="num h-7 px-1.5 text-center text-xs disabled:opacity-40"
                          />
                        </td>
                        <td className="px-2 py-1.5">
                          <Input type="number" min="0" step="1" value={scr.halfCircle} onChange={(e) => updateScreen(scr.id, { halfCircle: Math.max(0, Math.round(Number(e.target.value) || 0)), manualCounts: true })} className="num h-7 border-amber-200 bg-amber-50/40 px-1.5 text-center text-xs" />
                        </td>
                        <td className="px-2 py-1.5">
                          <Input type="number" min="0" step="1" value={scr.halfTriangle} onChange={(e) => updateScreen(scr.id, { halfTriangle: Math.max(0, Math.round(Number(e.target.value) || 0)), manualCounts: true })} className="num h-7 border-amber-200 bg-amber-50/40 px-1.5 text-center text-xs" />
                        </td>
                        <td className="px-2 py-1.5">
                          <Input type="number" min="0" step="1" value={scr.corner90} onChange={(e) => updateScreen(scr.id, { corner90: Math.max(0, Math.round(Number(e.target.value) || 0)), manualCounts: true })} className="num h-7 border-amber-200 bg-amber-50/40 px-1.5 text-center text-xs" />
                        </td>
                        <td className="px-2 py-1.5">
                          <Select value={scr.mounting} onChange={(e) => updateScreen(scr.id, { mounting: e.target.value as MountingMode })} className="h-7 text-xs">
                            <option value="stage">על במה</option>
                            <option value="hanging">בתלייה</option>
                          </Select>
                        </td>
                        <td className="px-2 py-1.5 text-center">
                          <Button type="button" variant="ghost" size="icon" disabled={screens.length <= 1} onClick={() => setScreens((cur) => cur.filter((x) => x.id !== scr.id))} className="size-7 text-muted-foreground hover:text-red-600" aria-label="מחיקת גוף מסך">
                            <Trash2 className="size-3.5" />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-xl border border-border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
              <div className="flex flex-wrap gap-1.5">
                {[
                  { id: "quote", label: "1. תמחור ושורות להצעת מחיר" },
                  { id: "warehouse", label: "2. מפרט העמסה למחסן (כייסים ושפרייצים)" },
                  { id: "wiring", label: "3. מפת חיווט בשורות שלמות" },
                  { id: "qa", label: `4. יומן הערות בדיקה (${qaNotes.length})` },
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setActiveTab(t.id as typeof activeTab)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${activeTab === t.id ? "bg-indigo-600 text-white shadow-2xs" : "bg-muted/50 text-muted-foreground hover:bg-muted hover:text-foreground"}`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={() => {
                  void navigator.clipboard.writeText(calc.warehouseTextBlock);
                  toast.success("מפרט ההעמסה ומפת החיווט הועתקו ללוח");
                }}
              >
                <Copy className="size-3.5" /> העתק מפרט מלא
              </Button>
            </div>

            <div className="p-3.5">
              {activeTab === "quote" ? (
                <div className="space-y-3">
                  <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                    {activeSeriesList.map((sid) => {
                      const meta = SERIES_META[sid];
                      return (
                        <div key={sid} className="rounded-lg border border-indigo-200/80 bg-indigo-50/30 p-2.5">
                          <label className="mb-1 block text-[11px] font-bold text-indigo-950">מחיר למ״ר (לפני מע״מ) — {meta.shortLabel}</label>
                          <div className="flex items-center gap-1.5">
                            <Input type="number" min="0" step="10" value={pricesPerSqm[sid]} onChange={(e) => setPricesPerSqm((p) => ({ ...p, [sid]: e.target.value }))} className="num h-8 bg-background text-sm font-bold" />
                            <span className="text-xs text-muted-foreground">₪/מ״ר</span>
                          </div>
                          {sid === "yestech_39" ? (
                            <p className="mt-1 text-[11px] text-indigo-800">
                              קובייה צורנית (50% ממ״ר): <strong className="num">{money2((Number(pricesPerSqm[sid]) || 0) * 0.5)}</strong> ליח׳
                            </p>
                          ) : null}
                        </div>
                      );
                    })}
                    {catalog.length > 0 ? (
                      <div className="rounded-lg border border-border bg-muted/25 p-2.5">
                        <label className="mb-1 block text-[11px] font-medium text-muted-foreground">שליפת תעריף מהירה מהמחירון שלך</label>
                        <Select
                          value=""
                          onChange={(e) => {
                            const found = catalog.find((c) => c.id === e.target.value);
                            if (!found) return;
                            const targetSid = activeSeriesList[0] ?? "absen_39";
                            setPricesPerSqm((p) => ({ ...p, [targetSid]: String(found.default_price ?? 0) }));
                            toast.success(`התעריף ${money2(found.default_price)} הוחל על ${SERIES_META[targetSid].shortLabel}`);
                          }}
                          className="h-8 text-xs"
                        >
                          <option value="">בחר פריט מהמחירון להעתקת מחיר…</option>
                          {catalog.map((c) => (
                            <option key={c.id} value={c.id}>{c.name} ({money0(c.default_price)})</option>
                          ))}
                        </Select>
                      </div>
                    ) : null}
                  </div>

                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-border bg-muted/40 font-semibold text-muted-foreground">
                          <th className="px-3 py-2 text-start">שורת פריט שתתווסף להצעת המחיר</th>
                          <th className="w-24 px-3 py-2 text-center">כמות</th>
                          <th className="w-28 px-3 py-2 text-start">מחיר יחידה (לפני מע״מ)</th>
                          <th className="w-28 px-3 py-2 text-end">סה״כ שורה</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/60">
                        {calc.quoteItems.map((item, idx) => (
                          <tr key={idx}>
                            <td className="px-3 py-2">
                              <p className="font-bold text-foreground">{item.name}</p>
                              <p className="mt-0.5 whitespace-pre-line text-[11px] text-muted-foreground">{item.description}</p>
                            </td>
                            <td className="num px-3 py-2 text-center font-semibold">{item.qty} {item.unit}</td>
                            <td className="num px-3 py-2">{money2(item.unitPrice)}</td>
                            <td className="num px-3 py-2 text-end font-bold text-indigo-700">{money2(item.qty * item.unitPrice)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-xs text-amber-950">
                    <span className="font-bold">שורת הערת חשמל ללקוח: </span>
                    <span>{calc.customerPowerNote}</span>
                  </div>
                </div>
              ) : null}

              {activeTab === "warehouse" ? (
                <div className="grid gap-3 lg:grid-cols-2">
                  <div className="space-y-2">
                    <h4 className="text-xs font-bold text-foreground">קוביות וכייסים שלמים (כולל ספייר מובנה)</h4>
                    <div className="overflow-x-auto rounded-lg border border-border">
                      <table className="w-full border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-border bg-muted/40 font-semibold text-muted-foreground">
                            <th className="px-2.5 py-1.5 text-start">סוג קובייה</th>
                            <th className="px-2 py-1.5 text-center">נטו</th>
                            <th className="px-2 py-1.5 text-center">כייסים</th>
                            <th className="px-2 py-1.5 text-center">יוצא</th>
                            <th className="px-2 py-1.5 text-center">ספייר</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/60">
                          {calc.caseRows.map((r, i) => (
                            <tr key={i} className={r.overStock ? "bg-rose-50 text-rose-900" : ""}>
                              <td className="px-2.5 py-1.5 font-medium">{r.label}</td>
                              <td className="num px-2 py-1.5 text-center">{r.needed}</td>
                              <td className="num px-2 py-1.5 text-center font-bold text-indigo-700">{r.cases} (×{r.perCase})</td>
                              <td className="num px-2 py-1.5 text-center font-semibold">{r.shipped}</td>
                              <td className="num px-2 py-1.5 text-center text-emerald-700">+{r.spare}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <h4 className="pt-1 text-xs font-bold text-foreground">קונסטרוקציית שפרייצים ({calc.sch.totalColumns} עמודים)</h4>
                    <div className="rounded-lg border border-border bg-muted/20 p-2.5 text-xs">
                      {calc.sch.totalColumns > 0 ? (
                        <>
                          <div className="flex flex-wrap gap-2 font-bold">
                            <span className="rounded-md bg-background px-2 py-1 shadow-2xs">2.0 מ׳: <span className="num text-indigo-700">{calc.sch.m20}</span>/{SCHPREITZ_STOCK.m20}</span>
                            <span className="rounded-md bg-background px-2 py-1 shadow-2xs">1.5 מ׳: <span className="num text-indigo-700">{calc.sch.m15}</span>/{SCHPREITZ_STOCK.m15}</span>
                            <span className="rounded-md bg-background px-2 py-1 shadow-2xs">1.0 מ׳: <span className="num text-indigo-700">{calc.sch.m10}</span>/{SCHPREITZ_STOCK.m10}</span>
                          </div>
                          <ul className="mt-2 list-disc space-y-0.5 pe-4 text-[11px] text-muted-foreground">
                            {calc.sch.breakdown.map((line, i) => <li key={i}>{line}</li>)}
                            <li>אביזרי עיגון חובה: ברגים לרצפת במה + חבילת אזיקונים כבדים</li>
                          </ul>
                        </>
                      ) : (
                        <p className="text-muted-foreground">כל גופי המסך מוגדרים בתלייה (0 שפרייצים).</p>
                      )}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <h4 className="text-xs font-bold text-foreground">חשמל, גישורים, פרוססור וכבלי רשת לפי צבע</h4>
                    <div className="space-y-1.5 rounded-lg border border-border bg-muted/20 p-2.5 text-xs">
                      <p>
                        <strong>מגשרי קוביות (בחבילות של 10):</strong>{" "}
                        {calc.jumpers.power.totalSent > 0 ? `${calc.jumpers.power.totalSent} חשמל (${calc.jumpers.power.packs} חב׳) · ` : "חשמל מובנה (יונילומן) · "}
                        {calc.jumpers.data80.totalSent > 0 ? `${calc.jumpers.data80.totalSent} רשת 80 ס״מ (${calc.jumpers.data80.packs} חב׳)` : ""}
                        {calc.jumpers.data150.totalSent > 0 ? ` ${calc.jumpers.data150.totalSent} רשת 1.5 מ׳ יונילומן (${calc.jumpers.data150.packs} חב׳)` : ""}
                      </p>
                      <p>
                        <strong>לוחות והזנות 32A:</strong> {calc.power.boards32A} × לוח חשמל 32A{" "}
                        {calc.power.canBridgeBoards ? "(מגושרים ביניהם על שקע 32A אחד באולם)" : calc.power.venue32ASockets > 1 ? `(${calc.power.venue32ASockets} הזנות 32A נפרדות מהאולם — ללא גישור!)` : ""}{" "}
                        · <strong>{calc.power.cables32A_20m} × כבל תלת-פאזי 32A (20 מ׳)</strong>
                      </p>
                      <p>
                        <strong>מיינים סיקון 16A ({calc.power.totalActiveMains} פעילים + 1 ספייר):</strong>{" "}
                        {calc.power.mains5m > 0 ? `${calc.power.mains5m} × מיין 5 מ׳ + ` : ""}{calc.power.mains10m + calc.power.spareMain10m} × מיין 10 מ׳
                      </p>
                      <p>
                        <strong>עיבוד וסיבים:</strong>{" "}
                        {calc.processing.vx2000Qty ? `${calc.processing.vx2000Qty} × NovaStar VX2000` : `${calc.processing.vx1000Qty} × NovaStar VX1000`} + {calc.processing.cvt10Qty} × CVT10 ·{" "}
                        {calc.processing.activeFiberReels + calc.processing.spareFiberReels} × גלגלת סיב אופטי ({fiberPreset} מ׳+ · כולל ספייר)
                      </p>
                      <div className="pt-1">
                        <p className="mb-1 font-bold">כבלי רשת CAT6 ראשיים (מה-CVT10 למסך):</p>
                        <div className="flex flex-wrap gap-1.5">
                          {calc.processing.cat6Summary.map((c) => (
                            <span key={c.lengthM} className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-background px-2 py-1 text-xs font-semibold">
                              {c.total} × {c.lengthM} מ׳ ({c.colorHe})
                              {c.spare ? <span className="text-[10px] text-emerald-700">(כולל 1 ספייר)</span> : null}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              ) : null}

              {activeTab === "wiring" ? (
                <div className="space-y-2.5">
                  <p className="text-xs text-muted-foreground">כל הקווים מחולקים ב<strong>שורות אופקיות שלמות</strong> ונכנסים מהקצה הצמוד לספק — אפס חיבורים תלויים באמצע המסך:</p>
                  <div className="grid gap-2.5 md:grid-cols-2">
                    {calc.wiringPlanPerScreen.map((wp, idx) => (
                      <div key={idx} className="rounded-lg border border-border bg-muted/20 p-3 text-xs">
                        <p className="font-bold text-indigo-950">{wp.screenName} <span className="font-normal text-muted-foreground">({wp.seriesLabel})</span></p>
                        <div className="mt-2 space-y-1">
                          <p className="flex items-center gap-1 font-semibold text-amber-800"><Zap className="size-3.5" /> חלוקת מיינים (חשמל 16A):</p>
                          <ul className="list-disc space-y-0.5 pe-4 text-[11px]">{wp.powerLines.map((l, i) => <li key={i}>{l}</li>)}</ul>
                        </div>
                        <div className="mt-2 space-y-1">
                          <p className="flex items-center gap-1 font-semibold text-indigo-800"><FileText className="size-3.5" /> חלוקת פורטים (רשת מ-CVT10):</p>
                          <ul className="list-disc space-y-0.5 pe-4 text-[11px]">{wp.dataLines.map((l, i) => <li key={i}>{l}</li>)}</ul>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {activeTab === "qa" ? (
                <div className="space-y-3">
                  <p className="text-xs text-muted-foreground">בזמן שאתה בודק סקיצות אמיתיות, רשום כאן כל דיוק או מקרה קצה שנתקלת בו. היומן נשמר אוטומטית בדפדפן שלך ותוכל להעתיק הכל אליי בלחיצה אחת.</p>
                  <div className="grid gap-2 sm:grid-cols-12">
                    <div className="sm:col-span-4">
                      <Input value={qaDraftLabel} onChange={(e) => setQaDraftLabel(e.target.value)} placeholder="שם הסקיצה / האירוע…" className="h-9 text-xs" />
                    </div>
                    <div className="sm:col-span-6">
                      <Input
                        value={qaDraftText}
                        onChange={(e) => setQaDraftText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            addQaNote();
                          }
                        }}
                        placeholder="מה הרובוט זיהה ומה צריך לדייק…"
                        className="h-9 text-xs"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <Button type="button" size="sm" className="h-9 w-full text-xs" onClick={addQaNote}>
                        <Plus className="size-3.5" /> שמור הערה
                      </Button>
                    </div>
                  </div>

                  {qaNotes.length > 0 ? (
                    <div className="space-y-2">
                      <div className="flex justify-end gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => {
                            const text = qaNotes.map((n, i) => `${i + 1}. [${n.sketchLabel} | ${n.createdAt}]: ${n.note}`).join("\n");
                            void navigator.clipboard.writeText(text);
                            toast.success("כל הערות הבדיקה הועתקו — הדבק אותן בצ׳אט!");
                          }}
                        >
                          <Copy className="size-3.5" /> העתק את כל ההערות לצ׳אט
                        </Button>
                      </div>
                      <ul className="max-h-48 space-y-1.5 overflow-y-auto">
                        {qaNotes.map((n) => (
                          <li key={n.id} className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/25 px-3 py-1.5 text-xs">
                            <div>
                              <span className="font-bold text-indigo-900">{n.sketchLabel}</span>{" "}
                              <span className="text-[10px] text-muted-foreground">({n.createdAt})</span>: {n.note}
                            </div>
                            <button type="button" onClick={() => setQaNotes((cur) => cur.filter((x) => x.id !== n.id))} className="text-muted-foreground hover:text-red-600" aria-label="מחיקת הערה">
                              <Trash2 className="size-3.5" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-muted/40 px-4 py-3">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium">
              <input type="checkbox" checked={injectItemsFlag} onChange={(e) => setInjectItemsFlag(e.target.checked)} className="size-3.5 accent-indigo-600" />
              <span>הוסף שורות מסחר להצעה ({calc.quoteItems.length})</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium">
              <input type="checkbox" checked={injectCustomerNoteFlag} onChange={(e) => setInjectCustomerNoteFlag(e.target.checked)} className="size-3.5 accent-indigo-600" />
              <span>הוסף דרישת חשמל להערות ללקוח</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-amber-900" title="כבוי כברירת מחדל בניסוי כדי שצוות שטח ומחסן לא ייחשפו לפני שתחליט">
              <input type="checkbox" checked={injectFieldNotesFlag} onChange={(e) => setInjectFieldNotesFlag(e.target.checked)} className="size-3.5 accent-amber-600" />
              <span>שתול מפרט העמסה וחיווט בהערות צוות/מחסן (כבוי כברירת מחדל בניסוי)</span>
            </label>
          </div>

          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)} disabled={scanning}>
              סגירה ללא שינוי בהצעה
            </Button>
            <Button type="button" size="sm" className="bg-indigo-600 hover:bg-indigo-700" onClick={handleInject} disabled={scanning}>
              <Check className="size-4" /> הזרם להצעת המחיר
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
// END OF FILE - src/components/quotes/led-sketch-robot.tsx
