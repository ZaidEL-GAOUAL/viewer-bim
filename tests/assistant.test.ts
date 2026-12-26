import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AssistantError, compactHistory, fetchStatus, serviceLine, trimHistory, type Message } from '../src/assistant/client.ts';
import { compileExpression } from '../src/assistant/expression.ts';
import { buildSystemPrompt, summarizeProperties } from '../src/assistant/prompt.ts';
import { TOOL_DEFINITIONS, resolveProperty, runTool, type ToolContext } from '../src/assistant/tools.ts';
import { answerFor } from '../src/assistant/answers.ts';
import type { AppearanceRule } from '../src/data/appearanceRules.ts';
import { PropertyStore, type PropValue } from '../src/data/metadata.ts';
import { PropertyEdits } from '../src/data/PropertyEdits.ts';
import { parseScheduleDate } from '../src/data/schedule.ts';
import { createViewerApi, registerWebMcp } from '../src/assistant/agentApi.ts';
import type { App } from '../src/ui/App.ts';
import { snapshotView } from '../src/ui/toolContext.ts';

function sampleContext() {
  const store = new PropertyStore(6);
  store.set(0, { 'Classe IFC': 'IfcWall', Nom: 'Mur A', Niveau: 'RDC', Matériaux: 'Béton', 'Pset_WallCommon / FireRating': 'REI 120', 'Qto_WallBaseQuantities / NetVolume': 5.6 }, 'Mur A');
  store.set(1, { 'Classe IFC': 'IfcWall', Nom: 'Mur B', Niveau: 'RDC', 'Pset_WallCommon / FireRating': '', 'Qto_WallBaseQuantities / NetVolume': 2.1 }, 'Mur B');
  store.set(2, { 'Classe IFC': 'IfcDoor', Nom: 'Porte 1', Niveau: 'R+1', Matériaux: 'Bois' }, 'Porte 1');
  store.set(3, { 'Classe IFC': 'IfcSlab', Nom: 'Dalle', Niveau: 'R+1', Matériaux: 'Béton' }, 'Dalle');
  store.set(4, { 'Classe IFC': 'IfcColumn', Nom: 'Poteau', Niveau: 'RDC', Matériaux: 'Béton' }, 'Poteau');
  store.finalize();
  store.readOnly = ['Classe IFC', 'Niveau', 'Matériaux', 'Qto_*'];

  const selected: number[][] = [];
  const isolated: boolean[] = [];
  const visibility: [number[], boolean][] = [];
  let shownAll = 0;
  let rules: AppearanceRule[] = [];
  const context: ToolContext = {
    store, count: 6, keys: ['a', 'b', 'c', 'd', 'e', 'f'],
    labelOf: (index) => store.labelOf(index) ?? `élément ${index}`,
    selection: new Set([0, 1]),
    select: (indices, isolate) => { selected.push(indices); isolated.push(isolate); },
    setVisible: (indices, visible) => { visibility.push([indices, visible]); },
    showAll: () => { shownAll++; },
    get appearanceRules() { return rules; },
    setAppearanceRules: (next) => { rules = next; },
  };
  return { store, context, selected, isolated, visibility, rulesOf: () => rules, shownAllCount: () => shownAll };
}

test('resolveProperty retrouve un nom exact, approximatif ou par son dernier segment', () => {
  const { store } = sampleContext();
  assert.equal(resolveProperty(store, 'Niveau'), 'Niveau');
  assert.equal(resolveProperty(store, 'niveau'), 'Niveau');
  assert.equal(resolveProperty(store, 'materiaux'), 'Matériaux');
  assert.equal(resolveProperty(store, 'FireRating'), 'Pset_WallCommon / FireRating');
  assert.equal(resolveProperty(store, 'Pset_WallCommon/FireRating'), 'Pset_WallCommon / FireRating');
  assert.match((resolveProperty(store, 'Inconnue') as { error: string }).error, /introuvable/);
});

test('count_by et find_elements filtrent sur le modèle ou la sélection', () => {
  const { context } = sampleContext();
  const counts = runTool('count_by', { property: 'Niveau' }, context).result as { total: number; values: { value: unknown; count: number }[] };
  assert.equal(counts.total, 6);
  assert.deepEqual(counts.values, [
    { value: 'RDC', count: 3 },
    { value: 'R+1', count: 2 },
    { value: null, count: 1 },
  ]);

  const walls = runTool('find_elements', { filters: [{ property: 'classe ifc', op: 'equals', value: 'ifcwall' }], properties: ['Nom'] }, context);
  const found = walls.result as { count: number; elements: { label: string; Nom: string }[] };
  assert.equal(found.count, 2);
  assert.deepEqual(found.elements.map((item) => item.Nom), ['Mur A', 'Mur B']);
  assert.equal(walls.note, '2 éléments trouvés');

  // Valeur vide = manquante ; comparaison numérique ; périmètre « sélection ».
  const noRating = runTool('find_elements', { filters: [{ property: 'FireRating', op: 'missing' }] }, context).result as { count: number };
  assert.equal(noRating.count, 5);
  const big = runTool('find_elements', { filters: [{ property: 'NetVolume', op: 'greater', value: '3' }] }, context).result as { count: number };
  assert.equal(big.count, 1);
  const inSelection = runTool('count_by', { property: 'Matériaux', scope: 'selection' }, context).result as { total: number; values: { value: unknown; count: number }[] };
  assert.equal(inSelection.total, 2);
  assert.deepEqual(inSelection.values, [{ value: 'Béton', count: 1 }, { value: null, count: 1 }]);
});

test('select_elements et get_element agissent sur la vue et lisent une fiche', () => {
  const { context, selected, isolated } = sampleContext();
  const outcome = runTool('select_elements', { filters: [{ property: 'Matériaux', op: 'equals', value: 'Béton' }], isolate: true }, context);
  assert.deepEqual(selected, [[0, 3, 4]]);
  assert.deepEqual(isolated, [true]);
  assert.equal(outcome.note, '3 éléments isolés');

  const sheet = runTool('get_element', { query: 'porte' }, context).result as { elements: { label: string; properties: Record<string, unknown> }[] };
  assert.equal(sheet.elements[0].label, 'Porte 1');
  assert.equal(sheet.elements[0].properties['Matériaux'], 'Bois');
  assert.match((runTool('get_element', { query: 'zzz' }, context).result as { error: string }).error, /Aucun élément/);
  assert.match((runTool('inconnu', {}, context).result as { error: string }).error, /inconnu/);
});

