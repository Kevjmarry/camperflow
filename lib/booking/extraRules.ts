// Extras phase 6 (migration 119): "needs" and "not with" rules between catalogue extras.
// The same check as the database's extras_rules_problem(): over everything booked (standalone
// extras and the package's parts), a booked extra must have what it needs (when that extra is
// active) and nothing it can't go with. Used by the widget (to guide the guest) and the staff
// editor (as a warning; staff may override).

export interface ExtraRule { id: string; requires: string[]; excludes: string[] }
export type RuleProblem = { extra: string; needs: string } | { extra: string; conflicts: string }

export function ruleProblems(rules: ExtraRule[], booked: Iterable<string>, active?: Set<string>): RuleProblem[] {
  const sel = new Set(booked)
  const out: RuleProblem[] = []
  for (const r of rules) {
    if (!sel.has(r.id)) continue
    for (const n of r.requires) if (!sel.has(n) && (!active || active.has(n))) out.push({ extra: r.id, needs: n })
    for (const x of r.excludes) if (sel.has(x)) out.push({ extra: r.id, conflicts: x })
  }
  return out
}

/** The booked extra that `id` can't go with (in either direction), if any. */
export function conflictWith(rules: ExtraRule[], id: string, booked: Iterable<string>): string | null {
  const sel = new Set(booked)
  const own = rules.find((r) => r.id === id)
  for (const x of own?.excludes ?? []) if (sel.has(x)) return x
  for (const r of rules) if (r.id !== id && sel.has(r.id) && r.excludes.includes(id)) return r.id
  return null
}
