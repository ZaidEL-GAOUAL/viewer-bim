// Un classeur Excel (.xlsx) écrit sans dépendance : des feuilles de texte et de vrais nombres, en-tête figé, filtre, totaux.
// Le format est une archive zip de fichiers XML (ECMA-376) ; l'archive est écrite par data/zip.ts, compressée.
//
// Un texte est toujours écrit comme un texte (table des chaînes, format « Texte ») : « =1+1 », « +33 1 » ou « 007 » n'est
// jamais lu comme une formule ni un nombre, même si la cellule est modifiée puis validée dans Excel.

import { integer } from './text.ts';
import { writeZip } from './zip.ts';

export interface SheetColumn {
  header: string;
  /** Largeur en caractères ; à défaut, d'après l'en-tête et les premières lignes. */
  width?: number;
  format?: 'text' | 'number' | 'integer';
  /** Faux : pas de total pour cette colonne de nombres (une hauteur ne s'additionne pas). */
  total?: boolean;
}

export interface Sheet {
  name: string;
  columns: readonly SheetColumn[];
  rows: readonly (readonly (string | number | null)[])[];
  /** Une dernière ligne de totaux, qui suivent le filtre d'Excel. */
  totals?: boolean;
}

/** Lignes au plus d'une feuille Excel, en-tête compris. */
const MAX_ROWS = 1_048_576;
/** Caractères au plus d'une cellule. */
const MAX_TEXT = 32_767;
const NAME_LENGTH = 31;

// Rang des styles écrits dans `STYLES` (cellXfs).
const STYLE = { header: 1, text: 2, number: 3, integer: 4, totalText: 5, totalNumber: 6, totalInteger: 7 } as const;

const STYLES = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00##"/></numFmts>`
  + '<fonts count="2"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><name val="Arial"/></font></fonts>'
  + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE4EAF1"/><bgColor indexed="64"/></patternFill></fill></fills>'
  + '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top style="thin"><color auto="1"/></top><bottom/><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="8">'
  + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
  + '<xf numFmtId="49" fontId="1" fillId="2" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>'
  + '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf>'
  + '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf>'
  + '<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf>'
  + '<xf numFmtId="49" fontId="1" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>'
  + '<xf numFmtId="164" fontId="1" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>'
  + '<xf numFmtId="3" fontId="1" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>'
  + '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

