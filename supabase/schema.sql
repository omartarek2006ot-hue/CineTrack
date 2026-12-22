create table if not exists public.cinetrack_data (
  id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  rev bigint not null default 1,
  updated_at timestamptz not null default now(),
  constraint cinetrack_data_size check (pg_column_size(data) < 2000000)
);
alter table public.cinetrack_data enable row level security;
drop policy if exists "read own" on public.cinetrack_data;
drop policy if exists "insert own" on public.cinetrack_data;
drop policy if exists "update own" on public.cinetrack_data;
drop policy if exists "delete own" on public.cinetrack_data;
create policy "read own" on public.cinetrack_data for select to authenticated using (id = (select auth.uid()));
create policy "insert own" on public.cinetrack_data for insert to authenticated with check (id = (select auth.uid()));
create policy "update own" on public.cinetrack_data for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));
create policy "delete own" on public.cinetrack_data for delete to authenticated using (id = (select auth.uid()));
revoke all on public.cinetrack_data from anon, public;
grant select, insert, update, delete on public.cinetrack_data to authenticated;
create or replace function public.delete_my_account() returns void language sql security definer set search_path = '' as $$
  delete from auth.users where id = (select auth.uid());
$$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
