// Types de licence-files.mjs, pour les tests (le code JavaScript n'est pas vérifié par tsc).
export const LICENCE_FILES: Record<string, string>;
export const LIBRARIES: string[];
export const LIBRARIES_FILE: string;
export function isCredited(name: string): boolean;
export function packageOf(id: string): string | null;
export function librariesText(root: string): string;