test('les comparaisons numériques excluent les propriétés absentes, vides, booléennes ou non numériques', () => {
  const values: (PropValue | undefined)[] = [undefined, null, '', '   ', false, true, 'inconnu', '0x10', 0, '750,5', 1500];
  const store = new PropertyStore(values.length);
  values.forEach((value, index) => store.set(index, value === undefined ? {} : { CO2: value }));
  store.finalize();
  const context: ToolContext = {
    store, count: values.length, keys: values.map((_, index) => String(index)),
    labelOf: (index) => String(index), selection: new Set(), select: () => {},
  };
  const count = (op: 'less' | 'greater', value?: PropValue) => (runTool('find_elements', {
    filters: [{ property: 'CO2', op, value }],
  }, context).result as { count: number }).count;
  assert.equal(count('less', 1000), 2);
  assert.equal(count('greater', -1), 3);
  for (const invalid of [undefined, null, '', '   ', false, true, 'inconnu', '0x10']) {
    assert.equal(count('less', invalid), 0);
    assert.equal(count('greater', invalid), 0);
  }
});

test('le message système résume les propriétés sans dépasser quelques milliers de caractères', () => {
  const { store } = sampleContext();
  const summary = summarizeProperties(store);
  assert.match(summary, /- Niveau \[verrouillée\] : RDC \(3\), R\+1 \(2\) ; non défini \(1\)/);
  assert.match(summary, /Pset_WallCommon \(2 éléments\) : FireRating/);
  assert.match(summary, /Qto_WallBaseQuantities \[verrouillée\] \(2 éléments\) : NetVolume/);
  const prompt = buildSystemPrompt({ fileName: 'test.glb', count: 6, store });
  assert.match(prompt, /« test.glb », 6 éléments, 5 avec des propriétés/);
  assert.match(prompt, /Champs verrouillés .* : Classe IFC, Niveau, Matériaux, Qto_\*/);
  // Protocole JSON en texte, une ligne par outil ; la correspondance des phrases est passée aux commandes (intent.ts).
  assert.match(prompt, /\{"tool": "<nom>", "args": \{…\}\}.*\{"answer": "<texte>"\}/);
  assert.match(prompt, /^- select_elements\(filters, scope\?, isolate\?, highlight\?\) : Sélectionne et cadre/m);
  assert.doesNotMatch(prompt, /affiche que X|isolated vaut true|"properties":/);
  // Avant : ≈ 5 400 caractères de message système + ≈ 8 500 de définitions d'outils à chaque étape, pour ce modèle.
  assert.ok(prompt.length < 7000, `message système de ${prompt.length} caractères, sans définitions d’outils à part`);

  // Un modèle aux valeurs toutes différentes ne liste que des exemples, et la taille reste bornée.
  const wide = new PropertyStore(3000);
  for (let i = 0; i < 3000; i++) {
    const props: Record<string, PropValue> = { Identifiant: `ID-${i}` };
    for (let p = 0; p < 80; p++) props[`Prop ${p}`] = i % 7;
    for (let c = 0; c < 60; c++) props[`Pset_${c} / Valeur`] = i;
    wide.set(i, props);
  }
  wide.finalize();
  const wideSummary = summarizeProperties(wide);
  assert.ok(wideSummary.length < 8000, `résumé de ${wideSummary.length} caractères`);
  assert.match(wideSummary, /et 41 autres propriétés générales/);
  assert.match(wideSummary, /et 30 autres catégories/);

  // Des catégories portées par un seul élément (un jeu de propriétés par porte) sont comptées, pas listées.
  const doors = new PropertyStore(400);
  for (let i = 0; i < 400; i++) {
    const props: Record<string, PropValue> = { 'Classe IFC': 'IfcDoor', 'Pset_DoorCommon / IsExternal': i % 2 === 0 };
    props[`Porte ${i} / PanelOperation`] = 'SWING';
    doors.set(i, props);
  }
  doors.finalize();
  const doorSummary = summarizeProperties(doors);
  assert.match(doorSummary, /^- Pset_DoorCommon \(400 éléments\) : IsExternal$/m);
  assert.match(doorSummary, /et 400 catégories rares, portées chacune par moins de 4 éléments/);
  assert.doesNotMatch(doorSummary, /Porte 12 /);
  assert.ok(doorSummary.length < 1500, `résumé de ${doorSummary.length} caractères`);
  assert.match(wideSummary, /Identifiant : plus de 20 valeurs distinctes, ex\. ID-0/);
});

test('trimHistory garde le message système et des échanges complets', () => {
  const messages: Message[] = [{ role: 'system', content: 'S' }];
  for (let i = 0; i < 30; i++) {
    messages.push({ role: 'user', content: `q${i}` });
    messages.push({ role: 'assistant', content: '{"tool":"count_by","args":{"property":"Niveau"}}' });
    messages.push({ role: 'user', content: `[Résultat de count_by] {}` });
    messages.push({ role: 'assistant', content: `{"answer":"r${i}"}` });
  }
  const trimmed = trimHistory(messages);
  assert.equal(trimmed[0].role, 'system');
  assert.equal(trimmed[1].content.startsWith('q'), true, 'un échange commence par une question, jamais par un résultat');
  assert.ok(trimmed.length <= 41);
  assert.equal(trimmed[trimmed.length - 1], messages[messages.length - 1]);
});

test('trimHistory garde le tour en cours en entier, même plus long que la limite', () => {
  const messages: Message[] = [{ role: 'system', content: 'S' }, { role: 'user', content: 'ancienne' }, { role: 'assistant', content: '{"answer":"ok"}' }];
  const turnStart = messages.length;
  messages.push({ role: 'user', content: 'question' });
  for (let i = 0; i < 25; i++) messages.push({ role: 'assistant', content: '{"tool":"list_properties","args":{}}' }, { role: 'user', content: '[Résultat de list_properties] {}' });
  const trimmed = trimHistory(messages, turnStart);
  assert.deepEqual(trimmed.slice(0, 2).map((message) => message.content), ['S', 'question'], 'il envoyait le message système seul');
  assert.equal(trimmed.length, 1 + messages.length - turnStart);
});

