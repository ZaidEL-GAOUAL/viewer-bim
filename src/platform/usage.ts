// La consommation d'une entreprise : jetons du mois et espace, par personne et par projet, et leurs limites.

import { button, h } from '../ui/dom.ts';
import { dialog, emptyState, field, meter, notice, select, table } from '../ui/kit.ts';
import { api, seg } from './api.ts';
import { WARN_SHARE, type CompanyRef, type UsageReport } from './contract.ts';
import { keepOpen, messageOf, Refused } from './forms.ts';
import { bytes, bytesToGib, count, gibToBytes, lastMonths, nextReset, wholeNumber } from './format.ts';
import type { Panel, Screen } from './screen.ts';

const block = (title: string, list: HTMLElement) => h('section', { class: 'cp-stack' }, h('h2', { text: title }), list);
type Line = { id: string | null; name: string; tokens: number; calls: number; storage: number; tokenLimit: number | null; storageLimit: number | null };

export async function usagePanel(screen: Screen, company: CompanyRef): Promise<Panel> {
  const months = lastMonths(12);
  const box = h('div', { class: 'cp-stack cp-report' });
  let asked = '';
  const show = async (month: string) => {
    asked = month;
    let report: UsageReport;
    try {
      report = await api<UsageReport>('GET', `/companies/${seg(company.id)}/usage?month=${month}`);
    } catch (error) {
      if (asked === month) box.replaceChildren(notice({ tone: 'danger', text: messageOf(error), actions: [button('Réessayer', () => void show(month))] }));
      return;
    }
    // Un autre mois a été choisi entre-temps : cette réponse arrive trop tard.
    if (asked !== month) return;
    const now = month === months[0].value;
    const estimated = report.tokens.estimated > 0 ? ` Dont ${count(report.tokens.estimated)} estimés.` : '';
    const refresh = () => void show(month);
    const shares = (kind: 'members' | 'projects', rows: Line[]) => table<Line>({
      label: kind === 'members' ? 'Consommation par personne' : 'Consommation par projet', rows,
      columns: [
        { label: kind === 'members' ? 'Personne' : 'Projet', width: '34%', cell: (row) => row.name },
        { label: 'Jetons', align: 'end', cell: (row) => (row.tokenLimit === null ? count(row.tokens) : `${count(row.tokens)} sur ${count(row.tokenLimit)}`) },
        { label: 'Questions', align: 'end', cell: (row) => count(row.calls) },
        { label: 'Fichiers', align: 'end', cell: (row) => (row.storageLimit === null ? bytes(row.storage) : `${bytes(row.storage)} sur ${bytes(row.storageLimit)}`) },
      ],
      actions: (row) => (row.id === null ? [] : [{ label: 'Fixer une limite…', run: () => limits(screen, company, kind, row, refresh) }]),
      empty: emptyState({ title: 'Rien pour ce mois' }),
    });
    const peak = Math.max(1, ...report.byDay.map((item) => item.tokens));
    box.replaceChildren(
      h('section', { class: 'cp-card cp-meters' },
        meter({ label: 'Jetons de l’assistant', value: report.tokens.used, max: report.tokens.limit, warnAt: WARN_SHARE, hint: `${now ? `Remis à zéro le ${nextReset()}.` : ''} ${count(report.tokens.input)} lus, ${count(report.tokens.output)} écrits, ${count(report.tokens.calls)} question${report.tokens.calls > 1 ? 's' : ''}.${estimated}`.trim() }),
        meter({ label: 'Espace de stockage', value: report.storage.used, max: report.storage.limit, format: bytes, warnAt: WARN_SHARE, hint: report.storage.trash > 0 ? `Dont ${bytes(report.storage.trash)} dans la corbeille des projets.` : now ? 'Toutes les versions comptent.' : 'L’espace est celui d’aujourd’hui.' })),
      block('Par personne', shares('members', report.byUser.map((row) => ({ ...row, id: row.userId })))),
      block('Par projet', shares('projects', report.byProject.map((row) => ({ ...row, id: row.projectId })))),
      ...(report.byDay.length > 0 ? [block('Par jour', table({
        label: 'Jetons par jour', rows: report.byDay,
        columns: [
          { label: 'Jour', width: '30%', cell: (row) => new Date(`${row.day}T00:00:00Z`).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC' }) },
          { label: 'Jetons', align: 'end', width: '110px', cell: (row) => count(row.tokens) },
          { label: 'Part du plus grand jour', cell: (row) => h('span', { class: 'bar cp-daybar', attrs: { 'aria-hidden': 'true' } }, h('span', { class: 'bar-fill', attrs: { style: `width: ${(row.tokens / peak) * 100}%` } })) },
          { label: 'Questions', align: 'end', cell: (row) => count(row.calls) },
        ],
      }))] : []),
    );
  };
  await show(months[0].value);
  return { actions: [select({ label: 'Mois', options: months, value: months[0].value, onChange: (value) => void show(value) })], content: [box] };
}

function limits(screen: Screen, company: CompanyRef, kind: 'members' | 'projects', row: Line, done: () => void): void {
  const tokens = field({ label: 'Jetons par mois', optional: true, value: row.tokenLimit === null ? '' : count(row.tokenLimit), hint: 'Vide : seule la limite de l’entreprise compte.', attrs: { inputmode: 'numeric' } });
  const storage = field({ label: 'Espace, en Gio', optional: true, value: row.storageLimit === null ? '' : bytesToGib(row.storageLimit), hint: 'Vide : seule la limite de l’entreprise compte.', attrs: { inputmode: 'decimal' } });
  dialog({
    title: `Limites de ${row.name}`, body: [tokens, storage],
    actions: [{ label: 'Annuler' }, { label: 'Enregistrer', primary: true, run: keepOpen(async () => {
      const amount = tokens.control.value.trim() === '' ? null : wholeNumber(tokens.control.value);
      const space = storage.control.value.trim() === '' ? null : gibToBytes(storage.control.value);
      if (amount === null && tokens.control.value.trim() !== '') { tokens.setError('Écrivez un nombre entier.'); throw new Refused(); }
      if (space === null && storage.control.value.trim() !== '') { storage.setError('Écrivez un nombre de Gio, comme 5 ou 2,5.'); throw new Refused(); }
      await api('PATCH', kind === 'members' ? `/companies/${seg(company.id)}/members/${seg(row.id!)}` : `/projects/${seg(row.id!)}`, { tokenLimit: amount, storageLimit: space });
      done();
      screen.say('Limites enregistrées.');
    }) }],
  });
}
