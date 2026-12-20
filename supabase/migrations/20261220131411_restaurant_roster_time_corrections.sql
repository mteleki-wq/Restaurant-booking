create function public.rd_roster_save_time(
  target_shift uuid, recorded_in timestamptz, recorded_out timestamptz, unpaid integer, explanation text
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  owner uuid := auth.uid();
  scheduled public.rd_roster_shifts%rowtype;
  entry public.rd_roster_time_entries%rowtype;
begin
  if owner is null or explanation is null or char_length(btrim(explanation)) not between 4 and 240
    or recorded_in is null or recorded_out is null or unpaid is null or unpaid not between 0 and 180
    or recorded_in+make_interval(mins=>unpaid)>=recorded_out then
    raise exception using errcode='22023', message='Enter valid clock times, break minutes and a reason.';
  end if;

  select * into scheduled from public.rd_roster_shifts
  where owner_id=owner and id=target_shift and staff_id is not null for update;
  if not found then raise exception using errcode='22023', message='Assigned shift unavailable.'; end if;

  select * into entry from public.rd_roster_time_entries where owner_id=owner and shift_id=target_shift;
  if not found then
    insert into public.rd_roster_time_entries(owner_id,shift_id,staff_id,clock_in,clock_out,source,manual_reason)
    values(owner,target_shift,scheduled.staff_id,recorded_in,recorded_out,'manual',btrim(explanation))
    returning * into entry;
  elsif entry.clock_out is null then
    raise exception using errcode='22023', message='Clock out before making a time correction.';
  end if;

  insert into public.rd_roster_time_corrections(owner_id,entry_id,corrected_in,corrected_out,unpaid_minutes,reason)
  values(owner,entry.id,recorded_in,recorded_out,unpaid,btrim(explanation));
  return entry.id;
end;
$$;
revoke all on function public.rd_roster_save_time(uuid,timestamptz,timestamptz,integer,text) from public,anon,authenticated;
grant execute on function public.rd_roster_save_time(uuid,timestamptz,timestamptz,integer,text) to authenticated;
notify pgrst, 'reload schema';
