'use client'

import Link from 'next/link'
import { useParams, usePathname } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTheme } from '@/contexts/ThemeContext'
import { useCanManage, useStaffKind } from './useCanManage'
import { isSetupPath } from '@/lib/staff/setupPaths'
import { SEARCH_ENTRIES, searchEntries, type SearchEntry, type SearchText } from '@/lib/settingsSearch/registry'

// Settings search (settings audit, 2026-12-23): a magnifier in the top bar (desktop) and the phone
// header opens a search over every staff page and settings section. Choosing a result opens the
// page, the tab that holds the section, scrolls to it and flashes it (components/ScrollToHash).
// "/" opens it from anywhere outside a text field.

type Item = { entry: SearchEntry; text: SearchText }

const NO_CORE_PATHS = ['/settings/notifications', '/addons', '/settings/billing']

export default function SettingsSearch({ variant }: { variant: 'desktop' | 'mobile' }) {
  const { locale } = useParams<{ locale: string }>()
  const pathname = usePathname()
  const t = useTranslations('settingsSearch')
  const tAll = useTranslations()
  const { company } = useTheme()
  const canManage = useCanManage()
  const kind = useStaffKind() // 251: set-up pages only for people with set-up rights
  // Open on the page it was opened on: a new page (also after the leave-without-saving question) closes it.
  const [openAt, setOpenAt] = useState<string | null>(null)
  const open = openAt === pathname
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)

  const coreAccess = company?.core_operations_access ?? true
  const items: Item[] = useMemo(() => SEARCH_ENTRIES
    .filter((e) => !e.manager || canManage === true)
    .filter((e) => !isSetupPath(`/staff${e.path}`) || kind?.setup === true)
    .filter((e) => coreAccess || NO_CORE_PATHS.includes(e.path))
    .map((entry) => ({
      entry,
      text: {
        title: t(`items.${entry.id}.title`),
        words: t(`items.${entry.id}.words`),
        where: entry.where.map((k) => tAll(k)).join(' · '),
        en: entry.en,
      },
    })), [t, tAll, canManage, kind, coreAccess])
  const results = useMemo(() => searchEntries(items, query), [items, query])

  // "/" opens the search (desktop only, so the phone and desktop copies don't both react).
  useEffect(() => {
    if (variant !== 'desktop') return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return
      const el = e.target as HTMLElement | null
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return
      if (!buttonRef.current?.offsetParent) return // hidden (phone layout)
      e.preventDefault(); setOpenAt(pathname)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [variant, pathname])

  const close = useCallback(() => {
    setOpenAt(null); setQuery(''); setActive(0)
    buttonRef.current?.focus()
  }, [])

  useEffect(() => {
    if (!open) return
    inputRef.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, close])

  function hrefOf(e: SearchEntry) {
    return `/${locale}/staff${e.path}${e.hash ? `#${e.hash}` : ''}`
  }

  function choose(e: SearchEntry, ev?: React.MouseEvent) {
    if (e.hash) { try { sessionStorage.setItem('cf:flash', e.hash) } catch { /* private mode */ } }
    const samePage = pathname === `/${locale}/staff${e.path}`
    if (samePage && ev) {
      ev.preventDefault()
      if (e.hash) {
        if (window.location.hash === `#${e.hash}`) window.dispatchEvent(new HashChangeEvent('hashchange'))
        else window.location.assign(`#${e.hash}`)
      } else window.scrollTo({ top: 0 })
    }
    setOpenAt(null); setQuery(''); setActive(0)
  }

  function onInputKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, results.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)) }
    else if (e.key === 'Enter' && results[active]) {
      e.preventDefault()
      listRef.current?.querySelectorAll<HTMLAnchorElement>('a')[active]?.click()
    }
  }

  const desktop = variant === 'desktop'

  return (
    <>
      <button ref={buttonRef} type="button" data-testid={`settings-search-open-${variant}`} aria-label={t('open')} title={t('open')}
        onClick={() => setOpenAt(pathname)} className="settings-search-btn"
        style={{
          display: 'flex', alignItems: 'center', gap: 6, minHeight: 44, minWidth: 44, justifyContent: 'center',
          padding: desktop ? '0 var(--space-3)' : 0, background: 'none', border: 'none', cursor: 'pointer',
          color: 'rgb(var(--muted))', fontSize: 14,
        }}>
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="8.5" cy="8.5" r="5.5" stroke="currentColor" strokeWidth="1.8" />
          <path d="M13 13l4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
        {/* Kevin 2026-12-24: a word, not the "/" shortcut (the key still works). */}
        {desktop && <span data-testid="settings-search-label">{t('label')}</span>}
      </button>

      {open && (
        <div role="dialog" aria-modal="true" aria-label={t('open')} data-testid="settings-search-dialog"
          onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}
          className="settings-search-overlay"
          style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgb(0 0 0 / 0.35)', display: 'flex', justifyContent: 'center', alignItems: 'flex-start' }}>
          <style>{`
            .settings-search-panel { width: 100%; max-width: 560px; margin-top: 10vh; border-radius: 12px; max-height: 75vh; }
            @media (max-width: 767px) { .settings-search-panel { margin-top: 0; border-radius: 0; max-width: none; height: 100%; max-height: none; } }
            .settings-search-result[data-active="true"], .settings-search-result:hover { background: rgb(var(--brand) / 0.08); }
          `}</style>
          <div className="settings-search-panel surface" style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'rgb(var(--surface))' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', padding: 'var(--space-3)', borderBottom: '1px solid rgb(var(--border))' }}>
              <input ref={inputRef} type="search" className="input" data-testid="settings-search-input" value={query}
                placeholder={t('placeholder')} aria-label={t('placeholder')} autoComplete="off"
                role="combobox" aria-expanded={results.length > 0} aria-controls="settings-search-results"
                aria-activedescendant={results[active] ? `ssr-${results[active].entry.id}` : undefined}
                onChange={(e) => { setQuery(e.target.value); setActive(0) }} onKeyDown={onInputKey}
                style={{ flex: 1, fontSize: 16 }} />
              <button type="button" className="btn btn-secondary" data-testid="settings-search-close" onClick={close}>{t('close')}</button>
            </div>
            <div style={{ overflowY: 'auto', padding: 'var(--space-2) 0' }}>
              {!query.trim() ? (
                <p style={{ margin: 0, padding: 'var(--space-3) var(--space-4)', color: 'rgb(var(--muted))', fontSize: 14 }}>{t('hint')}</p>
              ) : results.length === 0 ? (
                <p data-testid="settings-search-none" style={{ margin: 0, padding: 'var(--space-3) var(--space-4)', color: 'rgb(var(--muted))', fontSize: 14 }}>{t('none')}</p>
              ) : (
                <ul ref={listRef} id="settings-search-results" role="listbox" aria-label={t('results')} data-testid="settings-search-results"
                  style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {results.map(({ entry, text }, i) => (
                    <li key={entry.id} role="option" id={`ssr-${entry.id}`} aria-selected={i === active}>
                      <Link href={hrefOf(entry)} data-testid={`settings-search-result-${entry.id}`} data-active={i === active ? 'true' : undefined}
                        className="settings-search-result" onClick={(ev) => choose(entry, ev)} onMouseEnter={() => setActive(i)}
                        style={{ display: 'block', padding: '10px var(--space-4)', textDecoration: 'none', color: 'rgb(var(--text))', minHeight: 44 }}>
                        <span style={{ display: 'block', fontWeight: 600 }}>{text.title}</span>
                        <span style={{ display: 'block', fontSize: 13, color: 'rgb(var(--muted))' }}>
                          {entry.kind === 'page' && !text.where ? t('page') : text.where}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
