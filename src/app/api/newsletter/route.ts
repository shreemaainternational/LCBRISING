import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.object({
  email: z.string().email(),
  name: z.string().max(120).optional(),
  whatsapp: z.string().max(20).optional(),
  channels: z.array(z.enum(['email', 'whatsapp'])).optional(),
  source: z.string().max(64).optional(),
});

export async function POST(req: NextRequest) {
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: 'invalid_email' }, { status: 400 });
  }
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return NextResponse.json({ ok: false, error: 'Sign-up is unavailable right now.' }, { status: 503 });
  }

  const { email, name, whatsapp, channels, source } = parsed.data;

  try {
    const supa = createAdminClient();
    const { error } = await supa
      .from('newsletter_subscribers')
      .upsert(
        {
          email: email.toLowerCase(),
          name: name ?? null,
          whatsapp: whatsapp ?? null,
          channels: channels && channels.length > 0 ? channels : ['email'],
          source: source ?? 'home_signup',
          is_active: true,
          unsubscribed_at: null,
        },
        { onConflict: 'email' },
      );
    if (error) {
      console.error('newsletter signup failed', error.message);
      return NextResponse.json({ ok: false, error: 'Could not subscribe. Please try again.' }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'failed' },
      { status: 500 },
    );
  }
}
