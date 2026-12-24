import { NextResponse } from 'next/server';
import { z } from 'zod';
import { escape, sendEmail } from '@/lib/email';
import { rateLimit, clientIp } from '@/lib/rate-limit';

export const runtime = 'nodejs';

const schema = z.object({
  name: z.string().min(2).max(120),
  email: z.string().email(),
  phone: z.string().optional(),
  message: z.string().min(5).max(2000),
});

export async function POST(req: Request) {
  const limit = rateLimit(`contact:${clientIp(req)}`, 5, 60_000);
  if (!limit.ok) return NextResponse.json({ error: 'too many' }, { status: 429 });

  const isForm = req.headers.get('content-type')?.includes('application/x-www-form-urlencoded');
  const body = isForm
    ? Object.fromEntries((await req.formData()) as unknown as FormData)
    : await req.json().catch(() => null);

  const parsed = schema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: 'invalid' }, { status: 400 });

  const { name, email, phone, message } = parsed.data;
  let sent = true;
  try {
    await sendEmail({
      to: process.env.ADMIN_BOOTSTRAP_EMAIL ?? 'barodarisingstar@gmail.com',
      replyTo: email,
      subject: `Contact form: ${name}`,
      html: `<p>From: ${escape(name)} (${escape(email)}, ${escape(phone ?? '-')})</p>
             <p>${escape(message).replace(/\n/g, '<br/>')}</p>`,
    });
  } catch (err) {
    sent = false;
    console.error('contact send failed', err);
  }

  if (isForm) {
    return NextResponse.redirect(new URL(sent ? '/contact?sent=1' : '/contact?error=1', req.url), 303);
  }
  // Never tell a visitor their message arrived when nobody received it.
  if (!sent) return NextResponse.json({ error: 'not delivered' }, { status: 503 });
  return NextResponse.json({ ok: true });
}
