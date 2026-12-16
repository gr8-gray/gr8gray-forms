import { expect, test } from "@playwright/test";
import { TEASER_CONTRACT } from "../src/contract";
import worker, { type Env } from "../src/index";

// Calls the Worker's fetch() in-process with a fake env and fake upstreams:
// the cases a running Worker cannot be put into on demand.

const PREVIEW_ORIGIN = "https://abc123.gr8gray-site.pages.dev";
const SITE_ORIGIN = "https://gr8gray.dev";
const realFetch = globalThis.fetch;

let mailStatus = 201;
let mailsSent = 0;
let logWrites = 0;

test.beforeEach(() => {
  mailStatus = 201;
  mailsSent = 0;
  logWrites = 0;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/siteverify")) return Response.json({ success: true });
    if (url.includes("api.brevo.com")) {
      mailsSent++;
      return new Response("{}", { status: mailStatus });
    }
    throw new Error(`unexpected request to ${url}`);
  }) as typeof fetch;
});
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

function env(over: Partial<Env> = {}, kvFails = false): Env {
  return {
    FORM_LOG: {
      put: async () => {
        if (kvFails) throw new Error("KV write limit exceeded");
        logWrites++;
      },
    } as unknown as KVNamespace,
    BREVO_API_KEY: "dummy",
    TURNSTILE_SECRET_KEY: "dummy",
    NOTIFY_TO: "notify@example.com",
    NOTIFY_FROM: "forms@example.com",
    ENV_NAME: "prod",
    ...over,
  };
}

function call(e: Env, origin = SITE_ORIGIN, method = "POST") {
  const request = new Request(`https://forms.test${TEASER_CONTRACT.path}`, {
    method,
    headers: { Origin: origin, "Content-Type": "application/json" },
    body:
      method === "POST"
        ? JSON.stringify({
            name_email: "Handler · noreply@example.com",
            one_liner: "handler check",
            success_metric: "n/a",
            deadline: "flexible",
            budget: "unsure",
            examples: "n/a",
            [TEASER_CONTRACT.turnstileTokenField]: "token",
          })
        : undefined,
  });
  return worker.fetch(request, e, {} as ExecutionContext);
}

test("production sends one real mail and never says dryRun", async () => {
  const r = await call(env());
  expect(r.status).toBe(200);
  expect(mailsSent).toBe(1);
  expect(await r.json()).not.toHaveProperty("dryRun");
});

test("the test env writes the log but sends no mail", async () => {
  const r = await call(env({ ENV_NAME: "test", MAIL_MODE: "dry-run" }));
  expect(r.status).toBe(200);
  expect(logWrites).toBe(1);
  expect(mailsSent).toBe(0);
});

for (const ENV_NAME of ["prod", undefined] as const) {
  test(`dry-run outside the test env returns 500 (ENV_NAME ${ENV_NAME})`, async () => {
    const r = await call(env({ ENV_NAME, MAIL_MODE: "dry-run" }));
    expect(r.status).toBe(500);
    expect(await r.json()).toEqual({ ok: false, error: "misconfigured" });
    expect(logWrites + mailsSent).toBe(0);
  });
}

test("only the test env allows preview origins", async () => {
  const allowed = async (e: Env, origin: string) =>
    (await call(e, origin, "OPTIONS")).headers.get(
      "Access-Control-Allow-Origin",
    );
  const testEnv = env({ ENV_NAME: "test", MAIL_MODE: "dry-run" });
  expect(await allowed(testEnv, PREVIEW_ORIGIN)).toBe(PREVIEW_ORIGIN);
  expect(await allowed(env(), PREVIEW_ORIGIN)).toBe(SITE_ORIGIN);
  for (const lookalike of [
    "https://abc123.gr8gray-site.pages.dev.evil.example",
    "https://evil-gr8gray-site.pages.dev",
    "http://abc123.gr8gray-site.pages.dev",
  ]) {
    expect(await allowed(testEnv, lookalike), lookalike).toBe(SITE_ORIGIN);
  }
});

test("a failed log write still emails the lead", async () => {
  const r = await call(env({}, true));
  expect(r.status).toBe(200);
  expect(mailsSent).toBe(1);
});

test("a lead that is neither logged nor mailed is not reported as received", async () => {
  mailStatus = 500;
  const r = await call(env({}, true));
  expect(r.status).toBe(500);
  expect((await r.json()).ok).toBe(false);
});

test("a logged lead whose mail failed is 202, as before", async () => {
  mailStatus = 500;
  const r = await call(env());
  expect(r.status).toBe(202);
  expect(logWrites).toBe(1);
});
