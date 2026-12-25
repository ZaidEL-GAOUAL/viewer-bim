import { button } from './dom.ts';

const paths = {
  select: 'M5 3l14 9-7 1-3 7-4-17z',
  distance: 'M4 16L16 4l5 5L9 21z M8 12l2 2 M11 9l2 2 M14 6l2 2',
  area: 'M5 5h14v14H5z M5 10h4 M10 5v4 M14 19v-4 M19 14h-4',
  volume: 'M12 3l9 5v9l-9 5-9-5V8z M3 8l9 5 9-5 M12 13v9',
  undo: 'M8 4L3 9l5 5 M3 9h11a6 6 0 010 12h-3',
  redo: 'M16 4l5 5-5 5 M21 9H10a6 6 0 000 12h3',
  reset: 'M3 4v6h6 M4 10a8 8 0 118 10 M12 7v6l3 2',
  deselect: 'M4 4h5 M4 4v5 M20 4h-5 M20 4v5 M4 20h5 M4 20v-5 M20 20h-5 M20 20v-5 M9 9l6 6 M15 9l-6 6',
  erase: 'M3 15L14 4l7 7-9 9H8z M7 11l7 7 M12 20h9',
  dimensions: 'M5 11h14v9H5z M5 6h14 M5 4v4 M19 4v4 M8 6l-1.5-1.2 M8 6l-1.5 1.2 M16 6l1.5-1.2 M16 6l1.5 1.2',
  chevron: 'M7 10l5 5 5-5',
  // Groupes du rail.
  tree: 'M5 4v15h5 M5 9h5 M5 14h5 M13 6.5h6 M13 11.5h6 M13 16.5h6 M13 19h6',
  palette: 'M12 3a9 9 0 100 18c1.400 0 2-.9 2-2 0-1.200-.6-2 1-2h2a4 4 0 004-4c0-4.500-4-8-9-8z M7.500 12v.01 M9.500 8v.01 M14 7.500v.01',
  eye: 'M2.500 12s3.500-6.500 9.500-6.500 9.500 6.500 9.500 6.500-3.500 6.500-9.500 6.500S2.500 12 2.500 12z M12 9a3 3 0 100 6 3 3 0 000-6z',
  check: 'M4 6h9 M4 11h9 M4 16h5 M13 16l3 3 5-6',
  calendar: 'M4 6h16v14H4z M4 10.500h16 M8 3.500v4 M16 3.500v4',
  pin: 'M12 21s6.500-5.800 6.500-11a6.500 6.500 0 00-13 0c0 5.200 6.500 11 6.500 11z M12 7.500a2.500 2.500 0 100 5 2.500 2.500 0 000-5z',
  export: 'M12 15V4 M7.500 8.500L12 4l4.500 4.500 M4 14.500V20h16v-5.500',
  chat: 'M4 5h16v11h-9l-5 4v-4H4z',
  back: 'M14 6l-6 6 6 6',
  more: 'M5 11.500a.5.5 0 100 1 .5.5 0 000-1z M12 11.500a.5.5 0 100 1 .5.5 0 000-1z M19 11.500a.5.5 0 100 1 .5.5 0 000-1z',
  theme: 'M19.500 14.500A8 8 0 019.500 4.500a8 8 0 1010 10z',
  // Outils épinglés dans le rail.
  map: 'M9 4L3.500 6.500v13L9 17l6 3 5.500-2.500v-13L15 7z M9 4v13 M15 7v13',
  sum: 'M18 7V4.500H6l6.500 7.500L6 19.500h12V17',
  layers: 'M12 3.500l9 5-9 5-9-5z M3.500 12.500l8.500 4.700 8.500-4.700 M3.500 16.500l8.500 4.700 8.500-4.700',
  compare: 'M10 5H4v14h6 M14 5h6v14h-6 M12 3v18 M7 9v6 M17 9v6',
  clash: 'M4 4h10v10H4z M10 10h10v10H10z',
  list: 'M9 6h11 M9 12h11 M9 18h11 M4 6l.8.8L6.300 5 M4 12l.8.8 1.500-1.800 M4 18l.8.8 1.500-1.800',
  sun: 'M12 8a4 4 0 100 8 4 4 0 000-8z M12 2.500v2 M12 19.500v2 M2.500 12h2 M19.500 12h2 M5.300 5.300l1.400 1.400 M17.300 17.300l1.400 1.400 M5.300 18.700l1.400-1.400 M17.300 6.700l1.400-1.400',
  print: 'M7 8.500V4h10v4.500 M7 17H4V8.500h16V17h-3 M7 14h10v6H7z',
  // Commandes et états partagés (kit.ts, header.ts).
  close: 'M6 6l12 12 M18 6L6 18',
  trade: 'M3.500 17.500h17 M5 17.500v-2.500a7 7 0 0114 0v2.500 M10 8.300V5.500h4v2.800 M10 8.300v4 M14 8.300v4',
  keep: 'M9 4h6l-1 6 3.500 3.500h-11L10 10z M12 13.500V20',
  file: 'M6 3.500h8l4 4v13H6z M14 3.500v4h4',
  user: 'M12 4a4 4 0 100 8 4 4 0 000-8z M4.500 20c.5-4 3.500-6 7.500-6s7 2 7.500 6',
  info: 'M12 3.500a8.500 8.500 0 100 17 8.500 8.500 0 000-17z M12 11v5 M12 8v.01',
  warning: 'M12 4l9 16H3z M12 10v4.500 M12 17.200v.01',
  done: 'M12 3.500a8.500 8.500 0 100 17 8.500 8.500 0 000-17z M8 12.300l2.800 2.700L16 9.500',
  // Outils de vue, quand la barre n'a que la place d'une icône et d'un mot.
  plan: 'M4 4h16v16H4z M4 14h7v6 M11 4v5 M15 14h5',
  frame: 'M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5 M12 9.500v5 M9.500 12h5',
  mask: 'M4 4l16 16 M9.500 6c.8-.3 1.600-.5 2.500-.5 6 0 9.500 6.500 9.500 6.500s-1 1.900-2.900 3.600 M15.500 17.700c-1 .5-2.200.8-3.500.8C6 18.500 2.500 12 2.500 12s1.300-2.400 3.600-4.300',
  isolate: 'M12 8l4 2.200v4.600L12 17l-4-2.200v-4.600z M4 8V4h4 M20 8V4h-4 M4 16v4h4 M20 16v4h-4',
} as const;

/** Icône seule (décorative) à placer dans un bouton qui porte déjà son texte. */
export function icon(name: keyof typeof paths): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(key, value);
  const path = document.createElementNS(svg.namespaceURI, 'path'); path.setAttribute('d', paths[name]); svg.append(path);
  return svg;
}

export type IconName = keyof typeof paths;

/** Un bouton fait d'une seule icône : son nom accessible et sa bulle sont obligatoires. */
export function iconButton(name: IconName, label: string, onClick: () => void, title = label): HTMLButtonElement {
  const element = button('', onClick, { class: 'icon-button', title, attrs: { 'aria-label': label } });
  element.append(icon(name));
  return element;
}
