import type { TradeId } from "./trades";

/**
 * The contractor sites whose quote forms this Worker serves. Nothing private
 * goes here: this repo is public. Each client's destination address and
 * Turnstile secret live in the QUOTE_CLIENTS secret, keyed by slug.
 * How to add one: README.md, "Adding a quote client".
 */
export type Client = {
  /** Same as `slug` in the client's site config. */
  slug: string;
  /** Business name, used as the sender name of the email. */
  name: string;
  /** Every address the site is served from. No origin may belong to two clients. */
  origins: readonly string[];
  trade: TradeId;
  /** Ids must match the site config; the names appear in the email. */
  services: readonly { id: string; name: string }[];
};

export const CLIENTS: readonly Client[] = [];

/** Served only when ENV_NAME is "test", where no mail is ever sent. */
export const TEST_CLIENTS: readonly Client[] = [
  {
    slug: "sample-fence",
    name: "Batture Fence & Gate",
    origins: [
      "https://sample-fence.example",
      "http://localhost:4321",
      "http://localhost:4331",
    ],
    trade: "fencing",
    services: [
      { id: "privacy-fence", name: "Wood privacy fence" },
      { id: "shadowbox-fence", name: "Shadowbox fence" },
      { id: "picket-fence", name: "Picket fence" },
      { id: "iron-fence", name: "Iron and aluminum" },
      { id: "chain-link", name: "Chain-link" },
      { id: "gates", name: "Gates" },
      { id: "repairs", name: "Repairs and leaning posts" },
    ],
  },
];
