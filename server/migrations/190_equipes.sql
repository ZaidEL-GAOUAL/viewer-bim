-- La suite de 180_retraits : retirer une personne d'une équipe retire aussi l'équipe des autres invitations qui lui sont adressées. Le
-- reste de l'invitation demeure : quitter une équipe n'est pas quitter l'entreprise.
create function private.team_member_gone() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.invitations i set team_id = null from auth.users u where i.team_id = old.team_id and u.id = old.user_id and i.email = u.email;
  return null;
end
$$;
revoke all on function private.team_member_gone() from public, anon, authenticated;
create trigger team_member_gone after delete on public.team_members for each row execute function private.team_member_gone();
