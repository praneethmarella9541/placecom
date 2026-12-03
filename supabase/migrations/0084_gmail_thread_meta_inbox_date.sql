-- Inbox list dates now match Gmail's (lib/gmail-arrival-time.ts, lib/gmail-inbox.ts):
--   * every date is when the message arrived in the mailbox, not Gmail's
--     internalDate, which for bulk senders is the sender's own earlier time;
--   * the Inbox and its category tabs date a conversation by its last message
--     that arrived in the Inbox, so a reply you sent doesn't change it.
--
-- inbox_date holds that second date. It is NULL on rows written before this
-- change, and the app treats those rows as a miss and refetches them once,
-- because their last_date was also computed the old way.

alter table public.gmail_thread_meta
  add column if not exists inbox_date text;
