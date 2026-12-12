import { isCalendarInviteThread } from "@/lib/calendar-invite-email";
import { inlineImageUrlPrefix, isInlineImageUrl } from "@/lib/inline-images";
import { describeUpstreamFetchError } from "@/lib/fetch-errors";
import { cleanMailSnippet } from "@/lib/utils";
import {
  extractSingleFromEmail,
  normalizeGmailSearchQuery,
} from "@/lib/gmail-search-query";
import { draftSubjectForDisplay } from "@/lib/gmail-draft-subject";
import { encodeMimeHeader, repairMojibake } from "@/lib/mime-subject";
import { throwIfGmailInsufficientScope } from "@/lib/gmail-scope-error";
import {
  fetchGmail,
  GMAIL_COST,
  gmailPaceUnitsPerSec,
  newCallTiming,
  type GmailCallTiming,
  type GmailPriority,
} from "@/lib/gmail-quota";
import { markSendBlocked } from "@/lib/gmail-send-block";
import { GmailSendLimitError, isMailSendingLimit, parseRetryAfter } from "@/lib/gmail-send-limit";
import {
  getCachedThreadMeta,
  setCachedThreadMeta,
  type ThreadMeta,
} from "@/lib/gmail-thread-meta-cache";
import { waitUntil } from "@vercel/functions";
import {
  createThreadMetaSaver,
  hydrateThreadMetaFromStore,
  type StoredMetaItem,
} from "@/lib/gmail-thread-meta-store";
import { gmailArrivalIso, gmailArrivalMs } from "@/lib/gmail-arrival-time";
import { mixedMessageIds, threadHasRealAttachment } from "@/lib/gmail-attachment-check";

const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";

export type MailFolder = "inbox" | "sent" | "drafts" | "trash" | "spam" | "allmail";

export type ThreadListItem = {
  /** Thread id — used to open `/api/gmail/threads/:id` (same as Gmail conversation). */
  id: string;
  snippet: string;
  subject: string;
  from: string;
  date: string;
  /**
   * Arrival time of the last message in the thread that carries INBOX — what
   * Gmail's Inbox (and its category tabs) shows and ranks a conversation by, so
   * a reply you sent doesn't change it. "" when no message is in the Inbox.
   * Absent on rows cached before this field existed.
   */
  inboxDate?: string;
  /**
   * The same for the other label views Gmail dates this way (Important, Starred,
   * Sent): arrival time of the last message carrying that label, so in Important
   * a reply you sent (not itself important) doesn't move the conversation.
   * A label is absent when no message carries it. Absent as a whole on rows
   * cached before this field existed.
   */
  labelDates?: Partial<Record<DatedViewLabel, string>>;
  historyId?: string;
  /** Each distinct sender's From header in the thread, oldest first — for the "me, raghu" label. */
  participants?: string[];
  /** Messages in the thread. */
  messageCount?: number;
  /** Present for drafts list rows — stable key when multiple drafts share a thread. */
  draftId?: string;
  /** True if any message in the thread carries the Gmail UNREAD label. */
  unread?: boolean;
  /** True if any message in the thread is starred. Rendered as a star icon
   *  in the row rather than a chip. */
  starred?: boolean;
  /** At least one message carries a real attached file (not an inline picture). The header
   *  call only shows a multipart/mixed wrapper, which newsletters use without attaching
   *  anything, so a flagged thread is confirmed from its part structure
   *  (lib/gmail-attachment-check.ts) before this is set. */
  hasAttachments?: boolean;
  /** Calendar invitation thread (shows calendar icon instead of paperclip in list). */
  hasCalendarInvite?: boolean;
  /** Any message carries IMPORTANT — rendered as its own icon, like STARRED. */
  important?: boolean;
  /** Unique label ids across all messages in the thread. The UI maps these
   *  through the labels list to render chips. Excludes folder-state labels
   *  (INBOX/SENT/DRAFT/etc.) AND STARRED (which has its own icon). */
  labelIds?: string[];
  /** Streamed skeleton row: id/snippet only, header fields still being fetched. */
  pending?: boolean;
};

export type ThreadListPage = {
  threads: ThreadListItem[];
  nextPageToken?: string;
  /** Where this page's server time went, in ms. */
  timings?: { listMs: number; storeMs: number; rowsMs: number };
};

type ThreadListFolder = Exclude<MailFolder, "drafts">;

/** Label views (besides the Inbox, see `inboxDate`) that date a conversation by its last message with the label. */
export const DATED_VIEW_LABELS = ["IMPORTANT", "STARRED", "SENT"] as const;
export type DatedViewLabel = (typeof DATED_VIEW_LABELS)[number];

/**
 * Views opened as folder "inbox" + one of these labels list the whole label, as
 * Gmail's Starred and Important do — archived conversations included — rather
 * than only the part of it still in the Inbox.
 */
const WHOLE_LABEL_VIEWS = new Set(["STARRED", "IMPORTANT"]);

const LABELS: Record<ThreadListFolder, string[]> = {
  inbox: ["INBOX"],
  sent: ["SENT"],
  trash: ["TRASH"],
  spam: ["SPAM"],
  allmail: [],
};

const QUERY: Record<ThreadListFolder, string> = {
  inbox: "",
  sent: "",
  trash: "",
  spam: "",
  allmail: "",
};

async function fetchMessageMeta(
  accessToken: string,
  messageId: string,
  opts?: { includeTo?: boolean; mailboxKey?: string }
): Promise<{
  subject: string;
  from: string;
  date: string;
  to?: string;
  labelIds?: string[];
  hasAttachments?: boolean;
}> {
  const params = new URLSearchParams({ format: "metadata" });
  params.append("metadataHeaders", "Subject");
  params.append("metadataHeaders", "From");
  params.append("metadataHeaders", "Date");
  params.append("metadataHeaders", "Content-Type");
  if (opts?.includeTo) params.append("metadataHeaders", "To");
  const url = `${GMAIL_API}/messages/${encodeURIComponent(messageId)}?${params.toString()}`;
  try {
    const res = await fetchGmail(
      url,
      { headers: { Authorization: `Bearer ${accessToken}` } },
      { mailboxKey: opts?.mailboxKey, cost: GMAIL_COST.messagesGet }
    );
    if (!res.ok) return { subject: "", from: "", date: "", to: "", labelIds: [] };
    const data = (await res.json()) as {
      internalDate?: string;
      labelIds?: string[];
      payload?: { headers?: { name?: string; value?: string }[] };
    };
    const headers = data.payload?.headers || [];
    const get = (k: string) => {
      const lower = k.toLowerCase();
      const h = headers.find((x) => (x.name || "").toLowerCase() === lower);
      return (h?.value || "").trim();
    };
    let date = get("Date");
    if (data.internalDate) {
      const ms = parseInt(data.internalDate, 10);
      if (!Number.isNaN(ms)) date = new Date(ms).toISOString();
    }
    const to = opts?.includeTo ? get("To") : undefined;
    const contentType = get("Content-Type");
    const hasAttachments = /^multipart\/mixed/i.test(contentType);
    return {
      subject: repairMojibake(get("Subject")),
      from: get("From"),
      date,
      labelIds: data.labelIds ?? [],
      hasAttachments,
      ...(to !== undefined ? { to } : {}),
    };
  } catch {
    return { subject: "", from: "", date: "", to: "", labelIds: [] };
  }
}

