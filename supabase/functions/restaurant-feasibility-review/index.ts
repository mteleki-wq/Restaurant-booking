const origins = new Set([
  "https://webescapade.com",
  "https://www.webescapade.com",
  "https://mteleki-wq.github.io",
]);
const maxBodyBytes = 4096;

const inputRanges: Record<string, [number, number]> = {
  covers:[0,20000],spend:[.01,10000],days:[.5,7],
  rent:[0,10000000],loan:[0,100000000],rate:[0,100],term:[0,600],
  food:[0,100],staff:[0,10000000],extraStaff:[0,100],overhead:[0,10000000],
  outgoings:[0,10000000],owner:[0,10000000],fees:[0,100],target:[0,10000000],
  capacity:[0,20000],swing:[0,100],startup:[0,100000000],equity:[0,100000000],
};
const required = new Set(["covers","spend","days","rent","food","staff"]);
const forecastFields = [
  "monthlySalesExGst","monthlyCash","monthlyLoanPayment","downsideMonthlyCash","upsideMonthlyCash",
  "breakEvenSalesExGst","breakEvenCustomersPerDay","customersPerDayAtCashTarget","baseRentBudgetAtCashTarget",
  "openingCashAfterUpfrontCosts",
];
const instructions = [
  "Prioritise practical checks for a prospective Australian restaurant or café.",
  "All monetary figures are AUD. Inputs staff and days are weekly. Inputs food, extraStaff and fees are percentages of sales excluding GST; rate is an annual interest percentage.",
  "Use the forecast and the candidate text to choose exactly three distinct action IDs and two distinct evidence IDs.",
  "Prioritise funding gaps, capacity limits, persistent cash shortfalls, and realistic actions over temporary incentives. Avoid redundant actions.",
  "Use only supplied IDs. Do not add commentary, figures or other text.",
].join(" ");
const selectionTool = {
  name:"prioritise_checks",
  description:"Select the most relevant actions and evidence for the forecast.",
  input_schema:{
    type:"object",additionalProperties:false,required:["actions","evidence"],
    properties:{
      actions:{type:"array",minItems:3,maxItems:3,items:{type:"string"}},
      evidence:{type:"array",minItems:2,maxItems:2,items:{type:"string"}},
    },
  },
};
type Scenario = NonNullable<ReturnType<typeof validate>>;
type Choice = {id:string; text:string};
const dollars = new Intl.NumberFormat("en-AU",{style:"currency",currency:"AUD",maximumFractionDigits:0});
const perCustomer = new Intl.NumberFormat("en-AU",{style:"currency",currency:"AUD",minimumFractionDigits:2,maximumFractionDigits:2});
const formatMoney = (value: number) => dollars.format(Math.abs(value));

