// The matching engine, ported from the Provenance Zotero plugin so the web app
// finds the same overlaps the plugin does. Everything here is pure: no DOM, no
// storage, no network. That keeps it testable under Node.

export const NEAR_NGRAM = 3;

// Closed-class words carry no topical signal; dropping them (plus numbers and
// very short tokens) before stemming makes reworded text collapse onto the same
// gram stream as its source.
export const STOPWORDS = new Set((
  'a an the and or but nor so yet of at by for with about into through during before after above ' +
  'below to from up down in out on off over under again further then once here there when where why ' +
  'how all both each few more most other some such no not only own same than too very can will just ' +
  'should now i me my we our you your he him his she her it its they them their this that these those ' +
  'am is are was were be been being have has had having do does did doing would could ought as if ' +
  'because until while between among within upon onto per via et al also thus hence therefore thereby ' +
  'however moreover furthermore whilst toward towards despite due ie eg vs'
).split(' '));

export const DEFAULTS = {
  ngram: 8,
  minRunWords: 12,
  maxPassages: 6,
  excludeQuoted: true,
  excludeBibliography: true,
  excludeDuplicates: true,
  nearMatchEnabled: true,
  nearWatchPct: 20,
  nearFlagPct: 40,
  paraphraseEnabled: true,
  paraContainPct: 65,
  maxParaphraseUnits: 200,
  flagThresholdPct: 5,
  watchThresholdPct: 1,
  sourceFlagPct: 25,
  sourceWatchPct: 10,
};

export const PRESETS = {
  strict: {
    ngram: 6, minRunWords: 8, nearWatchPct: 15, nearFlagPct: 30, paraContainPct: 55,
    flagThresholdPct: 3, watchThresholdPct: 1, sourceFlagPct: 15, sourceWatchPct: 5,
  },
  normal: {},
  lenient: {
    ngram: 10, minRunWords: 16, nearWatchPct: 30, nearFlagPct: 55, paraContainPct: 75,
    flagThresholdPct: 8, watchThresholdPct: 3, sourceFlagPct: 35, sourceWatchPct: 15,
  },
};

// Valid ranges. A setting outside its range (an emptied field reads as 0) is
// clamped, because a phrase size of 0 would make every phrase hash equal and
// "match" the whole library.
export const CLAMPS = {
  ngram: [4, 20],
  minRunWords: [4, 60],
  maxPassages: [1, 20],
  flagThresholdPct: [1, 100],
  watchThresholdPct: [0, 100],
  sourceFlagPct: [1, 100],
  sourceWatchPct: [0, 100],
  nearWatchPct: [0, 100],
  nearFlagPct: [0, 100],
  paraContainPct: [1, 100],
  maxParaphraseUnits: [1, 200],
};

const MERGE_GAP = 4;
const MAX_PASSAGE_CHARS = 400;
const SENT_EXPAND_BACK = 150;
const SENT_EXPAND_FWD = 200;
const CITE_CONTEXT = 160;
const CITE_BEFORE = 140;
const PARA_WINDOW_WORDS = 40;
const PARA_WINDOW_STEP = 20;
const PARA_MIN_SRC_COV = 0.25;
const PARA_MAX_SOURCES = 8;
const PARA_MAX_SOURCE_UNITS = 100;
const COMMON_DF_MIN = 3;
const COMMON_DF_FRAC = 0.3;
const COMMON_PASSAGE_FRAC = 0.6;
const VERSION_OVERLAP = 0.8;
const TOP_PASSAGES = 10;

export function resolveCfg(partial) {
  const cfg = { ...DEFAULTS };
  if (partial) {
    for (const k of Object.keys(partial)) {
      if (partial[k] !== undefined && partial[k] !== null && partial[k] !== '') cfg[k] = partial[k];
    }
  }
  for (const [k, [lo, hi]] of Object.entries(CLAMPS)) {
    const v = Number(cfg[k]);
    cfg[k] = Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : DEFAULTS[k];
  }
  return cfg;
}

