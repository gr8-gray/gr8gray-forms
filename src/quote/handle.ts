/**
 * POST /quote: quote requests from contractor sites. Kept apart from the teaser
 * form so that a mistake here cannot break it. See docs/ARCHITECTURE.md
 * "Quote requests".
 */
import type { Env } from "../index";
import { sendBrevo, verifyTurnstile } from "../upstream";
import { CLIENTS, type Client, TEST_CLIENTS } from "./clients";
import {
  type QuoteRequest,
  STATUS,
  TOKEN_FIELD,
  validateQuote,
} from "./contract";
import { type Mail, originalMail, stuckMail } from "./mail";

export const LEAD_PREFIX = "quote:";
/** Requests whose email failed. Must not start with LEAD_PREFIX. */
export const QUOTE_RETRY_PREFIX = "quote-retry:";

const KEEP_SECONDS = 60 * 60 * 24 * 90; // 90 days
const MAX_BODY = 20_000;
/** The site gives up after 15 seconds, so both waits together stay under that. */
const TURNSTILE_WAIT_MS = 4_000;
const MAIL_WAIT_MS = 8_000;
/** Outside requests per scheduled run. The free plan allows 50 for the whole
 * run, and the teaser's retries use up to 20 of them (src/index.ts). */
const REQUESTS_PER_RUN = 28;

type Delivery = { to: string; turnstileSecret: string };
type QueuedQuote = {
  id: string;
  submitted_at: string;
  request: QuoteRequest;
  /** The operator has been told that this one is stuck. */
  warned?: boolean;
};

const clientsFor = (env: Env): readonly Client[] =>
  env.ENV_NAME === "test" ? TEST_CLIENTS : CLIENTS;

/** Throws when the client has no complete entry: better a visible failure than
 * a request that reaches nobody. */
function deliveryFor(env: Env, slug: string): Delivery {
  let all: Record<string, Partial<Delivery>>;
  try {
    all = JSON.parse(env.QUOTE_CLIENTS ?? "{}");
  } catch {
    // The parser's own message would quote the secret into the logs.
    throw new Error("QUOTE_CLIENTS is not valid JSON");
  }
  const { to, turnstileSecret } = all[slug] ?? {};
  if (!to || !turnstileSecret)
    throw new Error(`QUOTE_CLIENTS has no complete entry for ${slug}`);
  return { to, turnstileSecret };
}

/** A dry run in production would accept requests and silently drop the mail. */
function refuseStrayDryRun(env: Env): void {
  if (env.MAIL_MODE === "dry-run" && env.ENV_NAME !== "test")
    throw new Error("misconfigured: dry-run mail outside the test env");
}

async function send(
  env: Env,
  to: string,
  senderName: string,
  mail: Mail,
): Promise<void> {
  if (env.MAIL_MODE === "dry-run") return;
  await sendBrevo(
    env.BREVO_API_KEY,
    {
      sender: { email: env.NOTIFY_FROM, name: senderName },
      to: [{ email: to }],
      ...(mail.replyTo ? { replyTo: { email: mail.replyTo } } : {}),
      subject: mail.subject,
      textContent: mail.text,
    },
    AbortSignal.timeout(MAIL_WAIT_MS),
  );
}

const expiryOf = (submittedAt: string) => ({
  expiration: Math.floor(Date.parse(submittedAt) / 1000) + KEEP_SECONDS,
});

