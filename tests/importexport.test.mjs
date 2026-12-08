// Unit tests for import/export formats.
// Run with: npm test   (node --test tests/)

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseRis, itemsToRis, parseBibtex, itemsToBibtex, itemsToCsv, parseCsv,
  csvCell, detectFormat, slug, stamp,
} from '../js/importexport.js';

const ITEMS = [
  {
    id: 'i1',
    title: 'Attention Is All You Need',
    authors: [{ first: 'Ashish', last: 'Vaswani' }, { first: 'Noam', last: 'Shazeer' }],
    year: '2017', type: 'conferencePaper', publication: 'NeurIPS',
    volume: '30', issue: '', pages: '5998-6008', publisher: 'Curran',
    doi: '10.5555/3295222.3295349', url: 'https://arxiv.org/abs/1706.03762',
    abstract: 'The dominant sequence transduction models are based on complex recurrent or convolutional neural networks.',
    tags: ['transformers', 'attention'], notes: '', date: '2017-06-12',
  },
  {
    id: 'i2',
    title: 'BERT: Pre-training of Deep Bidirectional Transformers',
    authors: [{ first: 'Jacob', last: 'Devlin' }],
    year: '2019', type: 'preprint', publication: 'arXiv', volume: '', issue: '',
    pages: '', publisher: '', doi: '', url: '', abstract: '', tags: [], notes: 'reading notes: chapter 3',
    date: '2019-05-24',
  },
];

test('RIS round trip keeps the fields that matter', () => {
  const back = parseRis(itemsToRis(ITEMS));
  assert.equal(back.length, 2);
  assert.equal(back[0].title, 'Attention Is All You Need');
  assert.equal(back[0].doi, '10.5555/3295222.3295349');
  assert.equal(back[0].year, '2017');
  assert.deepEqual(back[0].authors.map((a) => a.last), ['Vaswani', 'Shazeer']);
  assert.equal(back[0].pages, '5998-6008');
  assert.deepEqual(back[0].tags, ['transformers', 'attention']);
  assert.equal(back[1].type, 'preprint');
  assert.match(back[1].notes, /chapter 3/);
});

test('RIS parser tolerates a DOI-only record and CRLF line endings', () => {
  const text = 'TY  - JOUR\r\nDO  - 10.1038/nature12373\r\nER  - \r\n';
  const [rec] = parseRis(text);
  assert.equal(rec.doi, '10.1038/nature12373');
  assert.equal(rec.type, 'journalArticle');
});

test('RIS parser strips a doi.org URL out of the DOI field', () => {
  const [rec] = parseRis('TY  - JOUR\nTI  - T\nDO  - https://doi.org/10.1/ABC\nER  - \n');
  assert.equal(rec.doi, '10.1/ABC');
});

test('BibTeX round trip keeps title, authors, year and DOI', () => {
  const back = parseBibtex(itemsToBibtex(ITEMS));
  assert.equal(back.length, 2);
  assert.equal(back[0].title, 'Attention Is All You Need');
  assert.equal(back[0].doi, '10.5555/3295222.3295349');
  assert.equal(back[0].year, '2017');
  assert.deepEqual(back[0].authors.map((a) => a.last), ['Vaswani', 'Shazeer']);
  assert.equal(back[1].title, ITEMS[1].title);
});

test('BibTeX parser handles braces, quoted values and LaTeX escapes', () => {
  const src = `@article{key1,
    title = {Nanometre-scale thermometry in a {living} cell},
    author = {Kucsko, G. and Maurer, P. and Yao, N. Y.},
    journal = {Nature},
    year = {2013},
    doi = {10.1038/nature12373},
    note = {caf\\'e}
  }`;
  const [rec] = parseBibtex(src);
  assert.equal(rec.title, 'Nanometre-scale thermometry in a living cell');
  assert.equal(rec.year, '2013');
  assert.deepEqual(rec.authors.map((a) => a.last), ['Kucsko', 'Maurer', 'Yao']);
  assert.match(rec.notes, /café/);
});

test('CSV export quotes commas, quotes and newlines', () => {
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('two\nlines'), '"two\nlines"');
  assert.equal(csvCell(null), '');
});

test('CSV round trip keeps the library columns', () => {
  const csv = itemsToCsv(ITEMS, new Map());
  const rows = parseCsv(csv);
  assert.equal(rows.length, 2, 'two items, header consumed');
  assert.equal(Object.keys(rows[0])[0], 'title');
  assert.equal(rows[0].title, 'Attention Is All You Need');
  assert.deepEqual(rows[0].authors.map((a) => a.last), ['Vaswani', 'Shazeer'], 'authors come back structured');
  assert.equal(rows[1].year, '2019');
  assert.equal(rows.length, 2);
});

test('detectFormat recognises the library document, zip, RIS, BibTeX and CSV', () => {
  assert.equal(detectFormat('library.json', '{"format":"provenance-library","items":[]}'), 'json');
  assert.equal(detectFormat('library.zip', ''), 'zip');
  assert.equal(detectFormat('export.ris', 'TY  - JOUR\nTI  - x\nER  - '), 'ris');
  assert.equal(detectFormat('export.bib', '@article{a,\n title={x}\n}'), 'bib');
  assert.equal(detectFormat('export.csv', 'title,authors\na,b\n'), 'csv');
  assert.equal(detectFormat('weird.txt', 'hello'), 'unknown');
});

test('slug and stamp make safe file names', () => {
  assert.equal(slug('My Library 2026!'), 'My-Library-2026');
  assert.equal(slug('***'), 'library');
  assert.match(stamp(), /^\d{8}-\d{4}$/);
});
