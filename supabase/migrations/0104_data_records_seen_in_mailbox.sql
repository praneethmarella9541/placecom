-- Source filter by one named mailbox (Data → People / Companies).
--
-- has_common_source / has_byom_source (0096) only say whether SOME individual mailbox saw a record.
-- To list one mailbox's records by name, this function returns the People (by email address) or
-- Companies (by domain) that a given mailbox saw, from synced_contact_sources (0095). It reads
-- existing data only — no table, column or trigger changes — and is callable by the service role
-- alone: the API decides who may use it. It returns contact records, never any mail.
--
-- Undo with supabase/rollbacks/0104_data_records_seen_in_mailbox.down.sql.

create or replace function public.data_records_seen_in_mailbox(p_org uuid, p_object uuid, p_mailbox uuid)
returns setof public.data_records
language sql
stable
security definer
set search_path = public
as $$
  select r.*
    from public.data_records r
   where r.org_owner_id = p_org
     and r.object_id = p_object
     and r.deleted_at is null
     and exists (
       select 1
         from public.data_record_keys k
         join public.synced_contact_sources s
           on s.org_owner_id = p_org
          and s.mailbox_id = p_mailbox
          and ((k.kind = 'email'  and s.email = k.value)
            or (k.kind = 'domain' and split_part(s.email, '@', 2) = k.value))
        where k.record_id = r.id
          and k.org_owner_id = p_org
     );
$$;

revoke all on function public.data_records_seen_in_mailbox(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.data_records_seen_in_mailbox(uuid, uuid, uuid) to service_role;
