import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { describeSupabaseError } from '@/lib/supabase/errors';
import { requirePermission, isGuardFailure, authorize } from '@/lib/rbac';
import {
  buildTransferPreview,
  executeTransfer,
  loadClubPlacements,
  refreshDirectoryCaches,
  TransferError,
  type TransferMember,
} from '@/lib/org-hierarchy';
import { enterpriseMemberSchema } from '@/lib/validation/schemas';
import { resolveOrBootstrapDefaultDistrict } from '@/lib/default-district';
import { writeAudit } from '@/lib/audit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const MAX_ROWS = 2000;

const bulkSchema = z.object({
  dry_run: z.boolean().optional().default(false),
  // Optional federation placement for clubs created or linked by this upload.
  region: z.string().max(120).optional(),
  zone: z.string().max(120).optional(),
  reason: z.string().max(500).optional().nullable(),
  batch_id: z.string().min(8).max(80).optional(),
  // When set, rows are forced onto this club. Existing members are transferred
  // only through the validated transfer workflow below.
  club_id: z.string().uuid().optional(),
  members: z.array(z.record(z.unknown())).min(1).max(MAX_ROWS),
});

function codeAndName(raw: string, kind: 'Region' | 'Zone'): { code: string; name: string } {
  const name = raw.trim();
  const num = name.match(/\d+/)?.[0];
  const code = num ?? (name.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 12) || kind.toUpperCase());
  const display = /^\d+$/.test(name) ? `${kind} ${name}` : name;
  return { code, name: display };
}

type Db = ReturnType<typeof createAdminClient>;

async function findOrCreateRegion(db: Db, districtId: string, raw: string): Promise<string | null> {
  const { code, name } = codeAndName(raw, 'Region');
  const { data: existing } = await db.from('regions').select('id')
    .eq('district_id', districtId).eq('code', code).is('deleted_at', null).maybeSingle();
  if (existing?.id) return existing.id as string;
  const { data: created } = await db.from('regions')
    .insert({ district_id: districtId, code, name }).select('id').single();
  return (created?.id as string) ?? null;
}

async function findOrCreateZone(
  db: Db,
  districtId: string,
  regionId: string | null,
  raw: string,
): Promise<string | null> {
  const { code, name } = codeAndName(raw, 'Zone');
  const { data: existing } = await db.from('zones').select('id, region_id')
    .eq('district_id', districtId).eq('code', code).is('deleted_at', null).maybeSingle();
  if (existing?.id) {
    if (regionId && existing.region_id !== regionId) {
      const { error } = await db.from('zones').update({ region_id: regionId }).eq('id', existing.id);
      if (error) return null;
    }
    return existing.id as string;
  }
  const { data: created } = await db.from('zones')
    .insert({ district_id: districtId, region_id: regionId, code, name }).select('id').single();
  return (created?.id as string) ?? null;
}

const scopedMemberSchema = enterpriseMemberSchema.extend({
  email: z.union([z.string().trim().email(), z.literal('')]).optional(),
});
type RowData = z.infer<typeof scopedMemberSchema>;