function candidateReview({inputs,forecast}: Scenario) {
  const n = (field:string) => Number(inputs[field]);
  const sales = forecast.monthlySalesExGst ?? 0;
  const cash = forecast.monthlyCash ?? 0;
  const downside = forecast.downsideMonthlyCash ?? 0;
  const rentBudget = forecast.baseRentBudgetAtCashTarget ?? 0;
  const breakEven = forecast.breakEvenCustomersPerDay;
  const targetCovers = forecast.customersPerDayAtCashTarget;
  const opening = forecast.openingCashAfterUpfrontCosts;
  const margin = 1-(n("food")+n("extraStaff")+n("fees"))/100;
  const capacity = n("capacity");
  const covers = n("covers");
  const capacityConflict = capacity > 0 && Math.max(covers,breakEven ?? 0) > capacity;
  const verdict = [margin <= 0 ? "Sales-linked costs leave no positive contribution per sale."
    : capacityConflict ? "Your assumed daily capacity is below the customers you expect or need to break even."
    : cash < 0 ? "Expected trade leaves a monthly cash shortfall of " + formatMoney(cash) + "."
    : cash < n("target") ? "Expected trade leaves " + formatMoney(cash) + " a month, below your " + formatMoney(n("target")) + " target."
    : "Expected trade leaves " + formatMoney(cash) + " a month and covers your entered cash target."];
  if (downside < 0) verdict.push("The quieter case is " + formatMoney(downside) + " short per month.");
  if (opening !== null && opening < 0) verdict.push("The upfront funding gap is " + formatMoney(opening) + ".");

  const actions: Choice[] = [];
  if (margin > 0 && rentBudget < 0) {
    actions.push({id:"rent_gap",text:"Even zero base rent would leave " + formatMoney(rentBudget) + " a month to find. Rework costs and demand before relying on a landlord discount."});
  } else if (margin > 0 && rentBudget < n("rent")) {
    actions.push({id:"rent",text:"Ask for ongoing base rent at or below " + formatMoney(Math.floor(rentBudget)) + " per month at expected trade. Confirm lease outgoings separately and rerun the forecast at the rent payable after incentives end."});
  } else {
    actions.push({id:"rent",text:"Get base rent, annual increases and itemised outgoings in writing. Test a rent-free fit-out period against your opening budget, and test ongoing rent separately."});
  }
  actions.push({id:"staff",text:"Build a roster for quiet trade, including prep and close-down, then cost its loaded weekly pay. Check award rates, penalties and safe staffing before changing hours."});
  actions.push({id:"menu",text:sales > 0 && n("food") >= 1
    ? "Cost your best-selling dishes and log waste. A one-percentage-point reduction in food cost would add about " + formatMoney(sales/100) + " a month at expected sales."
    : "Cost the menu from supplier quotes and recipe yields. Include waste, packaging and drinks before setting prices."});
  actions.push({id:"demand",text:capacityConflict
    ? "Recheck seats, practical turns and takeaway throughput. Verify whether the premises and service setup can handle the demand shown in the forecast."
    : "Count customers across quiet and busy sessions before relying on the covers forecast." + (targetCovers && targetCovers > covers
      ? " At your current average spend, reaching your target calls for about " + targetCovers + " customers per trading day." : "")});
  if (margin > 0 && covers > 0 && cash < n("target")) {
    const averageSpendAtTarget = n("spend") + (n("target")-cash) / (margin * covers * n("days") * 52/12) *
      (inputs.gst === "included" ? 1.1 : 1);
    if (averageSpendAtTarget <= n("spend") * 1.5) {
      actions.push({id:"price",text:"Test whether the menu mix can reach an average spend of " +
        perCustomer.format(Math.ceil(averageSpendAtTarget*100-1e-8)/100) + " at the same customer count. Check whether demand holds after the change."});
    }
  }
  if (opening === null || opening < 0 || downside < 0) {
    actions.push({id:"opening",text:(opening === null ? "Complete the upfront budget and enter the cash you have available. "
      : opening < 0 ? "Rework opening costs to close the " + formatMoney(opening) + " funding gap. "
      : "Set aside part of opening cash for months with weaker trade. ") +
      "Get quotes for fit-out and equipment, and include bond, opening stock and cash for a slow start."});
  }
  if (n("loan") > 0) actions.push({id:"loan",text:"Compare essential equipment with refurbished options and get written finance quotes. Compare the monthly repayment, total interest, fees and any balloon before choosing a term."});
  if (!n("owner")) actions.push({id:"owner",text:"Add an owner pay allowance if it sits outside your roster. Recheck break-even using the amount the business needs to produce for you."});
  if (n("fees") > 0) actions.push({id:"fees",text:"Measure the card and delivery fee mix using provider quotes. Check that each delivery order still contributes after commission and packaging."});

  const evidence: Choice[] = [
    {id:"lease",text:"The landlord’s disclosure statement and written schedule of base rent, lease incentives and outgoings."},
    {id:"trade",text:"Comparable customer counts at this site, or recent POS reports by day and service if buying an existing business."},
    {id:"roster",text:"A costed roster by role and day, including applicable penalties and employer on-costs."},
    {id:"supplier",text:"Supplier quotes and dish costings for the proposed menu, including yield and waste."},
    {id:"fitout",text:"Written fit-out, equipment and finance quotes, with the approved use and fit-out responsibilities confirmed."},
  ];
  return {verdict,actions,evidence};
}

