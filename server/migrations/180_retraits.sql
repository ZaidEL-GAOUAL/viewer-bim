-- Retirer un accès retire aussi les invitations qui le rendraient. Une personne invitée deux fois (dans l'entreprise, puis dans un projet)
-- garde le second lien après s'être servie du premier : retirée, ou passée à un rôle plus faible, elle reviendrait avec.

create or replace function private.member_gone() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  ranks constant text[] := array['owner', 'admin', 'member'];
  address text;
begin
  select u.email into address from auth.users u where u.id = old.user_id;
  if tg_op = 'DELETE' then
    delete from public.memberships m using public.projects p where p.id = m.project_id and p.organisation_id = old.organisation_id and m.email = address;
    delete from public.invitations i where i.organisation_id = old.organisation_id and (i.created_by = old.user_id or i.email = address);
  elsif new.role <> old.role then
    delete from public.invitations i
    where i.organisation_id = old.organisation_id and i.created_by = old.user_id and (new.role = 'member' or (new.role = 'admin' and i.role = 'owner'));
    if array_position(ranks, new.role) > array_position(ranks, old.role) then
      delete from public.invitations i where i.organisation_id = old.organisation_id and i.email = address and array_position(ranks, i.role) < array_position(ranks, new.role);
    end if;
  end if;
  return null;
end
$$;

-- De même dans un projet. L'invitation qui donne aussi un rôle dans l'entreprise le garde : ce n'est pas au projet de le reprendre.
create function private.membership_gone() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  ranks constant text[] := array['admin', 'editor', 'guest'];
  left_with int := case when tg_op = 'UPDATE' then array_position(ranks, new.role) else cardinality(ranks) + 1 end;
begin
  if left_with > array_position(ranks, old.role) then
    delete from public.invitations i
    where i.project_id = old.project_id and i.email = old.email and i.role is null and array_position(ranks, i.project_role) < left_with;
    update public.invitations i set project_id = null, project_role = null
    where i.project_id = old.project_id and i.email = old.email and i.role is not null and array_position(ranks, i.project_role) < left_with;
  end if;
  return null;
end
$$;
revoke all on function private.membership_gone() from public, anon, authenticated;
create trigger membership_gone after update or delete on public.memberships for each row execute function private.membership_gone();
