(function(){
'use strict';
const parts=location.pathname.split('/'),folder=parts[1],product=folder==='painters'?'painter':folder==='removalists'?'removalist':'';
const qp=new URLSearchParams(location.search),biz=(window.PD||window.RD),slug=qp.get('b')||biz?.slug||'';
if(!product||!slug||parts.includes('demo')||qp.has('edit')||qp.get('demo')==='1')return;
const API='https://tehxobdokbvqtwtgqzrh.supabase.co/functions/v1/deluxe-crm',KEY='sb_publishable_CrlY9xXYdhI7qCQwuMnDWg_hFQ3mXCJ';
const prefKey='dx-privacy:'+product+':'+slug,sessionKey='dx-session:'+product+':'+slug,tokenKey='dx-email:'+product+':'+slug;
let allowed=false,sid='',em='',seen=new Set(),started=false;
try{allowed=localStorage.getItem(prefKey)==='yes';sid=sessionStorage.getItem(sessionKey)||'';em=sessionStorage.getItem(tokenKey)||'';if(qp.get('dx')&&/^[a-f0-9-]{36}$/i.test(qp.get('dx'))){em=qp.get('dx');sessionStorage.setItem(tokenKey,em);}}catch{}
const customer=()=>!location.pathname.includes('/app')||!(/^(staff|quotes|setup|crm|website|mail|journeys|activity)/.test(location.hash.slice(1)));
const id=()=>crypto.randomUUID();
function sessionId(){if(!sid){sid=id();try{sessionStorage.setItem(sessionKey,sid)}catch{}}return sid;}
function track(event,once=false){if(!allowed||!customer()||(once&&seen.has(event)))return;seen.add(event);let ref='';try{ref=document.referrer?new URL(document.referrer).hostname:''}catch{}
fetch(API,{method:'POST',headers:{apikey:KEY,'Content-Type':'application/json'},body:JSON.stringify({action:'collect',product,slug,id:id(),session:sessionId(),event,page:location.pathname,email_token:em,referrer:ref}),keepalive:true}).catch(()=>{});}
window.DeluxeActivity={context:()=>({analytics:allowed&&customer(),session:allowed?sessionId():null}),event:track};
function begin(){if(started||!allowed||!customer())return;started=true;track('page_view');if(em)track('email_visit',true);if(location.pathname.includes('/app'))track(qp.get('intent')==='quote'?'quote_started':'booking_started',true);}
function choose(yes){allowed=yes;try{localStorage.setItem(prefKey,yes?'yes':'no');if(!yes){sessionStorage.removeItem(sessionKey);sessionStorage.removeItem(tokenKey);sid='';em='';}}catch{}document.getElementById('dxConsent')?.remove();begin();}
function promptChoice(){if(!customer())return;document.getElementById('dxConsent')?.remove();const box=document.createElement('section');box.id='dxConsent';box.setAttribute('aria-label','Website activity privacy');box.innerHTML='<strong>Help us improve your website experience?</strong><p>Allow visit analytics to see which pages and tools are useful. If you submit an enquiry or book, your accepted activity can be linked to your client record. You can browse and book without accepting.</p><div><button type="button" data-choice="yes">Allow analytics</button><button type="button" data-choice="no">No thanks</button></div>';box.addEventListener('click',e=>{const b=e.target.closest('[data-choice]');if(b)choose(b.dataset.choice==='yes')});document.body.appendChild(box);}
const style=document.createElement('style');style.textContent='#dxConsent{position:fixed;z-index:250;left:16px;bottom:100px;width:min(480px,calc(100vw - 32px));background:#fff;color:#203c32;border:1px solid #d8e0d5;border-radius:16px;box-shadow:0 15px 50px #152c2330;padding:20px;font:14px/1.6 system-ui,sans-serif}#dxConsent p{margin:8px 0 14px;font-size:13px}#dxConsent div{display:flex;gap:10px;flex-wrap:wrap}#dxConsent button{border:1px solid #315f4f;border-radius:8px;background:#315f4f;color:#fff;padding:9px 15px;cursor:pointer;font:600 13px system-ui}#dxConsent [data-choice=no]{background:#fff;color:#315f4f}#dxPrivacy{display:block;position:relative;margin:14px auto;padding:8px 12px;border:1px solid #ccd7ca;border-radius:8px;background:#fff;color:#315f4f;font:12px system-ui;cursor:pointer;z-index:2}';document.head.appendChild(style);
const privacy=document.createElement('button');privacy.id='dxPrivacy';privacy.type='button';privacy.textContent='Privacy preferences';privacy.onclick=promptChoice;document.body.appendChild(privacy);
let saved='';try{saved=localStorage.getItem(prefKey)||''}catch{}if(!saved)promptChoice();begin();
document.addEventListener('input',e=>{if(!customer())return;if(e.target.closest('#movingForm,#rooms,#exteriorPanel'))track('estimate_started',true);},{passive:true});
document.addEventListener('click',e=>{const t=e.target.closest('a,button');if(!t)return;
if(t.matches('[data-colour],[data-scene]'))track('colour_changed',true);
if(['bookInspection','requestQuote','bookVisit','saveEstimate','printEstimate'].includes(t.id))track('estimate_completed',true);
if(t.matches('.booking'))track('booking_started',true);if(t.matches('.quote'))track('quote_started',true);
if(t.tagName==='A'&&t.getAttribute('href')?.startsWith('#'))track('section_view',true);
},{capture:true});
window.addEventListener('hashchange',()=>{if(!customer())document.getElementById('dxConsent')?.remove();else{started=false;begin();}});
})();
