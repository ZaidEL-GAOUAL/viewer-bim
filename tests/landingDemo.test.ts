import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEMO_ADDRESS, demoFiles, demoPage } from '../scripts/landing-demo.mjs';

const files = demoFiles(fileURLToPath(new URL('..', import.meta.url)));
const page = files['accueil/index.html'] as string;

test('les boutons de compte mènent au compte du suivi de chantier, le seul de la démonstration', () => {
  assert.match(page, /<a href="\.\.\/chantier\.html#\/compte">Se connecter<\/a>/);
  assert.equal(page.match(/href="\.\.\/chantier\.html#\/compte\/inscription">Créer un compte<\/a>/g)?.length, 3);
  assert.doesNotMatch(page, /compte\.html/);
  assert.match(page, /Ce site est une démonstration/);
  assert.match(page, /<a class="bouton grand" href="\.\.\/">Ouvrir une maquette<\/a>/);
});

test('ses liens sont relatifs, et ses fichiers sont publiés avec elle', () => {
  const links = [...page.matchAll(/\b(?:href|src|srcset)="([^"]*)"/g)].map((match) => match[1]!);
  assert.ok(links.length > 15);
  for (const link of links) {
    assert.ok(!link.startsWith('/'), link);
    if (link.startsWith('#') || link.startsWith('.') || link.startsWith(DEMO_ADDRESS)) continue;
    assert.ok(Object.hasOwn(files, `accueil/${link}`), `${link} n’est pas publié`);
  }
  assert.doesNotMatch(files['accueil/style.css'] as string, /url\(\//);
  assert.ok(page.includes(`<link rel="canonical" href="${DEMO_ADDRESS}/">`));
});

test('un gabarit que la démonstration ne connaît pas est refusé', () => {
  assert.throws(() => demoPage('<p>{{env "AUTRE"}}</p>'), /gabarit inconnu/);
});
