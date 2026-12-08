// The app shell: header, sidebar, library table, checks list, view dispatch.

import * as S from './store.js';
import {
  el, icon, btn, iconBtn, chip, modal, confirmDialog, promptDialog,
  fmtBytes, fmtDate, plural, toast, bus, downloadBlob,
} from './dom.js';
import { openDetail, closeDetail, getDetailEl } from './detail.js';
import {
  openAddDialog, openImportDialog, openExportDialog, openSettings,
  handleUpload, newCollectionFlow,
} from './flows.js';
import { openCheckDialog } from './checkflow.js';
import { renderReport } from './report.js';

let shell = null;

export function mount() {
  shell = {
    sidebar: document.getElementById('sidebar'),
    main: document.getElementById('main'),
    search: document.getElementById('search'),
    topbar: document.getElementById('topbar'),
  };

  shell.search.addEventListener('input', () => {
    S.state.query = shell.search.value;
    renderView();
  });
  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      shell.search.focus();
      shell.search.select();
    } else if (e.key === '/' && !typing) {
      e.preventDefault();
      shell.search.focus();
    }
  });

  bus.addEventListener('render', () => { renderSidebar(); renderView(); });
  S.subscribe((reason) => {
    if (reason === 'ready') return;
    if (reason === 'storage') { renderStorage(); return; }
    renderSidebar();
    renderView();
  });
  window.addEventListener('provenance:changed', () => { renderSidebar(); renderView(); });

  const menuBtn = document.getElementById('btn-menu');
  menuBtn.addEventListener('click', () => toggleSidebar());

  document.getElementById('btn-add').addEventListener('click', () => openAddDialog());
  document.getElementById('btn-check').addEventListener('click', () => openCheckDialog());
  document.getElementById('btn-import').addEventListener('click', () => openImportDialog());
  document.getElementById('btn-export').addEventListener('click', () => openExportDialog());
  document.getElementById('btn-settings').addEventListener('click', () => openSettings());

  renderAll();
}

function toggleSidebar(force) {
  const side = shell.sidebar;
  const open = force === undefined ? !side.classList.contains('open') : force;
  side.classList.toggle('open', open);
  document.getElementById('btn-menu').setAttribute('aria-expanded', String(open));
  let scrim = document.querySelector('.side-scrim');
  if (open && !scrim) {
    scrim = el('div', { class: 'side-scrim', onclick: () => toggleSidebar(false) });
    document.body.append(scrim);
  } else if (!open && scrim) {
    scrim.remove();
  }
}

export function renderAll() {
  renderSidebar();
  renderView();
}

