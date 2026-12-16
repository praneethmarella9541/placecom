/**
 * The counting rules behind "Sent from Gmail": which days to count, what is a
 * Nucleus email, and whose bounce a delivery-failure notice is. Gmail and the
 * database are passed in (lib/gmail-sent-sync.ts supplies the real ones), so this
 * file has no imports and is unit-tested without either.
 */

const DAY_MS = 86_400_000;
/** History counted the first time a mailbox is seen, today included. Also the furthest back a gap is filled. */
export const BACKFILL_DAYS = 90;
/**
 * Each run starts counting a little before the last one ended. A send in progress
 * at that moment was already in Gmail's Sent but not yet recorded as ours, so its
 * day is counted again even when that moment was just before midnight.
 */
const SENT_OVERLAP_MS = 60 * 60 * 1000;
const NOTICE_OVERLAP_MS = 6 * 60 * 60 * 1000;

export type SyncState = {
  syncedTo: string | null;
  backfillFrom: string | null;
  backfilledTo: string | null;
  bouncesCheckedTo: string | null;
};

export type Notice = {
  receivedAt: string;
  /** False for "still trying" notices and anything else that isn't a delivery failure. */
  failed: boolean;
  addresses: string[];
  /** The notice states exactly who failed. Otherwise `addresses` are just the ones it mentions. */
  exact: boolean;
};

export type IdPage = { ids: string[]; nextPageToken?: string };

export type MailboxReader = {
  listSent(fromMs: number, toMs: number, pageToken?: string): Promise<IdPage>;
  listNotices(sinceMs: number, pageToken?: string): Promise<IdPage>;
  /** Null when the message no longer exists. */
  readNotice(id: string): Promise<Notice | null>;
};

export type SentStore = {
  /** Which of these messages were sent by Nucleus. */
  nucleusIds(ids: string[]): Promise<Set<string>>;
  saveDay(day: string, gmailSent: number): Promise<void>;
  saveState(patch: Partial<SyncState>): Promise<void>;
  /** Which of these notices are already counted. */
  knownNotices(ids: string[]): Promise<Set<string>>;
  saveNotice(id: string, receivedAt: string, gmailFailed: number): Promise<void>;
  /**
   * Which of these addresses Nucleus emailed shortly before `receivedAt`. When
   * `exact`, also records the bounce on that email if nobody has yet.
   */
  claimForNucleus(addresses: string[], receivedAt: string, exact: boolean): Promise<Set<string>>;
};

export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function dayStart(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`);
}

export function addDays(day: string, n: number): string {
  return utcDay(dayStart(day) + n * DAY_MS);
}

/**
 * Subjects of real delivery failures. Other mail comes from postmaster@ too
 * (DMARC reports, "Delivered:" receipts), and none of it is a bounce.
 */
export function isFailureSubject(subject: string): boolean {
  if (/\(delay\)|delayed/i.test(subject)) return false;
  return /undeliver|fail|return(ed|ing) (mail|message|to sender)|not (be )?delivered|rejected/i.test(subject);
}

/** Addresses out of an X-Failed-Recipients header, lower-cased, without duplicates. */
export function failedRecipients(header: string): string[] {
  const found = header.toLowerCase().match(/[^\s<>,;"]+@[^\s<>,;"]+/g) ?? [];
  return Array.from(new Set(found));
}

/** Emails in Sent on one UTC day that Nucleus didn't send. */
async function countDay(reader: MailboxReader, store: SentStore, day: string): Promise<number> {
  const from = dayStart(day);
  // Pages can overlap when mail arrives between them, so count distinct ids.
  const ids = new Set<string>();
  let pageToken: string | undefined;
  do {
    const page = await reader.listSent(from, from + DAY_MS, pageToken);
    page.ids.forEach((id) => ids.add(id));
    pageToken = page.nextPageToken;
  } while (pageToken);
  if (ids.size === 0) return 0;
  const ours = await store.nucleusIds(Array.from(ids));
  let count = 0;
  ids.forEach((id) => {
    if (!ours.has(id)) count += 1;
  });
  return count;
}

/** Failed addresses on emails sent from Gmail, according to one notice. */
export async function gmailFailures(notice: Notice, store: Pick<SentStore, "claimForNucleus">): Promise<number> {
  if (!notice.failed) return 0;
  if (notice.addresses.length === 0) return 1;
  const ours = await store.claimForNucleus(notice.addresses, notice.receivedAt, notice.exact);
  if (notice.exact) return notice.addresses.filter((a) => !ours.has(a)).length;
  return ours.size > 0 ? 0 : 1;
}

/**
 * Brings one mailbox up to date: new sent mail, then history not yet counted, then
 * bounces. Progress is saved as it goes, so stopping at any point (out of time,
 * Gmail throttling, a crash) loses nothing and the next run carries on.
 * Returns whether everything was finished.
 */
export async function syncMailboxSent(opts: {
  reader: MailboxReader;
  store: SentStore;
  state: SyncState;
  nowMs: number;
  hasTime: () => boolean;
}): Promise<boolean> {
  const { reader, store, state, nowMs, hasTime } = opts;
  const today = utcDay(nowMs);
  const oldest = addDays(today, -(BACKFILL_DAYS - 1));

  // 1. From the last count up to now. Usually just today.
  let day = state.syncedTo ? utcDay(Date.parse(state.syncedTo) - SENT_OVERLAP_MS) : today;
  if (day < oldest) day = oldest;
  for (; day <= today; day = addDays(day, 1)) {
    if (!hasTime()) return false;
    await store.saveDay(day, await countDay(reader, store, day));
    const countedTo = Math.min(nowMs, dayStart(day) + DAY_MS);
    await store.saveState({ syncedTo: new Date(countedTo).toISOString() });
  }

  // 2. History, newest day first, once per mailbox.
  const backfillFrom = state.backfillFrom ?? oldest;
  let backfilledTo = state.backfilledTo ?? today;
  if (!state.backfillFrom || !state.backfilledTo) await store.saveState({ backfillFrom, backfilledTo });
  while (backfilledTo > backfillFrom) {
    if (!hasTime()) return false;
    const earlier = addDays(backfilledTo, -1);
    await store.saveDay(earlier, await countDay(reader, store, earlier));
    backfilledTo = earlier;
    await store.saveState({ backfilledTo });
  }

  // 3. Bounces. The marker only moves once every notice is read; until then each
  //    run lists them again and skips the ones already counted.
  const since = state.bouncesCheckedTo ? Date.parse(state.bouncesCheckedTo) - NOTICE_OVERLAP_MS : dayStart(backfillFrom);
  let pageToken: string | undefined;
  do {
    if (!hasTime()) return false;
    const page = await reader.listNotices(since, pageToken);
    const known = page.ids.length ? await store.knownNotices(page.ids) : new Set<string>();
    for (const id of page.ids) {
      if (known.has(id)) continue;
      if (!hasTime()) return false;
      const notice = await reader.readNotice(id);
      await store.saveNotice(id, notice?.receivedAt ?? new Date(nowMs).toISOString(), notice ? await gmailFailures(notice, store) : 0);
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
  await store.saveState({ bouncesCheckedTo: new Date(nowMs).toISOString() });
  return true;
}