export function normTitle(t) {
  return String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// Loose title agreement: most content tokens of the shorter title must appear
// in the longer.
export function titlesMatch(a, b) {
  const tok = (s) => (normTitle(s).match(/[\p{L}\p{N}]+/gu) || [])
    .filter((w) => w.length > 3 && !STOPWORDS.has(w));
  const ta = tok(a);
  const tb = new Set(tok(b));
  if (!ta.length || !tb.size) return true;
  const have = ta.filter((w) => tb.has(w)).length;
  return have / ta.length >= 0.6;
}

// The dedup/bibliography key for a source: DOI first, else the normalized title.
export function sourceKey(doi, title) {
  const d = String(doi || '').toLowerCase().trim();
  if (d) return 'd:' + d;
  const t = normTitle(title);
  return t ? 't:' + t : null;
}

// ---------------------------------------------------------------- text prep

export function prepareText(text, cfg) {
  text = String(text || '')
    .replace(/\u00AD/g, '')                       // soft hyphen
    .replace(/[\u00A0\u2007\u202F]/g, ' ')        // no-break spaces
    .replace(/\uFB00/g, 'ff').replace(/\uFB01/g, 'fi')
    .replace(/\uFB02/g, 'fl').replace(/\uFB03/g, 'ffi')
    .replace(/\uFB04/g, 'ffl')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2013\u2014]/g, '-');
  // Join words split across PDF line breaks ("hyphen-\nated" -> "hyphenated")
  text = text.replace(/-\s*\n\s*/g, '');
  // Arabic normalization: tatweel and harakat carry no meaning for matching and
  // the alef variants are one letter. Harmless for non-Arabic text.
  text = text
    .replace(/\u0640/g, '')
    .replace(/[\u064B-\u0652\u0670]/g, '')
    .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627')
    .replace(/\u0649/g, '\u064A');
  text = stripRepeatedLines(text);
  if (cfg.excludeBibliography) {
    const cut = bibliographyCutIndex(text);
    if (cut > 0) text = text.slice(0, cut);
  }
  if (cfg.excludeQuoted) text = stripQuoted(text).text;
  return text;
}

// Remove running headers, footers, page numbers and boilerplate before hashing:
// any line repeated three or more times in one document, plus pure page-number
// lines when a document has three or more of them.
export function stripRepeatedLines(text) {
  const lines = text.split('\n');
  if (lines.length < 10) return text;
  const counts = new Map();
  let numLines = 0;
  for (const l of lines) {
    const k = l.replace(/\s+/g, ' ').trim();
    if (k.length >= 4) counts.set(k, (counts.get(k) || 0) + 1);
    if (/^\s*\d{1,4}\s*$/.test(l)) numLines++;
  }
  const dropNums = numLines >= 3;
  const out = [];
  let stripped = 0;
  let nonEmpty = 0;
  for (const l of lines) {
    const k = l.replace(/\s+/g, ' ').trim();
    if (k) nonEmpty++;
    if (k.length >= 4 && counts.get(k) >= 3) { stripped++; continue; }
    if (dropNums && /^\s*\d{1,4}\s*$/.test(l)) { stripped++; continue; }
    out.push(l);
  }
  if (stripped > nonEmpty * 0.6) return text;
  return out.join('\n');
}

// Remove properly paired quoted spans of 20+ characters. Straight quotes pair
// sequentially; curly and guillemet quotes pair with their own closing form.
export function stripQuoted(text) {
  const closers = { '"': '"', '\u201C': '\u201D', '\u00AB': '\u00BB', '\u2018': '\u2019' };
  let out = '';
  let pos = 0;
  const quotedSpans = [];
  const re = /["\u201C\u00AB\u2018]/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const end = text.indexOf(closers[m[0]], m.index + 1);
    if (end < 0) break;
    if (end - m.index - 1 >= 20) {
      out += text.slice(pos, m.index) + ' ';
      quotedSpans.push({ start: m.index, end: end + 1 });
      pos = end + 1;
    }
    re.lastIndex = end + 1;
  }
  out += text.slice(pos);
  return { text: out, quotedSpans };
}

// Crude suffix stripper for the near-match pass. Not a real stemmer: it only
// unifies the most common English inflections, and refuses stems under 4
// characters so it never merges distinct short words.
export function lightStem(w) {
  if (!/^[\x00-\x7F]+$/.test(w)) return w;
  const rules = [
    /ization$/, /ational$/, /fulness$/, /ousness$/, /iveness$/,
    /tional$/, /bilities$/, /ingly$/, /ments$/, /ment$/,
    /ities$/, /ation$/, /ator$/, /alism$/, /aliti$/,
    /ous$/, /ive$/, /ful$/, /less$/, /ness$/, /able$/, /ible$/,
    /ing$/, /ies$/, /ied$/, /ed$/, /ly$/, /es$/, /s$/,
  ];
  for (const re of rules) {
    if (re.test(w)) {
      const stem = w.replace(re, re.source === 'ies$' || re.source === 'ied$' ? 'y' : '');
      if (stem.length >= 4) return stem;
    }
  }
  return w;
}

// The content-word stream: lowercase tokens minus stopwords, numbers and short
// tokens, each reduced by lightStem.
export function contentStems(lwords) {
  const out = [];
  for (const w of lwords) {
    if (w.length < 3 || /^\d+$/.test(w) || STOPWORDS.has(w)) continue;
    out.push(lightStem(w));
  }
  return out;
}

