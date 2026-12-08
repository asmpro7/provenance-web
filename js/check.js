// Runs a check: read every source, fingerprint it, match it against the paper,
// and assemble the same result shape the plugin's report uses.
//
// Everything that touches storage or PDFs is injected (readText, fpGet, fpPut)
// so this module stays testable and the UI owns the I/O policy.

import {
  gramHashArray, gramsOf, contentStems, prepareText, tokenizeDetailed, normTitle,
  sourceKey, buildPostings, buildMatch, isMinorMatch, isProbableVersion,
  coveredCount, attributePassages, paraphraseLocal, splitSections, sectionScores,
  buildVerdict, extractBibliography, parseBibliography, resolveBibliography,
  findPageForSnippet, hashesToString, stringToHashes, NEAR_NGRAM,
} from './engine.js';

const INDEX_SAVE_EVERY = 25;
const PAGE_SOURCES_MAX = 8;
const TOP_PASSAGES = 10;

function emptyResult(paper) {
  return {
    paper,
    rows: [], paperWords: [], paperText: paper.text || '', paperOffsets: [],
    compared: 0, noText: 0, noTextList: [], duplicates: [], paraphrases: [],
    paraphraseFailed: false, overall: 0, overallPct: '0.0', commonPct: '0.0',
    topPassages: [], passageCount: 0, uncitedPassages: 0, differentPassages: 0,
    ignoredTagged: [], biblioTotal: 0, biblioResolved: 0, citedOnlyNote: '',
    minorOverlaps: 0, flagged: [], watch: [], sections: [], cancelled: false,
    verdict: [], startedAt: Date.now(), finishedAt: Date.now(),
  };
}

