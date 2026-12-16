# Counting emails sent from Gmail

Team Analytics shows emails sent from Nucleus and emails sent straight from Gmail.
The Gmail numbers come from `GET /api/cron/gmail-sent`, which something has to call
once an hour. Until then the page says "Not counted yet".

## Setup

1. Apply `supabase/migrations/0107_gmail_sent_counts.sql`. Do this before the first call.
2. Deploy. `CRON_SECRET` is the same one the sequence scheduler uses.
3. Try it by hand. This waits for the result instead of answering at once:

   ```bash
   curl -H "Authorization: Bearer $CRON_SECRET" \
     "https://www.thenucleus.in/api/cron/gmail-sent?wait=1"
   ```

   `finished` is how many mailboxes are fully up to date. The first run also counts the
   last 90 days, so a busy mailbox may need a few runs (`unfinished`); each carries on
   where the last stopped.
4. On cron-job.org, create a job for `https://www.thenucleus.in/api/cron/gmail-sent`:
   every hour, method GET, header `Authorization: Bearer <CRON_SECRET>`.

## What is counted

- **Sent from Gmail:** messages in the mailbox's Sent (also if deleted since, while they
  are still in Trash) whose Gmail id is not in `email_tracking` or `sequence_sends`.
- **Bounces:** delivery-failure notices. If Nucleus emailed the failed address in the 30
  days before, the bounce belongs to that Nucleus email, and is recorded on it if the
  inbox hadn't already. Otherwise it counts for Gmail, on the day the notice arrived.
- Days are UTC, like the rest of analytics.
- The admin's mailbox is the team's shared one, so its Gmail emails are a line of their
  own and belong to no member. A member's own mailbox counts for that member.

## If numbers stop

The mailbox list on the page says why. The same in SQL:

```sql
select gmail_address, status, synced_to, backfill_from, backfilled_to, bounces_checked_to
from gmail_sent_sync order by attempted_at desc;
```

`disconnected` means Google access is gone: reconnect the account and the next run fills
the gap, up to 90 days back.
