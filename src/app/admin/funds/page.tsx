import { Card, CardContent } from '@/components/ui/card';
import { LoadError, PageHeader } from '@/components/admin/PageParts';
import { QuickAddCard } from '@/components/admin/QuickAddCard';
import { requireAdminPage } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/server';
import { formatINR } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export default async function FundsPage() {
  await requireAdminPage();
  const db = createAdminClient();
  const [{ data: funds, error }, { data: loose, count, error: looseError }] = await Promise.all([
    db.from('fund_giving').select('id, name, description, is_restricted, is_default, total_received, gift_count')
      .order('is_default', { ascending: false }).order('name'),
    db.from('received_donations').select('amount', { count: 'exact' }).is('fund_id', null),
  ]);
  const failed = error ?? looseError;
  const looseTotal = (loose ?? []).reduce((a, d) => a + Number(d.amount), 0);

  return (
    <div>
      <PageHeader title="Funds" description="What donations are for. Restricted funds may only be spent on their stated purpose."
        action={<QuickAddCard title="Fund" endpoint="/api/funds" responseKey="fund" fields={[
          { name: 'name', label: 'Name', type: 'text', required: true },
          { name: 'is_restricted', label: 'Restricted to its purpose', type: 'checkbox', cast: 'boolean' },
          { name: 'description', label: 'Purpose', type: 'textarea' },
        ]} />} />
      {failed ? <LoadError what="Funds" message={failed.message} /> : (
        <>
          {!!count && (
            <p className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              {count} received {count === 1 ? 'donation is' : 'donations are'} not allocated to a fund ({formatINR(looseTotal)}),
              because the campaign text matches no campaign. Open the donor to choose a fund.
            </p>
          )}
          <Card><CardContent className="overflow-x-auto p-0">
            <table className="w-full text-sm">
              <thead className="bg-gray-50"><tr>
                <th className="p-3 text-left">Fund</th><th className="p-3 text-left">Type</th>
                <th className="p-3 text-right">Received</th><th className="p-3 text-right">Gifts</th>
              </tr></thead>
              <tbody>
                {(funds ?? []).map((f) => (
                  <tr key={f.id} className="border-t">
                    <td className="p-3">{f.name}<div className="text-xs text-gray-500">{f.description}</div></td>
                    <td className="p-3">{f.is_restricted ? 'Restricted' : 'Unrestricted'}</td>
                    <td className="p-3 text-right">{formatINR(Number(f.total_received))}</td>
                    <td className="p-3 text-right">{f.gift_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent></Card>
        </>
      )}
    </div>
  );
}
