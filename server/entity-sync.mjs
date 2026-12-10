/**
 * סנכרון דו-כיווני אוטומטי ברמת מסד הנתונים בין:
 *   1. כרטיס לקוח (public.clients)  <-> הצעות מחיר (public.quotes)
 *   2. אירוע (public.events)        <-> הצעות מחיר (public.quotes)
 * כולל תיקון רטרואקטיבי אוטומטי בעליית השרת לרשומות שכבר יצאו מסנכרון.
 */

const RECONCILE_EXISTING_SQL = `
-- א. השלמת client_id חסר בהצעות שמשויכות לאירוע שיש לו לקוח
UPDATE public.quotes q
SET client_id = e.client_id
FROM public.events e
WHERE q.event_id = e.id
  AND q.client_id IS NULL
  AND e.client_id IS NOT NULL;

-- ב. ניקוי כתובת לקוח שהועתקה בטעות מכתובת האירוע כאשר לא שויך לקוח עם כתובת
UPDATE public.quotes q
SET client_address = NULL
FROM public.events e
WHERE q.event_id = e.id
  AND q.client_id IS NULL
  AND NULLIF(btrim(COALESCE(q.client_address, '')), '') IS NOT NULL
  AND btrim(q.client_address) = btrim(COALESCE(e.address, ''));

-- ג. סנכרון שם לקוח וכתובת לקוח מכרטיס הלקוח לכל ההצעות הקיימות
UPDATE public.quotes q
SET client_name = COALESCE(NULLIF(btrim(COALESCE(c.name, '')), ''), q.client_name),
    client_address = NULLIF(btrim(COALESCE(c.address, '')), '')
FROM public.clients c
WHERE q.client_id = c.id
  AND (
    (NULLIF(btrim(COALESCE(c.name, '')), '') IS NOT NULL AND q.client_name IS DISTINCT FROM btrim(c.name))
    OR COALESCE(q.client_address, '') IS DISTINCT FROM COALESCE(NULLIF(btrim(COALESCE(c.address, '')), ''), '')
  );

-- ד. סנכרון כתובת האירוע, אולם ותאריך מטבלת האירועים לכל ההצעות המשויכות לאירוע
UPDATE public.quotes q
SET event_address = COALESCE(NULLIF(btrim(COALESCE(e.address, '')), ''), NULLIF(btrim(COALESCE(q.event_address, '')), '')),
    venue = COALESCE(NULLIF(btrim(COALESCE(e.venue, '')), ''), q.venue),
    event_date = COALESCE(e.event_date, q.event_date)
FROM public.events e
WHERE q.event_id = e.id
  AND (
    (NULLIF(btrim(COALESCE(e.address, '')), '') IS NOT NULL AND COALESCE(q.event_address, '') IS DISTINCT FROM btrim(e.address))
    OR (NULLIF(btrim(COALESCE(e.venue, '')), '') IS NOT NULL AND COALESCE(q.venue, '') IS DISTINCT FROM btrim(e.venue))
    OR (e.event_date IS NOT NULL AND q.event_date IS DISTINCT FROM e.event_date)
  );

-- ה. השלמה הפוכה: אם באירוע חסרה כתובת ובהצעה המשויכת קיימת כתובת אירוע — משלים לאירוע
UPDATE public.events e
SET address = btrim(q.event_address)
FROM public.quotes q
WHERE q.event_id = e.id
  AND NULLIF(btrim(COALESCE(e.address, '')), '') IS NULL
  AND NULLIF(btrim(COALESCE(q.event_address, '')), '') IS NOT NULL;
`;

