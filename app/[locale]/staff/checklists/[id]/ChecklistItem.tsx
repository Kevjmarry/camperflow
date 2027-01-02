'use client';

import { memo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { hint } from '@/lib/ui/hint';
import type { ActivityLogEntry, EvidencePhoto } from './types';
import SaveErrorNotice from './SaveErrorNotice';

type DbIssueSeverity = 'low' | 'medium' | 'high' | 'critical';
type IssueSeverity = 'attention' | 'urgent';

export type ChecklistItemType = {
  id: string;
  template_item_id: string;
  checked: boolean;
  notes: string | null;
  checked_at: string | null;
  checked_by: string | null;
  created_at: string;
  issue_flag: boolean | null;
  issue_title: string | null;
  issue_description: string | null;
  issue_severity: DbIssueSeverity | null;
  issue_blocking: boolean | null;
  issue_photo_paths: string[] | null;
  linked_vehicle_issue_id: string | null;
  template: {
    label: string;
    sort_order: number;
    section: string | null;
  };
};

export type FlagDraft = {
  severity: IssueSeverity;
  note: string;
  saving: boolean;
  error: string | null;
  photos: EvidencePhoto[];
};

function dbToUiSeverity(db: DbIssueSeverity | null | undefined): IssueSeverity {
  switch (db) {
    case 'high':
    case 'critical':
      return 'urgent';
    default:
      return 'attention';
  }
}

const severityBadgeStyles: Record<IssueSeverity, { bg: string; color: string; border: string }> = {
  attention: { bg: '#fefce8', color: '#a16207', border: '#fbbf24' },
  urgent: { bg: '#fef3c7', color: '#92400e', border: '#f59e0b' },
};

type ChecklistItemProps = {
  item: ChecklistItemType;
  displayLabel?: string;
  isChecklistLocked: boolean;
  isNotesOpen: boolean;
  isFlagPanelOpen: boolean;
  flagDraft: FlagDraft | null;
  isResolvingFlag: boolean;
  initialsByUserId: Record<string, string>;
  userId: string | null;
  onToggle: () => void;
  onToggleNotes: () => void;
  onOpenFlagPanel: () => void;
  onCloseFlagPanel: () => void;
  onResolveFlag: () => void;
  onFlagDraftChange: (field: 'severity' | 'note', value: string) => void;
  onFlagAddPhotos: (files: FileList | null) => void;
  onFlagRemovePhoto: (index: number) => void;
  onSaveFlag: () => void;
  onNotesChange: (value: string) => void;
  onNotesBlur: (value: string) => void;
  /** Autosave state of this item's note; 'error' shows a "Not saved — Retry" indicator. */
  noteSaveState?: 'saving' | 'error' | null;
  onRetryNoteSave?: () => void;
  issuePhotoUrls: string[];
  /** True once the checklist is completed and this item is eligible to receive append-only supplementary notes. */
  canAddSupplementaryNote?: boolean;
  /** Post-completion notes added for this item — immutable once created. */
  supplementaryNotes?: ActivityLogEntry[];
  onAddSupplementaryNote?: (text: string) => void;
};

function ChecklistItem({
  item,
  displayLabel,
  isChecklistLocked,
  isNotesOpen,
  isFlagPanelOpen,
  flagDraft,
  isResolvingFlag,
  initialsByUserId,
  userId,
  onToggle,
  onToggleNotes,
  onOpenFlagPanel,
  onCloseFlagPanel,
  onResolveFlag,
  onFlagDraftChange,
  onFlagAddPhotos,
  onFlagRemovePhoto,
  onSaveFlag,
  onNotesChange,
  onNotesBlur,
  noteSaveState,
  onRetryNoteSave,
  issuePhotoUrls,
  canAddSupplementaryNote,
  supplementaryNotes,
  onAddSupplementaryNote,
}: ChecklistItemProps) {
  const t = useTranslations('checklistDetail');
  const th = useTranslations('hints');
  const [isAddingNote, setIsAddingNote] = useState(false);
  // Usability audit PR 3 (2026-12-31): note and flag sit behind one "Problem?" button until needed.
  const [problemOpen, setProblemOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');

  const submitSupplementaryNote = () => {
    const trimmed = noteDraft.trim();
    if (!trimmed) return;
    onAddSupplementaryNote?.(trimmed);
    setNoteDraft('');
    setIsAddingNote(false);
  };

  const checkerInitials =
    item.checked && item.checked_by
      ? initialsByUserId[item.checked_by] ?? null
      : null;

  const isFlagged = !!item.issue_flag;
  const itemUiSeverity = isFlagged ? dbToUiSeverity(item.issue_severity) : null;
  const badgeStyle = isFlagged && itemUiSeverity ? severityBadgeStyles[itemUiSeverity] : null;

  const severityLabel = (severity: IssueSeverity): string => {
    switch (severity) {
      case 'attention': return t('severityAttention');
      case 'urgent': return t('severityUrgent');
    }
  };

  const photoInputId = `flag-photos-${item.id}`;

  return (
    <div
      data-testid={`checklist-item-${item.id}`}
      style={{
        border: isFlagged
          ? '1px solid #f59e0b'
          : '1px solid rgb(var(--border))',
        borderRadius: '6px',
        padding: '12px',
        opacity: isChecklistLocked ? 0.75 : 1,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
        <label
          htmlFor={isChecklistLocked ? undefined : `check-${item.id}`}
          data-testid="item-check-target"
          style={{
            // 44 px tap area around the 20 px box (outdoor tablet use); the box stays where it was.
            padding: '12px',
            margin: '-10px -12px -12px -12px',
            cursor: isChecklistLocked ? 'default' : 'pointer',
            flexShrink: 0,
            position: 'relative',
            display: 'block',
          }}
        >
          {!isChecklistLocked && (
            <input
              type="checkbox"
              id={`check-${item.id}`}
              checked={item.checked}
              onChange={onToggle}
              style={{ position: 'absolute', opacity: 0, width: 0, height: 0 }}
            />
          )}
          <div
            style={{
              width: '20px',
              height: '20px',
              border: item.checked
                ? '2px solid rgb(var(--brand))'
                : '2px solid rgb(var(--border))',
              borderRadius: '4px',
              backgroundColor: 'rgb(var(--surface))',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {item.checked && (
              <svg
                width="16"
                height="16"
                viewBox="0 0 16 16"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
              >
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
        </label>

        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
              marginBottom: '4px',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                flex: 1,
                minWidth: 0,
              }}
            >
              <span
                className="label"
                style={{ fontWeight: 500, margin: 0 }}
              >
                {displayLabel ?? item.template.label}
              </span>
              {checkerInitials && (
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: '20px',
                    height: '20px',
                    borderRadius: '50%',
                    border: '1px solid rgb(var(--border))',
                    backgroundColor: 'rgb(var(--surface))',
                    color: 'rgb(var(--muted))',
                    fontSize: '10px',
                    fontWeight: 600,
                    flexShrink: 0,
                  }}
                >
                  {checkerInitials}
                </span>
              )}
              {/* Flagged badge */}
              {isFlagged && badgeStyle && itemUiSeverity && (
                <span
                  title={t('flagAlreadyOpen')}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '3px',
                    padding: '1px 6px',
                    borderRadius: '4px',
                    fontSize: '11px',
                    fontWeight: 600,
                    backgroundColor: badgeStyle.bg,
                    color: badgeStyle.color,
                    border: `1px solid ${badgeStyle.border}`,
                    flexShrink: 0,
                    cursor: 'default',
                  }}
                >
                  ⚑ {severityLabel(itemUiSeverity)}
                </span>
              )}
            </div>

            {/* One "Problem?" button until a note or flag is wanted (or already there). */}
            {!isChecklistLocked && !(problemOpen || isNotesOpen || isFlagPanelOpen || isFlagged || !!item.notes) && (
              <button
                type="button"
                data-testid="item-problem-toggle"
                {...hint(th('clProblem'))}
                onClick={() => setProblemOpen(true)}
                style={{ minHeight: '44px', margin: '-11px 0', display: 'inline-flex', alignItems: 'center', background: 'none', border: 'none', padding: 0, cursor: 'pointer', flexShrink: 0 }}
              >
                <span style={{ fontSize: '12px', color: 'rgb(var(--muted))', border: '1px solid rgb(var(--border))', borderRadius: '4px', padding: '2px 8px', whiteSpace: 'nowrap', fontWeight: 500 }}>
                  {t('problemToggle')}
                </span>
              </button>
            )}

            {/* Action buttons: notes + flag (unlocked only) */}
            {!isChecklistLocked && (problemOpen || isNotesOpen || isFlagPanelOpen || isFlagged || !!item.notes) && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                <button
                  type="button"
                  data-testid="item-notes-toggle"
                  onClick={onToggleNotes}
                  style={{
                    minHeight: '44px', margin: '-11px 0', display: 'inline-flex', alignItems: 'center', 
                    fontSize: '12px',
                    color: 'rgb(var(--brand))',
                    background: 'none',
                    border: 'none',
                    cursor: 'pointer',
                    padding: '2px 6px',
                    textDecoration: 'underline',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {item.notes ? t('editNote') : t('addNote')}
                </button>

                {/* Flag button — hidden if already flagged */}
                {!isFlagged && (
                  <button
                    type="button"
                    data-testid="item-flag-open"
                    {...hint(th('clFlag'))}
                    onClick={isFlagPanelOpen ? onCloseFlagPanel : onOpenFlagPanel}
                    style={{ minHeight: '44px', margin: '-11px 0', display: 'inline-flex', alignItems: 'center', background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}
                  >
                    <span style={{
                      fontSize: '12px',
                      color: isFlagPanelOpen ? '#92400e' : 'rgb(var(--muted))',
                      background: isFlagPanelOpen ? '#fef3c7' : 'none',
                      border: isFlagPanelOpen ? '1px solid #fbbf24' : '1px solid rgb(var(--border))',
                      borderRadius: '4px',
                      padding: '2px 8px',
                      whiteSpace: 'nowrap',
                      fontWeight: 500,
                    }}>
                      ⚑ {t('flag')}
                    </span>
                  </button>
                )}

                {/* Resolve button — shown only when item is flagged */}
                {isFlagged && (
                  <button
                    type="button"
                    data-testid="item-flag-resolve"
                    {...hint(th('clFlagResolve'))}
                    onClick={onResolveFlag}
                    disabled={isResolvingFlag}
                    style={{ minHeight: '44px', margin: '-11px 0', display: 'inline-flex', alignItems: 'center', background: 'none', border: 'none', padding: 0, cursor: isResolvingFlag ? 'not-allowed' : 'pointer' }}
                  >
                    <span style={{
                      fontSize: '12px',
                      fontWeight: 500,
                      color: isResolvingFlag ? 'rgb(var(--muted))' : '#166534',
                      border: `1px solid ${isResolvingFlag ? 'rgb(var(--border))' : '#86efac'}`,
                      borderRadius: '4px',
                      padding: '2px 8px',
                      whiteSpace: 'nowrap',
                      opacity: isResolvingFlag ? 0.6 : 1,
                    }}>
                      {isResolvingFlag ? t('resolving') : t('resolveFlag')}
                    </span>
                  </button>
                )}
              </div>
            )}

            {/* Locked but still eligible for append-only additions */}
            {isChecklistLocked && canAddSupplementaryNote && !isAddingNote && (
              <button
                type="button"
                onClick={() => setIsAddingNote(true)}
                {...hint(th('clNoteAfter'))}
                style={{
                  minHeight: '44px', margin: '-11px 0', display: 'inline-flex', alignItems: 'center', 
                  fontSize: '12px',
                  color: 'rgb(var(--brand))',
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  padding: '2px 6px',
                  textDecoration: 'underline',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                {t('addNote')}
              </button>
            )}
          </div>

          {/* Notes: read-only preview when closed */}
          {!isChecklistLocked && !isNotesOpen && item.notes && (
            <div
              style={{
                fontSize: '13px',
                color: 'rgb(var(--muted))',
                overflow: 'hidden',
                display: '-webkit-box',
                WebkitLineClamp: 2,
                WebkitBoxOrient: 'vertical',
                lineHeight: '1.4',
              }}
            >
              {item.notes}
            </div>
          )}

          {!isChecklistLocked && isNotesOpen && (
            <textarea
              data-testid="item-notes-input"
              placeholder={t('notesPlaceholder')}
              value={item.notes ?? ''}
              onChange={(e) => onNotesChange(e.target.value)}
              onBlur={(e) => onNotesBlur(e.target.value)}
              rows={2}
              className="input"
              style={{
                marginTop: '6px',
                width: '100%',
                resize: 'vertical',
                fontSize: '14px',
                fontFamily: 'inherit',
              }}
            />
          )}

          {/* Shown whether or not the notes panel is open, so a failed save is never silent */}
          {noteSaveState === 'error' && onRetryNoteSave && (
            <SaveErrorNotice onRetry={onRetryNoteSave} />
          )}

          {/* Locked: show note as read-only text */}
          {isChecklistLocked && item.notes && (
            <div
              style={{
                fontSize: '13px',
                color: 'rgb(var(--muted))',
                overflow: 'hidden',
                display: '-webkit-box',
                WebkitLineClamp: 2,
                WebkitBoxOrient: 'vertical',
                lineHeight: '1.4',
              }}
            >
              {item.notes}
            </div>
          )}

          {/* Post-completion supplementary notes — immutable once added, distinct from the original note above */}
          {supplementaryNotes && supplementaryNotes.length > 0 && (
            <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {supplementaryNotes.map((entry) => (
                <div
                  key={entry.id}
                  style={{
                    fontSize: '12px',
                    padding: '6px 8px',
                    borderRadius: '4px',
                    border: '1px solid rgb(var(--border))',
                    backgroundColor: 'rgba(var(--brand), 0.03)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'rgb(var(--muted))', marginBottom: '3px' }}>
                    <span style={{ fontWeight: 600 }}>{t('addedAfterCompletion')}</span>
                    <span>·</span>
                    <span>{new Date(entry.created_at).toLocaleString()}</span>
                    {initialsByUserId[entry.created_by] && (
                      <>
                        <span>·</span>
                        <span>{initialsByUserId[entry.created_by]}</span>
                      </>
                    )}
                  </div>
                  <div style={{ color: 'rgb(var(--text))', lineHeight: 1.4 }}>{entry.note_text}</div>
                </div>
              ))}
            </div>
          )}

          {isChecklistLocked && isAddingNote && (
            <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <textarea
                placeholder={t('notesPlaceholder')}
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                rows={2}
                className="input"
                autoFocus
                style={{ width: '100%', resize: 'vertical', fontSize: '14px', fontFamily: 'inherit' }}
              />
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  onClick={submitSupplementaryNote}
                  disabled={!noteDraft.trim()}
                  className="btn btn-primary"
                  style={{ padding: '4px 12px', fontSize: '12px' }}
                >
                  {t('saveNote')}
                </button>
                <button
                  type="button"
                  onClick={() => { setIsAddingNote(false); setNoteDraft(''); }}
                  style={{
                    fontSize: '12px',
                    padding: '4px 10px',
                    borderRadius: '4px',
                    border: '1px solid rgb(var(--border))',
                    backgroundColor: 'rgb(var(--surface))',
                    color: 'rgb(var(--muted))',
                    cursor: 'pointer',
                  }}
                >
                  {t('cancel')}
                </button>
              </div>
            </div>
          )}

          {/* Saved flag detail — description + photo thumbnails shown when panel is closed */}
          {isFlagged && !isFlagPanelOpen && (item.issue_description || issuePhotoUrls.length > 0) && (
            <div style={{ marginTop: '6px' }}>
              {item.issue_description && (
                <div
                  style={{
                    fontSize: '13px',
                    color: '#92400e',
                    lineHeight: '1.4',
                    marginBottom: issuePhotoUrls.length > 0 ? '6px' : 0,
                  }}
                >
                  {item.issue_description}
                </div>
              )}
              {issuePhotoUrls.length > 0 && (
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  {issuePhotoUrls.map((url, idx) => (
                    <a key={idx} href={url} target="_blank" rel="noopener noreferrer">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={url}
                        alt=""
                        style={{
                          width: '56px',
                          height: '56px',
                          objectFit: 'cover',
                          borderRadius: '4px',
                          border: '1px solid #fbbf24',
                          display: 'block',
                        }}
                      />
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Inline flag panel */}
          {isFlagPanelOpen && flagDraft && (
            <div
              style={{
                marginTop: '10px',
                padding: '10px 12px',
                borderRadius: '6px',
                border: '1px solid #fbbf24',
                backgroundColor: '#fffbeb',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
              }}
            >
              {/* Severity */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <label
                  style={{ fontSize: '12px', fontWeight: 600, color: '#92400e', flexShrink: 0 }}
                >
                  {t('severity')}
                </label>
                <select
                  value={flagDraft.severity}
                  onChange={(e) => onFlagDraftChange('severity', e.target.value)}
                  style={{
                    fontSize: '12px',
                    padding: '3px 6px',
                    borderRadius: '4px',
                    border: '1px solid #fbbf24',
                    backgroundColor: '#fff',
                    color: '#92400e',
                    cursor: 'pointer',
                  }}
                >
                  <option value="attention">{t('severityAttention')}</option>
                  <option value="urgent">{t('severityUrgent')}</option>
                </select>
              </div>

              {/* Note */}
              <textarea
                placeholder={t('issueNotePlaceholder')}
                value={flagDraft.note}
                onChange={(e) => onFlagDraftChange('note', e.target.value)}
                rows={2}
                style={{
                  fontSize: '13px',
                  fontFamily: 'inherit',
                  padding: '6px 8px',
                  borderRadius: '4px',
                  border: flagDraft.error ? '1px solid #ef4444' : '1px solid #fbbf24',
                  backgroundColor: '#fff',
                  resize: 'vertical',
                  width: '100%',
                  boxSizing: 'border-box',
                }}
              />

              {/* Photos */}
              <div>
                <div style={{ fontSize: '12px', fontWeight: 600, color: '#92400e', marginBottom: '6px' }}>
                  {t('flagPhotosTitle')}
                </div>
                {flagDraft.photos.length > 0 && (
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '6px' }}>
                    {flagDraft.photos.map((photo, idx) => {
                      const src = photo.kind === 'stored'
                        ? photo.url
                        : URL.createObjectURL(photo.file);
                      const isFailed = photo.kind === 'failed';
                      return (
                        <div
                          key={idx}
                          style={{ position: 'relative', width: '64px', height: '64px', flexShrink: 0 }}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={src}
                            alt=""
                            style={{
                              width: '64px',
                              height: '64px',
                              objectFit: 'cover',
                              borderRadius: '4px',
                              border: isFailed ? '1px solid #ef4444' : '1px solid #fbbf24',
                              display: 'block',
                              opacity: photo.kind === 'new' ? 0.65 : 1,
                            }}
                          />
                          <button
                            type="button"
                            onClick={() => onFlagRemovePhoto(idx)}
                            {...hint(th('clFlagPhotoRemove'))}
                            style={{
                              // 28 px tap area (transparent) around the same 16 px badge, same place
                              position: 'absolute',
                              top: '-12px',
                              right: '-12px',
                              width: '28px',
                              height: '28px',
                              border: 'none',
                              background: 'none',
                              cursor: 'pointer',
                              padding: 0,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            <span style={{
                              width: '16px',
                              height: '16px',
                              boxSizing: 'border-box',
                              borderRadius: '50%',
                              border: '1px solid #fbbf24',
                              backgroundColor: '#fff',
                              color: '#92400e',
                              fontSize: '10px',
                              lineHeight: '14px',
                              textAlign: 'center',
                              fontWeight: 700,
                            }}>✕</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
                {flagDraft.photos.length < 3 && (
                  <>
                    <input
                      id={photoInputId}
                      type="file"
                      accept="image/*"
                      multiple
                      style={{ display: 'none' }}
                      onChange={(e) => onFlagAddPhotos(e.target.files)}
                    />
                    <label
                      htmlFor={photoInputId}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        fontSize: '12px',
                        fontWeight: 500,
                        padding: '3px 10px',
                        borderRadius: '4px',
                        border: '1px solid #fbbf24',
                        backgroundColor: '#fff',
                        color: '#92400e',
                        cursor: 'pointer',
                      }}
                    >
                      {t('addFlagPhoto')}
                    </label>
                  </>
                )}
              </div>

              {flagDraft.error && (
                <div style={{ fontSize: '12px', color: '#ef4444' }}>{flagDraft.error}</div>
              )}

              {/* Actions */}
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  onClick={onSaveFlag}
                  disabled={flagDraft.saving || !userId}
                  style={{
                    fontSize: '12px',
                    fontWeight: 600,
                    padding: '4px 12px',
                    borderRadius: '4px',
                    border: '1px solid #f59e0b',
                    backgroundColor: (flagDraft.saving || !userId) ? '#fef3c7' : '#f59e0b',
                    color: (flagDraft.saving || !userId) ? '#92400e' : '#fff',
                    cursor: (flagDraft.saving || !userId) ? 'not-allowed' : 'pointer',
                    opacity: (flagDraft.saving || !userId) ? 0.7 : 1,
                  }}
                >
                  {flagDraft.saving ? t('saving') : t('saveFlag')}
                </button>
                <button
                  type="button"
                  onClick={onCloseFlagPanel}
                  disabled={flagDraft.saving}
                  style={{
                    fontSize: '12px',
                    padding: '4px 10px',
                    borderRadius: '4px',
                    border: '1px solid rgb(var(--border))',
                    backgroundColor: 'rgb(var(--surface))',
                    color: 'rgb(var(--muted))',
                    cursor: flagDraft.saving ? 'not-allowed' : 'pointer',
                  }}
                >
                  {t('cancel')}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// Typing speed (Kevin 2026-12-24): a row re-renders only when its own data changes, not on every
// keystroke elsewhere in the checklist. Callbacks are skipped in the comparison: the parent's row
// callbacks always call its latest handlers (rowHandlersRef in ChecklistDetailClient), so an
// older callback is never stale. Lists built fresh each render are compared by their contents.
function sameRow(a: ChecklistItemProps, b: ChecklistItemProps): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof ChecklistItemProps>
  for (const k of keys) {
    const x = a[k] as unknown, y = b[k] as unknown
    if (typeof x === 'function' && typeof y === 'function') continue
    if (k === 'issuePhotoUrls') { if ((a.issuePhotoUrls ?? []).join('|') !== (b.issuePhotoUrls ?? []).join('|')) return false; continue }
    if (k === 'supplementaryNotes') {
      const p = a.supplementaryNotes ?? [], q = b.supplementaryNotes ?? []
      if (p.length !== q.length || p.some((e, i) => e !== q[i])) return false
      continue
    }
    if (x !== y) return false
  }
  return true
}

export default memo(ChecklistItem, sameRow)
