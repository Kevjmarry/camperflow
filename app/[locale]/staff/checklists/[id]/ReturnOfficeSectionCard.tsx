'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { hint } from '@/lib/ui/hint';
import { noDepositNeeded } from '@/lib/checklists/freeStayDeposit';
import type { ChecklistInstanceType } from './types';

type ReturnBooleanField = 'return_keys_received' | 'return_documents_received' | 'return_contract_closed';

// "Contract closed" is no longer a tick: finishing the return closes it (PR 3, 2026-12-31).
const RETURN_FIELDS: { dbField: ReturnBooleanField; labelKey: string }[] = [
  { dbField: 'return_keys_received', labelKey: 'returnKeysReceived' },
  { dbField: 'return_documents_received', labelKey: 'returnDocumentsReceived' },
];

const DEPOSIT_OPTIONS: { value: string; labelKey: string }[] = [
  { value: 'returned', labelKey: 'returnDepositReturned' },
  { value: 'pending_admin_return', labelKey: 'returnDepositPendingAdmin' },
  { value: 'held_damage', labelKey: 'returnDepositHeldDamage' },
];

type ReturnOfficeSectionCardProps = {
  localInstance: ChecklistInstanceType;
  isChecklistLocked: boolean;
  onToggleField: (field: ReturnBooleanField) => void;
  onSetDepositStatus: (value: string) => void;
  highlight?: boolean;
};

export default function ReturnOfficeSectionCard({
  localInstance,
  isChecklistLocked,
  onToggleField,
  onSetDepositStatus,
  highlight,
}: ReturnOfficeSectionCardProps) {
  const t = useTranslations('checklistDetail');
  const th = useTranslations('hints');
  const { locale } = useParams<{ locale: string }>();

  return (
    <div id="cf-return-office" style={{
      scrollMarginTop: '80px',
      padding: '16px',
      display: 'flex',
      flexDirection: 'column',
      gap: '16px',
      border: highlight ? '1px solid #fca5a5' : undefined,
      borderRadius: highlight ? '8px' : undefined,
      backgroundColor: highlight ? 'rgba(239,68,68,0.03)' : undefined,
      transition: 'border-color 0.2s, background-color 0.2s',
    }}>
      {/* Checkbox confirmations */}
      <div>
        <p style={{
          fontSize: '12px',
          fontWeight: 600,
          color: 'rgb(var(--muted))',
          textTransform: 'uppercase',
          letterSpacing: '0.05em',
          margin: '0 0 10px 0',
        }}>
          {t('returnCloseConfirmationsTitle')}
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {RETURN_FIELDS.map(({ dbField, labelKey }) => {
            const checked = !!(localInstance as Record<string, unknown>)[dbField];
            return (
              <label
                key={dbField}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  cursor: isChecklistLocked ? 'default' : 'pointer',
                  border: '1px solid rgb(var(--border))',
                  borderRadius: '6px',
                  padding: '12px',
                  opacity: isChecklistLocked ? 0.75 : 1,
                }}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={isChecklistLocked}
                  onChange={() => onToggleField(dbField)}
                  style={{ position: 'absolute', opacity: 0, width: 0, height: 0 }}
                />
                <div style={{
                  width: '20px',
                  height: '20px',
                  border: checked ? '2px solid rgb(var(--brand))' : '2px solid rgb(var(--border))',
                  borderRadius: '4px',
                  backgroundColor: 'rgb(var(--surface))',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}>
                  {checked && (
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
                      <path
                        d="M13.3332 4L5.99984 11.3333L2.6665 8"
                        stroke="rgb(var(--brand))"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  )}
                </div>
                <span className="label" style={{ fontWeight: 500, margin: 0 }}>
                  {t(labelKey as Parameters<typeof t>[0])}
                </span>
              </label>
            );
          })}
        </div>
      </div>

      {/* Deposit status */}
      <div>
        <p style={{
          fontSize: '12px',
          fontWeight: 600,
          color: 'rgb(var(--muted))',
          textTransform: 'uppercase',
          letterSpacing: '0.05em',
          margin: '0 0 10px 0',
        }}>
          {t('returnDepositStatusTitle')}
        </p>
        {noDepositNeeded(localInstance.bookings) ? (
          <p data-testid="return-no-deposit" style={{ margin: 0, padding: '12px', border: '1px dashed rgb(var(--border))', borderRadius: '6px', fontSize: '14px', color: 'rgb(var(--muted))' }}>
            {t('freeStayNoDeposit')}
          </p>
        ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {/* Three plain choices (PR 3): Give back now / Office will send it / Keep (damage). */}
          {DEPOSIT_OPTIONS.map(({ value, labelKey }) => {
            const selected = localInstance.return_deposit_status === value;
            return (
              <button
                key={value}
                type="button"
                data-testid={`return-deposit-${value}`}
                aria-pressed={selected}
                onClick={() => { if (!isChecklistLocked) onSetDepositStatus(value); }}
                disabled={isChecklistLocked}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  minHeight: '52px',
                  cursor: isChecklistLocked ? 'default' : 'pointer',
                  border: selected ? '2px solid rgb(var(--brand))' : '1px solid rgb(var(--border))',
                  borderRadius: '8px',
                  padding: '12px 14px',
                  opacity: isChecklistLocked ? 0.75 : 1,
                  background: 'none',
                  width: '100%',
                  textAlign: 'left',
                }}
              >
                <div style={{
                  width: '18px',
                  height: '18px',
                  borderRadius: '50%',
                  border: selected ? '2px solid rgb(var(--brand))' : '2px solid rgb(var(--border))',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}>
                  {selected && (
                    <div style={{
                      width: '8px',
                      height: '8px',
                      borderRadius: '50%',
                      backgroundColor: 'rgb(var(--brand))',
                    }} />
                  )}
                </div>
                <span className="label" style={{ fontWeight: 500, margin: 0 }}>
                  {t(labelKey as Parameters<typeof t>[0])}
                </span>
              </button>
            );
          })}
          {/* Keep (damage): the kept amount is entered on the booking's deposit payment (partial refund, 191). */}
          {localInstance.return_deposit_status === 'held_damage' && localInstance.booking_id && (
            <p data-testid="return-deposit-keep-note" style={{ margin: 0, fontSize: '13px', color: 'rgb(var(--text))' }}>
              {t('returnDepositKeepNote')}{' '}
              <Link href={`/${locale}/staff/bookings/${localInstance.booking_id}#booking-payments`} data-testid="return-deposit-keep-link" {...hint(th('clDepositKeepLink'))} style={{ color: 'rgb(var(--brand))', fontWeight: 600 }}>
                {t('returnDepositKeepLink')}
              </Link>
            </p>
          )}
        </div>
        )}
      </div>
    </div>
  );
}
