import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "@/lib/supabase-fetch-all";

/**
 * Emails sent straight from Gmail, read back for analytics. The counts are made
 * hourly by lib/gmail-sent-sync.ts; nothing here talks to Gmail.
 */

export type GmailDay = { sent: number; bounced: number };

export type GmailMailbox = {
  ownerId: string;
  address: string | null;
  status: "ok" | "disconnected" | "error";
  /** Sent mail is counted up to here; null until the first count. */
  countedTo: string | null;
  /** First day counted (YYYY-MM-DD). Moves back while the first run works through history. */
  countedFrom: string | null;
  /** The first run is still working through history or bounces. */
  stillCounting: boolean;
  sent: number;
  bounced: number;
  days: Map<string, GmailDay>;
};

type SyncRow = {
  mailbox_owner_id: string;
  gmail_address: string | null;
  status: GmailMailbox["status"];
  synced_to: string | null;
  backfill_from: string | null;
  backfilled_to: string | null;
  bounces_checked_to: string | null;
};

/**
 * Per-mailbox counts for `ownerIds` in [sinceIso, untilIso). A missing table (the
 * migration isn't applied yet) reads as "nothing counted", so analytics still loads.
 */
export async function loadGmailCounts(
  svc: SupabaseClient,
  ownerIds: string[],
  sinceIso: string,
  untilIso: string
): Promise<Map<string, GmailMailbox>> {
  const out = new Map<string, GmailMailbox>();
  if (ownerIds.length === 0) return out;

  const { data: syncRows, error } = await svc
    .from("gmail_sent_sync")
    .select("mailbox_owner_id, gmail_address, status, synced_to, backfill_from, backfilled_to, bounces_checked_to")
    .in("mailbox_owner_id", ownerIds);
  if (error) {
    console.warn("[analytics] Gmail counts unavailable:", error.message);
    return out;
  }
  for (const r of (syncRows ?? []) as SyncRow[]) {
    out.set(r.mailbox_owner_id, {
      ownerId: r.mailbox_owner_id,
      address: r.gmail_address,
      status: r.status,
      countedTo: r.synced_to,
      countedFrom: r.backfilled_to,
      stillCounting: !r.bounces_checked_to,
      sent: 0,
      bounced: 0,
      days: new Map(),
    });
  }
  if (out.size === 0) return out;

  const ids = Array.from(out.keys());
  const [daily, notices] = await Promise.all([
    fetchAllRows<{ mailbox_owner_id: string; day: string; gmail_sent: number }>((from, to) =>
      svc
        .from("gmail_sent_daily")
        .select("mailbox_owner_id, day, gmail_sent")
        .in("mailbox_owner_id", ids)
        .gte("day", sinceIso.slice(0, 10))
        .lt("day", untilIso.slice(0, 10))
        .gt("gmail_sent", 0)
        .order("day", { ascending: true })
        .order("mailbox_owner_id", { ascending: true })
        .range(from, to)
    ),
    fetchAllRows<{ mailbox_owner_id: string; received_at: string; gmail_failed: number }>((from, to) =>
      svc
        .from("gmail_bounce_notices")
        .select("mailbox_owner_id, received_at, gmail_failed")
        .in("mailbox_owner_id", ids)
        .gte("received_at", sinceIso)
        .lt("received_at", untilIso)
        .gt("gmail_failed", 0)
        .order("received_at", { ascending: true })
        .order("gmail_message_id", { ascending: true })
        .range(from, to)
    ),
  ]);
  if (daily.error || notices.error) console.warn("[analytics] Gmail counts incomplete:", daily.error ?? notices.error);

  const add = (ownerId: string, day: string, kind: keyof GmailDay, n: number) => {
    const mailbox = out.get(ownerId);
    if (!mailbox) return;
    const entry = mailbox.days.get(day) ?? { sent: 0, bounced: 0 };
    entry[kind] += n;
    mailbox[kind] += n;
    mailbox.days.set(day, entry);
  };
  for (const r of daily.data) add(r.mailbox_owner_id, r.day, "sent", r.gmail_sent);
  for (const r of notices.data) add(r.mailbox_owner_id, r.received_at.slice(0, 10), "bounced", r.gmail_failed);
  return out;
}
