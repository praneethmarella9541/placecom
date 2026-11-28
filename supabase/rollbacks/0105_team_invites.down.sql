-- Undo 0105. Drops the invitations only; nobody who already joined is removed.
drop table if exists public.team_invites;