test('les définitions d’outils sont au format OpenAI et nomment des outils implémentés', () => {
  const names = TOOL_DEFINITIONS.map((tool) => tool.function.name);
  assert.deepEqual(names, ['list_properties', 'count_by', 'find_elements', 'get_element', 'select_elements', 'set_visibility', 'compute', 'get_view_settings', 'update_view', 'set_property', 'plan_dates']);
  for (const tool of TOOL_DEFINITIONS) {
    assert.equal(tool.type, 'function');
    assert.equal(tool.function.parameters.type, 'object');
    for (const [name, schema] of Object.entries(tool.function.parameters.properties)) {
      assert.ok((schema as { description?: string }).description, `${tool.function.name}.${name} sans description`);
    }
  }
});

test('compactHistory abrège les résultats d’outils des tours précédents', () => {
  const long = JSON.stringify({ elements: Array.from({ length: 50 }, (_, i) => ({ label: `Élément ${i}` })) });
  const messages: Message[] = [
    { role: 'system', content: 'S' },
    { role: 'user', content: 'q' },
    { role: 'assistant', content: '{"tool":"find_elements","args":{"filters":[]}}' },
    { role: 'user', content: `[Résultat de find_elements] ${long}` },
    { role: 'assistant', content: '{"answer":"r"}' },
  ];
  compactHistory(messages);
  const tool = messages[3];
  assert.ok(tool.content.length < 300, `${tool.content.length} caractères`);
  assert.ok(tool.content.startsWith(`[Résultat de find_elements] ${long.slice(0, 100)}`));
  assert.match(tool.content, /abrégé/);
  assert.equal(messages[4].content, '{"answer":"r"}');
});

test('compileExpression : arithmétique, comparaisons, logique, fonctions, erreurs', () => {
  const resolve = (name: string) => ({ volume: 'Qto / NetVolume', l: 'L', h: 'H', porteur: 'Porteur', feu: 'Feu', classe: 'Classe IFC' })[name.toLowerCase()] ?? name;
  const props: Record<string, PropValue> = { 'Qto / NetVolume': 5.6, L: 10, H: 2.8, Porteur: true, Feu: '', 'Classe IFC': 'IfcWall' };
  const lookup = (path: string) => props[path];
  const evaluate = (text: string) => compileExpression(text, resolve).evaluate(lookup);
  assert.ok(Math.abs(evaluate('[volume] - [L] * [H] * 0.2') as number) < 1e-9);
  assert.equal(evaluate('round([L] / 3, 2)'), 3.33);
  assert.equal(evaluate('abs(-[L]) + min([L], [H]) + max(1, 2)'), 14.8);
  assert.equal(evaluate('[porteur] == true and [feu] == null'), true);
  assert.equal(evaluate('[classe] == "ifcwall" and not ([L] < 5 or [H] > 3)'), true);
  assert.equal(evaluate('[L] >= 10 and [L] != 11'), true);
  assert.equal(evaluate('[Inconnue] == null'), true, 'une propriété absente vaut null');
  assert.equal(evaluate('1,5 + 1'), 2.5, 'virgule décimale acceptée');
  assert.deepEqual(compileExpression('[volume] + [L]', resolve).paths, ['Qto / NetVolume', 'L']);
  assert.throws(() => compileExpression('[L] +', resolve), /incomplète/);
  assert.throws(() => compileExpression('volume * 2', resolve), /crochets/);
  assert.throws(() => compileExpression('[L] + (2', resolve), /parenthèse/);
  assert.throws(() => compileExpression('[L] $ 2', resolve), /inattendu/);
});

test('compute : sommes et conditions calculées par le viewer, pas par le modèle', () => {
  const { context } = sampleContext();
  const total = runTool('compute', { filters: [{ property: 'Classe IFC', op: 'equals', value: 'IfcWall' }], expression: '[NetVolume]' }, context);
  const sum = total.result as { computed: number; skipped: number; sum: number; mean: number; min: number; max: number; examples: { label: string; value: number }[] };
  assert.equal(sum.computed, 2);
  assert.equal(sum.sum, 7.7);
  assert.equal(sum.mean, 3.85);
  assert.deepEqual([sum.min, sum.max], [2.1, 5.6]);
  assert.deepEqual(sum.examples.map((item) => [item.label, item.value]), [['Mur A', 5.6], ['Mur B', 2.1]]);
  assert.equal(total.note, 'Calcul sur 2 éléments : somme 7,7');

  // Éléments sans la propriété : ignorés et comptés, pas inventés.
  const all = runTool('compute', { filters: [], expression: '[NetVolume] * 2' }, context).result as { computed: number; skipped: number; note: string };
  assert.equal(all.computed, 2);
  assert.equal(all.skipped, 4);
  assert.match(all.note, /4 éléments ignorés/);

  // Condition logique entre propriétés : murs sans résistance au feu.
  const check = runTool('compute', { filters: [], where: '[Classe IFC] == "IfcWall" and [FireRating] == null' }, context);
  const found = check.result as { matching: number; examples: { label: string }[] };
  assert.equal(found.matching, 1);
  assert.equal(found.examples[0].label, 'Mur B');
  assert.equal(check.note, 'Condition vraie pour 1 élément sur 6');

  // Formule et condition ensemble : seuls les éléments retenus sont calculés.
  const both = runTool('compute', { filters: [], expression: '[NetVolume]', where: '[NetVolume] > 3' }, context).result as { matching: number; sum: number };
  assert.deepEqual([both.matching, both.sum], [1, 5.6]);

  assert.match(runTool('compute', { filters: [], expression: '[Inexistante] + 1' }, context).note, /introuvable/);
  assert.match(runTool('compute', { filters: [], expression: '[NetVolume] +' }, context).note, /illisible/);
  assert.match(runTool('compute', { filters: [] }, context).note, /manquante/);
});

test('set_visibility masque, réaffiche ou montre tout sans toucher à la sélection', () => {
  const { context, visibility, selected, shownAllCount } = sampleContext();
  const hidden = runTool('set_visibility', { filters: [{ property: 'Niveau', op: 'equals', value: 'R+1' }], visible: false }, context);
  assert.deepEqual(visibility, [[[2, 3], false]]);
  assert.equal(hidden.note, '2 éléments masqués');
  runTool('set_visibility', { filters: [{ property: 'Niveau', op: 'equals', value: 'R+1' }], visible: true }, context);
  assert.deepEqual(visibility[1], [[2, 3], true]);
  assert.equal(runTool('set_visibility', { filters: [], showAll: true }, context).note, 'Toute la maquette est réaffichée');
  assert.equal(shownAllCount(), 1);
  assert.match(runTool('set_visibility', { filters: [{ property: 'Niveau', op: 'equals', value: 'R+9' }], visible: false }, context).note, /Aucun élément/);
  assert.equal(selected.length, 0, 'la sélection n’a pas bougé');
});

