import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { writeAudit } from '@/lib/audit';
import { adminBody, dbError } from '@/lib/admin-api';

export const runtime = 'nodejs';

const schema = z.object({
  donor_id: z.string().uuid(),
  fund_id: z.string().uuid().optional(),
  amount: z.number().positive().max(9_999_999_999),
  due_date: z.string().date().optional(),
  notes: z.string().trim().max(1000).optional(),
});

/** Records a pledge: money promised, not received. It never enters any total. */
export async function POST(req: Request) {
  const input = await adminBody(req, schema);
  if (input instanceof Response) return input;
  const { data, error } = await createAdminClient().from('commitments').insert(input.body).select().single();
  if (error) return dbError(error, 'This pledge already exists.');
  await writeAudit({
    action: 'pledge.create', entity: 'commitments', entity_id: data.id, payload: input.body,
    actor_user_id: input.actor.user_id ?? null, actor_member_id: input.actor.id,
  });
  return NextResponse.json({ pledge: data }, { status: 201 });
}
