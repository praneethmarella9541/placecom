import { createServerClient } from "@supabase/ssr";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServiceSupabase } from "@/lib/supabase-service";
import {
  ADMIN_USES_GOOGLE_MESSAGE,
  GOOGLE_ACCOUNT_USES_GOOGLE_MESSAGE,
  isGoogleSignInAccount,
  MUST_SET_PASSWORD_KEY,
  SET_PASSWORD_PATH,
} from "@/lib/password-setup";
import { encryptToken } from "@/lib/token-crypto";
import { safeNextPath } from "@/lib/safe-redirect";
import { sessionCookieOptions } from "@/lib/auth-cookies";
import { BYOM_CONNECT_COOKIE, attachIndividualMailbox } from "@/lib/byom-onboarding";
import { acceptPendingInvite } from "@/lib/team-invites";

const MSG_MAX = 450;

function truncateMsg(s: string, max: number): string {
  const t = s.trim();
  return t.length <= max ? t : `${t.slice(0, max)}…`;
}

/**
 * Whether this session was created by an emailed link rather than Google. The
 * account's `app_metadata.provider` can't say — it's how the account was first
 * created, not how this session signed in — so read the sign-in method the
 * access token itself carries (`amr`: "otp"/"magiclink" for an emailed link,
 * "oauth" for Google). Without that claim, fall back to Google's tell: an OAuth
 * sign-in comes with provider tokens, a link doesn't.
 */
function signedInViaEmailLink(session: {
  access_token?: string;
  provider_token?: string | null;
  provider_refresh_token?: string | null;
}): boolean {
  try {
    const payload = JSON.parse(
      Buffer.from((session.access_token ?? "").split(".")[1] ?? "", "base64url").toString("utf8")
    ) as { amr?: { method?: string; timestamp?: number }[] };
    const latest = [...(payload.amr ?? [])].sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))[0];
    if (latest?.method) return latest.method === "otp" || latest.method === "magiclink";
  } catch {
    /* fall through to the provider-token check */
  }
  return !session.provider_token && !session.provider_refresh_token;
}