test('les booléens envoyés en texte (« "true" », Llama) comptent comme des booléens', () => {
  // « affiche que les éléments en R1 » : le modèle envoyait isolate:"true", ignoré, et ne faisait que sélectionner.
  const { context, selected, isolated, visibility, shownAllCount } = sampleContext();
  const isolatedOutcome = runTool('select_elements', { filters: [{ property: 'Niveau', op: 'equals', value: 'R+1' }], isolate: 'true' }, context);
  assert.deepEqual(selected, [[2, 3]]);
  assert.deepEqual(isolated, [true]);
  assert.equal(isolatedOutcome.note, '2 éléments isolés');
  assert.equal((isolatedOutcome.result as { isolated: boolean }).isolated, true);

  runTool('select_elements', { filters: [{ property: 'Niveau', op: 'equals', value: 'R+1' }], isolate: 'false' }, context);
  assert.deepEqual(isolated[1], false);
  assert.equal(runTool('select_elements', { filters: [{ property: 'Niveau', op: 'equals', value: 'R+1' }], highlight: 'True' }, context).note, '2 éléments mis en évidence');

  // « masque X » avec visible:"false" réaffichait X au lieu de le masquer.
  assert.equal(runTool('set_visibility', { filters: [{ property: 'Niveau', op: 'equals', value: 'R+1' }], visible: 'false' }, context).note, '2 éléments masqués');
  assert.deepEqual(visibility[0], [[2, 3], false]);
  runTool('set_visibility', { filters: [], showAll: 'true' }, context);
  assert.equal(shownAllCount(), 1);
});

test('les autres écarts courants des modèles sont tolérés : liste réduite, opérateur en symbole, « sélection »', () => {
  const { context, rulesOf } = sampleContext();
  // Un filtre seul au lieu d'une liste, « >= » au lieu de greater_or_equal (accepté par les règles, pas par les filtres).
  const big = runTool('find_elements', { filters: { property: 'NetVolume', op: '>=', value: 5.6 } }, context).result as { count: number };
  assert.equal(big.count, 1);
  // « sélection » avec accent visait toute la maquette.
  assert.equal((runTool('count_by', { property: 'Niveau', scope: 'sélection' }, context).result as { total: number }).total, 2);

  // update_view : règle seule, enabled et opacité en texte, condition seule en symbole, regroupement en texte simple.
  let grouped: string[] = [];
  context.groupBy = (paths) => { grouped = paths; };
  const outcome = runTool('update_view', { rules: { id: 'beton', enabled: 'true', conditions: { property: 'Matériaux', op: '=', value: 'Béton' }, opacity: '0.5' }, groupBy: 'Niveau' }, context);
  assert.equal(outcome.note, 'Présentation mise à jour : règles et regroupement');
  assert.deepEqual(rulesOf().map((rule) => [rule.id, rule.enabled, rule.opacity, rule.conditions[0].op]), [['beton', true, 0.5, 'equals']]);
  assert.deepEqual(grouped, ['Niveau']);
  // Sans « enabled », la règle ajoutée est active (elle était refusée).
  runTool('update_view', { rules: [{ id: 'bois', conditions: [{ property: 'Matériaux', op: 'equals', value: 'Bois' }], color: '#00ff00' }] }, context);
  assert.equal(rulesOf().find((rule) => rule.id === 'bois')?.enabled, true);
});

test('sans résultat, les valeurs présentes de la propriété filtrée accompagnent l’erreur', () => {
  // « R1 » au lieu de « R+1 » : le modèle corrige d'après existingValues, sans appel count_by de plus.
  const { context } = sampleContext();
  const outcome = runTool('select_elements', { filters: [{ property: 'Niveau', op: 'equals', value: 'R1' }], isolate: true }, context);
  assert.equal(outcome.note, 'Aucun élément concerné');
  assert.deepEqual((outcome.result as { existingValues: Record<string, string[]> }).existingValues, { Niveau: ['RDC', 'R+1'] });
});

test('select_elements avec highlight atténue le reste par deux règles empilées, retirables par id', () => {
  const { context, selected, isolated, rulesOf } = sampleContext();
  const outcome = runTool('select_elements', { filters: [{ property: 'Matériaux', op: 'equals', value: 'Béton' }], highlight: true }, context);
  assert.deepEqual(selected, [[0, 3, 4]]);
  assert.deepEqual(isolated, [false]);
  assert.equal(outcome.note, '3 éléments mis en évidence');
  const rules = rulesOf();
  assert.deepEqual(rules.map((rule) => rule.id), ['assistant-dim-others', 'assistant-highlight']);
  assert.deepEqual(rules[0].conditions, []);
  assert.equal(rules[0].opacity, 0.15);
  assert.deepEqual(rules[1].conditions, [{ property: 'Matériaux', op: 'equals', value: 'Béton' }]);
  assert.equal(rules[1].opacity, 1);
  // Le résultat donne les identifiants des règles posées et les noms des éléments visés.
  assert.deepEqual((outcome.result as { rules: string[] }).rules, ['assistant-dim-others', 'assistant-highlight']);
  assert.deepEqual((outcome.result as { elements: string[] }).elements, ['Mur A', 'Dalle', 'Poteau']);
  // Une seconde mise en évidence remplace la précédente sans l'empiler.
  runTool('select_elements', { filters: [{ property: 'Niveau', op: 'equals', value: 'RDC' }], highlight: true }, context);
  assert.equal(rulesOf().length, 2);
  assert.deepEqual(rulesOf()[1].conditions, [{ property: 'Niveau', op: 'equals', value: 'RDC' }]);
  // Les règles de l'utilisateur restent, en dessous.
  context.setAppearanceRules!([{ id: 'u1', enabled: true, conditions: [], color: '#ff0000' }, ...rulesOf()]);
  runTool('select_elements', { filters: [{ property: 'Classe IFC', op: 'equals', value: 'IfcDoor' }], highlight: true }, context);
  assert.deepEqual(rulesOf().map((rule) => rule.id), ['u1', 'assistant-dim-others', 'assistant-highlight']);
  // Dans la sélection : le périmètre ne s'exprime pas en conditions, une règle par identifiant le remplace (il disait « mis en évidence » sans rien faire).
  context.setAppearanceRules!([]);
  const inSelection = runTool('select_elements', { filters: [], scope: 'selection', highlight: true }, context);
  assert.equal(inSelection.note, '2 éléments mis en évidence');
  assert.deepEqual(rulesOf().map((rule) => [rule.id, rule.conditions]), [
    ['assistant-dim-others', []],
    ['assistant-highlight', [{ property: '#id', op: 'equals', value: 'a' }]],
    ['assistant-highlight-2', [{ property: '#id', op: 'equals', value: 'b' }]],
  ]);
  // Sans règles disponibles, le résultat ne prétend pas avoir mis en évidence.
  const plain = { ...context, setAppearanceRules: undefined };
  const refused = runTool('select_elements', { filters: [], highlight: true }, plain);
  assert.equal((refused.result as { highlighted: boolean }).highlighted, false);
  assert.match(refused.note, /sélectionnés/);
});

