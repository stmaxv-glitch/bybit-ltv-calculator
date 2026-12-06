# Development and Technical Notes

## Scope and runtime

The app models Bybit Crypto Loans Flexible Rate Loan only. It is a static HTML, CSS, and JavaScript ES module application with no backend and no runtime dependencies. It does not model UTA, Futures, Fixed Rate product thresholds, Premier Loans, Lite Loan, loan interest accrual, liquidation ordering, or conversion fees. Playwright is a development dependency for browser testing.

The interface has two exclusive states:

- **Editing** uses an in-memory draft. The v4 record is not changed until successful confirmation. Cancel discards the draft. **Save name only** updates the saved name without touching the financial reference, even if a separate financial draft is open. **Confirm financial parameters** always validates current inputs and fresh API data, then creates a new LTV reference and USD debt even when the numeric LTV did not change.
- **Monitoring** shows one confirmed portfolio and its independent metrics. Switching tabs selects another stored record without an API request. One shared market snapshot updates every portfolio calculation.

At startup, the selected confirmed record opens in monitoring. If there is no confirmed record, the app opens editing. The monitor has no editable financial fields.

## Mathematical model

All values use observed USD prices. For asset `i`, with quantity `q_i` and current USD price `P_i`:

```text
GrossValue_i = q_i × P_i
AdjustedValue_i = Σ_k max(0, min(GrossValue_i, TierMax_ik) - TierMin_ik) × Ratio_ik
V = Σ_i GrossValue_i
C = Σ_i AdjustedValue_i
Share_i = GrossValue_i / V × 100%     (undefined when V = 0)
```

Each ratio applies only to its corresponding USD value portion. Equal collateral tickers are aggregated before applying the tier schedule. A missing, discontinuous, invalid, or exceeded tier range is an error; the calculator never substitutes a 100% ratio.

The user enters the current account LTV from Bybit. On confirmation, the app derives one fixed USD debt amount:

```text
ReferenceDebtUSD = ReferenceLTV / 100 × AdjustedCollateralAtConfirmation
CurrentLTV = ReferenceDebtUSD / CurrentAdjustedCollateral × 100
```

Confirmation records the current observed USD prices as **Entry** prices. They establish the reference point and do not represent purchase history. Market updates and tab switches do not alter the reference debt or entry prices. A later financial edit creates a new reference only after the user confirms it.

Bybit's displayed account LTV may include Fixed Rate debt. The app does not split that balance; if the entered LTV includes it, the inferred fixed USD debt represents the full entered account LTV.

### Joint proportional price solver

For each fixed product threshold `T`, the main monitor finds a common multiplier `k` in `[0, 1]`:

```text
ReferenceDebtUSD = T / 100 × Σ_i AdjustedValue(q_i × P_i × k)
JointDrop = (1 - k) × 100%
ConditionalLiquidationPrice_i = P_i × k_95
```

All collateral USD prices move by the same proportion. Stablecoins participate at their observed USD prices; they are not fixed at one dollar. The model generates `k` breakpoints from every tier boundary, partitions the piecewise-linear function, and solves each relevant segment. It searches from `k = 1` downward so a plateau returns the largest valid `k`, the first threshold contact during a decline. Every accepted root must pass a relative residual check. No finite root, an already reached threshold, zero debt, zero adjusted collateral, missing data, and tier-range errors remain explicit states.

For constant collateral ratios and 70% starting LTV, the expected drops are 17.6471% at 85%, 24.7312% at 93%, and 26.3158% at 95%. `src/math.js` also retains the individual-asset solver. It varies one asset while holding other prices fixed; the asset detail view uses it to show individual thresholds. The main table prices always use the joint 95% scenario.

The app displays Bybit's 24-hour delayed-liquidation period as product context. It does not model the account's margin-call history or simulate that period.

## Flexible Rate Loan profile

`src/products.js` centrally defines:

| Parameter | Value |
| --- | ---: |
| Initial LTV | 80% |
| Margin call LTV | 85% |
| Delayed liquidation LTV | 93% |
| Liquidation LTV | 95% |
| Delayed-liquidation period | 24 hours |

Thresholds are fixed in the UI. See [SOURCES.md](SOURCES.md) for official references and API tier-unit evidence.

## Shared public Bybit market provider

All requests are public, read-only `GET` requests to `api.bybit.com`. The provider uses `fetch` with CORS mode, omitted credentials, `cache: no-store`, and a 10-second timeout. There are no API keys or proxy services.

```text
GET /v5/market/tickers?category=linear
GET /v5/market/tickers?category=spot
GET /v5/crypto-loan-common/collateral-data
```

One provider fetches all three endpoints once per refresh cycle. The active app refreshes every 15 seconds and performs one initial request; tab count does not create additional polling. A manual refresh obtains one new snapshot and recalculates all stored portfolios.

### Collateral allowlist and ratios

