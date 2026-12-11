#!/usr/bin/env node
/**
 * yahoo-financials.mjs
 *
 * Opens Yahoo Finance in a real Chromium (via Playwright), expands every nested
 * row of the Income Statement, Balance Sheet and Cash Flow tables, for both the
 * Annual and Quarterly views, and writes one nested JSON file per statement.
 *
 * Usage:
 *   npm install                      # also downloads Chromium
 *   node yahoo-financials.mjs ADBE
 *   node yahoo-financials.mjs ADBE MSFT NVDA --out ./data
 *   node yahoo-financials.mjs ADBE --only income,cash-flow --headed
 *
 * Options:
 *   --out <dir>        output folder (default ./output)
 *   --only <list>      comma list of: income, balance-sheet, cash-flow
 *   --headed           show the browser window (try this if tables stay grey/empty)
 *   --chrome           use your installed Google Chrome instead of Playwright's Chromium
 *   --raw              also write the flat rows (depth, label, values) for debugging
 *
 * Output: <out>/<TICKER>_income_statement.json, _balance_sheet.json, _cash_flow.json
 * Values are in thousands of USD (Yahoo "K" mode), except EPS, ratios and
 * share counts (thousands of shares). "--" on Yahoo becomes null.
 *
 * Note: this reads Yahoo's public web pages. Yahoo has no official API and can
 * change the page layout at any time; check their terms before heavy/automated use.
 */
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const STATEMENTS = {
  income: { slug: 'financials', name: 'Income Statement', file: 'income_statement' },
  'balance-sheet': { slug: 'balance-sheet', name: 'Balance Sheet', file: 'balance_sheet' },
  'cash-flow': { slug: 'cash-flow', name: 'Cash Flow', file: 'cash_flow' },
};

// ---------- CLI ----------
function parseArgs(argv) {
  const opts = { tickers: [], out: './output', only: Object.keys(STATEMENTS), headed: false, raw: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') opts.out = argv[++i];
    else if (a === '--only') opts.only = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--headed') opts.headed = true;
    else if (a === '--chrome') opts.chrome = true;
    else if (a === '--raw') opts.raw = true;
    else if (a === '-h' || a === '--help') { opts.help = true; }
    else opts.tickers.push(a.toUpperCase());
  }
  for (const s of opts.only) if (!STATEMENTS[s]) throw new Error(`Unknown statement "${s}". Use: ${Object.keys(STATEMENTS).join(', ')}`);
  return opts;
}

// ---------- helpers (Node side) ----------
const toKey = (label) => {
  const w = label.replace(/&/g, ' and ').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(/\s+/);
  return w[0].toLowerCase() + w.slice(1).map((x) => x[0].toUpperCase() + x.slice(1)).join('');
};
const toNum = (v) => {
  if (v === '' || v === '--' || v == null) return null;
  const n = Number(v.replace(/,/g, ''));
  return Number.isFinite(n) ? n : v; // keep text if Yahoo shows something unexpected
};
const toIsoDate = (p) => {
  const m = p.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : p; // "TTM" stays
};

/** rows: [{depth,label,values[]}] -> nested items */
function buildTree(rows, periods) {
  const root = [];
  const stack = [{ depth: -1, node: { children: root } }];
  for (const r of rows) {
    const isHeader = r.values.every((v) => v === '');
    const node = {
      key: toKey(r.label),
      label: r.label,
      values: isHeader ? null : Object.fromEntries(periods.map((p, i) => [p, toNum(r.values[i])])),
      children: [],
    };
    while (stack.at(-1).depth >= r.depth) stack.pop();
    stack.at(-1).node.children.push(node);
    stack.push({ depth: r.depth, node });
  }
  const clean = (ns) => ns.forEach((n) => (n.children.length ? clean(n.children) : delete n.children));
  clean(root);
  return root;
}

