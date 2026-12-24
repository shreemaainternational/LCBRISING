import { Inbox } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/admin/EmptyState';
import { LoadError, PageHeader, Pager, pageNumber } from '@/components/admin/PageParts';
import { RowAction } from '@/components/admin/RowAction';
import { requireAdminPage } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/server';
import { formatDate } from '@/lib/utils';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 50;

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  await requireAdminPage();
  const page = pageNumber((await searchParams).page);
  const { data: messages, count, error } = await createAdminClient().from('contact_messages')
    .select('id, name, email, phone, message, emailed, handled_at, created_at', { count: 'exact' })
    .order('handled_at', { ascending: false, nullsFirst: true }).order('created_at', { ascending: false }).order('id')
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);

  return (
    <div>
      <PageHeader title="Contact inbox" description="Messages from the website contact form. Open messages come first." />
      {error ? <LoadError what="Messages" message={error.message} /> : !messages?.length ? (
        <EmptyState icon={<Inbox size={26} />} title="No messages" description="Contact form messages appear here, even when email is not set up." />
      ) : (
        <div className="space-y-3">
          {messages.map((m) => (
            <Card key={m.id} className={m.handled_at ? 'opacity-60' : undefined}><CardContent className="p-4 text-sm">
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <strong>{m.name}</strong>{' '}
                  <a href={`mailto:${m.email}`} className="text-brand-600 hover:underline">{m.email}</a>{m.phone && `, ${m.phone}`}
                </div>
                <div className="text-gray-500">{formatDate(m.created_at)}</div>
              </div>
              <p className="mb-2 whitespace-pre-wrap break-words">{m.message}</p>
              <div className="flex gap-4">
                <RowAction url={`/api/contact-messages/${m.id}`} body={{ handled: !m.handled_at }} label={m.handled_at ? 'Reopen' : 'Mark handled'} />
                {!m.emailed && <span className="text-amber-700">Not sent by email</span>}
              </div>
            </CardContent></Card>
          ))}
          <Pager page={page} pageSize={PAGE_SIZE} total={count ?? 0} href={(p) => `/admin/inbox?page=${p}`} />
        </div>
      )}
    </div>
  );
}
