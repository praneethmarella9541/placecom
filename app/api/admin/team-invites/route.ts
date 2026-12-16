import { NextResponse } from "next/server";
import { assertAdminUserId } from "@/lib/admin-auth";
import { createServiceSupabase } from "@/lib/supabase-service";
import { isValidEmail } from "@/lib/broadcast-recipients";
import { sendEmail } from "@/lib/send-email";
import { INVITE_TTL_HOURS } from "@/lib/team-invites";
import { isMailboxAccessLevel, type MailboxAccessLevel } from "@/lib/mailbox-context-shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type TeamInvite = {
  id: string;
  email: string;
  createdAt: string;
  expiresAt: string;
  /** Common-mailbox access the person gets on joining. */
  accessLevel: MailboxAccessLevel;
  /** Access group they join with; null = full access (no group). */
  groupId: string | null;
};

const PAGE_SIZE = 1000;
const MAX_PAGES = 5;

/** The auth user for an email, or null. Pages through auth users — there is no lookup-by-email in the admin API. */
async function findUserIdByEmail(svc: ReturnType<typeof createServiceSupabase>, email: string): Promise<string | null> {
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { data, error } = await svc.auth.admin.listUsers({ page, perPage: PAGE_SIZE });
    if (error) throw error;
    const users = data?.users ?? [];
    const hit = users.find((u) => u.email?.toLowerCase() === email);
    if (hit) return hit.id;
    if (users.length < PAGE_SIZE) return null;
  }
  return null;
}

