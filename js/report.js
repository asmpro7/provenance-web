// The check report: verdict, scores, sources, passages, paraphrases.

import { el, icon, btn, chip, fmtDateTime, pct, plural, toast, downloadBlob } from './dom.js';
import { highlightRanges } from './check.js';

export function renderReport(results, rec, { onBack, onRerun } = {}) {
  const wrap = el('div', { class: 'report' });
  const state = { filter: 'all', sort: 'paper', open: new Set(), showPaper: false };

  // ---- toolbar ----
  wrap.append(el('div', { class: 'report-bar' },
    el('div', { class: 'report-bar-left' },
      btn('All checks', { kind: 'ghost', cls: 'btn-sm', iconName: 'arrowLeft', onClick: onBack }),
      el('span', { class: 'report-crumb' }, fmtDateTime(rec.at))),
    el('div', { class: 'report-bar-actions' },
      btn('Export CSV', { cls: 'btn-sm', iconName: 'download', onClick: () => exportCsv(results) }),
      btn('Print', { cls: 'btn-sm', iconName: 'printer', onClick: () => window.print() }),
      btn('Run again', { cls: 'btn-sm', kind: 'secondary', iconName: 'refresh', onClick: onRerun }))));

  // ---- head ----
  wrap.append(el('header', { class: 'report-head' },
    el('div', { class: 'report-kicker' }, 'Provenance check'),
    el('h1', { class: 'report-title' }, results.paper ? results.paper.title : (rec.itemTitle || 'Untitled paper')),
    el('p', { class: 'report-meta' },
      plural(results.compared, 'source') + ' compared · ' + plural(results.paperWords.length, 'word') + ' in the paper'
      + (results.biblioTotal ? ' · ' + results.biblioResolved + ' of ' + results.biblioTotal + ' references matched a source' : ''))));

  // ---- verdict ----
  wrap.append(el('section', { class: 'verdict' },
    el('div', { class: 'verdict-icon ' + scoreClass(parseFloat(results.overallPct)) }, icon('shield', 22)),
    el('ul', { class: 'verdict-list' }, (results.verdict || []).map((s) => el('li', {}, s)))));

  // ---- kpis ----
  const kpis = el('section', { class: 'kpis' });
  const kpi = (label, value, sub, cls = '') => el('div', { class: 'kpi ' + cls },
    el('div', { class: 'kpi-value' }, value),
    el('div', { class: 'kpi-label' }, label),
    sub ? el('div', { class: 'kpi-sub' }, sub) : null);
  kpis.append(
    kpi('Overall match', results.overallPct + '%', 'shared wording, common phrases excluded', scoreClass(parseFloat(results.overallPct))),
    kpi('Sources compared', String(results.compared), plural(results.noText, 'source') + ' unreadable'),
    kpi('Flagged sources', String(results.flagged.length), plural(results.watch.length, 'more to review')),
    kpi('Passages without a citation', String(results.uncitedPassages), plural(results.passageCount, 'matched passage')),
    kpi('Common phrasing', results.commonPct + '%', 'shared by many sources, not counted as evidence'));
  wrap.append(kpis);

  // ---- sections ----
  if (results.sections && results.sections.length) {
    const rows = el('div', { class: 'section-rows' });
    for (const s of results.sections) {
      rows.append(el('div', { class: 'section-row' },
        el('span', { class: 'section-name' }, s.name),
        el('span', { class: 'section-track' },
          el('span', { class: 'section-fill ' + scoreClass(s.pct * 100), style: { width: Math.max(1.5, s.pct * 100) + '%' } })),
        el('span', { class: 'section-pct' }, pct(s.pct)),
        el('span', { class: 'section-words' }, plural(s.words, 'word'))));
    }
    wrap.append(el('section', { class: 'block' },
      el('h2', { class: 'block-title' }, 'Where the overlap is'),
      rows));
  }

  // ---- sources ----
  const sourcesSection = el('section', { class: 'block' });
  wrap.append(sourcesSection);

  const counts = {
    all: results.rows.length,
    flagged: results.flagged.length,
    watch: results.watch.length,
    clean: results.rows.length - results.flagged.length - results.watch.length,
  };

  function renderSources() {
    sourcesSection.textContent = '';
    sourcesSection.append(el('div', { class: 'block-head' },
      el('h2', { class: 'block-title' }, 'Sources'),
      el('div', { class: 'block-tools' },
        filterGroup(counts, state.filter, (f) => { state.filter = f; renderSources(); }),
        sortSelect(state.sort, (s) => { state.sort = s; renderSources(); }))));

    if (!results.rows.length) {
      sourcesSection.append(el('p', { class: 'hint' }, 'No source shared a phrase long enough to report.'));
      return;
    }

    let rows = results.rows.slice();
    if (state.filter === 'flagged') rows = rows.filter((r) => results.isFlagLike(r));
    if (state.filter === 'watch') rows = rows.filter((r) => !results.isFlagLike(r) && results.isWatchLike(r));
    if (state.filter === 'clean') rows = rows.filter((r) => !results.isFlagLike(r) && !results.isWatchLike(r));
    if (state.sort === 'reuse') rows.sort((a, b) => b.reusePct - a.reusePct);
    if (state.sort === 'near') rows.sort((a, b) => (b.nearPct || 0) - (a.nearPct || 0));
    if (state.sort === 'title') rows.sort((a, b) => String(a.title).localeCompare(String(b.title)));

    const table = el('div', { class: 'src-table' });
    table.append(el('div', { class: 'src-row src-head' },
      el('span', {}, 'Source'),
      el('span', { class: 'num' }, 'Share of paper'),
      el('span', { class: 'num' }, 'Share of source'),
      el('span', { class: 'num' }, 'Reworded'),
      el('span', { class: 'num' }, 'Uncited')));

    for (const r of rows) {
      const flag = results.isFlagLike(r);
      const watch = !flag && results.isWatchLike(r);
      const status = flag ? 'flag' : watch ? 'watch' : 'ok';
      const id = r.itemId || r.title;
      const open = state.open.has(id);
      const row = el('div', { class: 'src-row ' + status + (open ? ' open' : '') },
        el('button', { class: 'src-name', type: 'button', onclick: () => {
          if (state.open.has(id)) state.open.delete(id); else state.open.add(id);
          renderSources();
        } },
        icon(open ? 'chevronDown' : 'chevronRight', 15),
        el('span', { class: 'src-name-text' },
          el('span', { class: 'src-title' }, r.title),
          el('span', { class: 'src-sub' }, [
            r.year, r.doi ? 'doi:' + r.doi : '', r.basis || '',
            r.nearOnly ? 'reworded text only' : '',
            r.sharedAuthor ? 'shares an author' : '',
          ].filter(Boolean).join(' · ')))),
        el('span', { class: 'num' }, el('span', { class: 'bar' },
          el('span', { class: 'bar-fill ' + status, style: { width: Math.min(100, r.paperPct * 100 * 4) + '%' } }),
          el('span', { class: 'bar-label' }, pct(r.paperPct)))),
        el('span', { class: 'num' }, pct(r.reusePct)),
        el('span', { class: 'num' }, r.nearPct ? pct(r.nearPct, 0) : '—'),
        el('span', { class: 'num' }, r.passages && r.passages.length ? String(r.passages.filter((p) => p.citeStatus === 'none').length) : '—'));
      table.append(row);

      if (open) table.append(el('div', { class: 'src-detail' }, renderPairs(r)));
    }
    sourcesSection.append(table);
  }

  // Attach the helpers the filter uses.
  results.isFlagLike = (r) => results.flagged.includes(r);
  results.isWatchLike = (r) => results.watch.includes(r);
  renderSources();
  wrap.append(sourcesSection);

  // ---- longest passages ----
  if (results.topPassages && results.topPassages.length) {
    const list = el('div', { class: 'passage-list' });
    for (const p of results.topPassages) {
      list.append(el('article', { class: 'passage' },
        el('div', { class: 'passage-head' },
          el('span', { class: 'passage-words' }, plural(p.words, 'word')),
          citeChip(p),
          p.common ? chip('common phrasing', 'tag-chip') : null),
        el('blockquote', { class: 'passage-text' }, p.text),
        el('div', { class: 'passage-source' }, icon('book', 14), el('span', {}, p.source),
          p.provenance ? el('span', { class: 'passage-prov' }, p.provenance) : null)));
    }
    wrap.append(el('section', { class: 'block' },
      el('h2', { class: 'block-title' }, 'Longest matched passages'),
      el('p', { class: 'block-sub' }, 'Each passage is the paper text that matches a source, expanded to full sentences.'),
      list));
  }

  // ---- paraphrases ----
  if (results.paraphrases && results.paraphrases.length) {
    const list = el('div', { class: 'para-list' });
    for (const p of results.paraphrases.slice(0, 10)) {
      list.append(el('div', { class: 'para' },
        el('div', { class: 'para-head' },
          el('span', { class: 'para-sim' }, Math.round(p.sim * 100) + '% of the wording'),
          el('span', { class: 'para-src' }, p.sourceTitle)),
        el('div', { class: 'para-cols' },
          el('div', { class: 'para-col' }, el('div', { class: 'para-label' }, 'Your paper'), el('p', {}, p.paper)),
          el('div', { class: 'para-col' }, el('div', { class: 'para-label' }, 'Source'), el('p', {}, p.source)))));
    }
    wrap.append(el('section', { class: 'block' },
      el('h2', { class: 'block-title' }, 'Possible paraphrases'),
      el('p', { class: 'block-sub' }, 'Sentences in the paper that share most of their content words with a source sentence without copying it verbatim. Read these by hand.'),
      list));
  } else if (results.paraphraseFailed) {
    wrap.append(el('section', { class: 'block' },
      el('h2', { class: 'block-title' }, 'Possible paraphrases'),
      el('p', { class: 'hint' }, 'Paraphrase detection did not finish on this run.')));
  }

  // ---- highlighted paper ----
  const hlSection = el('section', { class: 'block' });
  const hlToggle = btn(state.showPaper ? 'Hide the highlighted paper' : 'Show the paper with matches highlighted', {
    kind: 'secondary', cls: 'btn-sm', iconName: 'eye', onClick: () => {
      state.showPaper = !state.showPaper;
      hlToggle.querySelector('span').textContent = state.showPaper ? 'Hide the highlighted paper' : 'Show the paper with matches highlighted';
      hlSection.querySelector('.hl-body').replaceChildren(...(state.showPaper ? buildHighlight(results) : []));
    },
  });
  hlSection.append(el('div', { class: 'block-head' },
    el('h2', { class: 'block-title' }, 'The paper, highlighted'),
    el('div', { class: 'block-tools' }, hlToggle)),
  el('p', { class: 'block-sub' }, 'Only the parts with matches are shown, with a few words of context. Each colour is one source.'),
  el('div', { class: 'hl-body' }));
  wrap.append(hlSection);

  // ---- notes ----
  const notes = el('section', { class: 'block' });
  const noteBits = [];
  if (results.duplicates && results.duplicates.length) {
    noteBits.push(el('div', { class: 'note-group' },
      el('h3', { class: 'note-title' }, 'Excluded as duplicates or other versions'),
      el('ul', { class: 'plain-list' }, results.duplicates.map((d) => el('li', {}, d.title + ' — ' + d.why)))));
  }
  if (results.noTextList && results.noTextList.length) {
    noteBits.push(el('div', { class: 'note-group' },
      el('h3', { class: 'note-title' }, 'Sources with no readable text'),
      el('ul', { class: 'plain-list' }, results.noTextList.map((t) => el('li', {}, t))),
      el('p', { class: 'hint' }, 'A scanned PDF has no text layer until it is OCR-ed, so it cannot be compared.')));
  }
  if (results.ignoredTagged && results.ignoredTagged.length) {
    noteBits.push(el('div', { class: 'note-group' },
      el('h3', { class: 'note-title' }, 'Skipped because they are tagged provenance:ignore'),
      el('ul', { class: 'plain-list' }, results.ignoredTagged.map((t) => el('li', {}, t)))));
  }
  if (results.minorOverlaps) {
    noteBits.push(el('p', { class: 'hint' }, plural(results.minorOverlaps, 'source') + ' had only short isolated overlaps, below the shortest-run setting, and are not counted.'));
  }
  if (noteBits.length) {
    notes.append(el('h2', { class: 'block-title' }, 'Notes'), ...noteBits);
    wrap.append(notes);
  }

  wrap.append(el('footer', { class: 'report-foot' },
    el('p', {}, 'Provenance compares against the PDFs in your own library, not the whole web. Treat these results as leads for review, not proof.'),
    el('p', { class: 'hint' }, 'Report generated ' + fmtDateTime(rec.at) + '.')));

  return wrap;
}

