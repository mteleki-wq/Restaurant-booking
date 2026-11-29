// GitHub hosts the interface; this function alone holds email credentials.
// Public analytics/tracking routes have narrow schemas; every private action checks Auth and venue membership.
import {uuid,email,text,esc,safeUrl,cleanMessage,cleanSteps,eligible,render} from './logic.mjs';
const SB=(Deno.env.get('SUPABASE_URL')||'').replace(/\/+$/,''),SR=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')||'';
const RESEND=Deno.env.get('RESEND_API_KEY')||'',FROM=Deno.env.get('FROM_EMAIL')||'';
const ENDPOINT=SB+'/functions/v1/deluxe-crm';
let senderCache={address:'',at:0};
async function senderAddress(){
 if(!RESEND)return '';
 if(Date.now()-senderCache.at<300000)return senderCache.address;
 const configured=(FROM.match(/<([^>]+)>/)?.[1]||FROM).trim();let address='';
 try{
 const r=await fetch('https://api.resend.com/domains',{headers:{Authorization:'Bearer '+RESEND},signal:AbortSignal.timeout(5000)});
 if(r.ok){const j=await r.json(),domains=(j.data||[]).filter(d=>d.status==='verified').map(d=>String(d.name).toLowerCase());
 const domain=configured.split('@')[1]?.toLowerCase();
 if(email(configured)&&domains.some(d=>domain===d||domain?.endsWith('.'+d)))address=configured;
 else if(domains.includes('webescapade.com'))address='bookings@webescapade.com';
 }else if(email(configured)&&!/resend\.dev/i.test(configured))address=configured;
 }catch{if(email(configured)&&!/resend\.dev/i.test(configured))address=configured;}
 senderCache={address,at:Date.now()};return address;
}

