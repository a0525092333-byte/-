import { useMemo, useRef, useState } from "react";
import * as XLSX from "xlsx";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  Link2,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Settings2,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { notifyDataChanged } from "@/lib/data-events";
import { dateShort, money, num, todayISO } from "@/lib/format";
import { EmptyState } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Select } from "@/components/ui/controls";
import {
  authedExpensesFetch,
  categoryLabelHe,
  COST_GROUP_LABELS,
  EXPENSE_CATEGORIES_TREE,
  PAYMENT_METHOD_LABELS,
  prepareExpenseFilePayload,
  type AccountingExpenseRow,
  type AccountingExpenseRule,
  type AccountingVehicleOption,
  type ExpenseCostGroup,
  type ExpensePaymentMethod,
  type ExpenseVatMode,
} from "@/components/finance/expenses-ledger-panel";
import type { EventRow } from "@/lib/types";

type ImportSubTab = "statement" | "invoice_scan" | "rules";

type ParsedStatementRawRow = {
  date: string;
  charge_date: string;
  description: string;
  amount: number;
  reference: string;
};

type PreviewImportItem = {
  row_index: number;
  expense_date: string;
  charge_date: string;
  raw_description: string;
  amount_gross: number;
  reference: string;
  import_hash: string;
  match_status: "already_imported" | "match_existing" | "rule_matched" | "needs_classification";
  rule_keyword?: string;
  matched_expense: {
    id: string;
    vendor_name: string;
    expense_date: string;
    amount_gross: number;
    source_type: string;
  } | null;
  vendor_name: string;
  cost_group: ExpenseCostGroup;
  category: string;
  subcategory: string;
  vat_mode: ExpenseVatMode;
  requires_invoice: boolean;
  vehicle_id: string | null;
  event_id: string | null;
  action: "create" | "reconcile";
  skip: boolean;
  save_as_rule: boolean;
  new_rule_keyword: string;
};

function decodeBufferSmart(buf: ArrayBuffer): string {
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

function parseCellDateToIso(val: unknown): string | null {
  if (val === null || val === undefined || val === "") return null;

  if (typeof val === "number" && val > 25000 && val < 80000) {
    const utcDays = Math.floor(val - 25569);
    const d = new Date(utcDays * 86_400_000);
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }

  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString().slice(0, 10);
  }

  const s = String(val).trim();
  if (!s) return null;

  const isoMatch = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  if (isoMatch) {
    const y = isoMatch[1];
    const m = isoMatch[2].padStart(2, "0");
    const d = isoMatch[3].padStart(2, "0");
    if (Number(m) >= 1 && Number(m) <= 12 && Number(d) >= 1 && Number(d) <= 31) {
      return `${y}-${m}-${d}`;
    }
  }

  const ilMatch = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/.exec(s);
  if (ilMatch) {
    const d = ilMatch[1].padStart(2, "0");
    const m = ilMatch[2].padStart(2, "0");
    let y = ilMatch[3];
    if (y.length === 2) y = Number(y) > 70 ? `19${y}` : `20${y}`;
    if (Number(m) >= 1 && Number(m) <= 12 && Number(d) >= 1 && Number(d) <= 31) {
      return `${y}-${m}-${d}`;
    }
  }

  return null;
}

function parseCellMoney(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  if (typeof val === "number") {
    return Number.isFinite(val) ? Math.round(val * 100) / 100 : null;
  }
  let s = String(val).trim();
  if (!s || s === "-" || s === "—") return null;

  let isNegative = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    isNegative = true;
    s = s.slice(1, -1);
  }
  if (s.endsWith("-")) {
    isNegative = true;
    s = s.slice(0, -1);
  }
  if (s.startsWith("-")) {
    isNegative = true;
    s = s.slice(1);
  }

  s = s.replace(/[₪$€£,\s]/g, "").replace(/[^\d.]/g, "");
  if (!s) return null;
  const numVal = Number(s);
  if (!Number.isFinite(numVal)) return null;
  const clean = Math.round(numVal * 100) / 100;
  return isNegative ? -clean : clean;
}

