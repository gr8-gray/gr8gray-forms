import { expect, test } from "@playwright/test";
import { RETRY_PREFIX, TEASER_CONTRACT } from "../src/contract";
import worker, { type Env } from "../src/index";

// Calls the Worker's fetch() in-process with a fake env and fake upstreams:
// the cases a running Worker cannot be put into on demand.

const PREVIEW_ORIGIN = "https://abc123.gr8gray-site.pages.dev";
const SITE_ORIGIN = "https://gr8gray.dev";
const realFetch = globalThis.fetch;

let mailStatus = 201;
/** Brevo answers 400 to any mail that carries a Reply-To. */
let refuseReplyTo = false;
let mailsSent = 0;
let logWrites = 0;
const kv = new Map<string, string>();
let lastLog: { submission: Record<string, unknown> } | undefined;
let lastMail: { textContent: string; replyTo?: { email: string } } | undefined;

const TOKEN = { [TEASER_CONTRACT.turnstileTokenField]: "token" };
/** What the six-field form posts. Must stay accepted: see src/contract.ts. */
const SIX_FIELDS = {
  name_email: "Handler · noreply@example.com",
  one_liner: "handler check",
  success_metric: "n/a",
  deadline: "flexible",
  budget: "unsure",
  examples: "n/a",
  ...TOKEN,
};
/** The least the short form can post. */
const SHORT = {
  name: "Handler",
  email: "noreply@example.com",
  one_liner: "handler check",
  ...TOKEN,
};

test.beforeEach(() => {
  mailStatus = 201;
  refuseReplyTo = false;
  mailsSent = 0;
  logWrites = 0;
  kv.clear();
  lastLog = undefined;
  lastMail = undefined;
  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/siteverify")) return Response.json({ success: true });
    if (url.includes("api.brevo.com")) {
      mailsSent++;
      lastMail = JSON.parse(String(init?.body));
      const refused = refuseReplyTo && lastMail?.replyTo;
      return new Response("{}", { status: refused ? 400 : mailStatus });
    }
    throw new Error(`unexpected request to ${url}`);
  }) as typeof fetch;
});
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

function env(over: Partial<Env> = {}, kvFails: boolean | "retry" = false): Env {
  return {
    FORM_LOG: {
      put: async (key: string, value: string) => {
        const isRetry = key.startsWith(RETRY_PREFIX);
        if (kvFails === true || (kvFails === "retry" && isRetry)) {
          throw new Error("KV write limit exceeded");
        }
        kv.set(key, value);
        if (isRetry) return;
        logWrites++;
        lastLog = JSON.parse(value);
      },
      get: async (key: string) => JSON.parse(kv.get(key) ?? "null"),
      delete: async (key: string) => {
        kv.delete(key);
      },
      list: async ({ prefix }: { prefix: string }) => ({
        keys: [...kv.keys()]
          .filter((k) => k.startsWith(prefix))
          .map((name) => ({ name })),
      }),
    } as unknown as KVNamespace,
    BREVO_API_KEY: "dummy",
    TURNSTILE_SECRET_KEY: "dummy",
    NOTIFY_TO: "notify@example.com",
    NOTIFY_FROM: "forms@example.com",
    ENV_NAME: "prod",
    ...over,
  };
}

