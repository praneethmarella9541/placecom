import type { SupabaseClient } from "@supabase/supabase-js";

import { CLAIM_LEASE_SECONDS } from "@/lib/sequence-due-check";

/**
 * How much mail a mailbox may have sent in the last 24 hours before scheduled mail waits.
 *
 * Gmail's own limit covers everything the account sends, and a large scheduled batch can use all
 * of it, leaving nobody able to answer a reply. So the scheduler stops short: it holds its mail
 * once the mailbox's total reaches this figure. Mail a person sends by hand is never held here.
 *
 * Override with GMAIL_SCHEDULED_SEND_CAP.
 */
const DEFAULT_SCHEDULED_SEND_CAP = 1800;

/** Shortest wait before held mail is looked at again. */
export const SEND_LIMIT_HOLD_MS = 15 * 60_000;

/** Shown against a held recipient, in place of its next send time. */
export const SEND_LIMIT_WAITING_NOTE =
  "Waiting — this mailbox is at its sending limit. It goes out automatically.";

const DAY_MS = 24 * 3_600_000;
/** Ids per request, to keep the query string a safe length. */
const ID_CHUNK = 100;

/**
 * One Gmail account mail leaves from. Gmail's limit is per account, so an individual mailbox
 * (BYOM) and the org's common one are counted and held separately.
 */
export type SendingMailbox = {
  /** The org: the admin's user id. */
  orgId: string;
  /** The individual mailbox's id; null = the org's common mailbox (as in `sequences.mailbox_id`). */
  mailboxId: string | null;
};

/** Arguments for `.filter()`: rows of this mailbox only. A null mailbox_id always means the common one. */
function inMailbox(mailboxId: string | null, column = "mailbox_id"): [string, string, string | null] {
  return [column, mailboxId ? "eq" : "is", mailboxId];
}

export function scheduledSendCap(): number {
  const n = Number(process.env.GMAIL_SCHEDULED_SEND_CAP?.trim() || NaN);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_SCHEDULED_SEND_CAP;
}

/**
 * Mails this app has sent from the mailbox in the last 24 hours. Mail sent from Gmail itself is
 * invisible here, which is part of why the cap sits below Gmail's limit.
 *
 * Two disjoint sets: every tracked mail (hand-sent, mass-sent and scheduled alike) by the people
 * who send from this mailbox, plus the scheduled mails that went out without tracking.
 */
export async function sentInLast24h(
  svc: SupabaseClient,
  mailbox: SendingMailbox,
  now: Date = new Date(),
): Promise<number> {
  const since = new Date(now.getTime() - DAY_MS).toISOString();

  const { orgId, mailboxId } = mailbox;

  const { data: members, error: membersError } = await svc
    .from("profiles")
    .select("id")
    // An admin sends from their own mailbox even if they are also linked to another.
    .or(`id.eq.${orgId},and(mailbox_owner_id.eq.${orgId},role.neq.admin)`);
  if (membersError) throw new Error(`Send count failed (members): ${membersError.message}`);
  const memberIds = new Set<string>([orgId, ...(members ?? []).map((m) => m.id as string)]);

  const [tracked, untracked] = await Promise.all([
    svc
      .from("email_tracking")
      .select("id", { count: "exact", head: true })
      .filter(...inMailbox(mailboxId))
      .in("user_id", Array.from(memberIds))
      .gte("sent_at", since)
      // The row is written before the send; "__pending__" means Gmail never confirmed it.
      .neq("gmail_message_id", "__pending__"),
    svc
      .from("sequence_sends")
      .select("id, sequences!inner(mailbox_id)", { count: "exact", head: true })
      .filter(...inMailbox(mailboxId, "sequences.mailbox_id"))
      .eq("mailbox_owner_id", orgId)
      .eq("status", "sent")
      .is("tracking_id", null)
      .gte("created_at", since),
  ]);
  if (tracked.error) throw new Error(`Send count failed (tracking): ${tracked.error.message}`);
  if (untracked.error) throw new Error(`Send count failed (sends): ${untracked.error.message}`);

  return (tracked.count ?? 0) + (untracked.count ?? 0);
}

/** How many more scheduled mails the mailbox may send right now. */
export async function scheduledSendRoom(svc: SupabaseClient, mailbox: SendingMailbox): Promise<number> {
  try {
    return Math.max(0, scheduledSendCap() - (await sentInLast24h(svc, mailbox)));
  } catch (e) {
    // A failed count must not stall the scheduler: Gmail's own refusal is still handled.
    console.warn("[sequence-send-cap]", e instanceof Error ? e.message : e);
    return Number.POSITIVE_INFINITY;
  }
}

/**
 * Pushes a mailbox's due mail back to `until` without using up an attempt: the recipients the
 * caller holds a claim on, and every other due recipient of its active flows, so one run settles
 * the whole backlog instead of claiming it batch by batch.
 */
export async function holdForSendLimit(
  svc: SupabaseClient,
  options: { mailbox: SendingMailbox; claimedIds: string[]; until: Date },
): Promise<void> {
  const now = new Date();
  const nowIso = now.toISOString();
  const patch = {
    next_run_at: options.until.toISOString(),
    last_error: SEND_LIMIT_WAITING_NOTE,
    claimed_at: null,
    claim_token: null,
    updated_at: nowIso,
  };

  if (options.claimedIds.length > 0) {
    const { error } = await svc
      .from("sequence_enrollments")
      .update(patch)
      .in("id", options.claimedIds)
      // Someone may have paused or removed the recipient while this run held it.
      .eq("status", "active");
    if (error) console.warn("[sequence-send-cap] hold failed:", error.message);
  }

  const { data: flows, error: flowsError } = await svc
    .from("sequences")
    .select("id")
    .filter(...inMailbox(options.mailbox.mailboxId))
    .eq("mailbox_owner_id", options.mailbox.orgId)
    .eq("status", "active");
  if (flowsError) {
    console.warn("[sequence-send-cap] hold failed:", flowsError.message);
    return;
  }

  const flowIds = (flows ?? []).map((f) => f.id as string);
  const staleCutoff = new Date(now.getTime() - CLAIM_LEASE_SECONDS * 1000).toISOString();
  for (let i = 0; i < flowIds.length; i += ID_CHUNK) {
    const { error } = await svc
      .from("sequence_enrollments")
      .update(patch)
      .in("sequence_id", flowIds.slice(i, i + ID_CHUNK))
      .eq("status", "active")
      .lte("next_run_at", nowIso)
      // Leave rows another worker is sending right now.
      .or(`claimed_at.is.null,claimed_at.lt.${staleCutoff}`);
    if (error) console.warn("[sequence-send-cap] hold failed:", error.message);
  }
}
