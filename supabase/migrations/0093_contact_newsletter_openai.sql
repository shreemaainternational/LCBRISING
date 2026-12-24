-- =====================================================================
-- Contact messages, newsletter unsubscribe, and the openai_settings table
-- the app has always queried but no migration created.
-- =====================================================================

create table if not exists public.contact_messages (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  email text not null,
  phone text,
  message text not null,
  emailed boolean not null default false,
  handled_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_contact_messages_open on public.contact_messages (created_at desc) where handled_at is null;
alter table public.contact_messages enable row level security;

alter table public.newsletter_subscribers
  add column if not exists whatsapp text,
  add column if not exists channels text[] not null default array['email'],
  add column if not exists unsubscribe_token uuid not null default uuid_generate_v4();
create unique index if not exists newsletter_unsubscribe_token_key on public.newsletter_subscribers (unsubscribe_token);

create table if not exists public.openai_settings (
  id text primary key default 'singleton' check (id = 'singleton'),
  api_key text,                      -- encrypted by src/lib/crypto/secret-box.ts
  model text,
  base_url text,
  is_active boolean not null default true,
  monthly_cost_cap_usd numeric(10,2),
  last_test_ok boolean,
  last_test_at timestamptz,
  last_test_error text,
  configured_by uuid,                -- auth user or member id; bootstrap admins have no member row
  configured_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
drop trigger if exists set_updated_openai on public.openai_settings;
create trigger set_updated_openai before update on public.openai_settings
  for each row execute function public.tg_set_updated_at();
-- No policies: the key is read only through the service role.
alter table public.openai_settings enable row level security;

do $$ begin
  create policy contact_messages_admin on public.contact_messages for all
    using (public.is_admin()) with check (public.is_admin());
exception when duplicate_object then null; end $$;

-- The audit log was readable by every signed-in member. It names donors and
-- admins, so limit it to admins like the pages that show it.
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'audit_logs' and policyname = 'audit_read') then
    alter policy audit_read on public.audit_logs using (public.is_admin());
  end if;
end $$;
