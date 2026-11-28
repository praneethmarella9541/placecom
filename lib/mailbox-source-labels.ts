"use client";

import { useEffect, useMemo, useState } from "react";
import { useMeMailbox } from "@/lib/use-me-mailbox";
import { hiddenFeatureSet } from "@/lib/module-visibility";
import type { MailboxSourcesResponse } from "@/app/api/mailbox-sources/route";

/** A Source filter value naming one individual mailbox: "mb:<mailbox id>". */
export const MAILBOX_SOURCE_PREFIX = "mb:";

export type MailboxSourceLabels = {
  /** "Common mailbox (team@xlri.ac.in)" — the address is left off when the viewer can't see it. */
  common: string;
  /** The same, split into name and address for a two-line dropdown row. */
  commonParts: { label: string; description?: string };
  /**
   * One entry per connected individual mailbox, by name, for every team member — so the list grows
   * as more staff connect theirs. Only which contacts a mailbox saw is shown, never its mail.
   */
  individual: { value: string; label: string; description?: string }[];
  /** Label for a source value, including "mb:<id>" ones. */
  labelFor: (value: string) => string | undefined;
};

function withAddress(label: string, address: string | null | undefined): string {
  return address ? `${label} (${address})` : label;
}

/** Mailbox names for the Source filters, worded like the account switcher ("Common mailbox (address)"). */
export function useMailboxSourceLabels(): MailboxSourceLabels {
  const { me } = useMeMailbox();
  const byomOn = Boolean(me) && !hiddenFeatureSet(me).has("byom");
  const [named, setNamed] = useState<MailboxSourcesResponse["mailboxes"]>([]);

  useEffect(() => {
    if (!byomOn) return;
    let live = true;
    void fetch("/api/mailbox-sources", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<MailboxSourcesResponse>) : null))
      .then((j) => live && j && setNamed(j.mailboxes))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [byomOn]);

  return useMemo(() => {
    const commonAddress = (me?.mailboxes ?? []).find((o) => o.type === "common")?.address ?? undefined;
    const common = withAddress("Common mailbox", commonAddress);
    const individual = named.map((m) => ({
      value: `${MAILBOX_SOURCE_PREFIX}${m.id}`,
      // Name on the first line, address under it; a mailbox with no profile name leads with its address.
      label: m.ownerName ?? m.address ?? "Mailbox",
      description: m.ownerName ? (m.address ?? undefined) : undefined,
      full: m.ownerName ? withAddress(m.ownerName, m.address) : (m.address ?? "Mailbox"),
    }));
    // Plain-text label for places that can't show two lines (a native <select>, a sentence).
    const labelFor = (value: string) => (value === "common" ? common : individual.find((o) => o.value === value)?.full);
    return {
      common,
      commonParts: { label: "Common mailbox", description: commonAddress },
      individual: individual.map(({ value, label, description }) => ({ value, label, description })),
      labelFor,
    };
  }, [me, named]);
}
