import assert from 'node:assert/strict';
import { test } from 'node:test';

// Un navigateur réduit à son stockage : `stored` (src/ui/dom.ts) ne demande rien d'autre.
const kept = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) } });
const { linkedProject } = await import('../src/chantier/viewerLink.ts');

test('une maquette du serveur suit son projet, jamais celui lié à un autre fichier du même nom', () => {
  kept.set('viewer-bim.chantier.projet.A.glb', 'projet-local');
  const named = (serverProject: string | null | undefined) => linkedProject({ fileName: 'A.glb', serverProject });
  assert.equal(named(undefined), 'projet-local', 'ouverte depuis l’ordinateur : le lien choisi ici');
  assert.equal(named('projet-serveur'), 'projet-serveur');
  assert.equal(named(null), null, 'le suivi de chantier est désactivé dans son projet : aucun lien');
});
