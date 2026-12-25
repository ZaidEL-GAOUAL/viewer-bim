-- Entreprises, équipes, invitations. Une entreprise est une `organisations` de la migration du suivi de chantier, complétée ; toutes
-- les règles d'accès existantes continuent d'appeler `private.project_role`, qui connaît maintenant trois chemins :
--   l'adhésion directe au projet, l'équipe, et l'entreprise (propriétaire ou administrateur : administrateur de tous ses projets).
-- Le rôle le plus fort l'emporte. Une entreprise suspendue ne donne plus aucun rôle.

-- ------------------------------------------------------------------ colonnes

alter table public.organisations
  add column kind text not null default 'company' check (kind in ('personal', 'company')),
  add column type text check (length(type) between 1 and 40),
  add column modules_off text[] not null default '{}',
  add column ai_enabled boolean not null default false,
  -- Un membre simple peut-il créer un projet ?
  add column member_projects boolean not null default true,
  -- `_limit` : choisie par l'entreprise ; `_max` : fixée par l'administrateur du serveur, null = le réglage du serveur. La limite en
  -- vigueur est la plus petite des deux (server/src/limits.ts) : une limite trop haute écrite ici ne donne donc rien de plus.
  add column tokens_limit bigint check (tokens_limit >= 0),
  add column storage_limit bigint check (storage_limit >= 0),
  add column tokens_max bigint check (tokens_max >= 0),
  add column storage_max bigint check (storage_max >= 0),
  add column suspended_at timestamptz;

alter table public.projects
  add column modules_off text[] not null default '{}',
  add column token_limit bigint check (token_limit >= 0),
  add column storage_limit bigint check (storage_limit >= 0),
  add column created_by uuid references public.profiles (id) on delete set null,
  -- Cible des clés composées ci-dessous : une équipe ou une invitation ne peut pas désigner le projet d'une autre entreprise.
  add constraint projects_id_organisation unique (id, organisation_id);
create index projects_created_by on public.projects (created_by);

alter table public.profiles
  add column metier text check (length(metier) <= 40),
  add column revealed text[] not null default '{}';

-- ------------------------------------------------------------------ tables

create table public.organisation_members (
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'member')),
  -- Le métier proposé par l'entreprise ; celui que la personne choisit elle-même est dans `profiles.metier` et passe avant.
  profile text check (length(profile) <= 40),
  token_limit bigint check (token_limit >= 0),
  storage_limit bigint check (storage_limit >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organisation_id, user_id)
);
create index organisation_members_user on public.organisation_members (user_id);

create table public.teams (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  name text not null check (length(name) between 1 and 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organisation_id)
);
create unique index teams_name on public.teams (organisation_id, lower(name));

-- Les clés composées font le travail d'une règle : seul un membre de l'entreprise entre dans une équipe (et en sort en la
-- quittant), et une équipe ne reçoit que des projets de son entreprise.
create table public.team_members (
  team_id uuid not null,
  organisation_id uuid not null,
  user_id uuid not null,
  primary key (team_id, user_id),
  foreign key (team_id, organisation_id) references public.teams (id, organisation_id) on delete cascade,
  foreign key (organisation_id, user_id) references public.organisation_members (organisation_id, user_id) on delete cascade
);
create index team_members_user on public.team_members (organisation_id, user_id);

create table public.team_projects (
  team_id uuid not null,
  organisation_id uuid not null,
  project_id uuid not null,
  role text not null check (role in ('admin', 'editor', 'guest')),
  primary key (team_id, project_id),
  foreign key (team_id, organisation_id) references public.teams (id, organisation_id) on delete cascade,
  foreign key (project_id, organisation_id) references public.projects (id, organisation_id) on delete cascade
);
create index team_projects_project on public.team_projects (project_id, organisation_id);

