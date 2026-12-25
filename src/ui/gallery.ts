// La galerie des composants (composants.html, en développement) : chaque jeton et chaque composant de kit.ts et header.ts, dans
// ses états. Le bouton de thème de l'en-tête la montre en clair et en sombre ; la réduire montre les formes du téléphone. Le
// survol et le focus se voient à la souris et au clavier. Exemples inventés : aucune donnée réelle.

import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow-semi-condensed/400.css';
import '@fontsource/barlow-semi-condensed/500.css';
import '@fontsource/barlow-semi-condensed/600.css';
import '../styles.css';
import './gallery.css';
import { button, h } from './dom.ts';
import { applyTheme, pageHeader } from './header.ts';
import { iconButton } from './icons.ts';
import { avatar, badge, checkbox, confirm, dialog, emptyState, field, menu, meter, notice, progress, segmented, select, setBusy, table, tabs, type Tone } from './kit.ts';

applyTheme();

const log = h('p', { class: 'visually-hidden', attrs: { role: 'status' } });
const say = (text: string) => { log.textContent = text; };
const section = (title: string, note: string, ...children: HTMLElement[]) => h('section', { class: 'gal-section', attrs: { id: title.toLowerCase() } }, h('h2', { text: title }), h('p', { class: 'gal-note', text: note }), ...children);
const row = (...children: HTMLElement[]) => h('div', { class: 'gal-row' }, ...children);
const grid = (...children: HTMLElement[]) => h('div', { class: 'gal-grid' }, ...children);
const link = (label: string, href: string, className = 'button-link') => h('a', { class: className, text: label, attrs: { href } });

// ------------------------------------------------------------------ jetons

const swatches = (names: readonly string[]) => h('div', { class: 'gal-swatches' }, ...names.map((name) => h('div', { class: 'gal-swatch' }, h('span', { attrs: { style: `background: var(--${name})` } }), h('code', { text: name }))));
const tokens = section('Jetons', 'src/styles/tokens.css : les seules valeurs à employer. Le reste de la page en est fait.',
  swatches(['bg', 'panel', 'panel-alt', 'viewport', 'border', 'control-border', 'text', 'muted', 'accent', 'accent-soft', 'signal', 'signal-soft', 'danger', 'danger-soft', 'success', 'success-soft']),
  h('div', { class: 'gal-sizes' }, ...['xxl', 'xl', 'l', 'm', 's', 'xs'].map((size) => h('p', { attrs: { style: `font-size: var(--size-${size})` } }, `${size} — Niveau R+1, cote 2,70 m`))));

// ------------------------------------------------------------------ boutons

const busy = button('Envoyer', () => {}, { class: 'primary' });
setBusy(busy, true);
const send = button('Cliquer pour attendre', () => {
  setBusy(send, true);
  setTimeout(() => setBusy(send, false), 1500);
});
const disabled = (label: string, className = '') => button(label, () => {}, { class: className, attrs: { disabled: '' } });
const buttons = section('Boutons', 'Un seul bouton principal par écran. « danger » pour ce qui supprime ; « quiet » dans une barre ; « small » dans une ligne.',
  row(button('Enregistrer', () => say('Enregistré'), { class: 'primary' }), button('Annuler', () => {}), button('Supprimer', () => {}, { class: 'danger' }), button('Supprimer le projet', () => {}, { class: 'primary danger' }), button('Discret', () => {}, { class: 'quiet' }), button('Petit', () => {}, { class: 'small' }), link('Un lien en bouton', '#boutons')),
  row(disabled('Enregistrer', 'primary'), disabled('Annuler'), busy, send),
  row(iconButton('select', 'Sélection', () => {}), iconButton('undo', 'Annuler', () => {}), Object.assign(iconButton('erase', 'Effacer', () => {}), { disabled: true }), button('Actif', () => {}, { attrs: { 'aria-pressed': 'true' } })));

// ------------------------------------------------------------------ champs

