import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sheetNames, writeXlsx } from '../src/data/xlsx.ts';
import { readZip } from '../src/data/zip.ts';
import { nodeInflate } from './zipHelpers.ts';

/** Les fichiers d'un classeur, en texte. */
async function open(bytes: Uint8Array): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [name, entry] of await readZip(new Blob([bytes.slice()]), nodeInflate)) out[name] = new TextDecoder().decode(await entry.bytes());
  return out;
}

const cell = (xml: string, ref: string) => new RegExp(`<c r="${ref}"[^>]*?(?:/>|>.*?</c>)`).exec(xml)?.[0];
const strings = (xml: string) => [...xml.matchAll(/<si><t[^>]*>([^<]*)<\/t><\/si>/g)].map((match) => match[1]);

test('un classeur a ses parties obligatoires, une ligne d’en-tête figée et un filtre', async () => {
  const files = await open(await writeXlsx([{ name: 'Détail', columns: [{ header: 'Type', width: 30 }, { header: 'Volume (m³)', format: 'number' }], rows: [['Mur 20', 5.6], ['Mur 10', 2]] }]));
  assert.deepEqual(Object.keys(files).sort(), ['[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']);
  const sheet = files['xl/worksheets/sheet1.xml'];
  assert.match(sheet, /<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"\/>/);
  assert.match(sheet, /<autoFilter ref="A1:B3"\/>/);
  assert.match(sheet, /<col min="1" max="1" width="30" customWidth="1"\/>/);
  assert.match(files['xl/workbook.xml'], /<sheet name="Détail" sheetId="1" r:id="rId1"\/>/);
});

test('un nombre reste un nombre, un texte reste un texte, même s’il ressemble à une formule ou à un nombre', async () => {
  const files = await open(await writeXlsx([{ name: 'A', columns: [{ header: 'Texte' }, { header: 'Nombre', format: 'number' }, { header: 'Entier', format: 'integer' }], rows: [['=1+1', 0.2, 12], ['+33 1', null, Number.NaN], ['-5', -1.5e-7, 0], ['@x', 3, 4], ['007', 1e21, 1]] }]));
  const sheet = files['xl/worksheets/sheet1.xml'];
  assert.deepEqual(strings(files['xl/sharedStrings.xml']), ['Texte', 'Nombre', 'Entier', '=1+1', '+33 1', '-5', '@x', '007']);
  assert.match(cell(sheet, 'A2')!, /t="s"><v>3<\/v>/);
  assert.match(cell(sheet, 'B2')!, /<v>0\.2<\/v>/);
  assert.doesNotMatch(cell(sheet, 'B2')!, /t="/);
  assert.equal(cell(sheet, 'B3'), undefined, 'une valeur absente n’écrit pas de cellule');
  assert.equal(cell(sheet, 'C3'), undefined, 'un nombre non fini non plus');
  assert.doesNotMatch(sheet, /<f>/, 'aucune formule sans ligne de totaux');
});

test('les caractères spéciaux sont échappés, les caractères interdits en XML retirés', async () => {
  const files = await open(await writeXlsx([{ name: 'A', columns: [{ header: 'a<b & "c"' }], rows: [['x\u0000\u0008y\uD800z'], [' espace '], ['_x000D_'], ['ligne 1\nligne 2']] }]));
  const xml = files['xl/sharedStrings.xml'];
  assert.deepEqual(strings(xml), ['a&lt;b &amp; &quot;c&quot;', 'xyz', ' espace ', '_x005F_x000D_', 'ligne 1\nligne 2']);
  assert.match(xml, /<t xml:space="preserve"> espace <\/t>/);
});

test('une valeur répétée n’est écrite qu’une fois', async () => {
  const files = await open(await writeXlsx([{ name: 'A', columns: [{ header: 'Niveau' }], rows: Array.from({ length: 500 }, () => ['R+1']) }]));
  assert.match(files['xl/sharedStrings.xml'], /count="501" uniqueCount="2"/);
});

test('les totaux suivent le filtre et ne portent que sur les colonnes de nombres demandées', async () => {
  const files = await open(await writeXlsx([{ name: 'A', totals: true, columns: [{ header: 'Type' }, { header: 'Nombre', format: 'integer' }, { header: 'Hauteur (m)', format: 'number', total: false }, { header: 'Volume (m³)', format: 'number' }], rows: [['a', 2, 3, 0.1], ['b', 5, 3, 0.2]] }]));
  const sheet = files['xl/worksheets/sheet1.xml'];
  assert.match(sheet, /<autoFilter ref="A1:D3"\/>/, 'la ligne de totaux reste hors du filtre');
  assert.match(cell(sheet, 'B4')!, /<f>SUBTOTAL\(109,B2:B3\)<\/f><v>7<\/v>/);
  assert.equal(cell(sheet, 'C4'), undefined);
  assert.match(cell(sheet, 'D4')!, /<v>0\.3\d*<\/v>/);
  assert.ok(strings(files['xl/sharedStrings.xml']).includes('Total'));
});

test('les noms de feuilles : 31 caractères, sans caractère interdit, jamais deux fois le même', () => {
  assert.deepEqual(sheetNames(['Murs [ext]: a/b\\c?*', 'x'.repeat(40), 'X'.repeat(40), '', "'cité'", 'History']), ['Murs (ext) a-b-c', 'x'.repeat(31), `${'X'.repeat(27)} (2)`, 'Feuille 4', 'cité', 'History_']);
});

test('une feuille vide et une colonne au-delà de Z restent valides', async () => {
  const files = await open(await writeXlsx([{ name: 'A', totals: true, columns: Array.from({ length: 28 }, (_, i) => ({ header: `c${i}`, format: 'number' as const })), rows: [] }]));
  assert.match(files['xl/worksheets/sheet1.xml'], /<autoFilter ref="A1:AB1"\/>/);
  assert.doesNotMatch(files['xl/worksheets/sheet1.xml'], /<f>/);
});

test('trop de lignes pour une feuille Excel : refusé avec une phrase', async () => {
  const rows = { length: 1_048_577 } as unknown as (string | number | null)[][];
  await assert.rejects(writeXlsx([{ name: 'A', columns: [{ header: 'a' }], rows }]), /1 048 575 lignes|1[\s\u202f\u00a0]048[\s\u202f\u00a0]575 lignes/);
});
