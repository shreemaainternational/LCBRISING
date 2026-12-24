'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

type Donor = { id: string; name: string; email: string | null; phone: string | null; notes: string | null };
const FIELDS = [
  { name: 'name', label: 'Name', type: 'text' },
  { name: 'email', label: 'Email', type: 'email' },
  { name: 'phone', label: 'Phone', type: 'tel' },
  { name: 'notes', label: 'Notes', type: 'text' },
] as const;

export function DonorForm({ donor }: { donor: Donor }) {
  const router = useRouter();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/donors/${donor.id}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      if (res.ok) {
        setMessage({ ok: true, text: 'Saved' });
        router.refresh();
      } else setMessage({ ok: false, text: (await res.json().catch(() => null))?.error ?? 'Could not save' });
    } catch {
      setMessage({ ok: false, text: 'Could not reach the server' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-3 md:grid-cols-2">
      {FIELDS.map((f) => (
        <label key={f.name} className="text-sm">
          <span className="mb-1 block text-gray-600">{f.label}</span>
          <input name={f.name} type={f.type} defaultValue={donor[f.name] ?? ''} required={f.name === 'name'}
            className="w-full rounded-md border border-gray-300 px-3 py-2" />
        </label>
      ))}
      <div className="flex items-center gap-3 md:col-span-2">
        <button disabled={busy} className="rounded-md bg-navy-800 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
          {busy ? 'Saving…' : 'Save'}
        </button>
        {message && <span role={message.ok ? 'status' : 'alert'} className={message.ok ? 'text-sm text-green-700' : 'text-sm text-red-700'}>{message.text}</span>}
      </div>
    </form>
  );
}
