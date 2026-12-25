-- Les profils d'une entreprise : ce que chaque personne a comme outils. L'administrateur les crée et en donne un à chacun ; la personne ne
-- peut pas changer le sien. Trois états par outil : dans la barre (`shown`), disponible (`available`), fermé (ni l'un ni l'autre).
-- Un profil ne fait que restreindre : ce que l'entreprise ou le projet ferme le reste. Sans profil, on a tout ce que l'entreprise permet.

create table public.company_profiles (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  name text not null check (length(name) between 1 and 80),
  -- Des modules de src/platform/modules.ts. Un module ajouté depuis n'est dans aucune des deux listes : fermé, jusqu'à ce qu'on l'ouvre.
  shown text[] not null check ('consulter' = any (shown)),
  available text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (not shown && available),
  -- Cible des clés composées ci-dessous : personne ne reçoit le profil d'une autre entreprise.
  unique (id, organisation_id)
);
create unique index company_profiles_name on public.company_profiles (organisation_id, lower(name));
create trigger z_stamp before insert or update on public.company_profiles for each row execute function private.stamp();

-- Un profil que quelqu'un a ne se supprime pas. Celui d'une invitation périmée, si : elle part avec lui.
alter table public.organisation_members
  add column profile_id uuid,
  add constraint organisation_members_company_profile foreign key (profile_id, organisation_id) references public.company_profiles (id, organisation_id);
create index organisation_members_profile on public.organisation_members (profile_id, organisation_id);
alter table public.invitations
  add column profile_id uuid,
  add constraint invitations_company_profile foreign key (profile_id, organisation_id) references public.company_profiles (id, organisation_id) on delete cascade,
  -- Un invité de projet n'est pas de l'entreprise : il n'a pas de profil.
  add constraint invitations_profile_role check (profile_id is null or role is not null);
create index invitations_profile on public.invitations (profile_id, organisation_id);

-- ------------------------------------------------------------------ les entreprises déjà là : les profils de départ, et à chacun celui
-- qui correspond au métier que l'entreprise lui avait proposé. Celui que la personne avait choisi pour elle-même n'est pas repris : ce
-- n'était qu'un ordre d'affichage. Rien ne se ferme : ce qu'un métier ne montrait pas devient « disponible ».

create temporary table depart (id text, name text, shown text[]) on commit drop;
insert into depart values
  ('bim', 'BIM manager, coordinateur', '{consulter,couleurs,carte,livraison,exigences,maquettes,comparaison,conflits,quantites,planning,chantier,etude,impression,export3d,fichiers,assistant}'),
  ('architecte', 'Architecte', '{consulter,couleurs,carte,livraison,comparaison,impression,etude,export3d,fichiers}'),
  ('ingenieur', 'Ingénieur structure ou fluides', '{consulter,couleurs,livraison,exigences,maquettes,comparaison,conflits,quantites,chantier,impression,export3d,fichiers}'),
  ('travaux', 'Conducteur de travaux, entreprise', '{consulter,chantier,planning,impression,fichiers}'),
  ('economiste', 'Économiste', '{consulter,couleurs,quantites,exigences,comparaison,export3d,fichiers}'),
  ('moa', 'Maître d’ouvrage, AMO', '{consulter,livraison,exigences,chantier,impression,fichiers}'),
  ('exploitant', 'Exploitant, maintenance', '{consulter,couleurs,exigences,quantites,export3d,fichiers}');
insert into public.company_profiles (organisation_id, name, shown, available)
select o.id, d.name, d.shown, array(select m from unnest(b.shown) m where m <> all (d.shown))
from public.organisations o cross join depart d join depart b on b.id = 'bim' where o.kind = 'company';
update public.organisation_members m set profile_id = f.id
from public.company_profiles f join depart d on d.name = f.name where f.organisation_id = m.organisation_id and d.id = m.profile;
update public.invitations i set profile_id = f.id
from public.company_profiles f join depart d on d.name = f.name where f.organisation_id = i.organisation_id and d.id = i.profile and i.role is not null;

alter table public.organisation_members drop column profile;
alter table public.invitations drop column profile;
alter table public.profiles drop column metier;

-- ------------------------------------------------------------------ ce que le profil ferme

