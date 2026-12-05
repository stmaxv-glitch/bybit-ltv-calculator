# Development and Technical Notes

## Scope and runtime

The application models Bybit Crypto Loans Flexible Rate Loan only. It is a static HTML, CSS, and JavaScript ES module application with no backend and no runtime dependencies. It does not use UTA, Futures, Fixed Rate product thresholds, Premier Loans, Lite Loan, or other lending products. The only development dependency is Playwright for browser tests.

## Mathematical model

All prices and values are normalized to USD. For collateral asset `i`, let `q_i` be its quantity and `P_i` its current USD price:

```text
GrossValue_i = q_i × P_i
AdjustedValue_i = Σ_k max(0, min(GrossValue_i, TierMax_ik) - TierMin_ik) × Ratio_ik
AdjustedCollateral = Σ_i AdjustedValue_i
```

Each tier ratio applies only to the corresponding portion of that asset's USD value. Crypto Loans tier boundaries are interpreted as USD value boundaries, not units of the coin. Rows for the same asset are aggregated before applying the tier function. A missing, discontinuous, or exceeded tier range is an error; the calculator does not fill unknown ratios with 100%.

The interface accepts Bybit's current account LTV rather than individual loan balances. When the user confirms a reference point, it derives and stores one fixed USD debt amount:

```text
ReferenceDebtUSD = ReferenceLTV / 100 × AdjustedCollateralAtReference
CurrentLTV = ReferenceDebtUSD / CurrentAdjustedCollateral × 100
```

The reference LTV, collateral quantities, asset selection, and USD prices establish that point. A market refresh does not move it. Changing the LTV, quantity, or selected assets marks the reference as needing confirmation. A price or collateral-ratio refresh recalculates the collateral value and LTV while preserving the confirmed USD debt.

For each collateral asset, threshold prices are conditional roots of:

```text
ReferenceDebtUSD / AdjustedCollateral(price of selected asset; other prices fixed) = TargetLTV / 100
```

The solver uses the piecewise-linear tier function and considers its price breakpoints. It checks each root's residual and reports states such as already reached, no solution, non-unique solution, insufficient data, price beyond the published tier range, or no finite price. A positive debt with zero adjusted collateral is critical; zero LTV yields no liquidation price. Missing prices and tier data are never treated as zero.

The outputs are estimates. The model keeps USD debt fixed, so it does not model loan-asset price changes or future interest. It reports one asset's conditional threshold with all other collateral prices fixed; it does not claim that one price is an unconditional liquidation price for the full portfolio. Bybit's actual account LTV can combine Flexible and Fixed Rate debt. If the entered LTV includes Fixed Rate debt, the inferred debt represents that combined account and is not split by product.

## Flexible Rate Loan profile

`src/products.js` centrally defines the official profile used by the calculator:

| Parameter | Value |
| --- | ---: |
| Initial LTV | 80% |
| Margin Call LTV | 85% |
| Delayed Liquidation LTV | 93% |
| Liquidation LTV | 95% |
| Delayed-liquidation grace period | 24 hours |

Thresholds are not user-configurable. The app estimates the price at which each threshold is reached; it does not simulate the account's 24-hour grace-period history, liquidation ordering, conversion fees, or operational actions by Bybit. See [SOURCES.md](SOURCES.md) for official references and the recorded API tier-unit ambiguity.

## Public Bybit API and market data

All requests are public, read-only `GET` requests to `api.bybit.com`. The app uses `fetch` with CORS mode, omitted credentials, and `cache: no-store`; each request has a 10-second timeout. There are no API keys, proxy services, or user portfolio parameters in these requests.

### Collateral allowlist and ratios

```text
GET /v5/crypto-loan-common/collateral-data
```

- `currencyLiquidationList` is the dynamic source of approved collateral tickers; the app does not maintain a static asset allowlist.
- `collateralRatioConfigList` is the source of tier tables. Each configuration's `currencies` value maps to its `collateralRatioList`, whose entries provide `minValue`, `maxValue`, and `collateralRatio`.
- The app uses this Crypto Loans endpoint and does not import UTA collateral parameters.
- Bybit's API reference labels `minValue`/`maxValue` generically as quantity, while Crypto Loans help content and examples express tier portions in USD. The implementation uses USD value tiers. `SOURCES.md` records the XAUT response and official USD-tier evidence.

