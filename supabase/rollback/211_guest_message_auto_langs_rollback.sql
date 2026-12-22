-- Rollback of 211: back to guest_message_settings as 203 made it.
BEGIN;
ALTER TABLE public.guest_message_settings DROP COLUMN IF EXISTS auto_langs;
COMMIT;
