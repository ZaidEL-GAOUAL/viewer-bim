import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveModules } from '../src/platform/modules.ts';

// Un DOM réduit à ce que l'ossature emploie : assez pour lire ce que le rail montre, sans navigateur.
class FakeElement {
  attributes: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  hidden = false;
  className = '';
  title = '';
  dataset: Record<string, string> = {};
  private text = '';
  private readonly listeners: [string, (event: unknown) => void][] = [];
  get textContent(): string { return this.text + this.children.map((child) => child.textContent).join(''); }
  set textContent(value: string) { this.children = []; this.text = value; }
  get firstElementChild(): FakeElement | null { return this.children[0] ?? null; }
  get classList() {
    const read = () => new Set(this.className.split(' ').filter(Boolean));
    const toggle = (name: string, on = !read().has(name)) => { const names = read(); if (on) names.add(name); else names.delete(name); this.className = [...names].join(' '); return on; };
    return { toggle, contains: (name: string) => read().has(name), add: (...names: string[]) => names.forEach((name) => toggle(name, true)) };
  }
  setAttribute(name: string, value: string): void { this.attributes[name] = value; if (name === 'hidden') this.hidden = true; if (name === 'class') this.className = value; }
  getAttribute(name: string): string | null { return this.attributes[name] ?? null; }
  append(...nodes: (FakeElement | string)[]): void {
    for (const node of nodes) {
      const child = typeof node === 'string' ? Object.assign(new FakeElement(), { textContent: node }) : node;
      child.parent = this;
      this.children.push(child);
    }
  }
  replaceChildren(...nodes: FakeElement[]): void { this.children = []; this.append(...nodes); }
  addEventListener(name: string, listener: (event: unknown) => void): void { this.listeners.push([name, listener]); }
  click(): void { for (const [name, listener] of this.listeners) if (name === 'click') listener({}); }
  focus(): void { fake.activeElement = this; }
  contains(other: unknown): boolean { return other === this || this.children.some((child) => child.contains(other)); }
  querySelectorAll(selector: string): FakeElement[] {
    const hit = selector.startsWith('.') ? this.classList.contains(selector.slice(1)) : this.attributes['aria-pressed'] === 'true';
    return [...(hit ? [this] : []), ...this.children.flatMap((child) => child.querySelectorAll(selector))];
  }
  querySelector(selector: string): FakeElement | null { return this.querySelectorAll(selector)[0] ?? null; }
}
const fake = { activeElement: null as FakeElement | null, body: new FakeElement(), documentElement: new FakeElement(), createElement: () => new FakeElement(), createElementNS: () => new FakeElement() };
Object.assign(globalThis, { document: fake, MutationObserver: class { observe(): void {} } });
const { Shell } = await import('../src/ui/Shell.ts');
const { planGroup } = await import('../src/ui/modules.ts');

const element = (hidden = false) => Object.assign(new FakeElement(), { hidden }) as unknown as HTMLElement;
const conflicts = element(true);
const action = (label: string) => ({ label, summary: '', open: () => {} });
const build = () => new Shell([
  { id: 'explorer', module: 'consulter', label: 'Explorer', icon: 'tree', content: [element()] },
  { id: 'couleurs', module: 'couleurs', label: 'Couleurs', icon: 'palette', content: [element()] },
  { id: 'controler', label: 'Contrôler', icon: 'check', tools: [{ ...action('Conflits'), module: 'conflits', el: conflicts, open: () => { conflicts.hidden = false; } }, { ...action('Propriétés requises'), module: 'exigences' }] },
  { id: 'exporter', module: 'export3d', label: 'Exporter', icon: 'export', content: [element()], tools: [{ ...action('PDF'), module: 'impression' }] },
]);
type Built = ReturnType<typeof build>;
const dom = (el: HTMLElement) => el as unknown as FakeElement;
const rail = (shell: Built) => dom(shell.rail).children.filter((item) => !item.hidden).map((item) => item.textContent);
const press = (shell: Built, label: string) => dom(shell.rail).children.find((item) => item.textContent === label)!.click();
const pressed = (shell: Built) => dom(shell.rail).querySelectorAll('[aria-pressed="true"]').map((item) => item.textContent);
const more = (shell: Built) => dom(shell.dock).querySelectorAll('.more-line').map((line) => line.querySelector('.dock-row-name')!.textContent);
const title = (shell: Built) => dom(shell.dock).querySelector('.dock-title')!.textContent;

