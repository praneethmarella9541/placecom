import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { mergeRestrictedFeatures } from "@/lib/profile-access";
import { requireGmailAccessToken, type GmailAuthResult } from "@/lib/gmail-auth";
import { createServiceSupabase } from "@/lib/supabase-service";

/**
 * An access group that blocks Mail blocks reading the common mailbox's mail, whatever
 * common-mailbox access the member holds. Middleware stops /api/gmail; routes under other
 * features that show mail (contact timelines and Mail tabs, Data, CRM) have to ask here.
 */

export const COMMON_MAIL_BLOCKED_MESSAGE = "Your access group doesn't include Mail in the common mailbox.";

/** True when the member's group (or profile) blocks Mail. A failed lookup counts as blocked. */
export async function isCommonMailBlocked(svc: SupabaseClient, userId: string): Promise<boolean> {
  const { data: profile, error } = await svc
    .from("profiles")
    .select("role, restricted_features, group_id")
    .eq("id", userId)
    .maybeSingle();
  if (error) return true;
  if (!profile) return false;
  let group: { restricted_features: unknown } | null = null;
  if (profile.group_id) {
    const { data, error: groupErr } = await svc
      .from("team_groups")
      .select("restricted_features")
      .eq("id", profile.group_id as string)
      .maybeSingle();
    if (groupErr) return true;
    group = data as { restricted_features: unknown } | null;
  }
  return mergeRestrictedFeatures(
    { role: profile.role as string, restricted_features: profile.restricted_features },
    group
  ).includes("inbox");
}

/**
 * requireGmailAccessToken for a route that is about to show mail: also refuses the common
 * mailbox to a member whose group blocks Mail. Their own mailbox is never refused.
 */
export async function requireMailReadAccess(request: Request): Promise<GmailAuthResult> {
  const auth = await requireGmailAccessToken(request, { need: "read" });
  if (!auth.ok || auth.mailboxType !== "common") return auth;
  if (!(await isCommonMailBlocked(createServiceSupabase(), auth.userId))) return auth;
  return { ok: false, status: 403, message: COMMON_MAIL_BLOCKED_MESSAGE };
}
