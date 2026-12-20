"use strict";

const project = "https://tehxobdokbvqtwtgqzrh.supabase.co";
const publicKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRlaHhvYmRva2J2cXR3dGdxenJoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODIwOTA0MzEsImV4cCI6MjA5NzY2NjQzMX0.ofwrtvy7T4_uDP4hcWdO9roO2viWEmrplp8CCpFNupE";
const endpoint = project + "/functions/v1/restaurant-roster";
const $ = id => document.getElementById(id);
const dollars = new Intl.NumberFormat("en-AU",{style:"currency",currency:"AUD",minimumFractionDigits:2});
const hoursFormat = new Intl.NumberFormat("en-AU",{maximumFractionDigits:2});
const localFormats = new Map();
const dayNames = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
const deptNames = {kitchen:"Kitchen",floor:"Floor",both:"Kitchen & floor"};
const defaultRoles = ["Chef","Cook","Kitchen hand","Barista","Waitstaff","Supervisor"];
const rateIds = {weekday:"rateWeekday",saturday:"rateSaturday",sunday:"rateSunday",holiday:"rateHoliday",evening_add:"rateEvening",early_add:"rateEarly"};
const blankVenue = {venue_name:"Example café",time_zone:"Australia/Sydney",public_holidays:[],kiosk_hash:null};
const state = {db:null,user:null,venue:{...blankVenue},staff:[],shifts:[],entries:[],corrections:[],week:"",area:"all",view:"roster",generation:0};
let editedShift = null;
let editedStaff = null;
let editedTime = null;
let importedRate = null;

function element(tag,text,className) {
  const n=document.createElement(tag);
  if(text!==undefined)n.textContent=text;
  if(className)n.className=className;
  return n;
}

function action(label,callback,className="") {
  const button=element("button",label,className);
  button.type="button";
  button.addEventListener("click",callback);
  return button;
}

function notice(text="",error=false) {
  $("message").textContent=text;
  $("message").classList.toggle("error",error);
  $("message").hidden=!text;
}

function showError(error) {
  const messages={
    "23P01":"This person already has an overlapping shift.",
    "23505":"A record for this shift already exists. Refresh the timesheet.",
    "23503":"This shift is linked to a time record and cannot be removed or reassigned."
  };
  return messages[error?.code] || error?.message || "The request did not complete.";
}

function demand(ok,message) {
  if(!ok)throw new Error(message);
}

function secureHex(bytes) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)),b=>b.toString(16).padStart(2,"0")).join("");
}

async function tokenHash(secret) {
  const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(secret)));
  return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
}

function ensure(result) {
  if(result.error)throw result.error;
  return result.data;
}

function getParts(value,zone=state.venue.time_zone) {
  if(!localFormats.has(zone)){
    localFormats.set(zone,new Intl.DateTimeFormat("en-CA",{
      timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"
    }));
  }
  const parts=Object.fromEntries(localFormats.get(zone).formatToParts(new Date(value)).map(p=>[p.type,p.value]));
  return {date:parts.year+"-"+parts.month+"-"+parts.day,time:parts.hour+":"+parts.minute,hour:Number(parts.hour)};
}

function fromLocal(day,time,zone=state.venue.time_zone) {
  demand(/^\d{4}-\d{2}-\d{2}$/.test(day+"") && /^\d{2}:\d{2}$/.test(time+""),"Enter a date and time.");
  const stamp=Date.parse(day+"T"+time+":00Z");
  demand(Number.isFinite(stamp),"Enter a valid date and time.");
  const options=new Set();
  for(const distance of [-86400000,0,86400000]){
    const probe=stamp+distance, here=getParts(probe,zone);
    const offset=Date.parse(here.date+"T"+here.time+":00Z")-probe;
    const candidate=stamp-offset, local=getParts(candidate,zone);
    if(local.date===day && local.time===time)options.add(candidate);
  }
  demand(options.size===1,"Choose a time outside the daylight-saving clock change.");
  return new Date([...options][0]).toISOString();
}

function offsetDay(day,delta) {
  const date=new Date(day+"T00:00:00Z");
  date.setUTCDate(date.getUTCDate()+delta);
  return date.toISOString().slice(0,10);
}
const weekday=day=>new Date(day+"T00:00:00Z").getUTCDay();
const monday=day=>offsetDay(day,-(weekday(day)+6)%7);
const dateText=(day,settings)=>new Intl.DateTimeFormat("en-AU",{timeZone:"UTC",...settings}).format(new Date(day+"T00:00:00Z"));
const hours=total=>hoursFormat.format(total)+" h";
const qty=(shift)=>Math.max(0,(Date.parse(shift.end_at)-Date.parse(shift.start_at))/3600000-Number(shift.break_minutes)/60);
const words=s=>String(s??"").trim().toLowerCase();

function money(value) {
  return value===null || value===undefined ? "—" : dollars.format(value);
}

function row(values) {
  const tr=element("tr");
  values.forEach((value,i)=>{
    const cell=element(i===0?"th":"td");
    if(i===0)cell.scope="row";
    if(value instanceof Node)cell.append(value);
    else cell.textContent=value;
    tr.append(cell);
  });
  return tr;
}

async function api(body,manager=false) {
  const token=manager ? ensure(await state.db.auth.getSession()).session?.access_token : publicKey;
  demand(token,"Sign in as a manager to continue.");
  const response=await fetch(endpoint,{
    method:"POST",headers:{"Content-Type":"application/json",apikey:publicKey,Authorization:"Bearer "+token},
    body:JSON.stringify(body),signal:AbortSignal.timeout(31000)
  });
  const data=await response.json();
  if(!response.ok && !data.code)throw new Error(data.error || "The service is temporarily unavailable.");
  return data;
}

function listing(staffId) {
  return state.staff.find(staff=>staff.id===staffId);
}

function getWeek() {
  const end=offsetDay(state.week,7);
  return state.shifts.filter(shift=>{
    const date=getParts(shift.start_at).date;
    return date>=state.week && date<end;
  });
}

function setWeek(day) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day+"T00:00:00Z")))return;
  state.week=monday(day);
  $("suggestions").replaceChildren();
  $("aiChecks").replaceChildren();
  $("assistStatus").textContent="";
  if(state.user)refresh().catch(error=>notice(showError(error),true));
  else {
    const sample=monday(getParts(Date.now()).date);
    state.shifts=state.demoShifts.filter(shift=>sample===state.week||getParts(shift.start_at).date>=offsetDay(state.week,-1)&&getParts(shift.start_at).date<=offsetDay(state.week,7));
    render();
  }
}

function withinArea(staff,department) {
  return staff.area==="both"||staff.area===department;
}

function allowedDays(staff,shift) {
  const start=getParts(shift.start_at).date;
  const end=getParts(Date.parse(shift.end_at)-1000).date;
  return staff.available_days.includes(weekday(start))&&staff.available_days.includes(weekday(end));
}

function conflicts(id,shift,shifts=state.shifts,rest=0) {
  const start=Date.parse(shift.start_at),end=Date.parse(shift.end_at),gap=rest*3600000;
  return shifts.some(other=>other.id!==shift.id && other.staff_id===id &&
    Date.parse(other.end_at)+gap>start && Date.parse(other.start_at)-gap<end);
}

function plannedFor(staffId,shifts=getWeek()) {
  return shifts.reduce((sum,shift)=>sum+(shift.staff_id===staffId?qty(shift):0),0);
}