type RowResult = {
  row: number;
  status: 'inserted' | 'updated' | 'skipped' | 'failed' | 'valid' | 'ready' | 'unchanged' | 'forbidden';
  name?: string;
  email?: string;
  reason?: string;
};

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export async function POST(req: NextRequest) {
  const parsed = bulkSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid_input', detail: parsed.error.flatten() }, { status: 400 });
  }

  const actor = await requirePermission('member.create');
  if (isGuardFailure(actor)) return actor;

  const { members, dry_run, region, zone, reason: rawReason, batch_id: batchId, club_id: scopeClubId } = parsed.data;
  const reason = rawReason?.trim() ?? '';
  const rowSchema = scopeClubId ? scopedMemberSchema : enterpriseMemberSchema;
  const results: RowResult[] = [];
  const valid: { row: number; data: RowData }[] = [];
  const seenEmails = new Set<string>();
  const seenLionsIds = new Set<string>();

  members.forEach((raw, index) => {
    const row = index + 2;
    const rowParsed = rowSchema.safeParse(raw);
    if (!rowParsed.success) {
      const first = rowParsed.error.errors[0];
      results.push({
        row,
        status: 'failed',
        reason: `${first?.path.join('.') || 'row'}: ${first?.message ?? 'invalid'}`,
      });
      return;
    }
    const data = rowParsed.data as RowData;
    const email = data.email?.toLowerCase().trim();
    if (email) data.email = email;
    else delete data.email;
    if (scopeClubId) data.club_id = scopeClubId;

    const lionsId = data.lions_member_id?.trim();
    if (!email && !lionsId) {
      results.push({ row, status: 'failed', name: data.name, reason: 'email or membership number required' });
      return;
    }
    if (email && seenEmails.has(email)) {
      results.push({ row, status: 'skipped', name: data.name, email, reason: 'duplicate email in file' });
      return;
    }
    if (lionsId && seenLionsIds.has(lionsId)) {
      results.push({ row, status: 'skipped', name: data.name, email, reason: 'duplicate membership number in file' });
      return;
    }
    if (email) seenEmails.add(email);
    if (lionsId) seenLionsIds.add(lionsId);
    valid.push({ row, data });
  });

  const db = process.env.SUPABASE_SERVICE_ROLE_KEY ? createAdminClient() : await createClient();

  let scopedDistrictId: string | null = null;
  let scopedPlacement: Awaited<ReturnType<typeof loadClubPlacements>>[number] | undefined;
  if (scopeClubId) {
    scopedPlacement = (await loadClubPlacements(db, { includeDeleted: true, clubIds: [scopeClubId] }))[0];
    if (!scopedPlacement || scopedPlacement.deleted) {
      return NextResponse.json({ error: 'The target club does not exist or has been removed.' }, { status: 400 });
    }
    scopedDistrictId = scopedPlacement.district_id;
    const permission = await requirePermission('member.create', {
      club_id: scopeClubId,
      district_id: scopedDistrictId,
      region_id: scopedPlacement.region_id,
      zone_id: scopedPlacement.zone_id,
    });
    if (isGuardFailure(permission)) return permission;
  }

  const emails = valid.map((v) => v.data.email).filter((email): email is string => !!email);
  const lionsIds = valid.map((v) => v.data.lions_member_id?.trim()).filter((id): id is string => !!id);
  const [byEmail, byLions] = await Promise.all([
    emails.length
      ? db.from('members').select('id, name, lions_member_id, email, club_id, district_id, deleted_at').in('email', emails)
      : Promise.resolve({ data: [] as TransferMember[] & { email?: string | null }[] }),
    lionsIds.length
      ? db.from('members').select('id, name, lions_member_id, email, club_id, district_id, deleted_at').in('lions_member_id', lionsIds)
      : Promise.resolve({ data: [] as TransferMember[] & { email?: string | null }[] }),
  ]);
  if ('error' in byEmail && byEmail.error) {
    return NextResponse.json({ error: describeSupabaseError(byEmail.error.message) }, { status: 500 });
  }
  if ('error' in byLions && byLions.error) {
    return NextResponse.json({ error: describeSupabaseError(byLions.error.message) }, { status: 500 });
  }
  const memberByEmail = new Map((byEmail.data ?? []).map((member) => [String((member as { email?: string }).email ?? '').toLowerCase().trim(), member as TransferMember]));
  const memberByLionsId = new Map((byLions.data ?? []).map((member) => [String(member.lions_member_id ?? '').trim(), member as TransferMember]));
  const existingByRow = new Map<number, TransferMember>();
  const possibleTransfers: { row: number; member: TransferMember }[] = [];
  for (const v of valid) {
    const emailMember = v.data.email ? memberByEmail.get(v.data.email) : undefined;
    const lionsMember = v.data.lions_member_id ? memberByLionsId.get(v.data.lions_member_id.trim()) : undefined;
    if (emailMember && lionsMember && emailMember.id !== lionsMember.id) {
      results.push({ row: v.row, status: 'failed', name: v.data.name, email: v.data.email, reason: 'Email and membership number match different existing members.' });
      continue;
    }
    const existing = emailMember ?? lionsMember;
    if (!existing) continue;
    existingByRow.set(v.row, existing);
    const raw = members[v.row - 2] as Record<string, unknown>;
    const hasUnscopedTarget = !!v.data.club_id || !!text(raw.club_name);
    const targetClubId = scopeClubId ?? (!existing.club_id && hasUnscopedTarget ? v.data.club_id ?? null : null);
    if ((targetClubId && targetClubId !== existing.club_id)
      || (!scopeClubId && !existing.club_id && !!text(raw.club_name))) {
      possibleTransfers.push({ row: v.row, member: existing });
    }
  }
  if (!dry_run && possibleTransfers.length && (reason.length < 3 || !batchId)) {
    return NextResponse.json({
      error: 'A transfer reason and batch_id are required to reassign existing members.',
    }, { status: 400 });
  }
  if (possibleTransfers.length > 200) {
    return NextResponse.json({ error: 'At most 200 existing-member transfers can be processed per import. Split the upload into smaller batches.' }, { status: 400 });
  }

  const needsClubResolution = !scopeClubId && valid.some((v) => !v.data.club_id && text((members[v.row - 2] as Record<string, unknown>).club_name));
  const needsHierarchy = !!region || !!zone;
  const requestedDistricts = new Set(valid.map((v) => v.data.district_id).filter((id): id is string => !!id));
  if (scopeClubId && needsHierarchy) {
    return NextResponse.json({ error: 'A club-scoped member upload cannot create or reorganize hierarchy records.' }, { status: 400 });
  }
  if ((needsHierarchy || needsClubResolution) && requestedDistricts.size > 1) {
    return NextResponse.json({ error: 'Club and hierarchy imports can only target one district at a time.' }, { status: 400 });
  }
  let hierarchy: {
    district_id: string | null;
    region_id: string | null;
    zone_id: string | null;
  } | null = null;
  let clubsCreated = 0;
  let districtId = scopeClubId ? scopedDistrictId : [...requestedDistricts][0] ?? null;

  if ((needsClubResolution || needsHierarchy) && !districtId) {
    const { data: existingDistrict, error } = await db.from('districts')
      .select('id').is('deleted_at', null).order('code').limit(1).maybeSingle();
    if (error) return NextResponse.json({ error: describeSupabaseError(error.message) }, { status: 500 });
    districtId = existingDistrict?.id ?? null;
    if (!districtId && !dry_run) {
      // Resolving the default district can create it. Require the hierarchy
      // permission before allowing that side effect.
      const districtPermission = await requirePermission('district.update');
      if (isGuardFailure(districtPermission)) return districtPermission;
      const districtResult = await resolveOrBootstrapDefaultDistrict();
      if (!districtResult.id) {
        return NextResponse.json({ error: 'Could not resolve a district for the import.' }, { status: 500 });
      }
      districtId = districtResult.id;
    }
  }

  if (districtId && (needsClubResolution || needsHierarchy)) {
    const districtPermission = await requirePermission('district.update', { district_id: districtId });
    if (isGuardFailure(districtPermission)) return districtPermission;
  }

  const needed = new Map<string, string>();
  const districtForName = new Map<string, string>();
  for (const v of valid) {
    if (scopeClubId || v.data.club_id) continue;
    const raw = members[v.row - 2] as Record<string, unknown>;
    const clubName = text(raw.club_name);
    if (!clubName) continue;
    const key = clubName.toLowerCase();
    needed.set(key, clubName);
    const rawDistrict = text(raw.district_name);
    if (rawDistrict) districtForName.set(key, rawDistrict);
  }

  const existingClubs: { id: string; name: string; district_id: string | null; region_id: string | null; zone_id: string | null }[] = [];
  if (needed.size && districtId) {
    const pageSize = 1000;
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await db.from('clubs')
        .select('id, name, district_id, region_id, zone_id')
        .eq('district_id', districtId).is('deleted_at', null)
        .order('id').range(offset, offset + pageSize - 1);
      if (error) return NextResponse.json({ error: describeSupabaseError(error.message) }, { status: 500 });
      existingClubs.push(...(data ?? []));
      if (!data || data.length < pageSize) break;
    }
  }
  const idByName = new Map<string, string>();
  for (const club of existingClubs) {
    const key = String(club.name).toLowerCase().trim();
    if (!needed.has(key)) continue;
    if (idByName.has(key)) {
      return NextResponse.json({ error: `Multiple clubs named "${needed.get(key)}" exist in the target district; resolve the ambiguity before importing.` }, { status: 409 });
    }
    idByName.set(key, club.id);
  }

  // Check all source and destination scopes before creating or moving any
  // hierarchy record. Matching by district prevents a name in another
  // district from being silently selected as the source.
  if (districtId && needed.size) {
    const matchedClubs = existingClubs.filter((club) => idByName.get(String(club.name).toLowerCase().trim()) === club.id);
    if (matchedClubs.length) {
      const destinationPermission = await requirePermission('club.update', { district_id: districtId });
      if (isGuardFailure(destinationPermission)) return destinationPermission;
      for (const club of matchedClubs) {
        const sourcePermission = await requirePermission('club.update', {
          club_id: club.id,
          district_id: club.district_id,
          region_id: club.region_id,
          zone_id: club.zone_id,
        });
        if (isGuardFailure(sourcePermission)) return sourcePermission;
      }
    }
    if ([...needed.keys()].some((key) => !idByName.has(key))) {
      const createPermission = await requirePermission('club.create', { district_id: districtId });
      if (isGuardFailure(createPermission)) return createPermission;
    }
  }
  if (needsHierarchy && districtId) {
    if (region) {
      const permission = await requirePermission('region.update', { district_id: districtId });
      if (isGuardFailure(permission)) return permission;
    }
    if (zone) {
      const permission = await requirePermission('zone.update', { district_id: districtId });
      if (isGuardFailure(permission)) return permission;
    }
  }

  let regionId: string | null = null;
  let zoneId: string | null = null;
  if (needsHierarchy && districtId && !dry_run) {
    if (region) {
      regionId = await findOrCreateRegion(db as Db, districtId, region);
      if (!regionId) return NextResponse.json({ error: 'Could not create or resolve the requested region.' }, { status: 500 });
    }
    if (zone) {
      zoneId = await findOrCreateZone(db as Db, districtId, regionId, zone);
      if (!zoneId) return NextResponse.json({ error: 'Could not create or resolve the requested zone.' }, { status: 500 });
    }
    hierarchy = { district_id: districtId, region_id: regionId, zone_id: zoneId };
  }

  const clubPlacement: Record<string, unknown> = {};
  if (districtId) clubPlacement.district_id = districtId;
  if (regionId) clubPlacement.region_id = regionId;
  if (zoneId) clubPlacement.zone_id = zoneId;

  const clubIdsUsed = new Set<string>();
  const failedClubNames = new Set<string>();
  for (const [key, name] of needed) {
    const existingId = idByName.get(key);
    if (existingId) {
      clubIdsUsed.add(existingId);
      continue;
    }
    if (dry_run) continue;
    if (!districtId) {
      failedClubNames.add(key);
      continue;
    }
    const permission = await requirePermission('club.create', { district_id: districtId });
    if (isGuardFailure(permission)) {
      failedClubNames.add(key);
      continue;
    }
    const { data: created, error } = await db.from('clubs')
      .insert({
        name,
        district: districtForName.get(key) || '',
        ...clubPlacement,
      })
      .select('id')
      .single();
    if (error || !created) {
      failedClubNames.add(key);
      continue;
    }
    idByName.set(key, created.id as string);
    clubIdsUsed.add(created.id as string);
    clubsCreated++;
  }

  if (!dry_run && Object.keys(clubPlacement).length && clubIdsUsed.size) {
    const idsToUpdate = [...clubIdsUsed].filter((id) =>
      existingClubs.some((club) => club.id === id),
    );
    if (idsToUpdate.length) {
      const { data, error } = await db.from('clubs').update(clubPlacement).in('id', idsToUpdate)
        .eq('district_id', districtId!).is('deleted_at', null).select('id');
      if (error) return NextResponse.json({ error: describeSupabaseError(error.message) }, { status: 500 });
      if (data.length !== idsToUpdate.length) {
        return NextResponse.json({ error: 'A club changed district or was removed during the import; retry the preview.' }, { status: 409 });
      }
    }
  }

  for (const v of valid) {
    if (scopeClubId || v.data.club_id) continue;
    const raw = members[v.row - 2] as Record<string, unknown>;
    const clubName = text(raw.club_name);
    if (clubName) v.data.club_id = idByName.get(clubName.toLowerCase()) ?? undefined;
    if (hierarchy?.district_id && !v.data.district_id) v.data.district_id = hierarchy.district_id;
  }

  const toInsert: typeof valid = [];
  const toTransfer: { row: number; member: TransferMember; targetClubId: string; data: RowData }[] = [];
  const toBackfill: { row: number; member: TransferMember; districtId: string; data: RowData }[] = [];
  let pendingTransfers = 0;
  const resultRows = new Set(results.map((result) => result.row));
  for (const v of valid) {
    if (resultRows.has(v.row)) continue;
    const raw = members[v.row - 2] as Record<string, unknown>;
    const clubName = text(raw.club_name).toLowerCase();
    const existing = existingByRow.get(v.row);
    if (dry_run && existing && !existing.club_id && !v.data.club_id && clubName && !idByName.has(clubName)) {
      const permitted = !existing.deleted_at && authorize(actor, 'member.transfer', {
        club_id: existing.club_id,
        district_id: existing.district_id,
      });
      if (permitted) pendingTransfers++;
      results.push({
        row: v.row,
        status: permitted ? 'ready' : 'forbidden',
        name: v.data.name,
        email: v.data.email,
        reason: permitted
          ? 'Provisional transfer: the club must be created and transfer validation will run during apply.'
          : existing.deleted_at ? 'The matching member record has been removed.' : 'Outside your permitted transfer scope.',
      });
      continue;
    }
    if (!dry_run && !scopeClubId && clubName && !v.data.club_id && (failedClubNames.has(clubName) || !idByName.has(clubName))) {
      results.push({
        row: v.row,
        status: 'failed',
        name: v.data.name,
        email: v.data.email,
        reason: 'Club could not be resolved or created; no member was imported.',
      });
      continue;
    }
    if (existing) {
      if (existing.deleted_at) {
        results.push({
          row: v.row,
          status: 'failed',
          name: v.data.name,
          email: v.data.email,
          reason: 'The matching member record has been removed.',
        });
        continue;
      }
      const hasUnscopedTarget = !!v.data.club_id || !!text(raw.club_name);
      const targetClubId = scopeClubId ?? (!existing.club_id && hasUnscopedTarget ? v.data.club_id ?? null : null);
      if (targetClubId && targetClubId !== existing.club_id) {
        toTransfer.push({ row: v.row, member: existing, targetClubId, data: v.data });
      } else {
        if (!scopeClubId && existing.club_id && !existing.district_id) {
          const [currentPlacement] = await loadClubPlacements(db, {
            includeDeleted: true,
            clubIds: [existing.club_id],
          });
          if (currentPlacement?.district_id && !currentPlacement.deleted) {
            toBackfill.push({
              row: v.row,
              member: existing,
              districtId: currentPlacement.district_id,
              data: v.data,
            });
            continue;
          }
        }
        results.push({
          row: v.row,
          status: targetClubId && targetClubId === existing.club_id ? 'unchanged' : 'skipped',
          name: v.data.name,
          email: v.data.email,
          reason: targetClubId ? 'Member already belongs to this club.' : 'Existing member has no requested club assignment to change.',
        });
      }
      continue;
    }
    if (!v.data.email) {
      results.push({
        row: v.row,
        status: 'failed',
        name: v.data.name,
        reason: 'Email is required to create a new member.',
      });
      continue;
    }
    toInsert.push(v);
  }

  if (dry_run) {
    for (const v of toInsert) results.push({ row: v.row, status: 'valid', name: v.data.name, email: v.data.email });
    const previews = await Promise.all(toTransfer.map(async (item) => {
      const permitted = authorize(actor, 'member.transfer', {
        club_id: item.member.club_id,
        district_id: item.member.district_id,
      });
      if (!permitted) return { item, blockers: ['Outside your permitted transfer scope.'], warnings: [] as string[] };
      const preview = await buildTransferPreview(db, item.member, item.targetClubId, new Date().toISOString().slice(0, 10));
      return { item, blockers: preview.blockers, warnings: preview.warnings };
    }));
    for (const { item, blockers, warnings } of previews) {
      results.push({
        row: item.row,
        status: blockers.length ? 'failed' : 'ready',
        name: item.data.name,
        email: item.data.email,
        reason: blockers[0] ?? (warnings.join(' ') || undefined),
      });
    }
    for (const backfill of toBackfill) {
      results.push({
        row: backfill.row,
        status: 'ready',
        name: backfill.data.name,
        email: backfill.data.email,
        reason: `District will be derived from the member's current club (${backfill.districtId}).`,
      });
    }
    results.sort((a, b) => a.row - b.row);
    return NextResponse.json({
      dry_run: true,
      total: members.length,
      to_insert: toInsert.length,
      to_transfer: previews.filter((p) => p.blockers.length === 0).length + pendingTransfers,
      transfer_reason_required: possibleTransfers.length > 0,
      to_update: toBackfill.length,
      skipped: results.filter((r) => r.status === 'skipped').length,
      failed: results.filter((r) => r.status === 'failed' || r.status === 'forbidden').length,
      clubs_created: 0,
      rows: results,
    });
  }

  let inserted = 0;
  let updated = 0;
  let transferred = 0;
  for (const backfill of toBackfill) {
    if (!authorize(actor, 'member.update', {
      club_id: backfill.member.club_id,
      district_id: backfill.member.district_id,
    })) {
      results.push({
        row: backfill.row,
        status: 'forbidden',
        name: backfill.data.name,
        email: backfill.data.email,
        reason: 'Outside your permitted member-update scope.',
      });
      continue;
    }
    const { error } = await db.from('members')
      .update({ district_id: backfill.districtId })
      .eq('id', backfill.member.id)
      .is('deleted_at', null);
    if (error) {
      results.push({
        row: backfill.row,
        status: 'failed',
        name: backfill.data.name,
        email: backfill.data.email,
        reason: describeSupabaseError(error.message),
      });
      continue;
    }
    updated++;
    results.push({
      row: backfill.row,
      status: 'updated',
      name: backfill.data.name,
      email: backfill.data.email,
      reason: 'District backfilled from the current club placement.',
    });
    await writeAudit({
      action: 'member.update',
      entity: 'member',
      entity_id: backfill.member.id,
      actor_user_id: actor.user_id,
      actor_member_id: actor.member_id ?? null,
      payload: { bulk_import: true, district_id: backfill.districtId, source: 'current_club_placement' },
    });
  }
  for (const item of toTransfer) {
    if (!authorize(actor, 'member.transfer', {
      club_id: item.member.club_id,
      district_id: item.member.district_id,
    })) {
      results.push({
        row: item.row,
        status: 'forbidden',
        name: item.data.name,
        email: item.data.email,
        reason: 'Outside your permitted transfer scope.',
      });
      continue;
    }
    const requestId = `${batchId}:${item.member.id}`;
    const preview = await buildTransferPreview(db, item.member, item.targetClubId, new Date().toISOString().slice(0, 10));
    if (preview.blockers.length) {
      results.push({ row: item.row, status: 'failed', name: item.data.name, email: item.data.email, reason: preview.blockers[0] });
      continue;
    }
    try {
      const outcome = await executeTransfer(db, {
        memberId: item.member.id,
        toClubId: item.targetClubId,
        effectiveOn: preview.effective_on,
        reason,
        actorMemberId: actor.member_id ?? null,
        source: 'bulk',
        requestId,
      });
      results.push({
        row: item.row,
        status: outcome.status === 'transferred' ? 'updated' : outcome.status === 'duplicate' ? 'unchanged' : 'unchanged',
        name: item.data.name,
        email: item.data.email,
        reason: outcome.status === 'transferred' ? undefined : outcome.status,
      });
      if (outcome.status === 'transferred') {
        updated++;
        transferred++;
        await writeAudit({
          action: 'member.transfer',
          entity: 'member',
          entity_id: item.member.id,
          actor_user_id: actor.user_id,
          actor_member_id: actor.member_id ?? null,
          request_id: requestId,
          payload: {
            bulk: true,
            lions_member_id: item.member.lions_member_id,
            from: preview.from,
            to: preview.to,
            effective_on: preview.effective_on,
            lions_year: preview.lions_year,
            reason,
            history_recorded: outcome.history_recorded,
          },
        });
      }
    } catch (error) {
      const message = error instanceof TransferError ? error.message : 'Unexpected transfer error.';
      results.push({ row: item.row, status: 'failed', name: item.data.name, email: item.data.email, reason: message });
    }
  }
  const targetClubIds = [...new Set(toInsert.map((v) => v.data.club_id).filter((id): id is string => !!id))];
  const placementRows = targetClubIds.length
    ? await loadClubPlacements(db, { includeDeleted: true, clubIds: targetClubIds })
    : [];
  const placementById = new Map(placementRows.map((placement) => [placement.club_id, placement]));
  for (const v of toInsert) {
    const targetClubId = v.data.club_id ?? null;
    let targetDistrictId = v.data.district_id ?? null;
    let targetRegionId: string | null = null;
    let targetZoneId: string | null = null;
    if (targetClubId) {
      const placement = placementById.get(targetClubId);
      if (!placement || placement.deleted) {
        results.push({ row: v.row, status: 'failed', name: v.data.name, email: v.data.email, reason: 'Target club does not exist or has been removed.' });
        continue;
      }
      targetDistrictId = placement.district_id;
      targetRegionId = placement.region_id;
      targetZoneId = placement.zone_id;
      v.data.district_id = targetDistrictId;
    }
    const permission = await requirePermission('member.create', {
      club_id: targetClubId,
      district_id: targetDistrictId,
      region_id: targetRegionId,
      zone_id: targetZoneId,
    });
    if (isGuardFailure(permission)) {
      results.push({ row: v.row, status: 'failed', name: v.data.name, email: v.data.email, reason: 'Not authorized to add a member in this club or district.' });
      continue;
    }
    const { error } = await db.from('members').insert(v.data).select('id').single();
    if (error) {
      results.push({
        row: v.row,
        status: 'failed',
        name: v.data.name,
        email: v.data.email,
        reason: /duplicate key|unique/i.test(error.message) ? 'already exists' : describeSupabaseError(error.message),
      });
    } else {
      inserted++;
      results.push({ row: v.row, status: 'inserted', name: v.data.name, email: v.data.email });
    }
  }

  if (transferred > 0) refreshDirectoryCaches();

  results.sort((a, b) => a.row - b.row);
  const skipped = results.filter((r) => r.status === 'skipped').length;
  const failed = results.filter((r) => r.status === 'failed' || r.status === 'forbidden').length;
  const placement = hierarchy && (region || zone)
    ? { region: region ?? null, zone: zone ?? null }
    : null;

  await writeAudit({
    action: 'member.bulk_create',
    entity: 'member',
    actor_user_id: actor.user_id,
    actor_member_id: actor.member_id ?? null,
    payload: {
      total: members.length,
      inserted,
      updated,
      skipped,
      failed,
      clubs_created: clubsCreated,
      club_id: scopeClubId ?? null,
      placement,
    },
  });

  return NextResponse.json({
    total: members.length,
    inserted,
    updated,
    skipped,
    failed,
    clubs_created: clubsCreated,
    placement,
    rows: results,
  });
}