function scoreClass(pctValue) {
  if (pctValue >= 25) return 'flag';
  if (pctValue >= 10) return 'watch';
  return 'ok';
}

function citeChip(p) {
  if (p.citeStatus === 'cited') return chip('cited: ' + (p.cite && p.cite.text ? p.cite.text : ''), 'cite-cited');
  if (p.citeStatus === 'nearby') return chip('citation nearby: ' + (p.cite && p.cite.text ? p.cite.text : ''), 'cite-nearby');
  if (p.citeStatus === 'different') return chip('cites a different source: ' + (p.cite && p.cite.text ? p.cite.text : ''), 'cite-different');
  return chip('no citation nearby', 'cite-none');
}

function filterGroup(counts, active, onPick) {
  const wrap = el('div', { class: 'filters', role: 'group', 'aria-label': 'Filter sources' });
  for (const [key, label] of [['all', 'All'], ['flagged', 'Flagged'], ['watch', 'Watch'], ['clean', 'Clean']]) {
    wrap.append(el('button', {
      class: 'filter' + (active === key ? ' active' : ''), type: 'button',
      onclick: () => onPick(key),
    }, label, el('span', { class: 'filter-count' }, String(counts[key] || 0))));
  }
  return wrap;
}

function sortSelect(active, onPick) {
  const sel = el('select', { class: 'select select-sm', onchange: (e) => onPick(e.target.value) });
  for (const [v, label] of [['paper', 'Most of the paper'], ['reuse', 'Most of the source'], ['near', 'Most reworded'], ['title', 'Title']]) {
    const o = el('option', { value: v }, label);
    if (v === active) o.selected = true;
    sel.append(o);
  }
  return sel;
}

