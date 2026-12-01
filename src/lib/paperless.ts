import * as neonAuth from "@/integrations/neon/auth";
import { notifyDataChanged } from "@/lib/data-events";

export type PaperlessDocType = "payment_request" | "invoice" | "invoice_receipt" | "receipt";

export const PAPERLESS_DOC_LABELS: Record<PaperlessDocType, string> = {
  payment_request: "חשבון עסקה / דרישת תשלום (PDF מהמערכת — לפני תשלום)",
  invoice_receipt: "חשבונית מס קבלה ב-Paperless (לאחר תשלום בלבד)",
  invoice: "חשבונית מס קבלה ב-Paperless (סגירת עסקה)",
  receipt: "חשבונית מס קבלה ב-Paperless (קבלה לאחר תשלום)",
};

export type PaperlessStatusResponse = {
  ready: boolean;
  reason: string;
  message: string | null;
  keyPresent: boolean;
  configured: boolean;
  environment: string;
  baseUrl: string;
  documentPath: string;
  companyName: string | null;
};

async function buildAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  try {
    const getToken = (neonAuth as { getAccessToken?: () => Promise<string | null> }).getAccessToken;
    const token = getToken ? await getToken() : null;
    if (token) {
      headers.authorization = `Bearer ${token}`;
      return headers;
    }
  } catch {
    // fallback to /api/auth/token
  }
  try {
    const res = await fetch("/api/auth/token", { credentials: "include" });
    if (res.ok) {
      const data = (await res.json()) as { token?: string };
      if (data?.token) headers.authorization = `Bearer ${data.token}`;
    }
  } catch {
    // ignore
  }
  return headers;
}

export async function fetchPaperlessStatus(): Promise<PaperlessStatusResponse> {
  const headers = await buildAuthHeaders();
  const res = await fetch("/api/paperless/status", { method: "GET", headers, credentials: "include" });
  if (!res.ok) throw new Error("לא הצלחנו לבדוק את סטטוס החיבור ל-Paperless");
  return (await res.json()) as PaperlessStatusResponse;
}

export async function savePaperlessConfig(input: {
  apiKey?: string;
  environment?: "production" | "sandbox";
  baseUrl?: string;
  documentPath?: string;
}): Promise<PaperlessStatusResponse> {
  const headers = await buildAuthHeaders();
  const res = await fetch("/api/paperless/settings", {
    method: "POST",
    headers,
    credentials: "include",
    body: JSON.stringify(input),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.message || "שמירת הגדרות Paperless נכשלה");
  return data as PaperlessStatusResponse;
}

export async function probePaperlessConnection(): Promise<{ ok: boolean; message: string }> {
  const headers = await buildAuthHeaders();
  const res = await fetch("/api/paperless/probe", { method: "POST", headers, credentials: "include" });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    return { ok: false, message: data?.message || "בדיקת החיבור נכשלה — ודא שמפתח ה-API הוזן ונשמר" };
  }
  if (data?.ok) {
    return { ok: true, message: "החיבור לשרת Paperless תקין ומפתח ה-API אומת בהצלחה" };
  }
  const detail = data?.results?.[0]?.message || "שרת Paperless דחה את הבקשה";
  return { ok: false, message: detail };
}

function mountInteractiveModal<T>(render: (box: HTMLDivElement, resolve: (val: T) => void) => void): Promise<T> {
  return new Promise<T>((resolve) => {
    const overlay = document.createElement("div");
    overlay.dir = "rtl";
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,0.62);display:flex;align-items:center;justify-content:center;padding:16px;pointer-events:auto;font-family:inherit;";

    const stopTrap = (e: Event) => e.stopPropagation();
    for (const evt of ["focusin", "mousedown", "pointerdown", "click", "keydown", "keyup"]) {
      overlay.addEventListener(evt, stopTrap);
    }

    const box = document.createElement("div");
    box.style.cssText =
      "background:#ffffff;color:#0f172a;border-radius:16px;max-width:460px;width:100%;padding:24px;box-shadow:0 20px 50px rgba(15,23,42,0.3);border:1px solid #e2e8f0;pointer-events:auto;";
    overlay.appendChild(box);
    document.body.appendChild(overlay);

    let done = false;
    const finish = (val: T) => {
      if (done) return;
      done = true;
      overlay.remove();
      resolve(val);
    };

    render(box, finish);
  });
}

