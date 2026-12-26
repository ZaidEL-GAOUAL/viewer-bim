// Le projet d'exemple de la visite guidée (`chantier.html?exemple=admin`, `editor` ou `guest`, le rôle que la personne y joue) : un petit
// chantier inventé, écrit dans un magasin en mémoire. Rien n'en est gardé ni envoyé, et ses vrais projets ne sont pas touchés. Les
// adresses finissent par « .example », qui n'existe pas.

import { addComment, changeStatus, newObservation, type Observation } from '../data/observations.ts';
import { listsOf, type Role } from './rows.ts';
import type { ChantierStore } from './store.ts';

/** L'adresse le demande : la visite l'ouvre, faute de projet qui contienne une observation. */
export const isExample = (): boolean => new URLSearchParams(location.search).has('exemple');
/** L'exemple comme cette personne verrait son projet : un invité n'y a que ses observations et ses droits. */
export const examplePage = (role: Role): string => `chantier.html?exemple=${role}`;
const exampleRole = (): Role => (['editor', 'guest'] as const).find((role) => role === new URLSearchParams(location.search).get('exemple')) ?? 'admin';

/** Un dessin fait ici, plutôt qu'une image de plus à télécharger. */
async function drawing(width: number, height: number, draw: (paint: CanvasRenderingContext2D) => void): Promise<{ blob: Blob; width: number; height: number }> {
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  draw(canvas.getContext('2d')!);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Ce navigateur ne peut pas dessiner le projet d’exemple.');
  return { blob, width, height };
}

/** Un étage : deux logements de part et d'autre d'un palier. */
const storey = () => drawing(1400, 900, (paint) => {
  paint.fillStyle = '#ffffff';
  paint.fillRect(0, 0, 1400, 900);
  paint.strokeStyle = '#2b3138';
  const wall = (width: number, ...points: [number, number][]) => {
    paint.lineWidth = width;
    paint.beginPath();
    points.forEach(([x, y], i) => (i === 0 ? paint.moveTo(x, y) : paint.lineTo(x, y)));
    paint.stroke();
  };
  paint.lineWidth = 16;
  paint.strokeRect(100, 100, 1200, 700);
  wall(12, [580, 100], [580, 340]); wall(12, [580, 430], [580, 800]); wall(12, [820, 100], [820, 340]); wall(12, [820, 430], [820, 800]);
  wall(8, [100, 430], [270, 430]); wall(8, [350, 430], [580, 430]); wall(8, [340, 430], [340, 560]); wall(8, [340, 640], [340, 800]);
  wall(8, [820, 430], [1050, 430]); wall(8, [1130, 430], [1300, 430]); wall(8, [1060, 430], [1060, 560]); wall(8, [1060, 640], [1060, 800]);
  paint.strokeStyle = '#8b949e';
  for (let x = 610; x <= 790; x += 20) wall(3, [x, 560], [x, 790]);
  // Les fenêtres : le mur s'ouvre.
  paint.strokeStyle = '#ffffff';
  for (const x of [200, 420, 900, 1120]) for (const y of [100, 800]) wall(10, [x, y], [x + 100, y]);
  paint.fillStyle = '#57606a';
  paint.font = '600 26px system-ui, sans-serif';
  paint.textAlign = 'center';
  for (const [text, x, y] of [['Séjour', 340, 270], ['Chambre', 220, 620], ['Bains', 460, 620], ['Palier', 700, 270], ['Séjour', 1060, 270], ['Bains', 940, 620], ['Chambre', 1180, 620]] as const) paint.fillText(text, x, y);
});

/** Un mur, sa plinthe, et la fissure dont parle l'observation. */
const crack = () => drawing(1200, 900, (paint) => {
  const light = paint.createLinearGradient(0, 0, 1200, 0);
  light.addColorStop(0, '#d9d5cc');
  light.addColorStop(1, '#efece5');
  paint.fillStyle = light;
  paint.fillRect(0, 0, 1200, 900);
  paint.fillStyle = '#a8794f';
  paint.fillRect(0, 780, 1200, 120);
  paint.fillStyle = '#f7f5f0';
  paint.fillRect(0, 720, 1200, 60);
  paint.strokeStyle = '#6f675b';
  paint.lineJoin = 'round';
  for (const [width, points] of [[7, [[520, 0], [548, 90], [530, 170], [582, 260], [560, 340], [610, 430], [596, 520], [640, 600]]], [4, [[582, 260], [650, 300], [676, 360]]]] as const) {
    paint.lineWidth = width;
    paint.beginPath();
    points.forEach(([x, y], i) => (i === 0 ? paint.moveTo(x, y) : paint.lineTo(x, y)));
    paint.stroke();
  }
});

