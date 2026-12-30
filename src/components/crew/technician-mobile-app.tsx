import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpDown,
  Building2,
  CalendarDays,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  List,
  LogOut,
  MapPin,
  MoreHorizontal,
  Navigation,
  Phone,
  Play,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Square,
  Trash2,
  Truck,
  Users,
  X,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "@/hooks/use-session";
import { getAccessToken, signOut } from "@/integrations/neon/auth";
import { db } from "@/integrations/neon/client";
import { fetchEventReport, type EventReport } from "@/lib/event-report";
import { notifyDataChanged } from "@/lib/data-events";
import { ShiftEditModal, type ShiftEditPayload } from "@/components/attendance/ShiftEditModal";
import { BrandLoader } from "@/components/brand-loader";

export type TechnicianTab = "attendance" | "assignments" | "venues" | "hours";

type CrewMobileDay = {
  id: string;
  event_id: string;
  day_date: string;
  warehouse_time: string | null;
  ready_time: string | null;
  start_time: string | null;
  end_time: string | null;
  notes: string | null;
  sort_order: number;
};

type CrewAssignedEvent = {
  id: string;
  quote_id: string | null;
  title: string;
  event_type: string;
  event_date: string;
  start_date: string | null;
  end_date: string | null;
  warehouse_time: string | null;
  ready_time: string | null;
  start_time: string | null;
  end_time: string | null;
  venue: string | null;
  address: string | null;
  waze_query: string | null;
  waze_source: "event_address" | "quote_address" | "venue" | "none";
  contact_name: string;
  contact_phone: string | null;
  my_role: string;
  docs_count: number;
  days: CrewMobileDay[];
};

type CrewTimeEntry = {
  id: string;
  user_id: string;
  work_date: string;
  start_time: string | null;
  end_time: string | null;
  break_minutes: number | null;
  day_type: string | null;
  shift_type: string | null;
  travel_km?: number | null;
  travel_amount?: number | null;
  event_id: string | null;
  event_title?: string | null;
  event_venue?: string | null;
  note: string | null;
  status: string | null;
  approved_at: string | null;
  entry_source: string | null;
};

type CrewExpenseItem = {
  id: string;
  time_entry_id: string | null;
  event_id: string | null;
  work_date: string;
  amount: number | string;
  description: string | null;
  file_name: string | null;
  mime: string | null;
  data_url?: string | null;
  status: string;
  created_at: string;
};

type CrewPersonalDoc = {
  id: string;
  crew_member_id: string;
  doc_type: string | null;
  file_url: string | null;
  file_name: string | null;
  mime: string | null;
  expiry_date: string | null;
  uploaded_at: string | null;
};

type BootstrapResponse = {
  ok: boolean;
  todayISO: string;
  monthKey: string;
  profile: {
    id: string;
    full_name: string;
    first_name: string;
    email: string;
    phone: string | null;
    role: string;
    hourly_rate?: number | null;
  };
  activeEntry: CrewTimeEntry | null;
  monthEntries: CrewTimeEntry[];
  assignedEvents: CrewAssignedEvent[];
  myDocuments: CrewPersonalDoc[];
  expenses: CrewExpenseItem[];
};

type EventAttachmentRow = {
  id: string;
  file_name?: string | null;
  title?: string | null;
  file_url?: string | null;
  data_url?: string | null;
  mime?: string | null;
};

const HEBREW_MONTHS_SHORT = [
  "ינואר",
  "פברואר",
  "מרץ",
  "אפריל",
  "מאי",
  "יוני",
  "יולי",
  "אוגוסט",
  "ספטמבר",
  "א
