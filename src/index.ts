/**
 * gr8gray-forms — Cloudflare Worker
 *
 * Receives teaser-form submissions from gr8gray.dev, validates them
 * (Turnstile + schema), writes an audit log to KV, and emails Eric via Brevo.
 *
 * Phase A scope only — no Claude API integration, no SOW generation.
 *
 * The request/response contract (field names, max lengths, enums, statuses)
 * is single-sourced in src/contract.ts — the cross-repo lockstep half of
 * gr8gray-site's src/lib/teaserContract.ts. Read its header before editing.
 */

import {
  type BudgetValue,
  CANONICAL_SITE_ORIGIN,
  type DeadlineValue,
  ORIGIN_ALLOWLIST,
  RETRY_PREFIX,
  TEASER_CONTRACT,
  TEST_ORIGIN_PATTERN,
} from "./contract";

export interface Env {
  FORM_LOG: KVNamespace;
  BREVO_API_KEY: string;
  TURNSTILE_SECRET_KEY: string;
  NOTIFY_TO: string;
  NOTIFY_FROM: string;
  /** "dry-run" answers with the mail instead of sending it; refused outside the test env. */
  MAIL_MODE?: "live" | "dry-run";
  ENV_NAME?: "prod" | "test";
  /** Commit this build came from; set by the deploy workflow. */
  GIT_SHA?: string;
}

/** Each retry is up to two outside requests, and the free plan allows 50 per run. */
const RETRIES_PER_RUN = 25;
const LEAD_TTL_SECONDS = 60 * 60 * 24 * 365; // 1 year

type AuditEntry = {
  id: string;
  submitted_at: string;
  remoteip: string | null;
  user_agent: string | null;
  submission: TeaserSubmission;
};

const STATUS = TEASER_CONTRACT.status;

type FieldError = { field: string; reason: string };

type TeaserSubmission = {
  /** The visitor's contact as one string, whichever form it arrived in. */
  name_email: string;
  one_liner: string;
  success_metric?: string;
  deadline?: DeadlineValue;
  budget?: BudgetValue;
  examples?: string;
};

const ALLOWED_ORIGINS: ReadonlySet<string> = new Set(ORIGIN_ALLOWLIST);

function isAllowedOrigin(origin: string, env: Env): boolean {
  return (
    ALLOWED_ORIGINS.has(origin) ||
    (env.ENV_NAME === "test" && TEST_ORIGIN_PATTERN.test(origin))
  );
}

function corsHeaders(origin: string | null, env: Env): Record<string, string> {
  // Unknown/missing Origin still gets a valid header (the canonical site) so
  // the response is never CORS-malformed; the browser enforces the mismatch.
  const allowed =
    origin && isAllowedOrigin(origin, env) ? origin : CANONICAL_SITE_ORIGIN;
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function validate(payload: Record<string, unknown>):
  | {
      ok: true;
      data: TeaserSubmission;
    }
  | { ok: false; errors: FieldError[] } {
  const errors: FieldError[] = [];
  const { fieldMax, enums, emailPattern } = TEASER_CONTRACT;

  /** Missing and blank mean the same: a form posts "" for an untouched field. */
  function isBlank(name: string): boolean {
    const v = payload[name];
    return v == null || (typeof v === "string" && v.trim().length === 0);
  }

  function strField(name: string, max: number): string {
    const v = payload[name];
    if (typeof v !== "string" || v.trim().length === 0) {
      errors.push({ field: name, reason: "required" });
      return "";
    }
    if (v.length > max) {
      errors.push({ field: name, reason: `max length ${max}` });
      return v.slice(0, max);
    }
    return v.trim();
  }

  function enumField<T extends readonly string[]>(
    name: string,
    allowed: T,
  ): T[number] {
    const v = payload[name];
    if (typeof v !== "string" || !allowed.includes(v as T[number])) {
      errors.push({
        field: name,
        reason: `must be one of ${allowed.join("|")}`,
      });
      return allowed[0];
    }
    return v as T[number];
  }

  /** `name` + `email`, or the older single field (see src/contract.ts). */
  function contact(): string {
    if (!isBlank("name_email")) {
      return strField("name_email", fieldMax.name_email);
    }
    const name = strField("name", fieldMax.name);
    const email = strField("email", fieldMax.email);
    if (email && !emailPattern.test(email)) {
      errors.push({ field: "email", reason: "must be an email address" });
    }
    return `${name} <${email}>`;
  }

  const optional = <T>(name: string, read: () => T): T | undefined =>
    isBlank(name) ? undefined : read();

  const data: TeaserSubmission = {
    name_email: contact(),
    one_liner: strField("one_liner", fieldMax.one_liner),
    success_metric: optional("success_metric", () =>
      strField("success_metric", fieldMax.success_metric),
    ),
    deadline: optional("deadline", () => enumField("deadline", enums.deadline)),
    budget: optional("budget", () => enumField("budget", enums.budget)),
    examples: optional("examples", () =>
      strField("examples", fieldMax.examples),
    ),
  };

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, data };
}

