import { NextResponse } from 'next/server';
import { z } from 'zod';
import { cookies } from 'next/headers';
import { createClient, createAdminClient, getServiceRoleHealth, markServiceRoleBad } from '@/lib/supabase/server';
import { requireAdmin } from '@/lib/auth';
import { resolveOrBootstrapDefaultDistrict, explainBootstrapFailure } from '@/lib/default-district';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z.object({
  name: z.string().min(1).max(120),
  code: z.string().max(32).optional(),
  district_id: z.string().uuid().optional(),
  region_id: z.string().uuid().optional(),
  chairperson_name: z.string().max(200).optional(),
  zone_chairperson_name: z.string().max(200).optional(),
});

function friendlyError(message: string): string {
  if (/invalid api key|invalid jwt|jwt expired/i.test(message) || /invalid schema|schema "public"/i.test(message)) {
    return 'Database connection is broken — NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY must all belong to the same active Supabase project. Verify at Settings → API in the Supabase dashboard, or visit /admin/integrations.';
  }
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT/i.test(message)) {
    return 'Cannot reach the Supabase project — the URL does not resolve or the project is paused. Restore the project in the Supabase dashboard.';
  }
  if (/infinite recursion detected in policy/i.test(message)) {
    return 'Row-level security hit infinite recursion in the members policy. Set SUPABASE_SERVICE_ROLE_KEY, or apply migration 0059_fix_members_rls_recursion.sql in the Supabase SQL Editor (idempotent).';
  }
  if (/row.level security|new row violates|permission denied/i.test(message)) {
    return 'Row-level security blocked the insert. Apply migration 0037_federation_rls.sql, or sign in as a member whose role is "admin", or set SUPABASE_SERVICE_ROLE_KEY.';
  }
  if (/duplicate key/i.test(message)) {
    return 'A zone with that code already exists in this district.';
  }
  if (/null value in column "district_id"/i.test(message)) {
    return 'Pick a district from the dropdown — zones must belong to a district.';
  }
  if (/null value in column "code"/i.test(message)) {
    return 'Zone code is required.';
  }
  return message;
}

export async function GET() {
  try { await requireAdmin(); } catch (err) { if (err instanceof Response) return err; throw err; }
  // Prefer the service-role client so the read survives databases where the
  // `zones`/`members` RLS policies recurse; fall back to the SSR session.
  const supa = process.env.SUPABASE_SERVICE_ROLE_KEY ? createAdminClient() : await createClient();
  const { data, error } = await supa.from('zones').select('*').is('deleted_at', null).order('name');
  if (error) return NextResponse.json({ error: friendlyError(error.message) }, { status: 500 });
  return NextResponse.json({ zones: data ?? [] });
}

export async function POST(req: Request) {
  try { await requireAdmin(); } catch (err) { if (err instanceof Response) return err; throw err; }
  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: 'invalid', issues: parsed.error.issues }, { status: 400 });

  // Pre-flight: synthetic admin (lcbr_crm / ADMIN_AUTH_BYPASS) cannot write
  // through RLS because auth.uid() is null. Fast-fail with actionable advice.
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    const cs = await cookies();
    const synthetic = cs.get('lcbr_crm')?.value === '1' || process.env.ADMIN_AUTH_BYPASS === '1';
    if (synthetic) {
      return NextResponse.json({
        error:
          'You are signed in via the diagnostic bypass (lcbr_crm cookie or ADMIN_AUTH_BYPASS=1) — ' +
          'Supabase has no real session, so RLS will deny the insert. Set SUPABASE_SERVICE_ROLE_KEY ' +
          'in your environment, or sign in via /login with a real Supabase Auth account whose member role is "admin".',
      }, { status: 401 });
    }
  }

  // Merge synonymous chair-name fields into the canonical column.
  const chairName = parsed.data.chairperson_name ?? parsed.data.zone_chairperson_name;
  const payload: Record<string, unknown> = {
    name: parsed.data.name,
    code: parsed.data.code,
    district_id: parsed.data.district_id,
    region_id: parsed.data.region_id,
    chairperson_name: chairName,
  };
  for (const k of Object.keys(payload)) if (payload[k] == null || payload[k] === '') delete payload[k];

  // Auto-derive a code if the admin didn't supply one — zones.code is NOT NULL.
  if (!payload.code) {
    const base = String(parsed.data.name).toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 12) || 'ZONE';
    payload.code = `${base}-${Date.now().toString(36).slice(-4).toUpperCase()}`;
  }

  // Zones require a district. Resolve-or-bootstrap, surfacing the
  // precise reason if the bootstrap fails.
  if (!payload.district_id) {
    const result = await resolveOrBootstrapDefaultDistrict();
    if (result.id) {
      payload.district_id = result.id;
    } else {
      return NextResponse.json({ error: explainBootstrapFailure(result) }, { status: 500 });
    }
  }

  // 1) Prefer the service-role client when configured (admin-gated route): the
  //    insert reads back via .select() and the zones/members policies
  //    sub-select public.members, tripping "infinite recursion detected in
  //    policy for relation members" where migration 0059 is unapplied. Without
  //    a key, fall back to the SSR session (RLS lets admin members write via
  //    migration 0037).
  const supa = process.env.SUPABASE_SERVICE_ROLE_KEY ? createAdminClient() : await createClient();
  const first = await supa.from('zones').insert(payload).select().single();
  if (!first.error && first.data) return NextResponse.json({ zone: first.data }, { status: 201 });

  const firstMsg = first.error?.message ?? '';
  const isAuthFail = /invalid api key|jwt/i.test(firstMsg)
    || /row.level security|new row violates|permission denied/i.test(firstMsg)
    // The recursive `members` RLS policy surfaces as this string, not an
    // RLS-denied message, so the fallback must trigger on it too.
    || /infinite recursion detected in policy/i.test(firstMsg);

  // 2) Fall back to the admin client only when RLS/auth blocked us,
  //    a service role is configured, AND the breaker hasn't tripped.
  if (isAuthFail && getServiceRoleHealth().usable) {
    try {
      const admin = createAdminClient();
      const second = await admin.from('zones').insert(payload).select().single();
      if (!second.error && second.data) return NextResponse.json({ zone: second.data }, { status: 201 });
      const secondMsg = second.error?.message ?? 'unknown_error';
      if (/invalid api key|invalid jwt|jwt expired/i.test(secondMsg)) {
        markServiceRoleBad(secondMsg);
      }
      return NextResponse.json({ error: friendlyError(secondMsg) }, { status: 500 });
    } catch (e) {
      const msg = String(e);
      if (/invalid api key|invalid jwt|jwt expired/i.test(msg)) markServiceRoleBad(msg);
      return NextResponse.json({ error: friendlyError(msg) }, { status: 500 });
    }
  }

  return NextResponse.json({ error: friendlyError(firstMsg || 'unknown_error') }, { status: 500 });
}
