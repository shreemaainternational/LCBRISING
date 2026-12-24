import { cookies } from 'next/headers';
import { createServerClient } from '@supabase/ssr';
import { createClient as createServiceClient, type SupabaseClient } from '@supabase/supabase-js';
import { env, requireSupabaseEnv } from '@/lib/env';
import { boundedFetch } from '@/lib/supabase/fetch';

/**
 * Server-side Supabase client bound to the user's auth cookies.
 * Use inside Server Components, Route Handlers, and Server Actions.
 */
export async function createClient() {
  const { url, anonKey } = requireSupabaseEnv();
  const cookieStore = await cookies();

  return createServerClient(
    url,
    anonKey,
    {
      // Pin the schema explicitly so PostgREST doesn't fall back to a
      // project default that may not include "public". This prevents
      // the cryptic "Invalid schema: public" error from supabase-js.
      db: { schema: 'public' },
      global: { fetch: boundedFetch },
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options?: Record<string, unknown> }[]) {
          try {
            for (const { name, value, options } of cookiesToSet) {
              cookieStore.set(name, value, options);
            }
          } catch {
            // setAll called from a Server Component - safely ignored.
          }
        },
      },
    },
  );
}

/**
 * Client for a trusted admin write that has ALREADY passed an authorization
 * guard (requireAdmin / requirePermission). Returns the service-role client
 * when SUPABASE_SERVICE_ROLE_KEY is configured so the INSERT/UPDATE and its
 * `.select()` read-back bypass RLS.
 *
 * Why this matters: several table policies sub-select public.members
 * (events, dues, zones/districts admin-write, the members self-read policy
 * itself). The original members policies are self-referential, so any query
 * that reaches them through RLS trips "infinite recursion detected in policy
 * for relation members" on databases where migration 0059 has not been
 * applied. Bypassing RLS for these already-authorized writes avoids the
 * error regardless of DB state. Falls back to the user's session when no
 * service-role key is set (relies on migrations 0037 + 0059 being applied).
 */
export async function createAuthorizedWriteClient() {
  if (env.SUPABASE_SERVICE_ROLE_KEY) return createAdminClient();
  return createClient();
}

/**
 * Service-role client. NEVER import in client code.
 * Bypasses RLS — use only in trusted server-side flows
 * (webhooks, cron jobs, admin actions).
 */
export function createAdminClient() {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is required for admin client');
  }
  const { url } = requireSupabaseEnv();
  return createServiceClient(
    url,
    env.SUPABASE_SERVICE_ROLE_KEY,
    {
      auth: { persistSession: false, autoRefreshToken: false },
      db: { schema: 'public' },
      global: { fetch: boundedFetch },
    },
  );
}

// ────────────────────── runtime key-health circuit breaker ──────────────────────
// If the service-role key returns "Invalid API key" / "Invalid JWT" the
// key is wrong for this project (a common Vercel env mismatch). Cache
// that fact for 5 minutes so the rest of the app stops attempting
// service-role writes (falls back to RLS via the user's session) and
// flips the integrations health to red until the env is fixed.

const KEY_BAD_TTL_MS = 5 * 60 * 1000;
let serviceRoleStatus:
  | { state: 'unknown' }
  | { state: 'bad'; reason: string; expiresAt: number }
  | { state: 'good'; expiresAt: number } = { state: 'unknown' };

export function markServiceRoleBad(reason: string): void {
  serviceRoleStatus = { state: 'bad', reason, expiresAt: Date.now() + KEY_BAD_TTL_MS };
}

export function markServiceRoleGood(): void {
  serviceRoleStatus = { state: 'good', expiresAt: Date.now() + KEY_BAD_TTL_MS };
}

export function clearServiceRoleStatus(): void {
  serviceRoleStatus = { state: 'unknown' };
}

export function getServiceRoleHealth(): { usable: boolean; reason?: string } {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) return { usable: false, reason: 'SUPABASE_SERVICE_ROLE_KEY is not set' };
  if (serviceRoleStatus.state === 'bad' && serviceRoleStatus.expiresAt > Date.now()) {
    return { usable: false, reason: serviceRoleStatus.reason };
  }
  return { usable: true };
}

/**
 * RLS-resilient variant of createAdminClient. Returns the admin client
 * when the service-role key looks healthy, otherwise null — callers
 * can then fall back to the user's session (createClient()) or report
 * a graceful error instead of throwing.
 */
export function tryAdminClient(): SupabaseClient | null {
  const health = getServiceRoleHealth();
  if (!health.usable) return null;
  try {
    return createAdminClient();
  } catch {
    return null;
  }
}

/**
 * Wrap a service-role call and trip the breaker if it returns the
 * canonical "key doesn't belong to this project" error. The error is
 * re-thrown so callers' existing handlers still run.
 */
export async function withAdminBreaker<T>(fn: () => Promise<T>): Promise<T> {
  try {
    const result = await fn();
    markServiceRoleGood();
    return result;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/invalid api key|invalid jwt|jwt expired/i.test(msg)) {
      markServiceRoleBad(msg);
    }
    throw e;
  }
}
