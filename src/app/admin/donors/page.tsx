import Link from 'next/link';
import { UserRound } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/admin/EmptyState';
import { QuickAddCard } from '@/components/admin/QuickAddCard';
import { LoadError, PageHeader, Pager, pageNumber } from '@/components/admin/PageParts';
import { requireAdminPage } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/server';
import { formatDate, formatINR } from '@/lib/utils';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 50;

export default async function DonorsPage({ searchParams }: { searchParams: Promise<{ q?: string | string[]; page?: string }> }) {
  await requireAdminPage();
  const params = await searchParams;
  const q = (Array.isArray(params.q) ? params.q[0] : params.q ?? '').trim();
  const page = pageNumber(params.page);

  let query = createAdminClient().from('donor_giving')
    .select('id, name, email, phone, total_received, gift_count, last_gift_at', { count: 'exact' })
    .order('total_received', { ascending: false }).order('id')
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
  // Characters with a meaning in the filter syntax are dropped, not escaped.
  const term = q.replace(/[%_,()"\\*]/g, ' ').trim();
  if (term) query = query.or(`name.ilike."%${term}%",email.ilike."%${term}%",phone.ilike."%${term}%"`);
  const { data: donors, count, error } = await query;

  const add = (
    <QuickAddCard title="Donor" endpoint="/api/donors" responseKey="donor" redirectTo="/admin/donors/{id}" fields={[
      { name: 'name', label: 'Name', type: 'text', required: true },
      { name: 'email', label: 'Email', type: 'email' },
      { name: 'phone', label: 'Phone', type: 'tel' },
      { name: 'notes', label: 'Notes', type: 'textarea' },
    ]} />
  );

  return (
    <div>
      <PageHeader title="Donors" action={add}
        description="Donations are linked here automatically by email, or by phone and name together." />
      <form className="mb-4 flex gap-2" role="search">
        <input name="q" defaultValue={q} aria-label="Search donors" placeholder="Name, email or phone"
          className="w-full max-w-sm rounded-md border border-gray-300 px-3 py-2 text-sm" />
        <button className="rounded-md border px-4 py-2 text-sm">Search</button>
      </form>
      {error ? <LoadError what="Donors" message={error.message} /> : !donors?.length ? (
        <EmptyState icon={<UserRound size={26} />} title={q ? 'No matching donors' : 'No donors yet'}
          description={q ? 'Try a different name, email or phone.' : 'A donor is created with the first donation that has an email or phone number.'} />
      ) : (
        <>
          <Card><CardContent className="overflow-x-auto p-0">
            <table className="w-full text-sm">
              <thead className="bg-gray-50"><tr>
                <th className="p-3 text-left">Donor</th><th className="p-3 text-left">Phone</th>
                <th className="p-3 text-right">Received</th><th className="p-3 text-right">Gifts</th><th className="p-3 text-left">Last gift</th>
              </tr></thead>
              <tbody>
                {donors.map((d) => (
                  <tr key={d.id} className="border-t">
                    <td className="p-3">
                      <Link href={`/admin/donors/${d.id}`} className="text-brand-600 hover:underline">{d.name}</Link>
                      <div className="text-xs text-gray-500">{d.email}</div>
                    </td>
                    <td className="p-3">{d.phone ?? '—'}</td>
                    <td className="p-3 text-right">{formatINR(Number(d.total_received))}</td>
                    <td className="p-3 text-right">{d.gift_count}</td>
                    <td className="p-3 text-gray-500">{d.last_gift_at ? formatDate(d.last_gift_at) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent></Card>
          <Pager page={page} pageSize={PAGE_SIZE} total={count ?? 0}
            href={(p) => `/admin/donors?${new URLSearchParams({ ...(q && { q }), page: String(p) })}`} />
        </>
      )}
    </div>
  );
}