function call(
  e: Env,
  origin = SITE_ORIGIN,
  method = "POST",
  payload: Record<string, unknown> = SIX_FIELDS,
) {
  const request = new Request(`https://forms.test${TEASER_CONTRACT.path}`, {
    method,
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: method === "POST" ? JSON.stringify(payload) : undefined,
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

const runSchedule = (e: Env) =>
  worker.scheduled({} as ScheduledController, e, {} as ExecutionContext);
const waiting = () => [...kv.keys()].filter((k) => k.startsWith(RETRY_PREFIX));

test("a failed mail is sent by the next scheduled run, once", async () => {
  mailStatus = 500;
  await call(env());
  expect(waiting()).toHaveLength(1);

  mailStatus = 201;
  mailsSent = 0;
  await runSchedule(env());
  expect(mailsSent).toBe(1);
  expect(lastMail?.textContent).toContain(
    "Name + email: Handler · noreply@example.com",
  );
  expect(lastMail?.textContent).toContain("Delayed:");

  await runSchedule(env());
  expect(mailsSent).toBe(1);
  expect(lastLog).toBeDefined();
});

test("a lead whose retry fails keeps waiting and the run is reported as failed", async () => {
  mailStatus = 500;
  await call(env());
  await expect(runSchedule(env())).rejects.toThrow("1 of 1");
  expect(waiting()).toHaveLength(1);
});

test("one lead that keeps failing does not block the others", async () => {
  mailStatus = 500;
  await call(env());
  kv.set(`${RETRY_PREFIX}0-broken`, "{}");
  mailStatus = 201;
  await expect(runSchedule(env())).rejects.toThrow("1 of 2");
  expect(waiting()).toEqual([`${RETRY_PREFIX}0-broken`]);
});

test("a delivered lead is not queued", async () => {
  await call(env());
  expect(waiting()).toEqual([]);
});

test("a failed mail that cannot be queued is not reported as received", async () => {
  mailStatus = 500;
  const r = await call(env({}, "retry"));
  expect(r.status).toBe(500);
  expect((await r.json()).ok).toBe(false);
});

test("a scheduled dry run outside the test env drops nothing", async () => {
  mailStatus = 500;
  await call(env());
  await expect(runSchedule(env({ MAIL_MODE: "dry-run" }))).rejects.toThrow(
    "misconfigured",
  );
  expect(waiting()).toHaveLength(1);
});

const post = (payload: Record<string, unknown>) =>
  call(env(), SITE_ORIGIN, "POST", payload);

test("the six-field payload is logged and mailed unchanged", async () => {
  expect((await post(SIX_FIELDS)).status).toBe(200);
  const { [TEASER_CONTRACT.turnstileTokenField]: _token, ...fields } =
    SIX_FIELDS;
  expect(lastLog?.submission).toEqual(fields);
  expect(lastMail?.textContent).toContain(
    "Name + email: Handler · noreply@example.com",
  );
});

test("the short payload needs only name, email and one_liner", async () => {
  expect((await post(SHORT)).status).toBe(200);
  expect(lastLog?.submission).toEqual({
    name_email: "Handler <noreply@example.com>",
    one_liner: "handler check",
  });
  expect(lastMail?.textContent).toContain(
    "Name + email: Handler <noreply@example.com>",
  );
  expect(lastMail?.textContent).toContain("Budget: not given");
});

test("optional fields may be blank and are kept when filled in", async () => {
  const blank = { success_metric: "", deadline: "", budget: "", examples: " " };
  expect((await post({ ...SHORT, ...blank })).status).toBe(200);
  expect(lastLog?.submission).not.toHaveProperty("budget");

  const r = await post({ ...SHORT, ...blank, budget: "2to5k" });
  expect(r.status).toBe(200);
  expect(lastLog?.submission.budget).toBe("2to5k");
});

const replyTo: [string, Record<string, unknown>, string | undefined][] = [
  ["the short form's email", SHORT, "noreply@example.com"],
  ["an address in the older field", SIX_FIELDS, "noreply@example.com"],
  [
    "the email, not an address typed as the name",
    { ...SHORT, name: "other@example.com" },
    "noreply@example.com",
  ],
  [
    "nobody when the older field has no address",
    { ...SIX_FIELDS, name_email: "Handler, call me" },
    undefined,
  ],
  [
    "nobody rather than part of an address",
    { ...SHORT, email: "joséa@example.com" },
    undefined,
  ],
];
for (const [who, payload, email] of replyTo) {
  test(`a reply goes to ${who}`, async () => {
    expect((await post(payload)).status).toBe(200);
    expect(lastMail?.replyTo).toEqual(email ? { email } : undefined);
  });
}

test("a retried mail also replies to the visitor", async () => {
  mailStatus = 500;
  await post(SHORT);
  mailStatus = 201;
  await runSchedule(env());
  expect(lastMail?.replyTo).toEqual({ email: "noreply@example.com" });
});

test("a lead whose address Brevo refuses is still mailed, without Reply-To", async () => {
  refuseReplyTo = true;
  expect((await post(SHORT)).status).toBe(200);
  expect(mailsSent).toBe(2);
  expect(lastMail).not.toHaveProperty("replyTo");
  expect(waiting()).toEqual([]);
});

const refused: [string, Record<string, unknown>, string[]][] = [
  ["no contact at all", { name: "", email: "" }, ["name", "email"]],
  ["a name without an email", { email: undefined }, ["email"]],
  ["an email that is not an address", { email: "call me" }, ["email"]],
  ["no one_liner", { one_liner: " " }, ["one_liner"]],
  ["an unknown budget", { budget: "lots" }, ["budget"]],
  ["an unknown deadline", { deadline: "soon" }, ["deadline"]],
  ["a non-string optional field", { examples: 7 }, ["examples"]],
  [
    "over-long text",
    { name: "x".repeat(101), examples: "x".repeat(1001) },
    ["name", "examples"],
  ],
];
for (const [what, change, fields] of refused) {
  test(`${what} is refused with 400 and no side effect`, async () => {
    const r = await post({ ...SHORT, ...change });
    expect(r.status).toBe(400);
    const { errors } = (await r.json()) as { errors: { field: string }[] };
    expect(errors.map((e) => e.field)).toEqual(fields);
    expect(logWrites + mailsSent).toBe(0);
  });
}
