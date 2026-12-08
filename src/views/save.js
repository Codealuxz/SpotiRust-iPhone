import { h, icon, cover, toast } from '../ui.js';
import { fetchMe, fetchPlaylists, isEditable } from '../lib/spotify.js';
import { addTracks, removeTracks } from '../lib/playlist-tools.js';
import { openSheet } from './sheet.js';
import { createWith } from './menus.js';

// Le « + » du bureau : premier tap, like ; une fois le titre enregistré, il ouvre le panneau des playlists.
const SAVE_LABEL = 'Enregistrer dans Titres likés';
const SAVED_LABEL = 'Enregistrer dans une playlist';
const LIKED_NAME = 'Titres likés';

// Placements connus pendant la session : Spotify n'expose pas « dans quelles playlists est ce titre ».
const placements = new Map();
const buttons = new Set();

const placedIn = (uri) => placements.get(uri) ?? new Set();
function setPlaced(uri, playlistId, inside) {
  const set = placedIn(uri);
  if (inside) set.add(playlistId);
  else set.delete(playlistId);
  if (set.size) placements.set(uri, set);
  else placements.delete(uri);
}

const report = (error) => {
  console.error(error);
  toast(error.message, 'error');
};

function paint(button, on) {
  if (button.classList.contains('is-on') === on && button.firstChild) return;
  button.classList.toggle('is-on', on);
  button.replaceChildren(icon(on ? 'checkCircle' : 'plusCircle', Number(button.dataset.size)));
  const label = on ? SAVED_LABEL : SAVE_LABEL;
  button.setAttribute('aria-label', label);
  button.setAttribute('aria-haspopup', on ? 'dialog' : 'false');
}

const trackOf = (source) => (typeof source === 'function' ? source() : source);
const isSaved = (ctx, track) => Boolean(track && (ctx.isLiked(track) || placements.has(track.uri)));

export function refreshSaveButtons(ctx) {
  for (const ref of buttons) {
    const entry = ref.deref();
    if (!entry) {
      buttons.delete(ref);
      continue;
    }
    paint(entry.button, isSaved(ctx, trackOf(entry.source)));
  }
}

export function saveButton(ctx, source, { className = '', size = 22 } = {}) {
  const button = h('button', { class: `icon-btn save-button ${className}`, type: 'button', 'data-size': size });
  const entry = { button, source };
  buttons.add(new WeakRef(entry));
  button._saveEntry = entry;
  button.refresh = () => paint(button, isSaved(ctx, trackOf(source)));
  button.refresh();
  button.addEventListener('click', async (event) => {
    event.stopPropagation();
    const track = trackOf(source);
    if (!track?.uri || button.dataset.busy) return;
    if (isSaved(ctx, track)) {
      openSavePanel(ctx, track);
      return;
    }
    button.dataset.busy = 'true';
    paint(button, true);
    try {
      await ctx.toggleLike(track);
    } finally {
      delete button.dataset.busy;
      refreshSaveButtons(ctx);
    }
  });
  return button;
}

async function editableTargets(ctx) {
  const [me, playlists] = await Promise.all([ctx.state.me ?? fetchMe(), fetchPlaylists()]);
  ctx.state.me = me;
  return playlists.filter((playlist) => isEditable(playlist, me));
}

function toggleRow({ label, art, checked, onToggle }) {
  const check = h('span', { class: 'save-check' }, icon('checkCircle', 22));
  const row = h('button', { class: `action-item pressable save-row ${checked ? 'is-checked' : ''}`, type: 'button', 'aria-pressed': String(checked) },
    h('span', { class: 'action-icon' }, art),
    h('span', { class: 'action-label' }, label),
    check);
  row.addEventListener('click', async () => {
    if (row.dataset.busy) return;
    row.dataset.busy = 'true';
    const next = !row.classList.contains('is-checked');
    row.classList.toggle('is-checked', next);
    row.setAttribute('aria-pressed', String(next));
    const result = await onToggle(next);
    row.classList.toggle('is-checked', result);
    row.setAttribute('aria-pressed', String(result));
    delete row.dataset.busy;
  });
  return row;
}

