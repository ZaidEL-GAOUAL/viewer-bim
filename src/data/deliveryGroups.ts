// Le résultat du contrôle avant livraison rangé par question, puis par règle et par propriété : ce que montrent le panneau, le
// rapport PDF et le fichier Excel. Pur.

import type { ElementAppearance } from './appearanceRules.ts';
import type { DeliveryFinding, DeliveryResult, DeliveryStatus, GeneralCheck } from './delivery.ts';
import { parseRequirementList, type RequirementRule } from './requirements.ts';
import { integer, plural } from './text.ts';
import type { Sheet } from './xlsx.ts';

export type QuestionId = 'model' | 'export' | 'type' | 'file' | 'extra' | 'unknown';

export const STATUS_LABELS: Readonly<Record<DeliveryStatus, string>> = {
  ok: 'Conforme',
  'missing-source': 'Absent ou vide dans la maquette',
  wrong: 'Autre valeur que celle demandée',
  'wrong-type': 'Mauvais type de donnée dans l’IFC',
  forbidden: 'Présent, alors que la règle l’interdit',
  lost: 'Renseigné dans la maquette, absent de l’IFC',
  different: 'Valeur différente dans l’IFC',
  'not-exported': 'Élément absent de l’IFC',
  missing: 'Absent de l’IFC',
  unknown: 'Non vérifié',
};

/** Les questions, dans l'ordre, et ce qu'il y a à faire ; `help` : comment. Les couleurs sont celles de la vue. */
export const QUESTIONS: Readonly<Record<QuestionId, { title: string; action: string; color: string; help?: string }>> = {
  model: { title: 'Qu’est-ce qui manque dans la maquette ?', action: 'À corriger dans la maquette', color: '#e15759' },
  export: { title: 'Qu’est-ce qui n’est pas arrivé dans l’IFC ?', action: 'À vérifier dans les réglages d’export IFC', color: '#4e79a7' },
  type: {
    title: 'Qu’est-ce qui a le mauvais type de donnée dans l’IFC ?', action: 'À régler dans l’export IFC (type de donnée)', color: '#7f3c00',
    help: 'La valeur est dans l’IFC, mais pas sous le type demandé : un contrôle IDS la refuse. La maquette n’est pas en cause. Dans Revit, le type d’une propriété exportée par un fichier de jeux de propriétés s’écrit dans ce fichier, à côté de son nom.',
  },
  file: { title: 'Qu’est-ce qui manque dans l’IFC ?', action: 'À compléter dans l’IFC', color: '#e15759' },
  extra: { title: 'Qu’est-ce qui ne devrait pas être là ?', action: 'Interdit par une règle', color: '#b07aa1' },
  unknown: { title: 'Qu’est-ce qui n’a pas pu être vérifié ?', action: 'Non vérifié', color: '#edc948' },
};
const ORDER: readonly QuestionId[] = ['model', 'export', 'type', 'file', 'extra', 'unknown'];
const CONFORM: ElementAppearance = { color: '#c9ccd1', opacity: 0.35 };

/** La question d'un constat. Sans maquette, une valeur fausse est un défaut du fichier : rien ne dit d'où elle vient. */
export function questionOf(status: DeliveryFinding['status'], fileOnly: boolean): QuestionId {
  if (status === 'unknown') return 'unknown';
  if (status === 'forbidden') return 'extra';
  if (status === 'wrong-type') return 'type';
  if (fileOnly) return 'file';
  return status === 'missing-source' || status === 'wrong' ? 'model' : status === 'missing' ? 'file' : 'export';
}

export interface FindingGroup {
  status: DeliveryFinding['status'];
  /** Le nom de la règle ; vide pour un groupe qui en réunit plusieurs (les éléments absents de l'IFC). */
  rule: string;
  property: string;
  required: string;
  findings: DeliveryFinding[];
  elements: number;
}

export interface DeliveryQuestion {
  id: QuestionId;
  /** Valeurs concernées. */
  count: number;
  elements: number;
  groups: FindingGroup[];
}

const elementKey = (finding: DeliveryFinding): string => (finding.source >= 0 ? `m${finding.source}` : `i${finding.export}`);

