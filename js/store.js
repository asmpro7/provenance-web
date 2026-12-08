// The app's state and every write path. Views read `state` and call actions
// here; nothing else touches IndexedDB directly.

import { db, STORES } from './db.js';
import { resolveCfg, DEFAULTS, PRESETS } from './engine.js';
import { extractFile } from './pdftext.js';

export function uid(prefix) {
  const rand = (globalThis.crypto && crypto.randomUUID)
    ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
    : Math.random().toString(36).slice(2, 14);
  return prefix + '_' + rand;
}

export const state = {
  ready: false,
  items: [],
  collections: [],
  files: [],
  checks: [],
  cfg: resolveCfg(DEFAULTS),
  view: { name: 'library', collectionId: null, itemId: null, checkId: null },
  query: '',
  sort: { key: 'addedAt', dir: 'desc' },
  selection: new Set(),
  detailOpen: false,
  storage: null,
};

const listeners = new Set();

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function emit(reason) {
  for (const fn of listeners) {
    try { fn(reason); } catch (e) { console.error(e); }
  }
}

export function toast(message, kind = 'info', ms = 4200) {
  const ev = new CustomEvent('provenance:toast', { detail: { message, kind, ms } });
  window.dispatchEvent(ev);
}

// ---------------------------------------------------------------- items

export function newItem(patch) {
  const now = Date.now();
  return {
    id: uid('itm'),
    type: 'journalArticle',
    title: '',
    authors: [],
    year: '',
    date: '',
    publication: '',
    volume: '',
    issue: '',
    pages: '',
    publisher: '',
    doi: '',
    url: '',
    abstract: '',
    tags: [],
    collections: [],
    notes: '',
    addedAt: now,
    modifiedAt: now,
    ...patch,
  };
}

export function creatorLabel(item, max = 3) {
  const names = (item.authors || []).map((a) => a.last || a.first || '').filter(Boolean);
  if (!names.length) return '';
  if (names.length <= max) return names.join(', ');
  return names.slice(0, max).join(', ') + ' et al.';
}

