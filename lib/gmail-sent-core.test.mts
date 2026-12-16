import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BACKFILL_DAYS,
  addDays,
  failedRecipients,
  gmailFailures,
  isFailureSubject,
  syncMailboxSent,
  utcDay,
  type MailboxReader,
  type Notice,
  type SentStore,
  type SyncState,
} from "./gmail-sent-core.ts";

const NOW = Date.parse("2026-12-16T10:00:00Z");
const fresh = (): SyncState => ({ syncedTo: null, backfillFrom: null, backfilledTo: null, bouncesCheckedTo: null });

/** An in-memory Gmail mailbox and database. Pages are two ids long, so paging is always exercised. */
function world(opts: { sent: [id: string, at: string][]; nucleus?: string[]; notices?: Record<string, Notice>; nucleusAddresses?: string[] }) {
  const days = new Map<string, number>();
  const notices = new Map<string, number>();
  const state = fresh();
  const calls = { listSent: 0, readNotice: 0 };
  const page = (ids: string[], token?: string) => {
    const at = Number(token ?? 0);
    return { ids: ids.slice(at, at + 2), nextPageToken: at + 2 < ids.length ? String(at + 2) : undefined };
  };
  const reader: MailboxReader = {
    async listSent(from, to, token) {
      calls.listSent += 1;
      return page(opts.sent.filter(([, at]) => Date.parse(at) >= from && Date.parse(at) < to).map(([id]) => id), token);
    },
    async listNotices(since, token) {
      return page(Object.entries(opts.notices ?? {}).filter(([, n]) => Date.parse(n.receivedAt) >= since).map(([id]) => id), token);
    },
    async readNotice(id) {
      calls.readNotice += 1;
      return opts.notices?.[id] ?? null;
    },
  };
  const store: SentStore = {
    async nucleusIds(ids) { return new Set(ids.filter((id) => opts.nucleus?.includes(id))); },
    async saveDay(day, n) { days.set(day, n); },
    async saveState(patch) { Object.assign(state, patch); },
    async knownNotices(ids) { return new Set(ids.filter((id) => notices.has(id))); },
    async saveNotice(id, _at, n) { notices.set(id, n); },
    async claimForNucleus(addresses) { return new Set(addresses.filter((a) => opts.nucleusAddresses?.includes(a))); },
  };
  const run = (nowMs = NOW, hasTime: () => boolean = () => true) =>
    syncMailboxSent({ reader, store, state: { ...state }, nowMs, hasTime });
  return { days, notices, state, calls, run, sent: opts.sent };
}

const total = (m: Map<string, number>) => Array.from(m.values()).reduce((a, b) => a + b, 0);

test("first run counts today and 90 days of history, without Nucleus emails", async () => {
  const w = world({
    sent: [
      ["a", "2026-12-16T09:00:00Z"],
      ["b", "2026-12-16T08:00:00Z"],
      ["c", "2026-12-16T07:00:00Z"],
      ["old", "2026-10-01T12:00:00Z"],
      ["tooOld", "2026-08-01T12:00:00Z"],
    ],
    nucleus: ["b"],
  });
  assert.equal(await w.run(), true);
  assert.equal(w.days.get("2026-12-16"), 2);
  assert.equal(w.days.get("2026-10-01"), 1);
  assert.equal(w.days.size, BACKFILL_DAYS);
  assert.equal(total(w.days), 3);
});

test("a later run only looks at the current day", async () => {
  const w = world({ sent: [["a", "2026-12-16T09:00:00Z"]] });
  await w.run();
  w.sent.push(["b", "2026-12-16T10:30:00Z"]);
  w.calls.listSent = 0;
  await w.run(NOW + 3_600_000);
  assert.equal(w.calls.listSent, 1);
  assert.equal(w.days.get("2026-12-16"), 2);
});

