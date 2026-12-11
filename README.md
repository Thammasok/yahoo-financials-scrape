# yahoo-financials

Scrape a company's **Income Statement**, **Balance Sheet** and **Cash Flow** from Yahoo Finance, Annual and Quarterly, with every nested row expanded, and save each one as a nested JSON file.

It drives a real Chromium browser through [Playwright](https://playwright.dev), because Yahoo has no official API for this data.

## Requirements

- Node.js 18 or newer

## Install

```bash
pnpm install
```

This also downloads Chromium (`playwright install chromium` runs after install).

## Usage

```bash
node yahoo-financials.mjs <TICKER...> [options]
```

Examples:

```bash
node yahoo-financials.mjs ADBE
node yahoo-financials.mjs ADBE MSFT NVDA --out ./data
node yahoo-financials.mjs ADBE --only income,balance-sheet,cash-flow --headed
pnpm run fetch -- ADBE

or

node yahoo-financials.mjs ADBE --only income              # 1) headless แบบที่แก้แล้ว
node yahoo-financials.mjs ADBE --only income --headed     # 2) เปิดหน้าต่างให้เห็น
node yahoo-financials.mjs ADBE --only income --headed --chrome   # 3) ใช้ Chrome จริงในเครื่อง
```

### Options

| Option | Description |
| --- | --- |
| `--out <dir>` | Output folder (default `./output`) |
| `--only <list>` | Comma-separated list of `income`, `balance-sheet`, `cash-flow` (default: all three) |
| `--headed` | Show the browser window, which helps if Yahoo blocks headless browsers |
| `--raw` | Also write the flat scraped rows (`depth`, `label`, `values`) for debugging |
| `-h`, `--help` | Show usage |

## Output

Each ticker and statement gets one file in the output folder:

```
<out>/<TICKER>_income_statement.json
<out>/<TICKER>_balance_sheet.json
<out>/<TICKER>_cash_flow.json
```

With `--raw`, you also get `<TICKER>_<statement>.raw.json`. If a statement fails, a screenshot is saved as `<TICKER>_<statement>.error.png` and the process exits with code 1.

### Format

```json
{
  "ticker": "ADBE",
  "statement": "Income Statement",
  "source": "https://finance.yahoo.com/quote/ADBE/financials/",
  "retrievedAt": "2026-12-11T00:00:00.000Z",
  "units": { "default": "thousands (as shown in Yahoo \"K\" mode)", "eps": "per share", "shares": "thousands of shares" },
  "note": "...",
  "annual": {
    "periods": ["TTM", "2025-11-30", "2024-11-30"],
    "items": [
      {
        "key": "totalRevenue",
        "label": "Total Revenue",
        "values": { "TTM": 23000000, "2025-11-30": 22000000, "2024-11-30": 21000000 },
        "children": [ { "key": "operatingRevenue", "label": "Operating Revenue", "values": { "...": 0 } } ]
      }
    ]
  },
  "quarterly": { "periods": [], "items": [] }
}
```

The numbers above are placeholders, not real figures.

- Rows are nested the way Yahoo shows them with every row expanded. Leaf rows have no `children`.
- `periods` are ISO dates (`YYYY-MM-DD`). `TTM` is kept as it is.
- Values are in **thousands** (Yahoo's "K" mode), except EPS (per share) and share counts (thousands of shares).
- Signs are as Yahoo shows them. A `--` on Yahoo becomes `null`.
- Section-header rows have `values: null`.

## Troubleshooting

- **Times out waiting for the table:** run with `--headed` to see what the page shows (a consent screen, a bot check, or a changed layout), and check the `.error.png` screenshot.
- **Wrong nesting or missing rows:** run with `--raw` and inspect the flat rows and their `depth` values.
- **Breaks after a Yahoo redesign:** the scraper relies on Yahoo's page markup (`table.bd`, `tr.row`, `.rowTitle`, `.expandSlot`, and the `K` / `Annual` / `Quarterly` buttons). Update these selectors in `yahoo-financials.mjs`.

## Disclaimer

This tool reads Yahoo Finance's public web pages. Yahoo can change its layout at any time. Check Yahoo's terms of service before heavy or automated use.
