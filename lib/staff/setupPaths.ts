// "Can edit set-up and prices" tick (migration 251, Kevin 2027-01-02): the pages only people with
// set-up rights see. Admins always have them; a manager needs the tick (staff_profiles.can_setup).
// The menus, the settings search and the page gate (components/staff/SetupGate.tsx) all read this list.
export const SETUP_PATHS = [
  '/staff/setup',
  '/staff/guest-content',
  '/staff/settings/messages',
  '/staff/settings/terms',
  '/staff/settings/billing',
  '/staff/pricing',
  '/staff/company',
  '/staff/addons',
] as const

/** Is this path (with or without the /locale prefix) one of the set-up pages? */
export function isSetupPath(pathname: string): boolean {
  const path = pathname.replace(/^\/[a-z]{2}(?=\/staff(\/|$))/, '').split(/[?#]/)[0]
  return SETUP_PATHS.some((p) => path === p || path.startsWith(p + '/'))
}

/** The rule of current_staff_can_setup() (251), for a profile row already read. */
export function profileCanSetup(p: { role?: string | null; can_manage?: boolean | null; can_setup?: boolean | null } | null | undefined): boolean {
  return !!p && (p.role === 'admin' || (p.can_manage === true && p.can_setup !== false))
}
