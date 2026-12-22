import { defineConfig } from "@playwright/test";

// API-request specs only — no browser needed. Three projects:
//   handler   calls the Worker's fetch() directly with a fake env; no network, no server.
//   contract  side-effect-free checks of a running Worker (production by default).
//   happy     a full submission. Only ever runs against the test env (dry-run mail).
// FORMS_LOCAL=1 starts both configs with `wrangler dev` and runs everything (`npm run test:local`).
const local = process.env.FORMS_LOCAL === "1";
const localSha = "local-test-sha";
if (local) process.env.EXPECT_VERSION = localSha;

// Cloudflare's published Turnstile secret that always FAILS, so the contract
// specs see a rejected token without needing a real key.
const ALWAYS_FAILS = "2x0000000000000000000000000000000AA";

const happyBase = local
  ? "http://localhost:8788"
  : process.env.FORMS_HAPPY_BASE_URL;

export default defineConfig({
  testDir: "./e2e",
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  projects: [
    {
      name: "handler",
      testMatch: ["handler.spec.ts", "quote-handler.spec.ts"],
    },
    {
      name: "contract",
      testMatch: [
        "worker-contract.spec.ts",
        "quote-contract.spec.ts",
        "version.spec.ts",
      ],
      use: {
        baseURL: local
          ? "http://localhost:8787"
          : (process.env.FORMS_BASE_URL ?? "https://forms.gr8gray.dev"),
      },
    },
    ...(happyBase
      ? [
          {
            name: "happy",
            testMatch: [
              "happy-path.spec.ts",
              "quote-happy-path.spec.ts",
              "version.spec.ts",
            ],
            use: { baseURL: happyBase },
          },
        ]
      : []),
  ],
  webServer: local
    ? [
        {
          command: `npx wrangler dev --port 8787 --inspector-port 9230 --var TURNSTILE_SECRET_KEY:${ALWAYS_FAILS} --var GIT_SHA:${localSha}`,
          port: 8787,
        },
        {
          command: `npx wrangler dev --env test --port 8788 --inspector-port 9231 --var GIT_SHA:${localSha}`,
          port: 8788,
        },
      ]
    : undefined,
});
