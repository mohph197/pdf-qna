// Tests lib/references.js: unit cases for reference parsing and paper ids,
// then every citation link in real PDFs. Each citation's destination must
// lead to the text of its bibliography entry, which must yield a lookup query,
// and every entry must list the places it is cited, with or without links.
// Also tests background/scholar.js's lookups against a fake fetch (no
// network): source racing, fallbacks and picking a paper's published version.
//
//   node tests/references-test.mjs paper1.pdf [paper2.pdf …]

import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { lookupPaper, mainPaperUrl } from "../background/scholar.js";
import {
  citationGroups,
  citationIndex,
  citationSnippet,
  cvfMainPaper,
  cvfSupplement,
  entryIndexAt,
  findReferencesStart,
  idsFromUrl,
  isCiteDestName,
  isStructuralDestName,
  numberedCitations,
  numberedReference,
  pageLines,
  paperQuery,
  parseReference,
  referenceAt,
  referenceEntries,
  textInRect,
  titleFits,
} from "../lib/references.js";

let failed = false;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (e) {
    failed = true;
    console.log(`✗ ${name}\n  ${e.message.split("\n").join("\n  ")}`);
  }
};

await check("parses numbered, author-year and quoted references", () => {
  assert.deepEqual(
    parseReference("[41] K. Simonyan and A. Zisserman. Very deep convolutional networks for large-scale image recognition. In ICLR, 2015."),
    { title: "Very deep convolutional networks for large-scale image recognition" },
  );
  assert.deepEqual(
    parseReference(
      "Jacob Devlin, Ming-Wei Chang, Kenton Lee, and Kristina Toutanova. 2019. BERT: Pre-training of deep bidirectional transformers for language understanding. In NAACL.",
    ),
    { title: "BERT: Pre-training of deep bidirectional transformers for language understanding" },
  );
  assert.deepEqual(
    parseReference("Vaswani, A., Shazeer, N., & Polosukhin, I. (2017). Attention is all you need. In Advances in NeurIPS (pp. 5998–6008)."),
    { title: "Attention is all you need" },
  );
  assert.deepEqual(
    parseReference('[3] A. Author, "Quoted titles win over sentence guessing," IEEE Trans. 12(3), 2020. doi:10.1109/5.771073.'),
    { doi: "10.1109/5.771073", title: "Quoted titles win over sentence guessing" },
  );
  assert.deepEqual(
    parseReference("[YdC+19] Dani Yogatama, Chris Dyer, et al. Learning and evaluating general linguistic intelligence. arXiv preprint arXiv:1901.11373, 2019."),
    { arxiv: "1901.11373", title: "Learning and evaluating general linguistic intelligence" },
  );
});

await check("finds paper ids in URLs", () => {
  assert.deepEqual(idsFromUrl("https://arxiv.org/pdf/2005.14165v4"), { arxiv: "2005.14165" });
  assert.deepEqual(idsFromUrl("https://arxiv.org/abs/hep-th/9901001"), { arxiv: "hep-th/9901001" });
  assert.deepEqual(idsFromUrl("https://aclanthology.org/N19-1423.pdf"), { acl: "N19-1423" });
  assert.deepEqual(idsFromUrl("https://doi.org/10.1145/3065386"), { doi: "10.1145/3065386" });
  assert.deepEqual(idsFromUrl("https://dl.acm.org/doi/pdf/10.1145/3065386"), { doi: "10.1145/3065386" });
  assert.deepEqual(idsFromUrl("https://link.springer.com/content/pdf/10.1007/s11263-015-0816-y.pdf"), { doi: "10.1007/s11263-015-0816-y" });
  assert.deepEqual(idsFromUrl("http://127.0.0.1:8080/resnet.pdf"), {});
});

await check("accepts a found title only when it fits the reference", () => {
  const ref = "[17] H. Jegou, M. Douze, and C. Schmid. Product quantization for nearest neighbor search. TPAMI, 33, 2011.";
  assert.ok(titleFits("Product Quantization for Nearest Neighbor Search", ref));
  assert.ok(!titleFits("Optimized Product Quantization", ref + " Unrelated."));
  // A longer title that contains the cited one is a different paper.
  assert.ok(!titleFits("Deep Residual Learning for Image Recognition: A Survey", "Deep residual learning for image recognition"));
  // Hyphenation joined across a line break still fits.
  assert.ok(titleFits("Very Deep Convolutional Networks for Large-Scale Image Recognition", "Very deep convolutional networks for largescale image recognition. In ICLR"));
});

