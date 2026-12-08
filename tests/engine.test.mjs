// Unit tests for the matching engine and the check pipeline.
// Run with: npm test   (node --test tests/)

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveCfg, DEFAULTS, prepareText, tokenizeDetailed, hashGramCombined,
  gramHashArray, coveredCount, mergePassages, findCitation, citeStatus,
  parseBibliography, resolveBibliography, bibliographyCutIndex, splitSections,
  sectionScores, buildVerdict, sourceKey, normTitle, findPageForSnippet,
  splitUnits, contentStems,
} from '../js/engine.js';
import { runCheck, highlightRanges } from '../js/check.js';

const cfg = resolveCfg(DEFAULTS);

// A paragraph used as the "source" in the end-to-end test.
const SOURCE_TEXT = `Attention mechanisms have become an integral part of compelling
sequence modeling and transduction models in various tasks, allowing modeling of
dependencies without regard to their distance in the input or output sequences.
In all but a few cases, however, such attention mechanisms are used in conjunction
with a recurrent network. We propose a new simple network architecture, the
Transformer, based solely on attention mechanisms, dispensing with recurrence and
convolutions entirely. Experiments on two machine translation tasks show these
models to be superior in quality while being more parallelizable and requiring
significantly less time to train.`;

test('resolveCfg clamps out-of-range values instead of trusting them', () => {
  const c = resolveCfg({ ngram: 0, minRunWords: 999, maxPassages: -3, flagThresholdPct: 'x' });
  assert.equal(c.ngram, 4);
  assert.equal(c.minRunWords, 60);
  assert.equal(c.maxPassages, 1);
  assert.equal(c.flagThresholdPct, DEFAULTS.flagThresholdPct);
});

test('prepareText repairs PDF artifacts and joins hyphenated line breaks', () => {
  const out = prepareText('hyphen-\nated word\u00AD with\u00A0space \uFB01le', cfg);
  assert.match(out, /hyphenated word with space file/);
});

test('prepareText normalizes Arabic without touching other scripts', () => {
  const out = prepareText('\u0627\u0644\u0639\u0644\u0648\u0645 \u0623\u062D\u0645\u062F \u0645\u062D\u0645\u0651\u062F', cfg);
  assert.ok(out.includes('\u0627\u062D\u0645\u062F'), 'alef with hamza folds to alef');
  assert.ok(!/[\u064B-\u0652]/.test(out), 'harakat are removed');
  assert.ok(!out.includes('\u0640'), 'tatweel is removed');
});

test('prepareText cuts the bibliography only past the 40% mark', () => {
  const body = 'Intro text. '.repeat(40);
  const text = body + '\nReferences\n[1] A. Author. A title. 2019.\n[2] B. Author. Another title. 2020.';
  const cut = bibliographyCutIndex(text);
  assert.ok(cut > text.length * 0.4);
  const prepared = prepareText(text, cfg);
  assert.ok(!prepared.includes('Another title'));
});

test('tokenizeDetailed keeps offsets that line up with the original text', () => {
  const text = 'Alpha beta, gamma!';
  const to = tokenizeDetailed(text);
  assert.deepEqual(to.words, ['Alpha', 'beta', 'gamma']);
  for (let i = 0; i < to.words.length; i++) {
    assert.equal(text.slice(to.offsets[i], to.offsets[i] + to.words[i].length), to.words[i]);
  }
});

test('gram hashes are stable and fit in 53 bits', () => {
  const a = hashGramCombined('the quick brown fox jumps over the lazy dog');
  const b = hashGramCombined('the quick brown fox jumps over the lazy dog');
  assert.equal(a, b);
  assert.ok(Number.isSafeInteger(a));
  assert.notEqual(a, hashGramCombined('the quick brown fox jumps over the lazy cat'));
});

test('gramHashArray length follows the word count', () => {
  const words = 'a b c d e f g h i j'.split(' ');
  assert.equal(gramHashArray(words, 8).length, 3);
  assert.equal(gramHashArray(words.slice(0, 3), 8).length, 0);
});

test('coveredCount counts words, not gram positions', () => {
  // Five consecutive positions with n=8 cover 12 words, not 5.
  assert.equal(coveredCount([0, 1, 2, 3, 4], 8), 12);
  assert.equal(coveredCount([0, 4], 8), 12);
  assert.equal(coveredCount([], 8), 0);
});

test('mergePassages expands a run to sentence boundaries', () => {
  const text = 'First sentence here. Second one carries the matched words inside it. Third ends.';
  const to = tokenizeDetailed(text);
  const n = 3;
  const hashes = gramHashArray(to.lwords, n);
  const target = hashGramCombined(to.lwords.slice(4, 7).join(' '));
  const pos = [];
  for (let i = 0; i < hashes.length; i++) if (hashes[i] === target) pos.push(i);
  const [p] = mergePassages(pos, to, n);
  assert.ok(p.words >= 3);
  assert.match(p.text, /Second one carries the matched words/);
});

