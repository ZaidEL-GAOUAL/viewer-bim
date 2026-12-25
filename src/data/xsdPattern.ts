// Les motifs (expressions régulières) de XML Schema, ceux des restrictions d'un IDS. Ils ne sont pas donnés au moteur du navigateur :
// la syntaxe n'est pas la même (« \i », « \c », soustraction de classes, « ^ » et « $ » sans rôle d'ancre), et un motif comme
// « (a+)+b » y prend un temps exponentiel, page figée.
//
// Un motif XSD n'a ni référence arrière ni condition d'avancée : il se lit en suivant à la fois tous les états possibles, un
// caractère après l'autre, sans jamais revenir en arrière. Le temps est au pire (longueur de la valeur × taille du motif), et les
// deux sont bornés. Un motif porte toujours sur la valeur entière.

/** Le motif ne peut pas être évalué ; le message dit pourquoi, en une phrase sans majuscule ni point. */
export class PatternError extends Error {}

/** Au-delà, une valeur n'est pas jugée, et un motif est refusé. */
export const MAX_TEXT = 1000;
export const MAX_PATTERN = 1000;
const MAX_STATES = 1000;

/** Les pas faits depuis le chargement : un travail découpé en tranches s'en sert pour rendre la main à temps. */
export const patternWork = { steps: 0 };

type CharTest = (code: number, char: string) => boolean;
type Node =
  | { kind: 'char'; test: CharTest }
  | { kind: 'sequence'; items: Node[] }
  | { kind: 'choice'; options: Node[] }
  | { kind: 'repeat'; item: Node; min: number; max: number };

// --- Caractères ------------------------------------------------------------------------------------------------------------------

const property = (name: string): CharTest => {
  const expression = new RegExp(`^\\p{${name}}$`, 'u');
  return (_, char) => expression.test(char);
};
const not = (test: CharTest): CharTest => (code, char) => !test(code, char);
const inRanges = (ranges: readonly (readonly [number, number])[]): CharTest => (code) => ranges.some(([from, to]) => code >= from && code <= to);

// Premier caractère et caractères suivants d'un nom, d'après XML 1.0 (cinquième édition).
const NAME_START = [[0x3a, 0x3a], [0x41, 0x5a], [0x5f, 0x5f], [0x61, 0x7a], [0xc0, 0xd6], [0xd8, 0xf6], [0xf8, 0x2ff], [0x370, 0x37d], [0x37f, 0x1fff], [0x200c, 0x200d], [0x2070, 0x218f], [0x2c00, 0x2fef], [0x3001, 0xd7ff], [0xf900, 0xfdcf], [0xfdf0, 0xfffd], [0x10000, 0xeffff]] as const;
const NAME_REST = [[0x2d, 0x2e], [0x30, 0x39], [0xb7, 0xb7], [0x300, 0x36f], [0x203f, 0x2040]] as const;
const space: CharTest = (code) => code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
const nameStart = inRanges(NAME_START), nameChar = inRanges([...NAME_START, ...NAME_REST]);
const digit = property('Nd'), punctuation = property('P'), separator = property('Z'), other = property('C');
const word: CharTest = (code, char) => !punctuation(code, char) && !separator(code, char) && !other(code, char);
const CLASSES: Readonly<Record<string, CharTest>> = {
  s: space, S: not(space), i: nameStart, I: not(nameStart), c: nameChar, C: not(nameChar), d: digit, D: not(digit), w: word, W: not(word),
};
const CATEGORY = /^(?:L[ultmo]?|M[nce]?|N[dlo]?|P[cdseifo]?|Z[slp]?|S[mcko]?|C[cfon]?)$/;
/** Les blocs Unicode du latin ; les autres sont refusés, avec leur nom. */
const BLOCKS: Readonly<Record<string, readonly [number, number]>> = { 'IsBasicLatin': [0, 0x7f], 'IsLatin-1Supplement': [0x80, 0xff], 'IsLatinExtended-A': [0x100, 0x17f], 'IsLatinExtended-B': [0x180, 0x24f] };
const CONTROLS: Readonly<Record<string, string>> = { n: '\n', r: '\r', t: '\t' };

const literal = (char: string): CharTest => {
  const wanted = char.codePointAt(0)!;
  return (code) => code === wanted;
};

// --- Lecture du motif ------------------------------------------------------------------------------------------------------------