/** Gmail drafts — synced via `users.drafts.list` (requires gmail.readonly). */
export async function listDraftsPage(
  accessToken: string,
  options: {
    maxResults: number;
    pageToken?: string;
    searchQuery?: string;
    /** Mailbox this page is billed to — scopes the shared quota bucket. */
    mailboxKey?: string;
  }
): Promise<ThreadListPage> {
  const params = new URLSearchParams({
    maxResults: String(Math.min(Math.max(options.maxResults, 1), 100)),
  });
  if (options.pageToken) params.set("pageToken", options.pageToken);
  const q = normalizeGmailSearchQuery(options.searchQuery || "");
  if (q) params.set("q", q);

  const url = `${GMAIL_API}/drafts?${params.toString()}`;
  let res: Response;
  try {
    res = await fetchGmail(
      url,
      { headers: { Authorization: `Bearer ${accessToken}` } },
      { mailboxKey: options.mailboxKey, cost: GMAIL_COST.draftsList }
    );
  } catch (e) {
    throw new Error(describeUpstreamFetchError(e, "Gmail API (drafts list)"));
  }

  if (res.status === 401) {
    const err = new Error("UNAUTHORIZED") as Error & { code?: string };
    err.code = "UNAUTHORIZED";
    throw err;
  }

  if (!res.ok) {
    const text = await res.text();
    throwIfGmailInsufficientScope(res.status, text);
    throw new Error(`Gmail drafts list ${res.status}: ${text}`);
  }

  const data = (await res.json()) as {
    drafts?: {
      id: string;
      message?: { id?: string; threadId?: string; snippet?: string };
    }[];
    nextPageToken?: string;
  };

  const raw = data.drafts || [];
  const threads: ThreadListItem[] = await Promise.all(
    raw.map(async (d) => {
      const messageId = d.message?.id || "";
      const snippet = d.message?.snippet || "";
      if (!messageId) {
        return {
          id: d.id, // use draftId as the unique row id to avoid threadId collisions
          snippet,
          subject: draftSubjectForDisplay(""),
          from: "",
          date: "",
          draftId: d.id,
        };
      }
      const meta = await fetchMessageMeta(accessToken, messageId, {
        includeTo: true,
        mailboxKey: options.mailboxKey,
      });
      const toLine = (meta.to || "").trim();
      const displayLine = toLine || meta.from.trim() || "Draft";
      return {
        id: d.id, // use draftId as the unique row id to avoid threadId collisions
        snippet: cleanMailSnippet(snippet || meta.subject || ""),
        subject: draftSubjectForDisplay(meta.subject),
        from: displayLine,
        date: meta.date,
        draftId: d.id,
        hasAttachments: meta.hasAttachments,
      };
    })
  );

  return { threads, nextPageToken: data.nextPageToken };
}

/**
 * Map CATEGORY_* label ids → Gmail search query terms.
 * Gmail's tabs are not the CATEGORY_* labels: of the 50 threads Gmail showed in
 * one mailbox's Primary tab, 45 carried CATEGORY_UPDATES and not
 * CATEGORY_PERSONAL, so `labelIds=CATEGORY_PERSONAL` lists a different set of
 * threads. Only the `category:primary` search matches Gmail's own tab.
 *
 * Known cost: a search ranks threads by when they *started*, not by latest
 * Inbox activity as Gmail's tab does, so a long-running thread with a new
 * message can sit pages deeper than in Gmail.
 */
const CATEGORY_LABEL_TO_QUERY: Record<string, string> = {
  CATEGORY_PERSONAL:   "category:primary",
  CATEGORY_PROMOTIONS: "category:promotions",
  CATEGORY_SOCIAL:     "category:social",
  CATEGORY_UPDATES:    "category:updates",
  CATEGORY_FORUMS:     "category:forums",
};

const FOLDER_LABELS_FOR_CHIPS = new Set([
  "INBOX",
  "SENT",
  "DRAFT",
  "TRASH",
  "SPAM",
  "UNREAD",
  "CHAT",
  // STARRED and IMPORTANT get their own icons in the row, so they are state,
  // not chips — same as Gmail.
  "STARRED",
  "IMPORTANT",
]);

type RawThreadMessages = {
  messages?: {
    id: string;
    internalDate?: string;
    labelIds?: string[];
    payload?: { headers?: GmailHeader[] };
  }[];
};

/** Turn a threads.get(format=metadata) body into the cacheable half of a list row. */
function deriveThreadMeta(td: RawThreadMessages): ThreadMeta {
  const msgs = td.messages || [];
  // Subject comes from the first message; From/Date from the last.
  const first = msgs[0];
  const last = msgs[msgs.length - 1] ?? first;
  const getH = (msg: typeof first, key: string) => {
    const h = (msg?.payload?.headers || []).find(
      (x) => (x.name || "").toLowerCase() === key.toLowerCase()
    );
    return (h?.value || "").trim();
  };
  // Dates are arrival times, as Gmail's list shows them (lib/gmail-arrival-time.ts).
  const date = gmailArrivalIso(last?.id, last?.internalDate) || getH(last, "Date");
  const lastInbox = [...msgs].reverse().find((m) => (m.labelIds ?? []).includes("INBOX"));
  const inboxDate = lastInbox ? gmailArrivalIso(lastInbox.id, lastInbox.internalDate) || getH(lastInbox, "Date") : "";
  const labelDates: Partial<Record<DatedViewLabel, string>> = {};
  for (const label of DATED_VIEW_LABELS) {
    const lastWith = [...msgs].reverse().find((m) => (m.labelIds ?? []).includes(label));
    const at = lastWith ? gmailArrivalIso(lastWith.id, lastWith.internalDate) || getH(lastWith, "Date") : "";
    if (at) labelDates[label] = at;
  }
  const allLabelIds = Array.from(new Set(msgs.flatMap((m) => m.labelIds ?? [])));
  // hasAttachments — any message whose top-level Content-Type starts with
  // multipart/mixed (Gmail's signal for "has attachments").
  const hasAttachments = msgs.some((m) => {
    const ct =
      (m.payload?.headers || []).find((h) => (h.name || "").toLowerCase() === "content-type")
        ?.value || "";
    return /^multipart\/mixed/i.test(ct);
  });
  // Distinct senders by address, in the order they first wrote.
  const seen = new Set<string>();
  const participants: string[] = [];
  for (const m of msgs) {
    const from = getH(m, "From");
    const key = from.match(/<([^>]+)>/)?.[1]?.trim().toLowerCase() ?? from.toLowerCase();
    if (!from || seen.has(key)) continue;
    seen.add(key);
    participants.push(from);
  }
  return {
    participants,
    messageCount: msgs.length,
    subject: repairMojibake(getH(first, "Subject")),
    from: getH(last, "From"),
    date,
    inboxDate,
    labelDates,
    // Strip folder-state labels — the row's folder tab already conveys this.
    labelIds: allLabelIds.filter((id) => !FOLDER_LABELS_FOR_CHIPS.has(id)),
    unread: allLabelIds.includes("UNREAD"),
    starred: allLabelIds.includes("STARRED"),
    important: allLabelIds.includes("IMPORTANT"),
    hasAttachments,
  };
}

/**
 * Coalesces concurrent `threads.get` calls for the same thread+historyId.
 *
 * The warmed list views overlap heavily (a Primary thread is also in INBOX,
 * IMPORTANT and All Mail) and they warm in parallel, so without this the cache
 * would only help *sequential* requests — every concurrent view would still pay
 * its own 10 units for the identical thread.
 */
const metaInflight = new Map<string, Promise<ThreadMeta | null>>();

async function fetchThreadMeta(
  accessToken: string,
  threadId: string,
  historyId: string | undefined,
  mailboxKey: string | undefined,
  priority: GmailPriority | undefined,
  /** Called with each row actually fetched from Gmail (not cache hits), to be saved to the shared store. */
  onFetched?: (item: StoredMetaItem) => void,
  /** Called once per row fetched from Gmail with where its time went. */
  onTiming?: (t: GmailCallTiming & { totalMs: number }) => void
): Promise<ThreadMeta | null> {
  const cached = getCachedThreadMeta(mailboxKey, threadId, historyId);
  if (cached) return cached;

  const key = `${mailboxKey ?? "-"}:${threadId}:${historyId ?? "-"}`;
  if (historyId) {
    const existing = metaInflight.get(key);
    if (existing) return existing;
  }

  const params = new URLSearchParams({ format: "metadata" });
  params.append("metadataHeaders", "Subject");
  params.append("metadataHeaders", "From");
  params.append("metadataHeaders", "Date");
  // Used to derive hasAttachments cheaply (multipart/mixed → has files).
  params.append("metadataHeaders", "Content-Type");

  const promise = (async () => {
    try {
      const timing = newCallTiming();
      const startedAt = Date.now();
      const res = await fetchGmail(
        `${GMAIL_API}/threads/${encodeURIComponent(threadId)}?${params.toString()}`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
        { mailboxKey, cost: GMAIL_COST.threadsGet, priority, timing }
      );
      if (!res.ok) return null;
      const td = (await res.json()) as RawThreadMessages;
      const meta = deriveThreadMeta(td);
      // The header rule says "maybe"; confirm it from the message structure. If Gmail can't be
      // asked, keep the guess but don't remember the row, so the next load asks again.
      let confirmed = true;
      if (meta.hasAttachments) {
        const verdict = await threadHasRealAttachment(accessToken, mixedMessageIds(td.messages ?? []), {
          mailboxKey,
          priority,
        });
        if (verdict === null) confirmed = false;
        else meta.hasAttachments = verdict;
      }
      if (confirmed) {
        setCachedThreadMeta(mailboxKey, threadId, historyId, meta);
        if (historyId) onFetched?.({ threadId, historyId, meta });
      }
      onTiming?.({ ...timing, totalMs: Date.now() - startedAt });
      return meta;
    } catch {
      return null;
    }
  })();

  if (historyId) {
    metaInflight.set(key, promise);
    void promise.finally(() => metaInflight.delete(key));
  }
  return promise;
}