// Gestes sur une ligne de titre, comme Spotify iOS : vers la droite, la file ; vers la gauche, enregistrer.
export function swipeActions(ctx, track) {
  return {
    right: { icon: 'queue', label: 'Ajouter à la file', run: () => { ctx.player.addToQueue(track); toast('Ajouté à la file'); } },
    // Déjà liké : le geste le retire (couche rouge, coche qui redevient « + ») ; sinon il le like.
    left: () => (ctx.isLiked(track)
      ? { icon: 'checkCircle', armedIcon: 'plusCircle', tone: 'danger', label: 'Retirer des Titres likés', run: () => ctx.toggleLike(track).then(() => refreshSaveButtons(ctx), report) }
      : { icon: 'plusCircle', armedIcon: 'checkCircle', label: SAVE_LABEL, run: () => ctx.toggleLike(track).then(() => refreshSaveButtons(ctx), report) }),
  };
}

export async function openSavePanel(ctx, track) {
  const list = h('div', { class: 'sheet-list save-list' }, h('p', { class: 'sheet-message' }, 'Chargement des playlists…'));
  const search = h('input', { class: 'save-search', type: 'search', placeholder: 'Rechercher une playlist', enterkeyhint: 'search', autocapitalize: 'off' });
  const sheet = openSheet('Enregistrer dans', h('div', { class: 'save-panel' }, search, list), { onClose: () => refreshSaveButtons(ctx) });

  let targets = [];
  try {
    targets = await editableTargets(ctx);
  } catch (error) {
    console.warn('Playlists modifiables indisponibles', error);
  }

  const likedRow = toggleRow({
    label: LIKED_NAME,
    art: cover(null, { size: 26, liked: true, className: 'sheet-thumb' }),
    checked: ctx.isLiked(track),
    onToggle: async (next) => {
      if (next !== ctx.isLiked(track)) await ctx.toggleLike(track);
      refreshSaveButtons(ctx);
      return ctx.isLiked(track);
    },
  });
  likedRow.dataset.name = LIKED_NAME.toLowerCase();

  const rows = targets.map((playlist) => {
    const row = toggleRow({
      label: playlist.name,
      art: cover(playlist.cover, { size: 26, className: 'sheet-thumb' }),
      checked: placedIn(track.uri).has(playlist.id),
      onToggle: async (next) => {
        try {
          if (next) await addTracks(playlist, [track.uri]);
          else await removeTracks(playlist, [track.uri]);
          setPlaced(track.uri, playlist.id, next);
          toast(next ? `Ajouté à « ${playlist.name} »` : `Retiré de « ${playlist.name} »`);
        } catch (error) {
          report(error);
        }
        refreshSaveButtons(ctx);
        return placedIn(track.uri).has(playlist.id);
      },
    });
    row.dataset.name = (playlist.name ?? '').toLowerCase();
    return row;
  });

  const create = h('button', { class: 'action-item pressable', type: 'button', onclick: async () => {
    sheet.close();
    const playlist = await createWith(ctx, [track.uri]);
    if (playlist) {
      setPlaced(track.uri, playlist.id, true);
      refreshSaveButtons(ctx);
    }
  } }, h('span', { class: 'action-icon' }, icon('plus', 20)), h('span', { class: 'action-label' }, 'Nouvelle playlist'));

  const saved = [likedRow, ...rows].filter((row) => row.classList.contains('is-checked'));
  const others = [likedRow, ...rows].filter((row) => !row.classList.contains('is-checked'));
  list.replaceChildren(
    ...(saved.length ? [h('p', { class: 'sheet-heading' }, 'Enregistré dans'), ...saved] : []),
    h('p', { class: 'sheet-heading' }, 'Ajouter à une playlist'),
    create,
    ...others,
    ...(targets.length ? [] : [h('p', { class: 'sheet-message' }, 'Aucune playlist modifiable')]),
  );
  [...list.children].forEach((node, index) => node.style.setProperty('--i', index));

  search.addEventListener('input', () => {
    const query = search.value.trim().toLowerCase();
    for (const row of [likedRow, ...rows]) row.hidden = Boolean(query) && !row.dataset.name.includes(query);
    for (const node of list.querySelectorAll('.sheet-heading')) node.hidden = Boolean(query);
    create.hidden = Boolean(query);
  });
}
