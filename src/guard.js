// Chargé avant l'app : si elle plante au démarrage, l'erreur s'affiche au lieu d'un écran noir.
function show(message) {
  if (document.getElementById('app')?.childElementCount) return;
  const box = document.createElement('pre');
  box.style.cssText = 'margin:0;padding:calc(env(safe-area-inset-top) + 24px) 20px 24px;white-space:pre-wrap;color:#ff7a59;font:13px/1.5 ui-monospace,monospace;';
  box.textContent = `SpotiRust n’a pas pu démarrer.\n\n${message}`;
  document.body.append(box);
}
window.addEventListener('error', (event) => show(`${event.message}\n${event.filename ?? ''}:${event.lineno ?? ''}`));
window.addEventListener('unhandledrejection', (event) => show(String(event.reason?.stack ?? event.reason)));