/**
 * Fill in each listed thread's header row.
 *
 * Was an unbounded `Promise.all` of raw `threads.get` calls — a 100-row page
 * fired 100 at once (1,000 quota units in a single burst), which is what tripped
 * the per-minute ceiling. Every call is now cache-checked, deduped against
 * concurrent twins, and metered by the shared quota bucket, so the bucket paces
 * the fan-out rather than a fixed constant that knew nothing about what the rest
 * of the app was spending at the same moment.
 */
/**
 * Rows in progress at once. A row holds a slot while it waits for its pacing turn and while
 * Gmail answers (~450ms from a dev machine, ~600ms per row in all), so keeping the pace
 * saturated needs about 1 + latency / gap slots — 6 at 100 units/s — and slow calls (1.5s
 * seen) need more headroom. Measured at pace 100: 5 slots reached ~75-79 units/s on a 50-row
 * page; a simulation with a jittery 480ms Gmail gave 6.1s (5 slots) vs 5.6s (10 slots), no
 * gain beyond. So the default is one second's worth of calls: pace / 10 units per call
 * (10 at pace 100), never below 5. A waiting row isn't a request in flight — the pace still
 * limits Gmail's load. Override with GMAIL_ROW_CONCURRENCY.
 */
const ROW_FETCH_CONCURRENCY = (() => {
  const n = parseInt(process.env.GMAIL_ROW_CONCURRENCY || "", 10);
  if (Number.isFinite(n) && n >= 1) return n;
  return Math.max(5, Math.round(gmailPaceUnitsPerSec("interactive") / GMAIL_COST.threadsGet));
})();

