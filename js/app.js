import { init } from './store.js';
import { el, mountToasts, toast } from './dom.js';
import { mount } from './ui.js';
import { mountDropTarget } from './flows.js';

function fatal(title, detail) {
  const main = document.getElementById('main');
  main.textContent = '';
  main.append(el('div', { class: 'fatal' },
    el('h1', {}, title),
    el('p', {}, detail),
    el('p', { class: 'hint' }, 'Provenance keeps your library in this browser. If you are in a private window, or storage is blocked, open the site normally and try again.')));
}

async function boot() {
  mountToasts();

  window.addEventListener('unhandledrejection', (e) => {
    const msg = e.reason && e.reason.message ? e.reason.message : 'Something went wrong.';
    console.error(e.reason);
    toast(msg, 'error', 7000);
  });

  if (!('indexedDB' in window)) {
    fatal('This browser cannot store your library', 'Provenance saves everything in IndexedDB, and this browser does not offer it.');
    return;
  }

  try {
    await init();
  } catch (e) {
    fatal('The library could not be opened', e && e.message ? e.message : String(e));
    return;
  }

  mount();
  mountDropTarget();

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      /* offline support is a bonus, never a requirement */
    });
  }
}

boot();