function parse(source: string): Node {
  const chars = [...source];
  let at = 0, depth = 0;
  const fail = (reason: string): never => { throw new PatternError(reason); };

  /** Après « \ » : une classe de caractères, ou un seul caractère. */
  const escape = (): CharTest | string => {
    const char = chars[at++];
    if (char === undefined) return fail('motif terminé par « \\ »');
    if (char in CONTROLS) return CONTROLS[char];
    if (Object.hasOwn(CLASSES, char)) return CLASSES[char];
    if (char === 'p' || char === 'P') {
      const end = chars[at] === '{' ? chars.indexOf('}', at) : -1;
      if (end < 0) return fail(`« \\${char} » sans catégorie de caractères`);
      const name = chars.slice(at + 1, end).join('');
      at = end + 1;
      const test = CATEGORY.test(name) ? property(name) : Object.hasOwn(BLOCKS, name) ? inRanges([BLOCKS[name]]) : fail(`catégorie de caractères « ${name} » non prise en charge`);
      return char === 'P' ? not(test) : test;
    }
    if (/[\p{L}\p{N}]/u.test(char)) return fail(`« \\${char} » n’existe pas dans les motifs XSD`);
    return char;
  };

  /** Après « [ », jusqu'au crochet fermant compris. */
  const charClass = (): CharTest => {
    if (++depth > 50) fail('motif trop long ou trop imbriqué');
    const negative = chars[at] === '^';
    if (negative) at++;
    const tests: CharTest[] = [];
    let removed: CharTest | undefined;
    for (;;) {
      const char = chars[at++];
      if (char === undefined) return fail('crochet jamais fermé');
      if (char === ']') {
        if (tests.length === 0) fail('crochets vides');
        break;
      }
      if (char === '[') fail('crochet ouvert dans des crochets');
      if (char === '-' && chars[at] === '[' && tests.length > 0) {
        at++;
        removed = charClass();
        if (chars[at++] !== ']') fail('crochet attendu après une soustraction de classe');
        break;
      }
      if (char === '-' && tests.length > 0 && chars[at] !== ']') fail('tiret au sens ambigu entre crochets');
      const first = char === '\\' ? escape() : char;
      const ranged = chars[at] === '-' && chars[at + 1] !== ']' && chars[at + 1] !== '[';
      if (!ranged) {
        tests.push(typeof first === 'string' ? literal(first) : first);
        continue;
      }
      at++;
      const next = chars[at++], last = next === '\\' ? escape() : next;
      if (last === undefined) return fail('crochet jamais fermé');
      if (typeof first !== 'string' || typeof last !== 'string') return fail('tiret au sens ambigu entre crochets');
      const from = first.codePointAt(0)!, to = last.codePointAt(0)!;
      if (from > to) fail(`intervalle « ${first}-${last} » à l’envers`);
      tests.push(inRanges([[from, to]]));
    }
    depth--;
    const any: CharTest = (code, char) => tests.some((test) => test(code, char)) !== negative;
    return removed ? (code, char) => any(code, char) && !removed(code, char) : any;
  };

  const quantity = (): [number, number] | null => {
    const char = chars[at];
    if (char === '?' || char === '*' || char === '+') {
      at++;
      return char === '?' ? [0, 1] : char === '*' ? [0, Infinity] : [1, Infinity];
    }
    if (char !== '{') return null;
    const end = chars.indexOf('}', at), match = /^(\d+)(?:(,)(\d*))?$/.exec(chars.slice(at + 1, end < 0 ? at + 1 : end).join(''));
    if (!match) return fail('répétition « {…} » illisible');
    at = end + 1;
    const min = Number(match[1]), max = match[2] ? (match[3] ? Number(match[3]) : Infinity) : min;
    if (min > max) fail(`répétition « {${min},${max}} » à l’envers`);
    if (min > MAX_STATES || (max !== Infinity && max > MAX_STATES)) fail('motif trop long : trop de répétitions');
    return [min, max];
  };

  const ANCHOR = '« ^ » et « $ » ne sont pas des ancres dans un motif XSD, le sens voulu n’est pas sûr';
  const branch = (): Node => {
    const items: Node[] = [];
    for (let first = true; at < chars.length && chars[at] !== '|' && chars[at] !== ')'; first = false) {
      const char = chars[at++];
      let item: Node;
      if (char === '(') {
        if (chars[at] === '?') fail('« (?…) » n’existe pas dans les motifs XSD');
        if (++depth > 50) fail('motif trop long ou trop imbriqué');
        item = choice();
        if (chars[at++] !== ')') fail('parenthèse jamais fermée');
        depth--;
      } else if (char === '[') item = { kind: 'char', test: charClass() };
      else if (char === '.') item = { kind: 'char', test: (code) => code !== 0x0a && code !== 0x0d };
      else if (char === '\\') {
        const found = escape();
        item = { kind: 'char', test: typeof found === 'string' ? literal(found) : found };
      } else if ('?*+{'.includes(char)) return fail(`répétition « ${char} » sans rien à répéter`);
      else if (char === ']') return fail('crochet fermé sans être ouvert');
      else if (char === '}') return fail('accolade fermée sans être ouverte');
      else {
        if (char === '^' && first || char === '$' && (at === chars.length || chars[at] === '|' || chars[at] === ')')) fail(ANCHOR);
        item = { kind: 'char', test: literal(char) };
      }
      const repeated = quantity();
      items.push(repeated ? { kind: 'repeat', item, min: repeated[0], max: repeated[1] } : item);
    }
    return { kind: 'sequence', items };
  };
  const choice = (): Node => {
    const options = [branch()];
    while (chars[at] === '|') {
      at++;
      options.push(branch());
    }
    return options.length === 1 ? options[0] : { kind: 'choice', options };
  };

  const root = choice();
  if (at < chars.length) fail('parenthèse fermée sans être ouverte');
  return root;
}

