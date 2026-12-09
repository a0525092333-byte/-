import { useEffect, useMemo, useRef, useState } from "react";
import { Building2, Mail, Paperclip, Plus, UserCheck, Users, X } from "lucide-react";
import { useSession } from "@/hooks/use-session";
import { Dialog } from "@/components/ui/overlay";
import { Button } from "@/components/ui/button";
import { Field, Select, Textarea } from "@/components/ui/controls";
import { Input } from "@/components/ui/input";
import {
  EMAIL_REGEX,
  OFFICE_EMAIL,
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
  const { profile } = useSession();
  const [to, setTo] = useState(defaultEmail);
  const [agents, setAgents] = useState<ReplyAgent[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const [ccItems, setCcItems] = useState<CcItem[]>([]);
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [extraCcInput, setExtraCcInput] = useState("");
  const [ccError, setCcError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentResult, setSentResult] = useState<{ to: string; cc: string[]; replyTo: string[] } | null>(null);
  const defaultEmailRef = useRef(defaultEmail);

  useEffect(() => {
    defaultEmailRef.current = defaultEmail;
  }, [defaultEmail]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setTo(defaultEmailRef.current);
    setMessage("");
    setError(null);
    setCcError(null);
    setExtraCcInput("");
    setSentResult(null);
    setSelectedAgentId("");
    setLoadingMeta(true);

    Promise.all([fetchQuoteCcEmails(), fetchReplyAgents()]).then(([savedCc, savedAgents]) => {
      if (cancelled) return;
      setCcItems(
        savedCc
          .filter((addr) => addr.toLowerCase() !== OFFICE_EMAIL)
          .map((email) => ({ email, checked: true, permanent: true })),
      );
      setAgents(savedAgents);

      const myEmail = profile?.email?.trim().toLowerCase() || "";
      const matchingAgent = myEmail ? savedAgents.find((a) => a.email === myEmail) : undefined;
      setSelectedAgentId(matchingAgent ? matchingAgent.id : "");
      setLoadingMeta(false);
    });

    return () => {
      cancelled = true;
    };
  }, [open, profile?.email]);

  const selectedAgent = useMemo(
    () => agents.find((a) => a.id === selectedAgentId) ?? null,
    [agents, selectedAgentId],
  );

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
        if (addr === OFFICE_EMAIL) continue;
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
      [
        OFFICE_EMAIL,
        ...(selectedAgent ? [selectedAgent.email] : []),
        ...ccItems.filter((item) => item.checked).map((item) => item.email),
        ...pendingExtra,
      ],
      email,
    );

    setBusy(true);
    setError(null);
    setCcError(null);
    const result = await sendQuoteEmail(
      quote.id,
      email,
      message,
      selectedCc,
      selectedAgent ? { name: selectedAgent.name, email: selectedAgent.email } : null,
    );
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setSentResult({ to: result.to, cc: result.cc, replyTo: result.replyTo });
  }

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
            כתובות למענה (&quot;השב&quot; / &quot;השב לכולם&quot;):{" "}
            <span dir="ltr" className="font-medium text-foreground">{sentResult.replyTo.join(", ")}</span>
          </p>
          {sentResult.cc.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              עותק גלוי (CC): <span dir="ltr" className="font-medium text-foreground">{sentResult.cc.join(", ")}</span>
            </p>
          ) : null}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50/60 px-3 py-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-indigo-950">
              <Building2 className="size-3.5 text-indigo-700" />
              נשלח מכתובת המשרד הרשמית:
            </span>
            <span dir="ltr" className="font-bold text-indigo-900">{OFFICE_EMAIL}</span>
          </div>

          <Field label="אימייל הלקוח *" htmlFor="quote-email-to" error={error ?? undefined}>
            <Input
              id="quote-email-to"
              type="email"
              dir="ltr"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="h-10 text-start"
              placeholder="client@example.com"
            />
          </Field>

          <Field
            label="לאיזה סוכן יחזור מענה מהלקוח? (מתווסף למענה ולעותק גלוי עבור 'השב לכולם')"
            htmlFor="quote-reply-agent"
            hint="מייל המשרד תמיד מקבל את המענה; בחירת סוכן מצרפת גם אותו למענה ול-CC"
          >
            <div className="relative">
              <Select
                id="quote-reply-agent"
                value={selectedAgentId}
                onChange={(e) => setSelectedAgentId(e.target.value)}
                disabled={loadingMeta}
                className="h-10"
              >
                <option value="">משרד בלבד ({OFFICE_EMAIL} — ללא סוכן נוסף)</option>
                {agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name} — {agent.email}
                  </option>
                ))}
              </Select>
            </div>
            {selectedAgent ? (
              <p className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                <UserCheck className="size-3.5" />
                מענה מהלקוח יגיע גם ל-{OFFICE_EMAIL} וגם ל-{selectedAgent.name} ({selectedAgent.email})
              </p>
            ) : agents.length === 0 && !loadingMeta ? (
              <p className="mt-1 text-[11px] text-muted-foreground">
                ניתן להוסיף רשימת סוכנים קבועה במסך &quot;הפרופיל שלי&quot; בתפריט.
              </p>
            ) : null}
          </Field>

          <div className="space-y-2.5 rounded-lg border border-border bg-muted/25 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <Users className="size-3.5 text-muted-foreground" />
                נמענים בעותק גלוי (CC — עבור &quot;השב לכולם&quot;)
              </span>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 rounded-md border border-indigo-200/80 bg-indigo-50/40 px-2.5 py-1.5 text-xs">
                <span dir="ltr" className="truncate font-semibold text-indigo-950">{OFFICE_EMAIL}</span>
                <span className="shrink-0 rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold text-indigo-800">
                  מייל משרד (תמיד)
                </span>
              </div>

              {selectedAgent && selectedAgent.email !== OFFICE_EMAIL ? (
                <div className="flex items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50/50 px-2.5 py-1.5 text-xs">
                  <span className="truncate font-semibold text-emerald-950">
                    {selectedAgent.name} · <span dir="ltr">{selectedAgent.email}</span>
                  </span>
                  <span className="shrink-0 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                    סוכן נבחר
                  </span>
                </div>
              ) : null}

              {loadingMeta ? (
                <p className="text-xs text-muted-foreground">טוען נמענים קבועים…</p>
              ) : (
                ccItems
                  .filter((item) => item.email !== selectedAgent?.email)
                  .map((item) => (
                    <div
                      key={item.email}
                      className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-background px-2.5 py-1.5 text-xs"
                    >
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={item.checked}
                          onChange={() => toggleCc(item.email)}
                          className="size-4 cursor-pointer rounded border-border accent-primary"
                        />
                        <span
                          dir="ltr"
                          className={`truncate ${item.checked ? "font-medium text-foreground" : "text-muted-foreground line-through"}`}
                        >
                          {item.email}
                        </span>
                      </label>
                      {item.permanent ? (
                        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          קבוע
                        </span>
                      ) : (
                        <div className="flex shrink-0 items-center gap-1">
                          <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-700">
                            חד-פעמי
                          </span>
                          <button
                            type="button"
                            onClick={() => removeOneTimeCc(item.email)}
                            title="הסר כתובת חד-פעמית"
                            className="rounded p-0.5 text-muted-foreground hover:text-red-600"
                          >
                            <X className="size-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  ))
              )}
            </div>

            <div className="flex gap-2 pt-1">
              <Input
                id="quote-email-extra-cc"
                type="text"
                inputMode="email"
                dir="ltr"
                value={extraCcInput}
                onChange={(e) => {
                  setExtraCcInput(e.target.value);
                  if (ccError) setCcError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddOneTimeCc();
                  }
                }}
                placeholder="הוסף כתובת חד-פעמית נוספת לעותק (CC)…"
                className="h-9 flex-1 text-start text-xs"
              />
              <Button
                type="button"
                variant="outline"
                onClick={handleAddOneTimeCc}
                disabled={!extraCcInput.trim()}
              >
                <Plus className="size-3.5" /> הוסף
              </Button>
            </div>

            {ccError ? (
              <p role="alert" className="text-xs font-medium text-red-600">
                {ccError}
              </p>
            ) : null}
          </div>

          <Field label="הודעה ללקוח (אופציונלי)" htmlFor="quote-email-message">
            <Textarea
              id="quote-email-message"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="הודעה קצרה שתופיע בגוף המייל מעל הקובץ המצורף"
            />
          </Field>
          <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            <Paperclip className="size-4 shrink-0" />
            <span>קובץ מצורף: הצעת-מחיר-{quote?.quote_number}.pdf (PDF)</span>
          </div>
        </div>
      )}
    </Dialog>
  );
}
// END OF FILE - src/components/quotes/quote-email-dialog.tsx
