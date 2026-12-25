// Côté page : un IFC lu par `ifcDataWorker.ts`. L'objet rendu garde les éléments et l'essentiel ; les colonnes et l'empreinte du
// fichier se demandent ensuite.

import type { IfcColumn } from './ifcData.ts';
import type { IfcDataMessage, IfcDataRequest, IfcSummary } from './ifcDataWorker.ts';

/** L'IFC n'a pas pu être lu : le message s'adresse à l'utilisateur. */
export class IfcDataError extends Error {}

type Ask = IfcDataRequest extends infer Request ? (Request extends { id: number } ? Omit<Request, 'id'> : never) : never;

export class IfcDataFile {
  readonly file: File;
  readonly keys: string[] = [];
  readonly labels: string[] = [];
  summary!: IfcSummary;
  private readonly worker: Worker;
  private readonly waiting = new Map<number, { receive(message: IfcDataMessage): void; reject(error: Error): void }>();
  private readonly columns = new Map<string, IfcColumn>();
  private nextId = 1;
  private hash: Promise<string> | null = null;

  private constructor(file: File) {
    this.file = file;
    this.worker = new Worker(new URL('./ifcDataWorker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (event: MessageEvent<IfcDataMessage>) => this.waiting.get(event.data.id)?.receive(event.data);
    this.worker.onerror = (event) => {
      event.preventDefault();
      this.fail(new IfcDataError(`La lecture de l’IFC s’est interrompue${event.message ? ` (${event.message})` : ''}. Le fichier est peut-être trop lourd pour la mémoire disponible : fermez d’autres onglets, ou exportez un lot à la fois.`));
    };
  }

  /** Lit le fichier. `signal` arrête la lecture : la promesse est alors rejetée. */
  static async open(file: File, onProgress: (progress: number) => void, signal?: AbortSignal): Promise<IfcDataFile> {
    const data = new IfcDataFile(file);
    const stop = () => {
      data.close();
      data.fail(new DOMException('Lecture arrêtée.', 'AbortError'));
    };
    signal?.addEventListener('abort', stop, { once: true });
    try {
      data.summary = await data.ask({ kind: 'open', file }, (message) => {
        if (message.kind === 'progress') onProgress(message.progress);
        else if (message.kind === 'elements') {
          data.keys.push(...message.keys);
          data.labels.push(...message.labels);
        } else if (message.kind === 'summary') return message.summary;
        return undefined;
      });
      return data;
    } catch (error) {
      data.close();
      throw error;
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  }

  /** Les colonnes demandées ; celles déjà reçues ne sont pas relues. */
  async load(paths: readonly string[]): Promise<IfcColumn[]> {
    const missing = paths.filter((path) => !this.columns.has(path));
    if (missing.length > 0) {
      const values: IfcColumn['values'][] = missing.map(() => []);
      const received = await this.ask({ kind: 'columns', paths: [...missing] }, (message) => {
        if (message.kind === 'values') for (const value of message.values) values[message.column].push(value);
        return message.kind === 'columns' ? message.columns : undefined;
      });
      received.forEach(({ path, codes }, i) => this.columns.set(path, { path, codes, values: values[i] }));
    }
    return paths.map((path) => this.columns.get(path)!);
  }

  /** L'empreinte SHA-256 du fichier, calculée une fois. */
  sha256(): Promise<string> {
    return (this.hash ??= this.ask({ kind: 'hash' }, (message) => (message.kind === 'hash' ? message.hash : undefined)));
  }

  /** Rend la mémoire : l'objet ne sert plus ensuite. */
  close(): void {
    this.worker.terminate();
  }

  private ask<T>(request: Ask, receive: (message: IfcDataMessage) => T | undefined): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const done = () => this.waiting.delete(id);
      this.waiting.set(id, {
        receive: (message) => {
          if (message.kind === 'error') {
            done();
            reject(new IfcDataError(message.readable ? message.message : `La lecture de l’IFC a échoué : ${message.message}`));
            return;
          }
          const result = receive(message);
          if (result === undefined) return;
          done();
          resolve(result);
        },
        reject: (error) => {
          done();
          reject(error);
        },
      });
      this.worker.postMessage({ id, ...request } as IfcDataRequest);
    });
  }

  private fail(error: Error): void {
    for (const { reject } of [...this.waiting.values()]) reject(error);
  }
}
