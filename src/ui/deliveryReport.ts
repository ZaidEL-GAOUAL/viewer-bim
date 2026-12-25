// Le rapport du contrôle avant livraison (PDF, A4 portrait, fond blanc) : les fichiers contrôlés et leur empreinte, le bilan, la vue
// colorée, le tableau par règle, les constats, l'état général de l'IFC et ce qui n'a pas pu être vérifié. Le fichier Excel a toutes
// les lignes ; ici, chaque groupe montre ses premiers éléments. Mise en page par data/sheet.ts, écriture par data/pdf.ts.

import packageJson from '../../package.json' with { type: 'json' };
import type { DeliveryResult } from '../data/delivery.ts';
import { CHECK_LEVELS, QUESTIONS, STATUS_LABELS, deliverySummary, groupCount, notApplied, oncePerElement, type DeliveryFacts, type DeliveryQuestion } from '../data/deliveryGroups.ts';
import { hexToRgb } from '../data/palette.ts';
import { loadPdf, type PdfWriter, type Rgb } from '../data/pdf.ts';
import { occursText, type Requirement, type RequirementCondition, type RequirementRule } from '../data/requirements.ts';
import { isOpen, ruleText } from '../data/valueRule.ts';
import { wrapText } from '../data/sheet.ts';
import { integer, plural } from '../data/text.ts';
import { formatValue } from '../data/metadata.ts';
import { typeText } from '../ifc/dataTypes.ts';
import type { RuleOp } from '../data/conditions.ts';

export const APP_VERSION: string = packageJson.version;

const PAGE = { width: 210, height: 297 }, MARGIN = 12, WIDTH = PAGE.width - 2 * MARGIN;
const AREA = { top: 30, bottom: 282 };
const LINE = 4;
/** Éléments écrits par groupe : le fichier Excel les a tous. */
const MAX_ELEMENTS = 25;
const BLACK: Rgb = [0, 0, 0], GREY: Rgb = [90, 90, 90], RULE: Rgb = [220, 220, 220], SHADE: Rgb = [235, 237, 240];

export interface DeliveryReport {
  result: DeliveryResult;
  questions: readonly DeliveryQuestion[];
  facts: DeliveryFacts;
  notes: readonly string[];
  rules: readonly RequirementRule[];
  /** Règles de l'IDS qui n'ont pas pu être lues. */
  skipped: number;
  /** Un IFC a été contrôlé, pas seulement la maquette. */
  ifc: boolean;
  /** La vue colorée (16:9) ; rien si aucune maquette n'est affichée. */
  image: Blob | null;
  author: string;
}

/** Un morceau de page. `keepWithNext` : un titre part avec la suite ; `header` : la première ligne du tableau, répétée en haut de page. */
interface Block { height: number; keepWithNext?: boolean; header?: Block; draw(pdf: PdfWriter, y: number): void }

/** Les blocs les uns sous les autres, de page en page. */
function placeBlocks(blocks: readonly Block[]): { block: Block; page: number; y: number }[] {
  const placed: { block: Block; page: number; y: number }[] = [];
  let page = 0, y = AREA.top;
  const place = (block: Block) => {
    placed.push({ block, page, y });
    y += block.height;
  };
  blocks.forEach((block, i) => {
    let needed = block.height;
    for (let next = i; blocks[next].keepWithNext && blocks[next + 1]; next++) needed += blocks[next + 1].height;
    if (y > AREA.top && y + needed > AREA.bottom) {
      page++;
      y = AREA.top;
      if (block.header) place(block.header);
    }
    place(block);
  });
  return placed;
}