### Prices

```text
GET /v5/market/tickers?category=linear
GET /v5/market/tickers?category=spot
```

- The app prefers a Bybit linear ticker's `indexPrice` and converts its quote currency using observed USD prices. USDT and USDC are not assumed to equal USD.
- Multiple price pairs are selected deterministically: USDT quote first, then USDC, then USD; symbol order breaks ties.
- If a linear index price is unavailable for an asset, the app uses a Spot `usdIndexPrice`, or a Spot `lastPrice` converted with an observed USD quote rate. The interface labels the selected source and Spot fallback.
- Price metadata includes the selected source, trading symbol, quote currency, and fetch time. If an observed USD conversion is unavailable, the price is unavailable rather than replaced with a peg or zero.

The app refreshes market and collateral data every 15 seconds while the page is active. Results require relevant prices and ratios no older than 60 seconds. API errors, stale data, and returning from a background tab invalidate prior results until fresh data is loaded. Regional API restrictions, network failures, or CORS can prevent calculation; there is no manual price or ratio mode.

## Local data and privacy

The current portfolio, LTV input, and confirmed reference use the `bybit-ltv-calculator.current.v3` key; display preferences use `bybit-ltv-calculator.preferences.v3`. Storage input is validated and malformed data is discarded. Data stays in the user's browser; it is not included in API requests or sent to an application backend. No account credentials, API keys, analytics, ads, or trackers are used.

## Project structure

```text
index.html                 application shell and semantic markup
styles.css                 responsive light/dark presentation
src/app.js                 UI state, rendering, events, refresh and reference capture
src/i18n.js                English, Russian, Ukrainian, and Polish dictionaries
src/market.js              Bybit requests, response validation, prices and collateral normalization
src/math.js                tier calculations, portfolio LTV and threshold root solving
src/products.js            Flexible Rate Loan thresholds, sources and API URLs
src/storage.js             validated local portfolio and preference persistence
tests/math.test.mjs        Node unit tests for the mathematical model
tests/storage-market.test.mjs
                           storage, validation, and market-data tests
tests/browser/f3.spec.js   Playwright UI and regression tests
scripts/api_check.mjs      live public API response check
scripts/build.mjs          static deployment artifact builder
playwright.config.js       Chromium/WebKit projects and local test server
package.json               test and build commands
.github/workflows/pages.yml
                           GitHub Pages test/build/deploy workflow
SOURCES.md                 official references and API evidence notes
```

The runtime application has no external library imports. `package.json` declares Playwright as a development dependency for browser testing.

## Local development and validation

Use Node.js 20 or newer. From the project root:

```sh
npm ci
npx playwright install chromium webkit
npm test
npm run build
```

`npm test` runs Node's built-in unit test runner followed by the Playwright suite in Chromium and WebKit. Playwright starts a local HTTP server on port 4173 as configured in `playwright.config.js`.

To check the live Bybit public API responses separately:

```sh
node scripts/api_check.mjs
```

The live check verifies that the API returns collateral assets and tiers, includes XAUT with a ratio table, provides usable observed USD prices for BTC, ETH, XAUT, USDT, and USDC, and returns valid tier structures. The exact allowlist count and response timestamp vary with Bybit's current data.

For manual browser use, serve the source directory over HTTP so ES modules and Bybit requests work:

```sh
python3 -m http.server 8000
```

Open `http://localhost:8000`. If Bybit is blocked by region, network, or CORS, the app reports unavailable data and withholds results.

## Build and GitHub Pages deployment

`npm run build` recreates `dist/` and copies only the static application files: `index.html`, `styles.css`, `.nojekyll`, and the six runtime modules in `src/`. Tests and development documentation are not included in the deployed artifact.

The [Pages workflow](.github/workflows/pages.yml) runs on pushes to `main` and on manual dispatch. It uses Node.js 22, installs dependencies and Chromium/WebKit, runs `npm test`, builds the static artifact, and deploys `dist/` to GitHub Pages through the Actions environment. The workflow is configured as the repository's Pages deployment source.

Published application: <https://stmaxv-glitch.github.io/bybit-ltv-calculator/>.
