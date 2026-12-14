-- 174: manual discount on a booking, PR D3 (Kevin 2026-12-13).
-- Staff (managers in the app) can give a booking a discount: a % (max 50, one decimal) or a fixed
-- amount, off the rental price only, with an optional note. Every plan (no add-on).
-- It counts only where CamperFlow works the total out itself (saved lines or the price list):
-- an agreed price (157) or a price confirmed on a widget request wins, and staff use the agreed
-- price there instead (Kevin 2026-12-13). Existing bookings RLS covers the new columns.
-- No functions, no service-role key.

BEGIN;

ALTER TABLE public.bookings
  ADD COLUMN discount_type text CHECK (discount_type IS NULL OR discount_type IN ('percent', 'amount')),
  ADD COLUMN discount_value numeric(10,2) CHECK (discount_value IS NULL OR (discount_value > 0 AND discount_value <= 100000)),
  ADD COLUMN discount_note text CHECK (discount_note IS NULL OR char_length(discount_note) <= 200),
  ADD CONSTRAINT bookings_discount_pair CHECK ((discount_type IS NULL) = (discount_value IS NULL)),
  ADD CONSTRAINT bookings_discount_percent CHECK (discount_type IS DISTINCT FROM 'percent' OR (discount_value <= 50 AND discount_value * 10 = trunc(discount_value * 10)));

COMMIT;