export function deliveryQuestions(result: DeliveryResult, fileOnly: boolean): DeliveryQuestion[] {
  const byQuestion = new Map<QuestionId, Map<string, DeliveryFinding[]>>();
  for (const finding of result.findings) {
    const id = questionOf(finding.status, fileOnly);
    let groups = byQuestion.get(id);
    if (!groups) byQuestion.set(id, (groups = new Map()));
    // Un élément absent de l'IFC l'est pour toutes ses valeurs : un seul groupe, pas un par propriété.
    const key = finding.status === 'not-exported' ? finding.status : `${finding.rule} ${finding.requirement} ${finding.status} ${finding.reason ?? ''}`;
    const list = groups.get(key);
    if (list) list.push(finding);
    else groups.set(key, [finding]);
  }
  return ORDER.flatMap((id) => {
    const groups = byQuestion.get(id);
    if (!groups) return [];
    const all = [...groups.values()].map((findings): FindingGroup => {
      const [first] = findings, whole = first.status === 'not-exported', { property, required } = result.detail(first);
      return { status: first.status, rule: whole ? '' : result.rules[first.rule].name, property: whole ? '' : property, required: whole ? '' : required, findings, elements: new Set(findings.map(elementKey)).size };
    });
    return [{ id, count: all.reduce((sum, group) => sum + group.findings.length, 0), elements: new Set(all.flatMap((group) => group.findings.map(elementKey))).size, groups: all }];
  });
}

/** Les constats d'un groupe, un par élément : un élément absent de l'IFC n'est listé qu'une fois. */
export function oncePerElement(findings: readonly DeliveryFinding[]): DeliveryFinding[] {
  const seen = new Set<string>();
  return findings.filter((finding) => {
    const key = elementKey(finding);
    return !seen.has(key) && seen.add(key);
  });
}

/** Les règles non appliquées, avec leur raison : celles qui ont la même sont réunies. */
export function notApplied(result: DeliveryResult): string[] {
  const byReason = new Map<string, string[]>();
  for (const { name, notApplied: reason } of result.rules) if (reason) byReason.set(reason, [...(byReason.get(reason) ?? []), `« ${name} »`]);
  return [...byReason].map(([reason, names]) => (names.length === 1 ? `${names[0]} : ${reason}. Elle n’a pas été appliquée.` : `${names.join(', ')} : ${reason.replace('prévue', 'prévues')}. Elles n’ont pas été appliquées.`));
}

/** Combien de valeurs ont été vérifiées, et le bilan en une phrase. `skipped` : les règles qui n'ont pas pu être lues. */
export function deliverySummary(result: DeliveryResult, questions: readonly DeliveryQuestion[], skipped = 0): { checked: number; sentence: string } {
  const checked = Object.values(result.counts).reduce((sum, count) => sum + count, 0);
  const count = (id: QuestionId) => questions.find((question) => question.id === id)?.count ?? 0;
  const model = count('model'), exported = count('export'), file = count('file'), extra = count('extra'), unknown = count('unknown');
  const types = count('type'), aside = result.rules.filter((rule) => rule.notApplied);
  const parts = [...(model > 0 ? [`${plural(model, 'valeur')} à corriger dans la maquette`] : []), ...(exported > 0 ? [`${plural(exported, 'valeur')} à vérifier dans l’export IFC`] : []), ...(types > 0 ? [`${plural(types, 'type de donnée', 'types de donnée')} à régler dans l’export IFC`] : []), ...(file > 0 ? [`${plural(file, 'valeur')} à compléter dans l’IFC`] : []), ...(extra > 0 ? [plural(extra, 'présence interdite par une règle', 'présences interdites par une règle')] : [])];
  const counted = result.general.find(({ id }) => id === 'rule-count');
  if (counted?.level === 'attention') parts.push(counted.text.replace(/\.$/, ''));
  const excluded = result.general.find(({ id }) => id === 'rule-type');
  if (excluded) parts.push(`${plural(excluded.export.length, 'élément écarté', 'éléments écartés')} d’une règle à cause d’un type de donnée`);
  if (aside.length > 0 && aside.length === result.rules.length) {
    const reasons = new Set(aside.map((rule) => rule.notApplied!));
    const [reason] = reasons, several = aside.length > 1;
    return { checked, sentence: `Aucune règle n’a été appliquée : ${several ? 'elles sont' : 'elle est'} ${reasons.size > 1 ? 'prévues pour une autre version d’IFC' : several ? reason.replace('prévue', 'prévues') : reason}.` };
  }
  const others = aside.length > 0 ? ` ${plural(aside.length, 'règle non appliquée', 'règles non appliquées')} : autre version d’IFC.` : '';
  if (checked === 0 && parts.length === 0) return { checked, sentence: `Aucun élément n’est concerné par les valeurs demandées.${others}` };
  if (parts.length > 0) return { checked, sentence: `${parts.join(', ')}.${others}` };
  if (unknown === checked) return { checked, sentence: `Aucune valeur n’a pu être vérifiée.${others}` };
  return { checked, sentence: others ? `Tout ce qui a pu être vérifié est conforme.${others}` : unknown > 0 || skipped > 0 || counted?.level === 'info' ? 'Tout ce qui a pu être vérifié est conforme.' : 'Toutes les valeurs demandées sont là.' };
}

/**
 * Les couleurs de la vue, par élément de la maquette (`element` : son numéro dans la vue, ou rien). Un élément qui a plusieurs
 * constats prend la couleur de la première question ; un élément conforme est estompé.
 */