-- Le profil de l'appelant dans cette entreprise lui ferme-t-il ce module ? Non pour qui n'en a pas, ou n'est pas de l'entreprise.
create function private.profile_off(p_company uuid, p_module text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_module <> 'consulter' and exists (
    select 1 from public.organisation_members m join public.company_profiles f on f.id = m.profile_id
    where m.organisation_id = p_company and m.user_id = auth.uid() and p_module <> all (f.shown || f.available))
$$;

-- Ce module est-il fermé pour l'appelant dans ce projet, par l'entreprise, par le projet ou par son profil ? Null s'il ne voit pas le projet.
create or replace function private.module_off(p_project uuid, p_module text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_module = any (o.modules_off) or p_module = any (p.modules_off) or private.profile_off(o.id, p_module)
  from public.projects p join public.organisations o on o.id = p.organisation_id
  where p.id = p_project and private.project_role(p.id) is not null
$$;

-- Les personnes d'une entreprise, avec leur profil (la colonne change : la fonction est refaite).
drop function private.company_people(uuid);
create function private.company_people(p_company uuid)
returns table (user_id uuid, email text, display_name text, role text, profile_id uuid, profile_name text, teams uuid[], joined_at timestamptz, last_seen_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select m.user_id, u.email, p.display_name, m.role, f.id, f.name,
    array(select tm.team_id from public.team_members tm where tm.organisation_id = m.organisation_id and tm.user_id = m.user_id order by 1),
    m.created_at, case when private.company_admin(p_company) then u.last_seen_at end
  from public.organisation_members m
  join public.profiles p on p.id = m.user_id
  join auth.users u on u.id = m.user_id
  left join public.company_profiles f on f.id = m.profile_id
  where m.organisation_id = p_company and private.company_role(p_company) is not null
  order by array_position(array['owner', 'admin', 'member'], m.role), lower(p.display_name), u.email
$$;

do $$
declare f text;
begin
  foreach f in array array['profile_off(uuid, text)', 'company_people(uuid)'] loop
    execute format('revoke all on function private.%s from public, anon', f);
    execute format('grant execute on function private.%s to authenticated', f);
  end loop;
end
$$;

-- ------------------------------------------------------------------ droits et politiques

revoke all on public.company_profiles from public, anon, authenticated;
grant select, delete on public.company_profiles to authenticated;
grant insert (organisation_id, name, shown, available), update (name, shown, available) on public.company_profiles to authenticated;
-- Donner un profil suit la règle des rôles (110_entreprises.sql) : un administrateur, et un propriétaire seul pour un propriétaire.
grant update (profile_id) on public.organisation_members to authenticated;
grant select (profile_id), insert (profile_id) on public.invitations to authenticated;

alter table public.company_profiles enable row level security;
create policy "profil : lu par l'entreprise" on public.company_profiles for select to authenticated using (private.company_role(organisation_id) is not null);
create policy "profil : créé par un administrateur" on public.company_profiles for insert to authenticated
  with check (private.company_admin(organisation_id) and private.company_kind(organisation_id) = 'company');
create policy "profil : changé par un administrateur" on public.company_profiles for update to authenticated
  using (private.company_admin(organisation_id)) with check (private.company_admin(organisation_id));
create policy "profil : supprimé par un administrateur" on public.company_profiles for delete to authenticated using (private.company_admin(organisation_id));

-- ------------------------------------------------------------------ activité

create function private.log_profile() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare v_profile public.company_profiles := case when tg_op = 'DELETE' then old else new end;
begin
  -- Les profils de départ d'une entreprise : `company.create` le dit déjà.
  if tg_op = 'INSERT' and exists (select 1 from public.organisations o where o.id = new.organisation_id and o.created_at = now()) then return null; end if;
  if tg_op = 'UPDATE' and (new.name, new.shown, new.available) = (old.name, old.shown, old.available) then return null; end if;
  perform private.log_activity(v_profile.organisation_id, 'profile.change', v_profile.name, jsonb_build_object(
    'change', case tg_op when 'INSERT' then 'create' when 'DELETE' then 'delete' else 'update' end,
    'from', case when tg_op = 'UPDATE' and new.name <> old.name then old.name end,
    'shown', case when tg_op <> 'DELETE' then array_to_string(new.shown, ', ') end,
    'available', case when tg_op <> 'DELETE' then array_to_string(new.available, ', ') end));
  return null;
end
$$;
revoke all on function private.log_profile() from public, anon, authenticated;
create trigger y_activity after insert or update or delete on public.company_profiles for each row execute function private.log_profile();

create or replace function private.log_member() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_member public.organisation_members := case when tg_op = 'DELETE' then old else new end;
  v_email text := private.activity_person((select u.email from auth.users u where u.id = v_member.user_id));
  v_profile text := (select f.name from public.company_profiles f where f.id = v_member.profile_id);
begin
  if tg_op = 'INSERT' then
    -- Le créateur de l'entreprise n'y arrive pas : `company.create` le dit déjà.
    if not exists (select 1 from public.organisations o where o.id = new.organisation_id and o.created_by = new.user_id) then
      perform private.log_activity(new.organisation_id, 'member.join', v_email, jsonb_build_object('role', new.role, 'profile', v_profile));
    end if;
  elsif tg_op = 'DELETE' then
    perform private.log_activity(old.organisation_id, 'member.remove', v_email, jsonb_build_object('role', old.role));
  else
    if new.role <> old.role then
      perform private.log_activity(new.organisation_id, 'member.role', v_email, jsonb_build_object('from', old.role, 'to', new.role));
    end if;
    if new.profile_id is distinct from old.profile_id then
      perform private.log_activity(new.organisation_id, 'member.profile', v_email,
        jsonb_build_object('from', (select f.name from public.company_profiles f where f.id = old.profile_id), 'to', v_profile));
    end if;
    if new.token_limit is distinct from old.token_limit or new.storage_limit is distinct from old.storage_limit then
      perform private.log_activity(new.organisation_id, 'limit.update', v_email, jsonb_build_object('tokens', new.token_limit, 'storage', new.storage_limit));
    end if;
  end if;
  return null;
end
$$;

create or replace function private.log_invitation() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.log_activity(new.organisation_id, 'member.invite', new.email, jsonb_build_object('role', new.role, 'projectRole', new.project_role,
    'profile', (select f.name from public.company_profiles f where f.id = new.profile_id)), new.project_id);
  return null;
end
$$;
