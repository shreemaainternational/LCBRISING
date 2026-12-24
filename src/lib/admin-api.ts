import { NextResponse } from 'next/server';
import type { ZodType, ZodTypeDef } from 'zod';
import { requireAdmin } from '@/lib/auth';
import type { Member } from '@/lib/supabase/database.types';

/** Admin check plus body validation. Returns a Response when either fails. */
export async function adminBody<T>(req: Request, schema: ZodType<T, ZodTypeDef, unknown>): Promise<{ actor: Member; body: T } | Response> {
  let actor: Member;
  try { actor = await requireAdmin(); } catch (err) { if (err instanceof Response) return err; throw err; }
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return NextResponse.json({ error: `${first.path.join('.') || 'input'}: ${first.message}` }, { status: 400 });
  }
  return { actor, body: parsed.data };
}

export function dbError(error: { message: string; code?: string }, duplicate: string) {
  if (error.code === '23505') return NextResponse.json({ error: duplicate }, { status: 409 });
  if (error.code === '23503') return NextResponse.json({ error: 'That record no longer exists.' }, { status: 409 });
  return NextResponse.json({ error: error.message }, { status: 500 });
}
