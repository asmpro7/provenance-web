// Import and export. The native format is a JSON document (optionally zipped
// with the PDFs); RIS and BibTeX are there so the library can move to and from
// Zotero and the rest of the reference-manager world.

import { db, STORES } from './db.js';
import { state, newItem, uid, normKey } from './store.js';

export const LIB_FORMAT = 'provenance-library';
export const LIB_VERSION = 1;

const fflate = () => globalThis.fflate;

// ---------------------------------------------------------------- export

export async function buildExport({ itemIds = null, withFiles = false } = {}) {
  const ids = itemIds ? new Set(itemIds) : null;
  const items = state.items.filter((i) => !ids || ids.has(i.id));
  const itemIdSet = new Set(items.map((i) => i.id));
  const files = state.files.filter((f) => itemIdSet.has(f.itemId));
  const collections = state.collections.filter((c) => items.some((i) => (i.collections || []).includes(c.id)));

  const doc = {
    format: LIB_FORMAT,
    version: LIB_VERSION,
    exportedAt: new Date().toISOString(),
    app: 'Provenance Web',
    withFiles: !!withFiles,
    collections: collections.map((c) => ({ id: c.id, name: c.name, createdAt: c.createdAt })),
    items: items.map((it) => ({
      id: it.id, type: it.type, title: it.title, authors: it.authors, year: it.year,
      date: it.date, publication: it.publication, volume: it.volume, issue: it.issue,
      pages: it.pages, publisher: it.publisher, doi: it.doi, url: it.url,
      abstract: it.abstract, tags: it.tags, collections: it.collections, notes: it.notes,
      addedAt: it.addedAt, modifiedAt: it.modifiedAt,
    })),
    files: files.map((f) => ({ id: f.id, itemId: f.itemId, name: f.name, mime: f.mime, size: f.size, addedAt: f.addedAt })),
  };

  const out = { doc, blobs: [] };
  if (withFiles) {
    for (const f of files) {
      const rec = await db.get(STORES.blobs, f.id);
      if (rec && rec.blob) out.blobs.push({ meta: f, blob: rec.blob });
    }
  }
  return out;
}

export function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
}