function promptConfirmPaidModal(info: { eventStatus?: string; clientName?: string; grandTotal?: number }): Promise<boolean> {
  if (typeof document === "undefined") return Promise.resolve(false);
  const statusText = info.eventStatus || "ממתין לתשלום";
  const amountText = Number(info.grandTotal ?? 0).toLocaleString("he-IL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  return mountInteractiveModal<boolean>((box, finish) => {
    const title = document.createElement("h3");
    title.style.cssText = "margin:0 0 10px;font-size:18px;font-weight:700;color:#0f172a;";
    title.textContent = "אישור קבלת תשלום לפני הפקת חשבונית מס/קבלה";

    const desc = document.createElement("p");
    desc.style.cssText = "margin:0 0 14px;font-size:14px;line-height:1.6;color:#334155;";
    desc.textContent = `האירוע של "${info.clientName || "הלקוח"}" (₪${amountText}) רשום כרגע בסטטוס "${statusText}". הפקת חשבונית מס/קבלה ב-Paperless יוצרת אירוע מע"מ ומיועדת אך ורק לאחר שהתשלום התקבל בפועל.`;

    const tip = document.createElement("div");
    tip.style.cssText =
      "margin:0 0 18px;padding:10px 12px;border-radius:10px;background:#eff6ff;border:1px solid #bfdbfe;font-size:13px;color:#1e3a8a;";
    tip.textContent = "אם טרם התקבל תשלום — לחץ 'ביטול' ובחר בסוג המסמך 'חשבון עסקה / דרישת תשלום'.";

    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap;";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.style.cssText =
      "padding:9px 16px;border-radius:10px;border:1px solid #cbd5e1;background:#fff;color:#334155;font-size:14px;font-weight:600;cursor:pointer;";
    cancelBtn.textContent = "ביטול";
    cancelBtn.onclick = () => finish(false);

    const okBtn = document.createElement("button");
    okBtn.type = "button";
    okBtn.style.cssText =
      "padding:9px 16px;border-radius:10px;border:0;background:#16a34a;color:#fff;font-size:14px;font-weight:700;cursor:pointer;";
    okBtn.textContent = "התשלום התקבל — סמן כ'שולם' והמשך";
    okBtn.onclick = () => finish(true);

    actions.append(cancelBtn, okBtn);
    box.append(title, desc, tip, actions);
  });
}

function promptMissingTaxIdModal(info: {
  clientName?: string;
  netBeforeVat?: number;
  requiresAllocation?: boolean;
}): Promise<{ action: "save_tax"; taxId: string } | { action: "private" } | { action: "cancel" }> {
  if (typeof document === "undefined") return Promise.resolve({ action: "cancel" });
  const netText = Number(info.netBeforeVat ?? 0).toLocaleString("he-IL", { maximumFractionDigits: 0 });

  return mountInteractiveModal((box, finish) => {
    const title = document.createElement("h3");
    title.style.cssText = "margin:0 0 8px;font-size:18px;font-weight:700;color:#b91c1c;";
    title.textContent = "חסר מספר ח.פ / עוסק מורשה ללקוח";

    const desc = document.createElement("p");
    desc.style.cssText = "margin:0 0 12px;font-size:14px;line-height:1.55;color:#334155;";
    desc.textContent = `בכרטיס הלקוח "${info.clientName || "לקוח"}" לא מופיע ח.פ / עוסק מורשה. הזן את המספר כעת כדי שיישמר אוטומטית בכרטיס הלקוח ויופיע על החשבונית ב-Paperless:`;

    box.append(title, desc);

    if (info.requiresAllocation) {
      const warn = document.createElement("div");
      warn.style.cssText =
        "margin:0 0 14px;padding:10px 12px;border-radius:10px;background:#fef2f2;border:1px solid #fecaca;font-size:13px;font-weight:600;color:#991b1b;";
      warn.textContent = `שים לב: סכום העסקה (₪${netText} לפני מע"מ) מעל 5,000 ₪ — ללא הזנת ח.פ לא יונפק מספר הקצאה מרשות המסים!`;
      box.appendChild(warn);
    }

    const input = document.createElement("input");
    input.type = "text";
    input.inputMode = "numeric";
    input.dir = "ltr";
    input.placeholder = "לדוגמה: 515000000 (9 ספרות)";
    input.style.cssText =
      "width:100%;padding:10px 12px;border-radius:10px;border:1.5px solid #94a3b8;font-size:15px;margin-bottom:6px;text-align:left;box-sizing:border-box;";

    const errEl = document.createElement("div");
    errEl.style.cssText = "min-height:20px;font-size:12.5px;color:#dc2626;margin-bottom:10px;";

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.style.cssText =
      "width:100%;padding:10px 16px;border-radius:10px;border:0;background:#2563eb;color:#fff;font-size:14.5px;font-weight:700;cursor:pointer;margin-bottom:10px;";
    saveBtn.textContent = "שמור ח.פ בכרטיס הלקוח והפק חשבונית ב-Paperless";

    const submitTax = () => {
      const digits = input.value.replace(/\D/g, "");
      if (!/^\d{8,9}$/.test(digits)) {
        errEl.textContent = "יש להזין מספר ח.פ / ע.מ תקין בן 8 או 9 ספרות";
        input.focus();
        return;
      }
      finish({ action: "save_tax", taxId: digits.padStart(9, "0") });
    };

    saveBtn.onclick = submitTax;
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submitTax();
      }
    });

    const bottomRow = document.createElement("div");
    bottomRow.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding-top:6px;border-top:1px solid #e2e8f0;";

    const clientsLink = document.createElement("button");
    clientsLink.type = "button";
    clientsLink.style.cssText =
      "background:none;border:0;color:#2563eb;font-size:13px;font-weight:600;cursor:pointer;text-decoration:underline;padding:4px 0;";
    clientsLink.textContent = "מעבר לעריכת כרטיס לקוח";
    clientsLink.onclick = () => {
      finish({ action: "cancel" });
      window.location.href = "/clients";
    };

    const privateBtn = document.createElement("button");
    privateBtn.type = "button";
    privateBtn.style.cssText =
      "background:none;border:0;color:#64748b;font-size:12.5px;cursor:pointer;text-decoration:underline;padding:4px 0;";
    privateBtn.textContent = "לקוח פרטי (הפק ללא ח.פ)";
    privateBtn.onclick = () => finish({ action: "private" });

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.style.cssText =
      "padding:6px 12px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#334155;font-size:13px;cursor:pointer;";
    cancelBtn.textContent = "סגור";
    cancelBtn.onclick = () => finish({ action: "cancel" });

    bottomRow.append(clientsLink, privateBtn, cancelBtn);
    box.append(input, errEl, saveBtn, bottomRow);
    setTimeout(() => input.focus(), 40);
  });
}

