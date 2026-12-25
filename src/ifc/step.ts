// Lecture d'un fichier STEP (ISO 10303-21, le format texte des .ifc), octet par octet et en flux : le fichier n'est jamais gardé
// en entier. Chaque instruction « #12=IFCWALL(…); » est soit gardée telle quelle (ses arguments, en octets), soit sautée sans être
// décodée : c'est le cas de la géométrie, neuf dixièmes d'un fichier courant.

/** Un renvoi à une autre instruction : « #12 ». */
export class StepRef {
  readonly id: number;
  constructor(id: number) {
    this.id = id;
  }
}

/** Une énumération : « .USERDEFINED. ». */
export class StepEnum {
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
}

/** Une valeur avec son type : « IFCLENGTHMEASURE(200.) ». */
export class StepTyped {
  readonly type: string;
  readonly value: StepValue;
  constructor(type: string, value: StepValue) {
    this.type = type;
    this.value = value;
  }
}

/** null : « $ » (valeur absente) ou « * » (valeur calculée). `.T.` et `.F.` sont des booléens. */
export type StepValue = null | string | number | boolean | StepRef | StepEnum | StepTyped | StepValue[];

const SPACE = 32, HASH = 35, DOLLAR = 36, QUOTE = 39, OPEN = 40, CLOSE = 41, STAR = 42, COMMA = 44, DOT = 46, SLASH = 47, SEMICOLON = 59, EQUALS = 61, DOUBLE = 34, BACKSLASH = 92;
const isDigit = (c: number): boolean => c >= 48 && c <= 57;

const utf8 = new TextDecoder('utf-8', { fatal: true });
const windows = new TextDecoder('windows-1252');
const pages = new Map<string, TextDecoder>();

function ascii(bytes: Uint8Array, start: number, end: number): string {
  if (end - start < 4096) return String.fromCharCode.apply(null, bytes.subarray(start, end) as unknown as number[]);
  return windows.decode(bytes.subarray(start, end));
}

/** Un caractère d'une page ISO 8859 (« \PB\ » : 8859-2…) : le code écrit, plus 128. */
function pageChar(page: string, code: number): string {
  if (page === 'A') return String.fromCharCode(code);
  let decoder = pages.get(page);
  if (!decoder) {
    try {
      decoder = new TextDecoder(`iso-8859-${page.charCodeAt(0) - 64}`);
    } catch {
      decoder = windows;
    }
    pages.set(page, decoder);
  }
  return decoder.decode(Uint8Array.of(code));
}

/**
 * Le texte entre deux apostrophes, échappements compris : `''`, `\\`, `\S\`, `\P.\`, `\X\`, `\X2\…\X0\`, `\X4\…\X0\`. La norme
 * n'admet que l'ASCII, mais des logiciels écrivent des accents tels quels : ces octets sont lus en UTF-8 s'ils en sont, sinon en
 * Windows-1252.
 */
export function decodeText(bytes: Uint8Array, start: number, end: number): string {
  let special = false, high = false;
  for (let p = start; p < end; p++) {
    const c = bytes[p];
    if (c === BACKSLASH || c === QUOTE) special = true;
    else if (c >= 128) high = true;
  }
  let text: string;
  if (!high) text = ascii(bytes, start, end);
  else {
    try {
      text = utf8.decode(bytes.subarray(start, end));
    } catch {
      text = windows.decode(bytes.subarray(start, end));
    }
  }
  if (!special) return text;
  let page = 'A';
  return text.replace(/''|\\\\|\\S\\([\s\S])|\\P([A-I])\\|\\X\\([0-9A-Fa-f]{2})|\\X2\\((?:[0-9A-Fa-f]{4})*)\\X0\\|\\X4\\((?:[0-9A-Fa-f]{8})*)\\X0\\/g, (found, shifted?: string, nextPage?: string, byte?: string, wide?: string, full?: string) => {
    if (found === "''") return "'";
    if (found === '\\\\') return '\\';
    if (shifted !== undefined) return pageChar(page, (shifted.charCodeAt(0) & 127) + 128);
    if (nextPage !== undefined) {
      page = nextPage;
      return '';
    }
    if (byte !== undefined) return String.fromCharCode(parseInt(byte, 16));
    const hex = wide ?? full ?? '', size = wide !== undefined ? 4 : 8;
    let out = '';
    for (let i = 0; i < hex.length; i += size) {
      const code = parseInt(hex.slice(i, i + size), 16);
      out += size === 4 ? String.fromCharCode(code) : code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
    }
    return out;
  });
}

