-- Team invites: an admin invites an email address to join the team (and the common mailbox).
-- The invite is accepted when that address signs in with Google (app/auth/callback/exchange →
-- lib/team-invites.ts): the person joins the admin's team as staff, with the access the invite
-- carries to the common mailbox. Google verifies the address, so no token is needed.
--
-- Service role only: the Team page reads and writes it through /api/admin/team-invites, which checks
-- the caller is an admin. No policies are added on purpose.
--
-- Undo with supabase/rollbacks/0105_team_invites.down.sql.

create table if not exists public.team_invites (
  id               uuid primary key default gen_random_uuid(),
  org_owner_id     uuid not null references auth.users (id) on delete cascade,
  -- Always lower-case.
  email            text not null,
  invited_by       uuid references auth.users (id) on delete set null,
  -- Access to the common mailbox the person gets on joining (see user_mailbox_permissions, 0084).
  access_level     text not null default 'full' check (access_level in ('none', 'view', 'reply', 'full')),
  created_at       timestamptz not null default now(),
  expires_at       timestamptz not null default (now() + interval '24 hours'),
  accepted_at      timestamptz,
  accepted_user_id uuid references auth.users (id) on delete set null
);

create unique index if not exists team_invites_org_email_idx on public.team_invites (org_owner_id, email);
create index if not exists team_invites_email_idx on public.team_invites (email) where accepted_at is null;

alter table public.team_invites enable row level security;

comment on table public.team_invites is
  'Pending and accepted invitations to join a team. Accepted when the invited address signs in with Google. Service role only.';