function wageEstimate(staff,shift) {
  if(!staff)return {cost_estimate:null,cost_note:"Open shift"};
  const from=Date.parse(shift.start_at),to=Date.parse(shift.end_at);
  const breakFrom=shift.break_start?Date.parse(shift.break_start):0;
  const breakTo=breakFrom+shift.break_minutes*60000;
  const dates=state.venue.public_holidays||[];
  let wageCentMilliseconds=0, supplementCents=0;
  const supplements=new Map();
  for(let at=from;at<to;at+=60000){
    if(shift.break_minutes&&at>=breakFrom&&at<breakTo)continue;
    const local=getParts(at);
    if(staff.effective_from&&local.date<staff.effective_from)return {cost_estimate:null,cost_note:"Rate begins after this shift"};
    const day=weekday(local.date);
    const band=dates.includes(local.date)?"holiday":day===0?"sunday":day===6?"saturday":"weekday";
    if(staff[band]===null || staff[band]===undefined || !(Number(staff[band])>0))return {cost_estimate:null,cost_note:"Missing "+band+" hourly rate"};
    const milliseconds=Math.min(60000,to-at);
    wageCentMilliseconds+=Math.round(Number(staff[band])*100)*milliseconds;
    if(band==="weekday" && (local.hour>=22||local.hour<6)){
      const option=local.hour>=22?"evening_add":"early_add";
      if(staff[option]===null || staff[option]===undefined)return {cost_estimate:null,cost_note:"Verify the weekday late-hours rate"};
      const key=local.date+option;
      const previous=supplements.get(key)||[0,Math.round(Number(staff[option])*100)];
      previous[0]+=milliseconds;
      supplements.set(key,previous);
    }
  }
  for(const [milliseconds,cents] of supplements.values())supplementCents+=Math.ceil(milliseconds/3600000)*cents;
  const extraCents=Math.round(Number(shift.extra_estimate||0)*100);
  return {cost_estimate:(Math.round(wageCentMilliseconds/3600000)+supplementCents+extraCents)/100,
    cost_note:staff.rate_source==="ma000119"?"MA000119 adult ordinary rate snapshot":"Entered ordinary rate snapshot"};
}

function seedDemo() {
  state.venue={...blankVenue,public_holidays:[]};
  const people=[
    ["Alex Chen","Chef","kitchen","full-time",33,41.25,49.5,74.25,38],
    ["Mia Patel","Chef","kitchen","part-time",32,40,48,72,24],
    ["Sam Taylor","Kitchen hand","kitchen","casual",34,40.8,40.8,68,30],
    ["Jamie Lee","Barista","floor","part-time",30,37.5,45,67.5,32],
    ["Erin Brown","Barista","floor","casual",35,42,42,70,28],
    ["Riley Nguyen","Waitstaff","floor","casual",35,42,42,70,28]
  ];
  state.staff=people.map(([name,job,area,employment,weekdayRate,saturday,sunday,holiday,weekly_hours],idx)=>({
    id:"demo-staff-"+idx,display_name:name,job,area,employment,award:"Example rates",classification:"",
    available_days:idx===1?[2,3,4,5,6,0]:[1,2,3,4,5,6,0],weekly_hours,weekday:weekdayRate,saturday,sunday,holiday,
    evening_add:3,early_add:4.5,rate_source:"manual",effective_from:null,active:true,badge_hash:null
  }));
  const week=monday(getParts(Date.now()).date);
  const schedule=[
    [0,0,"Breakfast","08:00","13:00"],[0,3,"Breakfast","07:00","12:00"],[0,5,"Lunch","12:00","16:00"],
    [1,1,"Lunch","10:30","15:30"],[1,4,"Breakfast","07:00","12:00"],[1,2,"Lunch","11:30","15:30"],
    [2,0,"Breakfast","07:30","12:30"],[2,3,"Lunch","10:30","15:30"],[2,5,"Dinner","17:00","21:30"],
    [3,1,"Dinner","16:00","22:00"],[3,5,"Dinner","17:00","22:00"],[3,null,"Breakfast","07:00","12:00","floor","Barista"],
    [4,0,"Dinner","16:00","22:30"],[4,2,"Dinner","17:00","22:30"],[4,4,"Breakfast","07:00","12:00"],[4,5,"Dinner","17:30","22:30"],
    [5,1,"Lunch","10:00","16:00"],[5,3,"Breakfast","07:00","12:30"],[5,null,"Dinner","16:30","22:15","kitchen","Chef"],
    [6,0,"Lunch","09:00","15:00"],[6,4,"Breakfast","07:00","12:00"],[6,5,"Lunch","11:00","16:00"]
  ];
  state.shifts=schedule.map(([day,idx,service,start,end,area,job],i)=>{
    const staff=state.staff[idx],date=offsetDay(week,day);
    const item={id:"demo-shift-"+i,staff_id:staff?.id||null,department:staff?.area||area,job:staff?.job||job,service,
      start_at:fromLocal(date,start),end_at:fromLocal(date,end),break_minutes:0,break_start:null,extra_estimate:0};
    return {...item,...wageEstimate(staff,item)};
  });
  state.demoShifts=state.shifts;
  const first=state.shifts[0];
  state.entries=[{id:"demo-entry-1",shift_id:first.id,staff_id:first.staff_id,clock_in:first.start_at,clock_out:first.end_at,source:"scan"}];
  state.corrections=[];
  state.week=week;
}

async function listRelated(table,column,ids) {
  const chunks=[];
  for(let i=0;i<ids.length;i+=75)chunks.push(ids.slice(i,i+75));
  const results=await Promise.all(chunks.map(ids=>state.db.from(table).select("*").eq("owner_id",state.user.id).in(column,ids)));
  return results.flatMap(ensure);
}

async function refresh() {
  if(!state.user){render();return;}
  const user=state.user.id, startingWeek=state.week, call=++state.generation, db=state.db;
  const results=await Promise.all([
    db.from("rd_roster_workspaces").select("*").eq("owner_id",user).single(),
    db.from("rd_roster_staff").select("*").eq("owner_id",user).order("display_name")
  ]);
  const [venue,staff]=results.map(ensure);
  const from=fromLocal(offsetDay(startingWeek,-1),"00:00",venue.time_zone);
  const to=fromLocal(offsetDay(startingWeek,8),"00:00",venue.time_zone);
  const shifts=ensure(await db.from("rd_roster_shifts").select("*").eq("owner_id",user)
    .gte("start_at",from).lt("start_at",to).order("start_at"));
  if(call!==state.generation||state.user?.id!==user)return;
  const entries=await listRelated("rd_roster_time_entries","shift_id",shifts.map(s=>s.id));
  if(call!==state.generation||state.user?.id!==user)return;
  const corrections=await listRelated("rd_roster_time_corrections","entry_id",entries.map(e=>e.id));
  if(call!==state.generation||state.user?.id!==user)return;
  Object.assign(state,{venue,staff,shifts,entries,corrections});
  render();
}

async function persist(table,value) {
  const {id,...data}=value;
  if(state.user){
    const query=state.db.from(table);
    const result=id ? query.update(data).eq("owner_id",state.user.id).eq("id",id) :
      query.insert({...data,owner_id:state.user.id});
    return ensure(await result.select().single());
  }
  const key={rd_roster_staff:"staff",rd_roster_shifts:"demoShifts",rd_roster_time_entries:"entries",rd_roster_time_corrections:"corrections"}[table];
  const current=state[key];
  const record={...data,id:id||crypto.randomUUID(),created_at:new Date().toISOString()};
  if(id){
    const at=current.findIndex(v=>v.id===id);
    demand(at>=0,"The example record no longer exists.");
    current[at]={...current[at],...record};
  }else current.push(record);
  if(table==="rd_roster_shifts")state.shifts=state.demoShifts;
  return record;
}

