import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// La page d'accueil (landing/index.html) sur le site de démonstration, dans accueil/. Une seule source : sur une installation, Caddy
// remplit ses gabarits ; ici, la construction du site le fait, avec des chemins relatifs (GitHub Pages sert le site dans un sous-dossier).
// Deux commentaires de gabarit, que Caddy retire, disent ce qui change :
//   {{/* installation */}}…{{/* fin */}}   n'existe que sur une installation
//   {{/* démonstration : … */}}            n'existe que sur la démonstration
// Les boutons de compte mènent à celui du suivi de chantier, le seul de la démonstration.

export const DEMO_ADDRESS = 'https://zaidel-gaoual.github.io/viewer-bim/accueil';

export function demoPage(html, address = DEMO_ADDRESS) {
  const page = html
    .replace(/[ \t]*\{\{\/\* installation \*\/\}\}.*?\{\{\/\* fin \*\/\}\}\n?/gs, '')
    .replace(/\{\{\/\* démonstration : (.*?) \*\/\}\}/gs, '$1')
    .replaceAll('{{env "SITE_URL"}}', address)
    .replaceAll('"/app/compte.html#inscription"', '"../chantier.html#/compte/inscription"')
    .replaceAll('"/app/compte.html"', '"../chantier.html#/compte"')
    .replaceAll('="/app/', '="../')
    .replaceAll('href="/"', 'href="./"')
    .replace(/((?:href|src|srcset)=")\/(?!\/)/g, '$1');
  const left = page.match(/\{\{.*?\}\}/s);
  if (left) throw new Error(`Page d’accueil de la démonstration : gabarit inconnu, ${left[0]}`);
  return page;
}

/** Les fichiers de accueil/ : chemin publié → contenu. */
export function demoFiles(root) {
  const landing = join(root, 'landing');
  const font = 'public-sans-latin-wght-normal.woff2';
  return {
    'accueil/index.html': demoPage(readFileSync(join(landing, 'index.html'), 'utf8')),
    'accueil/style.css': readFileSync(join(landing, 'style.css'), 'utf8').replaceAll('url(/polices/', 'url(polices/'),
    [`accueil/polices/${font}`]: readFileSync(join(root, 'node_modules/@fontsource-variable/public-sans/files', font)),
    ...Object.fromEntries(readdirSync(join(landing, 'images')).map((name) => [`accueil/images/${name}`, readFileSync(join(landing, 'images', name))])),
  };
}