async function parseBankOrCardSpreadsheet(file: File): Promise<{
  rows: ParsedStatementRawRow[];
  skippedIncomeOrSummary: number;
}> {
  const buf = await file.arrayBuffer();
  const lowerName = file.name.toLowerCase();
  const headSample = decodeBufferSmart(buf.slice(0, 600)).trim().toLowerCase();

  let wb: XLSX.WorkBook;
  if (
    lowerName.endsWith(".csv") ||
    lowerName.endsWith(".txt") ||
    headSample.includes("<html") ||
    headSample.includes("<table") ||
    headSample.includes("<?xml")
  ) {
    const text = decodeBufferSmart(buf);
    wb = XLSX.read(text, { type: "string", cellDates: false });
  } else {
    wb = XLSX.read(buf, { type: "array", cellDates: false, codepage: 1255 });
  }

  const allExtracted: ParsedStatementRawRow[] = [];
  let skippedCount = 0;

  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    if (!ws) continue;
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: "" });
    if (matrix.length < 2) continue;

    // חיפוש שורת הכותרות ב-25 השורות הראשונות
    let headerIdx = -1;
    let dateCol = -1;
    let chargeDateCol = -1;
    let descCol = -1;
    let debitCol = -1;
    let creditCol = -1;
    let chargeAmountCol = -1;
    let genericAmountCol = -1;
    let refCol = -1;

    for (let r = 0; r < Math.min(25, matrix.length); r++) {
      const cells = (matrix[r] ?? []).map((c) =>
        String(c ?? "")
          .trim()
          .toLowerCase()
          .replace(/["']/g, ""),
      );
      if (cells.filter(Boolean).length < 3) continue;

      let dIdx = -1;
      let cdIdx = -1;
      let dsIdx = -1;
      let dbIdx = -1;
      let crIdx = -1;
      let caIdx = -1;
      let gaIdx = -1;
      let rfIdx = -1;

      cells.forEach((txt, idx) => {
        if (!txt) return;
        if (
          cdIdx === -1 &&
          (txt.includes("תאריך חיוב") || txt.includes("מועד חיוב") || txt.includes("תאריך ערך"))
        ) {
          cdIdx = idx;
        } else if (dIdx === -1 && (txt.includes("תאריך") || txt === "date")) {
          dIdx = idx;
        }

        if (
          dsIdx === -1 &&
          (txt.includes("שם בית עסק") ||
            txt.includes("שם בית העסק") ||
            txt.includes("תיאור") ||
            txt.includes("פרטים") ||
            txt.includes("הפעולה") ||
            txt.includes("מוטב") ||
            txt.includes("ספק") ||
            txt === "description")
        ) {
          dsIdx = idx;
        }

        if (dbIdx === -1 && (txt === "חובה" || txt.includes("חובה (") || txt.includes("סכום חובה"))) {
          dbIdx = idx;
        } else if (
          crIdx === -1 &&
          (txt === "זכות" || txt.includes("זכות (") || txt.includes("סכום זכות"))
        ) {
          crIdx = idx;
        } else if (
          caIdx === -1 &&
          (txt.includes("סכום חיוב") || txt.includes("סכום בש") || txt.includes("סכום לחיוב"))
        ) {
          caIdx = idx;
        } else if (gaIdx === -1 && (txt.includes("סכום") || txt === "amount")) {
          gaIdx = idx;
        }

        if (
          rfIdx === -1 &&
          (txt.includes("אסמכתא") ||
            txt.includes("אסמכתה") ||
            txt.includes("שובר") ||
            txt.includes("צ'ק") ||
            txt.includes("הערות"))
        ) {
          rfIdx = idx;
        }
      });

      const hasDate = dIdx !== -1 || cdIdx !== -1;
      const hasDesc = dsIdx !== -1;
      const hasAmount = dbIdx !== -1 || caIdx !== -1 || gaIdx !== -1;

      if (hasDate && hasDesc && hasAmount) {
        headerIdx = r;
        dateCol = dIdx !== -1 ? dIdx : cdIdx;
        chargeDateCol = cdIdx !== -1 ? cdIdx : dateCol;
        descCol = dsIdx;
        debitCol = dbIdx;
        creditCol = crIdx;
        chargeAmountCol = caIdx;
        genericAmountCol = gaIdx;
        refCol = rfIdx;
        break;
      }
    }

    if (headerIdx === -1) continue;

    const isBankDebitCreditFormat = debitCol !== -1;

    for (let r = headerIdx + 1; r < matrix.length; r++) {
      const row = matrix[r] ?? [];
      const desc = String(row[descCol] ?? "").trim();
      if (!desc) continue;

      const lowerDesc = desc.toLowerCase();
      if (
        lowerDesc === 'סה"כ' ||
        lowerDesc === "סהכ" ||
        lowerDesc.startsWith('סה"כ ') ||
        lowerDesc.startsWith("סך הכל") ||
        lowerDesc.startsWith("יתרה ")
      ) {
        skippedCount += 1;
        continue;
      }

      const parsedDate = parseCellDateToIso(row[dateCol]);
      const parsedChargeDate = parseCellDateToIso(row[chargeDateCol]) || parsedDate;
      if (!parsedDate) continue;

      let expenseAmount = 0;

      if (isBankDebitCreditFormat) {
        const debitVal = parseCellMoney(row[debitCol]);
        const creditVal = creditCol !== -1 ? parseCellMoney(row[creditCol]) : null;
        if ((debitVal === null || Math.abs(debitVal) === 0) && creditVal && Math.abs(creditVal) > 0) {
          // זו שורת זכות/הכנסה בתדפיס הבנק — מדלגים עליה בייבוא הוצאות
          skippedCount += 1;
          continue;
        }
        expenseAmount = debitVal !== null ? Math.abs(debitVal) : 0;
      } else {
        const primaryCol = chargeAmountCol !== -1 ? chargeAmountCol : genericAmountCol;
        let amt = parseCellMoney(row[primaryCol]);
        if ((amt === null || amt === 0) && chargeAmountCol !== -1 && genericAmountCol !== -1) {
          amt = parseCellMoney(row[genericAmountCol]);
        }
        if (amt === null || amt === 0) continue;

        // בתדפיס בנק עם עמודת סכום יחידה, מינוס הוא חובה ופלוס הוא זכות; בכרטיסי אשראי פלוס הוא חיוב רגיל
        if (creditCol !== -1 && amt > 0) {
          skippedCount += 1;
          continue;
        }
        if (amt < 0 && chargeAmountCol !== -1) {
          // זיכוי בכרטיס אשראי — מדלגים כדי לא לרשום זיכוי כהוצאה
          skippedCount += 1;
          continue;
        }
        expenseAmount = Math.abs(amt);
      }

      if (expenseAmount <= 0) continue;

      const ref = refCol !== -1 ? String(row[refCol] ?? "").trim() : "";

      allExtracted.push({
        date: parsedDate,
        charge_date: parsedChargeDate || parsedDate,
        description: desc,
        amount: expenseAmount,
        reference: ref,
      });
    }
  }

  return { rows: allExtracted, skippedIncomeOrSummary: skippedCount };
}

