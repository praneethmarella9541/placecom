import "server-only";

import { fetchGmail, GMAIL_COST, type GmailPriority } from "@/lib/gmail-quota";

/**
 * Does this message carry a real attached file?
 *
 * The inbox list fetches only headers (cheap), and a header can't answer this: the old rule
 * "top-level Content-Type is multipart/mixed" is also true of newsletters and job alerts that
 * use that wrapper around an HTML body and an embedded logo, which then showed a paperclip Gmail
 * does not. So a thread the header rule flags is confirmed by reading the message's part
 * structure (no bodies), and the paperclip shows only if a part is a genuine attachment.
 *
 * A part is a genuine attachment when it has a filename and its own attachment id (Gmail's
 * marker for "downloadable file") and is not an inline picture: Content-Disposition "inline", or
 * a Content-ID with no "attachment" disposition, is how a body image is embedded.
 */

type GmailHeader = { name?: string; value?: string };

export type RawMessagePart = {
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { attachmentId?: string };
  parts?: RawMessagePart[];
};

/** Part nesting we read. Attachments sit at depth 1 or 2 in practice (mixed > related/alternative > file). */
const FIELD_DEPTH = 5;

function partFields(depth: number): string {
  const base = "mimeType,filename,headers(name,value),body/attachmentId";
  return depth <= 1 ? base : `${base},parts(${partFields(depth - 1)})`;
}

/** Gmail "fields" mask: the structure of one message, without any body data. */
const MESSAGE_FIELDS = `payload(${partFields(FIELD_DEPTH)})`;

function header(part: RawMessagePart, name: string): string {
  const lower = name.toLowerCase();
  const h = (part.headers ?? []).find((x) => (x.name || "").toLowerCase() === lower);
  return (h?.value || "").trim();
}

export function isRealAttachmentPart(part: RawMessagePart): boolean {
  if (!part.filename || !part.body?.attachmentId) return false;
  const disposition = header(part, "Content-Disposition");
  if (/^attachment/i.test(disposition)) return true;
  if (/^inline/i.test(disposition)) return false;
  return !header(part, "Content-ID");
}

export function hasRealAttachment(root: RawMessagePart | undefined): boolean {
  if (!root) return false;
  if (isRealAttachmentPart(root)) return true;
  return (root.parts ?? []).some(hasRealAttachment);
}

/** Most messages of one thread to read before giving up and trusting the header rule. */
const MAX_MESSAGES_CHECKED = 8;

/**
 * Confirms the header rule's guess for one thread. `candidateMessageIds` are its multipart/mixed
 * messages, newest first. Returns true/false when answered, or null when Gmail could not be asked
 * (the caller keeps the guess and does not remember the row, so a later load asks again).
 */
export async function threadHasRealAttachment(
  accessToken: string,
  candidateMessageIds: string[],
  opts: { mailboxKey?: string; priority?: GmailPriority }
): Promise<boolean | null> {
  const ids = candidateMessageIds.slice(0, MAX_MESSAGES_CHECKED);
  for (const id of ids) {
    let payload: RawMessagePart | undefined;
    try {
      const res = await fetchGmail(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=full&fields=${encodeURIComponent(MESSAGE_FIELDS)}`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
        { mailboxKey: opts.mailboxKey, cost: GMAIL_COST.messagesGet, priority: opts.priority }
      );
      if (!res.ok) return null;
      payload = ((await res.json()) as { payload?: RawMessagePart }).payload;
    } catch {
      return null;
    }
    if (hasRealAttachment(payload)) return true;
  }
  // Every candidate was read and none had a file. If there were more than we read, assume the guess.
  return candidateMessageIds.length > MAX_MESSAGES_CHECKED ? true : false;
}

/** Messages whose top-level Content-Type is multipart/mixed, newest first. */
export function mixedMessageIds(
  messages: { id?: string; payload?: { headers?: GmailHeader[] } }[]
): string[] {
  const ids: string[] = [];
  for (const m of [...messages].reverse()) {
    const ct =
      (m.payload?.headers ?? []).find((h) => (h.name || "").toLowerCase() === "content-type")?.value || "";
    if (m.id && /^multipart\/mixed/i.test(ct)) ids.push(m.id);
  }
  return ids;
}
