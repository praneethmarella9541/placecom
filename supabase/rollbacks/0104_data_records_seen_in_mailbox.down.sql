-- Undo 0104. Only the function is dropped; no data is touched.
drop function if exists public.data_records_seen_in_mailbox(uuid, uuid, uuid);
