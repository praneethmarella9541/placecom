import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { inviteEligibility } from "@/lib/invite-eligibility";
import { commonMailboxId, ensureCommonMailbox, isByomEnabled } from "@/lib/mailbox-context";
import { isMailboxAccessLevel } from "@/lib/mailbox-context-shared";
import { invalidateMailboxTokenCache } from "@/lib/mailbox-google-token";
import { invalidateResolvedMailboxCache } from "@/lib/mailbox-google-access";

export const INVITE_TTL_HOURS = 24;

/**
 * Accepts the invite waiting for this address, if any: the person joins the inviting admin's team as
 * staff, and with BYOM on gets the common-mailbox access the invite carries (without a grant, a member
 * with their own mailbox would start with none). Their own mailbox is connected right after by the
 * caller (attachIndividualMailbox), and the invite never limits it. Runs after a Google sign-in, which
 * is what proves the address is theirs. Best effort — returns whether they joined; a failure just
 * leaves them on /no-access.
 *
 * Someone already on a team, or an admin, is left alone — except a newcomer the sign-up itself just
 * made admin of an empty workspace (lib/invite-eligibility.ts), who gives that up and joins.
 */
export async function acceptPendingInvite(
  svc: SupabaseClient,
  params: { userId: string; email: string | null }
): Promise<boolean> {
  const email = params.email?.trim().toLowerCase();
  if (!email) return false;

  const find = (cols: string) =>
    svc
      .from("team_invites")
      .select(cols)
      .eq("email", email)
      .is("accepted_at", null)
      .gt("expires_at", new Date().toISOString())
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
  let { data: found, error } = await find("id, org_owner_id, access_level, created_at, group_id");
  // 0106 (invite groups) not applied: accept without a group rather than not at all.
  if (error && /group_id/i.test(error.message ?? "")) ({ data: found, error } = await find("id, org_owner_id, access_level, created_at"));
  if (error || !found) return false; // none, or 0105 not applied
  const invite = found as unknown as { id: string; org_owner_id: string; access_level: unknown; created_at: string; group_id?: string | null };

  const { data: profile } = await svc.from("profiles").select("role, mailbox_owner_id, created_at").eq("id", params.userId).maybeSingle();
  const eligibility = await inviteEligibility(svc, params.userId, profile, invite.created_at);
  if (eligibility === "no") return false;

  const now = new Date().toISOString();
  const orgOwnerId = invite.org_owner_id;
  const groupId = invite.group_id ?? null;
  const { error: joinErr } = profile
    ? await svc.from("profiles").update({ role: "staff", mailbox_owner_id: orgOwnerId, updated_at: now, ...(groupId ? { group_id: groupId } : {}) }).eq("id", params.userId).is("mailbox_owner_id", null)
    : await svc.from("profiles").insert({
        id: params.userId,
        role: "staff",
        mailbox_owner_id: orgOwnerId,
        display_username: email.split("@")[0],
        ...(groupId ? { group_id: groupId } : {}),
      });
  if (joinErr) return false;

  if (eligibility === "join-from-own-workspace") {
    // Their Gmail was filed as that workspace's common mailbox. An account has one mailboxes row, so
    // it has to go before the Gmail can be connected as their own.
    const { error: boxErr } = await svc.from("mailboxes").delete().eq("owner_user_id", params.userId).eq("mailbox_type", "common");
    if (boxErr) console.error("[team-invites] could not clear the old workspace's mailbox", boxErr.message);
  }

  await svc.from("team_invites").update({ accepted_at: now, accepted_user_id: params.userId }).eq("id", invite.id);

  try {
    if (await isByomEnabled(svc)) {
      // An admin added after 0084 may have no common row yet. The grant has to land on one: once the
      // member's own mailbox is connected, no grant means no common access.
      const commonId = (await commonMailboxId(svc, orgOwnerId)) ?? (await ensureCommonMailbox(svc, orgOwnerId))?.id;
      if (commonId && isMailboxAccessLevel(invite.access_level)) {
        const { error: grantErr } = await svc
          .from("user_mailbox_permissions")
          .upsert({ user_id: params.userId, mailbox_id: commonId, access_level: invite.access_level }, { onConflict: "user_id,mailbox_id" });
        if (grantErr) console.error("[team-invites] could not grant common mailbox access", grantErr.message);
      }
    }
  } catch {
    // The member is on the team; an admin can set their mailbox access from the Team page.
  }
  invalidateMailboxTokenCache(params.userId);
  invalidateResolvedMailboxCache(params.userId);
  return true;
}
