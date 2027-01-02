'use client';

import { useTranslations } from 'next-intl';
import { hint } from '@/lib/ui/hint';

// Steps bar of a handover or return checklist (staff step plans, Kevin 2027-01-01): the same look
// as the booking steps bar. Each step is done when nothing of it is in the "still missing" list the
// finish button checks; the first step that is not done is the current one. Tapping a step that is
// not done jumps to its first missing thing. Shows state only: no reads, no writes.

export type ChecklistStep = { key: string; label: string; done: boolean };

/** Steps from the missing list: a step is done when none of its keys is still missing. */
export function stepsFromMissing(
  defs: { key: string; label: string; has: (m: { key: string; what?: string }) => boolean }[],
  missing: { key: string; what?: string }[],
): ChecklistStep[] {
  return defs.map((d) => ({ key: d.key, label: d.label, done: !missing.some(d.has) }));
}

export default function ChecklistSteps({ steps, title, onJump }: {
  steps: ChecklistStep[];
  title: string;
  onJump?: (key: string) => void;
}) {
  const th = useTranslations('hints');
  const current = steps.find((s) => !s.done)?.key ?? null;
  return (
    <nav className="surface" data-testid="checklist-steps" data-current={current ?? 'none'} aria-label={title}
      style={{ padding: '12px 16px' }}>
      <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
        {steps.map((s, i) => {
          const isCurrent = s.key === current;
          const color = s.done ? 'var(--success)' : isCurrent ? 'var(--primary)' : 'var(--muted)';
          return (
            <li key={s.key}>
              <button type="button" data-testid={`checklist-step-${s.key}`} data-state={s.done ? 'done' : 'todo'}
                data-current={isCurrent ? 'true' : undefined} aria-current={isCurrent ? 'step' : undefined}
                disabled={s.done || !onJump} {...(s.done || !onJump ? {} : hint(th('clStepJump')))} onClick={() => onJump?.(s.key)}
                style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', borderRadius: 999, fontSize: 13, minHeight: 32,
                  cursor: s.done || !onJump ? 'default' : 'pointer',
                  border: `1px solid rgb(${color} / ${isCurrent ? 0.9 : 0.4})`, background: isCurrent ? `rgb(${color} / 0.12)` : 'transparent',
                  color: 'rgb(var(--text))', fontWeight: isCurrent ? 600 : 400 }}>
                <span aria-hidden style={{ width: 20, height: 20, borderRadius: 999, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 11,
                  background: s.done ? 'rgb(var(--success))' : 'transparent', color: s.done ? '#fff' : `rgb(${color})`,
                  border: s.done ? 'none' : `1px solid rgb(${color})` }}>{s.done ? '✓' : i + 1}</span>
                {s.label}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
