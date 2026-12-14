import { handleRequest } from './handler.mjs';
Deno.serve((request: Request) => handleRequest(request, {
  OPENAI_API_KEY: Deno.env.get('OPENAI_API_KEY'),
  // Only the digest of a random private studio token is stored in source.
  STUDIO_PASSWORD_SHA256: 'ae44a14f32d493a3846a85560034e2932a9f8f9a5c51f0b430586072221c565a',
  STUDIO_ALLOWED_ORIGINS: 'https://webescapade.com,https://www.webescapade.com,https://mteleki-wq.github.io,http://localhost:8080,http://127.0.0.1:8080',
  STUDIO_IMAGE_MODEL: Deno.env.get('STUDIO_IMAGE_MODEL'),
  // Marc's Webescapade login also works (same sign-in as Menu Snap and the Site Builder).
  SUPABASE_URL: Deno.env.get('SUPABASE_URL'),
  SUPABASE_ANON_KEY: Deno.env.get('SUPABASE_ANON_KEY'),
  STUDIO_EMAILS: Deno.env.get('STUDIO_EMAILS') || 'mteleki@gmail.com,marc@webescapade.com',
}));
