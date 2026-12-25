// Le point d'entrée. Les réglages sont décrits dans config.ts.
//   node src/main.ts                                                      le serveur
//   node src/main.ts sauvegarde                                           une sauvegarde entière dans /sauvegardes
//   node src/main.ts restaurer <dossier> [--remplacer] [--incomplete]     la remettre

import { parseArgs } from 'node:util';
import { backUp, CommandError, restore } from './backup.ts';
import { ConfigError, readConfig } from './config.ts';
import { Refusal } from './errors.ts';
import { errorDetails, jsonLog, type Log } from './log.ts';
import { startServer } from './server.ts';

const say = (line: string) => { process.stdout.write(`${line}\n`); };
const complain = (line: string) => { process.stderr.write(`${line}\n`); };
/** Une commande parle à une personne : du journal, seulement ce qui explique un problème. */
const problems: Log = (level, event, details) => { if (level !== 'info') complain(JSON.stringify({ event, ...details })); };

async function serve(): Promise<void> {
  const server = await startServer(readConfig(process.env), jsonLog);
  const stop = (signal: string) => {
    jsonLog('info', 'stopping', { signal });
    server.close().then(() => process.exit(0), (error: unknown) => {
      jsonLog('error', 'stop.failed', errorDetails(error));
      process.exit(1);
    });
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

async function command(name: string, args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, strict: false, options: { remplacer: { type: 'boolean' }, incomplete: { type: 'boolean' } } });
  const unknown = Object.keys(values).find((option) => option !== 'remplacer' && option !== 'incomplete');
  if (unknown) throw new CommandError(`Option inconnue : --${unknown}.`);
  if (name === 'sauvegarde' && args.length === 0) await backUp(readConfig(process.env), say, problems);
  else if (name === 'restaurer' && positionals.length <= 1) await restore(readConfig(process.env), positionals[0], { replace: values.remplacer === true, incomplete: values.incomplete === true }, say, problems);
  else throw new CommandError('Commandes : « sauvegarde », ou « restaurer <dossier> [--remplacer] [--incomplete] ». Sans commande, le serveur démarre.');
}

const [name, ...args] = process.argv.slice(2);
if (name === undefined) {
  try {
    await serve();
  } catch (error) {
    jsonLog('error', 'start.failed', error instanceof ConfigError ? { message: error.message } : errorDetails(error));
    process.exit(1);
  }
} else {
  try {
    await command(name, args);
  } catch (error) {
    const explained = error instanceof CommandError || error instanceof ConfigError || error instanceof Refusal;
    complain(`Échec : ${explained ? error.message : JSON.stringify(errorDetails(error))}`);
    process.exitCode = 1;
  }
}
