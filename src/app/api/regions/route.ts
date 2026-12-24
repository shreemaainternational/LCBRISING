import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { requireAdmin } from '@/lib/auth';
import { requirePermission, isGuardFailure } from '@/lib/rbac';
import { resolveOrBootstrapDefaultDistrict, explainBootstrapFailure } from '@/lib/default-district';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z.object({
  name: z.string().min(1).max(120),
  code: z.string().max(32).optional(),
  district_id: z.string().uuid().optional(),
  chairperson_name: z.string().max(200).optional(),
  region_chairperson_name: z.string().max(200).optional(),
});

function friendlyError(message: string): string {
  if (/invalid api key/i.test(message)) {
    return 'Database auth failed. Set SUPABASE_SERVICE_ROLE_KEY for your project — or apply migration 0037_federation_rls.sql so admin members can write via their own session.';
  }
  if (/infinite recursion/i.test(message)) {
    return 'The members table RLS policy is recursing. Apply migration 0059_fix_members_rls_recursion.sql, or set SUPABASE_SERVICE_ROLE_KEY so admin writes bypass RLS.';
  }
  if (/duplicate key/i.test(message)) return 'A region with that code already exists in this district.';
  if (/null value in column "district_id"/i.test(message)) return 'Pick a district — regions must belong to a district.';
  if (/null value in column "code"/i.test(message)) return 'Region code is required.';
  if (/row.level security|new row violates|permission denied/i.test(message)) {
    return 'Row-level security blocked the insert. Apply migration 0037_federation_rls.sql, sign in as an authorized district officer, or set SUPABASE_SERVICE_ROLE_KEY.';
  }
  return message;
}

export async function GET() {
  try { await requireAdmin(); } catch (err) { if (err instanceof Response) return err; throw err; }
  const supa = process.env.SUPABASE_SERVICE_ROLE_KEY ? createAdminClient() : await createClient();
  const { data, error } = await supa.from('regions').select('*').is('deleted_at', null).order('code');
  if (error) return NextResponse.json({ error: friendlyError(error.message) }, { status: 500 });
  return NextResponse.json({ regions: data ?? [] });
}

export async function POST(req: Request) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'invalid', issues: parsed.error.issues }, { status: 400 });

  const body = parsed.data;
  const payload: Record<string, unknown> = {
    name: body.name,
    code: body.code,
    district_id: body.district_id,
    chairperson_name: body.chairperson_name ?? body.region_chairperson_name,
  };
  for (const key of Object.keys(payload)) {
    if (payload[key] == null || payload[key] === '') delete payload[key];
  }

  if (!payload.code) {
    const digits = body.name.match(/\d+/)?.[0];
    const slug = body.name.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 12);
    payload.code = digits ?? (slug || 'REGION');
  }

  const supa = process.env.SUPABASE_SERVICE_ROLE_KEY ? createAdminClient() : await createClient();
  let districtId = body.district_id ?? null;
  if (!districtId) {
    const { data: existingDistrict } = await supa.from('districts')
      .select('id').is('deleted_at', null).order('code').limit(1).maybeSingle();
    districtId = existingDistrict?.id as string | null;
    if (!districtId) {
      const districtPermission = await requirePermission('district.update');
      if (isGuardFailure(districtPermission)) return districtPermission;
      const result = await resolveOrBootstrapDefaultDistrict();
      if (!result.id) return NextResponse.json({ error: explainBootstrapFailure(result) }, { status: 500 });
      districtId = result.id;
    }
  }

  const { data: district } = await supa.from('districts').select('id, deleted_at')
    .eq('id', districtId).maybeSingle();
  if (!district || district.deleted_at) {
    return NextResponse.json({ error: 'The selected district does not exist or has been removed.' }, { status: 400 });
  }

  const actor = await requirePermission('region.update', { district_id: districtId });
  if (isGuardFailure(actor)) return actor;

  const { data, error } = await supa.from('regions')
    .insert({ ...payload, district_id: districtId }).select().single();
  if (error) {
    const code = (error as { code?: string }).code;
    return NextResponse.json(
      { error: friendlyError(error.message) },
      { status: code === '23505' ? 409 : 500 },
    );
  }
  return NextResponse.json({ region: data }, { status: 201 });
}