/** Lit les arguments d'une instruction, un par un. `position` est juste après la parenthèse ouvrante. */
class ArgumentReader {
  private readonly bytes: Uint8Array;
  private position: number;
  constructor(bytes: Uint8Array, position: number) {
    this.bytes = bytes;
    this.position = position;
  }

  /** L'octet significatif suivant, sans avancer au-delà ; blancs et commentaires sont passés. */
  private peek(): number {
    const { bytes } = this;
    for (;;) {
      const c = bytes[this.position];
      if (c <= SPACE) this.position++;
      else if (c === SLASH && bytes[this.position + 1] === STAR) {
        let p = this.position + 2;
        while (p < bytes.length && !(bytes[p] === STAR && bytes[p + 1] === SLASH)) p++;
        this.position = p + 2;
      } else return c;
    }
  }

  /** Les valeurs jusqu'à la parenthèse fermante. */
  list(): StepValue[] {
    const out: StepValue[] = [];
    for (;;) {
      const c = this.peek();
      if (c === CLOSE || c === undefined || c === SEMICOLON) {
        this.position++;
        return out;
      }
      if (c === COMMA) {
        this.position++;
        continue;
      }
      out.push(this.value(c));
    }
  }

  private value(c: number): StepValue {
    const { bytes } = this;
    const start = this.position;
    if (c === QUOTE) {
      let p = start + 1;
      while (p < bytes.length && (bytes[p] !== QUOTE || bytes[p + 1] === QUOTE)) p += bytes[p] === QUOTE ? 2 : 1;
      this.position = p + 1;
      return decodeText(bytes, start + 1, p);
    }
    if (c === HASH) {
      let id = 0, p = start + 1;
      while (isDigit(bytes[p])) id = id * 10 + bytes[p++] - 48;
      this.position = p;
      return new StepRef(id);
    }
    if (c === DOLLAR || c === STAR) {
      this.position++;
      return null;
    }
    if (c === OPEN) {
      this.position++;
      return this.list();
    }
    if (c === DOT && !isDigit(bytes[start + 1])) {
      let p = start + 1;
      while (p < bytes.length && bytes[p] !== DOT) p++;
      this.position = p + 1;
      const name = ascii(bytes, start + 1, p);
      return name === 'T' ? true : name === 'F' ? false : new StepEnum(name);
    }
    if (c === DOUBLE) {
      let p = start + 1;
      while (p < bytes.length && bytes[p] !== DOUBLE) p++;
      this.position = p + 1;
      return ascii(bytes, start + 1, p);
    }
    let p = start;
    for (let b = bytes[p]; b !== COMMA && b !== CLOSE && b !== OPEN && b !== SEMICOLON && b > SPACE; b = bytes[p]) p++;
    if (p === start) {
      this.position++;
      return null;
    }
    this.position = p;
    const word = ascii(bytes, start, p);
    if (this.peek() === OPEN) {
      this.position++;
      return new StepTyped(word.toUpperCase(), this.list()[0] ?? null);
    }
    const number = Number(word);
    return Number.isFinite(number) ? number : null;
  }
}

/** Les arguments d'une instruction ; `start` : l'octet qui suit la parenthèse ouvrante. */
export const parseArguments = (bytes: Uint8Array, start: number): StepValue[] => new ArgumentReader(bytes, start).list();

/** Le premier argument, s'il est un texte : le nom d'une propriété, sans lire le reste. */
export function firstText(bytes: Uint8Array, start: number): string {
  let p = start;
  while (bytes[p] <= SPACE) p++;
  if (bytes[p] !== QUOTE) return '';
  const from = ++p;
  while (p < bytes.length && (bytes[p] !== QUOTE || bytes[p + 1] === QUOTE)) p += bytes[p] === QUOTE ? 2 : 1;
  return decodeText(bytes, from, p);
}

export interface StepSink {
  /** Faut-il garder cette instruction ? `offset` est sa place dans le fichier. */
  wants(id: number, buffer: Uint8Array, nameStart: number, nameEnd: number, offset: number): boolean;
  /** L'instruction gardée, juste après `wants` : ses arguments commencent à `start` (après la parenthèse) et finissent avant `end`. */
  keep(id: number, buffer: Uint8Array, start: number, end: number): void;
}

/** Où en est la lecture d'une instruction : dehors, dans un texte, dans un commentaire, ou juste après « / » ou « * ». */
const OUTSIDE = 0, IN_TEXT = 1, IN_COMMENT = 2, AFTER_SLASH = 3, AFTER_STAR = 4;

