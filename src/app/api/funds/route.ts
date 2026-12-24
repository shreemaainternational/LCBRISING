import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { adminBody, dbError } from '@/lib/admin-api';

export const runtime = 'nodejs';

const schema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1000).optional(),
  is_restricted: z.boolean().default(false),
});

export async function POST(req: Request) {
  const input = await adminBody(req, schema);
  if (input instanceof Response) return input;
  const { data, error } = await createAdminClient().from('funds').insert(input.body).select().single();
  if (error) return dbError(error, 'A fund with this name already exists.');
  return NextResponse.json({ fund: data }, { status: 201 });
}
