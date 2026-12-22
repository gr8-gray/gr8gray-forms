/** The two outside services, shared by /teaser and /quote. */

export async function verifyTurnstile(
  token: string,
  secret: string,
  remoteip: string | null,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!token) return false;
  const body = new URLSearchParams({ secret, response: token });
  if (remoteip) body.set("remoteip", remoteip);
  const r = await fetch(
    "https://challenges.cloudflare.com/turnstile/v0/siteverify",
    { method: "POST", body, signal },
  );
  if (!r.ok) return false;
  const result = (await r.json()) as { success?: boolean };
  return result.success === true;
}

export type BrevoMail = {
  sender: { email: string; name: string };
  to: { email: string }[];
  replyTo?: { email: string };
  subject: string;
  textContent: string;
  htmlContent?: string;
};

/** Throws unless Brevo took the message. */
export async function sendBrevo(
  apiKey: string,
  mail: BrevoMail,
  signal?: AbortSignal,
): Promise<void> {
  const r = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": apiKey,
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify(mail),
    signal,
  });
  if (r.status !== 201) {
    const body = await r.text();
    throw new Error(`Brevo ${r.status}: ${body}`);
  }
}