export function normKey(s) {
  return String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function fullCreators(item) {
  return (item.authors || []).map((a) => [a.first, a.last].filter(Boolean).join(' ')).filter(Boolean);
}

export async function addItem(patch) {
  const item = newItem(patch);
  await db.put(STORES.items, item);
  state.items.push(item);
  emit('items');
  return item;
}

export async function addItems(list) {
  const items = list.map((p) => newItem(p));
  await db.putMany(STORES.items, items);
  state.items.push(...items);
  emit('items');
  return items;
}

export async function updateItem(id, patch, opts = {}) {
  const item = state.items.find((i) => i.id === id);
  if (!item) return null;
  Object.assign(item, patch, { modifiedAt: Date.now() });
  await db.put(STORES.items, item);
  if (!opts.silent) emit('items');
  return item;
}

export async function deleteItems(ids) {
  for (const id of ids) {
    await db.deleteItem(id);
    const idx = state.items.findIndex((i) => i.id === id);
    if (idx >= 0) state.items.splice(idx, 1);
    state.files = state.files.filter((f) => f.itemId !== id);
    state.selection.delete(id);
    if (state.view.itemId === id) { state.view.itemId = null; state.detailOpen = false; }
  }
  emit('items');
}

// ---------------------------------------------------------------- attachments

export async function addAttachment(itemId, file, opts = {}) {
  const id = uid('fil');
  const meta = {
    id,
    itemId,
    name: file.name || 'attachment.pdf',
    mime: file.type || 'application/octet-stream',
    size: file.size || 0,
    addedAt: Date.now(),
    chars: 0,
  };
  await db.put(STORES.blobs, { id, blob: file });
  await db.put(STORES.files, meta);
  state.files.push(meta);
  const item = state.items.find((i) => i.id === itemId);
  if (item) { item.modifiedAt = Date.now(); await db.put(STORES.items, item); }
  emit('files');
  if (opts.extract !== false) {
    // Extract in the background so the check is fast the first time and the
    // file shows its size straight away.
    ensureText(id).then((t) => {
      if (t) emit('files');
    }).catch(() => { /* extraction is retried by the checker if it matters */ });
  }
  return meta;
}

export async function removeAttachment(fileId) {
  await db.del(STORES.blobs, fileId);
  await db.del(STORES.files, fileId);
  await db.del(STORES.texts, fileId);
  const idx = state.files.findIndex((f) => f.id === fileId);
  if (idx >= 0) state.files.splice(idx, 1);
  emit('files');
}

export function filesFor(itemId) {
  return state.files.filter((f) => f.itemId === itemId);
}

export async function getBlob(fileId) {
  const rec = await db.get(STORES.blobs, fileId);
  return rec ? rec.blob : null;
}

const textPromises = new Map();

export function ensureText(fileId) {
  if (textPromises.has(fileId)) return textPromises.get(fileId);
  const p = (async () => {
    const cached = await db.get(STORES.texts, fileId);
    if (cached && cached.pages && cached.pages.length) return cached;
    const meta = await db.get(STORES.files, fileId);
    const blob = await getBlob(fileId);
    if (!meta || !blob) throw new Error('That attachment is missing from this browser. Re-upload it.');
    const file = new File([blob], meta.name, { type: meta.mime });
    const out = await extractFile(file);
    const rec = { fileId, pages: out.pages, chars: out.text.length, extractedAt: Date.now() };
    await db.put(STORES.texts, rec);
    meta.chars = rec.chars;
    await db.put(STORES.files, meta);
    return rec;
  })();
  textPromises.set(fileId, p);
  p.catch(() => textPromises.delete(fileId));
  return p;
}

// Cache text we already extracted during an upload so the first check is fast.
export async function putTextCache(fileId, pages) {
  const chars = pages.join('\n\n').length;
  await db.put(STORES.texts, { fileId, pages, chars, extractedAt: Date.now() });
  const meta = state.files.find((f) => f.id === fileId);
  if (meta) { meta.chars = chars; await db.put(STORES.files, meta); }
  emit('files');
}

// ---------------------------------------------------------------- collections

export async function createCollection(name) {
  const clean = String(name || '').trim();
  if (!clean) throw new Error('Give the collection a name.');
  if (state.collections.some((c) => c.name.toLowerCase() === clean.toLowerCase())) {
    throw new Error('There is already a collection called "' + clean + '".');
  }
  const col = { id: uid('col'), name: clean, createdAt: Date.now() };
  await db.put(STORES.collections, col);
  state.collections.push(col);
  state.collections.sort((a, b) => a.name.localeCompare(b.name));
  emit('collections');
  return col;
}

export async function renameCollection(id, name) {
  const col = state.collections.find((c) => c.id === id);
  if (!col) return;
  const clean = String(name || '').trim();
  if (!clean) throw new Error('Give the collection a name.');
  col.name = clean;
  await db.put(STORES.collections, col);
  state.collections.sort((a, b) => a.name.localeCompare(b.name));
  emit('collections');
}

export async function deleteCollection(id) {
  const affected = state.items.filter((i) => (i.collections || []).includes(id));
  for (const item of affected) {
    item.collections = item.collections.filter((c) => c !== id);
    await db.put(STORES.items, item);
  }
  await db.del(STORES.collections, id);
  state.collections = state.collections.filter((c) => c.id !== id);
  if (state.view.collectionId === id) state.view = { ...state.view, collectionId: null };
  emit('collections');
}

export async function addItemsToCollection(itemIds, collectionId) {
  for (const id of itemIds) {
    const item = state.items.find((i) => i.id === id);
    if (!item) continue;
    item.collections = item.collections || [];
    if (!item.collections.includes(collectionId)) item.collections.push(collectionId);
    item.modifiedAt = Date.now();
    await db.put(STORES.items, item);
  }
  emit('items');
}

export async function removeItemsFromCollection(itemIds, collectionId) {
  for (const id of itemIds) {
    const item = state.items.find((i) => i.id === id);
    if (!item) continue;
    item.collections = (item.collections || []).filter((c) => c !== collectionId);
    item.modifiedAt = Date.now();
    await db.put(STORES.items, item);
  }
  emit('items');
}

// ---------------------------------------------------------------- settings

export async function saveCfg(patch) {
  state.cfg = resolveCfg({ ...state.cfg, ...patch });
  await db.put(STORES.settings, { key: 'cfg', value: state.cfg });
  emit('cfg');
  return state.cfg;
}

export async function applyPreset(name) {
  const base = resolveCfg(DEFAULTS);
  const merged = resolveCfg({ ...base, ...(PRESETS[name] || {}) });
  await db.put(STORES.settings, { key: 'cfg', value: merged });
  await db.put(STORES.settings, { key: 'preset', value: name });
  state.cfg = merged;
  emit('cfg');
  return merged;
}

export async function resetCfg() {
  const cfg = resolveCfg(DEFAULTS);
  await db.put(STORES.settings, { key: 'cfg', value: cfg });
  await db.put(STORES.settings, { key: 'preset', value: 'normal' });
  state.cfg = cfg;
  emit('cfg');
  return cfg;
}

// ---------------------------------------------------------------- checks

export async function saveCheck(record) {
  await db.put(STORES.checks, record);
  state.checks.unshift(record);
  if (state.checks.length > 200) {
    const drop = state.checks.splice(200);
    for (const d of drop) await db.del(STORES.checks, d.id);
  }
  emit('checks');
  return record;
}

export function lastCheckFor(itemId) {
  return state.checks.find((c) => c.itemId === itemId) || null;
}

// ---------------------------------------------------------------- queries

export function itemsInCollection(collectionId) {
  if (!collectionId) return state.items;
  return state.items.filter((i) => (i.collections || []).includes(collectionId));
}

export function visibleItems() {
  let list = itemsInCollection(state.view.collectionId);
  const q = state.query.trim().toLowerCase();
  if (q) {
    const terms = q.split(/\s+/).filter(Boolean);
    list = list.filter((it) => {
      const hay = [
        it.title, it.publication, it.doi, it.abstract, it.year,
        (it.tags || []).join(' '),
        (it.authors || []).map((a) => a.first + ' ' + a.last).join(' '),
      ].join(' ').toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }
  const { key, dir } = state.sort;
  const sign = dir === 'asc' ? 1 : -1;
  const val = (it) => {
    switch (key) {
      case 'title': return (it.title || '').toLowerCase();
      case 'year': return it.year || '';
      case 'author': return ((it.authors && it.authors[0] && it.authors[0].last) || '').toLowerCase();
      case 'publication': return (it.publication || '').toLowerCase();
      case 'addedAt': return it.addedAt || 0;
      default: return it.addedAt || 0;
    }
  };
  list = list.slice().sort((a, b) => {
    const va = val(a);
    const vb = val(b);
    if (va < vb) return -1 * sign;
    if (va > vb) return 1 * sign;
    return 0;
  });
  return list;
}

export function itemById(id) {
  return state.items.find((i) => i.id === id) || null;
}

export function collectionById(id) {
  return state.collections.find((c) => c.id === id) || null;
}

export function allTags() {
  const set = new Map();
  for (const it of state.items) {
    for (const t of it.tags || []) set.set(t, (set.get(t) || 0) + 1);
  }
  return [...set.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

// ---------------------------------------------------------------- startup

export async function init() {
  const [items, collections, files, checks, settings] = await Promise.all([
    db.getAll(STORES.items),
    db.getAll(STORES.collections),
    db.getAll(STORES.files),
    db.getAll(STORES.checks),
    db.getAll(STORES.settings),
  ]);
  state.items = items || [];
  state.collections = (collections || []).sort((a, b) => a.name.localeCompare(b.name));
  state.files = files || [];
  state.checks = (checks || []).sort((a, b) => b.at - a.at);
  const cfgRec = (settings || []).find((s) => s.key === 'cfg');
  state.cfg = resolveCfg(cfgRec ? cfgRec.value : DEFAULTS);
  state.ready = true;
  refreshStorage();
  emit('ready');
}

export async function eraseEverything() {
  await db.clearAll();
  state.items = [];
  state.collections = [];
  state.files = [];
  state.checks = [];
  state.selection.clear();
  state.view = { name: 'library', collectionId: null, itemId: null };
  emit('items');
  emit('collections');
  emit('checks');
  refreshStorage();
}

export async function refreshStorage() {
  state.storage = await db.estimate();
  emit('storage');
}