/** Remplit le magasin, et rend le projet. */
export async function fillExample(store: ChantierStore): Promise<string> {
  const now = new Date(), day = (shift: number) => `${new Date(now.getTime() + shift * 86_400_000).toISOString().slice(0, 10)}T00:00:00Z`;
  /** Un jour passé, à une heure de chantier (heure du navigateur). */
  const when = (shift: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + shift, 9 - (shift % 6), 20);
  // Le nom est là : modifier l'exemple ne demande pas de signer d'abord.
  await store.saveProfile('Vous', '');
  const project = await store.createProject('Projet d’exemple'), lists = listsOf(project);
  for (const [email, role, company] of [
    ['conduite@chantier.example', 'admin', 'Conduite de travaux'], ['atelier@architecte.example', 'editor', 'Atelier d’architecture'],
    ['equipe@peinture.example', 'guest', 'Entreprise de peinture'], ['equipe@menuiserie.example', 'guest', 'Entreprise de menuiserie'],
  ] as const) await store.addMember(project.id, email, role, company);
  const plan = await store.addPlan(project.id, 'Niveau 1', await storey());
  const photo = await crack();
  const at = (x: number, y: number) => ({ plan: plan.id, x, y });
  const observation = (number: number, age: number, init: Partial<Observation>) => newObservation({ stage: 'Visite', priority: 'Normale', ...init }, 'Conduite de travaux', when(age), lists, number);
  const first = observation(1, -9, {
    title: 'Fissure au-dessus de la plinthe', type: 'Défaut', labels: ['Plâtrerie'], priority: 'Haute', assignedTo: 'Entreprise de peinture', dueDate: day(-2), location: { level: 'Niveau 1', room: 'Séjour' },
    drawingPin: at(0.32, 0.4), description: 'Ouvrir, reboucher, puis repeindre le pan entier.', documents: [{ guid: globalThis.crypto.randomUUID(), filename: 'fissure.png', data: photo.blob }],
  });
  const role = exampleRole(), observations = [
    addComment(changeStatus(first, 'En cours', lists, 'Conduite de travaux', when(-6)), 'Enduit posé, il reste la peinture.', 'Entreprise de peinture', when(-3)),
    observation(2, -7, { title: 'Porte palière qui frotte', labels: ['Menuiserie'], assignedTo: 'Entreprise de menuiserie', dueDate: day(4), location: { level: 'Niveau 1', room: 'Palier' }, drawingPin: at(0.415, 0.43) }),
    observation(3, -6, { title: 'Garde-corps à poser avant la visite', type: 'Sécurité', labels: ['Serrurerie'], priority: 'Critique', assignedTo: 'Conduite de travaux', dueDate: day(1), location: { level: 'Niveau 2', room: 'Palier' } }),
    changeStatus(observation(4, -12, { title: 'Joint manquant autour de la douche', labels: ['Plomberie'], assignedTo: 'Conduite de travaux', dueDate: day(-4), location: { level: 'Niveau 1', room: 'Bains' }, drawingPin: at(0.67, 0.75) }), 'Résolue', lists, 'Conduite de travaux', when(-5)),
    observation(5, -2, { title: 'Prise non raccordée', labels: ['Électricité'], location: { level: 'Rez-de-chaussée', room: 'Hall' } }),
    observation(6, -3, { title: 'Traces sur le plafond', labels: ['Peinture'], assignedTo: 'Entreprise de peinture', dueDate: day(6), location: { level: 'Niveau 1', room: 'Chambre' }, drawingPin: at(0.9, 0.62) }),
  ];
  await store.saveObservations(project.id, role === 'guest' ? observations.filter((item) => item.assignedTo === 'Entreprise de peinture') : observations);
  store.playedRole = role;
  return project.id;
}