async function mapThreadsWithMeta(
  accessToken: string,
  rawThreads: { id: string; snippet?: string; historyId?: string }[],
  mailboxKey: string | undefined,
  priority: GmailPriority | undefined,
  /** Called as each row resolves, so a streaming caller can send it without waiting for the rest. */
  onRow?: (row: ThreadListItem) => void,
  /** Aborted when the client leaves the page — rows not yet started are then never fetched. */
  signal?: AbortSignal,
  /** Called with each row fetched from Gmail (not cache hits), for the shared store. */
  onFetched?: (item: StoredMetaItem) => void,
  /**
   * Asked before each group of rows is started, with the rows not yet started; false
   * stops the rest. A background warm-up uses it to skip rows saved meanwhile and to
   * step aside when a person opens the page.
   */
  shouldContinue?: (remaining: { id: string; historyId?: string }[]) => Promise<boolean>,
  onTiming?: (t: GmailCallTiming & { totalMs: number }) => void
): Promise<ThreadListItem[]> {
  const buildRow = async (t: { id: string; snippet?: string; historyId?: string }): Promise<ThreadListItem> => {
    const snippet = cleanMailSnippet(t.snippet || "");
    const meta = await fetchThreadMeta(accessToken, t.id, t.historyId, mailboxKey, priority, onFetched, onTiming);
    const row: ThreadListItem = meta
      ? {
          id: t.id,
          snippet,
          historyId: t.historyId,
          ...meta,
          hasCalendarInvite: isCalendarInviteThread({
            subject: meta.subject,
            from: meta.from,
            snippet,
          }),
        }
      : { id: t.id, snippet, subject: "", from: "", date: "", historyId: t.historyId };
    onRow?.(row);
    return row;
  };

  // A small pool rather than all rows at once: if the user pages on, the rows not
  // yet started are dropped instead of all being spent against the Gmail quota.
  const rows: ThreadListItem[] = new Array(rawThreads.length);
  let next = 0;
  let stopped = false;
  const worker = async () => {
    while (next < rawThreads.length && !signal?.aborted && !stopped) {
      const i = next++;
      // Every 5th row, ask whether to carry on (the answer may also refresh what's stored).
      if (shouldContinue && i % 5 === 0 && !(await shouldContinue(rawThreads.slice(i)))) {
        stopped = true;
        break;
      }
      rows[i] = await buildRow(rawThreads[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(ROW_FETCH_CONCURRENCY, rawThreads.length) }, worker));
  if (signal?.aborted) throw new Error("Request aborted");
  return rows.filter(Boolean);
}

/**
 * The Gmail `labelIds` / `q` a list view maps to — shared by the list itself and
 * by the count of how many threads it holds, so the two always agree.
 *
 * When a search query is active, ALL folder/label restrictions drop so results
 * come from all mail (inbox + sent + etc.) — exactly like Gmail's own search bar.
 * Folder + category filters apply only when browsing.
 */
function buildThreadListQuery(options: {
  folder: ThreadListFolder;
  labelId?: string;
  searchQuery?: string;
}): { rawUserQ: string; isSearch: boolean; labels: string[]; q: string } {
  const rawUserQ = normalizeGmailSearchQuery(options.searchQuery || "");
  const isSearch = rawUserQ.length > 0;
  const wholeLabel = !isSearch && options.folder === "inbox" && !!options.labelId && WHOLE_LABEL_VIEWS.has(options.labelId);
  const labels: string[] = isSearch ? [] : wholeLabel ? [] : [...LABELS[options.folder]];
  const categoryQuery = !isSearch && options.labelId ? CATEGORY_LABEL_TO_QUERY[options.labelId] : undefined;
  if (!isSearch && options.labelId && !categoryQuery && !labels.includes(options.labelId)) {
    labels.push(options.labelId);
  }
  const baseQ = isSearch ? "" : QUERY[options.folder];
  const q = [baseQ, categoryQuery, rawUserQ].filter(Boolean).join(" ");
  return { rawUserQ, isSearch, labels, q };
}

/**
 * How many threads a list view holds — the "of N" in the pager. Gmail's own
 * `resultSizeEstimate` can't be used: for a query it's closer to "a bit more than
 * you've paged through" than a total. So count for real, ids only (500 per call, 10
 * units each), on the background lane so it never slows what the user is waiting
 * on, and stop at `cap` — the pager then shows "N+".
 */
export async function countThreadsUpTo(
  accessToken: string,
  options: {
    folder: ThreadListFolder;
    labelId?: string;
    searchQuery?: string;
    mailboxKey?: string;
    cap: number;
    /** Stop early (the user moved on). */
    signal?: AbortSignal;
  }
): Promise<{ count: number; capped: boolean }> {
  const { labels, q } = buildThreadListQuery(options);
  let count = 0;
  let pageToken: string | undefined;
  do {
    if (options.signal?.aborted) throw new Error("aborted");
    const params = new URLSearchParams({ maxResults: "500", fields: "nextPageToken,threads/id" });
    for (const l of labels) params.append("labelIds", l);
    if (q) params.set("q", q);
    if (pageToken) params.set("pageToken", pageToken);
    const res = await fetchGmail(
      `${GMAIL_API}/threads?${params.toString()}`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
      { mailboxKey: options.mailboxKey, cost: GMAIL_COST.threadsList, priority: "batch" }
    );
    if (res.status === 401) {
      const err = new Error("UNAUTHORIZED") as Error & { code?: string };
      err.code = "UNAUTHORIZED";
      throw err;
    }
    if (!res.ok) {
      const text = await res.text();
      throwIfGmailInsufficientScope(res.status, text);
      throw new Error(`Gmail threads count ${res.status}: ${text}`);
    }
    const data = await readListJson<{ threads: { id: string }[]; nextPageToken: string }>(res);
    count += data.threads?.length ?? 0;
    pageToken = data.nextPageToken;
    if (pageToken && count >= options.cap) return { count: options.cap, capped: true };
  } while (pageToken);
  return { count, capped: false };
}

/**
 * Category tabs and All Mail, in Gmail's order.
 *
 * All Mail has the same problem from another side: Gmail's own list puts a
 * conversation where its latest message (a reply you sent included) puts it, but
 * the API's order apparently doesn't count your own sent reply. A conversation
 * whose newest message was your 3 Dec reply came back on a later page than the
 * one Gmail shows it on, and re-sorting can't pull a thread across pages. So All
 * Mail is paged the same way, keyed on the latest message (row `date`).
 *
 * Which threads are in a tab is only answered by a `category:primary` search
 * (the CATEGORY_* labels don't match Gmail's tabs), but a search ranks threads
 * by when they *started*: a conversation begun on 29 Nov with a new message on
 * 2 Dec sat at #101 of Primary, where Gmail shows it at #44. Gmail's tabs are
 * ordered by each thread's last Inbox arrival, which only a thread's own
 * messages tell (row `inboxDate`).
 *
 * So a page is built from a time window instead of Gmail's page token:
 *   1. List the ids of every tab thread with activity between `from` and the
 *      cursor (`after:` / `before:` search terms; ids only, cheap).
 *   2. Load their rows (mostly cached) and keep those whose Inbox date falls in
 *      the window. Every thread whose Inbox date is in the window is in that
 *      list, so if at least a page of them is, the newest of them are exactly
 *      the page Gmail shows.
 *   3. Too few: widen the window, sized from how many it found, and repeat.
 * The next page's token is a cursor: the last row's Inbox date and id.
 */
/**
 * A threads.list response body as JSON, or `{}` when it is empty. With a `fields`
 * mask and nothing to return — no threads in the window, no next page — Gmail
 * can answer 200 with an empty body, and res.json() then throws "Unexpected end
 * of JSON input". The Forums tab hit exactly that: its 15 threads are all old, so
 * the first 2-day window matched none and the whole tab failed to load.
 */
async function readListJson<T extends object>(res: Response): Promise<Partial<T>> {
  const text = await res.text();
  if (!text.trim()) return {};
  return JSON.parse(text) as Partial<T>;
}

const RECENCY_TOKEN_PREFIX = "nc1.";
const DAY_MS = 24 * 60 * 60 * 1000;
const FIRST_WINDOW_MS = 2 * DAY_MS;
/** Wide enough to hold any mailbox's whole history: a window this size ends the list. */
const MAX_WINDOW_MS = 30 * 365 * DAY_MS;
/** Ids listed per window at most; past this the window is cut short (logged). */
const MAX_WINDOW_IDS = 1500;

type RecencyCursor = { t: number; id: string };

function isRecencyToken(token: string): boolean {
  return token.startsWith(RECENCY_TOKEN_PREFIX);
}

function encodeRecencyToken(c: RecencyCursor): string {
  return RECENCY_TOKEN_PREFIX + Buffer.from(JSON.stringify(c)).toString("base64url");
}

function decodeRecencyToken(token: string | undefined): RecencyCursor | undefined {
  if (!token || !isRecencyToken(token)) return undefined;
  try {
    const c = JSON.parse(Buffer.from(token.slice(RECENCY_TOKEN_PREFIX.length), "base64url").toString()) as RecencyCursor;
    return Number.isFinite(c.t) && typeof c.id === "string" ? c : undefined;
  } catch {
    return undefined;
  }
}

async function listCategoryPageByRecency(
  accessToken: string,
  options: {
    folder: ThreadListFolder;
    labelId?: string;
    maxResults: number;
    pageToken?: string;
    mailboxKey?: string;
    priority?: GmailPriority;
    signal?: AbortSignal;
    shouldContinue?: (remaining: { id: string; historyId?: string }[]) => Promise<boolean>;
    logLabel?: string;
    labels: string[];
    q: string;
    startedAt: number;
    /**
     * Which date orders the view: "inbox" — the last Inbox arrival, for the Inbox's
     * category tabs; "latest" — the latest message, for All Mail.
     */
    dateKey: "inbox" | "latest";
  }
): Promise<ThreadListPage> {
  const pageSize = Math.min(Math.max(options.maxResults, 1), 100);
  const cursor = decodeRecencyToken(options.pageToken);
  const until = cursor?.t ?? Date.now();
  const beforeTerm = cursor ? `before:${Math.floor(cursor.t / 1000) + 1}` : "";
  // The view's date for a row: its last Inbox arrival in a category tab (rows
  // cached before that field existed fall back to their latest message), or its
  // latest message in All Mail.
  const viewDate = (r: ThreadListItem) => (options.dateKey === "inbox" ? r.inboxDate || r.date : r.date);
  const keyMs = (r: ThreadListItem) => Date.parse(r.date) || 0;
  const newerFirst = (a: ThreadListItem, b: ThreadListItem) =>
    keyMs(b) - keyMs(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
  const pastCursor = (r: ThreadListItem) =>
    !cursor || keyMs(r) < cursor.t || (keyMs(r) === cursor.t && r.id < cursor.id);

  const rowsById = new Map<string, ThreadListItem>();
  const saver = createThreadMetaSaver(options.mailboxKey);
  let listMs = 0;
  let storeMs = 0;
  let rowsMs = 0;
  let listed = 0;
  let windows = 0;
  let windowMs = FIRST_WINDOW_MS;

  try {
    for (;;) {
      windows++;
      const from = Math.max(0, until - windowMs);
      const q = [options.q, `after:${Math.floor(from / 1000)}`, beforeTerm].filter(Boolean).join(" ");

      // 1. Ids (and snippet/historyId) of every tab thread active in the window.
      const listStartedAt = Date.now();
      const raw: { id: string; snippet?: string; historyId?: string }[] = [];
      let gmailToken: string | undefined;
      let cutShort = false;
      do {
        const params = new URLSearchParams({
          maxResults: "500",
          q,
          fields: "nextPageToken,threads(id,snippet,historyId)",
        });
        for (const l of options.labels) params.append("labelIds", l);
        if (gmailToken) params.set("pageToken", gmailToken);
        let res: Response;
        try {
          res = await fetchGmail(
            `${GMAIL_API}/threads?${params.toString()}`,
            { headers: { Authorization: `Bearer ${accessToken}` } },
            { mailboxKey: options.mailboxKey, cost: GMAIL_COST.threadsList, priority: options.priority }
          );
        } catch (e) {
          throw new Error(describeUpstreamFetchError(e, "Gmail API (threads list)"));
        }
        if (res.status === 401) {
          const err = new Error("UNAUTHORIZED") as Error & { code?: string };
          err.code = "UNAUTHORIZED";
          throw err;
        }
        if (!res.ok) {
          const text = await res.text();
          throwIfGmailInsufficientScope(res.status, text);
          throw new Error(`Gmail threads list ${res.status}: ${text}`);
        }
        const data = await readListJson<{
          threads: { id: string; snippet?: string; historyId?: string }[];
          nextPageToken: string;
        }>(res);
        raw.push(...(data.threads ?? []));
        gmailToken = data.nextPageToken;
        if (gmailToken && raw.length >= MAX_WINDOW_IDS) {
          cutShort = true;
          break;
        }
      } while (gmailToken);
      listMs += Date.now() - listStartedAt;
      listed = raw.length;

      // 2. Rows for the threads not loaded by a narrower window already.
      const fresh = raw.filter((t) => !rowsById.has(t.id));
      const storeStartedAt = Date.now();
      await hydrateThreadMetaFromStore(options.mailboxKey, fresh);
      storeMs += Date.now() - storeStartedAt;
      const rowsStartedAt = Date.now();
      const rows = await mapThreadsWithMeta(
        accessToken,
        fresh,
        options.mailboxKey,
        options.priority,
        undefined,
        options.signal,
        (item) => saver.add(item),
        options.shouldContinue
      );
      rowsMs += Date.now() - rowsStartedAt;
      // Fewer rows than asked for: a background warm-up was told to stop (shouldContinue).
      const stopped = rows.length < fresh.length;
      for (const r of rows) rowsById.set(r.id, { ...r, date: viewDate(r) });

      const inWindow = [...rowsById.values()].filter((r) => pastCursor(r) && keyMs(r) >= from);
      const reachedStart = windowMs >= MAX_WINDOW_MS;
      if (cutShort) {
        console.warn(
          `[mail-tab] ${options.folder}/${options.labelId ?? ""}: over ${MAX_WINDOW_IDS} threads in a ${Math.round(windowMs / DAY_MS)}-day window — page may be incomplete`
        );
      }

      // 3. A full page (or the whole history) — done.
      if (inWindow.length >= pageSize || reachedStart || cutShort || stopped || options.signal?.aborted) {
        inWindow.sort(newerFirst);
        const page = inWindow.slice(0, pageSize);
        const last = page[page.length - 1];
        const more = inWindow.length > pageSize || (!reachedStart && page.length > 0);
        console.log(
          `[${options.logLabel ?? "mail-tab"}] ${options.folder}/${options.labelId ?? ""} windows=${windows} ` +
            `span=${Math.round(windowMs / DAY_MS)}d listed=${listed} loaded=${rowsById.size} shown=${page.length} ` +
            `list=${listMs}ms store=${storeMs}ms rows=${rowsMs}ms gmail=${saver.count}`
        );
        return {
          threads: page,
          nextPageToken: more && last ? encodeRecencyToken({ t: keyMs(last), id: last.id }) : undefined,
          timings: { listMs, storeMs, rowsMs },
        };
      }

      // Too few: widen, sized from what this window held (x2 to x8), so the next
      // window lands near a page without loading far more threads than needed.
      const found = Math.max(inWindow.length, 1);
      const factor = Math.min(8, Math.max(2, Math.ceil((pageSize * 1.3) / found)));
      windowMs = Math.min(MAX_WINDOW_MS, windowMs * factor);
    }
  } finally {
    const finalSave = saver.done();
    try {
      waitUntil(finalSave);
    } catch {
      /* not on Vercel — the promise just runs on */
    }
  }
}

export async function listThreadsPage(
  accessToken: string,
  options: {
    folder: ThreadListFolder;
    maxResults: number;
    pageToken?: string;
    /** Gmail search terms (same syntax as Gmail search box), AND-ed with folder filters. */
    searchQuery?: string;
    /** Optional additional label id to filter by (intersected with folder labels).
     *  CATEGORY_* labels are translated to `category:xxx` query terms so threads
     *  that Gmail hasn't explicitly tagged still appear (matches Gmail's own tabs). */
    labelId?: string;
    /** Mailbox this page is billed to — scopes the quota bucket and the thread
     *  metadata cache. Omit only where no mailbox identity is available; the
     *  call then runs unmetered and uncached. */
    mailboxKey?: string;
    /** "batch" lets background scans yield the reserve to interactive traffic. */
    priority?: GmailPriority;
    /** Streaming callers: the list as soon as `threads.list` returns, rows still `pending`. */
    onSkeleton?: (page: ThreadListPage) => void;
    /** Streaming callers: each row as its header fetch resolves. */
    onRow?: (row: ThreadListItem) => void;
    /** Client disconnected — stop fetching the rows still waiting. */
    signal?: AbortSignal;
    /** See mapThreadsWithMeta — lets a background warm-up stop early. */
    shouldContinue?: (remaining: { id: string; historyId?: string }[]) => Promise<boolean>;
    /** Log prefix; defaults to mail-list / mail-search. */
    logLabel?: string;
  }
): Promise<ThreadListPage> {
  const startedAt = Date.now();
  const { rawUserQ, isSearch, labels, q } = buildThreadListQuery(options);

  // Inbox category tabs (Primary, Promotions, …) are paged by latest Inbox
  // arrival, the way Gmail orders them — see listCategoryPageByRecency. A Gmail
  // page token (from a list cached before this existed) takes the old path once.
  if (
    !isSearch &&
    options.folder === "inbox" &&
    options.labelId &&
    CATEGORY_LABEL_TO_QUERY[options.labelId] &&
    (!options.pageToken || isRecencyToken(options.pageToken))
  ) {
    return listCategoryPageByRecency(accessToken, { ...options, labels, q, startedAt, dateKey: "inbox" });
  }

  // All Mail is paged by latest message the same way (see listCategoryPageByRecency).
  if (
    !isSearch &&
    options.folder === "allmail" &&
    !options.labelId &&
    (!options.pageToken || isRecencyToken(options.pageToken))
  ) {
    return listCategoryPageByRecency(accessToken, { ...options, labels, q, startedAt, dateKey: "latest" });
  }

  // For pure `from:X` queries, also run a supplemental full-text search for
  // the person's email address. This catches Google notification emails
  // (e.g. "shared a file with you", Drive activity) that are sent FROM
  // Google's system addresses but mention the person's email in the body/
  // subject — Gmail's own search surfaces these, we mirror that behaviour.
  const fromEmail = isSearch ? extractSingleFromEmail(rawUserQ) : null;

  const requestedMax = Math.min(Math.max(options.maxResults, 1), 100);
  const fetchSize = requestedMax;
  const params = new URLSearchParams({ maxResults: String(fetchSize) });
  for (const l of labels) params.append("labelIds", l);
  if (q) params.set("q", q);
  if (options.pageToken) params.set("pageToken", options.pageToken);

  const url = `${GMAIL_API}/threads?${params.toString()}`;

  let res: Response;
  let supplementalIds: string[] = [];
  try {
    if (fromEmail && !options.pageToken) {
      const mentionUrl = `${GMAIL_API}/threads?${new URLSearchParams({
        maxResults: String(requestedMax),
        q: `"${fromEmail}"`,
      }).toString()}`;
      const listInit = { headers: { Authorization: `Bearer ${accessToken}` } };
      const listOpts = {
        mailboxKey: options.mailboxKey,
        cost: GMAIL_COST.threadsList,
        priority: options.priority,
      };
      const [primaryRes, mentionRes] = await Promise.all([
        fetchGmail(url, listInit, listOpts),
        fetchGmail(mentionUrl, listInit, listOpts),
      ]);
      res = primaryRes;
      if (mentionRes.ok) {
        const mentionData = (await mentionRes.json()) as { threads?: { id: string }[] };
        supplementalIds = (mentionData.threads ?? []).map((t) => t.id).filter(Boolean);
      }
    } else {
      res = await fetchGmail(
        url,
        { headers: { Authorization: `Bearer ${accessToken}` } },
        { mailboxKey: options.mailboxKey, cost: GMAIL_COST.threadsList, priority: options.priority }
      );
    }
  } catch (e) {
    throw new Error(describeUpstreamFetchError(e, "Gmail API (threads list)"));
  }

  if (res.status === 401) {
    const err = new Error("UNAUTHORIZED") as Error & { code?: string };
    err.code = "UNAUTHORIZED";
    throw err;
  }

  if (!res.ok) {
    const text = await res.text();
    throwIfGmailInsufficientScope(res.status, text);
    throw new Error(`Gmail threads list ${res.status}: ${text}`);
  }

  const data = (await res.json()) as {
    threads?: { id: string; snippet?: string; historyId?: string }[];
    nextPageToken?: string;
  };

  let rawThreads = data.threads || [];
  const nextPageTokenFromApi = data.nextPageToken;

  if (isSearch && supplementalIds.length > 0) {
    const seen = new Set(rawThreads.map((t) => t.id));
    const merged = [...rawThreads];
    for (const tid of supplementalIds) {
      if (!seen.has(tid)) {
        seen.add(tid);
        merged.push({ id: tid });
      }
    }
    rawThreads = merged.slice(0, requestedMax);
  }

  const listMs = Date.now() - startedAt;
  options.onSkeleton?.({
    threads: rawThreads.map((t) => ({
      id: t.id,
      snippet: cleanMailSnippet(t.snippet || ""),
      subject: "",
      from: "",
      date: "",
      historyId: t.historyId,
      pending: true,
    })),
    nextPageToken: nextPageTokenFromApi,
  });

  // Rows already fetched by this or another server instance (or teammate) come
  // from the shared store — the list call's historyId proves they're current — so
  // only genuinely new or changed threads cost a Gmail call.
  const storeStartedAt = Date.now();
  const storeHits = await hydrateThreadMetaFromStore(options.mailboxKey, rawThreads);
  const storeMs = Date.now() - storeStartedAt;
  const rowsStartedAt = Date.now();
  const saver = createThreadMetaSaver(options.mailboxKey);
  // Where a cold page's time goes, summed over the rows fetched from Gmail (see the [mail-cold] log below).
  const cold = { calls: 0, sharedMs: 0, localMs: 0, httpMs: 0, totalMs: 0, maxTotalMs: 0, attempts: 0, backoffMs: 0 };

  // Gmail dates (and, with the sort below, orders) a conversation by its last
  // message *in the view*: the last Inbox arrival in the Inbox and its category
  // tabs, the last important/starred/sent message in Important/Starred/Sent. So a
  // reply you sent doesn't move a conversation in the Inbox or Important. All mail,
  // search and user-label filters show the latest message. Rows cached before a
  // field existed keep their latest-message date.
  const viewLabel: "INBOX" | DatedViewLabel | null = isSearch
    ? null
    : options.folder === "sent"
      ? "SENT"
      : options.folder !== "inbox"
        ? null
        : !options.labelId || options.labelId.startsWith("CATEGORY_")
          ? "INBOX"
          : options.labelId === "IMPORTANT" || options.labelId === "STARRED"
            ? options.labelId
            : null;
  const forView = (row: ThreadListItem): ThreadListItem => {
    const viewDate =
      viewLabel === "INBOX" ? row.inboxDate : viewLabel ? row.labelDates?.[viewLabel] : undefined;
    return viewDate ? { ...row, date: viewDate } : row;
  };
  const onRow = options.onRow;

  const threads: ThreadListItem[] = (await mapThreadsWithMeta(
    accessToken,
    rawThreads,
    options.mailboxKey,
    options.priority,
    onRow ? (row) => onRow(forView(row)) : undefined,
    options.signal,
    (item) => saver.add(item),
    options.shouldContinue,
    (t) => {
      cold.calls++;
      cold.sharedMs += t.sharedMs;
      cold.localMs += t.localMs;
      cold.httpMs += t.httpMs;
      cold.totalMs += t.totalMs;
      cold.maxTotalMs = Math.max(cold.maxTotalMs, t.totalMs);
      cold.attempts += t.attempts;
      cold.backoffMs += t.backoffMs;
    }
  )).map(forView);
  const rowsMs = Date.now() - rowsStartedAt;
  // Rows were saved in batches as they arrived; the last partial batch is saved after the page
  // is returned, not before — the rows are already on screen, and this write is a database
  // round trip (~250ms from a dev machine) that only delayed the page reporting "done".
  // waitUntil keeps it alive past the response on Vercel.
  const finalSave = saver.done();
  try {
    waitUntil(finalSave);
  } catch {
    /* not on Vercel — the promise just runs on */
  }
  if (cold.calls > 0) {
    const pace = gmailPaceUnitsPerSec(options.priority ?? "interactive");
    const n = cold.calls;
    const avg = (ms: number) => Math.round(ms / n);
    console.log(
      `[mail-cold] ${options.priority ?? "interactive"} fetched=${n} wall=${rowsMs}ms ` +
        `(ideal at ${pace} units/s: ${Math.round((n * GMAIL_COST.threadsGet * 1000) / pace)}ms) | ` +
        `per row avg: shared-wait=${avg(cold.sharedMs)}ms own-pacing=${avg(cold.localMs)}ms ` +
        `gmail-http=${avg(cold.httpMs)}ms total=${avg(cold.totalMs)}ms (slowest ${cold.maxTotalMs}ms) | ` +
        `attempts=${cold.attempts} (retries=${cold.attempts - n}) backoff=${cold.backoffMs}ms | ` +
        `effective=${Math.round((n * GMAIL_COST.threadsGet * 1000) / Math.max(rowsMs, 1))} units/s (workers=${ROW_FETCH_CONCURRENCY}) | ` +
        (Math.round((n * GMAIL_COST.threadsGet * 1000) / Math.max(rowsMs, 1)) >= pace * 0.8
          ? "AT THE CAP (the pace is the limit)"
          : n < 15
            ? "BELOW THE CAP (too few rows to ramp up — normal for small batches)"
            : "BELOW THE CAP (slots x Gmail latency is the limit — raise GMAIL_ROW_CONCURRENCY)")
    );
  }
  // Splits a slow load into "Gmail list call" vs "per-row header fetches" (which
  // includes time queued in the quota bucket) — the two have different fixes.
  console.log(
    `[${options.logLabel ?? (isSearch ? "mail-search" : "mail-list")}] ${options.folder}${options.labelId ? `/${options.labelId}` : ""} ` +
      `list=${listMs}ms store=${storeMs}ms rows=${rowsMs}ms n=${rawThreads.length} hits=${storeHits} gmail=${saver.count}`
  );

  // Gmail's own order (from data.threads above) ranks a thread by when it last
  // touched the requested label — for the Inbox tabs, "last INBOX arrival",
  // which is now also the date shown (forView). So this sort normally leaves
  // Gmail's order as it is; it only settles near-ties and views whose shown date
  // is the latest message (Sent, All mail), so the list never contradicts the
  // dates on it. It can only reorder within a page, never move a thread between
  // pages. Threads whose date lookup failed (empty string) sort last rather
  // than to the top, which an empty-string compare would otherwise do.
  const dateMs = (d: string) => {
    // Usually ISO (internalDate was present, above) but falls back to the raw
    // RFC 2822 `Date` header when it wasn't — Date.parse handles both, a plain
    // string compare wouldn't for the latter.
    const ms = Date.parse(d);
    return Number.isNaN(ms) ? 0 : ms;
  };
  threads.sort((a, b) => {
    if (!a.date && !b.date) return 0;
    if (!a.date) return 1;
    if (!b.date) return -1;
    return dateMs(b.date) - dateMs(a.date);
  });

  return { threads, nextPageToken: nextPageTokenFromApi, timings: { listMs, storeMs, rowsMs } };
}

/**
 * Remove the UNREAD label from every message in a thread.
 * Requires the gmail.modify scope.
 */
export async function markThreadRead(
  accessToken: string,
  threadId: string,
  opts?: { mailboxKey?: string }
): Promise<void> {
  const url = `${GMAIL_API}/threads/${encodeURIComponent(threadId)}/modify`;
  let res: Response;
  try {
    res = await fetchGmail(
      url,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ removeLabelIds: ["UNREAD"] }),
      },
      { mailboxKey: opts?.mailboxKey, cost: GMAIL_COST.threadsModify }
    );
  } catch (e) {
    throw new Error(describeUpstreamFetchError(e, "Gmail API (mark thread read)"));
  }
  if (res.status === 401) {
    const err = new Error("UNAUTHORIZED") as Error & { code?: string };
    err.code = "UNAUTHORIZED";
    throw err;
  }
  if (!res.ok) {
    const text = await res.text();
    throwIfGmailInsufficientScope(res.status, text);
    throw new Error(`Gmail mark-read ${res.status}: ${text}`);
  }
}

