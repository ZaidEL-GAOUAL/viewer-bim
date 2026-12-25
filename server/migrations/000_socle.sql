-- Ce que Supabase fournit d'habitude, et que supabase/migrations/ suppose présent : les rôles, le schéma `auth` (comptes et
-- identité de l'appelant) et le schéma `storage` (la liste des fichiers déposés). Avec ce socle, les mêmes migrations et les mêmes
-- règles d'accès servent ici et sur Supabase, sans copie.

-- Les rôles appartiennent au serveur PostgreSQL entier, pas à la base : une autre base a pu les créer, au même moment peut-être.
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated', 'supabase_auth_admin'] loop
    if not exists (select 1 from pg_catalog.pg_roles where rolname = r) then
      begin
        execute format('create role %I nologin noinherit', r);
      exception when duplicate_object or unique_violation then null;
      end;
    end if;
  end loop;
end
$$;

create schema auth;
create schema storage;
grant usage on schema public, auth, storage to anon, authenticated;

-- Aucun droit n'est donné sur les tables d'`auth` : seule la connexion du serveur les lit.
create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(email)),
  encrypted_password text,
  -- Null : adresse pas encore confirmée. Tant qu'elle l'est, le compte n'ouvre rien (voir `private.my_email`).
  email_confirmed_at timestamptz,
  aud text not null default 'authenticated',
  role text not null default 'authenticated',
  raw_user_meta_data jsonb not null default '{}',
  created_at timestamptz not null default now()
);

-- L'appelant : le serveur pose `request.jwt.claims` au début de chaque transaction (server/src/db.ts, `asUser`).
create function auth.uid() returns uuid
language sql stable
as $$ select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;

create table storage.buckets (
  id text primary key,
  name text not null,
  public boolean not null default false,
  file_size_limit bigint,
  allowed_mime_types text[]
);
create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text not null references storage.buckets (id),
  name text not null,
  size bigint,
  created_at timestamptz not null default now(),
  unique (bucket_id, name)
);
alter table storage.objects enable row level security;
grant select, insert, delete on storage.objects to authenticated;
