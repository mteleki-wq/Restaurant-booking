# Photo Studio background and composition upgrade — 14 December 2026

## Checks completed

- All 27 backend tests passed using Node’s test runner. They cover the existing private-password and allowed-email Supabase sign-in paths, origins, upload limits, image signatures, request construction, safe error handling, and no automatic retries.
- New tests reject a missing/invalid custom background and invalid composition values before any upstream image request. They verify that dish and background are sent in that order as two references, one output is requested, and food is explicitly taken only from the first image.
- Prompt checks distinguish preserving a reference background from enhancing it, check manual size/position/rotation/viewpoint instructions, and confirm original placement overrides a changed camera-view preference.
- Browser flow passed with a six-photo batch in headless Chromium. Custom background upload, persistence, replacement and removal worked. The manual guide supported dragging, resizing and rotation, and prevented invalid framing. A missing reference blocked generation locally.
- A reference was replaced during a running batch. All six requests still used the original captured reference and placement settings. The next collection state used the new reference.
- Completed photos and background restored after reloading. The new local settings store was added without replacing the existing photo store.
- Desktop (1365 × 1100), iPad-sized (1024 × 1366) and mobile-sized (390 × 844) layouts had no horizontal overflow or page JavaScript errors.
- Downloaded ZIP contained six images and the correct reference filename and composition settings in its manifest. All file checksums passed.
- Frontend JavaScript passed a syntax check.

## Live checks

- Before upgrading, the existing live studio returned authenticated HTTP 200 with ready=true; Marc also confirmed real editing was working.
- Supabase photo-studio function version 5 was deployed with the existing auth configuration and environment-key lookup retained.
- After deployment, the authenticated live configuration check returned HTTP 200 with ready=true.
- A custom-background request without a reference returned HTTP 400 with the new upload-reference message before reaching image generation.

## Scope and practical limits

Image outputs in the upgrade tests were mocked. No new paid OpenAI image request was made for this upgrade. The live check deliberately used missing-reference validation, which does not request an image. Test outputs and screenshots are not bundled as examples of real enhancements.

These checks validate the request flow, configuration and UI, not exact generative image quality or placement accuracy. Manual controls provide approximate AI composition guidance, not deterministic pixel transforms of an extracted plate. Strong viewpoint changes can alter dish details despite preservation instructions. Use Compare on a real first result before a large batch. Safari on a physical iPad has not been tested.


## 3D pose controls update

- Added independent pitch/yaw (-60° to +60°) beside the existing in-plane rotation. The backend validates these values and describes the requested axes in the edit prompt. Nonzero manual pose overrides general viewpoint preferences; AI and original placement ignore saved manual pose.
- Browser tests passed for mouse drag in both axes, separation of Move and Tilt modes, quick angle presets, Level and full reset, viewpoint disable/restore, saved pose values, and emulated touch dragging. The projected guide uses CSS perspective with X/Y/Z rotation and a front-rim marker.
- The existing six-photo custom-reference batch test also passed with pitch 28° and yaw -22°. The generated ZIP manifest retained both requested angles for all six photos. All image outputs were mocked.
- Supabase function version 6 was deployed using the existing auth configuration. Live configuration and limit-validation checks were run without requesting an image.
- No additional paid image edit was made. The guide represents an approximate pose, not a 3D reconstruction of the food; real output fidelity remains model-dependent.
