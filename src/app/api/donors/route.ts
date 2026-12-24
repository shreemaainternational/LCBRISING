import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { adminBody, dbError } from '@/lib/admin-api';

export const runtime = 'nodejs';

const schema = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().toLowerCase().email().optional(),
  phone: z.string().trim().max(20).optional(),
  notes: z.string().trim().max(2000).optional(),
});

export async function POST(req: Request) {
  const input = await adminBody(req, schema);
  if (input instanceof Response) return input;
  const { data, error } = await createAdminClient().from('donors').insert(input.body).select().single();
  if (error) return dbError(error, 'A donor with this email already exists.');
  return NextResponse.json({ donor: data }, { status: 201 });
}
