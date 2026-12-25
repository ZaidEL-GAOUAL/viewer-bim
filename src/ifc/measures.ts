// Ce que mesure une valeur d'IFC, d'après le nom de son type (« IFCLENGTHMEASURE ») ou de son unité (« LENGTHUNIT »). Les deux séries
// de noms se répondent : la grandeur est le nom sans « IFC », « MEASURE » ni « UNIT », en minuscules, sauf les quatre plus courantes.

const NAMES: Readonly<Record<string, string>> = {
  POSITIVELENGTH: 'length', NONNEGATIVELENGTH: 'length', PLANEANGLE: 'angle', POSITIVEPLANEANGLE: 'angle',
};
/** Des nombres sans unité à convertir. Une somme d'argent a une monnaie, que rien ne ramène à une autre. */
const PLAIN = new Set(['RATIO', 'NORMALISEDRATIO', 'POSITIVERATIO', 'COUNT', 'NUMERIC', 'PARAMETERVALUE', 'PH', 'MONETARY', 'CONTEXTDEPENDENT', 'DESCRIPTIVE', 'COMPOUNDPLANEANGLE']);
const NUMBERS = new Set(['IFCREAL', 'IFCINTEGER', 'IFCPOSITIVEINTEGER', 'IFCPARAMETERVALUE', 'IFCBOOLEAN', 'IFCLOGICAL', 'IFCTIMESTAMP']);
const TEXTS = new Set(['IFCLABEL', 'IFCTEXT', 'IFCIDENTIFIER', 'IFCDESCRIPTIVEMEASURE', 'IFCDATE', 'IFCDATETIME', 'IFCTIME', 'IFCDURATION', 'IFCURIREFERENCE', 'IFCGLOBALLYUNIQUEID']);

const kind = (name: string): string | undefined => (PLAIN.has(name) ? undefined : NAMES[name] ?? name.toLowerCase());

/** La grandeur d'un type IFC à unité (« length », « mass », « thermaltransmittance »…), ou rien. */
export function measureKind(type: string): string | undefined {
  const name = /^IFC(\w+)MEASURE$/i.exec(type)?.[1].toUpperCase();
  return name && kind(name);
}

/** La grandeur d'une unité, d'après son type dans l'IFC. */
export function unitKind(type: string): string | undefined {
  const name = /^(\w+)UNIT$/.exec(type)?.[1];
  return name && kind(name);
}

/** Vrai pour un type de texte. */
export const isTextType = (type: string): boolean => TEXTS.has(type.toUpperCase());

/** Vrai pour un nombre ou un oui/non sans unité. */
export function isPlainType(type: string): boolean {
  const upper = type.toUpperCase();
  return NUMBERS.has(upper) || !TEXTS.has(upper) && PLAIN.has(/^IFC(\w+)MEASURE$/.exec(upper)?.[1] ?? '') && !/CONTEXTDEPENDENT|COMPOUND/.test(upper);
}

/** L'unité du système international des grandeurs courantes, pour l'écrire à côté d'un nombre. */
export const SI_SYMBOLS: Readonly<Record<string, string>> = {
  length: 'm', area: 'm²', volume: 'm³', angle: 'rad', mass: 'kg', time: 's', thermodynamictemperature: 'K', power: 'W', pressure: 'Pa', force: 'N', energy: 'J', frequency: 'Hz',
  thermaltransmittance: 'W/(m²·K)', thermalconductivity: 'W/(m·K)', massdensity: 'kg/m³', volumetricflowrate: 'm³/s', linearvelocity: 'm/s', electriccurrent: 'A', electricvoltage: 'V',
};
