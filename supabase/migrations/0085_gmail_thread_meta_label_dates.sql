-- Important, Starred and Sent now date a conversation the way Gmail does
-- (lib/gmail-inbox.ts): by its last message carrying that label, so in
-- Important a reply you sent (which isn't itself important) doesn't move the
-- conversation to the top. Same idea as inbox_date (0084) for the Inbox.
--
-- label_dates maps label id -> arrival time, e.g. {"IMPORTANT": "...", "SENT": "..."};
-- a label is absent when no message in the thread carries it. It is NULL on rows
-- written before this change, and the app treats those as a miss and refetches
-- them once. Until this is applied the app keeps using the store without it.

alter table public.gmail_thread_meta
  add column if not exists label_dates jsonb;
