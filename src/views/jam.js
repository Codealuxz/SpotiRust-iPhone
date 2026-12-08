import '../styles/jam.css';
import { h, icon, toast } from '../ui.js';
import { openSheet } from './sheet.js';
import { readJson, writeJson } from '../lib/prefs.js';
import { hapticSuccess } from '../lib/haptics.js';
import {
  JAM_ON, JAM_CONNECTING, CODE_LENGTH, NAME_LIMIT,
  bindJam, onJam, createJam, joinJam, leaveJam, setJamOpen, cleanName, cleanCode,
} from '../lib/jam.js';

const NAME_KEY = 'jam.name';
const TEXTS = {
  title: 'Jam',
  intro: 'Tout le monde écoute le même titre, au même endroit et à la même vitesse. Chaque invité a besoin de SpotiRust, sur ordinateur ou sur iPhone.',
  name: 'Ton nom',
  namePlaceholder: 'Comment les autres te verront',
  create: 'Créer un Jam',
  or: 'ou',
  code: 'Code du Jam',
  join: 'Rejoindre',
  connecting: 'Connexion au Jam…',
  codeLabel: 'Code à partager',
  copy: 'Copier',
  copied: 'Code du Jam copié',
  share: 'Partager',
  shareText: (code) => `Rejoins mon Jam SpotiRust avec le code ${code}`,
  members: 'Participants',
  host: 'hôte',
  you: 'toi',
  open: 'Tout le monde peut contrôler',
  openHint: 'Les invités peuvent changer de titre, mettre en pause et régler la vitesse.',
  hostOnly: 'Seul l’hôte contrôle la lecture et la vitesse.',
  everyone: 'Tout le monde contrôle la lecture et la vitesse.',
  leave: 'Quitter le Jam',
  nameMissing: 'Indique ton nom pour que les autres te reconnaissent.',
  codeMissing: `Le code fait ${CODE_LENGTH} caractères.`,
};
const ERRORS = {
  unknown_code: 'Aucun Jam avec ce code.',
  full_room: 'Ce Jam est complet.',
  full_server: 'Trop de Jams en cours, réessaie dans un moment.',
  unreachable: 'Serveur de Jam injoignable. Vérifie ta connexion.',
  lost: 'Connexion au Jam perdue.',
  ended: 'Ce Jam est terminé : plus personne n’y était.',
  idle: 'Le Jam a été fermé après une longue inactivité.',
  invalid: 'Nom ou code refusé.',
  rejected: 'Trop de messages envoyés, réessaie dans un instant.',
  already_in: 'Tu es déjà dans un Jam.',
};
const NOTICES = {
  missing: 'Le titre du Jam est introuvable sur cet iPhone : tu le rattraperas au prochain titre.',
  failed: 'Synchronisation impossible pour ce titre, nouvel essai au prochain changement.',
};

let current = null;
let draftCode = '';

function errorBanner(text) {
  return h('p', { class: 'jam-error', role: 'alert' }, icon('alert', 16), h('span', {}, text));
}

function field(label, input) {
  return h('label', { class: 'sheet-field' }, h('span', { class: 'sheet-label' }, label), input);
}

