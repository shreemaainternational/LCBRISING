import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { adminBody, dbError } from '@/lib/admin-api';

export const runtime = 'nodejs';

const schema = z.object({
  member_id: z.string().uuid(),
  hours: z.number().positive().max(24, 'at most 24 hours for one day'),
  // One day of slack: the server runs in UTC and the club is ahead of it.
  logged_for_date: z.string().date().refine((d) => Date.parse(d) <= Date.now() + 86_400_000, 'cannot be in the future'),
  activity_id: z.string().uuid().optional(),
  role: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(1000).optional(),
});

export async function POST(req: Request) {
  const input = await adminBody(req, schema);
  if (input instanceof Response) return input;
  const { data, error } = await createAdminClient().from('volunteer_logs').insert(input.body).select().single();
  if (error) return dbError(error, 'This entry already exists.');
  return NextResponse.json({ entry: data }, { status: 201 });
}
