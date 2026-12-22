# gr8gray-forms

Cloudflare Worker that backs the teaser form on `gr8gray.dev` and the quote forms on contractor sites.

## Flow

```
gr8gray.dev /#contact  → POST JSON  → this Worker
                                       ↓
                       1. Verify Turnstile token
                       2. Validate schema (name, email, one-liner; the rest optional)
                       3. Write submission to KV (audit log)
                       4. Send email to Eric via Brevo
                       5. Return { ok: true }
```

No Claude API integration in v1 — Phase A is "Eric replies within 24 hr manually." Phase C (post-Stark-Node Phase 1) adds SOW-draft generation via Jarvis dispatch.

## Setup

```bash
npm install

# Create KV namespace
npx wrangler kv namespace create FORM_LOG
# → paste returned id into wrangler.toml

# Set secrets
npx wrangler secret put BREVO_API_KEY
npx wrangler secret put TURNSTILE_SECRET_KEY
npx wrangler secret put NOTIFY_TO
npx wrangler secret put NOTIFY_FROM

# Deploy
npm run deploy
```

Deploy attaches the custom domain automatically — `wrangler.toml` carries a `routes` block with `pattern = "forms.gr8gray.dev", custom_domain = true`, which creates the DNS record and cert in the `gr8gray.dev` zone. No dashboard step needed. (Live since 2026-07-28; the Worker also remains reachable at `gr8gray-forms.<your-subdomain>.workers.dev`.)

## Brevo setup

1. Add `gr8gray.dev` as a domain in Brevo (Senders & IP -> Domains)
2. Add the DKIM/verification/DMARC DNS records they provide to Cloudflare DNS
3. Use `forms@gr8gray.dev` (or similar) as `NOTIFY_FROM`
4. Use any address as `NOTIFY_TO`

## Turnstile setup

1. Dashboard → Turnstile → Add site → domain `gr8gray.dev`
2. Use the **site key** in the Astro form (set `PUBLIC_TURNSTILE_SITE_KEY` env var at site build)
3. Set the **secret key** via `wrangler secret put TURNSTILE_SECRET_KEY`

## Adding a quote client

For a contractor site built with contractor-site-kit. Details: `docs/ARCHITECTURE.md`, "Quote requests".

1. Create a Turnstile widget for the site's domain, with and without `www`. Its **site key** goes in the client's
   site config, its **secret key** in step 2.
2. Add the client to the `QUOTE_CLIENTS` secret. `secret put` replaces the whole value, so keep one JSON file with
   every client outside the repo and send all of it:
   `npx wrangler secret put QUOTE_CLIENTS < <that file>`
3. Add the client to `CLIENTS` in `src/quote/clients.ts`: slug, name, every address the site is served from, trade,
   and services with the same ids as the site config. Merge, which deploys.
4. Send a real request from the live site and have the client confirm that it arrived, and not in spam.

Do step 2 before step 3: a client without a secret entry answers every request with a 500.

## Schema

Single-sourced in `src/contract.ts` (`TEASER_CONTRACT`) — the site mirrors it in
`gr8gray-site/src/lib/teaserContract.ts`; the two change in lockstep. Reference copy:

```ts
{
  name:            string  // required, ≤100
  email:           string  // required, ≤254
  name_email:      string  // older form: accepted instead of name + email, ≤200
  one_liner:       string  // required, ≤500
  // everything below is optional
  success_metric:  string  // ≤500
  deadline:        "hard" | "soft" | "flexible"
  budget:          "lt2k" | "2to5k" | "5to10k" | "10to25k" | "gt25k" | "unsure"
  examples:        string  // ≤1000

  "cf-turnstile-response": string  // required, injected by widget
}
```
