// supabase/functions/optout-check/index.ts
//
// Dec 2026. Used by the Email Studio before every list send, Retry failed
// and send-to-one: returns which of the given addresses must not be emailed
// (unsubscribed via the unsubscribe page, or bounced / marked as spam).
// Guarded by the same STUDIO_SECRET as resend-send.
// Deploy: supabase functions deploy optout-check --no-verify-jwt

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-studio-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function readAll(path: string) {
  const url = Deno.env.get("SUPABASE_URL"), key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("The unsubscribe list is not configured. Nothing was sent.");
  const out: any[] = [];
  for (let offset = 0; offset < 50000; offset += 1000) {
    const r = await fetch(`${url}/rest/v1/${path}&limit=1000&offset=${offset}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error("The unsubscribe list could not be read. Nothing was sent.");
    const rows = await r.json();
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
  throw new Error("The unsubscribe list is too large to check. Nothing was sent.");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const expected = Deno.env.get("STUDIO_SECRET");
  if (!expected) return json({ error: "STUDIO_SECRET is not set" }, 500);
  if (req.headers.get("x-studio-secret") !== expected) return json({ error: "Wrong studio secret" }, 401);
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Body was not valid JSON" }, 400); }
  const emails = [...new Set((Array.isArray(body.to) ? body.to : []).map((e: unknown) => String(e || "").trim().toLowerCase()).filter(Boolean))];
  if (emails.length > 5000) return json({ error: "Check no more than 5000 addresses at a time." }, 400);
  try {
    const [optouts, bad] = await Promise.all([
      readAll("email_optouts?select=email,venue&order=id.asc"),
      readAll("email_events?select=to_email&event_type=in.(email.bounced,email.complained,email.suppressed)&order=id.asc"),
    ]);
    const reason = new Map<string, string>();
    bad.forEach((r: any) => reason.set(String(r.to_email || "").trim().toLowerCase(), "bounced or marked as spam"));
    optouts.forEach((r: any) => reason.set(String(r.email || "").trim().toLowerCase(), "unsubscribed"));
    const blocked = emails.filter((e) => reason.has(e)).map((e) => ({ email: e, reason: reason.get(e) }));
    return json({ ok: true, blocked, checked: emails.length });
  } catch (e) {
    return json({ error: (e as Error).message }, 502);
  }
});
