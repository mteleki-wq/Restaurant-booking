# Painter and Removalist client CRM

Static HTML/JavaScript on GitHub Pages. Private records and access checks use the existing Supabase project and venue_staff membership. The promotional Webescapade CRM is separate.

Entry points: /painters/crm.html and /removalists/crm.html. Existing business sign-in is reused. Add ?b=business-slug to open one business. No secret keys belong in the browser or this repository.

The setup SQL and Edge Function are versioned here. Email delivery uses the existing RESEND_API_KEY and FROM_EMAIL secrets. Jobs run every five minutes using the existing svc_hook_secret in Vault. Campaigns, journeys and reminders are disabled/drafts until an authorised owner activates them.

Website analytics requires visitor acceptance. No input contents, property addresses, IPs or query strings are collected by the tracker. Known-client history links only after consent and a submitted quote/booking or a consented tracked email visit. Email opens and clicks are recorded signals, not proof of human attention; mail privacy tools and link scanners affect them.

No live campaign is sent during installation. Existing bookings and quotes populate the client list without assuming marketing consent. Cancellation, unsubscribe, bounced/complained/suppressed events and duplicate sends are checked server-side.

## Using the workspace

1. Open `/painters/crm.html` or `/removalists/crm.html` and use the existing booking-account sign-in. `?demo=1` opens invented sample data without a login and never sends email.
2. In Settings, enter the business contact address and reply email. Appointment reminders start off; enable them only when ready.
3. Existing bookings and quotes populate Clients. The booking form has a separate, optional marketing checkbox. Owners can add contacts and record evidence of permission. A booking never silently opts someone into marketing.
4. Mail Studio: choose a template, edit, preview, save a draft, optionally send one test to the signed-in account, then Queue send. Service messages require selected clients. Marketing excludes unsubscribed or suppressed contacts.
5. Journeys: save one to three steps as a draft, activate, then enrol subscribers. Automatic enrolment of new consent is optional and off by default. Conditions check the most recent email actually sent in the journey. Skipped conditions move to the next step after its delay. Pausing prevents further queue claims; already accepted messages cannot be recalled.
6. Website activity shows consented activity over 30 days; raw events expire after 90 days. Sessions are browser sessions, not guaranteed unique people. A reminder's send window is checked every five minutes; outages can delay or miss that window.

## Delivery and limits

Delivery uses the existing project's verified sender (or its verified `webescapade.com` sender), with the business name and reply address. Delivery credentials never reach the client or GitHub. Sender configuration is checked before activation. Existing signed Resend webhook events feed delivery/bounce suppression; email opens also have a pixel and CTA clicks use an opaque message token. Service emails are not pixel-tracked.

A database queue, unique enrolments and message keys prevent repeated scheduling. Resend retries reuse the same idempotency key and frozen payload within its 24-hour window; old ambiguous outcomes stop for review rather than being resent. Queues are capped in small batches and per-business daily/monthly allowances; the project provider's allowance still applies. Lists show the latest 1,000 clients and latest 1,000 messages; website totals are aggregated across the full reporting period. Large imports and custom allowances are outside this release.

## Verification

- 10 isolated Node tests: message sanitisation, journey conditions, suppression, API authentication, cross-business authorisation and staff read-only access.
- Transactional database verification: opt-in selection, duplicate campaign rejection, opt-out before delivery, conditional second/third steps, final journey state, cancellation of appointment reminders, bounce suppression, access checks. All fixture records rolled back; no mail provider was called.
- Separate RLS test under the authenticated role verified cross-business records stayed invisible and worker execution was denied.
- Browser QA: desktop dashboard, templates, email preview and saving drafts, three-step journey drafts, production-style sign-in screen, phone dashboard and phone three-step editor with no horizontal page overflow.
- Live Edge Function health and worker-secret rejection passed. A Vault-authenticated worker request completed successfully with zero queued/sent messages. Existing verified sender configuration is ready.
- No real customer marketing, test email or reminder was sent during installation. A signed-in customer's complete real-account workflow and audible recipient delivery still require that owner to use Send a test to me.

Setup source is in `setup.sql`, with booking/scheduler integration in `booking-integration.sql` and relationship indexes in `indexes.sql`. Production was installed through additive Supabase migrations; do not rerun the setup against an installed database. The Edge Function uses its own Auth/venue checks for private routes and the existing Vault hook for scheduled work; JWT gateway checking is off so public analytics and unsubscribe links can work.
