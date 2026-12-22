# gr8gray-forms — Architecture

Cloudflare Worker backing the teaser (lead) form on **https://gr8gray.dev**
(repo `gr8-gray/gr8gray-site`). One endpoint, one job: validate a submission,
log it, email Eric. Live at **https://forms.gr8gray.dev**.

## Tour

```
src/contract.ts    SINGLE SOURCE for the request/response contract: field names,
                   max lengths, enums, statuses, CORS allowlist. The worker half of
                   the cross-repo lockstep with gr8gray-site/src/lib/teaserContract.ts.
src/quote/         Quote forms on contractor sites. Separate from the teaser: see "Quote requests"
src/upstream.ts    The calls to Turnstile and Brevo, shared by both forms
src/index.ts       The worker: CORS, Turnstile verify, schema validation,
                   KV audit write, Brevo email. Reads all contract values from
                   src/contract.ts — no literals. Read it top to bottom.
wrangler.toml      Worker name, custom-domain route, KV binding (FORM_LOG),
                   secret names documented in comments
.github/workflows/deploy.yml   push to main → test Worker → preview → promote
.github/workflows/pr.yml       every spec, locally, on each PR
e2e/               Specs (see "Testing safely")
```

## Request contract

This section covers `POST /teaser` and its `OPTIONS` preflight. `/quote` has its own section below; everything else is 404.
Everything in this section is defined once in `src/contract.ts` (`TEASER_CONTRACT`)
and read from there by `validate()` — the tables below are documentation, the
code is the source.

**Request:** JSON body with:

| field                   | constraint                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| `name`                  | string, required, ≤100                                                      |
| `email`                 | an email address, required, ≤254                                            |
| `one_liner`             | string, required, ≤500                                                      |
| `success_metric`        | string, optional, ≤500                                                      |
| `deadline`              | optional: `hard` \| `soft` \| `flexible`                                    |
| `budget`                | optional: `lt2k` \| `2to5k` \| `5to10k` \| `10to25k` \| `gt25k` \| `unsure` |
| `examples`              | string, optional, ≤1000                                                     |
| `cf-turnstile-response` | Turnstile token, verified server-side FIRST                                 |

A blank optional field counts as missing. `name_email` (string, ≤200) is accepted in place of `name` + `email`:
it is what the older six-field form sends, so this Worker can be deployed before the site, and pages already open
keep working. An older Worker refuses the short form, so deploy the Worker first and never roll it back alone.
The log and the email always hold the contact as one string, `name_email`.

**Responses:**

| status | meaning                                                                         |
| ------ | ------------------------------------------------------------------------------- |
| 204    | OPTIONS preflight                                                               |
| 200    | accepted — `{ok:true, id}`; email sent, KV logged unless the write failed       |
| 202    | accepted — email failed; queued, retried every 15 minutes                       |
| 400    | invalid JSON or field validation errors (`{ok:false, errors:[{field,reason}]}`) |
| 403    | Turnstile verification failed                                                   |
| 404    | any other path/method                                                           |
| 500    | lead neither mailed nor queued, or dry-run mail outside the test env            |

**Order matters:** Turnstile is checked before validation, and both before any
side effect. A request with a bad token produces **no KV write and no email** —
that fact is what makes safe live testing possible (see below).

CORS allowlist (`ORIGIN_ALLOWLIST` in `src/contract.ts`): `https://gr8gray.dev`,
`https://www.gr8gray.dev`, `http://localhost:4321`. New site origins must be added
here or the browser blocks the form — this is the classic cross-repo trap with
gr8gray-site (it cannot be single-sourced across repos; both `docs/ARCHITECTURE.md`
files flag it).

## Where submissions go

1. **KV `FORM_LOG`** — audit entry `{id, submitted_at, remoteip, user_agent, submission}`,
   1-year TTL. Written before email so nothing is lost if Brevo is down; if the write
   itself fails, the email still goes out.
   Inspect: `npx wrangler kv key list --binding FORM_LOG` / `... key get <id>`.
2. **Email via Brevo** — plain-text + HTML to `NOTIFY_TO` from `NOTIFY_FROM`.
3. **If the email fails** — the same entry is also stored under `retry:<id>`. A cron trigger runs every
   15 minutes, sends up to 20 waiting leads (marked "Delayed:") and deletes each `retry:` key once sent.
   A run that leaves any lead unsent throws, so it shows as failed under the Worker's cron events. Nothing
   pushes an alert. See what is waiting: `npx wrangler kv key list --binding FORM_LOG --prefix retry:`.
   A lead can arrive twice if the send works and the delete does not.

## Quote requests

`POST /quote` takes quote requests from contractor sites built with the contractor-site-kit repo and emails
each one to that contractor. `index.ts` only hands the path over; everything else is in `src/quote/`:

```
contract.ts, trades.ts   LOCKSTEP COPIES of the kit's quoteContract.ts and trades.ts. Change both repos together.
clients.ts               which sites are served. CLIENTS is production and is empty until the first real client.
                         TEST_CLIENTS holds the sample and is used only when ENV_NAME is "test".
mail.ts                  the email to the contractor and the warning to the operator, both plain text
handle.ts                the request and the retries
```

**Order:** origin → `QUOTE_CLIENTS` entry → JSON → Turnstile → validation → store and email at the same time.