export async function runCheck({
  paper,
  sources,
  cfg,
  onProgress = () => {},
  isCancelled = () => false,
  readText,
  fpGet = async () => null,
  fpPut = async () => {},
}) {
  const n = cfg.ngram;
  const results = emptyResult(paper);

  onProgress({ stage: 'reading the paper text', pct: 2 });
  const originalText = paper.text || '';
  if (!originalText.trim()) {
    results.error = 'The paper has no readable text.';
    return results;
  }
  const to = tokenizeDetailed(prepareText(originalText, cfg));
  to.gramHashes = gramHashArray(to.lwords, n);
  to.grams = new Set(to.gramHashes);
  to.gramCount = Math.max(1, to.gramHashes.length);
  to.cwHashes = gramHashArray(contentStems(to.lwords), NEAR_NGRAM);
  to.cwSet = new Set(to.cwHashes);
  to.cwCount = Math.max(1, to.cwSet.size);
  results.paperWords = to.words;
  results.paperText = to.text;
  results.paperOffsets = to.offsets;

  const paperAuthors = (paper.authors || []).map((a) => String(a).toLowerCase());
  const paperDOI = String(paper.doi || '').toLowerCase().trim();
  const paperTitle = normTitle(paper.title || '');

  const unionMatched = new Set();
  const unionHashes = new Set();
  to.unionMatched = unionMatched;
  to.unionHashes = unionHashes;

  // ---- duplicates and scope filtering -------------------------------------
  const metas = [];
  const duplicates = [];
  const ignoredTagged = [];
  const seenKeys = new Set();
  const kept = [];
  for (const src of sources) {
    const tags = src.tags || [];
    if (tags.includes('provenance:ignore')) {
      ignoredTagged.push(src.title || '(untitled)');
      continue;
    }
    const doi = String(src.doi || '').toLowerCase().trim();
    const t = normTitle(src.title || '');
    const key = sourceKey(doi, src.title);
    metas.push({ key, doi, normTitle: t, year: String(src.year || '').slice(0, 4), authors: src.authors || [] });
    if (cfg.excludeDuplicates) {
      if ((paperDOI && doi && doi === paperDOI) || (paperTitle && t && t === paperTitle)) {
        duplicates.push({ title: src.title || '(untitled)', why: 'copy of the checked paper' });
        continue;
      }
      if (key && seenKeys.has(key)) {
        duplicates.push({ title: src.title || '(untitled)', why: 'duplicate copy of another source' });
        continue;
      }
    }
    if (key) seenKeys.add(key);
    kept.push(src);
  }
  results.duplicates = duplicates;
  results.ignoredTagged = ignoredTagged;

  // ---- numbered citations through the paper's own reference list ----------
  let biblio = { map: new Map(), total: 0, resolved: 0 };
  if (cfg.excludeBibliography) {
    const entries = parseBibliography(extractBibliography(originalText));
    biblio = resolveBibliography(entries, metas);
    results.biblioTotal = biblio.total;
    results.biblioResolved = biblio.resolved;
  }

  // ---- read and fingerprint the sources -----------------------------------
  const fps = new Array(kept.length).fill(null);
  let done = 0;
  let sinceSave = 0;
  onProgress({ stage: 'reading ' + kept.length + ' source' + (kept.length === 1 ? '' : 's'), pct: 5, done: 0, total: kept.length });

  for (let i = 0; i < kept.length; i++) {
    if (isCancelled()) { results.cancelled = true; return results; }
    const src = kept[i];
    let fp = null;
    try {
      const cached = await fpGet(src, n);
      if (cached && cached.n === n && cached.len >= 200) {
        fp = {
          hashes: stringToHashes(cached.h),
          cwHashes: stringToHashes(cached.c || ''),
          rto: null,
          basis: cached.basis || 'full text (indexed)',
          fromCache: true,
        };
      }
    } catch { /* a cache miss is not an error */ }

    if (!fp) {
      let text = '';
      let pages = null;
      let readError = null;
      try {
        const r = await readText(src);
        text = (r && r.text) || '';
        pages = (r && r.pages) || null;
      } catch (e) {
        readError = e && e.message ? e.message : String(e);
      }
      if (!text.trim()) {
        fps[i] = { hashes: new Set(), cwHashes: new Set(), rto: null, basis: 'no readable text', unreadable: !!readError };
        done++;
        onProgress({ stage: 'reading sources', pct: 5 + (55 * done) / Math.max(1, kept.length), done, total: kept.length });
        continue;
      }
      const rto = tokenizeDetailed(prepareText(text, cfg));
      fp = {
        hashes: gramsOf(rto.lwords, n),
        cwHashes: gramsOf(contentStems(rto.lwords), NEAR_NGRAM),
        rto,
        pages,
        basis: pages ? 'full text (' + pages.length + ' pages)' : 'full text',
        fromCache: false,
      };
      try {
        await fpPut(src, n, {
          n,
          len: rto.lwords.length,
          h: hashesToString(fp.hashes),
          c: hashesToString(fp.cwHashes),
          basis: fp.basis,
        });
        if (++sinceSave >= INDEX_SAVE_EVERY) sinceSave = 0;
      } catch { /* the cache is an optimization, not a requirement */ }
    }
    fps[i] = fp;
    done++;
    onProgress({ stage: 'reading sources', pct: 5 + (55 * done) / Math.max(1, kept.length), done, total: kept.length });
  }

  let compared = 0;
  for (const fp of fps) {
    if (!fp || !fp.hashes.size) {
      results.noText++;
      continue;
    }
    compared++;
  }
  results.compared = compared;

  // ---- match ---------------------------------------------------------------
  onProgress({ stage: 'matching ' + compared + ' source' + (compared === 1 ? '' : 's'), pct: 62 });
  if (isCancelled()) { results.cancelled = true; return results; }
  const { srcInfo } = buildPostings(to, fps, cfg);

  const rows = [];
  let minorOverlaps = 0;
  const df = new Map();

  for (let i = 0; i < kept.length; i++) {
    if (isCancelled()) { results.cancelled = true; return results; }
    const info = srcInfo[i];
    if (!info) continue;
    const src = kept[i];
    const fp = fps[i];
    const srcYear = String(src.year || '').slice(0, 4);
    const srcAuthors = src.authors || [];
    const key = sourceKey(src.doi, src.title);

    const nearPct = cfg.nearMatchEnabled ? info.cwHit / to.cwCount : 0;
    let m = null;
    if (info.matchedPos.length) {
      m = buildMatch(to, info.matchedPos, info.refHit, fp.hashes.size,
        { year: srcYear, authors: srcAuthors, key, biblio }, cfg, fp.rto);
      if (m && !fp.rto) {
        // A cached fingerprint has no text; re-read this source once so the
        // side-by-side view has the source's own passages.
        try {
          const r = await readText(src);
          const text = (r && r.text) || '';
          if (text.trim()) {
            const rto = tokenizeDetailed(prepareText(text, cfg));
            const mp = [];
            for (let p = 0; p < to.gramHashes.length; p++) {
              if (fp.hashes.has(to.gramHashes[p])) mp.push(p);
            }
            m = buildMatch(to, mp, info.refHit, fp.hashes.size,
              { year: srcYear, authors: srcAuthors, key, biblio }, cfg, rto);
            fp.rto = rto;
            fp.pages = (r && r.pages) || fp.pages;
          }
        } catch { /* keep the fingerprint-only match */ }
      }
    }

    if (m && isMinorMatch(m, cfg)) {
      minorOverlaps++;
      m = null;
    }

    const sharedAuthor = srcAuthors.some((a) => a && paperAuthors.includes(String(a).toLowerCase()));
    const rowTitle = src.title || '(untitled)';
    const rowSrcText = fp.rto ? fp.rto.text : (src.abstract || '');

    if (!m) {
      if (nearPct * 100 >= cfg.nearWatchPct) {
        rows.push({
          itemId: src.id, title: rowTitle, year: srcYear, doi: src.doi || '',
          sharedAuthor, paperPct: 0, reusePct: 0, matchedCount: 0, matchedPos: [],
          passages: [], pairs: [], uncited: 0, nearPct, nearOnly: true,
          basis: fp.basis + ' - reworded text only', srcText: rowSrcText,
          pages: fp.pages || null,
        });
      }
      continue;
    }

    if (isProbableVersion(m.paperPct, m.reusePct)) {
      duplicates.push({ title: rowTitle, why: 'probable version of the checked paper' });
      continue;
    }

    for (const p of m.matchedPos) {
      unionMatched.add(p);
      unionHashes.add(to.gramHashes[p]);
      df.set(to.gramHashes[p], (df.get(to.gramHashes[p]) || 0) + 1);
    }
    rows.push({
      itemId: src.id, title: rowTitle, year: srcYear, doi: src.doi || '',
      sharedAuthor, paperPct: m.paperPct, reusePct: m.reusePct, matchedCount: m.matchedCount,
      matchedPos: m.matchedPos, passages: m.passages, pairs: m.pairs, uncited: m.uncited,
      nearPct, basis: fp.basis, srcText: rowSrcText, pages: fp.pages || null,
    });
  }
  results.minorOverlaps = minorOverlaps;
  results.noTextList = kept.filter((s, i) => !fps[i] || !fps[i].hashes.size).slice(0, 15)
    .map((s, i) => (s.title || '(untitled)') + (fps[i] && fps[i].unreadable
      ? ' (unreadable: corrupt, encrypted or image-only)' : ' (no readable text)'));

  // ---- common phrases ------------------------------------------------------
  const commonDf = Math.max(3, Math.ceil(compared * 0.3));
  const allPassages = [];
  for (const r of rows) {
    for (const p of r.passages) {
      const g0 = p.wordStart;
      const g1 = Math.max(g0, p.wordEnd - n + 1);
      let hi = 0;
      for (let g = g0; g < g1; g++) if ((df.get(to.gramHashes[g]) || 0) >= commonDf) hi++;
      p.common = hi / Math.max(1, g1 - g0) > 0.6;
    }
    for (const p of r.passages) {
      allPassages.push({
        source: r.title, itemId: r.itemId, text: p.text, words: p.words,
        wordStart: p.wordStart, wordEnd: p.wordEnd, cite: p.cite, citeStatus: p.citeStatus,
        common: !!p.common,
      });
    }
  }
  const commonPos = [];
  for (const p of unionMatched) if ((df.get(to.gramHashes[p]) || 0) >= commonDf) commonPos.push(p);
  commonPos.sort((a, b) => a - b);
  results.commonPct = (coveredCount(commonPos, n) / Math.max(1, to.lwords.length) * 100).toFixed(1);

  // Dampen the scores: phrasing shared by many sources is field-standard
  // wording, not evidence against this paper.
  for (const r of rows) {
    const keptPos = [];
    let commonInRow = 0;
    for (const p of (r.matchedPos || [])) {
      if ((df.get(to.gramHashes[p]) || 0) >= commonDf) commonInRow++;
      else keptPos.push(p);
    }
    r.commonGrams = commonInRow;
    r.paperPct = coveredCount(keptPos, n) / Math.max(1, to.lwords.length);
  }

  rows.sort((a, b) => b.paperPct - a.paperPct || (b.nearPct || 0) - (a.nearPct || 0) || b.reusePct - a.reusePct);
  allPassages.sort((a, b) => b.words - a.words);
  results.topPassages = allPassages.slice(0, TOP_PASSAGES);
  attributePassages(results.topPassages, rows, n);

  // ---- paraphrase (fully local) -------------------------------------------
  if (cfg.paraphraseEnabled && to.lwords.length) {
    onProgress({ stage: 'looking for paraphrases', pct: 88 });
    try {
      results.paraphrases = paraphraseLocal(to, rows, cfg);
    } catch {
      results.paraphraseFailed = true;
    }
  }

  // ---- scores --------------------------------------------------------------
  const flagAt = cfg.flagThresholdPct / 100;
  const watchAt = cfg.watchThresholdPct / 100;
  const sFlagAt = cfg.sourceFlagPct / 100;
  const sWatchAt = cfg.sourceWatchPct / 100;
  const nearFlagAt = (cfg.nearMatchEnabled ? cfg.nearFlagPct : 101) / 100;
  const nearWatchAt = (cfg.nearMatchEnabled ? cfg.nearWatchPct : 101) / 100;
  const isFlag = (r) => r.paperPct >= flagAt || r.reusePct >= sFlagAt || (r.nearPct || 0) >= nearFlagAt;
  const isWatch = (r) => !isFlag(r) && (r.paperPct >= watchAt || r.reusePct >= sWatchAt || (r.nearPct || 0) >= nearWatchAt);

  const nonCommonPos = [];
  for (const p of unionMatched) if ((df.get(to.gramHashes[p]) || 0) < commonDf) nonCommonPos.push(p);
  nonCommonPos.sort((a, b) => a - b);
  const overall = coveredCount(nonCommonPos, n) / Math.max(1, to.lwords.length);

  // ---- source page numbers -------------------------------------------------
  onProgress({ stage: 'mapping passages to source pages', pct: 93 });
  let pageSources = 0;
  for (const r of rows) {
    if (pageSources >= PAGE_SOURCES_MAX) break;
    if (!r.pages || !r.pairs || !r.pairs.length) continue;
    pageSources++;
    for (const pr of r.pairs) {
      if (pr.source && pr.source.text) {
        const pg = findPageForSnippet(r.pages, pr.source.text);
        if (pg) pr.source.page = pg;
      }
    }
  }

  results.rows = rows;
  results.overall = overall;
  results.overallPct = (overall * 100).toFixed(1);
  results.passageCount = allPassages.length;
  results.uncitedPassages = allPassages.filter((p) => p.citeStatus === 'none').length;
  results.differentPassages = allPassages.filter((p) => p.citeStatus === 'different').length;
  results.flagged = rows.filter(isFlag);
  results.watch = rows.filter(isWatch);
  const sections = splitSections(to);
  results.sections = sections.length >= 2 ? sectionScores(to, sections, unionMatched, n) : [];
  results.verdict = buildVerdict(results);
  results.finishedAt = Date.now();
  onProgress({ stage: 'done', pct: 100 });
  return results;
}

// Highlight ranges for the paper: each matched word run plus context, merged
// when the windows would touch. Returns [{startWord, endWord, owner}] where
// owner indexes into rows (null for context-only).
export function highlightRanges(results, ctx = 20) {
  const owner = new Array(results.paperWords.length).fill(-1);
  results.rows.forEach((r, idx) => {
    if (!r.matchedPos) return;
    const n = results.cfg ? results.cfg.ngram : 8;
    for (const p of r.matchedPos) {
      for (let w = p; w < Math.min(owner.length, p + n); w++) {
        if (owner[w] < 0) owner[w] = idx;
      }
    }
  });
  const ranges = [];
  let i = 0;
  while (i < owner.length) {
    if (owner[i] < 0) { i++; continue; }
    let last = i;
    let j = i;
    while (j < owner.length) {
      if (owner[j] >= 0) last = j;
      else if (j - last > ctx * 2) break;
      j++;
    }
    const start = Math.max(0, i - ctx);
    const end = Math.min(owner.length, last + ctx + 1);
    ranges.push({ start, end });
    i = j;
  }
  return { owner, ranges };
}