// --- Évaluation ------------------------------------------------------------------------------------------------------------------

/** Un état : lire un caractère puis passer au suivant, aller en `to` (et en `or`), ou accepter. */
type State = { test: CharTest } | { to: number; or: number } | null;

function states(root: Node): State[] {
  const out: State[] = [];
  let calls = 0;
  const emit = (node: Node): void => {
    // Des répétitions de rien (« (){1000} ») n'ajoutent aucun état : les appels sont comptés aussi.
    if (++calls > 10 * MAX_STATES || out.length > MAX_STATES) throw new PatternError('motif trop long : trop de répétitions');
    if (node.kind === 'char') out.push({ test: node.test });
    else if (node.kind === 'sequence') node.items.forEach(emit);
    else if (node.kind === 'choice') {
      const ends: { to: number; or: number }[] = [];
      node.options.forEach((option, i) => {
        if (i === node.options.length - 1) return emit(option);
        const fork = { to: out.length + 1, or: -1 }, end = { to: -1, or: -1 };
        out.push(fork);
        emit(option);
        out.push(end);
        ends.push(end);
        fork.or = out.length;
      });
      for (const end of ends) end.to = out.length;
    } else {
      for (let i = 0; i < node.min; i++) emit(node.item);
      if (node.max === Infinity) {
        const fork = { to: out.length + 1, or: -1 }, start = out.length;
        out.push(fork);
        emit(node.item);
        out.push({ to: start, or: -1 });
        fork.or = out.length;
      } else {
        const forks: { to: number; or: number }[] = [];
        for (let i = node.min; i < node.max; i++) {
          const fork = { to: out.length + 1, or: -1 };
          out.push(fork);
          forks.push(fork);
          emit(node.item);
        }
        for (const fork of forks) fork.or = out.length;
      }
    }
  };
  emit(root);
  out.push(null);
  return out;
}

/** Lit un motif. La fonction rendue dit si la valeur entière y répond ; `null` si la valeur est trop longue pour être jugée. */
export function compilePattern(source: string): (text: string) => boolean | null {
  if (source.length > MAX_PATTERN) throw new PatternError('motif trop long');
  const program = states(parse(source));
  const seen = new Uint32Array(program.length), waiting: number[] = [];
  let turn = 0;
  /** Ajoute un état et tous ceux qu'on atteint sans rien lire ; vrai si la fin est atteinte. */
  const reach = (state: number, into: number[]): boolean => {
    let accepted = false;
    waiting.push(state);
    while (waiting.length > 0) {
      const next = waiting.pop()!;
      if (next < 0 || seen[next] === turn) continue;
      seen[next] = turn;
      patternWork.steps++;
      const what = program[next];
      if (what === null) accepted = true;
      else if ('test' in what) into.push(next);
      else waiting.push(what.to, what.or);
    }
    return accepted;
  };
  return (text) => {
    if (text.length > MAX_TEXT) return null;
    let current: number[] = [];
    turn++;
    let accepted = reach(0, current);
    for (const char of text) {
      if (current.length === 0) return false;
      const code = char.codePointAt(0)!, next: number[] = [];
      turn++;
      accepted = false;
      for (const state of current) {
        patternWork.steps++;
        if ((program[state] as { test: CharTest }).test(code, char)) accepted = reach(state + 1, next) || accepted;
      }
      current = next;
    }
    return accepted;
  };
}
