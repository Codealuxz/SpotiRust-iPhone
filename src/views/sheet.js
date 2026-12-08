import { h, icon, cover } from '../ui.js';

// Feuilles du bas d'écran : menus à sous-menus (le menu contextuel du bureau) et petites fenêtres de saisie.
export function openSheet(title, content, { onClose, className = '' } = {}) {
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    root.classList.remove('is-open');
    panel.addEventListener('transitionend', () => root.remove(), { once: true });
    onClose?.();
  };
  const panel = h('div', { class: `action-panel sheet-panel ${className}`, role: 'dialog', 'aria-label': title },
    h('div', { class: 'grip' }),
    title ? h('p', { class: 'action-title' }, title) : null,
    content);
  const root = h('div', { class: 'action-sheet' }, h('div', { class: 'action-backdrop', onclick: close }), panel);
  document.body.append(root);
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('is-open')));
  return { close, panel };
}

function itemNode(item, index, done) {
  if (item.heading) return h('p', { class: 'sheet-heading' }, item.heading);
  const art = item.thumb ? cover(item.thumb, { size: 26, className: 'sheet-thumb' }) : icon(item.icon ?? 'more', 20);
  return h('button', {
    class: `action-item pressable ${item.checked ? 'is-checked' : ''}`,
    style: `--i:${index}`,
    disabled: Boolean(item.disabled),
    onclick: () => done(item),
  },
  h('span', { class: 'action-icon' }, art),
  h('span', { class: 'action-label' }, item.label),
  item.children ? h('span', { class: 'sheet-chevron' }, icon('chevron', 16)) : item.checked ? h('span', { class: 'sheet-chevron' }, icon('check', 16)) : null);
}

// `items` : { label, icon, run, children (liste ou fonction asynchrone), disabled, checked, heading, thumb }.
export function menu(title, items, options = {}) {
  const list = h('div', { class: 'sheet-list' });
  const sheet = openSheet(title, list, options);
  const choose = (item) => {
    sheet.close();
    if (item.children) {
      const children = typeof item.children === 'function' ? item.children() : item.children;
      Promise.resolve(children).then((entries) => menu(item.label, entries), (error) => menu(item.label, [{ label: error.message, icon: 'alert', disabled: true }]));
      return;
    }
    item.run?.();
  };
  list.append(...items.filter(Boolean).map((item, index) => itemNode(item, index, choose)));
  return sheet;
}

// Petite fenêtre de saisie ; résout avec les valeurs, ou null si elle est fermée sans valider.
export function promptSheet({ title, message, fields = [], confirmLabel = 'Valider', extra = null }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const inputs = fields.map((field) => {
      const attrs = { class: 'field-input', name: field.name, placeholder: field.placeholder ?? '', maxLength: field.maxLength ?? 300, autocomplete: 'off', spellcheck: false };
      let input;
      if (field.options) {
        input = h('select', { class: 'field-input sheet-select', name: field.name }, field.options.map((option) => h('option', { value: String(option.value), selected: String(option.value) === String(field.value ?? '') }, option.label)));
      } else {
        input = field.multiline ? h('textarea', { ...attrs, class: 'field-input field-area', rows: 3 }) : h('input', { ...attrs, type: 'text', inputMode: field.inputMode ?? 'text' });
        input.value = field.value ?? '';
      }
      return { field, input, node: h('label', { class: 'sheet-field' }, h('span', { class: 'sheet-label' }, field.label), input) };
    });
    const error = h('p', { class: 'sheet-error', role: 'alert', hidden: true });
    const confirm = h('button', { class: 'btn', type: 'submit' }, confirmLabel);
    const form = h('form', { class: 'sheet-form', onsubmit: (event) => {
      event.preventDefault();
      const values = Object.fromEntries(inputs.map(({ field, input }) => [field.name, input.value.trim()]));
      const missing = inputs.find(({ field }) => field.required && !values[field.name]);
      if (missing) {
        error.textContent = `${missing.field.label} : à remplir`;
        error.hidden = false;
        missing.input.focus();
        return;
      }
      finish(values);
      sheet.close();
    } },
    message ? h('p', { class: 'sheet-message' }, message) : null,
    inputs.map((entry) => entry.node),
    extra,
    error,
    confirm);
    const sheet = openSheet(title, form, { onClose: () => finish(null) });
  });
}

export async function confirmSheet({ title, message, confirmLabel }) {
  return Boolean(await promptSheet({ title, message, confirmLabel }));
}
