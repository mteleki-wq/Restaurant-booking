# Web Escapade Photo Studio

A personal, HTML-based batch food-photo editor for Marc. Host the HTML on your own website or GitHub Pages. AI edits run through a private Supabase Edge Function using your existing server-side OpenAI API key.

**Delivery status:** the files are complete; no function has been deployed and no real API key has been accessed or connected. Automated backend tests use mocked OpenAI responses. Follow the setup below before real image editing.

## Files

- `photo-studio.html` — the complete interface, including styles, scripts and an embedded original sample photo. No external frontend libraries or CDN required.
- `SETUP.html` — the step-by-step setup and usage guide; open it in a browser.
- `supabase/functions/photo-studio/index.ts` — Supabase entry point.
- `supabase/functions/photo-studio/handler.mjs` — authentication, image validation, prompts and OpenAI image-edit request.
- `supabase/config.toml` — disables the gateway JWT check **only for this function**, which authenticates using its own studio password.
- `test/handler.test.mjs` — backend contract and security tests, with no paid API calls.

## One-time setup in Supabase

Use the **same Supabase project** where your OpenAI key already exists. This tool does not retrieve, copy or display the key.

1. In **Edge Functions → Secrets**, confirm that `OPENAI_API_KEY` exists. Do not reveal its value. If your existing key uses a different name, change only the `Deno.env.get('OPENAI_API_KEY')` lookup in `index.ts` to that secret's name. A key saved only in a database Vault is not automatically an Edge Function secret; it must be connected separately.
2. Add `STUDIO_PASSWORD`: a unique random passphrase of at least 16 characters. This is separate from your OpenAI key. Add it directly in the Supabase secret form; never commit it to GitHub or paste it into chat.
3. Add `STUDIO_ALLOWED_ORIGINS`: the exact origins where you will host the HTML, separated by commas. Example: `https://webescapade.com,https://www.webescapade.com`. For GitHub Pages, include `https://YOUR-USERNAME.github.io` (no path). For local testing, include `http://localhost:8080`. Origins do not include paths or a trailing slash. Requests from other browser origins are refused.
4. Create an Edge Function named **photo-studio**. Add both `index.ts` and `handler.mjs` from this package to the function editor, keeping them in the same function directory. Deploy it with the gateway **Verify JWT** / **Enforce JWT verification** option turned **off for this function only**. The function performs its own password authentication; without a configured password it refuses all image edits. If the dashboard cannot add a second file, use the CLI method below.
5. Copy the function URL shown by Supabase, normally `https://YOUR-PROJECT.supabase.co/functions/v1/photo-studio`.
6. Upload `photo-studio.html` to your website or GitHub Pages. Open the hosted page, select **Connect studio**, paste the function URL and enter your **studio password**. The check makes no paid image request. It checks configuration, not OpenAI key validity or available credit; the first real edit checks those.
7. Enhance one photo at Standard quality and inspect the result before processing a full collection.

### CLI deployment alternative

From this package directory, with the Supabase CLI installed and signed in:

```sh
supabase link --project-ref YOUR_PROJECT_REF
supabase functions deploy photo-studio --no-verify-jwt
```

Create the private studio password through the Supabase dashboard. The existing OpenAI secret is automatically available to this new function within the same project. No database migration, Storage bucket, frontend anon key or service-role key is required.

### Optional model setting

The default is `gpt-image-2.6-flare`, verified against OpenAI's documentation on 14 December 2026. Set the optional Supabase secret `STUDIO_IMAGE_MODEL` to an available compatible GPT Image model to change it. The function does not silently switch models or retry failed requests.

## Daily use