export function renderSidebar() {
  if (!shell) return;
  const side = shell.sidebar;
  const scroll = side.scrollTop;
  side.textContent = '';

  const nav = el('nav', { class: 'side-nav' });
  nav.append(navItem('book', 'All items', S.state.items.length, !S.state.view.collectionId && S.state.view.name === 'library', () => {
    S.state.view = { name: 'library', collectionId: null };
    S.state.selection.clear();
    closeDetail();
    toggleSidebar(false);
    renderAll();
  }));
  nav.append(navItem('clock', 'Checks', S.state.checks.length, S.state.view.name === 'checks', () => {
    S.state.view = { name: 'checks' };
    closeDetail();
    toggleSidebar(false);
    renderAll();
  }));

  const head = el('div', { class: 'side-head' },
    el('span', {}, 'Collections'),
    iconBtn('plus', { title: 'New collection', cls: 'sm', onClick: async () => {
      const name = await promptDialog({ title: 'New collection', label: 'Name', placeholder: 'e.g. Thesis sources', confirmLabel: 'Create' });
      if (!name) return;
      try {
        await newCollectionFlow(name);
        renderAll();
      } catch (e) { toast(e.message, 'error'); }
    } }));

  const list = el('div', { class: 'side-collections' });
  if (!S.state.collections.length) {
    list.append(el('p', { class: 'side-empty' }, 'Collections group your papers. Make one for each project.'));
  }
  for (const col of S.state.collections) {
    const count = S.state.items.filter((i) => (i.collections || []).includes(col.id)).length;
    const active = S.state.view.collectionId === col.id && S.state.view.name === 'library';
    const row = el('div', { class: 'side-collection' + (active ? ' active' : '') },
      el('button', { class: 'side-collection-main', type: 'button', onclick: () => {
        S.state.view = { name: 'library', collectionId: col.id };
        S.state.selection.clear();
        closeDetail();
        renderAll();
      } },
      icon('folder', 16),
      el('span', { class: 'side-collection-name' }, col.name),
      el('span', { class: 'side-count' }, String(count))),
      el('span', { class: 'side-collection-actions' },
        iconBtn('edit', { title: 'Rename collection', cls: 'sm', onClick: async (e) => {
          e.stopPropagation();
          const name = await promptDialog({ title: 'Rename collection', label: 'Name', value: col.name });
          if (!name) return;
          try { await S.renameCollection(col.id, name); renderAll(); } catch (err) { toast(err.message, 'error'); }
        } }),
        iconBtn('trash', { title: 'Delete collection', cls: 'sm', onClick: async (e) => {
          e.stopPropagation();
          const ok = await confirmDialog({
            title: 'Delete collection',
            message: 'Delete "' + col.name + '"? The ' + plural(count, 'paper') + ' inside stay in your library.',
            confirmLabel: 'Delete collection', danger: true,
          });
          if (!ok) return;
          await S.deleteCollection(col.id);
          renderAll();
        } })));
    list.append(row);
  }

  side.append(nav, head, list, renderStorage());
  side.scrollTop = scroll;
}

function renderStorage() {
  const wrap = el('div', { class: 'side-foot' });
  const st = S.state.storage;
  const bytes = S.state.files.reduce((a, f) => a + (f.size || 0), 0);
  wrap.append(el('div', { class: 'side-foot-row' }, icon('shield', 14), el('span', {}, 'Stored in this browser')));
  wrap.append(el('div', { class: 'side-foot-sub' },
    S.state.files.length
      ? plural(S.state.files.length, 'PDF') + ', ' + fmtBytes(bytes) + (st && st.quota ? ' of ' + fmtBytes(st.quota) + ' available' : '')
      : (st && st.quota ? fmtBytes(st.quota) + ' of space available' : 'Local only, no account')));
  return wrap;
}

function navItem(iconName, label, count, active, onClick) {
  return el('button', { class: 'nav-item' + (active ? ' active' : ''), type: 'button', onclick: onClick },
    icon(iconName, 17), el('span', { class: 'nav-label' }, label), el('span', { class: 'side-count' }, String(count)));
}

// ---------------------------------------------------------------- view

export function renderView() {
  if (!shell) return;
  const main = shell.main;
  const scroll = main.scrollTop;
  main.textContent = '';
  const view = S.state.view;

  if (view.name === 'report' && view.checkId) {
    const rec = S.state.checks.find((c) => c.id === view.checkId);
    if (rec && rec.results) {
      main.append(renderReport(rec.results, rec, {
        onBack: () => { S.state.view = { name: 'checks' }; renderAll(); },
        onRerun: () => openCheckDialog(rec.itemId),
      }));
      return;
    }
    main.append(el('p', { class: 'empty-note' }, 'That report is no longer in this browser.'));
    return;
  }

  if (view.name === 'checks') {
    main.append(renderChecksView());
    return;
  }

  main.append(renderLibraryView());
  const panel = getDetailEl();
  if (view.name === 'library' && view.itemId && panel) main.append(panel);
  document.querySelector('.layout').classList.toggle('detail-open', !!(view.name === 'library' && view.itemId && panel));
  main.scrollTop = scroll;
}

