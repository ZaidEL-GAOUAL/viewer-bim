import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ESSENTIALS, MODULE_IDS, resolveModules, STARTER_PROFILES, type ModuleChoice, type ModuleId, type ProfileTools } from '../src/platform/modules.ts';

// Un DOM réduit à ce que l'ossature emploie : assez pour lire ce que la barre montre, sans navigateur.
class FakeElement {
  attributes: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  hidden = false;
  className = '';
  title = '';
  dataset: Record<string, string> = {};
  readonly style = { setProperty: () => {} };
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
const { clampSize, PANEL_MIN, readSizes } = await import('../src/ui/panelSize.ts');

const element = (hidden = false) => Object.assign(new FakeElement(), { hidden }) as unknown as HTMLElement;
/** Une carte qui s'ouvre et se ferme. */
const card = (label: string, el: HTMLElement) => ({ label, summary: '', el, open: () => { el.hidden = false; }, close: () => { el.hidden = true; } });
const conflicts = element(true), pdf = element(true), globe = element(true);
const build = () => {
  for (const el of [conflicts, pdf, globe]) el.hidden = true;
  return new Shell([
    { id: 'explorer', modules: ['consulter'], label: 'Explorer', short: 'Explorer', icon: 'tree', summary: '', content: [element()] },
    { id: 'couleurs', modules: ['couleurs'], label: 'Couleurs et filtres', short: 'Couleurs', icon: 'palette', summary: '', content: [element()] },
    { id: 'exporter', modules: ['export3d', 'impression'], label: 'Exporter', short: 'Exporter', icon: 'export', summary: '', tools: [{ ...card('Imprimer en PDF', pdf), module: 'impression' }] },
    { id: 'conflits', modules: ['conflits'], label: 'Conflits', short: 'Conflits', icon: 'clash', summary: '', main: card('Conflits', conflicts) },
    { id: 'exigences', modules: ['exigences'], label: 'Propriétés requises', short: 'Exigences', icon: 'list', summary: '', content: [element()] },
    { id: 'carte', modules: ['carte'], label: 'Carte', short: 'Carte', icon: 'map', summary: '', main: { ...card('Carte', globe), stays: true } },
    { id: 'coupes', modules: ['consulter'], label: 'Coupes', short: 'Coupes', icon: 'cut', summary: '', content: [element()], aside: true },
    { id: 'assistant', modules: ['assistant'], label: 'Assistant IA', short: 'Assistant IA', icon: 'chat', summary: '', content: [element()] },
  ], new Set(['explorer', 'conflits', 'Imprimer en PDF']));
};
type Built = ReturnType<typeof build>;
const dom = (el: HTMLElement) => el as unknown as FakeElement;
/** Un profil qui montre ces modules et laisse les autres disponibles. */
const profile = (...shown: ModuleId[]): ProfileTools => ({ shown, available: MODULE_IDS.filter((id) => !shown.includes(id)) });
const works = profile('consulter', 'chantier', 'planning', 'impression', 'fichiers');
const MORE = 'Plus d’outils';
const rail = (shell: Built) => dom(shell.rail).querySelectorAll('.rail-button').map((item) => item.textContent);
const press = (shell: Built, label: string) => dom(shell.rail).querySelectorAll('.rail-button').find((item) => item.textContent === label)!.click();
const pressed = (shell: Built) => dom(shell.rail).querySelectorAll('[aria-pressed="true"]').map((item) => item.textContent);
const lines = (shell: Built) => dom(shell.dock).querySelectorAll('.more-line');
const nameOf = (line: FakeElement) => line.querySelector('.dock-row-name')!.textContent;
/** Ce que la liste montre sur un écran large, et ce qu'un téléphone y voit en plus. */
const more = (shell: Built) => lines(shell).filter((item) => !item.classList.contains('far')).map(nameOf);
const extra = (shell: Built) => lines(shell).filter((item) => item.classList.contains('far')).map(nameOf);
const line = (shell: Built, label: string) => lines(shell).find((item) => nameOf(item) === label)!;
const title = (shell: Built) => dom(shell.dock).querySelector('.dock-title')!.textContent;
const cuts = (shell: Built) => dom(shell.rail).querySelectorAll('.rail-cut').map((item) => item.getAttribute('aria-label'));

/** Une barre dont l'épingle et les croix sont branchées comme dans l'application. */
function live(choice: ModuleChoice = {}) {
  const shell = build();
  let added: ModuleId[] = [], removed: ModuleId[] = [];
  const sync = () => shell.setModules(resolveModules({ ...choice, added, removed }));
  shell.onKeep = (modules, keep) => {
    const start = resolveModules(choice).bar;
    added = [...added.filter((id) => !modules.includes(id)), ...(keep ? modules.filter((id) => !start.includes(id)) : [])];
    removed = [...removed.filter((id) => !modules.includes(id)), ...(keep ? [] : modules)];
    sync();
  };
  sync();
  return shell;
}

test('sans profil, la barre commence par l’essentiel et la liste ne montre que le reste', () => {
  const shell = live();
  assert.deepEqual(rail(shell), ['Explorer', 'Assistant IA', 'Couleurs', 'Exporter', MORE]);
  press(shell, MORE);
  assert.deepEqual(more(shell), ['Conflits', 'Propriétés requises', 'Carte'], 'rien de ce qui est déjà dans la barre, ni les coupes, qui ont leur bouton dans la vue');
});

test('le profil donné par l’entreprise fait la barre de départ', () => {
  const shell = live({ profile: works });
  assert.deepEqual(rail(shell), ['Explorer', 'Exporter', MORE], 'Exporter est là pour le PDF');
});

test('ajouter un outil le met dans la barre et l’enlève de la liste ; plusieurs se suivent dans l’ordre d’ajout', () => {
  const shell = live();
  press(shell, MORE);
  line(shell, 'Carte').querySelector('.icon-button')!.click();
  line(shell, 'Conflits').querySelector('.icon-button')!.click();
  assert.deepEqual(rail(shell), ['Explorer', 'Assistant IA', 'Couleurs', 'Exporter', 'Carte', 'Conflits', MORE]);
  assert.deepEqual(more(shell), ['Propriétés requises']);
  assert.equal(title(shell), MORE, 'la liste reste ouverte');
});

test('liste ouverte, chaque outil de la barre a sa croix, sauf l’explorateur', () => {
  const shell = live();
  press(shell, MORE);
  assert.ok(dom(shell.rail).classList.contains('editing'));
  assert.deepEqual(cuts(shell), ['Retirer « Assistant IA » de la barre', 'Retirer « Couleurs et filtres » de la barre', 'Retirer « Exporter » de la barre']);
  dom(shell.rail).querySelectorAll('.rail-cut')[1].click();
  assert.deepEqual(rail(shell), ['Explorer', 'Assistant IA', 'Exporter', MORE]);
  assert.deepEqual(more(shell), ['Couleurs et filtres', 'Conflits', 'Propriétés requises', 'Carte']);
  press(shell, 'Explorer');
  assert.equal(dom(shell.rail).classList.contains('editing'), false);
});

test('l’épingle du panneau ajoute ou retire l’outil ouvert, sans le fermer', () => {
  const shell = live();
  shell.open('conflits');
  const pin = dom(shell.dock).querySelector('.dock-pin')!;
  assert.equal(pin.getAttribute('aria-label'), 'Ajouter à la barre');
  pin.click();
  assert.deepEqual(rail(shell), ['Explorer', 'Assistant IA', 'Couleurs', 'Exporter', 'Conflits', MORE]);
  assert.deepEqual(pressed(shell), ['Conflits']);
  pin.click();
  assert.deepEqual(rail(shell), ['Explorer', 'Assistant IA', 'Couleurs', 'Exporter', MORE]);
  assert.equal(title(shell), 'Conflits');
  assert.equal(conflicts.hidden, false);
});

test('un outil de la liste s’ouvre, et le retour y ramène le clavier', () => {
  const shell = live();
  press(shell, MORE);
  line(shell, 'Conflits').querySelector('.dock-row')!.click();
  assert.equal(title(shell), 'Conflits');
  assert.deepEqual(pressed(shell), [MORE]);
  dom(shell.dock).querySelector('.dock-back')!.click();
  assert.equal(conflicts.hidden, true);
  assert.equal(title(shell), MORE);
  assert.equal(fake.activeElement?.querySelector('.dock-row-name')?.textContent, 'Conflits');
});

test('fermer le panneau ferme l’outil ; recliquer son bouton ne fait que le replier', () => {
  const shell = live({ profile: profile('conflits') });
  const seen: boolean[] = [];
  shell.onDockVisible = (visible) => { seen.push(visible); };
  press(shell, 'Conflits');
  assert.equal(shell.shown, 'conflits');
  press(shell, 'Conflits');
  assert.deepEqual([shell.shown, conflicts.hidden], [null, false], 'replié : ses couleurs restent sur la maquette');
  shell.open('conflits');
  shell.close();
  assert.deepEqual([shell.shown, conflicts.hidden], [null, true]);
  assert.deepEqual(seen, [true, false, true, false]);
});

test('le retour quitte un outil, pas un mode de la vue comme la carte', () => {
  const shell = live();
  shell.open('carte');
  dom(shell.dock).querySelector('.dock-back')!.click();
  assert.equal(title(shell), MORE);
  assert.equal(globe.hidden, false);
});

test('un module fermé par l’entreprise ou le projet disparaît partout, et son outil ouvert se ferme', () => {
  const shell = build();
  shell.setModules(resolveModules({}));
  shell.open('conflits');
  shell.setModules(resolveModules({ companyOff: ['conflits'], projectOff: ['couleurs'] }));
  assert.equal(conflicts.hidden, true);
  assert.equal(title(shell), 'Explorer');
  assert.deepEqual(rail(shell), ['Explorer', 'Assistant IA', 'Exporter', MORE]);
  press(shell, MORE);
  assert.deepEqual(more(shell), ['Propriétés requises', 'Carte']);
});

test('un module que le profil ferme n’existe pas, même ajouté ; l’entreprise l’emporte sur le profil', () => {
  const narrow: ProfileTools = { shown: ['couleurs', 'impression'], available: ['exigences'] };
  const shell = build();
  shell.setModules(resolveModules({ profile: narrow, added: ['conflits', 'carte'] }));
  assert.deepEqual(rail(shell), ['Explorer', 'Couleurs', 'Exporter', MORE]);
  shell.setModules(resolveModules({ profile: narrow, companyOff: ['couleurs'], projectOff: ['exigences'] }));
  assert.deepEqual(rail(shell), ['Explorer', 'Exporter', MORE]);
  // « Consulter » reste, même si le profil ne le nomme pas et même retiré.
  const sets = resolveModules({ profile: { shown: [], available: ['carte'] }, added: ['carte', 'conflits', 'consulter'], removed: ['consulter'] });
  assert.deepEqual([[...sets.available], sets.bar], [['consulter', 'vues', 'carte'], ['consulter', 'vues', 'carte']]);
});

test('l’assistant est dans la barre de départ, pour tout le monde', () => {
  assert.ok(ESSENTIALS.includes('assistant'));
  for (const starter of STARTER_PROFILES) assert.ok(starter.shown.includes('assistant'), starter.name);
  // Un téléphone montre quatre outils : il est dedans.
  assert.ok(resolveModules({}).bar.indexOf('assistant') < 4);
  assert.ok(!resolveModules({ companyOff: ['assistant'] }).bar.includes('assistant'), 'l’entreprise peut toujours le fermer');
});

test('les profils de départ ne ferment rien et restent courts', () => {
  for (const starter of STARTER_PROFILES) {
    const { available, bar } = resolveModules({ profile: starter });
    assert.equal(available.size, MODULE_IDS.length, starter.name);
    assert.ok(bar.length <= 10, `${starter.name} : ${bar.length} modules`);
  }
});

test('sur un téléphone, l’outil ouvert reste visible même s’il est loin dans la barre', () => {
  const shell = live({ profile: profile('couleurs', 'export3d', 'conflits', 'exigences', 'carte') });
  const far = () => dom(shell.rail).querySelectorAll('.far').map((item) => item.querySelector('.rail-button')!.textContent);
  assert.deepEqual(rail(shell), ['Explorer', 'Couleurs', 'Carte', 'Exigences', 'Conflits', 'Exporter', MORE]);
  assert.deepEqual(far(), ['Conflits', 'Exporter']);
  shell.open('exporter');
  assert.deepEqual(far(), ['Exigences', 'Conflits'], 'il prend la dernière place');
});

test('sur un téléphone, la fin de la barre se retrouve dans « Plus d’outils »', () => {
  const shell = live({ profile: profile('couleurs', 'export3d', 'conflits', 'exigences', 'carte') });
  press(shell, MORE);
  assert.deepEqual([extra(shell), more(shell)], [['Conflits', 'Exporter'], ['Assistant IA']]);
  const pin = line(shell, 'Exporter').querySelector('.icon-button')!;
  assert.deepEqual([pin.getAttribute('aria-pressed'), pin.getAttribute('aria-label')], ['true', 'Retirer « Exporter » de la barre']);
  line(shell, 'Exporter').querySelector('.dock-row')!.click();
  assert.equal(title(shell), 'Exporter');
});

test('le « ? » du panneau suit l’outil ouvert, et n’est là que s’il a quelque chose à expliquer', () => {
  const shell = live(), asked: string[] = [];
  shell.onHelp = (key) => { asked.push(key); };
  const help = dom(shell.dock).querySelector('.dock-help')!;
  assert.equal(help.hidden, false);
  help.click();
  shell.open('exporter');
  assert.equal(help.hidden, true, 'rien à dire de « Exporter »');
  dom(shell.dock).querySelectorAll('.dock-row').find((item) => item.querySelector('.dock-row-name')!.textContent === 'Imprimer en PDF')!.click();
  // Dans la page, la carte qui s'ouvre prévient le panneau (MutationObserver) ; ici, on le relit.
  shell.open('exporter');
  assert.equal(help.hidden, false, 'la ligne ouverte a son explication');
  help.click();
  shell.open('conflits');
  help.click();
  assert.deepEqual(asked, ['explorer', 'Imprimer en PDF', 'conflits']);
});

test('la largeur des panneaux : gardée, bornée, jamais plus de 45 % de la fenêtre', () => {
  assert.deepEqual(readSizes(null), { left: 368, right: 340 });
  assert.deepEqual(readSizes('410 300'), { left: 410, right: 300 });
  assert.deepEqual(readSizes('12 abc'), { left: 368, right: 340 });
  assert.equal(clampSize(100, 1440), PANEL_MIN);
  assert.equal(clampSize(900, 1440), 620);
  assert.equal(clampSize(600, 1000), 450);
});
