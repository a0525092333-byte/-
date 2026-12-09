import { useEffect, useRef, useState } from "react";
import { Building2, Mail, Paperclip, Plus, UserCheck, Users, X } from "lucide-react";
import { Dialog } from "@/components/ui/overlay";
import { Button } from "@/components/ui/button";
import { Field, Select, Textarea } from "@/components/ui/controls";
import { Input } from "@/components/ui/input";
import {
  EMAIL_REGEX,
  OFFICIAL_OFFICE_EMAIL,
  fetchQuoteCcEmails,
  fetchReplyAgents,
  parseEmailInput,
  sendQuoteEmail,
  uniqueEmails,
  type ReplyAgent,
} from "@/lib/quote-email";
import type { Quote } from "@/lib/types";

type CcItem = {
  email: string;
  checked: boolean;
  permanent: boolean;
};

export function QuoteEmailDialog({
  open,
  onOpenChange,
  quote,
  defaultEmail,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  quote: Quote | null;
  defaultEmail: string;
}) {
  const [to, setTo] = useState(defaultEmail);
  const [officeEmail, setOfficeEmail] = useState(OFFICIAL_OFFICE_EMAIL);
  const [agents, setAgents] = useState<ReplyAgent[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const [ccItems, setCcItems] = useState<CcItem[]>([]);
  const [loadingSettings, setLoadingSettings] = useState(false);
  const [extraCcInput, setExtraCcInput] = useState("");
  const [ccError, setCcError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentResult, setSentResult] = useState<{
    to: string;
    cc: string[];
    replyTo: string[];
    replyAgent: ReplyAgent | null;
  } | null>(null);
  const defaultEmailRef = useRef(defaultEmail);

  useEffect(() => {
    defaultEmailRef.current = defaultEmail;
  }, [defaultEmail]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setTo(defaultEmailRef.current);
    setSelectedAgentId("");
    setMessage("");
    setError(null);
    setCcError(null);
    setExtraCcInput("");
    setSentResult(null);
    setLoadingSettings(true);

    Promise.all([fetchQuoteCcEmails(), fetchReplyAgents()]).then(([savedCc, replyConfig]) => {
      if (cancelled) return;
      setCcItems(savedCc.map((email) => ({ email, checked: true, permanent: true })));
      setOfficeEmail(replyConfig.officeEmail || OFFICIAL_OFFICE_EMAIL);
      setAgents(replyConfig.agents);
      setLoadingSettings(false);
    });

    return () => {
      cancelled = true;
    };
  }, [open]);

  function toggleCc(email: string) {
    setCcItems((prev) =>
      prev.map((item) => (item.email === email ? { ...item, checked: !item.checked } : item)),
    );
  }

  function removeOneTimeCc(email: string) {
    setCcItems((prev) => prev.filter((item) => item.email !== email));
  }

  function handleAddOneTimeCc() {
    setCcError(null);
    const parsed = parseEmailInput(extraCcInput);
    if (!parsed.length) return;
    const invalid = parsed.find((addr) => !EMAIL_REGEX.test(addr));
    if (invalid) {
      setCcError(`כתובת אימייל לא תקינה: ${invalid}`);
      return;
    }
    setCcItems((prev) => {
      const next = [...prev];
      for (const addr of parsed) {
        const existingIdx = next.findIndex((item) => item.email === addr);
        if (existingIdx >= 0) {
          next[existingIdx] = { ...next[existingIdx], checked: true };
        } else {
          next.push({ email: addr, checked: true, permanent: false });
        }
      }
      return next;
    });
    setExtraCcInput("");
  }

  async function send() {
    if (!quote) return;
    const email = to.trim().toLowerCase();
    if (!EMAIL_REGEX.test(email)) {
      setError("נא להזין כתובת אימייל תקינה ללקוח");
      return;
    }

    let pendingExtra: string[] = [];
    if (extraCcInput.trim()) {
      pendingExtra = parseEmailInput(extraCcInput);
      const invalid = pendingExtra.find((addr) => !EMAIL_REGEX.test(addr));
      if (invalid) {
        setCcError(`כתובת אימייל בעותק אינה תקינה: ${invalid}`);
        return;
      }
    }

    const selectedCc = uniqueEmails(
      [...ccItems.filter((item) => item.checked).map((item) => item.email), ...pendingExtra],
      email,
    );

    setBusy(true);
    setError(null);
    setCcError(null);
    const result = await sendQuoteEmail(quote.id, email, message, selectedCc, selectedAgentId || null);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setSentResult({
      to: result.to,
      cc: result.cc,
      replyTo: result.replyTo,
      replyAgent: result.replyAgent,
    });
  }

  const chosenAgent = agents.find((a) => a.id === selectedAgentId) ?? null;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="שליחת הצעה ללקוח במייל"
      description={quote ? `הצעת מחיר מס׳ ${quote.quote_number}` : undefined}
      footer={
        sentResult ? (
          <div className="flex justify-end">
            <Button type="button" onClick={() => onOpenChange(false)}>
              סגירה
            </Button>
          </div>
        ) : (
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              ביטול
            </Button>
            <Button type="button" onClick={send} disabled={busy || !quote}>
              <Mail className="size-4" /> {busy ? "שולח…" : "שלח מהמשרד"}
            </Button>
          </div>
        )
      }
    >
      {sentResult ? (
        <div className="space-y-3">
          <p className="text-sm font-semibold text-emerald-700">ההצעה נשלחה בהצלחה ממייל המשרד</p>
          <p className="text-sm text-muted-foreground">
            נשלחה אל <span dir="ltr" className="font-medium text-foreground">{sentResult.to}</span> עם קובץ PDF מצורף.
          </p>
          <p className="text-xs text-muted-foreground">
            כתובות למענה מהלקוח (השב / השב לכולם):{" "}
            <span dir="ltr" className="font-semibold text-foreground">{sentResult.replyTo.join(", ")}</span>
          </p>
          {sentResult.cc.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              עותק גלוי (CC): <span dir="ltr" className="font-medium text-foreground">{sentResult.cc.join(", ")}</span>
            </p>
          ) : null}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-2 text-xs text-indigo-950">
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <Building2 className="size-3.5 text-indigo-700" />
              נשלח ממייל המשרד הרשמי:
            </span>
            <span dir="ltr" className="font-bold text-indigo-900">{officeEmail}</span>
          </div>

          <Field label="אימייל הלקוח *" htmlFor="quote-email-to" error={error ?? undefined}>
            <Input
              id="quote-email-to"
              type="email"
              dir="ltr"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="h-11 text-start"
              placeholder="client@example.com"
            />
          </Field>

          {/* בחירת סוכן למענה מתוך הרשימה הקבועה שנבנתה בפרופיל האישי */}
          <div className="space-y-2 rounded-lg border border-emerald-200/90 bg-emerald-50/40 p-3">
            <label htmlFor="quote-reply-agent" className="inline-flex items-center gap-1.5 text-xs font-bold text-foreground">
              <UserCheck className="size-3.5 text-emerald-700" />
              לאיזה סוכן הלקוח יגיב? (נוסף למענה המשרד בלחיצה על &quot;השב לכולם&quot;)
            </label>
            <Select
              id="quote-reply-agent"
              value={selectedAgentId}
              onChange={(e) => setSelectedAgentId(e.target.value)}
              className="h-10 bg-background text-xs font-medium"
            >
              <option value="">משרד בלבד — ללא סוכן נוסף ({officeEmail})</option>
              {agents.map((ag) => (
                <option key={ag.id} value={ag.id}>
                  {ag.name} — {ag.email}
                </option>
              ))}
            </Select>
            {chosenAgent ? (
              <p className="text-[11px] leading-relaxed text-emerald-900">
                ✓ המייל של <strong>{chosenAgent.name}</strong> (<span dir="ltr">{chosenAgent.email}</span>) יצורף לעותק הגלוי ולכתובת המענה יחד עם <span dir="ltr">{officeEmail}</span>, כך שכל תשובה של הלקוח תגיע גם למשרד וגם לסוכן.
              </p>
            ) : agents.length === 0 && !loadingSettings ? (
              <p className="text-[11px] text-muted-foreground">
                ניתן להוסיף סוכני מכירות קבועים לבחירה בדף &quot;הפרופיל שלי&quot;.
              </p>
            ) : null}
          </div>

          <div className="space-y-2.5 rounded-lg border border-border bg-muted/25 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <Users className="size-3.5 text-muted-foreground" />
                עותק גלוי נוסף (CC — נמענים קבועים וחד-פעמיים)
              </span>
            </div>

            {loadingSettings ? (
              <p className="text-xs text-muted-foreground">טוען נמענים קבועים…</p>
            ) : ccItems.length > 0 ? (
              <div className="space-y-1.5">
                {ccItems.map((item) => (
                  <div
                    key={item.email}
                    className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-background px-2.5 py-1.5 text-xs"
                  >
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={item.checked}
                        onChange={() => toggleCc(item.email)}
                        className="size
