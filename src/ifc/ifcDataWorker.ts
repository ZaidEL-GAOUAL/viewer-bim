// Lit les données d'un IFC hors de la page : elle reste utilisable pendant la lecture d'un gros fichier. Le worker garde ce qu'il a
// lu ; la page reçoit d'abord l'essentiel (niveaux, position, propriétés présentes), puis les seules colonnes qu'elle demande, par
// paquets, pour qu'aucun message ne la bloque.

import { sha256Of } from '../data/sha256.ts';
import { IfcReadError, readIfcData, type IfcColumn, type IfcData, type IfcValue } from './ifcData.ts';

/** Tout ce que la page garde d'un IFC, sauf ses éléments, envoyés à part. */
export type IfcSummary = Omit<IfcData, 'elements' | 'paths' | 'columns'> & { paths: { path: string; count: number }[] };

export type IfcDataRequest = { id: number } & ({ kind: 'open'; file: Blob } | { kind: 'columns'; paths: string[] } | { kind: 'hash' });

export type IfcDataMessage = { id: number } & (
  | { kind: 'progress'; progress: number }
  | { kind: 'elements'; keys: string[]; labels: string[] }
  | { kind: 'summary'; summary: IfcSummary }
  | { kind: 'values'; column: number; values: IfcValue[] }
  | { kind: 'columns'; columns: { path: string; codes: Uint32Array<ArrayBuffer> }[] }
  | { kind: 'hash'; hash: string }
  /** `readable` : le message s'adresse à l'utilisateur ; sinon c'est une panne, dite telle quelle. */
  | { kind: 'error'; message: string; readable: boolean }
);

/** Textes par message : quelques millisecondes de copie dans la page. */
const PACKET = 4000;

let data: IfcData | null = null;
let file: Blob | null = null;

const post = (message: IfcDataMessage, transfer: Transferable[] = []): void => (self as unknown as Worker).postMessage(message, transfer);

/** Au plus dix messages d'avancement par seconde. */
function throttled(id: number): (progress: number) => void {
  let last = 0;
  return (progress) => {
    const now = performance.now();
    if (now - last < 100) return;
    last = now;
    post({ id, kind: 'progress', progress });
  };
}

async function answer(request: IfcDataRequest): Promise<void> {
  const { id } = request;
  if (request.kind === 'open') {
    file = request.file;
    data = await readIfcData(file, throttled(id));
    const { elements, paths, columns: _, ...rest } = data;
    for (let start = 0; start < elements.length; start += PACKET) {
      const part = elements.slice(start, start + PACKET);
      post({ id, kind: 'elements', keys: part.map((element) => element.key), labels: part.map((element) => element.label) });
    }
    post({ id, kind: 'summary', summary: { ...rest, paths: paths() } });
  } else if (request.kind === 'columns') {
    const columns: IfcColumn[] = data!.columns(request.paths);
    columns.forEach(({ values }, column) => {
      for (let start = 0; start < values.length; start += PACKET) post({ id, kind: 'values', column, values: values.slice(start, start + PACKET) });
    });
    post({ id, kind: 'columns', columns: columns.map(({ path, codes }) => ({ path, codes })) }, columns.map(({ codes }) => codes.buffer));
  } else post({ id, kind: 'hash', hash: await sha256Of(file!, throttled(id)) });
}

self.onmessage = (event: MessageEvent<IfcDataRequest>) => {
  answer(event.data).catch((error: unknown) => post({ id: event.data.id, kind: 'error', message: error instanceof Error ? error.message : String(error), readable: error instanceof IfcReadError }));
};
