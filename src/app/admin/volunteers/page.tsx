import { Clock } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/admin/EmptyState';
import { LoadError, PageHeader, Pager, pageNumber } from '@/components/admin/PageParts';
import { QuickAddCard } from '@/components/admin/QuickAddCard';
import { RowAction } from '@/components/admin/RowAction';
import { requireAdminPage } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/server';
import { formatDate } from '@/lib/utils';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 50;
type Named = { name?: string; title?: string } | null;

export default async function VolunteersPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  await requireAdminPage();
  const page = pageNumber((await searchParams).page);
  const db = createAdminClient();
  const [logs, members, activities] = await Promise.all([
    db.from('volunteer_logs')
      .select('id, hours, role, notes, logged_for_date, member:members!volunteer_logs_member_id_fkey(name), activity:activities(title)', { count: 'exact' })
      .order('logged_for_date', { ascending: false }).order('id').range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1),
    db.from('members').select('id, name').is('deleted_at', null).order('name').limit(1000),
    db.from('activities').select('id, title, date').order('date', { ascending: false }).limit(200),
  ]);
  const error = logs.error ?? members.error ?? activities.error;

  return (
    <div>
      <PageHeader title="Volunteer Hours"
        description="Hours per member. If an activity already has a service-hours total, reports use the larger figure, never both."
        action={<QuickAddCard title="Hours" endpoint="/api/volunteer-logs" responseKey="entry" fields={[
          { name: 'member_id', label: 'Member', type: 'select', required: true,
            options: (members.data ?? []).map((m) => ({ value: m.id, label: m.name })) },
          { name: 'hours', label: 'Hours', type: 'number', required: true, min: 0.25, max: 24, step: 0.25, cast: 'number' },
          { name: 'logged_for_date', label: 'Date', type: 'date', required: true },
          { name: 'activity_id', label: 'Activity', type: 'select',
            options: (activities.data ?? []).map((a) => ({ value: a.id, label: `${a.title} (${formatDate(a.date)})` })) },
          { name: 'role', label: 'Role', type: 'text' },
          { name: 'notes', label: 'Notes', type: 'text' },
        ]} />} />
      {error ? <LoadError what="Volunteer hours" message={error.message} /> : !logs.data?.length ? (
        <EmptyState icon={<Clock size={26} />} title="No hours logged yet" description="Add the hours members gave at a project or meeting." />
      ) : (
        <>
          <Card><CardContent className="overflow-x-auto p-0">
            <table className="w-full text-sm">
              <thead className="bg-gray-50"><tr>
                <th className="p-3 text-left">Date</th><th className="p-3 text-left">Member</th><th className="p-3 text-left">Activity</th>
                <th className="p-3 text-left">Role</th><th className="p-3 text-right">Hours</th><th />
              </tr></thead>
              <tbody>
                {logs.data.map((l) => {
                  const name = (l.member as unknown as Named)?.name ?? '—';
                  return (
                    <tr key={l.id} className="border-t">
                      <td className="p-3 text-gray-500">{formatDate(l.logged_for_date)}</td>
                      <td className="p-3">{name}<div className="text-xs text-gray-500">{l.notes}</div></td>
                      <td className="p-3">{(l.activity as unknown as Named)?.title ?? '—'}</td>
                      <td className="p-3">{l.role ?? '—'}</td>
                      <td className="p-3 text-right">{Number(l.hours)}</td>
                      <td className="p-3"><RowAction url={`/api/volunteer-logs/${l.id}`} method="DELETE" label="Delete" confirm={`Delete ${Number(l.hours)} hours for ${name}?`} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </CardContent></Card>
          <Pager page={page} pageSize={PAGE_SIZE} total={logs.count ?? 0} href={(p) => `/admin/volunteers?page=${p}`} />
        </>
      )}
    </div>
  );
}
