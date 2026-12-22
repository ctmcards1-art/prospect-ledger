-- One row per Stripe subscription. Only the server function reads or writes it.
create table if not exists public.memberships (
  subscription_id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  customer_id text not null,
  status text not null,
  plan text,
  period_end timestamptz,
  cancels boolean not null default false,
  updated_at timestamptz not null default now()
);
create index if not exists memberships_user on public.memberships (user_id);
alter table public.memberships enable row level security;
revoke all on public.memberships from anon, authenticated;
grant select, insert, update, delete on public.memberships to service_role;

-- Private storage for the full rankings and player data. No public access and no policies.
insert into storage.buckets (id, name, public) values ('site-data', 'site-data', false)
on conflict (id) do update set public = false;
