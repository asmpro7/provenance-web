// The check flow: choose the paper and the scope, run it, save the report.

import * as S from './store.js';
import { db, STORES } from './db.js';
import { el, icon, btn, modal, toast, plural, emitApp } from './dom.js';
import { runCheck } from './check.js';
import { extractFile } from './pdftext.js';

export function openCheckDialog(paperItemId = null, sourceItemIds = null) {
  const withPdf = S.state.items.filter((i) => S.filesFor(i.id).length > 0);
  if (!withPdf.length) {
    toast('Add at least one PDF first: a check compares against the PDFs in your library.', 'error', 6000);
    return;
  }

  const preselected = paperItemId || S.state.view.itemId
    || (S.state.selection.size === 1 ? [...S.state.selection][0] : null);

  // ---- paper ----
  const paperSel = el('select', { class: 'select' });
  paperSel.append(el('option', { value: '' }, 'A draft file I will choose'));
  for (const it of withPdf) {
    const o = el('option', { value: it.id }, it.title || '(untitled)');
    if (it.id === preselected) o.selected = true;
    paperSel.append(o);
  }
  if (!preselected) paperSel.value = '';

  const draftRow = el('div', { class: 'file-pick' });
  const draftName = el('span', { class: 'file-pick-name' }, 'No file chosen');
  let draftFile = null;
  const chooseDraft = () => {
    const input = el('input', { type: 'file', accept: '.pdf,.docx,.txt,.md,.tex', style: { display: 'none' } });
    input.addEventListener('change', () => {
      draftFile = input.files && input.files[0];
      draftName.textContent = draftFile ? draftFile.name : 'No file chosen';
      if (draftFile) paperSel.value = '';
      input.remove();
    });
    document.body.append(input);
    input.click();
  };
  draftRow.append(btn('Choose a draft', { kind: 'secondary', cls: 'btn-sm', iconName: 'file', onClick: chooseDraft }), draftName);

  // ---- scope ----
  const scopeSel = el('select', { class: 'select' });
  const colId = S.state.view.collectionId;
  scopeSel.append(el('option', { value: 'library' }, 'Everything in the library (' + plural(withPdf.length, 'PDF') + ')'));
  if (colId) {
    const n = withPdf.filter((i) => (i.collections || []).includes(colId)).length;
    scopeSel.append(el('option', { value: 'collection' }, 'Collection "' + S.collectionById(colId).name + '" (' + plural(n, 'PDF') + ')'));
  }
  if (sourceItemIds && sourceItemIds.length) {
    scopeSel.append(el('option', { value: 'selection' }, plural(sourceItemIds.length, 'selected item')));
  } else if (S.state.selection.size > 1) {
    scopeSel.append(el('option', { value: 'selection' }, plural(S.state.selection.size, 'selected item')));
  }
  if (colId) scopeSel.value = 'collection';

  const cfgLine = el('p', { class: 'hint' },
    'Phrase length ' + S.state.cfg.ngram + ' words · shortest run ' + S.state.cfg.minRunWords + ' words · flags at '
    + S.state.cfg.flagThresholdPct + '% of the paper. Change this in Settings.');

  const wrap = el('div', { class: 'stack' },
    el('div', { class: 'field' },
      el('span', { class: 'field-label' }, 'Paper to check'),
      paperSel,
      draftRow),
    el('div', { class: 'field' },
      el('span', { class: 'field-label' }, 'Compare against'),
      scopeSel),
    cfgLine);

  const runBtn = btn('Run check', { kind: 'primary', iconName: 'shield', onClick: async () => {
    const scope = scopeSel.value;
    let sources;
    if (scope === 'collection') sources = withPdf.filter((i) => (i.collections || []).includes(colId));
    else if (scope === 'selection') {
      const ids = sourceItemIds || [...S.state.selection];
      sources = withPdf.filter((i) => ids.includes(i.id));
    } else sources = withPdf;

    const paperItem = paperSel.value ? S.itemById(paperSel.value) : null;
    if (!paperItem && !draftFile) { toast('Choose the paper to check, or a draft file.', 'error'); return; }
    if (paperItem) sources = sources.filter((i) => i.id !== paperItem.id);
    if (!sources.length) { toast('There is nothing to compare against in that scope.', 'error'); return; }

    m.close();
    await startCheck({ paperItem, draftFile, sources });
  } });

  const m = modal({
    title: 'Run a check',
    body: wrap,
    size: 'md',
    actions: [btn('Cancel', { onClick: () => m.close() }), runBtn],
  });
}

