// Add, upload, import, export and settings dialogs.

import * as S from './store.js';
import {
  el, icon, btn, iconBtn, chip, modal, confirmDialog, fmtBytes, plural, toast, emitApp, downloadBlob,
} from './dom.js';
import { extractFile, guessMetadata, findDoi, splitName } from './pdftext.js';
import { lookupDoi, normalizeDoi, looksLikeDoi, searchByTitle } from './doi.js';
import * as IE from './importexport.js';

// ---------------------------------------------------------------- add

export function openAddDialog({ tab = 'doi', itemIds = null } = {}) {
  const body = el('div', { class: 'add-dialog' });
  const tabs = el('div', { class: 'tabs', role: 'tablist' });
  const pane = el('div', { class: 'tab-pane' });
  const names = [['doi', 'By DOI'], ['pdf', 'Upload PDFs'], ['manual', 'Manually']];
  let current = tab;

  const setTab = (name) => {
    current = name;
    [...tabs.children].forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    pane.textContent = '';
    if (name === 'doi') pane.append(doiPane());
    else if (name === 'pdf') pane.append(pdfPane());
    else pane.append(manualPane());
  };

  for (const [id, label] of names) {
    tabs.append(el('button', { class: 'tab' + (id === tab ? ' active' : ''), type: 'button', dataset: { tab: id }, onclick: () => setTab(id) }, label));
  }
  body.append(tabs, pane);
  const m = modal({ title: 'Add to library', body, size: 'lg' });
  setTab(tab);

  function doiPane() {
    const wrap = el('div', { class: 'stack' });
    const input = el('input', { class: 'input', type: 'text', placeholder: '10.1038/nature12373 or https://doi.org/...', autocomplete: 'off', spellcheck: 'false' });
    const status = el('div', { class: 'status-line' });
    const preview = el('div', { class: 'preview' });
    const searchBtn = btn('Look up', { kind: 'primary', iconName: 'search', onClick: () => runLookup() });

    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') runLookup(); });

    async function runLookup() {
      const raw = input.value.trim();
      if (!raw) return;
      preview.textContent = '';
      if (!looksLikeDoi(raw)) {
        // Not a DOI: offer a title search instead of a dead end.
        status.textContent = 'That is not a DOI. Searching by title instead...';
        try {
          const hits = await searchByTitle(raw);
          status.textContent = '';
          renderHits(hits, raw);
        } catch (err) {
          status.textContent = '';
          toast(err.message, 'error', 6000);
        }
        return;
      }
      status.textContent = 'Looking up ' + normalizeDoi(raw) + '...';
      searchBtn.disabled = true;
      try {
        const rec = await lookupDoi(raw);
        status.textContent = '';
        renderPreview(rec);
      } catch (err) {
        status.textContent = '';
        status.append(el('span', { class: 'error-text' }, err.message));
      } finally {
        searchBtn.disabled = false;
      }
    }

    function renderPreview(rec) {
      const colSel = collectionSelect();
      preview.textContent = '';
      preview.append(
        el('div', { class: 'preview-card' },
          el('div', { class: 'preview-title' }, rec.title || '(no title in the record)'),
          el('div', { class: 'preview-meta' }, [
            (rec.authors || []).map((a) => [a.first, a.last].filter(Boolean).join(' ')).slice(0, 6).join(', ')
              + ((rec.authors || []).length > 6 ? ' et al.' : ''),
            rec.publication, rec.year, rec.volume ? 'vol. ' + rec.volume : '', rec.pages ? 'pp. ' + rec.pages : '',
          ].filter(Boolean).join(' · ')),
          el('div', { class: 'preview-tags' }, chip(rec.doi || '', 'doi-chip'), chip(rec.source || 'metadata', 'tag-chip'))),
        el('div', { class: 'preview-actions' },
          colSel,
          btn('Add to library', { kind: 'primary', iconName: 'plus', onClick: async (e) => {
            e.currentTarget.disabled = true;
            const item = await S.addItem({ ...rec, collections: colSel.value ? [colSel.value] : [] });
            m.close();
            toast('Added "' + (item.title || 'record') + '"', 'success');
            S.state.view = { ...S.state.view, itemId: item.id };
            emitApp('all');
          } })));
    }

    function renderHits(hits, query) {
      preview.textContent = '';
      if (!hits.length) {
        preview.append(el('p', { class: 'hint' }, 'No records found for "' + query + '". Check the spelling, or add it manually.'));
        return;
      }
      preview.append(el('p', { class: 'hint' }, 'Pick the record you meant:'));
      for (const h of hits) {
        preview.append(el('button', { class: 'hit', type: 'button', onclick: () => renderPreview(h.record) },
          el('div', { class: 'hit-title' }, h.title),
          el('div', { class: 'hit-meta' }, [h.publication, h.year, h.doi].filter(Boolean).join(' · '))));
      }
    }

    wrap.append(
      el('div', { class: 'input-row' }, input, searchBtn),
      el('p', { class: 'hint' }, 'Paste a DOI or a doi.org link. If you paste a title instead, it searches Crossref by title.'),
      status,
      preview);
    return wrap;
  }

  function pdfPane() {
    const wrap = el('div', { class: 'stack' });
    const drop = el('div', { class: 'dropzone' },
      icon('upload', 26),
      el('p', { class: 'dropzone-title' }, 'Drop PDFs here, or choose files'),
      el('p', { class: 'hint' }, 'Provenance reads the text, looks for a DOI, and fills in the record. You can correct anything afterwards.'),
      btn('Choose PDFs', { kind: 'secondary', iconName: 'file', onClick: () => pick() }));
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('over');
      const files = [...(e.dataTransfer.files || [])].filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
      if (!files.length) { toast('Those files are not PDFs.', 'error'); return; }
      m.close();
      handleUpload(files);
    });
    function pick() {
      const input = el('input', { type: 'file', accept: '.pdf,application/pdf', multiple: true, style: { display: 'none' } });
      input.addEventListener('change', () => {
        const files = [...(input.files || [])];
        input.remove();
        if (!files.length) return;
        m.close();
        handleUpload(files);
      });
      document.body.append(input);
      input.click();
    }
    wrap.append(drop);
    return wrap;
  }

  function manualPane() {
    const wrap = el('div', { class: 'form' });
    const title = el('input', { class: 'input', type: 'text', placeholder: 'Title of the work' });
    const authors = el('input', { class: 'input', type: 'text', placeholder: 'Ahmed Abdelmageed, Jane Doe' });
    const year = el('input', { class: 'input', type: 'text', placeholder: '2026', inputmode: 'numeric' });
    const pub = el('input', { class: 'input', type: 'text', placeholder: 'Journal or publisher' });
    const doi = el('input', { class: 'input', type: 'text', placeholder: '10.xxxx/xxxxx (optional)' });
    const url = el('input', { class: 'input', type: 'text', placeholder: 'https:// (optional)' });
    const colSel = collectionSelect();
    const addBtn = btn('Add to library', { kind: 'primary', iconName: 'plus', onClick: async () => {
      if (!title.value.trim()) { title.focus(); toast('A title is needed', 'error'); return; }
      addBtn.disabled = true;
      const item = await S.addItem({
        title: title.value.trim(),
        authors: authors.value.split(',').map((s) => s.trim()).filter(Boolean).map(splitName),
        year: year.value.replace(/[^\d]/g, '').slice(0, 4),
        publication: pub.value.trim(),
        doi: normalizeDoi(doi.value),
        url: url.value.trim(),
        collections: colSel.value ? [colSel.value] : [],
        type: 'journalArticle',
      });
      m.close();
      toast('Added "' + item.title + '"', 'success');
      S.state.view = { ...S.state.view, itemId: item.id };
      emitApp('all');
    } });
    wrap.append(
      el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Title'), title),
      el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Authors'), authors),
      el('div', { class: 'field-grid' },
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Year'), year),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Publication'), pub)),
      el('div', { class: 'field-grid' },
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'DOI'), doi),
        el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'URL'), url)),
      el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Collection'), colSel),
      el('div', { class: 'form-actions' }, addBtn));
    return wrap;
  }
}

