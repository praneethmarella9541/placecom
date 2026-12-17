import assert from "node:assert/strict";
import { test } from "node:test";
import { inviteEligibility } from "./invite-eligibility.ts";

const INVITED = "2026-12-16T18:56:38Z";
const AFTER = "2026-12-17T04:21:28Z";
const BEFORE = "2026-12-01T00:00:00Z";

/** Answers the two head counts; a null count stands for a failed query. */
function db(counts: { profiles?: number | null; sequences?: number | null } = {}) {
  return {
    from: (table: "profiles" | "sequences") => ({
      select: () => ({
        eq: async () => {
          const count = counts[table] === undefined ? 0 : counts[table];
          return { count, error: count === null ? { message: "down" } : null };
        },
      }),
    }),
  } as never;
}

const check = (profile: Parameters<typeof inviteEligibility>[2], counts?: Parameters<typeof db>[0]) =>
  inviteEligibility(db(counts), "u1", profile, INVITED);

test("someone without a team joins", async () => {
  assert.equal(await check(null), "join");
  assert.equal(await check({ role: "staff", mailbox_owner_id: null, created_at: BEFORE }), "join");
});

test("a newcomer made admin of an empty workspace at sign-up joins and gives it up", async () => {
  assert.equal(await check({ role: "admin", mailbox_owner_id: null, created_at: AFTER }), "join-from-own-workspace");
});

test("someone already on a team stays there", async () => {
  assert.equal(await check({ role: "staff", mailbox_owner_id: "a1", created_at: AFTER }), "no");
});

test("an admin from before the invite, or with a workspace in use, is never moved", async () => {
  assert.equal(await check({ role: "admin", mailbox_owner_id: null, created_at: BEFORE }), "no");
  assert.equal(await check({ role: "admin", mailbox_owner_id: null, created_at: AFTER }, { profiles: 2 }), "no");
  assert.equal(await check({ role: "admin", mailbox_owner_id: null, created_at: AFTER }, { sequences: 1 }), "no");
  assert.equal(await check({ role: "admin", mailbox_owner_id: null }), "no");
});

test("a failed lookup leaves the admin where they are", async () => {
  assert.equal(await check({ role: "admin", mailbox_owner_id: null, created_at: AFTER }, { profiles: null }), "no");
});
