const origins = new Set(["https://webescapade.com","https://www.webescapade.com","https://mteleki-wq.github.io"]);
const AWARDS:Record<string,{url:string;permanent:string;casual:string;casualSkip:boolean;evening:RegExp;early:RegExp;eveningFrom:number;earlyTo:number}> = {
  MA000119:{url:"https://awards.fairwork.gov.au/MA000119.html",permanent:"B.1.1",casual:"B.1.3",casualSkip:true,
    evening:/Monday to Friday . 10\.00\s*pm to midnight 100% plus \$(\d+\.\d{2}) per hour or part of an hour/,
    early:/Monday to Friday . midnight to 6\.00\s*am 100% plus \$(\d+\.\d{2}) per hour or part of an hour/,
    eveningFrom:22,earlyTo:6},
  MA000009:{url:"https://awards.fairwork.gov.au/MA000009.html",permanent:"B.2.1",casual:"B.2.3",casualSkip:false,
    evening:/Monday to Friday\s*[\u2013\u2014-]\s*7\.00\s*pm to midnight 100% plus \$(\d+\.\d{2}) per hour or part of an hour/,
    early:/Monday to Friday\s*[\u2013\u2014-]\s*midnight to 7\.00\s*am 100% plus \$(\d+\.\d{2}) per hour or part of an hour/,
    eveningFrom:19,earlyTo:7}
};
const levels = ["Introductory level","Level 1","Level 2","Level 3","Level 4","Level 5","Level 6"];
const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const portalToken = /^[a-f0-9]{48}$/;
const isoDay = /^\d{4}-\d{2}-\d{2}$/;
const cleanHtml = (html:string) => html.replace(/<[^>]*>/g," ").replace(/&nbsp;|&#160;/gi," ").replace(/\s+/g," ").trim();
type Rates = {weekday:number;saturday:number;sunday:number;holiday:number};

function rateTable(html:string, label:string, casual:boolean, skip:boolean) {
  const section = html.indexOf("<span>"+label+"</span>");
  const start = html.indexOf("<table",section);
  const end = html.indexOf("</table>",start);
  if (section < 0 || start-section > 3500 || end <= start) throw Error("Award table section");
  const heading = cleanHtml(html.slice(section,start));
  if ((casual ? !/casual/i.test(heading) : !/full-time and part-time/i.test(heading)) || !/adult/i.test(heading) ||
      !heading.includes("ordinary and penalty rates")) throw Error("Award headings");
  const effective = heading.match(/\b(?:ppc|operative)\s+(\d{1,2})([A-Za-z]{3})(\d{2})(?:\]|\b)/);
  const month = effective ? months.indexOf(effective[2]) + 1 : 0;
  if (!effective || !month) throw Error("Award effective date");
  const effectiveFrom = "20"+effective[3]+"-"+String(month).padStart(2,"0")+"-"+effective[1].padStart(2,"0");
  const rows = [...html.slice(start,end).matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(row=>
    [...row[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map(c=>cleanHtml(c[1]))
  );
  const headers = rows[0] ?? [];
  const wide = casual && skip;
  if (!headers[1]?.startsWith("Ordinary hours") || headers[2] !== "Saturday" || !headers[3]?.startsWith("Sunday") ||
      headers[wide ? 5 : 4] !== "Public holiday") throw Error("Award columns");
  const rates: Record<string,Rates> = {};
  for (const [index,level] of levels.entries()) {
    const row = rows.find(r=>r[0]?.toLowerCase() === level.toLowerCase());
    if (!row) throw Error("Missing award classification");
    const cols = [1,2,wide && index>2 ? 4 : 3,wide ? 5 : 4].map(i=>row[i]);
    if (!cols.every(n=>/^\d{1,3}\.\d{2}$/.test(n) && Number(n) > 0)) throw Error("Invalid award rate");
    const [weekday,saturday,sunday,holiday] = cols.map(Number);
    rates[level] = {weekday,saturday,sunday,holiday};
  }
  return {rates,effectiveFrom};
}

function parseAward(html:string, code:string) {
  const award = AWARDS[code];
  const permanent = rateTable(html,award.permanent,false,award.casualSkip);
  const casual = rateTable(html,award.casual,true,award.casualSkip);
  const content = cleanHtml(html);
  const evening = content.match(award.evening);
  const early = content.match(award.early);
  if (!evening || !early || permanent.effectiveFrom !== casual.effectiveFrom) throw Error("Award hours or revision");
  return {award:code,source:award.url,effectiveFrom:permanent.effectiveFrom,
    permanent:permanent.rates,casual:casual.rates,evening_add:Number(evening[1]),early_add:Number(early[1]),
    evening_from:award.eveningFrom,early_to:award.earlyTo};
}

const awardCache = new Map<string,{data:ReturnType<typeof parseAward>;until:number}>();
async function awardRates(code:string) {
  const cached = awardCache.get(code);
  if (cached && cached.until>Date.now()) return cached.data;
  const response = await fetch(AWARDS[code].url,{signal:AbortSignal.timeout(9500)});
  if (!response.ok) throw Error("Award source unavailable");
  const html = await response.text();
  if (html.length>6000000) throw Error("Award document size");
  const data = parseAward(html,code);
  awardCache.set(code,{data,until:Date.now()+60*60*1000});
  return data;
}

function record(value:unknown):Record<string,unknown>|null {
  if (!value || Array.isArray(value) || typeof value !== "object") return null;
  return value as Record<string,unknown>;
}

async function readBody(request:Request) {
  const reader=request.body?.getReader();
  if(!reader) return null;
  const decoder=new TextDecoder();
  let length=0, text="";
  try {
    while(true) {
      const {done,value}=await reader.read();
      if(done) break;
      length+=value.byteLength;
      if(length>4096) {
        await reader.cancel();
        return null;
      }
      text+=decoder.decode(value,{stream:true});
    }
    return record(JSON.parse(text+decoder.decode()));
  } catch {
    return null;
  } finally { reader.releaseLock(); }
}

const serviceApi=(url:string,secret:string,fn:string,body:object) => fetch(url+"/rest/v1/rpc/"+fn,{
  method:"POST",headers:{"Content-Type":"application/json","apikey":secret,"Authorization":"Bearer "+secret},
  body:JSON.stringify(body),signal:AbortSignal.timeout(6500)
});

const reviewCounts = ["total","open","kitchen","floor","breakfast","lunch","dinner","other","noRate","unavailable","shortRest","overTarget"] as const;
function staffSummary(body:Record<string,unknown>) {
  const data = record(body.summary);
  if (!data) return null;
  const counts = {} as Record<typeof reviewCounts[number],number>;
  for(const key of reviewCounts) {
    const n = data[key];
    if(typeof n !== "number" || !Number.isInteger(n) || n<0 || n>5000) return null;
    counts[key]=n;
  }
  if(!counts.total || counts.open>counts.total || counts.kitchen+counts.floor!==counts.total ||
     counts.breakfast+counts.lunch+counts.dinner+counts.other!==counts.total) return null;
  return counts;
}

function reviewOptions(counts:NonNullable<ReturnType<typeof staffSummary>>) {
  const tips:Record<string,string> = {};
  if(counts.open) tips.cover="Fill the "+counts.open+" open positions first. Confirm the busiest services with bookings and sales by hour, then use suggested cover to find staff with the right role and availability.";
  if(counts.unavailable) tips.availability="Confirm availability for the "+counts.unavailable+" assignments flagged against staff availability. Agree any changes with the staff member before sharing the roster.";
  if(counts.shortRest) tips.rest="Review the "+counts.shortRest+" close-to-open alerts, check breaks and minimum time off under the applicable award, and move a handover where needed.";
  if(counts.overTarget) tips.target="Review "+counts.overTarget+" staff members above their planning hours target. Check contracted hours and overtime, then consider spreading suitable shifts across the available team.";
  if(counts.noRate) tips.rates="Verify rate profiles for the "+counts.noRate+" assigned shifts without a complete wage estimate. Check the actual duties, employment type and award before agreeing to the roster budget.";
  tips.trade="Use bookings, sales by service and actual clocked hours to decide where each kitchen and floor shift should start and finish. Review the quietest services separately.";
  tips.handover="Stagger start times so prep, the service handover and cleanup have cover. Confirm who is responsible for close and open rather than adding the same hours to every shift.";
  tips.actuals="Review scheduled versus clocked hours after the week. Investigate repeated late finishes or missed breaks before reducing the roster.";
  return tips;
}

Deno.serve(async request=>{
  const origin=request.headers.get("origin") ?? "";
  const headers=new Headers({"Content-Type":"application/json","Cache-Control":"no-store","Vary":"Origin"});
  const json=(body:object,status=200)=>new Response(JSON.stringify(body),{status,headers});
  if(!origins.has(origin)) return json({error:"Origin not allowed"},403);
  headers.set("Access-Control-Allow-Origin",origin);
  headers.set("Access-Control-Allow-Methods","POST, OPTIONS");
  headers.set("Access-Control-Allow-Headers","authorization,apikey,content-type");
  if(request.method==="OPTIONS") return new Response(null,{status:204,headers});
  if(request.method!=="POST") return json({error:"Method not allowed"},405);
  const body=await readBody(request);
  if(!body) return json({error:"Invalid request"},400);
  try {
    if(body.action==="rates") {
      const code=body.award===undefined?"MA000119":body.award;
      if(typeof code!=="string" || !Object.hasOwn(AWARDS,code)) return json({error:"Unknown award"},400);
      return json(await awardRates(code));
    }
    const url=Deno.env.get("SUPABASE_URL");
    const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if(!url || !serviceKey) return json({error:"Service unavailable"},503);
    if(body.action==="punch") {
      const {kiosk,badge,direction,requestId}=body;
      if(typeof kiosk!=="string" || !/^[a-f0-9]{64}$/.test(kiosk) ||
         typeof badge!=="string" || !/^[a-f0-9]{48}$/.test(badge) ||
         (direction!=="in" && direction!=="out") || typeof requestId!=="string" || !uuid.test(requestId)) return json({code:"invalid"},400);
      const result=await serviceApi(url,serviceKey,"rd_roster_punch",{kiosk_token:kiosk,badge_token:badge,direction,request_id:requestId});
      if(!result.ok) {
        console.error("Roster punch RPC failed",result.status);
        return json({error:"Clock service unavailable"},503);
      }
      const outcome=await result.json();
      return json(outcome,outcome.code==="invalid"?403:200);
    }
    if(body.action==="me" || body.action==="request" || body.action==="cancel") {
      const token=body.token;
      if(typeof token!=="string" || !portalToken.test(token)) return json({code:"invalid"},400);
      let fn="rd_roster_staff_view", args:Record<string,unknown>={portal_token:token};
      if(body.action==="cancel") {
        if(typeof body.id!=="string" || !uuid.test(body.id)) return json({code:"invalid"},400);
        fn="rd_roster_staff_cancel"; args={portal_token:token,request_id:body.id};
      }
      if(body.action==="request") {
        const {kind,shift,from,to,days,note}=body;
        if(!["time_off","swap","pickup","availability"].includes(kind as string) ||
           (shift!==undefined && (typeof shift!=="string" || !uuid.test(shift))) ||
           (from!==undefined && (typeof from!=="string" || !isoDay.test(from))) ||
           (to!==undefined && (typeof to!=="string" || !isoDay.test(to))) ||
           (days!==undefined && (!Array.isArray(days) || days.length>7 || !days.every(d=>Number.isInteger(d)&&d>=0&&d<=6))) ||
           (note!==undefined && (typeof note!=="string" || note.length>240))) return json({code:"invalid"},400);
        fn="rd_roster_staff_request";
        args={portal_token:token,request_kind:kind,target_shift:shift??null,from_date:from??null,to_date:to??null,
          wanted_days:days??null,message:note??""};
      }
      const result=await serviceApi(url,serviceKey,fn,args);
      if(!result.ok) {
        console.error("Roster staff RPC failed",fn,result.status);
        return json({error:"Staff service unavailable"},503);
      }
      const outcome=await result.json();
      return json(outcome,outcome.code==="invalid"?403:200);
    }
    if(body.action==="review") {
      const authorization=request.headers.get("authorization") ?? "";
      const anon=Deno.env.get("SUPABASE_ANON_KEY");
      if(!authorization.startsWith("Bearer ") || !anon) return json({error:"Manager sign-in required"},401);
      const user=await fetch(url+"/auth/v1/user",{headers:{Authorization:authorization,apikey:anon},signal:AbortSignal.timeout(5500)});
      if(!user.ok) return json({error:"Manager sign-in required"},401);
      const counts=staffSummary(body);
      if(!counts) return json({error:"Invalid roster summary"},400);
      const providerKey=Deno.env.get("ANTHROPIC_API_KEY");
      if(!providerKey) return json({error:"Review unavailable"},503);
      const claim=await serviceApi(url,serviceKey,"restaurant_feasibility_claim_ai",{});
      if(!claim.ok) return json({error:"Review unavailable"},503);
      if(await claim.json()!==true) return json({error:"Daily review limit reached"},429);
      const options=reviewOptions(counts);
      const result=await fetch("https://api.anthropic.com/v1/messages",{
        method:"POST",headers:{"content-type":"application/json","x-api-key":providerKey,"anthropic-version":"2023-06-01"},
        body:JSON.stringify({
          model:"claude-haiku-4-5-20251001",max_tokens:170,
          system:"Pick the three most useful practical roster checks. Prioritise uncovered shifts and verified alerts. Select exactly three distinct IDs. Send no prose.",
          tools:[{name:"pick_checks",description:"Rank fixes for this roster summary.",input_schema:{type:"object",properties:{ids:{type:"array",minItems:3,maxItems:3,items:{type:"string",enum:Object.keys(options)}}},required:["ids"],additionalProperties:false}}],
          tool_choice:{type:"tool",name:"pick_checks"},
          messages:[{role:"user",content:JSON.stringify({counts,options})}]
        }),
        signal:AbortSignal.timeout(22000)
      });
      if(!result.ok) return json({error:"Review unavailable"},502);
      const model=await result.json();
      const ids=model.content?.find((item:{type:string;name?:string})=>item.type==="tool_use"&&item.name==="pick_checks")?.input?.ids;
      if(!Array.isArray(ids) || ids.length!==3 || new Set(ids).size!==3 ||
         !ids.every(id=>typeof id==="string"&&Object.hasOwn(options,id))) return json({error:"Review unavailable"},502);
      return json({checks:ids.map(id=>options[id])});
    }
    return json({error:"Unknown action"},400);
  } catch {
    console.error("Roster service request failed");
    return json({error:"Service temporarily unavailable"},503);
  }
});