function renderChecksView() {
  const wrap = el('div', { class: 'view' });
  wrap.append(el('div', { class: 'view-head' },
    el('div', {},
      el('h1', { class: 'view-title' }, 'Checks'),
      el('p', { class: 'view-sub' }, 'Every check you have run, newest first.'))));

  if (!S.state.checks.length) {
    wrap.append(emptyState({
      iconName: 'clock',
      title: 'No checks yet',
      text: 'Run a check to compare a paper or a draft against the PDFs in your library.',
      actions: [btn('Run a check', { kind: 'primary', iconName: 'shield', onClick: () => openCheckDialog() })],
    }));
    return wrap;
  }

  const list = el('div', { class: 'check-list' });
  for (const c of S.state.checks) {
    list.append(el('button', { class: 'check-row', type: 'button', onclick: () => {
      S.state.view = { name: 'report', checkId: c.id };
      renderAll();
    } },
    el('div', { class: 'check-main' },
      el('div', { class: 'check-title' }, c.itemTitle || 'Untitled paper'),
      el('div', { class: 'check-meta' }, fmtDate(c.at) + ' · ' + plural(c.compared || 0, 'source') + ' compared'
        + (c.flagged ? ' · ' + plural(c.flagged, 'flagged source') : ''))),
    el('div', { class: 'check-score ' + scoreClass(parseFloat(c.overallPct)) }, (c.overallPct || '0.0') + '%'),
    icon('chevronRight', 16)));
  }
  wrap.append(list);
  return wrap;
}

export function scoreClass(pct) {
  if (pct >= 25) return 'flag';
  if (pct >= 10) return 'watch';
  return 'ok';
}

export function emptyState({ iconName, title, text, actions = [] }) {
  return el('div', { class: 'empty' },
    el('div', { class: 'empty-icon' }, icon(iconName || 'book', 28)),
    el('h2', { class: 'empty-title' }, title),
    text ? el('p', { class: 'empty-text' }, text) : null,
    actions.length ? el('div', { class: 'empty-actions' }, actions) : null);
}

// ---------------------------------------------------------------- library

function renderLibraryView() {
  const wrap = el('div', { class: 'view' });
  const col = S.state.view.collectionId ? S.collectionById(S.state.view.collectionId) : null;
  const items = S.visibleItems();
  const total = col ? S.itemsInCollection(col.id).length : S.state.items.length;

  const head = el('div', { class: 'view-head' },
    el('div', {},
      el('h1', { class: 'view-title' }, col ? col.name : 'All items'),
      el('p', { class: 'view-sub' }, total === 0 ? 'Nothing here yet'
        : plural(total, 'item') + (S.state.query ? ' · ' + plural(items.length, 'match', 'matches') : ''))),
    el('div', { class: 'view-head-actions' },
      sortControl(),
      el('div', { class: 'segmented', role: 'group', 'aria-label': 'View' }, [])));
  wrap.append(head);

  if (!S.state.items.length) {
    wrap.append(emptyState({
      iconName: 'book',
      title: 'Your library starts here',
      text: 'Upload PDFs, add a record by DOI, or import a library you already keep in Zotero.',
      actions: [
        btn('Upload PDFs', { kind: 'primary', iconName: 'upload', onClick: () => pickFiles() }),
        btn('Add by DOI', { kind: 'secondary', iconName: 'link', onClick: () => openAddDialog({ tab: 'doi' }) }),
        btn('Import', { kind: 'ghost', iconName: 'download', onClick: () => openImportDialog() }),
      ],
    }));
    wrap.append(el('div', { class: 'hint-card' },
      el('p', {}, 'Everything stays in this browser. Export the library (with or without the PDFs) to move it to another machine or keep a backup.')));
    return wrap;
  }

  if (S.state.selection.size) wrap.append(selectionBar());

  if (!items.length) {
    wrap.append(emptyState({
      iconName: 'search',
      title: 'No matches',
      text: S.state.query ? 'Nothing in ' + (col ? '"' + col.name + '"' : 'your library') + ' matches "' + S.state.query + '".' : 'This collection is empty.',
      actions: [S.state.query
        ? btn('Clear search', { onClick: () => { shell.search.value = ''; S.state.query = ''; renderView(); } })
        : btn('Add papers', { kind: 'primary', iconName: 'plus', onClick: () => openAddDialog() })],
    }));
    return wrap;
  }

  wrap.append(itemTable(items));
  return wrap;
}

