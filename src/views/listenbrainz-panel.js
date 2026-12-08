import { Browser } from '@capacitor/browser';
import { h, icon, toast } from '../ui.js';
import {
  listenbrainzAccount, onListenbrainzChange, linkListenbrainz, logoutListenbrainz, setScrobbling, problemText,
  syncListenbrainz, forgetListenbrainzHistory, listenbrainzSyncedAt, listenbrainzHistorySize, TOKEN_PAGE, EMAIL_PAGE,
} from '../lib/listenbrainz.js';
import { promptSheet, confirmSheet } from './sheet.js';

const SYNCED = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const openPage = (url) => Browser.open({ url, presentationStyle: 'popover' }).catch((error) => toast(error.message, 'error'));

function row(label, detail, control = null) {
  return h('div', { class: 'setting' },
    h('span', { class: 'setting-text' }, h('span', { class: 'setting-label' }, label), detail ? h('span', { class: 'setting-detail' }, detail) : null),
    control);
}

async function askToken() {
  const values = await promptSheet({
    title: 'Relier ListenBrainz',
    message: 'Copie le jeton affiché dans les réglages de ton profil ListenBrainz, puis colle-le ici.',
    fields: [{ name: 'token', label: 'Jeton', required: true, maxLength: 64 }],
    confirmLabel: 'Relier',
    extra: h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => openPage(TOKEN_PAGE) }, icon('link', 18), 'Ouvrir la page du jeton'),
  });
  if (!values) return;
  try {
    const user = await linkListenbrainz(values.token);
    toast(`ListenBrainz relié : ${user}`);
  } catch (error) {
    toast(error.message, 'error');
  }
}

// Panneau ListenBrainz : relier le compte, envoyer les écoutes, importer l'historique dans les statistiques.
export function listenbrainzPanel() {
  const body = h('div', { class: 'lb-body' });
  const node = h('section', { class: 'retro-panel lb-panel' }, h('h2', { class: 'section-title' }, 'ListenBrainz'), body);
  let busy = false;

  function draw() {
    const account = listenbrainzAccount();
    if (!account.user) {
      body.replaceChildren(
        row('Envoyer tes écoutes', 'Relie ton compte ListenBrainz pour y envoyer ce que tu écoutes et ajouter ton historique aux statistiques.'),
        h('div', { class: 'lb-actions' }, h('button', { class: 'btn', onclick: askToken }, 'Relier mon compte')));
      return;
    }
    const knob = h('span', { class: `switch ${account.scrobble ? 'is-on' : ''}`, 'aria-hidden': 'true' });
    const scrobble = h('button', { type: 'button', class: 'setting setting-toggle', role: 'switch', 'aria-checked': String(account.scrobble), onclick: () => setScrobbling(!listenbrainzAccount().scrobble) },
      h('span', { class: 'setting-text' }, h('span', { class: 'setting-label' }, 'Envoyer mes écoutes'), h('span', { class: 'setting-detail' }, 'Chaque titre écouté plus de 4 minutes ou à moitié est envoyé à ListenBrainz.')),
      knob);
    const synced = listenbrainzSyncedAt();
    const size = listenbrainzHistorySize();
    const sync = h('button', { class: 'chip', disabled: busy, onclick: async () => {
      busy = true;
      sync.disabled = true;
      sync.textContent = 'Import…';
      try {
        const added = await syncListenbrainz((count) => { sync.textContent = `${count.toLocaleString('fr-FR')} écoutes…`; });
        toast(added ? `${added.toLocaleString('fr-FR')} écoutes ajoutées` : 'Historique déjà à jour');
      } catch (error) {
        toast(`Import ListenBrainz impossible : ${error.message}`, 'error');
      } finally {
        busy = false;
        draw();
      }
    } }, 'Importer mon historique');
    const forget = size ? h('button', { class: 'chip', onclick: async () => {
      if (!(await confirmSheet({ title: 'Oublier l’historique', message: 'Les écoutes importées de ListenBrainz sont retirées des statistiques. Rien n’est effacé sur ListenBrainz.', confirmLabel: 'Oublier' }))) return;
      forgetListenbrainzHistory();
      draw();
    } }, 'Oublier l’historique') : null;
    const logout = h('button', { class: 'chip', onclick: async () => {
      if (!(await confirmSheet({ title: 'Délier ListenBrainz', message: `Le jeton de ${account.user} est effacé de l’iPhone.`, confirmLabel: 'Délier' }))) return;
      await logoutListenbrainz();
    } }, 'Délier');
    body.replaceChildren(
      row(`Relié à ${account.user}`, size ? `${size.toLocaleString('fr-FR')} écoutes importées${synced ? `, mises à jour le ${SYNCED.format(synced)}` : ''}` : 'Historique pas encore importé'),
      account.problem ? h('div', { class: 'lb-problem', role: 'alert' }, icon('alert', 18), h('span', {}, problemText(account.problem)),
        /email/i.test(account.problem) ? h('button', { class: 'chip', onclick: () => openPage(EMAIL_PAGE) }, 'Vérifier l’adresse') : null) : null,
      scrobble,
      h('div', { class: 'lb-actions' }, sync, forget, logout));
  }

  const stop = onListenbrainzChange(() => {
    if (!node.isConnected) return stop();
    draw();
  });
  draw();
  return node;
}