test('set_visibility sans visible ni showAll demande au lieu de réafficher', () => {
  const { context, visibility } = sampleContext();
  const outcome = runTool('set_visibility', { filters: [{ property: 'Niveau', op: 'equals', value: 'R+1' }] }, context);
  assert.match((outcome.result as { error: string }).error, /visible/);
  assert.deepEqual(visibility, []);
});

test('les éléments cités réduisent la cible de chaque outil à filtres, y compris les calculs et les écritures', () => {
  const store = new PropertyStore(3);
  ['Mur pignon est', 'Mur pignon est', 'Dalle'].forEach((label, i) => store.set(i, { Niveau: ['RDC', 'R+1', 'R+1'][i], Longueur: 10 + i }, label));
  store.finalize();
  const edits = new PropertyEdits(store, () => {});
  const context: ToolContext = {
    store, count: 3, keys: ['k0', 'k1', 'k2'], labelOf: (i) => store.labelOf(i)!, selection: new Set(), select: () => {},
    mentioned: new Set([1]), writeProperties: (updates) => edits.setMany(updates),
  };
  const byName = [{ property: '#nom', op: 'equals', value: 'Mur pignon est' }];
  assert.equal((runTool('find_elements', { filters: byName }, context).result as { count: number }).count, 1);
  assert.equal((runTool('compute', { filters: byName, expression: '[Longueur]' }, context).result as { sum: number }).sum, 11);
  runTool('set_property', { filters: byName, property: 'Lot', value: 'GO' }, context);
  assert.deepEqual([0, 1].map((i) => store.propsOf(i)?.Lot), [undefined, 'GO']);
});

test('dryRun calcule l’écriture sans rien écrire : nombre, propriété et exemples de nouvelles valeurs', () => {
  const { context, store, edits } = writableContext();
  const preview = runTool('set_property', { filters: [{ property: 'Classe IFC', op: 'equals', value: 'IfcWall' }], property: 'Lot', value: 'GO', dryRun: 'true' }, context);
  const result = preview.result as { dryRun: boolean; count: number; created: boolean; sample: { element: string; before: unknown; after: unknown }[] };
  assert.deepEqual([result.dryRun, result.count, result.created], [true, 2, true]);
  assert.deepEqual(result.sample[0], { element: 'Mur A', before: null, after: 'GO' });
  assert.equal(store.paths.includes('Lot'), false);
  assert.equal(edits.canUndo, false);
  const dates = runTool('plan_dates', { filters: [], start: '2026-01-05', end: '2026-12-18', minDays: 10, maxDays: 20, dryRun: true }, context).result as { dryRun: boolean; elements: number; planning?: unknown };
  assert.deepEqual([dates.dryRun, dates.elements, dates.planning], [true, 6, undefined]);
  assert.equal(store.paths.includes('Planning / Date début'), false);
});

/** Contexte où les outils peuvent écrire, par le même historique annulable que l'application. */
function writableContext() {
  const sample = sampleContext();
  const edits = new PropertyEdits(sample.store, () => {});
  const plannings: [string, string][] = [];
  sample.context.writeProperties = (updates) => edits.setMany(updates);
  sample.context.openPlanning = (start, end) => { plannings.push([start, end]); return 6; };
  return { ...sample, edits, plannings };
}

test('set_property crée ou modifie une propriété, calcule par élément et refuse les champs verrouillés', () => {
  const { context, store, edits } = writableContext();
  const walls = [{ property: 'Classe IFC', op: 'equals', value: 'IfcWall' }];
  const added = runTool('set_property', { filters: walls, property: 'Lot / Nom', value: 'Gros œuvre' }, context);
  assert.equal(added.note, '« Lot / Nom » ajoutée sur 2 éléments');
  assert.equal((added.result as { created: boolean }).created, true);
  assert.equal(store.propsOf(0)?.['Lot / Nom'], 'Gros œuvre');
  assert.equal(store.propsOf(2)?.['Lot / Nom'], undefined);

  // Nom approché d'une propriété existante : on l'écrit, sans créer de doublon.
  const renamed = runTool('set_property', { filters: walls, property: 'lot/nom', value: 'GO' }, context);
  assert.equal((renamed.result as { created: boolean }).created, false);
  assert.equal(store.propsOf(1)?.['Lot / Nom'], 'GO');
  assert.equal(store.paths.filter((path) => path.toLowerCase().startsWith('lot')).length, 1);

  const doubled = runTool('set_property', { filters: [{ property: 'NetVolume', op: 'present' }], property: 'Volume double', expression: '[NetVolume] * 2' }, context);
  assert.equal((doubled.result as { count: number }).count, 2);
  assert.equal(store.propsOf(0)?.['Volume double'], 11.2);

  assert.match((runTool('set_property', { filters: walls, property: 'niveau', value: 'R+3' }, context).result as { error: string }).error, /verrouillée/);
  assert.match((runTool('set_property', { filters: walls, property: '#nom', value: 'X' }, context).result as { error: string }).error, /ne s’écrivent pas/);
  assert.match((runTool('set_property', { filters: walls, property: 'Lot / Nom' }, context).result as { error: string }).error, /value ou expression/);

  edits.undo();
  assert.equal(store.paths.includes('Volume double'), false);
  assert.equal(store.propsOf(1)?.['Lot / Nom'], 'GO');
});