// A text-content item at (x, y), ending its line unless eol is false.
const item = (str, x, y, eol = true) => ({ str, hasEOL: eol, transform: [10, 0, 0, 10, x, y], width: str.length * 5, height: 10 });

await check("finds an entry whose anchor sits in the left margin (ICLR)", () => {
  const pages = [
    {
      items: [
        item("References", 108, 720),
        item("Kartik Thakral, Rishabh Ranjan, and Mayank Vatsa.", 108, 700),
        item("ILLUSION: Unveiling truth with a multi-lingual deepfake dataset. In ICLR, 2025.", 118, 689),
        item("Justus Thies and Matthias Nießner.", 108, 648),
        item("Face2face: Real-time face capture and reenactment of rgb videos, 2020.", 118, 637),
      ],
    },
  ];
  assert.equal(referenceAt(pages, 0, 83, 659)?.text, "Justus Thies and Matthias Nießner. Face2face: Real-time face capture and reenactment of rgb videos, 2020.");
});

await check("finds plain-text numbered citations and their entries", () => {
  const items = [
    item("attacks [1]. Others [3–9], [7, 23–", 57, 700),
    item("27] and [2", 57, 690, false),
    item("0] but not [x] or [2020a]", 90, 690),
  ];
  assert.deepEqual(
    numberedCitations(items).map(({ n, item: i, start, end }) => [n, i, items[i].str.slice(start, end)]),
    [
      [1, 0, "1"],
      [3, 0, "3"],
      [9, 0, "9"],
      [7, 0, "7"],
      [23, 0, "23"],
      [27, 1, "27"],
      [20, 1, "2"], // a number split across items is found where it starts
    ],
  );
  const pages = [
    { items: [item("Body text citing [2].", 57, 700)] },
    {
      items: [
        item("9. References", 135, 758),
        item("[1] A. Nautsch, “ASVspoof 2019: spoof-", 62, 742),
        item("ing countermeasures,” T-BIOM, 2021.", 77, 731),
        item("[2] J. Yamagishi, “ASVspoof 2021: accelerating progress,”", 62, 685),
        item("in Proc. ASVspoof 2021 Workshop, 2021.", 77, 674),
      ],
    },
  ];
  const refsStart = findReferencesStart(pages);
  assert.deepEqual(numberedReference(pages, 2, refsStart), {
    text: "[2] J. Yamagishi, “ASVspoof 2021: accelerating progress,” in Proc. ASVspoof 2021 Workshop, 2021.",
    page: 1,
    x: 62,
    y: 695,
  });
  assert.equal(numberedReference(pages, 3, refsStart), null);
});

await check("groups plain-text numbered citations and fills in ranges", () => {
  const items = [item("as in [23]–[25] and [2],[50], also [3–6], [4]; [7, 9] or [1-99] [8].", 57, 700)];
  const groups = numberedCitations(items).map(({ n, group, index }) => [n, group.join(" "), index]);
  assert.deepEqual(groups, [
    [23, "23 24 25", 0],
    [25, "23 24 25", 2],
    [2, "2 50", 0],
    [50, "2 50", 1],
    [3, "3 4 5 6 7 9", 0],
    [6, "3 4 5 6 7 9", 3],
    [4, "3 4 5 6 7 9", 1], // a repeated number is shown once
    [7, "3 4 5 6 7 9", 4],
    [9, "3 4 5 6 7 9", 5],
    [1, "1 99", 0], // too long to be a range
    [99, "1 99", 1],
    [8, "8", 0],
  ]);
});

