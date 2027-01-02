// Day marks for the staff calendar (components/DateLayer.tsx, Kevin 2027-01-02): a page can say
// something about each day ("3 vans free"). A date field opts in with data-date-marks="<key>"; the
// page registers a loader under that key while it is on screen. Nothing here reads the database:
// the loader is the page's own, company-scoped query.

export type DayMark = { tone: 'free' | 'low' | 'none'; label: string }
export type DayMarksLoader = (fromDate: string, toDate: string) => Promise<Record<string, DayMark>>

const loaders = new Map<string, DayMarksLoader>()

/** Register a loader; returns the function that removes it again (for a useEffect clean-up). */
export function registerDateMarks(key: string, loader: DayMarksLoader): () => void {
  loaders.set(key, loader)
  return () => { if (loaders.get(key) === loader) loaders.delete(key) }
}

export function dateMarksLoader(key: string | null | undefined): DayMarksLoader | null {
  return key ? loaders.get(key) ?? null : null
}