test('set_property garde le type de la propriété : un nombre tapé en texte reste un nombre', () => {
  const { context, store } = writableContext();
  const walls = [{ property: 'Classe IFC', op: 'equals', value: 'IfcWall' }];
  runTool('set_property', { filters: walls, property: 'Épaisseur (m)', value: '0,2' }, context);
  assert.equal(store.propsOf(0)?.['Épaisseur (m)'], 0.2, 'une propriété nouvelle prend le type du texte');
  runTool('set_property', { filters: walls, property: 'Épaisseur (m)', value: '0,25' }, context);
  assert.equal(store.propsOf(1)?.['Épaisseur (m)'], 0.25);
  const refused = runTool('set_property', { filters: walls, property: 'Épaisseur (m)', value: 'épais' }, context);
  assert.match((refused.result as { error: string }).error, /« épais » n’est pas un nombre/);
  assert.equal(store.propsOf(0)?.['Épaisseur (m)'], 0.25, 'rien n’est écrit');
  runTool('set_property', { filters: walls, property: 'Pset_WallCommon / FireRating', value: 120 }, context);
  assert.equal(store.propsOf(0)?.['Pset_WallCommon / FireRating'], '120', 'un texte reste un texte');
});

test('plan_dates écrit des dates ordonnées par étage, dans le chantier, en une étape annulable, puis ouvre le planning', () => {
  const { context, store, edits, plannings } = writableContext();
  const args = { filters: [], start: '04/01/2026', end: '2027-12-12', minDays: '15', maxDays: 45, orderBy: 'Niveau', order: ['RDC', 'R+1'] };
  const outcome = runTool('plan_dates', args, context);
  const result = outcome.result as { elements: number; periods: { value: string; elements: number }[]; planning: { opened: boolean; tasks: number }; from: string; to: string };
  assert.equal(outcome.note, 'Dates de planning écrites sur 6 éléments (3 périodes)');
  assert.deepEqual(result.periods.map((period) => [period.value, period.elements]), [['RDC', 3], ['R+1', 2], ['(non défini)', 1]]);
  assert.deepEqual(result.planning, { opened: true, tasks: 6 });
  assert.deepEqual(plannings, [['Planning / Date début', 'Planning / Date fin']]);
  assert.equal(result.from, '2026-01-04');
  assert.equal(result.to, '2027-12-12', 'la dernière tâche finit le jour de fin du chantier');

  const day = (index: number, path: string) => parseScheduleDate(store.propsOf(index)?.[path]);
  const [first, last] = [parseScheduleDate('2026-01-04'), parseScheduleDate('2027-12-12')];
  for (let index = 0; index < 6; index++) {
    const start = day(index, 'Planning / Date début'), end = day(index, 'Planning / Date fin');
    assert.ok(start >= first && end <= last, `élément ${index} hors du chantier`);
    assert.ok(end - start + 1 >= 15 && end - start + 1 <= 45, `élément ${index} : durée ${end - start + 1} j`);
  }
  assert.equal(day(0, 'Planning / Date début'), first);
  // Le rez-de-chaussée (éléments 0, 1, 4) commence avant le R+1 (2, 3).
  assert.ok(Math.max(...[0, 1, 4].map((i) => day(i, 'Planning / Date début'))) < Math.min(...[2, 3].map((i) => day(i, 'Planning / Date début'))));

  // Mêmes arguments, mêmes dates : rien ne change.
  assert.ok((runTool('plan_dates', args, context).result as { unchanged?: string }).unchanged);
  edits.undo();
  assert.equal(store.paths.includes('Planning / Date début'), false);
  assert.equal(store.paths.includes('Planning / Date fin'), false);

  assert.match((runTool('plan_dates', { ...args, maxDays: 900 }, context).result as { error: string }).error, /dépasse la durée du chantier/);
  assert.match((runTool('plan_dates', { ...args, start: 'janvier' }, context).result as { error: string }).error, /illisible/);
});

test('plan_dates construit du bas vers le haut d’après la hauteur réelle des étages, quels que soient leurs noms', () => {
  // Noms qui ne se trient pas d'eux-mêmes : F.G.L (terrain fini), GF (rez), 1F, 2F, RF (toiture).
  // Les éléments 9 et 10 n'ont pas de niveau.
  const levels = ['1F', 'GF', 'RF', 'F.G.L', '2F', 'GF', '1F', 'GF', 'GF', '', ''];
  // Bas de chaque élément ; une fondation du GF descend sous le terrain, les éléments 7 et 10 n'ont pas de géométrie.
  const bottoms = [3.2, 0.5, 9.6, 0, 6.4, -1.5, 3.5, undefined, 0.45, 3.3, undefined];
  const store = new PropertyStore(levels.length);
  levels.forEach((level, index) => store.set(index, level ? { Niveau: level } : { Nom: 'sans niveau' }, `élément ${index}`));
  store.finalize();
  const edits = new PropertyEdits(store, () => {});
  const context: ToolContext = {
    store, count: levels.length, keys: levels.map((_, index) => `k${index}`), labelOf: (index) => `élément ${index}`,
    selection: new Set(), select: () => {}, writeProperties: (updates) => edits.setMany(updates), heightOf: (index) => bottoms[index],
  };
  const args = { filters: [], start: '2026-01-04', end: '2027-12-12', minDays: 15, maxDays: 45, orderBy: ['Niveau'] };
  const periods = (outcome: { result: unknown }) => (outcome.result as { periods: { value: string }[] }).periods.map((period) => period.value);
  const outcome = runTool('plan_dates', args, context);
  assert.deepEqual(periods(outcome), ['F.G.L', 'GF', '1F', '2F', 'RF', '(non défini)']);
  assert.match((outcome.result as { placedByHeight: string }).placedByHeight, /1 élément/);

  // Dans un étage aussi, du bas vers le haut ; l'élément sans géométrie passe après les autres.
  // L'élément 9, sans niveau, rejoint le 1F où il est posé ; le 10, sans niveau ni géométrie, finit le chantier.
  const start = (index: number) => parseScheduleDate(store.propsOf(index)?.['Planning / Date début']);
  const sequence = [3, 5, 8, 1, 7, 0, 9, 6, 4, 2, 10].map(start);
  assert.ok(sequence.every((day, i) => i === 0 || sequence[i - 1] < day), sequence.join(', '));

  // Un ordre dicté par l'utilisateur l'emporte ; les autres étages suivent, du plus bas au plus haut.
  assert.deepEqual(periods(runTool('plan_dates', { ...args, order: ['RF'] }, context)), ['RF', 'F.G.L', 'GF', '1F', '2F', '(non défini)']);
});

