import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isCredited, LIBRARIES, LIBRARIES_FILE, librariesText, LICENCE_FILES, packageOf } from '../scripts/licence-files.mjs';

const path = (relative: string) => fileURLToPath(new URL(`../${relative}`, import.meta.url));

test('chaque fichier de licence publié existe à sa source', () => {
  for (const [published, source] of Object.entries(LICENCE_FILES)) {
    assert.ok(existsSync(path(source)), `${published} : source introuvable (${source})`);
  }
});

test('chaque lien relatif de la page Licences mène à un fichier servi', () => {
  const page = readFileSync(path('public/licences/index.html'), 'utf8');
  const hrefs = [...page.matchAll(/\bhref="([^"]*)"/g)].map((match) => match[1]);
  assert.ok(hrefs.length > 0, 'la page ne contient aucun lien');

  for (const href of hrefs) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) continue; // http(s) et autres adresses absolues
    if (href === '../') continue; // la racine du viewer
    const target = posix.join('licences', decodeURI(href.split(/[?#]/)[0]));
    assert.ok(
      target === LIBRARIES_FILE || Object.hasOwn(LICENCE_FILES, target) || existsSync(path(`public/${target}`)),
      `lien « ${href} » : ni dans public/ ni dans les fichiers de licence publiés (${target})`,
    );
  }
});

test('le paquet IfcOpenShell n’est plus distribué avec le site', () => {
  const folder = path('public/wheels');
  const files = existsSync(folder) ? readdirSync(folder) : [];
  assert.deepEqual(files.filter((name) => /\.whl$/i.test(name)), []);
});

test('chaque petite bibliothèque est nommée sur la page Licences, et son texte est publié', () => {
  const page = readFileSync(path('public/licences/index.html'), 'utf8');
  const text = librariesText(path('.'));
  for (const name of LIBRARIES) {
    assert.ok(page.includes(name), `${name} manque sur la page`);
    assert.match(text, new RegExp(`^${name.replaceAll('/', '\\/')} [\\d.]+, licence `, 'm'));
  }
  assert.match(text, /Copyright \(c\) 2012 Niklas von Hertzen/);
});

test('une bibliothèque sans licence publiée est reconnue', () => {
  assert.equal(packageOf('/x/node_modules/@supabase/phoenix/priv/a.js'), '@supabase/phoenix');
  assert.equal(packageOf('/x/node_modules/a/node_modules/pako/dist/b.js'), 'pako');
  assert.equal(packageOf('/x/src/main.ts'), null);
  assert.ok(isCredited('@cesium/engine') && isCredited('pako') && isCredited('three'));
  assert.ok(!isCredited('une-nouvelle-bibliotheque'));
});