const typeAsked = (dataType?: string): string => (dataType === undefined ? '' : `, de type ${typeText(dataType)}`);
const requirementText = ({ property, value, expected, dataType, cardinality, unverified }: Requirement): string => `${property}${expected && !isOpen(expected) ? ` = ${ruleText(expected)}` : value === undefined ? '' : ` = ${formatValue(value)}`}${typeAsked(dataType)}${cardinality === 'required' ? '' : cardinality === 'prohibited' ? ' (interdite)' : ' (facultative)'}${unverified ? ' (non vérifié)' : ''}`;
/** Ce qu'une règle demande, le nombre d'éléments compris. */
const ruleRequirements = ({ occurs, requirements }: RequirementRule): string => [...(occurs ? [occurs.max === 0 ? 'aucun élément ne doit exister' : `${occursText(occurs)} dans le fichier`] : []), ...requirements.map(requirementText)].join(' ; ');

// Sans « ≥ » ni « ≠ » : la police intégrée du PDF ne les a pas.
const OPS: Readonly<Record<RuleOp, string>> = { equals: '=', not_equals: 'différent de', contains: 'contient', missing: 'absent', present: 'renseigné', greater: '>', less: '<', greater_or_equal: 'au moins', less_or_equal: 'au plus' };
const conditionText = ({ property, op, value, expected, dataType }: RequirementCondition): string => (expected ? `${property} ${isOpen(expected) ? 'renseigné' : `= ${ruleText(expected)}`}` : `${property === '#nom' ? 'Nom' : property} ${OPS[op]}${value === undefined ? '' : ` ${formatValue(value)}`}`) + typeAsked(dataType);