// ---------- browser side ----------
// Runs inside the page. Clicks a view, expands every row (the table is
// virtualised, so it scrolls while expanding), then scrolls again to collect.
async function scrapeView(view) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const btn = (t) => [...document.querySelectorAll('main button')].find((b) => b.innerText.trim() === t);
  const headerText = () => document.querySelector('table.bd thead')?.innerText ?? '';
  const scroller = document.scrollingElement;

  // 1) make sure values are in thousands, then pick Annual/Quarterly
  const k = btn('K');
  if (k && k.getAttribute('aria-pressed') !== 'true' && k.getAttribute('aria-selected') !== 'true') { k.click(); await sleep(1200); }
  const before = headerText();
  const v = btn(view);
  if (!v) throw new Error(`"${view}" button not found`);
  const alreadyOn = v.getAttribute('aria-selected') === 'true' || v.getAttribute('aria-pressed') === 'true';
  if (!alreadyOn) {
    v.click();
    for (let i = 0; i < 30; i++) { await sleep(300); if (headerText() !== before) break; }
  }
  await sleep(1200);

  // 2) expand all nested rows
  for (let pass = 0; pass < 15; pass++) {
    let clicked = 0;
    scroller.scrollTop = 0; await sleep(700);
    for (let i = 0; i < 500; i++) {
      for (const b of document.querySelectorAll('table.bd .expandSlot button[aria-expanded="false"]')) { b.click(); clicked++; await sleep(120); }
      const y = scroller.scrollTop; scroller.scrollTop += 250; await sleep(220);
      if (scroller.scrollTop === y) break;
    }
    if (!clicked) break;
  }

  // 3) collect every row (keyed by Yahoo's row index)
  scroller.scrollTop = 0; await sleep(900);
  const table = document.querySelector('table.bd');
  const periods = [...table.querySelectorAll('thead th')].map((t) => t.innerText.trim()).slice(1);
  const rows = new Map();
  for (let i = 0; i < 800; i++) {
    for (const tr of table.querySelectorAll('tbody tr.row')) {
      const idx = Number(tr.getAttribute('data-testid-row'));
      if (rows.has(idx)) continue;
      const title = tr.querySelector('.rowTitle');
      if (!title) continue;
      rows.set(idx, {
        idx,
        label: (title.getAttribute('title') || title.innerText).trim(),
        indent: Math.round(title.getBoundingClientRect().left - tr.getBoundingClientRect().left),
        values: [...tr.children].slice(1).map((td) => td.innerText.trim()),
      });
    }
    const y = scroller.scrollTop; scroller.scrollTop += 250; await sleep(250);
    if (scroller.scrollTop === y) break;
  }
  const list = [...rows.values()].sort((a, b) => a.idx - b.idx);
  // indentation -> depth (Yahoo indents ~20px per level)
  const levels = [...new Set(list.map((r) => r.indent))].sort((a, b) => a - b);
  const step = levels.length > 1 ? Math.min(...levels.slice(1).map((x, i) => x - levels[i])) : 20;
  const base = levels[0] ?? 0;
  return {
    periods,
    rows: list.map((r) => ({ depth: Math.round((r.indent - base) / step), label: r.label, values: r.values })),
  };
}

async function dismissConsent(page) {
  if (!/consent\./.test(page.url())) return;
  // privacy-preserving choice first
  for (const sel of ['button[name="reject"]', 'button:has-text("Reject all")', 'button[name="agree"]', 'button:has-text("Accept all")']) {
    const b = page.locator(sel).first();
    if (await b.count()) { await b.click(); await page.waitForLoadState('domcontentloaded'); return; }
  }
}

// The statement table is lazy-loaded: it only renders after it scrolls into
// view (until then Yahoo shows a grey placeholder). Scroll down step by step
// until the rows appear.
async function waitForTable(page, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let step = 0;
  while (Date.now() < deadline) {
    if (await page.locator('table.bd tbody tr.row').count()) return;
    await page.evaluate((i) => {
      const s = document.scrollingElement;
      // go down in 500px steps; after reaching the bottom start again from the top
      if (s.scrollTop + window.innerHeight >= s.scrollHeight - 5) s.scrollTop = 0;
      else s.scrollTop += 500;
      // also nudge the placeholder/table wrapper into view if it exists
      const w = document.querySelector('[class*="finDtv2"], [class*="table-container"], section[data-testid*="financial"]');
      if (w && i % 3 === 0) w.scrollIntoView({ block: 'center' });
    }, step++);
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(700);
  }
  throw new Error('statement table did not render (still showing placeholder) — try --headed');
}

