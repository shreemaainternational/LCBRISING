import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { adminBody, dbError } from '@/lib/admin-api';
import { writeAudit } from '@/lib/audit';

export const runtime = 'nodejs';

const schema = z.object({ cancelled: z.boolean() });

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const input = await adminBody(req, schema);
  if (input instanceof Response) return input;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const { data, error } = await createAdminClient().from('commitments')
    .update({ cancelled_at: input.body.cancelled ? new Date().toISOString() : null }).eq('id', id).select('id').maybeSingle();
  if (error) return dbError(error, 'conflict');
  if (!data) return NextResponse.json({ error: 'not found' }, { status: 404 });
  await writeAudit({
    action: input.body.cancelled ? 'pledge.cancel' : 'pledge.reopen', entity: 'commitments', entity_id: id,
    actor_user_id: input.actor.user_id ?? null, actor_member_id: input.actor.id,
  });
  return NextResponse.json({ ok: true });
}
