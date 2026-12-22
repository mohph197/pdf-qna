// Paper previews: clicking a citation shows the cited paper (title, authors,
// venue, citation count, summary, links) in a card, and the toolbar's info
// button shows the same for the open paper. Lookups go through the service
// worker (Semantic Scholar, Crossref, OpenAlex, arXiv). Hovering a citation
// starts its lookup, so the card is usually ready by the time it's clicked.
// In PDFs whose citations aren't links, plain-text numbered citations ("[12]")
// work the same way. For citations cited together ("[2], [50]", "[23]–[25]",
// "(He et al., 2016; Ma, 2017)") the card steps through the whole group.
// Supplementary material that CVF serves as a PDF of its own has no
// bibliography; its numbered citations are looked up in the main paper's.
// The other way round, clicking an entry in the references section lists
// every place the paper cites it; the card steps through them and scrolls
// the PDF to each.

import {
  citationGroups,
  citationIndex,
  cvfSupplement,
  entryIndexAt,
  findReferencesStart,
  isCiteDestName,
  isStructuralDestName,
  looksLikeReference,
  numberedCitations,
  numberedReference,
  pageLines,
  paperQuery,
  parseReference,
  referenceAt,
  referenceEntries,
} from "../../lib/references.js";
import { getSettings } from "../../shared/models.js";
import { h } from "./dom.js";

const VIEWER = chrome.runtime.getURL("vendor/pdfjs/web/viewer.html");

let app;
let getDoc; // () => state.doc or null
let getSource; // () => the PDF's original URL or null
let enabled = true;
let pop = null; // { el, anchorEl, kind, step? }
let mark = null; // { el, page, rect }: the citation the "cited at" card went to
const cache = new Map(); // JSON query -> Promise<paper|null>
const citations = new Map(); // JSON destination -> Promise<{ ref, query } | null>
const CITE_LINK = ".annotationLayer [data-internal-link] a";
const TEXT_SPAN = ".textLayer span:not(.markedContent):not(.qa-hl):not(.highlight)";

export function initPapers(options) {
  ({ app, getDoc, getSource } = options);
  getSettings().then((s) => (enabled = s.citationPreviews));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.citationPreviews) enabled = changes.citationPreviews.newValue !== false;
  });
  addInfoButton();
  // Capture phase, so the card replaces pdf.js's own jump to the reference.
  document.addEventListener("click", onLinkClick, true);
  document.addEventListener("pointerover", onLinkHover);
  document.addEventListener("pointermove", onTextHover);
  document.addEventListener("mousedown", (e) => {
    if (pop && !pop.el.contains(e.target) && !pop.anchorEl?.contains(e.target)) closePop();
  });
  document.addEventListener("keydown", (e) => e.key === "Escape" && closePop());
  // Capture phase, so pdf.js doesn't also turn the page.
  document.addEventListener(
    "keydown",
    (e) => {
      const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!d || !pop?.step || e.altKey || e.ctrlKey || e.metaKey || e.target.closest?.("input, textarea, select, [contenteditable]")) return;
      e.preventDefault();
      e.stopPropagation();
      pop.step(d);
    },
    true,
  );
  app.eventBus.on("documentloaded", () => {
    closePop();
    citations.clear();
  });
  // Re-rendering a page (zoom, rotation) removes the citation marker.
  app.eventBus.on("pagerendered", ({ pageNumber }) => mark?.page === pageNumber - 1 && placeMark());
}

// ---------------------------------------------------------------------------
// Lookups

function lookup(query) {
  const key = JSON.stringify(query);
  if (!cache.has(key)) {
    const p = chrome.runtime.sendMessage({ type: "lookupPaper", query }).then((res) => {
      if (!res?.ok) throw Object.assign(new Error(res?.error?.message ?? "Lookup failed."), { code: res?.error?.code });
      return res.paper;
    });
    cache.set(key, p);
    p.catch(() => cache.delete(key)); // errors are worth retrying
  }
  return cache.get(key);
}

// ---------------------------------------------------------------------------
// Citation links

// The destination behind an internal link's href ("…#cite.he2016" or an
// escaped JSON array), or null.
function destFromHref(href) {
  const i = href?.indexOf("#") ?? -1;
  if (i < 0 || i === href.length - 1) return null;
  const hash = unescape(href.slice(i + 1));
  if (hash.startsWith("[")) {
    try {
      return JSON.parse(hash);
    } catch {
      return null;
    }
  }
  return hash.includes("=") ? null : hash; // "page=3&zoom=…" is a view, not a destination
}

// The destination of a link that may be a citation, or null.
function citationDest(target) {
  const a = target.closest?.(CITE_LINK);
  if (!a || !enabled || !getDoc()) return null;
  const dest = destFromHref(a.getAttribute("href"));
  return dest == null || isStructuralDestName(dest) ? null : { a, dest };
}

