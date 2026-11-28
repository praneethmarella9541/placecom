"use client";

import { MAILBOX_ACCESS_LABELS, type MailboxAccessLevel } from "@/lib/mailbox-context-shared";
import { titleCase } from "@/lib/title-case";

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
}: {
  value: MailboxAccessChoice;
  onChange: (value: MailboxAccessChoice) => void;
  hasOwnMailbox: boolean;
  testId?: string;
}) {
  const effective: MailboxAccessLevel = value === "default" ? (hasOwnMailbox ? "none" : "full") : value;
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
      <p className="mt-1 text-[11.5px] text-[var(--color-text-faint)]">{LEVEL_HELP[effective]}</p>
    </div>
  );
}
