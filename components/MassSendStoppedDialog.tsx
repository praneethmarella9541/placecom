"use client";

import { useState } from "react";
import { createPortal } from "react-dom";

type Props = {
  sent: number;
  total: number;
  /** Everyone who did not get the mail. */
  unsent: string[];
  /** The message was put back in the composer behind this dialog. */
  messageReopened: boolean;
  onClose: () => void;
};

/** A mass send that Gmail's sending limit cut short: who still needs the mail. */
export function MassSendStoppedDialog({ sent, total, unsent, messageReopened, onClose }: Props) {
  const [copied, setCopied] = useState(false);
  if (typeof document === "undefined") return null;

  async function copy() {
    try {
      await navigator.clipboard.writeText(unsent.join(", "));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return createPortal(
    // No close on a backdrop click: the list can't be brought back once it is gone.
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/40 p-4" role="presentation">
      <div
        role="alertdialog"
        aria-labelledby="mass-stopped-title"
        aria-describedby="mass-stopped-body"
        data-testid="mass-send-stopped"
        className="card flex max-h-[80vh] w-full max-w-[440px] flex-col px-5 py-4 shadow-[var(--shadow-lg)]"
      >
        <h2 id="mass-stopped-title" className="text-[15px] font-semibold text-[var(--color-text)]">
          Mass send stopped: Gmail&apos;s sending limit
        </h2>
        <p id="mass-stopped-body" className="mt-1.5 text-[13px] leading-snug text-[var(--color-text-muted)]">
          {sent} of {total} emails were sent. {unsent.length === 1 ? "This person" : `These ${unsent.length} people`}{" "}
          did not get it:
        </p>
        <ul className="scrollbar-thin mt-3 min-h-0 flex-1 overflow-y-auto rounded-lg border border-[var(--color-border)] px-3 py-2 text-[12.5px] leading-6 text-[var(--color-text)]">
          {unsent.map((email) => (
            <li key={email} className="truncate">
              {email}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-[13px] leading-snug text-[var(--color-text-muted)]">
          {messageReopened ? "Your message is open again behind this box. " : ""}
          To send to them later, use mass sending with Scheduling on. Copy the addresses first.
        </p>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className="btn-ghost">
            Close
          </button>
          <button type="button" autoFocus onClick={() => void copy()} className="btn-primary-copper">
            {copied ? "Copied" : "Copy addresses"}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
