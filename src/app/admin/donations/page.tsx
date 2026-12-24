import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { createClient } from '@/lib/supabase/server';
import { formatINR, formatDate } from '@/lib/utils';
import { QuickAddCard } from '@/components/admin/QuickAddCard';
import { EmptyState } from '@/components/admin/EmptyState';
import { ExportCsvButton } from '@/components/admin/ExportCsvButton';
import { donationsPreset } from '@/components/admin/quick-add-presets';
import { HeartHandshake } from 'lucide-react';
import { donationStatus, isReceived, onlyReceived } from '@/lib/donations/received';
import { ConfirmUpiButton } from './ConfirmUpiButton';

export const dynamic = 'force-dynamic';

export default async function DonationsPage() {
  const supabase = await createClient();
  const { data: donations, error } = await supabase
    .from('donations')
    .select('*, payment:payments!donations_payment_id_fkey(status, method, razorpay_payment_id), linked_payments:payments!fk_payment_donation(status)')
    .order('created_at', { ascending: false }).limit(200);

  const total = onlyReceived(donations).reduce((s, d) => s + Number(d.amount), 0);
  const preset = donationsPreset();

  return (
    <div>
      <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4 mb-6">
        <div>
          <h1 className="text-3xl font-bold text-navy-800 mb-1">Donations</h1>
          <p className="text-gray-600">Received (latest 200 records): <strong>{formatINR(total)}</strong></p>
        </div>
        <div className="flex flex-col sm:flex-row gap-2">
          {!!donations?.length && (
            <ExportCsvButton
              rows={donations.map((d) => ({
                ...d,
                donor_name: d.is_anonymous ? 'Anonymous' : d.donor_name,
                status: donationStatus(d),
              }))}
              filename="donations"
              columns={[
                { key: 'donor_name', label: 'Donor' },
                { key: 'donor_email', label: 'Email' },
                { key: 'donor_phone', label: 'Phone' },
                { key: 'campaign', label: 'Campaign' },
                { key: 'amount', label: 'Amount' },
                { key: 'status', label: 'Status' },
                { key: 'receipt_no', label: 'Receipt' },
                { key: 'created_at', label: 'Date' },
              ]}
            />
          )}
          <QuickAddCard title="Offline Donation" {...preset} />
        </div>
      </div>

      {error ? (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          Donations could not be loaded: {error.message}
        </p>
      ) : !donations?.length ? (
        <EmptyState
          icon={<HeartHandshake size={26} />}
          title="No donations yet"
          description="Record cheque / cash / bank-transfer donations here. Online donations land automatically via Razorpay & PhonePe webhooks."
          cta={<QuickAddCard title="Offline Donation" {...preset} />}
        />
      ) : (
        <Card>
          <CardHeader><CardTitle>{donations.length} records</CardTitle></CardHeader>
          <CardContent className="p-0">
            <table className="w-full text-sm">
              <thead className="bg-gray-50">
                <tr>
                  <th className="text-left p-3">Donor</th>
                  <th className="text-left p-3">Campaign</th>
                  <th className="text-right p-3">Amount</th>
                  <th className="text-left p-3">Status</th>
                  <th className="text-left p-3">Receipt</th>
                  <th className="text-left p-3">Date</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {donations.map((d) => (
                  <tr key={d.id} className="border-t">
                    <td className="p-3">{d.donor_id ? <Link href={`/admin/donors/${d.donor_id}`} className="hover:underline">{d.is_anonymous ? 'Anonymous' : d.donor_name}</Link> : d.is_anonymous ? 'Anonymous' : d.donor_name}<div className="text-xs text-gray-500">{d.donor_email}</div></td>
                    <td className="p-3">{d.campaign ?? '—'}</td>
                    <td className="p-3 text-right">{formatINR(Number(d.amount))}</td>
                    <td className="p-3 capitalize">{donationStatus(d)}</td>
                    <td className="p-3">{d.receipt_no ?? '—'}</td>
                    <td className="p-3 text-gray-500">{formatDate(d.created_at)}</td>
                    <td className="p-3">
                      {isReceived(d) ? (
                        <Link href={`/api/donations/${d.id}/receipt`} className="text-brand-600 hover:underline">PDF</Link>
                      ) : d.payment?.method === 'manual' && d.payment.status === 'created' ? (
                        <ConfirmUpiButton donationId={d.id} label={`${d.donor_name}, ${formatINR(Number(d.amount))}`} />
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
