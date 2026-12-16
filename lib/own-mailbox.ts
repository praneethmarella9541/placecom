import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Whether a request is working in the caller's own mailbox (BYOM), for middleware, which can't
 * import lib/mailbox-context.ts. Same choice as resolveMailboxForUser there — keep the two in
 * sync: you are in your own mailbox unless you asked for one you hold a grant on.
 *
 * `svc` must be a service-role client (the mailbox tables have no RLS policies). Any failed
 * lookup answers false, so restrictions stay in force.
 */
export async function isInOwnMailbox(
  svc: SupabaseClient,
  userId: string,
  requestedId: string | null
): Promise<boolean> {
  const { data: profile } = await svc.from("profiles").select("mailbox_owner_id").eq("id", userId).maybeSingle();
  const orgOwnerId = (profile?.mailbox_owner_id as string | null | undefined) ?? null;
  if (!orgOwnerId) return false;

  const { data: own, error } = await svc
    .from("mailboxes")
    .select("id")
    .eq("org_owner_id", orgOwnerId)
    .eq("owner_user_id", userId)
    .eq("mailbox_type", "individual")
    .eq("status", "active")
    .maybeSingle();
  if (error || !own) return false;
  if (!requestedId || requestedId === own.id) return true;

  const { data: grants, error: grantErr } = await svc
    .from("user_mailbox_permissions")
    .select("mailbox_id, access_level")
    .eq("user_id", userId);
  if (grantErr) return false;
  // Asking for a mailbox you have no access to falls back to your own.
  return !(grants ?? []).some((g) => g.mailbox_id === requestedId && g.access_level !== "none");
}
