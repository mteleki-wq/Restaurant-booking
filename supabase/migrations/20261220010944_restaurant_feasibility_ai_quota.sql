create schema feasibility_internal;
revoke all on schema feasibility_internal from public, anon, authenticated;
grant usage on schema feasibility_internal to service_role;

create table feasibility_internal.ai_daily_quota (
  singleton boolean primary key default true check (singleton),
  sydney_day date not null,
  used integer not null check (used between 1 and 40)
);
alter table feasibility_internal.ai_daily_quota enable row level security;
revoke all on table feasibility_internal.ai_daily_quota from public, anon, authenticated;
grant select, insert, update on table feasibility_internal.ai_daily_quota to service_role;

create function public.restaurant_feasibility_claim_ai()
returns boolean
language sql
security invoker
set search_path = ''
as $$
  with claimed as (
    insert into feasibility_internal.ai_daily_quota as quota (singleton, sydney_day, used)
    values (true, (pg_catalog.now() at time zone 'Australia/Sydney')::date, 1)
    on conflict (singleton) do update
    set sydney_day = excluded.sydney_day,
        used = case when quota.sydney_day < excluded.sydney_day then 1 else quota.used + 1 end
    where quota.sydney_day < excluded.sydney_day
       or (quota.sydney_day = excluded.sydney_day and quota.used < 40)
    returning true
  )
  select exists (select 1 from claimed);
$$;
revoke all on function public.restaurant_feasibility_claim_ai() from public, anon, authenticated;
grant execute on function public.restaurant_feasibility_claim_ai() to service_role;
notify pgrst, 'reload schema';
