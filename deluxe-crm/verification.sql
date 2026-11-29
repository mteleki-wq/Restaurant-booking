-- Integration tests run in a transaction and always roll back. No provider send is called.
begin;
do $$
declare v uuid:=gen_random_uuid();other_v uuid:=gen_random_uuid();c uuid;no_opt uuid;camp uuid;j uuid;e uuid;m uuid;n int;blocked boolean:=false;u uuid;job uuid;
begin
 insert into public.venues(id,slug,name,timezone) values(v,'dx-test-'||v,'CRM verification fixture','UTC'),(other_v,'dx-test-'||other_v,'Other verification fixture','UTC');
 insert into public.trd_settings(venue_id,config) values(v,'{"biz":{"preset":"painter"}}'),(other_v,'{"biz":{"preset":"removalist"}}');
 insert into public.dx_settings(venue_id) values(v),(other_v);
 insert into public.dx_contacts(venue_id,contact_key,name,email,phone,marketing_consent) values(v,'e:verify@example.invalid','Verification','verify@example.invalid','0400000000',true) returning id into c;
 insert into public.dx_contacts(venue_id,contact_key,name,email,marketing_consent) values(v,'e:no-consent@example.invalid','No consent','no-consent@example.invalid',false) returning id into no_opt;
 insert into public.dx_campaigns(venue_id,name,subject,body) values(v,'Consent test','Hello','Test') returning id into camp;
 n:=public.dx_queue_campaign(camp);if n<>1 then raise exception 'Marketing included a contact without consent';end if;
 begin perform public.dx_queue_campaign(camp);exception when raise_exception then blocked:=true;end;if not blocked then raise exception 'Duplicate campaign queue was allowed';end if;
 update public.dx_contacts set marketing_consent=false,unsubscribed_at=now() where id=c;
 select count(*) into n from public.dx_claim_messages();if n<>0 then raise exception 'Unsubscribed client claimed for delivery';end if;
 if not exists(select 1 from public.dx_messages where campaign_id=camp and status='skipped') then raise exception 'Unsubscribe did not skip queue';end if;
 update public.dx_contacts set marketing_consent=true,unsubscribed_at=null where id=c;
 insert into public.dx_journeys(venue_id,name,status,steps) values(v,'Conditional path','active','[{"subject":"First","body":"Hello","condition":"always","delay_hours":0},{"subject":"No recorded open","body":"Hello again","condition":"not_opened","delay_hours":1},{"subject":"Clicked follow-up","body":"Thank you","condition":"clicked","delay_hours":1}]') returning id into j;
 insert into public.dx_enrollments(venue_id,journey_id,contact_id) values(v,j,c) returning id into e;
 perform public.dx_tick();select id into m from public.dx_claim_messages() where enrollment_id=e;
 if m is null then raise exception 'First journey step not claimed';end if;
 perform public.dx_finish_message(m,'sent','dx-test-provider-first');
 update public.dx_messages set clicked_at=now(),opened_at=now() where id=m;
 update public.dx_enrollments set due_at=now() where id=e;perform public.dx_tick();
 if exists(select 1 from public.dx_messages where enrollment_id=e and step_no=1) then raise exception 'No-open branch sent after a click';end if;
 update public.dx_enrollments set due_at=now() where id=e;perform public.dx_tick();select id into m from public.dx_claim_messages() where enrollment_id=e;
 if m is null then raise exception 'Click follow-up was not scheduled';end if;
 perform public.dx_finish_message(m,'sent','dx-test-provider-third');
 if not exists(select 1 from public.dx_enrollments where id=e and status='completed') then raise exception 'Journey did not complete';end if;
 perform public.dx_tick();if (select count(*) from public.dx_messages where enrollment_id=e)<>2 then raise exception 'Journey duplicated an email';end if;
 -- Appointment reminder respects cancellation.
 update public.dx_settings set reminder_enabled=true where venue_id=v;
 insert into public.trd_jobs(venue_id,ref,job_date,start_min,mins,tech_id,type_id,cat,title,customer_name,customer_phone,customer_email,suburb,status)
 values(v,'DX-VERIFY', (now()+interval '24 hours')::date,extract(hour from now())::int*60+extract(minute from now())::int,60,'verify','verify','quote','Quotation visit','Verification','0400000000','verify@example.invalid','Marrickville','booked') returning id into job;
 perform public.dx_tick();if not exists(select 1 from public.dx_messages where job_id=job and kind='reminder')then raise exception 'Appointment reminder missing';end if;
 update public.trd_jobs set status='cancelled' where id=job;
 select count(*) into n from public.dx_claim_messages();if n<>0 then raise exception 'Cancelled appointment reminder claimed';end if;
 -- An existing signed provider event suppresses further delivery to a bounced address.
 insert into public.email_events(event_type,email_id,occurred_at,raw,webhook_id) values('email.bounced','dx-test-provider-third',now(),'{}','dx-test-'||gen_random_uuid());
 if not exists(select 1 from public.dx_contacts where id=c and suppressed_at is not null)then raise exception 'Bounce suppression missing';end if;
 -- Database identity is checked, not user-editable profile metadata.
 select user_id into u from public.venue_staff limit 1;
 if u is not null then
 insert into public.venue_staff(venue_id,user_id,role) values(v,u,'owner');
 perform set_config('request.jwt.claims',json_build_object('sub',u::text,'role','authenticated')::text,true);
 if not private.dx_access(v) then raise exception 'Owner denied their own CRM';end if;
 if not exists(select 1 from public.platform_admins where user_id=u) and private.dx_access(other_v) then raise exception 'Cross-business access allowed';end if;
 end if;
end $$;
rollback;