const wrong = field({ label: 'Adresse e-mail', type: 'email', value: 'architecte@', error: 'Il manque la fin de l’adresse, après « @ ».', hint: 'Elle sert à vous connecter.' });
const fields = section('Champs', 'field({ label, hint, error… }) relie le nom, l’aide et l’erreur au contrôle. L’erreur s’efface dès qu’on corrige.',
  grid(
    field({ label: 'Nom de l’entreprise', placeholder: 'Atelier des Quais', hint: 'Visible par vos membres.' }),
    field({ label: 'Téléphone', type: 'tel', optional: true }),
    wrong,
    field({ label: 'Mot de passe', type: 'password', value: 'secret-secret', attrs: { autocomplete: 'new-password' }, hint: 'Douze caractères au moins.' }),
    field({ label: 'Identifiant', value: 'atelier-des-quais', disabled: true }),
    field({ label: 'Type d’entreprise', control: select({ options: ['Agence d’architecture', 'Bureau d’études', 'Entreprise générale'], empty: 'Choisir…' }) }),
    field({ label: 'Rôle', control: select({ options: ['Administrateur', 'Membre'], value: 'Membre' }), error: 'Il faut au moins un administrateur.' }),
    field({ label: 'Commentaire', control: h('textarea', { attrs: { rows: '3' } }) }),
  ),
  row(segmented({ label: 'Format', options: [{ value: 'glb', label: 'GLB' }, { value: 'usd', label: 'USD' }, { value: 'json', label: 'JSON', disabled: true }], value: 'glb', onChange: say })),
  grid(
    h('div', {}, checkbox({ label: 'Me prévenir par e-mail', hint: 'Une fois par jour au plus.', checked: true }), checkbox({ label: 'Partager avec tout le projet' }), checkbox({ label: 'Non disponible', disabled: true })),
    h('div', {}, checkbox({ label: 'Conflits', hint: 'Chercher les éléments qui se croisent.', look: 'switch', checked: true }), checkbox({ label: 'Planning 4D', look: 'switch' }), checkbox({ label: 'Consulter', hint: 'Toujours actif.', look: 'switch', checked: true, disabled: true })),
  ));

// ------------------------------------------------------------------ menu, onglets, tableau

let compact = false;
const menus = section('Menus', 'menu({ label, items }) : flèches, Début, Fin, Échap. Les entrées peuvent être une fonction, relue à chaque ouverture.',
  row(
    menu({ label: 'Ajouter', items: [{ label: 'Un dossier', summary: 'Pour ranger les fichiers du projet', run: () => say('Dossier') }, { label: 'Un fichier…', run: () => say('Fichier') }, { heading: 'Ailleurs' }, { label: 'Ouvrir le viewer', href: 'index.html' }, { label: 'Indisponible', disabled: true }] }),
    menu({ label: 'Affichage', look: 'quiet', items: () => [{ label: 'Lignes serrées', checked: compact, stay: true, run: () => { compact = !compact; } }] }),
    menu({ label: 'Actions du fichier', look: 'icon', items: [{ label: 'Renommer', run: () => {} }, { label: 'Télécharger', run: () => {} }, { label: 'Supprimer', danger: true, run: () => {} }] }),
  ));

interface Person { name: string; mail: string; role: string; tone: Tone; used: string }
const people: Person[] = [
  { name: 'Membre exemple A', mail: 'a@exemple.fr', role: 'Administrateur', tone: 'info', used: '2,4 Gio' },
  { name: 'Membre exemple B', mail: 'b@exemple.fr', role: 'Membre', tone: 'neutral', used: '310 Mio' },
  { name: 'Membre exemple C', mail: 'une.adresse.tres.longue@entreprise-exemple.fr', role: 'Invitation envoyée', tone: 'warning', used: '0' },
];
const peopleTable = (rows: readonly Person[] | null) => table<Person>({
  label: 'Membres', rows,
  columns: [
    { label: 'Nom', cell: (person) => person.name },
    { label: 'Adresse', cell: (person) => person.mail },
    { label: 'Rôle', cell: (person) => badge({ label: person.role, tone: person.tone }) },
    { label: 'Stockage', cell: (person) => person.used, align: 'end' },
  ],
  actions: (person) => (person.role === 'Administrateur' ? [] : [{ label: 'Changer le rôle', run: () => {} }, { label: 'Retirer de l’entreprise', danger: true, run: () => {} }]),
  empty: emptyState({ icon: 'user', title: 'Personne pour l’instant', text: 'Invitez vos collègues : ils reçoivent un lien par e-mail.', actions: [button('Inviter', () => {}, { class: 'primary' })] }),
});
const lists = section('Onglets et tableaux', 'tabs : des liens ou des panneaux. table : chargement (rows: null), vide, actions par ligne ; des fiches sur un téléphone.',
  tabs({ label: 'Membres', tabs: [{ id: 'all', label: 'Membres', count: people.length, panel: peopleTable(people) }, { id: 'waiting', label: 'En chargement', panel: () => peopleTable(null) }, { id: 'none', label: 'Vide', panel: () => peopleTable([]) }] }),
  h('p', { class: 'gal-note', text: 'En liens, pour une page à plusieurs écrans :' }),
  tabs({ label: 'Le projet', current: 'b', tabs: [{ id: 'a', label: 'Fichiers', href: '#onglets' }, { id: 'b', label: 'Membres', href: '#onglets' }, { id: 'c', label: 'Réglages', href: '#onglets' }] }));

// ------------------------------------------------------------------ dialogues

