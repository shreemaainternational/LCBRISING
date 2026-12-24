import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { adminBody, dbError } from '@/lib/admin-api';
import { writeAudit } from '@/lib/audit';

export const runtime = 'nodejs';

const blankToNull = (v: unknown) => (typeof v === 'string' && !v.trim() ? null : v);
const schema = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.preprocess(blankToNull, z.string().trim().toLowerCase().email().nullable()),
  phone: z.preprocess(blankToNull, z.string().trim().max(20).nullable()),
  notes: z.preprocess(blankToNull, z.string().trim().max(2000).nullable()),
});

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const input = await adminBody(req, schema);
  if (input instanceof Response) return input;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const { data, error } = await createAdminClient().from('donors').update(input.body).eq('id', id).select().maybeSingle();
  if (error) return dbError(error, 'Another donor already has this email.');
  if (!data) return NextResponse.json({ error: 'not found' }, { status: 404 });
  await writeAudit({
    action: 'donor.update', entity: 'donors', entity_id: id, payload: { fields: Object.keys(input.body) },
    actor_user_id: input.actor.user_id ?? null, actor_member_id: input.actor.id,
  });
  return NextResponse.json({ donor: data });
}
