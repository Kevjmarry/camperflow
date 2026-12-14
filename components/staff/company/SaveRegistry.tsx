'use client'

import { createContext, useContext, useEffect, useRef } from 'react'

// One Save for the whole Company page (Epic setup, item 11). Each section with its own fields
// (payments, driver limits, ID photos, slot deadline) reports here whether it has unsaved
// changes and how to save them; the page's Save button saves the page and every changed section.
// `id` is the section's anchor id on the page: the page reads its tab and heading from it.

export type SectionSave = { dirty: boolean; save: () => Promise<boolean> }
export type SaveRegistry = { set: (id: string, section: SectionSave | null) => void }

const Ctx = createContext<SaveRegistry | null>(null)
export const SaveRegistryProvider = Ctx.Provider

/** Joins the page's one Save. `save` resolves true when saved (or nothing to save), false when the
 *  section shows its own error message. */
export function useSectionSave(id: string, dirty: boolean, save: () => Promise<boolean>) {
  const registry = useContext(Ctx)
  const saveRef = useRef(save)
  useEffect(() => { saveRef.current = save })
  useEffect(() => {
    registry?.set(id, { dirty, save: () => saveRef.current() })
  }, [registry, id, dirty])
  useEffect(() => () => registry?.set(id, null), [registry, id])
}
