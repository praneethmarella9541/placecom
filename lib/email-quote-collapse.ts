/**
 * Collapses the quoted-history portion of a message body behind a Gmail-style
 * "···" toggle, closed by default.
 *
 * Without this, every message in a thread renders its *entire* raw body —
 * which, for any reply, includes a full copy of everything before it (Gmail
 * and most other clients embed the whole prior message inside each reply).
 * Since the thread view already renders each earlier message as its own
 * bubble, an un-collapsed reply duplicates that same content a second time
 * inside itself — and a third, fourth time down a longer thread. That
 * compounding duplication is what actually makes a rendered thread look
 * "messed up" next to Gmail, not any single styling detail.
 */

/**
 * HTML bodies: Gmail wraps quoted history in a trailing
 * `<div class="gmail_quote">…</div>` (or the newer `gmail_quote_container`
 * variant); Apple Mail and several other clients use `<blockquote type="cite">`.
 * Both are reliably the *last* thing in the fragment — Gmail never puts
 * meaningful content after its own quote block — so once the marker is found,
 * everything to the end of the fragment is quoted content. That sidesteps
 * needing a real balanced-tag HTML parser just to find where the block closes.
 */
const HTML_QUOTE_MARKERS: RegExp[] = [
  /<div[^>]+class="[^"]*\bgmail_quote\b[^"]*"[^>]*>/i,
  /<blockquote[^>]+type=["']cite["'][^>]*>/i,
  // Outlook's reply header block, and Zoho Mail's quoted-history wrapper.
  /<div[^>]+id="divRplyFwdMsg"[^>]*>/i,
  /<div[^>]+class="[^"]*\bzmail_extra\b[^"]*"[^>]*>/i,
];

/**
 * Clients that mark nothing: a plain `<blockquote>` right after an attribution
 * line — Zoho Desk's "---- on Thu, 03 Dec 2026 14:20:14 +0530 "Name"<a@b> wrote ----",
 * or "On …, … wrote:". Gmail keeps that line and hides the quote from the
 * blockquote on, so this cuts at the blockquote, not at the line.
 */
const ATTRIBUTION_RE = /\bwrote\b\s*(?:-{2,}|:)?/i;
/** How far after the attribution the blockquote may start (markup between them). */
const ATTRIBUTION_TO_QUOTE_MAX = 1500;

/**
 * Outlook replies that mark nothing either: an "-----Original Message-----"
 * divider, or (without one) a bold "From:" header followed closely by a bold
 * "Sent:"/"Date:". Gmail hides from there on, so the quote starts at that point.
 */
function outlookHeaderStart(html: string): number {
  const divider = /-{2,}(?:\s|&nbsp;)*Original Message(?:\s|&nbsp;)*-{2,}/i.exec(html);
  if (divider) return divider.index;
  const header = /<(b|strong)\b[^>]*>\s*From:\s*<\/\1>[\s\S]{0,400}?<(b|strong)\b[^>]*>\s*(?:Sent|Date):\s*<\/\2>/i.exec(html);
  return header ? header.index : -1;
}

function attributedQuoteStart(html: string): number {
  const attribution = ATTRIBUTION_RE.exec(html);
  if (!attribution) return -1;
  const quote = html.slice(attribution.index).search(/<blockquote\b/i);
  if (quote < 0 || quote > ATTRIBUTION_TO_QUOTE_MAX) return -1;
  return attribution.index + quote;
}

function visibleTextLength(html: string): number {
  return html.replace(/<[^>]*>/g, "").replace(/&[a-z]+;/gi, " ").trim().length;
}

export function collapseQuotedHtml(html: string): string {
  // The earliest of the markers found: an Outlook reply quoting a Gmail message
  // carries both, and its own header comes first.
  const at = Math.min(
    ...[
      ...HTML_QUOTE_MARKERS.map((marker) => marker.exec(html)?.index ?? -1),
      attributedQuoteStart(html),
      outlookHeaderStart(html),
    ].filter((i) => i >= 0)
  );
  if (Number.isFinite(at)) {
    const before = html.slice(0, at);
    const quoted = html.slice(at);
    // A pure forward (no new text of its own) has nothing to show if the
    // whole thing collapses — leave it expanded rather than rendering what
    // looks like an empty message.
    if (visibleTextLength(before) < 2) return html;

    return `${before}<details class="__quote-toggle"><summary aria-label="Show quoted text">⋯</summary>${quoted}</details>`;
  }
  return html;
}

/**
 * Plain-text bodies: the quoted tail starts at a "> " prefixed line, an
 * "On <date>, <name> wrote:" attribution line, or an "-----Original
 * Message-----" divider — the same set of markers lib/crm-evidence.ts strips
 * outright for the classifier prompt. Here the goal is different: keep the
 * text, just split it so the caller can render it behind a toggle instead of
 * discarding it.
 */
export function splitPlainTextQuote(text: string): { main: string; quoted: string | null } {
  const lines = text.split(/\r?\n/);
  let cutAt = -1;

  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]!.trim();
    if (t.startsWith(">")) {
      cutAt = i;
      break;
    }
    if (/^On .{6,80}\bwrote:\s*$/i.test(t)) {
      cutAt = i;
      break;
    }
    if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(t)) {
      cutAt = i;
      break;
    }
  }

  if (cutAt < 0) return { main: text, quoted: null };

  const main = lines.slice(0, cutAt).join("\n").trimEnd();
  const quoted = lines.slice(cutAt).join("\n");
  // Same reasoning as the HTML case — nothing to collapse behind if there's
  // no new text in front of it.
  if (main.trim().length < 2) return { main: text, quoted: null };

  return { main, quoted };
}

/**
 * A one-line preview without its quoted tail. Gmail's API snippet for a reply runs
 * on into the quote ("Thanks … payment On Wed, Dec 2, 2026 at 11:26 AM RuPay
 * Support <…> wrote: Dear Sir/Madam …"); Gmail's own collapsed message stops at
 * the attribution. Cut there — or at an "-----Original Message-----" divider —
 * unless that would leave nothing.
 */
export function trimQuotedPreview(text: string): string {
  const cut = text.search(
    /\s(?:-{2,}\s*)?on\s.{4,160}?\bwrote\b|\s-{2,}\s*original message\s*-{2,}/i
  );
  if (cut < 0) return text;
  const head = text.slice(0, cut).trim();
  return head.length >= 2 ? head : text;
}
