// Small DOM kit: element builder, icons, modals, toasts, formatters.

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k === 'html') node.innerHTML = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, v);
  }
  for (const c of children.flat(4)) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

const ICONS = {
  book: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20M4 19.5V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  plus: 'M12 5v14M5 12h14',
  upload: 'M12 16V4m0 0L7 9m5-5 5 5M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2',
  download: 'M12 4v12m0 0 5-5m-5 5-5-5M4 18v1a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-1',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm9 16-5.2-5.2',
  trash: 'M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m-8 0 1 12a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1l1-12',
  edit: 'M4 20h4l10-10a2.8 2.8 0 0 0-4-4L4 16z',
  link: 'M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1m-1 8a5 5 0 0 1-7 0l-2-2a5 5 0 0 1 7-7l1 1',
  file: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zm0 0v5h5',
  check: 'M20 6 9 17l-5-5',
  x: 'M18 6 6 18M6 6l12 12',
  chevronDown: 'm6 9 6 6 6-6',
  chevronRight: 'm9 6 6 6-6 6',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2 2 2 0 1 1-4 0 1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 15a2 2 0 1 1 0-4 1.7 1.7 0 0 0 1.2-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 4.6a2 2 0 1 1 4 0 1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.7 1.7 0 0 0 21 11a2 2 0 1 1 0 4z',
  printer: 'M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2M6 14h12v7H6z',
  refresh: 'M21 12a9 9 0 1 1-3-6.7M21 4v5h-5',
  alert: 'M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  filter: 'M3 5h18l-7 8v6l-4 2v-8z',
  copy: 'M9 9V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-4M5 9h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  arrowLeft: 'M19 12H5m0 0 6-6m-6 6 6 6',
  arrowUp: 'M12 19V5m0 0-6 6m6-6 6 6',
  arrowDown: 'M12 5v14m0 0 6-6m-6 6-6-6',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zm0-13v5l3 2',
  menu: 'M4 6h16M4 12h16M4 18h16',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
  quote: 'M7 7h4v6a4 4 0 0 1-4 4m10-10h4v6a4 4 0 0 1-4 4',
  dot: 'M12 12h.01',
};

export function icon(name, size = 18, cls = '') {
  const d = ICONS[name] || ICONS.dot;
  const wrap = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  wrap.setAttribute('viewBox', '0 0 24 24');
  wrap.setAttribute('width', size);
  wrap.setAttribute('height', size);
  wrap.setAttribute('fill', 'none');
  wrap.setAttribute('stroke', 'currentColor');
  wrap.setAttribute('stroke-width', '1.7');
  wrap.setAttribute('stroke-linecap', 'round');
  wrap.setAttribute('stroke-linejoin', 'round');
  wrap.setAttribute('aria-hidden', 'true');
  if (cls) wrap.setAttribute('class', cls);
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d);
  wrap.append(path);
  return wrap;
}

export function btn(label, { kind = 'ghost', iconName = null, onClick, title, cls = '', disabled = false } = {}) {
  const b = el('button', { class: 'btn btn-' + kind + (cls ? ' ' + cls : ''), type: 'button', title: title || label, onclick: onClick, disabled });
  if (iconName) b.append(icon(iconName, 16));
  if (label) b.append(el('span', {}, label));
  return b;
}

export function iconBtn(name, { onClick, title, cls = '', label = null } = {}) {
  return el('button', {
    class: 'icon-btn ' + cls, type: 'button', title: title || label, 'aria-label': title || label, onclick: onClick,
  }, icon(name, 18));
}

export function chip(text, cls = '') {
  return el('span', { class: 'chip ' + cls }, text);
}

// ---------------------------------------------------------------- formatters

export function fmtBytes(n) {
  if (!n) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return (v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)) + ' ' + units[i];
}

export function fmtDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function fmtDateTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function pct(x, digits = 1) {
  return (Number(x) * 100).toFixed(digits) + '%';
}

export function plural(n, one, many) {
  return n + ' ' + (n === 1 ? one : (many || one + 's'));
}

export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// ---------------------------------------------------------------- modals

let openCount = 0;