-- Une invitation acceptée ou retirée est supprimée : un lien déjà servi et un lien inventé ont la même réponse.
create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  email text not null check (email = lower(email) and email ~ '^[^@\s]+@[^@\s]+$' and length(email) <= 320),
  role text check (role in ('owner', 'admin', 'member')),
  profile text check (length(profile) <= 40),
  team_id uuid,
  project_id uuid,
  project_role text check (project_role in ('admin', 'editor', 'guest')),
  -- Le compte de qui invite disparaît : ses invitations aussi.
  created_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null,
  check (role is not null or project_id is not null),
  check ((project_id is null) = (project_role is null)),
  check (team_id is null or role is not null),
  foreign key (team_id, organisation_id) references public.teams (id, organisation_id) on delete cascade,
  foreign key (project_id, organisation_id) references public.projects (id, organisation_id) on delete cascade
);
create index invitations_organisation on public.invitations (organisation_id);
create index invitations_email on public.invitations (email);
create index invitations_team on public.invitations (team_id, organisation_id);
create index invitations_project on public.invitations (project_id, organisation_id);
create index invitations_created_by on public.invitations (created_by);

do $$
declare t text;
begin
  foreach t in array array['organisation_members', 'teams', 'invitations'] loop
    execute format('create trigger z_stamp before insert or update on public.%I for each row execute function private.stamp()', t);
  end loop;
end
$$;

-- ------------------------------------------------------------------ qui est l'appelant (security definer, comme les fonctions du
-- suivi de chantier : aucune ne prend d'utilisateur en paramètre, elles ne répondent que pour l'appelant)

