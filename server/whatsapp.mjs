function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomBetween(minMs, maxMs) {
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

function normalizePhoneDigits(phone) {
  const digits = String(phone ?? "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("972")) return digits;
  if (digits.startsWith("0")) return `972${digits.slice(1)}`;
  return digits.length >= 9 ? `972${digits}` : null;
}

function resolveGreenApiCandidates(env) {
  const instanceId = String(env.GREEN_API_INSTANCE_ID || "").trim();
  const token = String(env.GREEN_API_TOKEN || "").trim();
  const explicitUrl = String(env.GREEN_API_URL || "").trim().replace(/\/+$/, "");

  if (!instanceId || !token) return null;

  const urls = [];
  if (explicitUrl) urls.push(explicitUrl);
  if (/^71\d{6,}$/.test(instanceId)) {
    const clusterHost = `https://${instanceId.slice(0, 4)}.api.greenapi.com`;
    if (!urls.includes(clusterHost)) urls.push(clusterHost);
  }
  if (!urls.includes("https://api.green-api.com")) {
    urls.push("https://api.green-api.com");
  }
  return { instanceId, token, urls };
}

async function callGreenApi(cfg, method, endpointName, payload) {
  let lastErr = "לא הצלחנו להתחבר ל-Green-API";
  for (const baseUrl of cfg.urls) {
    const endpoint = `${baseUrl}/waInstance${cfg.instanceId}/${endpointName}/${cfg.token}`;
    try {
      const res = await fetch(endpoint, {
        method,
        headers: method === "POST" ? { "content-type": "application/json" } : {},
        ...(method === "POST" ? { body: JSON.stringify(payload ?? {}) } : {}),
      });
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      if (res.ok && data) {
        return { ok: true, data, baseUrl };
      }
      if (res.status === 401 || res.status === 403) {
        lastErr = "פרטי ההתחברות ל-Green-API שגויים (בדוק Instance ID ו-Token ב-Render)";
      } else if (res.status === 466) {
        lastErr = "חריגה ממכסת ההודעות בחשבון Green-API";
      } else {
        lastErr = data?.message || data?.invokeStatus?.description || `HTTP ${res.status}`;
      }
    } catch (err) {
      lastErr = err?.message || "שגיאת רשת מול Green-API";
    }
  }
  return { ok: false, error: lastErr };
}

async function verifyWhatsappCaller(headers, env) {
  const auth = headers.authorization || headers.Authorization;
  if (!auth) {
    return { ok: false, status: 401, message: "חסר אימות משתמש — רענן את הדף והתחבר מחדש" };
  }
  const base = env.NEON_DATA_API_URL;
  if (!base) {
    return { ok: false, status: 500, message: "חסרה הגדרת NEON_DATA_API_URL בשרת" };
  }
  try {
    const rpcHeaders = { authorization: auth, "content-type": "application/json" };
    const [superRes, adminRes, approvedRes, editPermRes, viewPermRes] = await Promise.all([
      fetch(`${base}/rpc/is_super_admin`, { method: "POST", headers: rpcHeaders, body: "{}" }),
      fetch(`${base}/rpc/is_admin`, { method: "POST", headers: rpcHeaders, body: "{}" }),
      fetch(`${base}/rpc/is_approved`, { method: "POST", headers: rpcHeaders, body: "{}" }),
      fetch(`${base}/rpc/has_permission`, {
        method: "POST",
        headers: rpcHeaders,
        body: JSON.stringify({ p_module: "office", p_action: "edit" }),
      }),
      fetch(`${base}/rpc/has_permission`, {
        method: "POST",
        headers: rpcHeaders,
        body: JSON.stringify({ p_module: "office", p_action: "view" }),
      }),
    ]);

    if (superRes.status === 401 || approvedRes.status === 401) {
      return { ok: false, status: 401, message: "פג תוקף החיבור — התחבר מחדש ונסה שוב" };
    }

    const isSuper = superRes.ok ? (await superRes.json()) === true : false;
    const isAdmin = adminRes.ok ? (await adminRes.json()) === true : false;
    if (isSuper || isAdmin) return { ok: true };

    const isApproved = approvedRes.ok ? (await approvedRes.json()) === true : false;
    const canOffice =
      (editPermRes.ok && (await editPermRes.json()) === true) ||
      (viewPermRes.ok && (await viewPermRes.json()) === true);

    if (isApproved && canOffice) return { ok: true };
    return { ok: false, status: 403, message: "אין הרשאה לשליחת סידורי וואטסאפ" };
  } catch {
    return { ok: false, status: 503, message: "שגיאה באימות המשתמש מול מסד הנתונים" };
  }
}

let queueRunning = false;
const pendingQueue = [];

async function processWhatsappQueue(activeCfg, db) {
  if (queueRunning) return;
  queueRunning = true;

  try {
    let isFirstInBatch = true;
    while (pendingQueue.length > 0) {
      const job = pendingQueue.shift();
      if (!job) continue;

      if (!isFirstInBatch) {
        // המתנה אקראית אנושית של 14–28 שניות בין הודעה להודעה למניעת חסימת ספאם
        await sleep(randomBetween(14_000, 28_000));
      }
      isFirstInBatch = false;

      const chatId = `${job.digits}@c.us`;

      // שליחת חיווי הקלדה אנושי קצר (אם נתמך בגרסת ה-Instance)
      await callGreenApi(activeCfg, "POST", "sendTyping", {
        chatId,
        typingTime: randomBetween(2000, 4000),
      }).catch(() => {});
      await sleep(randomBetween(1800, 3200));

      const stamp = new Intl.DateTimeFormat("he-IL", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Asia/Jerusalem",
      }).format(new Date());
      const humanizedMessage = `${job.message}\n\n— נס מולטימדיה (${stamp})`;

      const sendRes = await callGreenApi(activeCfg, "POST", "sendMessage", {
        chatId,
        message: humanizedMessage,
        linkPreview: false,
      });

      if (sendRes.ok && sendRes.data?.idMessage && job.memberId && job.taskIds.length > 0 && db?.query) {
        await db
          .query(
            `UPDATE public.dispatch_task_crew
             SET whatsapp_sent_at = now()
             WHERE crew_member_id::text = $1
               AND task_id::text = ANY($2::text[])`,
            [job.memberId, job.taskIds],
          )
          .catch((err) => console.error("[whatsapp] failed updating whatsapp_sent_at:", err?.message));
      } else if (!sendRes.ok) {
        console.error(`[whatsapp] send failed for ${job.memberName}:`, sendRes.error);
      }
    }
  } finally {
    queueRunning = false;
  }
}

export async function handleWhatsappApi({ method, path, headers, json, env, db }) {
  const caller = await verifyWhatsappCaller(headers, env);
  if (!caller.ok) {
    return { status: caller.status, body: { ok: false, message: caller.message } };
  }

  const cfg = resolveGreenApiCandidates(env);

  if (method === "GET" && path === "/api/whatsapp/status") {
    if (!cfg) {
      return {
        status: 200,
        body: {
          ok: true,
          configured: false,
          authorized: false,
          state: "missing_env",
          message: "טרם הוגדרו GREEN_API_INSTANCE_ID ו-GREEN_API_TOKEN ב-Render",
        },
      };
    }

    const stateRes = await callGreenApi(cfg, "GET", "getStateInstance");
    if (!stateRes.ok) {
      return {
        status: 200,
        body: {
          ok: true,
          configured: true,
          authorized: false,
          state: "error",
          message: stateRes.error,
        },
      };
    }

    const state = stateRes.data?.stateInstance || "unknown";
    const queueSuffix = pendingQueue.length > 0 ? ` · בתור לשליחה: ${pendingQueue.length}` : "";
    return {
      status: 200,
      body: {
        ok: true,
        configured: true,
        authorized: state === "authorized",
        state,
        message:
          state === "authorized"
            ? `מחובר ל-Green-API (מצב שליחה בטוח נגד חסימות פעיל)${queueSuffix}`
            : state === "blocked"
              ? "המספר חסום כרגע בוואטסאפ — המתן לשחרור הבדיקה לפני חיבור מחדש"
              : state === "notAuthorized"
                ? "החשבון ב-Green-API ממתין לסריקת ברקוד QR"
                : `סטטוס Green-API: ${state}`,
      },
    };
  }

  if (method === "POST" && path === "/api/whatsapp/send-bulk") {
    if (!cfg) {
      return {
        status: 400,
        body: {
          ok: false,
          message: "טרם הוגדרו GREEN_API_INSTANCE_ID ו-GREEN_API_TOKEN בלשונית Environment ב-Render",
        },
      };
    }

    let payload = {};
    try {
      payload = json() || {};
    } catch {
      return { status: 400, body: { ok: false, message: "מבנה הבקשה אינו תקין" } };
    }

    const recipients = Array.isArray(payload.recipients) ? payload.recipients : [];
    if (!recipients.length) {
      return { status: 400, body: { ok: false, message: "לא נבחרו עובדים לשליחה" } };
    }
    if (recipients.length > 60) {
      return { status: 400, body: { ok: false, message: "ניתן לשלוח עד 60 הודעות בפעולה אחת" } };
    }

    const stateCheck = await callGreenApi(cfg, "GET", "getStateInstance");
    if (stateCheck.ok && stateCheck.data?.stateInstance && stateCheck.data.stateInstance !== "authorized") {
      return {
        status: 400,
        body: {
          ok: false,
          message:
            stateCheck.data.stateInstance === "blocked"
              ? "המספר חסום כרגע בוואטסאפ — המתן לשחרור הבדיקה"
              : "מכשיר הוואטסאפ אינו מחובר ב-Green-API — היכנס ל-Green-API וסרוק QR",
        },
      };
    }

    const activeCfg = stateCheck.ok && stateCheck.baseUrl ? { ...cfg, urls: [stateCheck.baseUrl] } : cfg;

    // אם נשלח עובד בודד — שולח מיד ומחזיר תשובה; אם נשלחת קבוצה — מכניס לתור איטי ובטוח ברקע!
    if (recipients.length === 1) {
      const r = recipients[0] || {};
      const digits = normalizePhoneDigits(r.phone);
      const message = String(r.message || "").trim();
      const memberId = String(r.member_id || "").trim();
      const memberName = String(r.member_name || "").trim();
      const taskIds = Array.isArray(r.task_ids) ? r.task_ids.map((x) => String(x || "").trim()).filter(Boolean) : [];

      if (!digits || !message) {
        return {
          status: 200,
          body: {
            ok: true,
            sentCount: 0,
            failedCount: 1,
            results: [{ member_id: memberId, member_name: memberName, ok: false, error: "חסר טלפון תקין" }],
          },
        };
      }

      const sendRes = await callGreenApi(activeCfg, "POST", "sendMessage", {
        chatId: `${digits}@c.us`,
        message,
        linkPreview: false,
      });

      if (sendRes.ok && sendRes.data?.idMessage) {
        if (memberId && taskIds.length > 0 && db?.query) {
          await db
            .query(
              `UPDATE public.dispatch_task_crew
               SET whatsapp_sent_at = now()
               WHERE crew_member_id::text = $1
                 AND task_id::text = ANY($2::text[])`,
              [memberId, taskIds],
            )
            .catch(() => {});
        }
        return {
          status: 200,
          body: {
            ok: true,
            sentCount: 1,
            failedCount: 0,
            results: [{ member_id: memberId, member_name: memberName, ok: true }],
          },
        };
      }

      return {
        status: 200,
        body: {
          ok: true,
          sentCount: 0,
          failedCount: 1,
          results: [{ member_id: memberId, member_name: memberName, ok: false, error: sendRes.error || "שליחה נכשלה" }],
        },
      };
    }

    const results = [];
    let queuedCount = 0;
    let failedCount = 0;

    for (const r of recipients) {
      const memberId = String(r?.member_id || "").trim();
      const memberName = String(r?.member_name || "").trim();
      const message = String(r?.message || "").trim();
      const digits = normalizePhoneDigits(r?.phone);
      const taskIds = Array.isArray(r?.task_ids) ? r.task_ids.map((x) => String(x || "").trim()).filter(Boolean) : [];

      if (!digits || !message) {
        failedCount++;
        results.push({
          member_id: memberId,
          member_name: memberName,
          ok: false,
          error: !digits ? "חסר מספר טלפון תקין" : "תוכן ההודעה ריק",
        });
        continue;
      }

      pendingQueue.push({ memberId, memberName, digits, message, taskIds });
      queuedCount++;
      results.push({ member_id: memberId, member_name: memberName, ok: true });
    }

    if (queuedCount > 0) {
      void processWhatsappQueue(activeCfg, db);
    }

    return {
      status: 200,
      body: {
        ok: true,
        queued: true,
        sentCount: queuedCount,
        failedCount,
        results,
      },
    };
  }

  return { status: 404, body: { ok: false, message: "נתיב WhatsApp API לא נמצא" } };
}
// END OF FILE - server/whatsapp.mjs
