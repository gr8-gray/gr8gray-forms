import { expect, test } from "@playwright/test";

// The deploy workflow compares this header with the commit it just shipped,
// so "deployed" means the new code is really answering.
test("every response names the commit it was built from", async ({
  request,
}) => {
  const want = process.env.EXPECT_VERSION;
  test.skip(!want, "EXPECT_VERSION is not set");
  for (const path of ["/teaser", "/definitely-not-a-route"]) {
    const r = await request.get(path);
    expect(r.headers()["x-gr8gray-version"], path).toBe(want);
  }
});
