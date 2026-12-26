import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('ce qu’on voit d’abord : une demande, son résultat, et le même titre quand le lien est partagé', () => {
  const opening = /<section class="ouverture">(.*?)<\/section>/s.exec(page)![1]!;
  const heading = /<h1>(.*?)<\/h1>/s.exec(opening)![1]!;
  const title = [...heading.matchAll(/<span>([^<]+)<\/span>/g)].map((match) => match[1]!.replaceAll('&nbsp;', ' ')).join(' ');
  assert.ok(page.includes(`<meta property="og:title" content="${title}">`), title);
  const asked = /« (.+) »/.exec(title)![1]!;
  assert.ok(page.toLowerCase().includes(`<label for="demande-masquer">${asked}</label>`), 'la demande du titre est de celles qu’on peut essayer');
  assert.match(opening, /images\/ouverture-clair\.webp/);
  assert.match(opening, /href="#controle"/);
  assert.ok(page.indexOf('id="assistant"') < page.indexOf('id="controle"'));
});

test('l’assistant : chaque demande a sa réponse, dans les deux thèmes, et le bouton ouvre son chapitre de la visite', () => {
  const style = files['accueil/style.css'] as string;
  const requests = [...page.matchAll(/<input type="radio" name="demande" id="demande-(\w+)"( checked)?><label for="demande-(\w+)">/g)];
  assert.equal(requests.length, 6);
  assert.deepEqual(requests.filter((match) => match[2]).map((match) => match[1]), ['isoler'], 'une demande est déjà choisie');
  for (const [, id, , labelled] of requests) {
    assert.equal(labelled, id);
    assert.ok(page.includes(`<figure class="capture vue-${id}">`) && page.includes(`images/assistant-${id}-clair.webp`) && page.includes(`images/assistant-${id}-sombre.webp`), id);
    assert.ok(style.includes(`#demande-${id}:checked ~ .resultats .vue-${id}`), `rien n’affiche la réponse à « ${id} »`);
  }
  assert.ok(page.includes('href="../?visite=&amp;chapitre=assistant">Essayer l’assistant</a>'));
  assert.match(readFileSync(new URL('../src/ui/maquetteTour.ts', import.meta.url), 'utf8'), /id: 'assistant', title: 'L’assistant IA'/);
});

test('les réponses données aux moteurs de recherche sont celles de la page', () => {
  const data = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/s.exec(page)![1]!) as { '@graph': { mainEntity?: { name: string; acceptedAnswer: { text: string } }[] }[] };
  const questions = data['@graph'].flatMap((item) => item.mainEntity ?? []);
  assert.ok(questions.length >= 5);
  for (const { name, acceptedAnswer } of questions) assert.ok(page.includes(`<summary>${name}</summary><p>${acceptedAnswer.text}</p>`), name);
});

test('un gabarit que la démonstration ne connaît pas est refusé', () => {
  assert.throws(() => demoPage('<p>{{env "AUTRE"}}</p>'), /gabarit inconnu/);
});
