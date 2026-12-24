import type { createAdminClient } from '@/lib/supabase/server';
import { env } from '@/lib/env';

export type Subscriber = { id: string; name: string | null; email: string; unsubscribe_token: string };

const PAGE = 1000;

/** Every active email subscriber (paged: the API returns at most 1000 rows). */
export async function fetchActiveSubscribers(db: ReturnType<typeof createAdminClient>): Promise<Subscriber[]> {
  const all: Subscriber[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.from('newsletter_subscribers')
      .select('id, name, email, unsubscribe_token')
      .eq('is_active', true).is('unsubscribed_at', null).contains('channels', ['email'])
      .order('id').range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    all.push(...((data ?? []) as Subscriber[]));
    if ((data ?? []).length < PAGE) return all;
  }
}

/** Footer and one-click headers (RFC 8058) for a newsletter email. */
export function unsubscribeExtras(token: string) {
  const base = env.NEXT_PUBLIC_SITE_URL.replace(/\/$/, '');
  const page = `${base}/unsubscribe?token=${token}`;
  return {
    html: `<hr/><p style="font-size:12px;color:#666">You receive this because you signed up on our website. <a href="${page}">Unsubscribe</a></p>`,
    text: `\n\nUnsubscribe: ${page}`,
    headers: {
      'List-Unsubscribe': `<${base}/api/newsletter/unsubscribe?token=${token}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
}
