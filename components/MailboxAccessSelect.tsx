"use client";

import { MAILBOX_ACCESS_LABELS, type MailboxAccessLevel } from "@/lib/mailbox-context-shared";
import { titleCase } from "@/lib/title-case";
import { FEATURE_LABELS, type FeatureKey } from "@/lib/feature-access";
import { commonAccessScopeWithoutMail } from "@/lib/profile-access";

export type MailboxAccessChoice = MailboxAccessLevel | "default";

const LEVELS: MailboxAccessLevel[] = ["none", "view", "reply", "full"];

const LEVEL_HELP: Record<MailboxAccessLevel, string> = {
  none: "Can't open the common mailbox.",
  view: "Read mail only — no replies, labels, or changes.",
  reply: "Read and reply in existing conversations. No new mail, mass sending, or changes.",
  full: "Read, reply, send new mail and mass emails, and manage threads and labels.",
};

/**
 * One member's access to the common mailbox, for the Add / Edit member forms. "Default" means no
 * setting from an admin: full access, or none once the member connects their own mailbox.
 */
export function MailboxAccessSelect({
  value,
  onChange,
  hasOwnMailbox,
  testId,
  groupRestricted = [],
  manageable = [],
}: {
  value: MailboxAccessChoice;
  onChange: (value: MailboxAccessChoice) => void;
  hasOwnMailbox: boolean;
  testId?: string;
  /** What the member's access group blocks: a group without Mail overrides the mail part of this. */
  groupRestricted?: FeatureKey[];
  manageable?: FeatureKey[];
}) {
  const effective: MailboxAccessLevel = value === "default" ? (hasOwnMailbox ? "none" : "full") : value;
  const stillGoverns = commonAccessScopeWithoutMail(groupRestricted, manageable);
  return (
    <div>
      <label className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-400">
        {titleCase("Common mailbox access")}
      </label>
      <select
        data-testid={testId}
        value={value}
        onChange={(e) => onChange(e.target.value as MailboxAccessChoice)}
        className="input-field w-full text-sm"
      >
        <option value="default">Default ({MAILBOX_ACCESS_LABELS[hasOwnMailbox ? "none" : "full"]})</option>
        {LEVELS.map((l) => (
          <option key={l} value={l}>
            {MAILBOX_ACCESS_LABELS[l]}
          </option>
        ))}
      </select>
      {stillGoverns && effective !== "none" ? (
        // The level's usual description promises mail, which this group takes away.
        <p data-testid="mailbox-access-no-mail" className="mt-1 text-[11.5px] font-medium text-[var(--color-danger)]">
          This access group blocks Mail, so they can&apos;t read common mailbox mail whatever you choose here.
          {stillGoverns.length > 0
            ? ` This setting still applies to: ${stillGoverns.map((f) => FEATURE_LABELS[f]).join(", ")}.`
            : ""}
        </p>
      ) : (
        <p className="mt-1 text-[11.5px] text-[var(--color-text-faint)]">{LEVEL_HELP[effective]}</p>
      )}
    </div>
  );
}
