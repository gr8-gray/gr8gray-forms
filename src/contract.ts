/**
 * contract.ts — THE WORKER HALF OF A TWO-REPO CONTRACT.
 *
 * The other half lives in the `gr8-gray/gr8gray-site` repo:
 *   gr8gray-site/src/lib/teaserContract.ts   (single source for the site)
 *     consumed by src/components/Contact.astro (form markup) and
 *     e2e/contact-form.spec.ts (asserts the rendered DOM matches it).
 *
 * Field names, max lengths, and enum values here MUST match that file
 * exactly — they change in LOCKSTEP. The repos cannot import each other;
 * this comment pair and the two e2e suites are the only guard. Drift means
 * production submissions 400 while the site still looks fine.
 *
 * validate() in src/index.ts reads everything from TEASER_CONTRACT — do not
 * re-introduce literals there.
 */

export const TEASER_CONTRACT = {
  /** The Worker's only route. Everything else 404s. */
  path: "/teaser",

  /** Max lengths for the free-text fields. The site mirrors these as
   * `maxlength` attributes, so the Worker rejecting one usually means the
   * two repos drifted.
   *
   * Required: `one_liner` and a contact, which is either `name` + `email` (the
   * short form) or the single `name_email` field of the older six-field form.
   * The older one stays accepted because the repos deploy separately and
   * visitors keep old pages open. `name_email` wins when both are present.
   * Every other field may be missing or blank. */
  fieldMax: {
    name: 100,
    email: 254,
    name_email: 200,
    one_liner: 500,
    success_metric: 500,
    examples: 1000,
  },

  /** Shape of `email`, mirrored by the site as a `pattern` attribute.
   * `name_email` is free text and is not checked against this. */
  emailPattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,

  /** Enum allowlists, checked only when the field is filled in. Order matches
   * the site's rendered <option> order.
   * Trap: budget value names are historical ("lt2k") while the site's labels
   * say $2.5K — the VALUES are the wire contract, labels are site copy. */
  enums: {
    deadline: ["hard", "soft", "flexible"],
    budget: ["lt2k", "2to5k", "5to10k", "10to25k", "gt25k", "unsure"],
  },

  /** Hidden field the Turnstile widget injects client-side; verified FIRST,
   * before validation, KV, or email — that ordering is what makes the e2e
   * suite side-effect-free (see docs/ARCHITECTURE.md "Testing safely"). */
  turnstileTokenField: "cf-turnstile-response",

  /** Response status contract — documented in docs/ARCHITECTURE.md
   * ("Request contract") and README.md, and handled by the site's inline
   * submit script (it branches on r.ok only). */
  status: {
    ok: 200,
    savedButEmailFailed: 202,
    preflight: 204,
    badRequest: 400,
    turnstileRejected: 403,
    notFound: 404,
    /** Dry-run mail outside the test env, or a lead neither mailed nor queued for retry. */
    serverError: 500,
  },
} as const;

/** Fallback + canonical origin echoed when the request Origin isn't allowed. */
export const CANONICAL_SITE_ORIGIN = "https://gr8gray.dev";

/** Browser origins allowed to POST. Cross-repo trap that CANNOT be
 * single-sourced: every origin the site is actually served from (apex, www,
 * local dev) must be listed here or the browser silently blocks the form.
 * See docs/ARCHITECTURE.md "Request contract" (CORS allowlist). */
export const ORIGIN_ALLOWLIST = [
  CANONICAL_SITE_ORIGIN,
  "https://www.gr8gray.dev",
  "http://localhost:4321",
] as const;

/** Preview deployments of the site. Honoured only when ENV_NAME is "test". */
export const TEST_ORIGIN_PATTERN =
  /^https:\/\/[a-z0-9-]+\.gr8gray-site\.pages\.dev$/;

/** KV keys of leads whose email failed; the scheduled run sends and deletes them.
 * Not part of the site contract. It is here because the Workers runtime refuses
 * a main module that exports anything but handlers. */
export const RETRY_PREFIX = "retry:";

export type DeadlineValue = (typeof TEASER_CONTRACT.enums.deadline)[number];
export type BudgetValue = (typeof TEASER_CONTRACT.enums.budget)[number];
