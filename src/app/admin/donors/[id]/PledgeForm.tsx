'use client';

import { QuickAddCard } from '@/components/admin/QuickAddCard';

export function PledgeForm({ donorId, funds }: { donorId: string; funds: { value: string; label: string }[] }) {
  return (
    <QuickAddCard title="Pledge" endpoint="/api/commitments" responseKey="pledge"
      beforeSubmit={(payload) => ({ ...payload, donor_id: donorId })}
      fields={[
        { name: 'amount', label: 'Amount (₹)', type: 'number', required: true, min: 1, cast: 'number' },
        { name: 'due_date', label: 'Due date', type: 'date' },
        { name: 'fund_id', label: 'Fund', type: 'select', options: funds },
        { name: 'notes', label: 'Notes', type: 'text' },
      ]} />
  );
}
