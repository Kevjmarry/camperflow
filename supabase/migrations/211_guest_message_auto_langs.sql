-- 211: Guest messages, own text saved by itself and translated by itself (Kevin, 2026-12-22).
-- auto_langs = the guest languages whose own text CamperFlow translated. When a manager changes
-- the text in one language, those languages are translated again; a language the manager changed
-- by hand is not in the list and is kept. Empty list = nothing auto-translated (all rows today).
-- RLS and grants of guest_message_settings (203) cover the new column: staff read, managers write.

BEGIN;

ALTER TABLE public.guest_message_settings
  ADD COLUMN auto_langs text[] NOT NULL DEFAULT '{}'
    CONSTRAINT guest_message_settings_auto_langs_check CHECK (auto_langs <@ ARRAY['sk', 'en', 'cs', 'pl', 'de']::text[]);

COMMIT;