test('plan_dates avec daysPerGroup : une période par étage, à la suite, du bas vers le haut, mêmes dates pour tout l’étage', () => {
  // Trois étages dont les noms ne se trient pas d'eux-mêmes ; l'élément 5 n'a pas d'étage mais il est posé au 1F.
  const levels = ['1F', 'GF', '2F', 'GF', '1F', ''];
  const bottoms = [3.2, 0, 6.4, 0.2, 3.1, 3.5];
  const store = new PropertyStore(levels.length);
  levels.forEach((level, index) => store.set(index, level ? { Niveau: level } : { Nom: 'sans niveau' }, `élément ${index}`));
  store.finalize();
  const edits = new PropertyEdits(store, () => {});
  const opened: (boolean | undefined)[] = [];
  const context: ToolContext = {
    store, count: levels.length, keys: levels.map((_, index) => `k${index}`), labelOf: (index) => `élément ${index}`, selection: new Set(), select: () => {},
    writeProperties: (updates) => edits.setMany(updates), heightOf: (index) => bottoms[index], openPlanning: (_start, _end, written) => { opened.push(written); return 3; },
  };
  const outcome = runTool('plan_dates', { filters: [], start: '2027-03-02', daysPerGroup: 21, orderBy: ['Niveau'] }, context);
  const result = outcome.result as { from: string; to: string; daysPerGroup: number; periods: { value: string; elements: number; from: string; to: string }[] };
  assert.deepEqual(result.periods, [
    { value: 'GF', elements: 2, from: '2027-03-02', to: '2027-03-22' },
    { value: '1F', elements: 3, from: '2027-03-23', to: '2027-04-12' },
    { value: '2F', elements: 1, from: '2027-04-13', to: '2027-05-03' },
  ]);
  assert.deepEqual([result.from, result.to, result.daysPerGroup], ['2027-03-02', '2027-05-03', 21]);
  const dates = (index: number) => [store.propsOf(index)?.['Planning / Date début'], store.propsOf(index)?.['Planning / Date fin']];
  assert.deepEqual([0, 4, 5].map(dates), Array(3).fill(['2027-03-23', '2027-04-12']), 'tout le 1F, et l’élément posé dessus, partagent ses dates');
  assert.deepEqual(dates(3), ['2027-03-02', '2027-03-22']);
  assert.deepEqual(opened, [true], 'le planning est ouvert après une écriture annulable');
  assert.equal(answerFor('plan_dates', {}, outcome).text, 'Dates de début et de fin écrites sur 6 éléments, du 02/03/2027 au 03/05/2027, 21 jours par valeur de « Niveau ». Planning 4D ouvert (3 tâches).');

  // daysPerGroup donne toutes les dates : end, minDays, maxDays et un second orderBy sont ignorés, et le résultat le dit.
  const both = runTool('plan_dates', { filters: [], start: '2027-03-02', end: '2027-03-10', minDays: 2, maxDays: 3, daysPerGroup: 21, orderBy: ['Niveau', 'Nom'] }, context).result as { to: string; ignored: string };
  assert.equal(both.to, '2027-05-03');
  assert.equal(both.ignored, 'Sans effet avec daysPerGroup : end, minDays, maxDays, orderBy après « Niveau ».');

  // Sans orderBy, daysPerGroup n'a pas de groupes : refusé avant toute écriture.
  edits.undo();
  const refused = runTool('plan_dates', { filters: [], start: '2027-03-02', daysPerGroup: 21 }, context).result as { error: string };
  assert.equal(refused.error, 'plan_dates — orderBy : argument obligatoire avec daysPerGroup (la propriété dont chaque valeur forme un groupe, ex. le niveau).');
  assert.match((runTool('plan_dates', { filters: [], start: '2027-03-02', daysPerGroup: 21, orderBy: [] }, context).result as { error: string }).error, /orderBy : argument obligatoire avec daysPerGroup/);
  assert.match((runTool('plan_dates', { filters: [], start: '2027-03-02', daysPerGroup: 0, orderBy: ['Niveau'] }, context).result as { error: string }).error, /daysPerGroup doit être un nombre de jours/);
  assert.equal(store.paths.includes('Planning / Date début'), false);
});

test('plan_dates sans daysPerGroup demande toujours end, minDays et maxDays, avec les mêmes messages', () => {
  const { context } = writableContext();
  const error = (args: Record<string, unknown>) => (runTool('plan_dates', { filters: [], ...args }, context).result as { error: string }).error;
  assert.equal(error({ end: '2027-12-12', minDays: 15, maxDays: 45 }), 'plan_dates — start : argument obligatoire manquant.');
  assert.equal(error({ start: '2026-01-04', minDays: 15, maxDays: 45 }), 'plan_dates — end : argument obligatoire manquant.');
  assert.equal(error({ start: '2026-01-04', end: '2027-12-12', maxDays: 45 }), 'plan_dates — minDays : argument obligatoire manquant.');
  assert.equal(error({ start: '2026-01-04', end: '2027-12-12', minDays: 15 }), 'plan_dates — maxDays : argument obligatoire manquant.');
});

test('count_by avec filters ne compte que les éléments qui les vérifient', () => {
  const { context } = sampleContext();
  const walls = [{ property: 'Classe IFC', op: 'equals', value: 'IfcWall' }];
  const outcome = runTool('count_by', { property: 'Matériaux', filters: walls }, context);
  const result = outcome.result as { total: number; values: { value: unknown; count: number }[] };
  assert.equal(result.total, 2);
  assert.deepEqual(result.values, [{ value: 'Béton', count: 1 }, { value: null, count: 1 }]);
  assert.equal(answerFor('count_by', { property: 'Matériaux', filters: walls }, outcome).text, 'Répartition par « Matériaux » des éléments Classe IFC = IfcWall : 2 éléments, 2 valeurs.');
  const several = [{ property: 'Matériaux', op: 'equals', value: 'Béton' }, { property: 'FireRating', op: 'missing' }];
  assert.equal(answerFor('count_by', { property: 'Niveau', filters: several }, runTool('count_by', { property: 'Niveau', filters: several }, context)).text, 'Répartition par « Niveau » des éléments Matériaux = Béton et FireRating absent : 2 éléments, 2 valeurs.');
  // Filtres et sélection se combinent ; une valeur absente du modèle donne les valeurs présentes.
  assert.equal((runTool('count_by', { property: 'Niveau', filters: [{ property: 'Matériaux', value: 'Béton' }], scope: 'selection' }, context).result as { total: number }).total, 1);
  const none = runTool('count_by', { property: 'Niveau', filters: [{ property: 'Classe IFC', value: 'IfcWindow' }] }, context).result as { error: string; existingValues: Record<string, string[]> };
  assert.match(none.error, /Aucun élément ne vérifie ces filtres/);
  assert.ok(none.existingValues['Classe IFC'].includes('IfcWall'));
});

