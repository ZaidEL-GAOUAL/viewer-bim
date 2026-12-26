// L'étude d'exemple de la visite guidée : un quartier inventé, un terrain au milieu et deux propositions à comparer. Rien n'est lu sur
// internet, et rien n'est gardé tant que la personne n'y change rien (SitePage.changed). Seule la position est vraie : le soleil en dépend.

import { newId, newStudy, type Neighbour, type Study, type Volume, type XY } from './study.ts';

const box = (west: number, south: number, width: number, depth: number): XY[] => [[west, south], [west + width, south], [west + width, south + depth], [west, south + depth]];

/** Des îlots en damier, deux rangées de maisons chacun ; toujours les mêmes. */
function neighbours(): Neighbour[] {
  let seed = 7;
  const next = (low: number, high: number) => low + (seed = (seed * 16807) % 2147483647) / 2147483647 * (high - low);
  const list: Neighbour[] = [];
  for (let column = -2; column <= 2; column++) {
    for (let row = -3; row <= 3; row++) {
      if (column === 0 && row === 0) continue;
      const west = column * 92 - 38, south = row * 68 - 25;
      for (const [line, y] of [[0, south], [1, south + 34]]) {
        for (let x = west; x < west + 70;) {
          const width = next(11, 20), depth = next(11, 15), high = next(0, 1) > 0.93;
          list.push({
            id: `exemple-${list.length + 1}`, footprint: box(x, line === 0 ? y : y + 15 - depth, Math.min(width, west + 76 - x), depth),
            height: Math.round((high ? next(24, 32) : next(7, 17)) * 10) / 10, heightSource: next(0, 1) > 0.2 ? 'measured' : 'assumed',
          });
          x += width + next(0, 1) * 4;
        }
      }
    }
  }
  return list;
}

export function exampleStudy(): Study {
  const study = newStudy();
  const volume = (name: string, footprint: XY[], floors: number, use = 'logement', ground?: string): Volume =>
    ({ id: newId(), name, footprint, baseLevel: 0, floors, floorHeight: 3, use, ...(ground ? { floorUses: [ground] } : {}) });
  return {
    ...study,
    name: 'Étude d’exemple',
    site: { origin: { latitude: 47.32, longitude: 5.04, altitude: 245 }, utcOffset: 1, timeZone: 'Europe/Paris', country: 'fr', place: 'Un quartier inventé, pour l’exemple', limit: [[-27, -22], [26, -24], [29, 21], [-26, 23]] },
    context: { buildings: neighbours(), terrain: null, credits: [], radius: 300, fetchedAt: new Date().toISOString() },
    proposals: [
      { id: newId(), name: 'Proposition 1', volumes: [volume('Immeuble sur rue', box(-22, 8, 44, 12), 5, 'logement', 'commerce'), volume('Aile est', box(10, -16, 12, 24), 3)] },
      { id: newId(), name: 'Proposition 2', volumes: [volume('Tour', box(-20, 2, 16, 16), 9), volume('Bureaux', box(4, -16, 18, 14), 3, 'bureaux')] },
    ],
  };
}
