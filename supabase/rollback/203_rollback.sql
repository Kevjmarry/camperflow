-- Rollback for 203_guest_message_settings.sql: removes the function and the table (and every
-- company's own e-mail texts and on/off switches with it). Nothing else was changed by 203.
BEGIN;
DROP FUNCTION IF EXISTS public.get_order_guest_message(text, uuid, uuid, text);
DROP TABLE IF EXISTS public.guest_message_settings;
COMMIT;
