import { handleRequest } from './handler.mjs';
Deno.serve((request: Request) => handleRequest(request, {
  OPENAI_API_KEY: Deno.env.get('OPENAI_API_KEY'),
  STUDIO_PASSWORD: Deno.env.get('STUDIO_PASSWORD'),
  STUDIO_ALLOWED_ORIGINS: Deno.env.get('STUDIO_ALLOWED_ORIGINS'),
  STUDIO_IMAGE_MODEL: Deno.env.get('STUDIO_IMAGE_MODEL'),
}));
