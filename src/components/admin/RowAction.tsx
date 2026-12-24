'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

type Method = 'PATCH' | 'DELETE';

async function send(url: string, method: Method, body?: unknown): Promise<string | null> {
  try {
    const res = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.ok) return null;
    return (await res.json().catch(() => null))?.error ?? 'Could not save';
  } catch {
    return 'Could not reach the server';
  }
}

/** One-click change to a table row, with an optional confirmation. */
export function RowAction({ url, method = 'PATCH', body, label, confirm }: {
  url: string; method?: Method; body?: unknown; label: string; confirm?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    if (confirm && !window.confirm(confirm)) return;
    setBusy(true);
    const failed = await send(url, method, body);
    setError(failed);
    setBusy(false);
    if (!failed) router.refresh();
  }

  return (
    <span>
      <button type="button" onClick={run} disabled={busy} className="text-brand-600 hover:underline disabled:opacity-60">
        {busy ? 'Saving…' : label}
      </button>
      {error && <span role="alert" className="block text-xs text-red-700">{error}</span>}
    </span>
  );
}

/** A dropdown that saves as soon as it changes. */
export function RowSelect({ url, field, value, options, empty, label }: {
  url: string; field: string; value: string | null; options: { value: string; label: string }[]; empty: string; label: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change(next: string) {
    setBusy(true);
    const failed = await send(url, 'PATCH', { [field]: next || null });
    setError(failed);
    setBusy(false);
    if (!failed) router.refresh();
  }

  return (
    <span>
      <select aria-label={label} value={value ?? ''} disabled={busy} onChange={(e) => change(e.target.value)}
        className="max-w-48 rounded-md border border-gray-300 bg-white px-2 py-1 text-sm">
        <option value="">{empty}</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      {error && <span role="alert" className="block text-xs text-red-700">{error}</span>}
    </span>
  );
}
