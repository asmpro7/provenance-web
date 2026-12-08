// Text extraction for PDFs, DOCX and plain text, plus light metadata guessing
// from a file the user dropped in.
//
// pdf.js is vendored, so nothing here needs a network call.

import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;

let loadingTask = null;

export async function pdfExtract(arrayBuffer) {
  // pdf.js takes ownership of the buffer it is given, so hand it a copy.
  const data = new Uint8Array(arrayBuffer.slice(0));
  const doc = await pdfjsLib.getDocument({
    data,
    useSystemFonts: true,
    isEvalSupported: false,
    disableFontFace: true,
  }).promise;
  const pages = [];
  let firstPageLines = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      let out = '';
      let lastY = null;
      const lines = [];
      let line = null;
      for (const item of content.items) {
        if (!item.str) continue;
        const y = item.transform ? item.transform[5] : null;
        const size = item.transform ? Math.abs(item.transform[3]) || (item.height || 0) : 0;
        if (line && y !== null && line.y !== null && Math.abs(y - line.y) <= 2.5) {
          line.text += (line.text && !/\s$/.test(line.text) ? ' ' : '') + item.str;
          line.size = Math.max(line.size, size);
        } else {
          if (line) lines.push(line);
          line = { text: item.str, y, size };
        }
        if (out && lastY !== null && y !== null && Math.abs(y - lastY) > 2) out += '\n';
        else if (out && !/\s$/.test(out)) out += ' ';
        out += item.str;
        if (item.hasEOL) out += '\n';
        lastY = y;
      }
      if (line) lines.push(line);
      pages.push(out.replace(/[ \t]+\n/g, '\n').trim());
      if (i === 1) {
        firstPageLines = lines
          .map((l) => ({ text: l.text.replace(/\s+/g, ' ').trim(), size: Math.round(l.size * 2) / 2 }))
          .filter((l) => l.text);
      }
      page.cleanup();
    }
  } finally {
    doc.destroy();
  }
  return { pages, lines: firstPageLines };
}

export async function pdfMetadata(arrayBuffer) {
  const data = new Uint8Array(arrayBuffer.slice(0));
  const doc = await pdfjsLib.getDocument({ data, useSystemFonts: true, isEvalSupported: false }).promise;
  try {
    const meta = await doc.getMetadata().catch(() => null);
    const info = (meta && meta.info) || {};
    return {
      title: cleanMeta(info.Title),
      author: cleanMeta(info.Author),
      subject: cleanMeta(info.Subject),
      keywords: cleanMeta(info.Keywords),
      pages: doc.numPages,
    };
  } finally {
    doc.destroy();
  }
}

function cleanMeta(s) {
  if (!s) return '';
  let t = String(s).replace(/\s+/g, ' ').trim();
  if (/^(untitled|microsoft word|document\d*|title)$/i.test(t)) return '';
  if (/\.(docx?|pdf|tex|dvi|indd)$/i.test(t) && t.length < 40) t = t.replace(/\.[a-z]+$/i, '');
  return t;
}

