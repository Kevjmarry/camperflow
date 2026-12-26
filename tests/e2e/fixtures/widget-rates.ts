import { expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { DEMO_COMPANY_ID } from './demo-guard';

// Days without a price are closed in the widget (Alpine Demo B has none): give the company's
// widget vans without a base price a test one. Remove them with removeRates afterwards.
export async function ensureBaseRates(db: SupabaseClient): Promise<string[]> {
  const { data: s } = await db.from('company_settings').select('widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  const listed = (s?.widget_vehicle_ids ?? []) as string[];
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active');
  if (listed.length) q = q.in('id', listed);
  const { data: vans } = await q;
  const seeded: string[] = [];
  for (const v of vans ?? []) {
    const { data: base } = await db.from('vehicle_rates').select('id').eq('company_id', DEMO_COMPANY_ID).eq('vehicle_id', v.id).is('season_id', null).limit(1);
    if (base?.length) continue;
    const r = await db.from('vehicle_rates').insert({ company_id: DEMO_COMPANY_ID, vehicle_id: v.id, season_id: null, price: 100 }).select('id').single();
    expect(r.error).toBeNull();
    seeded.push(r.data!.id as string);
  }
  return seeded;
}

export async function removeRates(db: SupabaseClient, ids: string[]) {
  if (ids.length) await db.from('vehicle_rates').delete().eq('company_id', DEMO_COMPANY_ID).in('id', ids);
}
