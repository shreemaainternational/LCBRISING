import type { createAdminClient } from '@/lib/supabase/server';

type ActivityHours = { id: string; service_hours?: number | string | null };
type LogHours = { activity_id?: string | null; hours?: number | string | null };

/**
 * Service hours from both sources without counting any twice. An activity
 * carries a total typed by its organiser, and members' logs may point at that
 * same activity, so each activity counts the larger of the two. Logs with no
 * activity in the list are added on top.
 */
export function totalServiceHours(
  activities: ActivityHours[] | null | undefined,
  logs: LogHours[] | null | undefined,
): number {
  const logged = new Map<string, number>();
  let total = 0;
  const ids = new Set((activities ?? []).map((a) => a.id));
  for (const l of logs ?? []) {
    const hours = Number(l.hours ?? 0) || 0;
    if (l.activity_id && ids.has(l.activity_id)) {
      logged.set(l.activity_id, (logged.get(l.activity_id) ?? 0) + hours);
    } else total += hours;
  }
  for (const a of activities ?? []) {
    total += Math.max(Number(a.service_hours ?? 0) || 0, logged.get(a.id) ?? 0);
  }
  return total;
}

/** Logs by members of these clubs only. */
export async function fetchClubVolunteerLogs(db: ReturnType<typeof createAdminClient>, clubIds: string[]) {
  if (!clubIds.length) return { data: [] as LogHours[] };
  const { data, error } = await db.from('volunteer_logs')
    .select('hours, activity_id, member:members!volunteer_logs_member_id_fkey!inner(club_id)')
    .in('member.club_id', clubIds);
  if (error) console.error('volunteer logs failed', error.message);
  return { data: (data ?? []) as LogHours[] };
}
