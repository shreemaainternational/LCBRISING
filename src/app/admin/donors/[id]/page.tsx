import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { LoadError, PageHeader } from '@/components/admin/PageParts';
import { RowAction, RowSelect } from '@/components/admin/RowAction';
import { requireAdminPage } from '@/lib/auth';
import { donationStatus, RECEIVED_COLUMNS } from '@/lib/donations/received';
import { createAdminClient } from '@/lib/supabase/server';
import { formatDate, formatINR } from '@/lib/utils';
import { DonorForm } from './DonorForm';
import { PledgeForm } from './PledgeForm';

export const dynamic = 'force-dynamic';

export default async function DonorPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPage();
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) notFound();
  const db = createAdminClient();

  const [donor, giving, donations, pledges, funds] = await Promise.all([
    db.from('donors').select('id, name, email, phone, notes').eq('id', id).maybeSingle(),
    db.from('donor_giving').select('total_received, gift_count').eq('id', id).maybeSingle(),
    db.from('donations').select(`id, amount, campaign, created_at, fund_id, commitment_id, ${RECEIVED_COLUMNS}`)
      .eq('donor_id', id).order('created_at', { ascending: false }).limit(200),
    db.from('commitment_progress').select('id, amount, received, due_date, fund_id, notes, cancelled_at')
      .eq('donor_id', id).order('created_at', { ascending: false }),
    db.from('funds').select('id, name, is_active').order('name'),
  ]);
  const error = donor.error ?? giving.error ?? donations.error ?? pledges.error ?? funds.error;
  if (error) return <LoadError what="This donor" message={error.message} />;
  if (!donor.data) notFound();

  const fundName = new Map((funds.data ?? []).map((f) => [f.id, f.name as string]));
  const fundOptions = (funds.data ?? []).map((f) => ({ value: f.id as string, label: f.name as string }));
  const pledgeOptions = (pledges.data ?? []).map((p) => ({
    value: p.id as string, cancelled: !!p.cancelled_at,
    label: `${formatINR(Number(p.amount))}${p.due_date ? `, due ${formatDate(p.due_date)}` : ''}${p.cancelled_at ? ' (cancelled)' : ''}`,
  }));
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-6">
      <Link href="/admin/donors" className="text-sm text-brand-600 hover:underline">All donors</Link>
      <PageHeader title={donor.data.name}
        description={<>Received: <strong>{formatINR(Number(giving.data?.total_received ?? 0))}</strong> in {giving.data?.gift_count ?? 0} {giving.data?.gift_count === 1 ? 'gift' : 'gifts'}</>} />

      <Card><CardHeader><CardTitle>Contact</CardTitle></CardHeader>
        <CardContent><DonorForm donor={donor.data} /></CardContent></Card>

      <Card><CardHeader><CardTitle>Pledges</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-gray-600">Money promised, not received. Pledges are never counted in totals.</p>
          <PledgeForm donorId={id} funds={(funds.data ?? []).filter((f) => f.is_active).map((f) => ({ value: f.id, label: f.name }))} />
          {!!pledges.data?.length && (
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead className="bg-gray-50"><tr>
                <th className="p-3 text-right">Pledged</th><th className="p-3 text-right">Received</th>
                <th className="p-3 text-left">Due</th><th className="p-3 text-left">Fund</th><th className="p-3 text-left">Status</th><th />
              </tr></thead>
              <tbody>
                {pledges.data.map((p) => {
                  const done = Number(p.received) >= Number(p.amount);
                  const status = p.cancelled_at ? 'Cancelled' : done ? 'Fulfilled' : p.due_date && p.due_date < today ? 'Overdue' : 'Open';
                  return (
                    <tr key={p.id} className="border-t">
                      <td className="p-3 text-right">{formatINR(Number(p.amount))}</td>
                      <td className="p-3 text-right">{formatINR(Number(p.received))}</td>
                      <td className="p-3">{p.due_date ? formatDate(p.due_date) : '—'}</td>
                      <td className="p-3">{p.fund_id ? fundName.get(p.fund_id) : '—'}<div className="text-xs text-gray-500">{p.notes}</div></td>
                      <td className="p-3">{status}</td>
                      <td className="p-3">
                        {(p.cancelled_at || !done) && (
                          <RowAction url={`/api/commitments/${p.id}`} body={{ cancelled: !p.cancelled_at }} label={p.cancelled_at ? 'Reopen' : 'Cancel'} />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table></div>
          )}
        </CardContent></Card>

      <Card><CardHeader><CardTitle>Donations</CardTitle></CardHeader>
        <CardContent className="overflow-x-auto p-0">
          {!donations.data?.length ? <p className="p-4 text-sm text-gray-600">No donations yet.</p> : (
            <table className="w-full text-sm">
              <thead className="bg-gray-50"><tr>
                <th className="p-3 text-left">Date</th><th className="p-3 text-right">Amount</th><th className="p-3 text-left">Status</th>
                <th className="p-3 text-left">Campaign</th><th className="p-3 text-left">Fund</th><th className="p-3 text-left">Pledge</th>
              </tr></thead>
              <tbody>
                {donations.data.map((d) => (
                  <tr key={d.id} className="border-t">
                    <td className="p-3 text-gray-500">{formatDate(d.created_at)}</td>
                    <td className="p-3 text-right">{formatINR(Number(d.amount))}</td>
                    <td className="p-3 capitalize">{donationStatus(d)}</td>
                    <td className="p-3">{d.campaign ?? '—'}</td>
                    <td className="p-3"><RowSelect url={`/api/donations/${d.id}/allocate`} field="fund_id" value={d.fund_id} options={fundOptions} empty="Not allocated" label="Fund" /></td>
                    <td className="p-3">{pledgeOptions.length ? (
                      <RowSelect url={`/api/donations/${d.id}/allocate`} field="commitment_id" value={d.commitment_id}
                        options={pledgeOptions.filter((p) => !p.cancelled || p.value === d.commitment_id)} empty="None" label="Pledge" />
                    ) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent></Card>
    </div>
  );
}