function selectText(ids: unknown, choices: Choice[], count: number): string[] | null {
  if (!Array.isArray(ids) || ids.length !== count || new Set(ids).size !== count) return null;
  const selected = ids.map(id=>choices.find(choice=>choice.id === id)?.text);
  return selected.every((text): text is string=>typeof text === "string") ? selected : null;
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function validate(body: unknown) {
  const payload = record(body);
  const inputs = record(payload?.inputs);
  const forecast = record(payload?.forecast);
  if (!inputs || !forecast || !["included","net"].includes(String(inputs.gst))) return null;
  const cleanInputs: Record<string, number | string | null> = {gst:String(inputs.gst)};
  const cleanForecast: Record<string, number | null> = {};
  for (const [field,[min,max]] of Object.entries(inputRanges)) {
    const value = inputs[field];
    if (value === null && !required.has(field)) cleanInputs[field] = null;
    else if (typeof value === "number" && Number.isFinite(value) && value >= min && value <= max) cleanInputs[field] = value;
    else return null;
  }
  if (Number(cleanInputs.loan) > 0 && (cleanInputs.rate === null || Number(cleanInputs.term) < 1)) return null;
  for (const field of forecastFields) {
    const value = forecast[field];
    if (value === null || (typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1e15)) cleanForecast[field] = value;
    else return null;
  }
  return {inputs:cleanInputs, forecast:cleanForecast};
}

async function readBody(request: Request): Promise<unknown> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let body = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxBodyBytes) {
        await reader.cancel();
        return null;
      }
      body += decoder.decode(chunk.value,{stream:true});
    }
    return JSON.parse(body+decoder.decode());
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

Deno.serve(async request => {
  const origin = request.headers.get("origin") ?? "";
  const allowedOrigin = origins.has(origin);
  const headers = new Headers({"Content-Type":"application/json","Cache-Control":"no-store","Vary":"Origin"});
  if (allowedOrigin) {
    headers.set("Access-Control-Allow-Origin",origin);
    headers.set("Access-Control-Allow-Methods","POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers","authorization, apikey, content-type");
  }
  const json = (body: object, status = 200) => new Response(JSON.stringify(body),{status,headers});
  if (!allowedOrigin) return json({error:"Origin not allowed"},403);
  if (request.method === "OPTIONS") return new Response(null,{status:204,headers});
  if (request.method !== "POST") return json({error:"Method not allowed"},405);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return json({error:"JSON required"},415);
  }
  const payload = validate(await readBody(request));
  if (!payload) return json({error:"Invalid scenario"},400);
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const providerKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!url || !serviceKey || !providerKey) {
    console.error("Feasibility review configuration incomplete");
    return json({error:"Review unavailable"},503);
  }
  const candidates = candidateReview(payload);
  try {
    const quota = await fetch(url+"/rest/v1/rpc/restaurant_feasibility_claim_ai",{
      method:"POST",
      headers:{"Content-Type":"application/json","apikey":serviceKey,"Authorization":"Bearer "+serviceKey},
      body:"{}",
      signal:AbortSignal.timeout(5000)
    });
    if (!quota.ok) {
      console.error("Feasibility quota check failed",quota.status);
      return json({error:"Review unavailable"},503);
    }
    if (await quota.json() !== true) return json({error:"Daily review limit reached"},429);
    const answer = await fetch("https://api.anthropic.com/v1/messages",{
      method:"POST",
      headers:{"content-type":"application/json","x-api-key":providerKey,"anthropic-version":"2023-06-01"},
      body:JSON.stringify({
        model:"claude-haiku-4-5-20251001",max_tokens:300,system:instructions,
        tools:[selectionTool],tool_choice:{type:"tool",name:"prioritise_checks"},
        messages:[{role:"user",content:JSON.stringify({...payload,actions:candidates.actions,evidence:candidates.evidence})}]
      }),
      signal:AbortSignal.timeout(24000)
    });
    if (!answer.ok) {
      console.error("Feasibility AI provider failed",answer.status);
      return json({error:"Review unavailable"},502);
    }
    const result = await answer.json();
    const selection = record(result.content?.find((block: {type: string; name?: string}) =>
      block.type === "tool_use" && block.name === "prioritise_checks"
    )?.input);
    const actions = selectText(selection?.actions,candidates.actions,3);
    const evidence = selectText(selection?.evidence,candidates.evidence,2);
    if (!actions || !evidence) return json({error:"Review unavailable"},502);
    const review = [
      candidates.verdict.join(" "),
      "Changes to test", ...actions.map((text,index)=>(index+1)+". "+text),
      "Evidence to request", ...evidence.map(text=>"• "+text),
    ].join("\n\n");
    return json({review});
  } catch {
    console.error("Feasibility review request failed");
    return json({error:"Review unavailable"},503);
  }
});