export function modal({ title, body, actions = [], size = 'md', onClose = null, dismissable = true }) {
  const root = document.getElementById('modal-root');
  const overlay = el('div', { class: 'overlay' });
  const card = el('div', { class: 'modal modal-' + size, role: 'dialog', 'aria-modal': 'true' });

  const close = () => {
    if (!overlay.isConnected) return;
    overlay.classList.add('closing');
    setTimeout(() => overlay.remove(), 120);
    document.removeEventListener('keydown', onKey);
    openCount = Math.max(0, openCount - 1);
    document.body.classList.toggle('has-modal', openCount > 0);
    if (onClose) onClose();
  };
  const onKey = (e) => {
    if (e.key === 'Escape' && dismissable) { e.stopPropagation(); close(); }
  };

  const header = el('div', { class: 'modal-head' },
    el('h2', { class: 'modal-title' }, title || ''),
    dismissable ? iconBtn('x', { title: 'Close', onClick: close }) : null);
  const bodyEl = el('div', { class: 'modal-body' }, body);
  const foot = actions.length ? el('div', { class: 'modal-foot' }, actions) : null;

  card.append(header, bodyEl);
  if (foot) card.append(foot);
  overlay.append(card);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay && dismissable) close(); });
  document.addEventListener('keydown', onKey);
  root.append(overlay);
  openCount++;
  document.body.classList.add('has-modal');
  const first = card.querySelector('input, textarea, select, button.btn-primary');
  if (first) setTimeout(() => first.focus(), 30);
  return { close, card, body: bodyEl };
}

export function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; m.close(); resolve(v); };
    const m = modal({
      title,
      size: 'sm',
      body: el('p', { class: 'modal-text' }, message),
      actions: [
        btn('Cancel', { onClick: () => finish(false) }),
        btn(confirmLabel, { kind: danger ? 'danger' : 'primary', onClick: () => finish(true) }),
      ],
      onClose: () => { if (!done) { done = true; resolve(false); } },
    });
  });
}

export function promptDialog({ title, label, value = '', placeholder = '', confirmLabel = 'Save', hint = '' }) {
  return new Promise((resolve) => {
    let done = false;
    const input = el('input', { class: 'input', type: 'text', value, placeholder });
    const finish = (v) => { if (done) return; done = true; m.close(); resolve(v); };
    const submit = () => finish(input.value.trim() || null);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    const m = modal({
      title,
      size: 'sm',
      body: el('div', { class: 'form' },
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, label), input),
        hint ? el('p', { class: 'hint' }, hint) : null),
      actions: [btn('Cancel', { onClick: () => finish(null) }), btn(confirmLabel, { kind: 'primary', onClick: submit })],
      onClose: () => { if (!done) { done = true; resolve(null); } },
    });
  });
}

// ---------------------------------------------------------------- toasts

export function mountToasts() {
  const root = document.getElementById('toasts');
  window.addEventListener('provenance:toast', (ev) => {
    const { message, kind = 'info', ms = 4200 } = ev.detail || {};
    const node = el('div', { class: 'toast toast-' + kind },
      el('span', { class: 'toast-icon' }, icon(kind === 'error' ? 'alert' : kind === 'success' ? 'check' : 'dot', 16)),
      el('span', { class: 'toast-text' }, message));
    root.append(node);
    requestAnimationFrame(() => node.classList.add('in'));
    const kill = () => {
      node.classList.remove('in');
      setTimeout(() => node.remove(), 200);
    };
    node.addEventListener('click', kill);
    setTimeout(kill, ms);
  });
}

export function toast(message, kind = 'info', ms = 4200) {
  window.dispatchEvent(new CustomEvent('provenance:toast', { detail: { message, kind, ms } }));
}

export async function copyText(text, label = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast(label, 'success', 1800);
  } catch {
    toast('Could not copy to the clipboard. Select the text and copy it by hand.', 'error');
  }
}

// ---------------------------------------------------------------- app events

export const bus = new EventTarget();

// Ask the shell to re-render after a change made outside it.
export function emitApp(reason = 'all') {
  bus.dispatchEvent(new CustomEvent('render', { detail: reason }));
}
