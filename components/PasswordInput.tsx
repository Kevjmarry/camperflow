'use client'

import { useState, type InputHTMLAttributes } from 'react'
import { useTranslations } from 'next-intl'

// Password box with an eye button to show what was typed (Kevin 2026-12-29). Used on every
// password field: staff login, sign-up, reset password, invite.

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>

export default function PasswordInput({ style, ...props }: Props) {
  const t = useTranslations('passwordField')
  const [visible, setVisible] = useState(false)
  return (
    <div style={{ position: 'relative', width: style?.width ?? '100%' }}>
      <input {...props} type={visible ? 'text' : 'password'} style={{ ...style, width: '100%', paddingRight: 44, boxSizing: 'border-box' }} />
      <button type="button" data-testid="password-toggle" aria-pressed={visible}
        aria-label={visible ? t('hide') : t('show')} title={visible ? t('hide') : t('show')}
        aria-controls={props.id}
        onClick={() => setVisible((v) => !v)}
        style={{ position: 'absolute', right: 2, top: '50%', transform: 'translateY(-50%)', width: 40, height: 40,
          display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none',
          cursor: 'pointer', color: 'rgb(var(--muted))', padding: 0 }}>
        <svg aria-hidden width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
          <circle cx="12" cy="12" r="3" />
          {visible && <line x1="3" y1="3" x2="21" y2="21" />}
        </svg>
      </button>
    </div>
  )
}
