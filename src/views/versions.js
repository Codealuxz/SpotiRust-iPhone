import { h, icon, toast, formatTime } from '../ui.js';
import { matchSuggestions, chooseMatch, currentMatch, searchVersions } from '../lib/sbm.js';
import { openSheet } from './sheet.js';

// « Ce n'est pas le bon titre » : SB'Music a associé un autre fichier, on propose les versions proches ou une recherche libre.
const DEBOUNCE_MS = 350;
const DURATION_GAP_S = 3;

function gapLabel(version, track) {
  const gap = Math.round(version.duration - track.durationMs / 1000);
  return Math.abs(gap) > DURATION_GAP_S ? ` (${gap > 0 ? '+' : '−'}${Math.abs(gap)} s)` : '';
}

function versionRow(version, track, { checked, onPick }) {
  return h('button', {
    class: `action-item pressable version-row ${checked ? 'is-checked' : ''}`,
    type: 'button',
    'aria-pressed': String(Boolean(checked)),
    onclick: () => onPick(version),
  },
  h('span', { class: 'action-icon' }, icon('music', 20)),
  h('span', { class: 'version-text' },
    h('span', { class: 'action-label' }, version.title),
    h('span', { class: 'version-sub' }, `${version.artist} · ${formatTime(version.duration)}${gapLabel(version, track)}`)),
  checked ? h('span', { class: 'sheet-chevron' }, icon('check', 16)) : null);
}

export function openVersionPicker(player, track) {
  const list = h('div', { class: 'sheet-list save-list' }, h('p', { class: 'sheet-message' }, 'Recherche des versions…'));
  const input = h('input', { class: 'save-search', type: 'search', placeholder: 'Chercher une autre version sur SB’Music', enterkeyhint: 'search', autocapitalize: 'off', autocomplete: 'off', spellcheck: false });
  const form = h('form', { class: 'version-search', role: 'search', onsubmit: (event) => {
    event.preventDefault();
    clearTimeout(timer);
    input.blur();
    runSearch(input.value);
  } }, input);
  const reference = h('p', { class: 'sheet-message' }, `Sur Spotify : ${track.name} · ${track.artists.join(', ')} · ${formatTime(track.durationMs / 1000)}`);
  const sheet = openSheet('Ce n’est pas le bon titre', h('div', { class: 'save-panel' }, reference, form, list), { className: 'version-sheet' });

  let current = null;
  let proposals = [];
  let token = 0;
  let timer = null;
  let busy = false;

  async function pick(version) {
    if (busy) return;
    busy = true;
    list.querySelectorAll('button').forEach((button) => { button.disabled = true; });
    try {
      await chooseMatch(track, version);
      sheet.close();
      toast(`Version gardée pour « ${track.name} »`);
      // Titre en pause (ou joué sur un autre appareil) : on ne relance pas la lecture ici.
      if (player.current?.id === track.id && !player.audio.paused) player.replay(track);
      else player.forget(track);
    } catch (error) {
      busy = false;
      list.querySelectorAll('button').forEach((button) => { button.disabled = false; });
      console.error(error);
      toast(error.message, 'error');
    }
  }

  function show(sections) {
    const nodes = [];
    for (const { heading, versions, empty } of sections) {
      if (!versions.length && !empty) continue;
      nodes.push(h('p', { class: 'sheet-heading' }, heading));
      if (!versions.length) nodes.push(h('p', { class: 'sheet-message' }, empty));
      for (const version of versions) nodes.push(versionRow(version, track, { checked: version.id === current?.id, onPick: pick }));
    }
    nodes.forEach((node, index) => node.style.setProperty('--i', index));
    list.replaceChildren(...nodes);
  }

  const others = (versions) => versions.filter((version) => version.id !== current?.id);

  function showProposals() {
    show([
      { heading: 'Version jouée', versions: current ? [current] : [] },
      { heading: 'Versions proposées', versions: others(proposals), empty: 'Aucune autre version trouvée, cherche-la ci-dessus.' },
    ]);
  }

  async function runSearch(query) {
    const text = query.trim();
    const mine = ++token;
    if (!text) return showProposals();
    list.replaceChildren(h('p', { class: 'sheet-message' }, 'Recherche…'));
    try {
      const found = await searchVersions(text);
      if (mine !== token) return;
      show([{ heading: 'Résultats', versions: found, empty: `Rien sur SB’Music pour « ${text} ».` }]);
    } catch (error) {
      if (mine !== token) return;
      console.error(error);
      list.replaceChildren(h('p', { class: 'sheet-error' }, error.message));
    }
  }

  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => runSearch(input.value), DEBOUNCE_MS);
  });

  (async () => {
    const mine = token;
    try {
      [current, proposals] = await Promise.all([currentMatch(track), matchSuggestions(track)]);
    } catch (error) {
      console.error(error);
      if (mine === token) list.replaceChildren(h('p', { class: 'sheet-error' }, `Versions indisponibles : ${error.message}`));
      return;
    }
    if (mine === token) showProposals();
  })();
}
