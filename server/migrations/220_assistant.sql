-- L'assistant IA fait partie de la barre de départ. Les profils tout prêts que personne n'a changés le prennent ; il était à portée dans
-- « Plus d'outils », il passe dans la barre. Un profil corrigé par l'entreprise, ou qui ferme l'assistant, reste comme elle l'a voulu.
-- L'interrupteur de l'entreprise ne bouge pas : tant qu'un administrateur n'a pas activé l'assistant, personne ne le voit.
alter table public.company_profiles disable trigger y_activity;
update public.company_profiles f set shown = array_prepend('consulter', array_prepend('assistant', array_remove(f.shown, 'consulter'))),
  available = array_remove(f.available, 'assistant')
from (values
  ('BIM manager, coordinateur', '{consulter,couleurs,livraison,conflits,export3d,chantier,etude,fichiers}'::text[]),
  ('Architecte', '{consulter,couleurs,livraison,export3d,etude,fichiers}'),
  ('Ingénieur structure ou fluides', '{consulter,couleurs,maquettes,conflits,export3d,chantier,fichiers}'),
  ('Conducteur de travaux, entreprise', '{consulter,chantier,planning,impression,fichiers}'),
  ('Économiste', '{consulter,couleurs,quantites,export3d,fichiers}'),
  ('Maître d’ouvrage, AMO', '{consulter,livraison,exigences,chantier,impression,fichiers}'),
  ('Exploitant, maintenance', '{consulter,couleurs,exigences,export3d,fichiers}')
) as d (nom, depart)
where f.name = d.nom and f.shown @> d.depart and f.shown <@ d.depart and 'assistant' = any (f.available);
alter table public.company_profiles enable trigger y_activity;