test('sans métier ni entreprise, le rail montre tout et « Plus d’outils » n’existe pas', () => {
  const shell = build();
  assert.deepEqual(rail(shell), ['Explorer', 'Couleurs', 'Contrôler', 'Exporter']);
  shell.setModules(resolveModules({}));
  assert.deepEqual(rail(shell), ['Explorer', 'Couleurs', 'Contrôler', 'Exporter']);
});

test('un métier range le reste derrière « Plus d’outils », au bout du rail', () => {
  const shell = build();
  shell.setModules(resolveModules({ profile: 'travaux' }));
  assert.deepEqual(rail(shell), ['Explorer', 'Exporter', 'Plus d’outils'], 'Exporter reste pour le PDF');
  assert.deepEqual(more(shell), ['Couleurs et filtres', 'Conflits', 'Propriétés requises', 'Exports de la maquette']);
});

test('un module fermé par l’entreprise ou le projet disparaît partout', () => {
  const shell = build();
  shell.setModules(resolveModules({ companyOff: ['conflits'], projectOff: ['couleurs'], profile: 'travaux' }));
  assert.deepEqual(more(shell), ['Propriétés requises', 'Exports de la maquette']);
  shell.setModules(resolveModules({ companyOff: ['conflits', 'exigences'] }));
  assert.deepEqual(rail(shell), ['Explorer', 'Couleurs', 'Exporter'], 'un groupe vide n’a plus de bouton');
});

test('un outil rangé s’ouvre depuis « Plus d’outils », et le retour y ramène', () => {
  const shell = build();
  shell.setModules(resolveModules({ profile: 'travaux' }));
  press(shell, 'Plus d’outils');
  dom(shell.dock).querySelectorAll('.more-line')[1].querySelector('.dock-row')!.click();
  assert.equal(title(shell), 'Conflits');
  assert.deepEqual(pressed(shell), ['Plus d’outils']);
  dom(shell.dock).querySelector('.dock-back')!.click();
  assert.equal(conflicts.hidden, true);
  assert.equal(title(shell), 'Plus d’outils');
  assert.equal(fake.activeElement?.firstElementChild?.textContent, 'Conflits', 'le clavier revient sur sa ligne');
});

test('fermer un module referme son outil ouvert et ramène à un groupe visible', () => {
  const shell = build();
  press(shell, 'Contrôler');
  conflicts.hidden = false;
  shell.setModules(resolveModules({ companyOff: ['conflits', 'exigences'] }));
  assert.equal(conflicts.hidden, true);
  assert.equal(title(shell), 'Explorer');
});

test('l’épingle demande à garder le module de l’outil', () => {
  const shell = build();
  const kept: string[] = [];
  shell.onKeep = (module) => {
    kept.push(module);
    shell.setModules(resolveModules({ profile: 'travaux', revealed: kept }));
  };
  shell.setModules(resolveModules({ profile: 'travaux' }));
  dom(shell.dock).querySelectorAll('.more-line')[0].querySelector('.icon-button')!.click();
  assert.deepEqual(kept, ['couleurs']);
  assert.deepEqual(rail(shell), ['Explorer', 'Couleurs', 'Exporter', 'Plus d’outils']);
});

test('planGroup : un outil sans module suit son groupe ; sans module du tout, il est montré', () => {
  const sets = resolveModules({ profile: 'moa', companyOff: ['planning'] });
  assert.deepEqual(planGroup({ module: 'conflits', tools: [{}, { module: 'planning' }, { module: 'exigences' }] }, sets), { tools: ['folded', 'off', 'shown'], onRail: true });
  assert.deepEqual(planGroup({ tools: [{}] }, sets), { tools: ['shown'], onRail: true });
  assert.deepEqual(planGroup({ module: 'couleurs', content: [1] }, sets), { content: 'folded', tools: [], onRail: false });
});