// Tokenize keeping original case and character offsets (for display and
// citation-context scanning). lwords is the lowercase form used for matching.
export function tokenizeDetailed(text) {
  const words = [];
  const lwords = [];
  const offsets = [];
  const re = /[\p{L}\p{N}]+/gu;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length <= 1) continue;
    words.push(m[0]);
    lwords.push(m[0].toLowerCase());
    offsets.push(m.index);
  }
  return { words, lwords, offsets, text };
}

// ---------------------------------------------------------------- hashing

// Grams are compared as hashes instead of strings so matching runs on integers.
// Two 32-bit FNV-1a passes with different bases are combined into one exact
// 53-bit key, making a spurious 8-word hit from a collision practically
// impossible.
export function hashGram(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function hashGram2(str) {
  let h = 0x9e3779b9;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function hashGramCombined(str) {
  return hashGram(str) * 0x200000 + (hashGram2(str) >>> 11);
}

export function gramHashArray(lwords, n) {
  const arr = new Array(Math.max(0, lwords.length - n + 1));
  for (let i = 0; i + n <= lwords.length; i++) {
    arr[i] = hashGramCombined(lwords.slice(i, i + n).join(' '));
  }
  return arr;
}

export function gramsOf(lwords, n) {
  return new Set(gramHashArray(lwords, n));
}

export function hashesToString(set) {
  const parts = [];
  for (const h of set) parts.push(h.toString(36));
  return parts.join(',');
}

export function stringToHashes(s) {
  const set = new Set();
  if (s) for (const part of s.split(',')) set.add(parseInt(part, 36));
  return set;
}

// ---------------------------------------------------------------- passages

export function mergePassages(matchedPos, to, n) {
  if (!matchedPos.length) return [];
  const runs = [];
  let start = matchedPos[0];
  let last = matchedPos[0];
  for (let k = 1; k < matchedPos.length; k++) {
    const p = matchedPos[k];
    if (p - last <= MERGE_GAP) last = p;
    else { runs.push([start, last]); start = last = p; }
  }
  runs.push([start, last]);
  return runs.map(([a, b]) => {
    const wordStart = a;
    const wordEnd = Math.min(to.words.length, b + n);
    // Display the match expanded to its sentence boundaries (bounded), so a
    // passage reads as full sentences instead of a clipped run.
    const rawStart = to.offsets[wordStart];
    const rawEnd = to.offsets[wordEnd - 1] + to.words[wordEnd - 1].length;
    let s = rawStart;
    const limit = Math.max(0, rawStart - SENT_EXPAND_BACK);
    let foundStart = false;
    while (s > limit) {
      if ('.!?'.includes(to.text[s - 1]) && /\s/.test(to.text[s] || '')) { foundStart = true; break; }
      s--;
    }
    if (!foundStart) s = rawStart;
    while (s < rawStart && /\s/.test(to.text[s])) s++;
    let e = rawEnd;
    const elimit = Math.min(to.text.length, rawEnd + SENT_EXPAND_FWD);
    while (e < elimit) {
      if ('.!?'.includes(to.text[e])) { e++; break; }
      e++;
    }
    let display = to.text.slice(s, e).replace(/\s+/g, ' ').trim();
    let truncated = false;
    if (display.length > MAX_PASSAGE_CHARS) {
      display = display.slice(0, MAX_PASSAGE_CHARS).replace(/\s+\S*$/, '');
      truncated = true;
    }
    return { text: display + (truncated ? ' ...' : ''), words: wordEnd - wordStart, wordStart, wordEnd };
  }).sort((x, y) => y.words - x.words);
}

// Distinct words covered by matched grams at the given positions (ascending).
// A run of L consecutive positions covers L+n-1 words, not L.
export function coveredCount(sortedPos, n) {
  let covered = 0;
  let end = -1;
  for (const p of sortedPos) {
    let s = p;
    const e = p + n;
    if (s < end) s = end;
    if (e > s) covered += e - s;
    if (e > end) end = e;
  }
  return covered;
}

// ---------------------------------------------------------------- citations

export function citeNumbers(text) {
  const nums = new Set();
  const body = String(text || '').replace(/[\[\]()]/g, ' ');
  for (const part of body.split(/[;,]/)) {
    const rm = part.trim().match(/^(\d{1,3})\s*[-\u2013]\s*(\d{1,3})$/);
    if (rm) {
      const a = +rm[1];
      const b = +rm[2];
      if (b >= a && b - a <= 50) for (let i = a; i <= b; i++) nums.add(i);
      continue;
    }
    const sm = part.trim().match(/^(\d{1,3})$/);
    if (sm) nums.add(+sm[1]);
  }
  return [...nums];
}

// Look just after a passage for an in-text citation.
export function findCitation(text, fromIdx) {
  const ctx = text.slice(fromIdx, fromIdx + CITE_CONTEXT);
  let m;

  // Numbered style: [12], [3,4], [3-5]
  m = ctx.match(/\[\s*\d+[\d\s,;\-\u2013]*\]/);
  if (m) return { found: true, text: m[0], numeric: true, year: null, author: null };

  // Narrative: Vaswani et al. (2017)
  m = ctx.match(/((?:[A-Z][A-Za-zÀ-ÿ'\-]{2,})(?:(?:,?\s+(?:and|&)\s+|,\s+)(?:[A-Z][A-Za-zÀ-ÿ'\-]{2,}))*(?:\s+et al\.?)?)\s*\(((?:19|20)\d{2}[a-z]?)\)/);
  if (m) return { found: true, text: m[0], numeric: false, year: m[2].slice(0, 4), author: m[1] };

  // Author-year, parenthetical: (Vaswani et al., 2017) or (2017)
  m = ctx.match(/\([^()]*?(?:19|20)\d{2}[a-z]?[^()]*?\)/);
  if (m) {
    const year = (m[0].match(/(?:19|20)\d{2}/) || [null])[0];
    const author = (m[0].match(/[A-Z][A-Za-zÀ-ÿ'\-]{2,}/) || [null])[0];
    return { found: true, text: m[0], numeric: false, year, author };
  }
  return { found: false, text: null, numeric: false, year: null, author: null };
}

// Narrative citations come BEFORE the passage, so take the last citation-like
// match in the look-back window.
export function findCitationBefore(text, startIdx) {
  const ctx = text.slice(Math.max(0, startIdx - CITE_BEFORE), startIdx);
  let best = null;
  let bestIdx = -1;
  const consider = (re, make) => {
    let m;
    while ((m = re.exec(ctx)) !== null) {
      if (m.index >= bestIdx) { bestIdx = m.index; best = make(m); }
    }
  };
  consider(/\[\s*\d+[\d\s,;\-\u2013]*\]/g,
    (m) => ({ found: true, text: m[0], numeric: true, year: null, author: null }));
  consider(/((?:[A-Z][A-Za-zÀ-ÿ'\-]{2,})(?:(?:,?\s+(?:and|&)\s+|,\s+)(?:[A-Z][A-Za-zÀ-ÿ'\-]{2,}))*(?:\s+et al\.?)?)\s*\(((?:19|20)\d{2}[a-z]?)\)/g,
    (m) => ({ found: true, text: m[0], numeric: false, year: m[2].slice(0, 4), author: m[1] }));
  consider(/\([^()]*?(?:19|20)\d{2}[a-z]?[^()]*?\)/g,
    (m) => ({
      found: true, text: m[0], numeric: false,
      year: (m[0].match(/(?:19|20)\d{2}/) || [null])[0],
      author: (m[0].match(/[A-Z][A-Za-zÀ-ÿ'\-]{2,}/) || [null])[0],
    }));
  return best || { found: false, text: null, numeric: false, year: null, author: null };
}

// 'cited' (matches this source), 'nearby' (a citation is present but not
// verifiably this source), 'different' (numeric citations resolve to another
// source), 'none'.
export function citeStatus(cite, srcYear, srcAuthors, biblio, srcKeyValue) {
  if (!cite.found) return 'none';
  if (cite.numeric) {
    if (biblio && biblio.map && srcKeyValue) {
      let self = false;
      let other = false;
      for (const num of citeNumbers(cite.text)) {
        const k = biblio.map.get(num);
        if (!k) continue;
        if (k === srcKeyValue) self = true; else other = true;
      }
      if (self) return 'cited';
      if (other) return 'different';
    }
    return 'nearby';
  }
  const ctext = (cite.text || '').toLowerCase();
  const authorHit = (srcAuthors || []).some((a) => a && ctext.includes(a.toLowerCase()));
  if (authorHit) return 'cited';
  if (cite.year && srcYear && cite.year === String(srcYear)) return 'cited';
  return 'nearby';
}

// ---------------------------------------------------------------- bibliography

// Index where the bibliography tail begins, or -1.
export function bibliographyCutIndex(text) {
  const re = /\n\s*(?:\d{1,2}[.\)]\s+|[IVX]{1,4}[.\)]\s+)?(references|bibliography|works cited|literature cited|reference list|références|referencias|referências|literaturverzeichnis|riferimenti|bibliografia|bibliografie|kaynakça|αναφορές|المراجع|参考文献)(?:\s+and\s+notes)?(?:\s*[\r\n]|[ \t]+(?=\[?\d{1,3}[.\]\)]))/giu;
  let m;
  let cut = -1;
  while ((m = re.exec(text)) !== null) {
    if (m.index > text.length * 0.4) cut = m.index;
  }
  if (cut < 0) {
    const lines = text.split('\n');
    let pos = 0;
    const charIdx = lines.map((l) => { const o = pos; pos += l.length + 1; return o; });
    const pat = /^\s*(\[\d{1,3}\]|\d{1,3}[.\)])\s+\S/;
    for (let i = Math.floor(lines.length * 0.4); i < lines.length; i++) {
      if (!pat.test(lines[i])) continue;
      if (charIdx[i] < text.length * 0.4) continue;
      let hits = 0;
      let seen = 0;
      for (let j = i; j < lines.length && seen < 8; j++) {
        if (!lines[j].trim()) continue;
        seen++;
        if (pat.test(lines[j])) hits++;
      }
      if (hits >= 5) {
        let start = i;
        while (start > 0) {
          let k = start - 1;
          while (k > 0 && !lines[k].trim()) k--;
          if (pat.test(lines[k])) start = k; else break;
        }
        cut = charIdx[start];
        break;
      }
    }
  }
  return cut;
}

export function extractBibliography(rawText) {
  if (!rawText) return '';
  const cut = bibliographyCutIndex(rawText);
  return cut > 0 ? rawText.slice(cut) : '';
}

export function biblioTitle(t, year) {
  const q = t.match(/[\u201C"`]([^\u201D"`]{10,200})[\u201D"']/);
  if (q) return q[1].trim();
  if (year) {
    const m = t.match(new RegExp('\\(\\s*' + year + '[a-z]?\\s*\\)\\.?\\s*([^.]{10,200})\\.'));
    if (m) return m[1].trim();
  }
  const m2 = t.match(/^((?:[A-Z][\w'\u2019-]{1,30}|(?:[A-Z]\.)+|and|&)[,.]?\s+)+([^ ].*?)\./u);
  if (m2 && m2[2].trim().length >= 10) return m2[2].trim();
  return '';
}

// Parse a numbered bibliography tail into entries.
export function parseBibliography(tail) {
  const entries = [];
  if (!tail) return entries;
  tail = tail.replace(/([^\n])[ \t]+(?=\[\d{1,3}\]\s)/g, '$1\n');
  const startRe = /^\s*(?:\[(\d{1,3})\]|(\d{1,3})[.\)])\s*(.*)$/;
  let cur = null;
  for (const line of tail.split('\n')) {
    const m = line.match(startRe);
    if (m) {
      if (cur) entries.push(cur);
      cur = { num: +(m[1] || m[2]), raw: m[3] || '' };
    } else if (cur) {
      cur.raw += ' ' + line.trim();
    }
  }
  if (cur) entries.push(cur);
  for (const e of entries) {
    const t = e.raw.replace(/\s+/g, ' ').trim();
    const dm = t.match(/10\.\d{4,9}\/[^\s,;"<>\]]+/i);
    e.doi = dm ? dm[0].replace(/[.,;)\]]+$/, '').toLowerCase() : '';
    const ym = t.match(/\b((?:19|20)\d{2})[a-z]?\b/);
    e.year = ym ? ym[1] : '';
    const am = t.match(/[A-Z\u00C0-\u00DE][\w'\u2019-]{1,30}/u);
    e.firstAuthor = am ? am[0].replace(/,$/, '') : '';
    e.title = biblioTitle(t, e.year);
  }
  return entries;
}

// Resolve bibliography entries to library sources in scope. DOI first, then a
// title match (year disambiguates), then year + first-author surname. A match
// must be unique: an ambiguous entry stays unresolved rather than guessing.
export function resolveBibliography(entries, metas) {
  const map = new Map();
  let resolved = 0;
  for (const e of entries) {
    let hit = null;
    if (e.doi) {
      const c = metas.filter((m) => m.doi && m.doi === e.doi);
      if (c.length === 1) hit = c[0];
    }
    if (!hit && e.title && e.title.length >= 10) {
      let c = metas.filter((m) => m.normTitle && titlesMatch(e.title, m.normTitle));
      if (c.length > 1 && e.year) {
        const cy = c.filter((m) => m.year === e.year);
        if (cy.length) c = cy;
      }
      if (c.length === 1) hit = c[0];
    }
    if (!hit && e.year && e.firstAuthor) {
      const fa = e.firstAuthor.toLowerCase();
      const c = metas.filter((m) => m.year === e.year
        && m.authors.some((a) => a && a.toLowerCase() === fa));
      if (c.length === 1) hit = c[0];
    }
    if (hit) { map.set(e.num, hit.key); resolved++; }
  }
  return { map, total: entries.length, resolved };
}

// ---------------------------------------------------------------- matching

// Inverted index over source fingerprints: for each paper gram, the sources
// containing it, plus per-source refHit/cwHit counts and matched paper
// positions in ascending order.
export function buildPostings(to, fpList, cfg) {
  const postings = new Map();
  const srcInfo = [];
  for (let i = 0; i < fpList.length; i++) {
    const fp = fpList[i];
    srcInfo[i] = null;
    if (!fp || !fp.hashes || !fp.hashes.size) continue;
    let refHit = 0;
    let cwHit = 0;
    for (const h of fp.hashes) {
      if (to.grams.has(h)) {
        refHit++;
        let arr = postings.get(h);
        if (!arr) postings.set(h, arr = []);
        arr.push(i);
      }
    }
    if (cfg.nearMatchEnabled && fp.cwHashes) {
      for (const h of fp.cwHashes) if (to.cwSet.has(h)) cwHit++;
    }
    srcInfo[i] = { refHit, cwHit, matchedPos: [] };
  }
  for (let p = 0; p < to.gramHashes.length; p++) {
    const arr = postings.get(to.gramHashes[p]);
    if (!arr) continue;
    for (const i of arr) srcInfo[i].matchedPos.push(p);
  }
  return { postings, srcInfo };
}

export function buildMatch(to, matchedPos, refHit, srcCount, srcMeta, cfg, rto) {
  const n = cfg.ngram;
  if (!matchedPos.length) return null;

  let refPassages = [];
  let srcGramPos = null;
  if (rto) {
    const refMatchedPos = [];
    srcGramPos = new Map();
    for (let j = 0; j + n <= rto.lwords.length; j++) {
      const h = hashGramCombined(rto.lwords.slice(j, j + n).join(' '));
      if (!srcGramPos.has(h)) srcGramPos.set(h, j);
      if (to.grams.has(h)) refMatchedPos.push(j);
    }
    refPassages = mergePassages(refMatchedPos, rto, n);
  }

  const passages = mergePassages(matchedPos, to, n);

  // Citation analysis per passage: look after the passage first (parenthetical
  // style), then before it (narrative style).
  let uncited = 0;
  for (const p of passages) {
    const endChar = to.offsets[p.wordEnd - 1] + to.words[p.wordEnd - 1].length;
    let cite = findCitation(to.text, endChar);
    if (!cite.found) cite = findCitationBefore(to.text, to.offsets[p.wordStart]);
    p.cite = cite;
    p.citeStatus = citeStatus(cite, srcMeta.year, srcMeta.authors, srcMeta.biblio, srcMeta.key);
    if (p.citeStatus === 'none') uncited++;
  }

  // Pair paper-side and source-side passages by CONTENT: where each paper
  // passage's first shared gram lands in the source.
  const pairs = [];
  const usedRef = new Set();
  for (const p of passages) {
    let match = -1;
    if (srcGramPos) {
      for (let g = p.wordStart; g + n <= p.wordEnd; g++) {
        const sp = srcGramPos.get(to.gramHashes[g]);
        if (sp === undefined) continue;
        const qi = refPassages.findIndex((q, i) => !usedRef.has(i) && sp >= q.wordStart && sp < q.wordEnd);
        if (qi >= 0) { match = qi; break; }
      }
    }
    if (match >= 0) {
      usedRef.add(match);
      pairs.push({ paper: p, source: refPassages[match] });
    } else {
      pairs.push({ paper: p, source: null });
    }
  }
  for (let i = 0; i < refPassages.length; i++) {
    if (!usedRef.has(i)) pairs.push({ paper: null, source: refPassages[i] });
  }

  return {
    paperPct: coveredCount(matchedPos, n) / Math.max(1, to.lwords.length),
    maxRunWords: passages.length ? passages[0].words : 0,
    reusePct: refHit / Math.max(1, srcCount),
    matchedCount: matchedPos.length,
    passages: passages.slice(0, cfg.maxPassages),
    uncited,
    pairs: pairs.slice(0, cfg.maxPassages),
    matchedPos,
  };
}

export function isMinorMatch(m, cfg) {
  return (m.maxRunWords || 0) < (cfg.minRunWords || 0);
}

export function isProbableVersion(paperPct, reusePct) {
  return paperPct >= VERSION_OVERLAP && reusePct >= VERSION_OVERLAP;
}

// Credit each displayed passage to its earliest-dated source.
export function attributePassages(passages, rows, n) {
  const sets = rows.filter((r) => r.matchedPos && r.matchedPos.length)
    .map((r) => ({ title: r.title, year: parseInt(r.year) || 9999, pos: new Set(r.matchedPos) }));
  for (const p of passages) {
    if (p.wordStart === undefined || p.wordEnd === undefined) continue;
    const holders = [];
    for (const s of sets) {
      let all = true;
      let any = false;
      for (let g = p.wordStart; g + n <= p.wordEnd; g++) {
        if (s.pos.has(g)) any = true;
        else { all = false; break; }
      }
      if (all && any) holders.push(s);
    }
    if (holders.length < 2) continue;
    holders.sort((a, b) => a.year - b.year);
    const fmt = (h) => '"' + h.title + '"' + (h.year !== 9999 ? ' ' + h.year : '');
    const also = holders.slice(1, 4).map(fmt).join(', ');
    p.provenance = 'first appears in ' + fmt(holders[0])
      + (also ? '; also in ' + also : '')
      + (holders.length > 4 ? ' and ' + (holders.length - 4) + ' more' : '');
  }
}

// ---------------------------------------------------------------- sections

export function splitSections(to) {
  const head = /^\s*(?:\d+(?:\.\d+)*[.\)]?\s+)?(abstract|introduction|background|related work|literature review|methods?|methodology|materials and methods|experimental(?: setup)?|results(?: and discussion)?|discussion|conclusions?|summary|acknowledg?e?ments?|references|bibliography|appendix)\s*:?\s*$/i;
  const lines = to.text.split('\n');
  const heads = [];
  let pos = 0;
  for (const line of lines) {
    const t = line.trim();
    if (t.length > 1 && t.length <= 60 && head.test(t)) {
      heads.push({
        name: t.replace(/^\s*(?:\d+(?:\.\d+)*[.\)]?\s*)/, '').replace(/:$/, ''),
        charAt: pos + line.indexOf(t),
      });
    }
    pos += line.length + 1;
  }
  if (heads.length < 2) return [];
  const sections = [];
  let wi = 0;
  for (const h of heads) {
    while (wi < to.offsets.length && to.offsets[wi] < h.charAt) wi++;
    if (sections.length && sections[sections.length - 1].wordStart === wi) continue;
    sections.push({ name: h.name, wordStart: wi });
  }
  for (let i = 0; i < sections.length; i++) {
    sections[i].wordEnd = i + 1 < sections.length ? sections[i + 1].wordStart : to.lwords.length;
  }
  if (sections.length && sections[0].wordStart >= 40) {
    sections.unshift({ name: 'Front matter', wordStart: 0, wordEnd: sections[0].wordStart });
  }
  return sections.filter((s) => s.wordEnd - s.wordStart > 0);
}

export function sectionScores(to, sections, unionMatched, n) {
  const out = [];
  const sorted = Array.from(unionMatched).sort((a, b) => a - b);
  for (const s of sections) {
    const g0 = s.wordStart;
    const g1 = Math.max(g0, s.wordEnd - n + 1);
    const inRange = sorted.filter((g) => g >= g0 && g < g1);
    const total = Math.max(1, s.wordEnd - s.wordStart);
    const pct = Math.min(1, coveredCount(inRange, n) / total);
    out.push({ name: s.name, pct, words: s.wordEnd - s.wordStart });
  }
  return out;
}

// ---------------------------------------------------------------- paraphrase

export function splitUnits(text, maxUnits) {
  const units = [];
  for (const s of String(text || '').split(/(?<=[.!?])\s+/)) {
    const w = s.trim().split(/\s+/).filter(Boolean);
    if (w.length < 12) continue;
    if (w.length <= PARA_WINDOW_WORDS) {
      units.push(w.join(' '));
    } else {
      for (let a = 0; a + 12 <= w.length; a += PARA_WINDOW_STEP) {
        units.push(w.slice(a, a + PARA_WINDOW_WORDS).join(' '));
        if (a + PARA_WINDOW_WORDS >= w.length || units.length >= maxUnits) break;
      }
    }
    if (units.length >= maxUnits) break;
  }
  return units;
}

// Compare paper sentences with little verbatim overlap against matched sources'
// sentences by content-word containment in both directions.
export function paraphraseLocal(to, rows, cfg) {
  const threshold = (cfg.paraContainPct || 65) / 100;
  const paperUnits = [];
  for (const u of splitUnits(to.text, 200)) {
    const lwords = u.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
    const stems = contentStems(lwords);
    if (stems.length < 6) continue;
    const grams = gramHashArray(lwords, cfg.ngram);
    const verbatim = grams.length ? grams.filter((g) => to.unionHashes.has(g)).length / grams.length : 0;
    if (verbatim > 0.4) continue;
    paperUnits.push({ unit: u, stems });
    if (paperUnits.length >= cfg.maxParaphraseUnits) break;
  }
  if (!paperUnits.length) return [];

  const srcUnits = [];
  for (const row of rows.slice(0, PARA_MAX_SOURCES)) {
    if (!row.srcText || !(row.paperPct > 0 || (row.nearPct || 0) * 100 >= cfg.nearWatchPct)) continue;
    for (const u of splitUnits(row.srcText, 20)) {
      const lwords = u.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
      const stems = contentStems(lwords);
      if (stems.length < 6) continue;
      srcUnits.push({ unit: u, source: row.title, stemSet: new Set(stems) });
      if (srcUnits.length >= PARA_MAX_SOURCE_UNITS) break;
    }
    if (srcUnits.length >= PARA_MAX_SOURCE_UNITS) break;
  }
  if (!srcUnits.length) return [];

  const found = [];
  for (const pu of paperUnits) {
    let best = null;
    for (const su of srcUnits) {
      let have = 0;
      for (const s of pu.stems) if (su.stemSet.has(s)) have++;
      const sim = have / pu.stems.length;
      const srcCov = su.stemSet.size ? have / su.stemSet.size : 0;
      if (sim >= threshold && srcCov >= PARA_MIN_SRC_COV && (!best || sim > best.sim)) {
        best = { sim, src: su };
      }
    }
    if (best) found.push({ paper: pu.unit, source: best.src.unit, sourceTitle: best.src.source, sim: best.sim });
  }
  found.sort((a, b) => b.sim - a.sim);
  return found.slice(0, 20);
}

// ---------------------------------------------------------------- verdict

export function buildVerdict(results) {
  const s = [];
  const overall = parseFloat(results.overallPct);
  s.push('Overall, ' + results.overallPct + '% of this paper matches the '
    + results.compared + ' checked source' + (results.compared === 1 ? '' : 's')
    + ' verbatim.');
  if (results.flagged.length) {
    const top = results.flagged[0];
    s.push(results.flagged.length + ' source' + (results.flagged.length === 1 ? ' is' : 's are')
      + ' flagged as strong overlap' + (top ? ', led by "' + top.title + '" at '
      + (top.paperPct * 100).toFixed(1) + '% of the paper' : '') + '.'
      + (results.watch.length ? ' ' + results.watch.length + ' more are worth a look.' : ''));
  } else if (results.watch.length) {
    s.push('No source is flagged, but ' + results.watch.length + ' show'
      + (results.watch.length === 1 ? 's' : '') + ' enough overlap to review.');
  } else {
    s.push('No source shows meaningful overlap.');
  }
  if (results.uncitedPassages > 0) {
    s.push(results.uncitedPassages + ' matched passage'
      + (results.uncitedPassages === 1 ? ' has' : 's have') + ' no citation nearby'
      + (overall >= 5 ? ' - these are the first things to fix.' : '.'));
  }
  if (results.differentPassages > 0) {
    s.push(results.differentPassages + ' matched passage'
      + (results.differentPassages === 1 ? ' cites' : 's cite')
      + ' a DIFFERENT source than the one the text matches - check the reference list');
  } else if (results.passageCount > 0 && !results.uncitedPassages) {
    s.push('Every matched passage is cited or has a citation nearby.');
  }
  const reworded = results.rows.filter((r) => (r.nearPct || 0) * 100 >= 40 && r.paperPct < 0.02);
  if (reworded.length) {
    s.push('"' + reworded[0].title + '" looks reworded rather than copied verbatim ('
      + (reworded[0].nearPct * 100).toFixed(0) + '% near-match); review it by hand.');
  }
  if (parseFloat(results.commonPct) >= 2) {
    s.push(results.commonPct + '% of the paper is phrasing shared by many sources'
      + ' (field-standard wording), shown as common phrases rather than evidence.');
  }
  if (results.minorOverlaps > 0) {
    s.push(results.minorOverlaps + ' source' + (results.minorOverlaps === 1 ? ' has' : 's have')
      + ' only short isolated overlaps, listed as minor.');
  }
  if (results.noText > 0) {
    s.push(results.noText + ' source' + (results.noText === 1 ? ' had' : 's had')
      + ' no readable text and could not be compared.');
  }
  if (results.duplicates.length) {
    s.push(results.duplicates.length + ' duplicate or alternate version'
      + (results.duplicates.length === 1 ? ' was' : 's were')
      + ' excluded so it does not inflate the score.');
  }
  return s;
}

export function scoreClass(pct) {
  if (pct >= 25) return 'flag';
  if (pct >= 10) return 'watch';
  return 'ok';
}

// ---------------------------------------------------------------- page lookup

export function normPageText(s) {
  return String(s || '').replace(/\s+/g, ' ').toLowerCase();
}

export function findPageForSnippet(pages, snippet) {
  const needle = normPageText(snippet).slice(0, 80).trim();
  if (needle.length < 12) return null;
  for (let i = 0; i < pages.length; i++) {
    if (normPageText(pages[i]).indexOf(needle) >= 0) return i + 1;
  }
  return null;
}
