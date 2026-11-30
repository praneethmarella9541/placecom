import { FEATURE_LABELS, type FeatureKey } from "@/lib/feature-access";
import { MAILBOX_SCOPED_FEATURES, mergeRestrictedFeatures } from "@/lib/profile-access";
import type { TeamGroup } from "@/components/AdminGroupsPanel";

/**
 * Under an access-group dropdown: what choosing that group means. A group is stored as the modules
 * its members can NOT use, so this turns it into both sides. `manageable` is the set an admin can
 * hand out (the group checklist), which leaves out modules switched off in /configs.
 */
export function AccessGroupHelp({
  group,
  manageable,
  ownMailboxes = false,
}: {
  group: TeamGroup | undefined | null;
  manageable: FeatureKey[];
  /** The Own mailboxes module is on, so a group's mailbox limits stop at the common mailbox. */
  ownMailboxes?: boolean;
}) {
  // The same merge the server enforces: blocking Mail blocks Campaigns too.
  const blocked = new Set(mergeRestrictedFeatures({ role: "staff" }, { restricted_features: group?.restrictedFeatures }));
  const can = manageable.filter((f) => !blocked.has(f)).map((f) => FEATURE_LABELS[f]);
  const cannot = manageable.filter((f) => blocked.has(f)).map((f) => FEATURE_LABELS[f]);
  const liftedInOwn = manageable.filter((f) => blocked.has(f) && MAILBOX_SCOPED_FEATURES.has(f)).map((f) => FEATURE_LABELS[f]);
  return (
    <div className="mt-1 space-y-0.5 text-[11.5px] text-[var(--color-text-faint)]">
      {cannot.length === 0 ? (
        <p>Can use every module the workspace has on.</p>
      ) : (
        <>
          <p>Can use: {can.length ? can.join(", ") : "none of the optional modules"}.</p>
          <p>Can&apos;t use: {cannot.join(", ")}.</p>
          {ownMailboxes && liftedInOwn.length > 0 && (
            <p>In their own mailbox they can still use: {liftedInOwn.join(", ")}.</p>
          )}
        </>
      )}
    </div>
  );
}
