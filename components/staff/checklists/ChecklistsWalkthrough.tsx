'use client';

// Epic setup item 28: a short walkthrough on the checklists page. Open by itself when the page is
// reached from the setup guide (?setup=checklists); otherwise one "How checklists work" link.

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

const STEPS = ['what', 'items', 'ready', 'own'] as const;

export default function ChecklistsWalkthrough({ locale }: { locale: string }) {
  const t = useTranslations('staffChecklistsTemplates.walkthrough');
  const [open, setOpen] = useState(false);
  const [fromGuide, setFromGuide] = useState(false);

  useEffect(() => {
    const fromSetup = new URLSearchParams(window.location.search).get('setup') === 'checklists';
    if (fromSetup) Promise.resolve().then(() => { setFromGuide(true); setOpen(true); });
  }, []);

  if (!open) {
    return (
      <button type="button" data-testid="checklists-walkthrough-open" onClick={() => setOpen(true)}
        style={{ alignSelf: 'flex-start', background: 'none', border: 0, padding: 0, cursor: 'pointer', color: 'rgb(var(--brand))', fontSize: 14 }}>
        {t('open')}
      </button>
    );
  }

  return (
    <section data-testid="checklists-walkthrough" aria-label={t('title')}
      style={{ border: '1px solid rgb(var(--brand) / 0.3)', background: 'rgb(var(--brand) / 0.05)', borderRadius: 'var(--radius)', padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', alignItems: 'baseline' }}>
        <strong style={{ fontSize: 16 }}>{t('title')}</strong>
        <button type="button" data-testid="checklists-walkthrough-close" onClick={() => setOpen(false)}
          style={{ background: 'none', border: 0, cursor: 'pointer', color: 'rgb(var(--muted))', fontSize: 13 }}>
          {t('close')}
        </button>
      </div>
      <ol style={{ margin: 0, paddingLeft: 20, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', fontSize: 14 }}>
        {STEPS.map((k) => (
          <li key={k} data-testid={`checklists-walkthrough-${k}`}>
            <strong>{t(`${k}.title`)}</strong> {t(`${k}.text`)}
          </li>
        ))}
      </ol>
      {fromGuide && (
        <p style={{ margin: 0, fontSize: 14 }}>
          {t('done')}{' '}
          <Link href={`/${locale}/staff/setup#step-checklists`} data-testid="checklists-walkthrough-back" style={{ color: 'rgb(var(--brand))' }}>{t('back')}</Link>
        </p>
      )}
    </section>
  );
}
