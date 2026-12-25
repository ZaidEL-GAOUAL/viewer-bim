import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PropertyStore } from '../src/data/metadata.ts';
import { checkRequirements, checkRequirementsJob, failuresCsv, parseIds, parseRequirementList, type IdsMapping } from '../src/data/requirements.ts';
import ifc from '../src/data/presets/quantites-ifc.json' with { type: 'json' };

const mapping = ifc as IdsMapping;

function store(): PropertyStore {
  const out = new PropertyStore(4);
  out.set(0, { 'Classe IFC': 'IfcWall', 'Pset_WallCommon / FireRating': 'REI60' }, 'Mur 1');
  out.set(1, { 'Classe IFC': 'IfcWall', 'Pset_WallCommon / FireRating': '' }, 'Mur 2');
  out.set(2, { 'Classe IFC': 'IfcWall' }, 'Mur 3');
  out.set(3, { 'Classe IFC': 'IfcSlab' }, 'Dalle');
  out.finalize();
  return out;
}

test('a required property: missing and empty fail, present passes, other elements are not concerned', () => {
  const rules = parseRequirementList('# murs\nClasse IFC = IfcWall -> Pset_WallCommon / FireRating');
  const failures = checkRequirements(store(), rules);
  assert.deepEqual(failures.map((failure) => [failure.element, failure.property, failure.required, failure.actual]), [
    [1, 'Pset_WallCommon / FireRating', 'renseignée', '(non défini)'],
    [2, 'Pset_WallCommon / FireRating', 'renseignée', '(non défini)'],
  ]);
  const valued = checkRequirements(store(), parseRequirementList('* -> Pset_WallCommon / FireRating = REI 60'));
  assert.equal(valued.length, 4, 'a required value must match: « REI60 » is not « REI 60 »');
  assert.throws(() => parseRequirementList('Classe IFC'), /éléments -> propriétés/);
  const csv = failuresCsv(failures, rules, ['a', 'b', 'c', 'd'], (i) => `Mur ${i + 1}`);
  assert.equal(csv.split('\r\n')[1], 'Classe IFC = IfcWall -> Pset_WallCommon / FireRating;Mur 2;b;Pset_WallCommon / FireRating;renseignée;(non défini)');
});

const IDS = `<?xml version="1.0" encoding="UTF-8"?>
<ids:ids xmlns:ids="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <ids:info><ids:title>Murs &amp; dalles</ids:title></ids:info>
  <ids:specifications>
    <ids:specification name="Murs coupe-feu" ifcVersion="IFC4">
      <ids:applicability minOccurs="0" maxOccurs="unbounded">
        <ids:entity><ids:name><ids:simpleValue>IFCWALL</ids:simpleValue></ids:name></ids:entity>
      </ids:applicability>
      <ids:requirements>
        <ids:property cardinality="required">
          <ids:propertySet><ids:simpleValue>Pset_WallCommon</ids:simpleValue></ids:propertySet>
          <ids:baseName><ids:simpleValue>FireRating</ids:simpleValue></ids:baseName>
        </ids:property>
        <ids:attribute cardinality="required"><ids:name><ids:simpleValue>Name</ids:simpleValue></ids:name></ids:attribute>
        <ids:material cardinality="required"/>
      </ids:requirements>
    </ids:specification>
    <ids:specification name="Classées" ifcVersion="IFC4">
      <ids:applicability><ids:classification><ids:system><ids:simpleValue>Uniclass</ids:simpleValue></ids:system></ids:classification></ids:applicability>
      <ids:requirements><ids:attribute><ids:name><ids:simpleValue>Description</ids:simpleValue></ids:name></ids:attribute></ids:requirements>
    </ids:specification>
  </ids:specifications>
</ids:ids>`;

