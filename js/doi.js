// DOI and title lookups against public metadata APIs that allow browser calls
// (Crossref, with DataCite as a fallback for datasets and preprints).

const CROSSREF = 'https://api.crossref.org';
const DATACITE = 'https://api.datacite.org';
const TIMEOUT_MS = 20000;

export function normalizeDoi(input) {
  let s = String(input || '').trim();
  s = s.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '');
  s = s.replace(/^doi:\s*/i, '');
  s = s.replace(/^https?:\/\/(www\.)?doi\.org\//i, '');
  s = s.replace(/[\s]+/g, '');
  s = s.replace(/[.,;]+$/, '');
  return s.toLowerCase();
}

export function looksLikeDoi(s) {
  return /^10\.\d{4,9}\/\S+$/.test(normalizeDoi(s));
}

async function fetchJson(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (res.status === 404) return { notFound: true };
    if (res.status === 429) throw new Error('The DOI service is rate-limiting this browser. Wait a minute and try again.');
    if (!res.ok) throw new Error('The DOI service answered ' + res.status + '. Try again in a moment.');
    return { data: await res.json() };
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('The DOI lookup timed out. Check your connection and try again.');
    if (e instanceof TypeError) throw new Error('Could not reach the DOI service. Check your connection, or add the record by hand.');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function yearFrom(parts) {
  if (!parts) return '';
  const p = parts['date-parts'] || parts;
  if (Array.isArray(p) && Array.isArray(p[0]) && p[0][0]) return String(p[0][0]);
  return '';
}

function stripJats(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function crossrefToRecord(m) {
  const authors = (m.author || []).map((a) => ({
    first: a.given || a.first || '',
    last: a.family || a.last || a.name || '',
  })).filter((a) => a.last || a.first);
  const year = yearFrom(m['published-print']) || yearFrom(m['published-online'])
    || yearFrom(m.issued) || yearFrom(m.created) || '';
  return {
    type: mapType(m.type),
    title: (m.title && m.title[0]) || '',
    authors,
    year,
    date: [year, '01', '01'].join('-'),
    publication: (m['container-title'] && m['container-title'][0]) || '',
    volume: m.volume || '',
    issue: m.issue || '',
    pages: m.page || '',
    publisher: m.publisher || '',
    doi: String(m.DOI || '').toLowerCase(),
    url: m.URL || '',
    abstract: stripJats(m.abstract),
    issn: (m.ISSN && m.ISSN[0]) || '',
    source: 'Crossref',
  };
}

function mapType(t) {
  switch (t) {
    case 'journal-article': return 'journalArticle';
    case 'proceedings-article': return 'conferencePaper';
    case 'book': case 'monograph': return 'book';
    case 'book-chapter': return 'bookSection';
    case 'dissertation': return 'thesis';
    case 'report': return 'report';
    case 'posted-content': return 'preprint';
    case 'dataset': return 'dataset';
    default: return 'journalArticle';
  }
}

export async function lookupDoi(rawDoi) {
  const doi = normalizeDoi(rawDoi);
  if (!doi) throw new Error('Enter a DOI, for example 10.1038/nature12373.');
  if (!looksLikeDoi(doi)) throw new Error('"' + rawDoi + '" does not look like a DOI. It should start with 10. and contain a slash.');

  const cr = await fetchJson(CROSSREF + '/works/' + encodeURIComponent(doi));
  if (cr.data && cr.data.message) return crossrefToRecord(cr.data.message);
  if (!cr.notFound) throw new Error('The DOI service returned an unexpected answer.');

  // Crossref does not hold every DOI (DataCite does datasets, software and
  // some preprints).
  const dc = await fetchJson(DATACITE + '/dois/' + encodeURIComponent(doi));
  if (dc.data && dc.data.data && dc.data.data.attributes) {
    const a = dc.data.data.attributes;
    const authors = (a.creators || []).map((c) => ({
      first: c.givenName || (c.nameType === 'Organizational' ? '' : ''),
      last: c.familyName || c.name || '',
    })).filter((x) => x.last);
    return {
      type: 'dataset',
      title: (a.titles && a.titles[0] && a.titles[0].title) || '',
      authors,
      year: String(a.publicationYear || ''),
      date: a.published || (a.publicationYear ? a.publicationYear + '-01-01' : ''),
      publication: (a.publisher && (a.publisher.name || a.publisher)) || '',
      volume: '', issue: '', pages: '', publisher: (a.publisher && a.publisher.name) || '',
      doi,
      url: a.url || ('https://doi.org/' + doi),
      abstract: stripJats((a.descriptions && a.descriptions[0] && a.descriptions[0].description) || ''),
      issn: '',
      source: 'DataCite',
    };
  }
  throw new Error('No record found for ' + doi + '. Check the DOI, or add the record by hand.');
}

export async function searchByTitle(query, limit = 6) {
  const q = String(query || '').trim();
  if (q.length < 3) return [];
  const url = CROSSREF + '/works?query.bibliographic=' + encodeURIComponent(q)
    + '&rows=' + limit + '&select=DOI,title,author,issued,container-title,type,publisher';
  const { data } = await fetchJson(url);
  const items = (data && data.message && data.message.items) || [];
  return items.map((m) => {
    const rec = crossrefToRecord(m);
    return {
      doi: rec.doi,
      title: rec.title,
      year: rec.year,
      publication: rec.publication,
      type: rec.type,
      authors: rec.authors,
      record: rec,
    };
  }).filter((r) => r.title);
}
