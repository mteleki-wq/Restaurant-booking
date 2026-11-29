-- Additive setup, applied through Supabase MCP as deluxe_client_crm_mail_studio.
-- Existing booking availability and promotional CRM are preserved.
create schema if not exists private;
grant usage on schema private to authenticated,service_role;

create or replace function private.dx_key(e text,p text) returns text language sql immutable set search_path='' as $$
 select case when nullif(lower(trim(e)),'') is not null then 'e:'||lower(trim(e)) else 'p:'||regexp_replace(coalesce(p,''),'[^0-9+]','','g') end
$$;
revoke all on function private.dx_key(text,text) from public;
grant execute on function private.dx_key(text,text) to service_role;

create table public.dx_contacts (
 id uuid primary key default gen_random_uuid(), venue_id uuid not null references public.venues(id), contact_key text not null,
 name text not null default '', email text not null default '', phone text not null default '', suburb text not null default '',
 stage text not null default 'lead' check(stage in ('lead','quoted','booked','completed','inactive')),
 notes text not null default '', tags text not null default '', marketing_consent boolean not null default false,
 consent_at timestamptz,consent_source text not null default '', unsubscribed_at timestamptz,suppressed_at timestamptz,
 created_at timestamptz not null default now(),updated_at timestamptz not null default now(),unique(venue_id,contact_key),unique(venue_id,id)
);
create index dx_contacts_venue_updated on public.dx_contacts(venue_id,updated_at desc);
create table public.dx_settings (
 venue_id uuid primary key references public.venues(id),tracking_enabled boolean not null default true,
 reminder_enabled boolean not null default false,reminder_hours int not null default 24 check(reminder_hours between 1 and 168),
 address text not null default '',reply_to text not null default '',updated_at timestamptz not null default now()
);
create table public.dx_events (
 id uuid primary key default gen_random_uuid(),venue_id uuid not null references public.venues(id),session_id uuid not null,
 contact_id uuid,event text not null check(event in ('page_view','section_view','estimate_started','estimate_completed','quote_started','quote_submitted','booking_started','booking_completed','colour_changed','email_visit')),
 page text not null,referrer text not null default '',created_at timestamptz not null default now(),
 foreign key(venue_id,contact_id) references public.dx_contacts(venue_id,id)
);
create index dx_events_venue_time on public.dx_events(venue_id,created_at desc);
create index dx_events_session on public.dx_events(venue_id,session_id,created_at desc);
create index dx_events_contact on public.dx_events(contact_id,created_at desc);
create table public.dx_campaigns (
 id uuid primary key default gen_random_uuid(),venue_id uuid not null references public.venues(id),name text not null,
 kind text not null default 'marketing' check(kind in ('marketing','service')),subject text not null,body text not null,
 cta_url text not null default '',cta_label text not null default '',segment text not null default 'subscribed',
 contact_ids uuid[] not null default '{}',status text not null default 'draft' check(status in ('draft','queued','paused','completed')),
 scheduled_at timestamptz,created_at timestamptz not null default now(),updated_at timestamptz not null default now(),unique(venue_id,id)
);
create table public.dx_journeys (
 id uuid primary key default gen_random_uuid(),venue_id uuid not null references public.venues(id),name text not null,
 steps jsonb not null check(jsonb_typeof(steps)='array' and jsonb_array_length(steps) between 1 and 3),
 status text not null default 'draft' check(status in ('draft','active','paused')),stop_on_booking boolean not null default true,
 enroll_new boolean not null default false,created_at timestamptz not null default now(),updated_at timestamptz not null default now(),unique(venue_id,id)
);
create table public.dx_enrollments (
 id uuid primary key default gen_random_uuid(),venue_id uuid not null,journey_id uuid not null,contact_id uuid not null,
 step_no int not null default 0,status text not null default 'active' check(status in ('active','completed','stopped')),
 due_at timestamptz not null default now(),last_message uuid,reason text not null default '',created_at timestamptz not null default now(),
 foreign key(venue_id,journey_id) references public.dx_journeys(venue_id,id),
 foreign key(venue_id,contact_id) references public.dx_contacts(venue_id,id),unique(journey_id,contact_id),unique(venue_id,id)
);
create index dx_enrollments_due on public.dx_enrollments(due_at) where status='active';
create table public.dx_messages (
 id uuid primary key default gen_random_uuid(),venue_id uuid not null,contact_id uuid not null,campaign_id uuid,journey_id uuid,enrollment_id uuid,
 job_id uuid references public.trd_jobs(id),step_no int,kind text not null check(kind in ('marketing','service','reminder')),
 recipient_name text not null,recipient_email text not null,subject text not null,body text not null,cta_url text not null default '',cta_label text not null default '',
 status text not null default 'queued' check(status in ('queued','processing','sent','failed','unknown','skipped')),
 due_at timestamptz not null default now(),token uuid not null default gen_random_uuid() unique,dedupe_key text not null,
 provider_id text,delivered_at timestamptz,opened_at timestamptz,clicked_at timestamptz,sent_at timestamptz,
 first_attempt_at timestamptz,locked_at timestamptz,attempts int not null default 0,payload jsonb,error text not null default '',
 created_at timestamptz not null default now(),
 foreign key(venue_id,contact_id) references public.dx_contacts(venue_id,id),
 foreign key(venue_id,campaign_id) references public.dx_campaigns(venue_id,id),
 foreign key(venue_id,journey_id) references public.dx_journeys(venue_id,id),
 foreign key(venue_id,enrollment_id) references public.dx_enrollments(venue_id,id),unique(venue_id,dedupe_key)
);
create index dx_messages_due on public.dx_messages(due_at) where status='queued';
create index dx_messages_provider on public.dx_messages(provider_id) where provider_id is not null;
create index dx_messages_venue_time on public.dx_messages(venue_id,created_at desc);
create index dx_messages_contact on public.dx_messages(contact_id);

