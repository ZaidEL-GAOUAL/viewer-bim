-- Partir : supprimer une entreprise, supprimer son compte.

-- Tout ce qui est dans l'entreprise part avec elle. Un seul endroit supprime une entreprise.
create function private.remove_company(p_company uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.projects where organisation_id = p_company;
  delete from public.organisations where id = p_company;
end
$$;
revoke all on function private.remove_company(uuid) from public, anon, authenticated;

create function private.delete_company(p_company uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if private.company_role(p_company) is distinct from 'owner' then
    raise exception 'Seul un propriétaire supprime l’entreprise.' using errcode = '42501';
  end if;
  if private.company_kind(p_company) <> 'company' then
    raise exception 'L’espace personnel part avec le compte : il ne se supprime pas seul.' using errcode = 'P0001';
  end if;
  perform private.remove_company(p_company);
end
$$;
revoke all on function private.delete_company(uuid) from public, anon;
grant execute on function private.delete_company(uuid) to authenticated;

-- Supprimer mon compte, ici où les projets appartiennent à une entreprise (la version de la migration du suivi de chantier reste celle
-- de Supabase) :
-- - les projets et les fichiers d'une entreprise lui restent ; seul l'espace personnel est vidé, sauf ses projets partagés avec un
--   autre administrateur, qui restent à lui ;
-- - refusé tant que la personne est seule propriétaire d'une entreprise qui a d'autres membres ;
-- - une entreprise dont elle est le seul membre est supprimée avec le compte, si `p_delete_companies` le confirme ;
-- - son nom devient « Compte supprimé » partout où il est écrit.
drop function public.delete_my_account();
create function public.delete_my_account(p_delete_companies boolean default false) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := private.my_email();
  v_name text;
  v_alone uuid[];
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'Connexion requise.' using errcode = '42501';
  end if;
  if exists (select 1 from auth.users u where u.id = v_uid and u.instance_admin) and not exists (select 1 from auth.users u where u.id <> v_uid and u.instance_admin) then
    raise exception 'Vous êtes le seul administrateur du serveur : votre compte ne peut pas être supprimé.' using errcode = 'P0001';
  end if;

  -- Verrouillées avant d'être comptées : personne n'y entre ni n'en sort pendant la suppression.
  perform 1 from public.organisations o
  where o.id in (select m.organisation_id from public.organisation_members m where m.user_id = v_uid and m.role = 'owner') order by o.id for no key update;

  select o.name into v_name
  from public.organisations o join public.organisation_members m on m.organisation_id = o.id and m.user_id = v_uid and m.role = 'owner'
  where o.kind = 'company'
    and exists (select 1 from public.organisation_members x where x.organisation_id = o.id and x.user_id <> v_uid)
    and not exists (select 1 from public.organisation_members x where x.organisation_id = o.id and x.user_id <> v_uid and x.role = 'owner')
  order by o.name limit 1;
  if found then
    raise exception 'Vous êtes le seul propriétaire de « % » : nommez d’abord un autre propriétaire.', v_name using errcode = 'P0001';
  end if;

  select array_agg(o.id), string_agg('« ' || o.name || ' »', ', ' order by o.name) into v_alone, v_name
  from public.organisations o join public.organisation_members m on m.organisation_id = o.id and m.user_id = v_uid
  where o.kind = 'company' and not exists (select 1 from public.organisation_members x where x.organisation_id = o.id and x.user_id <> v_uid);
  if v_alone is not null and not p_delete_companies then
    raise exception 'Vous êtes le seul membre de % : tous ses projets et fichiers seraient supprimés avec votre compte. Confirmez cette suppression, ou invitez d’abord une autre personne.', v_name using errcode = 'P0001';
  end if;

  -- Un projet personnel partagé doit garder un administrateur. Ceux d'une entreprise en ont toujours un : son propriétaire.
  if exists (
    select 1 from public.projects p
    join public.organisations o on o.id = p.organisation_id and o.kind = 'personal'
    join public.memberships m on m.project_id = p.id and m.email = v_email and m.role = 'admin'
    where p.deleted_at is null
      and exists (select 1 from public.memberships x where x.project_id = p.id and x.email <> v_email)
      and not exists (select 1 from public.memberships x where x.project_id = p.id and x.email <> v_email and x.role = 'admin')
      and not exists (select 1 from public.organisation_members x where x.organisation_id = o.id and x.user_id <> v_uid)
  ) then
    raise exception 'Vous êtes le seul administrateur d’un projet partagé : nommez d’abord un autre administrateur.' using errcode = 'P0001';
  end if;

  -- À partir d'ici, l'activité n'écrit plus son adresse.
  perform set_config('viewer_bim.depart', 'on', true);

  foreach v_id in array coalesce(v_alone, '{}') loop
    perform private.remove_company(v_id);
  end loop;
  delete from public.projects p using public.organisations o, public.organisation_members m
  where o.id = p.organisation_id and o.kind = 'personal' and m.organisation_id = o.id and m.user_id = v_uid
    and (p.deleted_at is not null or not exists (select 1 from public.memberships x where x.project_id = p.id and x.email <> v_email));
  delete from public.organisation_members where user_id = v_uid;
  delete from public.memberships where email = v_email;
  delete from public.invitations where email = v_email;

  update public.topics set creation_author = 'Compte supprimé' where created_by = v_uid;
  -- Avant l'historique, qui dit sous quels noms il a modifié chaque observation.
  update public.topics t set modified_author = 'Compte supprimé'
  where t.modified_author in (select e.actor_name from public.events e where e.topic_id = t.id and e.actor = v_uid and e.actor_name <> '');
  -- Son e-mail confirmé seulement : une adresse non confirmée ne prouve pas qu'elle est à lui.
  update public.topics set assigned_to = 'Compte supprimé' where v_email is not null and lower(assigned_to) = v_email;
  update public.comments set author = 'Compte supprimé' where created_by = v_uid;
  update public.events set actor_name = 'Compte supprimé' where actor = v_uid;
  update public.activity set actor = null, actor_name = 'Compte supprimé' where actor = v_uid;

  delete from public.organisations o where o.kind = 'personal' and o.created_by = v_uid and not exists (select 1 from public.projects p where p.organisation_id = o.id);
  delete from auth.users where id = v_uid;
  perform set_config('viewer_bim.depart', '', true);
end
$$;
revoke all on function public.delete_my_account(boolean) from public, anon;
grant execute on function public.delete_my_account(boolean) to authenticated;

-- Un compte jamais confirmé (demande refusée, ou jamais validée) : il n'a rien d'autre que son espace personnel vide. Appelée par le
-- serveur seulement.
create function private.remove_pending_account(p_user uuid) returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from auth.users u where u.id = p_user and u.email_confirmed_at is null for update) then
    return false;
  end if;
  delete from public.organisations o where o.kind = 'personal' and o.created_by = p_user;
  delete from auth.users where id = p_user;
  return true;
end
$$;
revoke all on function private.remove_pending_account(uuid) from public, anon, authenticated;