export async function issuePaperlessDocument(input: {
  quoteId: string;
  docType: PaperlessDocType;
  dueDate?: string | null;
  confirmReissue?: boolean;
  confirmPaid?: boolean;
  taxId?: string;
  allowPrivateCustomer?: boolean;
}): Promise<
  | { ok: true; docNumber: string | null; docUrl: string | null; externalId: string | null }
  | { ok: false; error: string; message: string }
> {
  const headers = await buildAuthHeaders();
  const res = await fetch("/api/paperless/issue", {
    method: "POST",
    headers,
    credentials: "include",
    body: JSON.stringify(input),
  });
  const data = await res.json().catch(() => null);

  if (!res.ok || !data?.ok) {
    if (data?.error === "not_paid" && !input.confirmPaid) {
      const confirmed = await promptConfirmPaidModal(data);
      if (!confirmed) {
        return { ok: false, error: "cancelled", message: "ההפקה בוטלה — להפקת דרישת תשלום לפני קבלת הכסף בחר 'חשבון עסקה'" };
      }
      return issuePaperlessDocument({ ...input, confirmPaid: true });
    }

    if (data?.error === "missing_tax_id" && !input.taxId && !input.allowPrivateCustomer) {
      const choice = await promptMissingTaxIdModal(data);
      if (choice.action === "save_tax") {
        return issuePaperlessDocument({ ...input, taxId: choice.taxId });
      }
      if (choice.action === "private") {
        return issuePaperlessDocument({ ...input, allowPrivateCustomer: true });
      }
      return { ok: false, error: "missing_tax_id", message: "ההפקה נעצרה עד להשלמת ח.פ / עוסק מורשה ללקוח" };
    }

    return {
      ok: false,
      error: data?.error || "provider",
      message: data?.message || "הפקת המסמך נכשלה",
    };
  }

  notifyDataChanged(["quotes", "events", "clients"]);

  const docUrl: string | null = data.document?.docUrl ?? null;
  if (input.docType === "payment_request" && docUrl && typeof window !== "undefined") {
    window.open(docUrl, "_blank", "noopener");
  }

  return {
    ok: true,
    docNumber: data.document?.docNumber ?? null,
    docUrl,
    externalId: data.document?.externalId ?? null,
  };
}
// END OF FILE - src/lib/paperless.ts
