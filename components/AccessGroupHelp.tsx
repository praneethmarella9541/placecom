import { FEATURE_LABELS, type FeatureKey } from "@/lib/feature-access";
import type { TeamGroup } from "@/components/AdminGroupsPanel";

/**
 * Under an access-group dropdown: what choosing that group means. A group is stored as the modules
 * its members can NOT use, so this turns it into both sides. `manageable` is the set an admin can
 * hand out (the group checklist), which leaves out modules switched off in /configs.
 */
export function AccessGroupHelp({ group, manageable }: { group: TeamGroup | undefined | null; manageable: FeatureKey[] }) {
  const blocked = new Set(group?.restrictedFeatures ?? []);
  const can = manageable.filter((f) => !blocked.has(f)).map((f) => FEATURE_LABELS[f]);
  const cannot = manageable.filter((f) => blocked.has(f)).map((f) => FEATURE_LABELS[f]);
  return (
    <div className="mt-1 space-y-0.5 text-[11.5px] text-[var(--color-text-faint)]">
      {cannot.length === 0 ? (
        <p>Can use every module the workspace has on.</p>
      ) : (
        <>
          <p>Can use: {can.length ? can.join(", ") : "none of the optional modules"}.</p>
          <p>Can&apos;t use: {cannot.join(", ")}.</p>
        </>
      )}
    </div>
  );
}
