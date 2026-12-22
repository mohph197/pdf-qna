// Reference and paper identification helpers (pure ES module, also runs in
// Node). The viewer uses them to turn a clicked citation into the text of the
// bibliography entry it points to, and that text, or the open PDF, into a
// query for a paper lookup.
//
// `pages` is the viewer's extracted text: pages[i].items are pdf.js
// text-content items ({ str, hasEOL, transform, width, height }), in content
// stream order, which LaTeX writes in reading order.

const REFERENCES_HEADING = /^(?:[\dIVX]+\.?\s*)?(?:references|bibliography|literature\s+cited|works\s+cited)$/i;

// Named destinations that are internal structure, never bibliography entries.
const NOT_A_CITATION = /^(?:section|subsection|subsubsection|paragraph|chapter|appendix|part|figure|subfigure|table|subtable|equation|eq|page|hfootnote|footnote|item|algorithm|algocf|alg|lstlisting|listing|theorem|lemma|corollary|proposition|definition|remark|example|assumption|hypothesis|claim|note|doc-start|toc|outline|nameddest)/i;

/** True when a named destination is a LaTeX/hyperref citation target. */
export function isCiteDestName(name) {
  return typeof name === "string" && /^cite[.:]/i.test(name);
}

/** True when a named destination certainly isn't a citation (section, figure…). */
export function isStructuralDestName(name) {
  return typeof name === "string" && NOT_A_CITATION.test(name);
}

/** Group a page's items into lines: [{ x, y, size, start, end, text }]. */
export function pageLines(items) {
  const lines = [];
  let cur = null;
  items.forEach((it, i) => {
    if (!cur) cur = { start: i, end: i + 1, parts: [] };
    cur.end = i + 1;
    cur.parts.push(it.str);
    if (it.str.trim() && cur.x === undefined) {
      cur.x = it.transform[4];
      cur.y = it.transform[5];
      cur.size = Math.hypot(it.transform[2], it.transform[3]) || it.height || 0;
    }
    if (it.hasEOL || i === items.length - 1) {
      if (cur.x !== undefined) lines.push({ x: cur.x, y: cur.y, size: cur.size, start: cur.start, end: cur.end, text: cur.parts.join("") });
      cur = null;
    }
  });
  return lines;
}

/**
 * Where the references section starts: { page, line } (0-based), or null.
 * The last matching heading wins, so a "References" mention in the table of
 * contents doesn't count.
 */
export function findReferencesStart(pages) {
  for (let p = pages.length - 1; p >= 0; p--) {
    const lines = pageLines(pages[p].items);
    for (let l = lines.length - 1; l >= 0; l--) {
      if (REFERENCES_HEADING.test(lines[l].text.trim())) return { page: p, line: l };
    }
  }
  return null;
}

/**
 * The text of the bibliography entry at a destination. `left`/`top` are the
 * destination's PDF coordinates (an XYZ destination's anchor sits at, or just
 * above, the top of the entry's first line). Returns { text, page } or null.
 */
export function referenceAt(pages, pageIndex, left, top) {
  const lines = pageLines(pages[pageIndex]?.items ?? []);
  const first = lineAtAnchor(lines, left, top);
  return first < 0 ? null : entryFrom(pages, pageIndex, lines, first);
}

/**
 * The index in `lines` (from pageLines) of the line a destination at
 * `left`/`top` points to, or -1: the first line below the anchor, in the
 * anchor's column. Some templates (ICLR's natbib setup) put the anchor in the
 * left margin, 25pt before the entry, so allow more room on that side.
 */
export function lineAtAnchor(lines, left, top) {
  let first = -1;
  lines.forEach((ln, i) => {
    if (left != null && (ln.x - left > 40 || left - ln.x > 20)) return;
    if (top != null && (ln.y >= top - 1 || top - ln.y > 40)) return;
    if (first < 0 || ln.y > lines[first].y || (ln.y === lines[first].y && i < first)) first = i;
  });
  return first;
}

// Whether a line starts with a "[12]" or "12." label.
const LABEL = /^\s*(\[[^\]]{1,12}\]|\d{1,3}\.\s)/;

// The bibliography entry whose first line is lines[first] on pages[pageIndex].
function entryFrom(pages, pageIndex, lines, first) {
  const { text, page } = entrySpan(pages, pageIndex, lines, first);
  return { text, page };
}

