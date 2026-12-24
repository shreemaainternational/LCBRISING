import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { rateLimit, clientIp } from '@/lib/rate-limit';

export const runtime = 'nodejs';

/**
 * POST only: mail scanners open links, so a GET must never unsubscribe.
 * Used by the /unsubscribe button and by mail apps (one-click header).
 */
export async function POST(req: Request) {
  if (!rateLimit(`unsubscribe:${clientIp(req)}`, 30, 60_000).ok) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
  }
  const token = z.string().uuid().safeParse(new URL(req.url).searchParams.get('token'));
  if (!token.success) return NextResponse.json({ error: 'This link is not valid.' }, { status: 400 });

  const { data, error } = await createAdminClient().from('newsletter_subscribers')
    .update({ is_active: false, unsubscribed_at: new Date().toISOString() })
    .eq('unsubscribe_token', token.data).select('id');
  if (error) {
    console.error('unsubscribe failed', error.message);
    return NextResponse.json({ error: 'Could not unsubscribe. Please try again.' }, { status: 503 });
  }
  if (!data?.length) return NextResponse.json({ error: 'This link is not valid.' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