type GmailHeader = { name?: string; value?: string };

function getHeader(headers: GmailHeader[] | undefined, key: string): string {
  if (!headers) return "";
  const lower = key.toLowerCase();
  const h = headers.find((x) => (x.name || "").toLowerCase() === lower);
  return (h?.value || "").trim();
}

function decodeBase64Url(data: string): string {
  const pad = data.length % 4;
  const padded = pad ? data + "=".repeat(4 - pad) : data;
  const b64 = padded.replace(/-/g, "+").replace(/_/g, "/");
  try {
    return Buffer.from(b64, "base64").toString("utf8");
  } catch {
    return "";
  }
}

function collectParts(
  payload: Record<string, unknown>,
  targetMime: string
): string[] {
  const mimeType = String(payload.mimeType || "");
  const body = payload.body as { data?: string } | undefined;
  const parts = payload.parts as Record<string, unknown>[] | undefined;
  const chunks: string[] = [];
  if (mimeType === targetMime && body?.data) {
    chunks.push(decodeBase64Url(body.data));
  }
  if (Array.isArray(parts)) {
    for (const p of parts) {
      chunks.push(...collectParts(p as Record<string, unknown>, targetMime));
    }
  }
  return chunks;
}

export type AttachmentInfo = {
  attachmentId: string;
  filename: string;
  mimeType: string;
  size: number;
  /** Content-ID for inline MIME parts (`cid:` in HTML). */
  contentId?: string;
  /** Inline image bytes from Gmail `body.data` when no attachmentId. */
  inlineDataUri?: string;
};

