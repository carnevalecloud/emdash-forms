# Forms for EmDash

**A self-contained, headless form builder for EmDash CMS and Astro.**

Build contact, inquiry, registration, feedback, and other simple forms in EmDash. Site staff manage form definitions, submissions and notifications inside their existing CMS; developers control exactly how the public form looks. No separate form-hosting account, database, or backend application is necessary.

Version 0.1.0 is an early native-plugin preview for EmDash 1.8 and Astro 6.

## Features

- Visual field builder: single line, paragraph, email, telephone, number, date, dropdown, radio, checkbox and multiple checkboxes.
- Drag and drop or move buttons, required fields, help, placeholder, full/half width, length/value constraints, and conditional visibility based on earlier fields.
- Draft, published and closed form states; stable field IDs; optimistic revision checks; stale public forms rejected.
- Private submissions inbox with form/status filters, loaded-results search, detail view, status updates, explicit deletion and per-form CSV (up to 1,000 active records).
- Optional staff notifications to up to five configured addresses, safe visitor Reply-To and optional fixed visitor receipt (requires Turnstile).
- Submitters see success once the record is saved, even if email fails. Separate delivery status, bounded manual retry, and duplicate-submit protection.
- Honeypot, persistent rate limits, server-side validation, optional Cloudflare Turnstile, scoped admin permissions, and retention controls.
- An accessible, progressively enhanced Astro component with no required frontend styling framework.

## Installation

Requirements: Node 22.12 or newer, an initialized EmDash 1.8 site on Astro 6, and a supported EmDash database. This is a **trusted native plugin**, not a sandboxed marketplace plugin.

The package is not yet published to npm. Build a tarball from the repository:

```sh
git clone https://github.com/carnevalecloud/emdash-forms.git
cd emdash-forms
npm ci
npm run check
npm pack
# From your existing EmDash/Astro project:
npm install /path/to/emdash-forms/carnevalecloud-emdash-forms-0.1.0.tgz
```

Add the plugin to the existing EmDash integration **without replacing your other plugins or database configuration**:

```js
import { defineConfig } from "astro/config";
import emdash from "emdash/astro";
import formsPlugin from "@carnevalecloud/emdash-forms";

// Example only: keep your existing adapter, database, integrations and plugins.
export default defineConfig({
  site: "https://your-site.example",
  integrations: [
    emdash({
      // ...your existing EmDash configuration
      plugins: [formsPlugin()],
    }),
  ],
});
```

Restart the application. Open EmDash admin as an administrator with `plugins:manage`. Use **Forms → Form builder** and **Forms → Submissions** in the plugin navigation. Plugin storage is provisioned by EmDash; there are no additional database migrations or content collection seeds.

1. Create a slug such as `contact`.
2. Edit the starter name, email and message fields, or add your own.
3. Optionally configure recipients, a reply-to email field, success text and a thank-you path.
4. Publish the form. Closing it immediately stops accepting new submissions.
5. Add the Astro component to a site template.

## Displaying a form

In a server-rendered Astro page:

```astro
---
import { Form } from "@carnevalecloud/emdash-forms/astro";
export const prerender = false;
---
<Form slug="contact" showTitle />
```

The component fetches the published public definition from the trusted `site` origin in the Astro configuration. A custom trusted `origin` prop or an already-loaded `definition` prop can be supplied. It POSTs back to the same EmDash site. For custom frontends, import the `getForm` query helper and use the endpoints below.

```ts
import { getForm } from "@carnevalecloud/emdash-forms/query";
const form = await getForm("contact", { origin: "https://your-site.example" });
```

Prefer SSR or an uncached dynamic render for frequently edited forms: the current definition revision must be submitted. The form works without JavaScript for basic fields (plain text confirmation or same-site redirect); conditional visibility and Turnstile need JavaScript for the intended experience.

Style the HTML with your own CSS/Tailwind. Classes include `emdash-form`, `emdash-form-fields`, `emdash-form-field`, `emdash-form-half` and `emdash-form-full`. Preserve the `hidden` attribute for conditional fields, labels and focus styles. See [examples/contact.astro](examples/contact.astro).

## Email delivery

Forms does not implement its own mail server. It sends through EmDash's native `ctx.email.send` pipeline. Configure a live provider supported by your EmDash deployment in its Email settings or provider plugin. Use a verified sender/domain and the provider's required DNS/authentication settings.

A form with email turned off still saves every accepted submission. If the host has no email pipeline, the inbox marks the notification `not_configured`. If the provider throws, the status is `failed` and staff can retry (up to five attempts). An accepted message is never lost simply because email did not send. The mail transport's successful response is not proof of final inbox delivery. Development's built-in email sink may log message contents; use fake submissions in development and enable a real provider before going live.