function setView(view) {
  state.view=view;
  const panels={roster:"rosterPage",staff:"staffPage",times:"timesPage",station:"stationPage"};
  for(const [key,id] of Object.entries(panels))$(id).hidden=key!==view;
  for(const button of document.querySelectorAll("[data-view]"))button.setAttribute("aria-current",String(button.dataset.view===view));
  notice();
  render();
}

function render() {
  $("accountState").textContent=state.user?state.venue.venue_name:"Example roster";
  $("authButton").textContent=state.user?"Sign out":"Manager sign-in";
  $("venueButton").hidden=!state.user;
  $("weekZone").textContent=state.venue.time_zone.replace("_"," ");
  if(state.view==="roster")renderRoster();
  if(state.view==="staff")renderStaff();
  if(state.view==="times")renderTimes();
  if(state.view==="station")renderStation();
}

function weekLabel() {
  const end=offsetDay(state.week,6);
  const format={day:"numeric",month:"short"};
  return dateText(state.week,format)+" – "+dateText(end,{...format,year:"numeric"});
}

function shiftAlert(shift) {
  const staff=listing(shift.staff_id);
  if(!staff)return "";
  if(!staff.active||!allowedDays(staff,shift))return "Check availability";
  if(conflicts(staff.id,shift,state.shifts,10))return "Check rest between shifts";
  return "";
}

function renderRoster() {
  $("weekHeading").textContent=weekLabel();
  $("weekPicker").value=state.week;
  const shifts=getWeek().filter(shift=>state.area==="all"||shift.department===state.area);
  $("shiftCount").textContent=shifts.length;
  $("openCount").textContent=shifts.filter(shift=>!shift.staff_id).length;
  $("hoursCount").textContent=hours(shifts.reduce((total,shift)=>total+qty(shift),0));
  const priced=shifts.filter(shift=>shift.cost_estimate!==null&&shift.cost_estimate!==undefined);
  const missing=shifts.filter(shift=>shift.staff_id&&!priced.includes(shift)).length;
  $("wageCount").textContent=priced.length?money(priced.reduce((total,s)=>total+Number(s.cost_estimate),0)):"—";
  $("estimateNote").textContent=missing?missing+(missing===1?" assigned shift needs":" assigned shifts need")+" a rate check.":"Cost shows priced shifts only.";
  const columns=[];
  for(let i=0;i<7;i++){
    const date=offsetDay(state.week,i),day=element("section",undefined,"day");
    const head=element("div",undefined,"day-head");
    const title=element("div");
    title.append(element("strong",dayNames[weekday(date)]));
    const time=element("time",dateText(date,{day:"numeric",month:"short"}));
    time.dateTime=date;
    title.append(time);
    const add=action("+",()=>openShift(null,date),"small");
    add.setAttribute("aria-label","Add shift for "+dayNames[weekday(date)]+" "+time.textContent);
    head.append(title,add);
    const cards=element("div",undefined,"cards");
    const scheduled=shifts.filter(shift=>getParts(shift.start_at).date===date).sort((a,b)=>Date.parse(a.start_at)-Date.parse(b.start_at));
    for(const shift of scheduled){
      const employee=listing(shift.staff_id),operator=action("",()=>openShift(shift),"shift "+shift.department+(employee?"":" open"));
      const start=getParts(shift.start_at),end=getParts(shift.end_at);
      operator.append(element("strong",shift.service+" · "+shift.job),
        element("span",start.time+"–"+end.time+(start.date!==end.date?" +1 day":"")+" · "+deptNames[shift.department]),
        element("span",employee?.display_name||"Open shift"));
      if(shift.cost_estimate!==null&&shift.cost_estimate!==undefined)operator.append(element("span",money(shift.cost_estimate),"money"));
      const alert=shiftAlert(shift);
      if(alert)operator.append(element("span",alert,"alert"));
      cards.append(operator);
    }
    if(!scheduled.length)cards.append(element("p","No shifts","empty"));
    day.append(head,cards);
    columns.push(day);
  }
  $("board").replaceChildren(...columns);
}

function renderStaff() {
  $("staffRows").replaceChildren(...state.staff.map(staff=>{
    const buttons=element("div",undefined,"actions");
    buttons.append(action("Edit",()=>openStaff(staff),"small"));
    if(staff.active)buttons.append(action(state.user?(staff.badge_hash?"Replace QR":"Issue QR"):"Demo QR",()=>issueBadge(staff),"small"));
    return row([
      staff.display_name+(staff.active?"":" (inactive)"),deptNames[staff.area],
      staff.employment,money(staff.weekday),
      staff.rate_source==="ma000119"?"Fair Work · "+staff.classification:
        (staff.award||"Manual entry")+(staff.classification?" · "+staff.classification:""),buttons
    ]);
  }));
  if(!state.staff.length)$("staffRows").append(row(["No staff added yet.","","","","",""]));
}

function openShift(shift=null,day=state.week) {
  editedShift=shift;
  $("shiftTitle").textContent=shift?"Edit shift":"Add shift";
  const start=shift?getParts(shift.start_at):null;
  $("shiftDate").value=start?.date||day;
  $("shiftStart").value=start?.time||"07:00";
  $("shiftEnd").value=shift?getParts(shift.end_at).time:"12:00";
  $("shiftService").value=shift?.service||"Breakfast";
  $("shiftArea").value=shift?.department||(state.area==="all"?"kitchen":state.area);
  $("shiftJob").value=shift?.job||"";
  $("shiftBreak").value=shift?.break_minutes||0;
  $("shiftBreakStart").value=shift?.break_start?getParts(shift.break_start).time:"";
  $("shiftExtra").value=shift?.extra_estimate||0;
  fillStaffChoices(shift?.staff_id);
  const locked=shift&&state.entries.some(record=>record.shift_id===shift.id);
  $("shiftStatus").textContent=locked?"Clock times exist for this shift. Use Timesheets to record a correction.":"";
  $("saveShift").hidden=Boolean(locked);
  $("deleteShift").hidden=!shift||Boolean(locked);
  previewCost();
  $("shiftDialog").showModal();
}

function fillStaffChoices(selected=$("shiftStaff").value) {
  const department=$("shiftArea").value;
  const compatible=state.staff.filter(staff=>staff.id===selected||(staff.active&&withinArea(staff,department)));
  $("shiftStaff").replaceChildren(new Option("Leave open",""),...compatible.map(staff=>
    new Option(staff.display_name+" · "+staff.job+(staff.active?"":" (inactive)"),staff.id)));
  $("shiftStaff").value=compatible.some(staff=>staff.id===selected)?selected:"";
}

function shiftInput() {
  const day=$("shiftDate").value,start=$("shiftStart").value,end=$("shiftEnd").value;
  const breakTime=$("shiftBreakStart").value,breakMinutes=Number($("shiftBreak").value);
  demand(start!==end,"Start and finish must be different times.");
  const endDay=end<start?offsetDay(day,1):day;
  const startAt=fromLocal(day,start),endAt=fromLocal(endDay,end);
  demand(Date.parse(endAt)>Date.parse(startAt),"Finish must be after the start.");
  const breakAt=breakMinutes?fromLocal(breakTime<start?offsetDay(day,1):day,breakTime):null;
  if(breakMinutes)demand(Date.parse(breakAt)>=Date.parse(startAt)&&Date.parse(breakAt)+breakMinutes*60000<=Date.parse(endAt)&&
    breakMinutes*60000<Date.parse(endAt)-Date.parse(startAt),"Put the unpaid break within the shift.");
  return {id:editedShift?.id,department:$("shiftArea").value,service:$("shiftService").value.trim(),job:$("shiftJob").value.trim(),
    start_at:startAt,end_at:endAt,break_minutes:breakMinutes,break_start:breakAt,
    staff_id:$("shiftStaff").value||null,extra_estimate:Number($("shiftExtra").value||0)};
}

