-- Un compte supprimé ne laisse ni son nom ni son adresse dans l'activité, y compris quand il en est le sujet : personne invitée, rôle
-- changé, accès donné par quelqu'un d'autre.

create or replace function private.activity_guard() returns trigger
language plpgsql set search_path = ''
as $$
declare
  erasable constant text[] := array['actor', 'actor_name', 'subject'];
  gone constant text := 'Compte supprimé';
begin
  if (to_jsonb(new) - erasable) <> (to_jsonb(old) - erasable)
    or (new.subject <> old.subject and new.subject <> gone)
    or ((new.actor is distinct from old.actor or new.actor_name <> old.actor_name) and (new.actor is not null or new.actor_name <> gone))
  then
    raise exception 'L’activité ne se modifie pas.' using errcode = '42501';
  end if;
  return new;
end
$$;

-- Sur la table des comptes, pour qu'aucun chemin n'y échappe. Une adresse jamais confirmée ne prouve pas qu'elle était à lui : ses lignes
-- restent. Le nom ne s'efface que là où le sujet est une personne : ailleurs, le même mot est celui d'un projet ou d'une entreprise.
create function private.forget_person() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare v_name text := (select nullif(p.display_name, '') from public.profiles p where p.id = old.id);
begin
  if old.email_confirmed_at is not null then
    update public.activity set subject = 'Compte supprimé'
    where lower(subject) = old.email or (subject = v_name and action in ('sign-in', 'member.invite', 'member.join', 'member.role', 'member.remove', 'project.member'));
  end if;
  return old;
end
$$;
revoke all on function private.forget_person() from public, anon, authenticated;
create trigger forget_person before delete on auth.users for each row execute function private.forget_person();
create index activity_subject on public.activity (lower(subject));