1. Take six or seven photos, keeping the whole plate visible and using soft natural light where possible.
2. Open the studio in Safari or another modern browser. Connect with your private studio password.
3. Choose photos from your camera roll or use **Take a photo**. A collection supports up to 100 photos, with 25 MB maximum per source photo. The browser prepares an oriented JPEG of up to 2048 pixels on its longest edge for upload; it keeps the original separately.
4. Pick a background, lighting, shape and quality. Start with **White marble → Soft window light → Natural → Standard**. Website sections suit Landscape; menu cards suit Square. The surface swatches are illustrative textures, not generated output previews.
5. Select **Enhance photos**. The chosen settings are captured for that batch. Changing settings during a batch applies to the next batch. One or two edits can run concurrently. Processing time and cost vary; this is not a guarantee of completion within minutes.
6. Use **Compare** to check the food, portion, garnish, sauce and plate. The model is instructed to preserve the real dish, but preservation is not guaranteed pixel for pixel. Re-edit always starts from the original and costs another API request. It replaces the previous result only after a successful new edit; download versions you want to keep first.
7. Download individual images or use **Download ZIP**. The ZIP contains finished images and a settings manifest. Upload the images into your Web Escapade builder as usual. There is no automatic builder import in this version.

**Pause queue** stops new edits while in-flight edits finish. **Retry** is manual and may incur another charge. There are no automatic retries. If an image times out or the connection drops, the upstream edit may still have incurred a charge. Check before retrying. The server stops waiting after 125 seconds so that it can return a useful error before Supabase's request idle limit.

## Storage and privacy

- Your OpenAI key remains in Supabase. The page never asks for it. A studio password is sent only to the configured function over HTTPS (HTTP is permitted only on localhost).
- The studio password stays only in the current page's memory. It is not saved in localStorage or IndexedDB. Reconnect after reloading. Keep your personal tool URL and password private.
- The function URL and visual settings are saved on the device. Photos and completed results are saved in the browser's IndexedDB when available, including originals. This is local device storage, not a cloud gallery. In private browsing, restrictive preview environments or when device storage is full, persistence may be unavailable. Keep the page open and download results. Clear the collection to remove its device copies.
- The embedded sample is Marc's original photo, resized only for the sample. It is not an AI enhancement or a claimed after-image.
- Only an actual edit sends a prepared copy of the photo through Supabase to OpenAI. No image is written to Supabase Storage by this code. Upload preparation strips original metadata from the JPEG sent to the AI.
- The backend accepts JPEG/PNG/WebP, checks file signatures, caps upload size, validates settings, checks the studio password and restricts browser origins. CORS is an additional boundary, not a replacement for authentication. For sharing with other users, replace the shared password with individual Supabase Auth sessions and add durable rate/spend limits.
- API usage is billed to the API project, separately from ChatGPT Plus. The tool does not estimate dollar costs or enforce a monthly spend limit. Review API billing and project limits before a large batch.

## Troubleshooting

| Message or symptom | Action |
| --- | --- |
| Could not reach function | Check deployment, URL and `STUDIO_ALLOWED_ORIGINS`. Host the HTML rather than opening it as a local `file://` page. |
| Gateway says invalid JWT | Disable gateway JWT verification for `photo-studio` only; keep studio-password authentication in the handler. |
| Studio not configured | Add a `STUDIO_PASSWORD` of at least 16 characters. |
| OpenAI key missing | The function must be in the project that contains the key as an Edge Function secret, using the expected name. |
| OpenAI rejected key or credit limit | Check API key validity, project access and API credit separately from your ChatGPT plan. |
| Timeout on a high-quality image | Check before retrying; try Quick draft or Standard quality, and process one image at a time. |
| iPhone HEIC will not open | Export or share it as JPEG first. Browser HEIC support varies. |
| Website preview cannot connect | Open the hosted HTML in a normal browser tab. Preview sandboxes may block storage or network calls. |
| ZIP is too large for the device | Download individual photos or work in smaller collections. |

## Verification

Run `npm test` with Node.js 22 or newer. No API key, dependencies or paid requests are required. Backend tests cover auth, origins, input limits, signatures, API request shape, errors and lack of automatic retries. UI checks should cover desktop, iPad and mobile layouts, a batch, comparison, retry, pause, download and collection restoration. Mocked outputs verify the workflow but cannot establish real image quality, model access, provider latency or Safari-specific behaviour on an actual iPad.

## Official references

- OpenAI image edits: https://developers.openai.com/api/reference/resources/images/methods/edit
- Image generation and editing guide: https://developers.openai.com/api/docs/guides/image-generation
- Supabase secrets: https://supabase.com/docs/guides/functions/secrets
- Supabase function authentication: https://supabase.com/docs/guides/functions/auth-headers
- Supabase limits: https://supabase.com/docs/guides/functions/limits
- API billing: https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform
