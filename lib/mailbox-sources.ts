import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

export type IndividualMailboxName = {
  id: string;
  address: string | null;
  /** The person it belongs to, when their profile has a name. */
  ownerName: string | null;
};

/**
 * The org's connected individual mailboxes, by name, for the Source filters. Everyone on the team
 * sees the same list, so it grows as more staff connect theirs. Only the names and which contacts
 * each mailbox saw are shown — never any mail (that stays private per mailbox).
 */
export async function listIndividualMailboxes(svc: SupabaseClient, orgOwnerId: string): Promise<IndividualMailboxName[]> {
  const { data, error } = await svc
    .from("mailboxes")
    .select("id, owner_user_id, gmail_address")
    .eq("org_owner_id", orgOwnerId)
    .eq("mailbox_type", "individual")
    .eq("status", "active");
  if (error || !data?.length) return [];
  const ownerIds = data.map((m) => m.owner_user_id as string);
  const { data: profiles } = await svc.from("profiles").select("id, display_username").in("id", ownerIds);
  const names = new Map((profiles ?? []).map((p) => [p.id as string, ((p.display_username as string | null) ?? "").trim() || null]));
  return data
    .map((m) => ({
      id: m.id as string,
      address: (m.gmail_address as string | null) ?? null,
      ownerName: names.get(m.owner_user_id as string) ?? null,
    }))
    .sort((a, b) => (a.ownerName ?? a.address ?? "").localeCompare(b.ownerName ?? b.address ?? ""));
}