function onLinkClick(e) {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const link = citationDest(e.target);
  if (link && isSupplement(getDoc())) {
    // Its citation links point into the main paper, which isn't this file.
    // Other links (to its own figures and tables) keep their usual behavior.
    const cite = linkTextCitation(link);
    if (!cite) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    showCitation(numberedMembers(cite.group), cite.index, link.a).catch(() => {});
    return;
  }
  if (!link) {
    // Plain text has no default action to replace; a drag selects text.
    const cite = getSelection().isCollapsed && textCitation(e);
    if (cite) {
      showCitation(numberedMembers(cite.group), cite.index, cite.anchor).catch(() => {});
      return;
    }
    // A click (not a double click) on a bibliography entry lists where it's cited.
    const ref = e.detail === 1 && getSelection().isCollapsed && referenceUnder(e);
    if (ref) showCitedAt(ref);
    return;
  }
  e.preventDefault();
  e.stopImmediatePropagation();
  let group = null;
  try {
    group = linkGroup(link);
  } catch {} // without its group, the card still shows this citation
  const members = group?.members ?? [{ dest: link.dest }];
  showCitation(members, group?.index ?? 0, link.a).catch(() => app.pdfLinkService.goToDestination(link.dest));
}

let hoverTimer = null;
function onLinkHover(e) {
  clearTimeout(hoverTimer);
  const link = citationDest(e.target);
  if (!link) return;
  // A short dwell, so sweeping the pointer across a page doesn't look up
  // every citation it crosses.
  hoverTimer = setTimeout(() => {
    const cite = isSupplement(getDoc()) ? linkTextCitation(link) : null;
    resolveCitation(cite ? { numbered: cite.group[cite.index] } : link.dest)
      .then((cite) => cite && lookup(cite.query))
      .catch(() => {});
  }, 150);
}

const numberedMembers = (group) => group.map((n) => ({ dest: { numbered: n }, label: String(n) }));

// Show the card for members[index], a citation in a group of citations
// ([{ dest, label? }]) that the card can step through.
async function showCitation(members, index, linkEl) {
  const { dest } = members[index];
  const pending = resolveCitation(dest);
  if (dest.numbered && isSupplement(getDoc())) {
    // Reading the main paper's references takes a moment the first time.
    const quick = await Promise.race([pending.then(() => true, () => true), new Promise((r) => setTimeout(() => r(false), 100))]);
    if (!quick) openPop(linkEl, "cite", () => h("p", { class: "qa-pop-note qa-muted" }, "Reading the main paper's references…"));
    const shown = pop;
    const cite = await pending.catch((e) => e);
    if (pop !== shown) return; // closed, or replaced by another card, meanwhile
    if (!cite?.ref) {
      const message =
        cite instanceof Error
          ? `This PDF is supplementary material without references of its own, and ${cite.message}.`
          : `[${dest.numbered}] isn't in the main paper's references.`;
      openPop(linkEl, "cite", () => h("p", { class: "qa-pop-note qa-muted" }, message));
      return;
    }
  }
  const cite = await pending;
  // Other links (to a section, figure or footnote) keep their usual behavior.
  if (!cite) {
    app.pdfLinkService.goToDestination(dest);
    return;
  }
  // Group members that lead to a bibliography entry, each entry once.
  const resolved = await Promise.all(members.map((m, i) => (i === index ? cite : resolveCitation(m.dest).catch(() => null))));
  const entries = [];
  members.forEach((m, i) => {
    const c = resolved[i];
    if (c && !entries.some((e) => e.cite.ref.text === c.ref.text)) entries.push({ ...m, cite: c });
  });
  const at = entries.findIndex((e) => e.cite.ref.text === cite.ref.text);
  openPop(linkEl, "cite", () => citationCard(entries, at));
}

function citationCard(entries, index) {
  const card = (entry) =>
    paperCard(entry.cite.query, {
      reference: entry.cite.ref.text,
      ...(entry.cite.inMainPaper
        ? {
            // The entry is in another PDF: open it there, in a new tab.
            goToReference: () => window.open(`${viewerFor(entry.cite.inMainPaper.url)}#page=${entry.cite.inMainPaper.page + 1}`, "_blank", "noreferrer"),
            goToLabel: "Open in the main paper ↗",
          }
        : {
            goToReference: () => {
              closePop();
              app.pdfLinkService.goToDestination(entry.cite.goTo ?? entry.dest);
            },
          }),
    });
  if (entries.length < 2) return card(entries[0]);

  const body = h("div", {});
  const counter = h("span", { class: "qa-pop-count", "aria-live": "polite" });
  const stepButton = (d, text, title) =>
    h("button", { class: "qa-pop-step", type: "button", title, "aria-label": title, onclick: () => show(index + d) }, text);
  const prev = stepButton(-1, "‹", "Previous cited paper (←)");
  const next = stepButton(1, "›", "Next cited paper (→)");
  const show = (i) => {
    if (i < 0 || i >= entries.length) return;
    index = i;
    const { label } = entries[i];
    const name = !label ? "" : /^\d+$/.test(label) ? `[${label}]` : label;
    counter.textContent = `${name ? `${name} · ` : ""}${i + 1} of ${entries.length}`;
    prev.disabled = i === 0;
    next.disabled = i === entries.length - 1;
    body.replaceChildren(card(entries[i]));
    // The neighbours are likely next.
    for (const e of [entries[i - 1], entries[i + 1]]) e && lookup(e.cite.query).catch(() => {});
  };
  pop.step = (d) => show(index + d);
  show(index);
  return h("div", {}, h("div", { class: "qa-pop-nav" }, prev, counter, next), body);
}

