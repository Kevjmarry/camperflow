'use client';

import { useEffect } from 'react';
import { createClient } from '@/lib/supabase/client';
import { startOutboxAutoSync } from '@/lib/offline/outbox';

/** Sends checklist changes saved on this device whenever the connection comes back, on any staff page. */
export default function OutboxAutoSync() {
  useEffect(() => { startOutboxAutoSync(createClient()); }, []);
  return null;
}
