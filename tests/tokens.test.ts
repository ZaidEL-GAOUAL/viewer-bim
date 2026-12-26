import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
/** Les couleurs hexadécimales d'un bloc, par nom. */
const colours = (block: string) => new Map([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/g)].map((match) => [match[1], match[2]]));
const block = (start: string) => {
  const from = css.indexOf('{', css.indexOf(start)) + 1;
  return css.slice(from, css.indexOf('}', from));
};
const light = colours(block(':root {'));
const system = colours(block(":root:not([data-theme='light'])"));
const forced = colours(block(":root[data-theme='dark']"));

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
};
const check = (theme: string, map: Map<string, string>, ink: string, surface: string, least: number) => {
  const ratio = contrast(map.get(ink)!, map.get(surface)!);
  assert.ok(ratio >= least, `${theme} : ${ink} sur ${surface} = ${ratio.toFixed(2)}, il faut ${least}`);
};

test('le sombre du système et le sombre forcé ont les mêmes couleurs, et toutes celles du clair', () => {
  assert.deepEqual([...system], [...forced]);
  assert.deepEqual([...system.keys()].sort(), [...light.keys()].sort());
});

test('contrastes : texte 4,5:1, contour des contrôles et marque de focus 3:1, en clair et en sombre', () => {
  for (const [theme, map] of [['clair', light], ['sombre', forced]] as const) {
    for (const surface of ['bg', 'panel', 'panel-alt']) {
      for (const ink of ['text', 'muted', 'accent', 'info', 'signal', 'danger', 'success']) check(theme, map, ink, surface, 4.5);
      check(theme, map, 'control-border', surface, 3);
    }
    // Sur la vue 3D, l'orange dessine des traits et des repères : 3:1 ; ses textes ont leur propre fond.
    for (const ink of ['accent', 'danger', 'control-border']) check(theme, map, ink, 'viewport', 3);
    for (const fill of ['fill', 'fill-strong', 'viewport']) for (const ink of ['text', 'muted']) check(theme, map, ink, fill, 4.5);
    for (const tone of ['accent', 'info', 'signal', 'danger', 'success']) {
      check(theme, map, tone, `${tone}-soft`, 4.5);
      check(theme, map, 'text', `${tone}-soft`, 4.5);
    }
    for (const fill of ['accent', 'danger']) check(theme, map, 'accent-text', fill, 4.5);
    check(theme, map, 'primary-text', 'primary', 4.5);
    for (const ink of ['tip-text', 'tip-muted']) check(theme, map, ink, 'tip', 4.5);
    check(theme, map, 'tip-text', 'tip-fill', 4.5);
    check(theme, map, 'tip-accent', 'tip', 3);
  }
});

test('en sombre, où une ombre ne se voit pas, la carte d’un conseil se détache par sa couleur de tout ce qu’elle peut couvrir', () => {
  for (const surface of ['bg', 'panel', 'panel-alt', 'viewport', 'fill', 'fill-strong']) check('sombre', forced, 'tip', surface, 3);
});
