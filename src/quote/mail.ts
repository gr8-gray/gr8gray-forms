import type { Client } from "./clients";
import { CONTACT_BY, type QuoteRequest, TIMING } from "./contract";
import { trade } from "./trades";

export type Mail = { replyTo?: string; subject: string; text: string };

const labelOf = (list: readonly (readonly [string, string])[], value: string) =>
  list.find(([v]) => v === value)?.[1] ?? value;
/** Keeps a visitor's text from adding lines to a subject. */
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 60);

/**
 * The visitor's request, for the contractor. Plain text only: it carries a
 * stranger's words. `delayed` is set on a retry.
 */
export function originalMail(
  q: QuoteRequest,
  client: Client,
  delayed?: { since: string; dropReplyTo: boolean },
): Mail {
  const replyTo = (!delayed?.dropReplyTo && q.email) || undefined;
  const job =
    client.services.find((s) => s.id === q.service)?.name ?? "Something else";
  return {
    replyTo,
    subject: `${q.suspect ? "[Possible spam] " : ""}Quote request: ${oneLine(q.name)}, ${q.zip}`,
    text: [
      ...(delayed
        ? [`Delayed: the customer sent this at ${delayed.since}`]
        : []),
      ...(replyTo
        ? []
        : [
            "Replying to this email does not reach the customer. Use the details below.",
          ]),
      `Job: ${job}`,
      ...trade(client.trade).questions.map(
        (item) =>
          `${item.label} ${labelOf(item.options, q.answers[item.id] ?? "")}`,
      ),
      `When: ${labelOf(TIMING, q.timing)}`,
      `ZIP: ${q.zip}`,
      "",
      `Name: ${q.name}`,
      `Phone: ${q.phone}`,
      `Email: ${q.email || "not given"}`,
      `Best way to reach them: ${labelOf(CONTACT_BY, q.contactBy)}`,
      "",
      "What they wrote:",
      q.details || "(nothing)",
    ].join("\n"),
  };
}

/** For whoever runs this service. Holds nothing the visitor typed. */
export function stuckMail(slug: string, id: string, since: string): Mail {
  return {
    subject: `[gr8gray-forms] A quote request for ${slug} is stuck`,
    text: [
      `Client: ${slug}`,
      `Request: ${id}`,
      `Received: ${since}`,
      "",
      "It could not be emailed to the contractor, and a retry failed too.",
      "Retries go on every 15 minutes. This is the only warning for this request.",
      'How to look it up: docs/ARCHITECTURE.md, "Quote requests".',
    ].join("\n"),
  };
}
