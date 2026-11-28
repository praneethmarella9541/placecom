import { NextResponse } from "next/server";
import { getAuthedRequest } from "@/lib/api-auth";
import { createServiceSupabase } from "@/lib/supabase-service";
import { isByomEnabled } from "@/lib/mailbox-context";
import { orgOwnerIdForUser } from "@/lib/contact-source-flags";
import { listIndividualMailboxes, type IndividualMailboxName } from "@/lib/mailbox-sources";

export const runtime = "nodejs";

export type MailboxSourcesResponse = { mailboxes: IndividualMailboxName[] };

/** GET /api/mailbox-sources — the team's individual mailboxes, by name, for the Source filters. */
export async function GET(request: Request) {
  const authed = await getAuthedRequest(request);
  if (!authed) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const svc = createServiceSupabase();
  if (!(await isByomEnabled(svc))) return NextResponse.json({ mailboxes: [] } satisfies MailboxSourcesResponse);
  const orgOwnerId = await orgOwnerIdForUser(authed.user.id);
  if (!orgOwnerId) return NextResponse.json({ mailboxes: [] } satisfies MailboxSourcesResponse);
  const mailboxes = await listIndividualMailboxes(svc, orgOwnerId);
  return NextResponse.json({ mailboxes } satisfies MailboxSourcesResponse, { headers: { "Cache-Control": "no-store" } });
}