// The same, as { text, page, end: { page, line } } with the entry's last
// line. At most maxLines continuation lines and about maxChars characters.
function entrySpan(pages, pageIndex, lines, first, { maxLines = 12, maxChars = 700 } = {}) {
  const startX = lines[first].x;
  const lineGap = lines[first].size * 1.25 || 12;
  const parts = [lines[first].text];
  const labelled = LABEL.test(lines[first].text);
  let contX = null; // x of continuation lines in the current column
  let prev = lines[first];
  let p = pageIndex;
  let i = first + 1;
  let pageLinesList = lines;
  const end = { page: pageIndex, line: first };
  for (let n = 0; n < maxLines && parts.join(" ").length < maxChars; n++) {
    if (i >= pageLinesList.length) {
      // The entry may continue on the next page.
      if (++p >= pages.length) break;
      pageLinesList = pageLines(pages[p].items);
      i = 0;
      if (!pageLinesList.length) break;
      prev = null;
    }
    const ln = pageLinesList[i++];
    const newColumn = !prev || ln.y > prev.y + 1 || Math.abs(ln.x - prev.x) > 60;
    if (newColumn) {
      // A continuation at the top of the next column or page: skip running
      // headers and page numbers, then treat the first line as continuation.
      if (/^\s*\d{1,4}\s*$/.test(ln.text)) continue;
      if (labelled && LABEL.test(ln.text)) break;
      // With hanging indents, a line at the new column's flush margin starts
      // the next entry: the previous one ended at the bottom of its column.
      if (!labelled) {
        const col = [ln];
        for (let k = i; k < pageLinesList.length && col.length < 8; k++) {
          const next = pageLinesList[k];
          if (next.y > col.at(-1).y + 1 || Math.abs(next.x - ln.x) > 60) break;
          col.push(next);
        }
        const flushX = Math.min(...col.map((l) => l.x));
        if (ln.x <= flushX + 1 && col.some((l) => l.x > flushX + 2)) break;
      }
      contX = ln.x;
    } else {
      if (labelled && LABEL.test(ln.text)) break;
      if (prev.y - ln.y > lineGap * 1.6) break; // blank line between entries
      if (contX === null) {
        // Hanging indent: continuation lines sit right of the entry's start.
        if (ln.x <= startX + 1 && !labelled) break;
        contX = ln.x;
      } else if (ln.x < contX - 2) {
        break; // back at the flush margin: the next entry
      }
    }
    parts.push(ln.text);
    prev = ln;
    end.page = p;
    end.line = i - 1;
  }
  return { text: cleanText(parts.join("\n")), page: pageIndex, end };
}

// One bracketed list of numbers and ranges: "[7]", "[20,21]", "[3–9]", "[7, 23–27]".
const CITE_NUMBER = String.raw`\d{1,3}(?:\s*[–-]\s*\d{1,3})?`;
const CITE_BRACKET = String.raw`\[\s*${CITE_NUMBER}(?:\s*,\s*${CITE_NUMBER})*\s*\]`;
// A group of them: "[2], [50]", "[23]–[25]", "[4]; [7, 9]".
const NUMBERED_CITE = new RegExp(String.raw`${CITE_BRACKET}(?:\s*[,;–-]\s*${CITE_BRACKET})*`, "g");
// Ranges longer than this are more likely a typo or a misread than a citation.
const MAX_RANGE = 50;

/** The numbers a citation group stands for, with ranges filled in, in order and without repeats. */
function expandRanges(numbers) {
  const out = [];
  numbers.forEach(({ n, rangeFrom }) => {
    const from = rangeFrom ?? n;
    for (let k = n - from > 0 && n - from <= MAX_RANGE ? from + 1 : n; k <= n; k++) if (!out.includes(k)) out.push(k);
  });
  return out;
}

/**
 * Numbered citations written as plain text, for PDFs whose citations aren't
 * links. Returns one { n, item, start, end, group, index } per number written
 * out, with offsets into items[item].str. `group` lists every number the
 * citation group it belongs to stands for, ranges included ("[3–6]" and
 * "[3]–[6]" both mean 3, 4, 5, 6), and `index` is n's place in it. A citation
 * may run across items ("[11–" at a line end, then "19]").
 */
