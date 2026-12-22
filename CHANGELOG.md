# Changelog

All notable changes to Paper Q&A are listed here. Versions follow [Semantic Versioning](https://semver.org/).

## [1.7.0](https://github.com/mohph197/pdf-qna/compare/v1.6.1...v1.7.0) (2026-12-22)


### Features

* **viewer:** show where a reference is cited when its bibliography entry is clicked ([#31](https://github.com/mohph197/pdf-qna/issues/31)) ([bbe2105](https://github.com/mohph197/pdf-qna/commit/bbe2105c9b5d63ffbc557a15419acb4d01f4a6eb))


### Bug Fixes

* **viewer:** make citations clickable in CVF supplementary-material PDFs ([#33](https://github.com/mohph197/pdf-qna/issues/33)) ([261099a](https://github.com/mohph197/pdf-qna/commit/261099ac8d217535e3abb6865fb43d1b4d08983b))

## [1.6.1](https://github.com/mohph197/pdf-qna/compare/v1.6.0...v1.6.1) (2026-12-17)


### Bug Fixes

* **viewer:** open PDFs behind Cloudflare's human check, such as the ACM Digital Library's ([#28](https://github.com/mohph197/pdf-qna/issues/28)) ([3e27b31](https://github.com/mohph197/pdf-qna/commit/3e27b31db59fb7281dd788b35dc831f265fee712))
* **viewer:** read PDFs from their own tab when a site won't serve them to Paper Q&A ([#29](https://github.com/mohph197/pdf-qna/issues/29)) ([05eeb96](https://github.com/mohph197/pdf-qna/commit/05eeb9682243641c9f82e32d5a6c602e98fca56c))

## [1.6.0](https://github.com/mohph197/pdf-qna/compare/v1.5.0...v1.6.0) (2026-12-16)


### Features

* **citations:** step through grouped citations like [2], [50] and expand [23]–[25] ranges ([#22](https://github.com/mohph197/pdf-qna/issues/22)) ([df889a0](https://github.com/mohph197/pdf-qna/commit/df889a071ba83058e549174fc6a333cbf76919a6))
* **claude-code:** log in to Claude Code again from the sidebar and options page ([#26](https://github.com/mohph197/pdf-qna/issues/26)) ([3226388](https://github.com/mohph197/pdf-qna/commit/32263886d97e92095f7d59c92f9d06cd2912c60b))
* **sidebar:** scroll a newly answered question into view ([#24](https://github.com/mohph197/pdf-qna/issues/24)) ([f933823](https://github.com/mohph197/pdf-qna/commit/f933823716a1afd7aef42d2fa82bfd49a10eb709))


### Bug Fixes

* **viewer:** open PDFs behind a human check, such as OpenReview's ([#27](https://github.com/mohph197/pdf-qna/issues/27)) ([28a0062](https://github.com/mohph197/pdf-qna/commit/28a00629e0b4708047a7f99f3c271306111a078d))

## [1.5.0](https://github.com/mohph197/pdf-qna/compare/v1.4.0...v1.5.0) (2026-11-01)


### Features

* use Claude Code instead of an API key, and start it from the Implement tab ([#20](https://github.com/mohph197/pdf-qna/issues/20)) ([b2dc292](https://github.com/mohph197/pdf-qna/commit/b2dc292c27bbaff6881dec410df6d68eb88e8898))

## [1.4.0](https://github.com/mohph197/pdf-qna/compare/v1.3.1...v1.4.0) (2026-10-29)


### Features

* **sidebar:** Implement tab that writes a Claude Code prompt to reimplement the paper ([#18](https://github.com/mohph197/pdf-qna/issues/18)) ([3616a3b](https://github.com/mohph197/pdf-qna/commit/3616a3b761aae2692c86c0d75b9b38ae9f5bd6f0))

## [1.3.1](https://github.com/mohph197/pdf-qna/compare/v1.3.0...v1.3.1) (2026-10-29)


### Bug Fixes

* **citations:** previews in ICLR papers and in PDFs without citation links ([#16](https://github.com/mohph197/pdf-qna/issues/16)) ([b89b45e](https://github.com/mohph197/pdf-qna/commit/b89b45ecf2e0f0f52c024dd4e0e94ff4b3fffe13))

## [1.3.0](https://github.com/mohph197/pdf-qna/compare/v1.2.0...v1.3.0) (2026-10-29)


### Features

* **sidebar:** ask about selected text and switch back to Chrome's PDF viewer ([#14](https://github.com/mohph197/pdf-qna/issues/14)) ([fc8ab34](https://github.com/mohph197/pdf-qna/commit/fc8ab3423067d48e5269e5edd320a419813751be))

## [1.2.0](https://github.com/mohph197/pdf-qna/compare/v1.1.0...v1.2.0) (2026-10-28)


### Features

* citation previews, paper info and Paper Q&A as the default PDF viewer ([#11](https://github.com/mohph197/pdf-qna/issues/11)) ([4170073](https://github.com/mohph197/pdf-qna/commit/41700736e689f8690ea319946ecbfb4e6c6ad32f))

## [1.1.0](https://github.com/mohph197/pdf-qna/compare/v1.0.0...v1.1.0) (2026-10-27)


### Features

* **sidebar:** Markdown export, optional web search and free-form answers ([#8](https://github.com/mohph197/pdf-qna/issues/8)) ([1cd700f](https://github.com/mohph197/pdf-qna/commit/1cd700fe595f9c7606dc611e41b40cd719326692))

## [1.0.0] - 2026-10-27

First public release.

- Opens PDFs (web or local) in a bundled pdf.js 6.4.299 viewer with a Q&A sidebar.
- Asks Claude (Opus 5.5 by default; Sonnet 5.5, Haiku 5.5 or Fable 5.1 are selectable) for short answers with 1–3 verbatim supporting quotes per question, as validated JSON. Malformed replies are retried once.
- Highlights quotes in the text layer, with one color per question. Clicking a quote scrolls to and flashes it.
- Robust quote matching across line breaks, hyphenation, ligatures, smart punctuation, page breaks, dropped citations, elisions and small wording changes. Approximate and low-confidence matches are labeled.
- Exports the PDF with highlights saved as standard PDF annotations.
- Caches answers per file (SHA-256), so reopening a paper restores them without an API call.
- Clear errors for a missing or invalid key, unknown models, rate limits, overload, refusals and papers too long for the model.