const CORS={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,apikey,content-type,x-client-info,x-svc-hook','Access-Control-Allow-Methods':'GET,POST,OPTIONS'};
const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{...CORS,'Content-Type':'application/json','Cache-Control':'no-store'}});
class Fail extends Error{constructor(m,code=400){super(m);this.code=code;}}
async function db(path,method='GET',body,prefer='return=representation'){
 const r=await fetch(SB+'/rest/v1/'+path,{method,headers:{apikey:SR,Authorization:'Bearer '+SR,'Content-Type':'application/json',Prefer:prefer},body:body===undefined?undefined:JSON.stringify(body)});
 const t=await r.text();if(!r.ok)throw new Fail('Database request failed. Please try again.',500);return t?JSON.parse(t):null;
}
const one=async p=>(await db(p))?.[0]||null;
const rpc=(name,args={})=>db('rpc/'+name,'POST',args);
const patch=(table,id,values)=>db(table+'?id=eq.'+id,'PATCH',values);
async function venue(slug,product){
 if(!/^[a-z0-9][a-z0-9-]{0,100}$/.test(slug))throw new Fail('Choose a business.');
 const v=await one('venues?slug=eq.'+encodeURIComponent(slug)+'&active=not.is.false&select=id,slug,name,phone,email,timezone');
 if(!v)throw new Fail('Business unavailable.',404);
 const s=await one('trd_settings?venue_id=eq.'+v.id+'&select=config');
 const preset=s?.config?.biz?.preset;
 if(!['painter','removalist'].includes(preset)||(product&&preset!==product))throw new Fail('This business uses a different product.',403);
 return {...v,product:preset,config:s.config};
}
async function gate(req,b,write=false){
 const auth=req.headers.get('Authorization')||'';if(!auth.startsWith('Bearer '))throw new Fail('Sign in to your business account.',401);
 const r=await fetch(SB+'/auth/v1/user',{headers:{apikey:SR,Authorization:auth}});const user=r.ok?await r.json():null;
 if(!user?.id)throw new Fail('Please sign in again.',401);
 const v=await venue(text(b.slug,101),b.product);const member=await one('venue_staff?venue_id=eq.'+v.id+'&user_id=eq.'+user.id+'&select=role');
 const admin=member?null:await one('platform_admins?user_id=eq.'+user.id+'&select=user_id');
 if(!member&&!admin)throw new Fail('This account does not have access to this business.',403);
 const manager=!!admin||['owner','admin','manager'].includes(member?.role);
 if(write&&!manager)throw new Fail('Only the business owner or manager can change CRM settings or send email.',403);
 return {v,user,manager};
}
async function settings(v){return await one('dx_settings?venue_id=eq.'+v.id+'&select=*')||{venue_id:v.id,tracking_enabled:true,reminder_enabled:false,reminder_hours:24,address:'',reply_to:v.email||''};}
const bizOf=(v,s)=>({name:v.name,address:s.address,reply_to:s.reply_to||v.email||''});
async function sendingReady(v,s){
 if(!RESEND||!(await senderAddress()))throw new Fail('A verified email sender is needed. Contact Marc before sending.',400);
 if(!email(s.reply_to||v.email))throw new Fail('Add the business reply email in Settings.');
 if(!text(s.address,350))throw new Fail('Add the business contact address in Settings.');

}
async function publicCollect(b){
 const origin=text(b.product,20);if(!['painter','removalist'].includes(origin))throw new Fail('Invalid product.');
 const v=await venue(text(b.slug,101),origin);const s=await settings(v);
 if(!s.tracking_enabled)return json({ok:true,recorded:false});
 if(!uuid(b.session)||!uuid(b.id))throw new Fail('Invalid event.');
 const kinds=['page_view','section_view','estimate_started','estimate_completed','quote_started','booking_started','colour_changed','email_visit'];
 if(!kinds.includes(b.event))throw new Fail('Invalid event.');
 const folder=origin==='painter'?'painters':'removalists';const path=String(b.page||'').split(/[?#]/)[0];
 if(!new RegExp('^/'+folder+'/(site\\.html|studio\\.html|estimate\\.html|app/(?:index\\.html)?)$').test(path))throw new Fail('Invalid page.');
 const limit=await db('dx_events?venue_id=eq.'+v.id+'&session_id=eq.'+b.session+'&created_at=gte.'+new Date(Date.now()-3600e3).toISOString()+'&select=id&limit=201');
 if(limit.length>=200)return json({ok:true,recorded:false});
 let cid=null;
 if(uuid(b.email_token)) {const m=await one('dx_messages?venue_id=eq.'+v.id+'&token=eq.'+b.email_token+'&select=contact_id');cid=m?.contact_id||null;}
 // After a consented form submission the existing session can stay linked.
 if(!cid){const e=await one('dx_events?venue_id=eq.'+v.id+'&session_id=eq.'+b.session+'&contact_id=not.is.null&select=contact_id&order=created_at.desc&limit=1');cid=e?.contact_id||null;}
 const ref=text(b.referrer,180).replace(/[^a-z0-9.:-]/gi,'');
 await db('dx_events?on_conflict=id','POST',{id:b.id,venue_id:v.id,session_id:b.session,contact_id:cid,event:b.event,page:path,referrer:ref},'resolution=ignore-duplicates,return=minimal');
 return json({ok:true});
}
async function tracking(req,u){
 const token=u.searchParams.get('t');if(!uuid(token))throw new Fail('This link is invalid.',404);
 const m=await one('dx_messages?token=eq.'+token+'&select=id,venue_id,contact_id,kind,cta_url,status,opened_at,clicked_at');
 if(!m)throw new Fail('This link is unavailable.',404);
 const a=u.searchParams.get('action');
 if(a==='open'){
 if(m.kind==='marketing'&&!m.opened_at)await patch('dx_messages',m.id,{opened_at:new Date().toISOString()});
 const bytes=Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'),c=>c.charCodeAt(0));
 return new Response(bytes,{headers:{'Content-Type':'image/gif','Cache-Control':'no-store, no-cache, must-revalidate'}});
 }
 if(a==='click'){
 const target=safeUrl(m.cta_url);if(!target)throw new Fail('This link is unavailable.',404);
 if(m.kind==='marketing')await patch('dx_messages',m.id,{clicked_at:m.clicked_at||new Date().toISOString(),opened_at:m.opened_at||new Date().toISOString()});
 const dest=new URL(target);if(dest.hostname==='webescapade.com'&&/^\/(painters|removalists)\/(site\.html|studio\.html|estimate\.html|app\/?)/.test(dest.pathname))dest.searchParams.set('dx',token);
 return new Response(null,{status:302,headers:{Location:dest.href,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
 }
 if(a==='unsubscribe'){
 if(req.method==='POST'){
 await patch('dx_contacts',m.contact_id,{marketing_consent:false,unsubscribed_at:new Date().toISOString(),updated_at:new Date().toISOString()});
 await db('dx_messages?contact_id=eq.'+m.contact_id+'&kind=eq.marketing&status=eq.queued','PATCH',{status:'skipped',error:'Client unsubscribed'});
 await db('dx_enrollments?contact_id=eq.'+m.contact_id+'&status=eq.active','PATCH',{status:'stopped',reason:'Client unsubscribed'});
 return new Response('<!doctype html><meta name="viewport" content="width=device-width"><main style="max-width:500px;margin:80px auto;font:18px/1.6 system-ui;padding:24px"><h1>You’re unsubscribed.</h1><p>You will no longer receive marketing from this business. Necessary messages about existing enquiries or appointments may still be sent.</p></main>',{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}});
 }
 return new Response('<!doctype html><meta name="viewport" content="width=device-width"><main style="max-width:500px;margin:80px auto;font:18px/1.6 system-ui;padding:24px"><h1>Unsubscribe from marketing</h1><p>This stops marketing emails from this business.</p><form method="post"><button style="padding:14px 24px;background:#244e43;color:white;border:0;border-radius:8px;font:inherit">Confirm unsubscribe</button></form></main>',{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}});
 }
 throw new Fail('Unknown link.',404);
}
async function worker(){
 await rpc('dx_tick');const list=await rpc('dx_claim_messages');let sent=0,failed=0;
 for(const m of list||[]){
 try{
 const c=await one('dx_contacts?id=eq.'+m.contact_id+'&select=*');
 if(!c||!eligible(c,m.kind)){await rpc('dx_finish_message',{p_id:m.id,p_status:'skipped',p_error:'Consent withdrawn or contact suppressed'});continue;}
 const v=await one('venues?id=eq.'+m.venue_id+'&select=id,slug,name,email,active');
 if(!v||v.active===false){await rpc('dx_finish_message',{p_id:m.id,p_status:'skipped',p_error:'Business inactive'});continue;}
 const s=await settings(v);await sendingReady(v,s);
 let payload=m.payload;
 if(!payload){
 const b=bizOf(v,s),first=m.recipient_name.trim().split(/\s+/)[0]||'there';
 payload={from:b.name.replace(/[<>"\r\n]/g,'').slice(0,70)+' <'+(await senderAddress())+'>',to:m.recipient_email,subject:m.subject.replaceAll('{first_name}',first).replaceAll('{business_name}',b.name),html:render(m,b,ENDPOINT),reply_to:b.reply_to,
 ...(m.kind==='marketing'?{headers:{'List-Unsubscribe':'<'+ENDPOINT+'?action=unsubscribe&t='+m.token+'>','List-Unsubscribe-Post':'List-Unsubscribe=One-Click'}}:{}),tags:[{name:'source',value:'deluxe-client-crm'}]};
 await patch('dx_messages',m.id,{payload});
 }
 await new Promise(resolve=>setTimeout(resolve,600));
 const r=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+RESEND,'Content-Type':'application/json','Idempotency-Key':'dx-message/'+m.id},body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)});
 const result=await r.json().catch(()=>({}));
 if(r.ok&&result.id){await rpc('dx_finish_message',{p_id:m.id,p_status:'sent',p_provider:result.id});sent++;}
 else {const retry=(r.status===429||r.status>=500)&&m.attempts<5;await rpc('dx_finish_message',{p_id:m.id,p_status:retry?'queued':'failed',p_error:'Email provider '+r.status});failed++;}
 }catch(e){
 if(e instanceof Fail&&e.code<500){await rpc('dx_finish_message',{p_id:m.id,p_status:'failed',p_error:e.message}).catch(()=>{});failed++;continue;}
 // Keep ambiguous network outcomes inside the same idempotency window.
 await rpc('dx_finish_message',{p_id:m.id,p_status:m.attempts<5?'queued':'unknown',p_error:'Delivery could not be confirmed; retry uses the same message key'}).catch(()=>{});failed++;
 }
 }
 return {ok:true,sent,failed,checked:list?.length||0};
}
async function dashboard(v,manager){
 const since=new Date(Date.now()-30*86400e3).toISOString();
 const [contacts,events,campaigns,journeys,enrollments,messages,s,report]=await Promise.all([
 db('dx_contacts?venue_id=eq.'+v.id+'&select=*&order=updated_at.desc&limit=1000'),
 db('dx_events?venue_id=eq.'+v.id+'&created_at=gte.'+since+'&select=event,page,referrer,session_id,contact_id,created_at&order=created_at.desc&limit=1000'),
 db('dx_campaigns?venue_id=eq.'+v.id+'&select=*&order=created_at.desc&limit=100'),
 db('dx_journeys?venue_id=eq.'+v.id+'&select=*&order=created_at.desc&limit=100'),
 db('dx_enrollments?venue_id=eq.'+v.id+'&select=id,journey_id,contact_id,step_no,status,due_at,reason&limit=2000'),
 db('dx_messages?venue_id=eq.'+v.id+'&select=id,contact_id,campaign_id,journey_id,step_no,kind,subject,status,error,due_at,sent_at,opened_at,clicked_at,delivered_at,created_at&order=created_at.desc&limit=1000'),settings(v),rpc('dx_report',{p_venue:v.id})]);
 return {ok:true,business:{id:v.id,slug:v.slug,name:v.name,product:v.product,email:v.email},manager,contacts,events,campaigns,journeys,enrollments,messages,report,settings:s,email_configured:!!(await senderAddress()),limits:{contacts:1000,events:1000,messages:1000}};
}
async function handle(req){
 if(req.method==='OPTIONS')return new Response('ok',{headers:CORS});
 const u=new URL(req.url),a=u.searchParams.get('action');
 if(['open','click','unsubscribe'].includes(a))return tracking(req,u);
 if(req.method==='GET'&&a==='health')return json({ok:true,service:'Deluxe client CRM',version:1,email_configured:!!(await senderAddress())});
 if(req.method!=='POST')throw new Fail('Use POST.',405);
 if(Number(req.headers.get('content-length')||0)>40000)throw new Fail('Request too large.',413);
 const raw=await req.text();if(raw.length>40000)throw new Fail('Request too large.',413);let b;try{b=JSON.parse(raw)}catch{throw new Fail('Invalid request.');}
 if(b.action==='collect')return publicCollect(b);
 if(b.action==='worker'){
 const ok=await rpc('svc_hook_ok',{p_secret:req.headers.get('x-svc-hook')||''});if(ok!==true)throw new Fail('Not authorised.',401);
 return json(await worker());
 }
 const read=['dashboard','contact_detail','preview','audience'];const {v,user,manager}=await gate(req,b,!read.includes(b.action));
 if(b.action==='dashboard')return json(await dashboard(v,manager));
 if(b.action==='contact_detail'){
 if(!uuid(b.id))throw new Fail('Choose a client.');const c=await one('dx_contacts?venue_id=eq.'+v.id+'&id=eq.'+b.id+'&select=*');if(!c)throw new Fail('Client unavailable.',404);
 // Filter private source records by venue, then identity. Never return quote access tokens.
 const [jobs,quotes,events]=await Promise.all([
 db('trd_jobs?venue_id=eq.'+v.id+'&select=id,ref,customer_name,customer_email,customer_phone,title,job_date,status,notes,created_at&order=created_at.desc&limit=2000'),
 db('trd_quotes?venue_id=eq.'+v.id+'&select=id,ref,customer_name,customer_email,customer_phone,title,status,description,created_at&order=created_at.desc&limit=2000'),
 db('dx_events?venue_id=eq.'+v.id+'&contact_id=eq.'+c.id+'&select=event,page,created_at&order=created_at.desc&limit=150')]);
 const match=r=>c.email?r.customer_email?.toLowerCase().trim()===c.email:r.customer_phone?.replace(/[^0-9+]/g,'')===c.phone.replace(/[^0-9+]/g,'');
 return json({ok:true,contact:c,jobs:jobs.filter(match),quotes:quotes.filter(match),events});
 }
 if(b.action==='save_contact'){
 const p=b.contact||{};const values={name:text(p.name,120),phone:text(p.phone,40),suburb:text(p.suburb,80),notes:text(p.notes,6000),tags:text(p.tags,300),stage:['lead','quoted','booked','completed','inactive'].includes(p.stage)?p.stage:'lead',updated_at:new Date().toISOString()};
 if(uuid(p.id)){
 const c=await one('dx_contacts?venue_id=eq.'+v.id+'&id=eq.'+p.id+'&select=id,marketing_consent,suppressed_at');if(!c)throw new Fail('Client unavailable.',404);
 if(p.marketing_consent===false){values.marketing_consent=false;values.unsubscribed_at=new Date().toISOString();}
 if(p.marketing_consent===true&&!c.marketing_consent){if(!text(p.consent_evidence,400))throw new Fail('Record when and how the client agreed to marketing.');if(c.suppressed_at)throw new Fail('This address is suppressed. Contact Marc to review delivery.');values.marketing_consent=true;values.consent_source=text(p.consent_evidence,400);values.consent_at=new Date().toISOString();values.unsubscribed_at=null;}
 await patch('dx_contacts',p.id,values);return json({ok:true});
 }
 const e=text(p.email,160).toLowerCase();if(!email(e)||!values.name)throw new Fail('Add a name and valid email address.');
 if(p.marketing_consent&&!text(p.consent_evidence,400))throw new Fail('Record when and how the client agreed to marketing.');
 const exists=await one('dx_contacts?venue_id=eq.'+v.id+'&contact_key=eq.'+encodeURIComponent('e:'+e)+'&select=id');if(exists)throw new Fail('This email is already in your CRM. Edit that client instead.');
 await db('dx_contacts','POST',{...values,venue_id:v.id,contact_key:'e:'+e,email:e,marketing_consent:!!p.marketing_consent,...(p.marketing_consent?{consent_at:new Date().toISOString(),consent_source:text(p.consent_evidence,400)}:{})});return json({ok:true});
 }
 if(b.action==='save_settings'){
 const p=b.settings||{};if(p.reply_to&&!email(p.reply_to))throw new Fail('Add a valid reply email.');
 if(p.reminder_enabled)await sendingReady(v,{...p});
 const hrs=Number(p.reminder_hours);if(!Number.isInteger(hrs)||hrs<1||hrs>168)throw new Fail('Reminder hours must be between 1 and 168.');
 await db('dx_settings?on_conflict=venue_id','POST',{venue_id:v.id,tracking_enabled:!!p.tracking_enabled,reminder_enabled:!!p.reminder_enabled,reminder_hours:hrs,address:text(p.address,350),reply_to:text(p.reply_to,160),updated_at:new Date().toISOString()},'resolution=merge-duplicates,return=minimal');return json({ok:true});
 }
 if(b.action==='preview'){
 const c=cleanMessage(b.message);const s=await settings(v);return json({ok:true,html:render({...c,kind:b.kind==='service'?'service':'marketing',recipient_name:'Sam',token:'preview'},bizOf(v,s),ENDPOINT,true)});
 }
 if(b.action==='save_campaign'){
 const c=b.campaign||{},m=cleanMessage(c),ids=Array.isArray(c.contact_ids)?c.contact_ids.filter(uuid).slice(0,500):[];
 const values={...m,name:text(c.name,120)||m.subject,kind:c.kind==='service'?'service':'marketing',segment:['subscribed','quoted','booked','completed','lead'].includes(c.segment)?c.segment:'subscribed',contact_ids:ids,scheduled_at:c.scheduled_at?new Date(c.scheduled_at).toISOString():null,updated_at:new Date().toISOString()};
 if(uuid(c.id)){const old=await one('dx_campaigns?venue_id=eq.'+v.id+'&id=eq.'+c.id+'&select=status');if(!old||old.status!=='draft')throw new Fail('Only drafts can be edited. Duplicate this campaign to write another.');return json({ok:true,campaign:(await patch('dx_campaigns',c.id,values))[0]});}
 return json({ok:true,campaign:(await db('dx_campaigns','POST',{...values,venue_id:v.id}))[0]});
 }
 if(b.action==='queue_campaign'){
 if(!uuid(b.id))throw new Fail('Save the draft first.');const c=await one('dx_campaigns?venue_id=eq.'+v.id+'&id=eq.'+b.id+'&select=*');if(!c)throw new Fail('Campaign unavailable.',404);
 if(/\[[^\]]{2,150}\]/.test(c.subject+' '+c.body))throw new Fail('Replace the draft text in square brackets before sending.');
 await sendingReady(v,await settings(v));const n=await rpc('dx_queue_campaign',{p_id:c.id});return json({ok:true,recipients:n});
 }
 if(b.action==='campaign_status'){
 if(!uuid(b.id)||!['paused','queued'].includes(b.status))throw new Fail('Invalid campaign.');const c=await one('dx_campaigns?venue_id=eq.'+v.id+'&id=eq.'+b.id+'&select=status');if(!c||!['queued','paused'].includes(c.status))throw new Fail('Only queued campaigns can be paused or resumed.');await patch('dx_campaigns',b.id,{status:b.status});return json({ok:true});
 }
 if(b.action==='save_journey'){
 const j=b.journey||{},steps=cleanSteps(j.steps);const values={name:text(j.name,120)||'Client follow-up',steps,stop_on_booking:j.stop_on_booking!==false,enroll_new:!!j.enroll_new,updated_at:new Date().toISOString()};
 if(uuid(j.id)){const old=await one('dx_journeys?venue_id=eq.'+v.id+'&id=eq.'+j.id+'&select=status');if(!old||old.status!=='draft')throw new Fail('Keep active journey content stable. Duplicate it to make changes.');return json({ok:true,journey:(await patch('dx_journeys',j.id,values))[0]});}
 return json({ok:true,journey:(await db('dx_journeys','POST',{...values,venue_id:v.id}))[0]});
 }
 if(b.action==='journey_status'){
 if(!uuid(b.id)||!['active','paused'].includes(b.status))throw new Fail('Invalid journey.');const j=await one('dx_journeys?venue_id=eq.'+v.id+'&id=eq.'+b.id+'&select=*');if(!j)throw new Fail('Journey unavailable.');
 if(b.status==='active'){if(j.steps.some(s=>/\[[^\]]{2,150}\]/.test(s.subject+' '+s.body)))throw new Fail('Replace the draft text in square brackets before activating.');await sendingReady(v,await settings(v));}await patch('dx_journeys',b.id,{status:b.status,updated_at:new Date().toISOString()});return json({ok:true});
 }
 if(b.action==='enrol'){
 if(!uuid(b.id))throw new Fail('Choose a journey.');const j=await one('dx_journeys?venue_id=eq.'+v.id+'&id=eq.'+b.id+'&select=*');if(!j||j.status!=='active')throw new Fail('Activate the journey first.');
 const ids=Array.isArray(b.contact_ids)?b.contact_ids.filter(uuid):[];let cs=await db('dx_contacts?venue_id=eq.'+v.id+'&marketing_consent=is.true&unsubscribed_at=is.null&suppressed_at=is.null&select=*&limit=1000');if(ids.length)cs=cs.filter(c=>ids.includes(c.id));cs=cs.filter(c=>eligible(c,'marketing'));
 const old=await db('dx_enrollments?journey_id=eq.'+j.id+'&select=contact_id');cs=cs.filter(c=>!old.some(e=>e.contact_id===c.id));
 if(cs.length)await db('dx_enrollments?on_conflict=journey_id,contact_id','POST',cs.map(c=>({venue_id:v.id,journey_id:j.id,contact_id:c.id,due_at:new Date(Date.now()+j.steps[0].delay_hours*3600e3).toISOString()})),'resolution=ignore-duplicates,return=minimal');return json({ok:true,enrolled:cs.length});
 }
 if(b.action==='test'){
 await sendingReady(v,await settings(v));if(!email(user.email))throw new Fail('Your signed-in account needs a valid email.');const c=cleanMessage(b.message);const s=await settings(v);
 const r=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+RESEND,'Content-Type':'application/json','Idempotency-Key':'dx-test/'+user.id+'/'+text(b.test_id,50)},body:JSON.stringify({from:'Webescapade <'+(await senderAddress())+'>',to:user.email,subject:'[Test] '+c.subject,html:render({...c,kind:b.kind==='service'?'service':'marketing',recipient_name:'Sam',token:'preview'},bizOf(v,s),ENDPOINT,true),reply_to:s.reply_to||v.email})});if(!r.ok)throw new Fail('The test email could not be sent.',502);return json({ok:true,to:user.email});
 }
 throw new Fail('Unknown action.');
}
Deno.serve(req=>handle(req).catch(e=>{console.error('deluxe-crm',e.message);return json({ok:false,error:e instanceof Fail?e.message:'Unable to complete that request.'},e instanceof Fail?e.code:500)}));
