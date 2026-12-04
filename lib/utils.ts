import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Truncates to a fixed character count, appending "…" when cut. Unlike CSS
 * `truncate` (text-overflow: ellipsis, pixel-width based), this cuts at the same
 * character count regardless of how wide each character renders — so two
 * strings with the same maxLen always show the same amount of text, instead of
 * one cutting off much sooner than another just because its letters are wider.
 */
export function truncateChars(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen).trimEnd()}…`;
}

/**
 * A time in 12-hour form, the way Gmail shows it: "1:58 PM", never "13:58".
 * Some locales (en-GB, en-IN) write the suffix as "pm", so it is upper-cased.
 */
export function formatTime12h(d: Date): string {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", hour12: true })
    .format(d)
    .replace(/\b([ap])\.?\s?m\.?(?=$|\s)/i, (_, x: string) => `${x.toUpperCase()}M`);
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    const d = new Date(iso);
    const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(d);
    return `${day}, ${formatTime12h(d)}`;
  } catch {
    return iso;
  }
}

/**
 * A mail list date the way Gmail shows it: the time for today ("12:03 PM"),
 * month and day earlier this year ("Dec 3"), a short date before that
 * ("3/12/25"). Pair with formatDate() in a title for the full value on hover.
 */
export function formatMailListDate(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  try {
    if (d.toDateString() === now.toDateString()) {
      return formatTime12h(d);
    }
    if (d.getFullYear() === now.getFullYear()) {
      return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(d);
    }
    return new Intl.DateTimeFormat(undefined, { dateStyle: "short" }).format(d);
  } catch {
    return formatDate(iso);
  }
}

/**
 * A message's date in an open conversation, the way Gmail shows it:
 *   today            → "1:58 PM (11 minutes ago)"
 *   the last 7 days  → "Thu, Dec 3, 2:20 PM (23 hours ago)"
 *   earlier this year → "Sun, Oct 18, 11:06 PM"
 *   other years      → "Tue, Dec 18, 2018, 5:58 PM"
 * Minutes and hours round down, as Gmail's do (23h 49m reads "23 hours ago");
 * past 24 hours it counts calendar days.
 */
export function formatMessageHeaderDate(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  try {
    const time = formatTime12h(d);
    const ageMs = Math.max(0, now.getTime() - d.getTime());
    const minutes = Math.floor(ageMs / 60_000);
    const hours = Math.floor(minutes / 60);
    // Past a day Gmail counts calendar days: 4 days 22 hours ago on 29 Nov, seen on
    // 4 Dec, reads "5 days ago".
    const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((midnight(now) - midnight(d)) / 86_400_000);
    const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
    const ago = hours < 1 ? plural(minutes, "minute") : hours < 24 ? plural(hours, "hour") : plural(days, "day");

    if (d.toDateString() === now.toDateString()) return `${time} (${ago})`;
    const sameYear = d.getFullYear() === now.getFullYear();
    const day = new Intl.DateTimeFormat(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      ...(sameYear ? {} : { year: "numeric" }),
    }).format(d);
    return days < 7 ? `${day}, ${time} (${ago})` : `${day}, ${time}`;
  } catch {
    return formatDate(iso);
  }
}

/** Fixed en-US so weekday and month names read consistently in calendar UI. */
export function formatCalendarDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const s = iso.trim();
  try {
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      const [y, m, d] = s.split("-").map(Number);
      return new Intl.DateTimeFormat("en-US", {
        weekday: "long",
        month: "long",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      }).format(new Date(Date.UTC(y, m - 1, d)));
    }
    const d = new Date(s);
    const hasTime = s.includes("T");
    if (hasTime) {
      return new Intl.DateTimeFormat("en-US", {
        weekday: "long",
        month: "long",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }).format(d);
    }
    return new Intl.DateTimeFormat("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    }).format(d);
  } catch {
    return iso;
  }
}

/**
 * A short bare salutation — "Dear Team,", "Hi Nishu," "Hello," — carries no
 * content on its own. Gmail's own thread-list snippet skips straight past
 * these to the actual first sentence; a collapsed message row that instead
 * shows just the greeting (see previewLineFromBody) reads as a mismatch
 * against that snippet even though both are honestly describing the same
 * message, just from different starting points.
 */
const GREETING_ONLY_RE = /^(dear|hi|hello|hey|good\s+(morning|afternoon|evening))\b[\s,][^,]{0,25},?$/i;

/**
 * First line of a message body worth showing as a preview — skips a lone
 * greeting line so a collapsed message in an open thread doesn't show "Dear
 * Team," where the list view's Gmail-provided snippet shows the real first
 * sentence. Falls back to the raw first line if nothing past the greeting
 * exists (e.g. a one-line "Thanks!" reply).
 */
export function previewLineFromBody(body: string | null | undefined): string {
  const lines = (body ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  const firstSubstantive = lines.find((l) => !GREETING_ONLY_RE.test(l));
  return firstSubstantive ?? lines[0] ?? "";
}

/** Gmail snippets sometimes include HTML markup from marketing mail — strip for list UI. */
export function cleanMailSnippet(snippet: string): string {
  // Gmail returns snippets HTML-escaped ("Master&#39;s", "&quot;Design&quot;"); decode
  // them like Gmail's own list does. &amp; goes last so "&amp;lt;" stays "&lt;".
  const codePoint = (n: number) =>
    Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
  return snippet
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_, n: string) => codePoint(parseInt(n, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => codePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "";
  try {
    const diff = Date.now() - new Date(iso).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    if (days < 30) return `${days}d ago`;
    return formatDate(iso);
  } catch {
    return "";
  }
}
