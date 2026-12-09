import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Copy,
  ExternalLink,
  FileText,
  Loader2,
  MessageCircle,
  MessageSquarePlus,
  Phone,
  Send,
} from "lucide-react";
import { toast } from "sonner";
import { Dialog } from "@/components/ui/overlay";
import { Button } from "@/components/ui/button";
import { Field, Textarea } from "@/components/ui/controls";
import { Input } from "@/components/ui/input";
import { getAccessToken } from "@/integrations/neon/auth";
import { useClients, useCompanySettings } from "@/hooks/use-data";
import { listContacts } from "@/lib/client-contacts";
import { dateShort } from "@/lib/format";

export type QuoteWhatsappTarget = {
  id: string;
  quote_number: string;
  client_id?: string | null;
  client_name: string;
  venue?: string | null;
  event_date?: string | null;
  event_contact_name?: string | null;
  event_contact_phone?: string | null;
  notes?: string | null;
};

type OfficeWaStatus = {
  configured: boolean;
  authorized: boolean;
  state: string;
  message: string;
};

export function normalizeWhatsappDigits(phone: string | null | undefined): string | null {
  const digits = String(phone ?? "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("972")) return digits.length >= 11 ? digits : null;
  if (digits.startsWith("0")) return digits.length >= 9 ? `972${digits.slice(1)}` : null;
  return digits.length >= 9 ? `972${digits}` : null;
}

async function authHeaders(): Promise<Record<string, string>> {
  const token = await getAccessToken().catch(() => null);
  return {
    "content-type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

async function fetchOfficeWhatsappStatus(): Promise<OfficeWaStatus> {
  try {
    const res = await fetch("/api/whatsapp/quote-status", {
      method: "GET",
      headers: await authHeaders(),
      cache: "no-store",
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      return {
        configured: false,
        authorized: false,
        state: "error",
        message: data?.message || "לא הצלחנו לבדוק את חיבור וואטסאפ המשרד",
      };
    }
    return {
      configured: Boolean(data.configured),
      authorized: Boolean(data.authorized),
      state: String(data.state || "unknown"),
      message: String(data.message || ""),
    };
  } catch {
    return {
      configured: false,
      authorized: false,
      state: "network_error",
      message: "שגיאת תקשורת בבדיקת וואטסאפ המשרד",
    };
  }
}

async function fetchQuotePdfLink(quoteId: string): Promise<{ ok: true; pdfUrl: string } | { ok: false; message: string }> {
  try {
    const res =
