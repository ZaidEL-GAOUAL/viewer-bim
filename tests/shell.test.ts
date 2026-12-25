import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MODULE_IDS, resolveModules, STARTER_PROFILES, type ModuleId, type ProfileTools } from '../src/platform/modules.ts';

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
/** Un profil qui montre ces modules et laisse les autres disponibles. */
const profile = (...shown: ModuleId[]): ProfileTools => ({ shown, available: MODULE_IDS.filter((id) => !shown.includes(id)) });
const works = profile('consulter', 'chantier', 'planning', 'impression', 'fichiers');
const owner = profile('consulter', 'livraison', 'exigences', 'chantier', 'impression', 'fichiers');
const rail = (shell: Built) => dom(shell.rail).querySelectorAll('.rail-button').filter((item) => !item.hidden).map((item) => item.textContent);
const press = (shell: Built, label: string) => dom(shell.rail).querySelectorAll('.rail-button').find((item) => item.textContent === label && !item.hidden)!.click();
const pressed = (shell: Built) => dom(shell.rail).querySelectorAll('[aria-pressed="true"]').map((item) => item.textContent);
const more = (shell: Built) => dom(shell.dock).querySelectorAll('.more-line').map((line) => line.querySelector('.dock-row-name')!.textContent);
const title = (shell: Built) => dom(shell.dock).querySelector('.dock-title')!.textContent;

test('sans profil ni entreprise, le rail montre tout et « Plus d’outils » n’existe pas', () => {
  const shell = build();
  assert.deepEqual(rail(shell), ['Explorer', 'Couleurs', 'Contrôler', 'Exporter']);
  shell.setModules(resolveModules({}));
  assert.deepEqual(rail(shell), ['Explorer', 'Couleurs', 'Contrôler', 'Exporter']);
});

test('un profil range ce qu’il laisse disponible derrière « Plus d’outils », au bout du rail', () => {
  const shell = build();
  shell.setModules(resolveModules({ profile: works }));
  assert.deepEqual(rail(shell), ['Explorer', 'Exporter', 'Plus d’outils'], 'Exporter reste pour le PDF');
  assert.deepEqual(more(shell), ['Couleurs et filtres', 'Conflits', 'Propriétés requises', 'Exports de la maquette']);
});

test('un module fermé par l’entreprise ou le projet disparaît partout', () => {
  const shell = build();
  shell.setModules(resolveModules({ companyOff: ['conflits'], projectOff: ['couleurs'], profile: works }));
  assert.deepEqual(more(shell), ['Propriétés requises', 'Exports de la maquette']);
  shell.setModules(resolveModules({ companyOff: ['conflits', 'exigences'] }));
  assert.deepEqual(rail(shell), ['Explorer', 'Couleurs', 'Exporter'], 'un groupe vide n’a plus de bouton');
});

test('un module que le profil ferme n’existe pas, même épinglé ; l’entreprise l’emporte sur le profil', () => {
  const shell = build();
  const narrow: ProfileTools = { shown: ['couleurs', 'impression'], available: ['exigences'] };
  shell.setModules(resolveModules({ profile: narrow, revealed: ['conflits', 'export3d'] }));
  assert.deepEqual(rail(shell), ['Explorer', 'Couleurs', 'Exporter', 'Plus d’outils']);
  assert.deepEqual(more(shell), ['Propriétés requises']);
  shell.setModules(resolveModules({ profile: narrow, companyOff: ['couleurs'], projectOff: ['exigences'] }));
  assert.deepEqual(rail(shell), ['Explorer', 'Exporter']);
  // « Consulter » reste, même si le profil ne le nomme pas ; une épingle ne compte que parmi ce qui est disponible.
  const sets = resolveModules({ profile: { shown: [], available: ['carte'] }, revealed: ['carte', 'conflits', 'consulter'] });
  assert.deepEqual([[...sets.available], [...sets.shown], [...sets.pinned]], [['consulter', 'carte'], ['consulter', 'carte'], ['carte']]);
});

