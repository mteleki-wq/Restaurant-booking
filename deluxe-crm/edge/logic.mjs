export const uuid = x => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(x||''));
export const email = x => /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(String(x||''))&&!/\.(invalid|test|example|localhost)$/i.test(String(x));
export const text = (x,n=300) => String(x??'').replace(/\r/g,'').slice(0,n).trim();
export const esc = x => String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function safeUrl(x){try{const u=new URL(String(x));if(u.protocol!=='https:'||u.username||u.password)return '';return u.href.slice(0,1800);}catch{return '';}}
export function cleanMessage(c={}){
 const result={subject:text(c.subject,140).replace(/[\r\n]/g,' '),body:text(c.body,12000),cta_url:safeUrl(c.cta_url),cta_label:text(c.cta_label,60)};
 if(!result.subject||!result.body)throw Error('Add a subject and message.');
 if(c.cta_url&&!result.cta_url)throw Error('Use a full HTTPS button link.');
 if(result.cta_url&&!result.cta_label)throw Error('Add button text.');
 return result;
}
export function cleanSteps(steps){
 if(!Array.isArray(steps)||steps.length<1||steps.length>3)throw Error('A journey needs one to three emails.');
 return steps.map((s,i)=>{
 const delay=Number(s.delay_hours),condition=i===0?'always':s.condition;
 if(!Number.isFinite(delay)||delay<0||delay>2160||(i>0&&delay<1))throw Error('Follow-ups need a delay from 1 hour to 90 days.');
 if(!['always','not_opened','opened','clicked','not_clicked'].includes(condition))throw Error('Choose a follow-up condition.');
 return {...cleanMessage(s),delay_hours:delay,condition};
 });
}
export function conditionMet(condition,previous){
 if(condition==='always')return true;if(!previous)return false;
 if(condition==='not_opened')return !previous.opened_at&&!previous.clicked_at;
 if(condition==='opened')return !!previous.opened_at;
 if(condition==='clicked')return !!previous.clicked_at;
 if(condition==='not_clicked')return !previous.clicked_at;return false;
}
export const eligible = (c,kind) => email(c.email)&&!c.suppressed_at&&(kind!=='marketing'||(c.marketing_consent&&!c.unsubscribed_at));
export function render(m,biz,endpoint,preview=false){
 const first=text(m.recipient_name,120).split(/\s+/)[0]||'there';const personalise=x=>String(x).replaceAll('{first_name}',first).replaceAll('{business_name}',biz.name||'Our business');
 const unsub=endpoint+'?action=unsubscribe&t='+m.token;
 const target=safeUrl(m.cta_url);const href=preview?target:endpoint+'?action=click&t='+m.token;
 const footer=[biz.name,biz.address,biz.reply_to].filter(Boolean).map(esc).join(' · ');
 return '<!doctype html><html><body style="margin:0;background:#f1f3f0;font:16px/1.7 Arial,sans-serif;color:#20352e"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td style="padding:30px 14px"><table role="presentation" width="100%" style="max-width:600px;margin:auto;background:#fff;border-radius:18px"><tr><td style="padding:32px"><p style="font-size:12px;letter-spacing:2px;font-weight:bold;color:#567264">'+esc(biz.name)+'</p><h1 style="font-size:27px;line-height:1.3">'+esc(personalise(m.subject))+'</h1>'+personalise(m.body).split(/\n\s*\n/).map(p=>'<p>'+esc(p).replaceAll('\n','<br>')+'</p>').join('')+(target?'<p style="margin:28px 0"><a style="display:inline-block;padding:12px 22px;border-radius:8px;background:#244e43;color:#fff;text-decoration:none;font-weight:bold" href="'+esc(href)+'">'+esc(m.cta_label)+'</a></p>':'')+'<hr style="border:0;border-top:1px solid #e0e6df"><p style="font-size:12px;color:#617168">'+footer+'</p>'+(m.kind==='marketing'?'<p style="font-size:12px;color:#617168">You agreed to receive updates from '+esc(biz.name)+'. <a href="'+esc(unsub)+'">Unsubscribe from marketing</a>.</p>':'<p style="font-size:12px;color:#617168">A service message about your enquiry or appointment.</p>')+'</td></tr></table></td></tr></table>'+(m.kind==='marketing'&&!preview?'<img alt="" width="1" height="1" src="'+esc(endpoint+'?action=open&t='+m.token)+'">':'')+'</body></html>';
}
