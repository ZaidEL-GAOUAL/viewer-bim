import type { MeasureTool } from './App.ts';
import type { IconName } from './icons.ts';

export const MEASURES: { id: MeasureTool; icon: IconName; label: string; summary: string; hint: string }[] = [
  { id: 'distance', icon: 'distance', label: 'Distance', summary: 'Entre deux points', hint: 'Cliquez deux points. Les sommets proches attirent le curseur.' },
  { id: 'area', icon: 'area', label: 'Surface', summary: 'D’une face plane', hint: 'Cliquez une face plane pour mesurer sa surface.' },
  { id: 'volume', icon: 'volume', label: 'Volume', summary: 'D’un élément', hint: 'Cliquez un élément pour mesurer son volume.' },
  { id: 'dimensions', icon: 'dimensions', label: 'Cotes', summary: 'Longueur, largeur, hauteur, surface, volume de la sélection', hint: 'Cliquez un élément ; avec Ctrl, Cmd ou Maj, ajoutez-en d’autres.' },
];
