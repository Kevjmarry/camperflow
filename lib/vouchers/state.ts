// Gift vouchers (migration 181): what a voucher is right now. The database keeps only
// pending_payment / active / cancelled; "used up" and "expired" follow from the balance
// (amount minus its live voucher payments) and the expiry date. Pure, for the list and tests.

export type VoucherState = 'pending_payment' | 'active' | 'used' | 'expired' | 'cancelled'

export function voucherState(v: { status: string; balance: number; expiresAt: string | null; today: string }): VoucherState {
  if (v.status === 'cancelled') return 'cancelled'
  if (v.status !== 'active') return 'pending_payment'
  if (v.balance <= 0) return 'used'
  if (v.expiresAt && v.expiresAt < v.today) return 'expired'
  return 'active'
}
