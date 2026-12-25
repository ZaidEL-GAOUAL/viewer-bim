-- Les comptes du serveur : administrateur du serveur, suspension, sessions, liens à usage unique, tentatives.
-- Tout est dans `auth`, où les personnes connectées n'ont aucun droit : seule la connexion du serveur lit et écrit ici.

alter table auth.users
  add column instance_admin boolean not null default false,
  add column suspended_at timestamptz,
  add column last_seen_at timestamptz;

-- Le jeton lui-même n'est jamais gardé, seulement son empreinte SHA-256 : une copie de la base n'ouvre aucune session.
create table auth.sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index sessions_user on auth.sessions (user_id);
create index sessions_expires on auth.sessions (expires_at);

-- Les liens à usage unique : première installation, confirmation d'adresse, nouveau mot de passe. `data` d'une confirmation garde ce
-- qui a été saisi avec cette demande (empreinte du mot de passe comprise) : confirmer un lien active le mot de passe de la demande
-- qui l'a envoyé, jamais celui d'une autre demande faite avec la même adresse.
create table auth.tokens (
  token_hash bytea primary key check (octet_length(token_hash) = 32),
  kind text not null check (kind in ('setup', 'confirm', 'reset')),
  user_id uuid references auth.users (id) on delete cascade,
  data jsonb not null default '{}',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  check ((kind = 'setup') = (user_id is null))
);
create index tokens_user on auth.tokens (user_id);
create index tokens_expires on auth.tokens (expires_at);

-- Les tentatives récentes, comptées dans la base pour valoir pour toutes les copies du serveur. `key` : une adresse IP ou
-- l'empreinte d'une adresse e-mail, avec ce qui est tenté.
create table auth.attempts (
  id bigint generated always as identity primary key,
  key text not null,
  at timestamptz not null default now()
);
create index attempts_key on auth.attempts (key, at);
create index attempts_at on auth.attempts (at);

-- L'e-mail confirmé de l'appelant : null aussi pour un compte suspendu. Tous les droits passent par cette fonction, un compte
-- suspendu perd donc tout, même par une session qui aurait survécu.
create or replace function private.my_email() returns text
language sql stable security definer set search_path = ''
as $$
  select lower(u.email) from auth.users u where u.id = auth.uid() and u.email_confirmed_at is not null and u.suspended_at is null
$$;
