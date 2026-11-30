"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Send, X } from "lucide-react";
import { titleCase } from "@/lib/title-case";
import { formatDate } from "@/lib/utils";
import type { TeamInvite } from "@/app/api/admin/team-invites/route";
import type { TeamGroup } from "@/components/AdminGroupsPanel";
import { MailboxAccessSelect, type MailboxAccessChoice } from "@/components/MailboxAccessSelect";
import { MAILBOX_ACCESS_LABELS } from "@/lib/mailbox-context-shared";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { AccessGroupHelp } from "@/components/AccessGroupHelp";
import type { FeatureKey } from "@/lib/feature-access";

/**
 * Admin → Team → Invite team. Enter an email and send an invite to join the team and the common
 * mailbox. The person accepts by signing in with Google using that address.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Props = {
  groups?: TeamGroup[];
  /** Modules an admin can hand out, for the access-group help line. */
  manageableFeatures?: FeatureKey[];
  /** The Own mailboxes module is on, so common-mailbox access is a real setting. */
  showMailboxAccess?: boolean;
  onToast?: (message: string, variant: "info" | "success" | "error") => void;
};

export function AdminInviteTeamPanel({ groups = [], manageableFeatures = [], showMailboxAccess = false, onToast }: Props) {
  const [email, setEmail] = useState("");
  const [touched, setTouched] = useState(false);
  const [groupId, setGroupId] = useState("");
  const [access, setAccess] = useState<MailboxAccessChoice>("default");
  const [sending, setSending] = useState(false);
  const [invites, setInvites] = useState<TeamInvite[] | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [pendingWithdraw, setPendingWithdraw] = useState<TeamInvite | null>(null);
  const notify = useCallback((m: string, v: "info" | "success" | "error") => onToast?.(m, v), [onToast]);

  const normalized = email.trim().toLowerCase();
  const valid = EMAIL_RE.test(normalized) && normalized.length <= 254;
  const showError = touched && normalized.length > 0 && !valid;

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/team-invites", { cache: "no-store" });
      const j = (await res.json()) as { invites?: TeamInvite[]; error?: string };
      if (!res.ok) throw new Error(j.error || "Couldn't load invites.");
      setInvites(j.invites ?? []);
    } catch (e) {
      setInvites([]);
      notify(e instanceof Error ? e.message : "Couldn't load invites.", "error");
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load]);

  async function send(to: string, opts?: { groupId: string | null; accessLevel: string }) {
    setSending(true);
    try {
      const res = await fetch("/api/admin/team-invites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: to,
          // A re-send keeps what the invite already carries.
          groupId: opts ? opts.groupId : groupId || null,
          accessLevel: opts ? opts.accessLevel : showMailboxAccess ? (access === "default" ? "full" : access) : "full",
        }),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(j.error || "Couldn't send the invite.");
      notify(`Invite sent to ${to}.`, "success");
      setEmail("");
      setTouched(false);
      setGroupId("");
      setAccess("default");
      await load();
    } catch (e) {
      notify(e instanceof Error ? e.message : "Couldn't send the invite.", "error");
    } finally {
      setSending(false);
    }
  }

  async function revoke(invite: TeamInvite) {
    setRevokingId(invite.id);
    try {
      const res = await fetch("/api/admin/team-invites", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: invite.id }),
      });
      if (!res.ok) throw new Error("Couldn't withdraw the invite.");
      setInvites((prev) => (prev ?? []).filter((i) => i.id !== invite.id));
    } catch (e) {
      notify(e instanceof Error ? e.message : "Couldn't withdraw the invite.", "error");
    } finally {
      setRevokingId(null);
      setPendingWithdraw(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="card space-y-3 p-5">
        <div>
          <h3 className="text-[14px] font-semibold text-[var(--color-text)]">{titleCase("Invite team")}</h3>
          <p className="mt-1 text-[13px] text-[var(--color-text-muted)]">
            Enter an email address and we&apos;ll send an invite to join your team and the common mailbox. They accept by
            signing in with Google using that address.
          </p>
        </div>
        <form
          className="space-y-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setTouched(true);
            if (valid && !sending) void send(normalized);
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="min-w-0 sm:col-span-2 sm:max-w-sm">
            <input
              type="email"
              data-testid="team-invite-email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              onBlur={() => setTouched(true)}
              placeholder="name@company.com"
              aria-label="Email address to invite"
              aria-invalid={showError}
              autoComplete="off"
              className={`h-10 w-full rounded-lg border bg-[var(--color-surface)] px-3 text-[13px] text-[var(--color-text)] outline-none ${
                showError ? "border-[var(--color-danger)]" : "border-[var(--color-border)] focus:border-[var(--color-copper)]"
              }`}
            />
            {showError && <p className="mt-1 text-[12px] text-[var(--color-danger)]">Enter a valid email address, like name@company.com.</p>}
            </div>
            {showMailboxAccess && (
              <MailboxAccessSelect
                testId="team-invite-mailbox-access"
                value={access}
                onChange={setAccess}
                hasOwnMailbox={false}
                groupRestricted={groups.find((g) => g.id === groupId)?.restrictedFeatures}
                manageable={manageableFeatures}
              />
            )}
            <div className="min-w-0">
              <label className="mb-1 block text-xs font-medium text-zinc-600 dark:text-zinc-400" htmlFor="team-invite-group">
                {titleCase("Access group")}
              </label>
              <select
                id="team-invite-group"
                data-testid="team-invite-group"
                value={groupId}
                onChange={(e) => setGroupId(e.target.value)}
                className="input-field w-full text-sm"
              >
                <option value="">{titleCase("Full access (no group)")}</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
              <AccessGroupHelp group={groups.find((g) => g.id === groupId)} manageable={manageableFeatures} ownMailboxes={showMailboxAccess} />
            </div>
          </div>
          <button
            type="submit"
            data-testid="team-invite-send"
            disabled={sending || !valid}
            className="btn-primary-copper inline-flex h-10 items-center gap-2 px-4 disabled:opacity-50"
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            {titleCase(sending ? "Sending…" : "Send invite")}
          </button>
        </form>
      </div>

      {invites && invites.length > 0 && (
        <div className="card space-y-3 p-5">
          <h3 className="text-[14px] font-semibold text-[var(--color-text)]">{titleCase("Pending invites")}</h3>
          <ul className="divide-y divide-[var(--color-border)] rounded-xl border border-[var(--color-border)]">
            {invites.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-semibold text-[var(--color-text)]">{i.email}</p>
                  <p className="text-[11.5px] text-[var(--color-text-faint)]">
                    {showMailboxAccess ? `${MAILBOX_ACCESS_LABELS[i.accessLevel]} · ` : ""}
                    {groups.find((g) => g.id === i.groupId)?.name ?? "Full access"} · Sent {formatDate(i.createdAt)} · expires {new Date(i.expiresAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => void send(i.email, { groupId: i.groupId, accessLevel: i.accessLevel })}
                  className="btn-ghost h-8 px-3 text-[12.5px] disabled:opacity-50"
                >
                  {titleCase("Resend")}
                </button>
                <button
                  type="button"
                  aria-label={`Withdraw invite to ${i.email}`}
                  title={titleCase("Withdraw")}
                  disabled={revokingId === i.id}
                  onClick={() => setPendingWithdraw(i)}
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--color-text-faint)] hover:bg-[var(--color-surface-offset)] hover:text-[var(--color-text)] disabled:opacity-50"
                >
                  <X className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {pendingWithdraw ? (
        <ConfirmDialog
          tone="danger"
          busy={revokingId === pendingWithdraw.id}
          title="Withdraw this invite?"
          body={
            <>
              <strong className="font-semibold text-[var(--color-text)]">{pendingWithdraw.email}</strong> won&apos;t be able to
              join with this invite.
            </>
          }
          confirmLabel={revokingId === pendingWithdraw.id ? "Withdrawing…" : "Withdraw invite"}
          cancelLabel="Keep it"
          onConfirm={() => void revoke(pendingWithdraw)}
          onCancel={() => setPendingWithdraw(null)}
        />
      ) : null}
    </div>
  );
}
