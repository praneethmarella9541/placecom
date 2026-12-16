import { dbErrorMessage } from "@/lib/api-error";
import { NextResponse } from "next/server";
import { getUserOr401 } from "@/lib/request-auth";
import { displayNames, resolveCampaignScope } from "@/lib/campaign-access";

export const runtime = "nodejs";

export type CampaignListItem = {
  campaignId: string;
  campaignName: string;
  sentCount: number;
  openedCount: number;
  firstSentAt: string;
  /** Who sent it. Only set for an admin, whose list covers the whole team. */
  sentBy?: { id: string; name: string; isMe: boolean };
};

/**
 * GET /api/campaigns — one row per mass/mail-merge send, newest first.
 *
 * A "campaign" isn't its own table — it's just the shared campaign_id every
 * recipient of one Send click gets stamped with (see app/api/gmail/send).
 * A person sees their own (in their own mailbox, only what was sent from it); an admin sees every campaign the team sent from the common mailbox
 * (staff's individual BYOM mailboxes stay private to them). Rolling email_tracking up by that id is enough to list them; the per-
 * campaign report (replied/bounced) lives in [campaignId]/route.ts since that
 * needs a live Gmail check, not just a read.
 */
export async function GET(request: Request) {
  const { supabase, user } = await getUserOr401(request);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const scope = await resolveCampaignScope(user.id, request);
  let query = (scope.service ?? supabase)
    .from("email_tracking")
    .select("campaign_id, campaign_name, sent_at, opened, to_address, user_id")
    .not("campaign_id", "is", null);
  if (scope.isAdmin) {
    // Teammates' campaigns from the common mailbox, plus all of the admin's own.
    query = query
      .in("user_id", scope.userIds)
      .or(`user_id.eq.${user.id},mailbox_id.is.null`);
  } else {
    query = query.eq("user_id", user.id);
    if (scope.ownMailboxId) query = query.eq("mailbox_id", scope.ownMailboxId);
  }
  const { data, error } = await query.order("sent_at", { ascending: false });

  if (error) return NextResponse.json({ error: dbErrorMessage(error) }, { status: 500 });

  // Counted per person: a flow scheduled with follow-ups has several rows for each recipient.
  type Row = { campaign_id: string; campaign_name: string | null; sent_at: string; opened: boolean; to_address: string; user_id: string };
  const byId = new Map<string, CampaignListItem>();
  const recipientsByCampaign = new Map<string, Map<string, boolean>>();
  for (const row of (data ?? []) as Row[]) {
    const recipient = row.to_address.trim().toLowerCase();
    let people = recipientsByCampaign.get(row.campaign_id);
    if (!people) {
      people = new Map();
      recipientsByCampaign.set(row.campaign_id, people);
    }
    people.set(recipient, (people.get(recipient) ?? false) || row.opened);

    const existing = byId.get(row.campaign_id);
    if (!existing) {
      byId.set(row.campaign_id, {
        campaignId: row.campaign_id,
        campaignName: row.campaign_name || "Untitled campaign",
        sentCount: 0,
        openedCount: 0,
        firstSentAt: row.sent_at,
        ...(scope.isAdmin ? { sentBy: { id: row.user_id, name: "", isMe: row.user_id === user.id } } : {}),
      });
      continue;
    }
    if (row.sent_at < existing.firstSentAt) existing.firstSentAt = row.sent_at;
  }
  for (const [id, people] of Array.from(recipientsByCampaign.entries())) {
    const item = byId.get(id);
    if (!item) continue;
    item.sentCount = people.size;
    item.openedCount = Array.from(people.values()).filter(Boolean).length;
  }

  if (scope.isAdmin && scope.service) {
    const senderIds = Array.from(new Set(Array.from(byId.values()).map((c) => c.sentBy?.id).filter((v): v is string => !!v)));
    const names = await displayNames(scope.service, senderIds);
    for (const item of Array.from(byId.values())) {
      if (item.sentBy) item.sentBy.name = item.sentBy.isMe ? "You" : names.get(item.sentBy.id) ?? "Teammate";
    }
  }

  const campaigns = Array.from(byId.values()).sort((a, b) => b.firstSentAt.localeCompare(a.firstSentAt));
  return NextResponse.json({ campaigns });
}
