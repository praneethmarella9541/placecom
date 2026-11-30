import { test } from "node:test";
import assert from "node:assert/strict";
import { isInOwnMailbox } from "./own-mailbox.ts";
import { commonAccessScopeWithoutMail, mergeRestrictedFeatures, restrictionsForMailbox } from "./profile-access.ts";

type Row = Record<string, unknown>;

/** Just enough of the query builder: eq filters, then maybeSingle or await. */
function fakeDb(tables: Record<string, Row[]>) {
  return {
    from(table: string) {
      let rows = tables[table] ?? [];
      const q = {
        select: () => q,
        eq: (col: string, val: unknown) => ((rows = rows.filter((r) => r[col] === val)), q),
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (resolve: (v: unknown) => void) => resolve({ data: rows, error: null }),
      };
      return q;
    },
  } as never;
}

const own = { id: "own", org_owner_id: "admin", owner_user_id: "u", mailbox_type: "individual", status: "active" };
const db = (mailboxes: Row[], grants: Row[] = []) =>
  fakeDb({ profiles: [{ id: "u", mailbox_owner_id: "admin" }], mailboxes, user_mailbox_permissions: grants });
const grant = (access_level: string) => ({ user_id: "u", mailbox_id: "common", access_level });

test("own mailbox is the default and can be asked for", async () => {
  assert.equal(await isInOwnMailbox(db([own]), "u", null), true);
  assert.equal(await isInOwnMailbox(db([own]), "u", "own"), true);
});

test("a granted common mailbox is not the own mailbox", async () => {
  for (const level of ["view", "reply", "full"]) {
    assert.equal(await isInOwnMailbox(db([own], [grant(level)]), "u", "common"), false);
  }
});

test("asking for a mailbox without access falls back to the own one", async () => {
  assert.equal(await isInOwnMailbox(db([own]), "u", "common"), true);
  assert.equal(await isInOwnMailbox(db([own], [grant("none")]), "u", "common"), true);
});

test("no active own mailbox means restrictions stay", async () => {
  assert.equal(await isInOwnMailbox(db([]), "u", null), false);
  assert.equal(await isInOwnMailbox(db([{ ...own, status: "disconnected" }]), "u", "own"), false);
  assert.equal(await isInOwnMailbox(db([{ ...own, org_owner_id: "other" }]), "u", null), false);
});

test("only mailbox features are lifted in the own mailbox", () => {
  assert.deepEqual(restrictionsForMailbox(["inbox", "drive", "crm", "contacts"], true), ["crm", "contacts"]);
  assert.deepEqual(restrictionsForMailbox(["inbox", "crm"], false), ["inbox", "crm"]);
});

test("blocking Mail blocks what depends on it, and leaves common access governing the rest", () => {
  const merged = mergeRestrictedFeatures({ role: "staff" }, { restricted_features: ["inbox", "crm", "drive"] });
  assert.deepEqual([...merged].sort(), ["campaigns", "crm", "drive", "inbox", "mailTemplates", "sequences"]);
  // Only Mail drags others with it.
  assert.deepEqual(mergeRestrictedFeatures({ role: "staff" }, { restricted_features: ["sequences"] }), ["sequences"]);
  // All of them are mailbox features, so a member's own mailbox keeps them.
  assert.deepEqual(restrictionsForMailbox(merged, true), ["crm"]);
  assert.deepEqual(commonAccessScopeWithoutMail(merged, ["inbox", "drive", "docs", "calendar", "crm"]), ["docs", "calendar"]);
  assert.equal(commonAccessScopeWithoutMail(["drive"], ["drive", "docs"]), null);
});
