import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { mailboxTeamUserIds } from "@/lib/bounce-detection";
import { allRecipients, isBounceSender } from "@/lib/email-message-classify";
import { listMessageIdsPage } from "@/lib/gmail";
import { bump, unclaim } from "@/lib/gmail-claims";
import { fetchGmail, GMAIL_COST, GmailRateLimitError, isRateLimitedResponse } from "@/lib/gmail-quota";
import { GMAIL_INSUFFICIENT_SCOPE, throwIfGmailInsufficientScope } from "@/lib/gmail-scope-error";
import {
  failedRecipients,
  isFailureSubject,
  syncMailboxSent,
  type MailboxReader,
  type SentStore,
  type SyncState,
} from "@/lib/gmail-sent-core";
import { getMailboxAccessTokenForOwner } from "@/lib/mailbox-google-token";
import { createServiceSupabase } from "@/lib/supabase-service";

/**
 * Counts emails sent straight from Gmail, for every connected mailbox, so analytics
 * can show them beside the emails sent from Nucleus. Run hourly by
 * app/api/cron/gmail-sent; the rules are in lib/gmail-sent-core.ts.
 *
 * Cheap on purpose: a routine run costs each mailbox about two list requests (ids
 * only, up to 500 at a time). Sent emails themselves are never opened. All of it
 * runs in the "batch" lane, so it yields to people using the inbox.
 */

const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
const PAGE_SIZE = 500;
/** How long before a failure notice the email it is about can have been sent. */
const NOTICE_WINDOW_MS = 30 * 86_400_000;
/** Ids per "is this ours?" query: they travel in the URL. */
const ID_CHUNK = 150;
/** Addresses that are safe inside a PostgREST filter value. */
const SAFE_ADDRESS_RE = /^[a-z0-9._+-]+@[a-z0-9.-]+$/;

function mustSucceed<T extends { error: { message: string } | null }>(res: T): T {
  if (res.error) throw new Error(res.error.message);
  return res;
}

function gmailReader(accessToken: string, mailboxKey: string): MailboxReader {
  const common = { mailboxKey, priority: "batch" as const, maxResults: PAGE_SIZE };
  const list = async (options: { q: string; labelIds?: string[]; pageToken?: string }) => {
    // Trash is included: an email sent and then deleted was still sent.
    const page = await listMessageIdsPage(accessToken, { ...common, includeSpamTrash: true, ...options });
    return { ids: page.messageIds, nextPageToken: page.nextPageToken };
  };
  const seconds = (ms: number) => Math.floor(ms / 1000);

  return {
    listSent: (fromMs, toMs, pageToken) =>
      list({ q: `after:${seconds(fromMs)} before:${seconds(toMs)} -in:chats`, labelIds: ["SENT"], pageToken }),
    listNotices: (sinceMs, pageToken) =>
      list({ q: `from:(mailer-daemon OR postmaster) after:${seconds(sinceMs)}`, pageToken }),

    async readNotice(id) {
      const params = new URLSearchParams({ format: "metadata" });
      for (const h of ["From", "Subject", "X-Failed-Recipients"]) params.append("metadataHeaders", h);
      const res = await fetchGmail(
        `${GMAIL_API}/messages/${encodeURIComponent(id)}?${params.toString()}`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
        { mailboxKey, cost: GMAIL_COST.messagesGet, priority: "batch" }
      );
      if (!res.ok) {
        const text = await res.text();
        throwIfGmailInsufficientScope(res.status, text);
        if (isRateLimitedResponse(res.status, text)) throw new GmailRateLimitError(text);
        // Gone, or a message Gmail will never return: nothing to count.
        if (res.status === 400 || res.status === 404) return null;
        throw new Error(`Gmail notice read ${res.status}`);
      }
      const data = (await res.json()) as {
        internalDate?: string;
        snippet?: string;
        payload?: { headers?: { name?: string; value?: string }[] };
      };
      const header = (name: string) =>
        data.payload?.headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? "";
      const named = failedRecipients(header("X-Failed-Recipients"));
      return {
        receivedAt: new Date(Number(data.internalDate) || Date.now()).toISOString(),
        failed: isBounceSender(header("From").toLowerCase()) && isFailureSubject(header("Subject")),
        // Gmail's own notices name who failed. Others (Outlook, for one) usually
        // mention the address in the first line, which is what the snippet holds.
        addresses: named.length ? named : mentionedAddresses(data.snippet ?? ""),
        exact: named.length > 0,
      };
    },
  };
}