test('an IDS with entity and property facets parses to the expected rules; unsupported facets are reported', () => {
  const { title, rules, unsupported } = parseIds(IDS, mapping);
  assert.equal(title, 'Murs & dalles');
  assert.deepEqual(rules, [{
    name: 'Murs coupe-feu',
    applies: [{ property: 'Classe IFC', op: 'equals', value: 'IFCWALL' }],
    requirements: [
      { property: 'Pset_WallCommon / FireRating', cardinality: 'required' },
      { property: '#nom', cardinality: 'required' },
    ],
  }]);
  assert.deepEqual(unsupported, [
    '« Murs coupe-feu » : facette « material » non prise en charge',
    '« Classées » : facette « classification » non prise en charge',
    '« Classées » : spécification non vérifiée, son applicabilité utilise ce que le viewer ne sait pas lire',
    'version d’IFC prévue par les règles (IFC4) non comparée ici à celle du modèle : voir « Contrôle avant livraison »',
  ]);
  // The class matches whatever its case; the name comes from the element's label.
  const failures = checkRequirements(store(), rules, { keys: ['a', 'b', 'c', 'd'], label: (i) => store().labelOf(i) ?? '' });
  assert.deepEqual(failures.map((failure) => failure.element), [1, 2]);
});

test('material and classification facets become requirements only for a caller that can check them', () => {
  const { rules, unsupported } = parseIds(IDS, { ...mapping, materialProperty: 'Matériaux', classificationProperty: 'Classification' });
  assert.deepEqual(rules[0].requirements.at(-1), { property: 'Matériaux', cardinality: 'required' });
  assert.ok(rules.some((rule) => rule.name === 'Classées' && rule.applies[0].property === 'Classification / Uniclass'));
  assert.equal(unsupported.some((line) => /« material »|« classification »/.test(line)), false);
});

test('malformed XML is refused, not half read', () => {
  assert.throws(() => parseIds('<ids:ids><ids:specifications></ids:ids>', mapping), /mal formé/);
  assert.throws(() => parseIds('<other/>', mapping), /pas un IDS/);
});

test('an IDS attribute named like an Object member is reported as unmapped, not followed', () => {
  const xml = IDS.replace('<ids:simpleValue>Name</ids:simpleValue>', '<ids:simpleValue>constructor</ids:simpleValue>');
  const { unsupported } = parseIds(xml, mapping);
  assert.ok(unsupported.some((line) => line.includes('« constructor » sans propriété correspondante')), unsupported.join('\n'));
});

test('the CSV defuses formulas in text cells but keeps negative numbers as numbers', () => {
  const rules = parseRequirementList('* -> Lot');
  const failures = [{ rule: 0, element: 0, property: 'Lot', required: 'renseignée', actual: '-5', cardinality: 'required' as const }];
  const line = failuresCsv(failures, rules, ['=cmd|calc'], () => '@nom').split('\r\n')[1];
  assert.equal(line, "* -> Lot;'@nom;'=cmd|calc;Lot;renseignée;-5");
});

test('the check runs by slices on a large model, with the same failures', () => {
  const big = new PropertyStore(3000);
  for (let i = 0; i < 3000; i++) big.set(i, i % 3 ? { 'Classe IFC': 'IfcWall' } : { 'Classe IFC': 'IfcWall', Lot: 'GO' });
  big.finalize();
  const rules = parseRequirementList('Classe IFC = IfcWall -> Lot ; Niveau');
  const job = checkRequirementsJob(big, rules, undefined, undefined, 500);
  let pauses = 0;
  let next = job.next();
  for (; !next.done; next = job.next()) pauses++;
  assert.ok(pauses > 5, `${pauses} pauses`);
  assert.deepEqual(next.value, checkRequirements(big, rules));
  assert.equal(next.value.length, 2000 + 3000);
});

// ------------------------------------------------------------------ restrictions