function lobby(ctx, error) {
  const name = h('input', { class: 'field-input', type: 'text', maxLength: NAME_LIMIT, autocomplete: 'off', spellcheck: false, placeholder: TEXTS.namePlaceholder, enterKeyHint: 'done' });
  readJson(NAME_KEY, null).then((saved) => {
    if (name.value) return;
    name.value = cleanName(saved || ctx.state?.me?.display_name || '');
  }).catch((readError) => console.warn('Nom du Jam illisible', readError));

  const code = h('input', {
    class: 'field-input jam-code-input', type: 'text', autocomplete: 'off', spellcheck: false,
    autocapitalize: 'characters', autocorrect: 'off', placeholder: 'ABC234', enterKeyHint: 'go', 'aria-label': TEXTS.code,
  });
  const hint = h('p', { class: 'sheet-error', role: 'alert', hidden: true });
  const say = (text, focus) => {
    hint.textContent = text;
    hint.hidden = false;
    focus.focus();
  };
  code.value = draftCode;
  code.addEventListener('input', () => {
    code.value = cleanCode(code.value);
    draftCode = code.value;
    hint.hidden = true;
  });
  const named = () => {
    const value = cleanName(name.value);
    if (!value) {
      say(TEXTS.nameMissing, name);
      return null;
    }
    writeJson(NAME_KEY, value);
    return value;
  };
  const create = h('button', { class: 'btn jam-create', type: 'button', onclick: () => {
    const value = named();
    if (value) createJam(value);
  } }, icon('plus', 18), TEXTS.create);
  const join = h('button', { class: 'btn btn-ghost', type: 'submit' }, TEXTS.join);
  const form = h('form', { class: 'jam-join', novalidate: true, onsubmit: (event) => {
    event.preventDefault();
    const value = named();
    if (!value) return;
    if (code.value.length !== CODE_LENGTH) say(TEXTS.codeMissing, code);
    else joinJam(code.value, value);
  } }, field(TEXTS.code, code), join);

  return [
    h('p', { class: 'sheet-message jam-step' }, TEXTS.intro),
    error ? errorBanner(ERRORS[error] ?? ERRORS.unreachable) : null,
    h('div', { class: 'jam-step' }, field(TEXTS.name, name)),
    h('div', { class: 'jam-step' }, create),
    h('div', { class: 'jam-rule jam-step' }, h('span', {}, TEXTS.or)),
    h('div', { class: 'jam-step' }, form),
    hint,
  ];
}

