// L'activité d'une entreprise : qui a fait quoi, sur quel projet. Les outils utilisés dans la visionneuse n'y sont jamais.

import { button, h } from '../ui/dom.ts';
import { icon } from '../ui/icons.ts';
import { emptyState, notice, select, table } from '../ui/kit.ts';
import { API, api, seg } from './api.ts';
import { ACTIVITY_LABELS, type ActivityEntry, type CompanyRef, type Member, type ProjectSummary } from './contract.ts';
import { messageOf } from './forms.ts';
import { lines, when, type Panel, type Screen } from './screen.ts';

const PAGE = 50;

export async function activityPanel(_screen: Screen, company: CompanyRef): Promise<Panel> {
  const path = `/companies/${seg(company.id)}/activity`;
  const [members, projects] = await Promise.all([api<Member[]>('GET', `/companies/${seg(company.id)}/members`), api<ProjectSummary[]>('GET', '/projects')]);
  const filter: Record<'userId' | 'projectId' | 'action', string> = { userId: '', projectId: '', action: '' };
  let rows: ActivityEntry[] = [];
  const list = table<ActivityEntry>({
    label: 'Activité', rows: null,
    columns: [
      { label: 'Action', width: '46%', cell: (entry) => lines(ACTIVITY_LABELS[entry.action] ?? entry.action, entry.subject) },
      { label: 'Personne', cell: (entry) => entry.actor },
      { label: 'Projet', cell: (entry) => entry.projectName ?? '' },
      { label: 'Date', cell: (entry) => when(entry.at) },
    ],
    empty: emptyState({ icon: 'calendar', title: 'Aucune activité', text: 'Rien ne correspond à ces filtres.' }),
  });
  const problem = h('div', { attrs: { role: 'alert' } });
  const query = (extra: Record<string, string> = {}) => new URLSearchParams([...Object.entries(filter), ...Object.entries(extra)].filter(([, value]) => value !== '')).toString();
  const csv = h('a', { class: 'button-link', attrs: { download: '' } }, icon('download'), 'Télécharger en CSV');
  let asked = 0;
  const load = async (more: boolean) => {
    // Un filtre changé pendant une lecture : seule la dernière demande compte.
    const ticket = ++asked;
    if (!more) list.setRows(null);
    csv.href = `${API}${path}.csv?${query()}`;
    try {
      const page = await api<ActivityEntry[]>('GET', `${path}?${query({ limit: String(PAGE), ...(more ? { before: rows.at(-1)!.id } : {}) })}`);
      if (ticket !== asked) return;
      rows = more ? [...rows, ...page] : page;
      problem.replaceChildren();
      list.setRows(rows);
      next.hidden = page.length < PAGE;
    } catch (error) {
      if (ticket !== asked) return;
      list.setRows(rows);
      problem.replaceChildren(notice({ tone: 'danger', text: messageOf(error), actions: [button('Réessayer', () => void load(more))] }));
    }
  };
  const next = button('Afficher la suite', () => void load(true));
  const pick = (name: keyof typeof filter) => (value: string) => { filter[name] = value; void load(false); };
  await load(false);
  return { actions: [csv], content: [
    h('div', { class: 'cp-filters' },
      select({ label: 'Personne', empty: 'Toutes les personnes', options: members.map((member) => ({ value: member.userId, label: member.displayName || member.email })), onChange: pick('userId') }),
      select({ label: 'Projet', empty: 'Tous les projets', options: projects.filter((project) => project.companyId === company.id).map((project) => ({ value: project.id, label: project.name })), onChange: pick('projectId') }),
      select({ label: 'Action', empty: 'Toutes les actions', options: Object.entries(ACTIVITY_LABELS).map(([value, label]) => ({ value, label })), onChange: pick('action') })),
    problem, list, h('div', { class: 'cp-actions' }, next),
    h('p', { class: 'cp-note', text: 'L’activité est gardée 12 mois. Les outils que chacun utilise n’y sont pas notés.' }),
  ] };
}
