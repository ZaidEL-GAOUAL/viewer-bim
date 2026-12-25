import type { ApiSettings } from '../assistant/client.ts';
import { normalizeApiSettings } from '../assistant/settings.ts';
import { h } from './dom.ts';
import { dialog, field, select } from './kit.ts';

const SITE = 'site';
const PRESETS = [
  { value: 'https://api.openai.com/v1', label: 'OpenAI' },
  { value: 'https://api.groq.com/openai/v1', label: 'Groq' },
  { value: 'https://api.cerebras.ai/v1', label: 'Cerebras' },
  { value: '', label: 'Une autre API compatible' },
];

/**
 * Le service d'IA : celui du site, ou l'API de la personne. Rien n'est gardé après la fermeture de l'onglet.
 * C'est toujours le relais qui appelle le modèle.
 */
export class AssistantSettings {
  private readonly provider = select({ options: [{ value: SITE, label: 'Le service du site' }, ...PRESETS] });
  private readonly endpoint = field({ label: 'Adresse', type: 'url', placeholder: 'https://api.exemple.fr/v1', hint: 'L’adresse d’une entreprise doit d’abord être autorisée par l’administrateur du relais.', attrs: { autocomplete: 'off', spellcheck: 'false' } });
  private readonly model = field({ label: 'Modèle', placeholder: 'Son nom exact', attrs: { autocomplete: 'off', spellcheck: 'false', maxlength: '200' } });
  private readonly key = field({ label: 'Clé', type: 'password', hint: 'Gardée dans cet onglet seulement, et transmise au relais à chaque demande.', attrs: { autocomplete: 'off', spellcheck: 'false', maxlength: '8192' } });
  private readonly own = h('div', { class: 'tool-block' }, this.endpoint, this.model, this.key);
  private readonly onChange: (settings: ApiSettings | null) => void;

  constructor(onChange: (settings: ApiSettings | null) => void) {
    this.onChange = onChange;
    this.provider.addEventListener('change', () => {
      if (this.provider.value !== SITE) this.endpoint.control.value = this.provider.value;
      this.sync();
    });
    this.sync();
  }

  private sync(): void {
    this.own.hidden = this.provider.value === SITE;
  }

  /** `usage` : ce que l'onglet a consommé, dit sous les champs. */
  open(usage: string): void {
    dialog({
      title: 'Service d’IA',
      text: 'Une commande simple (isoler, colorer, compter) s’exécute ici. Pour le reste, votre question, un résumé des propriétés et les résultats des recherches partent au service d’IA ; jamais le fichier entier.',
      body: [field({ label: 'Service utilisé', control: this.provider }), this.own, h('p', { class: 'hint', text: usage })],
      actions: [{ label: 'Annuler' }, { label: 'Utiliser ce service', primary: true, run: () => {
        if (this.provider.value === SITE) {
          this.key.control.value = '';
          this.onChange(null);
        } else this.onChange(normalizeApiSettings(this.endpoint.control.value, this.key.control.value, this.model.control.value));
      } }],
    });
  }
}