export type ThreadMessageView = {
  id: string;
  threadId: string;
  subject: string;
  from: string;
  to: string;
  cc: string;
  bcc: string;
  date: string;
  body: string;
  bodyHtml: string;
  /** Gmail's own one-line preview of this message (HTML-decoded) — what Gmail shows on a collapsed message. */
  snippet?: string;
  /** This message carries STARRED — Gmail stars messages, and a conversation is starred when any of them is. */
  starred?: boolean;
  messageIdHeader?: string;
  attachments: AttachmentInfo[];
  /** Only present when it differs from From — Gmail's own "Show details" omits a redundant reply-to too. */
  replyTo?: string;
  /** Return-Path domain — Gmail's "mailed-by" (e.g. a relay like amazonses.com sending on the real sender's behalf). */
  mailedBy?: string;
  /** DKIM-Signature `d=` domain — Gmail's "signed-by". */
  signedBy?: string;
};

/** Return-Path is `<bounce+xyz@domain.com>` — Gmail's "mailed-by" is just the domain. */
function domainFromReturnPath(value: string): string | undefined {
  const m = value.match(/@([^>\s]+)>?\s*$/);
  return m?.[1]?.toLowerCase();
}

/** DKIM-Signature is `v=1; a=rsa-sha256; ...; d=domain.com; s=selector; ...` — Gmail's "signed-by" is the `d=` domain. */
function domainFromDkimSignature(value: string): string | undefined {
  const m = value.match(/(?:^|;)\s*d=([^;\s]+)/i);
  return m?.[1]?.toLowerCase();
}