test('findCitation finds numbered, narrative and parenthetical citations', () => {
  assert.equal(findCitation('as shown before [12].', 0).numeric, true);
  const narrative = findCitation('Vaswani et al. (2017) showed this.', 0);
  assert.equal(narrative.year, '2017');
  const paren = findCitation('this was shown (Vaswani et al., 2017).', 0);
  assert.equal(paren.year, '2017');
  assert.equal(findCitation('nothing here at all.', 0).found, false);
});

test('citeStatus separates cited, nearby, different and none', () => {
  const biblio = { map: new Map([[12, 'd:10.1/a'], [13, 'd:10.1/b']]) };
  assert.equal(citeStatus({ found: false }, '2017', ['vaswani'], biblio, 'd:10.1/a'), 'none');
  assert.equal(citeStatus({ found: true, numeric: true, text: '[12]' }, '', [], biblio, 'd:10.1/a'), 'cited');
  assert.equal(citeStatus({ found: true, numeric: true, text: '[13]' }, '', [], biblio, 'd:10.1/a'), 'different');
  assert.equal(citeStatus({ found: true, numeric: true, text: '[99]' }, '', [], biblio, 'd:10.1/a'), 'nearby');
  assert.equal(citeStatus({ found: true, text: '(Vaswani et al., 2017)', year: '2017', author: 'Vaswani' }, '2017', ['vaswani'], null, 'x'), 'cited');
  assert.equal(citeStatus({ found: true, text: '(Smith, 2001)', year: '2001', author: 'Smith' }, '2017', ['vaswani'], null, 'x'), 'nearby');
});

test('parseBibliography reads numbered entries and their DOIs', () => {
  const tail = `References
[1] A. Vaswani et al. Attention is all you need. In NeurIPS, 2017. doi:10.5555/3295222.3295349
[2] J. Devlin, M. Chang. BERT: Pre-training of deep bidirectional transformers. 2019.
[3] L. Mansour. Reporting practice in small datasets. 2022.`;
  const entries = parseBibliography(tail);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].num, 1);
  assert.equal(entries[0].doi, '10.5555/3295222.3295349');
  assert.equal(entries[0].year, '2017');
  assert.equal(entries[1].year, '2019');
});

test('resolveBibliography matches by DOI, then title, and refuses ambiguity', () => {
  const metas = [
    { key: 'd:10.1/a', doi: '10.1/a', normTitle: normTitle('Attention is all you need'), year: '2017', authors: ['Vaswani'] },
    { key: 't:two', doi: '', normTitle: normTitle('A second paper about models'), year: '2019', authors: ['Devlin'] },
    { key: 't:three', doi: '', normTitle: normTitle('A second paper about models'), year: '2019', authors: ['Devlin'] },
  ];
  const entries = [
    { num: 1, doi: '10.1/a', title: '', year: '', firstAuthor: '' },
    { num: 2, doi: '', title: 'A second paper about models', year: '2019', firstAuthor: '' },
    { num: 3, doi: '', title: '', year: '2019', firstAuthor: 'Devlin' },
  ];
  const res = resolveBibliography(entries, metas);
  assert.equal(res.map.get(1), 'd:10.1/a');
  assert.equal(res.map.has(2), false, 'two candidates means unresolved');
  assert.equal(res.map.has(3), false, 'two candidates means unresolved');
  assert.equal(res.total, 3);
  assert.equal(res.resolved, 1);
});

test('splitSections finds headings and front matter', () => {
  const text = ('Front matter line one and a few more words here.\nFront matter line two follows.\n').repeat(6)
    + 'Introduction\n' + 'word '.repeat(60) + '\nMethods\n' + 'word '.repeat(60)
    + '\nDiscussion\n' + 'word '.repeat(60);
  const to = tokenizeDetailed(text);
  const sections = splitSections(to);
  const names = sections.map((s) => s.name);
  assert.ok(names.includes('Introduction'));
  assert.ok(names.includes('Methods'));
  assert.ok(names.includes('Discussion'));
  assert.equal(names[0], 'Front matter');
});

test('sectionScores reports the matched share of each section', () => {
  const text = 'Introduction\n' + 'alpha '.repeat(30) + '\nMethods\n' + 'beta '.repeat(30);
  const to = tokenizeDetailed(text);
  const sections = splitSections(to);
  const n = 4;
  const grams = gramHashArray(to.lwords, n);
  // Everything in the second section matched, nothing in the first.
  const introEnd = sections.find((s) => s.name === 'Introduction').wordEnd;
  const matched = new Set();
  for (let i = 0; i < grams.length; i++) if (i >= introEnd) matched.add(i);
  const scores = sectionScores(to, sections, matched, n);
  const intro = scores.find((s) => s.name === 'Introduction');
  const methods = scores.find((s) => s.name === 'Methods');
  assert.ok(intro.pct < 0.1, 'nothing matched in the introduction');
  assert.ok(methods.pct > 0.8, 'the methods section is mostly matched');
});