/** Découpe un flux d'octets en instructions, quel que soit l'endroit où les morceaux sont coupés. */
export class StepScanner {
  /** Les instructions d'en-tête (FILE_NAME…) et leurs arguments. */
  readonly header = new Map<string, StepValue[]>();
  /** Vrai une fois lue la dernière ligne du fichier : sinon, il est incomplet. */
  ended = false;
  /** Instructions de données lues, gardées ou non. */
  count = 0;
  private readonly sink: StepSink;
  private carry: Uint8Array = new Uint8Array(0);
  private received = 0;
  private skipping = false;
  private state = OUTSIDE;
  private inData = false;

  constructor(sink: StepSink, inData = false) {
    this.sink = sink;
    this.inData = inData;
  }

  /** La place qui suit le « ; » de l'instruction, ou -1 si elle continue après ce morceau. */
  private skip(buffer: Uint8Array, from: number): number {
    const end = buffer.length;
    let p = from, state = this.state;
    while (p < end) {
      const c = buffer[p++];
      if (state === OUTSIDE) {
        if (c === SEMICOLON) {
          this.state = OUTSIDE;
          return p;
        }
        if (c === QUOTE) state = IN_TEXT;
        else if (c === SLASH) state = AFTER_SLASH;
      } else if (state === IN_TEXT) {
        // « '' » referme puis rouvre le texte : le résultat est le même.
        if (c === QUOTE) state = OUTSIDE;
      } else if (state === AFTER_SLASH) {
        state = c === STAR ? IN_COMMENT : OUTSIDE;
        if (state === OUTSIDE) p--;
      } else if (state === IN_COMMENT) {
        if (c === STAR) state = AFTER_STAR;
      } else if (c === SLASH) state = OUTSIDE;
      else if (c !== STAR) state = IN_COMMENT;
    }
    this.state = state;
    return -1;
  }

  push(chunk: Uint8Array): void {
    let buffer = chunk;
    if (this.carry.length > 0) {
      buffer = new Uint8Array(this.carry.length + chunk.length);
      buffer.set(this.carry);
      buffer.set(chunk, this.carry.length);
    }
    const base = this.received - this.carry.length;
    this.received += chunk.length;
    this.carry = new Uint8Array(0);
    const end = buffer.length;
    let p = 0;
    if (this.skipping) {
      p = this.skip(buffer, 0);
      if (p < 0) return;
      this.skipping = false;
    }
    while (p < end && !this.ended) {
      if (buffer[p] <= SPACE) {
        p++;
        continue;
      }
      const start = p;
      if (buffer[p] === SLASH) {
        // Un commentaire entre deux instructions.
        let q = p + 2;
        while (q + 1 < end && !(buffer[q] === STAR && buffer[q + 1] === SLASH)) q++;
        if (q + 1 >= end) {
          this.carry = buffer.slice(start);
          return;
        }
        p = q + 2;
        continue;
      }
      if (buffer[p] !== HASH || !this.inData) {
        const next = this.skip(buffer, p);
        if (next < 0) {
          this.state = OUTSIDE;
          this.carry = buffer.slice(start);
          return;
        }
        this.section(buffer, start, next - 1);
        p = next;
        continue;
      }
      let id = 0;
      for (p++; p < end && isDigit(buffer[p]); p++) id = id * 10 + buffer[p] - 48;
      while (p < end && (buffer[p] <= SPACE || buffer[p] === EQUALS)) p++;
      const nameStart = p;
      while (p < end && buffer[p] > SPACE && buffer[p] !== OPEN && buffer[p] !== SEMICOLON) p++;
      const nameEnd = p;
      while (p < end && buffer[p] <= SPACE) p++;
      if (p >= end) {
        this.carry = buffer.slice(start);
        return;
      }
      this.count++;
      const wanted = buffer[p] === OPEN && this.sink.wants(id, buffer, nameStart, nameEnd, base + start);
      const next = this.skip(buffer, wanted ? p + 1 : p);
      if (next < 0) {
        if (wanted) {
          this.state = OUTSIDE;
          this.count--;
          this.carry = buffer.slice(start);
        } else this.skipping = true;
        return;
      }
      if (wanted) this.sink.keep(id, buffer, p + 1, next - 1);
      p = next;
    }
  }

  private section(buffer: Uint8Array, start: number, end: number): void {
    // Seul l'en-tête est du texte à garder ; le reste n'est qu'un mot (DATA, ENDSEC…).
    const text = ascii(buffer, start, Math.min(end, start + 24)).trim().toUpperCase();
    if (text.startsWith('DATA')) this.inData = true;
    else if (text.startsWith('END-ISO')) this.ended = true;
    else if (!this.inData && text.startsWith('FILE_')) {
      const open = buffer.indexOf(OPEN, start);
      if (open >= 0 && open < end) this.header.set(text.slice(0, open - start).trim(), parseArguments(buffer, open + 1));
    }
  }
}