const dialogs = section('Dialogues', 'dialog garde le clavier, Échap le ferme. confirm rend une promesse (vrai si confirmé).',
  row(
    button('Inviter un membre…', () => {
      const mail = field({ label: 'Adresse e-mail', type: 'email', attrs: { autocomplete: 'off' } });
      dialog({
        title: 'Inviter un membre', text: 'Le lien envoyé est valable sept jours.',
        body: [mail, field({ label: 'Rôle', control: select({ options: ['Membre', 'Administrateur'] }) })],
        actions: [{ label: 'Annuler' }, {
          label: 'Envoyer l’invitation', primary: true,
          run: async () => {
            if (!mail.control.value.includes('@')) {
              mail.setError('Écrivez une adresse e-mail.');
              mail.control.focus();
              return false;
            }
            await new Promise((resolve) => { setTimeout(resolve, 900); });
            if (mail.control.value.startsWith('erreur')) throw new Error('Le serveur ne répond pas. Réessayez dans un instant.');
            return true;
          },
        }],
      });
    }),
    button('Retirer un membre…', () => void confirm({ title: 'Retirer ce membre ?', text: 'Il perd l’accès aux projets. Ses fichiers restent.', action: 'Retirer', danger: true }).then((yes) => say(yes ? 'Retiré' : 'Annulé'))),
    button('Supprimer le projet…', () => void confirm({ title: 'Supprimer le projet ?', text: 'Les fichiers sont effacés du serveur. C’est définitif.', action: 'Supprimer le projet', danger: true, typed: 'Tour Nord' }), { class: 'danger' }),
  ));

// ------------------------------------------------------------------ messages et mesures

const live = progress({ label: 'maquette-structure.ifc', value: 0, detail: 'Préparation', onCancel: () => { stopped = true; live.set({ state: 'error', detail: 'Envoi annulé.' }); }, onRetry: () => { stopped = false; share = 0; } });
let share = 0, stopped = false;
setInterval(() => {
  if (stopped) return;
  share = share >= 1.2 ? 0 : share + 0.04;
  live.set(share >= 1 ? { state: 'done', detail: '340 Mo envoyés.' } : { state: 'running', value: share, detail: `${Math.round(share * 340)} Mo sur 340 Mo` });
}, 400);
const giga = (value: number) => `${value.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Gio`;
const messages = section('Messages et mesures', 'La couleur n’est jamais seule à dire l’état : une icône ou un mot l’accompagne.',
  notice({ text: 'La maquette est lue dans votre navigateur.' }),
  notice({ tone: 'success', text: 'Projet créé.', onClose: () => {} }),
  notice({ tone: 'warning', title: 'Bientôt la limite de stockage', text: 'Il reste 0,8 Gio sur 5 Gio.', actions: [button('Voir les fichiers', () => {}, { class: 'small' })] }),
  notice({ tone: 'danger', title: 'Envoi interrompu', text: 'La connexion a été perdue. Rien n’est effacé.', actions: [button('Réessayer', () => {}, { class: 'small' })] }),
  notice({ tone: 'neutral', text: 'Aucune modification à enregistrer.' }),
  row(...(['neutral', 'info', 'success', 'warning', 'danger'] as const).map((tone, i) => badge({ label: ['Invité', 'Membre', 'À jour', 'À vérifier', 'En retard'][i], tone })), avatar({ name: 'Exemple Un', size: 's' }), avatar({ name: 'Exemple Deux' }), avatar({ name: 'exemple.trois@exemple.fr', size: 'l' }), avatar({ name: 'Lien vers le compte', href: '#messages' })),
  grid(
    meter({ label: 'Stockage', value: 1.2, max: 5, format: giga }),
    meter({ label: 'Stockage', value: 4.2, max: 5, format: giga }),
    meter({ label: 'Jetons ce mois-ci', value: 200_000, max: 200_000, hint: 'Remis à zéro le 1er du mois' }),
    meter({ label: 'Jetons ce mois-ci', value: 48_210, max: null }),
  ),
  grid(live, progress({ label: 'plans-exe-lot-03-chauffage-ventilation-plomberie.pdf', detail: 'En attente' }), progress({ label: 'Rapport.pdf', value: 0.62, state: 'error', detail: 'Connexion perdue.', onRetry: () => {} }), progress({ label: 'Facade.glb', state: 'done', detail: '12 Mo envoyés.' })),
  h('div', { class: 'gal-frame' }, emptyState({ icon: 'file', title: 'Aucun fichier dans ce projet', text: 'Déposez une maquette, un plan ou un document. Les membres du projet les retrouvent ici.', actions: [button('Choisir des fichiers…', () => {}, { class: 'primary' }), button('Créer un dossier', () => {})] })));

document.getElementById('app')!.append(
  pageHeader({
    current: 'compte', home: '#jetons',
    actions: [{ label: 'Action principale', primary: true, run: () => say('Action') }, { label: 'Action secondaire', run: () => say('Secondaire') }, { label: 'Autre action', run: () => say('Autre') }],
    account: avatar({ name: 'Exemple Un', href: '#jetons', title: 'Mon compte' }),
  }),
  h('main', { class: 'gal' }, h('h1', { text: 'Composants' }), tokens, buttons, fields, menus, lists, dialogs, messages, log));