// A .docx is a zip whose word/document.xml holds the document.
export async function docxExtract(arrayBuffer) {
  const fflate = globalThis.fflate;
  if (!fflate) throw new Error('The zip reader did not load. Reload the page and try again.');
  const files = fflate.unzipSync(new Uint8Array(arrayBuffer));
  const doc = files['word/document.xml'];
  if (!doc) throw new Error('That file is not a Word document (no word/document.xml inside).');
  let xml = new TextDecoder('utf-8').decode(doc);
  xml = xml
    .replace(/<w:tab[^>]*\/>/g, ' ')
    .replace(/<w:br[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/\n{3,}/g, '\n\n');
  return xml.trim();
}

export function plainExtract(text) {
  return String(text || '').replace(/\r\n?/g, '\n').trim();
}

const DOI_RE = /\b(10\.\d{4,9}\/[^\s"<>()[\]]+)/i;

export function findDoi(text) {
  const head = String(text || '').slice(0, 8000);
  const m = head.match(DOI_RE);
  if (!m) return '';
  return m[1].replace(/[.,;:]+$/, '').toLowerCase();
}

export function findDoiInUrl(url) {
  const m = String(url || '').match(DOI_RE);
  return m ? m[1].replace(/[.,;:]+$/, '').toLowerCase() : '';
}

// Lines that are never a paper title: stamps, licences, headers.
const TITLE_JUNK = /^(arxiv:|published as|provided proper attribution|copyright|\u00a9|creative commons|licensed under|license|doi[:\s]|https?:\/\/|www\.|proceedings of|conference on|journal of|volume\s|vol\.\s|issn|isbn|preprint|under review|submitted to|draft|downloaded from|see discussions)/i;

function cleanLine(t) {
  return String(t || '').replace(/\s+/g, ' ').trim();
}

// LaTeX small caps extract as "N EURAL M ACHINE T RANSLATION": each word's
// first letter comes out as its own token. Join those back up when they
// dominate the line, so the title reads as a title.
function tidyCaps(t) {
  const s = cleanLine(t);
  const tokens = s.split(' ');
  const singles = tokens.filter((x) => x.length === 1).length;
  if (!tokens.length || singles / tokens.length < 0.3) return s;
  return s.replace(/\b([A-Za-z]) ([A-Za-z]{2,})/g, '$1$2').replace(/\s+/g, ' ').trim();
}

function usableTitle(t) {
  const s = cleanLine(t);
  if (s.length < 8 || s.length > 300) return false;
  if (TITLE_JUNK.test(s)) return false;
  if (!/[A-Za-z\u0600-\u06FF]/.test(s)) return false;
  if (/^(untitled|microsoft word|document\d*|title|paper|article)$/i.test(s)) return false;
  if (/\.(docx?|pdf|tex|dvi|indd)$/i.test(s) && s.length < 40) return false;
  return true;
}

// The title is set in the largest type on the first page, so read the type
// sizes rather than guessing from line order (a PDF's first line is often a
// journal header, a licence note or an arXiv stamp).
function titleFromLines(lines) {
  if (!lines || !lines.length) return '';
  const candidates = lines.filter((l) => l.text.length >= 8 && !TITLE_JUNK.test(l.text));
  if (!candidates.length) return '';
  const maxSize = Math.max(...candidates.map((l) => l.size || 0));
  if (maxSize < 1) return '';
  const big = candidates.filter((l) => (l.size || 0) >= maxSize * 0.86);
  const parts = [];
  for (const l of big) {
    if (parts.length >= 4) break;
    parts.push(l.text);
    if (parts.join(' ').length > 220) break;
  }
  const title = tidyCaps(parts.join(' '));
  return title.length >= 8 ? title : '';
}

// Best-effort metadata for a file the user dropped in. Everything here is a
// suggestion the user can correct in the item panel.
export function guessMetadata(pages, meta, lines) {
  const first = (pages && pages[0]) || '';
  let title = meta && usableTitle(meta.title) ? tidyCaps(meta.title) : '';
  if (!title) title = titleFromLines(lines);
  if (!title) {
    const flat = first.split('\n').map(cleanLine).filter((l) => l.length >= 18 && usableTitle(l));
    title = flat[0] || '';
  }
  let authors = [];
  if (meta && meta.author) {
    authors = meta.author.split(/[;,]\s*|\s+and\s+/).map((s) => s.trim()).filter(Boolean);
  } else if (lines && lines.length) {
    // The author line sits under the whole title block, in a smaller size.
    let lastTitleLine = -1;
    lines.forEach((l, i) => {
      const probe = l.text.slice(0, 24);
      if (probe && title.toLowerCase().includes(probe.toLowerCase())) lastTitleLine = i;
    });
    const after = lastTitleLine >= 0 ? lines.slice(lastTitleLine + 1, lastTitleLine + 4) : [];
    const line = after.map((l) => l.text).find((t) => t.length >= 4 && t.length <= 220
      && !TITLE_JUNK.test(t) && !/@|university|department|institute|laborator|inc\.|google|abstract|figure|table/i.test(t));
    if (line) authors = splitAuthorLine(line);
  }
  const arxiv = first.match(/arXiv:\s*(\d{2})(\d{2})\.\d{4,5}/i);
  const yearMatch = arxiv ? ['20' + arxiv[1]] : first.match(/\b(19|20)\d{2}\b/);
  const doi = findDoi(first);
  return {
    title,
    authors: authors.map(splitName),
    year: yearMatch ? yearMatch[0] : '',
    doi,
  };
}

// "Jacob Devlin, Ming-Wei Chang" and "Jacob Devlin Ming-Wei Chang Kenton Lee"
// both happen in PDFs. Comma/and separated first; otherwise pair the capitalised
// tokens, which is how a name list without separators reads.
function splitAuthorLine(line) {
  const bySep = line.split(/,\s*|\s+and\s+|\s*;\s*/).map((s) => s.trim()).filter(Boolean);
  if (bySep.length > 1) return bySep.slice(0, 30);
  const words = line.split(/\s+/).filter(Boolean);
  const allCap = words.every((w) => /^[A-Z\u00C0-\u00DE]/.test(w));
  if (allCap && words.length >= 4 && words.length % 2 === 0) {
    const out = [];
    for (let i = 0; i < words.length; i += 2) out.push(words[i] + ' ' + words[i + 1]);
    return out.slice(0, 15);
  }
  return byCapRuns(line);
}

// Fall back to runs of Capitalised words when there are no separators at all.
function byCapRuns(line) {
  const m = line.match(/[A-Z\u00C0-\u00DE][\w'\u2019.-]*(?:\s+(?:[A-Z][\w'\u2019.-]*|[A-Z]\.))*/g);
  return m && m.length > 1 ? m.slice(0, 15) : [line];
}

// "Ahmed Abdelmageed" -> {first:'Ahmed', last:'Abdelmageed'}; "Abdelmageed, A." ->
// {first:'A.', last:'Abdelmageed'}.
export function splitName(s) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  if (!t) return { first: '', last: '' };
  if (t.includes(',')) {
    const [last, rest] = t.split(',', 2);
    return { first: (rest || '').trim(), last: last.trim() };
  }
  const parts = t.split(' ');
  if (parts.length === 1) return { first: '', last: parts[0] };
  return { first: parts.slice(0, -1).join(' '), last: parts[parts.length - 1] };
}

export function fileKind(name, mime) {
  const n = String(name || '').toLowerCase();
  if (n.endsWith('.pdf') || mime === 'application/pdf') return 'pdf';
  if (n.endsWith('.docx')) return 'docx';
  if (n.endsWith('.txt') || n.endsWith('.md') || n.endsWith('.tex') || n.endsWith('.markdown')) return 'text';
  return 'other';
}

export async function extractFile(file) {
  const kind = fileKind(file.name, file.type);
  if (kind === 'pdf') {
    const buf = await file.arrayBuffer();
    const { pages, lines } = await pdfExtract(buf);
    let meta = null;
    try { meta = await pdfMetadata(buf); } catch { meta = null; }
    return { kind, pages, lines, text: pages.join('\n\n'), meta };
  }
  if (kind === 'docx') {
    const buf = await file.arrayBuffer();
    const text = await docxExtract(buf);
    return { kind, pages: [text], text, meta: null };
  }
  if (kind === 'text') {
    const text = plainExtract(await file.text());
    return { kind, pages: [text], text, meta: null };
  }
  throw new Error('Unsupported file type: ' + (file.name || 'file') + '. Use PDF, DOCX, TXT, MD or TeX.');
}
