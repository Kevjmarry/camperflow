-- Rollback 231: anon reads company address and phones again (as 085 and 169 granted).
GRANT SELECT (address, contact_phone,
              emergency_accident_phone_primary, emergency_accident_phone_secondary,
              emergency_breakdown_phone_primary, emergency_breakdown_phone_secondary)
  ON public.companies TO anon;