const v = (value: string) => `<ids:simpleValue>${value}</ids:simpleValue>`;
const r = (...facets: [string, string][]) => `<xs:restriction base="xs:string">${facets.map(([name, value]) => `<xs:${name} value="${value}"/>`).join('')}</xs:restriction>`;
const property = (set: string, name: string, value = '', attributes = '') => `<ids:property ${attributes}><ids:propertySet>${set}</ids:propertySet><ids:baseName>${name}</ids:baseName>${value && `<ids:value>${value}</ids:value>`}</ids:property>`;
const entity = (name: string, type = '') => `<ids:entity><ids:name>${name}</ids:name>${type && `<ids:predefinedType>${type}</ids:predefinedType>`}</ids:entity>`;
const idsFile = (applicability: string, requirements: string, occurs = 'minOccurs="0" maxOccurs="unbounded"') => `<ids:ids xmlns:ids="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema"><ids:info><ids:title>Essai</ids:title></ids:info><ids:specifications><ids:specification name="Règle" ifcVersion="IFC4"><ids:applicability ${occurs}>${applicability}</ids:applicability><ids:requirements>${requirements}</ids:requirements></ids:specification></ids:specifications></ids:ids>`;

/** Trois murs et une dalle, avec leurs propriétés. */
const model = (...elements: Record<string, string | number | boolean | null>[]) => {
  const out = new PropertyStore(elements.length);
  elements.forEach((props, i) => out.set(i, props, `Élément ${i}`));
  out.finalize();
  return out;
};
const failing = (xml: string, of: PropertyStore) => checkRequirements(of, parseIds(xml, mapping).rules).map((failure) => [failure.element, failure.required]);

test('les restrictions de valeur sont vérifiées dans « Propriétés requises »', () => {
  const walls = model({ 'Classe IFC': 'IfcWall', 'P / F': 'REI 60' }, { 'Classe IFC': 'IfcWall', 'P / F': 'EI 60' }, { 'Classe IFC': 'IfcWall' }, { 'Classe IFC': 'IfcSlab', 'P / F': 'non' });
  assert.deepEqual(failing(idsFile(entity(v('IFCWALL')), property(v('P'), v('F'), r(['pattern', 'REI .*']), 'dataType="IFCLABEL"')), walls), [[1, 'motif REI .*'], [2, 'motif REI .*']]);
  assert.deepEqual(failing(idsFile(entity(v('IFCWALL')), property(v('P'), v('F'), r(['enumeration', 'rei60'], ['enumeration', 'EI 60']), 'cardinality="optional"')), walls), []);
  assert.deepEqual(failing(idsFile(entity(v('IFCWALL')), property(v('P'), v('F'), r(['pattern', 'E.*']), 'cardinality="prohibited"')), walls), [[1, 'différente de : motif E.*']]);
  const counts = model({ 'Q / N': 3 }, { 'Q / N': 12 }, { 'Q / N': 'beaucoup' });
  assert.deepEqual(failing(idsFile('', property(v('Q'), v('N'), r(['minInclusive', '2'], ['maxExclusive', '12']), 'dataType="IFCINTEGER"')), counts), [[1, 'au moins 2 et moins de 12'], [2, 'au moins 2 et moins de 12']]);
});

test('les restrictions de nom : classe, jeu, propriété, attribut ; toutes les propriétés désignées doivent convenir', () => {
  const store = model(
    { 'Classe IFC': 'IfcWall', 'Pset_A / Feu': 'oui', 'Pset_B / Feu': 'oui' },
    { 'Classe IFC': 'IfcSlab', 'Pset_A / Feu': 'oui', 'Pset_B / Feu': 'non' },
    { 'Classe IFC': 'IfcDoor', 'Pset_A / Feu': 'non' },
    { 'Classe IFC': 'IfcWall', 'Pset_A / Feu': 'oui', 'Pset_B / Autre': 'x' },
    { 'Classe IFC': 'IfcWall', 'Autre / Feu': 'oui' });
  const all = property(r(['pattern', 'Pset_.*']), v('Feu'), v('oui'), 'dataType="IFCLABEL"');
  // 1 : une des deux valeurs ne convient pas ; 3 : le second jeu désigné n'a pas la propriété ; 4 : aucun jeu désigné.
  assert.deepEqual(failing(idsFile(entity(r(['enumeration', 'IFCWALL'], ['enumeration', 'IFCSLAB'])), all), store).map(([element]) => element), [1, 3, 4]);
  assert.deepEqual(failing(idsFile(entity(r(['pattern', 'IFC(WALL|DOOR)'])), all), store).map(([element]) => element), [2, 3, 4]);
  assert.deepEqual(failing(idsFile('', property(v('Pset_A'), r(['pattern', 'F.*']))), store).map(([element]) => element), [4]);
  // « Remplir » n'écrit que dans une propriété dont le nom est donné : pas dans « motif Pset_.* / Feu ».
  const { rules } = parseIds(idsFile(entity(v('IFCDOOR')), all + property(v('Pset_A'), v('Lot'))), mapping);
  assert.deepEqual(checkRequirements(store, rules).map(({ property: name, several }) => [name, several]), [['motif Pset_.* / Feu', true], ['Pset_A / Lot', undefined]]);
  // Une propriété désignée par un motif dans l'applicabilité.
  assert.deepEqual(failing(idsFile(all.replace(' dataType="IFCLABEL"', ''), property(v('X'), v('Y'))), store).map(([element]) => element), [0]);
  const named = model({ Description: 'd' }, { "Type d'objet": 'T1' }, {});
  const attribute = `<ids:attribute><ids:name>${r(['enumeration', 'Description'], ['enumeration', 'ObjectType'])}</ids:name></ids:attribute>`;
  assert.deepEqual(failing(idsFile('', attribute), named).map(([element]) => element), [2]);
});