// The text a few lines around a link, in reading order, as { segments, self,
// links }: links are the page's citation links, segments are [{ text, key? }]
// with key the index in links of the link a character lies in, and self is
// `link`'s index. Null when
// the text layer isn't there. Works from the text layer's character boxes.
function linkSegments(link) {
  const pageDiv = link.a.closest(".page");
  const spans = [...(pageDiv?.querySelectorAll(TEXT_SPAN) ?? [])];
  if (!spans.length) return null;
  const links = [...pageDiv.querySelectorAll(CITE_LINK)]
    .map((a) => (a === link.a ? link : citationDest(a)))
    .filter(Boolean)
    .map((l) => ({ ...l, rect: l.a.getBoundingClientRect() }));
  const self = links.findIndex((l) => l.a === link.a);
  const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const inside = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  const spanRects = spans.map((s) => s.getBoundingClientRect());
  const near = spanRects.flatMap((r, i) => (overlaps(r, links[self].rect) ? [i] : []));
  if (!near.length) return null;

  const segments = [];
  for (let i = Math.max(0, near[0] - 30); i < Math.min(spans.length, near.at(-1) + 31); i++) {
    const text = spans[i].textContent;
    const eol = spans[i].nextSibling?.nodeName === "BR" ? " " : "";
    const candidates = links.filter((l) => overlaps(l.rect, spanRects[i]));
    if (!candidates.length) {
      segments.push({ text: text + eol });
      continue;
    }
    for (let c = 0; c < text.length; c++) {
      const r = textRange(spans[i], c, c + 1).getBoundingClientRect();
      const hit = candidates.find((l) => inside(l.rect, r.left + r.width / 2, r.top + r.height / 2));
      segments.push({ text: text[c], key: hit ? links.indexOf(hit) : undefined });
    }
    if (eol) segments.push({ text: eol });
  }
  return { segments, self, links };
}

// The group of citation links cited together with `link` ("[2], [50]",
// "[23]–[25]"), as { members: [{ dest, label }], index }, or null.
function linkGroup(link) {
  const around = linkSegments(link);
  if (!around) return null;
  const { segments, self, links } = around;
  const group = citationGroups(segments).find((g) => g.some((m) => m.key === self));
  if (!group || group.length < 2) return null;
  return {
    members: group.map((m) => (m.key == null ? { dest: { numbered: m.n }, label: m.label } : { dest: links[m.key].dest, label: m.label })),
    index: group.findIndex((m) => m.key === self),
  };
}

// The numbered citation ("[34]", or a number in "[19, 27, 49]") written in
// the text a link covers, as { group, index } like numberedCitations gives,
// or null. A supplement's links point into its main paper, so their text is
// all there is to go on.
function linkTextCitation(link) {
  const around = linkSegments(link);
  if (!around) return null;
  let text = "";
  let from = -1;
  let to = -1;
  for (const seg of around.segments) {
    if (seg.key === around.self) {
      if (from < 0) from = text.length;
      to = text.length + seg.text.length;
    }
    text += seg.text;
  }
  const cite = from < 0 ? null : numberedCitations([{ str: text }]).find((c) => c.start < to && from < c.end);
  return cite ? { group: cite.group, index: cite.index } : null;
}

function resolveCitation(dest) {
  const key = JSON.stringify(dest);
  if (!citations.has(key)) {
    const p = findCitation(dest);
    citations.set(key, p);
    p.catch(() => citations.get(key) === p && citations.delete(key)); // worth retrying
  }
  return citations.get(key);
}

