import { expect, test } from "@playwright/test";
import { TEASER_CONTRACT } from "../src/contract";

// A complete, accepted submission. Safe only because the test env never sends
// mail: playwright.config.ts adds this project only for a test Worker.

const PREVIEW_ORIGIN = "https://abc123.gr8gray-site.pages.dev";

const sixFields = {
  name_email: "E2E Happy Path · noreply@example.com",
  one_liner: "happy path check — not a lead",
  success_metric: "the dry run answers 200",
  deadline: TEASER_CONTRACT.enums.deadline[0],
  budget: TEASER_CONTRACT.enums.budget[0],
  examples: "n/a",
  [TEASER_CONTRACT.turnstileTokenField]: "XXXX.DUMMY.TOKEN.XXXX",
};
const shortForm = {
  name: "E2E Happy Path",
  email: "noreply@example.com",
  one_liner: "short form check — not a lead",
  [TEASER_CONTRACT.turnstileTokenField]: "XXXX.DUMMY.TOKEN.XXXX",
};

// Both payloads must work: the site and this Worker deploy separately.
for (const [form, submission] of [
  ["six-field", sixFields],
  ["short", shortForm],
] as const) {
  test(`valid ${form} submission from a preview origin returns 200 with dryRun true`, async ({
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
    expect(body.mail.replyTo).toBe("noreply@example.com");
  });
}

test("a missing required field is still refused with 400", async ({
  request,
}) => {
  const r = await request.post(TEASER_CONTRACT.path, {
    headers: { Origin: PREVIEW_ORIGIN },
    data: { ...sixFields, one_liner: "" },
  });
  expect(r.status()).toBe(400);
  expect((await r.json()).errors).toEqual([
    { field: "one_liner", reason: "required" },
  ]);
});
