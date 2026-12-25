-- Supprimer un compte qui a créé une organisation, une observation, un commentaire, une photo ou un plan.
--
-- Le défaut : `created_by` pointe vers le profil avec `on delete set null`. À la suppression du compte, PostgreSQL met donc la
-- colonne à null par une mise à jour, mais le déclencheur `private.stamp()` y remettait l'ancienne valeur (il empêche de changer
-- l'auteur d'une ligne). Selon la version de PostgreSQL, la suppression échouait, ou laissait une ligne qui désigne un compte disparu.
--
-- La correction : l'auteur s'efface seulement quand son profil n'existe plus. Dans tous les autres cas, `created_by` reste celui
-- de la création : personne ne peut l'effacer ni le changer.
-- Rejouable, sur le serveur auto-hébergé comme sur Supabase.

-- Security definer : la politique de lecture de `profiles` ne montre que son propre profil. Lu avec les droits de l'appelant, le
-- profil d'un autre auteur semblerait ne plus exister, et son nom pourrait être effacé.
create or replace function private.stamp() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_author uuid;
begin
  if tg_op = 'INSERT' then
    new := jsonb_populate_record(new, jsonb_build_object('created_at', now(), 'updated_at', now(),
      'created_by', coalesce(auth.uid(), (to_jsonb(new) ->> 'created_by')::uuid)));
  else
    v_author := (to_jsonb(old) ->> 'created_by')::uuid;
    if v_author is not null and (to_jsonb(new) ->> 'created_by') is null and not exists (select 1 from public.profiles p where p.id = v_author) then
      v_author := null;
    end if;
    new := jsonb_populate_record(new, jsonb_build_object('updated_at', now(), 'created_at', to_jsonb(old) -> 'created_at', 'created_by', v_author));
  end if;
  return new;
end
$$;
revoke all on function private.stamp() from public, anon, authenticated;

-- L'historique d'une observation note ce que les personnes changent. L'auteur effacé avec son compte n'en est pas un changement ;
-- l'écrire désignerait d'ailleurs, comme acteur, le compte en train de disparaître.
create or replace function private.topic_event() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare v_fields text[];
begin
  if tg_op = 'UPDATE' then
    select coalesce(array_agg(n.key order by n.key), '{}') into v_fields
    from jsonb_each(to_jsonb(new)) n
    where n.key not in ('updated_at', 'created_at', 'created_by') and n.value is distinct from (to_jsonb(old) -> n.key);
    if cardinality(v_fields) = 0 then
      return null;
    end if;
  end if;
  insert into public.events (project_id, topic_id, actor, actor_name, action, fields)
  values (new.project_id, new.id, auth.uid(), coalesce((select p.display_name from public.profiles p where p.id = auth.uid()), ''), lower(tg_op), v_fields);
  return null;
end
$$;
revoke all on function private.topic_event() from public, anon, authenticated;

-- Les lignes laissées par une suppression passée : leur auteur n'existe plus, il est effacé.
do $$
declare t text;
begin
  foreach t in array array['organisations', 'topics', 'comments', 'viewpoints', 'photos', 'plans'] loop
    execute format('update public.%I r set created_by = null where r.created_by is not null and not exists (select 1 from public.profiles p where p.id = r.created_by)', t);
  end loop;
end
$$;