/** Server-side PKCE exchange for the web app (not used for Expo Go handoff). */
export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);

  const oauthError = searchParams.get("error");
  const oauthDesc = searchParams.get("error_description") ?? "";
  const oauthCode = searchParams.get("error_code") ?? "";
  if (oauthError) {
    const parts = [oauthError, oauthCode, oauthDesc].filter(Boolean);
    const combined = parts.join(" — ");
    const msg = truncateMsg(combined || oauthError, MSG_MAX);
    return NextResponse.redirect(
      `${origin}/?error=auth&msg=${encodeURIComponent(msg)}`
    );
  }

  const code = searchParams.get("code");
  const next = safeNextPath(searchParams.get("next"));

  if (!code) {
    return NextResponse.redirect(
      `${origin}/?error=auth&msg=${encodeURIComponent("Missing authorization code")}`
    );
  }

  const cookieStore = await cookies();
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, sessionCookieOptions(options))
          );
        },
      },
    }
  );

  const { data: sessionData, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) {
    const msg = truncateMsg(error.message, MSG_MAX);
    return NextResponse.redirect(
      `${origin}/?error=auth&msg=${encodeURIComponent(msg)}`
    );
  }

  const session = sessionData?.session;
  // NOT session.user.app_metadata.provider: that's the account's ORIGINAL identity (e.g. "email",
  // from an invited staff member's first sign-in), which never changes once set — so it stays
  // wrong forever for exactly the case BYOM's "Connect with Google" exists for: an existing
  // password/invite account linking Google as a SECOND identity. provider_token/provider_refresh_token
  // only appear on a session that itself just came from an OAuth exchange (Google is the only OAuth
  // provider this app uses), so they correctly answer "was THIS sign-in via Google" instead.
  const signedInViaGoogleJustNow = !!session && !!(session.provider_token || session.provider_refresh_token);
  if (signedInViaGoogleJustNow && session) {
    try {
      const refreshToken = session.provider_refresh_token;
      const accessToken = session.provider_token;
      const userId = session.user.id;
      const email = session.user.email ?? null;

      if (refreshToken || accessToken) {
        const svc = createServiceSupabase();
        const expiresAt = accessToken
          ? new Date(Date.now() + 50 * 60 * 1000).toISOString()
          : null;
        await svc.from("google_mailbox_credentials").upsert(
          {
            owner_user_id: userId,
            gmail_address: email,
            refresh_token: encryptToken(refreshToken ?? "") ?? "",
            access_token: encryptToken(accessToken ?? null),
            access_token_expires_at: expiresAt,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "owner_user_id" }
        );
      }
    } catch {
      console.error("[auth/callback/exchange] Failed to persist Google mailbox credentials");
    }

    // An invite waiting for this address (Team → Invite team): signing in with Google proves the
    // address is theirs, so they join the inviting admin's team now. Independent of BYOM.
    let joinedByInvite = false;
    try {
      joinedByInvite = await acceptPendingInvite(createServiceSupabase(), { userId: session.user.id, email: session.user.email ?? null });
    } catch (e) {
      console.error("[auth/callback/exchange] accepting invite failed", e);
    }

    // Bring Your Own Mailbox: join an org by email domain, or connect/reconnect
    // this Google account as the user's own mailbox. Someone who just accepted an
    // invite gets theirs connected now, beside the common mailbox the invite grants.
    // A no-op with the module off.
    try {
      // A connect request names the member who made it. If Google signed in someone else (a
      // Google account with a different email than the login, which Supabase treats as a new
      // user), do nothing rather than auto-join that second account by domain.
      const connectFor = cookieStore.get(BYOM_CONNECT_COOKIE)?.value ?? null;
      if (connectFor) cookieStore.delete(BYOM_CONNECT_COOKIE);
      if (!connectFor || connectFor === session.user.id) {
        await attachIndividualMailbox(createServiceSupabase(), {
          userId: session.user.id,
          email: session.user.email ?? null,
          connectRequested: joinedByInvite || connectFor === session.user.id,
        });
      }
    } catch (e) {
      console.error("[auth/callback/exchange] BYOM onboarding failed", e);
    }
  }

  // The only email link the login page sends is "Forgot password?" — for team
  // members. Coming out of this exchange, an emailed-link session has to choose a
  // new password before it can use anything else (flagged here, enforced in
  // middleware.ts); an admin, or an account created with Google, can't sign in this way at all. If the account can't
  // be checked or flagged, fail closed rather than let the session into the app.
  if (session && signedInViaEmailLink(session)) {
    const refuse = async (message: string) => {
      await supabase.auth.signOut();
      return NextResponse.redirect(`${origin}/?error=auth&msg=${encodeURIComponent(message)}`);
    };
    try {
      const svc = createServiceSupabase();
      const { data: profile } = await svc
        .from("profiles")
        .select("role")
        .eq("id", session.user.id)
        .maybeSingle();
      if (profile?.role === "admin") return await refuse(ADMIN_USES_GOOGLE_MESSAGE);
      if (isGoogleSignInAccount(session.user)) return await refuse(GOOGLE_ACCOUNT_USES_GOOGLE_MESSAGE);

      const { error: flagErr } = await svc.auth.admin.updateUserById(session.user.id, {
        app_metadata: { [MUST_SET_PASSWORD_KEY]: true },
      });
      if (flagErr) throw flagErr;
    } catch (e) {
      console.error("[auth/callback/exchange] Failed to check/flag account for password setup", e);
      return await refuse("Couldn't finish signing you in. Request a new link and try again.");
    }
    return NextResponse.redirect(`${origin}${SET_PASSWORD_PATH}`);
  }

  return NextResponse.redirect(`${origin}${next}`);
}