function mentionedAddresses(text: string): string[] {
  const found = text.toLowerCase().match(/[a-z0-9._+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/g) ?? [];
  return Array.from(new Set(found)).filter((a) => !isBounceSender(a));
}

/**
 * `ownMailboxId`: the BYOM mailbox when this account is a member's own; null for the common
 * one; undefined when the account isn't in `mailboxes`. A failure notice is only about mail
 * sent from the account it landed in, so it must not be matched to a colleague's email to the
 * same address from another mailbox.
 */
function sentStore(
  svc: SupabaseClient,
  ownerId: string,
  orgOwnerId: string,
  ownMailboxId: string | null | undefined
): SentStore {
  const trackedColumns = "id, to_address, cc_address, bcc_address, bounced_recipients, sent_at";
  // `mailbox_id` is only named when there is a mailbox to compare it with.
  const trackedHere = () => {
    const rows = svc.from("email_tracking").select(trackedColumns);
    if (ownMailboxId === undefined) return rows;
    return ownMailboxId ? rows.eq("mailbox_id", ownMailboxId) : rows.is("mailbox_id", null);
  };
  const sequenceHere = () => {
    const sends = svc.from("sequence_sends");
    if (ownMailboxId === undefined) return sends.select("to_email");
    const rows = sends.select("to_email, sequences!inner(mailbox_id)");
    return ownMailboxId ? rows.eq("sequences.mailbox_id", ownMailboxId) : rows.is("sequences.mailbox_id", null);
  };
  let team: Promise<string[]> | null = null;

  return {
    async nucleusIds(ids) {
      const ours = new Set<string>();
      for (let i = 0; i < ids.length; i += ID_CHUNK) {
        const chunk = ids.slice(i, i + ID_CHUNK);
        // Composer mail is in email_tracking; a sequence without open tracking only in sequence_sends.
        const results = await Promise.all([
          svc.from("email_tracking").select("gmail_message_id").in("gmail_message_id", chunk),
          svc.from("sequence_sends").select("gmail_message_id").in("gmail_message_id", chunk),
        ]);
        for (const res of results) {
          for (const row of mustSucceed(res).data ?? []) ours.add(row.gmail_message_id as string);
        }
      }
      return ours;
    },

    async saveDay(day, gmailSent) {
      mustSucceed(
        await svc
          .from("gmail_sent_daily")
          .upsert({ mailbox_owner_id: ownerId, day, gmail_sent: gmailSent, updated_at: new Date().toISOString() })
      );
    },

    async saveState(patch) {
      mustSucceed(
        await svc
          .from("gmail_sent_sync")
          .update({
            ...(patch.syncedTo !== undefined ? { synced_to: patch.syncedTo } : {}),
            ...(patch.backfillFrom !== undefined ? { backfill_from: patch.backfillFrom } : {}),
            ...(patch.backfilledTo !== undefined ? { backfilled_to: patch.backfilledTo } : {}),
            ...(patch.bouncesCheckedTo !== undefined ? { bounces_checked_to: patch.bouncesCheckedTo } : {}),
            updated_at: new Date().toISOString(),
          })
          .eq("mailbox_owner_id", ownerId)
      );
    },

    async knownNotices(ids) {
      const known = new Set<string>();
      for (let i = 0; i < ids.length; i += ID_CHUNK) {
        const { data } = mustSucceed(
          await svc
            .from("gmail_bounce_notices")
            .select("gmail_message_id")
            .eq("mailbox_owner_id", ownerId)
            .in("gmail_message_id", ids.slice(i, i + ID_CHUNK))
        );
        for (const row of data ?? []) known.add(row.gmail_message_id as string);
      }
      return known;
    },

    async saveNotice(id, receivedAt, gmailFailed) {
      mustSucceed(
        await svc.from("gmail_bounce_notices").upsert({
          mailbox_owner_id: ownerId,
          gmail_message_id: id,
          received_at: receivedAt,
          gmail_failed: gmailFailed,
        })
      );
    },

    async claimForNucleus(addresses, receivedAt, exact) {
      const ours = new Set<string>();
      const safe = addresses.filter((a) => SAFE_ADDRESS_RE.test(a)).slice(0, 15);
      if (safe.length === 0) return ours;
      const since = new Date(Date.parse(receivedAt) - NOTICE_WINDOW_MS).toISOString();
      team ??= mailboxTeamUserIds(svc, orgOwnerId);

      const [tracked, sequence] = await Promise.all([
        trackedHere()
          .in("user_id", await team)
          .gte("sent_at", since)
          .lte("sent_at", receivedAt)
          // A loose match to narrow the rows; whole addresses are compared below.
          .or(safe.flatMap((a) => [`to_address.ilike.*${a}*`, `cc_address.ilike.*${a}*`, `bcc_address.ilike.*${a}*`]).join(","))
          .order("sent_at", { ascending: false })
          .limit(200),
        sequenceHere()
          .eq("mailbox_owner_id", orgOwnerId)
          .eq("status", "sent")
          .gte("created_at", since)
          .lte("created_at", receivedAt)
          .in("to_email", safe)
          .limit(200),
      ]);

      for (const row of mustSucceed(sequence).data ?? []) ours.add((row.to_email as string).toLowerCase());
      const emails = mustSucceed(tracked).data ?? [];
      for (const address of safe) {
        const latest = emails.find((e) => allRecipients(e).includes(address));
        if (!latest) continue;
        ours.add(address);
        // The inbox records this too, but only when somebody opens it.
        const recorded = (latest.bounced_recipients as string[] | null) ?? [];
        if (!exact || recorded.includes(address)) continue;
        latest.bounced_recipients = [...recorded, address];
        mustSucceed(
          await svc
            .from("email_tracking")
            .update({ bounced: true, bounced_at: receivedAt, bounced_recipients: latest.bounced_recipients })
            .eq("id", latest.id)
        );
      }
      return ours;
    },
  };
}

type SyncRow = {
  mailbox_owner_id: string;
  status: string;
  synced_to: string | null;
  backfill_from: string | null;
  backfilled_to: string | null;
  bounces_checked_to: string | null;
  attempted_at: string | null;
};

export type GmailSentSyncSummary = {
  mailboxes: number;
  finished: number;
  unfinished: number;
  disconnected: number;
  failed: number;
  /** Another run was already going, so this one did nothing. */
  busy?: boolean;
};

const RUN_KEY = "gmail-sent-sync";

/** One pass over every connected mailbox, least recently counted first, within a time budget. */
export async function runGmailSentSync(budgetMs: number): Promise<GmailSentSyncSummary> {
  const deadline = Date.now() + budgetMs;
  const hasTime = () => Date.now() < deadline;
  const summary: GmailSentSyncSummary = { mailboxes: 0, finished: 0, unfinished: 0, disconnected: 0, failed: 0 };

  // Two runs at once would do no harm, only the same work twice.
  const turn = await bump(RUN_KEY, budgetMs + 30_000);
  if (turn !== null && turn > 1) return { ...summary, busy: true };

  try {
    const svc = createServiceSupabase();
    const [credsRes, syncRes] = await Promise.all([
      svc.from("google_mailbox_credentials").select("owner_user_id, gmail_address"),
      svc
        .from("gmail_sent_sync")
        .select("mailbox_owner_id, status, synced_to, backfill_from, backfilled_to, bounces_checked_to, attempted_at"),
    ]);
    const creds = (mustSucceed(credsRes).data ?? []) as { owner_user_id: string; gmail_address: string | null }[];
    const syncRows = new Map(((mustSucceed(syncRes).data ?? []) as SyncRow[]).map((r) => [r.mailbox_owner_id, r]));

    const connected = new Set(creds.map((c) => c.owner_user_id));
    const gone = Array.from(syncRows.values()).filter((r) => !connected.has(r.mailbox_owner_id) && r.status !== "disconnected");
    if (gone.length) await setStatus(svc, gone.map((r) => r.mailbox_owner_id), "disconnected");

    const attempted = (id: string) => syncRows.get(id)?.attempted_at ?? "";
    creds.sort((a, b) => attempted(a.owner_user_id).localeCompare(attempted(b.owner_user_id)));
    summary.mailboxes = creds.length;

    const { data: profiles } = mustSucceed(
      await svc.from("profiles").select("id, role, mailbox_owner_id").in("id", creds.map((c) => c.owner_user_id))
    );
    const orgOf = new Map(
      (profiles ?? []).map((p) => [p.id as string, p.role === "admin" ? (p.id as string) : ((p.mailbox_owner_id as string | null) ?? (p.id as string))])
    );

    // BYOM. Without the table (0084 not applied) nothing is listed and no filter is added.
    const { data: mailboxRows } = await svc.from("mailboxes").select("id, owner_user_id, mailbox_type");
    const mailboxOf = new Map(
      (mailboxRows ?? []).map((m) => [m.owner_user_id as string, m.mailbox_type === "individual" ? (m.id as string) : null])
    );

    for (const { owner_user_id: ownerId, gmail_address } of creds) {
      if (!hasTime()) {
        summary.unfinished += 1;
        continue;
      }
      try {
        mustSucceed(
          await svc
            .from("gmail_sent_sync")
            .upsert({ mailbox_owner_id: ownerId, gmail_address, attempted_at: new Date().toISOString() })
        );
        const token = await getMailboxAccessTokenForOwner(ownerId);
        if (!token.ok) {
          const lost = token.code !== "REFRESH_FAILED";
          console.warn(`[gmail-sent] mailbox ${ownerId}: no Google access (${token.code}): ${token.message}`);
          await setStatus(svc, [ownerId], lost ? "disconnected" : "error");
          summary[lost ? "disconnected" : "failed"] += 1;
          continue;
        }
        const row = syncRows.get(ownerId);
        const state: SyncState = {
          syncedTo: row?.synced_to ?? null,
          backfillFrom: row?.backfill_from ?? null,
          backfilledTo: row?.backfilled_to ?? null,
          bouncesCheckedTo: row?.bounces_checked_to ?? null,
        };
        const done = await syncMailboxSent({
          reader: gmailReader(token.accessToken, ownerId),
          store: sentStore(svc, ownerId, orgOf.get(ownerId) ?? ownerId, mailboxOf.get(ownerId)),
          state,
          nowMs: Date.now(),
          hasTime,
        });
        await setStatus(svc, [ownerId], "ok");
        summary[done ? "finished" : "unfinished"] += 1;
      } catch (e) {
        // Throttled: progress is saved and the next run carries on.
        if (e instanceof GmailRateLimitError) {
          summary.unfinished += 1;
          continue;
        }
        const code = (e as { code?: string } | null)?.code;
        const lost = code === "UNAUTHORIZED" || code === GMAIL_INSUFFICIENT_SCOPE;
        console.error(`[gmail-sent] mailbox ${ownerId}:`, e instanceof Error ? e.message : e);
        await setStatus(svc, [ownerId], lost ? "disconnected" : "error").catch(() => {});
        summary[lost ? "disconnected" : "failed"] += 1;
      }
    }
    return summary;
  } finally {
    await unclaim(RUN_KEY);
  }
}

async function setStatus(svc: SupabaseClient, ownerIds: string[], status: "ok" | "disconnected" | "error"): Promise<void> {
  mustSucceed(
    await svc
      .from("gmail_sent_sync")
      .update({ status, updated_at: new Date().toISOString() })
      .in("mailbox_owner_id", ownerIds)
  );
}
