-- À qui appartient une adresse. Tout accès donné « à une adresse » (adhésion d'un projet, invitation) revient à qui ouvre un compte avec
-- elle : l'ouvrir demande donc une preuve. Un lien que la personne qui invite a pu lire n'en est pas une, elle pourrait l'ouvrir
-- elle-même.

alter table public.invitations
  -- Le lien n'est parti que par e-mail à cette adresse, ou l'administrateur du serveur s'en porte garant. Écrit par le serveur seul.
  add column proven boolean not null default false,
  -- Acceptée sans cette preuve : le compte attend la validation de l'administrateur du serveur, et l'invitation s'applique alors.
  add column accepted_by uuid references auth.users (id) on delete cascade;
create index invitations_accepted_by on public.invitations (accepted_by) where accepted_by is not null;
grant select (accepted_by) on public.invitations to authenticated;

-- N'importe qui peut ajouter une adresse à son projet. Cela ne doit apprendre ni qu'un compte existe à cette adresse, ni le nom de la
-- personne : elle apparaît une fois venue dans le projet, ou si elle est de la même entreprise.
alter table public.memberships add column seen_at timestamptz;

create function private.arrive(p_project uuid) returns void
language sql security definer set search_path = ''
as $$ update public.memberships set seen_at = now() where project_id = p_project and email = private.my_email() and seen_at is null $$;
revoke all on function private.arrive(uuid) from public, anon;
grant execute on function private.arrive(uuid) to authenticated;

create or replace function private.project_people(p_project uuid)
returns table (id uuid, email text, display_name text, role text, company text, pending boolean, via text)
language sql stable security definer set search_path = ''
as $$
  with found as (
    select m.id, m.email, case when k.known then p.display_name end as display_name, m.role, m.company, not k.known as pending, 'direct' as via, 1 as rank
    from public.memberships m
    join public.projects pr on pr.id = m.project_id
    left join auth.users u on u.email = m.email and u.email_confirmed_at is not null
    left join public.profiles p on p.id = u.id
    cross join lateral (
      select u.id is not null and (m.seen_at is not null
        or exists (select 1 from public.organisation_members om where om.organisation_id = pr.organisation_id and om.user_id = u.id)) as known
    ) k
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

-- N'importe qui peut ajouter quelqu'un à son projet : on doit pouvoir en sortir seul. Refusé au dernier administrateur d'un projet que
-- plus aucune entreprise ni aucun espace ne porte (son propriétaire a supprimé son compte).
create function private.may_leave(p_project uuid, p_role text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_role <> 'admin'
    or exists (select 1 from public.projects p join public.organisation_members om on om.organisation_id = p.organisation_id and om.role in ('owner', 'admin') where p.id = p_project)
    or exists (select 1 from public.memberships m join auth.users u on u.email = m.email and u.email_confirmed_at is not null
               where m.project_id = p_project and m.role = 'admin' and m.email <> private.my_email())
$$;
revoke all on function private.may_leave(uuid, text) from public, anon;
grant execute on function private.may_leave(uuid, text) to authenticated;
create policy "adhésion : quittée de soi-même" on public.memberships for delete to authenticated
  using (email = (select private.my_email()) and private.may_leave(project_id, role));
