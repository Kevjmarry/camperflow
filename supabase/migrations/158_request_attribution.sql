-- Migration 158: where widget requests come from (widget analytics step 2).
-- With the company's switch on (company_settings.attribution_enabled, off by default) and the
-- online_booking add-on, a request can carry the ad-click ids (gclid, gbraid, wbraid, fbclid) and
-- utm_* values the company's own website passed to the widget AFTER its visitor gave marketing
-- consent. Stored on the request only; a confirmed booking reads them through
-- staff_metadata.booking_request.request_id, so confirm_booking_request is unchanged.
-- Click ids are personal data: a daily job removes them 90 days after the request; utm values stay
-- for reports. submit_booking_request (116) is unchanged: the widget API stores the values right
-- after the request with set_request_attribution, which needs the request's secret token.

BEGIN;

ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS attribution_enabled boolean NOT NULL DEFAULT false;

ALTER TABLE public.booking_requests
  ADD COLUMN IF NOT EXISTS attribution jsonb
    CHECK (attribution IS NULL OR (jsonb_typeof(attribution) = 'object' AND char_length(attribution::text) <= 2500));

COMMENT ON COLUMN public.company_settings.attribution_enabled IS
  'Store ad-click ids and utm values with widget requests (158). Off by default.';
COMMENT ON COLUMN public.booking_requests.attribution IS
  'Source of the request: gclid/gbraid/wbraid/fbclid (removed after 90 days) and utm_* values (158).';

-- Called by the widget API right after submit_booking_request, with the request's secret token.
-- Only once per request, only within 10 minutes, only known keys, only when the company allows it.
CREATE OR REPLACE FUNCTION public.set_request_attribution(
  p_request_id  uuid,
  p_token       uuid,
  p_attribution jsonb
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req   record;
  v_clean jsonb := '{}'::jsonb;
  v_key   text;
  v_val   text;
BEGIN
  IF p_request_id IS NULL OR p_token IS NULL OR p_attribution IS NULL OR jsonb_typeof(p_attribution) <> 'object' THEN
    RETURN false;
  END IF;

  SELECT r.id, r.company_id, r.created_at, r.attribution
    INTO v_req
    FROM public.booking_requests r
   WHERE r.id = p_request_id AND r.notify_token = p_token;
  IF NOT FOUND OR v_req.attribution IS NOT NULL OR v_req.created_at < now() - interval '10 minutes' THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.company_settings cs WHERE cs.id = v_req.company_id AND cs.attribution_enabled)
     OR NOT public.company_has_addon(v_req.company_id, 'online_booking') THEN
    RETURN false;
  END IF;

  FOREACH v_key IN ARRAY ARRAY['gclid', 'gbraid', 'wbraid', 'fbclid', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'] LOOP
    IF jsonb_typeof(p_attribution -> v_key) = 'string' THEN
      v_val := btrim(p_attribution ->> v_key);
      -- Click ids: URL-safe characters only; utm values: printable text without markup characters.
      IF v_key IN ('gclid', 'gbraid', 'wbraid', 'fbclid') THEN
        IF v_val ~ '^[A-Za-z0-9._~+/=-]{1,200}$' THEN v_clean := v_clean || jsonb_build_object(v_key, v_val); END IF;
      ELSE
        IF char_length(v_val) BETWEEN 1 AND 150 AND v_val !~ '[<>"[:cntrl:]]' THEN v_clean := v_clean || jsonb_build_object(v_key, v_val); END IF;
      END IF;
    END IF;
  END LOOP;

  IF v_clean = '{}'::jsonb THEN
    RETURN false;
  END IF;

  UPDATE public.booking_requests SET attribution = v_clean WHERE id = v_req.id;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.set_request_attribution(uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_request_attribution(uuid, uuid, jsonb) TO anon, authenticated;

-- Removes click ids 90 days after the request (utm values stay). Run daily by pg_cron only.
CREATE OR REPLACE FUNCTION public.purge_attribution_click_ids()
RETURNS integer
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH done AS (
    UPDATE public.booking_requests
       SET attribution = nullif(attribution - ARRAY['gclid', 'gbraid', 'wbraid', 'fbclid'], '{}'::jsonb)
     WHERE attribution ?| ARRAY['gclid', 'gbraid', 'wbraid', 'fbclid']
       AND created_at < now() - interval '90 days'
    RETURNING 1
  )
  SELECT count(*)::integer FROM done
$$;
REVOKE ALL ON FUNCTION public.purge_attribution_click_ids() FROM PUBLIC, anon, authenticated;

COMMIT;

-- ── Daily clean-up job (outside the transaction: pg_cron manages its own) ───
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'purge-attribution-click-ids';
SELECT cron.schedule(
  'purge-attribution-click-ids',
  '17 3 * * *',
  $$SELECT public.purge_attribution_click_ids()$$
);
