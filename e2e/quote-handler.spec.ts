import { expect, test } from "@playwright/test";
import { RETRY_PREFIX } from "../src/contract";
import worker, { type Env } from "../src/index";
import { CLIENTS, TEST_CLIENTS } from "../src/quote/clients";
import { TOKEN_FIELD, TRAP_FIELD } from "../src/quote/contract";
import {
  handleQuote,
  LEAD_PREFIX,
  QUOTE_RETRY_PREFIX,
  retryQuotes,
} from "../src/quote/handle";

// /quote in-process, with a fake env and fake upstreams.

const ORIGIN = "https://sample-fence.example";
const OTHER_ORIGIN = "https://other-client.example";
const CONTRACTOR = "contractor@example.com";
const OPERATOR = "notify@example.com";
const CLIENTS_UNDER_TEST = [
  ...TEST_CLIENTS,
  { ...TEST_CLIENTS[0], slug: "other-client", origins: [OTHER_ORIGIN] },
];
const SECRETS = {
  "sample-fence": { to: CONTRACTOR, turnstileSecret: "sample-secret" },
  "other-client": { to: "other@example.com", turnstileSecret: "other-secret" },
};
const VALID = {
  client: "sample-fence",
  service: "gates",
  q_length: "lt50",
  q_gates: "1",
  q_removal: "no",
  timing: "month",
  details: "The side gate <b>sticks</b>.",
  zip: "70005",
  name: "Pat Visitor",
  phone: "504 555 0111",
  email: "pat@example.com",
  contactBy: "email",
  [TRAP_FIELD]: "",
  [TOKEN_FIELD]: "token",
};

type SentMail = {
  to: { email: string }[];
  replyTo?: { email: string };
  subject: string;
  textContent: string;
  htmlContent?: string;
};
const kv = new Map<string, string>();
const puts: { key: string; options: KVNamespacePutOptions }[] = [];
/** Messages the mail service took. */
let mails: SentMail[] = [];
/** Every message offered to it. */
let offered: SentMail[] = [];
let requests: string[] = [];
let siteverifySecret: string | null = null;
let human = true;
/** Decides whether the mail service takes a message. */
let accepts: (m: SentMail) => boolean = () => true;
/** Key prefixes whose writes fail. */
let failingWrites: string[] = [];
const realFetch = globalThis.fetch;

test.beforeEach(() => {
  kv.clear();
  puts.length = 0;
  mails = [];
  offered = [];
  requests = [];
  siteverifySecret = null;
  human = true;
  accepts = () => true;
  failingWrites = [];
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    requests.push(input);
    if (input.includes("/siteverify")) {
      siteverifySecret = new URLSearchParams(String(init?.body)).get("secret");
      return Response.json({ success: human });
    }
    if (input.includes("api.brevo.com")) {
      const mail = JSON.parse(String(init?.body)) as SentMail;
      offered.push(mail);
      if (!accepts(mail)) return new Response("{}", { status: 500 });
      mails.push(mail);
      return new Response("{}", { status: 201 });
    }
    throw new Error(`unexpected request to ${input}`);
  }) as typeof fetch;
});
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

const env = (over: Partial<Env> = {}): Env => ({
  FORM_LOG: {
    put: async (key: string, value: string, options: KVNamespacePutOptions) => {
      if (failingWrites.some((p) => key.startsWith(p)))
        throw new Error("KV write limit exceeded");
      puts.push({ key, options });
      kv.set(key, value);
    },
    get: async (key: string) => JSON.parse(kv.get(key) ?? "null"),
    delete: async (key: string) => void kv.delete(key),
    list: async ({ prefix, limit }: { prefix: string; limit: number }) => ({
      keys: [...kv.keys()]
        .filter((k) => k.startsWith(prefix))
        .sort()
        .slice(0, limit)
        .map((name) => ({ name })),
    }),
  } as unknown as KVNamespace,
  BREVO_API_KEY: "dummy",
  TURNSTILE_SECRET_KEY: "teaser-secret",
  NOTIFY_TO: OPERATOR,
  NOTIFY_FROM: "forms@example.com",
  ENV_NAME: "prod",
  QUOTE_CLIENTS: JSON.stringify(SECRETS),
  ...over,
});

const requestFor = (
  body: unknown,
  { origin = ORIGIN as string | null, method = "POST" } = {},
) =>
  new Request("https://forms.test/quote", {
    method,
    headers: origin ? { Origin: origin } : {},
    body:
      method === "POST"
        ? typeof body === "string"
          ? body
          : JSON.stringify(body)
        : undefined,
  });
