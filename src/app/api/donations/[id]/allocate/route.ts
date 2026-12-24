import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { adminBody, dbError } from '@/lib/admin-api';
import { writeAudit } from '@/lib/audit';

export const runtime = 'nodejs';

const schema = z.object({
  fund_id: z.string().uuid().nullable().optional(),
  commitment_id: z.string().uuid().nullable().optional(),
}).refine((b) => b.fund_id !== undefined || b.commitment_id !== undefined, 'nothing to change');

/** Files a donation under a fund and/or against one of the donor's pledges. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const input = await adminBody(req, schema);
  if (input instanceof Response) return input;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'not found' }, { status: 404 });

  const db = createAdminClient();
  const { data: donation, error: readError } = await db.from('donations')
    .select('id, donor_id, fund_id, commitment_id').eq('id', id).maybeSingle();
  if (readError) return dbError(readError, 'conflict');
  if (!donation) return NextResponse.json({ error: 'not found' }, { status: 404 });

  if (input.body.commitment_id) {
    const { data: pledge, error } = await db.from('commitments')
      .select('donor_id, cancelled_at').eq('id', input.body.commitment_id).maybeSingle();
    if (error) return dbError(error, 'conflict');
    if (!pledge || pledge.donor_id !== donation.donor_id) {
      return NextResponse.json({ error: 'That pledge belongs to another donor.' }, { status: 409 });
    }
    if (pledge.cancelled_at) return NextResponse.json({ error: 'That pledge is cancelled.' }, { status: 409 });
  }

  const { error } = await db.from('donations').update(input.body).eq('id', id);
  if (error) return dbError(error, 'conflict');
  await writeAudit({
    action: 'donation.allocate', entity: 'donations', entity_id: id,
    payload: { from: { fund_id: donation.fund_id, commitment_id: donation.commitment_id }, to: input.body },
    actor_user_id: input.actor.user_id ?? null, actor_member_id: input.actor.id,
  });
  return NextResponse.json({ ok: true });
}