function collectionSelect() {
  const sel = el('select', { class: 'select' });
  sel.append(el('option', { value: '' }, 'No collection'));
  for (const c of S.state.collections) {
    const o = el('option', { value: c.id }, c.name);
    if (S.state.view.collectionId === c.id) o.selected = true;
    sel.append(o);
  }
  return sel;
}

export async function newCollectionFlow(name) {
  const col = await S.createCollection(name);
  toast('Created "' + col.name + '"', 'success');
  return col;
}

// ---------------------------------------------------------------- upload

export async function handleUpload(files) {
  const list = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  if (!list.length) { toast('Those files are not PDFs.', 'error'); return; }

  const progBody = el('div', { class: 'stack' },
    el('p', { class: 'hint' }, 'Reading the text of each PDF and looking for its DOI.'),
    el('div', { class: 'progress' }, el('div', { class: 'progress-bar', style: { width: '0%' } })),
    el('p', { class: 'status-line' }, ''));
  const pm = modal({ title: list.length === 1 ? 'Adding PDF' : 'Adding ' + list.length + ' PDFs', body: progBody, size: 'md', dismissable: false });
  const bar = progBody.querySelector('.progress-bar');
  const line = progBody.querySelector('.status-line');

  const added = [];
  const failed = [];
  for (let i = 0; i < list.length; i++) {
    const file = list[i];
    line.textContent = (i + 1) + ' of ' + list.length + ': ' + file.name;
    bar.style.width = Math.round((i / list.length) * 100) + '%';
    try {
      const out = await extractFile(file);
      const guess = guessMetadata(out.pages, out.meta, out.lines);
      let rec = null;
      const doi = guess.doi || findDoi(out.text);
      if (doi && looksLikeDoi(doi)) {
        try { rec = await lookupDoi(doi); } catch { rec = null; }
      }
      const patch = rec
        ? {
          ...rec,
          title: rec.title || guess.title || file.name.replace(/\.pdf$/i, ''),
          authors: (rec.authors && rec.authors.length) ? rec.authors : guess.authors,
          year: rec.year || guess.year,
        }
        : {
          title: guess.title || file.name.replace(/\.pdf$/i, ''),
          authors: guess.authors,
          year: guess.year,
          doi: guess.doi,
          type: 'preprint',
        };
      if (S.state.view.collectionId) patch.collections = [S.state.view.collectionId];
      const item = await S.addItem(patch);
      const meta = await S.addAttachment(item.id, file, { extract: false });
      await S.putTextCache(meta.id, out.pages);
      added.push(item);
    } catch (e) {
      failed.push({ name: file.name, why: e.message || String(e) });
    }
    bar.style.width = Math.round(((i + 1) / list.length) * 100) + '%';
  }
  pm.close();

  if (added.length === 1 && !failed.length) {
    S.state.view = { ...S.state.view, itemId: added[0].id };
    emitApp('all');
    toast('Added "' + (added[0].title || 'PDF') + '". Check the details and fix anything that was guessed.', 'success', 6000);
  } else {
    emitApp('all');
    if (added.length) toast('Added ' + plural(added.length, 'PDF'), 'success');
    if (failed.length) {
      modal({
        title: plural(failed.length, 'file') + ' could not be added',
        size: 'sm',
        body: el('ul', { class: 'plain-list' }, failed.map((f) => el('li', {}, f.name + ' — ' + f.why))),
        actions: [btn('OK', { kind: 'primary', onClick: () => document.querySelector('.overlay')?.remove() })],
      });
    }
  }
}

