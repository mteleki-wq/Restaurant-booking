// No dependencies. The OpenAI key is read only by the Supabase adapter.
export const BACKGROUNDS = {
  original: 'Retain the existing background and tabletop. Remove only small distracting clutter outside the plate.',
  marble: 'Replace only the surface outside the plate with elegant white Carrara marble with subtle grey veins.',
  dark: 'Replace only the surface outside the plate with matte charcoal slate, understated and cinematic.',
  timber: 'Replace only the surface outside the plate with warm natural oak timber with fine realistic grain.',
  walnut: 'Replace only the surface outside the plate with rich dark walnut wood, elegant restaurant styling.',
  linen: 'Replace only the surface outside the plate with soft ivory linen, subtle natural fabric texture.',
  stone: 'Replace only the surface outside the plate with warm beige travertine stone, minimal and refined.',
  cafe: 'Replace only the background outside the plate with a warm softly blurred cafe setting and a natural timber table.'
};
export const LIGHTING = {
  natural: 'Soft diffused window light, neutral white balance, gentle shadows, clean accurate colours.',
  cinematic: 'Tasteful directional side lighting, subtle depth and contrast, controlled highlights, realistic food colours. No crushed shadows.',
  bright: 'Bright airy editorial food photography, soft light, clean whites and delicate shadows.',
  warm: 'Warm inviting restaurant light, subtle golden highlights, balanced whites, never an orange cast.'
};
const LIMIT = 12 * 1024 * 1024;
const json = (body, status, headers) => new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
async function matchesPassword(supplied, env) {
  const digest = async value => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  const actual = await digest(supplied);
  const expected = /^[a-f0-9]{64}$/.test(env.STUDIO_PASSWORD_SHA256 || '')
    ? Uint8Array.from(env.STUDIO_PASSWORD_SHA256.match(/../g), pair => parseInt(pair, 16))
    : await digest(env.STUDIO_PASSWORD);
  let diff=0; for(let i=0;i<actual.length;i++) diff |= actual[i]^expected[i]; return diff===0;
}
// Two ways in: Marc's Webescapade (Supabase) login, or the original private studio link/password.
async function isAuthorised(supplied, env, fetcher) {
  if (!supplied || supplied.length > 4096) return false;
  if (/^[\w-]+\.[\w-]+\.[\w-]+$/.test(supplied)) {
    if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) return false;
    try {
      const r = await fetcher(env.SUPABASE_URL.replace(/\/$/, '') + '/auth/v1/user', { headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + supplied } });
      if (!r.ok) return false;
      const user = await r.json();
      const allowed = String(env.STUDIO_EMAILS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
      return !!user?.email && allowed.includes(String(user.email).toLowerCase());
    } catch { return false; }
  }
  return matchesPassword(supplied, env);
}
async function boundedBody(request) {
  if (Number(request.headers.get('content-length') || 0) > LIMIT) throw new Error('too-large');
  const reader=request.body?.getReader(); if(!reader) throw new Error('empty');
  const chunks=[]; let size=0;
  while(true){const {done,value}=await reader.read(); if(done)break; size+=value.byteLength; if(size>LIMIT){await reader.cancel();throw new Error('too-large');} chunks.push(value);}
  return new Response(new Blob(chunks),{headers:{'Content-Type':request.headers.get('content-type')||''}}).formData();
}
function validSignature(bytes, type) {
  if(type==='image/jpeg') return bytes[0]===255 && bytes[1]===216 && bytes[2]===255;
  if(type==='image/png') return [137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v);
  if(type==='image/webp') return String.fromCharCode(...bytes.slice(0,4))==='RIFF' && String.fromCharCode(...bytes.slice(8,12))==='WEBP';
  return false;
}
export function buildPrompt(options) {
  return [
    'Edit this supplied photograph of a real restaurant dish for a professional restaurant website. This is a faithful photo retouch, not a new dish.',
    'PRESERVE the identity of the real dish: exactly the same food, ingredient counts, portion sizes, shapes, arrangement, garnishes, sauces, plate design and plate colour. Do not invent, remove, replace or move food. Preserve the existing camera angle and perspective. No new text, logos, props, cutlery or hands.',
    BACKGROUNDS[options.background], LIGHTING[options.lighting],
    options.strength==='gentle' ? 'Very restrained retouch. Keep natural textures and authentic colours. No artificial glossy or plastic appearance.' : 'Polished professional food photography with richer but believable detail and appetising natural texture. No artificial gloss or exaggerated saturation.',
    options.size==='1536x1024' ? 'Landscape website composition. Keep the entire existing dish visible where possible; add background space rather than crop food. Do not reconstruct parts of the plate or food that are not visible in the source.' : options.size==='1024x1024' ? 'Square website composition. Keep the food visible; extend only the surrounding background as needed. Never invent missing food.' : options.size==='1024x1536' ? 'Portrait composition. Keep the dish visible and extend the surrounding background only as needed.' : 'Keep the original composition and closest available aspect ratio.',
    options.notes ? `Additional visual preferences, subordinate to preserving the food and plate: ${options.notes}` : '',
    'Maintain believable contact shadows beneath the plate and consistent lighting. The finished photograph must still represent the actual meal served.'
  ].filter(Boolean).join('\n');
}
export async function handleRequest(request, env, fetcher=fetch) {
  const origin=request.headers.get('origin');
  const allowed=(env.STUDIO_ALLOWED_ORIGINS || 'https://webescapade.com,https://www.webescapade.com,http://localhost:8080,http://127.0.0.1:8080').split(',').map(x=>x.trim()).filter(Boolean);
  const headers={'Vary':'Origin','Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info','Access-Control-Max-Age':'600'};
  if(origin && !allowed.includes(origin)) return json({error:'This website address is not allowed. Add its exact origin to STUDIO_ALLOWED_ORIGINS in Supabase.'},403,headers);
  if(origin) headers['Access-Control-Allow-Origin']=origin;
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
  if(!['GET','POST'].includes(request.method))return json({error:'Method not allowed.'},405,headers);
  if(!(typeof env.STUDIO_PASSWORD_SHA256==='string' && /^[a-f0-9]{64}$/.test(env.STUDIO_PASSWORD_SHA256)) && !(typeof env.STUDIO_PASSWORD==='string' && env.STUDIO_PASSWORD.length>=16))return json({error:'Studio is not configured. Set a valid studio password or a SHA-256 password digest.'},503,headers);
  const supplied=request.headers.get('authorization')?.replace(/^Bearer\s+/i,'')||'';
  if(!await isAuthorised(supplied,env,fetcher))return json({error:'Not signed in, or this login or studio password is not allowed.'},401,headers);
  if(!env.OPENAI_API_KEY)return json({error:'OPENAI_API_KEY is missing from this Supabase project’s Edge Function secrets.'},503,headers);
  if(request.method==='GET')return json({ready:true,message:'Studio connected. This check does not make a paid image request.'},200,headers);
  let form;
  try{form=await boundedBody(request);}catch(e){return json({error:e.message==='too-large'?'Image upload is too large (12 MB maximum).':'Upload a photo as multipart form data.'},e.message==='too-large'?413:400,headers);}
  const image=form.get('image');
  if(!image || typeof image.arrayBuffer!=='function' || !image.size)return json({error:'Choose a photo first.'},400,headers);
  const signature=new Uint8Array(await image.slice(0,12).arrayBuffer());
  if(!validSignature(signature,image.type))return json({error:'Use a valid JPEG, PNG or WebP photo. Export HEIC photos as JPEG first.'},400,headers);
  const options={background:form.get('background')||'marble',lighting:form.get('lighting')||'natural',strength:form.get('strength')||'gentle',size:form.get('size')||'auto',quality:form.get('quality')||'medium',format:form.get('format')||'jpeg',notes:String(form.get('notes')||'').trim()};
  if(!Object.hasOwn(BACKGROUNDS,options.background)||!Object.hasOwn(LIGHTING,options.lighting)||!['gentle','polished'].includes(options.strength)||!['auto','1024x1024','1536x1024','1024x1536'].includes(options.size)||!['low','medium','high'].includes(options.quality)||!['jpeg','webp','png'].includes(options.format)||options.notes.length>600)return json({error:'One of the photo settings is invalid.'},400,headers);
  const body=new FormData(); body.set('image[]',image,'dish.'+({'image/jpeg':'jpg','image/png':'png','image/webp':'webp'}[image.type]));
  body.set('model',env.STUDIO_IMAGE_MODEL||'gpt-image-2.6-flare'); body.set('prompt',buildPrompt(options)); body.set('n','1'); body.set('size',options.size); body.set('quality',options.quality); body.set('output_format',options.format); if(options.format!=='png')body.set('output_compression','90');
  const controller=new AbortController(); const timer=setTimeout(()=>controller.abort(),125000);
  try {
    const result=await fetcher('https://api.openai.com/v1/images/edits',{method:'POST',headers:{Authorization:`Bearer ${env.OPENAI_API_KEY}`},body,signal:controller.signal});
    if(!result.ok){
      // Do not forward raw upstream bodies: they can contain account identifiers.
      const messages={401:'OpenAI rejected the server API key. Check the existing key in Supabase.',403:'Your OpenAI project may need image-model access or organisation verification.',429:'OpenAI rate or credit limit reached. Check API billing, then retry manually.',400:'OpenAI rejected the photo or settings. Try JPEG, Auto framing and Standard quality.',404:'The configured image model is unavailable. Check STUDIO_IMAGE_MODEL.'};
      return json({error:messages[result.status]||'OpenAI could not finish this image. Please retry manually.',requestId:result.headers.get('x-request-id')||undefined},result.status===429?429:502,headers);
    }
    const data=await result.json(); const encoded=data.data?.[0]?.b64_json;
    if(typeof encoded!=='string'||!encoded)return json({error:'OpenAI returned no image. No automatic retry was made.'},502,headers);
    return json({image:encoded,mime:`image/${options.format}`,usage:data.usage||null},200,headers);
  } catch(e){return json({error:e.name==='AbortError'?'This image exceeded the connection time limit. It may still incur an API charge. Check before retrying.':'The image connection was interrupted. Check before retrying; the request may have incurred an API charge.'},504,headers);}
  finally{clearTimeout(timer);}
}
