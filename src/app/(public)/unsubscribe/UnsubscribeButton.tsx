'use client';

import { useState } from 'react';

export function UnsubscribeButton({ token }: { token: string }) {
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setState('busy');
    setError(null);
    try {
      const res = await fetch(`/api/newsletter/unsubscribe?token=${encodeURIComponent(token)}`, { method: 'POST' });
      if (res.ok) return setState('done');
      setError((await res.json().catch(() => null))?.error ?? 'Could not unsubscribe. Please try again.');
    } catch {
      setError('Could not reach the server. Please try again.');
    }
    setState('idle');
  }

  if (state === 'done') return <p role="status" className="text-gray-700">You have been unsubscribed.</p>;
  return (
    <>
      <p className="mb-6 text-gray-600">Stop receiving our newsletter by email?</p>
      <button type="button" onClick={submit} disabled={state === 'busy'}
        className="rounded-lg bg-navy-800 px-5 py-2.5 font-semibold text-white disabled:opacity-60">
        {state === 'busy' ? 'Unsubscribing…' : 'Unsubscribe'}
      </button>
      {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
    </>
  );
}