// Drag and drop anywhere in the window.
export function mountDropTarget() {
  let depth = 0;
  const indicator = el('div', { class: 'drop-overlay' }, el('div', { class: 'drop-overlay-card' }, icon('upload', 30), 'Drop PDFs to add them to your library'));
  document.body.append(indicator);
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer || ![...(e.dataTransfer.types || [])].includes('Files')) return;
    depth++;
    indicator.classList.add('on');
  });
  window.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (!depth) indicator.classList.remove('on');
  });
  window.addEventListener('dragover', (e) => { if (e.dataTransfer) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
    e.preventDefault();
    depth = 0;
    indicator.classList.remove('on');
    handleUpload([...e.dataTransfer.files]);
  });
}

// ---------------------------------------------------------------- import

export function openImportDialog() {
  const wrap = el('div', { class: 'stack' });
  const fileRow = el('div', { class: 'file-pick' });
  let chosen = null;
  const nameEl = el('span', { class: 'file-pick-name' }, 'No file chosen');
  const pick = () => {
    const input = el('input', { type: 'file', accept: '.json,.zip,.ris,.bib,.csv', style: { display: 'none' } });
    input.addEventListener('change', () => {
      chosen = input.files && input.files[0];
      nameEl.textContent = chosen ? chosen.name + ' (' + fmtBytes(chosen.size) + ')' : 'No file chosen';
      input.remove();
    });
    document.body.append(input);
    input.click();
  };
  fileRow.append(btn('Choose file', { kind: 'secondary', iconName: 'file', onClick: pick }), nameEl);

  const modeMerge = el('input', { type: 'radio', name: 'import-mode', value: 'merge', checked: true });
  const modeReplace = el('input', { type: 'radio', name: 'import-mode', value: 'replace' });

  wrap.append(
    el('p', { class: 'hint' }, 'Reads a Provenance .json or .zip export (records, collections and PDFs), or a .ris, .bib or .csv reference list.'),
    fileRow,
    el('div', { class: 'radio-group' },
      el('label', { class: 'radio' }, modeMerge, el('span', {}, 'Merge into this library'),
        el('span', { class: 'radio-hint' }, 'Skips records you already have.')),
      el('label', { class: 'radio' }, modeReplace, el('span', {}, 'Replace this library'),
        el('span', { class: 'radio-hint' }, 'Deletes everything here first. Export a backup before you do this.'))));

  const status = el('div', { class: 'status-line' });
  const runBtn = btn('Import', { kind: 'primary', iconName: 'upload', onClick: async () => {
    if (!chosen) { toast('Choose a file first', 'error'); return; }
    const mode = modeReplace.checked ? 'replace' : 'merge';
    if (mode === 'replace') {
      const ok = await confirmDialog({
        title: 'Replace this library?',
        message: 'Every record, PDF and collection in this browser will be deleted first. This cannot be undone.',
        confirmLabel: 'Replace everything', danger: true,
      });
      if (!ok) return;
    }
    runBtn.disabled = true;
    status.textContent = 'Reading ' + chosen.name + '...';
    try {
      const res = await IE.importFile(chosen, { mode });
      status.textContent = '';
      m.close();
      emitApp('all');
      const bits = [];
      if (res.items) bits.push(plural(res.items, 'record'));
      if (res.files) bits.push(plural(res.files, 'PDF'));
      if (res.collections) bits.push(plural(res.collections, 'collection'));
      if (res.skipped) bits.push(plural(res.skipped, 'duplicate') + ' skipped');
      toast('Imported ' + (bits.join(', ') || 'nothing') + '.', res.items || res.files ? 'success' : 'info', 7000);
      if (res.warnings && res.warnings.length) toast(res.warnings[0], 'info', 8000);
    } catch (e) {
      status.textContent = '';
      status.append(el('span', { class: 'error-text' }, e.message || String(e)));
      runBtn.disabled = false;
    }
  } });
  wrap.append(status);
  const m = modal({
    title: 'Import',
    body: wrap,
    size: 'md',
    actions: [btn('Cancel', { onClick: () => m.close() }), runBtn],
  });
}

