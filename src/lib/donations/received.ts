/**
 * Which donations are money the club actually has.
 *
 * /api/donations/intent inserts the donation row BEFORE the donor pays, so
 * public.donations also holds abandoned and failed attempts. Every total,
 * report and 80G statement must go through this filter. Same rule as the SQL
 * function campaign_totals() (migration 0081):
 *   - a linked payment was captured, or
 *   - no payment row exists at all (cash / cheque / CSV recorded by an admin).
 */

/**
 * PostgREST columns the filter needs. The constraint names are required:
 * donations and payments reference each other, so a bare `payments(...)` embed
 * is ambiguous and fails with PGRST201.
 */
export const RECEIVED_COLUMNS =
  'payment_id, payment:payments!donations_payment_id_fkey(status), linked_payments:payments!fk_payment_donation(status)' as const;

type StatusRow = { status?: string | null };
type Embedded = StatusRow | StatusRow[] | null | undefined;

export interface DonationPaymentState {
  payment_id?: string | null;
  payment?: Embedded;
  linked_payments?: Embedded;
}

function statuses(value: Embedded): (string | null | undefined)[] {
  if (!value) return [];
  return (Array.isArray(value) ? value : [value]).map((p) => p.status);
}

export function isReceived(d: DonationPaymentState): boolean {
  const all = [...statuses(d.payment), ...statuses(d.linked_payments)];
  if (all.includes('captured')) return true;
  return !d.payment_id && all.length === 0;
}

export function onlyReceived<T extends DonationPaymentState>(rows: T[] | null | undefined): T[] {
  return (rows ?? []).filter(isReceived);
}

/** Status shown to admins: received, or why it does not count. */
export function donationStatus(d: DonationPaymentState): 'received' | 'pending' | 'failed' | 'refunded' {
  if (isReceived(d)) return 'received';
  const all = [...statuses(d.payment), ...statuses(d.linked_payments)];
  if (all.includes('refunded')) return 'refunded';
  if (all.includes('failed')) return 'failed';
  return 'pending';
}
