import { NextResponse } from 'next/server';
import { env, integrations } from '@/lib/env';
import { probe } from '@/lib/supabase/probe';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Database = 'ok' | 'not_configured' | 'unreachable' | 'error';
const TTL_MS = 15_000;
let cached: { value: Promise<Database>; expiresAt: number } | null = null;

async function checkDatabase(): Promise<Database> {
  if (!integrations.supabase || !env.NEXT_PUBLIC_SUPABASE_URL || !env.NEXT_PUBLIC_SUPABASE_ANON_KEY) return 'not_configured';
  const result = await probe(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, 3_000);
  if (result.ok) return 'ok';
  console.error('[health] database probe failed:', result.code, result.error);
  return result.code === 'network' ? 'unreachable' : 'error';
}

/**
 * Always 200 while the process is up: Railway gates deploys on this path, so
 * failing it during a database outage would block the release that fixes it.
 * Monitoring reads `database`; the production smoke test fails unless 'ok'.
 */
export async function GET() {
  const now = Date.now();
  if (!cached || cached.expiresAt < now) cached = { value: checkDatabase(), expiresAt: now + TTL_MS };
  const database = await cached.value;
  return NextResponse.json({
    ok: true,
    status: database === 'ok' ? 'healthy' : 'degraded',
    database,
    timestamp: new Date().toISOString(),
    integrations,
  });
}