export async function deliveryPdf(report: DeliveryReport, onProgress: (text: string) => void = () => {}): Promise<Blob> {
  const { result, questions, facts, notes, rules, skipped, ifc, image, author } = report;
  const pdf = await loadPdf();
  const blocks: Block[] = [];

  const text = (content: string, options: { size?: number; bold?: boolean; color?: Rgb; indent?: number; keep?: boolean; maxLines?: number; after?: number } = {}) => {
    const { size = 8.5, bold = false, color = BLACK, indent = 0, keep = false, maxLines = Infinity, after = 0 } = options;
    // Un long texte se coupe entre deux pages : une ligne par bloc.
    const lines = wrapText(content, WIDTH - indent, size, maxLines), step = Math.max(LINE, size * 0.46);
    lines.forEach((line, i) => blocks.push({ height: step + (i === lines.length - 1 ? after : 0), keepWithNext: keep || i === 0 && lines.length > 1, draw: (target, y) => { target.setColor(color); target.text(line, MARGIN + indent, y + step - 1.1, { size, bold }); } }));
  };
  const title = (content: string, color?: string) => {
    blocks.push({ height: 11, keepWithNext: true, draw: (target, y) => {
      if (color) { target.setColor(hexToRgb(color)); target.rect(MARGIN, y + 4.6, 3.2, 3.2, true); }
      target.setColor(BLACK);
      target.text(content, MARGIN + (color ? 5 : 0), y + 7.6, { size: 12, bold: true });
    } });
  };
  /** Un tableau : ses cellules reviennent à la ligne ; `sizes` en millimètres. */
  const table = (header: readonly string[], sizes: readonly number[], rows: readonly (readonly string[])[], numbers = 0) => {
    const draw = (cells: string[][], bold: boolean) => (target: PdfWriter, y: number) => {
      const height = Math.max(...cells.map((lines) => lines.length)) * 3.4 + 2;
      if (bold) { target.setColor(SHADE); target.rect(MARGIN, y, WIDTH, height, true); }
      target.setColor(BLACK);
      let x = MARGIN;
      cells.forEach((lines, c) => {
        const right = numbers > 0 && c >= cells.length - numbers;
        lines.forEach((line, i) => target.text(line, right ? x + sizes[c] - 1 : x + 1, y + 3.6 + i * 3.4, { size: 7.5, bold, ...(right ? { align: 'right' as const } : {}) }));
        x += sizes[c];
      });
      if (!bold) { target.setColor(RULE); target.setLine(0.15); target.line(MARGIN, y + height, MARGIN + WIDTH, y + height); }
    };
    let head: Block | undefined;
    const add = (row: readonly string[], bold: boolean) => {
      const cells = row.map((cell, c) => { const lines = wrapText(cell, sizes[c] - 2, 7.5, 4); return lines.length > 0 ? lines : ['']; });
      const block: Block = { height: Math.max(...cells.map((lines) => lines.length)) * 3.4 + 2, keepWithNext: bold, draw: draw(cells, bold), ...(head ? { header: head } : {}) };
      blocks.push(block);
      head ??= block;
    };
    add(header, true);
    for (const row of rows) add(row, false);
    blocks.push({ height: 3, draw: () => {} });
  };

  // 1. Le bilan et ce qui a été contrôlé.
  const { checked, sentence } = deliverySummary(result, questions, skipped);
  text(sentence, { size: 12, bold: true, after: 1 });
  text(`${plural(checked, 'valeur vérifiée', 'valeurs vérifiées')} : ${[...questions.map(({ id, count }) => `${integer.format(count)} ${QUESTIONS[id].action.charAt(0).toLowerCase()}${QUESTIONS[id].action.slice(1)}`), `${plural(result.counts.ok, 'conforme')}`].join(' ; ')}.`, { color: GREY, after: 2 });
  table(['Fichiers et outil', ''], [46, WIDTH - 46], facts.map(([label, value]) => [label, value]));

  // 2. La vue, avec sa légende.
  if (image) {
    const bytes = new Uint8Array(await image.arrayBuffer()), height = (WIDTH * 9) / 16;
    // La légende revient à la ligne quand elle dépasse la largeur de la page.
    let across = 0, row = 0;
    const legend = [...questions.map(({ id }) => [QUESTIONS[id].color, QUESTIONS[id].action]), ['#c9ccd1', 'Conforme ou non concerné']].map(([color, label]) => {
      const width = 7 + label.length * 1.35;
      if (across > 0 && across + width > WIDTH) { across = 0; row++; }
      across += width;
      return { color, label, x: across - width, row };
    });
    blocks.push({ height: height + 7 + row * 4.2, draw: (target, y) => {
      target.image(bytes, 'PNG', MARGIN, y, WIDTH, height);
      target.setColor(RULE);
      target.setLine(0.2);
      target.rect(MARGIN, y, WIDTH, height);
      for (const { color, label, x, row: line } of legend) {
        const top = y + height + 2 + line * 4.2;
        target.setColor(hexToRgb(color));
        target.rect(MARGIN + x, top, 2.6, 2.6, true);
        target.setColor(GREY);
        target.text(label, MARGIN + x + 3.6, top + 2.4, { size: 7 });
      }
    } });
  }

  // 3. Par règle.
  title('Par règle');
  table(['Règle', 'Éléments', 'Conforme', 'Maquette', 'Export IFC', 'Type IFC', 'IFC', 'Interdit', 'Non vérifié'], [50, 17, 17, 17, 17, 17, 17, 17, 17], result.rules.flatMap(({ name, elements, counts }, r) => {
    if (elements === 0) return [];
    const count = (id: DeliveryQuestion['id']) => questions.find((question) => question.id === id)?.groups.flatMap((group) => group.findings).filter((finding) => finding.rule === r).length ?? 0;
    return [[name, elements, counts.ok, count('model'), count('export'), count('type'), count('file'), count('extra'), count('unknown')].map((cell) => (typeof cell === 'number' ? integer.format(cell) : cell))];
  }), 8);
  const empty = result.rules.filter((rule) => rule.idle);
  if (empty.length > 0) text(`Aucun élément concerné par : ${empty.map((rule) => rule.name).join(', ')}.`, { color: GREY });

  const aside = notApplied(result);
  if (aside.length > 0) {
    title('Règles non appliquées');
    for (const line of aside) text(line, { after: 1 });
  }

  // 4. Les constats, par question.
  for (const { id, groups } of questions) {
    title(QUESTIONS[id].title, QUESTIONS[id].color);
    text(id === 'unknown' ? 'Ni conforme ni en défaut : ces valeurs sont à vérifier autrement.' : `${QUESTIONS[id].action}.`, { color: GREY, keep: true, after: 1 });
    const { help } = QUESTIONS[id];
    if (help) text(help, { color: GREY, keep: true, after: 1 });
    for (const group of groups) {
      const { note, sourceName, sourceValue } = result.detail(group.findings[0]);
      text(`${group.property ? `${group.rule} : ${group.property} (${group.required})` : STATUS_LABELS[group.status]}`, { size: 9, bold: true, keep: true });
      text(`${group.property ? `${group.status === 'unknown' && note ? note : STATUS_LABELS[group.status]}. ` : ''}${groupCount(group)}.${group.property && sourceValue && sourceName && sourceName !== group.property ? ` Dans la maquette : ${sourceName}.` : ''}`, { color: GREY, keep: true });
      const findings = oncePerElement(group.findings);
      const rows = findings.slice(0, MAX_ELEMENTS).map((finding) => {
        const detail = result.detail(finding), { mark, level } = result.placeOf(finding);
        return [result.labelOf(finding), mark, level, group.property ? detail.sourceValue : 'présent', detail.exportValue, result.keyOf(finding)];
      });
      table(['Élément', 'N° Revit ou repère', 'Niveau', 'Maquette', 'IFC', 'Identifiant IFC'], [46, 22, 24, 28, 28, 38], rows);
      if (findings.length > MAX_ELEMENTS) text(`... et ${integer.format(findings.length - MAX_ELEMENTS)} autres éléments, dans le fichier Excel.`, { color: GREY, after: 2 });
    }
  }

  // 5. L'IFC lui-même, les limites du contrôle, et ce qui était demandé.
  if (result.general.length > 0) {
    title(ifc ? 'L’IFC est-il en ordre ?' : 'Autres contrôles');
    table(['Contrôle', 'Avis', 'Constat'], [50, 28, WIDTH - 78], result.general.map((check) => [check.title, CHECK_LEVELS[check.level], [check.text, ...check.lines.slice(0, 5)].join(' ')]));
  }
  if (notes.length > 0) {
    title('Limites de ce contrôle');
    for (const note of notes) text(`- ${note}`, { after: 1 });
  }
  title('Valeurs demandées');
  table(['Règle', 'Éléments', 'Valeurs'], [40, 56, WIDTH - 96], rules.map((rule, r) => [rule.name + (result.rules[r].notApplied ? ' (non appliquée)' : ''), rule.applies.length === 0 ? 'tous' : rule.applies.map(conditionText).join(' et '), ruleRequirements(rule)]));

  const placed = placeBlocks(blocks);
  const pages = (placed.at(-1)?.page ?? 0) + 1;
  let page = -1;
  for (const { block, page: at, y } of placed) {
    while (page < at) {
      page++;
      onProgress(`Rapport : page ${page + 1} sur ${pages}`);
      await new Promise((resolve) => setTimeout(resolve, 0));
      pdf.addPage(PAGE.width, PAGE.height);
      pdf.setColor(BLACK);
      pdf.text('Contrôle avant livraison', MARGIN, 16, { size: 13, bold: true });
      pdf.setColor([110, 110, 110]);
      pdf.text(wrapText(`Édité le ${new Date().toLocaleDateString('fr-FR')}${author ? ` par ${author}` : ''} avec Viewer BIM ${APP_VERSION}`, WIDTH, 8, 1)[0], MARGIN, 22, { size: 8 });
      pdf.text(`Page ${page + 1} / ${pages}`, PAGE.width - MARGIN, 290, { size: 7, align: 'right' });
      pdf.setLine(0.3);
      pdf.line(MARGIN, 25, PAGE.width - MARGIN, 25);
    }
    block.draw(pdf, y);
  }
  return pdf.finish();
}
