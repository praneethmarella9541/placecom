export const FEATURE_KEYS = [
  "inbox",
  "drive",
  "forms",
  "sheets",
  "docs",
  "sequences",
  "crm",
  "calendar",
  "sms",
  "contacts",
  "campaigns",
  "whatsapp",
  "mailTemplates",
  "lusha",
  "byom",
  "dataModel",
  "workflows",
] as const;

export type FeatureKey = (typeof FEATURE_KEYS)[number];

export const FEATURE_LABELS: Record<FeatureKey, string> = {
  inbox: "Mail",
  drive: "Drive",
  forms: "Forms",
  sheets: "Sheets",
  docs: "Docs",
  sequences: "Scheduled",
  crm: "CRM",
  calendar: "Calendar",
  sms: "SMS",
  contacts: "Contacts",
  campaigns: "Campaigns",
  whatsapp: "WhatsApp",
  mailTemplates: "Mail templates",
  lusha: "Lusha",
  byom: "Own mailboxes",
  dataModel: "Data model",
  workflows: "Workflows",
};

/** Features shown in admin access-group checklists. */
export const GROUP_MANAGEABLE_FEATURES: FeatureKey[] = [
  "inbox",
  "drive",
  "forms",
  "sheets",
  "docs",
  "sequences",
  "calendar",
  "crm",
  "sms",
  "contacts",
  "campaigns",
  "whatsapp",
  "mailTemplates",
  "lusha",
];

const SET = new Set<string>(FEATURE_KEYS);

/**
 * Returns the set of features allowed on this deployment, or null if no
 * restriction is configured (i.e. NEXT_PUBLIC_ALLOWED_FEATURES is not set).
 * Set NEXT_PUBLIC_ALLOWED_FEATURES=inbox,drive,forms,calendar on subdomain deployments.
 */
export function getAllowedFeatures(): Set<FeatureKey> | null {
  const val = process.env.NEXT_PUBLIC_ALLOWED_FEATURES;
  if (!val?.trim()) return null;
  const keys = val
    .split(",")
    .map((s) => s.trim())
    .filter((s) => SET.has(s)) as FeatureKey[];
  return keys.length ? new Set(keys) : null;
}

export function normalizeRestrictedFeatures(value: unknown): FeatureKey[] {
  if (!Array.isArray(value)) return [];
  const uniq = new Set<FeatureKey>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    if (SET.has(item)) uniq.add(item as FeatureKey);
  }
  return Array.from(uniq);
}

export function pathToFeature(pathname: string): FeatureKey | null {
  if (pathname.startsWith("/inbox")) return "inbox";
  if (pathname.startsWith("/drive")) return "drive";
  if (pathname.startsWith("/forms")) return "forms";
  if (pathname.startsWith("/sheets")) return "sheets";
  if (pathname.startsWith("/docs")) return "docs";
  if (pathname.startsWith("/crm")) return "crm";
  if (pathname === "/data" || pathname.startsWith("/data/")) return "dataModel";
  if (pathname === "/workflows" || pathname.startsWith("/workflows/")) return "workflows";
  if (pathname.startsWith("/calendar")) return "calendar";
  if (pathname.startsWith("/scheduled") || pathname.startsWith("/sequences")) return "sequences";
  if (pathname.startsWith("/sms")) return "sms";
  if (pathname.startsWith("/contacts")) return "contacts";
  if (pathname.startsWith("/whatsapp")) return "whatsapp";
  if (pathname.startsWith("/broadcasting")) return "whatsapp";
  // Open/click reports for mail sent from the inbox composer. Its own module
  // since /configs can switch the reporting off while leaving Mail on; legacy
  // group rows that blocked "inbox" still cascade to it — see
  // mergeRestrictedFeatures in lib/profile-access.ts.
  if (pathname.startsWith("/campaigns")) return "campaigns";
  // The Connectors page. Lusha is its only connector today, so it follows that switch; once a
  // second connector exists this should become "any connector is on" rather than one key.
  if (pathname.startsWith("/admin/connectors")) return "lusha";
  return null;
}

/** Routes under these API prefixes are not tied to a single workspace feature (session, tracking pixels, etc.). */
const API_PUBLIC_PREFIXES = [
  "/api/me/",
  "/api/track/",
  "/api/auth/",
  // Scheduler ticks arrive from an external pinger with no session; they carry
  // their own CRON_SECRET bearer check.
  "/api/cron/",
] as const;

/**
 * Map API pathname to the same {@link FeatureKey} used for pages and admin checks,
 * so committee restrictions apply to data routes — not only UI navigation.
 */