await check("groups citation links cited together", () => {
  // "[23]–[25] and [2],[50]. Then (He et al., 2016; Ma, 2017) and [41]" with
  // links a, b, …; "[41]" is split across two links to the same place.
  const seg = (text, key) => ({ text, key });
  const groups = citationGroups([
    seg("as in ["), seg("23", "a"), seg("]", "a"), seg("–["), seg("25", "b"), seg("] and ["), seg("2", "c"), seg("],["), seg("50", "d"),
    seg("]. Then ("), seg("He et al., ", "e"), seg("2016", "e"), seg("; "), seg("Ma, 2017", "f"), seg(") and ["),
    seg("4", "g"), seg("1", "g"), seg("]-["), seg("4", "g"), seg("1", "g"), seg("]"),
  ]);
  assert.deepEqual(groups, [
    [{ key: "a", label: "23" }, { n: 24, label: "24" }, { key: "b", label: "25" }],
    [{ key: "c", label: "2" }, { key: "d", label: "50" }],
    [{ key: "e", label: "He et al., 2016" }, { key: "f", label: "Ma, 2017" }],
    [{ key: "g", label: "41" }],
  ]);
});

await check("splits the bibliography into entries and stops at an appendix", () => {
  const pages = [
    { items: [item("Body text.", 57, 700)] },
    {
      items: [
        item("References", 57, 760),
        item("[1] A. Nautsch. ASVspoof 2019: spoofing", 57, 740),
        item("countermeasures. T-BIOM, 2021.", 72, 729),
        item("[2] J. Yamagishi. ASVspoof 2021. In Proc. Workshop, 2021.", 57, 718),
        item("[3] K. He. Deep residual learning. In CVPR, 2016.", 57, 707),
        item("7", 300, 40),
      ],
    },
    {
      items: [
        item("[4] Y. LeCun. Gradient-based learning. Proc. IEEE, 1998.", 57, 760),
        item("A Appendix", 57, 720),
        item("More text that isn't a reference, from 2020.", 57, 700),
      ],
    },
  ];
  const entries = referenceEntries(pages, findReferencesStart(pages));
  assert.deepEqual(
    entries.map((e) => [e.n, e.page, e.line, e.end.page, e.end.line]),
    [
      [1, 1, 1, 1, 2],
      [2, 1, 3, 1, 3],
      [3, 1, 4, 1, 4],
      [4, 2, 0, 2, 0],
    ],
  );
  assert.equal(entries[0].text, "[1] A. Nautsch. ASVspoof 2019: spoofing countermeasures. T-BIOM, 2021.");
  assert.equal(entryIndexAt(entries, 1, 2), 0);
  assert.equal(entryIndexAt(entries, 2, 0), 3);
  assert.equal(entryIndexAt(entries, 2, 1), -1);
});

await check("finds the text under a link and the sentence around it", () => {
  // "(He et al., 2016)": a link box over "He et al., 2016" whose estimated
  // ends fall inside "(" and ")".
  const items = [item("Earlier work used it. Residual nets (He et al., 2016) train", 57, 700), item("well, as shown in Fig. 3. More text.", 57, 688)];
  const span = textInRect(items, [57 + 36 * 5 - 2, 699, 57 + 52 * 5 + 2, 709]);
  assert.equal(items[0].str.slice(span.from.offset, span.to.offset), "He et al., 2016");
  assert.deepEqual(citationSnippet(items, span.from, span.to), {
    before: "Residual nets (",
    text: "He et al., 2016",
    after: ") train well, as shown in Fig. 3.",
  });
});

await check("lists where each entry is cited, from links and from plain text", () => {
  const pages = [
    {
      items: [
        item("Deep nets [1, 2] are hard to train. Later [1]–[3] fixed", 57, 700),
        item("this; see He et al. for details.", 57, 688),
      ],
    },
    {
      items: [
        item("References", 57, 760),
        item("[1] A. Author. First paper. In CVPR, 2015.", 57, 740),
        item("[2] B. Author. Second paper. In ICCV, 2017.", 57, 729),
        item("[3] C. Author. Third paper. In NeurIPS, 2019.", 57, 718),
      ],
    },
  ];
  // Without links, the plain-text numbers count; "[1]–[3]" also cites 2.
  const plain = citationIndex(pages).entries;
  assert.deepEqual(
    plain.map((e) => e.citations.map((c) => `${c.snippet.before}<${c.snippet.text}>`)),
    [["Deep nets [<1>", "Later [<1>"], ["Deep nets [1, <2>", "Later [<1]–[3>"], ["Later [1]–[<3>"]],
  );
  // A link to entry 3 over "He et al." makes the page a linked one: only links count there.
  const x = 57 + 9 * 5;
  const links = [{ page: 0, rect: [x, 687, x + 9 * 5, 697], target: { page: 1, left: 57, top: 728 } }];
  const linked = citationIndex(pages, links).entries;
  assert.deepEqual(
    linked.map((e) => e.citations.map((c) => [c.page, c.snippet.text, c.snippet.after])),
    [[], [], [[0, "He et al", ". for details."]]],
  );
});

