-- Les fichiers d'un projet : versions, modifications enregistrées à côté d'une version, corbeille, et la place que tout cela prend.
--
-- Le contenu est dans le stockage (server/src/storage.ts), jamais ici. `stored_objects` a une ligne par objet du stockage : une version,
-- un jeu de modifications, une photo ou un plan du suivi de chantier. C'est elle qui compte la place, dès le début d'un envoi, et c'est
-- sa disparition qui met l'objet dans `serveur.storage_deletions` : il n'est donc effacé du stockage qu'une fois la suppression validée,
-- et la demande reste écrite tant que le stockage n'a pas répondu. Une clé ne sert qu'une fois : effacer en retard ne touche rien d'autre.

create table public.stored_objects (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  kind text not null check (kind in ('version', 'changes', 'site')),
  key text not null unique check (length(key) between 1 and 500),
  size bigint not null check (size > 0),
  -- Tant que l'envoi n'est pas fini : la place est réservée jusque-là, puis rendue par le ménage.
  expires_at timestamptz,
  -- L'envoi en plusieurs parties, tel que le stockage le nomme.
  upload_id text,
  created_by uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create index stored_objects_project on public.stored_objects (project_id) include (size, created_by);
create index stored_objects_created_by on public.stored_objects (created_by);
create index stored_objects_expires on public.stored_objects (expires_at) where expires_at is not null;

create table public.files (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  name text not null check (length(name) between 1 and 200),
  extension text not null check (extension ~ '^[a-z0-9]{1,10}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- À la corbeille depuis.
  deleted_at timestamptz,
  unique (id, project_id)
);
-- Le même nom dans le même projet est le même fichier. Ceux de la corbeille ne gardent pas leur nom.
create unique index files_name on public.files (project_id, lower(name)) where deleted_at is null;
create index files_deleted on public.files (deleted_at) where deleted_at is not null;

create table public.file_versions (
  id uuid primary key default gen_random_uuid(),
  file_id uuid not null,
  project_id uuid not null,
  object_id uuid not null unique references public.stored_objects (id) on delete cascade,
  -- Null tant que l'envoi n'est pas complet et vérifié : la version n'existe alors que pour qui l'envoie.
  number integer check (number > 0),
  saved_at timestamptz,
  -- Donnée par le navigateur qui envoie, pas recalculée ici.
  sha256 text check (sha256 ~ '^[0-9a-f]{64}$'),
  created_by uuid default auth.uid() references public.profiles (id) on delete set null,
  check ((number is null) = (saved_at is null)),
  unique (file_id, number),
  unique (id, project_id),
  foreign key (file_id, project_id) references public.files (id, project_id) on delete cascade
);
create index file_versions_project on public.file_versions (project_id);
create index file_versions_created_by on public.file_versions (created_by);

-- Un seul jeu de modifications enregistré par version, partagé. Chaque enregistrement est un nouvel objet : le précédent reste lisible
-- jusqu'à ce que le suivant soit complet, et un envoi qui échoue n'abîme rien.
create table public.file_changes (
  id uuid primary key default gen_random_uuid(),
  version_id uuid not null,
  project_id uuid not null,
  object_id uuid not null unique references public.stored_objects (id) on delete cascade,
  -- Le `saved_at` que la personne avait sous les yeux ; un autre depuis, et l'enregistrement est refusé.
  based_on timestamptz,
  -- À la milliseconde, comme le lit le navigateur. Null pendant l'envoi.
  saved_at timestamptz,
  created_by uuid default auth.uid() references public.profiles (id) on delete set null,
  foreign key (version_id, project_id) references public.file_versions (id, project_id) on delete cascade
);
create unique index file_changes_saved on public.file_changes (version_id) where saved_at is not null;
create index file_changes_version on public.file_changes (version_id, project_id);
create index file_changes_created_by on public.file_changes (created_by);

create table serveur.storage_deletions (
  key text primary key,
  -- L'envoi n'était pas fini : il faut aussi annuler ses parties.
  unfinished boolean not null,
  asked_at timestamptz not null default now(),
  tried_at timestamptz
);

-- ------------------------------------------------------------------ déclencheurs : ce qui disparaît ensemble

create trigger z_stamp before insert or update on public.files for each row execute function private.stamp();

create function private.forget_stored_object() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into serveur.storage_deletions (key, unfinished) values (old.key, old.expires_at is not null) on conflict (key) do nothing;
  -- La photo et sa ligne du stockage façon Supabase ont le même identifiant.
  if old.kind = 'site' then delete from storage.objects where id = old.id; end if;
  return null;
end
$$;
create trigger forget after delete on public.stored_objects for each row execute function private.forget_stored_object();

create function private.forget_site_object() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.stored_objects where id = old.id;
  return null;
end
$$;
create trigger forget after delete on storage.objects for each row execute function private.forget_site_object();

-- Une version ou des modifications disparues rendent leur place ; un fichier sans aucune version (envoi abandonné) disparaît.
create function private.forget_file_part() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.stored_objects where id = old.object_id;
  if tg_table_name = 'file_versions' then
    delete from public.files f where f.id = old.file_id and not exists (select 1 from public.file_versions v where v.file_id = f.id);
  end if;
  return null;
end
$$;
create trigger forget after delete on public.file_versions for each row execute function private.forget_file_part();
create trigger forget after delete on public.file_changes for each row execute function private.forget_file_part();

-- Un projet supprimé rend sa place tout de suite. Ses autres lignes restent un mois : les appareils du suivi de chantier doivent
-- apprendre qu'il n'est plus là.
create function private.empty_project() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.files where project_id = new.id;
  delete from public.stored_objects where project_id = new.id;
  return null;
end
$$;
create trigger empty_project after update on public.projects for each row when (old.deleted_at is null and new.deleted_at is not null) execute function private.empty_project();

-- ------------------------------------------------------------------ activité

create function private.log_file() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_file public.files := case when tg_op = 'DELETE' then old else new end;
  -- Null quand c'est le projet entier qui disparaît : `project.delete` le dit déjà.
  v_company uuid := (select p.organisation_id from public.projects p where p.id = v_file.project_id and p.deleted_at is null);
begin
  if v_company is null then return v_file; end if;
  if tg_op = 'DELETE' then
    if exists (select 1 from public.file_versions v where v.file_id = old.id and v.number is not null) then
      perform private.log_activity(v_company, 'file.delete', old.name, '{}', old.project_id);
    end if;
    return old;
  end if;
  if new.name <> old.name then perform private.log_activity(v_company, 'file.rename', new.name, jsonb_build_object('from', old.name), new.project_id); end if;
  if old.deleted_at is null and new.deleted_at is not null then perform private.log_activity(v_company, 'file.trash', new.name, '{}', new.project_id); end if;
  if old.deleted_at is not null and new.deleted_at is null then perform private.log_activity(v_company, 'file.restore', new.name, '{}', new.project_id); end if;
  return new;
end
$$;
create trigger y_activity after update on public.files for each row execute function private.log_file();
-- Avant : après, ses versions ne diraient plus s'il a existé.
create trigger y_activity_delete before delete on public.files for each row execute function private.log_file();

create function private.log_file_save() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare v_version uuid := case when tg_table_name = 'file_versions' then new.id else (to_jsonb(new) ->> 'version_id')::uuid end;
begin
  perform private.log_activity(p.organisation_id, case when tg_table_name = 'file_versions' then 'file.save' else 'file.changes' end, f.name, jsonb_build_object('version', v.number, 'size', o.size), p.id)
  from public.file_versions v join public.files f on f.id = v.file_id join public.projects p on p.id = v.project_id join public.stored_objects o on o.id = new.object_id
  where v.id = v_version;
  return null;
end
$$;
create trigger y_activity after update on public.file_versions for each row when (old.saved_at is null and new.saved_at is not null) execute function private.log_file_save();
create trigger y_activity after update on public.file_changes for each row when (old.saved_at is null and new.saved_at is not null) execute function private.log_file_save();

-- Ce que le serveur fait de lui-même (corbeille vidée au bout de 30 jours) porte ce nom ; avant, la colonne restait vide.
create or replace function private.log_activity(p_company uuid, p_action text, p_subject text, p_details jsonb default '{}', p_project uuid default null) returns void
language sql security definer set search_path = ''
as $$
  insert into public.activity (organisation_id, actor, actor_name, action, project_id, project_name, subject, details)
  select o.id, auth.uid(),
    coalesce((select coalesce(nullif(p.display_name, ''), u.email) from auth.users u left join public.profiles p on p.id = u.id where u.id = auth.uid()), 'Serveur'),
    p_action, p_project, (select p.name from public.projects p where p.id = p_project), coalesce(p_subject, ''), jsonb_strip_nulls(p_details)
  from public.organisations o where o.id = p_company
$$;

do $$
declare f text;
begin
  foreach f in array array['forget_stored_object', 'forget_site_object', 'forget_file_part', 'empty_project', 'log_file', 'log_file_save'] loop
    execute format('revoke all on function private.%I() from public, anon, authenticated', f);
  end loop;
end
$$;

-- ------------------------------------------------------------------ lecture (security definer : le rôle est vérifié une fois, pas à
-- chaque ligne, et les noms des autres personnes ne se lisent pas dans `profiles`)

create function private.person_name(p_user uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select coalesce((select coalesce(nullif(p.display_name, ''), u.email) from public.profiles p join auth.users u on u.id = p.id where p.id = p_user), 'Compte supprimé')
$$;
revoke all on function private.person_name(uuid) from public, anon, authenticated;

-- Les versions prêtes d'un projet, ou d'un seul de ses fichiers.
create function private.project_versions(p_project uuid, p_file uuid default null)
returns table (file_id uuid, id uuid, number integer, size bigint, sha256 text, created_by text, created_at timestamptz, changes_size bigint, changes_at timestamptz, changes_by text)
language sql stable security definer set search_path = ''
as $$
  select v.file_id, v.id, v.number, o.size, v.sha256, private.person_name(v.created_by), v.saved_at, co.size, c.saved_at, case when c.id is not null then private.person_name(c.created_by) end
  from public.file_versions v
  join public.stored_objects o on o.id = v.object_id
  left join public.file_changes c on c.version_id = v.id and c.saved_at is not null
  left join public.stored_objects co on co.id = c.object_id
  where v.project_id = p_project and (p_file is null or v.file_id = p_file) and v.number is not null and (select private.project_role(p_project)) is not null
  order by v.file_id, v.number
$$;

-- Le nombre de fichiers d'un projet, la place qu'il prend (photos, corbeille et envois en cours compris) et son dernier changement.
create function private.project_stats(p_project uuid) returns table (files bigint, bytes bigint, changed_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select
    (select count(*) from public.files f where f.project_id = p_project and f.deleted_at is null and exists (select 1 from public.file_versions v where v.file_id = f.id and v.number is not null)),
    (select coalesce(sum(o.size), 0)::bigint from public.stored_objects o where o.project_id = p_project),
    (select max(f.updated_at) from public.files f where f.project_id = p_project)
  where private.project_role(p_project) is not null
$$;

-- La place d'une entreprise, par projet et par personne. Un membre simple n'y lit que la sienne. (`(select …)` : calculé une fois, pas à
-- chaque ligne.)
create function private.company_storage(p_company uuid) returns table (project_id uuid, user_id uuid, bytes bigint, trash bigint)
language sql stable security definer set search_path = ''
as $$
  select o.project_id, o.created_by, sum(o.size)::bigint, coalesce(sum(o.size) filter (where f.deleted_at is not null), 0)::bigint
  from public.stored_objects o
  join public.projects p on p.id = o.project_id
  left join public.file_versions v on v.object_id = o.id
  left join public.file_changes c on c.object_id = o.id
  left join public.file_versions cv on cv.id = c.version_id
  left join public.files f on f.id = coalesce(v.file_id, cv.file_id)
  where p.organisation_id = p_company and (select private.company_role(p_company)) is not null and ((select private.company_admin(p_company)) or o.created_by = (select auth.uid()))
  group by 1, 2
$$;

-- Avant de réserver de la place dans un projet : ce qui est pris et ce qui est permis, par l'entreprise, le projet et la personne.
-- Le verrou, gardé jusqu'à la fin de la transaction, met en file les envois d'une même entreprise : deux envois qui tiennent chacun mais
-- pas ensemble ne passent pas tous les deux.
create function private.lock_space(p_project uuid)
returns table (company_id uuid, company_name text, kind text, tokens_limit bigint, storage_limit bigint, tokens_max bigint, storage_max bigint,
  used bigint, project_limit bigint, project_used bigint, member_limit bigint, member_used bigint)
language plpgsql security definer set search_path = ''
as $$
declare v_company uuid := (select p.organisation_id from public.projects p where p.id = p_project and private.project_role(p.id) is not null);
begin
  if v_company is null then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('space:' || v_company::text, 0));
  return query
    select o.id, o.name, o.kind, o.tokens_limit, o.storage_limit, o.tokens_max, o.storage_max, s.used, p.storage_limit, s.project_used, m.storage_limit, s.member_used
    from public.organisations o
    join public.projects p on p.id = p_project
    left join public.organisation_members m on m.organisation_id = o.id and m.user_id = auth.uid()
    cross join lateral (
      select coalesce(sum(x.size), 0)::bigint as used,
        coalesce(sum(x.size) filter (where x.project_id = p_project), 0)::bigint as project_used,
        coalesce(sum(x.size) filter (where x.created_by = auth.uid()), 0)::bigint as member_used
      from public.stored_objects x join public.projects xp on xp.id = x.project_id where xp.organisation_id = v_company
    ) s
    where o.id = v_company;
end
$$;

do $$
declare f text;
begin
  foreach f in array array['project_versions(uuid, uuid)', 'project_stats(uuid)', 'company_storage(uuid)', 'lock_space(uuid)'] loop
    execute format('revoke all on function private.%s from public, anon', f);
    execute format('grant execute on function private.%s to authenticated', f);
  end loop;
end
$$;

-- ------------------------------------------------------------------ droits et politiques

revoke all on public.stored_objects, public.files, public.file_versions, public.file_changes from public, anon, authenticated;
grant select, delete on public.stored_objects to authenticated;
grant insert (id, project_id, kind, key, size, expires_at), update (upload_id, expires_at) on public.stored_objects to authenticated;
grant select, delete on public.files to authenticated;
grant insert (id, project_id, name, extension), update (name, deleted_at) on public.files to authenticated;
grant select on public.file_versions to authenticated;
grant insert (id, file_id, project_id, object_id, sha256), update (number, saved_at) on public.file_versions to authenticated;
grant select, delete on public.file_changes to authenticated;
grant insert (id, version_id, project_id, object_id, based_on), update (saved_at) on public.file_changes to authenticated;

alter table public.stored_objects enable row level security;
alter table public.files enable row level security;
alter table public.file_versions enable row level security;
alter table public.file_changes enable row level security;

create policy "objet : lu par le projet" on public.stored_objects for select to authenticated using (private.project_role(project_id) is not null);
-- Un invité ajoute des photos aux observations qu'il voit ; où exactement, `storage.objects` le vérifie.
create policy "objet : réservé par l'équipe" on public.stored_objects for insert to authenticated
  with check (created_by = (select auth.uid()) and expires_at is not null and (private.project_role(project_id) in ('admin', 'editor') or (kind = 'site' and private.project_role(project_id) is not null)));
create policy "objet : fini par qui l'envoie" on public.stored_objects for update to authenticated
  using (created_by = (select auth.uid()) and expires_at is not null) with check (created_by = (select auth.uid()));
create policy "objet : abandonné par qui l'envoie" on public.stored_objects for delete to authenticated
  using (created_by = (select auth.uid()) and expires_at is not null);

create policy "fichier : lu par le projet" on public.files for select to authenticated using (private.project_role(project_id) is not null);
create policy "fichier : ajouté par l'équipe" on public.files for insert to authenticated with check (private.project_role(project_id) in ('admin', 'editor'));
create policy "fichier : changé par l'équipe" on public.files for update to authenticated
  using (private.project_role(project_id) in ('admin', 'editor')) with check (private.project_role(project_id) in ('admin', 'editor'));
create policy "fichier : supprimé par un administrateur" on public.files for delete to authenticated using (private.project_role(project_id) = 'admin');

create policy "version : lue par le projet" on public.file_versions for select to authenticated
  using (private.project_role(project_id) is not null and (number is not null or created_by = (select auth.uid())));
create policy "version : envoyée par l'équipe" on public.file_versions for insert to authenticated
  with check (created_by = (select auth.uid()) and private.project_role(project_id) in ('admin', 'editor'));
-- Une version finie ne change plus.
create policy "version : finie par qui l'envoie" on public.file_versions for update to authenticated
  using (number is null and created_by = (select auth.uid()) and private.project_role(project_id) in ('admin', 'editor')) with check (created_by = (select auth.uid()));

create policy "modifications : lues par le projet" on public.file_changes for select to authenticated
  using (private.project_role(project_id) is not null and (saved_at is not null or created_by = (select auth.uid())));
create policy "modifications : envoyées par l'équipe" on public.file_changes for insert to authenticated
  with check (created_by = (select auth.uid()) and private.project_role(project_id) in ('admin', 'editor'));
create policy "modifications : finies par qui les envoie" on public.file_changes for update to authenticated
  using (saved_at is null and created_by = (select auth.uid()) and private.project_role(project_id) in ('admin', 'editor')) with check (created_by = (select auth.uid()));
-- Les précédentes laissent la place aux suivantes ; un envoi recommencé remplace le sien.
create policy "modifications : remplacées par l'équipe" on public.file_changes for delete to authenticated
  using (private.project_role(project_id) in ('admin', 'editor') and (saved_at is not null or created_by = (select auth.uid())));

-- La place prise par ce que l'appelant a déposé, où que ce soit, y compris dans un projet qu'il a quitté.
create function private.my_storage() returns bigint
language sql stable security definer set search_path = ''
as $$ select coalesce(sum(o.size), 0)::bigint from public.stored_objects o where o.created_by = (select auth.uid()) $$;
revoke all on function private.my_storage() from public, anon;
grant execute on function private.my_storage() to authenticated;