async function fetchStatement(page, ticker, stmt, opts = {}) {
  const url = `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}/${stmt.slug}/`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await dismissConsent(page);
  await page.waitForLoadState('load', { timeout: 30_000 }).catch(() => {});
  try {
    await waitForTable(page);
  } catch (err) {
    if (opts.debugFile) await writeFile(opts.debugFile, await page.content()).catch(() => {});
    const seen = (opts.dataResponses ?? []).slice(-5).map((r) => `${r.status} ${r.url.slice(0, 90)}...`);
    throw new Error(`${err.message}\n    data requests seen: ${seen.length ? '\n      ' + seen.join('\n      ') : 'none (page never asked for the numbers)'}`);
  }
  await page.evaluate(() => { document.scrollingElement.scrollTop = 0; });

  const result = { annual: null, quarterly: null };
  for (const view of ['Annual', 'Quarterly']) {
    const raw = await page.evaluate(scrapeView, view);
    const periods = raw.periods.map(toIsoDate);
    result[view.toLowerCase()] = { periods, items: buildTree(raw.rows, periods), _raw: raw };
  }
  return { url, ...result };
}

function countRows(items) {
  return items.reduce((n, it) => n + 1 + (it.children ? countRows(it.children) : 0), 0);
}

// ---------- main ----------
async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.tickers.length) {
    console.log('Usage: node yahoo-financials.mjs <TICKER...> [--out dir] [--only income,balance-sheet,cash-flow] [--headed] [--chrome] [--raw]');
    process.exit(opts.help ? 0 : 1);
  }
  await mkdir(opts.out, { recursive: true });

  const launchOpts = {
    headless: !opts.headed,
    args: ['--disable-blink-features=AutomationControlled'],
  };
  if (opts.chrome) launchOpts.channel = 'chrome'; // use the Google Chrome installed on this machine
  const browser = await chromium.launch(launchOpts);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1600 },
    locale: 'en-US',
    // no custom userAgent: a UA that doesn't match the real browser version looks more like a bot
  });
  // hide the most common automation flag
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });
  const page = await context.newPage();
  // remember the financial-data requests so failures can say what Yahoo returned
  const dataResponses = [];
  page.on('response', (r) => {
    if (/fundamentals-timeseries|getcrumb/.test(r.url())) dataResponses.push({ status: r.status(), url: r.url() });
  });
  let failures = 0;

  try {
    for (const ticker of opts.tickers) {
      for (const id of opts.only) {
        const stmt = STATEMENTS[id];
        process.stdout.write(`${ticker} ${stmt.name} ... `);
        try {
          const data = await fetchStatement(page, ticker, stmt, {
            debugFile: path.join(opts.out, `${ticker}_${stmt.file}.error.html`),
            dataResponses,
          });
          const doc = {
            ticker,
            statement: stmt.name,
            source: data.url,
            retrievedAt: new Date().toISOString(),
            units: { default: 'thousands (as shown in Yahoo "K" mode)', eps: 'per share', shares: 'thousands of shares' },
            note: 'Line items nested as Yahoo shows them with every row expanded. Signs as on Yahoo. null = "--". Section headers have values = null.',
            annual: { periods: data.annual.periods, items: data.annual.items },
            quarterly: { periods: data.quarterly.periods, items: data.quarterly.items },
          };
          const file = path.join(opts.out, `${ticker}_${stmt.file}.json`);
          await writeFile(file, JSON.stringify(doc, null, 2));
          if (opts.raw) {
            await writeFile(path.join(opts.out, `${ticker}_${stmt.file}.raw.json`),
              JSON.stringify({ annual: data.annual._raw, quarterly: data.quarterly._raw }, null, 2));
          }
          console.log(`ok (annual ${countRows(doc.annual.items)} rows, quarterly ${countRows(doc.quarterly.items)} rows) -> ${file}`);
        } catch (err) {
          failures++;
          console.log(`FAILED: ${err.message}`);
          await page.screenshot({ path: path.join(opts.out, `${ticker}_${stmt.file}.error.png`), fullPage: true }).catch(() => {});
        }
      }
    }
  } finally {
    await browser.close();
  }
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });