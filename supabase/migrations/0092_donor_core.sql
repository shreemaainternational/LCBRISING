-- =====================================================================
-- Donor core: donors, funds and pledges (commitments), linked to the
-- existing donations. Additive only: donations keeps its own donor_*
-- columns, which stay the record of what the donor typed for a receipt.
--
-- Linking runs in a trigger because donations are inserted from several
-- places (donate form, UPI, admin quick-add, CSV sync). It never blocks a
-- donation: any failure leaves the row unlinked with a warning.
-- =====================================================================

create table if not exists public.donors (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  email text,
  phone text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists donors_email_key on public.donors (lower(email)) where email is not null;
create index if not exists idx_donors_phone on public.donors (right(regexp_replace(phone, '\D', '', 'g'), 10));

create table if not exists public.funds (
  id uuid primary key default uuid_generate_v4(),
  name text not null unique,
  description text,
  is_restricted boolean not null default false,
  is_active boolean not null default true,
  is_default boolean not null default false,
  campaign_id uuid unique references public.campaigns(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists funds_one_default on public.funds (is_default) where is_default;

create table if not exists public.commitments (
  id uuid primary key default uuid_generate_v4(),
  donor_id uuid not null references public.donors(id) on delete restrict,
  fund_id uuid references public.funds(id) on delete set null,
  amount numeric(12,2) not null check (amount > 0),
  due_date date,
  notes text,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_commitments_donor on public.commitments(donor_id);

alter table public.donations
  add column if not exists donor_id uuid references public.donors(id) on delete set null,
  add column if not exists fund_id uuid references public.funds(id) on delete set null,
  add column if not exists commitment_id uuid references public.commitments(id) on delete set null;
create index if not exists idx_donations_donor on public.donations(donor_id);
create index if not exists idx_donations_fund on public.donations(fund_id);
create index if not exists idx_donations_commitment on public.donations(commitment_id);

-- ---------------------------------------------------------------- RLS
alter table public.donors enable row level security;
alter table public.funds enable row level security;
alter table public.commitments enable row level security;

do $$
declare t text;
begin
  foreach t in array array['donors', 'funds', 'commitments'] loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_admin') then
      execute format('create policy %I on public.%I for all using (public.is_admin()) with check (public.is_admin())', t || '_admin', t);
    end if;
    execute format('drop trigger if exists %I on public.%I', 'set_updated_' || t, t);
    execute format('create trigger %I before update on public.%I for each row execute function public.tg_set_updated_at()', 'set_updated_' || t, t);
  end loop;
end $$;

-- ------------------------------------------------------------ matching
insert into public.funds (name, description, is_default)
select 'General Fund', 'Gifts with no stated purpose', true
where not exists (select 1 from public.funds where is_default);

-- Email identifies a donor. Without an email match, phone AND name must both
-- match, because families share phones. A name alone is never enough, so
-- those gifts stay unlinked instead of being merged into the wrong person.
create or replace function public.match_donor(p_name text, p_email text, p_phone text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_email text := nullif(lower(trim(p_email)), '');
  v_phone text := right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10);
  v_name  text := nullif(trim(p_name), '');
  v_id uuid;
begin
  if length(v_phone) < 10 then v_phone := null; end if;
  if v_name is null or (v_email is null and v_phone is null) then return null; end if;

  if v_email is not null then
    select id into v_id from donors where lower(email) = v_email;
    if v_id is not null then return v_id; end if;
  end if;

  -- Serialises concurrent first gifts from the same phone.
  if v_phone is not null then
    perform pg_advisory_xact_lock(hashtext('donor:' || v_phone));
    select id into v_id from donors
     where right(regexp_replace(phone, '\D', '', 'g'), 10) = v_phone
       and lower(trim(name)) = lower(v_name)
       and (v_email is null or email is null)
     order by created_at limit 1;
    if v_id is not null then
      update donors set email = v_email where id = v_id and email is null and v_email is not null;
      return v_id;
    end if;
  end if;

  insert into donors (name, email, phone) values (v_name, v_email, nullif(trim(p_phone), ''))
  on conflict (lower(email)) where email is not null do nothing
  returning id into v_id;
  if v_id is null then select id into v_id from donors where lower(email) = v_email; end if;
  return v_id;
end $$;

-- donations.campaign is free text (a campaign slug, or whatever an admin
-- typed). Text that matches no campaign returns null, "not allocated", since
-- it may be restricted money and must not be filed as general by guesswork.
create or replace function public.match_fund(p_campaign text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_text text := nullif(lower(trim(p_campaign)), '');
  v_id uuid;
begin
  if v_text is null or v_text in ('general', 'general fund') then
    select id into v_id from funds where is_default;
    return v_id;
  end if;
  select f.id into v_id from funds f left join campaigns c on c.id = f.campaign_id
   where v_text in (lower(c.slug), lower(c.title), lower(f.name))
   order by (lower(c.slug) = v_text) desc nulls last, (lower(f.name) = v_text) desc limit 1;
  return v_id;
end $$;

create or replace function public.tg_campaign_fund()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into funds (name, campaign_id, is_restricted) values (new.title, new.id, true)
  on conflict do nothing;
  -- Two campaigns can share a title; keep the fund name unique.
  if not exists (select 1 from funds where campaign_id = new.id) then
    insert into funds (name, campaign_id, is_restricted)
    values (new.title || ' (' || new.slug || ')', new.id, true) on conflict do nothing;
  end if;
  return new;
exception when others then
  raise warning 'campaign fund not created for %: %', new.id, sqlerrm;
  return new;
end $$;

create or replace function public.tg_link_donation()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    if new.donor_id is null then
      new.donor_id := match_donor(new.donor_name, new.donor_email, new.donor_phone);
    end if;
    if new.fund_id is null then new.fund_id := match_fund(new.campaign); end if;
  exception when others then
    raise warning 'donation not linked: %', sqlerrm;
  end;
  return new;
end $$;

-- Existing campaigns first, then existing donations, oldest first so the
-- donor record keeps the earliest name.
insert into public.funds (name, campaign_id, is_restricted)
select case when row_number() over (partition by lower(c.title) order by c.created_at, c.id) = 1
             and lower(c.title) <> 'general fund'
            then c.title else c.title || ' (' || c.slug || ')' end, c.id, true
from public.campaigns c
where not exists (select 1 from public.funds f where f.campaign_id = c.id)
on conflict do nothing;

do $$
declare d record;
begin
  for d in select id, donor_name, donor_email, donor_phone, campaign from public.donations
            where donor_id is null and fund_id is null order by created_at, id loop
    update public.donations
       set donor_id = public.match_donor(d.donor_name, d.donor_email, d.donor_phone),
           fund_id = public.match_fund(d.campaign)
     where id = d.id;
  end loop;
end $$;

drop trigger if exists campaign_fund on public.campaigns;
create trigger campaign_fund after insert on public.campaigns
  for each row execute function public.tg_campaign_fund();
drop trigger if exists link_donation on public.donations;
create trigger link_donation before insert on public.donations
  for each row execute function public.tg_link_donation();

-- -------------------------------------------------------------- totals
-- Same rule as campaign_totals() and src/lib/donations/received.ts.
create or replace view public.received_donations with (security_invoker = true) as
  select d.id, d.donor_id, d.fund_id, d.commitment_id, d.amount, d.created_at
  from public.donations d
  where exists (select 1 from public.payments p
                 where (p.id = d.payment_id or p.donation_id = d.id) and p.status = 'captured')
     or (d.payment_id is null
         and not exists (select 1 from public.payments p where p.donation_id = d.id));

create or replace view public.donor_giving with (security_invoker = true) as
  select o.id, o.name, o.email, o.phone, o.created_at,
         coalesce(sum(r.amount), 0)::numeric as total_received,
         count(r.id)::int as gift_count,
         max(r.created_at) as last_gift_at
  from public.donors o left join public.received_donations r on r.donor_id = o.id
  group by o.id;

create or replace view public.fund_giving with (security_invoker = true) as
  select f.id, f.name, f.description, f.is_restricted, f.is_active, f.is_default, f.campaign_id,
         coalesce(sum(r.amount), 0)::numeric as total_received,
         count(r.id)::int as gift_count
  from public.funds f left join public.received_donations r on r.fund_id = f.id
  group by f.id;

create or replace view public.commitment_progress with (security_invoker = true) as
  select c.id, c.donor_id, c.fund_id, c.amount, c.due_date, c.notes, c.cancelled_at, c.created_at,
         coalesce(sum(r.amount), 0)::numeric as received
  from public.commitments c left join public.received_donations r on r.commitment_id = c.id
  group by c.id;

revoke all on public.received_donations, public.donor_giving, public.fund_giving, public.commitment_progress from anon;
grant select on public.received_donations, public.donor_giving, public.fund_giving, public.commitment_progress to authenticated, service_role;
-- Definer functions must not be callable over the API.
revoke execute on function public.match_donor(text, text, text), public.match_fund(text) from public, anon, authenticated;