function collectAttachments(payload: Record<string, unknown>, messageId: string): AttachmentInfo[] {
  const attachments: AttachmentInfo[] = [];
  const body = payload.body as { attachmentId?: string; size?: number; data?: string } | undefined;
  const filename = String(payload.filename || "");
  const mimeType = String(payload.mimeType || "application/octet-stream");
  const headers = (payload.headers as GmailHeader[]) || [];
  const contentIdRaw = getHeader(headers, "Content-ID");
  const contentLocationRaw = getHeader(headers, "Content-Location");
  const contentId = contentIdRaw
    ? contentIdRaw.replace(/^<|>$/g, "").trim()
    : contentLocationRaw
      ? contentLocationRaw.replace(/^<|>$/g, "").trim()
      : undefined;
  const parts = payload.parts as Record<string, unknown>[] | undefined;

  if (body?.attachmentId) {
    attachments.push({
      attachmentId: body.attachmentId,
      filename: filename || "inline",
      mimeType,
      size: body.size || 0,
      contentId: contentId || undefined,
    });
  } else if (body?.data && mimeType.startsWith("image/")) {
    const b64 = body.data.replace(/-/g, "+").replace(/_/g, "/");
    attachments.push({
      attachmentId: `inline-data:${contentId || filename || messageId}`,
      filename: filename || "inline",
      mimeType,
      size: body.size || 0,
      contentId: contentId || undefined,
      inlineDataUri: `data:${mimeType};base64,${b64}`,
    });
  }

  if (Array.isArray(parts)) {
    for (const p of parts) {
      attachments.push(...collectAttachments(p as Record<string, unknown>, messageId));
    }
  }
  return attachments;
}

// Labels that represent folder/state — excluded from the returned labelIds
// so callers only see meaningful user/category labels.
const FOLDER_LABEL_IDS = new Set([
  "INBOX", "SENT", "DRAFT", "TRASH", "SPAM", "UNREAD",
]);

export type GetThreadResult = {
  messages: ThreadMessageView[];
  /** Union of all labelIds across messages in the thread, excluding folder/state labels. */
  labelIds: string[];
  /** The thread's historyId when fetched — the list row carries the same id, so a client can tell its copy is out of date. */
  historyId?: string;
};

export async function getThreadMessages(
  accessToken: string,
  threadId: string,
  opts?: { mailboxKey?: string; priority?: GmailPriority }
): Promise<GetThreadResult> {
  const url = `${GMAIL_API}/threads/${encodeURIComponent(threadId)}?format=full`;
  let res: Response;
  try {
    res = await fetchGmail(
      url,
      { headers: { Authorization: `Bearer ${accessToken}` } },
      { mailboxKey: opts?.mailboxKey, cost: GMAIL_COST.threadsGet, priority: opts?.priority }
    );
  } catch (e) {
    throw new Error(describeUpstreamFetchError(e, "Gmail API (thread get)"));
  }

  if (res.status === 401) {
    const err = new Error("UNAUTHORIZED") as Error & { code?: string };
    err.code = "UNAUTHORIZED";
    throw err;
  }
  if (!res.ok) {
    const text = await res.text();
    throwIfGmailInsufficientScope(res.status, text);
    throw new Error(`Gmail thread get ${res.status}: ${text}`);
  }

  const data = (await res.json()) as {
    id: string;
    historyId?: string;
    messages?: {
      id: string;
      threadId?: string;
      internalDate?: string;
      labelIds?: string[];
      snippet?: string;
      payload?: Record<string, unknown>;
    }[];
  };

  const rawMsgs = data.messages || [];
  // Arrival time, the same clock the list uses (lib/gmail-arrival-time.ts).
  const arrival = (m: (typeof rawMsgs)[number]) => gmailArrivalMs(m.id, m.internalDate) ?? 0;
  const sorted = [...rawMsgs].sort((a, b) => arrival(a) - arrival(b));

  // Collect union of all label ids across messages — extract here so the
  // route doesn't need a second Gmail round-trip to get them.
  const labelIdSet = new Set<string>();
  for (const m of rawMsgs) {
    for (const id of m.labelIds ?? []) {
      if (!FOLDER_LABEL_IDS.has(id)) labelIdSet.add(id);
    }
  }

  const messages: ThreadMessageView[] = [];
  for (const m of sorted) {
    const payload = m.payload || {};
    const headers = (payload.headers as GmailHeader[]) || [];
    const subject = repairMojibake(getHeader(headers, "Subject"));
    const from = getHeader(headers, "From");
    const to = getHeader(headers, "To");
    const cc = getHeader(headers, "Cc");
    const bcc = getHeader(headers, "Bcc");
    const dateHeader = getHeader(headers, "Date");
    const messageIdHeader = getHeader(headers, "Message-ID");
    const date = gmailArrivalIso(m.id, m.internalDate) || dateHeader;
    const body = collectParts(payload, "text/plain").join("\n\n").trim();
    const bodyHtml = collectParts(payload, "text/html").join("").trim();
    const attachments = collectAttachments(payload, m.id);

    // "Show details" fields — format=full (already fetched above) returns every
    // header, these three just weren't extracted before.
    const replyToHeader = getHeader(headers, "Reply-To");
    const returnPath = getHeader(headers, "Return-Path");
    const dkimSignature = getHeader(headers, "DKIM-Signature");
    const replyTo =
      replyToHeader && replyToHeader.trim().toLowerCase() !== from.trim().toLowerCase()
        ? replyToHeader
        : undefined;
    const mailedBy = returnPath ? domainFromReturnPath(returnPath) : undefined;
    const signedBy = dkimSignature ? domainFromDkimSignature(dkimSignature) : undefined;

    messages.push({
      id: m.id,
      threadId: m.threadId || data.id,
      subject,
      from,
      to,
      cc,
      bcc,
      date: date || new Date().toISOString(),
      body,
      bodyHtml,
      snippet: cleanMailSnippet(m.snippet ?? "") || undefined,
      starred: (m.labelIds ?? []).includes("STARRED"),
      messageIdHeader: messageIdHeader || undefined,
      attachments,
      replyTo,
      mailedBy,
      signedBy,
    });
  }

  return { messages, labelIds: Array.from(labelIdSet), historyId: data.historyId };
}

function toBase64Url(buf: Buffer): string {
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "<br>");
}

const MIME_ALT_BOUNDARY = "----=_PlaceAlt_001";
const MIME_MIXED_BOUNDARY = "----=_PlaceMixed_001";
const MIME_RELATED_BOUNDARY = "----=_PlaceRelated_001";

/** A photo embedded in the HTML body, referenced from it as `cid:<cid>`. */
type InlineImagePart = { cid: string; mimeType: string; filename: string; base64Data: string };

/**
 * Inserted photos by URL → bytes. A mass send or a sequence run sends the same
 * photo to every recipient, so it is fetched once per process, not per mail.
 * Bounded so a long-lived process can't grow it without limit.
 */
const inlineImageCache = new Map<string, { mimeType: string; base64Data: string }>();
const INLINE_IMAGE_CACHE_MAX = 50;

async function fetchInlineImage(
  url: string
): Promise<{ mimeType: string; base64Data: string } | null> {
  const hit = inlineImageCache.get(url);
  if (hit) return hit;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const mimeType = (res.headers.get("content-type") || "image/png").split(";")[0].trim();
    if (!mimeType.startsWith("image/")) return null;
    const entry = { mimeType, base64Data: Buffer.from(await res.arrayBuffer()).toString("base64") };
    if (inlineImageCache.size >= INLINE_IMAGE_CACHE_MAX) {
      const oldest = inlineImageCache.keys().next().value;
      if (oldest !== undefined) inlineImageCache.delete(oldest);
    }
    inlineImageCache.set(url, entry);
    return entry;
  } catch {
    return null;
  }
}

/**
 * Embed the photos inserted in compose (lib/inline-images): each `<img>` whose
 * src is one of our inline-image URLs becomes a `cid:` reference to a MIME part
 * carried inside the mail — how Gmail sends an inserted photo, and what clients
 * that hold back remote images (Outlook) show without a click. Only our own
 * bucket's URLs are fetched; anything else, and any photo that can't be
 * fetched, stays a plain linked image.
 */
