-- Team invites can name the access group (team_groups, 0032) the person joins with, so an admin sets
-- it once when inviting. Applied by lib/team-invites.ts when the invite is accepted.
-- A deleted group just clears it. Undo with supabase/rollbacks/0106_team_invites_group.down.sql.

alter table public.team_invites
  add column if not exists group_id uuid references public.team_groups (id) on delete set null;