function sortControl() {
  const sel = el('select', { class: 'select select-sm', onchange: (e) => {
    const [key, dir] = e.target.value.split(':');
    S.state.sort = { key, dir };
    renderView();
  } });
  const opts = [
    ['addedAt:desc', 'Recently added'],
    ['title:asc', 'Title A-Z'],
    ['year:desc', 'Year, newest'],
    ['year:asc', 'Year, oldest'],
    ['author:asc', 'First author'],
    ['publication:asc', 'Publication'],
  ];
  for (const [v, label] of opts) {
    const o = el('option', { value: v }, label);
    if (v === S.state.sort.key + ':' + S.state.sort.dir) o.selected = true;
    sel.append(o);
  }
  return sel;
}

function selectionBar() {
  const n = S.state.selection.size;
  const ids = [...S.state.selection];
  const bar = el('div', { class: 'sel-bar' },
    el('span', { class: 'sel-count' }, plural(n, 'item') + ' selected'),
    el('div', { class: 'sel-actions' },
      collectionPicker(ids, 'Add to collection'),
      S.state.view.collectionId
        ? btn('Remove from collection', { onClick: async () => {
          await S.removeItemsFromCollection(ids, S.state.view.collectionId);
          renderView();
        } })
        : null,
      btn('Export', { iconName: 'download', onClick: () => openExportDialog({ itemIds: ids }) }),
      btn('Check', { iconName: 'shield', onClick: () => openCheckDialog(null, ids) }),
      btn('Delete', { kind: 'danger-ghost', iconName: 'trash', onClick: async () => {
        const ok = await confirmDialog({
          title: 'Delete ' + plural(n, 'item'),
          message: 'Delete ' + plural(n, 'item') + ' and the PDFs attached to them? This cannot be undone.',
          confirmLabel: 'Delete', danger: true,
        });
        if (!ok) return;
        await S.deleteItems(ids);
        S.state.selection.clear();
        toast('Deleted ' + plural(n, 'item'), 'success');
        renderAll();
      } }),
      iconBtn('x', { title: 'Clear selection', onClick: () => { S.state.selection.clear(); renderView(); } })));
  return bar;
}