// ---------------------------------------------------------------- export

export function openExportDialog({ itemIds = null } = {}) {
  const wrap = el('div', { class: 'stack' });
  const scopeSel = el('select', { class: 'select' });
  const nAll = S.state.items.length;
  const colId = S.state.view.collectionId;
  scopeSel.append(el('option', { value: 'all' }, 'Everything in the library (' + plural(nAll, 'record') + ')'));
  if (colId) {
    const col = S.collectionById(colId);
    const n = S.itemsInCollection(colId).length;
    scopeSel.append(el('option', { value: 'collection', selected: true }, 'Collection "' + col.name + '" (' + plural(n, 'record') + ')'));
  }
  if (itemIds && itemIds.length) {
    scopeSel.append(el('option', { value: 'selection', selected: true }, plural(itemIds.length, 'selected record')));
  }

  const formats = [
    ['zip', 'Library with PDFs (.zip)', 'Everything, including the PDF files. Use this for a full backup or to move to another computer.'],
    ['json', 'Library records (.json)', 'Records, collections and tags without the PDF files.'],
    ['ris', 'RIS (.ris)', 'For Zotero, EndNote and most reference managers.'],
    ['bib', 'BibTeX (.bib)', 'For LaTeX and Overleaf.'],
    ['csv', 'CSV (.csv)', 'A spreadsheet of the records.'],
  ];
  const radios = el('div', { class: 'radio-group' });
  let chosen = 'zip';
  for (const [value, label, hint] of formats) {
    const input = el('input', { type: 'radio', name: 'export-format', value, checked: value === chosen });
    input.addEventListener('change', () => { chosen = value; });
    radios.append(el('label', { class: 'radio' }, input, el('span', {}, label), el('span', { class: 'radio-hint' }, hint)));
  }

  const status = el('div', { class: 'status-line' });
  const runBtn = btn('Export', { kind: 'primary', iconName: 'download', onClick: async () => {
    const scope = scopeSel.value;
    const ids = scope === 'selection' ? itemIds : (scope === 'collection' ? S.itemsInCollection(colId).map((i) => i.id) : null);
    runBtn.disabled = true;
    status.textContent = 'Preparing the export...';
    try {
      if (chosen === 'zip') {
        const out = await IE.exportZipFile({ itemIds: ids });
        downloadBlob(out.blob, out.name);
        status.textContent = '';
        m.close();
        toast('Exported ' + fmtBytes(out.bytes) + ' (' + plural(out.fileCount, 'PDF') + ' inside).', 'success', 6000);
      } else if (chosen === 'json') {
        const out = await IE.exportJsonFile({ itemIds: ids });
        downloadBlob(out.blob, out.name);
        m.close();
        toast('Exported ' + plural(JSON.parse(await out.blob.text()).items.length, 'record'), 'success');
      } else {
        const items = ids ? S.state.items.filter((i) => ids.includes(i.id)) : S.state.items;
        const colMap = new Map(S.state.collections.map((c) => [c.id, c.name]));
        let text = '';
        let name = '';
        let mime = 'text/plain';
        if (chosen === 'ris') { text = IE.itemsToRis(items); name = 'provenance-' + IE.stamp() + '.ris'; }
        else if (chosen === 'bib') { text = IE.itemsToBibtex(items); name = 'provenance-' + IE.stamp() + '.bib'; }
        else { text = IE.itemsToCsv(items, colMap); name = 'provenance-' + IE.stamp() + '.csv'; mime = 'text/csv'; }
        downloadBlob(new Blob([text], { type: mime }), name);
        m.close();
        toast('Exported ' + plural(items.length, 'record'), 'success');
      }
    } catch (e) {
      status.textContent = '';
      status.append(el('span', { class: 'error-text' }, e.message || String(e)));
      runBtn.disabled = false;
    }
  } });

  wrap.append(
    el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'What to export'), scopeSel),
    el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Format'), radios),
    status);
  const m = modal({ title: 'Export', body: wrap, size: 'md', actions: [btn('Cancel', { onClick: () => m.close() }), runBtn] });
}

