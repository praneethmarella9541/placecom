import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Whether the account signing in may take up an invite, and if it first has to give up a workspace
 * of its own. No `server-only` here so it can be tested on its own (lib/invite-eligibility.test.mts).
 *
 * On the live database every new Google account starts out as the admin of its own workspace (a
 * trigger there, not in the migrations), so an invited newcomer is an "admin" by the time the invite
 * is looked up. That workspace is an accident of signing up and is dropped — but only when the
 * account is newer than the invite and the workspace has nothing in it. A real admin is never moved.
 */
export type InviteEligibility = "join" | "join-from-own-workspace" | "no";

export async function inviteEligibility(
  svc: SupabaseClient,
  userId: string,
  profile: { role?: unknown; mailbox_owner_id?: unknown; created_at?: unknown } | null,
  inviteCreatedAt: string
): Promise<InviteEligibility> {
  if (!profile) return "join";
  if (profile.mailbox_owner_id) return "no";
  if (profile.role !== "admin") return "join";

  const signedUpAt = Date.parse(String(profile.created_at ?? ""));
  if (!(signedUpAt >= Date.parse(inviteCreatedAt))) return "no";

  const [members, sends] = await Promise.all([
    svc.from("profiles").select("id", { count: "exact", head: true }).eq("mailbox_owner_id", userId),
    svc.from("sequences").select("id", { count: "exact", head: true }).eq("mailbox_owner_id", userId),
  ]);
  // Unknown counts as in use: leaving someone where they are can be undone, moving them can't.
  if (members.error || sends.error || members.count !== 0 || sends.count !== 0) return "no";
  return "join-from-own-workspace";
}