function renderPairs(r) {
  const wrap = el('div', { class: 'pairs' });
  if (r.nearOnly) {
    wrap.append(el('p', { class: 'hint' }, 'No verbatim overlap long enough to quote, but ' + pct(r.nearPct || 0, 0)
      + ' of the paper\'s content words appear in this source. Read it by hand.'));
    return wrap;
  }
  const pairs = (r.pairs || []).slice(0, 12);
  if (!pairs.length) {
    wrap.append(el('p', { class: 'hint' }, 'No passage pairs to show.'));
    return wrap;
  }
  for (const pr of pairs) {
    const paperSide = pr.paper ? pr.paper.text : '(no counterpart in the paper)';
    const srcSide = pr.source ? pr.source.text : '(the source text could not be read)';
    wrap.append(el('div', { class: 'pair' },
      el('div', { class: 'pair-col' },
        el('div', { class: 'pair-label' }, 'Your paper',
          pr.paper ? el('span', { class: 'pair-words' }, plural(pr.paper.words, 'word')) : null,
          pr.paper ? citeChip(pr.paper) : null),
        el('p', {}, paperSide)),
      el('div', { class: 'pair-col' },
        el('div', { class: 'pair-label' }, 'Source',
          pr.source && pr.source.page ? el('span', { class: 'pair-page' }, 'page ' + pr.source.page) : null),
        el('p', {}, srcSide))));
  }
  return wrap;
}