const post = (
  change: Record<string, unknown> = {},
  e = env(),
  origin: string | null = ORIGIN,
) =>
  handleQuote(
    requestFor({ ...VALID, ...change }, { origin }),
    e,
    CLIENTS_UNDER_TEST,
  );
const keys = (prefix: string) =>
  [...kv.keys()].filter((k) => k.startsWith(prefix));
const nothingHappened = () => {
  expect([...kv.keys()]).toEqual([]);
  expect(mails).toEqual([]);
};
const runRetries = (e = env()) => retryQuotes(e, CLIENTS_UNDER_TEST);

test("a request is mailed to that contractor as plain text, with reply-to the visitor", async () => {
  const r = await post();
  expect(r.status).toBe(200);
  expect(r.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
  expect(mails).toHaveLength(1);
  const [mail] = mails;
  expect(mail.to).toEqual([{ email: CONTRACTOR }]);
  expect(mail.replyTo).toEqual({ email: "pat@example.com" });
  expect(mail.subject).toBe("Quote request: Pat Visitor, 70005");
  expect(mail).not.toHaveProperty("htmlContent");
  for (const line of [
    "Job: Gates",
    "About how much fence? Under 50 ft",
    "Is there an old fence to remove? No",
    "When: In the next month",
    "Phone: 504 555 0111",
    "Best way to reach them: Email me",
    "The side gate <b>sticks</b>.",
  ])
    expect(mail.textContent).toContain(line);
});

test("a request is stored for 90 days under its client", async () => {
  await post();
  expect(puts).toHaveLength(1);
  const [{ key, options }] = puts;
  expect(key).toMatch(/^quote:sample-fence:/);
  const days = (Number(options.expiration) - Date.now() / 1000) / 86_400;
  expect(days).toBeGreaterThan(89.9);
  expect(days).toBeLessThan(90.1);
});

test("without an email address the contractor is told replies go nowhere", async () => {
  expect((await post({ email: "", contactBy: "call" })).status).toBe(200);
  expect(mails[0]).not.toHaveProperty("replyTo");
  expect(mails[0].textContent).toContain("does not reach the customer");
});

test("a filled trap is marked as possible spam and still delivered", async () => {
  expect((await post({ [TRAP_FIELD]: "https://x.example" })).status).toBe(200);
  expect(mails[0].subject).toMatch(/^\[Possible spam\] /);
});

test("a visitor's name cannot add lines to the subject", async () => {
  await post({ name: "Pat\r\nBcc: all@example.com" });
  expect(mails[0].subject).not.toMatch(/[\r\n]/);
});

test("each client's own Turnstile secret and address are used", async () => {
  await post({ client: "other-client" }, env(), OTHER_ORIGIN);
  expect(siteverifySecret).toBe("other-secret");
  expect(mails[0].to).toEqual([{ email: "other@example.com" }]);
});

test("one client's site cannot send as another client", async () => {
  const r = await post({ client: "other-client" });
  expect(r.status).toBe(400);
  expect((await r.json()).errors).toEqual([
    { field: "client", reason: "Unknown site." },
  ]);
  nothingHappened();
});

for (const origin of ["https://gr8gray.dev", null])
  test(`origin ${origin} is refused before any outside request`, async () => {
    const r = await post({}, env(), origin);
    expect(r.status).toBe(403);
    expect(r.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(requests).toEqual([]);
    nothingHappened();
  });

test("preflight answers a client's origin and no other", async () => {
  const preflight = (origin: string) =>
    handleQuote(
      requestFor(null, { origin, method: "OPTIONS" }),
      env(),
      CLIENTS_UNDER_TEST,
    );
  const yes = await preflight(ORIGIN);
  expect(yes.status).toBe(204);
  expect(yes.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
  expect(yes.headers.get("Access-Control-Allow-Headers")).toBe("Content-Type");
  const no = await preflight("https://gr8gray.dev");
  expect(no.headers.get("Access-Control-Allow-Origin")).toBeNull();
});

test("a failed spam check is 403 before validation or side effects", async () => {
  human = false;
  expect((await post({ name: "" })).status).toBe(403);
  nothingHappened();
});

test("a missing token is refused without asking Turnstile", async () => {
  expect((await post({ [TOKEN_FIELD]: undefined })).status).toBe(403);
  expect(requests).toEqual([]);
  nothingHappened();
});

test("invalid fields are 400 with their names and no side effect", async () => {
  const r = await post({ zip: "7000", q_gates: "9" });
  expect(r.status).toBe(400);
  const { errors } = (await r.json()) as { errors: { field: string }[] };
  expect(errors.map((e) => e.field)).toEqual(["q_gates", "zip"]);
  nothingHappened();
});

for (const [what, body] of [
  ["not JSON", "{{"],
  ["JSON null", "null"],
  ["a huge body", JSON.stringify({ ...VALID, details: "x".repeat(20_001) })],
])
  test(`${what} is 400 and readable by the site`, async () => {
    const r = await handleQuote(requestFor(body), env(), CLIENTS_UNDER_TEST);
    expect(r.status).toBe(400);
    expect(r.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
    nothingHappened();
  });

const { "sample-fence": _gone, ...withoutSample } = SECRETS;
for (const [what, QUOTE_CLIENTS] of [
  ["no secret", undefined],
  ["a secret that is not JSON", "{{"],
  ["a secret without this client", JSON.stringify(withoutSample)],
  [
    "a client without an address",
    JSON.stringify({ "sample-fence": { turnstileSecret: "x" } }),
  ],
  [
    "a client without a Turnstile secret",
    JSON.stringify({ "sample-fence": { to: CONTRACTOR } }),
  ],
])
  test(`${what} answers 500, never success`, async () => {
    const r = await post({}, env({ QUOTE_CLIENTS }));
    expect(r.status).toBe(500);
    expect(r.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
    expect((await r.json()).ok).toBe(false);
    nothingHappened();
  });

test("a failed store does not cost the email", async () => {
  failingWrites = [LEAD_PREFIX];
  expect((await post()).status).toBe(200);
  expect(mails).toHaveLength(1);
});

test("a failed email is queued and answered 202", async () => {
  accepts = () => false;
  expect((await post()).status).toBe(202);
  expect(keys(QUOTE_RETRY_PREFIX)).toHaveLength(1);
});

test("a request neither mailed nor queued is 500, even when stored", async () => {
  accepts = () => false;
  failingWrites = [QUOTE_RETRY_PREFIX];
  const r = await post();
  expect(r.status).toBe(500);
  expect((await r.json()).ok).toBe(false);
  expect(keys(LEAD_PREFIX)).toHaveLength(1);
});

test("a delivered request is not queued", async () => {
  await post();
  expect(keys(LEAD_PREFIX)).toHaveLength(1);
  expect(keys(QUOTE_RETRY_PREFIX)).toEqual([]);
});

test("a queued request is sent once by the next run, marked as delayed", async () => {
  accepts = () => false;
  await post();
  accepts = () => true;
  await runRetries();
  expect(mails).toHaveLength(1);
  expect(mails[0].to).toEqual([{ email: CONTRACTOR }]);
  expect(mails[0].replyTo).toEqual({ email: "pat@example.com" });
  expect(mails[0].textContent).toContain("Delayed: the customer sent this at");
  await runRetries();
  expect(mails).toHaveLength(1);
});

test("a failing retry warns the operator once per request, without visitor details", async () => {
  accepts = (m) => m.to[0].email === OPERATOR;
  await post();
  await expect(runRetries()).rejects.toThrow("1 of 1");
  await expect(runRetries()).rejects.toThrow("1 of 1");
  expect(mails).toHaveLength(1);
  const warning = JSON.stringify(mails[0]);
  expect(warning).toContain("sample-fence");
  // Control: the same values are in the queued copy, so the check can find them.
  const queued = kv.get(keys(QUOTE_RETRY_PREFIX)[0]) ?? "";
  for (const value of ["Pat", "0111", "pat@example.com", "70005", "sticks"]) {
    expect(queued).toContain(value);
    expect(warning).not.toContain(value);
  }
});

test("a warning that could not be sent is tried again", async () => {
  accepts = () => false;
  await post();
  await expect(runRetries()).rejects.toThrow("1 of 1");
  accepts = (m) => m.to[0].email === OPERATOR;
  await expect(runRetries()).rejects.toThrow("1 of 1");
  expect(mails).toHaveLength(1);
});

test("an address the mail service refuses as reply-to does not hold a request forever", async () => {
  accepts = (m) => !m.replyTo;
  expect((await post()).status).toBe(202);
  await expect(runRetries()).rejects.toThrow("1 of 1");
  await runRetries();
  const delivered = mails.filter((m) => m.to[0].email === CONTRACTOR);
  expect(delivered).toHaveLength(1);
  expect(delivered[0].textContent).toContain("Email: pat@example.com");
});

test("a queued request for a client missing from the secret keeps waiting", async () => {
  accepts = () => false;
  await post();
  accepts = () => true;
  await expect(runRetries(env({ QUOTE_CLIENTS: "{}" }))).rejects.toThrow(
    "1 of 1",
  );
  expect(keys(QUOTE_RETRY_PREFIX)).toHaveLength(1);
  expect(mails.map((m) => m.to[0].email)).toEqual([OPERATOR]);
});

const runSchedule = (e: Env) =>
  worker.scheduled({} as ScheduledController, e, {} as ExecutionContext);
const TEASER_ENTRY = JSON.stringify({
  id: "t",
  submitted_at: "2026-01-01T00:00:00Z",
  submission: { name_email: "T", one_liner: "teaser lead" },
});

test("one scheduled run sends both kinds, and either still runs when the other fails", async () => {
  const e = env({ ENV_NAME: "test" });
  accepts = () => false;
  await worker.fetch(requestFor(VALID), e, {} as ExecutionContext);
  const [queuedKey] = keys(QUOTE_RETRY_PREFIX);
  const queued = kv.get(queuedKey) ?? "";
  const isQuote = (m: SentMail) => m.subject.startsWith("Quote request");

  accepts = isQuote;
  kv.set(`${RETRY_PREFIX}t`, TEASER_ENTRY);
  await expect(runSchedule(e)).rejects.toThrow("1 of 1 waiting leads");
  expect(mails.filter(isQuote)).toHaveLength(1);

  kv.set(queuedKey, queued);
  mails = [];
  accepts = (m) => !isQuote(m);
  await expect(runSchedule(e)).rejects.toThrow("1 of 1 waiting quote");
  expect(mails.some((m) => m.textContent.includes("teaser lead"))).toBe(true);
});

test("a run stays under 50 outside requests with both queues full and failing", async () => {
  const e = env({ ENV_NAME: "test" });
  accepts = () => false;
  await worker.fetch(requestFor(VALID), e, {} as ExecutionContext);
  const queued = kv.get(keys(QUOTE_RETRY_PREFIX)[0]) ?? "";
  for (let i = 0; i < 100; i++) {
    kv.set(`${QUOTE_RETRY_PREFIX}${i}`, queued);
    kv.set(`${RETRY_PREFIX}${i}`, TEASER_ENTRY);
  }
  requests = [];
  offered = [];
  await expect(runSchedule(e)).rejects.toThrow();
  const about = (text: string) =>
    offered.filter((m) => m.subject.includes(text)).length;
  expect(about("teaser lead")).toBeGreaterThan(10);
  expect(about("Quote request")).toBeGreaterThan(10);
  expect(requests.length).toBeLessThan(50);
});

test("dry-run mail outside the test env is refused and drops nothing", async () => {
  accepts = () => false;
  await post();
  const dry = env({ MAIL_MODE: "dry-run" });
  expect((await post({}, dry)).status).toBe(500);
  await expect(runRetries(dry)).rejects.toThrow("misconfigured");
  expect(keys(QUOTE_RETRY_PREFIX)).toHaveLength(1);
});

test("an unexpected fault on /quote is a 500 the site can read, and /teaser still works", async () => {
  globalThis.fetch = (async () => {
    throw new Error("network down");
  }) as typeof fetch;
  const r = await post();
  expect(r.status).toBe(500);
  expect(r.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
  const teaser = await worker.fetch(
    new Request("https://forms.test/teaser", { method: "OPTIONS" }),
    env(),
    {} as ExecutionContext,
  );
  expect(teaser.status).toBe(204);
});

test("production serves no client yet, and the sample only exists in the test env", async () => {
  expect(CLIENTS).toEqual([]);
  const status = async (e: Env) =>
    (await worker.fetch(requestFor(VALID), e, {} as ExecutionContext)).status;
  expect(await status(env({ ENV_NAME: "test" }))).toBe(200);
  expect(await status(env({ ENV_NAME: "prod" }))).toBe(403);
});

for (const [list, clients] of Object.entries({ CLIENTS, TEST_CLIENTS }))
  test(`${list}: slugs and origins are unique, origins are bare`, () => {
    const slugs = clients.map((c) => c.slug);
    const origins = clients.flatMap((c) => c.origins);
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(new Set(origins).size).toBe(origins.length);
    for (const o of origins) expect(new URL(o).origin).toBe(o);
  });