-- Le rôle de l'appelant dans cette entreprise ; null s'il n'en est pas membre, ou si elle est suspendue.
create function private.company_role(p_company uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select m.role
  from public.organisation_members m join public.organisations o on o.id = m.organisation_id
  where m.organisation_id = p_company and m.user_id = auth.uid() and o.suspended_at is null and private.my_email() is not null
$$;

create function private.company_admin(p_company uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select coalesce(private.company_role(p_company) in ('owner', 'admin'), false) $$;

create or replace function private.project_role(p_project uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select r.role
  from (
    select m.role from public.memberships m where m.project_id = p_project and m.email = private.my_email()
    union all
    select tp.role from public.team_projects tp join public.team_members tm on tm.team_id = tp.team_id
    where tp.project_id = p_project and tm.user_id = auth.uid()
    union all
    select 'admin' from public.projects p join public.organisation_members om on om.organisation_id = p.organisation_id
    where p.id = p_project and om.user_id = auth.uid() and om.role in ('owner', 'admin')
  ) r
  where private.my_email() is not null
    and not exists (select 1 from public.projects p join public.organisations o on o.id = p.organisation_id where p.id = p_project and o.suspended_at is not null)
  order by array_position(array['admin', 'editor', 'guest'], r.role)
  limit 1
$$;

-- Ce qu'un invité voit : ce qui est attribué à son e-mail, à l'entreprise notée sur son adhésion, ou, s'il vient par une équipe, à
-- l'entreprise dont il est membre. `profiles.company`, que chacun écrit librement, ne compte pas.
create or replace function private.sees_topic(p_project uuid, p_assigned text) returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_role text := private.project_role(p_project);
  v_assigned text := lower(p_assigned);
begin
  if v_role is null then return false; end if;
  if v_role in ('admin', 'editor') then return true; end if;
  if v_assigned is null or v_assigned = '' then return false; end if;
  return v_assigned = private.my_email()
    or exists (select 1 from public.memberships m where m.project_id = p_project and m.email = private.my_email() and lower(m.company) = v_assigned)
    or exists (
      select 1 from public.projects p
      join public.organisation_members om on om.organisation_id = p.organisation_id and om.user_id = auth.uid()
      join public.organisations o on o.id = p.organisation_id
      where p.id = p_project and lower(o.name) = v_assigned);
end
$$;

create function private.can_create_project(p_company uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select private.company_role(o.id) in ('owner', 'admin') or (private.company_role(o.id) = 'member' and o.member_projects)
    from public.organisations o where o.id = p_company), false)
$$;

-- Le créateur voit son projet avant que son adhésion soit écrite (voir la migration du suivi de chantier) : quiconque peut créer un
-- projet dans l'entreprise, tant que le projet n'a aucun membre. La politique de lecture demande en plus d'en être l'auteur.
create or replace function private.creating_project(p_project uuid, p_organisation uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select private.can_create_project(p_organisation) and not exists (select 1 from public.memberships m where m.project_id = p_project)
$$;

-- La même chose pour une entreprise, avant que son propriétaire soit écrit.
create function private.creating_company(p_company uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select not exists (select 1 from public.organisation_members m where m.organisation_id = p_company) $$;

create function private.company_kind(p_company uuid) returns text
language sql stable security definer set search_path = ''
as $$ select o.kind from public.organisations o where o.id = p_company and private.company_role(o.id) is not null $$;

-- Ce module est-il fermé pour ce projet, par l'entreprise ou par le projet ? Null si l'appelant ne voit pas le projet.
create function private.module_off(p_project uuid, p_module text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_module = any (o.modules_off) or p_module = any (p.modules_off)
  from public.projects p join public.organisations o on o.id = p.organisation_id
  where p.id = p_project and private.project_role(p.id) is not null
$$;

-- Les personnes d'une entreprise, pour ses membres. La dernière visite et les limites de chacun : administrateurs seulement.
create function private.company_people(p_company uuid)
returns table (user_id uuid, email text, display_name text, role text, profile text, teams uuid[], joined_at timestamptz, last_seen_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select m.user_id, u.email, p.display_name, m.role, coalesce(m.profile, p.metier),
    array(select tm.team_id from public.team_members tm where tm.organisation_id = m.organisation_id and tm.user_id = m.user_id order by 1),
    m.created_at, case when private.company_admin(p_company) then u.last_seen_at end
  from public.organisation_members m
  join public.profiles p on p.id = m.user_id
  join auth.users u on u.id = m.user_id
  where m.organisation_id = p_company and private.company_role(p_company) is not null
  order by array_position(array['owner', 'admin', 'member'], m.role), lower(p.display_name), u.email
$$;

-- Les personnes qui ont accès à un projet, une ligne par personne : son rôle le plus fort et d'où il vient (à rôle égal, l'adhésion
-- directe, la seule qui se change depuis le projet). Un invité ne voit que lui-même.
-- `id` : l'adhésion directe, ou la personne quand l'accès vient d'une équipe ou de l'entreprise.
create function private.project_people(p_project uuid)
returns table (id uuid, email text, display_name text, role text, company text, pending boolean, via text)
language sql stable security definer set search_path = ''
as $$
  with found as (
    select m.id, m.email, p.display_name, m.role, m.company, u.id is null as pending, 'direct' as via, 1 as rank
    from public.memberships m
    left join auth.users u on u.email = m.email and u.email_confirmed_at is not null
    left join public.profiles p on p.id = u.id
    where m.project_id = p_project
    union all
    select u.id, u.email, p.display_name, tp.role, o.name, false, 'team', 2
    from public.team_projects tp
    join public.team_members tm on tm.team_id = tp.team_id
    join public.organisations o on o.id = tp.organisation_id
    join auth.users u on u.id = tm.user_id
    join public.profiles p on p.id = u.id
    where tp.project_id = p_project
    union all
    select u.id, u.email, p.display_name, 'admin', o.name, false, 'company', 3
    from public.projects pr
    join public.organisations o on o.id = pr.organisation_id
    join public.organisation_members om on om.organisation_id = o.id and om.role in ('owner', 'admin')
    join auth.users u on u.id = om.user_id
    join public.profiles p on p.id = u.id
    where pr.id = p_project
  )
  select distinct on (f.email) f.id, f.email, f.display_name, f.role, f.company, f.pending, f.via
  from found f
  where private.project_role(p_project) in ('admin', 'editor') or (private.project_role(p_project) = 'guest' and f.email = private.my_email())
  order by f.email, array_position(array['admin', 'editor', 'guest'], f.role), f.rank
$$;

do $$
declare f text;
begin
  foreach f in array array['company_role(uuid)', 'company_admin(uuid)', 'can_create_project(uuid)', 'creating_company(uuid)', 'company_kind(uuid)',
    'module_off(uuid, text)', 'company_people(uuid)', 'project_people(uuid)'] loop
    execute format('revoke all on function private.%s from public, anon', f);
    execute format('grant execute on function private.%s to authenticated', f);
  end loop;
end
$$;

-- ------------------------------------------------------------------ déclencheurs

-- À l'inscription : le profil et l'espace personnel (la même fonction qu'avant, qui dit maintenant de quelle sorte il est).
create or replace function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, left(coalesce(new.raw_user_meta_data ->> 'display_name', ''), 120))
  on conflict (id) do nothing;
  insert into public.organisations (id, name, kind, created_by) values (gen_random_uuid(), 'Personnel', 'personal', new.id);
  return new;
end
$$;

-- Une seule entreprise par personne, sauf pour l'administrateur du serveur : chaque entreprise a ses propres limites, en créer
-- d'autres serait une façon de les contourner. Celle qu'on a créée puis cédée compte encore. Un verrou par personne sérialise deux
-- créations simultanées.
create function private.one_company() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.kind <> 'company' or auth.uid() is null then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended('company:' || auth.uid()::text, 0));
  if not exists (select 1 from auth.users u where u.id = auth.uid() and u.instance_admin)
    and exists (
      select 1 from public.organisations o
      -- Le même envoi deux fois n'est pas une deuxième entreprise.
      where o.kind = 'company' and o.id <> new.id
        and (o.created_by = auth.uid() or exists (select 1 from public.organisation_members m where m.organisation_id = o.id and m.user_id = auth.uid() and m.role = 'owner')))
  then
    raise exception 'Vous avez déjà une entreprise sur ce serveur. Pour en créer une autre, demandez à l’administrateur du serveur.' using errcode = '42501';
  end if;
  return new;
end
$$;
create trigger a_one_company before insert on public.organisations for each row execute function private.one_company();

-- Qui crée une entreprise en est le propriétaire.
create function private.add_owner() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.created_by is not null then
    insert into public.organisation_members (organisation_id, user_id, role) values (new.id, new.created_by, 'owner');
  end if;
  return null;
end
$$;
create trigger add_owner after insert on public.organisations for each row execute function private.add_owner();

-- Une entreprise garde toujours un propriétaire ; un espace personnel n'a qu'une personne. Le verrou sur l'entreprise sérialise deux
-- propriétaires qui se retirent l'un l'autre au même moment. L'entreprise en cours de suppression n'est plus là : rien à garder.
create function private.keep_owner() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare v_kind text;
begin
  if tg_op = 'INSERT' then
    select o.kind into v_kind from public.organisations o where o.id = new.organisation_id for no key update;
    if v_kind = 'personal' and exists (select 1 from public.organisation_members m where m.organisation_id = new.organisation_id and m.user_id <> new.user_id) then
      raise exception 'Un espace personnel n’a qu’un membre : créez une entreprise pour travailler à plusieurs.' using errcode = 'P0001';
    end if;
    return new;
  end if;
  if old.role = 'owner' and (tg_op = 'DELETE' or new.role <> 'owner') then
    select o.kind into v_kind from public.organisations o where o.id = old.organisation_id for no key update;
    -- L'espace personnel part avec le compte (server/migrations/130_depart.sql) ; personne d'autre ne peut le retirer.
    if found and not (tg_op = 'DELETE' and v_kind = 'personal')
      and not exists (select 1 from public.organisation_members m where m.organisation_id = old.organisation_id and m.role = 'owner' and m.user_id <> old.user_id)
    then
      raise exception 'Une entreprise garde toujours un propriétaire : nommez-en d’abord un autre.' using errcode = 'P0001';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end
$$;
create trigger a_keep_owner before insert or update or delete on public.organisation_members for each row execute function private.keep_owner();

-- Une personne qui quitte l'entreprise perd ses accès directs aux projets de l'entreprise, qui restent à l'entreprise ; les invitations
-- qu'elle a faites ne valent plus. Une personne qui perd un rôle perd les invitations que ce rôle permettait.
create function private.member_gone() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    delete from public.memberships m using public.projects p, auth.users u
    where p.id = m.project_id and p.organisation_id = old.organisation_id and u.id = old.user_id and m.email = u.email;
    delete from public.invitations i where i.organisation_id = old.organisation_id and i.created_by = old.user_id;
  elsif new.role <> old.role then
    delete from public.invitations i
    where i.organisation_id = old.organisation_id and i.created_by = old.user_id and (new.role = 'member' or (new.role = 'admin' and i.role = 'owner'));
  end if;
  return null;
end
$$;
create trigger member_gone after update or delete on public.organisation_members for each row execute function private.member_gone();

-- Les limites d'un projet sont l'affaire de l'entreprise, pas de l'administrateur du projet.
create function private.project_limits_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is not null and not private.company_admin(old.organisation_id)
    and (new.token_limit is distinct from old.token_limit or new.storage_limit is distinct from old.storage_limit)
  then
    raise exception 'Seul un administrateur de l’entreprise change les limites d’un projet.' using errcode = '42501';
  end if;
  return new;
end
$$;
create trigger a_limits before update on public.projects for each row execute function private.project_limits_guard();

do $$
declare f text;
begin
  foreach f in array array['one_company()', 'add_owner()', 'keep_owner()', 'member_gone()', 'project_limits_guard()'] loop
    execute format('revoke all on function private.%s from public, anon, authenticated', f);
  end loop;
end
$$;

-- ------------------------------------------------------------------ droits (colonne par colonne : sans cela, une création pourrait
-- choisir ses propres limites)

revoke insert on public.organisations, public.projects from authenticated;
grant insert (id, name, type, modules_off, created_by, created_at, updated_at) on public.organisations to authenticated;
grant update (type, modules_off, ai_enabled, member_projects, tokens_limit, storage_limit) on public.organisations to authenticated;
grant insert (id, organisation_id, name, lists, created_at, updated_at, deleted_at) on public.projects to authenticated;
grant update (modules_off, token_limit, storage_limit) on public.projects to authenticated;
grant update (metier, revealed) on public.profiles to authenticated;

revoke all on public.organisation_members, public.teams, public.team_members, public.team_projects, public.invitations from public, anon, authenticated;
grant select, delete on public.organisation_members to authenticated;
grant update (role, profile, token_limit, storage_limit) on public.organisation_members to authenticated;
grant select, delete on public.teams to authenticated;
grant insert (organisation_id, name), update (name) on public.teams to authenticated;
grant select, insert, delete on public.team_members to authenticated;
grant select, insert, delete on public.team_projects to authenticated;
-- L'empreinte du lien n'est lisible par personne.
grant select (id, organisation_id, email, role, profile, team_id, project_id, project_role, created_by, created_at, expires_at) on public.invitations to authenticated;
grant insert (organisation_id, token_hash, email, role, profile, team_id, project_id, project_role, expires_at) on public.invitations to authenticated;
grant delete on public.invitations to authenticated;

-- ------------------------------------------------------------------ politiques

alter table public.organisation_members enable row level security;
alter table public.teams enable row level security;
alter table public.team_members enable row level security;
alter table public.team_projects enable row level security;
alter table public.invitations enable row level security;

-- L'auteur d'une entreprise n'a plus de droit particulier : ce sont ses membres et leurs rôles qui comptent.
drop policy "organisation : créée ou d'un de mes projets" on public.organisations;
create policy "entreprise : la mienne ou celle d'un de mes projets" on public.organisations for select to authenticated
  using (
    exists (select 1 from public.organisation_members m where m.organisation_id = organisations.id and m.user_id = (select auth.uid()))
    or exists (select 1 from public.projects p where p.organisation_id = organisations.id)
    or (created_by = (select auth.uid()) and private.creating_company(id)));
drop policy "organisation : créer la sienne" on public.organisations;
create policy "entreprise : créer la sienne" on public.organisations for insert to authenticated
  with check (created_by = (select auth.uid()) and kind = 'company' and (select private.my_email()) is not null);
drop policy "organisation : renommer la sienne" on public.organisations;
create policy "entreprise : réglée par ses administrateurs" on public.organisations for update to authenticated
  using (private.company_admin(id)) with check (private.company_admin(id));

drop policy "projet : membre" on public.projects;
create policy "projet : qui y a un rôle" on public.projects for select to authenticated
  using (private.project_role(id) is not null or (created_by = (select auth.uid()) and private.creating_project(id, organisation_id)));
drop policy "projet : créer dans mon organisation" on public.projects;
create policy "projet : créer dans mon entreprise" on public.projects for insert to authenticated
  with check (private.can_create_project(organisation_id));

create policy "membre : moi, ou les collègues" on public.organisation_members for select to authenticated
  using (user_id = (select auth.uid()) or private.company_role(organisation_id) is not null);
-- Un administrateur ne touche pas à un propriétaire et n'en nomme pas.
create policy "membre : changé par un administrateur" on public.organisation_members for update to authenticated
  using (private.company_role(organisation_id) = 'owner' or (private.company_role(organisation_id) = 'admin' and role <> 'owner'))
  with check (private.company_role(organisation_id) = 'owner' or (private.company_role(organisation_id) = 'admin' and role <> 'owner'));
create policy "membre : retiré par un administrateur, ou de lui-même" on public.organisation_members for delete to authenticated
  using (private.company_kind(organisation_id) = 'company'
    and (user_id = (select auth.uid()) or private.company_role(organisation_id) = 'owner' or (private.company_role(organisation_id) = 'admin' and role <> 'owner')));

create policy "équipe : lue par l'entreprise" on public.teams for select to authenticated using (private.company_role(organisation_id) is not null);
create policy "équipe : créée par un administrateur" on public.teams for insert to authenticated with check (private.company_admin(organisation_id));
create policy "équipe : renommée par un administrateur" on public.teams for update to authenticated
  using (private.company_admin(organisation_id)) with check (private.company_admin(organisation_id));
create policy "équipe : supprimée par un administrateur" on public.teams for delete to authenticated using (private.company_admin(organisation_id));

create policy "équipe, membres : lus par l'entreprise" on public.team_members for select to authenticated using (private.company_role(organisation_id) is not null);
create policy "équipe, membres : ajoutés par un administrateur" on public.team_members for insert to authenticated with check (private.company_admin(organisation_id));
create policy "équipe, membres : retirés par un administrateur" on public.team_members for delete to authenticated using (private.company_admin(organisation_id));

-- Un membre simple ne lit que les projets d'équipe où il a lui-même un rôle : le nom des autres ne lui est pas montré.
create policy "équipe, projets : lus par qui voit le projet" on public.team_projects for select to authenticated using (private.project_role(project_id) is not null);
create policy "équipe, projets : ajoutés par un administrateur" on public.team_projects for insert to authenticated with check (private.company_admin(organisation_id));
create policy "équipe, projets : retirés par un administrateur" on public.team_projects for delete to authenticated using (private.company_admin(organisation_id));

create policy "invitation : lue par un administrateur" on public.invitations for select to authenticated using (private.company_admin(organisation_id));
-- Seul un propriétaire invite un propriétaire ; un espace personnel n'invite que dans un projet.
create policy "invitation : faite par un administrateur" on public.invitations for insert to authenticated
  with check (private.company_admin(organisation_id) and created_by = (select auth.uid())
    and (role is distinct from 'owner' or private.company_role(organisation_id) = 'owner')
    and (role is null or private.company_kind(organisation_id) = 'company'));
create policy "invitation : retirée par un administrateur" on public.invitations for delete to authenticated using (private.company_admin(organisation_id));