| status | meaning                                                                                                   |
| ------ | --------------------------------------------------------------------------------------------------------- |
| 200    | emailed to the contractor                                                                                 |
| 202    | the email failed; queued and retried every 15 minutes                                                     |
| 400    | bad JSON, over 20,000 characters, or invalid fields (`{ok:false, errors:[{field,reason}]}`)               |
| 403    | the origin is no client's (no CORS header either), or the spam check failed                               |
| 500    | neither mailed nor queued, no complete `QUOTE_CLIENTS` entry for this client, or Turnstile is unreachable |

- **The origin picks the client**, and the `client` field must match it, so one site cannot send as another.
- **`QUOTE_CLIENTS`** is one secret with every client's destination address and Turnstile secret, as JSON keyed
  by slug. The repo is public, so neither belongs in `clients.ts`.
- **Storage:** `quote:<slug>:<id>` in `FORM_LOG`, 90 days. A failed email is also stored under `quote-retry:<id>`.
  To see what is waiting: `npx wrangler kv key list --binding FORM_LOG --prefix quote-retry:`.
- **Retries** share the teaser's cron run, and each kind runs even if the other fails. The free plan allows 50
  outside requests per run: up to 20 for the teaser and 28 for quotes.
- **Warning:** the first time a retry fails, `NOTIFY_TO` gets one email naming the client and request id and
  nothing the visitor typed. It goes through Brevo too, so in a full Brevo outage it arrives only afterwards.
- From the retry after that warning on, the visitor's address is no longer used as reply-to, in case Brevo refuses it.
- **Suspected spam** (the hidden field was filled in) is delivered with `[Possible spam]` in the subject.
- **Not built:** the kit's "got it" email to the customer and its AI-drafted notes.

## Secrets (never in the repo)

Set with `npx wrangler secret put <NAME>`: `BREVO_API_KEY`,
`TURNSTILE_SECRET_KEY`, `NOTIFY_TO`, `NOTIFY_FROM`, and `QUOTE_CLIENTS` once there is a client. The KV namespace id in
wrangler.toml is a binding id, not a credential. See `.dev.vars.example` for
local dev.

## Deploy path

Push to `main` → `.github/workflows/deploy.yml`, one job, in this order:

1. Type-check, then deploy the **test Worker** (`gr8gray-forms-test`) and run a full submission against it.
2. `wrangler versions upload`: the production build exists but takes no traffic.
3. Contract checks against that version's preview URL. Preview URLs use the production KV and secrets,
   so only the side-effect-free specs run here.
4. Promote the same version to 100%.
5. Apply the cron schedule with `wrangler triggers deploy`. Promoting a version does not do this.
6. Confirm `https://forms.gr8gray.dev` answers with this commit in `x-gr8gray-version`.

To roll back: `npx wrangler versions deploy <previous version id>@100%`.

## Test environment

`[env.test]` in wrangler.toml is a separate Worker with its own KV namespace. With
`MAIL_MODE = "dry-run"` it does everything except send: a 200 also carries
`{dryRun: true, mail: {to, subject}}`. All its values are public dummies, and it also accepts
`https://*.gr8gray-site.pages.dev` origins so site previews can submit to it.

Dry-run anywhere else answers 500 `misconfigured`: in production it would accept leads and drop the mail.
Its workers.dev address is kept out of the repo (CI secret `WORKERS_SUBDOMAIN`). Anyone who finds it can write to
the test KV and use up the account's shared KV write limit, which is why a failed log write never stops a lead's email.

## Testing safely

**Every accepted POST to production emails Eric a real lead**, so production only ever gets
side-effect-free checks. Playwright projects:

| project    | runs against                      | covers                                                                 |
| ---------- | --------------------------------- | ---------------------------------------------------------------------- |
| `handler`  | the code in-process, fake env     | dry-run guard, preview origins, KV and mail failures, retries          |
| `contract` | any Worker, production by default | preflight, routing, rejected Turnstile token, bad JSON, version header |
| `happy`    | the test env only                 | a full accepted submission                                             |

- `npm run test:local` starts both configs with `wrangler dev` and runs everything (also in CI on each PR).
- `npx playwright test` runs `handler` plus `contract` against production. `FORMS_BASE_URL` overrides the target.
- `.github/workflows/e2e.yml` runs that weekly, Mondays 14:00 UTC.

## Known traps

- **`forms.gr8gray.dev` is LIVE as of 2026-07-28** — the custom domain is
  attached via the `routes` block in wrangler.toml (`custom_domain = true`),
  and the E2E suite runs green against it in CI. History: the domain had no
  DNS record until 2026-07-28, so every production submission NXDOMAIN'd while
  the worker sat healthy at its `workers.dev` fallback URL.
  If the route block ever disappears from wrangler.toml, that failure mode
  comes back silently.
- "Phase A scope only": no automated SOW-draft generation yet — don't assume
  hooks for it exist.
- Brevo success is status **201**; anything else throws and downgrades the
  response to 202 (lead is queued for retry).
- Field names/enums are mirrored in gr8gray-site: `src/lib/teaserContract.ts`
  (consumed by `Contact.astro` and its e2e suite). This repo's half is
  `src/contract.ts`. The repos cannot import each other — change both in
  lockstep or production submissions start failing 400.
