import { h, icon, toast } from '../ui.js';
import { openSheet } from './sheet.js';
import { recentApiErrors } from '../lib/api-error.js';

const TIME = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

function facts(error) {
  const rows = [
    ['Service', error.service],
    ['Action', error.action],
    ['Code', error.status === 0 ? 'réseau' : String(error.status)],
    ['Adresse', error.path || null],
    ['Message de l’API', error.detail],
    ['Réessayer dans', error.retryAfter ? `${error.retryAfter} s` : null],
    ['Heure', TIME.format(error.at)],
  ].filter(([, value]) => value);
  return h('div', { class: 'fact-list error-facts' }, rows.map(([label, value]) => h('div', { class: 'fact' }, h('span', { class: 'fact-label' }, label), h('span', { class: 'fact-value' }, value))));
}

function report(error) {
  return [error.message, `Code : ${error.status || 'réseau'}`, error.path && `Adresse : ${error.path}`, error.detail && `API : ${error.detail}`, `Heure : ${error.at.toISOString()}`].filter(Boolean).join('\n');
}

export function openErrorDetail(error) {
  const copy = h('button', { class: 'btn', type: 'button', onclick: () => navigator.clipboard.writeText(report(error)).then(() => toast('Détail copié'), () => toast('Copie refusée par le système', 'error')) }, 'Copier le détail');
  openSheet('Détail de l’erreur', h('div', { class: 'error-detail' }, h('p', { class: 'error-summary' }, error.message), facts(error), copy));
}

export function openErrorLog() {
  const errors = recentApiErrors();
  const list = errors.length
    ? h('div', { class: 'list error-log' }, errors.map((error, index) => h('button', {
      class: 'action-item pressable error-row', style: `--i:${index}`, type: 'button',
      onclick: () => openErrorDetail(error),
    }, icon('alert', 20), h('span', { class: 'error-row-text' }, h('span', { class: 'error-row-title' }, `${error.service} · ${error.action}`), h('span', { class: 'error-row-sub' }, `${error.status || 'réseau'} · ${TIME.format(error.at)} · ${error.message.split(' : ').slice(1).join(' : ')}`)))))
    : h('p', { class: 'setting-note' }, 'Aucune erreur depuis l’ouverture de l’app.');
  openSheet('Erreurs récentes', list);
}