create or replace function private.dx_access(v uuid) returns boolean language sql stable security definer set search_path='' as $$
 select auth.uid() is not null and exists(select 1 from public.trd_settings s where s.venue_id=v and s.config->'biz'->>'preset' in ('painter','removalist'))
 and (exists(select 1 from public.venue_staff m where m.venue_id=v and m.user_id=auth.uid()) or exists(select 1 from public.platform_admins a where a.user_id=auth.uid()))
$$;
revoke all on function private.dx_access(uuid) from public;
grant execute on function private.dx_access(uuid) to authenticated,service_role;
do $$ declare t text;begin
 foreach t in array array['dx_contacts','dx_settings','dx_events','dx_campaigns','dx_journeys','dx_enrollments','dx_messages'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from anon,authenticated',t);
 execute format('grant select on public.%I to authenticated',t);
 execute format('grant all on public.%I to service_role',t);
 execute format('create policy dx_member_read on public.%I for select to authenticated using ((select private.dx_access(venue_id)))',t);
 end loop;
end $$;

create or replace function private.dx_sync_record() returns trigger language plpgsql security definer set search_path='' as $$
 declare c uuid;k text;
 begin
 if not exists(select 1 from public.trd_settings s where s.venue_id=new.venue_id and s.config->'biz'->>'preset' in ('painter','removalist')) then return new;end if;
 k:=private.dx_key(new.customer_email,new.customer_phone);if k='p:' then return new;end if;
 insert into public.dx_contacts(venue_id,contact_key,name,email,phone,suburb,stage)
 values(new.venue_id,k,coalesce(new.customer_name,''),lower(trim(coalesce(new.customer_email,''))),coalesce(new.customer_phone,''),coalesce(new.suburb,''),case when tg_table_name='trd_jobs' then 'booked' else 'quoted' end)
 on conflict(venue_id,contact_key) do update set name=excluded.name,phone=excluded.phone,suburb=excluded.suburb,updated_at=now()
 returning id into c;
 insert into public.dx_settings(venue_id) values(new.venue_id) on conflict do nothing;
 return new;
 end $$;
revoke all on function private.dx_sync_record() from public;
create trigger dx_job_contact after insert or update of customer_name,customer_phone,customer_email,suburb on public.trd_jobs for each row execute function private.dx_sync_record();
create trigger dx_quote_contact after insert or update of customer_name,customer_phone,customer_email,suburb on public.trd_quotes for each row execute function private.dx_sync_record();

-- Existing enquiries become contacts, with no assumed marketing permission.
insert into public.dx_contacts(venue_id,contact_key,name,email,phone,suburb,stage,created_at,updated_at)
 select distinct on (x.venue_id,private.dx_key(x.email,x.phone)) x.venue_id,private.dx_key(x.email,x.phone),coalesce(x.name,''),lower(trim(coalesce(x.email,''))),coalesce(x.phone,''),coalesce(x.suburb,''),x.stage,x.created_at,x.created_at
 from (select venue_id,customer_name name,customer_email email,customer_phone phone,suburb,'booked' stage,created_at from public.trd_jobs union all select venue_id,customer_name,customer_email,customer_phone,suburb,'quoted',created_at from public.trd_quotes)x
 join public.trd_settings s on s.venue_id=x.venue_id and s.config->'biz'->>'preset' in ('painter','removalist')
 where private.dx_key(x.email,x.phone)<>'p:' order by x.venue_id,private.dx_key(x.email,x.phone),x.created_at desc
 on conflict do nothing;
insert into public.dx_settings(venue_id) select venue_id from public.trd_settings where config->'biz'->>'preset' in ('painter','removalist') on conflict do nothing;

create or replace function private.dx_capture(v uuid,e text,p text,d jsonb,kind text) returns void language plpgsql set search_path='' as $$
 declare c uuid;sid uuid;
 begin
 if not exists(select 1 from public.trd_settings s where s.venue_id=v and s.config->'biz'->>'preset' in ('painter','removalist')) then return;end if;
 select id into c from public.dx_contacts where venue_id=v and contact_key=private.dx_key(e,p);if c is null then return;end if;
 if d->>'marketing'='true' and nullif(trim(e),'') is not null then
 update public.dx_contacts set marketing_consent=true,consent_at=now(),consent_source='Optional marketing checkbox on '||kind||' form',unsubscribed_at=null,updated_at=now() where id=c;
 end if;
 if d->>'analytics'='true' and coalesce(d->>'session','') ~ '^[0-9a-f-]{36}$' and (select tracking_enabled from public.dx_settings where venue_id=v) then
 begin sid:=(d->>'session')::uuid;exception when invalid_text_representation then return;end;
 update public.dx_events set contact_id=c where venue_id=v and session_id=sid and created_at>now()-interval '90 days';
 insert into public.dx_events(venue_id,session_id,contact_id,event,page) values(v,sid,c,case when kind='booking' then 'booking_completed' else 'quote_submitted' end,'/'||(select case when s.config->'biz'->>'preset'='painter' then 'painters' else 'removalists' end from public.trd_settings s where s.venue_id=v)||'/app/');
 end if;
 end $$;
revoke all on function private.dx_capture(uuid,text,text,jsonb,text) from public;
grant execute on function private.dx_capture(uuid,text,text,jsonb,text) to service_role;

-- Signed existing provider webhook writes email_events. Only matched messages update this CRM.
create or replace function private.dx_provider_event() returns trigger language plpgsql security definer set search_path='' as $$
 declare m public.dx_messages;
 begin
 select * into m from public.dx_messages where provider_id=new.email_id limit 1;if m.id is null then return new;end if;
 if new.event_type='email.delivered' then update public.dx_messages set delivered_at=coalesce(delivered_at,new.occurred_at) where id=m.id;
 elsif new.event_type='email.opened' and m.kind='marketing' then update public.dx_messages set opened_at=coalesce(opened_at,new.occurred_at) where id=m.id;
 elsif new.event_type='email.clicked' and m.kind='marketing' then update public.dx_messages set clicked_at=coalesce(clicked_at,new.occurred_at),opened_at=coalesce(opened_at,new.occurred_at) where id=m.id;
 elsif new.event_type in ('email.bounced','email.complained','email.suppressed') then
 update public.dx_contacts set suppressed_at=coalesce(suppressed_at,now()),marketing_consent=false where id=m.contact_id;
 update public.dx_messages set error=new.event_type where id=m.id;
 update public.dx_messages set status='skipped',error=new.event_type where contact_id=m.contact_id and status='queued';
 end if;return new;
 end $$;
revoke all on function private.dx_provider_event() from public;
create trigger dx_delivery_events after insert on public.email_events for each row execute function private.dx_provider_event();

-- All queue functions are invoker-security and service-role only.
create or replace function public.dx_queue_campaign(p_id uuid) returns int language plpgsql set search_path='' as $$
 declare c public.dx_campaigns;n int;
 begin
 select * into c from public.dx_campaigns where id=p_id for update;
 if c.id is null or c.status<>'draft' then raise exception 'Campaign already queued or unavailable';end if;
 if c.kind='service' and cardinality(c.contact_ids)=0 then raise exception 'Choose clients for a service communication';end if;
 insert into public.dx_messages(venue_id,contact_id,campaign_id,kind,recipient_name,recipient_email,subject,body,cta_url,cta_label,due_at,dedupe_key)
 select c.venue_id,p.id,c.id,c.kind,p.name,p.email,c.subject,c.body,c.cta_url,c.cta_label,greatest(now(),coalesce(c.scheduled_at,now())),'campaign:'||c.id||':'||p.id
 from public.dx_contacts p where p.venue_id=c.venue_id and p.email<>'' and p.suppressed_at is null
 and (cardinality(c.contact_ids)=0 or p.id=any(c.contact_ids))
 and (c.kind='service' or (p.marketing_consent and p.unsubscribed_at is null and
 (c.segment='subscribed' or c.segment='all' or p.stage=c.segment))) on conflict do nothing;
 get diagnostics n=row_count;if n=0 then raise exception 'No eligible clients. Check email addresses and marketing consent.';end if;
 update public.dx_campaigns set status='queued',updated_at=now() where id=c.id;return n;
 end $$;

create or replace function public.dx_tick() returns jsonb language plpgsql set search_path='' as $$
 #variable_conflict use_column
 declare e public.dx_enrollments;j public.dx_journeys;p public.dx_contacts;m public.dx_messages;s jsonb;send_it boolean;mid uuid;cnt int:=0;r record;
 begin
 -- Recover uncertain sends only within the provider idempotency window.
 update public.dx_messages set status='unknown',error='Delivery outcome uncertain; manual review required' where status='processing' and first_attempt_at<now()-interval '20 hours';
 update public.dx_messages set status='queued',due_at=now() where status='processing' and locked_at<now()-interval '10 minutes' and first_attempt_at>now()-interval '20 hours' and attempts<5;
 update public.dx_messages set status='unknown',error='Retry limit reached; check delivery before sending again' where status='processing' and locked_at<now()-interval '10 minutes' and attempts>=5;
 -- Enrol newly consenting clients only when the owner opted into that behaviour.
 insert into public.dx_enrollments(venue_id,journey_id,contact_id,due_at)
 select j.venue_id,j.id,p.id,now()+make_interval(secs=>coalesce((j.steps->0->>'delay_hours')::numeric,0)::double precision*3600)
 from public.dx_journeys j join public.dx_contacts p on p.venue_id=j.venue_id
 where j.status='active' and j.enroll_new and p.marketing_consent and p.unsubscribed_at is null and p.suppressed_at is null and p.email<>'' and p.consent_at>=j.updated_at on conflict do nothing;
 for e in select * from public.dx_enrollments where status='active' and due_at<=now() order by due_at limit 100 for update skip locked loop
 select * into j from public.dx_journeys where id=e.journey_id;select * into p from public.dx_contacts where id=e.contact_id;
 if j.status<>'active' then continue;end if;
 if not p.marketing_consent or p.unsubscribed_at is not null or p.suppressed_at is not null then update public.dx_enrollments set status='stopped',reason='Unsubscribed or suppressed' where id=e.id;continue;end if;
 if j.stop_on_booking and exists(select 1 from public.trd_jobs b where b.venue_id=e.venue_id and b.created_at>=e.created_at and b.status not in ('cancelled','canceled') and private.dx_key(b.customer_email,b.customer_phone)=p.contact_key) then update public.dx_enrollments set status='stopped',reason='Client booked' where id=e.id;continue;end if;
 if e.step_no>=jsonb_array_length(j.steps) then update public.dx_enrollments set status='completed' where id=e.id;continue;end if;
 select * into m from public.dx_messages where id=e.last_message;
 if m.status in ('queued','processing','unknown') then continue;end if;
 if m.status='failed' then update public.dx_enrollments set status='stopped',reason='Previous delivery failed' where id=e.id;continue;end if;
 s:=j.steps->e.step_no;
 send_it:=case coalesce(s->>'condition','always') when 'always' then true when 'not_opened' then m.id is not null and m.opened_at is null and m.clicked_at is null when 'opened' then m.opened_at is not null when 'clicked' then m.clicked_at is not null when 'not_clicked' then m.id is not null and m.clicked_at is null else false end;
 if send_it then
 insert into public.dx_messages(venue_id,contact_id,journey_id,enrollment_id,step_no,kind,recipient_name,recipient_email,subject,body,cta_url,cta_label,dedupe_key)
 values(e.venue_id,p.id,j.id,e.id,e.step_no,'marketing',p.name,p.email,s->>'subject',s->>'body',coalesce(s->>'cta_url',''),coalesce(s->>'cta_label',''),'journey:'||e.id||':'||e.step_no) on conflict(venue_id,dedupe_key) do nothing returning id into mid;
 if mid is not null then update public.dx_enrollments set step_no=step_no+1,last_message=mid,due_at='infinity' where id=e.id;cnt:=cnt+1;end if;
 else
 update public.dx_enrollments set step_no=step_no+1,status=case when e.step_no+1>=jsonb_array_length(j.steps) then 'completed' else 'active' end,due_at=now()+make_interval(secs=>coalesce((j.steps->(e.step_no+1)->>'delay_hours')::numeric,0)::double precision*3600) where id=e.id;
 end if;
 end loop;
 -- Quotation-appointment reminders, explicitly enabled per business, within a 10-minute window.
 for r in select b.*,v.name biz_name,coalesce(v.timezone,'Australia/Sydney') tz,
 p.id contact_id,p.name cname,p.email cemail,st.reminder_hours,
 ((b.job_date::timestamp+make_interval(mins=>b.start_min)) at time zone coalesce(v.timezone,'Australia/Sydney')) begins
 from public.trd_jobs b join public.venues v on v.id=b.venue_id join public.dx_settings st on st.venue_id=b.venue_id and st.reminder_enabled
 join public.dx_contacts p on p.venue_id=b.venue_id and p.contact_key=private.dx_key(b.customer_email,b.customer_phone)
 where b.status='booked' and p.email<>'' and p.suppressed_at is null and b.job_date between current_date-1 and current_date+8 loop
 if r.begins>now() and r.begins-make_interval(hours=>r.reminder_hours) between now()-interval '10 minutes' and now() then
 insert into public.dx_messages(venue_id,contact_id,job_id,kind,recipient_name,recipient_email,subject,body,dedupe_key)
 values(r.venue_id,r.contact_id,r.id,'reminder',r.cname,r.cemail,'Reminder: your quotation appointment with '||r.biz_name,
 'Hello {first_name},'||E'\n\n'||'A reminder of your quotation appointment: '||r.title||E'\n'||to_char(r.job_date,'Dy DD Mon YYYY')||' at '||to_char(time '00:00'+make_interval(mins=>r.start_min),'HH12:MI am')||' ('||r.tz||').' ||E'\n\n'||'Please contact us if you need to change this appointment. This is a quotation visit; the final work and price are agreed separately.',
 'reminder:'||r.id||':'||r.job_date||':'||r.start_min) on conflict do nothing;
 end if;
 end loop;
 update public.dx_campaigns c set status='completed',updated_at=now() where c.status='queued' and not exists(select 1 from public.dx_messages m where m.campaign_id=c.id and m.status in ('queued','processing','unknown'));
 delete from public.dx_events where created_at<now()-interval '90 days';
 return jsonb_build_object('queued',cnt);
 end $$;

create or replace function public.dx_claim_messages() returns setof public.dx_messages language plpgsql set search_path='' as $$
 begin
 -- Apply current consent and cancellation checks immediately before claiming.
 update public.dx_messages m set status='skipped',error='Client unsubscribed, suppressed, appointment changed or journey stopped'
 where m.status='queued' and (exists(select 1 from public.dx_contacts c where c.id=m.contact_id and (c.suppressed_at is not null or (m.kind='marketing' and (not c.marketing_consent or c.unsubscribed_at is not null))))
 or (m.job_id is not null and not exists(select 1 from public.trd_jobs b join public.dx_settings st on st.venue_id=b.venue_id where b.id=m.job_id and b.status='booked' and st.reminder_enabled and ((b.job_date::timestamp+make_interval(mins=>b.start_min)) at time zone (select coalesce(v.timezone,'Australia/Sydney') from public.venues v where v.id=b.venue_id))>now() and m.dedupe_key='reminder:'||b.id||':'||b.job_date||':'||b.start_min))
 or (m.journey_id is not null and exists(select 1 from public.dx_enrollments e join public.dx_journeys j on j.id=e.journey_id join public.dx_contacts c on c.id=e.contact_id where e.id=m.enrollment_id and (e.status<>'active' or (j.stop_on_booking and exists(select 1 from public.trd_jobs b where b.venue_id=e.venue_id and b.created_at>=e.created_at and b.status not in ('cancelled','canceled') and private.dx_key(b.customer_email,b.customer_phone)=c.contact_key))))));
 update public.dx_enrollments e set status='stopped',reason='Client unsubscribed, suppressed or booked' from public.dx_messages m where e.last_message=m.id and e.status='active' and m.status='skipped';
 return query with candidate as (
 select m.id from public.dx_messages m where m.status='queued' and m.due_at<=now()
 and (m.journey_id is null or exists(select 1 from public.dx_journeys j where j.id=m.journey_id and j.status='active'))
 and (m.campaign_id is null or exists(select 1 from public.dx_campaigns c where c.id=m.campaign_id and c.status='queued'))
 and (select count(*) from public.dx_messages d where d.venue_id=m.venue_id and d.status in ('sent','processing') and coalesce(d.sent_at,d.first_attempt_at)>=date_trunc('day',now()))<200
 and (select count(*) from public.dx_messages d where d.venue_id=m.venue_id and d.status in ('sent','processing') and coalesce(d.sent_at,d.first_attempt_at)>=date_trunc('month',now()))<2000
 order by m.due_at limit 20 for update skip locked)
 update public.dx_messages m set status='processing',locked_at=now(),first_attempt_at=coalesce(first_attempt_at,now()),attempts=attempts+1 from candidate c where m.id=c.id returning m.*;
 end $$;

create or replace function public.dx_finish_message(p_id uuid,p_status text,p_provider text default null,p_error text default '') returns void language plpgsql set search_path='' as $$
 declare m public.dx_messages;j public.dx_journeys;e public.dx_enrollments;
 begin
 if p_status not in ('sent','failed','queued','skipped','unknown') then raise exception 'Invalid delivery state';end if;
 update public.dx_messages set status=p_status,provider_id=coalesce(p_provider,provider_id),error=left(p_error,300),sent_at=case when p_status='sent' then now() else sent_at end,due_at=case when p_status='queued' then now()+interval '5 minutes' else due_at end where id=p_id and status='processing' returning * into m;
 if m.enrollment_id is not null and p_status in ('sent','skipped','failed') then
 select * into e from public.dx_enrollments where id=m.enrollment_id;select * into j from public.dx_journeys where id=e.journey_id;
 update public.dx_enrollments set status=case when p_status='failed' then 'stopped' when e.step_no>=jsonb_array_length(j.steps) then 'completed' else 'active' end,
 reason=case when p_status='failed' then 'Delivery failed' else reason end,due_at=now()+make_interval(secs=>coalesce((j.steps->e.step_no->>'delay_hours')::numeric,0)::double precision*3600) where id=e.id;
 end if;
 end $$;
revoke all on function public.dx_queue_campaign(uuid),public.dx_tick(),public.dx_claim_messages(),public.dx_finish_message(uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.dx_queue_campaign(uuid),public.dx_tick(),public.dx_claim_messages(),public.dx_finish_message(uuid,text,text,text) to service_role;

create or replace function public.dx_report(p_venue uuid) returns jsonb language sql stable set search_path='' as $$
 with e as (select * from public.dx_events where venue_id=p_venue and created_at>=now()-interval '30 days'),
 d as (select date_trunc('day',created_at)::date as "day",count(*) filter(where event='page_view') views,count(distinct session_id) visits from e group by 1),
 p as(select page,count(*) views from e where event='page_view' group by page order by count(*) desc),
 k as(select event,count(*) n from e group by event),r as(select coalesce(nullif(referrer,''),'Direct') source,count(*) n from e where event='page_view' group by 1 order by count(*) desc)
 select jsonb_build_object('visits',(select count(distinct session_id) from e),'page_views',(select count(*) from e where event='page_view'),
 'daily',coalesce((select jsonb_agg(d order by d."day") from d),'[]'::jsonb),'pages',coalesce((select jsonb_agg(p) from p),'[]'::jsonb),
 'events',coalesce((select jsonb_object_agg(event,n) from k),'{}'::jsonb),'sources',coalesce((select jsonb_agg(r) from r),'[]'::jsonb),
 'contacts',(select count(*) from public.dx_contacts where venue_id=p_venue),'subscribed',(select count(*) from public.dx_contacts where venue_id=p_venue and marketing_consent and unsubscribed_at is null and suppressed_at is null),
 'sent',(select count(*) from public.dx_messages where venue_id=p_venue and sent_at>=now()-interval '30 days'),
 'opened',(select count(*) from public.dx_messages where venue_id=p_venue and sent_at>=now()-interval '30 days' and opened_at is not null),
 'clicked',(select count(*) from public.dx_messages where venue_id=p_venue and sent_at>=now()-interval '30 days' and clicked_at is not null))
$$;
revoke all on function public.dx_report(uuid) from public,anon,authenticated;
grant execute on function public.dx_report(uuid) to service_role;