// --- Lookups, with every API faked -------------------------------------------

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const work = (id, title, cited, extra = {}) => ({
  id: `https://openalex.org/${id}`,
  display_name: title,
  cited_by_count: cited,
  publication_year: 2016,
  authorships: [{ author: { display_name: "Kaiming He" } }],
  ...extra,
});
const crossrefItem = (doi, title, type = "proceedings-article") => ({ DOI: doi, title: [title], type });
const RESNET = "Deep Residual Learning for Image Recognition";

// routes: [[url prefix, () => Response]]; records every URL fetched.
function fakeFetch(routes) {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(url);
    const route = routes.find(([prefix]) => url.startsWith(prefix));
    if (!route) throw new Error(`unexpected request ${url}`);
    return route[1](url);
  };
  return calls;
}
const memory = () => {
  const m = new Map();
  return { get: async (k) => ({ [k]: m.get(k) }), set: async (o) => Object.entries(o).forEach(([k, v]) => m.set(k, v)) };
};
const S2 = "https://api.semanticscholar.org/";
const CROSSREF = "https://api.crossref.org/";
const OPENALEX = "https://api.openalex.org/works/doi:";
const ARXIV = "https://export.arxiv.org/";
const busy = () => json({ message: "Too Many Requests" }, 429);
const none = () => json({ error: "not found" }, 404);

await check("lookups use Semantic Scholar when it answers", async () => {
  fakeFetch([
    [S2, () => json({ data: [{ paperId: "abc", title: RESNET, citationCount: 243353, tldr: { text: "Residual nets." } }] })],
    [CROSSREF, () => new Promise(() => {})], // slower than Semantic Scholar
    [ARXIV, () => new Promise(() => {})],
  ]);
  const paper = await lookupPaper({ title: RESNET, context: `K. He. ${RESNET}. In CVPR, 2016.` }, { storage: memory() });
  assert.equal(paper.source, "Semantic Scholar");
  assert.equal(paper.tldr, "Residual nets.");
});

