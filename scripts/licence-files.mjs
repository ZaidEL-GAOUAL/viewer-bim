import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Fichiers de licence publiés avec le site, dans licences/ : chemin publié → chemin source (depuis
// la racine du dépôt). Ces fichiers vivent hors de public/ : la construction les copie dans dist/
// au lieu de les dupliquer, et le serveur de développement les sert depuis leur emplacement.
export const LICENCE_FILES = {
  'licences/LICENCE.txt': 'LICENSE',
  'licences/NOTICE.txt': 'NOTICE',
  'licences/revit-THIRD_PARTY.txt': 'revit/THIRD_PARTY.md',
  'licences/three.txt': 'node_modules/three/LICENSE',
  'licences/cesium.txt': 'node_modules/cesium/LICENSE.md',
  'licences/three-mesh-bvh.txt': 'node_modules/three-mesh-bvh/LICENSE',
  'licences/public-sans.txt': 'node_modules/@fontsource-variable/public-sans/LICENSE',
  'licences/leaflet.txt': 'node_modules/leaflet/LICENSE',
  'licences/jspdf.txt': 'node_modules/jspdf/LICENSE',
  'licences/supabase-js.txt': 'node_modules/@supabase/supabase-js/LICENSE',
  'licences/phoenix.txt': 'node_modules/@supabase/phoenix/LICENSE.md',
  // Servi en .txt : un .md part en téléchargement dans certains navigateurs au lieu de s'afficher.
  'licences/revit-demo.txt': 'public/samples/revit-demo.LICENSE.md',
};

/** Les bibliothèques arrivées avec une autre, sans ligne à elles sur la page Licences : leurs textes sont réunis dans un seul fichier. */
export const LIBRARIES = [
  // Avec jsPDF (html2canvas contient les quatre suivantes).
  'html2canvas', 'css-line-break', 'text-segmentation', 'utrie', 'base64-arraybuffer',
  '@babel/runtime', 'canvg', 'core-js', 'dompurify', 'fast-png', 'fflate', 'iobuffer', 'pako', 'performance-now', 'raf', 'rgbcolor',
  'stackblur-canvas', 'svg-pathdata',
  // Avec CesiumJS, et absentes de son propre fichier de licences.
  '@spz-loader/core', 'quickselect',
  // Avec le client Supabase et jsPDF.
  'tslib',
];
export const LIBRARIES_FILE = 'licences/bibliotheques.txt';

/** Les paquets dont la licence est publiée autrement : une ligne de la page, ou le fichier de licences de CesiumJS. */
const COVERED = new Set(['three', 'three-mesh-bvh', '@fontsource-variable/public-sans', 'leaflet', 'jspdf', 'iceberg-js',
  'cesium', '@zip.js/zip.js', 'autolinker', '@tweenjs/tween.js', 'topojson-client', 'mersenne-twister', 'nosleep.js', 'jsep', 'earcut', 'kdbush', 'rbush',
  'meshoptimizer', 'protobufjs', 'lerc', 'grapheme-splitter', 'bitmap-sdf', 'urijs']);
const COVERED_SCOPES = ['@supabase/', '@cesium/'];

/** Vrai si la licence de ce paquet npm est publiée avec le site. */
export const isCredited = (name) => COVERED.has(name) || LIBRARIES.includes(name) || COVERED_SCOPES.some((scope) => name.startsWith(scope));

/** Le paquet npm d'où vient un module de la construction ; `null` pour le code du dépôt. */
export function packageOf(id) {
  const [, path] = id.replaceAll('\\', '/').match(/.*\/node_modules\/(.+)/) ?? [];
  if (!path) return null;
  const [first, second] = path.split('/');
  return first.startsWith('@') ? `${first}/${second}` : first;
}

/** Les textes de licence de `LIBRARIES`, l'un après l'autre. */
export function librariesText(root) {
  return LIBRARIES.map((name) => {
    const folder = join(root, 'node_modules', name);
    const { version, license } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
    const file = readdirSync(folder).find((entry) => /^licen[cs]e/i.test(entry));
    if (!file) throw new Error(`Texte de licence introuvable pour ${name}.`);
    return `${'='.repeat(78)}\n${name} ${version}, licence ${license}\n${'='.repeat(78)}\n\n${readFileSync(join(folder, file), 'utf8').replaceAll('\r\n', '\n').trim()}\n`;
  }).join('\n');
}
