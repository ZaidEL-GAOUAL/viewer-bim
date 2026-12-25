-- La barre d'outils de chacun : ce qu'il a ajouté à celle de son profil (`revealed`) était gardé ; ce qu'il en a retiré l'est aussi.
alter table public.profiles add column removed text[] not null default '{}';
grant update (removed) on public.profiles to authenticated;

-- Personne ne change ces profils : l'activité des entreprises n'a rien à en dire.
alter table public.company_profiles disable trigger y_activity;
-- Les profils de départ donnaient presque tout d'emblée. Ceux que personne n'a changés commencent maintenant par l'essentiel de leur
-- métier ; le reste passe à « disponible », rien ne se ferme.
update public.company_profiles f set shown = d.apres,
  available = array(select m from unnest(f.shown || f.available) m where m <> all (d.apres))
from (values
  ('BIM manager, coordinateur', '{consulter,couleurs,carte,livraison,exigences,maquettes,comparaison,conflits,quantites,planning,chantier,etude,impression,export3d,fichiers,assistant}'::text[], '{consulter,couleurs,livraison,conflits,export3d,chantier,etude,fichiers}'::text[]),
  ('Architecte', '{consulter,couleurs,carte,livraison,comparaison,impression,etude,export3d,fichiers}', '{consulter,couleurs,livraison,export3d,etude,fichiers}'),
  ('Ingénieur structure ou fluides', '{consulter,couleurs,livraison,exigences,maquettes,comparaison,conflits,quantites,chantier,impression,export3d,fichiers}', '{consulter,couleurs,maquettes,conflits,export3d,chantier,fichiers}'),
  ('Économiste', '{consulter,couleurs,quantites,exigences,comparaison,export3d,fichiers}', '{consulter,couleurs,quantites,export3d,fichiers}'),
  ('Exploitant, maintenance', '{consulter,couleurs,exigences,quantites,export3d,fichiers}', '{consulter,couleurs,exigences,export3d,fichiers}')
) as d (nom, avant, apres)
where f.name = d.nom and f.shown = d.avant;
alter table public.company_profiles enable trigger y_activity;