test('l’API des agents expose les outils du chat, en direct et par WebMCP', async () => {
  const { context, store } = writableContext();
  const api = createViewerApi(() => context);
  assert.deepEqual(api.tools.map((tool) => tool.name), TOOL_DEFINITIONS.map((tool) => tool.function.name));
  assert.equal((api.call('count_by', { property: 'Niveau' }).result as { total: number }).total, 6);
  assert.equal((api.call('count_by', '{"property":"Niveau"}').result as { total: number }).total, 6);
  assert.match((createViewerApi(() => null).call('count_by', { property: 'Niveau' }).result as { error: string }).error, /Aucun modèle/);

  const registered: { name: string; execute(args: Record<string, unknown>): Promise<{ content: { text: string }[] }> }[] = [];
  assert.equal(registerWebMcp(api, { registerTool: (tool: (typeof registered)[number]) => { registered.push(tool); } }), api.tools.length);
  const reply = await registered.find((tool) => tool.name === 'set_property')!.execute({ filters: [], property: 'Lot', value: 'A' });
  assert.equal(JSON.parse(reply.content[0].text).result.count, 6);
  assert.equal(store.propsOf(5)?.Lot, 'A');
  assert.equal(registerWebMcp(api, undefined), 0);
});

test('un service qui demande un compte n’est pas un service en panne', async (t) => {
  let status = 401;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'Connectez-vous pour continuer.' }, { status }));
  const account = (error: unknown) => error instanceof AssistantError && error.needsAccount;
  await assert.rejects(fetchStatus('/api/ai'), (error) => account(error));
  for (status of [403, 503]) await assert.rejects(fetchStatus('/api/ai'), (error) => !account(error));
});

test('serviceLine dit « injoignable » quand la vérification a échoué, au lieu de rester sur « connexion… »', () => {
  assert.equal(serviceLine('', false), 'Service d’IA : connexion…');
  assert.match(serviceLine('', true), /injoignable/);
  assert.equal(serviceLine('Workers AI', false), 'Service : Workers AI');
  assert.equal(serviceLine('Workers AI', true), 'Service : Workers AI', 'un fournisseur connu l’emporte');
});

test('l’API des agents plafonne ses résultats comme le chat et accepte dryRun', () => {
  const store = new PropertyStore(600);
  for (let i = 0; i < 600; i++) store.set(i, { Niveau: `N${i % 3}`, Description: `Élément numéro ${i} avec un texte assez long` }, `Élément ${i}`);
  store.finalize();
  const edits = new PropertyEdits(store, () => {});
  const context: ToolContext = { store, count: 600, keys: store.paths.map(String), labelOf: (i) => `Élément ${i}`, selection: new Set(), select: () => {}, writeProperties: (updates) => edits.setMany(updates) };
  const api = createViewerApi(() => context);
  const found = api.call('find_elements', { filters: [], properties: ['Description'], limit: 50 }).result as { count: number; truncated?: string };
  assert.equal(found.count, 600);
  assert.ok(JSON.stringify(found).length <= 8000);
  const listed = api.call('get_element', { query: 'Élément' }).result;
  assert.ok(JSON.stringify(listed).length <= 8000);
  const preview = api.call('set_property', { filters: [], property: 'Lot', value: 'A', dryRun: true }).result as { dryRun: boolean; count: number };
  assert.deepEqual([preview.dryRun, preview.count, edits.canUndo], [true, 600, false]);
  // Version 1 de window.viewerBim : filters absent vaut [] (tous) ; le chat, lui, doit le donner.
  assert.equal((api.call('select_elements', {}).result as { count: number }).count, 600);
  assert.match((runTool('select_elements', {}, context).result as { error: string }).error, /filters : argument obligatoire manquant/);
});

test('l’API des agents garde le comportement de la version 1 : filters facultatif, arguments en trop ignorés', () => {
  const { context, shownAllCount } = sampleContext();
  const api = createViewerApi(() => context);
  assert.equal((api.call('set_visibility', { showAll: true }).result as { error?: string }).error, undefined);
  assert.equal(shownAllCount(), 1);
  assert.equal((api.call('find_elements', {}).result as { count: number }).count, 6);
  assert.equal((api.call('count_by', { property: 'Niveau', foo: 1 }).result as { total: number }).total, 6);
  assert.equal((api.call('find_elements', '{"filters":[{"property":"Niveau","value":"RDC"}],"extra":true}').result as { count: number }).count, 3);
  assert.match((runTool('count_by', { property: 'Niveau', foo: 1 }, context).result as { error: string }).error, /argument inconnu/, 'the model path stays strict');
});

test('« Annuler » d’une action de l’assistant ne fait rien si les éléments ont été renumérotés depuis', () => {
  const visible = [true, true, true];
  const toasts: string[] = [];
  const calls: string[] = [];
  const app = {
    model: { count: 3, state: { isVisible: (i: number) => visible[i] } },
    revision: 1, selection: new Set([0]), isolated: false, appearanceRules: [], grouping: [], store: { paths: [] },
    setVisible: () => calls.push('visible'), select: () => calls.push('select'), setAppearanceRules: () => calls.push('rules'),
    groupBy: () => calls.push('group'), toggleIsolate: () => calls.push('isolate'), toast: (text: string) => toasts.push(text),
  };
  const restore = snapshotView(app as unknown as App);
  visible[1] = false;
  app.revision = 2;
  restore();
  assert.equal(calls.length, 0);
  assert.equal(toasts.length, 1);
  app.revision = 1;
  snapshotView(app as unknown as App)();
  assert.ok(calls.includes('select'), 'same numbering: restored');
});
