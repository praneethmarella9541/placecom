import { NextResponse, after } from "next/server";
import { secretsMatch } from "@/lib/timing-safe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const BUDGET_MS = 240_000;

/**
 * Counts emails sent straight from Gmail, for analytics. Call it once an hour:
 *
 *   curl -H "Authorization: Bearer $CRON_SECRET" https://<app>/api/cron/gmail-sent
 *
 * Like the sequence tick it answers at once ({ started: true }) and works on in the
 * background, because cron-job.org hangs up after 30 seconds. `?wait=1` runs in the
 * request and answers with the summary, for testing by hand. See
 * docs/gmail-sent-cron-setup.md.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  // Fail closed: a missing secret must never mean "open to the world".
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  if (!secretsMatch(request.headers.get("authorization") ?? "", `Bearer ${secret}`)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { runGmailSentSync } = await import("@/lib/gmail-sent-sync");

  if (new URL(request.url).searchParams.get("wait") === "1") {
    try {
      return NextResponse.json({ ok: true, ...(await runGmailSentSync(BUDGET_MS)) });
    } catch (e) {
      console.error("[cron/gmail-sent] failed", e);
      return NextResponse.json({ ok: false, error: "Gmail count failed. See the server log." }, { status: 500 });
    }
  }

  after(async () => {
    try {
      console.log("[cron/gmail-sent]", JSON.stringify(await runGmailSentSync(BUDGET_MS)));
    } catch (e) {
      console.error("[cron/gmail-sent] background run failed", e);
    }
  });
  return NextResponse.json({ ok: true, started: true });
}