async function embedInlineImages(
  html: string
): Promise<{ html: string; parts: InlineImagePart[] }> {
  const prefix = inlineImageUrlPrefix();
  if (!html || !html.includes(prefix)) return { html, parts: [] };

  const parts: InlineImagePart[] = [];
  const cidByUrl = new Map<string, string>();
  const srcRe = /(<img\b[^>]*\bsrc=)(["'])([^"']+)\2/gi;
  const urls = new Set<string>();
  for (const m of Array.from(html.matchAll(srcRe))) {
    if (isInlineImageUrl(m[3])) urls.add(m[3]);
  }

  for (const url of Array.from(urls)) {
    const image = await fetchInlineImage(url);
    if (!image) continue;
    const cid = `placecom-img-${parts.length + 1}-${Date.now().toString(36)}@placecom`;
    const filename =
      decodeURIComponent(url.split("/").pop() || "image").replace(/^[0-9a-f-]{36}-/, "") || "image";
    parts.push({ cid, mimeType: image.mimeType, filename, base64Data: image.base64Data });
    cidByUrl.set(url, cid);
  }

  if (parts.length === 0) return { html, parts };
  return {
    html: html.replace(srcRe, (whole, head: string, quote: string, src: string) => {
      const cid = cidByUrl.get(src);
      return cid ? `${head}${quote}cid:${cid}${quote}` : whole;
    }),
    parts,
  };
}

/**
 * multipart/related: the alternative (text + HTML) part plus the photos its
 * HTML references by `cid:`.
 */
function buildRelatedPart(altPart: string, images: InlineImagePart[]): string {
  const lines = [
    `--${MIME_RELATED_BOUNDARY}`,
    `Content-Type: multipart/alternative; boundary="${MIME_ALT_BOUNDARY}"`,
    "",
    altPart,
  ];
  for (const img of images) {
    lines.push(
      `--${MIME_RELATED_BOUNDARY}`,
      `Content-Type: ${img.mimeType}; name="${img.filename}"`,
      "Content-Transfer-Encoding: base64",
      `Content-ID: <${img.cid}>`,
      `Content-Disposition: inline; filename="${img.filename}"`,
      "",
      img.base64Data
    );
  }
  lines.push(`--${MIME_RELATED_BOUNDARY}--`);
  return lines.join("\r\n");
}

export type SendAttachment = {
  filename: string;
  mimeType: string;
  base64Data: string;
};

/**
 * Strip HTML tags to derive a plain-text fallback for the alternative MIME
 * part. Converts <br>, <p>, <li> to newlines; <strong>/<em>/etc. just
 * become their inner text. Good enough for the plain-text body that
 * receiving clients without HTML support see — they get readable text.
 */
function htmlToPlainText(html: string): string {
  return html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function buildAlternativePart(
  plainText: string,
  trackingPixelUrl?: string,
  htmlBodyInput?: string
): string {
  // If caller supplied real HTML (from a rich-text editor), use it directly
  // and derive a plain-text fallback. Otherwise wrap the plain text in a
  // simple div, matching the previous behaviour for plain-text-only senders.
  const usingRichHtml = !!htmlBodyInput && htmlBodyInput.trim().length > 0;
  const plain = usingRichHtml ? htmlToPlainText(htmlBodyInput!) : plainText;
  const rawHtml = usingRichHtml
    ? htmlBodyInput!
    : `<div style="font-family:sans-serif;font-size:14px;line-height:1.6">${escapeHtml(plainText)}</div>`;
  const htmlBody = trackingPixelUrl
    ? `${rawHtml}<img src="${trackingPixelUrl}" width="1" height="1" style="display:none" alt="" />`
    : rawHtml;

  return [
    `--${MIME_ALT_BOUNDARY}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    plain,
    `--${MIME_ALT_BOUNDARY}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    htmlBody,
    `--${MIME_ALT_BOUNDARY}--`,
  ].join("\r\n");
}

function buildMimeBody(
  plainText: string,
  trackingPixelUrl?: string,
  attachments?: SendAttachment[],
  htmlBody?: string,
  inlineImages: InlineImagePart[] = []
): { contentType: string; body: string } {
  const altPart = buildAlternativePart(plainText, trackingPixelUrl, htmlBody);
  const hasInline = inlineImages.length > 0;
  // The body as one part: plain alternative, or wrapped with its photos.
  const bodyType = hasInline
    ? `multipart/related; boundary="${MIME_RELATED_BOUNDARY}"`
    : `multipart/alternative; boundary="${MIME_ALT_BOUNDARY}"`;
  const bodyPart = hasInline ? buildRelatedPart(altPart, inlineImages) : altPart;

  if (!attachments || attachments.length === 0) {
    return { contentType: bodyType, body: bodyPart };
  }

  const parts: string[] = [
    `--${MIME_MIXED_BOUNDARY}`,
    `Content-Type: ${bodyType}`,
    "",
    bodyPart,
  ];

  for (const att of attachments) {
    parts.push(
      `--${MIME_MIXED_BOUNDARY}`,
      `Content-Type: ${att.mimeType}; name="${att.filename}"`,
      "Content-Transfer-Encoding: base64",
      `Content-Disposition: attachment; filename="${att.filename}"`,
      "",
      att.base64Data
    );
  }

  parts.push(`--${MIME_MIXED_BOUNDARY}--`);

  return {
    contentType: `multipart/mixed; boundary="${MIME_MIXED_BOUNDARY}"`,
    body: parts.join("\r\n"),
  };
}

const SEND_MAX_BACKOFF_MS = 20_000;

export async function sendMailViaGmail(
  accessToken: string,
  options: {
    to: string;
    cc?: string;
    bcc?: string;
    subject: string;
    textBody: string;
    /** Optional rich HTML body. If provided, the MIME message uses this
     *  directly as the text/html part and derives the text/plain part
     *  from it. Otherwise textBody is wrapped in a simple HTML envelope. */
    htmlBody?: string;
    threadId?: string;
    inReplyToMessageId?: string;
    references?: string;
    trackingPixelUrl?: string;
    attachments?: SendAttachment[];
    /** Mailbox this send is billed to — scopes the shared quota bucket. */
    mailboxKey?: string;
    /** "batch" for cron-driven sequence sends, so they yield to live traffic. */
    priority?: GmailPriority;
  }
): Promise<{ id: string; threadId: string }> {
  let inReplyTo = "";
  let references = options.references || "";
  let subject = options.subject;

  if (options.inReplyToMessageId) {
    const msgUrl = `${GMAIL_API}/messages/${encodeURIComponent(options.inReplyToMessageId)}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=Subject&metadataHeaders=References`;
    const gm = await fetchGmail(
      msgUrl,
      { headers: { Authorization: `Bearer ${accessToken}` } },
      { mailboxKey: options.mailboxKey, cost: GMAIL_COST.messagesGet, priority: options.priority }
    );
    if (gm.ok) {
      const meta = (await gm.json()) as {
        payload?: { headers?: GmailHeader[] };
      };
      const headers = meta.payload?.headers || [];
      const mid = getHeader(headers, "Message-ID");
      const sub = repairMojibake(getHeader(headers, "Subject"));
      const ref = getHeader(headers, "References");
      if (mid) inReplyTo = mid;
      if (sub && options.subject.trim() === "") {
        subject = /^Re:\s/i.test(sub) ? sub : `Re: ${sub}`;
      }
      if (ref && inReplyTo) {
        references = `${ref} ${inReplyTo}`.trim();
      } else if (inReplyTo) {
        references = inReplyTo;
      }
    }
  }

  const subj = (subject || "").trim() || "(no subject)";
  const embedded = options.htmlBody
    ? await embedInlineImages(options.htmlBody)
    : { html: options.htmlBody, parts: [] as InlineImagePart[] };
  const { contentType, body: mimeBody } = buildMimeBody(
    options.textBody,
    options.trackingPixelUrl,
    options.attachments,
    embedded.html,
    embedded.parts
  );

  const rawLines = [
    `To: ${options.to}`,
    ...(options.cc ? [`Cc: ${options.cc}`] : []),
    ...(options.bcc ? [`Bcc: ${options.bcc}`] : []),
    `Subject: ${encodeMimeHeader(subj)}`,
    "MIME-Version: 1.0",
    `Content-Type: ${contentType}`,
  ];
  if (inReplyTo) rawLines.push(`In-Reply-To: ${inReplyTo}`);
  if (references) rawLines.push(`References: ${references}`);
  rawLines.push("", mimeBody);
  const raw = rawLines.join("\r\n");
  const encoded = toBase64Url(Buffer.from(raw, "utf8"));

  const body: { raw: string; threadId?: string } = { raw: encoded };
  if (options.threadId) body.threadId = options.threadId;

  const sendUrl = `${GMAIL_API}/messages/send`;
  let res: Response;
  try {
    res = await fetchGmail(
      sendUrl,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      },
      {
        mailboxKey: options.mailboxKey,
        cost: GMAIL_COST.messagesSend,
        priority: options.priority,
        // The send route is cut off at 60s; give up while there is still time to say why.
        maxBackoffMs: SEND_MAX_BACKOFF_MS,
      }
    );
  } catch (e) {
    throw new Error(describeUpstreamFetchError(e, "Gmail API (send)"));
  }

  if (res.status === 401) {
    const err = new Error("UNAUTHORIZED") as Error & { code?: string };
    err.code = "UNAUTHORIZED";
    throw err;
  }
  if (!res.ok) {
    const text = await res.text();
    if (isMailSendingLimit(res.status, text)) {
      if (options.mailboxKey) await markSendBlocked(options.mailboxKey);
      throw new GmailSendLimitError(parseRetryAfter(text));
    }
    throwIfGmailInsufficientScope(res.status, text);
    throw new Error(`Gmail send ${res.status}: ${text}`);
  }

  const sent = (await res.json()) as { id: string; threadId: string };
  return { id: sent.id, threadId: sent.threadId };
}

