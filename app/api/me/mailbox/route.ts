import { dbErrorMessage } from "@/lib/api-error";
import { NextResponse } from "next/server";
import type { MeMailboxResponse } from "@/lib/me-mailbox-types";
import { createServerSupabaseClient } from "@/lib/supabase-server";
import { createServiceSupabase } from "@/lib/supabase-service";
import { isMailboxMigrationNotApplied } from "@/lib/supabase-mailbox-migration";
import { mergeRestrictedFeatures, restrictionsForMailbox } from "@/lib/profile-access";
import { getAuthedRequest } from "@/lib/api-auth";
import { isConfigsEmailAllowed } from "@/lib/configs-access";
import { disabledFeaturesFromConfig } from "@/lib/module-config";
import { loadModuleConfig } from "@/lib/module-config-store";
import { isResolveMailboxError, requestedMailboxId, resolveMailboxForUser, type ResolvedMailbox } from "@/lib/mailbox-context";

export const runtime = "nodejs";

export async function GET(request: Request) {
  // Try Bearer-token auth first (mobile), then fall back to cookie auth (web).
  const authed = await getAuthedRequest(request);
  let user = authed?.user ?? null;
  const supabase = createServerSupabaseClient();
  if (!user) {
    const { data, error: userErr } = await supabase.auth.getUser();
    if (userErr || !data.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    user = data.user;
  }

  // Platform module config travels with the session payload so the client has
  // it without a second request, and picks changes up on its next revalidate.
  const moduleConfig = await loadModuleConfig(supabase);
  const disabledModules = disabledFeaturesFromConfig(moduleConfig);
  const allowDelete = moduleConfig.allowDelete;
  const isConfigsAdmin = isConfigsEmailAllowed(user.email);

  let { data: profile, error: profileErr } = await supabase
    .from("profiles")
    .select("role, mailbox_owner_id, display_username, restricted_features, group_id, exotel_virtual_number")
    .eq("id", user.id)
    .maybeSingle();

  if (profileErr && /restricted_features|group_id|exotel_virtual_number/i.test(profileErr.message ?? "")) {
    const fallback = await supabase
      .from("profiles")
      .select("role, mailbox_owner_id, display_username")
      .eq("id", user.id)
      .maybeSingle();
    profile = fallback.data as typeof profile;
    profileErr = fallback.error;
  }

  if (profileErr && isMailboxMigrationNotApplied(profileErr)) {
    const body: MeMailboxResponse = {
      sessionEmail: user.email ?? null,
      displayUsername: null,
      role: "staff",
      groupName: null,
      restrictedFeatures: [],
      disabledModules,
      allowDelete,
      isConfigsAdmin,
      mailboxOwnerId: null,
      mailboxEmail: null,
      hasStoredMailbox: false,
      exotelVirtualNumber: null,
    };
    return NextResponse.json(body);
  }
  if (profileErr) {
    return NextResponse.json({ error: dbErrorMessage(profileErr) }, { status: 500 });
  }

  if (!profile) {
    const body: MeMailboxResponse = {
      sessionEmail: user.email ?? null,
      displayUsername: null,
      role: "staff",
      groupName: null,
      restrictedFeatures: [],
      disabledModules,
      allowDelete,
      isConfigsAdmin,
      mailboxOwnerId: null,
      mailboxEmail: null,
      hasStoredMailbox: false,
      exotelVirtualNumber: null,
    };
    return NextResponse.json(body);
  }

  const role = profile.role as string;
  const exotelVirtualNumber = (profile.exotel_virtual_number as string | null) ?? null;
  const mailboxOwnerId =
    role === "admin" ? user.id : (profile.mailbox_owner_id as string | null);

  // BYOM: which mailbox the user is in, and which they could switch to. The
  // credentials lookup below then reads the active one's address.
  let active: ResolvedMailbox | null = null;
  if (mailboxOwnerId) {
    try {
      const resolved = await resolveMailboxForUser(createServiceSupabase(), {
        userId: user.id,
        role,
        orgOwnerId: mailboxOwnerId,
        requestedId: requestedMailboxId(request),
      });
      if (!isResolveMailboxError(resolved)) active = resolved;
    } catch {
      /* service role env missing in dev — legacy single mailbox */
    }
  }
  const credentialOwnerId = active?.credentialOwnerId ?? mailboxOwnerId;

  // The group lookup and mailbox-credential lookup are independent — run them
  // in parallel so the endpoint isn't gated on two sequential round trips.
  const groupId = profile.group_id as string | null;

  const [group, mailbox] = await Promise.all([
    groupId
      ? (async (): Promise<{ name: string; restricted_features: unknown } | null> => {
          try {
            const svc = createServiceSupabase();
            const { data: g } = await svc
              .from("team_groups")
              .select("name, restricted_features")
              .eq("id", groupId)
              .maybeSingle();
            return (g as { name: string; restricted_features: unknown } | null) ?? null;
          } catch {
            return null;
          }
        })()
      : Promise.resolve(null),
    credentialOwnerId
      ? (async (): Promise<{ mailboxEmail: string | null; hasStoredMailbox: boolean }> => {
          try {
            const svc = createServiceSupabase();
            const { data: cred, error: credErr } = await svc
              .from("google_mailbox_credentials")
              .select("gmail_address, refresh_token")
              .eq("owner_user_id", credentialOwnerId)
              .maybeSingle();
            if (!credErr) {
              return {
                mailboxEmail: (cred?.gmail_address as string | null) ?? null,
                hasStoredMailbox: Boolean(cred?.refresh_token),
              };
            }
          } catch {
            /* service role env missing in dev — ignore mailbox extras */
          }
          return { mailboxEmail: null, hasStoredMailbox: false };
        })()
      : Promise.resolve({ mailboxEmail: null, hasStoredMailbox: false }),
  ]);

  const { mailboxEmail, hasStoredMailbox } = mailbox;

  const body: MeMailboxResponse = {
    sessionEmail: user.email ?? null,
    displayUsername: (profile.display_username as string | null) ?? null,
    role,
    // What is hidden in the mailbox they are in now; middleware.ts enforces the same.
    restrictedFeatures: restrictionsForMailbox(
      mergeRestrictedFeatures(
        {
          role,
          restricted_features: profile.restricted_features,
          group_id: profile.group_id as string | null,
        },
        group
      ),
      active?.mailboxType === "individual"
    ),
    disabledModules,
    allowDelete,
    isConfigsAdmin,
    groupName: group?.name ?? null,
    mailboxOwnerId,
    mailboxEmail,
    hasStoredMailbox,
    exotelVirtualNumber,
    mailboxes: active?.options ?? [],
    activeMailboxId: active?.mailboxId ?? null,
    activeMailboxType: active?.mailboxType ?? "common",
    activeMailboxAccess: active?.access ?? "full",
  };
  return NextResponse.json(body);
}
