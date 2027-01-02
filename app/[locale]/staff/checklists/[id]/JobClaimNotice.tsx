'use client';

// Cleaning and mechanical checklists (staff step plans, Kevin 2027-01-01):
//  - while open: says so when the job is not the viewer's (work without the job is not paid, 240);
//  - once completed: a short "finished" card that says whether it counts for the viewer's pay.
// Reads only: the viewer's own staff row and the job's claims, scoped by company_id on top of RLS.

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { hint } from '@/lib/ui/hint';
import { createClient } from '@/lib/supabase/client';
import { getStaffProfileShared, getUserShared } from '@/lib/supabase/staffMe';

type Claim = { profile_id: string; status: string; counted_at: string | null };
type State = { manager: boolean; mine: Claim | null; assignMode: boolean };

export default function JobClaimNotice({ instanceId, jobType, completed, locale }: {
  instanceId: string;
  jobType: 'cleaning' | 'mechanical';
  completed: boolean;
  locale: string;
}) {
  const t = useTranslations('checklistDetail.job');
  const th = useTranslations('hints');
  const supabase = useMemo(() => createClient(), []);
  const [state, setState] = useState<State | null>(null);
  // The pay trigger stamps counted_at when the "completed" write lands, which can be after this
  // card first reads (the page shows "completed" before the write is sent): read again a few times
  // before saying the job doesn't count.
  const [tries, setTries] = useState(0);
  const RETRIES = 4;

  useEffect(() => {
    let off = false;
    (async () => {
      const { data: { user } } = await getUserShared();
      if (!user) return;
      const { data: me } = await getStaffProfileShared(user.id);
      if (!me?.company_id || !me.profile_id) return;
      const [claims, settings] = await Promise.all([
        supabase.from('job_claims').select('profile_id, status, counted_at')
          .eq('checklist_instance_id', instanceId).eq('company_id', me.company_id).in('status', ['active', 'needs_reply']),
        supabase.from('company_settings').select('job_mode').eq('id', me.company_id).maybeSingle(),
      ]);
      if (off || claims.error) return;
      setState({
        manager: me.role === 'admin' || me.can_manage === true,
        mine: ((claims.data ?? []) as Claim[]).find((c) => c.profile_id === me.profile_id) ?? null,
        assignMode: (((settings.data as { job_mode?: string } | null)?.job_mode) ?? 'assign') === 'assign',
      });
    })();
    return () => { off = true; };
  }, [supabase, instanceId, completed, tries]);

  const waiting = completed && !!state?.mine && !state.mine.counted_at && tries < RETRIES;
  useEffect(() => {
    if (!waiting) return;
    const id = setTimeout(() => setTries((n) => n + 1), 2500);
    return () => clearTimeout(id);
  }, [waiting, tries]);

  if (!state) return null;
  const base = `/${locale}/staff`;

  if (completed) {
    const pay = state.mine ? (state.mine.counted_at ? 'counts' : waiting ? null : 'noTick') : state.manager ? null : 'notYours';
    return (
      <div className="surface" data-testid="job-done" data-pay={pay ?? 'none'}
        style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '10px', alignItems: 'flex-start' }}>
        <h2 style={{ margin: 0, fontSize: '20px', color: 'rgb(var(--success))' }}>✓ {t(jobType === 'mechanical' ? 'doneMechanical' : 'doneCleaning')}</h2>
        {pay && <p data-testid="job-done-pay" style={{ margin: 0 }}>{t(`pay.${pay}`)}</p>}
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <Link href={`${base}/operations`} className="btn btn-primary" data-testid="job-done-today" style={{ textDecoration: 'none' }}>{t('backToToday')}</Link>
          {state.mine && <Link href={`${base}/pay`} className="btn btn-secondary" data-testid="job-done-pay-link" {...hint(th('opsMinePay'))} style={{ textDecoration: 'none' }}>{t('openPay')}</Link>}
        </div>
      </div>
    );
  }

  if (state.mine || state.manager) return null;
  return (
    <div role="status" data-testid="job-not-yours"
      style={{ padding: '12px 14px', borderRadius: 'var(--radius)', fontSize: '14px', lineHeight: 1.5, display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'flex-start',
        background: 'rgb(var(--warning) / 0.1)', border: '1px solid rgb(var(--warning) / 0.35)' }}>
      <span>{t(state.assignMode ? 'notYoursAssign' : 'notYours')}</span>
      {!state.assignMode && <Link href={`${base}/availability`} className="btn btn-secondary" data-testid="job-not-yours-link" {...hint(th('opsOpenJobs'))} style={{ textDecoration: 'none' }}>{t('openJobs')}</Link>}
    </div>
  );
}
