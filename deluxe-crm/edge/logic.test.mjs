import test from 'node:test';
import assert from 'node:assert/strict';
import {safeUrl,cleanMessage,cleanSteps,conditionMet,eligible,render} from './logic.mjs';
test('journey branches use recorded engagement, including clicks when open pixel was blocked',()=>{
 assert.equal(conditionMet('not_opened',{opened_at:null,clicked_at:'now'}),false);
 assert.equal(conditionMet('clicked',{clicked_at:'now'}),true);
 assert.equal(conditionMet('not_clicked',{opened_at:'now'}),true);
 assert.equal(conditionMet('not_opened',null),false);
 assert.equal(conditionMet('always',null),true);
});
test('marketing consent and suppression are checked independently from service eligibility',()=>{
 const c={email:'client@example.com',marketing_consent:false};assert.equal(eligible(c,'marketing'),false);assert.equal(eligible(c,'service'),true);
 assert.equal(eligible({...c,marketing_consent:true,unsubscribed_at:'now'},'marketing'),false);
 assert.equal(eligible({...c,suppressed_at:'now'},'service'),false);
 assert.equal(eligible({...c,email:'sample@example.invalid'},'service'),false);
});
test('unsafe links and invalid follow-up delays are rejected',()=>{
 assert.equal(safeUrl('javascript:alert(1)'), '');assert.equal(safeUrl('https://user:pass@example.com'), '');
 assert.throws(()=>cleanMessage({subject:'Hi',body:'Hello',cta_url:'http://example.com',cta_label:'Open'}));
 assert.throws(()=>cleanSteps([{subject:'Hi',body:'Hello',delay_hours:0},{subject:'Again',body:'Hello',delay_hours:0,condition:'clicked'}]));
 assert.equal(cleanSteps([{subject:'Hi',body:'Hello',delay_hours:0,condition:'not_opened'}])[0].condition,'always');
});
test('email previews escape client input and do not activate tracking or live unsubscribe',()=>{
 const h=render({subject:'Hello {first_name}',body:'<script>alert(1)</script>',kind:'marketing',recipient_name:'Sam <bad>',cta_url:'https://example.com',cta_label:'View',token:'test'},{name:'Business',address:'Sydney',reply_to:'owner@example.com'},'https://api.example.com/mail',true);
 assert.ok(h.includes('&lt;script&gt;'));assert.ok(!h.includes('<script>'));assert.ok(!h.includes('action=open'));assert.ok(h.includes('href="https://example.com/"'));
});