async function copyCode(code) {
  try {
    await navigator.clipboard.writeText(code);
  } catch (error) {
    console.warn('Presse-papier refusé, copie de secours', error);
    const area = h('textarea', { class: 'jam-clip', readOnly: true });
    area.value = code;
    document.body.append(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    if (!copied) {
      toast('Copie impossible', 'error');
      return;
    }
  }
  hapticSuccess();
  toast(TEXTS.copied);
}

async function shareCode(code) {
  try {
    await navigator.share({ text: TEXTS.shareText(code) });
  } catch (error) {
    if (error?.name !== 'AbortError') console.warn('Partage du code impossible', error);
  }
}

function codeCard(code) {
  const letters = [...code].map((letter, index) => h('span', { class: 'jam-letter', style: `--i:${index}` }, letter));
  const canShare = typeof navigator.share === 'function';
  return h('div', { class: 'jam-code-card jam-step' },
    h('span', { class: 'sheet-label' }, TEXTS.codeLabel),
    h('div', { class: 'jam-code', 'aria-label': code.split('').join(' ') }, letters),
    h('div', { class: 'jam-code-actions' },
      h('button', { class: 'btn btn-ghost jam-small', type: 'button', onclick: () => copyCode(code) }, icon('copy', 17), TEXTS.copy),
      canShare ? h('button', { class: 'btn btn-ghost jam-small', type: 'button', onclick: () => shareCode(code) }, icon('share', 17), TEXTS.share) : null));
}

function memberRow(member, jam, index) {
  const tags = [member.id === jam.host ? TEXTS.host : null, member.id === jam.you ? TEXTS.you : null].filter(Boolean);
  return h('li', { class: `jam-member ${member.id === jam.you ? 'is-you' : ''}`, style: `--i:${index}` },
    h('span', { class: `jam-avatar ${member.id === jam.host ? 'is-host' : ''}`, 'aria-hidden': 'true' }, (member.name.trim()[0] ?? '?').toUpperCase()),
    h('span', { class: 'jam-member-name' }, member.name),
    tags.length ? h('span', { class: 'jam-member-tag' }, tags.join(' · ')) : null);
}

function controlBlock(jam, flipped) {
  if (!jam.isHost) return h('p', { class: 'sheet-message jam-note jam-step' }, jam.open ? TEXTS.everyone : TEXTS.hostOnly);
  const knob = h('span', { class: `switch ${jam.open ? 'is-on' : ''} ${flipped ? 'is-flipped' : ''}` });
  return h('div', { class: 'jam-step' },
    h('button', { type: 'button', class: 'jam-switch pressable', role: 'switch', 'aria-checked': String(jam.open), onclick: () => setJamOpen(!jam.open) },
      h('span', { class: 'jam-switch-label' }, TEXTS.open), knob),
    h('p', { class: 'sheet-message jam-note' }, TEXTS.openHint));
}

function room(jam, flipped) {
  return [
    codeCard(jam.code),
    jam.notice ? errorBanner(NOTICES[jam.notice] ?? NOTICES.failed) : null,
    h('p', { class: 'sheet-label jam-members-head jam-step' }, `${TEXTS.members} (${jam.members.length})`),
    h('ul', { class: 'jam-members' }, jam.members.map((member, index) => memberRow(member, jam, index))),
    controlBlock(jam, flipped),
    h('button', { class: 'btn jam-leave jam-step', type: 'button', onclick: () => leaveJam() }, icon('logout', 18), TEXTS.leave),
  ];
}

function waiting() {
  return [h('p', { class: 'jam-wait', role: 'status' }, h('span', { class: 'jam-spinner', 'aria-hidden': 'true' }), h('span', {}, TEXTS.connecting))];
}

function signatureOf(jam) {
  if (jam.status === JAM_ON) return `on|${jam.code}|${jam.host}|${jam.open}|${jam.notice}|${jam.members.map((member) => `${member.id}:${member.name}`).join(',')}`;
  return `${jam.status}|${jam.error}`;
}

function render(ctx, jam) {
  if (!current) return;
  const signature = signatureOf(jam);
  if (signature === current.signature) return;
  const wasOn = current.signature?.startsWith('on|');
  current.signature = signature;
  current.dot.classList.toggle('is-on', jam.status === JAM_ON);
  current.dot.classList.toggle('is-busy', jam.status === JAM_CONNECTING);
  const flipped = wasOn && jam.status === JAM_ON && current.open !== jam.open;
  current.open = jam.open;
  const content = jam.status === JAM_ON ? room(jam, flipped) : jam.status === JAM_CONNECTING ? waiting() : lobby(ctx, jam.error);
  current.body.classList.toggle('is-calm', wasOn && jam.status === JAM_ON);
  current.body.replaceChildren(...content.filter(Boolean));
  if (!wasOn && jam.status === JAM_ON) hapticSuccess();
}

function bind(ctx) {
  const player = ctx.player;
  bindJam({
    player,
    getFx: () => player.fx,
    setFx: ctx.setFx ?? ((partial) => player.setSettings({ ...player.fx, ...partial })),
    onPlay: ctx.playLocal ?? ((track) => {
      if (ctx.state) ctx.state.source = TEXTS.title;
      return player.playQueue([track], 0, TEXTS.title);
    }),
  });
}

// Feuille du Jam : créer, rejoindre par code, participants et sortie. `ctx` : { player, state, setFx?, playLocal? }.
export function openJam(ctx) {
  bind(ctx);
  if (current) return current.sheet;
  const dot = h('span', { class: 'jam-dot', 'aria-hidden': 'true' });
  const body = h('div', { class: 'jam-body' });
  const content = h('div', { class: 'jam-sheet-inner' },
    h('div', { class: 'jam-head' }, icon('headphones', 20), h('h2', { class: 'jam-title' }, TEXTS.title), dot),
    body);
  let stop = () => {};
  const sheet = openSheet(null, content, { className: 'jam-panel', onClose: () => {
    stop();
    current = null;
  } });
  current = { sheet, body, dot, signature: null };
  stop = onJam((jam) => render(ctx, jam));
  return sheet;
}

// Pour marquer un bouton « Jam » actif : appelle `listener(actif)` à chaque changement.
export function watchJamActive(listener) {
  let last = null;
  return onJam((jam) => {
    const active = jam.status !== 'idle';
    if (active === last) return;
    last = active;
    listener(active);
  });
}
