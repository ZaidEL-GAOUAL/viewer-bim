import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { chantierChapters } from '../src/chantier/chantierTour.ts';
import type { Role } from '../src/chantier/rows.ts';
import { compteChapters, type TourParts } from '../src/platform/compteTour.ts';
import { SITE_TOUR } from '../src/site/siteTour.ts';
import type { Chapter } from '../src/ui/guide.ts';
import { TOUR_TOOLS } from '../src/ui/maquetteTour.ts';

const code = (folder: string) => readdirSync(folder).filter((name) => /\.ts$/.test(name) && !/(Tour|Tips)\.ts$/.test(name)).map((name) => readFileSync(`${folder}/${name}`, 'utf8')).join('\n');
const ui = code('src/ui');
/** Ce que toutes les pages ont de src/ui ; le reste est à la page Maquette. */
const shared = ['kit', 'header', 'dom'].map((name) => readFileSync(`src/ui/${name}.ts`, 'utf8')).join('\n');

Object.assign(globalThis, { window: { matchMedia: () => ({ matches: false }), innerHeight: 900 } });
/** Un écran encore vide : les conseils existent quand même, leurs cibles ne se cherchent qu'au moment de les montrer. */
const empty = { querySelector: () => null, querySelectorAll: () => [] } as unknown as HTMLElement;
const there = (chapters: readonly Chapter[]) => chapters.filter((chapter) => chapter.when?.() ?? true);
const names = (chapters: readonly Chapter[]) => there(chapters).map((chapter) => chapter.id);

const chantier = (role: Role, server = true) => chantierChapters({
  main: empty, sheet: empty, status: empty, project: 'p', observation: 'o', plan: 'n', role, server, go: async () => {}, report: () => null, more: () => null,
});
const company = (role: 'owner' | 'member') => ({ id: 'e', role, kind: 'company', aiEnabled: false }) as unknown as TourParts['company'];
const compte = (parts: Partial<TourParts>) => compteChapters({ main: empty, go: async () => {}, project: { id: 'p', editor: true, manage: true }, company: null, mayCreate: false, server: false, ...parts });

test('les textes de la visite se lisent d’un coup d’œil', () => {
  const all = [...chantier('admin'), ...chantier('guest'), ...chantier('admin', false), ...compte({ company: company('owner'), server: true }), ...compte({ company: company('member') }), ...compte({ mayCreate: true, project: null })].filter((chapter) => chapter.when?.() ?? true);
  const said = [
    ...all.flatMap((chapter) => [...chapter.tips()]), ...Object.values(TOUR_TOOLS).flat(),
    ...Object.values(SITE_TOUR).flatMap((step) => [{ title: step.title, text: step.what }, ...step.lines]),
  ];
  assert.ok(said.length > 50);
  for (const { title, text } of said) {
    assert.ok(text.length <= 130, `« ${title} » : ${text.length} signes`);
    assert.doesNotMatch(`${title} ${text}`, /[·—–']/, `« ${title} » : apostrophe droite, tiret long ou point médian`);
  }
  // Le nom du chapitre tient à côté de « 1 sur 4 », sur un petit téléphone aussi ; sa ligne du sommaire, sur une ligne.
  for (const { title, summary } of [...all, ...Object.values(SITE_TOUR)]) {
    assert.ok(title.length <= 22, `chapitre « ${title} » : trop long`);
    assert.ok(summary.length <= 42, `« ${summary} » : trop long`);
  }
});

test('chaque outil de la barre a son conseil dans la visite', () => {
  const tools = [...readFileSync('src/ui/App.ts', 'utf8').matchAll(/\{ id: '(\w+)', (?:modules|label): /g)].map(([, id]) => id);
  const toured = Object.values(TOUR_TOOLS).flat().map(({ tool }) => tool);
  assert.ok(tools.length > 10, 'la liste des outils se lit dans App.ts');
  // L'explorateur et l'assistant ont leur chapitre ; les coupes et les cotes s'ouvrent des gestes de vue, qui ont le leur.
  assert.deepEqual(tools.filter((id) => !['explorer', 'assistant', 'coupes', 'cotes'].includes(id) && !toured.includes(id)), []);
  assert.deepEqual(toured.filter((id) => !tools.includes(id)), []);
});

test('un conseil vise un bouton qui existe', () => {
  for (const { says, title } of Object.values(TOUR_TOOLS).flat()) if (says) assert.ok(ui.includes(says), `« ${title} » : « ${says} » n’est plus dans les panneaux`);
  for (const [tour, folder] of [['src/chantier/chantierTour.ts', 'src/chantier'], ['src/platform/compteTour.ts', 'src/platform'], ['src/site/siteTour.ts', 'src/site'], ['src/ui/maquetteTour.ts', 'src/ui']] as const) {
    // Les textes entre apostrophes, commentaires ôtés ; un sélecteur n'a ni accent ni ponctuation de phrase.
    const plain = readFileSync(tour, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, ''), where = code(folder) + (folder === 'src/ui' ? '' : shared);
    const selectors = [...plain.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)].map(([, text]) => text).filter((text) => /\.[a-z]/.test(text) && !/[À-ÿ’]|\. |\.ts$/.test(text));
    const classes = selectors.flatMap((text) => [...text.matchAll(/\.([a-z][\w-]*)/g)].map(([, name]) => name)).filter((name) => !['html', 'bcf'].includes(name));
    assert.ok(classes.length > 0, tour);
    // Dans une chaîne, seul ou parmi d'autres classes : « .empty » ne passe pas pour « .empty-state ».
    for (const name of classes) assert.match(where, new RegExp(`['\`](?:[\\w-]+ )*${name}(?:[ '\`$])`), `${tour} : .${name} n’existe plus`);
  }
});

test('chacun a les chapitres de ce qu’il peut faire', () => {
  assert.deepEqual(names(chantier('admin')), ['projets', 'observations', 'noter', 'suivre', 'plans', 'equipe', 'garder']);
  assert.deepEqual(names(chantier('editor')), ['projets', 'observations', 'noter', 'suivre', 'plans', 'garder'], 'inviter est à l’administrateur');
  assert.deepEqual(names(chantier('guest')), ['projets', 'observations', 'suivre', 'plans', 'garder'], 'un invité ne note pas de défaut');
  assert.ok(!names(chantier('admin', false)).includes('equipe'), 'sans serveur, personne à inviter');

  assert.deepEqual(names(compte({ company: company('owner') })), ['projets', 'projet', 'personnes', 'profils', 'equipes', 'suivi', 'reglages', 'compte']);
  assert.deepEqual(names(compte({ company: company('member') })), ['projets', 'projet', 'personnes', 'compte']);
  assert.deepEqual(names(compte({ project: null })), ['projets', 'compte']);
  assert.deepEqual(names(compte({ project: null, mayCreate: true })), ['projets', 'entreprise', 'compte']);
  assert.ok(names(compte({ server: true })).includes('serveur'));
});
