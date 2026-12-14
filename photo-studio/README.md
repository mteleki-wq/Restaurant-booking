# Web Escapade Photo Studio

Marc’s personal batch food-photo editor, hosted at:

https://webescapade.com/photo-studio/photo-studio.html

## Deployment status — 14 December 2026

- The `photo-studio` Edge Function is deployed in Supabase project `tehxobdokbvqtwtgqzrh`.
- The page is configured with its function URL. Marc’s private access link supplies the studio credential automatically; the plaintext credential is not stored in this repository.
- The deployed function is protected by the SHA-256 digest of a random 256-bit studio credential. Requests without the correct credential are rejected. Gateway JWT verification is off for this function because it performs this authentication itself.
- The live authenticated connection check now returns ready. Marc confirmed real photo editing is working. The OpenAI key remains in Supabase; this upgrade does not change it.
- Upgrade tests use simulated image responses and non-generating live validation requests. No additional paid edit was made for this upgrade.

## Sign-in (updated 14 December 2026)

- Photo Studio now uses Marc's Webescapade login, the same as Menu Snap and the Site Builder. Allowed emails: `STUDIO_EMAILS` (default mteleki@gmail.com, marc@webescapade.com). Once signed in on a device, the page connects by itself.
- The original private access link and studio password still work as a backup.
- A "My tools" bar (Menu Snap · Photo Studio · Site Builder · CRM) comes from `/builder/my-tools.js`, shared by both tools.

## Daily use

1. Open the studio and use your existing Webescapade login. The original private access link still works as a backup; keep it private.
2. Add six or seven photos, or up to 100 in a collection. JPEG, PNG and WebP are supported, with 25 MB maximum per source photo. If an iPhone HEIC image will not open, export it as JPEG.
3. Choose one of eight preset backgrounds, or **Upload my background** to use your own table, marble surface or venue photo. Choose **Keep close to my photo** or **Enhance lighting & finish**, then select your lighting style.
4. Choose Landscape for website sections, Square for menu cards, Portrait for mobile/social, or keep the closest original shape.
5. Under **Plate size, position & 3D angle**, choose AI composition, original placement or manual placement. Then select **Enhance photos**. The batch uses the settings captured at its start. One or two edits can run at a time. Processing time and cost vary.
6. Use **Compare** to check ingredients, portions, garnish, sauce and plate. AI is instructed to preserve the real dish, but pixel-for-pixel preservation is not guaranteed.
7. Download individual results or a ZIP of all finished photos plus the settings manifest, then upload them to Web Escapade’s builder. This version does not automatically import images into the builder.

**Pause queue** stops new edits while current requests finish. **Retry** and **Re-edit** make another paid request, always using the original photo. A successful new edit replaces the prior result; download versions you want to keep first. There are no automatic retries. After a timeout or dropped connection, check before retrying because the request may still have incurred a charge.

## Custom backgrounds and composition

- Select **Upload my background**, then upload a JPEG, PNG or WebP (up to 25 MB before preparation). An uncluttered table or surface works best. The browser prepares a copy up to 2048 pixels wide/high; it does not alter your source file.
- **Keep close to my photo** asks AI to preserve the background’s material, colour and setting, while making the perspective, light and shadow changes needed to integrate the dish. It is a reference-guided edit, not an exact pixel overlay.
- **Enhance lighting & finish** allows AI to clean up the background and improve its lighting, depth and colour balance within the same image edit. It does not create a separate downloadable background-only enhancement.
- The selected background is saved locally when IndexedDB storage is available and restored after reload. **Remove background** removes this saved reference without deleting your dish collection. Clearing dishes keeps the reusable background.
- A custom-background request sends the dish first and the background reference second to the Image Edits API, with explicit instructions to take food and plate only from the first image. One result is requested per dish; the reference adds image input to that request.
- **Let AI choose the best composition** balances scale and negative space. **Keep original placement** preserves the original position, size, rotation and camera angle. The default on a device without prior composition preferences is AI composition with the original camera angle.
- **Guide the placement myself** enables a draggable plate-shaped guide plus size, horizontal position, vertical position and rotation sliders. Size targets a percentage of the output’s shorter side. The guide follows the selected output shape, or the first source photo’s shape when Auto is selected. Sliders are constrained to keep the guide visible.
- The guide is a layout sketch, not a cutout or a generated preview of the real dish. AI interprets the requested values approximately. There is no guarantee of pixel-perfect positioning or exact preservation of food.
- **Viewing angle / tilt** offers the original angle, a gentle AI correction, a 45° table view or a more overhead view. The prompt tells AI to keep the closest safe source angle if a change would invent hidden food. Large angle changes may still alter details; inspect the result.
- Placement is shared by the next batch. To give one dish a different arrangement, change the controls and use **Enhance** or **Re-edit** on that photo’s card. Each successful re-edit replaces that photo’s prior result; download versions you want to keep first.
- Background, background finish and composition settings are captured when a batch starts. Changing them mid-batch affects the next batch only. The ZIP settings manifest includes the reference filename and the batch’s requested placement, but not the reference image bytes.

