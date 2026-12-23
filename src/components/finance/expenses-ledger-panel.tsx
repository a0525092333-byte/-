import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as XLSX from "xlsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  Briefcase,
  Building2,
  CalendarDays,
  Camera,
  Car,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileCheck2,
  FileText,
  Loader2,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  TrendingDown,
  Upload,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { dataApiToken } from "@/integrations/neon/client";
import { notifyDataChanged } from "@/lib/data-events";
import { dateShort, money, num, todayISO } from "@/lib/format";
import { EmptyState } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Select, Textarea } from "@/components/ui/controls";
import { ConfirmDialog, Dialog } from "@/components/ui/overlay";
import type { CrewMember, EventRow } from "@/lib/types";

export type ExpenseCostGroup = "event_direct" | "payroll" | "overhead" | "capex";
export type ExpenseVatMode = "standard" | "exempt" | "custom";
export type ExpenseDocKind = "tax_invoice" | "proforma";
export type ExpensePaymentMethod =
  | "bank_transfer"
  | "credit_card"
  | "bit_paybox"
  | "check"
  | "direct_debit"
  | "cash"
  | "offset"
  | "other";
export type ExpensePaymentStatus = "paid" | "pending" | "scheduled";

export type AccountingExpenseRow = {
  id: string;
  expense_date: string;
  charge_date: string;
  vendor_name: string;
  vendor_tax_id: string | null;
  description: string | null;
  cost_group: ExpenseCostGroup;
  category: string;
  subcategory: string | null;
  doc_kind?: ExpenseDocKind;
  vat_mode: ExpenseVatMode;
  vat_rate: number;
  amount_net: number;
  vat_amount: number;
  amount_gross: number;
  payment_method: ExpensePaymentMethod;
  payment_ref: string | null;
  invoice_number: string | null;
  payment_status: ExpensePaymentStatus;
  has_invoice_file: boolean;
  requires_invoice: boolean;
  bank_reconciled: boolean;
  bank_statement_ref: string | null;
  sent_to_cpa: boolean;
  event_id: string | null;
  vehicle_id: string | null;
  crew_member_id: string | null;
  user_id: string | null;
  subcontractor_assignment_id: string | null;
  payroll_month: string | null;
  source_type: string;
  notes: string | null;
  created_by_name: string | null;
  created_at: string;
  event_title: string | null;
  event_venue: string | null;
  event_date: string | null;
  vehicle_name: string | null;
  files_count: number;
};

export type AccountingExpenseRule = {
  id: string;
  keyword: string;
  vendor_display: string | null;
  cost_group: ExpenseCostGroup;
  category: string;
  subcategory: string | null;
  vat_mode: ExpenseVatMode;
  requires_invoice: boolean;
  default_vehicle_id: string | null;
  is_active: boolean;
};

export type AccountingVehicleOption = {
  id: string;
  name: string;
  vehicle_type: string;
  is_active: boolean;
};

type ExpenseAttachedFileRow = {
  id: string;
  expense_id: string;
  file_name: string;
  mime: string;
  size_bytes: number;
  data_url: string;
  uploaded_by_name: string | null;
  created_at: string;
};

type ParsedInvoiceFields = {
  doc_kind?: ExpenseDocKind;
  payment_status?: ExpensePaymentStatus;
  vendor_name?: string;
  vendor_tax_id?: string;
  invoice_number?: string;
  expense_date?: string;
  charge_date?: string;
  amount_gross?: number;
  amount_net?: number;
  vat_amount?: number;
  vat_rate?: number;
  vat_mode?: ExpenseVatMode;
  category?: string;
  subcategory?: string;
  cost_group?: ExpenseCostGroup;
  payment_method?: ExpensePaymentMethod;
  payment_ref?: string;
  vehicle_id?: string;
  requires_invoice?: boolean;
  description?: string;
};

type DuplicateExpenseNotice = {
  id: string;
  vendor_name: string;
  expense_date: string;
  amount_gross: number;
  invoice_number: string;
};

export type ExpenseCategoryDef = {
  key: string;
  label: string;
  defaultCostGroup: ExpenseCostGroup;
  defaultVatMode: ExpenseVatMode;
  subcategories: string[];
};

export const EXPENSE_CATEGORIES_TREE: ExpenseCategoryDef[] = [
  {
    key: "subcontractors",
    label: "קבלני משנה והפקה",
    defaultCostGroup: "event_direct",
    defaultVatMode: "standard",
    subcategories: [
      "קבלן משנה באירוע",
      "השכרת ציוד חסר (Subhire)",
      "גנרטור חיצוני",
      "עמלת מפיק",
      "הובלה חיצונית לאירוע",
    ],
  },
  {
    key: "employees",
    label: "עובדים וצוות",
    defaultCostGroup: "payroll",
    defaultVatMode: "exempt",
    subcategories: [
      "שכר תלוש ועלות מעסיק",
      "פרילנסר טכנאי (חשבונית)",
      "החזר הוצאות עובד בשטח",
      "ביטוח לאומי ופנסיה",
      "בגדי עבודה וציוד מיגון",
    ],
  },
  {
    key: "vehicles",
    label: "רכבים והובלה",
    defaultCostGroup: "overhead",
    defaultVatMode: "standard",
    subcategories: [
      "דלק וטעינה",
      "מוסך, צמיגים וטיפולים",
      "ביטוח חובה ומקיף",
      "רישוי וטסט",
      "כבישי אגרה וחניה",
      "שטיפה ואביזרי רכב",
      "קנסות ודוחות",
    ],
  },
  {
    key: "food",
    label: "אוכל ואש״ל",
    defaultCostGroup: "overhead",
    defaultVatMode: "standard",
    subcategories: [
      "ארוחות צוות ואש״ל",
      "אוכל לצוות בהקמה/אירוע",
      "כיבוד ושתייה למחסן/משרד",
      "פגישות לקוחות",
    ],
  },
  {
    key: "warehouse_office",
    label: "מחסן ומשרד",
    defaultCostGroup: "overhead",
    defaultVatMode: "standard",
    subcategories: [
      "שכירות מחסן ומשרד",
      "חשמל, מים וארנונה",
      "מתכלים למחסן (גאפה, כבלים, מחברים)",
      "מעבדה ותיקוני ציוד",
      "תוכנות, ענן ותקשורת",
      "רו״ח, ייעוץ משפטי וביטוח עסק",
      "ניקיון וציוד משרדי",
    ],
  },
  {
    key: "equipment_capex",
    label: "רכש ציוד קבוע (נכסים)",
    defaultCostGroup: "capex",
    defaultVatMode: "standard",
    subcategories: [
      "מסכי לד ופרוססורים",
      "מערכות הגברה וסאונד",
      "תאורה ופנסים",
      "במות, טראסים וקייסים",
      "מחשבים וציוד שידור",
      "רכישת רכב / משאית",
    ],
  },
  {
    key: "finance_tax",
    label: "מימון, הלוואות ומסים",
    defaultCostGroup: "capex",
    defaultVatMode: "exempt",
    subcategories: [
      "עמלות בנק ואשראי",
      "החזר הלוואה / ליסינג",
      "תשלום מע״מ",
      "מקדמות מס הכנסה",
    ],
  },
  {
    key: "general",
    label: "הוצאה כללית",
    defaultCostGroup: "overhead",
    defaultVatMode: "standard",
    subcategories: ["הוצאה כללית", "פרסום ושיווק", "מתנות ואירוח", "שונות"],
  },
];

const EXEMPT_SUBCATEGORIES = new Set([
  "ביטוח חובה ומקיף",
  "רישוי וטסט",
  "קנסות ודוחות",
  "שכר תלוש ועלות מעסיק",
  "ביטוח לאומי ופנסיה",
  "עמלות בנק ואשראי",
  "תשלום מע״מ",
  "מקדמות מס הכנסה",
]);

export const COST_GROUP_LABELS: Record<ExpenseCostGroup, string> = {
  event_direct: "עלות אירוע ישירה",
  payroll: "שכר והחזרי צוות",
  overhead: "תקורה שוטפת (מחסן/רכבים/משרד)",
  capex: "רכש ציוד, השקעות ומימון",
};

export const PAYMENT_METHOD_LABELS: Record<ExpensePaymentMethod, string> = {
  bank_transfer: "העברה בנקאית",
  credit_card: "כרטיס אשראי",
  bit_paybox: "ביט / פייבוקס",
  direct_debit: "הוראת קבע",
  check: "צ׳ק",
  cash: "מזומן",
  offset: "קיזוז / התחשבנות ספק",
  other: "אחר",
};

export const GREGORIAN_MONTHS_LIST = [
  { num: "01", label: "ינואר" },
  { num: "02", label: "פברואר" },
  { num: "03", label: "מרץ" },
  { num: "04", label: "אפריל" },
  { num: "05", label: "מאי" },
  { num: "06", label: "יוני" },
  { num: "07", label: "יולי" },
  { num: "08", label: "אוגוסט" },
  { num: "09", label: "ספטמבר" },
  { num: "10", label: "אוקטובר" },
  { num: "11", label: "נובמבר" },
  { num: "12", label: "דצמבר" },
] as const;

const ALL_DOCUMENT_ACCEPT =
  "application/pdf,image/*,.pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,.bmp,.tif,.tiff,.xlsx,.xls,.csv,.docx,.doc,.txt,.html,.htm,.xml,.eml";

const LS_SCANNER_DEVICE_KEY = "nsmm_preferred_scanner_device_id";
const LS_SCANNER_ROTATION_KEY = "nsmm_scanner_rotation_deg";
const LS_SCANNER_MIRROR_KEY = "nsmm_scanner_mirror";
const LS_SCANNER_ENHANCE_KEY = "nsmm_scanner_enhance_doc";

const DOC_ENHANCE_CSS_FILTER = "contrast(1.16) brightness(1.02) saturate(0.92)";

export function categoryLabelHe(key: string): string {
  return EXPENSE_CATEGORIES_TREE.find((c) => c.key === key)?.label || key || "כללי";
}

function sourceBadgeMeta(sourceType: string): { label: string; className: string } | null {
  if (sourceType === "subcontractor") {
    return { label: "קבלן משנה", className: "border-indigo-200 bg-indigo-50 text-indigo-900" };
  }
  if (sourceType === "payroll") {
    return { label: "תלוש שכר", className: "border-violet-200 bg-violet-50 text-violet-900" };
  }
  if (sourceType === "freelancer") {
    return { label: "פרילנסר", className: "border-purple-200 bg-purple-50 text-purple-900" };
  }
  if (sourceType === "reimbursement") {
    return { label: "החזר עובד", className: "border-amber-200 bg-amber-50 text-amber-950" };
  }
  if (sourceType === "bank_import") {
    return { label: "יובא מתדפיס", className: "border-sky-200 bg-sky-50 text-sky-900" };
  }
  if (sourceType === "ai_scan") {
    return { label: "נסרק מחשבונית", className: "border-emerald-200 bg-emerald-50 text-emerald-900" };
  }
  return null;
}

export async function authedExpensesFetch(url: string, init?: RequestInit): Promise<Response> {
  const token = await dataApiToken();
  const headers = new Headers(init?.headers ?? {});
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (init?.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return fetch(url, {
    ...init,
    headers,
    credentials: "include",
  });
}

function guessMimeFromFilename(fileName: string, fallbackType?: string): string {
  const lower = (fileName || "").toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".heic")) return "image/heic";
  if (lower.endsWith(".heif")) return "image/heif";
  if (lower.endsWith(".xlsx")) {
    return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  }
  if (lower.endsWith(".xls")) return "application/vnd.ms-excel";
  if (lower.endsWith(".csv")) return "text/csv";
  if (lower.endsWith(".docx")) {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  if (lower.endsWith(".doc")) return "application/msword";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
  if (lower.endsWith(".xml")) return "application/xml";
  if (lower.endsWith(".txt") || lower.endsWith(".eml")) return "text/plain";
  return fallbackType || "application/octet-stream";
}

function readRawFileAsDataUrl(
  file: File,
  forcedMime?: string,
): Promise<{ file_name: string; mime: string; data_url: string } | { error: string }> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = typeof reader.result === "string" ? reader.result : "";
      if (!res.startsWith("data:")) {
        resolve({ error: "קריאת הקובץ נכשלה" });
        return;
      }
      const mime = forcedMime || guessMimeFromFilename(file.name, file.type);
      let normalizedDataUrl = res;
      const commaIdx = res.indexOf(",");
      if (commaIdx > 0) {
        normalizedDataUrl = `data:${mime};base64,${res.slice(commaIdx + 1)}`;
      }
      resolve({
        file_name: file.name || "invoice.pdf",
        mime,
        data_url: normalizedDataUrl,
      });
    };
    reader.onerror = () => resolve({ error: "שגיאה בטעינת הקובץ" });
    reader.readAsDataURL(file);
  });
}

export async function prepareExpenseFilePayload(
  file: File,
): Promise<{ file_name: string; mime: string; data_url: string } | { error: string }> {
  const lowerName = (file.name || "").toLowerCase();
  const isPdf = file.type === "application/pdf" || lowerName.endsWith(".pdf");
  const isImage =
    file.type.startsWith("image/") ||
    /\.(jpe?g|png|webp|gif|bmp|heic|heif|tiff?)$/i.test(lowerName);

  if (isImage && !isPdf) {
    try {
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, 1800 / Math.max(bmp.width, bmp.height, 1));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bmp.width * scale));
      canvas.height = Math.max(1, Math.round(bmp.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) return { error: "לא הצלחנו לעבד את תמונת החשבונית" };
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      let quality = 0.86;
      let dataUrl = canvas.toDataURL("image/jpeg", quality);
      while (dataUrl.length > 3.2 * 1024 * 1024 && quality > 0.45) {
        quality -= 0.1;
        dataUrl = canvas.toDataURL("image/jpeg", quality);
      }
      const safeName = (file.name || "receipt").replace(/\.[^.]+$/, "") + ".jpg";
      return { file_name: safeName, mime: "image/jpeg", data_url: dataUrl };
    } catch {
      if (file.size <= 8 * 1024 * 1024) {
        return readRawFileAsDataUrl(file, guessMimeFromFilename(file.name, file.type));
      }
      return { error: "קריאת התמונה נכשלה — נסה קובץ JPG או PNG" };
    }
  }

  if (file.size > 9 * 1024 * 1024) {
    return { error: "הקובץ גדול מ-9MB — נא לבחור קובץ קטן יותר" };
  }

  return readRawFileAsDataUrl(file, guessMimeFromFilename(file.name, file.type));
}

function decodeBufferHebrewSmart(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder("windows-1255").decode(bytes);
    } catch {
      return new TextDecoder("iso-8859-8").decode(bytes);
    }
  }
}

async function extractPdfVisualAndText(
  file: File,
): Promise<{ aiImages: string[]; extractedText: string }> {
  try {
    const pdfjs = await import("pdfjs-dist");
    if (!pdfjs.GlobalWorkerOptions.workerSrc) {
      const major = Number(String(pdfjs.version || "4").split(".")[0]) || 4;
      const ext = major >= 4 ? "mjs" : "js";
      pdfjs.GlobalWorkerOptions.workerSrc = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.${ext}`;
    }

    const buf = await file.arrayBuffer();
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
    const totalPages = doc.numPages;

    const imagePages = Array.from(
      new Set([1, totalPages >= 2 ? 2 : 1, totalPages].filter((p) => p >= 1 && p <= totalPages)),
    ).slice(0, 3);

    const textPages = Array.from(
      new Set([1, 2, 3, totalPages].filter((p) => p >= 1 && p <= totalPages)),
    );

    const aiImages: string[] = [];
    for (const pNum of imagePages) {
      try {
        const page = await doc.getPage(pNum);
        const baseVp = page.getViewport({ scale: 1 });
        const scale = Math.min(
          2.2,
          Math.max(1.35, 1650 / Math.max(baseVp.width, baseVp.height, 1)),
        );
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext("2d");
        if (!ctx) continue;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const renderParams = {
          canvasContext: ctx,
          viewport,
          canvas,
        };
        await page.render(renderParams as Parameters<typeof page.render>[0]).promise;
        aiImages.push(canvas.toDataURL("image/jpeg", 0.84));
      } catch {
        /* continue to next page */
      }
    }

    const textChunks: string[] = [];
    for (const pNum of textPages) {
      try {
        const page = await doc.getPage(pNum);
        const content = await page.getTextContent();
        const lineBuckets = new Map<number, { x: number; str: string }[]>();

        for (const item of content.items) {
          if (!("str" in item) || typeof item.str !== "string") continue;
          const cleanStr = item.str.trim();
          if (!cleanStr) continue;
          const tr = Array.isArray(item.transform) ? item.transform : [0, 0, 0, 0, 0, 0];
          const x = Number(tr[4]) || 0;
          const yBucket = Math.round((Number(tr[5]) || 0) / 4) * 4;
          const bucket = lineBuckets.get(yBucket) ?? [];
          bucket.push({ x, str: cleanStr });
          lineBuckets.set(yBucket, bucket);
        }

        const sortedYs = Array.from(lineBuckets.keys()).sort((a, b) => b - a);
        const pageLines = sortedYs.map((y) => {
          const parts = lineBuckets.get(y) ?? [];
          parts.sort((a, b) => b.x - a.x);
          return parts.map((p) => p.str).join("  ");
        });

        textChunks.push(`--- עמוד ${pNum} מתוך ${totalPages} ---\n${pageLines.join("\n")}`);
      } catch {
        /* ignore text failure on single page */
      }
    }

    return {
      aiImages,
      extractedText: textChunks.join("\n\n").trim(),
    };
  } catch {
    return { aiImages: [], extractedText: "" };
  }
}

async function extractSpreadsheetText(file: File): Promise<string> {
  try {
    const buf = await file.arrayBuffer();
    const lower = file.name.toLowerCase();
    let wb: XLSX.WorkBook;
    if (lower.endsWith(".csv") || lower.endsWith(".txt")) {
      const txt = decodeBufferHebrewSmart(buf);
      wb = XLSX.read(txt, { type: "string" });
    } else {
      wb = XLSX.read(buf, { type: "array", codepage: 1255 });
    }

    const out: string[] = [];
    for (const sheetName of wb.SheetNames.slice(0, 3)) {
      const ws = wb.Sheets[sheetName];
      if (!ws) continue;
      const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: "" });
      const lines: string[] = [];
      for (const r of rows.slice(0, 140)) {
        const cells = (r ?? []).map((c) => String(c ?? "").trim()).filter(Boolean);
        if (cells.length > 0) lines.push(cells.join(" | "));
      }
      if (lines.length > 0) {
        out.push(`[גיליון: ${sheetName}]\n${lines.join("\n")}`);
      }
    }
    return out.join("\n\n").slice(0, 7500);
  } catch {
    return "";
  }
}

async function extractDocxTextPureBrowser(file: File): Promise<string> {
  try {
    const buf = await file.arrayBuffer();
    const view = new DataView(buf);
    const bytes = new Uint8Array(buf);

    let eocdOffset = -1;
    const minSearch = Math.max(0, bytes.length - 65_557);
    for (let i = bytes.length - 22; i >= minSearch; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset === -1) return "";

    const totalEntries = view.getUint16(eocdOffset + 10, true);
    let cdPos = view.getUint32(eocdOffset + 16, true);
    const decoder = new TextDecoder("utf-8");

    for (let e = 0; e < totalEntries && cdPos + 46 <= bytes.length; e++) {
      if (view.getUint32(cdPos, true) !== 0x02014b50) break;
      const method = view.getUint16(cdPos + 10, true);
      const compSize = view.getUint32(cdPos + 20, true);
      const nameLen = view.getUint16(cdPos + 28, true);
      const extraLen = view.getUint16(cdPos + 30, true);
      const commentLen = view.getUint16(cdPos + 32, true);
      const localHeaderOffset = view.getUint32(cdPos + 42, true);
      const entryName = decoder.decode(bytes.subarray(cdPos + 46, cdPos + 46 + nameLen));

      cdPos += 46 + nameLen + extraLen + commentLen;

      if (entryName !== "word/document.xml") continue;
      if (localHeaderOffset + 30 > bytes.length) return "";

      const localNameLen = view.getUint16(localHeaderOffset + 26, true);
      const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const compSlice = bytes.subarray(dataStart, dataStart + compSize);

      let xml = "";
      if (method === 0) {
        xml = decoder.decode(compSlice);
      } else if (method === 8) {
        const DS = (
          globalThis as unknown as {
            DecompressionStream?: new (format: string) => {
              writable: WritableStream<Uint8Array>;
              readable: ReadableStream<Uint8Array>;
            };
          }
        ).DecompressionStream;
        if (!DS) return "";
        const ds = new DS("deflate-raw");
        const writer = ds.writable.getWriter();
        void writer.write(compSlice);
        void writer.close();
        const decompressedBuf = await new Response(ds.readable).arrayBuffer();
        xml = decoder.decode(decompressedBuf);
      }

      if (!xml) return "";
      return xml
        .replace(/<\/w:tc>/g, " | ")
        .replace(/<\/w:tr>|<\/w:p>|<w:br\s*\/>/g, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/[ \t]+/g, " ")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
        .slice(0, 7500);
    }
    return "";
  } catch {
    return "";
  }
}

async function extractHtmlOrPlainText(file: File): Promise<string> {
  try {
    const buf = await file.arrayBuffer();
    const raw = decodeBufferHebrewSmart(buf);
    const lower = file.name.toLowerCase();
    if (lower.endsWith(".html") || lower.endsWith(".htm") || /<html|<body|<table/i.test(raw)) {
      return raw
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<\/(?:tr|p|div|li|h[1-6])>|<br\s*\/?>/gi, "\n")
        .replace(/<\/t[dh]>/gi, " | ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/[ \t]+/g, " ")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
        .slice(0, 7500);
    }
    return raw.trim().slice(0, 7500);
  } catch {
    return "";
  }
}

async function extractUniversalContentForAi(
  file: File,
  prepared: { file_name: string; mime: string; data_url: string },
): Promise<{ aiImages: string[]; extractedText: string }> {
  const lower = (file.name || "").toLowerCase();
  const isPdf = file.type === "application/pdf" || lower.endsWith(".pdf");

  if (isPdf) {
    return extractPdfVisualAndText(file);
  }

  if (prepared.mime.startsWith("image/")) {
    return { aiImages: [prepared.data_url], extractedText: "" };
  }

  if (/\.(xlsx|xls|csv)$/i.test(lower)) {
    const extractedText = await extractSpreadsheetText(file);
    return { aiImages: [], extractedText };
  }

  if (lower.endsWith(".docx")) {
    const extractedText = await extractDocxTextPureBrowser(file);
    return { aiImages: [], extractedText };
  }

  if (/\.(html?|xml|txt|eml|rtf)$/i.test(lower) || file.type.startsWith("text/")) {
    const extractedText = await extractHtmlOrPlainText(file);
    return { aiImages: [], extractedText };
  }

  return { aiImages: [], extractedText: "" };
}

// -----------------------------------------------------------------------------
// רכיב סריקה ישירה מסורק מצלמה USB (IRIScan / IPEVO / CZUR / UVC) או מצלמת מכשיר
// -----------------------------------------------------------------------------

function scoreVideoInputDevice(label: string, savedPreferredId: string, deviceId: string): number {
  if (savedPreferredId && deviceId === savedPreferredId) return 1000;
  const l = (label || "").toLowerCase();
  if (/iriscan|visualizer|ipevo|czur|eloam|joyusing|hovercam|viisan|document|doc\s*cam|scanner/i.test(l)) {
    return 120;
  }
  if (
    /usb|external|hd\s*pro|logitech|brio|c920|c922|c930|back|rear|environment/i.test(l) &&
    !/integrated|internal|front|facetime|ir\s*camera|windows\s*hello/i.test(l)
  ) {
    return 80;
  }
  if (/ir\s*camera|windows\s*hello|virtual|obs/i.test(l)) {
    return 5;
  }
  if (/integrated|internal|front|facetime/i.test(l)) {
    return 25;
  }
  return 50;
}

function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("שגיאה בטעינת תמונת הסריקה"));
    img.src = dataUrl;
  });
}

async function stitchScannedPagesVertically(pages: string[]): Promise<string> {
  if (pages.length <= 1) return pages[0] || "";
  const imgs = await Promise.all(pages.map(loadImageElement));
  const targetWidth = Math.min(1800, Math.max(...imgs.map((im) => im.width), 800));
  const dividerGap = 14;

  const scaledHeights = imgs.map((im) =>
    Math.max(1, Math.round((im.height * targetWidth) / Math.max(im.width, 1))),
  );
  const totalHeight =
    scaledHeights.reduce((sum, h) => sum + h, 0) + dividerGap * (imgs.length - 1);

  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = totalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return pages[0];

  ctx.fillStyle = "#e2e8f0";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  let yOffset = 0;
  imgs.forEach((im, idx) => {
    const h = scaledHeights[idx];
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, yOffset, targetWidth, h);
    ctx.drawImage(im, 0, yOffset, targetWidth, h);
    yOffset += h + dividerGap;
  });

  let quality = 0.84;
  let merged = canvas.toDataURL("image/jpeg", quality);
  while (merged.length > 3.6 * 1024 * 1024 && quality > 0.45) {
    quality -= 0.1;
    merged = canvas.toDataURL("image/jpeg", quality);
  }
  return merged;
}

export function InlineCameraScanner({
  onCaptured,
  onClose,
  submitLabel = "צלם ופענח חשבונית ב-AI",
}: {
  onCaptured: (result: {
    file: { file_name: string; mime: string; data_url: string };
    aiImages: string[];
  }) => void;
  onClose: () => void;
  submitLabel?: string;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>(() => {
    try {
      return localStorage.getItem(LS_SCANNER_DEVICE_KEY) || "";
    } catch {
      return "";
    }
  });

  const [rotation, setRotation] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(LS_SCANNER_ROTATION_KEY) || "0");
      return [0, 90, 180, 270].includes(saved) ? saved : 0;
    } catch {
      return 0;
    }
  });

  const [mirror, setMirror] = useState<boolean>(() => {
    try {
      return localStorage.getItem(LS_SCANNER_MIRROR_KEY) === "1";
    } catch {
      return false;
    }
  });

  const [enhanceDoc, setEnhanceDoc] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(LS_SCANNER_ENHANCE_KEY);
      return saved === null ? true : saved === "1";
    } catch {
      return true;
    }
  });

  const [connecting, setConnecting] = useState(true);
  const [videoReady, setVideoReady] = useState(false);
  const [resolutionLabel, setResolutionLabel] = useState("");
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [capturedPages, setCapturedPages] = useState<string[]>([]);
  const [shutterFlash, setShutterFlash] = useState(false);
  const [finishing, setFinishing] = useState(false);

  const stopActiveStream = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          /* ignore */
        }
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setVideoReady(false);
  }, []);

  const openCamera = useCallback(
    async (requestedDeviceId?: string) => {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        setConnecting(false);
        setCameraError("הדפדפן אינו תומך בגישה למצלמה (ודא שהאתר פתוח בחיבור מאובטח HTTPS).");
        return;
      }

      setConnecting(true);
      setCameraError(null);
      stopActiveStream();

      let savedPref = "";
      try {
        savedPref = localStorage.getItem(LS_SCANNER_DEVICE_KEY) || "";
      } catch {
        savedPref = "";
      }

      let targetId = requestedDeviceId !== undefined ? requestedDeviceId : savedPref;

      try {
        const preList = await navigator.mediaDevices.enumerateDevices().catch(() => []);
        const preVideos = preList.filter((d) => d.kind === "videoinput");
        if (targetId && preVideos.length > 0 && !preVideos.some((d) => d.deviceId === targetId)) {
          targetId = "";
        }
        if (!targetId && preVideos.some((d) => Boolean(d.label))) {
          const bestPre = [...preVideos].sort(
            (a, b) =>
              scoreVideoInputDevice(b.label, savedPref, b.deviceId) -
              scoreVideoInputDevice(a.label, savedPref, a.deviceId),
          )[0];
          if (bestPre?.deviceId) targetId = bestPre.deviceId;
        }

        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              ...(targetId
                ? { deviceId: { exact: targetId } }
                : { facingMode: { ideal: "environment" } }),
              width: { ideal: 2560 },
              height: { ideal: 1920 },
            },
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            video: targetId ? { deviceId: { ideal: targetId } } : true,
            audio: false,
          });
        }

        const postList = await navigator.mediaDevices.enumerateDevices().catch(() => []);
        const postVideos = postList.filter((d) => d.kind === "videoinput");
        setDevices(postVideos);

        const activeTrack = stream.getVideoTracks()[0];
        const currentOpenedId = activeTrack?.getSettings?.().deviceId || targetId || "";

        if (!requestedDeviceId && !savedPref && postVideos.length > 1) {
          const bestScanner = [...postVideos].sort(
            (a, b) =>
              scoreVideoInputDevice(b.label, "", b.deviceId) -
              scoreVideoInputDevice(a.label, "", a.deviceId),
          )[0];
          const currentDeviceObj = postVideos.find((d) => d.deviceId === currentOpenedId);
          const bestScore = bestScanner ? scoreVideoInputDevice(bestScanner.label, "", bestScanner.deviceId) : 0;
          const curScore = currentDeviceObj
            ? scoreVideoInputDevice(currentDeviceObj.label, "", currentDeviceObj.deviceId)
            : 0;

          if (bestScanner && bestScanner.deviceId !== currentOpenedId && bestScore >= 100 && bestScore > curScore) {
            for (const t of stream.getTracks()) t.stop();
            stream = await navigator.mediaDevices.getUserMedia({
              video: {
                deviceId: { exact: bestScanner.deviceId },
                width: { ideal: 2560 },
                height: { ideal: 1920 },
              },
              audio: false,
            });
          }
        }

        const finalTrack = stream.getVideoTracks()[0];
        const finalId = finalTrack?.getSettings?.().deviceId || currentOpenedId;
        streamRef.current = stream;

        if (finalId) {
          setSelectedDeviceId(finalId);
          try {
            localStorage.setItem(LS_SCANNER_DEVICE_KEY, finalId);
          } catch {
            /* ignore */
          }
        }

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setConnecting(false);
      } catch (err) {
        setConnecting(false);
        const errName = String((err as { name?: string })?.name || "");
        if (errName === "NotAllowedError" || errName === "PermissionDeniedError") {
          setCameraError(
            "הגישה למצלמה חסומה בדפדפן — לחץ על סמל המנעול/המצלמה בשורת הכתובת למעלה ואשר גישה למצלמה.",
          );
        } else if (errName === "NotFoundError" || errName === "DevicesNotFoundError") {
          setCameraError("לא נמצא סורק מצלמה או מצלמה מחוברת — חבר את כבל ה-USB של הסורק ולחץ על ״נסה שוב״.");
        } else if (errName === "NotReadableError" || errName === "TrackStartError") {
          setCameraError(
            "סורק המצלמה תפוס כרגע על ידי תוכנה אחרת במחשב (למשל תוכנת הסורק השולחנית או Zoom) — סגור את התוכנה האחרת ולחץ על ״נסה שוב״.",
          );
        } else {
          setCameraError("לא הצלחנו לפתוח את סורק המצלמה — בדוק את חיבור ה-USB ונסה שוב.");
        }
      }
    },
    [stopActiveStream],
  );

  useEffect(() => {
    void openCamera(selectedDeviceId || undefined);
    return () => {
      stopActiveStream();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const mediaDevices = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
    if (!mediaDevices?.addEventListener) return;

    const handleDeviceChange = async () => {
      const list = await mediaDevices.enumerateDevices().catch(() => []);
      const vids = list.filter((d) => d.kind === "videoinput");
      setDevices(vids);
      const dedicated = vids.find(
        (d) => scoreVideoInputDevice(d.label, "", d.deviceId) >= 120,
      );
      if (dedicated && dedicated.deviceId !== selectedDeviceId) {
        void openCamera(dedicated.deviceId);
      }
    };

    mediaDevices.addEventListener("devicechange", handleDeviceChange);
    return () => {
      mediaDevices.removeEventListener("devicechange", handleDeviceChange);
    };
  }, [openCamera, selectedDeviceId]);

  const snapCurrentFrameDataUrl = useCallback((): string | null => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      toast.error("המצלמה עדיין מכינה את התמונה — המתן שנייה ונסה שוב");
      return null;
    }

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const scale = Math.min(1, 2200 / Math.max(vw, vh, 1));
    const sw = Math.max(1, Math.round(vw * scale));
    const sh = Math.max(1, Math.round(vh * scale));
    const rot = ((rotation % 360) + 360) % 360;

    const canvas = document.createElement("canvas");
    if (rot === 90 || rot === 270) {
      canvas.width = sh;
      canvas.height = sw;
    } else {
      canvas.width = sw;
      canvas.height = sh;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (enhanceDoc) {
      ctx.filter = DOC_ENHANCE_CSS_FILTER;
    }

    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    if (mirror) ctx.scale(-1, 1);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.drawImage(video, -sw / 2, -sh / 2, sw, sh);
    ctx.restore();
    ctx.filter = "none";

    let quality = 0.87;
    let dataUrl = canvas.toDataURL("image/jpeg", quality);
    while (dataUrl.length > 3.2 * 1024 * 1024 && quality > 0.48) {
      quality -= 0.1;
      dataUrl = canvas.toDataURL("image/jpeg", quality);
    }

    setShutterFlash(true);
    setTimeout(() => setShutterFlash(false), 160);
    return dataUrl;
  }, [rotation, mirror, enhanceDoc]);

  const finishWithPages = useCallback(
    async (pages: string[]) => {
      if (!pages.length) return;
      setFinishing(true);
      try {
        const mergedDataUrl = await stitchScannedPagesVertically(pages);
        const stamp = new Date()
          .toISOString()
          .replace(/[:.]/g, "-")
          .slice(0, 19);
        const fileName =
          pages.length > 1
            ? `סריקת-חשבונית-${pages.length}-עמודים-${stamp}.jpg`
            : `סריקת-חשבונית-${stamp}.jpg`;

        stopActiveStream();
        onCaptured({
          file: {
            file_name: fileName,
            mime: "image/jpeg",
            data_url: mergedDataUrl,
          },
          aiImages: pages.slice(0, 4),
        });
      } finally {
        setFinishing(false);
      }
    },
    [onCaptured, stopActiveStream],
  );

  const handleSnapAndFinish = useCallback(async () => {
    if (finishing) return;
    const snapped = snapCurrentFrameDataUrl();
    if (!snapped) return;
    const allPages = [...capturedPages, snapped];
    await finishWithPages(allPages);
  }, [capturedPages, finishWithPages, finishing, snapCurrentFrameDataUrl]);

  function handleAddPageAndContinue() {
    if (finishing) return;
    if (capturedPages.length >= 4) {
      toast.warning("ניתן לצלם עד 4 עמודים לחשבונית אחת");
      return;
    }
    const snapped = snapCurrentFrameDataUrl();
    if (!snapped) return;
    setCapturedPages((prev) => [...prev, snapped]);
    toast.success(`עמוד ${capturedPages.length + 1} צולם — הפוך לעמוד הבא ולחץ צלם`);
  }

  useEffect(() => {
    if (!videoReady || finishing || connecting) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || tag === "button") {
        return;
      }
      e.preventDefault();
      void handleSnapAndFinish();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [videoReady, finishing, connecting, handleSnapAndFinish]);

  function cycleRotation() {
    const next = (rotation + 90) % 360;
    setRotation(next);
    try {
      localStorage.setItem(LS_SCANNER_ROTATION_KEY, String(next));
    } catch {
      /* ignore */
    }
  }

  function toggleMirror() {
    const next = !mirror;
    setMirror(next);
    try {
      localStorage.setItem(LS_SCANNER_MIRROR_KEY, next ? "1" : "0");
    } catch {
      /* ignore */
    }
  }

  function toggleEnhance(checked: boolean) {
    setEnhanceDoc(checked);
    try {
      localStorage.setItem(LS_SCANNER_ENHANCE_KEY, checked ? "1" : "0");
    } catch {
      /* ignore */
    }
  }

  const isRotatedSideways = rotation === 90 || rotation === 270;

  return (
    <div className="overflow-hidden rounded-xl border-2 border-indigo-500 bg-slate-950 text-white shadow-md">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900 px-3 py-2">
        <div className="flex items-center gap-2">
          <Camera className="size-4 text-emerald-400" />
          <span className="text-xs font-black">סריקה חיה מסורק מצלמה</span>
          {resolutionLabel && videoReady ? (
            <span className="num rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-extrabold text-emerald-300">
              {resolutionLabel}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {devices.length > 0 ? (
            <select
              aria-label="בחירת סורק או מצלמה"
              value={selectedDeviceId}
              onChange={(e) => void openCamera(e.target.value)}
              className="h-7 max-w-[230px] rounded-md border border-slate-700 bg-slate-800 px-2 text-[11px] font-bold text-white focus:outline-none focus:ring-2 focus:ring-indigo-400"
            >
              {devices.map((d, idx) => (
                <option key={d.deviceId || idx} value={d.deviceId}>
                  {d.label || `מצלמה / סורק ${idx + 1}`}
                </option>
              ))}
            </select>
          ) : null}

          <button
            type="button"
            onClick={() => void openCamera(selectedDeviceId || undefined)}
            title="רענן רשימת סורקים ומצלמות USB"
            className="inline-flex h-7 items-center justify-center rounded-md border border-slate-700 bg-slate-800 px-2 text-[11px] font-bold text-slate-200 hover:bg-slate-700"
          >
            <RefreshCw className={`size-3.5 ${connecting ? "animate-spin" : ""}`} />
          </button>

          <button
            type="button"
            onClick={() => {
              stopActiveStream();
              onClose();
            }}
            className="inline-flex h-7 items-center rounded-md border border-slate-700 bg-slate-800 px-2.5 text-[11px] font-bold text-slate-300 hover:bg-rose-900/60 hover:text-white"
          >
            סגור מצלמה
          </button>
        </div>
      </div>

      <div className="relative flex h-[320px] items-center justify-center overflow-hidden bg-slate-950 sm:h-[400px]">
        {connecting ? (
          <div className="flex flex-col items-center gap-2 text-xs font-bold text-slate-300">
            <Loader2 className="size-6 animate-spin text-indigo-400" />
            <span>מתחבר לסורק המצלמה באיכות גבוהה…</span>
          </div>
        ) : cameraError ? (
          <div className="max-w-md space-y-3 px-4 text-center">
            <AlertTriangle className="mx-auto size-8 text-amber-400" />
            <p className="text-xs font-bold leading-relaxed text-slate-200">{cameraError}</p>
            <Button
              type="button"
              size="sm"
              onClick={() => void openCamera(undefined)}
              className="bg-indigo-600 text-xs font-extrabold text-white hover:bg-indigo-500"
            >
              <RefreshCw className="size-3.5" /> נסה שוב לחבר מצלמה
            </Button>
          </div>
        ) : null}

        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            if (v.videoWidth && v.videoHeight) {
              setResolutionLabel(`${v.videoWidth}×${v.videoHeight}`);
              setVideoReady(true);
            }
          }}
          style={{
            transform: `${mirror ? "scaleX(-1) " : ""}rotate(${rotation}deg)`,
            filter: enhanceDoc ? DOC_ENHANCE_CSS_FILTER : "none",
          }}
          className={`transition-transform duration-150 ${
            connecting || cameraError ? "hidden" : "block"
          } ${
            isRotatedSideways
              ? "max-h-[300px] max-w-[300px] sm:max-h-[380px] sm:max-w-[380px]"
              : "max-h-[320px] max-w-full sm:max-h-[400px]"
          } object-contain`}
        />

        {videoReady && !cameraError ? (
          <div className="pointer-events-none absolute inset-4 rounded-lg border border-dashed border-white/25" />
        ) : null}

        {shutterFlash ? (
          <div className="pointer-events-none absolute inset-0 bg-white/80 transition-opacity" />
        ) : null}
      </div>

      {capturedPages.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-slate-900/90 px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-extrabold text-emerald-300">
              צולמו {capturedPages.length} עמודים:
            </span>
            {capturedPages.map((src, idx) => (
              <div
                key={idx}
                className="relative h-12 w-10 overflow-hidden rounded border border-emerald-400/70 bg-white"
              >
                <img src={src} alt={`עמוד ${idx + 1}`} className="h-full w-full object-cover" />
                <button
                  type="button"
                  onClick={() =>
                    setCapturedPages((prev) => prev.filter((_, pIdx) => pIdx !== idx))
                  }
                  title="הסר עמוד זה"
                  className="absolute end-0 top-0 bg-rose-600 px-1 text-[9px] font-black text-white"
                >
                  ×
                </button>
              </div>
            ))}
          </div>

          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={finishing}
            onClick={() => void finishWithPages(capturedPages)}
            className="h-7 text-[11px] font-extrabold"
          >
            סיים עם {capturedPages.length} העמודים שצולמו
          </Button>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-slate-900 px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={cycleRotation}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 text-[11px] font-bold text-slate-200 hover:bg-slate-700"
            title="סיבוב התמונה (נשמר אוטומטית לזווית הסורק על השולחן)"
          >
            <RotateCcw className="size-3.5" />
            <span>סובב 90°{rotation > 0 ? ` (${rotation}°)` : ""}</span>
          </button>

          <button
            type="button"
            onClick={toggleMirror}
            className={`inline-flex h-8 items-center rounded-lg border px-2.5 text-[11px] font-bold transition-colors ${
              mirror
                ? "border-indigo-400 bg-indigo-950 text-indigo-200"
                : "border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700"
            }`}
          >
            היפוך מראה
          </button>

          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-bold text-slate-200">
            <input
              type="checkbox"
              checked={enhanceDoc}
              onChange={(e) => toggleEnhance(e.target.checked)}
              className="size-3.5 rounded accent-emerald-500"
            />
            <span>חידוד טקסט למסמך</span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!videoReady || finishing}
            onClick={handleAddPageAndContinue}
            className="h-9 border-slate-600 bg-slate-800 px-3 text-xs font-bold text-white hover:bg-slate-700"
            title="צילום העמוד הנוכחי והמשך לעמוד הבא של אותה חשבונית"
          >
            <Plus className="size-3.5" />
            {capturedPages.length > 0 ? `צלם עמוד ${capturedPages.length + 1} והמשך` : "חשבונית מרובת עמודים (+ עמוד)"}
          </Button>

          <Button
            type="button"
            size="sm"
            disabled={!videoReady || finishing}
            onClick={() => void handleSnapAndFinish()}
            className="h-9 bg-emerald-600 px-4 text-xs font-black text-white shadow-xs hover:bg-emerald-500"
          >
            {finishing ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Camera className="size-4" />
            )}
            {capturedPages.length > 0
              ? `צלם עמוד ${capturedPages.length + 1} ופענח הכל`
              : `${submitLabel} (רווח)`}
          </Button>
        </div>
      </div>
    </div>
  );
}

// -----------------------------------------------------------------------------
// פאנל יומן ההוצאות הראשי
// -----------------------------------------------------------------------------

export function ExpensesLedgerPanel({
  expenses,
  vehicles,
  events,
  crewMembers,
  availableYears,
  selectedYear,
  selectedMonth,
  onYearChange,
  onMonthChange,
  onRefresh,
  onOpenImportTab,
  onOpenEmployeesTab,
  onNavigateSubcontractors,
}: {
  expenses: AccountingExpenseRow[];
  vehicles: AccountingVehicleOption[];
  events: EventRow[];
  crewMembers: CrewMember[];
  availableYears: string[];
  selectedYear: string;
  selectedMonth: string;
  onYearChange: (yr: string) => void;
  onMonthChange: (m: string) => void;
  onRefresh: () => void;
  onOpenImportTab?: () => void;
  onOpenEmployeesTab?: () => void;
  onNavigateSubcontractors?: () => void;
}) {
  const [search, setSearch] = useState("");
  const [quickFilter, setQuickFilter] = useState<
    "all" | "direct_and_payroll" | "overhead" | "capex" | "missing_invoice"
  >("all");
  const [statusDocFilter, setStatusDocFilter] = useState<
    "all" | "paid" | "unpaid" | "proforma"
  >("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [vehicleFilter, setVehicleFilter] = useState<string>("all");
  const [eventFilter, setEventFilter] = useState<string>("all");

  const [formOpen, setFormOpen] = useState(false);
  const [autoOpenScanner, setAutoOpenScanner] = useState(false);
  const [editingExpense, setEditingExpense] = useState<AccountingExpenseRow | null>(null);
  const [deletingExpense, setDeletingExpense] = useState<AccountingExpenseRow | null>(null);
  const [filesModalTarget, setFilesModalTarget] = useState<AccountingExpenseRow | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const kpis = useMemo(() => {
    let totalGross = 0;
    let totalNet = 0;
    let recognizedVat = 0;
    let proformaVat = 0;
    let unpaidCount = 0;
    let unpaidGross = 0;
    let proformaCount = 0;
    let directAndPayrollGross = 0;
    let directAndPayrollCount = 0;
    let overheadGross = 0;
    let overheadCount = 0;
    let capexGross = 0;
    let missingInvoiceCount = 0;
    let missingInvoiceGross = 0;

    for (const e of expenses) {
      const isProforma = (e.doc_kind ?? "tax_invoice") === "proforma";
      const isUnpaid = isProforma || e.payment_status !== "paid";

      totalGross += e.amount_gross;
      totalNet += e.amount_net;

      // מע״מ תשומות מוכר לקיזוז רק בחשבונית מס (לא בחשבון עסקה)
      if (isProforma) {
        proformaVat += e.vat_amount;
        proformaCount += 1;
      } else {
        recognizedVat += e.vat_amount;
      }

      if (isUnpaid) {
        unpaidCount += 1;
        unpaidGross += e.amount_gross;
      }

      if (e.cost_group === "event_direct" || e.cost_group === "payroll") {
        directAndPayrollGross += e.amount_gross;
        directAndPayrollCount += 1;
      } else if (e.cost_group === "overhead") {
        overheadGross += e.amount_gross;
        overheadCount += 1;
      } else if (e.cost_group === "capex") {
        capexGross += e.amount_gross;
      }

      if ((e.requires_invoice && !e.has_invoice_file) || isProforma) {
        missingInvoiceCount += 1;
        missingInvoiceGross += e.amount_gross;
      }
    }

    return {
      totalGross,
      totalNet,
      recognizedVat,
      proformaVat,
      unpaidCount,
      unpaidGross,
      proformaCount,
      directAndPayrollGross,
      directAndPayrollCount,
      overheadGross,
      overheadCount,
      capexGross,
      missingInvoiceCount,
      missingInvoiceGross,
    };
  }, [expenses]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return expenses.filter((e) => {
      const isProforma = (e.doc_kind ?? "tax_invoice") === "proforma";
      const isUnpaid = isProforma || e.payment_status !== "paid";

      if (quickFilter === "direct_and_payroll" && e.cost_group !== "event_direct" && e.cost_group !== "payroll") {
        return false;
      }
      if (quickFilter === "overhead" && e.cost_group !== "overhead") return false;
      if (quickFilter === "capex" && e.cost_group !== "capex") return false;
      if (quickFilter === "missing_invoice" && !((e.requires_invoice && !e.has_invoice_file) || isProforma)) {
        return false;
      }

      if (statusDocFilter === "paid" && isUnpaid) return false;
      if (statusDocFilter === "unpaid" && !isUnpaid) return false;
      if (statusDocFilter === "proforma" && !isProforma) return false;

      if (categoryFilter !== "all" && e.category !== categoryFilter) return false;
      if (vehicleFilter !== "all" && e.vehicle_id !== vehicleFilter) return false;
      if (eventFilter !== "all" && e.event_id !== eventFilter) return false;

      if (q) {
        const hay = [
          e.vendor_name,
          e.vendor_tax_id ?? "",
          e.description ?? "",
          categoryLabelHe(e.category),
          e.subcategory ?? "",
          e.invoice_number ?? "",
          e.payment_ref ?? "",
          e.event_title ?? "",
          e.event_venue ?? "",
          e.vehicle_name ?? "",
          e.notes ?? "",
          isProforma ? "חשבון עסקה" : "חשבונית מס",
          isUnpaid ? "טרם שולם לקיזוז" : "שולם",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [expenses, quickFilter, statusDocFilter, categoryFilter, vehicleFilter, eventFilter, search]);

  const filteredSummary = useMemo(() => {
    return filtered.reduce(
      (acc, e) => {
        const isProforma = (e.doc_kind ?? "tax_invoice") === "proforma";
        acc.gross += e.amount_gross;
        acc.net += e.amount_net;
        if (!isProforma) acc.vat += e.vat_amount;
        return acc;
      },
      { gross: 0, net: 0, vat: 0 },
    );
  }, [filtered]);

  const eventsWithExpenses = useMemo(() => {
    const ids = new Set(expenses.map((e) => e.event_id).filter(Boolean));
    return events.filter((ev) => ids.has(ev.id));
  }, [expenses, events]);

  const hasLocalFilters =
    quickFilter !== "all" ||
    statusDocFilter !== "all" ||
    categoryFilter !== "all" ||
    vehicleFilter !== "all" ||
    eventFilter !== "all" ||
    Boolean(search.trim());

  async function toggleQuickFlag(
    exp: AccountingExpenseRow,
    field: "bank_reconciled" | "sent_to_cpa",
  ) {
    setTogglingId(`${exp.id}:${field}`);
    const res = await authedExpensesFetch(`/api/accounting/expenses/${exp.id}`, {
      method: "PATCH",
      body: JSON.stringify({ [field]: !exp[field] }),
    });
    setTogglingId(null);
    if (!res.ok) {
      toast.error("לא הצלחנו לעדכן את הסימון");
      return;
    }
    onRefresh();
  }

  async function toggleTaxInvoicePaidStatus(exp: AccountingExpenseRow) {
    if (exp.subcontractor_assignment_id) return;
    const isProforma = (exp.doc_kind ?? "tax_invoice") === "proforma";
    if (isProforma) {
      setEditingExpense(exp);
      setAutoOpenScanner(false);
      setFormOpen(true);
      return;
    }

    const nextStatus: ExpensePaymentStatus = exp.payment_status === "paid" ? "pending" : "paid";
    setTogglingId(`${exp.id}:pay_status`);
    const res = await authedExpensesFetch(`/api/accounting/expenses/${exp.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        payment_status: nextStatus,
        ...(nextStatus === "pending" && !exp.payment_ref ? { payment_method: "offset" } : {}),
      }),
    });
    setTogglingId(null);
    if (!res.ok) {
      toast.error("לא הצלחנו לעדכן את מצב התשלום");
      return;
    }
    toast.success(
      nextStatus === "paid"
        ? "סומן כ״שולם״ — לא יקזז חוב בכרטסת התחשבנות ספקים"
        : "סומן כ״טרם שולם (לקיזוז)״ — ייכנס לקיזוז בכרטסת התחשבנות ספקים",
    );
    notifyDataChanged("finance");
    onRefresh();
  }

  async function confirmDelete() {
    if (!deletingExpense) return;
    const target = deletingExpense;
    setDeletingExpense(null);
    const res = await authedExpensesFetch(`/api/accounting/expenses/${target.id}`, {
      method: "DELETE",
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      toast.error(data?.message || "לא הצלחנו למחוק את ההוצאה");
      return;
    }
    toast.success("שורת ההוצאה נמחקה");
    notifyDataChanged("finance");
    onRefresh();
  }

  function exportExpensesCsv() {
    const header = [
      "תאריך עסקה",
      "תאריך חיוב בבנק",
      "סוג מסמך",
      "מצב תשלום",
      "ספק / מוטב",
      "ח.פ. ספק",
      "קבוצת עלות",
      "קטגוריה",
      "תת-קטגוריה",
      "פירוט",
      "שיוך אירוע / רכב",
      "לפני מע״מ",
      "מע״מ מוכר לקיזוז",
      "סה״כ כולל מע״מ",
      "אמצעי תשלום",
      "אסמכתא / מס׳ מסמך",
      "קובץ מצורף",
      "מותאם לבנק",
      "הועבר לרו״ח",
    ];
    const lines = filtered.map((e) => {
      const isProforma = (e.doc_kind ?? "tax_invoice") === "proforma";
      const isUnpaid = isProforma || e.payment_status !== "paid";
      return [
        dateShort(e.expense_date),
        dateShort(e.charge_date),
        isProforma ? "חשבון עסקה (לפני חשבונית מס)" : "חשבונית מס",
        isUnpaid ? "טרם שולם / לקיזוז" : "שולם",
        e.vendor_name,
        e.vendor_tax_id ?? "",
        COST_GROUP_LABELS[e.cost_group] ?? e.cost_group,
        categoryLabelHe(e.category),
        e.subcategory ?? "",
        e.description ?? "",
        [e.vehicle_name ? `רכב: ${e.vehicle_name}` : "", e.event_title ? `אירוע: ${e.event_title}` : ""]
          .filter(Boolean)
          .join(" | "),
        e.amount_net,
        isProforma ? 0 : e.vat_amount,
        e.amount_gross,
        PAYMENT_METHOD_LABELS[e.payment_method] ?? e.payment_method,
        e.invoice_number || e.payment_ref || "",
        e.has_invoice_file ? "מצורף" : e.requires_invoice ? "חסר" : "פטור",
        e.bank_reconciled ? "כן" : "לא",
        e.sent_to_cpa ? "כן" : "לא",
      ];
    });
    const csv = [header, ...lines]
      .map((line) => line.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `יומן-הוצאות-${todayISO()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("יומן ההוצאות יוצא ל-CSV בהצלחה");
  }

  return (
    <div className="space-y-3">
      {/* 4 חלוניות סיכום ובקרה אינטראקטיביות */}
      <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
        <button
          type="button"
          onClick={() => {
            setQuickFilter("all");
            setStatusDocFilter("all");
          }}
          className={`flex flex-col justify-between rounded-xl border p-3 text-start transition-all ${
            quickFilter === "all" && statusDocFilter === "all"
              ? "border-slate-900 bg-slate-900 text-white shadow-xs"
              : "border-border bg-card text-foreground hover:border-slate-400"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className={`text-xs font-extrabold ${
                quickFilter === "all" && statusDocFilter === "all"
                  ? "text-slate-200"
                  : "text-muted-foreground"
              }`}
            >
              סה״כ הוצאות בתקופה ({num(expenses.length)})
            </span>
            <TrendingDown
              className={`size-4 ${
                quickFilter === "all" && statusDocFilter === "all"
                  ? "text-rose-300"
                  : "text-rose-600"
              }`}
            />
          </div>
          <p className="num mt-1 text-xl font-black">{money(kpis.totalGross)}</p>
          <p
            className={`num mt-1 text-[11px] font-semibold ${
              quickFilter === "all" && statusDocFilter === "all"
                ? "text-slate-300"
                : "text-muted-foreground"
            }`}
          >
            לפני מע״מ: {money(kpis.totalNet)} · מע״מ מוכר:{" "}
            <strong
              className={
                quickFilter === "all" && statusDocFilter === "all"
                  ? "text-emerald-300"
                  : "text-emerald-700"
              }
            >
              {money(kpis.recognizedVat)}
            </strong>
          </p>
        </button>

        <button
          type="button"
          onClick={() => setQuickFilter((c) => (c === "direct_and_payroll" ? "all" : "direct_and_payroll"))}
          className={`flex flex-col justify-between rounded-xl border p-3 text-start transition-all ${
            quickFilter === "direct_and_payroll"
              ? "border-indigo-700 bg-indigo-50 ring-2 ring-indigo-500/25"
              : "border-indigo-200/80 bg-card hover:bg-indigo-50/40"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-indigo-950">
              עלויות אירועים ושכר צוות ({num(kpis.directAndPayrollCount)})
            </span>
            <Briefcase className="size-4 text-indigo-600" />
          </div>
          <p className="num mt-1 text-xl font-black text-indigo-900">{money(kpis.directAndPayrollGross)}</p>
          <p className="mt-1 text-[11px] font-semibold text-muted-foreground">
            קבלני משנה, פרילנסרים, תלושי שכר ואש״ל אירועים
          </p>
        </button>

        <button
          type="button"
          onClick={() =>
            setStatusDocFilter((c) => (c === "unpaid" ? "all" : "unpaid"))
          }
          className={`flex flex-col justify-between rounded-xl border p-3 text-start transition-all ${
            statusDocFilter === "unpaid"
              ? "border-amber-600 bg-amber-50 ring-2 ring-amber-500/25"
              : kpis.unpaidCount > 0
                ? "border-amber-300 bg-amber-50/60 hover:bg-amber-100/50"
                : "border-border bg-card hover:bg-muted/40"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-amber-950">
              טרם שולם / פתוח לקיזוז ספקים ({num(kpis.unpaidCount)})
            </span>
            <Clock className="size-4 text-amber-700" />
          </div>
          <p className="num mt-1 text-xl font-black text-amber-900">{money(kpis.unpaidGross)}</p>
          <p className="num mt-1 text-[11px] font-semibold text-muted-foreground">
            {kpis.proformaCount > 0
              ? `כולל ${num(kpis.proformaCount)} חשבונות עסקה (לפני חשבונית מס)`
              : "תקורה שוטפת: " + money(kpis.overheadGross)}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setQuickFilter((c) => (c === "missing_invoice" ? "all" : "missing_invoice"))}
          className={`flex flex-col justify-between rounded-xl border p-3 text-start transition-all ${
            quickFilter === "missing_invoice"
              ? "border-rose-600 bg-rose-100/90 ring-2 ring-rose-500/25"
              : kpis.missingInvoiceCount > 0
                ? "border-rose-300 bg-rose-50/70 hover:bg-rose-100/60"
                : "border-emerald-200 bg-emerald-50/50"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className={`text-xs font-extrabold ${
                kpis.missingInvoiceCount > 0 ? "text-rose-950" : "text-emerald-950"
              }`}
            >
              {kpis.missingInvoiceCount > 0 ? "דורש השלמת חשבונית מס" : "בקרת מסמכים לרו״ח"}
            </span>
            {kpis.missingInvoiceCount > 0 ? (
              <AlertTriangle className="size-4 text-rose-600" />
            ) : (
              <CheckCircle2 className="size-4 text-emerald-600" />
            )}
          </div>
          <p
            className={`num mt-1 text-xl font-black ${
              kpis.missingInvoiceCount > 0 ? "text-rose-700" : "text-emerald-700"
            }`}
          >
            {kpis.missingInvoiceCount > 0
              ? `${num(kpis.missingInvoiceCount)} להשלמה`
              : "הכל תקין ✓"}
          </p>
          <p className="num mt-1 text-[11px] font-semibold text-muted-foreground">
            {kpis.missingInvoiceCount > 0
              ? `ללא חשבונית מס סופית: ${money(kpis.missingInvoiceGross)}`
              : "לכל ההוצאות החייבות מצורפת חשבונית מס"}
          </p>
        </button>
      </div>

      {/* סרגל סינון תקופה, מצב תשלום, רכבים, אירועים ופעולות */}
      <div className="rounded-xl border border-border bg-card p-3 shadow-2xs">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute end-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="חיפוש ספק, פירוט, אסמכתא, רכב, אירוע…"
              className="h-8 w-48 pe-8 text-xs xl:w-56"
            />
          </div>

          <select
            aria-label="סינון לפי מצב תשלום וסוג מסמך"
            value={statusDocFilter}
            onChange={(e) =>
              setStatusDocFilter(e.target.value as "all" | "paid" | "unpaid" | "proforma")
            }
            className={`h-8 rounded-lg border px-2.5 text-xs font-bold ${
              statusDocFilter !== "all"
                ? "border-amber-400 bg-amber-50 text-amber-950"
                : "border-border bg-background text-foreground"
            }`}
          >
            <option value="all">כל המסמכים והסטטוסים</option>
            <option value="paid">שולם בלבד (אשראי / בנק / צ׳ק)</option>
            <option value="unpaid">טרם שולם / פתוח לקיזוז ספק</option>
            <option value="proforma">חשבונות עסקה בלבד (לפני חשבונית מס)</option>
          </select>

          <select
            aria-label="סינון לפי קטגוריה"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="h-8 rounded-lg border border-border bg-background px-2.5 text-xs font-bold text-foreground"
          >
            <option value="all">כל הקטגוריות</option>
            {EXPENSE_CATEGORIES_TREE.map((cat) => (
              <option key={cat.key} value={cat.key}>
                {cat.label}
              </option>
            ))}
          </select>

          <select
            aria-label="סינון לפי רכב חברה"
            value={vehicleFilter}
            onChange={(e) => setVehicleFilter(e.target.value)}
            className={`h-8 rounded-lg border px-2.5 text-xs font-bold ${
              vehicleFilter !== "all"
                ? "border-indigo-400 bg-indigo-50 text-indigo-950"
                : "border-border bg-background text-foreground"
            }`}
          >
            <option value="all">כל הרכבים</option>
            {vehicles.map((v) => (
              <option key={v.id} value={v.id}>
                🚛 {v.name}
              </option>
            ))}
          </select>

          <select
            aria-label="סינון לפי אירוע"
            value={eventFilter}
            onChange={(e) => setEventFilter(e.target.value)}
            className={`h-8 max-w-[195px] rounded-lg border px-2.5 text-xs font-bold ${
              eventFilter !== "all"
                ? "border-indigo-400 bg-indigo-50 text-indigo-950"
                : "border-border bg-background text-foreground"
            }`}
          >
            <option value="all">כל האירועים</option>
            {(eventsWithExpenses.length > 0 ? eventsWithExpenses : events.slice(0, 80)).map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.title} ({dateShort(ev.event_date)})
              </option>
            ))}
          </select>

          {hasLocalFilters ? (
            <button
              type="button"
              onClick={() => {
                setQuickFilter("all");
                setStatusDocFilter("all");
                setCategoryFilter("all");
                setVehicleFilter("all");
                setEventFilter("all");
                setSearch("");
              }}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 text-xs font-bold text-red-700 hover:bg-red-100"
            >
              <RotateCcw className="size-3" /> נקה סינון
            </button>
          ) : null}

          <div className="ms-auto flex flex-wrap items-center gap-1.5">
            {onOpenEmployeesTab ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 px-2.5 text-xs font-bold"
                onClick={onOpenEmployeesTab}
              >
                <Users className="size-3.5 text-indigo-700" /> שכר והחזרי צוות
              </Button>
            ) : null}

            {onOpenImportTab ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 px-2.5 text-xs font-bold"
                onClick={onOpenImportTab}
              >
                <Upload className="size-3.5 text-emerald-700" /> ייבוא בנק / אשראי
              </Button>
            ) : null}

            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 px-2.5 text-xs"
              onClick={exportExpensesCsv}
            >
              <Download className="size-3.5" /> CSV
            </Button>

            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 border-indigo-300 bg-indigo-50/80 px-2.5 text-xs font-extrabold text-indigo-950 hover:bg-indigo-100"
              onClick={() => {
                setEditingExpense(null);
                setAutoOpenScanner(true);
                setFormOpen(true);
              }}
              title="פתיחת הוצאה חדשה עם סורק המצלמה מוכן לצילום ופענוח AI"
            >
              <Camera className="size-3.5 text-indigo-700" /> סרוק מהמצלמה
            </Button>

            <Button
              type="button"
              size="sm"
              className="h-8 bg-rose-700 px-3 text-xs font-extrabold text-white hover:bg-rose-800"
              onClick={() => {
                setEditingExpense(null);
                setAutoOpenScanner(false);
                setFormOpen(true);
              }}
            >
              <Plus className="size-3.5" /> הוצאה חדשה
            </Button>
          </div>
        </div>

        {/* שורת שנה ו-12 חודשים */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2 lg:flex-nowrap">
          <div className="relative inline-flex shrink-0 items-center">
            <CalendarDays className="pointer-events-none absolute start-2.5 size-3.5 text-rose-700" />
            <select
              aria-label="שנת הוצאות"
              value={selectedYear}
              onChange={(e) => onYearChange(e.target.value)}
              className="h-7 cursor-pointer rounded-md border border-rose-300 bg-rose-50/90 pe-2 ps-7 text-xs font-black text-rose-950"
            >
              {availableYears.map((yr) => (
                <option key={yr} value={yr} className="bg-white text-foreground">
                  {yr}
                </option>
              ))}
              <option value="all" className="bg-white text-foreground">
                כל השנים
              </option>
            </select>
          </div>

          <button
            type="button"
            onClick={() => onMonthChange("all")}
            className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2.5 text-[11px] font-extrabold transition-colors ${
              selectedMonth === "all"
                ? "border-slate-900 bg-slate-900 text-white"
                : "border-border bg-muted/40 text-foreground hover:bg-muted"
            }`}
          >
            כל השנה
          </button>

          <div className="grid min-w-0 flex-1 grid-cols-4 gap-1 sm:grid-cols-6 lg:grid-cols-12">
            {GREGORIAN_MONTHS_LIST.map((m) => {
              const active = selectedMonth === m.num;
              return (
                <button
                  key={m.num}
                  type="button"
                  onClick={() => onMonthChange(active ? "all" : m.num)}
                  className={`inline-flex h-7 items-center justify-center rounded-md border px-1 text-[11px] font-bold transition-colors ${
                    active
                      ? "border-rose-700 bg-rose-700 text-white shadow-2xs"
                      : "border-border bg-background text-foreground hover:border-rose-300 hover:bg-rose-50/50"
                  }`}
                >
                  <span className="truncate">{m.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* פס סיכום סינון פעיל */}
        {hasLocalFilters && filtered.length > 0 ? (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-1.5 text-xs">
            <span className="font-bold text-indigo-950">
              סיכום תוצאות הסינון ({num(filtered.length)} הוצאות):
            </span>
            <div className="num flex flex-wrap items-center gap-3 font-extrabold text-indigo-950">
              <span>לפני מע״מ: {money(filteredSummary.net)}</span>
              <span>מע״מ מוכר: {money(filteredSummary.vat)}</span>
              <span className="text-rose-700">סה״כ כולל: {money(filteredSummary.gross)}</span>
            </div>
          </div>
        ) : null}
      </div>

      {/* טבלת יומן ההוצאות */}
      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        {!filtered.length ? (
          <div className="py-10">
            <EmptyState
              icon={TrendingDown}
              title={expenses.length === 0 ? "אין עדיין הוצאות רשומות בתקופה זו" : "לא נמצאו הוצאות לפי הסינון שנבחר"}
              description="תשלומים לקבלני משנה ושכר עובדים נרשמים כאן אוטומטית, וניתן לסרוק חשבונית ישירות מסורק המצלמה או לייבא תדפיס בנק ואשראי."
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  {onOpenImportTab ? (
                    <Button type="button" size="sm" variant="outline" onClick={onOpenImportTab}>
                      <Upload className="size-4" /> ייבוא תדפיס בנק / אשראי
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setEditingExpense(null);
                      setAutoOpenScanner(true);
                      setFormOpen(true);
                    }}
                  >
                    <Camera className="size-4" /> סרוק חשבונית מהמצלמה
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      setEditingExpense(null);
                      setAutoOpenScanner(false);
                      setFormOpen(true);
                    }}
                  >
                    <Plus className="size-4" /> הוצאה חדשה
                  </Button>
                </div>
              }
            />
          </div>
        ) : (
          <>
            {/* דסקטופ */}
            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full min-w-[1150px] border-separate border-spacing-0 text-xs">
                <thead>
                  <tr className="bg-slate-900 text-[11.5px] font-extrabold text-white">
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">תאריך</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">ספק, סוג מסמך ופירוט</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-start">קטגוריה ושיוך</th>
                    <th className="border-b-2 border-slate-800 px-2.5 py-2.5 text-start">לפני מע״מ / מע״מ</th>
                    <th className="border-b-2 border-slate-800 px-2.5 py-2.5 text-start">סה״כ ומצב תשלום</th>
                    <th className="border-b-2 border-slate-800 px-2.5 py-2.5 text-center">חשבונית ובקרה</th>
                    <th className="border-b-2 border-slate-800 px-3 py-2.5 text-center">פעולות</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((e) => {
                    const srcBadge = sourceBadgeMeta(e.source_type);
                    const isProforma = (e.doc_kind ?? "tax_invoice") === "proforma";
                    const isUnpaid = isProforma || e.payment_status !== "paid";
                    const missingDoc = e.requires_invoice && !e.has_invoice_file;

                    return (
                      <tr key={e.id} className="transition-colors hover:bg-muted/35">
                        <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 align-middle">
                          <p className="num font-extrabold text-foreground">{dateShort(e.expense_date)}</p>
                          {e.charge_date && e.charge_date !== e.expense_date ? (
                            <p className="num text-[10px] font-semibold text-muted-foreground">
                              חיוב: {dateShort(e.charge_date)}
                            </p>
                          ) : null}
                        </td>

                        <td className="max-w-[270px] border-b border-border/70 px-3 py-2.5 align-middle">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-extrabold text-foreground">{e.vendor_name}</span>
                            {isProforma ? (
                              <span className="rounded-full border border-purple-300 bg-purple-50 px-2 py-0.2 text-[10px] font-extrabold text-purple-900">
                                חשבון עסקה
                              </span>
                            ) : null}
                            {srcBadge ? (
                              <span
                                className={`rounded-full border px-2 py-0.2 text-[10px] font-extrabold ${srcBadge.className}`}
                              >
                                {srcBadge.label}
                              </span>
                            ) : null}
                          </div>
                          {e.description ? (
                            <p className="mt-0.5 truncate text-[11px] text-muted-foreground" title={e.description}>
                              {e.description}
                            </p>
                          ) : null}
                          {e.invoice_number ? (
                            <p className="num mt-0.5 text-[10px] font-semibold text-slate-600">
                              {isProforma ? "חשבון עסקה מס׳:" : "חשבונית מס׳:"} {e.invoice_number}
                            </p>
                          ) : null}
                        </td>

                        <td className="border-b border-border/70 px-3 py-2.5 align-middle">
                          <div className="flex flex-col items-start gap-1">
                            <span className="font-bold text-foreground">
                              {categoryLabelHe(e.category)}
                              {e.subcategory ? (
                                <span className="font-normal text-muted-foreground"> · {e.subcategory}</span>
                              ) : null}
                            </span>
                            <div className="flex flex-wrap items-center gap-1">
                              {e.vehicle_id && e.vehicle_name ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setVehicleFilter((cur) => (cur === e.vehicle_id ? "all" : e.vehicle_id!))
                                  }
                                  title="לחץ לסינון כל ההוצאות של רכב זה"
                                  className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-extrabold text-slate-800 hover:bg-indigo-100 hover:text-indigo-950"
                                >
                                  <Car className="size-3 text-indigo-700" />
                                  <span>{e.vehicle_name}</span>
                                </button>
                              ) : null}
                              {e.event_id ? (
                                <Link
                                  to="/events/$id"
                                  params={{ id: e.event_id }}
                                  className="inline-flex items-center gap-1 rounded bg-indigo-50 px-1.5 py-0.5 text-[10.5px] font-extrabold text-indigo-900 hover:bg-indigo-100"
                                >
                                  <span>📍 {e.event_venue || e.event_title || "אירוע"}</span>
                                </Link>
                              ) : null}
                            </div>
                          </div>
                        </td>

                        <td className="whitespace-nowrap border-b border-border/70 px-2.5 py-2.5 align-middle">
                          <p className="num font-bold text-foreground">{money(e.amount_net)}</p>
                          {e.vat_mode === "exempt" || e.vat_amount === 0 ? (
                            <p className="text-[10px] font-semibold text-muted-foreground">0% ללא מע״מ</p>
                          ) : isProforma ? (
                            <p
                              className="num text-[10px] font-bold text-purple-700"
                              title="בחשבון עסקה המע״מ יוכר לקיזוז רק לאחר קבלת חשבונית מס"
                            >
                              מע״מ עתידי: {money(e.vat_amount)}
                            </p>
                          ) : (
                            <p className="num text-[10.5px] font-bold text-emerald-700">
                              מע״מ: {money(e.vat_amount)}
                            </p>
                          )}
                        </td>

                        <td className="whitespace-nowrap border-b border-border/70 px-2.5 py-2.5 align-middle">
                          <p className="num text-xs font-black text-rose-700">{money(e.amount_gross)}</p>
                          <div className="mt-0.5 flex flex-col items-start gap-0.5">
                            <button
                              type="button"
                              disabled={
                                Boolean(e.subcontractor_assignment_id) ||
                                togglingId === `${e.id}:pay_status`
                              }
                              onClick={() => void toggleTaxInvoicePaidStatus(e)}
                              title={
                                isProforma
                                  ? "חשבון עסקה פתוח — לחץ לעריכה ולהמרה לחשבונית מס כשתיקלט"
                                  : "לחץ להחלפה בין ״שולם (ללא קיזוז ספק)״ לבין ״טרם שולם (פתוח לקיזוז ספק)״"
                              }
                              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.2 text-[10px] font-extrabold transition-colors ${
                                isProforma
                                  ? "border-purple-300 bg-purple-50 text-purple-900 hover:bg-purple-100"
                                  : isUnpaid
                                    ? "border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100"
                                    : "border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                              }`}
                            >
                              {isProforma ? (
                                <>
                                  <Clock className="size-2.5" /> טרם שולם · עסקה
                                </>
                              ) : isUnpaid ? (
                                <>
                                  <Clock className="size-2.5" /> טרם שולם · לקיזוז
                                </>
                              ) : (
                                <>
                                  <CheckCircle2 className="size-2.5" /> שולם ·{" "}
                                  {PAYMENT_METHOD_LABELS[e.payment_method] ?? e.payment_method}
                                  {e.payment_ref ? ` (${e.payment_ref})` : ""}
                                </>
                              )}
                            </button>
                          </div>
                        </td>

                        <td className="whitespace-nowrap border-b border-border/70 px-2.5 py-2.5 text-center align-middle">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setFilesModalTarget(e)}
                              className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[10.5px] font-extrabold transition-colors ${
                                e.has_invoice_file
                                  ? isProforma
                                    ? "border-purple-300 bg-purple-50 text-purple-900 hover:bg-purple-100"
                                    : "border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                                  : missingDoc
                                    ? "border-rose-300 bg-rose-50 text-rose-900 hover:bg-rose-100"
                                    : "border-border bg-muted/40 text-muted-foreground hover:bg-muted"
                              }`}
                              title={
                                e.has_invoice_file
                                  ? "צפה בקובץ המצורף"
                                  : "העלה או סרוק מסמך חשבונית"
                              }
                            >
                              {e.has_invoice_file ? (
                                <>
                                  <Eye className="size-3" />
                                  <span>
                                    {isProforma ? "עסקה" : "חשבונית"} ({e.files_count || 1})
                                  </span>
                                </>
                              ) : missingDoc ? (
                                <>
                                  <Upload className="size-3 text-rose-700" />
                                  <span>העלה מסמך</span>
                                </>
                              ) : (
                                <>
                                  <Paperclip className="size-3" />
                                  <span>פטור</span>
                                </>
                              )}
                            </button>

                            <button
                              type="button"
                              disabled={togglingId === `${e.id}:bank_reconciled`}
                              onClick={() => void toggleQuickFlag(e, "bank_reconciled")}
                              title="סימון התאמה לתדפיס הבנק / האשראי"
                              className={`inline-flex h-7 items-center rounded-md border px-1.5 text-[10px] font-extrabold transition-colors ${
                                e.bank_reconciled
                                  ? "border-sky-300 bg-sky-50 text-sky-900"
                                  : "border-border bg-background text-muted-foreground hover:bg-muted"
                              }`}
                            >
                              {e.bank_reconciled ? "✓ בנק" : "בנק"}
                            </button>

                            <button
                              type="button"
                              disabled={togglingId === `${e.id}:sent_to_cpa`}
                              onClick={() => void toggleQuickFlag(e, "sent_to_cpa")}
                              title="סימון הועבר לרואה חשבון"
                              className={`inline-flex h-7 items-center rounded-md border px-1.5 text-[10px] font-extrabold transition-colors ${
                                e.sent_to_cpa
                                  ? "border-indigo-300 bg-indigo-50 text-indigo-900"
                                  : "border-border bg-background text-muted-foreground hover:bg-muted"
                              }`}
                            >
                              {e.sent_to_cpa ? "✓ רו״ח" : "רו״ח"}
                            </button>
                          </div>
                        </td>

                        <td className="whitespace-nowrap border-b border-border/70 px-3 py-2.5 text-center align-middle">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingExpense(e);
                                setAutoOpenScanner(false);
                                setFormOpen(true);
                              }}
                              title="עריכת פרטי ההוצאה וסוג המסמך"
                              className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                            >
                              <Pencil className="size-3.5" />
                            </button>
                            {e.subcontractor_assignment_id ? (
                              onNavigateSubcontractors ? (
                                <button
                                  type="button"
                                  onClick={onNavigateSubcontractors}
                                  title="מקושר לתשלום קבלן משנה — לחץ למעבר ללשונית קבלני משנה"
                                  className="rounded-md p-1.5 text-indigo-700 hover:bg-indigo-50"
                                >
                                  <ExternalLink className="size-3.5" />
                                </button>
                              ) : null
                            ) : (
                              <button
                                type="button"
                                onClick={() => setDeletingExpense(e)}
                                title="מחיקת הוצאה"
                                className="rounded-md p-1.5 text-muted-foreground hover:bg-red-50 hover:text-red-700"
                              >
                                <Trash2 className="size-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* מובייל וטאבלט */}
            <div className="divide-y divide-border/70 lg:hidden">
              {filtered.map((e) => {
                const srcBadge = sourceBadgeMeta(e.source_type);
                const isProforma = (e.doc_kind ?? "tax_invoice") === "proforma";
                const isUnpaid = isProforma || e.payment_status !== "paid";
                const missingDoc = e.requires_invoice && !e.has_invoice_file;

                return (
                  <div key={e.id} className="space-y-2 p-3 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="num rounded bg-slate-100 px-1.5 py-0.5 font-extrabold text-slate-900">
                            {dateShort(e.expense_date)}
                          </span>
                          <span className="font-black text-foreground">{e.vendor_name}</span>
                          {isProforma ? (
                            <span className="rounded-full border border-purple-300 bg-purple-50 px-2 py-0.2 text-[10px] font-extrabold text-purple-900">
                              חשבון עסקה
                            </span>
                          ) : null}
                          {srcBadge ? (
                            <span className={`rounded-full border px-2 py-0.2 text-[10px] font-bold ${srcBadge.className}`}>
                              {srcBadge.label}
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-1 font-semibold text-muted-foreground">
                          {categoryLabelHe(e.category)}
                          {e.subcategory ? ` · ${e.subcategory}` : ""}
                        </p>
                        {e.description ? <p className="mt-0.5 text-foreground/90">{e.description}</p> : null}
                      </div>

                      <div className="shrink-0 text-end">
                        <p className="num text-sm font-black text-rose-700">{money(e.amount_gross)}</p>
                        <span
                          className={`mt-0.5 inline-block rounded-full border px-2 py-0.2 text-[10px] font-extrabold ${
                            isProforma
                              ? "border-purple-300 bg-purple-50 text-purple-900"
                              : isUnpaid
                                ? "border-amber-300 bg-amber-50 text-amber-950"
                                : "border-emerald-300 bg-emerald-50 text-emerald-900"
                          }`}
                        >
                          {isProforma ? "עסקה · טרם שולם" : isUnpaid ? "טרם שולם · לקיזוז" : "שולם"}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setFilesModalTarget(e)}
                          className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-bold ${
                            e.has_invoice_file
                              ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                              : missingDoc
                                ? "border-rose-300 bg-rose-50 text-rose-900"
                                : "border-border bg-muted/40 text-muted-foreground"
                          }`}
                        >
                          {e.has_invoice_file ? "צפה במסמך" : missingDoc ? "העלה מסמך" : "ללא מסמך"}
                        </button>
                        {e.vehicle_name ? (
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-[10.5px] font-bold">
                            🚛 {e.vehicle_name}
                          </span>
                        ) : null}
                      </div>

                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 px-2 text-[11px]"
                          onClick={() => {
                            setEditingExpense(e);
                            setAutoOpenScanner(false);
                            setFormOpen(true);
                          }}
                        >
                          <Pencil className="size-3" /> ערוך
                        </Button>
                        {!e.subcontractor_assignment_id ? (
                          <button
                            type="button"
                            onClick={() => setDeletingExpense(e)}
                            className="rounded p-1.5 text-muted-foreground hover:bg-red-50 hover:text-red-700"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* חלון הוספת / עריכת הוצאה */}
      <ExpenseFormDialog
        open={formOpen}
        onOpenChange={(v) => {
          setFormOpen(v);
          if (!v) setAutoOpenScanner(false);
        }}
        initialScannerOpen={autoOpenScanner}
        expense={editingExpense}
        vehicles={vehicles}
        events={events}
        crewMembers={crewMembers}
        onSaved={() => {
          notifyDataChanged("finance");
          onRefresh();
        }}
      />

      {/* חלון צפייה והעלאת/צילום קובץ חשבונית */}
      <ExpenseFilesDialog
        expense={filesModalTarget}
        onOpenChange={(v) => {
          if (!v) setFilesModalTarget(null);
        }}
        onUpdated={onRefresh}
      />

      <ConfirmDialog
        open={Boolean(deletingExpense)}
        onOpenChange={(v) => {
          if (!v) setDeletingExpense(null);
        }}
        title="למחוק את שורת ההוצאה?"
        description={
          deletingExpense
            ? `${deletingExpense.vendor_name} · ${money(deletingExpense.amount_gross)}`
            : ""
        }
        confirmLabel="מחק הוצאה"
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}

type SettlementPresetKey = "paid_tax_invoice" | "pending_tax_invoice" | "proforma";

function ExpenseFormDialog({
  open,
  onOpenChange,
  initialScannerOpen = false,
  expense,
  vehicles,
  events,
  crewMembers,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  initialScannerOpen?: boolean;
  expense: AccountingExpenseRow | null;
  vehicles: AccountingVehicleOption[];
  events: EventRow[];
  crewMembers: CrewMember[];
  onSaved: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [docKind, setDocKind] = useState<ExpenseDocKind>("tax_invoice");
  const [vendorName, setVendorName] = useState("");
  const [vendorTaxId, setVendorTaxId] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [expenseDate, setExpenseDate] = useState(todayISO());
  const [chargeDate, setChargeDate] = useState(todayISO());
  const [category, setCategory] = useState("warehouse_office");
  const [subcategory, setSubcategory] = useState("");
  const [costGroup, setCostGroup] = useState<ExpenseCostGroup>("overhead");
  const [description, setDescription] = useState("");

  const [inputMode, setInputMode] = useState<"gross" | "net">("gross");
  const [amountInput, setAmountInput] = useState("");
  const [vatMode, setVatMode] = useState<ExpenseVatMode>("standard");
  const [vatRate, setVatRate] = useState("18");
  const [customVatAmount, setCustomVatAmount] = useState("");

  const [paymentMethod, setPaymentMethod] = useState<ExpensePaymentMethod>("credit_card");
  const [paymentRef, setPaymentRef] = useState("");
  const [paymentStatus, setPaymentStatus] = useState<ExpensePaymentStatus>("paid");

  const [eventId, setEventId] = useState("");
  const [vehicleId, setVehicleId] = useState("");
  const [crewMemberId, setCrewMemberId] = useState("");

  const [requiresInvoice, setRequiresInvoice] = useState(true);
  const [bankReconciled, setBankReconciled] = useState(false);
  const [sentToCpa, setSentToCpa] = useState(false);
  const [notes, setNotes] = useState("");

  const [pendingFile, setPendingFile] = useState<{
    file_name: string;
    mime: string;
    data_url: string;
  } | null>(null);
  const [cachedAiImages, setCachedAiImages] = useState<string[]>([]);
  const [cachedDocText, setCachedDocText] = useState("");
  const [scannerOpen, setScannerOpen] = useState(false);
  const [fileBusy, setFileBusy] = useState(false);
  const [aiParsing, setAiParsing] = useState(false);
  const [aiFilled, setAiFilled] = useState(false);
  const [aiWarning, setAiWarning] = useState<string | null>(null);
  const [lastExtracted, setLastExtracted] = useState<ParsedInvoiceFields | null>(null);
  const [duplicateNotice, setDuplicateNotice] = useState<DuplicateExpenseNotice | null>(null);
  const [showDocPreview, setShowDocPreview] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setScannerOpen(false);
      return;
    }
    setError(null);
    setPendingFile(null);
    setCachedAiImages([]);
    setCachedDocText("");
    setScannerOpen(Boolean(initialScannerOpen));
    setAiParsing(false);
    setAiFilled(false);
    setAiWarning(null);
    setLastExtracted(null);
    setDuplicateNotice(null);
    setShowDocPreview(false);
    setDragActive(false);

    if (expense) {
      setDocKind(expense.doc_kind === "proforma" ? "proforma" : "tax_invoice");
      setVendorName(expense.vendor_name);
      setVendorTaxId(expense.vendor_tax_id ?? "");
      setInvoiceNumber(expense.invoice_number ?? "");
      setExpenseDate(expense.expense_date || todayISO());
      setChargeDate(expense.charge_date || expense.expense_date || todayISO());
      setCategory(expense.category || "general");
      setSubcategory(expense.subcategory ?? "");
      setCostGroup(expense.cost_group || "overhead");
      setDescription(expense.description ?? "");
      setInputMode("gross");
      setAmountInput(String(expense.amount_gross || ""));
      setVatMode(expense.vat_mode || "standard");
      setVatRate(String(expense.vat_rate || 18));
      setCustomVatAmount(String(expense.vat_amount || ""));
      setPaymentMethod(expense.payment_method || "bank_transfer");
      setPaymentRef(expense.payment_ref ?? "");
      setPaymentStatus(
        expense.doc_kind === "proforma"
          ? "pending"
          : expense.payment_status || "paid",
      );
      setEventId(expense.event_id ?? "");
      setVehicleId(expense.vehicle_id ?? "");
      setCrewMemberId(expense.crew_member_id ?? "");
      setRequiresInvoice(expense.requires_invoice);
      setBankReconciled(expense.bank_reconciled);
      setSentToCpa(expense.sent_to_cpa);
      setNotes(expense.notes ?? "");
    } else {
      const today = todayISO();
      setDocKind("tax_invoice");
      setVendorName("");
      setVendorTaxId("");
      setInvoiceNumber("");
      setExpenseDate(today);
      setChargeDate(today);
      setCategory("warehouse_office");
      setSubcategory("מתכלים למחסן (גאפה, כבלים, מחברים)");
      setCostGroup("overhead");
      setDescription("");
      setInputMode("gross");
      setAmountInput("");
      setVatMode("standard");
      setVatRate("18");
      setCustomVatAmount("");
      setPaymentMethod("credit_card");
      setPaymentRef("");
      setPaymentStatus("paid");
      setEventId("");
      setVehicleId("");
      setCrewMemberId("");
      setRequiresInvoice(true);
      setBankReconciled(false);
      setSentToCpa(false);
      setNotes("");
    }
  }, [open, expense, initialScannerOpen]);

  const activePreset: SettlementPresetKey =
    docKind === "proforma"
      ? "proforma"
      : paymentStatus === "paid"
        ? "paid_tax_invoice"
        : "pending_tax_invoice";

  function selectSettlementPreset(preset: SettlementPresetKey) {
    if (preset === "paid_tax_invoice") {
      setDocKind("tax_invoice");
      setPaymentStatus("paid");
      if (paymentMethod === "offset") setPaymentMethod("credit_card");
      return;
    }
    if (preset === "pending_tax_invoice") {
      setDocKind("tax_invoice");
      setPaymentStatus("pending");
      if (paymentMethod === "credit_card" && !paymentRef.trim()) {
        setPaymentMethod("offset");
      }
      return;
    }
    // proforma
    setDocKind("proforma");
    setPaymentStatus("pending");
    setRequiresInvoice(true);
    if (paymentMethod === "credit_card" && !paymentRef.trim()) {
      setPaymentMethod("offset");
    }
  }

  const currentCatDef = useMemo(
    () => EXPENSE_CATEGORIES_TREE.find((c) => c.key === category) ?? EXPENSE_CATEGORIES_TREE[0],
    [category],
  );

  function handleCategoryChange(nextCatKey: string) {
    setCategory(nextCatKey);
    const def = EXPENSE_CATEGORIES_TREE.find((c) => c.key === nextCatKey);
    if (!def) return;
    const firstSub = def.subcategories[0] ?? "";
    setSubcategory(firstSub);
    setCostGroup(def.defaultCostGroup);
    const isExempt = def.defaultVatMode === "exempt" || EXEMPT_SUBCATEGORIES.has(firstSub);
    setVatMode(isExempt ? "exempt" : "standard");
    if (!isExempt && Number(vatRate) <= 0) setVatRate("18");
    setRequiresInvoice(docKind === "proforma" ? true : !isExempt);
  }

  function handleSubcategoryChange(nextSub: string) {
    setSubcategory(nextSub);
    if (EXEMPT_SUBCATEGORIES.has(nextSub)) {
      setVatMode("exempt");
      setRequiresInvoice(docKind === "proforma");
    } else if (currentCatDef.defaultVatMode === "standard" && vatMode === "exempt") {
      setVatMode("standard");
      if (Number(vatRate) <= 0) setVatRate("18");
      setRequiresInvoice(true);
    }
  }

  const previewAmounts = useMemo(() => {
    const val = Math.max(0, Number(amountInput) || 0);
    const rate = Math.max(0, Number(vatRate) || 18);
    if (vatMode === "exempt" || rate === 0) {
      return { net: val, vat: 0, gross: val };
    }
    if (vatMode === "custom") {
      const vat = Math.min(val, Math.max(0, Number(customVatAmount) || 0));
      return { net: Math.round((val - vat) * 100) / 100, vat, gross: val };
    }
    if (inputMode === "net") {
      const gross = Math.round(val * (1 + rate / 100) * 100) / 100;
      return { net: val, vat: Math.round((gross - val) * 100) / 100, gross };
    }
    const net = Math.round((val / (1 + rate / 100)) * 100) / 100;
    return { net, vat: Math.round((val - net) * 100) / 100, gross: val };
  }, [amountInput, inputMode, vatMode, vatRate, customVatAmount]);

  function applyExtractedFields(ext: ParsedInvoiceFields, overwriteAll: boolean) {
    const shouldReplace = !expense || overwriteAll;
    const nextDocKind: ExpenseDocKind = ext.doc_kind === "proforma" ? "proforma" : "tax_invoice";
    const nextPayStatus: ExpensePaymentStatus =
      nextDocKind === "proforma"
        ? "pending"
        : ext.payment_status === "pending"
          ? "pending"
          : "paid";

    if (shouldReplace) {
      setDocKind(nextDocKind);
      setPaymentStatus(nextPayStatus);
      setVendorName(ext.vendor_name || "");
      setVendorTaxId(ext.vendor_tax_id || "");
      setInvoiceNumber(ext.invoice_number || "");
      if (ext.expense_date) {
        setExpenseDate(ext.expense_date);
        setChargeDate(ext.charge_date || ext.expense_date);
      }
      if (ext.category) {
        const validCat = EXPENSE_CATEGORIES_TREE.find((c) => c.key === ext.category);
        if (validCat) {
          setCategory(validCat.key);
          setSubcategory(ext.subcategory || validCat.subcategories[0] || "");
        }
      }
      if (ext.cost_group) {
        setCostGroup(ext.cost_group);
      }
      if (typeof ext.amount_gross === "number" && ext.amount_gross > 0) {
        setInputMode("gross");
        setAmountInput(String(ext.amount_gross));
      } else {
        setAmountInput("");
      }
      if (ext.vat_mode) {
        setVatMode(ext.vat_mode);
        const nextRate =
          ext.vat_mode === "exempt" ? 0 : Number(ext.vat_rate) > 0 ? Number(ext.vat_rate) : 18;
        setVatRate(String(nextRate));
        setCustomVatAmount(
          ext.vat_mode === "custom" && typeof ext.vat_amount === "number"
            ? String(ext.vat_amount)
            : "",
        );
      }
      if (ext.payment_method) {
        setPaymentMethod(ext.payment_method);
      } else if (nextPayStatus === "pending") {
        setPaymentMethod("offset");
      }
      setPaymentRef(ext.payment_ref || "");
      setVehicleId(ext.vehicle_id || "");
      if (typeof ext.requires_invoice === "boolean") {
        setRequiresInvoice(nextDocKind === "proforma" ? true : ext.requires_invoice);
      }
      setDescription(ext.description || "");
      return;
    }

    if (ext.vendor_name && !vendorName.trim()) setVendorName(ext.vendor_name);
    if (ext.vendor_tax_id && !vendorTaxId.trim()) setVendorTaxId(ext.vendor_tax_id);
    if (ext.invoice_number && !invoiceNumber.trim()) setInvoiceNumber(ext.invoice_number);
    if (typeof ext.amount_gross === "number" && ext.amount_gross > 0 && !(Number(amountInput) > 0)) {
      setInputMode("gross");
      setAmountInput(String(ext.amount_gross));
    }
    if (ext.payment_ref && !paymentRef.trim()) setPaymentRef(ext.payment_ref);
    if (ext.vehicle_id && !vehicleId) setVehicleId(ext.vehicle_id);
    if (ext.description && !description.trim()) setDescription(ext.description);
  }

  async function runSmartExtract(
    preparedFile: { file_name: string; mime: string; data_url: string },
    aiImages: string[],
    docText: string,
    forceOverwriteAll: boolean,
  ) {
    setAiParsing(true);
    setAiWarning(null);
    setDuplicateNotice(null);

    try {
      const sendRawDataUrl =
        aiImages.length === 0 &&
        (preparedFile.mime === "application/pdf" || preparedFile.mime.startsWith("image/"));

      const res = await authedExpensesFetch("/api/accounting/expenses/parse-invoice", {
        method: "POST",
        body: JSON.stringify({
          file_name: preparedFile.file_name,
          mime: preparedFile.mime,
          ...(aiImages.length > 0 ? { ai_images: aiImages } : {}),
          ...(sendRawDataUrl ? { data_url: preparedFile.data_url } : {}),
          extracted_text: docText,
        }),
      });
      const data = await res.json().catch(() => null);

      if (!res.ok || !data?.ok || !data?.extracted) {
        setAiWarning(data?.message || "הקובץ צורף, אך לא הצלחנו לחלץ ממנו שדות אוטומטית");
        return;
      }

      const ext = data.extracted as ParsedInvoiceFields;
      setLastExtracted(ext);
      setAiFilled(Boolean(data.ai_used));
      if (data.warning) {
        setAiWarning(String(data.warning));
      }

      if (data.duplicate_expense && data.duplicate_expense.id !== expense?.id) {
        setDuplicateNotice(data.duplicate_expense as DuplicateExpenseNotice);
      }

      applyExtractedFields(ext, forceOverwriteAll);

      const detectedDocLabel =
        ext.doc_kind === "proforma"
          ? "חשבון עסקה (טרם שולם)"
          : ext.payment_status === "pending"
            ? "חשבונית מס (טרם שולם)"
            : "חשבונית מס (שולם)";

      const summaryParts = [
        detectedDocLabel,
        ext.vendor_name || null,
        typeof ext.amount_gross === "number" && ext.amount_gross > 0 ? money(ext.amount_gross) : null,
      ].filter(Boolean);

      toast.success(`פוענח אוטומטית: ${summaryParts.join(" · ")}`);
    } catch {
      setAiWarning("הקובץ צורף בהצלחה — שגיאת תקשורת בפענוח האוטומטי");
    } finally {
      setAiParsing(false);
    }
  }

  async function processPickedFile(file: File) {
    setScannerOpen(false);
    setFileBusy(true);
    const prepared = await prepareExpenseFilePayload(file);
    if ("error" in prepared) {
      setFileBusy(false);
      toast.error(prepared.error);
      return;
    }

    const { aiImages, extractedText } = await extractUniversalContentForAi(file, prepared);
    setFileBusy(false);

    setPendingFile(prepared);
    setCachedAiImages(aiImages);
    setCachedDocText(extractedText);
    await runSmartExtract(prepared, aiImages, extractedText, !expense);
  }

  async function handleScannerCaptured(result: {
    file: { file_name: string; mime: string; data_url: string };
    aiImages: string[];
  }) {
    setScannerOpen(false);
    setPendingFile(result.file);
    setCachedAiImages(result.aiImages);
    setCachedDocText("");
    await runSmartExtract(result.file, result.aiImages, "", !expense);
  }

  async function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await processPickedFile(file);
  }

  function handleDropFile(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (fileBusy || aiParsing || busy) return;
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    void processPickedFile(file);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!vendorName.trim()) {
      setError("נא להזין שם ספק / מוטב");
      return;
    }
    if (previewAmounts.gross <= 0) {
      setError("נא להזין סכום הוצאה גדול מאפס");
      return;
    }

    const finalPaymentStatus: ExpensePaymentStatus =
      docKind === "proforma" ? "pending" : paymentStatus;

    setBusy(true);
    const url = expense ? `/api/accounting/expenses/${expense.id}` : "/api/accounting/expenses";
    const res = await authedExpensesFetch(url, {
      method: expense ? "PATCH" : "POST",
      body: JSON.stringify({
        doc_kind: docKind,
        vendor_name: vendorName.trim(),
        vendor_tax_id: vendorTaxId.trim(),
        invoice_number: invoiceNumber.trim(),
        expense_date: expenseDate,
        charge_date: chargeDate || expenseDate,
        cost_group: eventId && costGroup === "overhead" ? "event_direct" : costGroup,
        category,
        subcategory: subcategory.trim(),
        description: description.trim(),
        input_mode: vatMode === "custom" ? "gross" : inputMode,
        amount_gross: previewAmounts.gross,
        amount_net: previewAmounts.net,
        vat_mode: vatMode,
        vat_rate: vatMode === "exempt" ? 0 : Number(vatRate) || 18,
        vat_amount: previewAmounts.vat,
        payment_method: paymentMethod,
        payment_ref: paymentRef.trim(),
        payment_status: finalPaymentStatus,
        event_id: eventId || null,
        vehicle_id: vehicleId || null,
        crew_member_id: crewMemberId || null,
        requires_invoice: docKind === "proforma" ? true : requiresInvoice,
        bank_reconciled: bankReconciled,
        sent_to_cpa: sentToCpa,
        notes: notes.trim(),
        ...(!expense && aiFilled ? { source_type: "ai_scan" } : {}),
        ...(pendingFile ? { file: pendingFile } : {}),
      }),
    });
    const data = await res.json().catch(() => null);
    setBusy(false);

    if (!res.ok || !data?.ok) {
      setError(data?.message || "לא הצלחנו לשמור את ההוצאה");
      return;
    }

    toast.success(
      expense
        ? "ההוצאה ומצב התשלום עודכנו"
        : docKind === "proforma"
          ? "חשבון העסקה נשמר כפתוח לתשלום / קיזוז"
          : finalPaymentStatus === "pending"
            ? "החשבונית נשמרה כפתוחה לתשלום / קיזוז"
            : "ההוצאה נשמרה כמשולמת",
    );
    onSaved();
    onOpenChange(false);
  }

  const sortedEvents = useMemo(
    () => [...events].sort((a, b) => String(b.event_date || "").localeCompare(String(a.event_date || ""))),
    [events],
  );

  const isScanning = fileBusy || aiParsing;

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!busy && !isScanning) onOpenChange(v);
      }}
      title={expense ? "עריכת הוצאה ומצב תשלום" : "רישום הוצאה חדשה"}
      description="הבחנה אוטומטית בין חשבונית ששולמה באשראי/בנק לבין חשבון עסקה או חשבונית שטרם שולמו (לקיזוז ספקים)"
      size="lg"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy || isScanning}>
            ביטול
          </Button>
          <Button
            type="submit"
            form="accounting-expense-form"
            className="bg-rose-700 text-white hover:bg-rose-800"
            disabled={busy || isScanning}
          >
            {busy ? "שומר…" : expense ? "שמירת שינויים" : "שמור הוצאה"}
          </Button>
        </div>
      }
    >
      <form
        id="accounting-expense-form"
        onSubmit={handleSave}
        className="max-h-[76vh] space-y-3.5 overflow-y-auto pe-1"
      >
        <input
          ref={fileInputRef}
          type="file"
          accept={ALL_DOCUMENT_ACCEPT}
          onChange={onPickFile}
          className="hidden"
        />

        {/* סורק מצלמה חי או תיבה חכמה להעלאת קובץ */}
        {scannerOpen ? (
          <InlineCameraScanner
            onCaptured={(res) => void handleScannerCaptured(res)}
            onClose={() => setScannerOpen(false)}
            submitLabel="צלם ופענח חשבונית ב-AI"
          />
        ) : (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (!dragActive) setDragActive(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setDragActive(false);
            }}
            onDrop={handleDropFile}
            className={`rounded-xl border-2 p-3 transition-all ${
              dragActive
                ? "border-indigo-600 bg-indigo-50"
                : pendingFile
                  ? "border-emerald-300 bg-emerald-50/70"
                  : "border-dashed border-indigo-300 bg-indigo-50/45 hover:border-indigo-400"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                {isScanning ? (
                  <div className="flex items-center gap-2 text-xs font-extrabold text-indigo-950">
                    <Loader2 className="size-4 shrink-0 animate-spin text-indigo-700" />
                    <span>
                      {fileBusy
                        ? "מעבד את עמודי המסמך לקריאה חכמה…"
                        : "מפענח מסמך ב-AI — מזהה אם מדובר בחשבונית ששולמה או בחשבון עסקה פתוח…"}
                    </span>
                  </div>
                ) : pendingFile ? (
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs font-extrabold text-emerald-950">
                      <CheckCircle2 className="size-4 shrink-0 text-emerald-600" />
                      <span className="truncate">{pendingFile.file_name}</span>
                      {aiFilled ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-200/80 px-2 py-0.5 text-[10px] font-black text-emerald-950">
                          <Sparkles className="size-2.5" /> פוענח אוטומטית ב-AI
                        </span>
                      ) : null}
                    </div>
                    <p className="text-[11px] font-medium text-emerald-900/80">
                      בדוק שסוג המסמך ומצב התשלום מתחת תואמים ולחץ ״שמור הוצאה״
                    </p>
                  </div>
                ) : (
                  <div className="space-y-0.5">
                    <p className="flex items-center gap-1.5 text-xs font-extrabold text-indigo-950">
                      <Sparkles className="size-4 shrink-0 text-indigo-700" />
                      <span>קליטת מסמך חכמה — מסורק מצלמה או מכל קובץ (PDF, תמונה, Excel, Word)</span>
                    </p>
                    <p className="text-[11px] font-medium text-muted-foreground">
                      מזהה אוטומטית חשבונית מס ששולמה באשראי מול חשבון עסקה / חשבונית שטרם שולמו
                    </p>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {pendingFile ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 bg-white px-2.5 text-xs font-bold"
                      onClick={() => setShowDocPreview((v) => !v)}
                    >
                      {showDocPreview ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                      {showDocPreview ? "הסתר מסמך" : "הצג מסמך"}
                    </Button>

                    {expense && lastExtracted ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 bg-white px-2.5 text-xs font-bold text-indigo-900"
                        onClick={() => {
                          applyExtractedFields(lastExtracted, true);
                          toast.success("כל שדות הטופס עודכנו לפי נתוני המסמך");
                        }}
                      >
                        <RefreshCw className="size-3.5" /> החל סכום וסטטוס מהמסמך
                      </Button>
                    ) : null}
                  </>
                ) : null}

                <Button
                  type="button"
                  size="sm"
                  disabled={isScanning}
                  onClick={() => setScannerOpen(true)}
                  className="h-8 bg-emerald-700 px-3 text-xs font-extrabold text-white hover:bg-emerald-800"
                >
                  <Camera className="size-3.5" />
                  {pendingFile ? "צלם מחדש" : "📸 צלם מסורק המצלמה"}
                </Button>

                <Button
                  type="button"
                  size="sm"
                  disabled={isScanning}
                  onClick={() => fileInputRef.current?.click()}
                  className="h-8 bg-indigo-700 px-3 text-xs font-extrabold text-white hover:bg-indigo-800"
                >
                  {isScanning ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="size-3.5" />
                  )}
                  {pendingFile ? "החלף קובץ" : "צרף קובץ מהמחשב"}
                </Button>
              </div>
            </div>

            {aiWarning ? (
              <p className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-bold text-amber-950">
                ⚠️ {aiWarning}
              </p>
            ) : null}

            {duplicateNotice ? (
              <p className="mt-2 rounded-lg border border-rose-300 bg-rose-50 px-2.5 py-1.5 text-[11px] font-extrabold text-rose-900">
                ⚠️ שימו לב: מסמך מס׳ {duplicateNotice.invoice_number} כבר קיים ביומן ({duplicateNotice.vendor_name} ·{" "}
                {dateShort(duplicateNotice.expense_date)} · {money(duplicateNotice.amount_gross)})
              </p>
            ) : null}

            {pendingFile && showDocPreview ? (
              <div className="mt-3 max-h-80 overflow-y-auto rounded-lg border border-border bg-white p-2">
                {cachedAiImages.length > 0 ? (
                  <div className="space-y-2">
                    {cachedAiImages.map((imgSrc, idx) => (
                      <img
                        key={idx}
                        src={imgSrc}
                        alt={`${pendingFile.file_name} - עמוד ${idx + 1}`}
                        className="mx-auto max-w-full rounded border border-border/60 object-contain"
                      />
                    ))}
                  </div>
                ) : pendingFile.mime.includes("pdf") ? (
                  <iframe
                    src={pendingFile.data_url}
                    title={pendingFile.file_name}
                    className="h-72 w-full rounded border border-border"
                  />
                ) : pendingFile.mime.startsWith("image/") ? (
                  <img
                    src={pendingFile.data_url}
                    alt={pendingFile.file_name}
                    className="mx-auto max-h-72 w-auto rounded object-contain"
                  />
                ) : (
                  <pre className="whitespace-pre-wrap text-[11px] leading-relaxed text-slate-800">
                    {cachedDocText || pendingFile.file_name}
                  </pre>
                )}
              </div>
            ) : null}
          </div>
        )}

        {/* בורר ברור בן 3 מצבים: שולם מול חשבונית פתוחה מול חשבון עסקה */}
        <div className="rounded-xl border border-slate-200 bg-slate-50/90 p-2.5">
          <p className="mb-2 text-[11px] font-black text-slate-800">
            סוג המסמך ומצב התשלום (משפיע ישירות על קיזוז בכרטסת התחשבנות ספקים):
          </p>
          <div className="grid gap-2 sm:grid-cols-3">
            <button
              type="button"
              onClick={() => selectSettlementPreset("paid_tax_invoice")}
              className={`flex flex-col items-start rounded-lg border p-2.5 text-start transition-all ${
                activePreset === "paid_tax_invoice"
                  ? "border-emerald-600 bg-emerald-50 ring-2 ring-emerald-500/25"
                  : "border-border bg-white hover:border-emerald-300"
              }`}
            >
              <span className="inline-flex items-center gap-1.5 text-xs font-black text-emerald-950">
                <CheckCircle2 className="size-3.5 text-emerald-600" />
                חשבונית מס / קבלה — שולם
              </span>
              <span className="mt-0.5 text-[10.5px] font-semibold text-muted-foreground">
                שולם באשראי / העברה / צ׳ק — <strong>לא מקזז</strong> חוב בהתחשבנות ספקים
              </span>
            </button>

            <button
              type="button"
              onClick={() => selectSettlementPreset("pending_tax_invoice")}
              className={`flex flex-col items-start rounded-lg border p-2.5 text-start transition-all ${
                activePreset === "pending_tax_invoice"
                  ? "border-amber-500 bg-amber-50 ring-2 ring-amber-500/25"
                  : "border-border bg-white hover:border-amber-300"
              }`}
            >
              <span className="inline-flex items-center gap-1.5 text-xs font-black text-amber-950">
                <Clock className="size-3.5 text-amber-600" />
                חשבונית מס — טרם שולם
              </span>
              <span className="mt-0.5 text-[10.5px] font-semibold text-muted-foreground">
                פתוח לתשלום שוטף או <strong>לקיזוז אוטומטי</strong> בהתחשבנות ספקים
              </span>
            </button>

            <button
              type="button"
              onClick={() => selectSettlementPreset("proforma")}
              className={`flex flex-col items-start rounded-lg border p-2.5 text-start transition-all ${
                activePreset === "proforma"
                  ? "border-purple-600 bg-purple-50 ring-2 ring-purple-500/25"
                  : "border-border bg-white hover:border-purple-300"
              }`}
            >
              <span className="inline-flex items-center gap-1.5 text-xs font-black text-purple-950">
                <FileText className="size-3.5 text-purple-600" />
                חשבון עסקה — טרם שולם
              </span>
              <span className="mt-0.5 text-[10.5px] font-semibold text-muted-foreground">
                <strong>מקזז</strong> חוב בהתחשבנות ספקים · המע״מ יוכר רק כשתתקבל חשבונית מס
              </span>
            </button>
          </div>
        </div>

        {/* שורה 1: ספק, אסמכתא וח.פ. */}
        <div className="grid gap-3 sm:grid-cols-4">
          <div className="sm:col-span-2">
            <Field label="שם ספק / בית עסק *" htmlFor="ex-vendor">
              <Input
                id="ex-vendor"
                value={vendorName}
                onChange={(e) => setVendorName(e.target.value)}
                placeholder="לדוגמה: אבי אוליאל / סונול / גבריאל-טק"
                className="h-10 font-semibold"
              />
            </Field>
          </div>
          <Field
            label={docKind === "proforma" ? "מס׳ חשבון עסקה / תעודה" : "מס׳ חשבונית / אסמכתא"}
            htmlFor="ex-inv"
          >
            <Input
              id="ex-inv"
              value={invoiceNumber}
              onChange={(e) => setInvoiceNumber(e.target.value)}
              placeholder="לדוגמה: 20358"
              className="num h-10"
            />
          </Field>
          <Field label="ח.פ. / ע.מ. ספק" htmlFor="ex-tax">
            <Input
              id="ex-tax"
              dir="ltr"
              value={vendorTaxId}
              onChange={(e) => setVendorTaxId(e.target.value)}
              placeholder="אופציונלי"
              className="num h-10"
            />
          </Field>
        </div>

        {/* שורה 2: קטגוריה, תת-קטגוריה וקבוצת עלות */}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="קטגוריה ראשית *" htmlFor="ex-cat">
            <Select id="ex-cat" value={category} onChange={(e) => handleCategoryChange(e.target.value)}>
              {EXPENSE_CATEGORIES_TREE.map((cat) => (
                <option key={cat.key} value={cat.key}>
                  {cat.label}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="תת-קטגוריה" htmlFor="ex-subcat">
            <Select id="ex-subcat" value={subcategory} onChange={(e) => handleSubcategoryChange(e.target.value)}>
              {currentCatDef.subcategories.map((sub) => (
                <option key={sub} value={sub}>
                  {sub}
                </option>
              ))}
              {subcategory && !currentCatDef.subcategories.includes(subcategory) ? (
                <option value={subcategory}>{subcategory}</option>
              ) : null}
            </Select>
          </Field>

          <Field label="סיווג בדוח רווח והפסד" htmlFor="ex-group">
            <Select
              id="ex-group"
              value={costGroup}
              onChange={(e) => setCostGroup(e.target.value as ExpenseCostGroup)}
            >
              {(Object.keys(COST_GROUP_LABELS) as ExpenseCostGroup[]).map((grp) => (
                <option key={grp} value={grp}>
                  {COST_GROUP_LABELS[grp]}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        {/* שורה 3: סכום וחישוב מע״מ */}
        <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3">
          <div className="grid gap-3 sm:grid-cols-4">
            <Field label="סכום המסמך (₪) *" htmlFor="ex-amount">
              <Input
                id="ex-amount"
                type="number"
                min="0"
                step="any"
                inputMode="decimal"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                placeholder="0.00"
                className="num h-10 bg-white text-base font-black"
              />
            </Field>

            <Field label="הסכום שהזנת הוא" htmlFor="ex-in-mode">
              <Select
                id="ex-in-mode"
                value={inputMode}
                disabled={vatMode !== "standard"}
                onChange={(e) => setInputMode(e.target.value as "gross" | "net")}
                className="bg-white"
              >
                <option value="gross">כולל מע״מ (כמו בחיוב בנק/אשראי)</option>
                <option value="net">לפני מע״מ (+ מע״מ)</option>
              </Select>
            </Field>

            <Field label="יחס מע״מ בעסקה" htmlFor="ex-vat-mode">
              <Select
                id="ex-vat-mode"
                value={vatMode}
                onChange={(e) => {
                  const next = e.target.value as ExpenseVatMode;
                  setVatMode(next);
                  if (next === "exempt") {
                    setRequiresInvoice(docKind === "proforma");
                  } else {
                    if (Number(vatRate) <= 0) setVatRate("18");
                    setRequiresInvoice(true);
                  }
                }}
                className="bg-white"
              >
                <option value="standard">
                  חייב מע״מ רגיל ({Number(vatRate) === 17 ? "17%" : "18%"})
                </option>
                <option value="exempt">0% פטור / ללא מע״מ (ביטוח, שכר, אגרה)</option>
                <option value="custom">מע״מ חלקי / הזנה ידנית</option>
              </Select>
            </Field>

            {vatMode === "custom" ? (
              <Field label="סכום המע״מ במסמך (₪)" htmlFor="ex-custom-vat">
                <Input
                  id="ex-custom-vat"
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  value={customVatAmount}
                  onChange={(e) => setCustomVatAmount(e.target.value)}
                  className="num h-10 bg-white font-bold"
                />
              </Field>
            ) : (
              <div className="flex flex-col justify-center rounded-lg border border-indigo-200 bg-white px-3 py-2 text-xs">
                <span className="text-[10.5px] font-bold text-muted-foreground">פירוט מחושב:</span>
                <span className="num font-bold text-foreground">לפני מע״מ: {money(previewAmounts.net)}</span>
                <span
                  className={`num font-extrabold ${
                    docKind === "proforma" ? "text-purple-700" : "text-emerald-700"
                  }`}
                >
                  {docKind === "proforma" ? "מע״מ עתידי: " : "מע״מ מוכר: "}
                  {money(previewAmounts.vat)}
                </span>
                <span className="num font-black text-rose-700">כולל: {money(previewAmounts.gross)}</span>
              </div>
            )}
          </div>
        </div>

        {/* שורה 4: שיוך למרכז עלות (רכב / אירוע / עובד) */}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="שיוך לרכב חברה (אופציונלי)" htmlFor="ex-vehicle">
            <Select id="ex-vehicle" value={vehicleId} onChange={(e) => setVehicleId(e.target.value)}>
              <option value="">— ללא רכב —</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>
                  🚛 {v.name}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="שיוך לאירוע (אופציונלי)" htmlFor="ex-event">
            <Select id="ex-event" value={eventId} onChange={(e) => setEventId(e.target.value)}>
              <option value="">— הוצאה שוטפת ללא אירוע —</option>
              {sortedEvents.slice(0, 120).map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.title} · {dateShort(ev.event_date)}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="שיוך לאיש צוות (אופציונלי)" htmlFor="ex-crew">
            <Select id="ex-crew" value={crewMemberId} onChange={(e) => setCrewMemberId(e.target.value)}>
              <option value="">— ללא איש צוות —</option>
              {crewMembers.map((cm) => (
                <option key={cm.id} value={cm.id}>
                  {cm.full_name}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        {/* שורה 5: תאריכים ואמצעי תשלום */}
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="תאריך המסמך / עסקה" htmlFor="ex-date">
            <Input
              id="ex-date"
              type="date"
              value={expenseDate}
              onChange={(e) => {
                setExpenseDate(e.target.value);
                if (chargeDate === expenseDate) setChargeDate(e.target.value);
              }}
              className="h-10"
            />
          </Field>

          <Field
            label={activePreset === "paid_tax_invoice" ? "תאריך חיוב בבנק / אשראי" : "תאריך יעד לתשלום / התחשבנות"}
            htmlFor="ex-charge-date"
          >
            <Input
              id="ex-charge-date"
              type="date"
              value={chargeDate}
              onChange={(e) => setChargeDate(e.target.value)}
              className="h-10"
            />
          </Field>

          <Field
            label={activePreset === "paid_tax_invoice" ? "אמצעי תשלום" : "אופן סילוק מתוכנן"}
            htmlFor="ex-pay-method"
          >
            <Select
              id="ex-pay-method"
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value as ExpensePaymentMethod)}
            >
              {(Object.keys(PAYMENT_METHOD_LABELS) as ExpensePaymentMethod[]).map((m) => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABELS[m]}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="4 ספרות כרטיס / צ׳ק" htmlFor="ex-pay-ref">
            <Input
              id="ex-pay-ref"
              value={paymentRef}
              onChange={(e) => setPaymentRef(e.target.value)}
              placeholder="לדוגמה: 4580"
              className="num h-10"
            />
          </Field>
        </div>

        <Field label="פירוט ההוצאה / הערות" htmlFor="ex-desc">
          <Textarea
            id="ex-desc"
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="מה נרכש, עבור מה ההוצאה או הערה לרואה החשבון…"
          />
        </Field>

        {/* שורת הכפתור התחתונה: צילום מסורק / צירוף קובץ + דגלי בקרה */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/25 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isScanning}
              onClick={() => setScannerOpen((v) => !v)}
              className="border-emerald-300 bg-emerald-50/70 font-extrabold text-emerald-950 hover:bg-emerald-100"
            >
              <Camera className="size-4 text-emerald-700" />
              {scannerOpen ? "סגור סורק מצלמה" : "📸 צלם ישירות מסורק המצלמה"}
            </Button>

            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isScanning}
              onClick={() => fileInputRef.current?.click()}
              className="border-indigo-300 bg-background font-bold text-indigo-950 hover:bg-indigo-50"
            >
              {isScanning ? (
                <Loader2 className="size-4 animate-spin text-indigo-700" />
              ) : (
                <Sparkles className="size-4 text-indigo-700" />
              )}
              {isScanning
                ? "מפענח מסמך…"
                : pendingFile
                  ? `נבחר: ${pendingFile.file_name}`
                  : expense?.has_invoice_file
                    ? "הוסף קובץ נוסף"
                    : "צרף קובץ מהמחשב"}
            </Button>

            {pendingFile && !isScanning ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-8 px-2 text-xs font-bold text-indigo-800"
                onClick={() =>
                  void runSmartExtract(pendingFile, cachedAiImages, cachedDocText, true)
                }
                title="הרץ שוב פענוח חכם ודרוס את כל השדות בטופס"
              >
                <RefreshCw className="size-3.5" /> פענח מחדש
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs font-bold text-foreground">
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={docKind === "proforma" ? true : requiresInvoice}
                disabled={docKind === "proforma"}
                onChange={(e) => setRequiresInvoice(e.target.checked)}
                className="size-4 rounded accent-indigo-600"
              />
              <span>נדרשת חשבונית מס</span>
            </label>

            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={bankReconciled}
                onChange={(e) => setBankReconciled(e.target.checked)}
                className="size-4 rounded accent-sky-600"
              />
              <span>מותאם לבנק</span>
            </label>

            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={sentToCpa}
                onChange={(e) => setSentToCpa(e.target.checked)}
                className="size-4 rounded accent-emerald-600"
              />
              <span>הועבר לרו״ח</span>
            </label>
          </div>
        </div>

        {error ? (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

function ExpenseFilesDialog({
  expense,
  onOpenChange,
  onUpdated,
}: {
  expense: AccountingExpenseRow | null;
  onOpenChange: (v: boolean) => void;
  onUpdated: () => void;
}) {
  const qc = useQueryClient();
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);

  useEffect(() => {
    if (!expense) setScannerOpen(false);
  }, [expense]);

  const filesQ = useQuery({
    queryKey: ["accounting_expense_files", expense?.id],
    enabled: Boolean(expense?.id),
    queryFn: async () => {
      const res = await authedExpensesFetch(`/api/accounting/expenses/${expense!.id}/files`);
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) throw new Error(data?.message || "שגיאה בטעינת קבצים");
      return (data.files ?? []) as ExpenseAttachedFileRow[];
    },
  });

  async function uploadPreparedPayload(prepared: {
    file_name: string;
    mime: string;
    data_url: string;
  }) {
    if (!expense) return;
    setUploading(true);
    const res = await authedExpensesFetch(`/api/accounting/expenses/${expense.id}/files`, {
      method: "POST",
      body: JSON.stringify(prepared),
    });
    const data = await res.json().catch(() => null);
    setUploading(false);
    if (!res.ok || !data?.ok) {
      toast.error(data?.message || "העלאת החשבונית נכשלה");
      return;
    }
    toast.success("קובץ החשבונית צורף להוצאה");
    void qc.invalidateQueries({ queryKey: ["accounting_expense_files", expense.id] });
    onUpdated();
  }

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !expense) return;
    setUploading(true);
    const prepared = await prepareExpenseFilePayload(file);
    if ("error" in prepared) {
      setUploading(false);
      toast.error(prepared.error);
      return;
    }
    await uploadPreparedPayload(prepared);
  }

  async function handleDeleteFile(fileId: string) {
    if (!expense) return;
    const res = await authedExpensesFetch(`/api/accounting/expenses/files/${fileId}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      toast.error("מחיקת הקובץ נכשלה");
      return;
    }
    toast.success("הקובץ הוסר");
    void qc.invalidateQueries({ queryKey: ["accounting_expense_files", expense.id] });
    onUpdated();
  }

  const files = filesQ.data ?? [];

  return (
    <Dialog
      open={Boolean(expense)}
      onOpenChange={(v) => {
        if (!v) setScannerOpen(false);
        onOpenChange(v);
      }}
      title={expense ? `חשבוניות ומסמכים — ${expense.vendor_name}` : "חשבוניות"}
      description={expense ? `${dateShort(expense.expense_date)} · ${money(expense.amount_gross)}` : undefined}
      size="lg"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={uploadInputRef}
              type="file"
              accept={ALL_DOCUMENT_ACCEPT}
              onChange={handleUpload}
              className="hidden"
            />
            <Button
              type="button"
              size="sm"
              disabled={uploading}
              onClick={() => setScannerOpen((v) => !v)}
              className="bg-emerald-700 text-white hover:bg-emerald-800"
            >
              <Camera className="size-4" />
              {scannerOpen ? "סגור מצלמה" : "📸 צלם מסורק המצלמה"}
            </Button>

            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={uploading}
              onClick={() => uploadInputRef.current?.click()}
            >
              {uploading ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
              {uploading ? "מעלה…" : "העלה קובץ מהמחשב"}
            </Button>
          </div>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            סגירה
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {scannerOpen ? (
          <InlineCameraScanner
            submitLabel="צלם ושמור חשבונית"
            onClose={() => setScannerOpen(false)}
            onCaptured={(res) => {
              setScannerOpen(false);
              void uploadPreparedPayload(res.file);
            }}
          />
        ) : null}

        {filesQ.isLoading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> טוען מסמכים…
          </div>
        ) : files.length === 0 && !scannerOpen ? (
          <div className="rounded-xl border border-dashed border-border py-10 text-center">
            <FileText className="mx-auto mb-2 size-7 text-muted-foreground" />
            <p className="text-sm font-bold text-foreground">טרם צורפה חשבונית להוצאה זו</p>
            <p className="mt-1 text-xs text-muted-foreground">
              לחץ על ״צלם מסורק המצלמה״ או העלה קובץ PDF / תמונה מהמחשב
            </p>
          </div>
        ) : (
          <div className="max-h-[60vh] space-y-4 overflow-y-auto pe-1">
            {files.map((f) => (
              <div key={f.id} className="space-y-2 rounded-xl border border-border bg-muted/20 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-foreground">
                    <FileCheck2 className="size-4 text-emerald-600" />
                    {f.file_name}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button asChild size="sm" variant="outline" className="h-7 text-xs">
                      <a href={f.data_url} download={f.file_name}>
                        <Download className="size-3.5" /> הורד
                      </a>
                    </Button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteFile(f.id)}
                      className="rounded p-1.5 text-muted-foreground hover:bg-red-50 hover:text-red-700"
                      title="הסר קובץ"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                </div>

                {f.mime.includes("pdf") ? (
                  <iframe
                    src={f.data_url}
                    title={f.file_name}
                    className="h-[440px] w-full rounded-lg border border-border bg-white"
                  />
                ) : f.mime.startsWith("image/") ? (
                  <img
                    src={f.data_url}
                    alt={f.file_name}
                    className="mx-auto max-h-[440px] w-auto rounded-lg object-contain"
                  />
                ) : (
                  <div className="rounded-lg border border-border bg-white px-4 py-6 text-center text-xs text-muted-foreground">
                    קובץ מסמך מצורף ({f.file_name}) — לחץ על ״הורד״ לפתיחה
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  );
}
// END OF FILE - src/components/finance/expenses-ledger-panel.tsx
