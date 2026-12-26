(function(){
  'use strict';
  const endpoint='https://tehxobdokbvqtwtgqzrh.supabase.co/functions/v1/cheflink-promo',key='eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRlaHhvYmRva2J2cXR3dGdxenJoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODIwOTA0MzEsImV4cCI6MjA5NzY2NjQzMX0.ofwrtvy7T4_uDP4hcWdO9roO2viWEmrplp8CCpFNupE';
  const storageKey='cl.builderReferral.v1',optKey='cl.promo.optout',maxAge=14*86400000;
  const campaigns={chef_website:'chef',restaurant_website:'restaurant'},placements=['homepage','signup','chatbot','direct'];
  const web=/^(www\.)?webescapade\.com$/.test(location.hostname);
  let referral=null,confirmedBusy=false;
  const disabled=()=>navigator.doNotTrack==='1'||window.doNotTrack==='1'||(()=>{try{return localStorage.getItem(optKey)==='1';}catch{return false;}})();
  function valid(x){return x&&['chef','restaurant'].includes(x.audience)&&placements.includes(x.placement)&&Number.isFinite(x.since)&&Date.now()-x.since<=maxAge&&x.since<=Date.now();}
  function read(){try{const x=JSON.parse(localStorage.getItem(storageKey)||'null');if(valid(x))return x;localStorage.removeItem(storageKey);}catch{}return null;}
  function remember(){if(web&&!disabled()&&valid(referral))try{localStorage.setItem(storageKey,JSON.stringify(referral));}catch{}}
  async function record(event,r=referral,token){
    if(disabled()||!valid(r))return false;
    try{const res=await fetch(endpoint,{method:'POST',headers:{apikey:key,Authorization:'Bearer '+(token||key),'Content-Type':'application/json'},body:JSON.stringify({event,audience:r.audience,placement:r.placement,...(event==='account_confirmed'?{since:r.since}:{})}),keepalive:true});if(!res.ok)return false;return (await res.json()).recorded===true;}catch{return false;}
  }
  function tagLinks(){
    if(!web||!valid(referral))return;
    document.querySelectorAll('a[data-wb-action]').forEach(a=>{try{const u=new URL(a.href,location.href);if(u.origin!==location.origin&&u.origin!=='https://webescapade.com')return;u.searchParams.set('utm_source','cheflinksydney');u.searchParams.set('utm_medium','referral');u.searchParams.set('utm_campaign',referral.audience+'_website');u.searchParams.set('utm_content',referral.placement);a.href=u.href;}catch{}});
  }
  if(web&&!disabled()){
    referral=read();const q=new URLSearchParams(location.search),a=campaigns[q.get('utm_campaign')];
    if(q.get('utm_source')==='cheflinksydney'&&a){const p=placements.includes(q.get('utm_content'))?q.get('utm_content'):'direct';if(!valid(referral)||referral.audience!==a||referral.placement!==p)referral={audience:a,placement:p,since:Date.now()};remember();}
  }
  async function confirmed(session){
    if(!web||confirmedBusy||disabled()||!valid(referral)||!session?.access_token||!session.user?.email_confirmed_at)return;
    const created=Date.parse(session.user.created_at);if(!Number.isFinite(created)||created<referral.since-60000)return;
    confirmedBusy=true;try{await record('account_confirmed',referral,session.access_token);}finally{confirmedBusy=false;}
  }
  function setup(){
    tagLinks();if(document.body.dataset.wbLanding&&valid(referral))record('landing_view');
    document.addEventListener('click',e=>{
      const stop=e.target.closest('[data-wb-optout]');if(stop){try{localStorage.setItem(optKey,'1');localStorage.removeItem(storageKey);}catch{}referral=null;stop.textContent='Referral measurement is off in this browser';stop.disabled=true;return;}
      const a=e.target.closest('a[data-wb-audience],a[data-wb-action]');if(!a||e.defaultPrevented)return;
      try{const u=new URL(a.href,location.href);if(u.hostname!=='webescapade.com')return;}catch{return;}
      if(a.dataset.wbAudience){const r={audience:a.dataset.wbAudience,placement:a.dataset.wbPlacement||'homepage',since:Date.now()};if(valid(r))record('promo_click',r);}
      else if(['builder_open','example_open'].includes(a.dataset.wbAction)){remember();record(a.dataset.wbAction);}
    });
  }
  window.ChefLinkPromo={confirmed,record:(event)=>record(event)};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',setup,{once:true});else setup();
})();