export function numberedCitations(items) {
  const starts = [];
  let text = "";
  for (const it of items) {
    starts.push(text.length);
    text += it.str;
  }
  const out = [];
  for (const m of text.matchAll(NUMBERED_CITE)) {
    const numbers = [];
    let dash = false;
    for (const t of m[0].matchAll(/\d+|[–-]/g)) {
      if (!/\d/.test(t[0])) {
        dash = true;
        continue;
      }
      const n = Number(t[0]);
      numbers.push({ n, rangeFrom: dash ? numbers.at(-1)?.n : undefined, at: m.index + t.index, length: t[0].length });
      dash = false;
    }
    const group = expandRanges(numbers);
    for (const { n, at, length } of numbers) {
      let item = starts.length - 1;
      while (starts[item] > at) item--;
      const start = at - starts[item];
      out.push({ n, item, start, end: Math.min(start + length, items[item].str.length), group, index: group.indexOf(n) });
    }
  }
  return out;
}

const GROUP_SEPARATOR = /^[\s,;[\]–—-]*$/;
const numberLabel = (label) => {
  const m = /^\[?\s*(\d{1,3})\s*\]?$/.exec(label);
  return m ? Number(m[1]) : null;
};

/**
 * Group citation links that are cited together. `segments` is a stretch of
 * page text in reading order, as [{ text, key? }], where `key` names the link
 * a piece of text lies in. Links separated only by brackets, commas,
 * semicolons, dashes and spaces ("[2], [50]", "(He et al., 2016; Ma, 2017)")
 * form a group. A dash between two numbered links is a range: "[23]–[25]"
 * also cites 24, which has no link of its own. Returns the groups, each as
 * [{ key, label } | { n, label }], with { n } for numbers filled into ranges.
 */
export function citationGroups(segments) {
  const tokens = [];
  let gap = "";
  for (const { text, key } of segments) {
    if (key == null) {
      gap += text;
      continue;
    }
    const last = tokens.at(-1);
    if (last?.key === key && !gap.trim()) last.label += gap + text;
    else tokens.push({ key, label: text, gap });
    gap = "";
  }
  const groups = [];
  tokens.forEach((t, i) => {
    // A link's box may take in a neighbouring bracket or comma: "41,".
    const label = t.label.replace(/\s+/g, " ").replace(/^[\s,;[\]()]+|[\s,;[\]()]+$/g, "");
    if (i === 0 || !GROUP_SEPARATOR.test(t.gap)) {
      groups.push([{ key: t.key, label }]);
      return;
    }
    const group = groups.at(-1);
    const from = numberLabel(group.at(-1).label);
    const to = numberLabel(label);
    if (/[–—-]/.test(t.gap) && from != null && to != null && to - from > 1 && to - from <= MAX_RANGE) {
      for (let n = from + 1; n < to; n++) group.push({ n, label: String(n) });
    }
    if (!group.some((m) => m.key === t.key)) group.push({ key: t.key, label });
  });
  return groups;
}

/**
 * The bibliography entry labelled "[n]" in the references section starting
 * at `refsStart` (from findReferencesStart). Returns { text, page, x, y }
 * with the entry's first line position, or null.
 */
export function numberedReference(pages, n, refsStart) {
  if (!refsStart) return null;
  const label = new RegExp(`^\\s*\\[${n}\\]`);
  for (let p = refsStart.page; p < pages.length; p++) {
    const lines = pageLines(pages[p].items);
    const first = lines.findIndex((ln, i) => (p > refsStart.page || i > refsStart.line) && label.test(ln.text));
    if (first >= 0) return { ...entryFrom(pages, p, lines, first), x: lines[first].x, y: lines[first].y + lines[first].size };
  }
  return null;
}

// A heading that ends the bibliography when an appendix follows it.
const APPENDIX_HEADING = /^(?:[A-Z](?:\.\d+)*\.?\s+)?(?:appendix|appendices|supplementary\s+material|supplemental\s+material)\b/i;

/**
 * The references section split into its entries, in reading order:
 * [{ text, n, page, line, end: { page, line } }], where page/line is the
 * entry's first line and end its last (lines as pageLines numbers them), and
 * n the entry's "[n]" label number, or null. Stops at a heading after the
 * bibliography: a line in a larger font than the entries, or an appendix.
 */
