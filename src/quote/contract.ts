/**
 * What a contractor site's quote form sends and what this Worker answers.
 * LOCKSTEP COPY of src/lib/quoteContract.ts in the contractor-site-kit repo.
 * Neither repo can import the other, so change both together. Drift means real
 * customers' requests are refused while the site still looks fine.
 */
import { type TradeId, trade } from "./trades";

export const QUOTE_PATH = "/quote";

export const FIELD_MAX = {
  name: 100,
  phone: 30,
  email: 200,
  zip: 5,
  details: 2000,
} as const;

export const TIMING = [
  ["urgent", "As soon as possible"],
  ["month", "In the next month"],
  ["later", "In a few months"],
  ["pricing", "Just getting prices"],
] as const;

export const CONTACT_BY = [
  ["call", "Call me"],
  ["text", "Text me"],
  ["email", "Email me"],
] as const;

/** Service id used when the job fits none of the client's services. */
export const OTHER_SERVICE = "other";

/** Hidden from people. Bots fill it in. A filled trap marks the request as
 * possible spam but never drops it: autofill can trip it for a real customer. */
export const TRAP_FIELD = "company_website";

/** Added to the form by the Turnstile widget. */
export const TOKEN_FIELD = "cf-turnstile-response";

export const STATUS = {
  ok: 200,
  /** The email to the contractor failed and is queued. The visitor is done. */
  storedNotSent: 202,
  badRequest: 400,
  refused: 403,
  serverError: 500,
} as const;

export type FieldError = { field: string; reason: string };

export type QuoteRequest = {
  client: string;
  service: string;
  answers: Record<string, string>;
  timing: string;
  details: string;
  zip: string;
  name: string;
  phone: string;
  email: string;
  contactBy: string;
  suspect: boolean;
};

/** What the forms service must know about each client. */
export type QuoteClient = {
  slug: string;
  trade: TradeId;
  services: readonly string[];
};

/** Trade answers travel as flat fields, `q_length` and so on. */
export const answerField = (id: string) => `q_${id}`;

const digits = (s: string) => s.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");

export function validateQuote(
  payload: Record<string, unknown>,
  client: QuoteClient,
): { ok: true; data: QuoteRequest } | { ok: false; errors: FieldError[] } {
  const errors: FieldError[] = [];
  const bad = (field: string, reason: string) => errors.push({ field, reason });

  const str = (field: string) => {
    const v = payload[field];
    return typeof v === "string" ? v.trim() : "";
  };
  const free = (field: keyof typeof FIELD_MAX, required = "") => {
    const v = str(field);
    if (!v && required) bad(field, required);
    if (v.length > FIELD_MAX[field])
      bad(field, `Keep this under ${FIELD_MAX[field]} characters.`);
    return v;
  };
  const choice = (field: string, allowed: readonly string[]) => {
    const v = str(field);
    if (!allowed.includes(v)) bad(field, "Choose one.");
    return v;
  };

  if (str("client") !== client.slug) bad("client", "Unknown site.");
  const service = choice("service", [...client.services, OTHER_SERVICE]);
  const answers: Record<string, string> = {};
  for (const q of trade(client.trade).questions)
    answers[q.id] = choice(
      answerField(q.id),
      q.options.map(([v]) => v),
    );
  const timing = choice(
    "timing",
    TIMING.map(([v]) => v),
  );
  const details = free("details");
  const zip = free("zip", "Enter the ZIP code of the job.");
  if (zip && !/^\d{5}$/.test(zip)) bad("zip", "Enter a five-digit ZIP code.");
  const name = free("name", "Enter your name.");
  const phone = free("phone", "Enter a phone number.");
  if (phone && digits(phone).length !== 10)
    bad("phone", "Enter a ten-digit phone number.");
  const contactBy = choice(
    "contactBy",
    CONTACT_BY.map(([v]) => v),
  );
  const email = free(
    "email",
    contactBy === "email"
      ? "Enter an email address, or choose call or text."
      : "",
  );
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    bad("email", "Check the email address.");

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    data: {
      client: client.slug,
      service,
      answers,
      timing,
      details,
      zip,
      name,
      phone,
      email,
      contactBy,
      suspect: str(TRAP_FIELD) !== "",
    },
  };
}
