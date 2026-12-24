-- =====================================================================
-- events.qr_secret authorises check-ins, but public events are readable by
-- anyone, so GET /api/events published it. Secrets move to a table with no
-- policies (service role only). The published values are replaced, not
-- copied. events.qr_secret stays as an empty column so "select *" keeps
-- working.
-- =====================================================================
create table if not exists public.event_checkin_secrets (
  event_id uuid primary key references public.events(id) on delete cascade,
  secret text not null default encode(gen_random_bytes(16), 'hex')
);
alter table public.event_checkin_secrets enable row level security;
revoke all on public.event_checkin_secrets from anon, authenticated;
grant all on public.event_checkin_secrets to service_role;

create or replace function public.tg_event_checkin_secret()
returns trigger language plpgsql security definer set search_path = public, extensions as $$
begin
  insert into event_checkin_secrets (event_id) values (new.id) on conflict do nothing;
  return new;
end $$;
drop trigger if exists event_checkin_secret on public.events;
create trigger event_checkin_secret after insert on public.events
  for each row execute function public.tg_event_checkin_secret();

insert into public.event_checkin_secrets (event_id) select id from public.events on conflict do nothing;

alter table public.events alter column qr_secret drop default;
alter table public.events alter column qr_secret drop not null;
update public.events set qr_secret = null where qr_secret is not null;