function appOrigin(request: Request): string {
  return (process.env.NEXT_PUBLIC_APP_URL?.trim() || new URL(request.url).origin).replace(/\/+$/, "");
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const MIGRATION_MESSAGE = "Database migration 0105_team_invites.sql is required for invites.";

/** GET /api/admin/team-invites — invitations still waiting to be accepted. */
export async function GET(request: Request) {
  const auth = await assertAdminUserId(request);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const svc = createServiceSupabase();
  const base = () =>
    svc.from("team_invites");
  const query = (cols: string) =>
    base()
      .select(cols)
      .eq("org_owner_id", auth.userId)
      .is("accepted_at", null)
      .gt("expires_at", new Date().toISOString())
      .order("created_at", { ascending: false });
  let { data, error } = await query("id, email, created_at, expires_at, access_level, group_id");
  if (error && /group_id/i.test(error.message ?? "")) {
    // 0106 not applied: no groups on invites yet.
    ({ data, error } = await query("id, email, created_at, expires_at, access_level"));
  }
  if (error) {
    const missing = /team_invites/i.test(error.message ?? "");
    return NextResponse.json({ error: missing ? MIGRATION_MESSAGE : "Couldn't load invites." }, { status: missing ? 503 : 500 });
  }
  const invites: TeamInvite[] = ((data ?? []) as unknown as Record<string, unknown>[]).map((r) => ({
    id: r.id as string,
    email: r.email as string,
    createdAt: r.created_at as string,
    expiresAt: r.expires_at as string,
    accessLevel: isMailboxAccessLevel(r.access_level) ? r.access_level : "full",
    groupId: (r.group_id as string | null | undefined) ?? null,
  }));
  return NextResponse.json({ invites }, { headers: { "Cache-Control": "no-store" } });
}

/**
 * POST /api/admin/team-invites { email } — invite someone to join the team and the common mailbox.
 * Emails them (Resend) a link to sign in with Google using that address; signing in accepts the
 * invite (lib/team-invites.ts). Sending again to a pending address refreshes it and re-sends.
 */
export async function POST(request: Request) {
  const auth = await assertAdminUserId(request);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const body = (await request.json().catch(() => null)) as { email?: unknown; accessLevel?: unknown; groupId?: unknown } | null;
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email || !isValidEmail(email)) return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  if (email === auth.email?.trim().toLowerCase()) {
    return NextResponse.json({ error: "That's your own account — invite someone else." }, { status: 400 });
  }

  const accessLevel: MailboxAccessLevel = isMailboxAccessLevel(body?.accessLevel) ? body.accessLevel : "full";
  const groupId = typeof body?.groupId === "string" && body.groupId.trim() ? body.groupId.trim() : null;

  const svc = createServiceSupabase();

  if (groupId) {
    const { data: groupRow } = await svc
      .from("team_groups")
      .select("id")
      .eq("id", groupId)
      .eq("mailbox_owner_id", auth.userId)
      .maybeSingle();
    if (!groupRow) return NextResponse.json({ error: "Group not found." }, { status: 404 });
  }

  // Already on a team? An address with an account is told apart from one that has none.
  try {
    const existingId = await findUserIdByEmail(svc, email);
    if (existingId) {
      const { data: profile } = await svc.from("profiles").select("role, mailbox_owner_id").eq("id", existingId).maybeSingle();
      if (profile?.role === "admin") return NextResponse.json({ error: "That address belongs to an admin." }, { status: 409 });
      if (profile?.mailbox_owner_id === auth.userId) {
        return NextResponse.json({ error: "That person is already on your team." }, { status: 409 });
      }
      if (profile?.mailbox_owner_id) {
        return NextResponse.json({ error: "That person already belongs to another team." }, { status: 409 });
      }
    }
  } catch {
    return NextResponse.json({ error: "Couldn't check that address. Try again." }, { status: 500 });
  }

  const expiresAt = new Date(Date.now() + INVITE_TTL_HOURS * 60 * 60 * 1000).toISOString();
  const row = {
    org_owner_id: auth.userId,
    email,
    invited_by: auth.userId,
    access_level: accessLevel,
    created_at: new Date().toISOString(),
    expires_at: expiresAt,
    accepted_at: null,
    accepted_user_id: null,
  };
  const save = (withGroup: boolean) =>
    svc
      .from("team_invites")
      .upsert(withGroup ? { ...row, group_id: groupId } : row, { onConflict: "org_owner_id,email" })
      .select("id, email, created_at, expires_at")
      .single();
  let { data: invite, error: upErr } = await save(true);
  if (upErr && /group_id/i.test(upErr.message ?? "")) {
    // 0106 not applied: an invite can't carry a group yet.
    if (groupId) return NextResponse.json({ error: "Database migration 0106_team_invites_group.sql is required to invite into a group." }, { status: 503 });
    ({ data: invite, error: upErr } = await save(false));
  }
  if (upErr || !invite) {
    const missing = /team_invites/i.test(upErr?.message ?? "");
    return NextResponse.json({ error: missing ? MIGRATION_MESSAGE : "Couldn't save the invite." }, { status: missing ? 503 : 500 });
  }

  const { data: inviter } = await svc.from("profiles").select("display_username").eq("id", auth.userId).maybeSingle();
  const inviterName = ((inviter?.display_username as string | null) ?? "").trim() || "Your admin";
  const link = `${appOrigin(request)}/?invite=${encodeURIComponent(email)}`;
  const text = [
    `${inviterName} has invited you to join their team on The Nucleus, including the shared team mailbox.`,
    "",
    `To accept, open ${link} and sign in with Google using this address (${email}).`,
    "",
    `This invite expires in ${INVITE_TTL_HOURS} hours. If you weren't expecting it, you can ignore this email.`,
  ].join("\n");
  const who = escapeHtml(inviterName);
  const safeLink = escapeHtml(link);
  const html = `<!doctype html>
<html><body style="margin:0;padding:0;background:#f4f1ee">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${who} invited you to join their team on The Nucleus.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f1ee;padding:32px 16px">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:14px;border:1px solid #e8e2dc;font-family:Arial,Helvetica,sans-serif;color:#1a1a1a">
<tr><td style="padding:28px 32px 0 32px"><span style="font-size:18px;font-weight:700;color:#C45C1A;letter-spacing:.2px">The Nucleus</span></td></tr>
<tr><td style="padding:20px 32px 0 32px">
<h1 style="margin:0;font-size:22px;line-height:1.3;font-weight:700">You're invited to join the team</h1>
<p style="margin:14px 0 0 0;font-size:15px;line-height:1.6;color:#444"><strong style="color:#1a1a1a">${who}</strong> has invited you to The Nucleus. You'll get access to the shared team mailbox and the team's contacts.</p>
</td></tr>
<tr><td style="padding:24px 32px 0 32px">
<a href="${safeLink}" style="display:inline-block;background:#C45C1A;color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:8px;font-size:15px;font-weight:600">Continue with Google</a>
</td></tr>
<tr><td style="padding:20px 32px 0 32px">
<p style="margin:0;font-size:13.5px;line-height:1.6;color:#666">Clicking takes you to Google. Sign in with <strong style="color:#1a1a1a">${escapeHtml(email)}</strong> to join.</p>
</td></tr>
<tr><td style="padding:24px 32px 28px 32px">
<hr style="border:none;border-top:1px solid #eee;margin:0 0 16px 0">
<p style="margin:0;font-size:12px;line-height:1.6;color:#8a8a8a">This invite expires in ${INVITE_TTL_HOURS} hours. If you weren't expecting it, you can safely ignore this email.<br>Button not working? Copy this link: <a href="${safeLink}" style="color:#8a8a8a">${safeLink}</a></p>
</td></tr>
</table>
</td></tr></table>
</body></html>`;

  const sent = await sendEmail({ to: email, subject: `${inviterName} invited you to The Nucleus`, html, text });
  if (!sent.ok) {
    // Nothing went out, so don't leave a pending invite that looks sent.
    await svc.from("team_invites").delete().eq("id", invite.id);
    return NextResponse.json({ error: sent.error }, { status: 502 });
  }

  const result: TeamInvite = {
    id: invite.id as string,
    email: invite.email as string,
    createdAt: invite.created_at as string,
    expiresAt: invite.expires_at as string,
    accessLevel,
    groupId,
  };
  return NextResponse.json({ ok: true, invite: result });
}

/** DELETE /api/admin/team-invites { id } — withdraw a pending invitation. */
export async function DELETE(request: Request) {
  const auth = await assertAdminUserId(request);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const body = (await request.json().catch(() => null)) as { id?: unknown } | null;
  const id = typeof body?.id === "string" ? body.id : "";
  if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
  const svc = createServiceSupabase();
  const { error } = await svc.from("team_invites").delete().eq("id", id).eq("org_owner_id", auth.userId).is("accepted_at", null);
  if (error) return NextResponse.json({ error: "Couldn't withdraw the invite." }, { status: 500 });
  return NextResponse.json({ ok: true });
}