function buildHighlight(results) {
  const { owner, ranges } = highlightRanges(results);
  const out = [];
  const legend = el('div', { class: 'hl-legend' });
  const shown = new Set();
  for (const r of ranges) for (let i = r.start; i < r.end; i++) if (owner[i] >= 0) shown.add(owner[i]);
  for (const idx of [...shown].sort((a, b) => a - b).slice(0, 6)) {
    legend.append(el('span', { class: 'hl-key' },
      el('span', { class: 'hl-swatch hl-' + (idx % 6) }),
      el('span', {}, results.rows[idx].title)));
  }
  out.push(legend);

  for (const r of ranges.slice(0, 40)) {
    const p = el('p', { class: 'hl-para' });
    let prevEnd = results.paperOffsets[r.start];
    for (let i = r.start; i < r.end; i++) {
      const off = results.paperOffsets[i];
      const gap = results.paperText.slice(prevEnd, off);
      if (gap) p.append(document.createTextNode(gap.replace(/\s+/g, ' ')));
      const word = results.paperWords[i];
      const own = owner[i];
      if (own >= 0) {
        p.append(el('mark', { class: 'hl hl-' + (own % 6), title: results.rows[own].title }, word));
      } else {
        p.append(document.createTextNode(word));
      }
      prevEnd = off + word.length;
    }
    out.push(p);
  }
  if (ranges.length > 40) out.push(el('p', { class: 'hint' }, 'Showing the first 40 matched regions.'));
  return out;
}

function exportCsv(results) {
  const rows = [['Kind', 'Source', 'Share of paper %', 'Share of source %', 'Reworded %', 'Words', 'Citation', 'Text'].map(csv).join(',')];
  for (const r of results.rows) {
    rows.push(['source', r.title, (r.paperPct * 100).toFixed(1), (r.reusePct * 100).toFixed(1),
      ((r.nearPct || 0) * 100).toFixed(1), '', '', r.doi || ''].map(csv).join(','));
    for (const p of r.passages || []) {
      rows.push(['passage', r.title, '', '', '', p.words, p.citeStatus + (p.cite && p.cite.text ? ' ' + p.cite.text : ''), p.text].map(csv).join(','));
    }
  }
  for (const p of results.paraphrases || []) {
    rows.push(['paraphrase', p.sourceTitle, '', '', (p.sim * 100).toFixed(0), '', '', p.paper + ' || ' + p.source].map(csv).join(','));
  }
  const blob = new Blob([rows.join('\n')], { type: 'text/csv' });
  downloadBlob(blob, 'provenance-report-' + new Date().toISOString().slice(0, 10) + '.csv');
  toast('Report exported as CSV', 'success');
}

function csv(v) {
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