export function deliveryLayer(questions: readonly DeliveryQuestion[], elements: Iterable<number>, element: (finding: DeliveryFinding) => number | undefined): Map<number, ElementAppearance> {
  const layer = new Map<number, ElementAppearance>();
  for (const i of elements) layer.set(i, CONFORM);
  for (const { id, groups } of [...questions].reverse()) {
    for (const group of groups) for (const finding of group.findings) {
      const i = element(finding);
      if (i !== undefined) layer.set(i, { color: QUESTIONS[id].color });
    }
  }
  return layer;
}

/** Une liste tapée : les règles de `parseRequirementList`, nommées par la ligne « # Titre » qui les précède. */
export function parseTitledList(text: string): RequirementRule[] {
  let title = '';
  return text.split(/\r?\n/).flatMap((line) => {
    const trimmed = line.trim();
    if (!trimmed) title = '';
    else if (trimmed.startsWith('#')) title = trimmed.replace(/^#+\s*/, '');
    else return parseRequirementList(line).map((rule) => (title ? { ...rule, name: title } : rule));
    return [];
  });
}

export const CHECK_LEVELS: Readonly<Record<GeneralCheck['level'], string>> = { attention: 'À regarder', info: 'Pour information', ok: 'Rien à signaler' };

/** Ce que le contrôle a comparé, pour le rapport et le fichier Excel : « libellé, valeur ». */
export type DeliveryFacts = readonly (readonly [string, string])[];

/** Le fichier Excel : une ligne par constat, puis le bilan par règle, les contrôles généraux et les fichiers comparés. */
export function deliverySheets(result: DeliveryResult, fileOnly: boolean, facts: DeliveryFacts, notes: readonly string[]): Sheet[] {
  const order = new Map(ORDER.map((id, i) => [id, i]));
  const findings = result.findings.map((finding) => ({ finding, question: questionOf(finding.status, fileOnly) })).sort((a, b) => order.get(a.question)! - order.get(b.question)!);
  return [
    {
      name: 'Constats',
      columns: [
        { header: 'À faire', width: 38 }, { header: 'Constat', width: 40 }, { header: 'Règle', width: 20 }, { header: 'Élément', width: 34 }, { header: 'Identifiant Revit ou repère', width: 16 }, { header: 'Identifiant IFC', width: 26 }, { header: 'Classe IFC', width: 20 }, { header: 'Niveau', width: 16 },
        { header: 'Propriété demandée', width: 34 }, { header: 'Valeur demandée', width: 16 }, { header: 'Propriété dans la maquette', width: 40 }, { header: 'Valeur dans la maquette', width: 22 }, { header: 'Valeur dans l’IFC', width: 22 }, { header: 'Remarque', width: 60 },
      ],
      rows: findings.map(({ finding, question }) => {
        const detail = result.detail(finding), place = result.placeOf(finding);
        return [QUESTIONS[question].action, STATUS_LABELS[finding.status], result.rules[finding.rule].name, result.labelOf(finding), place.mark, result.keyOf(finding), place.className, place.level,
          detail.property, detail.required, detail.sourceName, detail.sourceValue, detail.exportValue, detail.note];
      }),
    },
    {
      name: 'Bilan par règle',
      columns: [{ header: 'Règle', width: 40 }, { header: 'Éléments concernés', width: 20, format: 'integer', total: false }, ...Object.values(STATUS_LABELS).map((header) => ({ header, width: 24, format: 'integer' as const })), { header: 'Remarque', width: 60 }],
      rows: result.rules.map(({ name, elements, counts, notApplied: reason }) => [name, elements, ...(Object.keys(STATUS_LABELS) as DeliveryStatus[]).map((status) => counts[status]), reason ? `Non appliquée : ${reason}` : '']),
      totals: true,
    },
    {
      name: 'Contrôles généraux',
      columns: [{ header: 'Contrôle', width: 40 }, { header: 'Avis', width: 18 }, { header: 'Constat', width: 90 }, { header: 'Détail', width: 90 }],
      rows: result.general.map((check) => [check.title, CHECK_LEVELS[check.level], check.text, check.lines.join(' ; ')]),
    },
    {
      name: 'Fichiers',
      columns: [{ header: 'Information', width: 34 }, { header: 'Valeur', width: 90 }],
      rows: [...facts.map(([label, value]) => [label, value]), ...notes.map((note) => ['À savoir', note])],
    },
  ];
}

/** « 3 éléments · 12 valeurs » : les deux ne sont dits que s'ils diffèrent. */
export const groupCount = ({ elements, findings }: Pick<FindingGroup, 'elements' | 'findings'>): string => (findings.length === elements ? plural(elements, 'élément') : `${plural(elements, 'élément')}, ${integer.format(findings.length)} valeurs demandées`);
