import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceSupabase } from "@/lib/supabase-service";
import { isResolveMailboxError, requestedMailboxId, resolveMailboxForUser } from "@/lib/mailbox-context";

/**
 * Who may see which campaigns. A campaign is private to the person who sent it, except that the
 * mailbox admin can see every campaign their team sent from the common mailbox (the same rule the
 * Scheduled list already follows). `userIds` is the set of senders the caller may read; `service`
 * is only present for an admin, because email_tracking's RLS lets a user read their own rows only.
 *
 * A member working in their own mailbox (BYOM) sees only what was sent from it: access-group
 * restrictions don't apply there, so common-mailbox campaigns must not show up.
 */
export type CampaignScope = {
  userId: string;
  isAdmin: boolean;
  /** Senders whose campaigns the caller can see: just themselves, or the whole team for an admin. */
  userIds: string[];
  service: SupabaseClient | null;
  /** Set when the caller is in their own mailbox: limit campaigns to this `mailbox_id`. */
  ownMailboxId: string | null;
};

export async function resolveCampaignScope(userId: string, request: Request): Promise<CampaignScope> {
  let svc: SupabaseClient;
  try {
    svc = createServiceSupabase();
  } catch {
    return { userId, isAdmin: false, userIds: [userId], service: null, ownMailboxId: null };
  }
  const { data: profile } = await svc.from("profiles").select("role, mailbox_owner_id").eq("id", userId).maybeSingle();
  if ((profile?.role as string | undefined) !== "admin") {
    let ownMailboxId: string | null = null;
    const orgOwnerId = (profile?.mailbox_owner_id as string | null | undefined) ?? null;
    if (orgOwnerId) {
      const mailbox = await resolveMailboxForUser(svc, {
        userId,
        role: profile?.role as string,
        orgOwnerId,
        requestedId: requestedMailboxId(request),
      });
      if (!isResolveMailboxError(mailbox) && mailbox.mailboxType === "individual") ownMailboxId = mailbox.mailboxId;
    }
    return { userId, isAdmin: false, userIds: [userId], service: null, ownMailboxId };
  }
  const { data: team } = await svc.from("profiles").select("id").eq("mailbox_owner_id", userId);
  const ids = new Set<string>([userId]);
  for (const row of (team ?? []) as { id: string }[]) ids.add(row.id);
  return { userId, isAdmin: true, userIds: Array.from(ids), service: svc, ownMailboxId: null };
}

/** Display names for a set of users, keyed by id. */
export async function displayNames(svc: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  const { data } = await svc.from("profiles").select("id, display_username").in("id", ids);
  for (const row of (data ?? []) as { id: string; display_username: string | null }[]) {
    if (row.display_username?.trim()) out.set(row.id, row.display_username.trim());
  }
  return out;
}
