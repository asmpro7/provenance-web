// The item panel: metadata editing, authors, tags, collections, attachments.

import * as S from './store.js';
import {
  el, icon, btn, iconBtn, chip, confirmDialog, fmtBytes, fmtDate, toast, emitApp, copyText, modal,
} from './dom.js';
import { fileKind } from './pdftext.js';
import { lookupDoi, normalizeDoi } from './doi.js';
import { itemsToBibtex, itemsToRis } from './importexport.js';
import { openCheckDialog } from './checkflow.js';

let panelEl = null;
let currentId = null;

export function getDetailEl() {
  return panelEl;
}

export function isDetailOpen() {
  return !!panelEl && !!S.state.view.itemId;
}

export function openDetail(id) {
  S.state.view = { ...S.state.view, itemId: id };
  build(id);
  emitApp('detail');
}

export function closeDetail() {
  S.state.view = { ...S.state.view, itemId: null };
  if (panelEl) panelEl.remove();
  panelEl = null;
  currentId = null;
}

export function refreshDetail() {
  if (currentId) build(currentId);
}

const TYPES = [
  ['journalArticle', 'Journal article'],
  ['conferencePaper', 'Conference paper'],
  ['preprint', 'Preprint'],
  ['book', 'Book'],
  ['bookSection', 'Book chapter'],
  ['thesis', 'Thesis'],
  ['report', 'Report'],
  ['dataset', 'Dataset'],
  ['software', 'Software'],
  ['webpage', 'Web page'],
  ['other', 'Other'],
];

