/**
 * Gmail caps how much mail one account may send over a rolling day. Once the cap is reached,
 * every send is refused with "User-rate limit exceeded. Retry after <time> (Mail sending)", and
 * it stays that way for hours. That is a different thing from the short per-second throttles,
 * which clear if a call is retried a few seconds later.
 *
 * Safe to import from the browser.
 */

/** `code` on the send route's answer, so the composer can tell this refusal from other failures. */
export const GMAIL_SEND_LIMIT = "GMAIL_SEND_LIMIT";

export const GMAIL_SEND_LIMIT_MESSAGE =
  "This mailbox has reached Gmail's sending limit, so your mail wasn't sent. Try again later.";

export function isMailSendingLimit(status: number, bodyText: string): boolean {
  return (status === 429 || status === 403) && /\(Mail sending\)/i.test(bodyText);
}

/**
 * The time Gmail suggests trying again. It is only a suggestion: it has been seen sitting about
 * fifteen minutes ahead of every refusal for hours on end, so never show it to a person as the
 * time sending comes back.
 */
export function parseRetryAfter(bodyText: string): Date | null {
  const match = /Retry after (\d{4}-\d{2}-\d{2}T[\d:.]+Z)/i.exec(bodyText);
  const time = match ? Date.parse(match[1]) : NaN;
  return Number.isFinite(time) ? new Date(time) : null;
}

export class GmailSendLimitError extends Error {
  readonly code = GMAIL_SEND_LIMIT;
  readonly retryAt: Date | null;

  constructor(retryAt: Date | null) {
    super(GMAIL_SEND_LIMIT_MESSAGE);
    this.name = "GmailSendLimitError";
    this.retryAt = retryAt;
  }
}
