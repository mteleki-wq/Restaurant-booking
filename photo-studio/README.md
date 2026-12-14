# Web Escapade Photo Studio

Marc’s personal batch food-photo editor, hosted at:

https://webescapade.com/photo-studio/photo-studio.html

## Deployment status — 14 December 2026

- The `photo-studio` Edge Function is deployed in Supabase project `tehxobdokbvqtwtgqzrh`.
- The page is configured with its function URL. Marc’s private access link supplies the studio credential automatically; the plaintext credential is not stored in this repository.
- The deployed function is protected by the SHA-256 digest of a random 256-bit studio credential. Requests without the correct credential are rejected. Gateway JWT verification is off for this function because it performs this authentication itself.
- A live authenticated configuration check found that `OPENAI_API_KEY` is missing from this project’s Edge Function environment. The existing AI functions inspected use `ANTHROPIC_API_KEY`. Real photo editing remains blocked until the existing OpenAI key is added securely in Supabase.
- No real paid image edit has been made. Backend and browser tests use simulated image responses.

## Finish the key connection

Open the project’s **Edge Functions → Secrets** screen in Supabase. Add or update the secret named `OPENAI_API_KEY` with the existing OpenAI API key, using Supabase’s private secret form. Do not put the key in chat, the HTML, this repository or a URL.

The new function reads this secret on the server. No database migration, Storage bucket, frontend service-role key or change to other functions is required. Supabase secrets are shared with functions in the same project, so use the existing project key intended for this work. If the current key is an Anthropic key, an OpenAI image API key is needed; an Anthropic key cannot be used in its place.

Then open Marc’s private studio link, load one photo and make one Standard-quality edit. Review the food and plate before running a full batch. API image editing uses API billing, separately from ChatGPT Plus.

## Sign-in (updated 14 December 2026)

- Photo Studio now uses Marc's Webescapade login, the same as Menu Snap and the Site Builder. Allowed emails: `STUDIO_EMAILS` (default mteleki@gmail.com, marc@webescapade.com). Once signed in on a device, the page connects by itself.
- The original private access link and studio password still work as a backup.
- A "My tools" bar (Menu Snap · Photo Studio · Site Builder · CRM) comes from `/builder/my-tools.js`, shared by both tools.

## Daily use

1. Open the private access link. It connects automatically; the access fragment is removed from the address bar and held only in the current page’s memory. Bookmark the original private link for future use. Do not share it.
2. Add six or seven photos, or up to 100 in a collection. JPEG, PNG and WebP are supported, with 25 MB maximum per source photo. If an iPhone HEIC image will not open, export it as JPEG.
3. Choose one of eight backgrounds and four lighting styles. Start with **White marble → Soft window light → Natural → Standard**.
4. Choose Landscape for website sections, Square for menu cards, Portrait for mobile/social, or keep the closest original shape.
5. Select **Enhance photos**. The batch uses the settings captured at its start. One or two edits can run at a time. Processing time and cost vary.
6. Use **Compare** to check ingredients, portions, garnish, sauce and plate. AI is instructed to preserve the real dish, but pixel-for-pixel preservation is not guaranteed.
7. Download individual results or a ZIP of all finished photos plus the settings manifest, then upload them to Web Escapade’s builder. This version does not automatically import images into the builder.

**Pause queue** stops new edits while current requests finish. **Retry** and **Re-edit** make another paid request, always using the original photo. A successful new edit replaces the prior result; download versions you want to keep first. There are no automatic retries. After a timeout or dropped connection, check before retrying because the request may still have incurred a charge.

## Privacy and access

- The OpenAI key stays in Supabase and is never returned by the function. The client accepts only a separate studio credential.
- The private access link contains a random studio credential in a URL fragment. It is consumed in memory, removed from the address bar, and never stored in localStorage or IndexedDB by this code. A browser may still retain a bookmark or the original navigation in its history, so treat the private link as a password.
- A SHA-256 digest in `index.ts` verifies the studio credential. This digest is intentionally safe to store in source because the credential is high-entropy random data. To revoke the private link, generate a new random credential, replace its digest and redeploy. Never commit the plaintext credential.
- The frontend’s auto-connect flow uses the pinned Supabase URL, independent of any saved endpoint setting. The page uses a no-referrer policy.
- Visual settings, the function URL, originals and results are saved on the device when browser storage is available. This is local storage, not a cloud gallery. Private browsing or full storage may prevent persistence. Download results before clearing the collection.
- For an edit, the browser prepares an oriented JPEG of up to 2048 pixels on its longest edge, stripping original metadata from the upload. The original file is retained separately on the device. Only the prepared copy is sent through Supabase to OpenAI. The function does not write photos to Supabase Storage.
- The embedded sample is Marc’s supplied original photo, resized for loading convenience. It is not a generated after-image.
- The handler restricts browser origins, validates file signatures and settings, caps uploads at 12 MB, and rejects requests without the private credential. Origins are pinned for this deployment in `index.ts`.
- This is a personal tool with a shared private credential. Before sharing it with other people, add individual user authentication and durable per-user rate and spend limits. The tool does not estimate or enforce a monthly dollar budget.

## Files and deployment

- `photo-studio.html` — complete self-contained interface with an embedded original sample.
- `SETUP.html` — current connection and usage guide.
- `supabase/functions/photo-studio/index.ts` — deployed entry point and public configuration (including password digest only).
- `supabase/functions/photo-studio/handler.mjs` — request authentication, validation, prompts and OpenAI call.
- `supabase/config.toml` — gateway JWT setting for this function only.
- `test/handler.test.mjs` — backend tests with no paid calls.
- `VALIDATION.md` — test scope and observed live deployment status.

To redeploy using the Supabase CLI from this folder:

```sh
supabase link --project-ref tehxobdokbvqtwtgqzrh
supabase functions deploy photo-studio --no-verify-jwt
```

The default image model is `gpt-image-2.6-flare`, verified against OpenAI’s official documentation on 14 December 2026. The optional Supabase secret `STUDIO_IMAGE_MODEL` can select a compatible image model. There is no automatic model fallback.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| OpenAI key missing | Add the existing OpenAI key under `OPENAI_API_KEY` in this project’s Edge Function Secrets. |
| Studio password incorrect | Reopen the original private access link, or enter its credential manually. An OpenAI key is not the studio password. |
| Invalid JWT from gateway | Keep gateway JWT verification off for `photo-studio` only; the function checks its private credential. |
| Cannot reach function | Check URL, deployment and allowed website origins. Open the hosted page in a normal browser tab. |
| Credit limit or OpenAI rejection | Check API key validity, image-model access, organisation verification and API billing. |
| Timed-out edit | Check before retrying; try Standard or Quick draft quality with one photo at a time. |
| ZIP too large for device | Use individual downloads or smaller collections. |

The server stops waiting after 125 seconds to return an error before Supabase’s request idle timeout. Actual image quality, latency and model access require a real test after the key is available.

## Official references

- https://developers.openai.com/api/reference/resources/images/methods/edit
- https://developers.openai.com/api/docs/guides/image-generation
- https://supabase.com/docs/guides/functions/secrets
- https://supabase.com/docs/guides/functions/auth-headers
- https://supabase.com/docs/guides/functions/limits
- https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform
