"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Check, AlertTriangle, Megaphone, Minus, RefreshCw, Search } from "lucide-react";
import { formatDate } from "@/lib/utils";
import { titleCase } from "@/lib/title-case";
import { ListPager, pageSlice } from "@/components/ListPager";
import type { CampaignRecipient, CampaignReport } from "@/app/api/campaigns/[campaignId]/route";

/** "Thu, 15 Oct, 9:00 am" in the viewer's own time zone. */
function formatDue(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(iso));
}

/** Where one person is in the flow, in a few words: what has gone, what is due, or why it stopped. */
function progressLabel(r: CampaignRecipient, emailsPerPerson: number): string {
  const sent = `${r.emailsSent} of ${emailsPerPerson} sent`;
  switch (r.progress?.state) {
    case "waiting":
      return r.progress.nextRunAt ? `${sent} · next ${formatDue(r.progress.nextRunAt)}` : `${sent} · queued`;
    case "finished":
      return `${emailsPerPerson} of ${emailsPerPerson} sent`;
    case "replied":
      return `${sent} · stopped, replied`;
    case "bounced":
      return `${sent} · stopped, bounced`;
    case "needs_attention":
      return `${sent} · skipped, a merge field was empty`;
    case "paused":
      return `${sent} · paused`;
    case "failed":
      return `${sent} · failed`;
    default:
      return sent;
  }
}

const METRICS: { key: "opened" | "replied" | "bounced"; label: string; barClass: string }[] = [
  { key: "opened", label: "Opened", barClass: "bg-[var(--color-copper)]" },
  { key: "replied", label: "Responded", barClass: "bg-emerald-500" },
  { key: "bounced", label: "Bounced", barClass: "bg-[var(--color-danger)]" },
];

const FILTERS = [
  { key: "all", label: "All" },
  { key: "opened", label: "Opened" },
  { key: "replied", label: "Responded" },
  { key: "bounced", label: "Bounced" },
  { key: "notOpened", label: "Not opened" },
] as const;
type FilterKey = (typeof FILTERS)[number]["key"];

function matchesFilter(r: CampaignRecipient, f: FilterKey): boolean {
  switch (f) {
    case "opened":
      return r.opened;
    case "replied":
      return r.replied;
    case "bounced":
      return r.bounced;
    case "notOpened":
      return r.sentAt !== null && !r.opened;
    default:
      return true;
  }
}

/** One glance per column, instead of making someone read three true/false cells. */
function StatusIcon({ on, danger }: { on: boolean; danger?: boolean }) {
  if (!on) return <Minus className="h-3.5 w-3.5 text-[var(--color-text-faint)]" />;
  if (danger) return <AlertTriangle className="h-3.5 w-3.5 text-[var(--color-danger)]" />;
  return <Check className="h-3.5 w-3.5 text-[var(--color-success)]" />;
}

export default function CampaignReportPage() {
  const params = useParams<{ campaignId: string }>();
  const [report, setReport] = useState<CampaignReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<FilterKey>("all");

  // Plain GET — a pure read, no Gmail calls, safe to run on every mount/nav.
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/campaigns/${encodeURIComponent(params.campaignId)}`, {
        cache: "no-store",
      });
      const data = (await res.json()) as { error?: string; report?: CampaignReport };
      if (!res.ok) throw new Error(data.error || "Failed to load campaign");
      setReport(data.report ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }, [params.campaignId]);

  // POST — the explicit Refresh click. Actively checks Gmail for every still-
  // pending recipient, unlike a plain page view/load above.
  const refresh = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      const res = await fetch(`/api/campaigns/${encodeURIComponent(params.campaignId)}`, {
        method: "POST",
        cache: "no-store",
      });
      const data = (await res.json()) as { error?: string; report?: CampaignReport };
      if (!res.ok) throw new Error(data.error || "Failed to refresh campaign");
      setReport(data.report ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to refresh");
    } finally {
      setRefreshing(false);
    }
  }, [params.campaignId]);

  useEffect(() => {
    // Paint instantly from whatever's already stored (pure read, no Gmail
    // calls), then immediately follow with the active check so entering a
    // campaign doesn't require a separate Refresh click to see current
    // numbers — a deliberate navigation into one specific campaign is rare
    // enough that doing the real check here, once, is worth it.
    void load().then(() => void refresh());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.campaignId]);

  const filteredRecipients = useMemo(() => {
    if (!report) return [];
    const q = search.trim().toLowerCase();
    return report.recipients.filter(
      (r) => matchesFilter(r, filter) && (!q || r.email.toLowerCase().includes(q)),
    );
  }, [report, search, filter]);

  const [pageNo, setPageNo] = useState(1);
  useEffect(() => setPageNo(1), [search, filter]);
  const paged = pageSlice(filteredRecipients, pageNo);

  const firstSentAt = useMemo(
    () => (report?.recipients.map((r) => r.sentAt).filter((v): v is string => !!v).sort()[0] ?? null),
    [report],
  );

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <Link
        href="/campaigns"
        className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
      >
        <ArrowLeft className="h-4 w-4" />
        {titleCase("Back to campaigns")}
      </Link>

      {loading ? (
        <p className="text-[13px] text-[var(--color-text-muted)]">{titleCase("Loading…")}</p>
      ) : error ? (
        <div className="rounded-[var(--radius-md)] border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/5 px-4 py-3 text-[13px] text-[var(--color-danger)]">
          {error}
        </div>
      ) : report ? (
        <>
          <div className="flex items-start justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3.5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--color-surface-2)] text-[var(--color-text-muted)]">
                <Megaphone className="h-5 w-5" strokeWidth={2} />
              </div>
              <div className="min-w-0">
                <h1 className="truncate font-display text-[19px] font-bold tracking-tight text-[var(--color-text)]">
                  {report.campaignName}
                </h1>
                <p className="font-mono mt-0.5 text-[11.5px] text-[var(--color-text-faint)]">
                  {firstSentAt ? `${titleCase("Sent")} ${formatDate(firstSentAt)}` : titleCase("Not sent yet")}
                  {report.sentBy ? ` · by ${report.sentBy}` : ""}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={refreshing}
              title={titleCase("Actively checks Gmail for new replies/bounces — unlike the automatic page load")}
              className="btn-ghost inline-flex shrink-0 items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-semibold disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              {titleCase(refreshing ? "Checking…" : "Refresh")}
            </button>
          </div>

          {report.flow ? (
            <div
              data-testid="campaign-queue-summary"
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] px-5 py-3.5 text-[13px] text-[var(--color-text)]"
            >
              <p>
                {report.flow.status !== "active" ? (
                  <>
                    <strong className="font-semibold">Paused.</strong> Nothing more goes out until it is resumed.
                  </>
                ) : report.flow.waiting > 0 ? (
                  <>
                    <strong className="font-semibold">
                      In queue: {report.flow.waiting} {report.flow.waiting === 1 ? "person" : "people"} waiting.
                    </strong>{" "}
                    {report.flow.nextRunAt && Date.now() - Date.parse(report.flow.nextRunAt) > 10 * 60_000 ? (
                      <span className="font-semibold text-amber-600 dark:text-amber-400">
                        Overdue: was due {formatDue(report.flow.nextRunAt)} but has not been sent, so the scheduler
                        is probably not running for this environment.{" "}
                      </span>
                    ) : report.flow.nextRunAt ? (
                      `Next send ${formatDue(report.flow.nextRunAt)}. `
                    ) : (
                      ""
                    )}
                    Each person gets up to {report.flow.emailsPerPerson}{" "}
                    {report.flow.emailsPerPerson === 1 ? "email" : "emails"}; follow-ups stop when someone replies.
                  </>
                ) : (
                  <>
                    <strong className="font-semibold">Everything has been sent.</strong> Nothing is waiting in the queue.
                  </>
                )}
              </p>
              <Link
                href={`/scheduled/${encodeURIComponent(report.flow.sequenceId)}`}
                className="shrink-0 text-[12.5px] font-semibold text-[var(--color-copper)] hover:underline"
              >
                {titleCase("Manage in Scheduled")}
              </Link>
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
              <p className="text-[11.5px] font-semibold uppercase tracking-wide text-[var(--color-text-faint)]">
                {titleCase(report.flow ? "People sent" : "Sent")}
              </p>
              <p className="mt-1 font-display text-[26px] font-bold leading-none text-[var(--color-text)]">{report.sent}</p>
              <div className="mt-3 h-1.5 w-full rounded-full bg-[var(--color-surface-offset)]" />
            </div>
            {METRICS.map(({ key, label, barClass }) => {
              const count = report[key];
              const pct = report.sent > 0 ? Math.round((count / report.sent) * 100) : 0;
              return (
                <div key={key} className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
                  <p className="text-[11.5px] font-semibold uppercase tracking-wide text-[var(--color-text-faint)]">
                    {titleCase(label)}
                  </p>
                  <p className="mt-1 font-display text-[26px] font-bold leading-none text-[var(--color-text)]">
                    {count}
                    <span className="ml-1.5 text-[13px] font-medium text-[var(--color-text-muted)]">{pct}%</span>
                  </p>
                  <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[var(--color-surface-offset)]">
                    <div className={`h-full rounded-full ${barClass}`} style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {FILTERS.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setFilter(f.key)}
                    className={`rounded-full border px-3 py-1 text-[12px] font-semibold transition-colors ${
                      filter === f.key
                        ? "border-[var(--color-copper)] bg-[var(--color-copper)]/10 text-[var(--color-copper)]"
                        : "border-[var(--color-border)] text-[var(--color-text-muted)] hover:bg-[var(--color-surface-offset)]"
                    }`}
                  >
                    {titleCase(f.label)}
                  </button>
                ))}
              </div>
              <div className="relative w-full max-w-xs sm:w-64">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--color-copper)]"
                  strokeWidth={2}
                />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={titleCase("Search recipients")}
                  className="h-10 w-full rounded-xl pl-9 pr-4 text-[13px] outline-none search-field"
                />
              </div>
            </div>
            <div className="overflow-x-auto rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)]">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-b border-[var(--color-border)] bg-[var(--color-surface-offset)] text-left text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-faint)]">
                    <th className="px-5 py-2.5">{titleCase("Recipient")}</th>
                    {report.flow ? <th className="px-3 py-2.5">{titleCase("Progress")}</th> : null}
                    <th className="px-3 py-2.5 text-center">{titleCase("Opened")}</th>
                    <th className="px-3 py-2.5 text-center">{titleCase("Responded")}</th>
                    <th className="px-5 py-2.5 text-center">{titleCase("Bounced")}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRecipients.length === 0 ? (
                    <tr>
                      <td colSpan={report.flow ? 5 : 4} className="px-3 py-8 text-center text-[12.5px] text-[var(--color-text-muted)]">
                        {titleCase("No recipients match.")}
                      </td>
                    </tr>
                  ) : (
                    paged.rows.map((r) => (
                      <tr key={r.email} className="border-b border-[var(--color-border)] transition-colors last:border-0 hover:bg-[var(--color-surface-offset)]">
                        <td className="min-w-0 px-5 py-3">
                          <span className="block truncate text-[var(--color-text)]">{r.email}</span>
                          <span className="block text-[11px] text-[var(--color-text-faint)]">
                            {r.sentAt ? formatDate(r.sentAt) : titleCase("Queued")}
                          </span>
                        </td>
                        {report.flow ? (
                          <td className="px-3 py-3 text-[12px] text-[var(--color-text-muted)]">
                            {progressLabel(r, report.flow.emailsPerPerson)}
                          </td>
                        ) : null}
                        <td className="px-3 py-3 text-center" title={r.openedAt ? formatDate(r.openedAt) : undefined}>
                          <span className="inline-flex"><StatusIcon on={r.opened} /></span>
                        </td>
                        <td className="px-3 py-3 text-center">
                          <span className="inline-flex"><StatusIcon on={r.replied} /></span>
                        </td>
                        <td className="px-5 py-3 text-center">
                          <span className="inline-flex"><StatusIcon on={r.bounced} danger /></span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <ListPager total={filteredRecipients.length} page={paged.page} pages={paged.pages} start={paged.start} shown={paged.rows.length} onPage={setPageNo} />
          </div>

          <p className="text-[12px] text-[var(--color-text-faint)]">
            {titleCase(
              "Responded and Bounced are checked against Gmail each time you open this campaign — use Refresh to check again without leaving the page."
            )}
          </p>
        </>
      ) : null}
    </div>
  );
}
