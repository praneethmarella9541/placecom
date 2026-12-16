"use client";

import { AlertTriangle, Users } from "lucide-react";
import { formatUtcDay } from "@/lib/analytics-chart";

/** A connected mailbox's Gmail-sent counts, as the analytics API returns them. */
export type GmailMailboxView = {
  ownerId: string;
  address: string | null;
  /** The team's common mailbox: several people use its login, so Gmail can't say who sent what. */
  shared: boolean;
  status: "ok" | "disconnected" | "error";
  countedTo: string | null;
  countedFrom: string | null;
  stillCounting: boolean;
  sent: number;
  bounced: number;
  /** Shared mailbox only; a member's days are in their own series. */
  days: { date: string; sent: number; bounced: number }[];
};

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

/** What the mailbox's count covers, or why it has stopped. */
function coverage(m: GmailMailboxView): string {
  const from = m.countedFrom ? `Counted since ${formatUtcDay(m.countedFrom, true)}` : "First count on its way";
  if (m.status === "disconnected") {
    return m.countedTo ? `Disconnected. Counted up to ${when(m.countedTo)}` : "Disconnected. Connect Google again to count its emails";
  }
  if (m.status === "error") return m.countedTo ? `Last check failed. Counted up to ${when(m.countedTo)}` : "Last check failed. Trying again within the hour";
  return m.stillCounting ? `${from}, still counting` : `${from} · last checked ${m.countedTo ? when(m.countedTo) : "—"}`;
}

/**
 * Emails sent straight from Gmail, per connected mailbox: how many, and how far
 * the count reaches, so a mailbox that stopped being counted isn't mistaken for
 * one that stopped sending.
 */
export function GmailMailboxes({ mailboxes, memberName }: { mailboxes: GmailMailboxView[]; memberName: (ownerId: string) => string | null }) {
  const sorted = [...mailboxes].sort((a, b) => Number(b.shared) - Number(a.shared) || b.sent - a.sent);
  return (
    <section aria-label="Sent from Gmail" data-testid="analytics-gmail-mailboxes" className="surface-card overflow-hidden rounded-2xl">
      <div className="px-5 py-4">
        <h2 className="font-display text-[15px] font-bold text-[var(--color-text)]">Sent from Gmail, by mailbox</h2>
        <p className="mt-0.5 text-[12.5px] text-[var(--color-text-muted)]">
          Emails sent outside Nucleus. Counted once an hour; only the numbers are kept.
        </p>
      </div>
      {sorted.length === 0 ? (
        <p className="border-t border-[var(--color-border)] px-5 py-6 text-[13px] text-[var(--color-text-muted)]">
          Nothing counted yet. Numbers appear after the first hourly check of a connected mailbox.
        </p>
      ) : (
        <ul className="divide-y divide-[var(--color-border)] border-t border-[var(--color-border)]">
          {sorted.map((m) => (
            <li key={m.ownerId} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-3.5">
              <div className="min-w-0">
                <p className="truncate text-[13px] font-medium text-[var(--color-text)]">
                  {m.address ?? "Connected mailbox"}
                  {m.shared ? (
                    <span className="ml-2 inline-flex items-center gap-1 text-[11.5px] font-normal text-[var(--color-text-muted)]">
                      <Users className="h-3 w-3" aria-hidden />
                      Shared mailbox, so Gmail can&apos;t tell who sent them
                    </span>
                  ) : (
                    <span className="ml-2 text-[11.5px] font-normal text-[var(--color-text-muted)]">{memberName(m.ownerId)}</span>
                  )}
                </p>
                <p className={`mt-0.5 flex items-center gap-1 text-[11.5px] ${m.status === "ok" ? "text-[var(--color-text-muted)]" : "text-[var(--color-danger)]"}`}>
                  {m.status !== "ok" && <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />}
                  {coverage(m)}
                </p>
              </div>
              <dl className="flex shrink-0 gap-6 text-right tabular-nums">
                <div>
                  <dt className="text-[11px] text-[var(--color-text-faint)]">Sent</dt>
                  <dd className="text-[14px] font-semibold text-[var(--color-text)]">{m.sent.toLocaleString("en-IN")}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--color-text-faint)]">Bounced</dt>
                  <dd className={`text-[14px] font-semibold ${m.bounced > 0 ? "text-[var(--color-danger)]" : "text-[var(--color-text)]"}`}>
                    {m.bounced.toLocaleString("en-IN")}
                  </dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
