// Kevin 2026-12-26: photo groups split into even rows (8 → 4 + 4, 6 → 3 + 3) when they don't fit on one row.
/** Columns for `count` tiles when at most `maxCols` fit: one row if they fit, else the fewest rows, evenly filled. */
export function balancedColumns(count: number, maxCols: number): number {
  if (count <= maxCols) return maxCols
  return Math.ceil(count / Math.ceil(count / maxCols))
}