export function referenceEntries(pages, refsStart) {
  if (!refsStart) return [];
  const entries = [];
  const sizes = [];
  let p = refsStart.page;
  let lines = pageLines(pages[p].items);
  let l = refsStart.line + 1;
  while (p < pages.length) {
    if (l >= lines.length) {
      if (++p >= pages.length) break;
      lines = pageLines(pages[p].items);
      l = 0;
      continue;
    }
    const ln = lines[l];
    if (/^\s*\d{1,4}\s*$/.test(ln.text)) {
      l++; // a page number
      continue;
    }
    const median = sizes.length ? [...sizes].sort((a, b) => a - b)[sizes.length >> 1] : 0;
    if (APPENDIX_HEADING.test(ln.text.trim()) || (sizes.length >= 3 && ln.size > median * 1.15)) break;
    const { text, end } = entrySpan(pages, p, lines, l, { maxLines: 20, maxChars: 1200 });
    const label = /^\s*\[(\d{1,3})\]/.exec(text);
    entries.push({ text, n: label ? Number(label[1]) : null, page: p, line: l, end });
    sizes.push(ln.size);
    if (end.page !== p) lines = pageLines(pages[end.page].items);
    p = end.page;
    l = end.line + 1;
  }
  return entries;
}

/** The index of the entry (from referenceEntries) that line `line` of page `page` belongs to, or -1. */
export function entryIndexAt(entries, page, line) {
  const before = (a, b) => a.page < b.page || (a.page === b.page && a.line <= b.line);
  const at = { page, line };
  return entries.findIndex((e) => before(e, at) && before(at, e.end));
}

/** Whether an entry from referenceEntries looks like a bibliography entry rather than stray text. */
export function looksLikeReference(entry) {
  return entry.text.length > 30 && (entry.n != null || /\b(1[89]|20)\d{2}[a-z]?\b/.test(entry.text));
}

/**
 * The text under a rectangle ([x1, y1, x2, y2] in PDF coordinates, such as a
 * link annotation's), as { from: { item, offset }, to: { item, offset } }, or
 * null. Character offsets are estimated from each item's width.
 */
export function textInRect(items, rect) {
  const [x1, y1, x2, y2] = [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]), Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3])];
  let from = null;
  let to = null;
  items.forEach((it, i) => {
    if (!it.str || !it.width) return;
    const x = it.transform[4];
    const mid = it.transform[5] + (it.height || Math.hypot(it.transform[2], it.transform[3])) * 0.35;
    if (mid < y1 - 1 || mid > y2 + 1 || x + it.width <= x1 || x >= x2) return;
    const n = it.str.length;
    const start = Math.max(0, Math.round(((x1 - x) / it.width) * n));
    const end = Math.min(n, Math.round(((x2 - x) / it.width) * n));
    if (end <= start) return;
    from ??= { item: i, offset: start };
    to = { item: i, offset: end };
  });
  if (!from) return null;
  // Widths only estimate where characters are: snap to the nearest word
  // boundaries, so "[41]" gives "41" and not "41]" or "[4", and a box that
  // reaches a letter into the next word doesn't take it in.
  const word = (c) => /[\p{L}\p{N}]/u.test(c ?? "");
  const a = items[from.item].str;
  let s = from.offset;
  if (word(a[s]) && word(a[s - 1])) {
    let ws = s;
    let we = s;
    while (word(a[ws - 1])) ws--;
    while (word(a[we])) we++;
    s = we - s >= s - ws ? ws : we;
  }
  while (s < a.length && !word(a[s])) s++;
  if (s < a.length) from.offset = s;
  const b = items[to.item].str;
  let e = to.offset;
  const floor = from.item === to.item ? from.offset : 0;
  if (word(b[e - 1]) && word(b[e])) {
    let ws = e;
    let we = e;
    while (word(b[ws - 1])) ws--;
    while (word(b[we])) we++;
    e = e - ws >= we - e || ws <= floor ? we : ws;
  }
  while (e > floor && !word(b[e - 1])) e--;
  if (from.item === to.item && e <= from.offset) for (e = from.offset; word(b[e]); ) e++;
  if (e > floor) to.offset = e;
  return { from, to };
}

