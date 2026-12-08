# Provenance Web

A research library in the browser that checks its own sources.

You keep the papers you cite in one place, and when you draft something the app compares
your text against that library and tells you which passages came from which source, and
whether you cited them. It is the web companion to the [Provenance Zotero
plugin](https://github.com/asmpro7/provenance): same matching engine, no Zotero needed.

Everything runs in the browser. There is no server, no account, and no upload: your
library lives in your browser's own database, and you move it between machines with an
export file.

![The library](docs/library.png)

---

## What it does

**The library**

- Add a paper by DOI, by arXiv/publisher URL, or by title search (Crossref and DataCite).
- Drag in PDFs or Word files; the title, authors, year, DOI and abstract are read from the
  first page, and the full text is extracted for comparison.
- Edit any field by hand, attach a file to a record that has none, delete what you do not need.
- Collections, tags, star, sort, and a search box that looks through titles, authors,
  journals, tags and notes.
- Export and import the whole library (or a selection) as JSON, as a ZIP that carries the
  PDFs, or as RIS / BibTeX / CSV to move in and out of Zotero, EndNote or a spreadsheet.

**The check**

- Pick the paper you are writing and run a check against the library (or a collection).
- Every source is fingerprinted once and cached, so the second check is fast.
- You get an overall share of the paper that matches your sources, a per-source breakdown
  with page numbers, the longest matched passages side by side with the source text, and a
  citation status for each passage: cited, cited nearby, cites something else, or nothing.
- Filters (only flagged, only uncited), a section breakdown (introduction, methods, ...),
  highlight-in-context, CSV export of the whole report, and a print stylesheet.

**What counts as a match**

Verbatim runs of 8 words or more (12 before a passage is reported), a reworded pass over
stemmed content words for near-copies, common-phrase damping so boilerplate does not
inflate the score, and exclusions for the checked paper itself, probable alternate
versions, quoted material and bibliographies.

---

| Check report | Mobile | Dark |
|---|---|---|
| ![Report](docs/report.png) | ![Mobile](docs/mobile.png) | ![Dark](docs/dark.png) |

## Run it locally

Any static file server works; the app needs one because it uses ES modules and a service
worker.

```bash
python3 -m http.server 8080
# then open http://localhost:8080
```

The `sample/` folder has two short PDFs and a draft paragraph that copies from one of
them, if you want something to try before importing your own library.

## Put it on GitHub Pages with your own subdomain

1. Create a new **public** repository, for example `provenance-web`.
2. From this folder:

   ```bash
   git init
   git add .
   git commit -m "Provenance Web"
   git branch -M main
   git remote add origin git@github.com:<your-user>/provenance-web.git
   git push -u origin main
   ```

3. Repository **Settings → Pages**: Source = *Deploy from a branch*, Branch = `main`,
   Folder = `/ (root)`, then Save.
4. Repository **Settings → Pages → Custom domain**: enter
   `provenance.ahmedabdelmageed.me` and Save. The `CNAME` file in this repo already holds
   that name, so this step usually fills itself in.
5. At your DNS provider, add one record:

   | Type  | Name         | Value                     |
   |-------|--------------|---------------------------|
   | CNAME | `provenance` | `<your-user>.github.io`   |

6. Wait for the DNS check, then tick **Enforce HTTPS** once the certificate is issued.

The site is then at `https://provenance.ahmedabdelmageed.me`. No build step, no
dependencies to install, no GitHub Action: the files in the repository are the site.

---

## Your data

- The library lives in IndexedDB inside this browser, under this origin.
- Nothing is uploaded. The only network calls the app makes are the ones you trigger:
  Crossref/DataCite when you look up a DOI or search by title.
- Export regularly if the library matters to you. The JSON export is the whole library;
  the ZIP export adds the PDFs. Import merges by DOI or title, so importing twice does not
  create duplicates.
- Clearing site data for this origin deletes the library. So does a different browser, a
  private window, or a different device: move the library with export and import.

## Limits worth knowing before you rely on it

- **No sync, no accounts.** A static site on GitHub Pages cannot hold your library for you,
  so there is no multi-device sync. Export/import is the way to move it.
- **Scanned PDFs need OCR first.** A PDF that is only page images has no text to compare.
  The app tells you which sources it could not read.
- **DOI lookup needs a network connection** and a DOI that Crossref or DataCite knows.
  A DOI that is not registered, or a publisher that does not deposit, will not resolve;
  add the record by hand.
- **A check is a text comparison, not a judgement.** Overlap with a source is not
  plagiarism by itself: quoting with a citation is fine and shows as *cited*. The report
  shows what matched and how it was cited; you decide what it means.
- **The matching rules were built for English text**: word n-grams, stemmed near-matches,
  and citation patterns such as `[12]` or `(Author, 2017)`. Other scripts are normalised
  and compared, but expect a weaker signal, especially in citation detection.
- **Not every Zotero feature came across.** See below.

## Differences from the Zotero plugin

Carried over from the plugin's engine, with the same defaults and presets (Strict, Normal,
Lenient):

- verbatim n-gram matching and the reworded near-match pass
- paraphrase detection and per-passage citation status, with numbered citations resolved
  through the paper's own reference list
- common-phrase damping, duplicate and alternate-version exclusion
- section scores, source page numbers, `provenance:ignore` tags, quoted-text and
  bibliography exclusion
- the single-file report with filters, sorting, CSV and print

Left out, and why:

- **Semantic Scholar reference fetching.** It needs a network call per paper and a key, and
  it adds nothing to a library you already curate by hand.
- **Batch checks over a whole collection.** One paper at a time keeps the report readable;
  a queue can be added later if it turns out to matter.
- **The Zotero fingerprint index file and per-item history comparison.** Both are
  Zotero-specific storage. Fingerprints are cached in the browser instead, and each check
  keeps its own report.

## Tests

```bash
npm test        # node --test tests/  (no dependencies)
```

33 tests cover the matching engine (tokenising, n-gram hashing, passage merging, citation
detection, bibliography resolution, sections, the end-to-end check and its exclusions) and
the import/export formats (RIS, BibTeX with LaTeX accents, CSV quoting, format detection).

## Licence

MIT. See `LICENSE`.