test('les profils de départ ne ferment rien', () => {
  for (const starter of STARTER_PROFILES) {
    assert.equal(resolveModules({ profile: starter }).available.size, MODULE_IDS.length, starter.name);
    assert.deepEqual([...resolveModules({ profile: starter }).shown].sort(), [...starter.shown].sort(), starter.name);
  }
});

test('un outil rangé s’ouvre depuis « Plus d’outils », et le retour y ramène', () => {
  const shell = build();
  shell.setModules(resolveModules({ profile: works }));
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

/** Le rail d'un conducteur de travaux, dont l'épingle est branchée comme dans l'application. */
function pinnable() {
  const shell = build();
  let kept: string[] = [];
  const sync = () => shell.setModules(resolveModules({ profile: works, revealed: kept }));
  shell.onKeep = (module, keep) => {
    kept = keep ? [...kept, module] : kept.filter((item) => item !== module);
    sync();
  };
  sync();
  const pin = (label: string) => dom(shell.dock).querySelectorAll('.more-line').find((line) => line.querySelector('.dock-row-name')!.textContent === label)!.querySelector('.icon-button')!;
  return { shell, pin, kept: () => kept };
}

test('chaque outil épinglé a son propre bouton, même quand plusieurs viennent du même groupe', () => {
  const { shell, pin, kept } = pinnable();
  pin('Conflits').click();
  assert.deepEqual(rail(shell), ['Explorer', 'Exporter', 'Conflits', 'Plus d’outils']);
  pin('Propriétés requises').click();
  assert.deepEqual(rail(shell), ['Explorer', 'Exporter', 'Conflits', 'Propriétés requises', 'Plus d’outils']);
  pin('Couleurs et filtres').click();
  assert.deepEqual(rail(shell), ['Explorer', 'Couleurs', 'Exporter', 'Conflits', 'Propriétés requises', 'Plus d’outils'], 'un groupe entier revient à sa place');
  assert.deepEqual(kept(), ['conflits', 'exigences', 'couleurs']);
});

test('la même épingle retire l’outil de la barre', () => {
  const { shell, pin, kept } = pinnable();
  pin('Conflits').click();
  pin('Propriétés requises').click();
  assert.equal(pin('Conflits').getAttribute('aria-pressed'), 'true', 'l’outil épinglé reste dans la liste, épingle enfoncée');
  assert.equal(pin('Conflits').getAttribute('aria-label'), 'Retirer « Conflits » de la barre');
  pin('Conflits').click();
  assert.deepEqual(kept(), ['exigences']);
  assert.deepEqual(rail(shell), ['Explorer', 'Exporter', 'Propriétés requises', 'Plus d’outils']);
  assert.equal(pin('Conflits').getAttribute('aria-label'), 'Garder « Conflits » dans la barre');
});

test('un outil épinglé s’ouvre de son bouton, qui est le seul marqué, et se retire aussi de son panneau', () => {
  const { shell, pin } = pinnable();
  pin('Conflits').click();
  press(shell, 'Conflits');
  assert.equal(title(shell), 'Conflits');
  assert.deepEqual(pressed(shell), ['Conflits']);
  dom(shell.dock).querySelector('.dock-pin')!.click();
  assert.deepEqual(rail(shell), ['Explorer', 'Exporter', 'Plus d’outils']);
  assert.equal(title(shell), 'Conflits', 'retirer l’épingle ne ferme pas l’outil');
  conflicts.hidden = true;
});

test('planGroup : un outil sans module suit son groupe ; sans module du tout, il est montré', () => {
  const sets = resolveModules({ profile: owner, companyOff: ['planning'] });
  assert.deepEqual(planGroup({ module: 'conflits', tools: [{}, { module: 'planning' }, { module: 'exigences' }] }, sets), { tools: ['folded', 'off', 'shown'], onRail: true });
  assert.deepEqual(planGroup({ tools: [{}] }, sets), { tools: ['shown'], onRail: true });
  assert.deepEqual(planGroup({ module: 'couleurs', content: [1] }, sets), { content: 'folded', tools: [], onRail: false });
});