// The bibliography entry a citation link points to and its lookup query, or
// null when the link isn't a citation.
async function findCitation(dest) {
  const pdf = app.pdfDocument;
  const doc = getDoc();
  if (dest.numbered && isSupplement(doc)) {
    const main = await mainPaper(doc);
    const ref = numberedRef(main, dest.numbered);
    if (!ref) return null;
    return { ref, query: { ...parseReference(ref.text), context: ref.text }, inMainPaper: { url: main.url, page: ref.page } };
  }
  if (dest.numbered) {
    const ref = numberedRef(doc, dest.numbered);
    if (!ref) return null;
    return { ref, query: { ...parseReference(ref.text), context: ref.text }, goTo: [ref.page, { name: "XYZ" }, ref.x, ref.y, null] };
  }
  const explicit = typeof dest === "string" ? await pdf.getDestination(dest) : dest;
  if (!Array.isArray(explicit)) throw new Error("unresolved destination");
  const pageIndex = Number.isInteger(explicit[0]) ? explicit[0] : await pdf.getPageIndex(explicit[0]);
  const [left, top] = destPoint(explicit);
  const ref = referenceAt(doc.pages, pageIndex, left, top);
  // Without a "cite." name, the target must look like a bibliography entry.
  const refsStart = referencesStart(doc);
  const looksLikeReference =
    ref &&
    (isCiteDestName(dest) ||
      (refsStart && pageIndex >= refsStart.page && /\b(1[89]|20)\d{2}[a-z]?\b/.test(ref.text) && ref.text.length > 30));
  return looksLikeReference ? { ref, query: { ...parseReference(ref.text), context: ref.text } } : null;
}

// Where the references section starts ({ page, line, item }), or false.
function referencesStart(doc) {
  if (doc.refsStart === undefined) {
    const start = findReferencesStart(doc.pages);
    doc.refsStart = start ? { ...start, item: pageLines(doc.pages[start.page].items)[start.line].start } : false;
  }
  return doc.refsStart;
}

function destPoint(explicit) {
  const [, { name } = {}, ...args] = explicit;
  switch (name) {
    case "XYZ":
      return [args[0], args[1]];
    case "FitH":
    case "FitBH":
      return [null, args[0]];
    case "FitR":
      return [args[0], args[3]];
    default:
      return [null, null];
  }
}

// ---------------------------------------------------------------------------
// Supplementary material in a PDF of its own

// Whether the open PDF is supplementary material whose citations number the
// main paper's bibliography: it has no references section, and it comes from
// a site that serves supplements apart from their papers (CVF's).
function isSupplement(doc) {
  return !!doc && !referencesStart(doc) && !!cvfSupplement(getSource() ?? "");
}