/**
 * The PDF-coordinate box [x1, y1, x2, y2] of the text from `from` to `to`
 * ({ item, offset }), on the line where it starts.
 */
export function textRect(items, from, to) {
  const box = (i, a, b) => {
    const it = items[i];
    const n = it.str.length || 1;
    const x = it.transform[4];
    const y = it.transform[5];
    const height = it.height || Math.hypot(it.transform[2], it.transform[3]);
    return [x + (it.width * a) / n, y - height * 0.2, x + (it.width * b) / n, y + height * 0.9];
  };
  const rect = box(from.item, from.offset, from.item === to.item ? to.offset : items[from.item].str.length);
  for (let i = from.item + 1; i <= to.item; i++) {
    if (Math.abs(items[i].transform[5] - items[from.item].transform[5]) > 2) break; // the next line
    const b = box(i, 0, i === to.item ? to.offset : items[i].str.length);
    rect[2] = Math.max(rect[2], b[2]);
  }
  return rect;
}

/**
 * The sentence around a citation, for showing where a paper is cited:
 * { before, text, after }, where `text` is the citation itself (from `from`
 * to `to`, as { item, offset }) and the others the text around it, cut at
 * sentence ends or else at about 150 and 90 characters, with "…" where cut.
 */
export function citationSnippet(items, from, to) {
  const starts = [];
  let text = "";
  items.forEach((it) => {
    starts.push(text.length);
    text += it.str + (it.hasEOL ? "\n" : "");
  });
  const a = starts[from.item] + from.offset;
  const b = starts[to.item] + to.offset;
  let before = text.slice(Math.max(0, a - 150), a);
  const sentence = [...before.matchAll(/[.!?]\s+(?=[\p{Lu}(\[“"])/gu)].at(-1);
  if (sentence) before = before.slice(sentence.index + sentence[0].length);
  else if (a > 150) before = "…" + before.replace(/^\S*\s/, "");
  let after = text.slice(b, b + 90);
  // Abbreviations don't end the sentence, even one the citation ends inside ("He et al").
  const back = Math.min(b, 8);
  const masked = text
    .slice(b - back, b + 90)
    .replace(/\bet al\.|\be\.g\.|\bi\.e\.|\bFig\.|\bEq\.|\bvs\./g, (m) => "_".repeat(m.length))
    .slice(back);
  const stop = /[.!?](?=\s|$)/.exec(masked);
  if (stop) after = after.slice(0, stop.index + 1);
  else if (b + 90 < text.length) after = after.replace(/\s\S*$/, "") + "…";
  const tidy = (s) => s.replace(/(\p{Ll})-\n(\p{Ll})/gu, "$1$2").replace(/\s+/g, " ");
  let cited = tidy(text.slice(a, b));
  // "Fedus et al. (2018" takes in its closing parenthesis.
  if ((cited.match(/\(/g) ?? []).length > (cited.match(/\)/g) ?? []).length && after.startsWith(")")) {
    cited += ")";
    after = after.slice(1);
  }
  return { before: tidy(before).trimStart(), text: cited, after: tidy(after).trimEnd() };
}

/**
 * Where each bibliography entry is cited. `links` are the PDF's internal
 * links, as [{ page, rect, target: { page, left, top } }] with the link's
 * page index and rectangle and its destination's page index and position.
 * A link whose destination is a bibliography entry cites it. On pages
 * without such links, plain-text numbered citations ("[7]", "[3–6]") cite
 * the entries with those labels, ranges included. Returns
 * { entries, refsStart }, where each entry from referenceEntries also has
 * citations: [{ page, from, to, rect, snippet }] in reading order, with the
 * citation's text span, its box in PDF coordinates and citationSnippet's
 * sentence around it. Pieces of one citation (a link per line, or "4" and
 * "1" linked separately) count once.
 */
export function citationIndex(pages, links = []) {
  const refsStart = findReferencesStart(pages);
  const entries = referenceEntries(pages, refsStart).map((e) => ({ ...e, citations: [] }));
  if (!entries.length) return { entries, refsStart };

  const linesOf = new Map();
  const lines = (p) => {
    if (!linesOf.has(p)) linesOf.set(p, pageLines(pages[p]?.items ?? []));
    return linesOf.get(p);
  };
  const inBibliography = (p, item) => {
    const line = lines(p).findIndex((ln) => ln.start <= item && item < ln.end);
    return line >= 0 && entryIndexAt(entries, p, line) >= 0;
  };

  const found = []; // { entry, page, from, to, rect }
  const linkedPages = new Set();
  for (const { page, rect, target } of links) {
    if (!target || !pages[page] || !pages[target.page]) continue;
    const line = lineAtAnchor(lines(target.page), target.left, target.top);
    const entry = line < 0 ? -1 : entryIndexAt(entries, target.page, line);
    if (entry < 0) continue;
    const span = textInRect(pages[page].items, rect);
    if (!span || inBibliography(page, span.from.item)) continue; // e.g. "Cited on page 3" back-references
    linkedPages.add(page);
    found.push({ entry, page, ...span, rect });
  }

  const byLabel = new Map();
  entries.forEach((e, i) => e.n != null && !byLabel.has(e.n) && byLabel.set(e.n, i));
  if (byLabel.size) {
    pages.forEach((pg, p) => {
      if (linkedPages.has(p)) return;
      const groups = new Map(); // one per citation group as written
      for (const c of numberedCitations(pg.items)) {
        if (inBibliography(p, c.item)) continue;
        if (!groups.has(c.group)) groups.set(c.group, []);
        groups.get(c.group).push(c);
      }
      for (const [group, written] of groups) {
        for (const n of group) {
          const entry = byLabel.get(n);
          if (entry == null) continue;
          // A number filled into a range ("24" in "[23]–[25]") is cited by the whole range.
          const own = written.find((c) => c.n === n);
          const from = own ? { item: own.item, offset: own.start } : { item: written[0].item, offset: written[0].start };
          const last = own ?? written.at(-1);
          const to = { item: last.item, offset: last.end };
          found.push({ entry, page: p, from, to, rect: textRect(pg.items, from, to) });
        }
      }
    });
  }

  // Character offsets into each page's text, to order and merge citations.
  const startsOf = new Map();
  const at = (p, { item, offset }) => {
    if (!startsOf.has(p)) {
      let n = 0;
      startsOf.set(p, pages[p].items.map((it) => ((n += it.str.length + 1), n - it.str.length - 1)));
    }
    return startsOf.get(p)[item] + offset;
  };
  const textBetween = (p, a, b) => {
    let s = "";
    for (let i = a.item; i <= b.item; i++) {
      const str = pages[p].items[i].str + " ";
      s += str.slice(i === a.item ? a.offset : 0, i === b.item ? b.offset : str.length);
    }
    return s;
  };
  found.sort((a, b) => a.page - b.page || at(a.page, a.from) - at(b.page, b.from));
  for (const c of found) {
    const list = entries[c.entry].citations;
    const prev = list.at(-1);
    if (prev && prev.page === c.page && at(c.page, c.from) - at(c.page, prev.to) <= 4) {
      if (at(c.page, c.from) <= at(c.page, prev.to) || /^[\s.,;()[\]–-]*$/.test(textBetween(c.page, prev.to, c.from))) {
        if (at(c.page, c.to) > at(c.page, prev.to)) {
          if (Math.abs(c.rect[1] - prev.rect[1]) < 2) prev.rect = [Math.min(prev.rect[0], c.rect[0]), prev.rect[1], Math.max(prev.rect[2], c.rect[2]), prev.rect[3]];
          prev.to = c.to;
        }
        continue;
      }
    }
    list.push({ page: c.page, from: c.from, to: c.to, rect: c.rect });
  }
  for (const e of entries) for (const c of e.citations) c.snippet = citationSnippet(pages[c.page].items, c.from, c.to);
  return { entries, refsStart };
}

/** Join extracted lines: undo end-of-line hyphenation and squash whitespace. */
export function cleanText(text) {
  return text
    .normalize("NFKC")
    .replace(/(\p{Ll})-\n(\p{Ll})/gu, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

const DOI = /\b(10\.\d{4,9}\/[^\s"<>]+)/i;
const ARXIV = /(?:arxiv(?:\.org\/(?:abs|pdf)\/|\s*:\s*|\s+preprint\s+(?:arxiv\s*:\s*)?)|\babs\/)(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?/i;

function trimDoi(doi) {
  return doi.replace(/[.,;:)\]}]+$/, "");
}

/**
 * Parse a bibliography entry into a lookup query: { doi?, arxiv?, title? }.
 * The title guess takes the first sentence after the author list, skipping a
 * year, or a quoted title when there is one.
 */
export function parseReference(text) {
  const body = text.replace(/^\s*(?:\[[^\]]{1,12}\]|\d{1,3}\.)\s*/, "").trim();
  const out = {};
  const doi = body.match(DOI);
  if (doi) out.doi = trimDoi(doi[1]);
  const arxiv = body.match(ARXIV);
  if (arxiv) out.arxiv = arxiv[1];
  const quoted = body.match(/[“"]([^”"]{12,300}?)[,.]?[”"]/);
  if (quoted) {
    out.title = quoted[1].trim();
    return out;
  }
  // Split at sentence ends, but not after an initial ("K. He") or an
  // abbreviation, and only where a new sentence starts.
  const sentences = body
    .split(/(?<![\s.\-‐–][A-Z]|^[A-Z]|\bvol|\bno|\bpp|\bEds?|\bJr|\bSt)[.?!]\s+(?=[\p{Lu}\d"“(\[]|arXiv|https?:)/u)
    .map((s) => s.trim())
    .filter(Boolean);
  for (let k = 1; k < sentences.length; k++) {
    const s = sentences[k].replace(/[.,]$/, "");
    if (/^\(?\d{4}[a-z]?\)?$/.test(s)) continue; // "2018." in ACL style
    if (/^(?:In\b|Proc\b|Proceedings\b|arXiv\b|CoRR\b|URL\b|https?:)/i.test(s)) break;
    if (s.split(/\s+/).length < 2) continue;
    out.title = s.replace(/^\(?\d{4}[a-z]?\)?[.,:]?\s+/, "");
    break;
  }
  return out;
}

/** Paper identifiers in a URL: { doi?, arxiv?, acl? }. */
export function idsFromUrl(url) {
  const out = {};
  let u;
  try {
    u = new URL(url);
  } catch {
    return out;
  }
  const path = decodeURIComponent(u.pathname);
  const host = u.hostname.replace(/^www\./, "");
  if (/(^|\.)arxiv\.org$/.test(host)) {
    const m = path.match(/^\/(?:abs|pdf|html)\/(.+?)(?:v\d+)?(?:\.pdf)?\/?$/);
    if (m) out.arxiv = m[1];
  } else if (host === "aclanthology.org") {
    const m = path.match(/^\/([A-Z0-9][\w.-]+?)(?:\.pdf)?\/?$/i);
    if (m) out.acl = m[1];
  } else if (host === "doi.org" || host === "dx.doi.org") {
    const m = path.match(/^\/(10\.\d{4,9}\/.+)$/);
    if (m) out.doi = m[1];
  } else {
    // Publisher PDF URLs often embed the DOI: …/content/pdf/10.1007/s11263-015-0816-y.pdf
    const m = (path + u.search).match(DOI);
    if (m) out.doi = trimDoi(m[1].replace(/\.pdf$/i, ""));
  }
  return out;
}

// CVF's open access site (openaccess.thecvf.com: CVPR, ICCV, WACV) serves a
// paper's supplementary material as a PDF of its own, named after the first
// author and the first words of the title:
// /content/CVPR2023/supplemental/Cherti_Reproducible_Scaling_Laws_CVPR_2023_supplemental.pdf
// Its citations are numbered by the main paper's bibliography, which isn't
// in it; the main paper's PDF name starts with the same words.
const CVF = "https://openaccess.thecvf.com";
const CVF_SUPPLEMENT = /^\/content\/([A-Z]+\d{4})\/supplemental\/(([^/_]+)_([^/]+?))_[A-Z]+_\d{4}_supplemental\.pdf$/i;

/**
 * For a CVF supplementary-material PDF's URL, { conference, path, prefix,
 * query }: the proceedings ("CVPR2023"), the URL's path, the file name's
 * author-and-title prefix, and the title words to search the proceedings
 * for. Null for any other URL.
 */
export function cvfSupplement(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const m = u.origin === CVF ? CVF_SUPPLEMENT.exec(u.pathname) : null;
  return m && { conference: m[1], path: u.pathname, prefix: m[2], query: m[4].replace(/_/g, " ") };
}

/**
 * The main paper's PDF URL for a CVF supplement (from cvfSupplement), read
 * from the proceedings' search results page: the paper listed with that
 * supplement, or else the only paper whose file name starts with the
 * supplement's prefix. Null when neither is there.
 */
export function cvfMainPaper(html, supplement) {
  const papers = (block) => [...block.matchAll(/href="([^"]*\/papers\/[^"/]+_paper\.pdf)"/g)].map((m) => m[1]);
  const absolute = (href) => new URL(href, `${CVF}/`).href;
  const listing = html.split(/<dt\b/).find((block) => block.includes(`href="${supplement.path}"`));
  const listed = listing ? papers(listing) : [];
  if (listed.length === 1) return absolute(listed[0]);
  const prefixed = [...new Set(papers(html))].filter((href) => href.split("/").at(-1).startsWith(`${supplement.prefix}_`));
  return prefixed.length === 1 ? absolute(prefixed[0]) : null;
}

/**
 * A lookup query for the open paper: identifiers from its URL, or else an
 * arXiv stamp or DOI on the first page, plus a title from the PDF metadata
 * or the largest text on the first page. With both, a lookup can find the
 * published version of an arXiv preprint by its title.
 */
export function paperQuery({ url, pages, metadataTitle }) {
  const first = pages[0] ? pageLines(pages[0].items) : [];
  const title = usableTitle(metadataTitle) ?? titleFromLayout(first);
  const query = url ? idsFromUrl(url) : {};
  if (!query.arxiv && !query.acl && !query.doi) {
    const firstText = first.map((l) => l.text).join("\n");
    // arXiv stamps every page's margin with "arXiv:1512.03385v1 [cs.CV] 10 Dec 2015".
    const stamp = firstText.match(/arXiv:(\d{4}\.\d{4,5})(?:v\d+)?\s*\[/);
    const doi = firstText.match(/(?:doi(?:\.org\/|:\s*)|DOI\s+)(10\.\d{4,9}\/\S+)/i);
    if (stamp) query.arxiv = stamp[1];
    else if (doi) query.doi = trimDoi(doi[1]);
  }
  if (title) query.title = title;
  return query;
}

function usableTitle(t) {
  if (!t) return null;
  t = t.replace(/\s+/g, " ").trim();
  if (t.split(" ").length < 3 || t.length > 300) return null;
  if (/^(untitled|microsoft word|title)\b|\.(docx?|tex|dvi|pdf)$|^[\w-]+$/i.test(t)) return null;
  return t;
}

// The paper title is usually the largest text in the top half of page one.
function titleFromLayout(lines) {
  const top = lines.filter((l) => /\p{L}{2}/u.test(l.text) && l.size > 0);
  if (!top.length) return null;
  const highest = Math.max(...top.map((l) => l.y));
  const candidates = top.filter((l) => l.y > highest - 400 && !/arxiv:/i.test(l.text));
  if (!candidates.length) return null;
  const max = Math.max(...candidates.map((l) => l.size));
  const title = candidates.filter((l) => l.size >= max - 0.5).sort((a, b) => b.y - a.y);
  // Title lines are contiguous; stop at the first big vertical jump.
  const kept = [title[0]];
  for (const l of title.slice(1)) {
    if (kept.at(-1).y - l.y > max * 2.2) break;
    kept.push(l);
  }
  return usableTitle(cleanText(kept.map((l) => l.text).join("\n")));
}

const words = (s) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1);

/**
 * Whether a found paper's title fits the text it was looked up from (a
 * reference entry or a title guess). The title must occur in the text as a
 * whole (ignoring case, punctuation, spacing and hyphenation), or else all
 * its words must occur, with one allowed missing from a long title. So
 * "Deep Residual Learning for Image Recognition: A Survey" doesn't fit a
 * reference to "Deep residual learning for image recognition".
 */
export function titleFits(foundTitle, text) {
  const t = words(foundTitle ?? "");
  if (!t.length) return false;
  const key = t.join("");
  if (key.length >= 10 && words(text ?? "").join("").includes(key)) return true;
  const have = new Set(words(text ?? ""));
  const missing = t.filter((w) => !have.has(w)).length;
  return missing <= (t.length >= 8 ? 1 : 0);
}