async function readPayload(
  request: Request,
): Promise<Record<string, unknown> | undefined> {
  const body = await request.text();
  if (body.length > MAX_BODY) return undefined;
  try {
    const parsed: unknown = JSON.parse(body);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

type Answer = { status: number; body: object };
const failed = (status: number, error: string): Answer => ({
  status,
  body: { ok: false, error },
});

async function accept(
  request: Request,
  env: Env,
  client: Client,
): Promise<Answer> {
  refuseStrayDryRun(env);
  const delivery = deliveryFor(env, client.slug);

  const payload = await readPayload(request);
  if (!payload) return failed(STATUS.badRequest, "invalid json");

  const token = payload[TOKEN_FIELD];
  const human = await verifyTurnstile(
    typeof token === "string" ? token : "",
    delivery.turnstileSecret,
    request.headers.get("CF-Connecting-IP"),
    AbortSignal.timeout(TURNSTILE_WAIT_MS),
  );
  if (!human) return failed(STATUS.refused, "turnstile failed");

  const check = validateQuote(payload, {
    slug: client.slug,
    trade: client.trade,
    services: client.services.map((s) => s.id),
  });
  if (!check.ok) return { status: STATUS.badRequest, body: check };

  const submittedAt = new Date().toISOString();
  const id = `${submittedAt}-${crypto.randomUUID().slice(0, 8)}`;
  const queued: QueuedQuote = {
    id,
    submitted_at: submittedAt,
    request: check.data,
  };
  const value = JSON.stringify(queued);
  const mail = originalMail(check.data, client);

  // Both at once: neither a slow store nor a mail outage can lose it alone.
  const [stored, sent] = await Promise.allSettled([
    env.FORM_LOG.put(
      `${LEAD_PREFIX}${client.slug}:${id}`,
      value,
      expiryOf(submittedAt),
    ),
    send(env, delivery.to, client.name, mail),
  ]);
  if (stored.status === "rejected")
    console.error("quote store failed", id, stored.reason);
  if (sent.status === "fulfilled")
    return {
      status: STATUS.ok,
      body:
        env.MAIL_MODE === "dry-run"
          ? {
              ok: true,
              id,
              dryRun: true,
              mail: { to: delivery.to, subject: mail.subject },
            }
          : { ok: true, id },
    };

  console.error("quote email failed", id, sent.reason);
  // If this throws, nothing would ever send the request: the visitor gets a 500.
  await env.FORM_LOG.put(QUOTE_RETRY_PREFIX + id, value, expiryOf(submittedAt));
  return { status: STATUS.storedNotSent, body: { ok: true, id } };
}

/** Never throws. `clients` is a parameter for the tests only. */
export async function handleQuote(
  request: Request,
  env: Env,
  clients: readonly Client[] = clientsFor(env),
): Promise<Response> {
  const origin = request.headers.get("Origin");
  const client = clients.find((c) => origin && c.origins.includes(origin));
  // An unknown origin gets no allow header, so its browser hides the answer.
  const headers: Record<string, string> = { Vary: "Origin" };
  if (client && origin) headers["Access-Control-Allow-Origin"] = origin;

  if (request.method === "OPTIONS")
    return new Response(null, {
      status: 204,
      headers: {
        ...headers,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "86400",
      },
    });
  if (request.method !== "POST")
    return new Response("not found", { status: 404, headers });

  let answer: Answer;
  if (!client) answer = failed(STATUS.refused, "unknown site");
  else
    try {
      answer = await accept(request, env, client);
    } catch (err) {
      console.error("quote request failed", client.slug, err);
      answer = failed(STATUS.serverError, "request could not be delivered");
    }
  return Response.json(answer.body, { status: answer.status, headers });
}

/**
 * Sends waiting requests, oldest first, until the run's share of outside
 * requests is spent. Throws if any it tried is still waiting, so the run shows
 * as failed in Cloudflare.
 */
export async function retryQuotes(
  env: Env,
  clients: readonly Client[] = clientsFor(env),
): Promise<void> {
  refuseStrayDryRun(env);
  const { keys } = await env.FORM_LOG.list({
    prefix: QUOTE_RETRY_PREFIX,
    limit: 100,
  });
  let budget = REQUESTS_PER_RUN;
  let tried = 0;
  let stuck = 0;
  for (const { name } of keys) {
    if (budget < 2) break; // one for the request, one for a warning
    const entry = await env.FORM_LOG.get<QueuedQuote>(name, "json");
    if (!entry) continue; // already sent: KV lists can lag behind deletes
    tried++;
    const slug = entry.request.client;
    try {
      const client = clients.find((c) => c.slug === slug);
      if (!client) throw new Error(`no client ${slug}`);
      const { to } = deliveryFor(env, slug);
      budget--;
      await send(
        env,
        to,
        client.name,
        originalMail(entry.request, client, {
          since: entry.submitted_at,
          // The address is whatever the visitor typed. If a retry with it has
          // failed, it may be the reason.
          dropReplyTo: entry.warned === true,
        }),
      );
      await env.FORM_LOG.delete(name);
    } catch (err) {
      stuck++;
      console.error("quote retry failed", name, err);
      if (entry.warned) continue;
      try {
        budget--;
        await send(
          env,
          env.NOTIFY_TO,
          "gr8gray-forms",
          stuckMail(slug, entry.id, entry.submitted_at),
        );
        await env.FORM_LOG.put(
          name,
          JSON.stringify({ ...entry, warned: true }),
          expiryOf(entry.submitted_at),
        );
      } catch (warnErr) {
        console.error("quote warning failed", name, warnErr);
      }
    }
  }
  if (stuck > 0)
    throw new Error(`${stuck} of ${tried} waiting quote requests not sent`);
}