async function startCheck({ paperItem, draftFile, sources }) {
  const cfg = S.state.cfg;
  const cancel = { value: false };

  const stage = el('p', { class: 'status-line' }, 'Starting...');
  const bar = el('div', { class: 'progress-bar', style: { width: '2%' } });
  const count = el('p', { class: 'hint' }, '');
  const progressBody = el('div', { class: 'stack' },
    el('p', { class: 'hint' }, paperItem
      ? 'Checking "' + (paperItem.title || 'this paper') + '" against ' + plural(sources.length, 'source') + '.'
      : 'Checking "' + draftFile.name + '" against ' + plural(sources.length, 'source') + '.'),
    el('div', { class: 'progress' }, bar),
    stage,
    count);
  const pm = modal({
    title: 'Checking',
    body: progressBody,
    size: 'md',
    dismissable: false,
    actions: [btn('Cancel', { onClick: () => { cancel.value = true; stage.textContent = 'Cancelling...'; } })],
  });

  const onProgress = (p) => {
    if (p.stage) stage.textContent = p.stage.charAt(0).toUpperCase() + p.stage.slice(1);
    if (typeof p.pct === 'number') bar.style.width = Math.max(2, Math.min(100, p.pct)) + '%';
    if (p.total) count.textContent = p.done + ' of ' + p.total;
  };

  try {
    let paper;
    if (paperItem) {
      const files = S.filesFor(paperItem.id);
      if (!files.length) throw new Error('That record has no PDF attached.');
      onProgress({ stage: 'reading the paper', pct: 2 });
      const t = await S.ensureText(files[0].id);
      paper = {
        id: paperItem.id,
        title: paperItem.title || '(untitled)',
        doi: paperItem.doi,
        year: paperItem.year,
        authors: (paperItem.authors || []).map((a) => a.last || a.first).filter(Boolean),
        text: t.pages.join('\n\n'),
        basis: 'full text',
      };
    } else {
      onProgress({ stage: 'reading the draft file', pct: 2 });
      const out = await extractFile(draftFile);
      paper = {
        id: null,
        title: draftFile.name,
        doi: '',
        year: '',
        authors: [],
        text: out.text,
        basis: 'draft file',
      };
    }
    if (!paper.text.trim()) throw new Error('No readable text in the paper. If it is a scanned PDF, it needs OCR first.');

    const result = await runCheck({
      paper,
      sources: sources.map((it) => {
        const f = S.filesFor(it.id)[0];
        return {
          id: it.id,
          fileId: f.id,
          title: it.title,
          doi: it.doi,
          year: it.year,
          authors: (it.authors || []).map((a) => a.last || a.first).filter(Boolean),
          tags: it.tags || [],
          abstract: it.abstract || '',
        };
      }),
      cfg,
      onProgress,
      isCancelled: () => cancel.value,
      readText: async (src) => {
        const t = await S.ensureText(src.fileId);
        return { text: t.pages.join('\n\n'), pages: t.pages };
      },
      fpGet: async (src, n) => db.get(STORES.fps, src.fileId + ':' + n),
      fpPut: async (src, n, val) => db.put(STORES.fps, { key: src.fileId + ':' + n, ...val, at: Date.now() }),
    });

    pm.close();

    if (result.cancelled) {
      toast('Check cancelled. Nothing was saved.', 'info');
      return;
    }
    result.cfg = { ngram: cfg.ngram };

    const rec = {
      id: S.uid('chk'),
      itemId: paperItem ? paperItem.id : null,
      itemTitle: paper.title,
      at: Date.now(),
      overallPct: result.overallPct,
      compared: result.compared,
      flagged: result.flagged.length,
      uncited: result.uncitedPassages,
      results: result,
    };
    await S.saveCheck(rec);
    S.state.view = { name: 'report', checkId: rec.id };
    emitApp('all');
    const msg = result.compared
      ? result.overallPct + '% of the paper matches ' + plural(result.compared, 'source') + '.'
      : 'No readable sources were compared.';
    toast(msg, 'success', 5000);
  } catch (e) {
    pm.close();
    toast(e && e.message ? e.message : 'The check failed.', 'error', 8000);
  }
}
