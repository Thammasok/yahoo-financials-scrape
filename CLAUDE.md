# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A single-file Node (ESM, Node >= 18) CLI, `yahoo-financials.mjs`, that drives a real Chromium through Playwright to scrape Yahoo Finance's Income Statement, Balance Sheet and Cash Flow pages (Annual + Quarterly, every nested row expanded) and writes nested JSON. Yahoo has no official API, so everything depends on the live page's DOM.

## Commands

```bash
npm install                                   # postinstall also runs `playwright install chromium`
node yahoo-financials.mjs ADBE                # all three statements -> ./output
node yahoo-financials.mjs ADBE MSFT --out ./data
node yahoo-financials.mjs ADBE --only income,cash-flow --headed --raw
npm run fetch -- ADBE                         # same as node yahoo-financials.mjs
```

- `--only` accepts `income`, `balance-sheet`, `cash-flow` (keys of `STATEMENTS`).
- `--headed` shows the browser; use it to watch or debug a scrape, or if Yahoo blocks headless.
- `--raw` also writes `<TICKER>_<file>.raw.json` with the flat `{depth, label, values}` rows. This is the main debugging aid for tree/indent problems.
- On failure the script saves `<out>/<TICKER>_<file>.error.png` and exits 1.

There is no build step, linter or test suite. To verify a change, run it against a real ticker (try `--headed --raw`) and inspect the output JSON.

## Architecture

The work is split between code that runs **in the browser** and code that runs **in Node**:

1. **`scrapeView(view)`** is passed to `page.evaluate`, so it runs inside the page. It must stay self-contained: no closures over module scope, no imports, and only serializable arguments and return values. It:
   - clicks the `K` (thousands) toggle, then the `Annual`/`Quarterly` button, and waits for the `thead` text to change;
   - expands rows by repeatedly scrolling and clicking `table.bd .expandSlot button[aria-expanded="false"]`. The table is **virtualised**, so rows only exist in the DOM while near the viewport. That is why both expansion and collection scroll `document.scrollingElement` in 250px steps;
   - collects rows keyed by `data-testid-row` (dedupes across scroll positions), and works out **depth from the pixel indentation** of `.rowTitle` relative to its `tr` (the smallest gap between distinct indent levels is the step).
2. **Node side**: `fetchStatement` navigates to `https://finance.yahoo.com/quote/<TICKER>/<slug>/`, handles the EU consent redirect (`dismissConsent` prefers "Reject all"), then calls `scrapeView` for both views. `buildTree` turns the flat depth-ordered rows into a nested tree using a stack. `toKey` (camelCase key), `toNum` (`--` becomes `null`, commas stripped) and `toIsoDate` (`M/D/YYYY` becomes `YYYY-MM-DD`, `TTM` kept) normalise values.

Output conventions (in the JSON `note`/`units` fields): values are in thousands as Yahoo's "K" mode shows them; signs are as on Yahoo; section-header rows (all values empty) get `values: null`; leaf nodes have no `children` key.

## Fragile points

Yahoo selectors and markup are hard-coded: `table.bd`, `tbody tr.row`, `.rowTitle`, `.expandSlot`, `data-testid-row`, and the button texts `K`, `Annual`, `Quarterly`. When a scrape breaks, check these against the live page first (`--headed`, plus the error screenshot). The fixed `sleep` timings and loop caps (15 expansion passes, 500/800 scroll steps) are tuned by hand.
