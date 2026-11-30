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
 * Merge blocked features from profile (legacy committee) and assigned group.
 *
 * "campaigns" used to be part of "inbox" — /campaigns and /api/campaigns both
 * mapped to the inbox feature key, so every group row written before the split
 * expressed "no campaigns" by blocking inbox alone. Cascading inbox → campaigns
 * keeps those existing rows meaning what their author intended; blocking
 * campaigns on its own is the new, finer option.
 */
export function mergeRestrictedFeatures(
  profile: ProfileAccessRow,
  group?: GroupAccessRow
): FeatureKey[] {
  if (profile.role === "admin") return [];
  const fromProfile = normalizeRestrictedFeatures(profile.restricted_features);
  const fromGroup = group ? normalizeRestrictedFeatures(group.restricted_features) : [];
  const merged = new Set<FeatureKey>([...fromProfile, ...fromGroup]);
  if (merged.has("inbox")) merged.add("campaigns");
  return Array.from(merged);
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

export function userHasFullAccess(profile: ProfileAccessRow, group?: GroupAccessRow): boolean {
  return mergeRestrictedFeatures(profile, group).length === 0;
}
