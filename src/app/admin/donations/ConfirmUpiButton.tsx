'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

/** Records the bank reference for a UPI donation an admin has seen arrive. */
export function ConfirmUpiButton({ donationId, label }: { donationId: string; label: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [utr, setUtr] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/donations/${donationId}/confirm`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ utr }),
      });
      if (!res.ok) {
        setError((await res.json().catch(() => null))?.error ?? 'Could not confirm');
        return;
      }
      setOpen(false);
      router.refresh();
    } catch {
      setError('Could not reach the server');
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="text-brand-600 hover:underline">
        Mark received
      </button>
    );
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-1">
      <label className="text-xs text-gray-600" htmlFor={`utr-${donationId}`}>UTR for {label}</label>
      <div className="flex gap-2">
        <input
          id={`utr-${donationId}`}
          required
          minLength={8}
          maxLength={40}
          value={utr}
          onChange={(e) => setUtr(e.target.value)}
          className="h-8 w-36 rounded border border-gray-300 px-2 text-sm"
        />
        <button type="submit" disabled={busy} className="btn-navy h-8 rounded px-2 text-xs disabled:opacity-60">
          {busy ? 'Saving…' : 'Confirm'}
        </button>
      </div>
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    </form>
  );
}