test("the first run after midnight finishes the day before", async () => {
  const w = world({ sent: [] });
  await w.run(Date.parse("2026-12-16T23:10:00Z"));
  w.sent.push(["late", "2026-12-16T23:50:00Z"], ["early", "2026-12-17T00:05:00Z"]);
  await w.run(Date.parse("2026-12-17T00:10:00Z"));
  assert.equal(w.days.get("2026-12-16"), 1);
  assert.equal(w.days.get("2026-12-17"), 1);
});

test("a gap (disconnected mailbox) is filled on return", async () => {
  const w = world({ sent: [] });
  await w.run();
  w.sent.push(["x", "2026-12-18T12:00:00Z"], ["y", "2026-12-20T12:00:00Z"]);
  await w.run(Date.parse("2026-12-21T10:00:00Z"));
  assert.equal(w.days.get("2026-12-18"), 1);
  assert.equal(w.days.get("2026-12-20"), 1);
});

test("running out of time resumes where it stopped and ends with the same counts", async () => {
  const sent: [string, string][] = Array.from({ length: BACKFILL_DAYS }, (_, i) => [`m${i}`, `${addDays(utcDay(NOW), -i)}T05:00:00Z`]);
  const w = world({ sent });
  let runs = 0;
  let done = false;
  while (!done && runs < 50) {
    let left = 10;
    done = await w.run(NOW + runs * 1000, () => left-- > 0);
    runs += 1;
  }
  assert.ok(runs > 2);
  assert.equal(w.days.size, BACKFILL_DAYS);
  assert.equal(total(w.days), BACKFILL_DAYS);
});

test("bounces are counted once, and only for emails sent from Gmail", async () => {
  const at = "2026-12-15T10:00:00Z";
  const w = world({
    sent: [],
    nucleusAddresses: ["ours@x.com"],
    notices: {
      gmail: { receivedAt: at, failed: true, exact: true, addresses: ["a@x.com", "b@x.com"] },
      mixed: { receivedAt: at, failed: true, exact: true, addresses: ["ours@x.com", "c@x.com"] },
      nucleus: { receivedAt: at, failed: true, exact: true, addresses: ["ours@x.com"] },
      delay: { receivedAt: at, failed: false, exact: true, addresses: ["a@x.com"] },
    },
  });
  await w.run();
  await w.run(NOW + 60_000);
  assert.deepEqual(Object.fromEntries(w.notices), { gmail: 2, mixed: 1, nucleus: 0, delay: 0 });
  assert.equal(w.calls.readNotice, 4);
});

test("a notice that only mentions addresses counts as one failure at most", async () => {
  const store = { claimForNucleus: async (a: string[]) => new Set(a.filter((x) => x === "ours@x.com")) };
  const notice = { receivedAt: "2026-12-15T10:00:00Z", failed: true, exact: false };
  assert.equal(await gmailFailures({ ...notice, addresses: ["a@x.com", "b@x.com"] }, store), 1);
  assert.equal(await gmailFailures({ ...notice, addresses: ["a@x.com", "ours@x.com"] }, store), 0);
  assert.equal(await gmailFailures({ ...notice, addresses: [] }, store), 1);
});

test("failure subjects", () => {
  for (const s of [
    "Delivery Status Notification (Failure)",
    "Undeliverable: Invitation",
    "Mail delivery failed: returning message to sender",
    "Undelivered Mail Returned to Sender",
    "Returned mail: see transcript for details",
  ]) assert.equal(isFailureSubject(s), true, s);
  for (const s of ["Delivery Status Notification (Delay)", "Report domain: x.com Submitter: y", "Delivered: hello", "Out of office"])
    assert.equal(isFailureSubject(s), false, s);
});

test("X-Failed-Recipients parsing", () => {
  assert.deepEqual(failedRecipients("A@x.com, <b@y.com>,a@x.com"), ["a@x.com", "b@y.com"]);
  assert.deepEqual(failedRecipients(""), []);
});
