import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { adminBody, dbError } from '@/lib/admin-api';

export const runtime = 'nodejs';

const schema = z.object({ handled: z.boolean() });

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const input = await adminBody(req, schema);
  if (input instanceof Response) return input;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const { data, error } = await createAdminClient().from('contact_messages')
    .update({ handled_at: input.body.handled ? new Date().toISOString() : null }).eq('id', id).select('id').maybeSingle();
  if (error) return dbError(error, 'conflict');
  if (!data) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
