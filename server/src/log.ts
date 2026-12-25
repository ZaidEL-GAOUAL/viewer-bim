// Le journal : une ligne JSON par évènement, sur la sortie standard. Jamais un mot de passe, un jeton, un cookie, le corps d'une
// requête ni les paramètres de son adresse : on n'y met que ce qui est nommé ici, rien n'est recopié d'une requête en bloc.

export type LogLevel = 'info' | 'warn' | 'error';
export type Log = (level: LogLevel, event: string, details?: Record<string, unknown>) => void;

export const jsonLog: Log = (level, event, details = {}) => {
  process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), level, event, ...details })}\n`);
};

/** Ce qu'il faut d'une erreur pour la comprendre. Une erreur de PostgreSQL cite parfois les valeurs dans `detail` : il est laissé. */
export function errorDetails(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { message: String(error) };
  const { code, table, constraint } = error as { code?: string; table?: string; constraint?: string };
  return { message: error.message, code, table, constraint, stack: error.stack?.split('\n').slice(1, 6).map((line) => line.trim()) };
}