function previewCost() {
  try {
    const shift=shiftInput();
    const estimate=wageEstimate(listing(shift.staff_id),shift);
    $("shiftCost").textContent=hours(qty(shift))+" paid planned · "+(estimate.cost_estimate===null?estimate.cost_note:money(estimate.cost_estimate)+" estimated wages");
  }catch{
    $("shiftCost").textContent="Enter start, finish and any unpaid break to estimate the shift.";
  }
}

async function saveShift(shift) {
  demand(shift.job&&shift.service,"Enter a position and service.");
  const staff=listing(shift.staff_id);
  if(shift.staff_id){
    demand(staff?.active&&withinArea(staff,shift.department),"Select an active team member for this department.");
    demand(!conflicts(staff.id,shift),"This person already has an overlapping shift.");
  }
  const result=await persist("rd_roster_shifts",{...shift,...wageEstimate(staff,shift)});
  await refresh();
  $("suggestions").replaceChildren();
  $("aiChecks").replaceChildren();
  $("assistStatus").textContent="";
  if(staff&&!allowedDays(staff,result))notice("Shift saved. Confirm the staff member’s availability before sharing it.");
  else notice(state.user?"Shift saved.":"Example shift saved for this session.");
}

function openStaff(staff=null) {
  editedStaff=staff;
  importedRate=staff?.rate_source==="ma000119"?{effectiveFrom:staff.effective_from}:null;
  $("staffTitle").textContent=staff?"Edit staff":"Add staff";
  $("staffName").value=staff?.display_name||"";
  $("staffJob").value=staff?.job||"";
  $("staffArea").value=staff?.area||"kitchen";
  $("staffEmployment").value=staff?.employment||"casual";
  $("staffHours").value=staff?.weekly_hours||38;
  $("staffAward").value=staff?.award||"";
  $("staffClass").value=staff?.classification||"";
  $("awardLevel").value=staff?.award==="MA000119"?staff.classification:"";
  $("staffActive").value=staff?.active===false?"no":"yes";
  $("rateEffective").value=staff?.effective_from||"";
  for(const [key,id] of Object.entries(rateIds))$(id).value=staff?.[key]??"";
  const selected=staff?.available_days||[0,1,2,3,4,5,6];
  $("staffDays").replaceChildren(...[1,2,3,4,5,6,0].map(day=>{
    const label=element("label"),check=element("input");
    check.type="checkbox";
    check.value=String(day);
    check.checked=selected.includes(day);
    label.append(check,dayNames[day]);
    return label;
  }));
  $("staffRates").open=!staff||Boolean(staff.weekday);
  $("rateStatus").textContent=importedRate?"Fair Work adult rate snapshot saved for this staff member.":rateHelp;
  $("staffStatus").textContent="";
  $("staffDialog").showModal();
}

const rateHelp="Verify award coverage and level before importing. The import uses adult rates and includes casual loading where applicable.";

function resetImportedRate() {
  if(!importedRate)return;
  for(const id of Object.values(rateIds))$(id).value="";
  $("rateEffective").value="";
  importedRate=null;
  $("rateStatus").textContent="Employment or classification changed. Import again or enter verified rates.";
}

async function importRates() {
  const level=$("awardLevel").value,employment=$("staffEmployment").value;
  if(!level){
    $("rateStatus").textContent="Choose the verified adult classification first.";
    return;
  }
  const control=$("importRates");
  control.disabled=true;
  $("rateStatus").textContent="Loading Schedule B from Fair Work…";
  try {
    const data=await api({action:"rates"});
    const table=employment==="casual"?data.casual:data.permanent;
    const rates=table?.[level];
    demand(rates&&data.award==="MA000119","The selected rate could not be verified.");
    if(!$("staffDialog").open||level!==$("awardLevel").value||employment!==$("staffEmployment").value)return;
    for(const [key,id] of Object.entries(rateIds))$(id).value=rates[key]??data[key]??"";
    $("staffAward").value=data.award;
    $("staffClass").value=level;
    $("rateEffective").value=data.effectiveFrom;
    importedRate={effectiveFrom:data.effectiveFrom};
    $("rateStatus").textContent="Imported Schedule B adult rates and Table 8 late-hour amounts. Check the first full pay period on or after "+
      dateText(data.effectiveFrom,{day:"numeric",month:"long",year:"numeric"})+".";
  }catch{
    $("rateStatus").textContent="Fair Work rates could not be verified just now. Check Pay and Conditions and enter your verified rates.";
  }finally{control.disabled=false;}
}

async function saveStaff() {
  const values={
    id:editedStaff?.id,display_name:$("staffName").value.trim(),job:$("staffJob").value.trim(),area:$("staffArea").value,
    employment:$("staffEmployment").value,weekly_hours:Number($("staffHours").value),active:$("staffActive").value==="yes",
    award:$("staffAward").value.trim(),classification:$("staffClass").value.trim(),
    available_days:[...$("staffDays").querySelectorAll("input:checked")].map(input=>Number(input.value)),
    effective_from:$("rateEffective").value||null, rate_source:importedRate?"ma000119":"manual"
  };
  demand(values.display_name&&values.job,"Enter the staff name and position.");
  if(importedRate)demand(values.effective_from&&values.effective_from>=importedRate.effectiveFrom,
    "Set the rate start on or after the effective date shown by Fair Work.");
  for(const [key,id] of Object.entries(rateIds))values[key]=$(id).value===""?null:Number($(id).value);
  await persist("rd_roster_staff",values);
  await refresh();
  notice(state.user?"Staff profile saved. Saved roster estimates can be refreshed by reopening and saving a future shift.":"Example staff profile saved for this session.");
}

function entryFor(shift) {
  return state.entries.find(e=>e.shift_id===shift.id);
}

function revisionsFor(entry) {
  return entry?state.corrections.filter(c=>c.entry_id===entry.id)
    .sort((a,b)=>b.created_at.localeCompare(a.created_at)||b.id.localeCompare(a.id)):[];
}

function actualTime(entry) {
  const latest=revisionsFor(entry)[0];
  return {in:latest?.corrected_in||entry?.clock_in,out:latest?.corrected_out||entry?.clock_out,
    breakMinutes:latest?.unpaid_minutes??null,reason:latest?.reason||entry?.manual_reason||""};
}

function timeDisplay(value) {
  if(!value)return "—";
  const p=getParts(value);
  return dateText(p.date,{day:"numeric",month:"short"})+" "+p.time;
}

function renderTimes() {
  $("timesHeading").textContent="Timesheets · "+weekLabel();
  const shifts=getWeek().filter(shift=>shift.staff_id).sort((a,b)=>Date.parse(a.start_at)-Date.parse(b.start_at));
  $("timesRows").replaceChildren(...shifts.map(shift=>{
    const entry=entryFor(shift),actual=actualTime(entry);
    const duration=actual.out?hours((Date.parse(actual.out)-Date.parse(actual.in))/3600000-(actual.breakMinutes||0)/60):"—";
    const staff=listing(shift.staff_id);
    let control;
    if(entry&&!entry.clock_out)control=element("span","Clocked in","flag");
    else if(entry)control=action("Review time",()=>openTime(shift,entry),"small");
    else if(Date.parse(shift.start_at)<=Date.now())control=action("Record missing time",()=>openTime(shift,null),"small");
    else control=element("span","Scheduled","hint");
    return row([
      (staff?.display_name||"Staff")+" · "+shift.service+" · "+timeDisplay(shift.start_at),
      timeDisplay(actual.in),timeDisplay(actual.out),actual.breakMinutes===null?"—":actual.breakMinutes+" min",duration,control
    ]);
  }));
  if(!shifts.length)$("timesRows").append(row(["No assigned shifts this week.","","","","",""]));
}

