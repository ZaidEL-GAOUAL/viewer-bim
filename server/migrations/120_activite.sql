-- L'activité d'une entreprise : qui a fait quoi, quand. Les actions sont celles de `ACTIVITY_LABELS` (src/platform/contract.ts), et
-- aucune autre : l'usage des outils n'est enregistré pour personne.
--
-- Écrite par des déclencheurs, pour qu'aucun chemin ne l'évite (l'API, le suivi de chantier), et par le serveur pour ce que la base ne
-- voit pas (connexion, fichiers ouverts). Jamais par une personne connectée : aucun droit d'écriture n'est donné. Une ligne écrite ne
-- change plus, sauf pour effacer le nom d'un compte supprimé.

create table public.activity (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  -- L'heure réelle, pas celle du début de la transaction : les lignes d'une même demande gardent leur ordre.
  at timestamptz not null default clock_timestamp(),
  -- Sans clé étrangère : la ligne survit au compte et au projet, elle garde leurs noms du moment.
  actor uuid,
  actor_name text not null default '',
  action text not null check (length(action) between 1 and 40),
  project_id uuid,
  project_name text,
  subject text not null default '',
  details jsonb not null default '{}' check (jsonb_typeof(details) = 'object')
);
create index activity_organisation on public.activity (organisation_id, at desc, id desc);
create index activity_actor on public.activity (actor);
create index activity_at on public.activity (at);

revoke all on public.activity from public, anon, authenticated;
grant select on public.activity to authenticated;
alter table public.activity enable row level security;
create policy "activité : lue par un administrateur" on public.activity for select to authenticated using (private.company_admin(organisation_id));

create function private.activity_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.actor is not null or new.actor_name <> 'Compte supprimé' or (to_jsonb(new) - array['actor', 'actor_name']) <> (to_jsonb(old) - array['actor', 'actor_name']) then
    raise exception 'L’activité ne se modifie pas.' using errcode = '42501';
  end if;
  return new;
end
$$;
create trigger a_guard before update on public.activity for each row execute function private.activity_guard();

-- Une ligne d'activité, au nom de l'appelant. Sans effet si l'entreprise est en cours de suppression.
create function private.log_activity(p_company uuid, p_action text, p_subject text, p_details jsonb default '{}', p_project uuid default null) returns void
language sql security definer set search_path = ''
as $$
  insert into public.activity (organisation_id, actor, actor_name, action, project_id, project_name, subject, details)
  select o.id, auth.uid(),
    coalesce((select coalesce(nullif(p.display_name, ''), u.email) from auth.users u left join public.profiles p on p.id = u.id where u.id = auth.uid()), ''),
    p_action, p_project, (select p.name from public.projects p where p.id = p_project), coalesce(p_subject, ''), jsonb_strip_nulls(p_details)
  from public.organisations o where o.id = p_company
$$;
revoke all on function private.log_activity(uuid, text, text, jsonb, uuid) from public, anon, authenticated;

-- L'adresse à écrire pour une personne. Pendant la suppression d'un compte (130_depart.sql), son adresse ne s'écrit plus.
create function private.activity_person(p_email text) returns text
language sql stable set search_path = ''
as $$ select case when current_setting('viewer_bim.depart', true) = 'on' then 'Compte supprimé' else p_email end $$;
revoke all on function private.activity_person(text) from public, anon, authenticated;

-- Les noms des colonnes changées, sauf les dates et l'auteur.
create function private.changed_fields(p_old jsonb, p_new jsonb) returns text[]
language sql immutable set search_path = ''
as $$
  select coalesce(array_agg(n.key order by n.key), '{}') from jsonb_each(p_new) n
  where n.key not in ('created_at', 'updated_at', 'created_by') and n.value is distinct from (p_old -> n.key)
$$;
revoke all on function private.changed_fields(jsonb, jsonb) from public, anon, authenticated;

create function private.log_company() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  limits constant text[] := array['tokens_limit', 'storage_limit', 'tokens_max', 'storage_max'];
  v_fields text[];
begin
  if tg_op = 'INSERT' then
    if new.kind = 'company' then perform private.log_activity(new.id, 'company.create', new.name); end if;
    return null;
  end if;
  v_fields := private.changed_fields(to_jsonb(old), to_jsonb(new));
  if v_fields && limits then
    perform private.log_activity(new.id, 'limit.update', new.name,
      jsonb_build_object('tokens', new.tokens_limit, 'storage', new.storage_limit, 'tokensMax', new.tokens_max, 'storageMax', new.storage_max));
  end if;
  if not v_fields <@ limits then
    perform private.log_activity(new.id, 'company.update', new.name,
      jsonb_build_object('fields', array_to_string(array(select f from unnest(v_fields) f where f <> all (limits)), ', '), 'suspended', case when 'suspended_at' = any (v_fields) then new.suspended_at is not null end));
  end if;
  return null;
end
$$;
create trigger y_activity after insert or update on public.organisations for each row execute function private.log_company();

create function private.log_member() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_member public.organisation_members := case when tg_op = 'DELETE' then old else new end;
  v_email text := private.activity_person((select u.email from auth.users u where u.id = v_member.user_id));
begin
  if tg_op = 'INSERT' then
    -- Le créateur de l'entreprise n'y arrive pas : `company.create` le dit déjà.
    if not exists (select 1 from public.organisations o where o.id = new.organisation_id and o.created_by = new.user_id) then
      perform private.log_activity(new.organisation_id, 'member.join', v_email, jsonb_build_object('role', new.role));
    end if;
  elsif tg_op = 'DELETE' then
    perform private.log_activity(old.organisation_id, 'member.remove', v_email, jsonb_build_object('role', old.role));
  else
    if new.role <> old.role then
      perform private.log_activity(new.organisation_id, 'member.role', v_email, jsonb_build_object('from', old.role, 'to', new.role));
    end if;
    if new.token_limit is distinct from old.token_limit or new.storage_limit is distinct from old.storage_limit then
      perform private.log_activity(new.organisation_id, 'limit.update', v_email, jsonb_build_object('tokens', new.token_limit, 'storage', new.storage_limit));
    end if;
  end if;
  return null;
end
$$;
create trigger y_activity after insert or update or delete on public.organisation_members for each row execute function private.log_member();

create function private.log_invitation() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.log_activity(new.organisation_id, 'member.invite', new.email, jsonb_build_object('role', new.role, 'projectRole', new.project_role), new.project_id);
  return null;
end
$$;
create trigger y_activity after insert on public.invitations for each row execute function private.log_invitation();

-- Une ligne par changement d'équipe : l'API renomme toujours l'équipe en dernier, même du même nom (server/src/teams.ts).
create function private.log_team() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare v_team public.teams := case when tg_op = 'DELETE' then old else new end;
begin
  perform private.log_activity(v_team.organisation_id, 'team.change', v_team.name, jsonb_build_object(
    'change', case tg_op when 'INSERT' then 'create' when 'DELETE' then 'delete' else 'update' end,
    'members', case when tg_op = 'UPDATE' then (select count(*) from public.team_members m where m.team_id = v_team.id) end,
    'projects', case when tg_op = 'UPDATE' then (select count(*) from public.team_projects p where p.team_id = v_team.id) end));
  return null;
end
$$;
create trigger y_activity after insert or update or delete on public.teams for each row execute function private.log_team();

create function private.log_project() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  limits constant text[] := array['token_limit', 'storage_limit'];
  v_fields text[];
begin
  if tg_op = 'INSERT' then
    perform private.log_activity(new.organisation_id, 'project.create', new.name, '{}', new.id);
    return null;
  end if;
  v_fields := private.changed_fields(to_jsonb(old), to_jsonb(new));
  if old.deleted_at is null and new.deleted_at is not null then
    perform private.log_activity(new.organisation_id, 'project.delete', new.name, '{}', new.id);
    return null;
  end if;
  if v_fields && limits then
    perform private.log_activity(new.organisation_id, 'limit.update', new.name, jsonb_build_object('tokens', new.token_limit, 'storage', new.storage_limit), new.id);
  end if;
  if not v_fields <@ limits then
    perform private.log_activity(new.organisation_id, 'project.update', new.name,
      jsonb_build_object('fields', array_to_string(array(select f from unnest(v_fields) f where f <> all (limits)), ', ')), new.id);
  end if;
  return null;
end
$$;
create trigger y_activity after insert or update on public.projects for each row execute function private.log_project();

create function private.log_project_member() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_member public.memberships := case when tg_op = 'DELETE' then old else new end;
  v_company uuid := (select p.organisation_id from public.projects p where p.id = v_member.project_id);
begin
  -- Projet en cours de suppression, ou créateur ajouté à son propre projet (`project.create` le dit déjà).
  if v_company is null or (tg_op = 'INSERT' and new.email = private.my_email()) then return null; end if;
  if tg_op = 'UPDATE' and new.role = old.role and new.company = old.company then return null; end if;
  perform private.log_activity(v_company, 'project.member', private.activity_person(v_member.email), jsonb_build_object(
    'change', case tg_op when 'INSERT' then 'add' when 'DELETE' then 'remove' else 'update' end, 'role', v_member.role), v_member.project_id);
  return null;
end
$$;
create trigger y_activity after insert or update or delete on public.memberships for each row execute function private.log_project_member();

do $$
declare f text;
begin
  foreach f in array array['activity_guard', 'log_company', 'log_member', 'log_invitation', 'log_team', 'log_project', 'log_project_member'] loop
    execute format('revoke all on function private.%I() from public, anon, authenticated', f);
  end loop;
end
$$;