function build(id) {
  const item = S.itemById(id);
  if (!item) { closeDetail(); return; }
  currentId = id;

  if (!panelEl) {
    panelEl = el('aside', { class: 'detail', id: 'detail', 'aria-label': 'Item details' });
  }
  panelEl.textContent = '';

  const save = async (patch, opts = {}) => {
    await S.updateItem(id, patch, { silent: true });
    if (!opts.quiet) emitApp('items');
  };

  const head = el('div', { class: 'detail-head' },
    el('span', { class: 'detail-kicker' }, 'Item'),
    el('div', { class: 'detail-head-actions' },
      iconBtn('shield', { title: 'Check this paper', onClick: () => openCheckDialog(id) }),
      iconBtn('x', { title: 'Close', onClick: () => { closeDetail(); emitApp('detail'); } })));

  const titleArea = el('textarea', { class: 'detail-title', rows: '2', spellcheck: 'false' });
  titleArea.value = item.title || '';
  let titleTimer = null;
  titleArea.addEventListener('input', () => {
    clearTimeout(titleTimer);
    titleTimer = setTimeout(() => save({ title: titleArea.value.trim() }, { quiet: true }), 500);
  });
  titleArea.addEventListener('change', () => save({ title: titleArea.value.trim() }));
  const resizeTitle = () => {
    if (!titleArea.isConnected) return;
    titleArea.style.height = 'auto';
    titleArea.style.height = Math.min(160, titleArea.scrollHeight + 2) + 'px';
  };
  titleArea.addEventListener('input', resizeTitle);

  const typeSel = el('select', { class: 'select select-sm', onchange: () => save({ type: typeSel.value }) });
  for (const [v, label] of TYPES) {
    const o = el('option', { value: v }, label);
    if (v === item.type) o.selected = true;
    typeSel.append(o);
  }

  const authorList = el('div', { class: 'authors' });
  const renderAuthors = () => {
    authorList.textContent = '';
    (item.authors || []).forEach((a, idx) => {
      const first = el('input', { class: 'input input-sm', type: 'text', value: a.first || '', placeholder: 'First', 'aria-label': 'First name' });
      const last = el('input', { class: 'input input-sm', type: 'text', value: a.last || '', placeholder: 'Last', 'aria-label': 'Last name' });
      const commit = () => {
        item.authors[idx] = { first: first.value.trim(), last: last.value.trim() };
        save({ authors: item.authors.filter((x) => x.first || x.last) });
      };
      first.addEventListener('change', commit);
      last.addEventListener('change', commit);
      authorList.append(el('div', { class: 'author-row' }, first, last,
        iconBtn('x', { title: 'Remove author', cls: 'sm', onClick: () => {
          item.authors.splice(idx, 1);
          save({ authors: item.authors });
          renderAuthors();
        } })));
    });
    authorList.append(el('button', { class: 'link-btn', type: 'button', onclick: () => {
      item.authors = item.authors || [];
      item.authors.push({ first: '', last: '' });
      renderAuthors();
      const inputs = authorList.querySelectorAll('input');
      if (inputs.length) inputs[inputs.length - 2].focus();
    } }, '+ Add author'));
  };
  renderAuthors();

  const field = (label, key, opts = {}) => {
    const input = el('input', {
      class: 'input input-sm', type: opts.type || 'text', value: item[key] || '', placeholder: opts.placeholder || '',
      inputmode: opts.inputmode || null,
    });
    input.addEventListener('change', () => {
      let v = input.value.trim();
      if (key === 'doi') v = normalizeDoi(v);
      if (key === 'year') v = v.replace(/[^\d]/g, '').slice(0, 4);
      input.value = v;
      save({ [key]: v });
    });
    return el('label', { class: 'field' }, el('span', { class: 'field-label' }, label), input);
  };

  const doiRow = el('div', { class: 'field' },
    el('span', { class: 'field-label' }, 'DOI'),
    el('div', { class: 'input-row' },
      (() => {
        const input = el('input', { class: 'input input-sm', type: 'text', value: item.doi || '', placeholder: '10.xxxx/xxxxx' });
        input.addEventListener('change', () => {
          const v = normalizeDoi(input.value);
          input.value = v;
          save({ doi: v });
        });
        return input;
      })(),
      btn('Look up', { kind: 'secondary', cls: 'btn-sm', onClick: async (e) => {
        const input = e.currentTarget.parentElement.querySelector('input');
        const doi = normalizeDoi(input.value);
        if (!doi) { toast('Enter a DOI first', 'error'); return; }
        e.currentTarget.disabled = true;
        e.currentTarget.querySelector('span').textContent = 'Looking up...';
        try {
          const rec = await lookupDoi(doi);
          const patch = {
            doi: rec.doi || doi,
            title: item.title || rec.title,
            authors: (item.authors && item.authors.length) ? item.authors : rec.authors,
            year: item.year || rec.year,
            date: item.date || rec.date,
            publication: item.publication || rec.publication,
            volume: item.volume || rec.volume,
            issue: item.issue || rec.issue,
            pages: item.pages || rec.pages,
            publisher: item.publisher || rec.publisher,
            url: item.url || rec.url,
            abstract: item.abstract || rec.abstract,
            type: item.type === 'journalArticle' && rec.type ? rec.type : item.type,
          };
          await S.updateItem(id, patch);
          build(id);
          emitApp('items');
          toast('Filled from ' + rec.source, 'success');
        } catch (err) {
          toast(err.message, 'error', 6000);
          e.currentTarget.disabled = false;
          e.currentTarget.querySelector('span').textContent = 'Look up';
        }
      } })));

  const abstract = el('textarea', { class: 'input textarea', rows: '4', placeholder: 'Abstract' });
  abstract.value = item.abstract || '';
  abstract.addEventListener('change', () => save({ abstract: abstract.value.trim() }));

  const tagsInput = el('input', { class: 'input input-sm', type: 'text', value: (item.tags || []).join(', '), placeholder: 'Add tags, separated by commas' });
  tagsInput.addEventListener('change', () => {
    const tags = tagsInput.value.split(',').map((t) => t.trim()).filter(Boolean);
    save({ tags });
  });

  const colBoxes = el('div', { class: 'col-checks' });
  if (!S.state.collections.length) {
    colBoxes.append(el('p', { class: 'hint' }, 'No collections yet.'));
  }
  for (const col of S.state.collections) {
    const cb = el('input', { type: 'checkbox', checked: (item.collections || []).includes(col.id) });
    cb.addEventListener('change', async () => {
      const list = new Set(item.collections || []);
      if (cb.checked) list.add(col.id); else list.delete(col.id);
      await save({ collections: [...list] });
    });
    colBoxes.append(el('label', { class: 'check-row-sm' }, cb, el('span', {}, col.name)));
  }

  // ---- attachments ----
  const files = S.filesFor(id);
  const attWrap = el('div', { class: 'attachments' });
  if (!files.length) attWrap.append(el('p', { class: 'hint' }, 'No PDF attached. Attach one to include this record in checks.'));
  for (const f of files) {
    const meta = el('div', { class: 'att-meta' },
      el('span', { class: 'att-name' }, f.name),
      el('span', { class: 'att-size' }, fmtBytes(f.size) + (f.chars ? ' · ' + Math.round(f.chars / 1000) + 'k chars of text' : ' · text not read yet')));
    attWrap.append(el('div', { class: 'att' },
      el('span', { class: 'att-icon' }, icon('file', 18)),
      meta,
      el('div', { class: 'att-actions' },
        btn('Open', { kind: 'ghost', cls: 'btn-sm', onClick: () => openAttachment(f) }),
        iconBtn('trash', { title: 'Remove attachment', cls: 'sm', onClick: async () => {
          const ok = await confirmDialog({ title: 'Remove PDF', message: 'Remove "' + f.name + '" from this record? The record itself stays.', confirmLabel: 'Remove', danger: true });
          if (!ok) return;
          await S.removeAttachment(f.id);
          build(id);
          emitApp('items');
        } }))));
  }
  attWrap.append(btn('Attach a PDF', { kind: 'secondary', cls: 'btn-sm', iconName: 'upload', onClick: () => attachFile(id) }));

  const lastCheck = S.lastCheckFor(id);
  const footer = el('div', { class: 'detail-foot' },
    btn('Check this paper', { kind: 'primary', iconName: 'shield', onClick: () => openCheckDialog(id) }),
    el('div', { class: 'detail-foot-row' },
      btn('Copy BibTeX', { kind: 'ghost', cls: 'btn-sm', iconName: 'copy', onClick: () => copyText(itemsToBibtex([item]), 'BibTeX copied') }),
      btn('Copy RIS', { kind: 'ghost', cls: 'btn-sm', iconName: 'copy', onClick: () => copyText(itemsToRis([item]), 'RIS copied') }),
      btn('Delete', { kind: 'danger-ghost', cls: 'btn-sm', iconName: 'trash', onClick: async () => {
        const ok = await confirmDialog({
          title: 'Delete item',
          message: 'Delete "' + (item.title || 'this item') + '" and its PDF? This cannot be undone.',
          confirmLabel: 'Delete', danger: true,
        });
        if (!ok) return;
        await S.deleteItems([id]);
        closeDetail();
        emitApp('all');
      } })));

  panelEl.append(
    head,
    titleArea,
    el('div', { class: 'detail-type' }, typeSel, item.doi ? chip(item.doi, 'doi-chip') : null),
    el('div', { class: 'detail-section' }, el('span', { class: 'field-label' }, 'Authors'), authorList),
    el('div', { class: 'field-grid' },
      field('Year', 'year', { inputmode: 'numeric' }),
      field('Publication', 'publication'),
      field('Volume', 'volume'),
      field('Issue', 'issue'),
      field('Pages', 'pages'),
      field('Publisher', 'publisher')),
    doiRow,
    field('URL', 'url', { type: 'url', placeholder: 'https://' }),
    el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Abstract'), abstract),
    el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Tags'), tagsInput),
    el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Collections'), colBoxes),
    el('div', { class: 'detail-section' }, el('span', { class: 'field-label' }, 'PDF'), attWrap),
    el('p', { class: 'detail-meta' }, 'Added ' + fmtDate(item.addedAt)
      + (lastCheck ? ' · last check ' + fmtDate(lastCheck.at) + ' (' + (lastCheck.overallPct || '0.0') + '% match)' : '')),
    footer);
  requestAnimationFrame(resizeTitle);
}



