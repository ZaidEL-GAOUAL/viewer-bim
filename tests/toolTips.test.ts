import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { STEP_LINES } from '../src/site/stepTips.ts';
import { SHEET_LINES, TOOL_LINES, type ToolLine } from '../src/ui/toolTips.ts';

/** Le code d'un dossier, sans les fichiers des conseils eux-mêmes. */
const sources = (folder: string) => readdirSync(folder).filter((name) => /\.ts$/.test(name) && !/^(toolTips|stepTips)\.ts$/.test(name)).map((name) => readFileSync(`${folder}/${name}`, 'utf8')).join('\n');
/** La ligne qui relie les observations à un projet vient du suivi de chantier. */
const ui = sources('src/ui') + sources('src/chantier'), site = sources('src/site');

/** Un bouton renommé, une classe changée : le conseil ne se montrerait plus, sans rien dire. */
function check(where: string, lines: readonly ToolLine[], code: string): void {
  assert.ok(lines.some((line) => line.touch !== null), `${where} : sur un écran tactile, le « ? » n’aurait rien à montrer`);
  for (const { at, says, title, text, touch } of lines) {
    if (says) assert.ok(code.includes(says), `${where} : « ${says} » n’est plus dans les panneaux`);
    for (const [, name] of at.matchAll(/\.([\w-]+)/g)) assert.match(code, new RegExp(`['\`\\s](?:[\\w-]+ )*${name}\\b`), `${where} : .${name} n’existe plus`);
    for (const said of [text, touch ?? '']) assert.ok(said.length <= 130, `${where}, « ${title} » : ${said.length} signes, une carte se lit d’un coup d’œil`);
    assert.doesNotMatch(`${title} ${text} ${touch ?? ''}`, /[·—–']/, `${where}, « ${title} » : apostrophe droite, tiret long ou point médian`);
  }
}

test('chaque explication d’outil vise un réglage qui existe', () => {
  for (const [tool, lines] of Object.entries(TOOL_LINES)) check(tool, lines, ui);
  check('fiche', SHEET_LINES, ui);
});

test('chaque explication d’étape vise un réglage qui existe', () => {
  for (const [step, lines] of Object.entries(STEP_LINES)) check(step, lines, site + ui);
});

test('chaque outil expliqué est une entrée de la barre, ou une de ses lignes', () => {
  const app = readFileSync('src/ui/App.ts', 'utf8');
  for (const key of Object.keys(TOOL_LINES)) assert.ok(app.includes(`{ id: '${key}'`) || ui.includes(`readonly label = '${key}'`), key);
});
