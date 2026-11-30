import { normalizeRestrictedFeatures, type FeatureKey } from "./feature-access";

export type ProfileAccessRow = {
  role?: string | null;
  restricted_features?: unknown;
  group_id?: string | null;
};

export type GroupAccessRow = {
  restricted_features?: unknown;
} | null;

/**
 * Features that send or report on mail, so blocking Mail blocks them too: Scheduled sends mail,
 * Campaigns reports on sent mail, and Mail templates only serve those composers. Each can still be
 * blocked on its own. ("campaigns" was once part of "inbox", so older group rows rely on this.)
 */
export const MAIL_DEPENDENT_FEATURES: readonly FeatureKey[] = ["campaigns", "sequences", "mailTemplates"];

/** `blocked` plus whatever it takes with it. Applied on read, so stored rows keep only the admin's picks. */
export function withDependentFeatures(blocked: Iterable<FeatureKey>): FeatureKey[] {
  const out = new Set<FeatureKey>(blocked);
  if (out.has("inbox")) for (const f of MAIL_DEPENDENT_FEATURES) out.add(f);
  return Array.from(out);
}

/** Merge blocked features from profile (legacy committee) and assigned group. */
export function mergeRestrictedFeatures(
  profile: ProfileAccessRow,
  group?: GroupAccessRow
): FeatureKey[] {
  if (profile.role === "admin") return [];
  const fromProfile = normalizeRestrictedFeatures(profile.restricted_features);
  const fromGroup = group ? normalizeRestrictedFeatures(group.restricted_features) : [];
  return withDependentFeatures([...fromProfile, ...fromGroup]);
}

/**
 * Features whose data belongs to whichever mailbox the caller is working in: their routes read
 * that account's Google token, or filter rows by that mailbox. Access-group restrictions on these
 * do not apply in a member's own mailbox (BYOM). Everything else (Contacts, CRM, SMS, WhatsApp,
 * Lusha…) is data the whole team shares, so it stays restricted whichever mailbox they are in.
 * Only add a feature here once every one of its routes is scoped that way.
 */
export const MAILBOX_SCOPED_FEATURES: ReadonlySet<FeatureKey> = new Set<FeatureKey>([
  "inbox",
  "drive",
  "forms",
  "sheets",
  "docs",
  "calendar",
  "sequences",
  "campaigns",
  "mailTemplates",
]);

/** The restrictions in force right now: all of them in the common mailbox, shared ones only in your own. */
export function restrictionsForMailbox(restricted: FeatureKey[], inOwnMailbox: boolean): FeatureKey[] {
  return inOwnMailbox ? restricted.filter((f) => !MAILBOX_SCOPED_FEATURES.has(f)) : restricted;
}

/** Features the common-mailbox access level governs besides Mail itself. */
const COMMON_ACCESS_ALSO_GOVERNS: FeatureKey[] = ["drive", "forms", "sheets", "docs", "calendar"];

/**
 * For a group that blocks Mail: which of `manageable` the common-mailbox access level still
 * applies to. Null when the group doesn't block Mail, so there is nothing to explain.
 */
export function commonAccessScopeWithoutMail(
  groupRestricted: FeatureKey[],
  manageable: FeatureKey[]
): FeatureKey[] | null {
  if (!groupRestricted.includes("inbox")) return null;
  return COMMON_ACCESS_ALSO_GOVERNS.filter((f) => manageable.includes(f) && !groupRestricted.includes(f));
}

export function userHasFullAccess(profile: ProfileAccessRow, group?: GroupAccessRow): boolean {
  return mergeRestrictedFeatures(profile, group).length === 0;
}
