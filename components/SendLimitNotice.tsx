"use client";

import { AlertTriangle } from "lucide-react";

type Props = {
  /** Scheduling is on: the mail can still be scheduled, it just goes out later. */
  scheduling: boolean;
  /** The Scheduling switch is on screen (mass sending is on), so it can be suggested. */
  canSchedule: boolean;
};

/** Strip above the compose footer while Gmail's sending limit has the mailbox blocked. */
export function SendLimitNotice({ scheduling, canSchedule }: Props) {
  return (
    <div
      role="status"
      data-testid="send-limit-notice"
      className="flex shrink-0 items-start gap-2 border-t border-[#fde293] bg-[#fef7e0] px-4 py-2.5 text-[12px] leading-snug text-[#8a4b00]"
    >
      <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" strokeWidth={2} />
      <p>
        <strong className="font-semibold">Gmail&apos;s sending limit has been reached for this mailbox.</strong>{" "}
        {scheduling
          ? "You can still schedule: these emails will wait and go out automatically."
          : `Send is off for now and is checked again within 15 minutes.${
              canSchedule ? " To queue these emails instead, turn on Scheduling." : ""
            }`}
      </p>
    </div>
  );
}
