import { NextResponse } from 'next/server';
import type { z } from 'zod';
import { donationIntentSchema } from '@/lib/validation/schemas';
import { createOrder } from '@/lib/razorpay';
import { initiatePayment, phonepeConfigured } from '@/lib/phonepe';
import { createAdminClient } from '@/lib/supabase/server';
import { rateLimit, clientIp } from '@/lib/rate-limit';
import { buildReceiptNo } from '@/lib/utils';
import { env, integrations } from '@/lib/env';
import { buildUpiString, getUpiConfig } from '@/lib/upi';
import { renderQrDataUrl } from '@/lib/qr';

export const runtime = 'nodejs';

async function recordUpiPledge(data: z.infer<typeof donationIntentSchema>, receiptNo: string): Promise<boolean> {
  try {
    const db = createAdminClient();
    // Payment first: if the second insert fails, what is left is an unpaid
    // payment row, never a donation that looks like recorded cash.
    const { data: payment, error: payErr } = await db.from('payments')
      .insert({ type: 'donation', amount: data.amount, status: 'created', method: 'manual', receipt_no: receiptNo })
      .select('id').single();
    if (payErr || !payment) throw new Error(payErr?.message ?? 'payment insert failed');
    const { data: donation, error: donErr } = await db.from('donations')
      .insert({
        donor_name: data.donor_name,
        donor_email: data.donor_email ?? null,
        donor_phone: data.donor_phone ?? null,
        donor_pan: data.donor_pan ?? null,
        amount: data.amount,
        campaign: data.campaign ?? null,
        message: data.message ?? null,
        is_anonymous: data.is_anonymous,
        receipt_no: receiptNo,
        payment_id: payment.id,
      })
      .select('id').single();
    if (donErr || !donation) throw new Error(donErr?.message ?? 'donation insert failed');
    await db.from('payments').update({ donation_id: donation.id }).eq('id', payment.id);
    return true;
  } catch (err) {
    console.error('[donate] UPI pledge not recorded:', err instanceof Error ? err.message : err);
    return false;
  }
}

export async function POST(req: Request) {
  const limit = rateLimit(`donate:${clientIp(req)}`, 20, 60_000);
  if (!limit.ok) return NextResponse.json({ error: 'Too many requests' }, { status: 429 });

  const json = await req.json().catch(() => null);
  const parsed = donationIntentSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid input', details: parsed.error.flatten() }, { status: 400 });
  }
  const data = parsed.data;

  // Refuse before writing anything, so an unavailable gateway doesn't leave
  // an abandoned donation row behind on every click.
  const available = { razorpay: integrations.razorpay, phonepe: phonepeConfigured(), upi: integrations.upi };
  if (!available[data.method]) {
    return NextResponse.json({ error: 'This payment method is not available right now.' }, { status: 503 });
  }

  const receiptNo = buildReceiptNo('DON');

  // --- UPI QR: the donor pays from their own app, an admin confirms the UTR.
  // The donor can still pay when the database is down; they are told to send
  // us the reference because we have no record to match it to.
  if (data.method === 'upi') {
    const recorded = await recordUpiPledge(data, receiptNo);
    const upiUrl = buildUpiString({ amount: data.amount, invoiceNo: receiptNo, note: `Donation ${receiptNo}` });
    return NextResponse.json({
      method: 'upi',
      recorded,
      receipt_no: receiptNo,
      upi_url: upiUrl,
      upi_id: getUpiConfig().vpa,
      qr: await renderQrDataUrl(upiUrl),
    });
  }

  const supabase = createAdminClient();

  // Insert provisional donation row
  const { data: donation, error: donErr } = await supabase
    .from('donations')
    .insert({
      donor_name: data.donor_name,
      donor_email: data.donor_email ?? null,
      donor_phone: data.donor_phone ?? null,
      donor_pan: data.donor_pan ?? null,
      amount: data.amount,
      campaign: data.campaign ?? null,
      message: data.message ?? null,
      is_anonymous: data.is_anonymous,
      receipt_no: receiptNo,
    })
    .select('id')
    .single();
  if (donErr || !donation) {
    return NextResponse.json({ error: donErr?.message ?? 'DB error' }, { status: 500 });
  }

  // Create payment record
  const { data: payment, error: payErr } = await supabase
    .from('payments')
    .insert({
      type: 'donation',
      amount: data.amount,
      donation_id: donation.id,
      status: 'created',
      receipt_no: receiptNo,
    })
    .select('id')
    .single();
  if (payErr || !payment) {
    return NextResponse.json({ error: payErr?.message ?? 'DB error' }, { status: 500 });
  }

  await supabase.from('donations')
    .update({ payment_id: payment.id })
    .eq('id', donation.id);

  // --- PhonePe PAY_PAGE flow -------------------------------------------
  if (data.method === 'phonepe') {
    const result = await initiatePayment({
      merchantTransactionId: receiptNo,
      merchantUserId: `DON-${donation.id.slice(0, 12)}`,
      amount: data.amount,
      redirectUrl: `${env.NEXT_PUBLIC_SITE_URL}/donate?phonepe=done`,
      callbackUrl: `${env.NEXT_PUBLIC_SITE_URL}/api/webhooks/phonepe`,
      mobile: data.donor_phone ?? undefined,
    });
    if (!result.success || !result.redirectUrl) {
      await supabase.from('payment_audit_logs').insert({
        actor_kind: 'system',
        action: 'phonepe_donation_initiate_failed',
        detail: { donation_id: donation.id, error: result.error },
      });
      return NextResponse.json(
        { error: result.error ?? 'PhonePe initiate failed' },
        { status: 502 },
      );
    }
    await supabase.from('payments')
      .update({ raw_event: { phonepe_initiated: result.raw } as unknown })
      .eq('id', payment.id);
    return NextResponse.json({
      method: 'phonepe',
      redirect_url: result.redirectUrl,
      donation_id: donation.id,
      payment_record_id: payment.id,
      receipt_no: receiptNo,
    });
  }

  // --- Razorpay checkout flow ------------------------------------------
  let order;
  try {
    order = await createOrder({
      amount: data.amount,
      receipt: receiptNo,
      notes: { donation_id: donation.id, payment_id: payment.id },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Razorpay error' },
      { status: 500 },
    );
  }

  await supabase.from('payments')
    .update({ razorpay_order_id: order.id })
    .eq('id', payment.id);

  return NextResponse.json({
    method: 'razorpay',
    order,
    donation_id: donation.id,
    payment_record_id: payment.id,
    receipt_no: receiptNo,
    key_id: env.NEXT_PUBLIC_RAZORPAY_KEY_ID ?? env.RAZORPAY_KEY_ID,
  });
}
