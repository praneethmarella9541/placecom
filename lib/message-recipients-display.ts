import { extractEmailAddress } from "@/lib/email-parse";

function splitAddressEntries(raw: string): string[] {
  if (!raw?.trim()) return [];
  return raw
    .split(/,(?![^<]*>)/)
    .map((e) => e.trim())
    .filter(Boolean);
}

function emailFromEntry(trimmed: string): string {
  const named = trimmed.match(/^"?([^"<]*)"?\s*<([^>]+)>$/);
  if (named) return named[2].trim();
  const angle = trimmed.match(/^<([^>]+)>$/);
  if (angle) return angle[1].trim();
  if (/^[^\s@]+@[^\s,]+$/.test(trimmed)) return trimmed.trim();
  return "";
}

/** Gmail-style From: `Name <email@domain.com>` */
export function formatFromHeader(from: string): string {
  if (!from?.trim()) return "Unknown";
  const email = extractEmailAddress(from);
  const match = from.match(/^"?([^"<]+)"?\s*</);
  const name = match ? match[1].trim() : "";
  if (name && email && name.toLowerCase() !== email.toLowerCase()) {
    return `${name} <${email}>`;
  }
  return email || from.trim();
}

/** Local part only (text before @) — the compact label shown inline. */
function shortLabel(trimmed: string): string {
  const email = emailFromEntry(trimmed);
  if (email.includes("@")) return email.split("@")[0] ?? email;
  return trimmed.replace(/^"|"$/g, "").trim();
}

/** Full address for the hover tooltip — local-part-only gave no way to see who it actually was. */
function fullAddress(trimmed: string): string {
  const email = emailFromEntry(trimmed);
  return email || trimmed.replace(/^"|"$/g, "").trim();
}

/**
 * One compact line for message headers: "to alice · cc bob" — each name is
 * local-part-only so the line stays short, but that means the real address
 * was nowhere in the UI. `title` carries the full comma-joined addresses so
 * hovering (same pattern as Gmail's own to/cc line) reveals who it actually
 * went to, without lengthening the line by default.
 */
export function formatMessageRecipientsLine(msg: {
  to?: string;
  cc?: string;
  bcc?: string;
}): { label: string; value: string; title: string }[] {
  const parts: { label: string; value: string; title: string }[] = [];
  const build = (raw: string | undefined) => {
    const entries = splitAddressEntries(raw ?? "");
    return { value: entries.map(shortLabel).join(", "), title: entries.map(fullAddress).join(", ") };
  };
  const to = build(msg.to);
  const cc = build(msg.cc);
  const bcc = build(msg.bcc);
  if (to.value) parts.push({ label: "to", ...to });
  if (cc.value) parts.push({ label: "cc", ...cc });
  if (bcc.value) parts.push({ label: "bcc", ...bcc });
  return parts;
}

/**
 * Gmail's recipient summary under a message's sender: "to me, rupay" — To and CC
 * together, your own address as "me", anyone else by the first word of their
 * name, or the part before the @ when the header has no name; BCC follows as
 * "bcc: …". `title` carries the full addresses for hover, and the details popover
 * (formatMessageRecipientsLine) still shows To and CC separately.
 */
export function formatRecipientSummary(
  msg: { to?: string; cc?: string; bcc?: string },
  myEmail?: string | null
): { text: string; title: string } {
  const me = (myEmail ?? "").trim().toLowerCase();
  const label = (entry: string): string => {
    const email = emailFromEntry(entry);
    if (me && email.toLowerCase() === me) return "me";
    const name = entry.match(/^"?([^"<]*?)"?\s*</)?.[1]?.trim() ?? "";
    if (name && !name.includes("@")) return name.split(/\s+/)[0]!;
    return shortLabel(entry);
  };
  const seen = new Set<string>();
  const unique = (raw: string | undefined) =>
    splitAddressEntries(raw ?? "").filter((e) => {
      const key = (emailFromEntry(e) || e).toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const visible = [...unique(msg.to), ...unique(msg.cc)];
  const hidden = unique(msg.bcc);
  const text = [
    visible.length ? `to ${visible.map(label).join(", ")}` : "",
    hidden.length ? `bcc: ${hidden.map(label).join(", ")}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  const title = [...visible, ...hidden].map(fullAddress).join(", ");
  return { text, title };
}
