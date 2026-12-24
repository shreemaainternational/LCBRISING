import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdmin } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/server';
import { enqueueJob } from '@/lib/automation/engine';

export const runtime = 'nodejs';

const schema = z.object({ utr: z.string().trim().regex(/^[A-Za-z0-9]{8,40}$/, 'Enter the UTR: 8 to 40 letters or digits') });

/**
 * POST: an admin has matched a UPI QR donation to a bank entry. Gateway
 * payments are never confirmed here; only their signed webhook settles them.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  let actor;
  try { actor = await requireAdmin(); } catch (err) { if (err instanceof Response) return err; throw err; }

  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'invalid' }, { status: 400 });
  }
  const utr = parsed.data.utr.toUpperCase();

  const db = createAdminClient();
  const { data: donation, error: loadError } = await db.from('donations').select('id, payment_id').eq('id', id).maybeSingle();
  if (loadError) return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
  if (!donation?.payment_id) return NextResponse.json({ error: 'not found' }, { status: 404 });

  // The status guard makes a double click settle once.
  const { data: payment, error } = await db.from('payments')
    .update({ status: 'captured', utr })
    .eq('id', donation.payment_id).eq('method', 'manual').eq('type', 'donation').eq('status', 'created')
    .select('id').maybeSingle();
  if (error) {
    const duplicate = error.code === '23505';
    return NextResponse.json(
      { error: duplicate ? 'That UTR is already used by another payment' : 'Could not update payment' },
      { status: duplicate ? 409 : 500 },
    );
  }
  if (!payment) return NextResponse.json({ error: 'This donation is not waiting for UPI confirmation' }, { status: 409 });

  await db.from('payment_audit_logs').insert({
    actor_kind: 'admin',
    action: 'upi_donation_confirmed',
    detail: { donation_id: id, payment_id: payment.id, utr, confirmed_by: actor.id },
  });
  await enqueueJob('send_donation_receipt', { donation_id: id });
  await enqueueJob('on_donation_received', { donation_id: id });
  return NextResponse.json({ ok: true });
}