test('sourceKey prefers the DOI and falls back to the title', () => {
  assert.equal(sourceKey(' 10.1/ABC ', 'x'), 'd:10.1/abc');
  assert.equal(sourceKey('', 'A  Title!'), 't:a title');
  assert.equal(sourceKey('', ''), null);
});

test('findPageForSnippet locates the page that holds a passage', () => {
  const pages = ['nothing here', 'the transformer is based solely on attention mechanisms', 'more text'];
  assert.equal(findPageForSnippet(pages, 'based solely on attention mechanisms'), 2);
  assert.equal(findPageForSnippet(pages, 'short'), null);
});

test('splitUnits windows long punctuation-less runs', () => {
  const units = splitUnits('word '.repeat(120), 10);
  assert.ok(units.length > 1);
  for (const u of units) assert.ok(u.split(' ').length <= 40);
});

test('contentStems drops stopwords, numbers and short tokens', () => {
  const stems = contentStems(['the', 'models', 'are', '12', 'of', 'attention', 'mechanism']);
  assert.ok(!stems.includes('the'));
  assert.ok(!stems.includes('12'));
  assert.ok(stems.includes('model'), 'plural folds to the singular stem');
});

test('runCheck reports overlap, citations and the duplicate filter end to end', async () => {
  const copied = SOURCE_TEXT.split('\n').join(' ').split('. ').slice(0, 2).join('. ') + '.';
  const own = ('My own analysis of the results is written from scratch and shares no wording with '
    + 'any of the sources in this library, because it describes what I measured myself. ').repeat(3);
  const paper = { title: 'My draft', doi: '', authors: [], text: 'Introduction\n\n' + copied + '\n\n' + own + '\n' };
  const sources = [
    { id: 'a', fileId: 'f1', title: 'Attention is all you need', year: '2017', authors: ['Vaswani'], tags: [] },
    { id: 'b', fileId: 'f2', title: 'Something unrelated', year: '2019', authors: ['Doe'], tags: [] },
  ];
  const res = await runCheck({
    paper,
    sources,
    cfg,
    readText: async (src) => ({
      text: src.id === 'a' ? SOURCE_TEXT : 'An unrelated paper about soil chemistry and crop yields in the Nile delta.',
      pages: ['page'],
    }),
  });
  assert.equal(res.compared, 2);
  assert.equal(res.rows.length, 1, 'only the copied source is reported');
  assert.equal(res.rows[0].title, 'Attention is all you need');
  assert.ok(res.rows[0].paperPct > 0.3, 'the copied half of the draft is found');
  assert.ok(parseFloat(res.overallPct) > 20);
  assert.equal(res.duplicates.length, 0, 'a mixed draft is not treated as a version of its source');
  assert.ok(res.verdict.length >= 2);
  assert.equal(res.flagged.length, 1);
});

test('runCheck excludes the checked paper itself and other versions', async () => {
  const paper = { title: 'Attention is all you need', doi: '10.1/x', authors: [], text: SOURCE_TEXT };
  const res = await runCheck({
    paper,
    sources: [{ id: 'a', fileId: 'f1', title: 'Attention is all you need', doi: '10.1/x', year: '2017', authors: [], tags: [] }],
    cfg,
    readText: async () => ({ text: SOURCE_TEXT, pages: ['p'] }),
  });
  assert.equal(res.compared, 0);
  assert.equal(res.duplicates.length, 1);
  assert.match(res.duplicates[0].why, /copy of the checked paper/);
});

test('runCheck honours the provenance:ignore tag', async () => {
  const res = await runCheck({
    paper: { title: 'x', text: SOURCE_TEXT },
    sources: [{ id: 'a', fileId: 'f1', title: 'Ignored', tags: ['provenance:ignore'] }],
    cfg,
    readText: async () => ({ text: SOURCE_TEXT, pages: ['p'] }),
  });
  assert.equal(res.ignoredTagged.length, 1);
  assert.equal(res.compared, 0);
});

test('highlightRanges groups matched words into readable windows', () => {
  const res = {
    paperWords: 'one two three four five six seven eight nine ten'.split(' '),
    paperOffsets: [0, 4, 8, 14, 19, 24, 30, 35, 41, 47],
    rows: [{ matchedPos: [2] }],
    cfg: { ngram: 2 },
  };
  const { owner, ranges } = highlightRanges(res, 2);
  assert.equal(owner[2] >= 0, true);
  assert.equal(ranges.length, 1);
  assert.ok(ranges[0].start <= 2 && ranges[0].end >= 4);
});

test('buildVerdict does not claim every passage is cited when one is not', () => {
  const v = buildVerdict({
    overallPct: '12.0', compared: 2, flagged: [], watch: [], uncitedPassages: 1,
    differentPassages: 0, passageCount: 3, rows: [], commonPct: '0.0', minorOverlaps: 0,
    noText: 0, duplicates: [],
  });
  assert.ok(v.some((line) => /no citation nearby/.test(line)));
  assert.ok(!v.some((line) => /Every matched passage is cited/.test(line)));
});