Staff recipients and subject are administrator-controlled. A visitor's validated email field can be used only as Reply-To, not as sender. A visitor's confirmation uses fixed administrator-written subject/body, requires Turnstile and is rate-limited separately per destination. Do not use it for marketing broadcasts or sensitive information.

## Security and data lifecycle

- Forms and submissions are in site-local EmDash plugin storage. The public GET returns only published form definitions, never inbox records, recipient configuration or secrets.
- Admin APIs require `plugins:manage`; EmDash handles sessions, permission and CSRF checks. Submissions are **not** exposed as public CMS content.
- The public POST accepts form data up to 64 KiB, up to 30 defined fields, and no file uploads. Invalid, unknown or duplicate scalar answers are rejected. Only visible allowed fields are stored.
- A honeypot silently drops obvious automated submissions. Persistent, atomic limits apply to attempts: six per trusted host-reported IP and 120 per form per ten-minute fixed window, plus one visitor receipt per recipient/form per hour. The IP limit only applies when the host supplies a trusted, normalized IP; set up your reverse proxy accordingly. Rate-limiter identities are hashed with a site-specific salt; raw IPs are not stored by the plugin.
- Turnstile is optional for staff notification-only forms. Configure the public site key and encrypted secret in plugin settings, using EmDash's encryption key setup. Permit the site's hostname in Turnstile; verification checks its hostname and the `emdash_form` action. Live CAPTCHA requires a network-accessible verification service. The frontend needs its script and frame allowed in CSP.
- A UUID submission nonce and the exact form revision guard against duplicate requests and stale fields. The original submission retains its field labels and notification configuration for later review.
- Submissions expire after 90 days by default; each form may set 1–365 days for new entries. The plugin requests a daily cleanup cron on install/activation. Enable the host's cron runner and verify the schedule; admins can also use **Clean up expired**. Retention only removes site-local plugin records; it does not remove exports, backups or email copies.
- No file uploads, passwords, payment-card, Social Security, or sensitive health records. Use an appropriate dedicated system for sensitive or regulated data; this plugin makes no compliance guarantee.
- Use HTTPS, protect admin accounts, secure the database and backups, review retention per client, and set a privacy notice. Limit exposure of development logs and avoid collecting data you do not need.

## API

Base: `/_emdash/api/plugins/emdash-forms/`. Protected endpoints require EmDash auth and its request header `X-EmDash-Request: 1`. Protected JSON responses use EmDash's success/data envelope; public endpoints use raw JSON or text.

| Endpoint | Method | Purpose |
|---|---|---|
| `form?slug=contact` | GET | Published public definition |
| `submit` | POST | Public form-data submission |
| `forms-list`, `form-get` | GET | Private form management |
| `form-save` | POST | Create/update with expected revision |
| `submissions-list`, `submission-get` | GET | Private inbox |
| `submission-status`, `submission-delete` | POST | Update/delete with expected revision |
| `submission-retry` | POST | Retry failed/pending email |
| `export?formSlug=contact` | GET | CSV (up to 1,000 active records) |
| `cleanup` | POST | Remove expired records, bounded each run |

For a custom component POST `_form` (slug), `_revision` (public definition revision), `_submission` (fresh UUID v4), `_website` (empty honeypot), field IDs and their values; multiple checkboxes repeat the same ID, and a single checkbox submits `yes`. Add `cf-turnstile-response` if required. Request `Accept: application/json` for a structured result, e.g. `{ok: true, status: 200, message: "..."}`. Errors can carry a field-ID-keyed `errors` map. A normal HTML POST without that header returns text or redirects. Reuse the original nonce if a network failure makes acceptance uncertain.

## Development

```sh
npm ci
npm run check
npm pack --dry-run
```

- `src/core/`: schemas, public projection, validation, CSV.
- `src/server/`: storage, rate limiting, submission acceptance, delivery.
- `src/admin/`: builder and inbox.
- `src/astro/`: HTML form and progressive enhancements.
- `src/query.ts`: trusted-origin public query helper.
- `tests/`: Node test runner, mock versioned storage and email pipeline.

The preview has been exercised against a disposable EmDash 1.8 SQLite host. A real production mail provider, production deployment/adapter, browser visual QA, and live Turnstile verification must be tested before client rollout. Native admin extensions are intentionally restricted to plugin administrators. No npm/marketplace release, file attachments, multipage forms, webhooks, or general-purpose block embedding yet.

## License

MIT. Built by Carnevale for client websites and the EmDash ecosystem.
