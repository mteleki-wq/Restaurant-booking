
-- Extend the existing successful submissions, retaining their availability checks.
CREATE OR REPLACE FUNCTION public.trd_book(p_venue text, p jsonb)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v venues; s trd_settings; cfg jsonb; jt jsonb; tz text; staff boolean := false;
        d date; st int; tech text; mins int; emerg boolean; err text; sid uuid; every int;
        first trd_jobs; rec trd_jobs; made jsonb := '[]'::jsonb; skipped jsonb := '[]'::jsonb;
        vis jsonb; n int; e jsonb; now_d date; now_m int; notice int; after boolean; t jsonb;
begin
  select * into v from venues where slug = lower(trim(p_venue)) and coalesce(active, true);
  if not found then return json_build_object('ok', false, 'error', 'Unknown business.'); end if;
  select * into s from trd_settings where venue_id = v.id;
  if not found then return json_build_object('ok', false, 'error', 'Unknown business.'); end if;
  cfg := s.config; tz := coalesce(v.timezone, 'Australia/Sydney');
  staff := coalesce((p->>'staff')::boolean, false) and trd_is_staff(v.id);
  if coalesce(trim(p->>'name'), '') = '' then return json_build_object('ok', false, 'error', 'Please enter your name.'); end if;
  if coalesce(trim(p->>'phone'), '') = '' and not staff then return json_build_object('ok', false, 'error', 'Please enter your mobile number.'); end if;
  if coalesce(trim(p->>'suburb'), '') = '' then return json_build_object('ok', false, 'error', 'Please enter the suburb.'); end if;
  select x into jt from jsonb_array_elements(cfg->'jobTypes') x where x->>'id' = p->>'type_id' limit 1;
  if jt is null or (not staff and coalesce((jt->>'active')::boolean, true) = false) then
    return json_build_object('ok', false, 'error', 'That job is no longer offered online.'); end if;
  if jt->>'price' = 'quote' and not staff then return json_build_object('ok', false, 'error', 'That job needs a quote first.'); end if;

  d := (p->>'date')::date; st := (p->>'start')::int; tech := p->>'tech_id';
  mins := greatest(coalesce((jt->>'minsMax')::int, (jt->>'mins')::int, 60), 5);
  emerg := coalesce((p->>'emergency')::boolean, false) and coalesce((jt->>'emergency')::boolean, false)
           and coalesce((cfg->'biz'->'emergency'->>'on')::boolean, false);
  select x into t from jsonb_array_elements(cfg->'team') x where x->>'id' = tech limit 1;
  if t is null or not (t->'skills') @> to_jsonb(jt->>'cat') then return json_build_object('ok', false, 'error', 'That tradie doesn''t do this job.'); end if;

  now_d := (now() at time zone tz)::date;
  now_m := extract(hour from now() at time zone tz)::int * 60 + extract(minute from now() at time zone tz)::int;
  notice := case when emerg then coalesce((cfg->'biz'->'emergency'->>'notice')::int, 60) else coalesce((cfg->'biz'->>'noticeHours')::int, 2) * 60 end;
  if not staff and (d < now_d or (d = now_d and st < now_m + notice - 10) or d > now_d + 120) then
    return json_build_object('ok', false, 'code', 'taken', 'error', 'That time can no longer be booked online.'); end if;

  perform pg_advisory_xact_lock(hashtext('trd:' || v.id::text));

  err := trd_fit_error(v.id, cfg, tech, d, st, mins, p->>'suburb', (p->>'lat')::float8, (p->>'lng')::float8, emerg, null);
  if err is not null then return json_build_object('ok', false, 'code', 'taken', 'error', 'Sorry — that time has just gone. ' || err); end if;
  after := emerg and not ((t->'days') @> to_jsonb(extract(dow from d)::int) and st >= trd_hm(t->>'start') and st + mins <= trd_hm(t->>'end'));

  every := case when coalesce((jt->>'repeat')::boolean, false) and not emerg then coalesce((p->>'every')::int, 0) else 0 end;
  if every not in (0, 7, 14, 28) then every := 0; end if;
  vis := case when every > 0 then coalesce(p->'visits', '[]'::jsonb) else '[]'::jsonb end;
  n := least(jsonb_array_length(vis), 26);
  if every > 0 and n > 1 then sid := gen_random_uuid(); end if;

  insert into trd_jobs (venue_id, ref, job_date, start_min, mins, tech_id, type_id, cat, title, customer_name, customer_phone, customer_email,
                        street, suburb, lat, lng, notes, win_from, win_to, emergency, after_hours, series_id, series_idx, series_n, repeat_every, source)
  values (v.id, trd_ref('TD', d), d, st, mins, tech, jt->>'id', jt->>'cat', jt->>'name', left(trim(p->>'name'), 120),
          nullif(left(trim(p->>'phone'), 40), ''), nullif(lower(left(trim(p->>'email'), 160)), ''),
          left(trim(p->>'street'), 200), left(trim(p->>'suburb'), 80), (p->>'lat')::float8, (p->>'lng')::float8,
          nullif(left(trim(p->>'notes'), 1500), ''), (p->>'win_from')::int, (p->>'win_to')::int, emerg, after,
          sid, case when sid is not null then 1 end, case when sid is not null then n end, nullif(every, 0),
          case when staff then 'staff' else 'online' end)
  returning * into first;
  made := made || jsonb_build_object('ref', first.ref, 'date', first.job_date, 'start', first.start_min, 'techId', first.tech_id);

  if sid is not null then
    for i in 1..n - 1 loop
      e := vis->i;
      d := (e->>'date')::date;
      if d is null or d <= first.job_date or d > first.job_date + 400 or (e->>'start') is null
         or not exists (select 1 from jsonb_array_elements(cfg->'team') x where x->>'id' = e->>'tech_id' and (x->'skills') @> to_jsonb(jt->>'cat'))
         or trd_fit_error(v.id, cfg, e->>'tech_id', d, (e->>'start')::int, mins, first.suburb, first.lat, first.lng, false, null) is not null then
        skipped := skipped || to_jsonb(coalesce(d::text, '?'));
        continue;
      end if;
      insert into trd_jobs (venue_id, ref, job_date, start_min, mins, tech_id, type_id, cat, title, customer_name, customer_phone, customer_email,
                            street, suburb, lat, lng, notes, series_id, series_idx, series_n, repeat_every, source)
      values (v.id, trd_ref('TD', d), d, (e->>'start')::int, mins, e->>'tech_id', first.type_id, first.cat, first.title, first.customer_name,
              first.customer_phone, first.customer_email, first.street, first.suburb, first.lat, first.lng, first.notes,
              sid, i + 1, n, every, first.source)
      returning * into rec;
      made := made || jsonb_build_object('ref', rec.ref, 'date', rec.job_date, 'start', rec.start_min, 'techId', rec.tech_id);
    end loop;
  end if;

  perform private.dx_capture(v.id,first.customer_email,first.customer_phone,p->'dx','booking');
  if not staff or first.customer_email is not null then perform trd_notify('booked', first.id); end if;
  return json_build_object('ok', true, 'id', first.id, 'ref', first.ref, 'made', made, 'skipped', skipped,
                           'emergency', emerg, 'after_hours', after, 'cancel_token', first.cancel_token);