- `currencyLiquidationList` from the Crypto Loans collateral response is the dynamic allowlist. It includes all assets returned by Bybit, including XAUT; there is no static asset allowlist.
- `collateralRatioConfigList` is the source of tier tables. Each configuration maps `currencies` to its `collateralRatioList` entries.
- The app uses Crypto Loans collateral data, not UTA collateral parameters.
- The API reference describes `minValue` and `maxValue` generically as quantity, while Crypto Loans help content and examples express tier portions in USD. The implementation uses USD value boundaries. See [SOURCES.md](SOURCES.md) for the recorded evidence.

### Prices and freshness

The provider prefers a Bybit linear ticker `indexPrice`, converted with observed USD prices for its quote currency. It does not assume USDT or USDC is equal to USD. Candidate symbols are sorted deterministically: USDT, then USDC, then USD quote; symbol order breaks ties. If no linear index exists, it uses a Spot `usdIndexPrice`, or a Spot `lastPrice` converted using observed quote-to-USD data. Source, symbol, quote currency, and fetch timestamp are retained per price.

The latest successful snapshot is usable for at most 60 seconds. A missing price or tier invalidates only the portfolio that needs it. A failed required market feed, expired snapshot, or return from a background tab hides dynamic results for all portfolios until a fresh snapshot arrives. Stored reference debt and entry prices can remain visible. Missing data is never displayed as a zero price.

Regional API restrictions, network failures, or CORS can prevent calculation. This release has no manual price or coefficient entry mode.

## Local storage and v3 migration

Display settings remain in `bybit-ltv-calculator.preferences.v3`. Portfolio state uses `bybit-ltv-calculator.current.v4`:

```text
{
  schemaVersion: 4,
  activePortfolioId: string | null,
  portfolios: [{ id, name, portfolio, ltvInput, reference }]
}
```

Each record has an independent collateral composition, LTV input, inferred USD debt, entry prices, confirmation time, and reference signature. Portfolio drafts remain in memory and do not overwrite a saved record.

If v4 is absent and a v3 record exists under `bybit-ltv-calculator.current.v3`, the app migrates it into one portfolio named for the saved locale. It preserves row IDs, tickers, quantities, LTV input, reference debt, reference prices, reference time, and signature; it does not recalculate or reconfirm them. The app writes v4, reads it back, validates it, and only then uses it. The original v3 bytes remain untouched. Migration is idempotent because a present valid v4 always takes precedence. A corrupt v4 never falls back to v3. A valid empty v4 remains after the last portfolio is deleted, so deleted v3 data is not reimported.

Unconfirmed or mismatched legacy inputs migrate intact but open in editing. Failed or corrupt storage is reported and not silently replaced. Financial data and display preferences remain in browser storage and are not sent to Bybit or any application server.

## Project structure

```text
index.html                 semantic application shell
styles.css                 compact responsive monitor and edit form, light/dark themes
src/app.js                 UI state, drafts, monitor rendering, shared refresh and calculations
src/i18n.js                English, Russian, Ukrainian, and Polish dictionaries
src/market.js              Bybit requests, price normalization, collateral allowlist and tiers
src/math.js                tier calculations, portfolio LTV, joint and individual solvers
src/products.js            Flexible Rate Loan thresholds, sources and API URLs
src/storage.js             validated v4 storage and v3 migration
tests/math.test.mjs        LTV, tier, root, joint solver, and residual tests
tests/storage-market.test.mjs
                           migration, validation, API normalization, and localization tests
tests/browser/f5.spec.js   Chromium/WebKit UI and regression checks, screenshot capture
scripts/api_check.mjs      live public API response check
scripts/build.mjs          static deployment artifact builder
playwright.config.js       Chromium/WebKit projects and local test server
package.json               test and build commands
.github/workflows/pages.yml GitHub Pages test/build/deploy workflow
SOURCES.md                 official references and API response evidence
```

## Local development and validation

Use Node.js 20 or newer. From the project root:

```sh
npm ci
npx playwright install chromium webkit
npm test
npm run build
node scripts/api_check.mjs
```

`npm test` runs Node's built-in unit test runner and the browser suite in Chromium and WebKit. Browser checks cover the joint solver, v3-to-v4 migration, multiple portfolios, shared polling, independent failures, data freshness, draft/cancel behavior, all locales and themes, and mobile widths. The browser suite writes review screenshots to `/tmp` so they are not included in the repository.

The live API check verifies Bybit's current collateral allowlist and tiers, XAUT, and observed USD prices for BTC, ETH, XAUT, USDT, and USDC. Asset counts and response timestamps vary with Bybit's current data.

For manual browser use, serve the repository over HTTP:

```sh
python3 -m http.server 8000
```

Open `http://localhost:8000`. ES modules and public API requests require an HTTP origin; `file://` is not supported.

## Build and GitHub Pages

`npm run build` recreates `dist/` and copies only the static application: `index.html`, `styles.css`, `.nojekyll`, and the six runtime modules in `src/`. Tests and development documentation are not included in the artifact.

The [Pages workflow](.github/workflows/pages.yml) runs on pushes to `main` and manual dispatch. It uses Node.js 22, runs the test suite, builds the static artifact, and deploys `dist/` to GitHub Pages. The workflow is configured as the repository's Pages deployment source.

Published application: <https://stmaxv-glitch.github.io/bybit-ltv-calculator/>.