await check("when Semantic Scholar is busy, Crossref and OpenAlex answer, skipping look-alike titles", async () => {
  const calls = fakeFetch([
    [S2, busy],
    [CROSSREF, () => json({ message: { items: [crossrefItem("10.3390/app1", `${RESNET}: A Survey`, "journal-article"), crossrefItem("10.1109/cvpr.2016.90", RESNET)] } })],
    [`${OPENALEX}10.1109/cvpr.2016.90`, () => json(work("W1", RESNET, 235023, { doi: "https://doi.org/10.1109/cvpr.2016.90", primary_location: { source: { display_name: "CVPR/Proceedings - CVPR", type: "conference" } } }))],
    [ARXIV, () => new Response("<feed></feed>")],
  ]);
  const paper = await lookupPaper({ title: RESNET, context: `[12] K. He, X. Zhang. ${RESNET}. In CVPR, 2016.` }, { storage: memory() });
  assert.deepEqual(
    [paper.source, paper.citations, paper.doi, paper.venue, paper.citationsUrl],
    ["OpenAlex", 235023, "10.1109/cvpr.2016.90", "CVPR", "https://openalex.org/works?filter=cites:W1"],
  );
  assert.match(paper.bibtex, /^@inproceedings\{he2016deep,\n {2}title = \{\{Deep Residual Learning/);
  assert.equal(calls.filter((u) => u.startsWith(S2)).length, 1, "a keyless 429 must not be retried");
});

await check("an arXiv preprint is shown with its published version's citations", async () => {
  fakeFetch([
    [S2, busy],
    [`${OPENALEX}10.48550/arxiv.1512.03385`, () => json(work("W2", RESNET, 4193, { doi: "https://doi.org/10.48550/arxiv.1512.03385" }))],
    [CROSSREF, () => json({ message: { items: [crossrefItem("10.1109/cvpr.2016.90", RESNET)] } })],
    [`${OPENALEX}10.1109/cvpr.2016.90`, () => json(work("W1", RESNET, 235023, { doi: "https://doi.org/10.1109/cvpr.2016.90" }))],
  ]);
  const paper = await lookupPaper({ arxiv: "1512.03385" }, { storage: memory() });
  assert.deepEqual([paper.citations, paper.doi, paper.arxiv], [235023, "10.1109/cvpr.2016.90", "1512.03385"]);
});

await check("papers without a DOI are found through arXiv's title search", async () => {
  const VGG = "Very Deep Convolutional Networks for Large-Scale Image Recognition";
  fakeFetch([
    [S2, busy],
    [CROSSREF, () => json({ message: { items: [] } })],
    [ARXIV, () => new Response(`<feed><entry><id>http://arxiv.org/abs/1409.1556v6</id><title>${VGG}</title></entry></feed>`)],
    [`${OPENALEX}10.48550/arxiv.1409.1556`, () => json(work("W3", VGG, 88465))],
  ]);
  const paper = await lookupPaper({ title: VGG.toLowerCase(), context: `[41] K. Simonyan. ${VGG}. In ICLR, 2015.` }, { storage: memory() });
  assert.deepEqual([paper.title, paper.arxiv, paper.citations], [VGG, "1409.1556", 88465]);
});

await check("not found when no source has it; an error only when every source failed", async () => {
  fakeFetch([[S2, busy], [CROSSREF, () => json({ message: { items: [] } })], [ARXIV, () => new Response("<feed></feed>")]]);
  assert.equal(await lookupPaper({ title: "No such paper here", context: "A. B. No such paper here. 2020." }, { storage: memory() }), null);
  fakeFetch([[S2, busy], [CROSSREF, () => json({}, 503)], [ARXIV, () => new Response("", { status: 503 })]]);
  await assert.rejects(lookupPaper({ title: "No such paper here", context: "No such paper here" }, { storage: memory() }), { code: "server" });
});

await check("found papers are cached", async () => {
  const storage = memory();
  fakeFetch([[S2, () => json({ data: [{ paperId: "abc", title: RESNET }] })], [CROSSREF, none], [ARXIV, none]]);
  await lookupPaper({ title: RESNET, context: RESNET }, { storage });
  const calls = fakeFetch([]);
  assert.equal((await lookupPaper({ title: RESNET, context: RESNET }, { storage })).title, RESNET);
  assert.deepEqual(calls, []);
});

// CVF serves supplements apart from their papers, under a shortened name.
const SUPPLEMENT = "https://openaccess.thecvf.com/content/CVPR2023/supplemental/Cherti_Reproducible_Scaling_Laws_CVPR_2023_supplemental.pdf";
const MAIN = "https://openaccess.thecvf.com/content/CVPR2023/papers/Cherti_Reproducible_Scaling_Laws_for_Contrastive_Language-Image_Learning_CVPR_2023_paper.pdf";
const listing = (paper, supplement) =>
  `<dt class="ptitle"><br><a href="/content/CVPR2023/html/${paper}_CVPR_2023_paper.html">T</a></dt>\n<dd>[<a href="/content/CVPR2023/papers/${paper}_CVPR_2023_paper.pdf">pdf</a>]` +
  (supplement ? `\n[<a href="/content/CVPR2023/supplemental/${supplement}_CVPR_2023_supplemental.pdf">supp</a>]` : "") +
  "</dd>\n";
const SEARCH_PAGE =
  "<html><body><dl>" +
  listing("Tian_ResFormer_Scaling_ViTs_With_Multi-Resolution_Training", "Tian_ResFormer_Scaling_ViTs") +
  listing("Cherti_Reproducible_Scaling_Laws_for_Contrastive_Language-Image_Learning", "Cherti_Reproducible_Scaling_Laws") +
  listing("Cherti_Reproducible_Scaling_Laws_Again", null) +
  "</dl></body></html>";

await check("recognizes CVF supplements and finds their main paper", () => {
  assert.deepEqual(cvfSupplement(SUPPLEMENT), {
    conference: "CVPR2023",
    path: "/content/CVPR2023/supplemental/Cherti_Reproducible_Scaling_Laws_CVPR_2023_supplemental.pdf",
    prefix: "Cherti_Reproducible_Scaling_Laws",
    query: "Reproducible Scaling Laws",
  });
  assert.equal(cvfSupplement("https://openaccess.thecvf.com/content/WACV2024/supplemental/Stojnic_Training_Ensembles_With_WACV_2024_supplemental.pdf").query, "Training Ensembles With");
  assert.equal(cvfSupplement(MAIN), null);
  assert.equal(cvfSupplement("https://openaccess.thecvf.com/content/CVPR2023/supplemental/Liu_SynthVSR_Scaling_Up_CVPR_2023_supplemental.zip"), null);
  assert.equal(cvfSupplement("https://example.org/content/CVPR2023/supplemental/A_B_CVPR_2023_supplemental.pdf"), null);
  assert.equal(cvfSupplement("not a url"), null);
  // The paper listed with the supplement, not another one with the same prefix.
  assert.equal(cvfMainPaper(SEARCH_PAGE, cvfSupplement(SUPPLEMENT)), MAIN);
  // Without the supplement listed, only a single paper with its prefix will do.
  const unlisted = SEARCH_PAGE.replace(/\[<a href="[^"]*Cherti[^"]*supplemental\.pdf">supp<\/a>\]/, "");
  assert.equal(cvfMainPaper(unlisted, cvfSupplement(SUPPLEMENT)), null);
  assert.equal(cvfMainPaper(unlisted.replace(/Cherti_Reproducible_Scaling_Laws_Again/g, "Other_Paper"), cvfSupplement(SUPPLEMENT)), MAIN);
  assert.equal(cvfMainPaper("<html></html>", cvfSupplement(SUPPLEMENT)), null);
});

await check("the main paper's URL comes from the proceedings search, and is cached", async () => {
  const storage = memory();
  let request;
  globalThis.fetch = async (url, init) => {
    request = { url, method: init?.method, query: new URLSearchParams(String(init?.body)).get("query") };
    return new Response(SEARCH_PAGE, { headers: { "content-type": "text/html" } });
  };
  assert.equal(await mainPaperUrl(SUPPLEMENT, { storage }), MAIN);
  assert.deepEqual(request, { url: "https://openaccess.thecvf.com/CVPR2023", method: "POST", query: "Reproducible Scaling Laws" });
  const calls = fakeFetch([]);
  assert.equal(await mainPaperUrl(SUPPLEMENT, { storage }), MAIN);
  assert.equal(await mainPaperUrl("https://arxiv.org/pdf/1512.03385", { storage }), null);
  assert.deepEqual(calls, []);
  fakeFetch([["https://openaccess.thecvf.com/", () => new Response("", { status: 503 })]]);
  await assert.rejects(mainPaperUrl(SUPPLEMENT, { storage: memory() }), { code: "server" });
});

// Every cite.* destination linked from a paper, resolved like the viewer does.
const files = process.argv.slice(2);
const EXPECT = {
  "1512.03385.pdf": {
    paper: { arxiv: "1512.03385", title: "Deep Residual Learning for Image Recognition" },
    "cite.Simonyan2015": "Very deep convolutional networks for large-scale image recognition",
    citedAt: { "C. Szegedy, W. Liu": [1, 1, 2, 2, 6, 6, 6, 11, 12] },
  },
  "1810.04805.pdf": {
    paper: { arxiv: "1810.04805", title: "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding" },
    "cite.mikolov-etal:2013": "Distributed representations of words and phrases and their compositionality",
    citedAt: { "Rami Al-Rfou": [8], "Kevin Clark, Minh-Thang Luong": [9] },
  },
  "2005.14165.pdf": {
    paper: { arxiv: "2005.14165", title: "Language Models are Few-Shot Learners" },
    "cite.vinyals2016matching": "Matching Networks for One Shot Learning",
  },
};
for (const file of files) {
  const pdf = await getDocument({ data: new Uint8Array(await readFile(file)), isEvalSupported: false, verbosity: 0 }).promise;
  const pages = [];
  const names = new Set();
  const links = []; // every internal link, resolved like the viewer does
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent({ includeMarkedContent: true, disableNormalization: true });
    pages.push({ items: tc.items.filter((it) => it.str !== undefined) });
    for (const a of await page.getAnnotations()) {
      if (isCiteDestName(a.dest)) names.add(a.dest);
      if (a.subtype !== "Link" || a.dest == null || a.url || isStructuralDestName(a.dest)) continue;
      const dest = typeof a.dest === "string" ? await pdf.getDestination(a.dest) : a.dest;
      if (dest?.[1]?.name !== "XYZ") continue;
      links.push({ page: p - 1, rect: a.rect, target: { page: Number.isInteger(dest[0]) ? dest[0] : await pdf.getPageIndex(dest[0]), left: dest[2], top: dest[3] } });
    }
  }
  const refs = new Map();
  for (const name of names) {
    const dest = await pdf.getDestination(name);
    const ref = referenceAt(pages, await pdf.getPageIndex(dest[0]), dest[2], dest[3]);
    refs.set(name, ref && { ...ref, query: parseReference(ref.text) });
  }
  const expect = EXPECT[basename(file)] ?? {};
  await check(`${basename(file)}: identifies the paper and resolves all ${names.size} cited references`, () => {
    if (expect.paper) assert.deepEqual(paperQuery({ url: "http://localhost/paper.pdf", pages }), expect.paper);
    assert.ok(names.size > 20, "too few citation links found");
    const bad = [...refs].filter(([, r]) => !r || !(r.query.title || r.query.arxiv || r.query.doi));
    assert.deepEqual(
      bad.map(([n, r]) => `${n}: ${r?.text ?? "no text at destination"}`),
      [],
      "references without a usable query",
    );
    // Entries never run into the next one.
    const long = [...refs].filter(([, r]) => r.text.length > 450);
    assert.deepEqual(long.map(([n, r]) => `${n}: ${r.text}`), [], "suspiciously long references");
    for (const [name, title] of Object.entries(expect)) {
      if (name === "paper" || name === "citedAt") continue;
      assert.equal(refs.get(name)?.query.title, title, name);
    }
  });

  // Where each entry is cited.
  const { entries } = citationIndex(pages, links);
  await check(`${basename(file)}: lists where each of its ${entries.length} references is cited`, () => {
    const refEntries = entries.filter((e) => e.text.length > 30 && /\b(1[89]|20)\d{2}/.test(e.text));
    assert.ok(refEntries.length > 40, `only ${refEntries.length} entries found`);
    // The entries are the ones citation links lead to.
    const texts = [...refs.values()].map((r) => r.text);
    assert.deepEqual(texts.filter((t) => !entries.some((e) => e.text.startsWith(t))), [], "linked references missing from the entries");
    assert.deepEqual(refEntries.filter((e) => !e.citations.length).map((e) => e.text), [], "references cited nowhere");
    for (const [needle, pagesCited] of Object.entries(expect.citedAt ?? {})) {
      const entry = entries.find((e) => e.text.includes(needle));
      assert.deepEqual(entry?.citations.map((c) => c.page + 1), pagesCited, needle);
    }
    for (const e of entries) for (const c of e.citations) assert.ok(c.snippet.text.trim(), `empty citation text for ${e.text}`);
  });

  // The same paper with its links stripped: plain-text numbered citations
  // ("[41]") must lead to the same entries.
  const refsStart = findReferencesStart(pages);
  if (!numberedReference(pages, 1, refsStart)) continue; // author-year bibliography
  await check(`${basename(file)}: lists the same citations from plain-text numbers as from links`, () => {
    const plain = citationIndex(pages).entries;
    const count = (list) => list.map((e) => `${e.text.slice(0, 40)}: ${e.citations.map((c) => c.page + 1).join(" ")}`);
    assert.deepEqual(count(plain), count(entries));
  });
  const refsItem = pageLines(pages[refsStart.page].items)[refsStart.line].start;
  const numbers = new Set(
    pages
      .slice(0, refsStart.page + 1)
      .flatMap((pg, p) => numberedCitations(pg.items).filter((c) => p < refsStart.page || c.item < refsItem))
      .map((c) => c.n),
  );
  await check(`${basename(file)}: resolves its plain-text numbered citations`, () => {
    const found = [...numbers].map((n) => [n, numberedReference(pages, n, refsStart)]).filter(([, r]) => r);
    assert.ok(found.length > 40, `only ${found.length} numbered citations resolved`);
    const linked = new Set([...refs.values()].map((r) => r.text));
    assert.deepEqual(found.filter(([, r]) => !linked.has(r.text)).map(([n, r]) => `[${n}]: ${r.text}`), [], "entries that differ from the linked ones");
  });
}

process.exit(failed ? 1 : 0);