async function verifyTurnstile(
  token: string,
  secret: string,
  remoteip: string | null,
): Promise<boolean> {
  if (!token) return false;
  const body = new URLSearchParams({ secret, response: token });
  if (remoteip) body.set("remoteip", remoteip);
  const r = await fetch(
    "https://challenges.cloudflare.com/turnstile/v0/siteverify",
    { method: "POST", body },
  );
  if (!r.ok) return false;
  const result = (await r.json()) as { success?: boolean };
  return result.success === true;
}

/** The visitor's address, or undefined when the contact holds none that is safe
 * to use. The last one wins: the short form is stored as `name <email>`. */
function replyAddress(contact: string): string | undefined {
  return contact
    .split(/[\s<>()[\],;:"·|/]+/)
    .map((word) => word.replace(/\.+$/, ""))
    .filter((word) =>
      /^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(word),
    )
    .at(-1);
}

async function sendEmail(
  env: Env,
  submission: TeaserSubmission,
  meta: {
    id: string;
    remoteip: string | null;
    userAgent: string | null;
    /** Set on a retry: when the visitor really sent it. */
    delayedSince?: string;
  },
): Promise<{ to: string; subject: string; replyTo?: string }> {
  const lines = [
    `New gr8gray.dev teaser submission`,
    `ID: ${meta.id}`,
    ...(meta.delayedSince
      ? [`Delayed: sent by the visitor at ${meta.delayedSince}`]
      : []),
    `IP: ${meta.remoteip ?? "n/a"}`,
    `UA: ${meta.userAgent ?? "n/a"}`,
    ``,
    `Name + email: ${submission.name_email}`,
    `One-liner: ${submission.one_liner}`,
    `Success metric (90d): ${submission.success_metric ?? "not given"}`,
    `Timeline: ${submission.deadline ?? "not given"}`,
    `Budget: ${submission.budget ?? "not given"}`,
    `Examples: ${submission.examples ?? "not given"}`,
  ];
  const text = lines.join("\n");
  const mail = {
    to: env.NOTIFY_TO,
    subject: `[gr8gray.dev] ${submission.one_liner.slice(0, 60)}`,
    replyTo: replyAddress(submission.name_email),
  };
  if (env.MAIL_MODE === "dry-run") return mail;

  const send = (replyTo?: string) =>
    fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": env.BREVO_API_KEY,
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        sender: { email: env.NOTIFY_FROM, name: "gr8gray.dev" },
        to: [{ email: mail.to }],
        ...(replyTo ? { replyTo: { email: replyTo } } : {}),
        subject: mail.subject,
        htmlContent: `<pre>${text.replace(/[&<>]/g, (c) =>
          c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;",
        )}</pre>`,
        textContent: text,
      }),
    });

  let r = await send(mail.replyTo);
  // An address Brevo refuses must not cost the lead: every retry would fail too.
  if (r.status === 400 && mail.replyTo) r = await send();

  if (r.status !== 201) {
    const body = await r.text();
    throw new Error(`Brevo ${r.status}: ${body}`);
  }
  return mail;
}

/** Sends every waiting lead. Throws if any is still waiting, so the run shows as failed in Cloudflare. */
async function retryFailedMail(env: Env): Promise<void> {
  // A dry run in production would delete the waiting leads without sending them.
  if (env.MAIL_MODE === "dry-run" && env.ENV_NAME !== "test") {
    throw new Error("misconfigured: dry-run mail outside the test env");
  }
  const { keys } = await env.FORM_LOG.list({
    prefix: RETRY_PREFIX,
    limit: RETRIES_PER_RUN,
  });
  let failed = 0;
  for (const { name } of keys) {
    try {
      const entry = await env.FORM_LOG.get<AuditEntry>(name, "json");
      if (!entry) continue; // already sent: KV lists can lag behind deletes
      await sendEmail(env, entry.submission, {
        id: entry.id,
        remoteip: entry.remoteip,
        userAgent: entry.user_agent,
        delayedSince: entry.submitted_at,
      });
      await env.FORM_LOG.delete(name);
    } catch (err) {
      failed++;
      console.error("email retry failed", name, err);
    }
  }
  if (failed > 0) {
    throw new Error(`${failed} of ${keys.length} waiting leads not sent`);
  }
}