test('ce qui ne peut pas être évalué est nommé avec sa raison, jamais compté comme conforme ni comme manquant', () => {
  const points = (requirement: string, applicability = entity(v('IFCWALL')), occurs?: string) => {
    const { rules, unsupported } = parseIds(idsFile(applicability, requirement, occurs), mapping);
    return [rules.length, unsupported.join('\n')] as const;
  };
  const [none, anchored] = points(property(v('P'), v('F'), r(['pattern', '^REI'])));
  assert.equal(none, 0);
  assert.match(anchored, /« Règle » : « P \/ F ».*ancre/);
  // Sans connaître l'unité des valeurs du modèle, une borne en mètres ne se compare à rien.
  assert.match(points(property(v('P'), v('L'), r(['minInclusive', '0.2']), 'dataType="IFCLENGTHMEASURE"'))[1], /unité/);
  assert.match(points(property(v('P'), v('L'), r(['minInclusive', '0.2'])))[1], /unité/);
  assert.match(points(property(r(['pattern', '\\bP']), v('F')))[1], /\\b/);
  assert.match(points(`<ids:attribute><ids:name>${r(['pattern', '.*'])}</ids:name></ids:attribute>`)[1], /GlobalId/);
  assert.match(points(property(v('P'), v('F')), entity(r(['pattern', 'IFCWALL$'])))[1], /ancre[^]*spécification non vérifiée/);
  assert.match(points(property(v('P'), v('F')), entity(v('IFCWALL')), 'minOccurs="1" maxOccurs="unbounded"')[1], /au moins 1 élément/);
  assert.match(points(property(v('P'), v('F')), entity(v('IFCWALL')), 'minOccurs="0" maxOccurs="0"')[1], /aucun élément/);
});

test('un IDS sans restriction donne exactement les mêmes règles qu’avant', () => {
  const { rules, unsupported } = parseIds(idsFile(entity(v('IFCWALL'), v('SOLIDWALL')) + property(v('P'), v('A'), v('1')), property(v('P'), v('L'), v('0.2'), 'dataType="IFCLENGTHMEASURE" cardinality="optional"')), mapping);
  assert.deepEqual(rules, [{
    name: 'Règle',
    applies: [{ property: 'Classe IFC', op: 'equals', value: 'IFCWALL' }, { property: 'Type prédéfini', op: 'equals', value: 'SOLIDWALL' }, { property: 'P / A', op: 'equals', value: '1' }],
    requirements: [{ property: 'P / L', value: '0.2', cardinality: 'optional' }],
  }]);
  assert.deepEqual(unsupported, [
    '« Règle » : type de données (IFCLENGTHMEASURE) non vérifié',
    'version d’IFC prévue par les règles (IFC4) non comparée ici à celle du modèle : voir « Contrôle avant livraison »',
  ]);
});