// The main paper's text, as { url, pages }, read once per document. Rejects
// with the end of a sentence saying what went wrong.
function mainPaper(doc) {
  doc.mainPaper ??= (async () => {
    const res = await chrome.runtime.sendMessage({ type: "findMainPaper", url: getSource() });
    if (!res?.ok) throw new Error(`its main paper couldn't be looked up (${res?.error?.message ?? "no answer"})`);
    if (!res.url) throw new Error("its main paper wasn't found");
    let task;
    try {
      const r = await fetch(res.url, { credentials: "include" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      task = globalThis.pdfjsLib.getDocument({ data: new Uint8Array(await r.arrayBuffer()) });
      const pdf = await task.promise;
      const pages = [];
      for (let p = 1; p <= pdf.numPages; p++) {
        const tc = await (await pdf.getPage(p)).getTextContent({ includeMarkedContent: true, disableNormalization: true });
        pages.push({ items: tc.items.filter((it) => it.str !== undefined) });
      }
      return { url: res.url, pages };
    } catch (e) {
      throw new Error(`its main paper couldn't be read (${e.message})`);
    } finally {
      task?.destroy().catch(() => {});
    }
  })();
  doc.mainPaper.catch(() => (doc.mainPaper = null)); // worth retrying
  return doc.mainPaper;
}

// ---------------------------------------------------------------------------
// Unlinked numbered citations

function numberedRef(doc, n) {
  doc.numberedRefs ??= new Map();
  if (!doc.numberedRefs.has(n)) doc.numberedRefs.set(n, numberedReference(doc.pages, n, referencesStart(doc)));
  return doc.numberedRefs.get(n);
}

const spanItems = new WeakMap(); // text-layer span -> text-content item index

// Span i is item i, but pdf.js leaves out items with empty strings.
function spanItem(span, items) {
  if (!spanItems.has(span)) {
    const dom = span.closest(".textLayer").querySelectorAll(TEXT_SPAN);
    if (dom.length !== items.filter((it) => it.str !== "").length) return null;
    let next = 0;
    items.forEach((it, i) => it.str !== "" && spanItems.set(dom[next++], i));
  }
  return spanItems.get(span);
}

// The plain-text numbered citation under the pointer, as { dest, span,
// anchor }, or null. Only before the references section, on pages without
// citation links of their own, and when the bibliography has that entry.
function textCitation(e) {
  const span = e.target.closest?.(TEXT_SPAN);
  const doc = getDoc();
  if (!span || !enabled || !doc) return null;
  const pageDiv = span.closest(".page");
  const pageIndex = Number(pageDiv?.dataset.pageNumber) - 1;
  const refsStart = referencesStart(doc);
  // A supplement's citations are all in the main paper's bibliography.
  const supplement = isSupplement(doc);
  const items = doc.pages[pageIndex]?.items;
  if ((!refsStart && !supplement) || !items || (refsStart && pageIndex > refsStart.page)) return null;
  const item = spanItem(span, items);
  if (item == null || (refsStart && pageIndex === refsStart.page && item >= refsStart.item)) return null;

  const pos = document.caretPositionFromPoint(e.clientX, e.clientY);
  if (!pos || !span.contains(pos.offsetNode)) return null;
  const before = document.createRange();
  before.setStart(span, 0);
  before.setEnd(pos.offsetNode, pos.offset);
  const offset = before.toString().length;
  doc.textCites ??= [];
  doc.textCites[pageIndex] ??= numberedCitations(items);
  const cite = doc.textCites[pageIndex].find((c) => c.item === item && c.start <= offset && offset <= c.end);
  if (!cite) return null;
  if (!supplement && (!numberedRef(doc, cite.n) || [...pageDiv.querySelectorAll(CITE_LINK)].some((a) => citationDest(a)))) return null;

  const range = textRange(span, cite.start, cite.end);
  const rect = range.getBoundingClientRect();
  return { dest: { numbered: cite.n }, group: cite.group, index: cite.index, span, anchor: { getBoundingClientRect: () => rect, contains: (node) => span.contains(node) } };
}

// A range over characters start..end of an element's text, which highlights
// may have split into several text nodes.
function textRange(el, start, end) {
  const range = document.createRange();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let at = 0;
  let started = false;
  for (let node; (node = walker.nextNode()); at += node.length) {
    if (!started && start <= at + node.length) {
      range.setStart(node, start - at);
      started = true;
    }
    if (started && end <= at + node.length) {
      range.setEnd(node, end - at);
      break;
    }
  }
  return range;
}

let textHover = null; // { span, key } of the citation under the pointer
let textHoverTimer = null;
function onTextHover(e) {
  hoverReference(!e.buttons && e.target.closest?.(".textLayer") ? referenceUnder(e) : null);
  const cite = !e.buttons && e.target.closest?.(".textLayer") ? textCitation(e) : null;
  const key = cite && JSON.stringify(cite.dest);
  if (key === (textHover?.key ?? null)) return;
  textHover?.span.classList.remove("qa-cite-text");
  clearTimeout(textHoverTimer);
  textHover = cite && { span: cite.span, key };
  if (!cite) return;
  cite.span.classList.add("qa-cite-text");
  textHoverTimer = setTimeout(() => {
    resolveCitation(cite.dest)
      .then((c) => c && lookup(c.query))
      .catch(() => {});
  }, 150);
}

// ---------------------------------------------------------------------------
// Where a reference is cited

// The bibliography's entries, as referenceEntries gives them, or [].
function bibliography(doc) {
  if (!doc.entries) {
    const start = referencesStart(doc);
    doc.entries = start ? referenceEntries(doc.pages, start) : [];
  }
  return doc.entries;
}

function linesOf(doc, pageIndex) {
  doc.lines ??= [];
  return (doc.lines[pageIndex] ??= pageLines(doc.pages[pageIndex].items));
}

// The bibliography entry under the pointer, as { index, entry, pageIndex, span }, or null.
function referenceUnder(e) {
  const span = e.target.closest?.(TEXT_SPAN);
  const doc = getDoc();
  if (!span || !doc) return null;
  const pageIndex = Number(span.closest(".page")?.dataset.pageNumber) - 1;
  const entries = bibliography(doc);
  const items = doc.pages[pageIndex]?.items;
  if (!entries.length || !items || pageIndex < entries[0].page || pageIndex > entries.at(-1).end.page) return null;
  const item = spanItem(span, items);
  if (item == null) return null;
  const line = linesOf(doc, pageIndex).findIndex((ln) => ln.start <= item && item < ln.end);
  const index = line < 0 ? -1 : entryIndexAt(entries, pageIndex, line);
  return index >= 0 && looksLikeReference(entries[index]) ? { index, entry: entries[index], pageIndex, span } : null;
}

// The text-layer spans of an entry on the pages that are rendered, by page index.
function entrySpans(doc, entry) {
  const out = new Map();
  for (let p = entry.page; p <= entry.end.page; p++) {
    const layer = app.pdfViewer.getPageView(p)?.textLayer?.div;
    const items = doc.pages[p].items;
    const dom = layer ? [...layer.querySelectorAll(TEXT_SPAN)] : [];
    if (!dom.length || dom.length !== items.filter((it) => it.str !== "").length) continue;
    const spanOf = [];
    let next = 0;
    items.forEach((it, i) => it.str !== "" && (spanOf[i] = dom[next++]));
    const lines = linesOf(doc, p);
    const first = p === entry.page ? entry.line : 0;
    const last = p === entry.end.page ? entry.end.line : lines.length - 1;
    const spans = [];
    for (let l = first; l <= last; l++) for (let i = lines[l].start; i < lines[l].end; i++) spanOf[i] && spans.push(spanOf[i]);
    out.set(p, spans);
  }
  return out;
}

let hoveredRef = null; // { index, spans }
function hoverReference(ref) {
  if ((ref?.index ?? null) === (hoveredRef?.index ?? null)) return;
  hoveredRef?.spans.forEach((s) => s.classList.remove("qa-ref-entry"));
  hoveredRef = null;
  if (!ref) return;
  const doc = getDoc();
  const spans = [...entrySpans(doc, ref.entry).values()].flat();
  spans.forEach((s) => s.classList.add("qa-ref-entry"));
  hoveredRef = { index: ref.index, spans };
  citedAt(doc).catch(() => {}); // likely to be clicked
}

// Every entry's citations (citationIndex), computed once per document.
function citedAt(doc) {
  doc.citedAt ??= (async () => {
    const pdf = app.pdfDocument;
    const targets = new Map(); // JSON destination -> Promise<{ page, left, top } | null>
    const target = (dest) => {
      const key = JSON.stringify(dest);
      if (!targets.has(key)) {
        targets.set(
          key,
          (async () => {
            const explicit = typeof dest === "string" ? await pdf.getDestination(dest) : dest;
            if (!Array.isArray(explicit)) return null;
            const page = Number.isInteger(explicit[0]) ? explicit[0] : await pdf.getPageIndex(explicit[0]);
            const [left, top] = destPoint(explicit);
            return { page, left, top };
          })().catch(() => null),
        );
      }
      return targets.get(key);
    };
    const links = [];
    for (let p = 0; p < pdf.numPages; p++) {
      const annotations = await (await pdf.getPage(p + 1)).getAnnotations();
      for (const a of annotations) {
        if (a.subtype !== "Link" || a.dest == null || a.url || isStructuralDestName(a.dest)) continue;
        const t = await target(a.dest);
        if (t) links.push({ page: p, rect: a.rect, target: t });
      }
    }
    return citationIndex(doc.pages, links).entries;
  })();
  doc.citedAt.catch(() => (doc.citedAt = null)); // worth retrying
  return doc.citedAt;
}

// The card for a clicked bibliography entry: every place it's cited, to step
// through. Going to one scrolls the PDF there, marks it and moves the card
// next to it.
function showCitedAt({ index, entry, pageIndex, span }) {
  const doc = getDoc();
  const found = entrySpans(doc, entry).get(pageIndex);
  const spans = found?.length ? found : [span];
  const rect = () => {
    const rs = spans.map((s) => s.getBoundingClientRect());
    const box = { left: Math.min(...rs.map((r) => r.left)), top: Math.min(...rs.map((r) => r.top)), right: Math.max(...rs.map((r) => r.right)), bottom: Math.max(...rs.map((r) => r.bottom)) };
    return { ...box, width: box.right - box.left, height: box.bottom - box.top };
  };
  const anchor = { getBoundingClientRect: rect, contains: (node) => spans.some((s) => s.contains(node)) };
  openPop(anchor, "citedAt", () => {
    const root = h("div", { class: "qa-pop-body" }, h("p", { class: "qa-pop-ref" }, entry.text));
    const status = h("p", { class: "qa-pop-note qa-muted" }, "Finding where it's cited…");
    root.append(status);
    citedAt(doc).then(
      (entries) => pop?.el.contains(root) && status.replaceWith(citedAtList(entries[index]?.citations ?? [])),
      () => (status.textContent = "Couldn't read this PDF's citations."),
    );
    return root;
  });
}

function citedAtList(cites) {
  if (!cites.length) return h("p", { class: "qa-pop-note qa-muted" }, "This reference isn't cited anywhere in the text that Paper Q&A can find.");
  const pages = new Set(cites.map((c) => c.page)).size;
  const summary = `Cited ${cites.length === 1 ? "once" : `${cites.length} times`}${pages > 1 ? ` on ${pages} pages` : ""}`;
  const counter = h("span", { class: "qa-pop-count", "aria-live": "polite" }, summary);
  const stepButton = (d, text, title) =>
    h("button", { class: "qa-pop-step", type: "button", title, "aria-label": title, onclick: () => go(current + d) }, text);
  const prev = stepButton(-1, "‹", "Previous citation (←)");
  const next = stepButton(1, "›", "Next citation (→)");
  const items = cites.map((c, i) =>
    h(
      "li",
      {},
      h(
        "button",
        { class: "qa-cited-at", type: "button", title: `Go to this citation on page ${c.page + 1}`, onclick: () => go(i) },
        h("span", { class: "qa-cited-page" }, `p. ${c.page + 1}`),
        h("span", { class: "qa-cited-text" }, c.snippet.before, h("mark", {}, c.snippet.text), c.snippet.after),
      ),
    ),
  );
  let current = -1;
  const update = () => {
    prev.disabled = current <= 0;
    next.disabled = current >= cites.length - 1;
    items.forEach((li, i) => li.firstChild.setAttribute("aria-current", String(i === current)));
    if (current >= 0) counter.textContent = `${current + 1} of ${cites.length} · page ${cites[current].page + 1}`;
  };
  const go = (i) => {
    if (i < 0 || i >= cites.length) return;
    current = i;
    update();
    items[i].scrollIntoView({ block: "nearest" });
    goToCitation(cites[i]);
  };
  pop.step = (d) => go(current + d);
  update();
  return h("div", {}, h("div", { class: "qa-pop-nav" }, prev, counter, next), h("ol", { class: "qa-cited-list" }, items));
}

// Scroll the PDF to a citation, mark it, and move the card next to it.
function goToCitation(c) {
  mark?.el.remove();
  mark = { el: h("div", { class: "qa-cite-mark" }), page: c.page, rect: c.rect };
  if (!placeMark()) return;
  mark.el.scrollIntoView({ block: "center", inline: "nearest" });
  pop.anchorEl = mark.el;
  place();
}

// Put the marker on its page, sized in percent so zooming keeps it in place.
function placeMark() {
  const pv = app.pdfViewer.getPageView(mark.page);
  if (!pv) return false;
  const { width, height } = pv.viewport;
  const [x1, y1] = pv.viewport.convertToViewportPoint(mark.rect[0], mark.rect[1]);
  const [x2, y2] = pv.viewport.convertToViewportPoint(mark.rect[2], mark.rect[3]);
  const pct = (v, of) => `${(v / of) * 100}%`;
  mark.el.style.setProperty("left", pct(Math.min(x1, x2) - 2, width));
  mark.el.style.setProperty("top", pct(Math.min(y1, y2) - 2, height));
  mark.el.style.setProperty("width", pct(Math.abs(x2 - x1) + 4, width));
  mark.el.style.setProperty("height", pct(Math.abs(y2 - y1) + 4, height));
  if (mark.el.parentNode !== pv.div) pv.div.append(mark.el);
  return true;
}

// ---------------------------------------------------------------------------
// Toolbar info button

let infoButton;

function addInfoButton() {
  const right = document.getElementById("toolbarViewerRight");
  if (!right) return;
  infoButton = h(
    "button",
    {
      id: "qaInfoButton",
      class: "toolbarButton",
      type: "button",
      title: "Paper info: title, venue, citations",
      "aria-haspopup": "dialog",
      onclick: () => (pop?.kind === "info" ? closePop() : showInfo()),
    },
    h("span", {}, "Paper info"),
  );
  right.prepend(infoButton);
}

async function showInfo() {
  const doc = getDoc();
  if (!doc) {
    openPop(infoButton, "info", () => h("p", { class: "qa-pop-note" }, "Open a PDF to see its details."));
    return;
  }
  const meta = await app.pdfDocument.getMetadata().catch(() => ({}));
  const metadataTitle = meta.metadata?.get?.("dc:title") || meta.info?.Title || "";
  const query = paperQuery({ url: getSource(), pages: doc.pages, metadataTitle });
  if (query.title) query.context = query.title;
  openPop(infoButton, "info", () => paperCard(query, { fallbackTitle: metadataTitle || doc.name }));
}

// ---------------------------------------------------------------------------
// Popover

function openPop(anchorEl, kind, render) {
  closePop();
  const label = { info: "Paper info", citedAt: "Where this reference is cited" }[kind] ?? "Cited paper";
  const el = h("div", { class: "qa-pop", role: "dialog", "aria-label": label });
  pop = { el, anchorEl, kind };
  if (kind === "info") infoButton?.setAttribute("aria-expanded", "true");
  document.body.append(el);
  el.append(render());
  place();
  // Re-place once content loads and the card changes height.
  new ResizeObserver(() => pop?.el === el && place()).observe(el);
}

function place() {
  const { el, anchorEl } = pop;
  const r = anchorEl.getBoundingClientRect();
  const margin = 8;
  const width = Math.min(440, innerWidth - 2 * margin);
  el.style.setProperty("width", `${width}px`);
  const below = innerHeight - r.bottom - margin;
  const above = r.top - margin;
  const height = el.offsetHeight;
  const top = below >= height || below >= above ? r.bottom + 6 : Math.max(margin, r.top - 6 - height);
  const left = Math.min(Math.max(margin, r.left + r.width / 2 - width / 2), innerWidth - width - margin);
  el.style.setProperty("top", `${Math.round(top)}px`);
  el.style.setProperty("left", `${Math.round(left)}px`);
  el.style.setProperty("max-height", `${Math.max(160, (top > r.top ? below : above) - 6)}px`);
}

function closePop() {
  mark?.el.remove();
  mark = null;
  if (!pop) return;
  pop.el.remove();
  if (pop.kind === "info") infoButton?.setAttribute("aria-expanded", "false");
  pop = null;
}

// ---------------------------------------------------------------------------
// Card

const nf = new Intl.NumberFormat("en-US");
const scholarSearch = (q) => `https://scholar.google.com/scholar?q=${encodeURIComponent(q)}`;
const viewerFor = (pdfUrl) => `${VIEWER}?src=${encodeURIComponent(pdfUrl)}`;
const link = (href, text, title) => h("a", { href, target: "_blank", rel: "noreferrer", title }, text);

function paperCard(query, { reference, goToReference, goToLabel = "Go to reference ↓", fallbackTitle } = {}) {
  const root = h("div", { class: "qa-pop-body" });
  const refBlock = reference ? h("p", { class: "qa-pop-ref" }, reference) : null;
  const footer = goToReference
    ? h("div", { class: "qa-pop-actions" }, h("button", { class: "qa-link", type: "button", onclick: goToReference }, goToLabel))
    : null;

  const load = () => {
    root.replaceChildren(refBlock ?? "", h("p", { class: "qa-pop-note qa-muted" }, "Looking up the paper…"), footer ?? "");
    const hasQuery = query.doi || query.arxiv || query.acl || query.title;
    (hasQuery ? lookup(query) : Promise.resolve(null)).then(
      (paper) => root.replaceChildren(paper ? paperDetails(paper) : notFound(), footer ?? ""),
      (err) =>
        root.replaceChildren(
          refBlock ?? "",
          h(
            "p",
            { class: "qa-pop-note qa-pop-error" },
            err.message,
            " ",
            h("button", { class: "qa-link", type: "button", onclick: load }, "Retry"),
          ),
          searchLinks(),
          footer ?? "",
        ),
    );
  };

  const searchLinks = () => {
    const q = query.title || fallbackTitle || reference;
    return q ? h("div", { class: "qa-pop-links" }, link(scholarSearch(q), "Search Google Scholar")) : null;
  };

  const notFound = () =>
    h(
      "div",
      {},
      refBlock,
      h(
        "p",
        { class: "qa-pop-note qa-muted" },
        reference
          ? "This reference wasn't found on Semantic Scholar, OpenAlex, Crossref or arXiv."
          : "Couldn't identify this paper on Semantic Scholar, OpenAlex, Crossref or arXiv.",
      ),
      searchLinks(),
    );

  load();
  return root;
}

function paperDetails(p) {
  const authors = p.authors.length > 8 ? [...p.authors.slice(0, 7), `${p.authors.length - 7} more`] : p.authors;
  const venue = [p.venue && p.venueShort && !p.venue.includes(p.venueShort) ? `${p.venue} (${p.venueShort})` : p.venue, p.year]
    .filter(Boolean)
    .join(" · ");
  const pdfUrl = p.arxiv ? `https://arxiv.org/pdf/${p.arxiv}` : /\.pdf($|\?)/i.test(p.pdf ?? "") ? p.pdf : null;
  const stats = [
    p.citations != null &&
      (p.citationsUrl
        ? link(p.citationsUrl, `Cited by ${nf.format(p.citations)}`, `Papers citing this one, on ${p.source}`)
        : h("span", {}, `Cited by ${nf.format(p.citations)}`)),
    p.influential ? h("span", { title: "Citations Semantic Scholar rates as influential" }, `${nf.format(p.influential)} influential`) : null,
    p.references != null && h("span", {}, `${nf.format(p.references)} references`),
  ].filter(Boolean);
  return h(
    "div",
    { class: "qa-paper" },
    h("h3", { class: "qa-paper-title" }, link(p.url, p.title, `Open on ${p.source}`)),
    authors.length ? h("p", { class: "qa-paper-authors" }, authors.join(", ")) : null,
    venue ? h("p", { class: "qa-paper-venue" }, venue) : null,
    stats.length ? h("p", { class: "qa-paper-stats" }, stats.flatMap((s, i) => (i ? [" · ", s] : [s]))) : null,
    p.tldr ? h("p", { class: "qa-paper-tldr" }, h("b", {}, "TL;DR "), p.tldr) : null,
    p.abstract ? h("details", { class: "qa-paper-abstract" }, h("summary", {}, "Abstract"), h("p", {}, p.abstract)) : null,
    h(
      "div",
      { class: "qa-pop-links" },
      link(scholarSearch(p.title), "Google Scholar"),
      p.source === "Crossref" ? null : link(p.url, p.source), // a Crossref result's page is its DOI
      p.arxiv ? link(`https://arxiv.org/abs/${p.arxiv}`, "arXiv") : null,
      p.doi ? link(`https://doi.org/${p.doi}`, "DOI") : null,
      p.pdf ? link(p.pdf, "PDF") : null,
      pdfUrl ? link(viewerFor(pdfUrl), "Open in Paper Q&A", "Open this paper's PDF in a new Paper Q&A tab") : null,
      p.bibtex
        ? h("button", { class: "qa-link", type: "button", onclick: (e) => copy(e.currentTarget, p.bibtex, "Copy BibTeX") }, "Copy BibTeX")
        : null,
    ),
    h("p", { class: "qa-pop-source" }, `Data from ${p.source}`),
  );
}

async function copy(button, text, label) {
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copied";
  } catch {
    button.textContent = "Copy failed";
  }
  setTimeout(() => (button.textContent = label), 1500);
}
