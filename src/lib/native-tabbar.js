import { Capacitor, registerPlugin } from '@capacitor/core';

const TabBar = registerPlugin('TabBar');
const SYMBOLS = {
  home: ['house', 'house.fill'],
  search: ['magnifyingglass', 'magnifyingglass'],
  library: ['books.vertical', 'books.vertical.fill'],
  fx: ['slider.horizontal.3', 'slider.horizontal.3'],
};
// Tout ce qui monte du bas ou couvre l'écran : la barre native passerait par-dessus.
const COVERING = 'body > .action-sheet, body > [aria-modal="true"]:not(.np), .np.is-open, #boot';

export const hasNativeTabBar = Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('TabBar');

// La valeur visée est posée en ligne par applyTheme ; la valeur calculée, elle, est en pleine transition (@property).
function accent() {
  const value = document.documentElement.style.getPropertyValue('--accent').trim() || getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  const rgb = value.match(/\d+/g);
  if (value.startsWith('#') || !rgb || rgb.length < 3) return value;
  return `#${rgb.slice(0, 3).map((part) => Number(part).toString(16).padStart(2, '0')).join('')}`;
}
let shownTabs = [];
let current = null;

function show(tint) {
  return TabBar.show({
    items: shownTabs.map((tab) => ({ id: tab.id, title: tab.label, symbol: SYMBOLS[tab.id]?.[0], selectedSymbol: SYMBOLS[tab.id]?.[1] })),
    selected: current,
    tint,
  });
}

export async function mountNativeTabBar(tabs, selected, onSelect) {
  if (!hasNativeTabBar) return false;
  shownTabs = tabs;
  current = selected;
  let tint = accent();
  try {
    const { height } = await show(tint);
    if (height > 0) document.documentElement.style.setProperty('--tabbar-h', `${Math.round(height)}px`);
  } catch (error) {
    console.warn('Barre d’onglets native indisponible', error);
    return false;
  }
  document.body.classList.add('has-native-tabbar');
  TabBar.addListener('select', ({ id }) => onSelect(id));
  // L'accent suit le thème, et la pochette quand l'option est active.
  new MutationObserver(() => {
    const next = accent();
    if (next === tint) return;
    tint = next;
    show(tint).catch((error) => console.warn('Barre d’onglets : couleur refusée', error));
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
  let covered = null;
  const sync = () => {
    const now = Boolean(document.querySelector(COVERING));
    if (now === covered) return;
    covered = now;
    TabBar.setHidden({ hidden: now }).catch((error) => console.warn('Barre d’onglets : masquage refusé', error));
  };
  new MutationObserver(sync).observe(document.body, { childList: true, subtree: false, attributes: true, attributeFilter: ['class'] });
  new MutationObserver(sync).observe(document.querySelector('.np') ?? document.body, { attributes: true, attributeFilter: ['class'] });
  sync();
  return true;
}

export function selectNativeTab(id) {
  current = id;
  if (hasNativeTabBar) TabBar.select({ id }).catch((error) => console.warn('Barre d’onglets : sélection refusée', error));
}