const INSTALL_TRIGGERS_SQL = `
-- 1. עדכון כרטיס לקוח -> מעדכן אוטומטית שם לקוח וכתובת לקוח בכל ההצעות המשויכות
CREATE OR REPLACE FUNCTION public.fn_sync_client_to_quotes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_name text;
  v_addr text;
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;

  v_name := NULLIF(btrim(COALESCE(NEW.name, '')), '');
  v_addr := NULLIF(btrim(COALESCE(NEW.address, '')), '');

  UPDATE public.quotes q
  SET client_id = NEW.id,
      client_name = COALESCE(v_name, q.client_name),
      client_address = v_addr,
      updated_at = now()
  WHERE (
      q.client_id = NEW.id
      OR (q.client_id IS NULL AND q.event_id IN (SELECT e.id FROM public.events e WHERE e.client_id = NEW.id))
    )
    AND (
      q.client_id IS DISTINCT FROM NEW.id
      OR (v_name IS NOT NULL AND q.client_name IS DISTINCT FROM v_name)
      OR COALESCE(q.client_address, '') IS DISTINCT FROM COALESCE(v_addr, '')
    );

  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_sync_client_to_quotes ON public.clients;
CREATE TRIGGER trg_sync_client_to_quotes
AFTER UPDATE OF name, address ON public.clients
FOR EACH ROW
EXECUTE FUNCTION public.fn_sync_client_to_quotes();

-- 2. עדכון אירוע -> מעדכן אוטומטית כתובת אירוע, אולם/מקום, תאריך ולקוח בהצעת המחיר של האירוע
CREATE OR REPLACE FUNCTION public.fn_sync_event_to_quotes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_ev_addr text;
  v_venue text;
  v_client_name text := NULL;
  v_client_addr text := NULL;
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;

  v_ev_addr := NULLIF(btrim(COALESCE(NEW.address, '')), '');
  v_venue := NULLIF(btrim(COALESCE(NEW.venue, '')), '');

  IF NEW.client_id IS NOT NULL THEN
    SELECT NULLIF(btrim(COALESCE(c.name, '')), ''),
           NULLIF(btrim(COALESCE(c.address, '')), '')
      INTO v_client_name, v_client_addr
      FROM public.clients c
     WHERE c.id = NEW.client_id
     LIMIT 1;
  END IF;

  UPDATE public.quotes q
  SET event_address = v_ev_addr,
      venue = CASE
        WHEN COALESCE(NEW.venue, '') IS DISTINCT FROM COALESCE(OLD.venue, '') THEN v_venue
        ELSE COALESCE(v_venue, q.venue)
      END,
      event_date = COALESCE(NEW.event_date, q.event_date),
      client_id = COALESCE(NEW.client_id, q.client_id),
      client_name = CASE
        WHEN NEW.client_id IS NOT NULL AND v_client_name IS NOT NULL THEN v_client_name
        ELSE q.client_name
      END,
      client_address = CASE
        WHEN NEW.client_id IS NOT NULL THEN v_client_addr
        WHEN btrim(COALESCE(q.client_address, '')) = btrim(COALESCE(OLD.address, '')) THEN NULL
        ELSE q.client_address
      END,
      updated_at = now()
  WHERE q.event_id = NEW.id
    AND (
      COALESCE(q.event_address, '') IS DISTINCT FROM COALESCE(v_ev_addr, '')
      OR COALESCE(NEW.venue, '') IS DISTINCT FROM COALESCE(OLD.venue, '')
      OR (v_venue IS NOT NULL AND q.venue IS DISTINCT FROM v_venue)
      OR (NEW.event_date IS NOT NULL AND q.event_date IS DISTINCT FROM NEW.event_date)
      OR (NEW.client_id IS NOT NULL AND q.client_id IS DISTINCT FROM NEW.client_id)
      OR (NEW.client_id IS NOT NULL AND v_client_name IS NOT NULL AND q.client_name IS DISTINCT FROM v_client_name)
      OR (NEW.client_id IS NOT NULL AND COALESCE(q.client_address, '') IS DISTINCT FROM COALESCE(v_client_addr, ''))
    );

  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_sync_event_to_quotes ON public.events;
CREATE TRIGGER trg_sync_event_to_quotes
AFTER UPDATE OF address, venue, event_date, start_date, client_id ON public.events
FOR EACH ROW
EXECUTE FUNCTION public.fn_sync_event_to_quotes();

-- 3. שמירת הצעת מחיר -> מסנכרנת חזרה כתובת אירוע/מקום/תאריך לאירוע, וכתובת לקוח לכרטיס הלקוח
CREATE OR REPLACE FUNCTION public.fn_sync_quote_to_event_and_client()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_q_ev_addr text;
  v_q_venue text;
  v_q_cl_addr text;
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;

  v_q_ev_addr := NULLIF(btrim(COALESCE(NEW.event_address, '')), '');
  v_q_venue := NULLIF(btrim(COALESCE(NEW.venue, '')), '');
  v_q_cl_addr := NULLIF(btrim(COALESCE(NEW.client_address, '')), '');

  IF NEW.event_id IS NOT NULL THEN
    IF TG_OP = 'INSERT' THEN
      UPDATE public.events e
      SET address = COALESCE(v_q_ev_addr, e.address),
          venue = COALESCE(v_q_venue, e.venue),
          client_id = COALESCE(NEW.client_id, e.client_id),
          event_date = CASE
            WHEN NEW.event_date IS NOT NULL AND (e.start_date IS NULL OR e.end_date IS NULL OR e.start_date = e.end_date)
              THEN NEW.event_date
            ELSE e.event_date
          END,
          start_date = CASE
            WHEN NEW.event_date IS NOT NULL AND e.start_date IS NOT NULL AND (e.end_date IS NULL OR e.start_date = e.end_date)
              THEN NEW.event_date
            ELSE e.start_date
          END,
          end_date = CASE
            WHEN NEW.event_date IS NOT NULL AND e.end_date IS NOT NULL AND e.start_date = e.end_date
              THEN NEW.event_date
            ELSE e.end_date
          END
      WHERE e.id = NEW.event_id;
    ELSE
      UPDATE public.events e
      SET address = CASE
            WHEN COALESCE(NEW.event_address, '') IS DISTINCT FROM COALESCE(OLD.event_address, '') THEN v_q_ev_addr
            ELSE COALESCE(e.address, v_q_ev_addr)
          END,
          venue = CASE
            WHEN COALESCE(NEW.venue, '') IS DISTINCT FROM COALESCE(OLD.venue, '') THEN COALESCE(v_q_venue, e.venue)
            ELSE COALESCE(e.venue, v_q_venue)
          END,
          client_id = COALESCE(NEW.client_id, e.client_id),
          event_date = CASE
            WHEN NEW.event_date IS NOT NULL
                 AND NEW.event_date IS DISTINCT FROM OLD.event_date
                 AND (e.start_date IS NULL OR e.end_date IS NULL OR e.start_date = e.end_date)
              THEN NEW.event_date
            ELSE e.event_date
          END,
          start_date = CASE
            WHEN NEW.event_date IS NOT NULL
                 AND NEW.event_date IS DISTINCT FROM OLD.event_date
                 AND e.start_date IS NOT NULL
                 AND (e.end_date IS NULL OR e.start_date = e.end_date)
              THEN NEW.event_date
            ELSE e.start_date
          END,
          end_date = CASE
            WHEN NEW.event_date IS NOT NULL
                 AND NEW.event_date IS DISTINCT FROM OLD.event_date
                 AND e.end_date IS NOT NULL
                 AND e.start_date = e.end_date
              THEN NEW.event_date
            ELSE e.end_date
          END
      WHERE e.id = NEW.event_id;
    END IF;
  END IF;

  IF NEW.client_id IS NOT NULL THEN
    IF (TG_OP = 'UPDATE' AND COALESCE(NEW.client_address, '') IS DISTINCT FROM COALESCE(OLD.client_address, ''))
       OR (TG_OP = 'INSERT' AND v_q_cl_addr IS NOT NULL) THEN
      UPDATE public.clients c
      SET address = CASE
            WHEN TG_OP = 'UPDATE' THEN v_q_cl_addr
            ELSE COALESCE(NULLIF(btrim(COALESCE(c.address, '')), ''), v_q_cl_addr)
          END
      WHERE c.id = NEW.client_id
        AND COALESCE(c.address, '') IS DISTINCT FROM COALESCE(
          CASE
            WHEN TG_OP = 'UPDATE' THEN v_q_cl_addr
            ELSE COALESCE(NULLIF(btrim(COALESCE(c.address, '')), ''), v_q_cl_addr)
          END,
          ''
        );

      IF TG_OP = 'UPDATE' THEN
        UPDATE public.quotes q2
        SET client_address = v_q_cl_addr,
            updated_at = now()
        WHERE q2.client_id = NEW.client_id
          AND q2.id <> NEW.id
          AND COALESCE(q2.client_address, '') IS DISTINCT FROM COALESCE(v_q_cl_addr, '');
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_sync_quote_to_event_and_client ON public.quotes;
CREATE TRIGGER trg_sync_quote_to_event_and_client
AFTER INSERT OR UPDATE OF event_id, event_address, venue, event_date, client_id, client_name, client_address
ON public.quotes
FOR EACH ROW
EXECUTE FUNCTION public.fn_sync_quote_to_event_and_client();
`;

let initialized = false;

export async function initEntitySync(db) {
  if (initialized || !db?.query) return;
  try {
    await db.query(RECONCILE_EXISTING_SQL);
    await db.query(INSTALL_TRIGGERS_SQL);
    initialized = true;
    console.log("[entity-sync] client <-> event <-> quote triggers & reconciliation active");
  } catch (err) {
    console.error("[entity-sync] setup warning:", err?.message || err);
  }
}
// END OF FILE - server/entity-sync.mjs