async function handle(request: Request, env: Env): Promise<Response> {
  const origin = request.headers.get("Origin");
  const cors = corsHeaders(origin, env);

  // A dry run in production would accept leads and silently drop the mail.
  if (env.MAIL_MODE === "dry-run" && env.ENV_NAME !== "test") {
    return Response.json(
      { ok: false, error: "misconfigured" },
      { status: STATUS.serverError, headers: cors },
    );
  }

  if (request.method === "OPTIONS") {
    return new Response(null, { status: STATUS.preflight, headers: cors });
  }

  const url = new URL(request.url);
  if (url.pathname !== TEASER_CONTRACT.path || request.method !== "POST") {
    return new Response("not found", {
      status: STATUS.notFound,
      headers: cors,
    });
  }

  let payload: Record<string, unknown>;
  try {
    payload = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { ok: false, error: "invalid json" },
      { status: STATUS.badRequest, headers: cors },
    );
  }

  const token =
    (payload[TEASER_CONTRACT.turnstileTokenField] as string | undefined) ?? "";
  const remoteip = request.headers.get("CF-Connecting-IP");

  const turnstileOk = await verifyTurnstile(
    token,
    env.TURNSTILE_SECRET_KEY,
    remoteip,
  );
  if (!turnstileOk) {
    return Response.json(
      { ok: false, error: "turnstile failed" },
      { status: STATUS.turnstileRejected, headers: cors },
    );
  }

  const validation = validate(payload);
  if (!validation.ok) {
    return Response.json(
      { ok: false, errors: validation.errors },
      { status: STATUS.badRequest, headers: cors },
    );
  }

  const submittedAt = new Date().toISOString();
  const id = `${submittedAt}-${crypto.randomUUID().slice(0, 8)}`;

  const auditEntry: AuditEntry = {
    id,
    submitted_at: submittedAt,
    remoteip,
    user_agent: request.headers.get("User-Agent"),
    submission: validation.data,
  };

  // KV write happens BEFORE the email so the lead survives a Brevo outage.
  // TTL documented in docs/ARCHITECTURE.md "Where submissions go" — keep in sync.
  // A failed write (an outage, the daily write limit) must not cost the email.
  try {
    await env.FORM_LOG.put(id, JSON.stringify(auditEntry), {
      expirationTtl: LEAD_TTL_SECONDS,
    });
  } catch (err) {
    console.error("audit log write failed", err);
  }

  let mail: Awaited<ReturnType<typeof sendEmail>>;
  try {
    mail = await sendEmail(env, validation.data, {
      id,
      remoteip,
      userAgent: request.headers.get("User-Agent"),
    });
  } catch (err) {
    console.error("email send failed", err);
    try {
      await env.FORM_LOG.put(RETRY_PREFIX + id, JSON.stringify(auditEntry), {
        expirationTtl: LEAD_TTL_SECONDS,
      });
    } catch (queueErr) {
      console.error("retry could not be queued", queueErr);
      // Nothing will send this lead, so the site must tell the visitor to email instead.
      return Response.json(
        { ok: false, error: "submission could not be delivered" },
        { status: STATUS.serverError, headers: cors },
      );
    }
    return Response.json(
      {
        ok: true,
        warning: "submission saved but email delivery failed; will retry",
      },
      { status: STATUS.savedButEmailFailed, headers: cors },
    );
  }

  return Response.json(
    env.MAIL_MODE === "dry-run"
      ? { ok: true, id, dryRun: true, mail }
      : { ok: true, id },
    { status: STATUS.ok, headers: cors },
  );
}

export default {
  async fetch(
    request: Request,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<Response> {
    const response = await handle(request, env);
    response.headers.set("x-gr8gray-version", env.GIT_SHA ?? "unversioned");
    return response;
  },
  async scheduled(
    _controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    await retryFailedMail(env);
  },
} satisfies ExportedHandler<Env>;