/** Le texte tel que XML et Excel l'acceptent : caractères interdits retirés, « _x0041_ » protégé (Excel y lirait un caractère). */
function xmlText(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/_(?=x[0-9a-f]{4}_)/gi, '_x005F_')
    .replace(/[&<>"]/g, (char) => ENTITIES[char]);
}

/** « A », « Z », « AA »… */
function columnName(index: number): string {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

/** Des noms qu'Excel accepte : 31 caractères, sans []:*?/\, sans apostrophe au bord, chacun différent (casse ignorée). */
export function sheetNames(names: readonly string[]): string[] {
  const taken = new Set<string>();
  return names.map((raw, i) => {
    const clean = raw.replace(/\[/g, '(').replace(/\]/g, ')').replace(/[/\\]/g, '-').replace(/[:*?\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().replace(/^'+|'+$/g, '');
    // « History » est un nom réservé d'Excel.
    const base = (/^history$/i.test(clean) ? `${clean}_` : clean) || `Feuille ${i + 1}`;
    let name = base.slice(0, NAME_LENGTH).trim();
    for (let n = 2; taken.has(name.toLowerCase()); n++) {
      const suffix = ` (${n})`;
      name = base.slice(0, NAME_LENGTH - suffix.length).trim() + suffix;
    }
    taken.add(name.toLowerCase());
    return name;
  });
}

const isNumeric = (column: SheetColumn): boolean => column.format === 'number' || column.format === 'integer';

/** Largeur d'une colonne : celle demandée, ou de quoi lire l'en-tête et les premières lignes, entre 8 et 60 caractères. */
function widthOf(sheet: Sheet, c: number): number {
  const column = sheet.columns[c];
  if (column.width) return column.width;
  let longest = column.header.length + 3;
  for (let r = 0; r < Math.min(200, sheet.rows.length); r++) longest = Math.max(longest, isNumeric(column) ? 10 : String(sheet.rows[r][c] ?? '').length + 2);
  return Math.min(60, Math.max(8, longest));
}

/** Le classeur, prêt à être enregistré en .xlsx. */
export async function writeXlsx(sheets: readonly Sheet[]): Promise<Uint8Array<ArrayBuffer>> {
  for (const { name, rows, totals } of sheets) {
    if (rows.length + 1 + (totals ? 1 : 0) > MAX_ROWS) throw new Error(`« ${name} » a ${integer.format(rows.length)} lignes : une feuille Excel en contient ${integer.format(MAX_ROWS - 1)} lignes au plus. Réduisez la sélection.`);
  }
  // Les textes, une fois chacun : les cellules n'en portent que le rang.
  const strings = new Map<string, number>();
  let uses = 0;
  const shared = (text: string): number => {
    const value = text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
    uses++;
    let index = strings.get(value);
    if (index === undefined) strings.set(value, (index = strings.size));
    return index;
  };
  const encoder = new TextEncoder();
  const names = sheetNames(sheets.map((sheet) => sheet.name));
  const files: { name: string; data: Uint8Array }[] = [];

  sheets.forEach((sheet, s) => {
    const { columns, rows } = sheet;
    const letters = columns.map((_, c) => columnName(c));
    const parts: string[] = [];
    const lines: string[] = [`<row r="1" ht="28" customHeight="1">${columns.map((column, c) => `<c r="${letters[c]}1" s="${STYLE.header}" t="s"><v>${shared(column.header)}</v></c>`).join('')}</row>`];
    const sums = columns.map(() => 0);
    rows.forEach((row, r) => {
      let xml = `<row r="${r + 2}">`;
      for (let c = 0; c < columns.length; c++) {
        const value = row[c];
        if (value === null || value === undefined || value === '') continue;
        const ref = `${letters[c]}${r + 2}`;
        if (typeof value === 'number') {
          if (!Number.isFinite(value)) continue;
          sums[c] += value;
          xml += `<c r="${ref}" s="${columns[c].format === 'integer' ? STYLE.integer : STYLE.number}"><v>${value}</v></c>`;
        } else xml += `<c r="${ref}" s="${STYLE.text}" t="s"><v>${shared(value)}</v></c>`;
      }
      lines.push(`${xml}</row>`);
      // Par paquets : une seule chaîne de cent mille lignes serait recopiée sans cesse.
      if (lines.length > 2000) parts.push(lines.splice(0).join(''));
    });
    const last = rows.length + 1;
    if (sheet.totals && rows.length > 0) {
      lines.push(`<row r="${last + 1}">${columns.map((column, c) => {
        const ref = `${letters[c]}${last + 1}`;
        if (isNumeric(column) && column.total !== false) return `<c r="${ref}" s="${column.format === 'integer' ? STYLE.totalInteger : STYLE.totalNumber}"><f>SUBTOTAL(109,${letters[c]}2:${letters[c]}${last})</f><v>${sums[c]}</v></c>`;
        return c === 0 ? `<c r="${ref}" s="${STYLE.totalText}" t="s"><v>${shared('Total')}</v></c>` : '';
      }).join('')}</row>`);
    }
    parts.push(lines.join(''));
    const xml = `${HEAD}<worksheet xmlns="${MAIN}"><sheetViews><sheetView${s === 0 ? ' tabSelected="1"' : ''} workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft"/></sheetView></sheetViews>`
      + `<sheetFormatPr defaultRowHeight="13"/><cols>${columns.map((_, c) => `<col min="${c + 1}" max="${c + 1}" width="${widthOf(sheet, c)}" customWidth="1"/>`).join('')}</cols>`
      + `<sheetData>${parts.join('')}</sheetData><autoFilter ref="A1:${letters[letters.length - 1]}${last}"/></worksheet>`;
    files.push({ name: `xl/worksheets/sheet${s + 1}.xml`, data: encoder.encode(xml) });
  });

  const relation = (id: number, type: string, target: string) => `<Relationship Id="rId${id}" Type="${OFFICE}/${type}" Target="${target}"/>`;
  const part = (name: string, type: string) => `<Override PartName="/xl/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${type}+xml"/>`;
  const xml = (name: string, content: string) => ({ name, data: encoder.encode(HEAD + content) });
  const count = sheets.length;
  files.unshift(
    xml('[Content_Types].xml', `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${part('workbook', 'sheet.main')}${sheets.map((_, s) => part(`worksheets/sheet${s + 1}`, 'worksheet')).join('')}${part('styles', 'styles')}${part('sharedStrings', 'sharedStrings')}</Types>`),
    xml('_rels/.rels', `<Relationships xmlns="${PACKAGE}/relationships">${relation(1, 'officeDocument', 'xl/workbook.xml')}</Relationships>`),
    xml('xl/workbook.xml', `<workbook xmlns="${MAIN}" xmlns:r="${OFFICE}"><sheets>${names.map((name, s) => `<sheet name="${xmlText(name)}" sheetId="${s + 1}" r:id="rId${s + 1}"/>`).join('')}</sheets></workbook>`),
    xml('xl/_rels/workbook.xml.rels', `<Relationships xmlns="${PACKAGE}/relationships">${sheets.map((_, s) => relation(s + 1, 'worksheet', `worksheets/sheet${s + 1}.xml`)).join('')}${relation(count + 1, 'styles', 'styles.xml')}${relation(count + 2, 'sharedStrings', 'sharedStrings.xml')}</Relationships>`),
    xml('xl/styles.xml', STYLES),
    xml('xl/sharedStrings.xml', `<sst xmlns="${MAIN}" count="${uses}" uniqueCount="${strings.size}">${[...strings.keys()].map((text) => `<si><t${/^\s|\s$|\n/.test(text) ? ' xml:space="preserve"' : ''}>${xmlText(text)}</t></si>`).join('')}</sst>`),
  );
  return new Uint8Array(await (await writeZip(files, new Date(), { deflate: true })).arrayBuffer());
}

/** Le type d'un classeur Excel, pour son téléchargement. */
export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
