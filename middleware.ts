import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import {
  FEATURE_KEYS,
  firstAccessibleWorkspacePath,
  getAllowedFeatures,
  requestPathToFeature,
  type FeatureKey,
} from "@/lib/feature-access";
import { getVerifiedUser } from "@/lib/auth-verify";
import { isCrossSiteWrite } from "@/lib/csrf-origin";
import { sessionCookieOptions } from "@/lib/auth-cookies";
import {
  SESSION_ACTIVITY_COOKIE,
  evaluateSession,
  sessionLimitsFromEnv,
  sessionSecretFromEnv,
} from "@/lib/session-limits";
import {
  MAILBOX_SCOPED_FEATURES,
  mergeRestrictedFeatures,
  restrictionsForMailbox,
} from "@/lib/profile-access";
import { isInOwnMailbox } from "@/lib/own-mailbox";
import { requestedMailboxId } from "@/lib/mailbox-context-shared";
import { isModuleEnabled } from "@/lib/module-config";
import {
  readMiddlewareAccessCache,
  writeMiddlewareAccessCache,
} from "@/lib/middleware-access-cache";
import { isConfigsEmailAllowed, isConfigsEnabled, isConfigsPath } from "@/lib/configs-access";
import { disabledFeaturesFromConfig } from "@/lib/module-config";
import { NOT_IN_TEAM_MESSAGE, NO_ACCESS_PATH, isTeamMember } from "@/lib/team-membership";
import {
  SET_PASSWORD_API_PATH,
  SET_PASSWORD_PATH,
  mustSetPassword,
} from "@/lib/password-setup";
import {
  MODULE_CONFIG_STALE_COOKIE,
  loadModuleConfig,
} from "@/lib/module-config-store";

/** BYOM: whether this request is in the caller's own mailbox. False if it can't be checked. */
async function requestIsInOwnMailbox(request: NextRequest, userId: string): Promise<boolean> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return false;
  try {
    const svc = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    return await isInOwnMailbox(svc, userId, requestedMailboxId(request));
  } catch {
    return false;
  }
}

/** Public legal and support pages — no session refresh, no feature-access checks. */
const PUBLIC_PATHS = new Set(["/privacy", "/account-deletion", "/terms", "/support"]);

/**
 * Deny a blocked request: JSON 403 for data routes, redirect to the caller's
 * first reachable page for navigations.
 *
 * `blocked` is the union of every gate that applies to this user — platform
 * config, the deployment's feature cap, and their group restrictions — so the
 * redirect never lands on another blocked page and bounce-loops.
 */
function denyFeature(
  request: NextRequest,
  blocked: FeatureKey[],
  message: string
): NextResponse {
  if (request.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.json({ error: message }, { status: 403 });
  }
  const dest = firstAccessibleWorkspacePath(blocked);
  const url = request.nextUrl.clone();
  const parsed = new URL(dest, request.url);
  // Everything is blocked (or we are already on the destination) — fall back to
  // the root rather than redirecting a page to itself.
  if (url.pathname === parsed.pathname && url.search === parsed.search) {
    url.pathname = "/";
    url.search = "";
    return NextResponse.redirect(url);
  }
  url.pathname = parsed.pathname;
  url.search = parsed.search;
  return NextResponse.redirect(url);
}

