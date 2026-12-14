// No dependencies. The OpenAI key is read only by the Supabase adapter.
export const BACKGROUNDS = {
  custom: 'Use the second input image as the tabletop and background reference. The first image is the only source of the dish and plate.',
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
    'PRESERVE the identity of the real dish: exactly the same food, ingredient counts, portion sizes, shapes, arrangement, garnishes, sauces, plate design and plate colour. Do not invent, remove or replace food, or change the arrangement within the plate. Treat dish and plate as one unit when repositioning. No new text, logos, props, cutlery or hands.',
    options.background==='custom' ? [
      'INPUT ROLES: Image 1 is the real dish and plate. Image 2 is ONLY a background reference. Place the dish from image 1 into the background/table surface of image 2. Never take food, plates, logos or other foreground objects from image 2. Use its surface material, colour, texture and setting, matched to the dish perspective.',
      options.backgroundFinish==='enhance' ? 'Tastefully enhance the supplied background: improve lighting, surface cleanliness, depth and colour balance while preserving its recognisable material and setting. Avoid extra props. Harmonise the dish lighting and realistic contact shadows with that setting.' : 'Keep the supplied background as close to its photographed appearance as possible. Retain material, colour, texture and recognisable details. Make only the perspective, contact-shadow and lighting adjustments required to integrate the dish naturally. Do not redesign the background.'
    ].join(' ') : BACKGROUNDS[options.background],
    LIGHTING[options.lighting],
    options.composition==='auto' ? 'AI COMPOSITION: choose a tasteful professional placement and scale for this dish and output shape. Level a sloping table, rotate the plate gently if useful, and balance the negative space. Keep the whole existing plate and food visible where the source permits. Preserve the source viewpoint unless a separate viewpoint preference below asks for a change. Do not invent hidden food.' : options.composition==='manual' ? `GUIDED COMPOSITION: move the plate and dish as one intact unit. Aim for a plate diameter of ${options.plateSize}% of the output frame’s shorter side; place its centre at ${options.plateX}% from the left and ${options.plateY}% from the top; rotate it ${options.plateRotation} degrees clockwise in the image plane (negative means anticlockwise). These are approximate artistic targets; adjust the minimum necessary to keep all food visible. Show exactly one instance of the source plate and dish, removing it from its old position. Do not simply rotate or scale the entire original background. Build believable new contact shadows under the repositioned plate.` : 'ORIGINAL COMPOSITION: retain the existing plate scale, position, rotation, camera angle and perspective as closely as possible.',
    options.composition==='manual' && (Number(options.platePitch||0)!==0 || Number(options.plateYaw||0)!==0) ? `3D POSE GUIDANCE: pitch the entire intact plate and dish by ${options.platePitch||0} degrees relative to the source view (positive brings the near/bottom rim towards the camera and tips the far/top rim away; negative reverses that). Turn it around its vertical axis by ${options.plateYaw||0} degrees relative to the source (positive brings the left rim towards the camera and sends the right rim away; negative reverses that). Combine these with the specified in-plane rotation as one coherent three-dimensional pose. This manual 3D pose takes priority over any generic viewing-angle preference. Reposition the virtual camera/plate relationship coherently with its tabletop and contact shadow; do not depict the plate floating or physically balanced on an edge. Keep food, garnish and sauce attached to their original places on the plate. These are approximate visual targets; reduce the requested change if it would invent hidden food, expose an unseen underside, or deform the real dish. Never add food or duplicate the plate.` : options.composition==='keep' || !options.viewpoint || options.viewpoint==='keep' ? 'VIEWPOINT: preserve the original camera angle and perspective.' : options.viewpoint==='auto' ? 'VIEWPOINT: make only a small, credible correction to the viewing angle if it improves the photograph. Prefer the original angle when a change would require inventing hidden food or deforming the plate.' : options.viewpoint==='overhead' ? 'VIEWPOINT preference: a more overhead or flatter view. Only move towards it if the visible source contains enough detail; otherwise retain the closest safe angle. Never fabricate the hidden side of the dish.' : 'VIEWPOINT preference: a gentle three-quarter, approximately 45-degree tabletop view. Only move towards it if supported by the visible source; otherwise keep the closest safe angle. Never fabricate hidden food.',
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
  try{form=await boundedBody(request);}catch(e){return json({error:e.message==='too-large'?'Photo and background upload is too large (12 MB combined maximum).':'Upload a photo as multipart form data.'},e.message==='too-large'?413:400,headers);}
  const image=form.get('image');
  if(!image || typeof image.arrayBuffer!=='function' || !image.size)return json({error:'Choose a photo first.'},400,headers);
  const signature=new Uint8Array(await image.slice(0,12).arrayBuffer());
  if(!validSignature(signature,image.type))return json({error:'Use a valid JPEG, PNG or WebP photo. Export HEIC photos as JPEG first.'},400,headers);
  const options={background:form.get('background')||'marble',lighting:form.get('lighting')||'natural',strength:form.get('strength')||'gentle',size:form.get('size')||'auto',quality:form.get('quality')||'medium',format:form.get('format')||'jpeg',notes:String(form.get('notes')||'').trim(),backgroundFinish:form.get('backgroundFinish')||'keep',composition:form.get('composition')||'keep',plateSize:Number(form.get('plateSize')??70),plateX:Number(form.get('plateX')??50),plateY:Number(form.get('plateY')??50),plateRotation:Number(form.get('plateRotation')??0),viewpoint:form.get('viewpoint')||'keep',platePitch:Number(form.get('platePitch')??0),plateYaw:Number(form.get('plateYaw')??0)};
  if(!Object.hasOwn(BACKGROUNDS,options.background)||!Object.hasOwn(LIGHTING,options.lighting)||!['gentle','polished'].includes(options.strength)||!['auto','1024x1024','1536x1024','1024x1536'].includes(options.size)||!['low','medium','high'].includes(options.quality)||!['jpeg','webp','png'].includes(options.format)||options.notes.length>600)return json({error:'One of the photo settings is invalid.'},400,headers);
  if(!['keep','enhance'].includes(options.backgroundFinish)||!['keep','auto','manual'].includes(options.composition)||!['keep','auto','overhead','angle'].includes(options.viewpoint)||!Number.isFinite(options.plateSize)||options.plateSize<30||options.plateSize>90||!Number.isFinite(options.plateX)||options.plateX<5||options.plateX>95||!Number.isFinite(options.plateY)||options.plateY<5||options.plateY>95||!Number.isFinite(options.plateRotation)||Math.abs(options.plateRotation)>45||!Number.isFinite(options.platePitch)||Math.abs(options.platePitch)>60||!Number.isFinite(options.plateYaw)||Math.abs(options.plateYaw)>60)return json({error:'One of the composition settings is invalid.'},400,headers);
  const backgroundImage=form.get('backgroundImage');
  if(options.background==='custom'){
    if(!backgroundImage || typeof backgroundImage.arrayBuffer!=='function' || !backgroundImage.size)return json({error:'Upload your background photo before using Custom background.'},400,headers);
    const bytes=new Uint8Array(await backgroundImage.slice(0,12).arrayBuffer());
    if(!validSignature(bytes,backgroundImage.type))return json({error:'The background must be a valid JPEG, PNG or WebP photo.'},400,headers);
  }
  const body=new FormData(); body.append('image[]',image,'dish.'+({'image/jpeg':'jpg','image/png':'png','image/webp':'webp'}[image.type]));
  if(options.background==='custom')body.append('image[]',backgroundImage,'background.'+({'image/jpeg':'jpg','image/png':'png','image/webp':'webp'}[backgroundImage.type]));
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