function collectionPicker(ids, label) {
  if (!S.state.collections.length) {
    return btn(label, { iconName: 'folder', onClick: async () => {
      const name = await promptDialog({ title: 'New collection', label: 'Name', placeholder: 'e.g. Thesis sources', confirmLabel: 'Create' });
      if (!name) return;
      try {
        const col = await newCollectionFlow(name);
        await S.addItemsToCollection(ids, col.id);
        toast('Added ' + plural(ids.length, 'item') + ' to "' + col.name + '"', 'success');
        renderView();
      } catch (e) { toast(e.message, 'error'); }
    } });
  }
  const sel = el('select', { class: 'select select-sm', onchange: async (e) => {
    const v = e.target.value;
    e.target.value = '';
    if (!v) return;
    if (v === '__new') {
      const name = await promptDialog({ title: 'New collection', label: 'Name', placeholder: 'e.g. Thesis sources', confirmLabel: 'Create' });
      if (!name) return;
      try {
        const col = await newCollectionFlow(name);
        await S.addItemsToCollection(ids, col.id);
        toast('Added ' + plural(ids.length, 'item') + ' to "' + col.name + '"', 'success');
        renderView();
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    await S.addItemsToCollection(ids, v);
    const col = S.collectionById(v);
    toast('Added ' + plural(ids.length, 'item') + ' to "' + (col ? col.name : 'collection') + '"', 'success');
    renderView();
  } });
  sel.append(el('option', { value: '' }, label));
  for (const c of S.state.collections) sel.append(el('option', { value: c.id }, c.name));
  sel.append(el('option', { value: '__new' }, 'New collection...'));
  return sel;
}

function itemTable(items) {
  const table = el('div', { class: 'table' });
  const head = el('div', { class: 'tr th' },
    el('div', { class: 'td cb' }, el('input', { type: 'checkbox', title: 'Select all', checked: items.length > 0 && items.every((i) => S.state.selection.has(i.id)), onchange: (e) => {
      if (e.target.checked) items.forEach((i) => S.state.selection.add(i.id));
      else items.forEach((i) => S.state.selection.delete(i.id));
      syncSelection();
    } })),
    el('div', { class: 'td title' }, 'Title'),
    el('div', { class: 'td author' }, 'Author'),
    el('div', { class: 'td year' }, 'Year'),
    el('div', { class: 'td pub' }, 'Publication'),
    el('div', { class: 'td pdf' }, icon('file', 15)));
  table.append(head);

  for (const item of items) {
    const files = S.filesFor(item.id);
    const last = S.lastCheckFor(item.id);
    const row = el('div', { class: 'tr' + (S.state.selection.has(item.id) ? ' selected' : '') + (S.state.view.itemId === item.id ? ' active' : ''), dataset: { id: item.id } },
      el('div', { class: 'td cb', onclick: (e) => e.stopPropagation() },
        el('input', { type: 'checkbox', checked: S.state.selection.has(item.id), onchange: (e) => {
          if (e.target.checked) S.state.selection.add(item.id);
          else S.state.selection.delete(item.id);
          syncSelection();
        } })),
      el('div', { class: 'td title', onclick: () => openItem(item.id) },
        el('div', { class: 'item-title' }, item.title || '(untitled)'),
        el('div', { class: 'item-sub' },
          [S.creatorLabel(item, 4), item.publication, item.year].filter(Boolean).join(' · ')),
        el('div', { class: 'item-badges' },
          files.length ? chip(plural(files.length, 'PDF'), 'pdf-chip') : null,
          item.doi ? chip('DOI', 'doi-chip') : null,
          last ? chip('checked ' + fmtDate(last.at), 'check-chip') : null,
          (item.tags || []).slice(0, 2).map((t) => chip(t, 'tag-chip')))),
      el('div', { class: 'td author', onclick: () => openItem(item.id) }, S.creatorLabel(item, 2)),
      el('div', { class: 'td year', onclick: () => openItem(item.id) }, item.year || ''),
      el('div', { class: 'td pub', onclick: () => openItem(item.id) }, item.publication || ''),
      el('div', { class: 'td pdf' }, files.length ? icon('file', 15) : ''));
    table.append(row);
  }
  return table;
}

// Selection changes only touch the rows and the selection bar, so the table
// does not flicker and one click cannot stale the next checkbox.
function syncSelection() {
  const sel = S.state.selection;
  document.querySelectorAll('.tr[data-id]').forEach((tr) => {
    tr.classList.toggle('selected', sel.has(tr.dataset.id));
    const box = tr.querySelector('.td.cb input');
    if (box) box.checked = sel.has(tr.dataset.id);
  });
  const rows = [...document.querySelectorAll('.tr[data-id]')];
  const head = document.querySelector('.th .cb input');
  if (head) head.checked = rows.length > 0 && rows.every((r) => sel.has(r.dataset.id));
  const bar = document.querySelector('.sel-bar');
  if (bar) bar.remove();
  if (sel.size) {
    const table = document.querySelector('.table');
    if (table) table.parentElement.insertBefore(selectionBar(), table);
  }
}

function openItem(id) {
  S.state.view = { ...S.state.view, itemId: id };
  S.state.detailOpen = true;
  openDetail(id);
}

export function pickFiles() {
  const input = el('input', { type: 'file', accept: '.pdf,.docx,application/pdf', multiple: true, style: { display: 'none' } });
  input.addEventListener('change', () => {
    if (input.files && input.files.length) handleUpload([...input.files]);
    input.remove();
  });
  document.body.append(input);
  input.click();
}

export { openAddDialog, openImportDialog, openExportDialog, openSettings, openCheckDialog, openDetail, closeDetail };