async function runMiddleware(request: NextRequest) {
  // Refuse writes that a page on another site made through the signed-in user's browser.
  if (request.nextUrl.pathname.startsWith("/api/") && isCrossSiteWrite(request.method, request.headers)) {
    return NextResponse.json({ error: "Cross-site request blocked." }, { status: 403 });
  }

  if (PUBLIC_PATHS.has(request.nextUrl.pathname)) {
    return NextResponse.next();
  }

  let supabaseResponse = NextResponse.next({
    request,
  });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          supabaseResponse = NextResponse.next({
            request,
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, sessionCookieOptions(options))
          );
        },
      },
    }
  );

  const user = await getVerifiedUser(supabase.auth);

  const pathname = request.nextUrl.pathname;

  // Session expiry (CASA 2.2.1): idle and absolute limits enforced here because Supabase's own
  // are not on this plan. An expired session is revoked at Supabase, its cookies are cleared and
  // the request is answered as signed out. See lib/session-limits.ts.
  if (user?.id) {
    const secret = sessionSecretFromEnv();
    if (secret) {
      let sessionId = user.id;
      try {
        const { data } = await supabase.auth.getClaims();
        const sid = (data?.claims as { session_id?: string } | undefined)?.session_id;
        if (sid) sessionId = sid;
      } catch {
        /* bind to the user id instead */
      }
      const verdict = await evaluateSession({
        cookie: request.cookies.get(SESSION_ACTIVITY_COOKIE)?.value,
        bindTo: sessionId,
        secret,
        limits: sessionLimitsFromEnv(),
      });
      if (verdict.state === "expired") {
        try {
          await supabase.auth.signOut();
        } catch {
          /* cookies are cleared below either way */
        }
        const expired = pathname.startsWith("/api/")
          ? NextResponse.json({ error: "Your session has expired. Sign in again.", code: "session_expired" }, { status: 401 })
          : NextResponse.redirect(new URL("/?session=expired", request.url));
        for (const { name } of request.cookies.getAll()) {
          if (name.startsWith("sb-") || name === SESSION_ACTIVITY_COOKIE) {
            expired.cookies.set(name, "", sessionCookieOptions({ maxAge: 0 }));
          }
        }
        return expired;
      }
      if (verdict.setCookie) {
        supabaseResponse.cookies.set(
          SESSION_ACTIVITY_COOKIE,
          verdict.setCookie,
          sessionCookieOptions({ maxAge: 60 * 60 * 24 * 30 })
        );
      }
    }
  }

  // An account the "Forgot password?" link just signed in must choose a password
  // before anything else — this is what makes the set-password page mandatory
  // rather than something a signed-in person can walk past by typing /inbox.
  // Only the page itself, its save endpoint and the auth callbacks stay open
  // (plus static files, which carry no data).
  if (user?.id && mustSetPassword(user)) {
    const open =
      pathname === SET_PASSWORD_PATH ||
      pathname === SET_PASSWORD_API_PATH ||
      pathname.startsWith("/auth/") ||
      /\.[a-z0-9]+$/i.test(pathname);
    if (open) return supabaseResponse;
    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        { error: "Choose a new password to continue.", code: "password_required" },
        { status: 403 }
      );
    }
    const url = request.nextUrl.clone();
    url.pathname = SET_PASSWORD_PATH;
    url.search = "";
    return NextResponse.redirect(url);
  }

  // /configs is gated on the CONFIGS_ALLOWED_EMAILS allowlist alone — it is not
  // a product module, so it never runs through the feature checks below. This
  // sits ahead of the signed-out early return on purpose: otherwise an
  // anonymous request would fall through and render the page shell.
  if (isConfigsPath(pathname)) {
    if (isConfigsEmailAllowed(user?.email)) return supabaseResponse;
    if (pathname.startsWith("/api/")) {
      // No allowlist configured at all — answer as if the route did not exist
      // rather than confirming there is something here to get access to.
      if (!isConfigsEnabled()) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      return user?.id
        ? NextResponse.json(
            { error: "You do not have access to platform configuration." },
            { status: 403 }
          )
        : NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const url = request.nextUrl.clone();
    url.pathname = "/";
    url.search = "";
    return NextResponse.redirect(url);
  }

  if (!user?.id) return supabaseResponse;

  // The sign-in page, auth callbacks and the no-access page itself must stay
  // reachable for an account that isn't on a team, or it could never see why
  // it was turned away (or sign out).
  if (pathname === "/" || pathname === NO_ACCESS_PATH || pathname.startsWith("/auth/")) {
    return supabaseResponse;
  }

  const allowed = getAllowedFeatures();

  // Platform module config from /configs — the hard cap above both the
  // deployment cap and group restrictions. Served from a 30s per-instance
  // cache, so this is usually not a round trip.
  //
  // Whoever just saved in /configs carries a cookie holding that write's
  // timestamp; it forces one refetch here so their next click lands on the
  // module they just enabled instead of being redirected by a stale cache.
  // Everyone else converges when the cache expires.
  const writtenAt = Number(request.cookies.get(MODULE_CONFIG_STALE_COOKIE)?.value) || 0;
  const moduleConfig = await loadModuleConfig(supabase, { minFetchedAt: writtenAt });
  const platformDisabled = disabledFeaturesFromConfig(moduleConfig);

  /** Union of every gate that applies to this caller — used for redirect targets. */
  const blockedForRedirect = (groupRestricted: FeatureKey[]): FeatureKey[] => {
    const out = new Set<FeatureKey>([...groupRestricted, ...platformDisabled]);
    if (allowed) {
      for (const k of FEATURE_KEYS as readonly FeatureKey[]) {
        if (!allowed.has(k)) out.add(k);
      }
    }
    return Array.from(out);
  };

  const cached = readMiddlewareAccessCache(request, user.id);
  // Fast path for admins: valid only when nothing above the group level can
  // block a route — no deployment cap, and nothing switched off in /configs.
  if (cached?.role === "admin" && !allowed && !platformDisabled.length) {
    return supabaseResponse;
  }

  let role = cached?.role ?? "";
  let restricted: FeatureKey[] = cached?.restricted ?? [];
  let groupId = cached?.groupId ?? null;

  if (!cached) {
    let { data: profile, error: profileErr } = await supabase
      .from("profiles")
      .select("role, restricted_features, group_id, mailbox_owner_id")
      .eq("id", user.id)
      .maybeSingle();

    if (profileErr && /restricted_features|group_id/i.test(profileErr.message ?? "")) {
      const fallback = await supabase
        .from("profiles")
        .select("role, restricted_features, mailbox_owner_id")
        .eq("id", user.id)
        .maybeSingle();
      profile = fallback.data as typeof profile;
      profileErr = fallback.error;
    }
    // A failed lookup says nothing about membership, so don't lock anyone out
    // over it; a *missing* profile or team does.
    if (profileErr) return supabaseResponse;
    if (!isTeamMember(profile)) {
      if (pathname.startsWith("/api/")) {
        return NextResponse.json(
          { error: NOT_IN_TEAM_MESSAGE, code: "not_in_team" },
          { status: 403 }
        );
      }
      const url = request.nextUrl.clone();
      url.pathname = NO_ACCESS_PATH;
      url.search = "";
      return NextResponse.redirect(url);
    }
    if (!profile) return supabaseResponse;

    role = profile.role as string;
    groupId = (profile.group_id as string | null) ?? null;

    if (role === "admin") {
      writeMiddlewareAccessCache(supabaseResponse, {
        uid: user.id,
        role,
        restricted: [],
        groupId,
      });
      restricted = [];
      // Admins carry no group restrictions, but the deployment cap and /configs
      // still bind them — fall through to those checks rather than returning.
      if (!allowed && !platformDisabled.length) return supabaseResponse;
    } else {
      let group: { restricted_features: unknown } | null = null;
      if (groupId) {
        const { data: g } = await supabase
          .from("team_groups")
          .select("restricted_features")
          .eq("id", groupId)
          .maybeSingle();
        if (g) group = g as { restricted_features: unknown };
      }

      restricted = mergeRestrictedFeatures(
        {
          role,
          restricted_features: profile.restricted_features,
          group_id: groupId,
        },
        group
      );

      writeMiddlewareAccessCache(supabaseResponse, {
        uid: user.id,
        role,
        restricted,
        groupId,
      });
    }
  }

  const feature = requestPathToFeature(pathname);
  if (!feature) return supabaseResponse;

  // 1. Platform module config — applies to every role, admins included.
  if (platformDisabled.includes(feature)) {
    return denyFeature(
      request,
      blockedForRedirect(restricted),
      "This module is switched off for this workspace."
    );
  }

  // 2. Deployment-level cap (NEXT_PUBLIC_ALLOWED_FEATURES) — all roles.
  if (allowed && !allowed.has(feature)) {
    return denyFeature(
      request,
      blockedForRedirect(restricted),
      "This feature is not available on this portal."
    );
  }

  // 3. Per-group restrictions set in Admin → Team. They govern the common mailbox: in a member's
  // own mailbox (BYOM) the mailbox's features are never restricted. Looked up only when that could
  // change the answer, and never cached, since switching mailbox changes it.
  if (restricted.includes(feature)) {
    const lifted =
      MAILBOX_SCOPED_FEATURES.has(feature) &&
      isModuleEnabled(moduleConfig, "byom") &&
      (await requestIsInOwnMailbox(request, user.id));
    if (!lifted) {
      return denyFeature(
        request,
        blockedForRedirect(restrictionsForMailbox(restricted, false)),
        "This feature is disabled by your admin for your access group."
      );
    }
  }

  return supabaseResponse;
}

/** Times the whole middleware pass (auth check, profile/role lookup) and reports it in `x-mw-ms`, so the network panel shows what it costs per request. */
export async function middleware(request: NextRequest) {
  const t0 = Date.now();
  const response = await runMiddleware(request);
  try {
    response.headers.set("x-mw-ms", String(Date.now() - t0));
  } catch {
    /* immutable response — skip */
  }
  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
