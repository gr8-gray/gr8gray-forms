import { expect, test } from "@playwright/test";
import { QUOTE_PATH } from "../src/quote/contract";

// Side-effect-free checks of /quote on a running Worker, production included:
// each one is refused before the spam check, storage or mail.

test("POST /quote from a site that is not a client is refused", async ({
  request,
}) => {
  const r = await request.post(QUOTE_PATH, {
    headers: { Origin: "https://not-a-client.example" },
    data: { client: "sample-fence" },
  });
  expect(r.status()).toBe(403);
  expect(await r.json()).toEqual({ ok: false, error: "unknown site" });
  expect(r.headers()["access-control-allow-origin"]).toBeUndefined();
});

test("GET /quote is a 404", async ({ request }) => {
  expect((await request.get(QUOTE_PATH)).status()).toBe(404);
});
