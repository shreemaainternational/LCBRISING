import Link from 'next/link';
import type { ReactNode } from 'react';

export function PageHeader({ title, description, action }: { title: string; description: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
      <div>
        <h1 className="mb-1 text-3xl font-bold text-navy-800">{title}</h1>
        <p className="text-gray-600">{description}</p>
      </div>
      {action}
    </div>
  );
}

export function LoadError({ what, message }: { what: string; message: string }) {
  return (
    <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
      {what} could not be loaded: {message}
    </p>
  );
}

export function Pager({ page, pageSize, total, href }: { page: number; pageSize: number; total: number; href: (page: number) => string }) {
  const last = Math.max(1, Math.ceil(total / pageSize));
  if (last === 1) return null;
  return (
    <nav aria-label="Pages" className="mt-4 flex items-center gap-4 text-sm">
      {page > 1 && <Link className="text-brand-600 hover:underline" href={href(page - 1)}>Previous</Link>}
      <span className="text-gray-600">Page {page} of {last}</span>
      {page < last && <Link className="text-brand-600 hover:underline" href={href(page + 1)}>Next</Link>}
    </nav>
  );
}

export function pageNumber(raw: string | string[] | undefined): number {
  const n = Number(Array.isArray(raw) ? raw[0] : raw);
  return Number.isInteger(n) && n > 0 && n < 100_000 ? n : 1;
}
