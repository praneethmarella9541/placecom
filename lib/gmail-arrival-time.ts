/**
 * When a Gmail message arrived in the mailbox, as Gmail's own list shows it.
 *
 * Gmail's web list dates and orders mail by when it reached the mailbox. The
 * API's `internalDate` is often earlier than that: for bulk and system senders
 * it carries the sender's own timestamp (seen: a Google notice with
 * internalDate 01:32 that Gmail lists at 08:08, and newsletters 3-6 minutes
 * early). A Gmail message id is hex whose top bits are the millisecond time
 * the message was stored (`id >> 20`), and that matched Gmail's displayed time
 * to the minute on every row compared.
 *
 * The id time is used only when it is plausible: not before `internalDate`
 * and at most 30 days after it. Anything else (an imported message, an id in
 * an unexpected format) falls back to `internalDate`.
 */
const MAX_DELIVERY_DELAY_MS = 30 * 24 * 60 * 60 * 1000;

export function gmailIdTimeMs(messageId: string | undefined): number | null {
  if (!messageId || !/^[0-9a-f]{12,16}$/i.test(messageId)) return null;
  try {
    const ms = Number(BigInt(`0x${messageId}`) >> BigInt(20));
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  } catch {
    return null;
  }
}

export function gmailArrivalMs(
  messageId: string | undefined,
  internalDate: string | number | undefined
): number | null {
  const internal =
    internalDate === undefined || internalDate === "" ? NaN : Number(internalDate);
  const idMs = gmailIdTimeMs(messageId);
  if (Number.isNaN(internal)) return idMs;
  if (idMs !== null && idMs >= internal && idMs - internal <= MAX_DELIVERY_DELAY_MS) return idMs;
  return internal;
}

/** ISO arrival time, or "" when neither the id nor internalDate gives one. */
export function gmailArrivalIso(
  messageId: string | undefined,
  internalDate: string | number | undefined
): string {
  const ms = gmailArrivalMs(messageId, internalDate);
  return ms === null ? "" : new Date(ms).toISOString();
}
