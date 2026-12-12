// The two demo companies: Alpine (shown to prospects) and its test-only copy used by the parallel
// WebKit CI run. Both are billing exempt; the app shows them as a new company on its free trial.
export const DEMO_COMPANY_IDS = ['aa8c5a35-8c06-4dee-8c13-7b3523f549d2', 'e2eb0000-0000-4000-8000-00000000000b'] as const

export function isDemoCompany(id: string | null | undefined): boolean {
  return !!id && (DEMO_COMPANY_IDS as readonly string[]).includes(id)
}