async function extractInvoicePdfMetadata(
  file: File,
  rules: AccountingExpenseRule[],
): Promise<{
  vendorName: string;
  vendorTaxId: string;
  invoiceNumber: string;
  expenseDate: string;
  amountGross: string;
  category: string;
  subcategory: string;
  costGroup: ExpenseCostGroup;
  vatMode: ExpenseVatMode;
  vehicleId: string;
  extractedTextPreview: string;
}> {
  const baseName = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
  let fullText = "";

  if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
    try {
      const pdfjs = await import("pdfjs-dist");
      if (!pdfjs.GlobalWorkerOptions.workerSrc) {
        pdfjs.GlobalWorkerOptions.workerSrc = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${pdfjs.version}/pdf.worker.min.mjs`;
      }
      const buf = await file.arrayBuffer();
      const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
      const pagesToRead = Math.min(doc.numPages, 2);
      const chunks: string[] = [];
      for (let p = 1; p <= pagesToRead; p++) {
        const page = await doc.getPage(p);
        const content = await page.getTextContent();
        const pageText = content.items
          .map((it) => ("str" in it && typeof it.str === "string" ? it.str : ""))
          .join(" ");
        chunks.push(pageText);
      }
      fullText = chunks.join("\n");
    } catch {
      fullText = "";
    }
  }

  const combinedText = `${fullText}\n${baseName}`;

  // 1. חילוץ ח.פ. / עוסק מורשה (9 ספרות) — תוך התעלמות מהח.פ. של נס מולטימדיה אם מופיע כנמען
  let vendorTaxId = "";
  const taxMatch = /(?:ע\.?מ\.?|ח\.?פ\.?|עוסק מורשה|חברה פרטית)[^\d]{0,12}(\d{9})/i.exec(fullText);
  if (taxMatch) {
    vendorTaxId = taxMatch[1];
  }

  // 2. חילוץ מספר חשבונית
  let invoiceNumber = "";
  const invMatch =
    /(?:חשבונית\s*מס(?:\s*\/?\s*קבלה)?|מספר\s*מסמך|invoice\s*(?:no|number|#)?)\s*[:#-]?\s*(\d{3,12})/i.exec(
      fullText,
    );
  if (invMatch) {
    invoiceNumber = invMatch[1];
  }

  // 3. חילוץ תאריך
  let expenseDate = todayISO();
  const dateMatches = /(\d{1,2})[./-](\d{1,2})[./-](202\d)/.exec(combinedText);
  if (dateMatches) {
    const d = dateMatches[1].padStart(2, "0");
    const m = dateMatches[2].padStart(2, "0");
    const y = dateMatches[3];
    if (Number(m) >= 1 && Number(m) <= 12 && Number(d) >= 1 && Number(d) <= 31) {
      expenseDate = `${y}-${m}-${d}`;
    }
  } else {
    const isoMatch = /(202\d)-(\d{2})-(\d{2})/.exec(combinedText);
    if (isoMatch) expenseDate = `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }

  // 4. חילוץ סכום כולל לתשלום
  let amountGross = "";
  const totalRegex =
    /(?:סה"?כ\s*לתשלום|סה"?כ\s*כולל\s*מע"?מ|סך\s*הכל\s*לתשלום|total\s*(?:due|amount)?)\s*[:₪$]?\s*([\d,]+\.\d{2}|[\d,]{2,8})/gi;
  let maxCandidate = 0;
  let m: RegExpExecArray | null;
  while ((m = totalRegex.exec(fullText)) !== null) {
    const val = Number(m[1].replace(/,/g, ""));
    if (Number.isFinite(val) && val > maxCandidate && val < 2_000_000) {
      maxCandidate = val;
    }
  }
  if (maxCandidate === 0) {
    const shekelMatches = /₪\s*([\d,]+\.\d{2})/g;
    while ((m = shekelMatches.exec(fullText)) !== null) {
      const val = Number(m[1].replace(/,/g, ""));
      if (Number.isFinite(val) && val > maxCandidate && val < 2_000_000) {
        maxCandidate = val;
      }
    }
  }
  if (maxCandidate > 0) {
    amountGross = String(Math.round(maxCandidate * 100) / 100);
  }

  // 5. התאמה לחוקי הספקים האוטומטיים במערכת
  const lowerAll = combinedText.toLowerCase();
  const matchedRule = rules.find(
    (r) => r.is_active && lowerAll.includes(String(r.keyword || "").toLowerCase()),
  );

  let vendorName = matchedRule?.vendor_display || "";
  if (!vendorName) {
    const firstCleanLine = fullText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length >= 3 && l.length <= 55 && !/חשבונית|תאריך|מקור|העתק/i.test(l));
    vendorName = firstCleanLine || baseName.slice(0, 60) || "";
  }

  return {
    vendorName,
    vendorTaxId,
    invoiceNumber,
    expenseDate,
    amountGross,
    category: matchedRule?.category || "warehouse_office",
    subcategory: matchedRule?.subcategory || "מתכלים למחסן (גאפה, כבלים, מחברים)",
    costGroup: matchedRule?.cost_group || "overhead",
    vatMode: matchedRule?.vat_mode || "standard",
    vehicleId: matchedRule?.default_vehicle_id || "",
    extractedTextPreview: fullText.trim().slice(0, 400),
  };
}

export function ExpensesImportPanel({
  expenses,
  rules,
  vehicles,
  events,
  onRefresh,
  onBackToLedger,
}: {
  expenses: AccountingExpenseRow[];
  rules: AccountingExpenseRule[];
  vehicles: AccountingVehicleOption[];
  events: EventRow[];
  onRefresh: () => void;
  onBackToLedger?: () => void;
}) {
  const [subTab, setSubTab] = useState<ImportSubTab>("statement");

  // --- מצבי ייבוא תדפיס בנק / אשראי ---
  const statementInputRef = useRef<HTMLInputElement | null>(null);
  const [statementPaymentMethod, setStatementPaymentMethod] =
    useState<ExpensePaymentMethod>("credit_card");
  const [accountRef, setAccountRef] = useState("");
  const [loadedFileName, setLoadedFileName] = useState("");
  const [skippedSourceRows, setSkippedSourceRows] = useState(0);
  const [previewItems, setPreviewItems] = useState<PreviewImportItem[]>([]);
  const [parsingBusy, setParsingBusy] = useState(false);
  const [commitBusy, setCommitBusy] = useState(false);

  // --- מצבי סריקת חשבונית PDF / תמונה ---
  const scanInputRef = useRef<HTMLInputElement | null>(null);
  const [scanBusy, setScanBusy] = useState(false);
  const [scanSaveBusy, setScanSaveBusy] = useState(false);
  const [scannedFile, setScannedFile] = useState<{
    file_name: string;
    mime: string;
    data_url: string;
  } | null>(null);
  const [scanVendor, setScanVendor] = useState("");
  const [scanTaxId, setScanTaxId] = useState("");
  const [scanInvoiceNum, setScanInvoiceNum] = useState("");
  const [scanDate, setScanDate] = useState(todayISO());
  const [scanAmountGross, setScanAmountGross] = useState("");
  const [scanCategory, setScanCategory] = useState("warehouse_office");
  const [scanSubcategory, setScanSubcategory] = useState("");
  const [scanCostGroup, setScanCostGroup] = useState<ExpenseCostGroup>("overhead");
  const [scanVatMode, setScanVatMode] = useState<ExpenseVatMode>("standard");
  const [scanPaymentMethod, setScanPaymentMethod] = useState<ExpensePaymentMethod>("credit_card");
  const [scanVehicleId, setScanVehicleId] = useState("");
  const [scanEventId, setScanEventId] = useState("");
  const [scanDescription, setScanDescription] = useState("");

  // --- מצבי ניהול חוקים אוטומטיים ---
  const [newKeyword, setNewKeyword] = useState("");
  const [newVendorDisplay, setNewVendorDisplay] = useState("");
  const [newRuleCat, setNewRuleCat] = useState("vehicles");
  const [newRuleSubcat, setNewRuleSubcat] = useState("דלק וטעינה");
  const [newRuleVat, setNewRuleVat] = useState<ExpenseVatMode>("standard");
  const [newRuleVehicleId, setNewRuleVehicleId] = useState("");
  const [ruleSaving, setRuleSaving] = useState(false);

  async function handleStatementFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setParsingBusy(true);
    try {
      const parsed = await parseBankOrCardSpreadsheet(file);
      if (!parsed.rows.length) {
        toast.error(
          "לא זוהו שורות חיוב/הוצאה בקובץ — ודא שהקובץ מכיל עמודות תאריך, תיאור/שם בית עסק וסכום.",
        );
        setParsingBusy(false);
        return;
      }

      const res = await authedExpensesFetch("/api/accounting/expenses/preview-import", {
        method: "POST",
        body: JSON.stringify({ rows: parsed.rows }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        toast.error(data?.message || "ניתוח התדפיס בשרת נכשל");
        setParsingBusy(false);
        return;
      }

      const mapped: PreviewImportItem[] = (data.rows ?? []).map((r: PreviewImportItem) => ({
        ...r,
        event_id: null,
        action: r.match_status === "match_existing" ? "reconcile" : "create",
        skip: r.match_status === "already_imported",
        save_as_rule: false,
        new_rule_keyword: r.raw_description.slice(0, 40),
      }));

      setLoadedFileName(file.name);
      setSkippedSourceRows(parsed.skippedIncomeOrSummary);
      setPreviewItems(mapped);
      toast.success(`נטענו ${mapped.length} שורות הוצאה מהתדפיס "${file.name}"`);
    } catch {
      toast.error("לא הצלחנו לקרוא את קובץ התדפיס — נסה לייצא כ-Excel (.xlsx) או CSV");
    } finally {
      setParsingBusy(false);
    }
  }

  function updatePreviewItem(rowIndex: number, patch: Partial<PreviewImportItem>) {
    setPreviewItems((cur) =>
      cur.map((item) => (item.row_index === rowIndex ? { ...item, ...patch } : item)),
    );
  }

  const previewStats = useMemo(() => {
    let toCreate = 0;
    let toReconcile = 0;
    let alreadyImported = 0;
    let needsAttention = 0;
    let totalNewGross = 0;

    for (const item of previewItems) {
      if (item.match_status === "already_imported") alreadyImported += 1;
      if (item.skip) continue;
      if (item.action === "reconcile" && item.matched_expense) {
        toReconcile += 1;
      } else {
        toCreate += 1;
        totalNewGross += item.amount_gross;
        if (item.match_status === "needs_classification") needsAttention += 1;
      }
    }
    return { toCreate, toReconcile, alreadyImported, needsAttention, totalNewGross };
  }, [previewItems]);

  async function commitStatementImport() {
    const activeItems = previewItems.filter((i) => !i.skip);
    if (!activeItems.length) {
      toast.warning("לא נבחרו שורות לייבוא");
      return;
    }

    setCommitBusy(true);
    const res = await authedExpensesFetch("/api/accounting/expenses/commit-import", {
      method: "POST",
      body: JSON.stringify({
        payment_method: statementPaymentMethod,
        account_ref: accountRef.trim(),
        items: activeItems.map((i) => ({
          skip: i.skip,
          action: i.action,
          matched_expense_id: i.matched_expense?.id || null,
          expense_date: i.expense_date,
          charge_date: i.charge_date,
          raw_description: i.raw_description,
          vendor_name: i.vendor_name,
          amount_gross: i.amount_gross,
          reference: i.reference,
          cost_group: i.cost_group,
          category: i.category,
          subcategory: i.subcategory,
          vat_mode: i.vat_mode,
          requires_invoice: i.requires_invoice,
          event_id: i.event_id,
          vehicle_id: i.vehicle_id,
          import_hash: i.import_hash,
          save_as_rule: i.save_as_rule,
          rule_keyword: i.new_rule_keyword,
        })),
      }),
    });
    const data = await res.json().catch(() => null);
    setCommitBusy(false);

    if (!res.ok || !data?.ok) {
      toast.error(data?.message || "שמירת התדפיס נכשלה");
      return;
    }

    toast.success(
      `הייבוא הושלם: נוספו ${data.createdCount} הוצאות חדשות ובוצעה התאמת בנק ל-${data.reconciledCount} הוצאות קיימות`,
    );
    setPreviewItems([]);
    setLoadedFileName("");
    notifyDataChanged("finance");
    onRefresh();
    if (onBackToLedger) onBackToLedger();
  }

  // --- לוגיקת סריקת חשבונית בודדת (PDF / תמונה) ---
  async function handleInvoiceScanPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setScanBusy(true);
    const [prepared, extracted] = await Promise.all([
      prepareExpenseFilePayload(file),
      extractInvoicePdfMetadata(file, rules),
    ]);
    setScanBusy(false);

    if ("error" in prepared) {
      toast.error(prepared.error);
      return;
    }

    setScannedFile(prepared);
    setScanVendor(extracted.vendorName);
    setScanTaxId(extracted.vendorTaxId);
    setScanInvoiceNum(extracted.invoiceNumber);
    setScanDate(extracted.expenseDate);
    setScanAmountGross(extracted.amountGross);
    setScanCategory(extracted.category);
    setScanSubcategory(extracted.subcategory);
    setScanCostGroup(extracted.costGroup);
    setScanVatMode(extracted.vatMode);
    setScanVehicleId(extracted.vehicleId);
    setScanDescription("");

    toast.success(
      extracted.amountGross
        ? `החשבונית נסרקה — זוהה סכום ${money(Number(extracted.amountGross))}`
        : "המסמך נטען — השלם את הסכום ושמור",
    );
  }

  // איתור הוצאות קיימות ביומן שחסרה להן חשבונית ותואמות בסכום לחשבונית שנסרקה
  const matchingMissingInvoiceExpenses = useMemo(() => {
    const amt = Number(scanAmountGross);
    if (!scannedFile || !Number.isFinite(amt) || amt <= 0) return [];
    return expenses
      .filter((e) => !e.has_invoice_file && Math.abs(e.amount_gross - amt) <= 2)
      .slice(0, 3);
  }, [expenses, scanAmountGross, scannedFile]);

  async function attachScannedToExistingExpense(target: AccountingExpenseRow) {
    if (!scannedFile) return;
    setScanSaveBusy(true);
    const res = await authedExpensesFetch(`/api/accounting/expenses/${target.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        invoice_number: scanInvoiceNum.trim() || target.invoice_number,
        vendor_tax_id: scanTaxId.trim() || target.vendor_tax_id,
        file: scannedFile,
      }),
    });
    const data = await res.json().catch(() => null);
    setScanSaveBusy(false);

    if (!res.ok || !data?.ok) {
      toast.error(data?.message || "הצמדת החשבונית להוצאה הקיימת נכשלה");
      return;
    }

    toast.success(`החשבונית הוצמדה להוצאה הקיימת של "${target.vendor_name}" (ללא כפילות!)`);
    setScannedFile(null);
    setScanAmountGross("");
    notifyDataChanged("finance");
    onRefresh();
  }

  async function saveScannedAsNewExpense(e: React.FormEvent) {
    e.preventDefault();
    if (!scannedFile) return;
    const gross = Number(scanAmountGross);
    if (!scanVendor.trim() || !Number.isFinite(gross) || gross <= 0) {
      toast.error("נא להזין שם ספק וסכום כולל מע״מ גדול מאפס");
      return;
    }

    setScanSaveBusy(true);
    const res = await authedExpensesFetch("/api/accounting/expenses", {
      method: "POST",
      body: JSON.stringify({
        vendor_name: scanVendor.trim(),
        vendor_tax_id: scanTaxId.trim(),
        invoice_number: scanInvoiceNum.trim(),
        expense_date: scanDate,
        charge_date: scanDate,
        cost_group: scanEventId && scanCostGroup === "overhead" ? "event_direct" : scanCostGroup,
        category: scanCategory,
        subcategory: scanSubcategory,
        description: scanDescription.trim(),
        input_mode: "gross",
        amount_gross: gross,
        vat_mode: scanVatMode,
        vat_rate: scanVatMode === "exempt" ? 0 : 18,
        payment_method: scanPaymentMethod,
        vehicle_id: scanVehicleId || null,
        event_id: scanEventId || null,
        source_type: "ai_scan",
        requires_invoice: true,
        file: scannedFile,
      }),
    });
    const data = await res.json().catch(() => null);
    setScanSaveBusy(false);

    if (!res.ok || !data?.ok) {
      toast.error(data?.message || "שמירת החשבונית כהוצאה נכשלה");
      return;
    }

    toast.success("החשבונית נשמרה כהוצאה חדשה יחד עם קובץ המקור");
    setScannedFile(null);
    setScanVendor("");
    setScanAmountGross("");
    setScanInvoiceNum("");
    notifyDataChanged("finance");
    onRefresh();
  }

  // --- לוגיקת הוספה ומחיקה של חוקים קבועים ---
  async function handleSaveRule(e: React.FormEvent) {
    e.preventDefault();
    if (!newKeyword.trim()) {
      toast.error("נא להזין מילת מפתח לזיהוי בתדפיס");
      return;
    }
    const catDef = EXPENSE_CATEGORIES_TREE.find((c) => c.key === newRuleCat);
    setRuleSaving(true);
    const res = await authedExpensesFetch("/api/accounting/expenses/rules", {
      method: "POST",
      body: JSON.stringify({
        keyword: newKeyword.trim(),
        vendor_display: newVendorDisplay.trim() || newKeyword.trim(),
        cost_group: catDef?.defaultCostGroup || "overhead",
        category: newRuleCat,
        subcategory: newRuleSubcat,
        vat_mode: newRuleVat,
        requires_invoice: newRuleVat !== "exempt",
        default_vehicle_id: newRuleVehicleId || null,
      }),
    });
    const data = await res.json().catch(() => null);
    setRuleSaving(false);

    if (!res.ok || !data?.ok) {
      toast.error(data?.message || "שמירת החוק נכשלה");
      return;
    }
    toast.success(`נוסף חוק אוטומטי עבור "${newKeyword.trim()}"`);
    setNewKeyword("");
    setNewVendorDisplay("");
    onRefresh();
  }

  async function handleDeleteRule(ruleId: string) {
    const res = await authedExpensesFetch(`/api/accounting/expenses/rules/${ruleId}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      toast.error("מחיקת החוק נכשלה");
      return;
    }
    toast.success("החוק הוסר");
    onRefresh();
  }

  const scanCatDef =
    EXPENSE_CATEGORIES_TREE.find((c) => c.key === scanCategory) ?? EXPENSE_CATEGORIES_TREE[0];
  const ruleCatDef =
    EXPENSE_CATEGORIES_TREE.find((c) => c.key === newRuleCat) ?? EXPENSE_CATEGORIES_TREE[0];

  return (
    <div className="space-y-3">
      {/* מתג 3 הכלים של קליטה חכמה ואוטומציה */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card p-3 shadow-2xs">
        <div className="inline-flex flex-wrap rounded-lg border border-border bg-muted/40 p-0.5">
          <button
            type="button"
            onClick={() => setSubTab("statement")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-extrabold transition-colors ${
              subTab === "statement"
                ? "bg-emerald-700 text-white shadow-2xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <FileSpreadsheet className="size-3.5" />
            <span>ייבוא תדפיס בנק / אשראי (Excel/CSV)</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab("invoice_scan")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-extrabold transition-colors ${
              subTab === "invoice_scan"
                ? "bg-indigo-700 text-white shadow-2xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Sparkles className="size-3.5" />
            <span>סורק חשבונית מס (PDF / צילום)</span>
          </button>

          <button
            type="button"
            onClick={() => setSubTab("rules")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-extrabold transition-colors ${
              subTab === "rules"
                ? "bg-slate-900 text-white shadow-2xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Settings2 className="size-3.5" />
            <span>חוקי תיוק קבועים ({num(rules.length)})</span>
          </button>
        </div>

        <p className="text-[11px] font-semibold text-muted-foreground">
          הבוט מונע רישום כפול של קבלני משנה והעברות קיימות ומזהה ספקים קבועים אוטומטית
        </p>
      </div>

      {/* =================================================================== */}
      {/* כלי 1: ייבוא תדפיס בנק או כרטיס אשראי                              */}
      {/* =================================================================== */}
      {subTab === "statement" ? (
        <div className="space-y-3">
          <div className="rounded-xl border border-border bg-card p-4 shadow-2xs">
            <div className="grid gap-3 sm:grid-cols-12 sm:items-end">
              <div className="sm:col-span-3">
                <Field label="סוג התדפיס המיובא" htmlFor="imp-pay-method">
                  <Select
                    id="imp-pay-method"
                    value={statementPaymentMethod}
                    onChange={(e) =>
                      setStatementPaymentMethod(e.target.value as ExpensePaymentMethod)
                    }
                  >
                    <option value="credit_card">פירוט כרטיס אשראי</option>
                    <option value="bank_transfer">תדפיס עו״ש בנק (העברות / הו״ק / צ׳קים)</option>
                    <option value="direct_debit">הוראות קבע</option>
                  </Select>
                </Field>
              </div>

              <div className="sm:col-span-3">
                <Field label="4 ספרות כרטיס / מס׳ חשבון (אופציונלי)" htmlFor="imp-acc-ref">
                  <Input
                    id="imp-acc-ref"
                    value={accountRef}
                    onChange={(e) => setAccountRef(e.target.value)}
                    placeholder="לדוגמה: 4580 או מרכנתיל"
                    className="num h-10"
                  />
                </Field>
              </div>

              <div className="sm:col-span-6">
                <input
                  ref={statementInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv,.txt"
                  onChange={handleStatementFileChange}
                  className="hidden"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    disabled={parsingBusy}
                    onClick={() => statementInputRef.current?.click()}
                    className="h-10 bg-emerald-700 px-4 font-extrabold text-white hover:bg-emerald-800"
                  >
                    {parsingBusy ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <Upload className="size-4" />
                    )}
                    {parsingBusy
                      ? "מנתח תדפיס ומצליב מול הוצאות קיימות…"
                      : "בחר קובץ Excel / CSV מהבנק או חברת האשראי"}
                  </Button>

                  {previewItems.length > 0 ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="h-10 text-xs"
                      onClick={() => {
                        setPreviewItems([]);
                        setLoadedFileName("");
                      }}
                    >
                      <RotateCcw className="size-3.5" /> נקה קובץ
                    </Button>
                  ) : null}
                </div>
              </div>
            </div>
          </div>

          {previewItems.length > 0 ? (
            <div className="space-y-3">
              {/* סרגל תוצאות הניתוח של הבוט */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-300 bg-emerald-50/70 p-3 text-xs">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="inline-flex items-center gap-1.5 font-black text-emerald-950">
                    <Bot className="size-4 text-emerald-700" />
                    <span>קובץ: {loadedFileName}</span>
                  </span>
                  <span className="rounded-full bg-white px-2.5 py-0.5 font-extrabold text-slate-900 ring-1 ring-emerald-200">
                    {num(previewStats.toCreate)} הוצאות חדשות ({money(previewStats.totalNewGross)})
                  </span>
                  {previewStats.toReconcile > 0 ? (
                    <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 font-extrabold text-indigo-950">
                      ✓ {num(previewStats.toReconcile)} שודכו להוצאה/קבלן קיים (ללא כפילות)
                    </span>
                  ) : null}
                  {previewStats.alreadyImported > 0 ? (
                    <span className="rounded-full bg-slate-200 px-2.5 py-0.5 font-bold text-slate-700">
                      {num(previewStats.alreadyImported)} כבר יובאו בעבר (מדולגים)
                    </span>
                  ) : null}
                  {skippedSourceRows > 0 ? (
                    <span className="text-[11px] text-muted-foreground">
                      (סוננו אוטומטית {skippedSourceRows} שורות זכות/סיכום)
                    </span>
                  ) : null}
                </div>

                <Button
                  type="button"
                  disabled={commitBusy || (previewStats.toCreate === 0 && previewStats.toReconcile === 0)}
                  onClick={() => void commitStatementImport()}
                  className="h-9 bg-slate-900 px-4 text-xs font-extrabold text-white hover:bg-slate-800"
                >
                  {commitBusy ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="size-4 text-emerald-400" />
                  )}
                  {commitBusy
                    ? "מייבא ליומן…"
                    : `אשר וייבא (${previewStats.toCreate + previewStats.toReconcile} שורות)`}
                </Button>
              </div>

              {/* טבלת עריכה ואישור לפני ייבוא */}
              <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
                <div className="max-h-[60vh] overflow-auto">
                  <table className="w-full min-w-[1080px] border-separate border-spacing-0 text-xs">
                    <thead>
                      <tr className="sticky top-0 z-10 bg-slate-900 text-[11px] font-extrabold text-white">
                        <th className="border-b border-slate-800 px-2.5 py-2 text-center">ייבא</th>
                        <th className="border-b border-slate-800 px-2.5 py-2 text-start">תאריך</th>
                        <th className="border-b border-slate-800 px-2.5 py-2 text-start">תיאור במקור ושם ספק</th>
                        <th className="border-b border-slate-800 px-2.5 py-2 text-start">סכום</th>
                        <th className="border-b border-slate-800 px-2.5 py-2 text-start">זיהוי הבוט / פעולה</th>
                        <th className="border-b border-slate-800 px-2.5 py-2 text-start">קטגוריה ושיוך</th>
                        <th className="border-b border-slate-800 px-2.5 py-2 text-center">מע״מ וחוק קבוע</th>
                      </tr>
                    </thead>
                    <tbody>
                      {previewItems.map((item) => {
                        const catDef =
                          EXPENSE_CATEGORIES_TREE.find((c) => c.key === item.category) ??
                          EXPENSE_CATEGORIES_TREE[0];

                        return (
                          <tr
                            key={item.row_index}
                            className={`transition-colors ${
                              item.skip
                                ? "bg-muted/35 opacity-55"
                                : item.action === "reconcile"
                                  ? "bg-indigo-50/40"
                                  : "hover:bg-muted/25"
                            }`}
                          >
                            <td className="border-b border-border/70 px-2.5 py-2 text-center align-middle">
                              <input
                                type="checkbox"
                                checked={!item.skip}
                                onChange={(e) =>
                                  updatePreviewItem(item.row_index, { skip: !e.target.checked })
                                }
                                className="size-4 rounded accent-emerald-600"
                              />
                            </td>

                            <td className="num whitespace-nowrap border-b border-border/70 px-2.5 py-2 font-bold">
                              {dateShort(item.expense_date)}
                            </td>

                            <td className="max-w-[230px] border-b border-border/70 px-2.5 py-2">
                              <Input
                                value={item.vendor_name}
                                disabled={item.skip || item.action === "reconcile"}
                                onChange={(e) =>
                                  updatePreviewItem(item.row_index, { vendor_name: e.target.value })
                                }
                                className="h-7 text-xs font-bold"
                              />
                              <p
                                className="mt-0.5 truncate text-[10px] text-muted-foreground"
                                title={item.raw_description}
                              >
                                במקור: {item.raw_description}
                              </p>
                            </td>

                            <td className="num whitespace-nowrap border-b border-border/70 px-2.5 py-2 font-black text-rose-700">
                              {money(item.amount_gross)}
                            </td>

                            <td className="border-b border-border/70 px-2.5 py-2">
                              {item.match_status === "already_imported" ? (
                                <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10.5px] font-bold text-slate-700">
                                  כבר יובא בעבר
                                </span>
                              ) : item.matched_expense ? (
                                <div className="space-y-1">
                                  <select
                                    value={item.action}
                                    disabled={item.skip}
                                    onChange={(e) =>
                                      updatePreviewItem(item.row_index, {
                                        action: e.target.value as "create" | "reconcile",
                                      })
                                    }
                                    className="h-7 rounded border border-indigo-300 bg-indigo-50 px-1.5 text-[11px] font-extrabold text-indigo-950"
                                  >
                                    <option value="reconcile">
                                      ✓ שדך להוצאה קיימת ({item.matched_expense.vendor_name})
                                    </option>
                                    <option value="create">צור כהוצאה חדשה נפרדת</option>
                                  </select>
                                </div>
                              ) : item.match_status === "rule_matched" ? (
                                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10.5px] font-extrabold text-emerald-900">
                                  <Sparkles className="size-3" /> זוהה חוק ({item.rule_keyword})
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10.5px] font-bold text-amber-950">
                                  <AlertTriangle className="size-3 text-amber-600" /> בדוק קטגוריה
                                </span>
                              )}
                            </td>

                            <td className="border-b border-border/70 px-2.5 py-2">
                              {item.action === "reconcile" ? (
                                <span className="text-[11px] font-semibold text-indigo-900">
                                  יסמן ״✓ בנק״ על ההוצאה הקיימת
                                </span>
                              ) : (
                                <div className="flex flex-wrap items-center gap-1">
                                  <select
                                    value={item.category}
                                    disabled={item.skip}
                                    onChange={(e) => {
                                      const nextCat = e.target.value;
                                      const def = EXPENSE_CATEGORIES_TREE.find(
                                        (c) => c.key === nextCat,
                                      );
                                      updatePreviewItem(item.row_index, {
                                        category: nextCat,
                                        subcategory: def?.subcategories[0] ?? "",
                                        cost_group: def?.defaultCostGroup ?? "overhead",
                                        vat_mode: def?.defaultVatMode ?? "standard",
                                        requires_invoice: def?.defaultVatMode !== "exempt",
                                      });
                                    }}
                                    className="h-7 rounded border border-border bg-background px-1.5 text-[11px] font-bold"
                                  >
                                    {EXPENSE_CATEGORIES_TREE.map((c) => (
                                      <option key={c.key} value={c.key}>
                                        {c.label}
                                      </option>
                                    ))}
                                  </select>

                                  <select
                                    value={item.subcategory}
                                    disabled={item.skip}
                                    onChange={(e) =>
                                      updatePreviewItem(item.row_index, {
                                        subcategory: e.target.value,
                                      })
                                    }
                                    className="h-7 max-w-[145px] rounded border border-border bg-background px-1.5 text-[11px]"
                                  >
                                    {catDef.subcategories.map((sub) => (
                                      <option key={sub} value={sub}>
                                        {sub}
                                      </option>
                                    ))}
                                  </select>

                                  {item.category === "vehicles" && vehicles.length > 0 ? (
                                    <select
                                      value={item.vehicle_id ?? ""}
                                      disabled={item.skip}
                                      onChange={(e) =>
                                        updatePreviewItem(item.row_index, {
                                          vehicle_id: e.target.value || null,
                                        })
                                      }
                                      className="h-7 rounded border border-indigo-200 bg-indigo-50/60 px-1.5 text-[10.5px] font-bold"
                                    >
                                      <option value="">רכב (אופציונלי)</option>
                                      {vehicles.map((v) => (
                                        <option key={v.id} value={v.id}>
                                          {v.name}
                                        </option>
                                      ))}
                                    </select>
                                  ) : null}
                                </div>
                              )}
                            </td>

                            <td className="whitespace-nowrap border-b border-border/70 px-2.5 py-2 text-center">
                              {item.action !== "reconcile" ? (
                                <div className="inline-flex items-center gap-2">
                                  <select
                                    value={item.vat_mode}
                                    disabled={item.skip}
                                    onChange={(e) => {
                                      const vm = e.target.value as ExpenseVatMode;
                                      updatePreviewItem(item.row_index, {
                                        vat_mode: vm,
                                        requires_invoice: vm !== "exempt",
                                      });
                                    }}
                                    className="h-7 rounded border border-border bg-background px-1.5 text-[10.5px] font-bold"
                                  >
                                    <option value="standard">18% מע״מ</option>
                                    <option value="exempt">0% ללא מע״מ</option>
                                  </select>

                                  {item.match_status === "needs_classification" ? (
                                    <label
                                      title="זכור ספק זה כחוק אוטומטי לייבוא הבא"
                                      className="inline-flex cursor-pointer items-center gap-1 text-[10.5px] font-bold text-indigo-800"
                                    >
                                      <input
                                        type="checkbox"
                                        checked={item.save_as_rule}
                                        onChange={(e) =>
                                          updatePreviewItem(item.row_index, {
                                            save_as_rule: e.target.checked,
                                          })
                                        }
                                        className="size-3.5 rounded accent-indigo-600"
                                      />
                                      <span>שמור חוק</span>
                                    </label>
                                  ) : null}
                                </div>
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-border bg-card py-10">
              <EmptyState
                icon={FileSpreadsheet}
                title="טען קובץ תנועות מהבנק או מחברת האשראי"
                description="הורד קובץ Excel או CSV מאתר הבנק (מרכנתיל/דיסקונט/פועלים/לאומי) או מחברת האשראי (מקס/ישראכרט/כאל) ובחר אותו למעלה."
              />
            </div>
          )}
        </div>
      ) : null}

      {/* =================================================================== */}
      {/* כלי 2: סריקת חשבונית מס בודדת (PDF / תמונה)                         */}
      {/* =================================================================== */}
      {subTab === "invoice_scan" ? (
        <div className="rounded-xl border border-border bg-card p-4 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-3">
            <div>
              <h3 className="text-sm font-black text-foreground">
                קליטת חשבונית מס או קבלה (PDF / תמונה)
              </h3>
              <p className="text-xs text-muted-foreground">
                מחלץ אוטומטית נתונים מקובצי PDF דיגיטליים, מציג את המסמך לצד הטופס ומזהה אם כבר קיימת שורת אשראי/בנק שממתינה לחשבונית זו
              </p>
            </div>

            <div>
              <input
                ref={scanInputRef}
                type="file"
                accept="application/pdf,image/*"
                onChange={handleInvoiceScanPick}
                className="hidden"
              />
              <Button
                type="button"
                disabled={scanBusy}
                onClick={() => scanInputRef.current?.click()}
                className="bg-indigo-700 font-extrabold text-white hover:bg-indigo-800"
              >
                {scanBusy ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Upload className="size-4" />
                )}
                {scanBusy ? "קורא מסמך…" : "בחר חשבונית PDF או תמונה"}
              </Button>
            </div>
          </div>

          {!scannedFile ? (
            <div className="py-10">
              <EmptyState
                icon={FileText}
                title="בחר קובץ חשבונית PDF או צילום קבלה"
                description="הקובץ יישמר בשרת ויוצמד לשורת ההוצאה עבור רואה החשבון."
                action={
                  <Button type="button" size="sm" onClick={() => scanInputRef.current?.click()}>
                    <Upload className="size-4" /> העלאת חשבונית
                  </Button>
                }
              />
            </div>
          ) : (
            <div className="mt-4 grid gap-4 lg:grid-cols-12">
              {/* תצוגה מקדימה של המסמך */}
              <div className="lg:col-span-6">
                <div className="overflow-hidden rounded-xl border border-border bg-muted/20 p-2">
                  <p className="mb-1.5 truncate text-xs font-bold text-foreground">
                    📄 {scannedFile.file_name}
                  </p>
                  {scannedFile.mime.includes("pdf") ? (
                    <iframe
                      src={scannedFile.data_url}
                      title={scannedFile.file_name}
                      className="h-[460px] w-full rounded-lg border border-border bg-white"
                    />
                  ) : (
                    <img
                      src={scannedFile.data_url}
                      alt={scannedFile.file_name}
                      className="mx-auto max-h-[460px] w-auto rounded-lg object-contain"
                    />
                  )}
                </div>
              </div>

              {/* טופס הנתונים שחולצו + הצעת שידוך להוצאה קיימת */}
              <div className="space-y-3 lg:col-span-6">
                {matchingMissingInvoiceExpenses.length > 0 ? (
                  <div className="space-y-2 rounded-xl border-2 border-indigo-300 bg-indigo-50/80 p-3 text-xs">
                    <p className="flex items-center gap-1.5 font-black text-indigo-950">
                      <Link2 className="size-4 text-indigo-700" />
                      <span>נמצאה הוצאה קיימת ביומן באותו סכום שחסרה לה חשבונית!</span>
                    </p>
                    {matchingMissingInvoiceExpenses.map((ex) => (
                      <div
                        key={ex.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-white px-2.5 py-2"
                      >
                        <div>
                          <span className="font-extrabold text-foreground">{ex.vendor_name}</span>
                          <span className="num text-muted-foreground">
                            {" "}
                            · {dateShort(ex.expense_date)} · {money(ex.amount_gross)}
                          </span>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          disabled={scanSaveBusy}
                          onClick={() => void attachScannedToExistingExpense(ex)}
                          className="h-7 bg-indigo-700 px-2.5 text-[11px] font-extrabold text-white hover:bg-indigo-800"
                        >
                          הצמד חשבונית לשורה זו
                        </Button>
                      </div>
                    ))}
                  </div>
                ) : null}

                <form onSubmit={saveScannedAsNewExpense} className="space-y-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="שם הספק *" htmlFor="sc-vendor">
                      <Input
                        id="sc-vendor"
                        value={scanVendor}
                        onChange={(e) => setScanVendor(e.target.value)}
                        className="h-10 font-bold"
                      />
                    </Field>
                    <Field label="סכום כולל מע״מ (₪) *" htmlFor="sc-amt">
                      <Input
                        id="sc-amt"
                        type="number"
                        min="0"
                        step="any"
                        inputMode="decimal"
                        value={scanAmountGross}
                        onChange={(e) => setScanAmountGross(e.target.value)}
                        className="num h-10 text-base font-black"
                      />
                    </Field>
                    <Field label="תאריך חשבונית" htmlFor="sc-date">
                      <Input
                        id="sc-date"
                        type="date"
                        value={scanDate}
                        onChange={(e) => setScanDate(e.target.value)}
                        className="h-10"
                      />
                    </Field>
                    <Field label="מס׳ חשבונית" htmlFor="sc-inv">
                      <Input
                        id="sc-inv"
                        value={scanInvoiceNum}
                        onChange={(e) => setScanInvoiceNum(e.target.value)}
                        className="num h-10"
                      />
                    </Field>
                    <Field label="קטגוריה" htmlFor="sc-cat">
                      <Select
                        id="sc-cat"
                        value={scanCategory}
                        onChange={(e) => {
                          const key = e.target.value;
                          setScanCategory(key);
                          const def = EXPENSE_CATEGORIES_TREE.find((c) => c.key === key);
                          if (def) {
                            setScanSubcategory(def.subcategories[0] ?? "");
                            setScanCostGroup(def.defaultCostGroup);
                            setScanVatMode(def.defaultVatMode);
                          }
                        }}
                      >
                        {EXPENSE_CATEGORIES_TREE.map((c) => (
                          <option key={c.key} value={c.key}>
                            {c.label}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="תת-קטגוריה" htmlFor="sc-subcat">
                      <Select
                        id="sc-subcat"
                        value={scanSubcategory}
                        onChange={(e) => setScanSubcategory(e.target.value)}
                      >
                        {scanCatDef.subcategories.map((sub) => (
                          <option key={sub} value={sub}>
                            {sub}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="יחס מע״מ" htmlFor="sc-vat">
                      <Select
                        id="sc-vat"
                        value={scanVatMode}
                        onChange={(e) => setScanVatMode(e.target.value as ExpenseVatMode)}
                      >
                        <option value="standard">18% מע״מ רגיל</option>
                        <option value="exempt">0% פטור / ללא מע״מ</option>
                      </Select>
                    </Field>
                    <Field label="אמצעי תשלום" htmlFor="sc-pay">
                      <Select
                        id="sc-pay"
                        value={scanPaymentMethod}
                        onChange={(e) =>
                          setScanPaymentMethod(e.target.value as ExpensePaymentMethod)
                        }
                      >
                        {(Object.keys(PAYMENT_METHOD_LABELS) as ExpensePaymentMethod[]).map((m) => (
                          <option key={m} value={m}>
                            {PAYMENT_METHOD_LABELS[m]}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="שיוך לרכב (אופציונלי)" htmlFor="sc-veh">
                      <Select
                        id="sc-veh"
                        value={scanVehicleId}
                        onChange={(e) => setScanVehicleId(e.target.value)}
                      >
                        <option value="">— ללא רכב —</option>
                        {vehicles.map((v) => (
                          <option key={v.id} value={v.id}>
                            🚛 {v.name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="שיוך לאירוע (אופציונלי)" htmlFor="sc-ev">
                      <Select
                        id="sc-ev"
                        value={scanEventId}
                        onChange={(e) => setScanEventId(e.target.value)}
                      >
                        <option value="">— ללא אירוע —</option>
                        {events.slice(0, 80).map((ev) => (
                          <option key={ev.id} value={ev.id}>
                            {ev.title} ({dateShort(ev.event_date)})
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </div>

                  <Field label="פירוט קצר (אופציונלי)" htmlFor="sc-desc">
                    <Input
                      id="sc-desc"
                      value={scanDescription}
                      onChange={(e) => setScanDescription(e.target.value)}
                      placeholder="מה נרכש בחשבונית…"
                      className="h-10"
                    />
                  </Field>

                  <div className="flex justify-end gap-2 pt-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setScannedFile(null)}
                      disabled={scanSaveBusy}
                    >
                      ביטול
                    </Button>
                    <Button
                      type="submit"
                      disabled={scanSaveBusy}
                      className="bg-rose-700 font-extrabold text-white hover:bg-rose-800"
                    >
                      {scanSaveBusy ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <Save className="size-4" />
                      )}
                      שמור כהוצאה חדשה עם החשבונית
                    </Button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </div>
      ) : null}

      {/* =================================================================== */}
      {/* כלי 3: ניהול חוקי תיוק אוטומטיים                                    */}
      {/* =================================================================== */}
      {subTab === "rules" ? (
        <div className="space-y-3">
          <form
            onSubmit={handleSaveRule}
            className="rounded-xl border border-border bg-card p-3.5 shadow-2xs"
          >
            <h3 className="mb-2.5 text-xs font-black text-foreground">
              הוספת חוק זיהוי אוטומטי לתדפיסי בנק ואשראי
            </h3>
            <div className="grid gap-2.5 sm:grid-cols-6 sm:items-end">
              <Field label="מילה בתדפיס הבנק/אשראי *" htmlFor="rl-kw">
                <Input
                  id="rl-kw"
                  value={newKeyword}
                  onChange={(e) => setNewKeyword(e.target.value)}
                  placeholder="לדוגמה: גבריאל טק"
                  className="h-9 text-xs font-bold"
                />
              </Field>
              <Field label="שם תצוגה נקי ביומן" htmlFor="rl-disp">
                <Input
                  id="rl-disp"
                  value={newVendorDisplay}
                  onChange={(e) => setNewVendorDisplay(e.target.value)}
                  placeholder="גבריאל-טק אלקטרוניקה"
                  className="h-9 text-xs"
                />
              </Field>
              <Field label="קטגוריה" htmlFor="rl-cat">
                <Select
                  id="rl-cat"
                  value={newRuleCat}
                  onChange={(e) => {
                    const k = e.target.value;
                    setNewRuleCat(k);
                    const def = EXPENSE_CATEGORIES_TREE.find((c) => c.key === k);
                    if (def) {
                      setNewRuleSubcat(def.subcategories[0] ?? "");
                      setNewRuleVat(def.defaultVatMode);
                    }
                  }}
                  className="h-9 text-xs"
                >
                  {EXPENSE_CATEGORIES_TREE.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="תת-קטגוריה" htmlFor="rl-sub">
                <Select
                  id="rl-sub"
                  value={newRuleSubcat}
                  onChange={(e) => setNewRuleSubcat(e.target.value)}
                  className="h-9 text-xs"
                >
                  {ruleCatDef.subcategories.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="מע״מ ורכב ברירת מחדל" htmlFor="rl-vat">
                <div className="flex gap-1.5">
                  <Select
                    id="rl-vat"
                    value={newRuleVat}
                    onChange={(e) => setNewRuleVat(e.target.value as ExpenseVatMode)}
                    className="h-9 text-xs"
                  >
                    <option value="standard">18% מע״מ</option>
                    <option value="exempt">0% פטור</option>
                  </Select>
                  {newRuleCat === "vehicles" && vehicles.length > 0 ? (
                    <Select
                      value={newRuleVehicleId}
                      onChange={(e) => setNewRuleVehicleId(e.target.value)}
                      className="h-9 text-xs"
                    >
                      <option value="">רכב…</option>
                      {vehicles.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name}
                        </option>
                      ))}
                    </Select>
                  ) : null}
                </div>
              </Field>
              <Button type="submit" disabled={ruleSaving} className="h-9 text-xs font-extrabold">
                <Plus className="size-3.5" /> הוסף חוק
              </Button>
            </div>
          </form>

          <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] border-separate border-spacing-0 text-xs">
                <thead>
                  <tr className="bg-slate-900 text-[11px] font-extrabold text-white">
                    <th className="border-b border-slate-800 px-3 py-2.5 text-start">מילת זיהוי בתדפיס</th>
                    <th className="border-b border-slate-800 px-3 py-2.5 text-start">שם ספק ביומן</th>
                    <th className="border-b border-slate-800 px-3 py-2.5 text-start">קטגוריה ותת-קטגוריה</th>
                    <th className="border-b border-slate-800 px-3 py-2.5 text-start">קבוצת עלות</th>
                    <th className="border-b border-slate-800 px-3 py-2.5 text-center">יחס מע״מ</th>
                    <th className="border-b border-slate-800 px-3 py-2.5 text-center">מחק</th>
                  </tr>
                </thead>
                <tbody>
                  {rules.map((r) => (
                    <tr key={r.id} className="hover:bg-muted/30">
                      <td className="border-b border-border/70 px-3 py-2 font-extrabold text-indigo-950">
                        &quot;{r.keyword}&quot;
                      </td>
                      <td className="border-b border-border/70 px-3 py-2 font-semibold">
                        {r.vendor_display || r.keyword}
                      </td>
                      <td className="border-b border-border/70 px-3 py-2">
                        <span className="font-bold">{categoryLabelHe(r.category)}</span>
                        {r.subcategory ? (
                          <span className="text-muted-foreground"> · {r.subcategory}</span>
                        ) : null}
                      </td>
                      <td className="border-b border-border/70 px-3 py-2 text-muted-foreground">
                        {COST_GROUP_LABELS[r.cost_group] ?? r.cost_group}
                      </td>
                      <td className="border-b border-border/70 px-3 py-2 text-center font-bold">
                        {r.vat_mode === "exempt" ? "0% פטור" : "18% רגיל"}
                      </td>
                      <td className="border-b border-border/70 px-3 py-2 text-center">
                        <button
                          type="button"
                          onClick={() => void handleDeleteRule(r.id)}
                          className="rounded p-1.5 text-muted-foreground hover:bg-red-50 hover:text-red-700"
                          title="מחק חוק"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
// END OF FILE - src/components/finance/expenses-import-panel.tsx