end $function$
;
CREATE OR REPLACE FUNCTION public.trd_quote_request(p_venue text, p jsonb)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v venues; s trd_settings; jt jsonb; q trd_quotes; ph jsonb := '[]'::jsonb; x jsonb;
begin
  select * into v from venues where slug = lower(trim(p_venue)) and coalesce(active, true);
  select * into s from trd_settings where venue_id = v.id;
  if v.id is null or s.venue_id is null then return json_build_object('ok', false, 'error', 'Unknown business.'); end if;
  if coalesce(trim(p->>'name'), '') = '' or coalesce(trim(p->>'phone'), '') = '' then
    return json_build_object('ok', false, 'error', 'Please add your name and mobile.'); end if;
  if (select count(*) from trd_quotes where venue_id = v.id and created_at > now() - interval '1 hour') > 40 then
    return json_build_object('ok', false, 'error', 'Please try again a little later, or call us.'); end if;
  select y into jt from jsonb_array_elements(s.config->'jobTypes') y where y->>'id' = p->>'type_id' limit 1;
  for x in select * from jsonb_array_elements(coalesce(p->'photos', '[]'::jsonb)) limit 4 loop
    if jsonb_typeof(x) = 'string' and left(x #>> '{}', 11) = 'data:image/' and length(x #>> '{}') < 450000 then ph := ph || x; end if;
  end loop;
  insert into trd_quotes (venue_id, ref, type_id, cat, title, customer_name, customer_phone, customer_email, street, suburb, lat, lng,
                          description, photos, prefer, est_mins, valid_days)
  values (v.id, trd_ref('Q', current_date), jt->>'id', coalesce(jt->>'cat', p->>'cat'), coalesce(jt->>'name', left(p->>'title', 120), 'Quote request'),
          left(trim(p->>'name'), 120), left(trim(p->>'phone'), 40), nullif(lower(left(trim(p->>'email'), 160)), ''),
          left(trim(p->>'street'), 200), left(trim(p->>'suburb'), 80), (p->>'lat')::float8, (p->>'lng')::float8,
          left(trim(p->>'description'), 3000), ph, left(trim(p->>'prefer'), 200),
          coalesce((jt->>'minsMax')::int, 120), coalesce((s.config->'biz'->>'quoteValidDays')::int, 30))
  returning * into q;
  perform private.dx_capture(v.id,q.customer_email,q.customer_phone,p->'dx','quote');
  perform trd_notify('quote_request', q.id);
  return json_build_object('ok', true, 'ref', q.ref);
end $function$
;

-- Worker secret remains in Vault; it is never written to GitHub.
select cron.schedule('dx-client-email-worker','*/5 * * * *',$job$ select net.http_post(url:='https://tehxobdokbvqtwtgqzrh.supabase.co/functions/v1/deluxe-crm',headers:=jsonb_build_object('Content-Type','application/json','x-svc-hook',(select decrypted_secret from vault.decrypted_secrets where name='svc_hook_secret' limit 1)),body:='{"action":"worker"}'::jsonb,timeout_milliseconds:=60000); $job$);

