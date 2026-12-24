-- Rollback 219: the balance push fires only for split or custom bookings again (152's definition),
-- and upcoming confirmed "Not set" bookings get the reminder switch off again. Under 152's rules
-- those bookings never got the reminder anyway, so this restores the old behaviour exactly.

BEGIN;

CREATE OR REPLACE FUNCTION public.queue_contract_balance_pushes(p_company_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total integer := 0;
  r record;
BEGIN
  IF auth.uid() IS NOT NULL
     AND (p_company_id IS NULL OR p_company_id IS DISTINCT FROM public.current_staff_company_id()) THEN
    RAISE EXCEPTION 'no_permission' USING ERRCODE = '42501';
  END IF;

  FOR r IN
    WITH co AS (
      SELECT cs.id AS company_id,
             COALESCE(NULLIF(cs.company_timezone, ''), 'UTC') AS tz,
             public.get_company_now(cs.id) AS now_at,
             cs.final_payment_reminders_enabled AS bal_on,
             COALESCE(cs.final_payment_due_days, 30) AS due_days,
             cs.final_payment_urgent_days AS urgent_days,
             public.company_has_addon(cs.id, 'digital_contracts')
               AND EXISTS (SELECT 1 FROM public.legal_documents d
                            WHERE d.company_id = cs.id AND d.kind = 'contract' AND d.retired_at IS NULL) AS uses_contracts
      FROM public.company_settings cs
      WHERE p_company_id IS NULL OR cs.id = p_company_id
    )
    SELECT b.id, b.company_id, b.booking_number, b.customer_name, b.pickup_at,
           (SELECT v.name FROM public.vehicles v WHERE v.id = b.vehicle_id AND v.company_id = b.company_id) AS vehicle_name,
           co.tz,
           -- Contract not signed: pickup within the next 48 hours.
           (co.uses_contracts
            AND b.pickup_at > co.now_at AND b.pickup_at <= co.now_at + interval '48 hours'
            AND NOT EXISTS (SELECT 1 FROM public.contracts c
                             WHERE c.booking_id = b.id AND c.company_id = b.company_id AND c.status = 'signed')
           ) AS contract_due,
           -- Balance invoice: the Operations reminder rules.
           (co.bal_on IS TRUE
            AND b.return_at >= co.now_at
            AND b.payment_type IN ('split','custom')
            AND b.balance_invoice_sent IS DISTINCT FROM true
            AND b.balance_invoice_reminder_enabled IS DISTINCT FROM false
            AND (b.pickup_at AT TIME ZONE co.tz)::date - (co.now_at AT TIME ZONE co.tz)::date <= co.due_days
            AND NOT (co.urgent_days IS NOT NULL AND co.urgent_days > 0
                     AND b.created_at IS NOT NULL
                     AND b.source_type IS DISTINCT FROM 'bookingmood_csv'
                     AND (b.pickup_at AT TIME ZONE co.tz)::date - (b.created_at AT TIME ZONE co.tz)::date <= co.urgent_days)
           ) AS balance_due
    FROM co
    JOIN public.bookings b ON b.company_id = co.company_id
    WHERE b.status = 'confirmed'
      AND b.pickup_at IS NOT NULL
      AND b.return_at >= co.now_at
  LOOP
    IF r.contract_due THEN
      v_total := v_total + public.push_enqueue(
        r.company_id, 'contract_unsigned', 'contract_unsigned:' || r.id,
        jsonb_build_object('booking_id', r.id, 'booking_number', r.booking_number, 'customer_name', r.customer_name,
                           'vehicle_name', r.vehicle_name,
                           'pickup_date', to_char(r.pickup_at AT TIME ZONE r.tz, 'YYYY-MM-DD'),
                           'path', '/staff/bookings/' || r.id),
        public.notification_daytime_from(r.tz));
    END IF;
    IF r.balance_due THEN
      v_total := v_total + public.push_enqueue(
        r.company_id, 'balance_due', 'balance_due:' || r.id,
        jsonb_build_object('booking_id', r.id, 'booking_number', r.booking_number, 'customer_name', r.customer_name,
                           'vehicle_name', r.vehicle_name,
                           'pickup_date', to_char(r.pickup_at AT TIME ZONE r.tz, 'YYYY-MM-DD'),
                           'path', '/staff/bookings/' || r.id || '#reminders'),
        public.notification_daytime_from(r.tz));
    END IF;
  END LOOP;

  RETURN v_total;
END;
$$;
REVOKE ALL ON FUNCTION public.queue_contract_balance_pushes(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.queue_contract_balance_pushes(uuid) TO authenticated;

UPDATE public.bookings
   SET balance_invoice_reminder_enabled = false
 WHERE status = 'confirmed'
   AND pickup_at > now()
   AND payment_type IS NULL
   AND balance_invoice_reminder_enabled IS NULL;

COMMIT;
