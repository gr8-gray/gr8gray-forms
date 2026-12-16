import { expect, test } from "@playwright/test";
import { TEASER_CONTRACT } from "../src/contract";

// A complete, accepted submission. Safe only because the test env never sends
// mail: playwright.config.ts adds this project only for a test Worker.

const PREVIEW_ORIGIN = "https://abc123.gr8gray-site.pages.dev";

const submission = {
  name_email: "E2E Happy Path · noreply@example.com",
  one_liner: "happy path check — not a lead",
  success_metric: "the dry run answers 200",
  deadline: TEASER_CONTRACT.enums.deadline[0],
  budget: TEASER_CONTRACT.enums.budget[0],
  examples: "n/a",
  [TEASER_CONTRACT.turnstileTokenField]: "XXXX.DUMMY.TOKEN.XXXX",
};

test("valid submission from a preview origin returns 200 with dryRun true", async ({
  request,
}) => {
  const r = await request.post(TEASER_CONTRACT.path, {
    headers: { Origin: PREVIEW_ORIGIN },
    data: submission,
  });
  expect(r.status()).toBe(200);
  expect(r.headers()["access-control-allow-origin"]).toBe(PREVIEW_ORIGIN);
  const body = await r.json();
  expect(body.ok).toBe(true);
  expect(body.dryRun).toBe(true);
  expect(body.mail.to).toBe("notify@example.com");
  expect(body.mail.subject).toContain(submission.one_liner);
});

test("a missing field is still refused with 400", async ({ request }) => {
  const r = await request.post(TEASER_CONTRACT.path, {
    headers: { Origin: PREVIEW_ORIGIN },
    data: { ...submission, examples: "" },
  });
  expect(r.status()).toBe(400);
  expect((await r.json()).errors).toEqual([
    { field: "examples", reason: "required" },
  ]);
});