## 3D plate guide

In **Plate size, position & 3D angle**, choose **Guide the placement myself**.

- **Tilt in 3D** is the default mouse/touch action: drag up/down to tilt forward/back, and left/right to turn the plate. **Move plate** switches dragging to horizontal/vertical position. Holding Shift while starting a mouse drag temporarily uses Move mode.
- **Tilt forward / backward** and **Turn left / right** sliders control pitch and yaw, each from -60° to +60° relative to the source view. The existing Rotate / straighten slider controls in-plane rotation independently.
- The guide uses live CSS perspective and X/Y/Z rotation, with a front-rim marker. Its projected rim is kept inside the frame when size, pose or output shape changes. The guide is illustrative, not a reconstructed 3D model of the actual food.
- Quick poses: Tilt toward, Tilt away, Three-quarter, Turn left, Turn right and Level. They change the angles while retaining size and position. **Level** clears all three angles; **Centre & reset all** also resets size and position.
- Nonzero manual pitch/yaw takes priority over the more general Viewing angle preference, which is disabled until the manual tilt/turn is levelled. Original and AI composition modes ignore any saved manual pose values.
- The requested pose, custom background and other settings are captured when a batch starts. They persist on the device with other preferences and are included in the ZIP settings manifest.
- The AI edit receives the pitch, yaw and flat rotation as one combined pose, with directions described relative to the original photo. It is instructed to keep the plate naturally on its table, preserve the dish and reduce a requested change if hidden food would need to be invented.
- Moving this guide is free. Creating or re-creating a finished photo is another API edit. Preview angles and the finished image are approximate; inspect the real result before publishing.

## Privacy and access

- The OpenAI key stays in Supabase and is never returned by the function. The client uses Marc’s allowed Webescapade sign-in or the separate private studio credential.
- The private access link contains a random studio credential in a URL fragment. It is consumed in memory, removed from the address bar, and never stored in localStorage or IndexedDB by this code. A browser may still retain a bookmark or the original navigation in its history, so treat the private link as a password.
- A SHA-256 digest in `index.ts` verifies the studio credential. This digest is intentionally safe to store in source because the credential is high-entropy random data. To revoke the private link, generate a new random credential, replace its digest and redeploy. Never commit the plaintext credential.
- The frontend’s auto-connect flow uses the pinned Supabase URL, independent of any saved endpoint setting. The page uses a no-referrer policy.
- Visual settings, the function URL, originals and results are saved on the device when browser storage is available. This is local storage, not a cloud gallery. Private browsing or full storage may prevent persistence. Download results before clearing the collection.
- For an edit, the browser prepares an oriented JPEG of up to 2048 pixels on its longest edge, stripping original metadata from the upload. The original file is retained separately on the device. Only the prepared copy is sent through Supabase to OpenAI. The function does not write photos to Supabase Storage.
- The embedded sample is Marc’s supplied original photo, resized for loading convenience. It is not a generated after-image.
- The handler restricts browser origins, validates file signatures and settings, caps combined dish and reference uploads at 12 MB, and rejects requests without the private credential. Origins are pinned for this deployment in `index.ts`.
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

The server stops waiting after 125 seconds to return an error before Supabase’s request idle timeout. Actual image quality and precise placement depend on the model. Review a real result before generating a large collection.

## Official references

- https://developers.openai.com/api/reference/resources/images/methods/edit
- https://developers.openai.com/api/docs/guides/image-generation
- https://supabase.com/docs/guides/functions/secrets
- https://supabase.com/docs/guides/functions/auth-headers
- https://supabase.com/docs/guides/functions/limits
- https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform


