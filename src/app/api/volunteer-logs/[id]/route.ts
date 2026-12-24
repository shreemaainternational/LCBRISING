import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { requireAdmin } from '@/lib/auth';
import { writeAudit } from '@/lib/audit';

export const runtime = 'nodejs';

/** Removes a mistaken entry. The full row is kept in the audit log. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  let actor;
  try { actor = await requireAdmin(); } catch (err) { if (err instanceof Response) return err; throw err; }
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const { data, error } = await createAdminClient().from('volunteer_logs').delete().eq('id', id).select().maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'not found' }, { status: 404 });
  await writeAudit({
    action: 'volunteer_log.delete', entity: 'volunteer_logs', entity_id: id, payload: data,
    actor_user_id: actor.user_id ?? null, actor_member_id: actor.id,
  });
  return NextResponse.json({ ok: true });
}
