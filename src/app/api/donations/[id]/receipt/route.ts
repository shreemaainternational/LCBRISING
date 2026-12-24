import { NextResponse } from 'next/server';
import { renderDonationReceipt } from '@/lib/pdf';
import { createAdminClient } from '@/lib/supabase/server';
import { isReceived } from '@/lib/donations/received';

export const runtime = 'nodejs';

/**
 * Public receipt download. The donation id acts as a capability:
 * it's a UUID that's only known to the donor (sent via the receipt
 * email after a successful payment).
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = createAdminClient();
  const { data: donation, error } = await supabase
    .from('donations')
    .select('*, payment:payments!donations_payment_id_fkey(razorpay_payment_id, utr, status), linked_payments:payments!fk_payment_donation(status)')
    .eq('id', id).single();
  if (error || !donation) return NextResponse.json({ error: 'not found' }, { status: 404 });

  const d = donation;
  if (!isReceived(d)) {
    return NextResponse.json({ error: 'payment not captured' }, { status: 402 });
  }

  const pdf = await renderDonationReceipt({
    receiptNo: d.receipt_no ?? d.id,
    donorName: d.donor_name,
    donorEmail: d.donor_email,
    donorPan: d.donor_pan,
    amount: d.amount,
    campaign: d.campaign,
    date: d.created_at,
    paymentRef: d.payment?.razorpay_payment_id ?? d.payment?.utr ?? null,
  });

  return new NextResponse(new Uint8Array(pdf), {
    status: 200,
    headers: {
      'content-type': 'application/pdf',
      // Carries donor email and PAN.
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex',
      'content-disposition': `inline; filename="receipt-${d.receipt_no}.pdf"`,
    },
  });
}
