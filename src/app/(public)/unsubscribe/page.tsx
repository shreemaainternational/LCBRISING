import type { Metadata } from 'next';
import { UnsubscribeButton } from './UnsubscribeButton';

export const metadata: Metadata = { title: 'Unsubscribe', robots: { index: false, follow: false }, referrer: 'no-referrer' };

export default async function UnsubscribePage({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  const { token } = await searchParams;
  return (
    <section className="mx-auto max-w-lg px-4 py-20 text-center">
      <h1 className="mb-3 text-3xl font-bold text-navy-800">Unsubscribe</h1>
      {typeof token === 'string' && token
        ? <UnsubscribeButton token={token} />
        : <p className="text-gray-600">Please use the unsubscribe link in one of our emails.</p>}
    </section>
  );
}