export function slug(s, fallback = 'library') {
  return (String(s || '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || fallback);
}

export async function exportJsonFile({ itemIds = null } = {}) {
  const { doc } = await buildExport({ itemIds, withFiles: false });
  const text = JSON.stringify(doc, null, 2);
  return { blob: new Blob([text], { type: 'application/json' }), name: 'provenance-' + stamp() + '.json', bytes: text.length };
}

export async function exportZipFile({ itemIds = null } = {}) {
  const fz = fflate();
  if (!fz) throw new Error('The zip writer did not load. Reload the page and try again.');
  const { doc, blobs } = await buildExport({ itemIds, withFiles: true });
  doc.withFiles = true;
  const entries = {};
  const enc = new TextEncoder();
  entries['provenance-library.json'] = enc.encode(JSON.stringify(doc, null, 2));
  const readme = 'Provenance library export\n\n'
    + 'provenance-library.json holds every record and every collection.\n'
    + 'files/ holds one PDF (or other attachment) per record, named <file id>-<filename>.\n'
    + 'Import this whole .zip back into Provenance Web to restore the library with its PDFs.\n';
  entries['README.txt'] = enc.encode(readme);
  for (const { meta, blob } of blobs) {
    const buf = new Uint8Array(await blob.arrayBuffer());
    entries['files/' + meta.id + '-' + slug(meta.name, 'file')] = buf;
  }
  const zipped = fz.zipSync(entries, { level: 0 });
  return {
    blob: new Blob([zipped], { type: 'application/zip' }),
    name: 'provenance-library-' + stamp() + '.zip',
    bytes: zipped.length,
    fileCount: blobs.length,
  };
}

// ---------------------------------------------------------------- import

export function detectFormat(name, text) {
  const n = String(name || '').toLowerCase();
  if (n.endsWith('.zip')) return 'zip';
  if (n.endsWith('.ris')) return 'ris';
  if (n.endsWith('.bib') || n.endsWith('.bibtex')) return 'bib';
  if (n.endsWith('.csv')) return 'csv';
  if (n.endsWith('.json')) return 'json';
  const head = String(text || '').trim().slice(0, 200);
  if (head.startsWith('{')) return 'json';
  if (/^TY\s{1,2}-/m.test(head)) return 'ris';
  if (head.startsWith('@')) return 'bib';
  if (/^title,/i.test(head) || /^"?title"?\s*,/i.test(head)) return 'csv';
  return 'unknown';
}

export async function importFile(file, { mode = 'merge' } = {}) {
  const name = file.name || 'import';
  const lower = name.toLowerCase();
  let summary = { items: 0, files: 0, collections: 0, skipped: 0, format: '', warnings: [] };

  if (lower.endsWith('.zip')) {
    const fz = fflate();
    if (!fz) throw new Error('The zip reader did not load. Reload the page and try again.');
    const buf = new Uint8Array(await file.arrayBuffer());
    let entries;
    try {
      entries = fz.unzipSync(buf);
    } catch {
      throw new Error('That .zip could not be read. It may be corrupt or password-protected.');
    }
    const docEntry = Object.keys(entries).find((k) => /(^|\/)provenance-library\.json$/i.test(k));
    if (!docEntry) throw new Error('That .zip is not a Provenance export (no provenance-library.json inside).');
    const doc = JSON.parse(new TextDecoder().decode(entries[docEntry]));
    const blobs = [];
    for (const f of doc.files || []) {
      const key = Object.keys(entries).find((k) => k.startsWith('files/' + f.id + '-') || k === 'files/' + f.id);
      if (key) blobs.push({ meta: f, bytes: entries[key] });
    }
    summary = await importLibraryDoc(doc, { mode, blobs });
    summary.format = 'zip';
    return summary;
  }

  if (lower.endsWith('.json')) {
    const text = await file.text();
    let doc;
    try {
      doc = JSON.parse(text);
    } catch {
      throw new Error('That file is not valid JSON.');
    }
    summary = await importLibraryDoc(doc, { mode });
    summary.format = 'json';
    return summary;
  }

  const text = await file.text();
  if (lower.endsWith('.ris')) {
    const recs = parseRis(text);
    summary = await importRecords(recs, { mode });
    summary.format = 'ris';
    return summary;
  }
  if (lower.endsWith('.bib')) {
    const recs = parseBibtex(text);
    summary = await importRecords(recs, { mode });
    summary.format = 'bib';
    return summary;
  }
  if (lower.endsWith('.csv')) {
    const recs = parseCsv(text);
    summary = await importRecords(recs, { mode });
    summary.format = 'csv';
    return summary;
  }
  throw new Error('Unrecognised file. Provenance reads .json and .zip library exports, and .ris, .bib or .csv reference lists.');
}

function validDoc(doc) {
  return doc && typeof doc === 'object' && Array.isArray(doc.items)
    && (doc.format === LIB_FORMAT || doc.items.every((i) => typeof i === 'object'));
}

export async function importLibraryDoc(doc, { mode = 'merge', blobs = [] } = {}) {
  if (!validDoc(doc)) {
    throw new Error('That JSON is not a Provenance library export (it has no items array).');
  }
  const summary = { items: 0, files: 0, collections: 0, skipped: 0, format: 'json', warnings: [] };
  if (mode === 'replace') await wipeAll();

  const existingDois = new Set(state.items.map((i) => normKey(i.doi)).filter(Boolean));
  const existingTitles = new Set(state.items.map((i) => normKey(i.title)).filter(Boolean));
  const idMap = new Map();

  // Collections first so items can point at them.
  const colItems = [];
  for (const c of doc.collections || []) {
    const existing = state.collections.find((x) => x.name.toLowerCase() === String(c.name || '').toLowerCase());
    if (existing) {
      idMap.set(c.id, existing.id);
      continue;
    }
    const col = { id: uid('col'), name: String(c.name || 'Imported').trim() || 'Imported', createdAt: c.createdAt || Date.now() };
    idMap.set(c.id, col.id);
    colItems.push(col);
    state.collections.push(col);
  }
  if (colItems.length) {
    await db.putMany(STORES.collections, colItems);
    state.collections.sort((a, b) => a.name.localeCompare(b.name));
    summary.collections = colItems.length;
  }

  const newItems = [];
  for (const raw of doc.items) {
    if (!raw || typeof raw !== 'object') { summary.skipped++; continue; }
    const doi = normKey(raw.doi);
    const title = normKey(raw.title);
    if (mode === 'merge') {
      if (doi && existingDois.has(doi)) { summary.skipped++; continue; }
      if (!doi && title && existingTitles.has(title)) { summary.skipped++; continue; }
    }
    const item = newItem({
      ...raw,
      id: uid('itm'),
      collections: (raw.collections || []).map((c) => idMap.get(c) || c).filter(Boolean),
      addedAt: raw.addedAt || Date.now(),
      modifiedAt: Date.now(),
    });
    idMap.set(raw.id, item.id);
    newItems.push(item);
    if (doi) existingDois.add(doi);
    if (title) existingTitles.add(title);
  }
  if (newItems.length) {
    await db.putMany(STORES.items, newItems);
    state.items.push(...newItems);
    summary.items = newItems.length;
  }

  if (blobs.length) {
    const fileMetas = [];
    const blobRecs = [];
    for (const b of blobs) {
      const itemId = idMap.get(b.meta.itemId);
      if (!itemId) { summary.warnings.push('Attachment "' + b.meta.name + '" had no matching record and was skipped.'); continue; }
      const id = uid('fil');
      const meta = {
        id, itemId,
        name: b.meta.name || 'attachment.pdf',
        mime: b.meta.mime || 'application/octet-stream',
        size: b.bytes.length || b.meta.size || 0,
        addedAt: b.meta.addedAt || Date.now(),
        chars: 0,
      };
      fileMetas.push(meta);
      blobRecs.push({ id, blob: new Blob([b.bytes], { type: meta.mime }) });
    }
    if (fileMetas.length) {
      await db.putMany(STORES.files, fileMetas);
      await db.putMany(STORES.blobs, blobRecs);
      state.files.push(...fileMetas);
      summary.files = fileMetas.length;
    }
  }

  emitAll();
  return summary;
}

async function importRecords(records, { mode }) {
  const summary = { items: 0, files: 0, collections: 0, skipped: 0, format: '', warnings: [] };
  if (mode === 'replace') await wipeAll();
  const existingDois = new Set(state.items.map((i) => normKey(i.doi)).filter(Boolean));
  const existingTitles = new Set(state.items.map((i) => normKey(i.title)).filter(Boolean));
  const items = [];
  for (const rec of records) {
    if (!rec || (!rec.title && !rec.doi)) { summary.skipped++; continue; }
    const doi = normKey(rec.doi);
    const title = normKey(rec.title);
    if (doi && existingDois.has(doi)) { summary.skipped++; continue; }
    if (!doi && title && existingTitles.has(title)) { summary.skipped++; continue; }
    items.push(newItem({ ...rec, doi: doi || rec.doi || '' }));
    if (doi) existingDois.add(doi);
    if (title) existingTitles.add(title);
  }
  if (items.length) {
    await db.putMany(STORES.items, items);
    state.items.push(...items);
    summary.items = items.length;
  }
  emitAll();
  return summary;
}

async function wipeAll() {
  await db.clearAll();
  state.items = [];
  state.collections = [];
  state.files = [];
  state.checks = [];
  state.selection.clear();
  emitAll();
}

function emitAll() {
  window.dispatchEvent(new CustomEvent('provenance:changed'));
}

// ---------------------------------------------------------------- RIS

const RIS_TYPE = {
  JOUR: 'journalArticle', JFULL: 'journalArticle', MGZN: 'journalArticle', NEWS: 'newspaperArticle',
  CONF: 'conferencePaper', CPAPER: 'conferencePaper', BOOK: 'book', CHAP: 'bookSection',
  THES: 'thesis', RPRT: 'report', GEN: 'preprint', ELEC: 'webpage', WEB: 'webpage',
  DATA: 'dataset', COMP: 'software', UNPB: 'preprint',
};

const RIS_TYPE_OUT = {
  journalArticle: 'JOUR', conferencePaper: 'CONF', book: 'BOOK', bookSection: 'CHAP',
  thesis: 'THES', report: 'RPRT', preprint: 'GEN', webpage: 'ELEC', dataset: 'DATA',
  software: 'COMP', newspaperArticle: 'NEWS', other: 'GEN',
};

export function parseRis(text) {
  const records = [];
  const blocks = String(text || '').replace(/\r\n?/g, '\n').split(/^\s*ER\s{0,2}-.*$/gim);
  for (const block of blocks) {
    const lines = block.split(/\r?\n/);
    const fields = {};
    for (const line of lines) {
      const m = line.match(/^\s*([A-Z][A-Z0-9])\s{1,2}-\s?(.*)$/);
      if (!m) continue;
      const tag = m[1];
      const val = m[2].trim();
      if (!val) continue;
      if (!fields[tag]) fields[tag] = [];
      fields[tag].push(val);
    }
    const first = (k) => (fields[k] && fields[k][0]) || '';
    const title = first('TI') || first('T1') || first('CT');
    if (!title && !first('DO')) continue;
    const authors = (fields.AU || fields.A1 || []).map((a) => {
      const parts = a.split(',');
      return parts.length > 1
        ? { first: parts.slice(1).join(',').trim(), last: parts[0].trim() }
        : { first: '', last: a.trim() };
    });
    const year = (first('PY') || first('Y1') || first('DA') || '').slice(0, 4).replace(/[^\d]/g, '');
    const sp = first('SP');
    const ep = first('EP');
    records.push({
      type: RIS_TYPE[first('TY').toUpperCase()] || 'journalArticle',
      title,
      authors,
      year,
      date: year ? year + '-01-01' : '',
      publication: first('JO') || first('JF') || first('T2') || first('JA'),
      volume: first('VL'),
      issue: first('IS'),
      pages: sp ? (ep ? sp + '-' + ep : sp) : '',
      publisher: first('PB'),
      doi: first('DO').replace(/^https?:\/\/(dx\.)?doi\.org\//i, ''),
      url: first('UR'),
      abstract: first('AB') || first('N2'),
      tags: (fields.KW || []).slice(0, 30),
      notes: first('N1'),
    });
  }
  return records;
}

export function itemsToRis(items) {
  const out = [];
  for (const it of items) {
    out.push('TY  - ' + (RIS_TYPE_OUT[it.type] || 'GEN'));
    if (it.title) out.push('TI  - ' + it.title);
    for (const a of it.authors || []) {
      const name = a.last ? (a.first ? a.last + ', ' + a.first : a.last) : a.first;
      if (name) out.push('AU  - ' + name);
    }
    if (it.year) out.push('PY  - ' + it.year);
    if (it.publication) out.push('JO  - ' + it.publication);
    if (it.volume) out.push('VL  - ' + it.volume);
    if (it.issue) out.push('IS  - ' + it.issue);
    if (it.pages) {
      const [sp, ep] = String(it.pages).split(/[-–]/);
      if (sp) out.push('SP  - ' + sp.trim());
      if (ep) out.push('EP  - ' + ep.trim());
    }
    if (it.publisher) out.push('PB  - ' + it.publisher);
    if (it.doi) out.push('DO  - ' + it.doi);
    if (it.url) out.push('UR  - ' + it.url);
    if (it.abstract) out.push('AB  - ' + it.abstract.replace(/\s+/g, ' '));
    for (const t of it.tags || []) out.push('KW  - ' + t);
    if (it.notes) out.push('N1  - ' + String(it.notes).replace(/\s+/g, ' ').trim());
    out.push('ER  - ', '');
  }
  return out.join('\n');
}

// ---------------------------------------------------------------- BibTeX

const BIB_TYPE = {
  article: 'journalArticle', inproceedings: 'conferencePaper', conference: 'conferencePaper',
  book: 'book', incollection: 'bookSection', inbook: 'bookSection', phdthesis: 'thesis',
  mastersthesis: 'thesis', techreport: 'report', misc: 'preprint', unpublished: 'preprint',
  dataset: 'dataset', software: 'software',
};

const BIB_TYPE_OUT = {
  journalArticle: 'article', conferencePaper: 'inproceedings', book: 'book',
  bookSection: 'incollection', thesis: 'phdthesis', report: 'techreport',
  preprint: 'misc', webpage: 'misc', dataset: 'misc', software: 'misc',
  newspaperArticle: 'article', other: 'misc',
};

export function parseBibtex(text) {
  const records = [];
  const src = String(text || '');
  const entryRe = /@(\w+)\s*\{/g;
  let m;
  while ((m = entryRe.exec(src)) !== null) {
    const type = m[1].toLowerCase();
    if (type === 'comment' || type === 'preamble' || type === 'string') continue;
    let i = entryRe.lastIndex;
    let depth = 1;
    let body = '';
    let key = '';
    let seenComma = false;
    while (i < src.length && depth > 0) {
      const ch = src[i];
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) break; }
      if (!seenComma) {
        if (ch === ',') seenComma = true;
        else key += ch;
      } else {
        body += ch;
      }
      i++;
    }
    entryRe.lastIndex = i;
    const fields = parseBibFields(body);
    const authors = splitBibAuthors(fields.author || fields.editor || '');
    const year = String(fields.year || (fields.date || '').slice(0, 4) || '');
    records.push({
      type: BIB_TYPE[type] || 'journalArticle',
      title: cleanBib(fields.title),
      authors,
      year,
      date: year ? year + '-01-01' : '',
      publication: cleanBib(fields.journal || fields.booktitle || ''),
      volume: cleanBib(fields.volume),
      issue: cleanBib(fields.number || fields.issue),
      pages: cleanBib(fields.pages).replace(/--/g, '-'),
      publisher: cleanBib(fields.publisher || fields.school || fields.institution),
      doi: cleanBib(fields.doi).replace(/^https?:\/\/(dx\.)?doi\.org\//i, ''),
      url: cleanBib(fields.url),
      abstract: cleanBib(fields.abstract),
      tags: cleanBib(fields.keywords).split(/[;,]/).map((s) => s.trim()).filter(Boolean),
      notes: cleanBib(fields.note),
      citeKey: key.trim(),
    });
  }
  return records;
}

function parseBibFields(body) {
  const fields = {};
  let i = 0;
  while (i < body.length) {
    while (i < body.length && /[\s,]/.test(body[i])) i++;
    let name = '';
    while (i < body.length && /[A-Za-z0-9_-]/.test(body[i])) name += body[i++];
    while (i < body.length && /\s/.test(body[i])) i++;
    if (body[i] !== '=') { i++; continue; }
    i++;
    while (i < body.length && /\s/.test(body[i])) i++;
    let value = '';
    if (body[i] === '{') {
      let depth = 0;
      for (; i < body.length; i++) {
        if (body[i] === '{') { depth++; if (depth === 1) continue; }
        else if (body[i] === '}') { depth--; if (depth === 0) { i++; break; } }
        value += body[i];
      }
    } else if (body[i] === '"') {
      i++;
      while (i < body.length && body[i] !== '"') value += body[i++];
      i++;
    } else {
      while (i < body.length && body[i] !== ',') value += body[i++];
    }
    if (name) fields[name.toLowerCase()] = value.trim();
  }
  return fields;
}

const BIB_ACCENTS = {
  "'": '\u0301', '`': '\u0300', '^': '\u0302', '"': '\u0308', '~': '\u0303',
  '=': '\u0304', '.': '\u0307', c: '\u0327', v: '\u030C', u: '\u0306', H: '\u030B',
};

// Turns a BibTeX field value into plain text: decodes LaTeX accents
// (caf\'e -> café), drops formatting commands and grouping braces.
function cleanBib(s) {
  let t = String(s || '');
  t = t.replace(/\\(['`^"~=.])\s*\{?([A-Za-z])\}?/g, (m, acc, ch) => (ch + BIB_ACCENTS[acc]).normalize('NFC'));
  t = t.replace(/\\([cvuH])\s*\{?([A-Za-z])\}?/g, (m, acc, ch) => (ch + BIB_ACCENTS[acc]).normalize('NFC'));
  t = t.replace(/\\[a-zA-Z]+\s*/g, '');
  return t.replace(/[{}]/g, '').replace(/\$/g, '').replace(/~/g, ' ').replace(/\s+/g, ' ').trim();
}

function splitBibAuthors(s) {
  return String(s || '')
    .split(/\s+and\s+/i)
    .map((x) => cleanBib(x))
    .filter(Boolean)
    .map((name) => {
      if (name.includes(',')) {
        const [last, first] = name.split(',');
        return { first: (first || '').trim(), last: (last || '').trim() };
      }
      const parts = name.split(' ');
      if (parts.length === 1) return { first: '', last: parts[0] };
      return { first: parts.slice(0, -1).join(' '), last: parts[parts.length - 1] };
    });
}

export function itemsToBibtex(items) {
  const out = [];
  for (const it of items) {
    const type = BIB_TYPE_OUT[it.type] || 'misc';
    const first = (it.authors && it.authors[0] && it.authors[0].last) || 'item';
    const key = (first.replace(/[^\p{L}\p{N}]/gu, '') || 'item') + (it.year || '');
    const fields = [];
    if (it.authors && it.authors.length) {
      fields.push(['author', it.authors.map((a) => [a.last, a.first].filter(Boolean).join(', ')).join(' and ')]);
    }
    if (it.title) fields.push(['title', it.title]);
    if (it.publication) fields.push([type === 'inproceedings' ? 'booktitle' : 'journal', it.publication]);
    if (it.year) fields.push(['year', it.year]);
    if (it.volume) fields.push(['volume', it.volume]);
    if (it.issue) fields.push(['number', it.issue]);
    if (it.pages) fields.push(['pages', String(it.pages).replace(/-/g, '--')]);
    if (it.publisher) fields.push(['publisher', it.publisher]);
    if (it.doi) fields.push(['doi', it.doi]);
    if (it.url) fields.push(['url', it.url]);
    if (it.abstract) fields.push(['abstract', it.abstract.replace(/\s+/g, ' ')]);
    if (it.tags && it.tags.length) fields.push(['keywords', it.tags.join(', ')]);
    out.push('@' + type + '{' + key + ',\n' + fields.map(([k, v]) => '  ' + k + ' = {' + v + '}').join(',\n') + '\n}\n');
  }
  return out.join('\n');
}

// ---------------------------------------------------------------- CSV

export function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function itemsToCsv(items, collectionsById = new Map()) {
  const head = ['Title', 'Authors', 'Year', 'Publication', 'Volume', 'Issue', 'Pages', 'DOI', 'URL', 'Type', 'Collections', 'Tags', 'Added'];
  const rows = [head.join(',')];
  for (const it of items) {
    rows.push([
      it.title || '',
      (it.authors || []).map((a) => [a.last, a.first].filter(Boolean).join(', ')).join('; '),
      it.year || '',
      it.publication || '',
      it.volume || '',
      it.issue || '',
      it.pages || '',
      it.doi || '',
      it.url || '',
      it.type || '',
      (it.collections || []).map((c) => collectionsById.get(c) || '').filter(Boolean).join('; '),
      (it.tags || []).join('; '),
      it.addedAt ? new Date(it.addedAt).toISOString().slice(0, 10) : '',
    ].map(csvCell).join(','));
  }
  return rows.join('\n') + '\n';
}

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  const s = String(text || '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; } else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const idx = (names) => head.findIndex((h) => names.some((n) => h === n));
  const iTitle = idx(['title', 'ti']);
  const iAuthors = idx(['authors', 'author', 'au']);
  const iYear = idx(['year', 'publication year', 'py']);
  const iPub = idx(['publication', 'journal', 'publication title', 'container']);
  const iDoi = idx(['doi', 'do']);
  const iUrl = idx(['url', 'link']);
  const iVol = idx(['volume', 'vl']);
  const iIssue = idx(['issue', 'is']);
  const iPages = idx(['pages', 'page']);
  const iType = idx(['type', 'item type']);
  const iTags = idx(['tags', 'keywords']);
  const iAbs = idx(['abstract']);
  const out = [];
  for (const r of rows.slice(1)) {
    if (!r.length || r.every((c) => !c.trim())) continue;
    const get = (i) => (i >= 0 && r[i] ? r[i].trim() : '');
    const title = get(iTitle);
    if (!title && !get(iDoi)) continue;
    out.push({
      title,
      authors: get(iAuthors).split(/;|\band\b/).map((x) => x.trim()).filter(Boolean).map((name) => {
        if (name.includes(',')) {
          const [last, first] = name.split(',');
          return { first: (first || '').trim(), last: (last || '').trim() };
        }
        const parts = name.split(' ');
        return parts.length > 1
          ? { first: parts.slice(0, -1).join(' '), last: parts[parts.length - 1] }
          : { first: '', last: name };
      }),
      year: get(iYear).slice(0, 4),
      publication: get(iPub),
      volume: get(iVol),
      issue: get(iIssue),
      pages: get(iPages),
      doi: get(iDoi),
      url: get(iUrl),
      type: mapCsvType(get(iType)),
      tags: get(iTags).split(/;/).map((t) => t.trim()).filter(Boolean),
      abstract: get(iAbs),
    });
  }
  return out;
}

function mapCsvType(t) {
  const s = String(t || '').toLowerCase();
  if (s.includes('journal')) return 'journalArticle';
  if (s.includes('conference') || s.includes('proceeding')) return 'conferencePaper';
  if (s === 'book') return 'book';
  if (s.includes('chapter')) return 'bookSection';
  if (s.includes('thesis') || s.includes('dissertation')) return 'thesis';
  if (s.includes('report')) return 'report';
  if (s.includes('preprint')) return 'preprint';
  if (s.includes('web')) return 'webpage';
  return 'journalArticle';
}