function dateTimeValue(at) {
  const local=getParts(at);
  return local.date+"T"+local.time;
}

function openTime(shift,entry) {
  editedTime={shift,entry};
  const actual=actualTime(entry);
  $("timeTitle").textContent=entry?"Review recorded time":"Record missing time";
  $("timeIn").value=dateTimeValue(actual.in||shift.start_at);
  $("timeOut").value=dateTimeValue(actual.out||shift.end_at);
  $("timeBreak").value=actual.breakMinutes??0;
  $("timeReason").value="";
  $("timeStatus").textContent="";
  const revisions=revisionsFor(entry);
  $("timeAudit").textContent=entry
    ? "Original "+entry.source+" entry "+timeDisplay(entry.clock_in)+" to "+timeDisplay(entry.clock_out)+
      (entry.manual_reason?" · "+entry.manual_reason:"")+
      (revisions.length?" · Previous corrections: "+revisions.map(c=>timeDisplay(c.created_at)+" — "+c.reason).join("; "):".")
    : "Enter the actual times. Give a reason for the missing clock record.";
  $("timeDialog").showModal();
}

function parseLocalValue(id,previous) {
  const value=$(id).value;
  if(previous&&dateTimeValue(previous)===value)return previous;
  const [date,time]=value.split("T");
  return fromLocal(date,time);
}

async function saveTime() {
  const original=editedTime.entry,previous=actualTime(original);
  const clockIn=parseLocalValue("timeIn",previous.in),clockOut=parseLocalValue("timeOut",previous.out);
  const minutes=Number($("timeBreak").value),reason=$("timeReason").value.trim();
  demand(reason.length>=4,"Enter a reason for the entry or correction.");
  demand(Date.parse(clockIn)+minutes*60000<Date.parse(clockOut),"Clock-out must be after clock-in and the unpaid break.");
  if(state.user){
    ensure(await state.db.rpc("rd_roster_save_time",{
      target_shift:editedTime.shift.id,recorded_in:clockIn,recorded_out:clockOut,unpaid:minutes,explanation:reason
    }));
  }else{
    const entry=original||await persist("rd_roster_time_entries",{shift_id:editedTime.shift.id,staff_id:editedTime.shift.staff_id,
      clock_in:clockIn,clock_out:clockOut,source:"manual",manual_reason:reason});
    await persist("rd_roster_time_corrections",{entry_id:entry.id,corrected_in:clockIn,corrected_out:clockOut,unpaid_minutes:minutes,reason});
  }
  await refresh();
  notice(state.user?"Time saved with its reason.":"Example time saved for this session.");
}

function safeCsv(value) {
  const text=String(value??"");
  return '"'+(/^[\s]*[=+\-@\t\r\n]/.test(text)?"'":"")+text.replaceAll('"','""')+'"';
}