async function openAttachment(f) {
  const blob = await S.getBlob(f.id);
  if (!blob) { toast('That PDF is missing from this browser.', 'error'); return; }
  const url = URL.createObjectURL(blob);
  const w = window.open(url, '_blank');
  if (!w) toast('Your browser blocked the new tab. Allow pop-ups for this site.', 'error');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function attachFile(itemId) {
  const input = el('input', { type: 'file', accept: '.pdf,application/pdf', style: { display: 'none' } });
  input.addEventListener('change', async () => {
    const file = input.files && input.files[0];
    input.remove();
    if (!file) return;
    try {
      const meta = await S.addAttachment(itemId, file, { extract: false });
      toast('Attached ' + file.name + '. Reading its text...', 'info', 2500);
      const t = await S.ensureText(meta.id);
      toast('Ready: ' + Math.round(t.chars / 1000) + 'k characters of text', 'success');
    } catch (e) {
      toast(e.message || 'Could not read that PDF.', 'error', 7000);
    }
    build(itemId);
    emitApp('items');
  });
  document.body.append(input);
  input.click();
}

// Rebuild the panel when attachments change underneath it.
S.subscribe((reason) => {
  if ((reason === 'files' || reason === 'items') && currentId && S.state.view.itemId === currentId) {
    if (panelEl && panelEl.isConnected) build(currentId);
  }
});
