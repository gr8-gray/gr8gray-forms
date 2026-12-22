import { expect, test } from "@playwright/test";
import { TEST_CLIENTS } from "../src/quote/clients";
import { QUOTE_PATH, TOKEN_FIELD } from "../src/quote/contract";

// A complete, accepted quote request. Test env only, where mail is a dry run.

const [client] = TEST_CLIENTS;
const [origin] = client.origins;
const quote = {
  client: client.slug,
  service: "gates",
  q_length: "lt50",
  q_gates: "1",
  q_removal: "no",
  timing: "month",
  details: "happy path check, not a customer",
  zip: "70005",
  name: "E2E Happy Path",
  phone: "504 555 0111",
  email: "",
  contactBy: "call",
  [TOKEN_FIELD]: "XXXX.DUMMY.TOKEN.XXXX",
};

test("a valid quote request is accepted for the sample client", async ({
  request,
}) => {
  const r = await request.post(QUOTE_PATH, {
    headers: { Origin: origin },
    data: quote,
  });
  expect(r.status()).toBe(200);
  expect(r.headers()["access-control-allow-origin"]).toBe(origin);
  expect(await r.json()).toMatchObject({
    ok: true,
    dryRun: true,
    mail: {
      to: "sample-fence@example.com",
      subject: "Quote request: E2E Happy Path, 70005",
    },
  });
});

test("a preflight from the sample site is allowed", async ({ request }) => {
  const r = await request.fetch(QUOTE_PATH, {
    method: "OPTIONS",
    headers: { Origin: origin, "Access-Control-Request-Method": "POST" },
  });
  expect(r.status()).toBe(204);
  expect(r.headers()["access-control-allow-origin"]).toBe(origin);
});

test("a missing name is refused with 400", async ({ request }) => {
  const r = await request.post(QUOTE_PATH, {
    headers: { Origin: origin },
    data: { ...quote, name: "" },
  });
  expect(r.status()).toBe(400);
  expect((await r.json()).errors).toEqual([
    { field: "name", reason: "Enter your name." },
  ]);
});