export function apiPathToFeature(pathname: string): FeatureKey | null {
  for (const p of API_PUBLIC_PREFIXES) {
    if (pathname.startsWith(p)) return null;
  }

  if (pathname.startsWith("/api/gmail")) return "inbox";

  // Persisting the Google refresh token is shared account infrastructure, not a
  // Mail feature: Drive, Calendar, Forms, Sheets, Docs, CRM, Contacts,
  // and Campaigns all authenticate with that same token via
  // lib/gmail-auth.ts. Gating it on "inbox" meant switching Mail off silently
  // stopped the token being refreshed and degraded every one of them, so it is
  // gated on being signed in only.
  if (pathname.startsWith("/api/mailbox")) return null;

  if (pathname.startsWith("/api/drive")) return "drive";

  if (pathname.startsWith("/api/forms")) return "forms";

  if (pathname.startsWith("/api/sheets")) return "sheets";

  if (pathname.startsWith("/api/docs")) return "docs";

  if (pathname.startsWith("/api/sequences")) return "sequences";
  if (pathname.startsWith("/api/campaigns")) return "campaigns";

  // Saved compose/sequence templates. The only module with no page of its own —
  // it is reached entirely from the composer's footer, so pathToFeature has no
  // entry for it and this is the only gate that can refuse it.
  if (pathname.startsWith("/api/mail-templates")) return "mailTemplates";

  // Connector data routes (prospecting, reveals, spend). The /api/integrations summary the
  // composer and contacts pages poll for "is it connected" stays ungated: it carries no data
  // beyond a boolean, and the UI hides the entry points itself when the module is off.
  if (pathname.startsWith("/api/integrations/lusha")) return "lusha";

  // BYOM admin settings: who may use the common mailbox, and which domains may sign up.
  // The switcher's own routes live under /api/me/ and check the module themselves.
  if (pathname.startsWith("/api/admin/mailbox-access")) return "byom";

  // Flexible data model (objects, records, lists). Routes also check the module themselves.
  if (pathname.startsWith("/api/data/")) return "dataModel";
  // Workflows (builder, runs). The scheduler tick is under /api/cron/ and checks its own secret.
  if (pathname.startsWith("/api/workflows")) return "workflows";

  if (pathname.startsWith("/api/crm")) return "crm";
  if (pathname.startsWith("/api/calendar")) return "calendar";

  // The contact book's own data routes. Previously ungated, which meant a
  // Contacts restriction hid /contacts but still served every contact to a
  // direct fetch. Inbound Exotel webhooks and /api/people/photos stay ungated
  // on purpose — the first carries no session, the second serves avatars for
  // mail, CRM, and SMS alike.
  if (pathname.startsWith("/api/directory-contacts")) return "contacts";
  if (pathname.startsWith("/api/synced-contacts")) return "contacts";

  if (pathname.startsWith("/api/sms")) return "sms";
  if (pathname.startsWith("/api/whatsapp")) return "whatsapp";

  if (pathname.startsWith("/api/broadcast")) {
    if (pathname.includes("/sms")) return "sms";
    if (pathname.includes("/whatsapp")) return "whatsapp";
    // Spreadsheet parser for WhatsApp broadcast mail-merge.
    if (pathname.endsWith("/parse-wa-merge")) return "whatsapp";
    // Shared by SMS session import — gated by sign-in only.
    if (pathname.endsWith("/parse-phones")) return null;
    // The spreadsheet parser now serves the inbox's mass sending, not the
    // retired mail channel — gate it with the composer that uses it.
    if (pathname.endsWith("/parse-mail-merge")) return "inbox";
    // Google Sheet as the mass-send recipient source (list + parse). Gated on
    // inbox, not "sheets" — a mail-only user must be able to use the picker.
    if (pathname.endsWith("/parse-mail-merge-sheet")) return "inbox";
    if (pathname.endsWith("/mail-merge-sheets")) return "inbox";
    return null;
  }

  return null;
}

export function requestPathToFeature(pathname: string): FeatureKey | null {
  return pathToFeature(pathname) ?? apiPathToFeature(pathname);
}

/** First workspace URL that is not in the restricted set (same order as main nav). Used when redirecting blocked committee users. */
export function firstAccessibleWorkspacePath(restricted: FeatureKey[]): string {
  const blocked = new Set(restricted);
  // Sidebar order, so a redirected user lands on the first thing they can
  // actually see in the nav.
  const candidates = [
    "/inbox",
    "/scheduled",
    "/campaigns",
    "/contacts",
    "/crm",
    "/drive",
    "/calendar",
    "/forms",
    "/sheets",
    "/docs",
    "/sms",
    "/whatsapp",
  ];
  for (const path of candidates) {
    const f = pathToFeature(path);
    if (!f || !blocked.has(f)) return path;
  }
  return "/";
}
