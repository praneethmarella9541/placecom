import "server-only";

/**
 * Sends one transactional email through Resend (https://resend.com/docs/api-reference/emails/send-email).
 *
 * Set RESEND_API_KEY (a key from the Resend account that has your domain verified) and RESEND_FROM
 * (an address on that domain, e.g. "The Nucleus <no-reply@thenucleus.in>"). Never throws; callers
 * get { ok: false, error } to show.
 */
export async function sendEmail(params: {
  to: string;
  subject: string;
  html: string;
  text: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const key = process.env.RESEND_API_KEY?.trim();
  const from = process.env.RESEND_FROM?.trim().replace(/^["']+|["']+$/g, "").trim();
  if (!key || !from) {
    return { ok: false, error: "Email sending isn't set up on this server (RESEND_API_KEY and RESEND_FROM)." };
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [params.to], subject: params.subject, html: params.html, text: params.text }),
    });
    if (res.ok) return { ok: true };
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    return { ok: false, error: body.message || `Email service refused the message (${res.status}).` };
  } catch {
    return { ok: false, error: "Couldn't reach the email service. Try again." };
  }
}