// ---------------------------------------------------------------- settings

export function openSettings() {
  const wrap = el('div', { class: 'stack' });
  const cfg = { ...S.state.cfg };

  const presetRow = el('div', { class: 'preset-row' });
  const presetNote = el('p', { class: 'hint' }, '');
  const presetBtns = {};
  for (const [key, label, hint] of [
    ['strict', 'Strict', 'Shorter phrases count as overlap. Use for self-checks before submission.'],
    ['normal', 'Normal', 'Balanced. The default.'],
    ['lenient', 'Lenient', 'Only long verbatim runs count. Use when you share a lot of standard wording.'],
  ]) {
    presetBtns[key] = el('button', { class: 'preset', type: 'button', onclick: async () => {
      const next = await S.applyPreset(key);
      Object.assign(cfg, next);
      fill();
      presetNote.textContent = hint;
      Object.values(presetBtns).forEach((b) => b.classList.toggle('active', b === presetBtns[key]));
      toast(label + ' preset applied', 'success', 2000);
    } }, el('span', { class: 'preset-name' }, label), el('span', { class: 'preset-hint' }, hint));
    presetRow.append(presetBtns[key]);
  }

  const numField = (key, label, min, max, step = 1) => {
    const input = el('input', { class: 'input input-sm', type: 'number', min, max, step, value: cfg[key] });
    input.addEventListener('change', async () => {
      cfg[key] = Number(input.value);
      const next = await S.saveCfg({ [key]: input.value });
      Object.assign(cfg, next);
      input.value = next[key];
    });
    return el('label', { class: 'field' }, el('span', { class: 'field-label' }, label), input);
  };

  const check = (key, label, hint) => {
    const input = el('input', { type: 'checkbox', checked: !!cfg[key] });
    input.addEventListener('change', async () => {
      cfg[key] = input.checked;
      await S.saveCfg({ [key]: input.checked });
    });
    return el('label', { class: 'check-row' }, input, el('span', {}, label), hint ? el('span', { class: 'radio-hint' }, hint) : null);
  };

  const advanced = el('div', { class: 'settings-grid' },
    numField('ngram', 'Phrase length (words)', 4, 20),
    numField('minRunWords', 'Shortest matching run', 4, 60),
    numField('flagThresholdPct', 'Flag a source at (% of paper)', 1, 100),
    numField('watchThresholdPct', 'Watch a source at (%)', 0, 100),
    numField('sourceFlagPct', 'Flag when this much of a source is reused (%)', 1, 100),
    numField('nearFlagPct', 'Flag a reworded source at (%)', 0, 100),
    numField('paraContainPct', 'Paraphrase threshold (%)', 1, 100));

  const st = S.state.storage;
  wrap.append(
    el('div', { class: 'settings-block' },
      el('span', { class: 'field-label' }, 'Preset'),
      presetRow, presetNote),
    el('div', { class: 'settings-block' },
      el('span', { class: 'field-label' }, 'What counts as overlap'),
      el('div', { class: 'check-list' },
        check('excludeQuoted', 'Ignore quoted text', 'Text in quotation marks is usually a deliberate citation.'),
        check('excludeBibliography', 'Ignore the reference list', 'Stops the bibliography from matching other bibliographies.'),
        check('excludeDuplicates', 'Ignore duplicates and other versions', 'A preprint and its published copy are not plagiarism.'),
        check('nearMatchEnabled', 'Look for reworded text', 'Catches lightly reworded copying that exact phrases miss.'),
        check('paraphraseEnabled', 'Look for paraphrases', 'Compares sentences by content words, in both directions.'))),
    el('div', { class: 'settings-block' },
      el('span', { class: 'field-label' }, 'Advanced'),
      advanced),
    el('div', { class: 'settings-block' },
      el('span', { class: 'field-label' }, 'Storage'),
      el('p', { class: 'hint' }, st
        ? fmtBytes(st.usage) + ' used in this browser' + (st.quota ? ' of ' + fmtBytes(st.quota) + ' available' : '') + '. Nothing leaves this device unless you export it.'
        : 'Stored in this browser only.'),
      el('div', { class: 'form-actions' },
        btn('Reset all settings', { onClick: async () => {
          Object.assign(cfg, await S.resetCfg());
          fill();
          toast('Settings reset to the defaults', 'success');
        } }),
        btn('Erase everything', { kind: 'danger-ghost', iconName: 'trash', onClick: async () => {
          const ok = await confirmDialog({
            title: 'Erase this library',
            message: 'Delete every record, PDF, collection and check from this browser? Export a backup first if you might want them back.',
            confirmLabel: 'Erase everything', danger: true,
          });
          if (!ok) return;
          await S.eraseEverything();
          emitApp('all');
          toast('Library erased', 'success');
        } }))));

  function fill() {
    for (const input of advanced.querySelectorAll('input[type=number]')) {
      const label = input.closest('.field').querySelector('.field-label').textContent;
      void label;
    }
    const map = [['Phrase length (words)', 'ngram'], ['Shortest matching run', 'minRunWords'],
      ['Flag a source at (% of paper)', 'flagThresholdPct'], ['Watch a source at (%)', 'watchThresholdPct'],
      ['Flag when this much of a source is reused (%)', 'sourceFlagPct'], ['Flag a reworded source at (%)', 'nearFlagPct'],
      ['Paraphrase threshold (%)', 'paraContainPct']];
    const inputs = advanced.querySelectorAll('input[type=number]');
    map.forEach(([label, key], i) => { if (inputs[i]) inputs[i].value = cfg[key]; });
  }

  const m = modal({ title: 'Settings', body: wrap, size: 'lg', actions: [btn('Done', { kind: 'primary', onClick: () => m.close() })] });
}