function exportTimes() {
  const shifts=getWeek().filter(s=>s.staff_id);
  if(!shifts.length){notice("There are no assigned shifts in this week to export.");return;}
  const lines=[["Staff","Department","Position","Service","Scheduled start (local)","Scheduled finish (local)",
    "Original in (UTC)","Original out (UTC)","Effective in (UTC)","Effective out (UTC)","Effective in (local)","Effective out (local)",
    "Unpaid minutes","Hours","Source","Latest reason"]];
  for(const s of shifts){
    const entry=entryFor(s),actual=actualTime(entry);
    const recorded=actual.out?((Date.parse(actual.out)-Date.parse(actual.in))/3600000-(actual.breakMinutes||0)/60).toFixed(2):"";
    lines.push([listing(s.staff_id)?.display_name,deptNames[s.department],s.job,s.service,dateTimeValue(s.start_at),dateTimeValue(s.end_at),
      entry?.clock_in,entry?.clock_out,actual.in,actual.out,actual.in?dateTimeValue(actual.in):"",actual.out?dateTimeValue(actual.out):"",
      actual.breakMinutes,recorded,entry?.source,actual.reason]);
  }
  const data=new Blob(["\ufeff"+lines.map(values=>values.map(safeCsv).join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"});
  const url=URL.createObjectURL(data),link=element("a");
  link.href=url;
  link.download="restaurant-timesheets-"+state.week+".csv";
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function summaryCounts() {
  const shifts=getWeek();
  const counts={total:shifts.length,open:0,kitchen:0,floor:0,breakfast:0,lunch:0,dinner:0,other:0,noRate:0,unavailable:0,shortRest:0,overTarget:0};
  for(const shift of shifts){
    counts[shift.department]++;
    const service=words(shift.service);
    counts[["breakfast","lunch","dinner"].includes(service)?service:"other"]++;
    if(!shift.staff_id){counts.open++;continue;}
    const person=listing(shift.staff_id);
    if(shift.cost_estimate===null)counts.noRate++;
    if(person&&(!person.active||!allowedDays(person,shift)))counts.unavailable++;
    if(conflicts(shift.staff_id,shift,state.shifts,10))counts.shortRest++;
  }
  counts.overTarget=state.staff.filter(s=>plannedFor(s.id,shifts)>Number(s.weekly_hours)).length;
  return counts;
}

function suggestCover() {
  const simulated=state.shifts.map(s=>({...s}));
  const rows=[];
  const open=getWeek().filter(s=>!s.staff_id).sort((a,b)=>Date.parse(a.start_at)-Date.parse(b.start_at));
  const weekStart=state.week,weekEnd=offsetDay(weekStart,7);
  const hoursFor=(id)=>plannedFor(id,simulated.filter(item=>{
    const date=getParts(item.start_at).date;
    return date>=weekStart&&date<weekEnd;
  }));
  for(const shift of open){
    const candidates=state.staff.filter(p=>p.active&&withinArea(p,shift.department)&&words(p.job)===words(shift.job)&&allowedDays(p,shift)&&
      !conflicts(p.id,shift,simulated,10)&&hoursFor(p.id)+qty(shift)<=Number(p.weekly_hours));
    candidates.sort((a,b)=>hoursFor(a.id)/Number(a.weekly_hours)-hoursFor(b.id)/Number(b.weekly_hours)||a.display_name.localeCompare(b.display_name));
    const selected=candidates[0], item=element("li");
    const label=shift.service+" · "+shift.job+" · "+timeDisplay(shift.start_at);
    item.append(element("strong",label),element("p",selected?"Suggested "+selected.display_name+". Fits availability, role and planned hours.":"No match in the current availability and planning limits.","hint"));
    if(selected){
      simulated.find(s=>s.id===shift.id).staff_id=selected.id;
      item.append(action("Assign "+selected.display_name,async event=>{
        const button=event.currentTarget;
        button.disabled=true;
        try{await saveShift({...shift,staff_id:selected.id});suggestCover();}
        catch(error){notice(showError(error),true);button.disabled=false;}
      },"small"));
    }
    rows.push(item);
  }
  $("suggestions").replaceChildren(...rows);
  $("assistStatus").textContent=rows.length?"Review suggested cover before assigning. The assistant uses a 10-hour planning buffer.":"All shifts have an assignment for this week.";
}

async function reviewRoster() {
  if(!state.user){
    $("assistStatus").textContent="Sign in to run an AI review. Suggested cover works here in the example roster.";
    return;
  }
  const summary=summaryCounts();
  if(!summary.total){$("assistStatus").textContent="Add a shift to this week first.";return;}
  const week=state.week,account=state.user.id;
  $("aiButton").disabled=true;
  $("aiChecks").replaceChildren();
  $("assistStatus").textContent="Reviewing staffing totals and alerts…";
  try{
    const result=await api({action:"review",summary},true);
    if(state.week!==week||state.user?.id!==account)return;
    $("aiChecks").replaceChildren(...result.checks.map(text=>element("li",text)));
    $("assistStatus").textContent="Review uses roster counts and alerts only.";
  }catch(error){
    if(state.week===week&&state.user?.id===account)$("assistStatus").textContent=showError(error);
  }finally{$("aiButton").disabled=false;}
}

function rosterUrl(fragment) {
  const url=new URL(location.href);
  url.hash=fragment;
  return url.href;
}

function renderStation() {
  const active=Boolean(state.venue.kiosk_hash);
  $("stationState").textContent=state.user?
    active?"A live link is active. Create a replacement if the previous link is lost or shared.":"Create a private link for the device that will record clock-ins.":
    "Sign in to create a live station for your venue.";
  $("newStation").disabled=!state.user;
  $("newStation").textContent=active?"Replace station link":"Create station link";
  $("disableStation").hidden=!state.user||!active;
}

async function changeStation(disable=false) {
  if(!state.user)return;
  if(state.venue.kiosk_hash&&!window.confirm(disable?"Disable the current clock station link?":"Replace the current link? The old station will stop accepting scans."))return;
  const control=disable?$("disableStation"):$("newStation");
  control.disabled=true;
  try{
    const secret=disable?null:secureHex(32);
    const hash=secret?await tokenHash(secret):null;
    ensure(await state.db.from("rd_roster_workspaces").update({kiosk_hash:hash}).eq("owner_id",state.user.id).select().single());
    state.venue.kiosk_hash=hash;
    $("stationResult").hidden=!secret;
    $("stationLink").value=secret?rosterUrl("kiosk="+secret):"";
    $("openStation").href=$("stationLink").value;
    renderStation();
    notice(disable?"Clock station disabled.":"Private clock station link created.");
  }catch(error){notice(showError(error),true);}
  finally{control.disabled=false;}
}

const sampleBadge = "RDR1."+"0".repeat(48);

function badgeLink(code) {
  const url=new URL(location.href);
  if(url.protocol!=="https:"&&url.protocol!=="http:")return code;
  url.search="";
  url.hash="badge="+code;
  return url.href;
}

function rosterHash(text) {
  try{
    const url=new URL(text);
    const samePage=url.origin===location.origin&&url.pathname===location.pathname;
    const site=["https://webescapade.com","https://www.webescapade.com"].includes(url.origin)&&url.pathname==="/restaurant-roster.html";
    const pages=url.origin==="https://mteleki-wq.github.io"&&url.pathname==="/Restaurant-booking/restaurant-roster.html";
    return samePage||site||pages ? url.hash.slice(1) : "";
  }catch{return "";}
}

function badgeCode(text) {
  const value=String(text||"").trim();
  const fromLink=new URLSearchParams(rosterHash(value)).get("badge");
  const match=(fromLink||value).match(/^RDR1\.([a-f0-9]{48})$/i);
  return match?"RDR1."+match[1].toLowerCase():null;
}

function drawBadge(content,canvas) {
  const qr=window.qrcode(0,"M");
  qr.addData(badgeLink(content),"Byte");
  qr.make();
  const context=canvas.getContext("2d");
  const count=qr.getModuleCount(),scale=Math.floor(300/(count+8));
  canvas.width=canvas.height=(count+8)*scale;
  context.fillStyle="white";
  context.fillRect(0,0,canvas.width,canvas.height);
  context.fillStyle="#111";
  for(let y=0;y<count;y++)for(let x=0;x<count;x++)if(qr.isDark(y,x))context.fillRect((x+4)*scale,(y+4)*scale,scale,scale);
}

function showBadge(code,name,help) {
  const canvas=$("badgeCanvas");
  $("badgeName").textContent=name;
  $("badgeCode").value=code;
  $("badgeHelp").textContent=help;
  drawBadge(code,canvas);
  $("saveBadge").href=canvas.toDataURL("image/png");
  $("badgeDialog").showModal();
}

async function issueBadge(staff) {
  if(typeof window.qrcode!=="function"){notice("The QR renderer is unavailable. Reload and try again.",true);return;}
  if(!state.user){
    showBadge(sampleBadge,staff.display_name+" · Example","Show this QR on a second screen or save it for Scan badge photo in the demo station.");
    return;
  }
  if(staff.badge_hash&&!window.confirm("Replace this staff badge? The old QR will stop working."))return;
  const secret=secureHex(24);
  try{
    const hash=await tokenHash(secret);
    ensure(await state.db.from("rd_roster_staff").update({badge_hash:hash}).eq("owner_id",state.user.id).eq("id",staff.id).select().single());
    staff.badge_hash=hash;
    showBadge("RDR1."+secret,staff.display_name,"Save or print this QR and show it to the venue clock station. A replacement invalidates the previous code.");
    renderStaff();
  }catch(error){notice(showError(error),true);}
}

async function copyField(id,report) {
  const field=$(id);
  try{
    await navigator.clipboard.writeText(field.value);
    report("Copied.");
  }catch{
    field.hidden=false;
    field.focus();
    field.select();
    report("Select and copy the code shown.");
  }
}

function initKiosk(secret,demo=false) {
  $("manager").hidden=true;
  $("managerActions").hidden=true;
  $("hero").hidden=true;
  $("kiosk").hidden=false;
  $("demoActions").hidden=!demo;
  if(demo)$("kioskIntro").textContent="Demo station. Choose Clock in or Clock out and tap Try sample badge. To practise scanning, show the sample QR on a second screen or use a saved badge photo.";
  document.title="Restaurant Deluxe Staff Clock";
  const canvas=document.createElement("canvas"),context=canvas.getContext("2d",{willReadFrequently:true});
  const video=$("camera");
  let direction="in",stream,frameTimer,busy=false,pending=null,demoOpen=false,visibleCode="",blankFrames=0;
  const output=(text,error=false)=>{
    $("punchResult").textContent=text;
    $("punchResult").classList.toggle("error",error);
  };
  const cameraHint=text=>{
    $("cameraStatus").textContent=text;
    $("cameraStatus").hidden=!text;
  };
  const punchControls=["clockIn","clockOut","manualSubmit","demoSwipe","selectBadgeImage"];
  if(!demo&&!/^[a-f0-9]{64}$/.test(secret||"")){
    for(const id of [...punchControls,"cameraButton"])$(id).disabled=true;
    output("Open the current private station link from QR clock station in your manager roster.",true);
    return;
  }
  const setDirection=next=>{
    direction=next;
    $("clockIn").setAttribute("aria-pressed",String(next==="in"));
    $("clockOut").setAttribute("aria-pressed",String(next==="out"));
    $("manualSubmit").textContent="Record clock "+next;
    output("Ready to clock "+next+".");
    if(stream)cameraHint(visibleCode?"Move the current badge out of view before scanning again.":"Hold the staff badge inside the camera preview.");
  };
  $("clockIn").onclick=()=>setDirection("in");
  $("clockOut").onclick=()=>setDirection("out");

  async function punch(text,source="badge") {
    if(busy)return;
    const code=badgeCode(text);
    if(!code){
      output(rosterHash(text).startsWith("kiosk=")?"That is the station link. Show the personal QR badge from Team & pay.":"QR read. Use a personal staff badge from Team & pay.",true);
      return;
    }
    if(demo&&code!==sampleBadge){
      output("This is the demo station. Try the sample badge here, or open your venue’s private station to use a staff badge.",true);
      return;
    }
    const badge=code.slice(5),key=direction+badge;
    busy=true;
    for(const id of punchControls)$(id).disabled=true;
    output("Recording clock "+direction+"…");
    const messages={invalid:"This badge or station link is inactive. Check with your manager.",
      not_clocked_in:"There is no open clock-in for this staff member.",
      already_clocked_in:"This staff member is already clocked in. Choose Clock out when the shift finishes.",
      no_shift:"There is no eligible shift for this badge. Check for an unclocked shift in progress or due to start within 90 minutes."};
    try{
      if(pending?.key!==key)pending={key,id:crypto.randomUUID()};
      let result;
      if(demo){
        result=direction==="in"&&demoOpen?{code:"already_clocked_in"}:
          direction==="out"&&!demoOpen?{code:"not_clocked_in"}:{code:"recorded",staff:"Sample staff",at:new Date().toISOString()};
        if(result.code==="recorded")demoOpen=direction==="in";
      }else result=await api({action:"punch",kiosk:secret,badge,direction,requestId:pending.id});
      pending=null;
      if(result.code==="recorded"){
        const stamp=new Intl.DateTimeFormat("en-AU",{hour:"numeric",minute:"2-digit",second:"2-digit"}).format(new Date(result.at));
        output(result.staff+" · Clocked "+direction+" at "+stamp);
        $("badgeInput").value="";
        if(source==="camera"&&stream)cameraHint("Badge read. Move it out of view before the next scan.");
      }else output(messages[result.code]||"The scan could not be recorded.",true);
    }catch(error){
      output(showError(error)+" Try the same badge again.",true);
      if(source==="camera"&&stream)cameraHint("Move the badge out of view, then show it to the camera again.");
    }
    finally{
      busy=false;
      for(const id of punchControls)$(id).disabled=false;
    }
  }

  function stopCamera() {
    if(frameTimer)clearTimeout(frameTimer);
    frameTimer=null;
    if(stream)for(const track of stream.getTracks())track.stop();
    stream=null;
    visibleCode="";
    blankFrames=0;
    video.srcObject=null;
    video.hidden=true;
    $("cameraButton").textContent="Start camera";
    cameraHint("");
  }

  function decodeImage(image,width,height,maxEdge,inversionAttempts) {
    const scale=Math.min(1,maxEdge/Math.max(width,height));
    canvas.width=Math.max(1,Math.round(width*scale));
    canvas.height=Math.max(1,Math.round(height*scale));
    context.fillStyle="#fff";
    context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(image,0,0,canvas.width,canvas.height);
    const pixels=context.getImageData(0,0,canvas.width,canvas.height);
    return window.jsQR(pixels.data,pixels.width,pixels.height,{inversionAttempts})?.data?.trim();
  }

  function scanFrame() {
    if(!stream)return;
    try{
      if(!busy&&video.readyState>=2&&video.videoWidth){
        const text=decodeImage(video,video.videoWidth,video.videoHeight,800,blankFrames%4===3?"attemptBoth":"dontInvert");
        if(text){
          blankFrames=0;
          const identity=badgeCode(text)||text;
          if(identity!==visibleCode){
            visibleCode=identity;
            void punch(text,"camera");
          }
        }else if(++blankFrames>=5&&visibleCode){
          visibleCode="";
          cameraHint("Hold the next staff badge inside the camera preview.");
        }
      }
    }catch{
      stopCamera();
      showCameraFallback("The camera preview could not be read.");
      return;
    }
    frameTimer=setTimeout(scanFrame,160);
  }

  function showCameraFallback(text) {
    cameraHint(text+" Use a badge photo or paste the personal badge code below.");
    $("badgeAlternatives").open=true;
  }

  $("cameraButton").onclick=async ()=>{
    if(stream){stopCamera();return;}
    if(!navigator.mediaDevices?.getUserMedia||typeof window.jsQR!=="function"){
      showCameraFallback("Open the station in Safari or Chrome to use its camera.");
      return;
    }
    $("cameraButton").disabled=true;
    cameraHint("Starting the camera…");
    try{
      stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"},width:{ideal:960}},audio:false});
      video.srcObject=stream;
      video.hidden=false;
      await video.play();
      $("cameraButton").textContent="Stop camera";
      cameraHint("Hold the staff badge steady inside the camera preview.");
      scanFrame();
    }catch(error){
      stopCamera();
      showCameraFallback(error?.name==="NotAllowedError"?"Allow camera access for the station tab in your browser.":"Camera access is unavailable on this device.");
    }finally{$("cameraButton").disabled=false;}
  };
  $("manualBadge").onsubmit=event=>{event.preventDefault();void punch($("badgeInput").value);};
  $("demoSwipe").onclick=()=>void punch(sampleBadge);
  $("showSampleBadge").onclick=()=>{
    if(typeof window.qrcode!=="function"){output("The sample QR could not load. Use Try sample badge.",true);return;}
    showBadge(sampleBadge,"Sample staff","Show this QR on another screen, or save it and choose Scan badge photo here.");
  };
  $("selectBadgeImage").onclick=()=>$("badgeImage").click();
  $("badgeImage").onchange=async ()=>{
    const file=$("badgeImage").files?.[0];
    $("badgeImage").value="";
    if(!file||busy)return;
    if(typeof window.jsQR!=="function"){output("The photo scanner could not load. Paste the personal badge code below.",true);return;}
    if(file.size>20*1024*1024){output("Choose a badge photo under 20 MB.",true);return;}
    const url=URL.createObjectURL(file), image=new Image();
    try{
      image.src=url;
      await image.decode();
      const data=decodeImage(image,image.naturalWidth,image.naturalHeight,1600,"attemptBoth");
      if(data)await punch(data,"photo");
      else output("No QR was found in the photo. Crop it around the badge or choose a clearer image.",true);
    }catch{output("The badge photo could not be opened. Try a PNG or JPEG.",true);}
    finally{URL.revokeObjectURL(url);}
  };
  window.addEventListener("pagehide",stopCamera);
}

function initBadgeLanding(fragment) {
  $("manager").hidden=true;
  $("managerActions").hidden=true;
  $("hero").hidden=true;
  $("badgeLanding").hidden=false;
  document.title="Restaurant Deluxe Staff Badge";
  const code=badgeCode(new URLSearchParams(fragment).get("badge"));
  if(!code){
    $("badgeLandingIntro").textContent="Ask your manager for the current staff badge from Team & pay.";
    $("badgeLandingCanvas").hidden=true;
    $("copyLandingBadge").hidden=true;
    return;
  }
  const demo=code===sampleBadge;
  if(demo)$("badgeLandingIntro").textContent="This is the sample QR. Open the demo station and use Try sample badge to practise on this device.";
  $("badgeDemoLink").hidden=!demo;
  $("badgeLandingCode").value=code;
  $("copyLandingBadge").onclick=()=>copyField("badgeLandingCode",text=>$("badgeLandingStatus").textContent=text);
  if(typeof window.qrcode==="function")drawBadge(code,$("badgeLandingCanvas"));
  else $("badgeLandingCanvas").hidden=true;
}

function bindBadgeDialog() {
  $("badgeDialog").querySelector("[data-close]").onclick=()=>$("badgeDialog").close();
  $("copyBadge").onclick=()=>copyField("badgeCode",text=>$("badgeHelp").textContent=text);
  $("badgeDialog").addEventListener("close",()=>{
    $("badgeCode").value="";
    $("saveBadge").removeAttribute("href");
    const canvas=$("badgeCanvas");
    canvas.getContext("2d").clearRect(0,0,canvas.width,canvas.height);
  });
  $("printBadge").onclick=()=>{
    document.body.classList.add("print-badge");
    window.addEventListener("afterprint",()=>document.body.classList.remove("print-badge"),{once:true});
    window.print();
  };
}

async function openAccount(user) {
  const id=user.id;
  const workspace=ensure(await state.db.from("rd_roster_workspaces").select("owner_id").eq("owner_id",id).maybeSingle());
  if(!workspace)ensure(await state.db.from("rd_roster_workspaces").upsert({
    owner_id:id,venue_name:"My venue",time_zone:"Australia/Sydney"
  },{onConflict:"owner_id",ignoreDuplicates:true}));
  state.user=user;
  state.shifts=[];state.staff=[];state.entries=[];state.corrections=[];
  $("stationResult").hidden=true;
  await refresh();
  setView("roster");
  if(!workspace)openVenue();
}

function openVenue() {
  $("venueName").value=state.venue.venue_name;
  $("venueZone").value=state.venue.time_zone;
  $("venueHolidays").value=state.venue.public_holidays.join(", ");
  $("venueStatus").textContent="";
  $("venueDialog").showModal();
}

async function saveVenue() {
  const venue_name=$("venueName").value.trim(),time_zone=$("venueZone").value;
  const public_holidays=[...new Set($("venueHolidays").value.split(/[,\s]+/).filter(Boolean))];
  demand(venue_name,"Enter the venue name.");
  demand(public_holidays.length<=120&&public_holidays.every(day=>/^\d{4}-\d{2}-\d{2}$/.test(day)&&
    Number.isFinite(Date.parse(day+"T00:00:00Z"))&&offsetDay(day,0)===day),"Use valid public holiday dates in YYYY-MM-DD format.");
  ensure(await state.db.from("rd_roster_workspaces").update({venue_name,time_zone,public_holidays}).eq("owner_id",state.user.id).select().single());
  await refresh();
  notice("Venue settings saved.");
}

function bindSubmit(formId,errorId,callback) {
  $(formId).addEventListener("submit",async event=>{
    event.preventDefault();
    const button=event.submitter;
    if(button)button.disabled=true;
    $(errorId).textContent="";
    try{await callback(event);}
    catch(error){$(errorId).textContent=showError(error);}
    finally{if(button)button.disabled=false;}
  });
}

function initManager() {
  seedDemo();
  $("positions").replaceChildren(...defaultRoles.map(role=>new Option(role,role)));
  render();
  for(const button of document.querySelectorAll("[data-view]"))button.onclick=()=>setView(button.dataset.view);
  for(const button of document.querySelectorAll("[data-week]"))button.onclick=()=>setWeek(offsetDay(state.week,7*Number(button.dataset.week)));
  for(const button of document.querySelectorAll("[data-area]"))button.onclick=()=>{
    state.area=button.dataset.area;
    for(const b of document.querySelectorAll("[data-area]"))b.setAttribute("aria-pressed",String(b===button));
    renderRoster();
  };
  for(const button of document.querySelectorAll("[data-close]"))button.onclick=()=>button.closest("dialog").close();
  $("weekPicker").onchange=()=>setWeek($("weekPicker").value);
  $("thisWeek").onclick=()=>setWeek(getParts(Date.now()).date);
  $("newShift").onclick=()=>openShift();
  $("shiftArea").onchange=()=>{fillStaffChoices();previewCost();};
  $("shiftForm").oninput=previewCost;
  $("newStaff").onclick=()=>openStaff();
  $("importRates").onclick=importRates;
  for(const id of ["staffEmployment","staffAward","staffClass"])$(id).addEventListener("change",resetImportedRate);
  for(const id of Object.values(rateIds))$(id).addEventListener("input",()=>{
    if(importedRate){
      importedRate=null;
      $("rateStatus").textContent="Edited rate saved as a manual entry. Verify the final figures before using them.";
    }
  });
  $("suggestButton").onclick=suggestCover;
  $("aiButton").onclick=reviewRoster;
  $("exportTimes").onclick=exportTimes;
  $("venueButton").onclick=openVenue;
  $("newStation").onclick=()=>changeStation();
  $("disableStation").onclick=()=>changeStation(true);
  $("tryStation").onclick=()=>window.open(rosterUrl("demo-clock"),"_blank","noopener,noreferrer");
  $("copyStation").onclick=()=>copyField("stationLink",notice);
  $("authButton").onclick=async ()=>{
    if(!state.db){notice("Sign-in is unavailable. Reload the page to try again.",true);return;}
    if(!state.user){
      $("authStatus").textContent="";
      $("authDialog").showModal();
      return;
    }
    try{
      ensure(await state.db.auth.signOut());
      state.generation++;
      state.user=null;
      $("stationLink").value="";
      $("stationResult").hidden=true;
      $("openStation").removeAttribute("href");
      $("suggestions").replaceChildren();
      $("aiChecks").replaceChildren();
      $("assistStatus").textContent="";
      seedDemo();
      setView("roster");
    }catch(error){notice(showError(error),true);}
  };
  bindSubmit("authForm","authStatus",async event=>{
    const email=$("email").value.trim(),password=$("password").value;
    if(event.submitter?.value==="create"){
      const redirect=new URL(location.href);
      redirect.hash="";
      const data=ensure(await state.db.auth.signUp({email,password,options:{emailRedirectTo:redirect.href}}));
      $("password").value="";
      if(!data.session){
        $("authStatus").textContent="Check your email for the confirmation link, then return here to sign in.";
        return;
      }
      await openAccount(data.user);
    }else {
      const data=ensure(await state.db.auth.signInWithPassword({email,password}));
      $("password").value="";
      await openAccount(data.user);
    }
    $("authDialog").close();
  });
  bindSubmit("venueForm","venueStatus",async()=>{await saveVenue();$("venueDialog").close();});
  bindSubmit("shiftForm","shiftStatus",async()=>{await saveShift(shiftInput());$("shiftDialog").close();});
  bindSubmit("staffForm","staffStatus",async()=>{await saveStaff();$("staffDialog").close();});
  bindSubmit("timeForm","timeStatus",async()=>{await saveTime();$("timeDialog").close();});
  $("deleteShift").onclick=async ()=>{
    if(!editedShift||!window.confirm("Remove this shift?"))return;
    try{
      if(state.user)ensure(await state.db.from("rd_roster_shifts").delete().eq("owner_id",state.user.id).eq("id",editedShift.id).select("id").single());
      else{
        state.demoShifts=state.demoShifts.filter(s=>s.id!==editedShift.id);
        state.shifts=state.demoShifts;
      }
      await refresh();
      $("shiftDialog").close();
      notice("Shift removed.");
    }catch(error){$("shiftStatus").textContent=showError(error);}
  };
  if(window.supabase){
    state.db=window.supabase.createClient(project,publicKey,{auth:{storageKey:"we-restaurant-roster-auth"}});
    state.db.auth.getSession().then(async result=>{
      if(ensure(result).session){
        const {user}=ensure(await state.db.auth.getUser());
        if(user)await openAccount(user);
      }
    }).catch(error=>notice("Cloud roster could not load. "+showError(error),true));
  }
}

const fragment=location.hash.slice(1);
const stationFragment=value=>value==="demo-clock"||value.startsWith("kiosk=")||value.startsWith("badge=");
bindBadgeDialog();
if(fragment==="demo-clock")initKiosk(null,true);
else if(fragment.startsWith("kiosk="))initKiosk(new URLSearchParams(fragment).get("kiosk"),false);
else if(fragment.startsWith("badge="))initBadgeLanding(fragment);
else initManager();
window.addEventListener("hashchange",()=>{
  const next=location.hash.slice(1);
  if(next!==fragment&&(stationFragment(next)||stationFragment(fragment)))location.reload();
});
