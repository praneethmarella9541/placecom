-- Emails sent straight from Gmail (phone, gmail.com, any other client), counted per
-- connected mailbox so analytics can show them beside the emails sent from Nucleus.
--
-- Counts only: no recipient, subject or content of those emails is stored. Filled
-- by the hourly /api/cron/gmail-sent job (lib/gmail-sent-sync.ts). Service role
-- only: RLS is on with no policies, like google_mailbox_credentials.
--
-- Numbered 0107 because staging_main already uses 0086-0106. Depends on nothing
-- from those.

-- One row per mailbox per UTC day (the day analytics groups by).
create table if not exists public.gmail_sent_daily (
  mailbox_owner_id  uuid not null references auth.users (id) on delete cascade,
  day               date not null,
  -- Emails in that mailbox's Sent that day which Nucleus did not send.
  gmail_sent        integer not null default 0 check (gmail_sent >= 0),
  updated_at        timestamptz not null default now(),
  primary key (mailbox_owner_id, day)
);

-- Delivery-failure notices already read, so each is read and counted once.
create table if not exists public.gmail_bounce_notices (
  mailbox_owner_id  uuid not null references auth.users (id) on delete cascade,
  gmail_message_id  text not null,
  received_at       timestamptz not null,
  -- Addresses that failed on emails sent from Gmail. 0 when the notice was about
  -- an email sent from Nucleus (counted there), or wasn't a failure at all.
  gmail_failed      integer not null default 0 check (gmail_failed >= 0),
  primary key (mailbox_owner_id, gmail_message_id)
);

create index if not exists gmail_bounce_notices_received_idx
  on public.gmail_bounce_notices (mailbox_owner_id, received_at)
  where gmail_failed > 0;

-- How far each mailbox's count has got.
create table if not exists public.gmail_sent_sync (
  mailbox_owner_id    uuid primary key references auth.users (id) on delete cascade,
  gmail_address       text,
  status              text not null default 'ok' check (status in ('ok', 'disconnected', 'error')),
  -- Sent mail is counted up to this moment.
  synced_to           timestamptz,
  -- First run counts history too, newest day first: from backfill_from up to synced_to,
  -- of which backfilled_to onwards is done.
  backfill_from       date,
  backfilled_to       date,
  -- Delivery-failure notices are read up to this moment.
  bounces_checked_to  timestamptz,
  attempted_at        timestamptz,
  updated_at          timestamptz not null default now()
);

alter table public.gmail_sent_daily enable row level security;
alter table public.gmail_bounce_notices enable row level security;
alter table public.gmail_sent_sync enable row level security;

-- "Did Nucleus send this message?" is asked by Gmail message id.
-- email_tracking already has this index (0002).
create index if not exists sequence_sends_gmail_message_id_idx
  on public.sequence_sends (gmail_message_id)
  where gmail_message_id is not null;

comment on table public.gmail_sent_daily is
  'Emails sent directly from Gmail (not through Nucleus) per connected mailbox per UTC day. Counts only. Service role only.';
comment on table public.gmail_bounce_notices is
  'Delivery-failure notices already counted, per mailbox. Service role only.';
comment on table public.gmail_sent_sync is
  'Progress of the hourly Gmail sent count, per mailbox. Service role only.';
