# Bybit Loan Risk Calculator

A dependency-free static calculator for **Bybit Crypto Loans · Flexible Rate Loan**. It has one portfolio input screen, loads the current eligible collateral list, prices, and tiered collateral ratios from Bybit's public read-only APIs, then shows conditional threshold prices for each selected asset.

## What it does

- Downloads the approved collateral list from `currencyLiquidationList` and tier tables from `collateralRatioConfigList`. The list is dynamic and includes every approved asset returned by the API, including XAUT when eligible.
- Downloads Bybit linear index tickers and Spot tickers. It prefers the linear index price, converts the quote currency using observed USD prices, and labels a Spot fallback. USDT and USDC are never automatically treated as one USD.
- Lets the user enter the current Bybit LTV and any number of approved collateral assets with quantities. Prices and ratios are read-only and refreshed every 15 seconds.
- Hides results as soon as a collateral ticker is edited. An invalid or duplicate ticker clears that row's previous asset, so it cannot remain in the calculation.
- On explicit confirmation, fixes a reference pair of LTV and collateral prices. It derives one USD debt amount from that LTV and the API-adjusted collateral value. Later market refreshes change collateral value and calculated LTV, while the inferred USD debt remains fixed.
- Refreshes current prices and collateral ratios without replacing active input fields. If ratios change, risk results are recalculated using the already confirmed USD debt.
- Shows each collateral asset's current price, margin-call price, delayed-liquidation price, immediate-liquidation price, and percentage distance. Each conditional price assumes all other asset prices stay fixed.
- Applies each collateral ratio to the matching USD value portion. Duplicate asset rows are aggregated before the tier function is applied. Threshold prices are solved over the resulting piecewise collateral function and are checked for residual error.
- Saves the current inputs locally in the browser. The app has Russian, English, Ukrainian, and Polish interfaces, dark/light themes, and responsive layouts.

The app has no backend, account login, API keys, analytics, ads, trackers, or runtime dependencies. It does not submit trades or loan operations. If a required price or ratio is missing, either Bybit API fails, a price or ratio table is older than 60 seconds, or the page returns from the background, results are withheld until fresh data is available.

## Calculation model

Collateral and debt values use USD. Because this interface accepts the account LTV instead of individual loan balances, the reference debt is inferred once:

```text
Adjusted collateral USD = Σ(each USD-value tier portion × its Crypto Loans collateral ratio)
Inferred debt USD = entered LTV / 100 × adjusted collateral USD at confirmation
Current calculated LTV = fixed inferred debt USD / current adjusted collateral USD × 100
```

For each selected collateral asset, the app solves:

```text
fixed inferred debt USD / adjusted collateral USD(asset price, other prices fixed) = target LTV / 100
```

The Bybit index price and collateral ratios used at confirmation establish the reference point. A market update does not move that point. If LTV, quantity, or selected assets change, the old point is marked out of date until the user confirms again. A market price update or collateral-ratio change recalculates risk while preserving the confirmed USD debt. A zero LTV is supported and produces no liquidation prices. A zero adjusted collateral value cannot be used to infer debt.

This inferred-debt model is an estimate, not a reconstruction of loan orders. Bybit combines Flexible and Fixed Rate loans in its Cross Margin LTV. If the displayed LTV includes Fixed Rate debt, the inferred amount represents the displayed combined account; it does not isolate Flexible Rate debt. The calculator also holds debt value constant in USD and does not model a loan asset's price or future interest.

## Flexible Rate Loan thresholds

The app centrally uses the documented Crypto Loans thresholds: Initial LTV 80%, Margin Call LTV 85%, Delayed Liquidation LTV 93%, and Liquidation LTV 95%. Reaching Delayed Liquidation starts a 24-hour grace period; remaining at or above that level during the period or exceeding the immediate liquidation level can trigger liquidation. These thresholds cannot be edited in the interface.

Threshold prices are conditional mathematical estimates. The delayed price is the price at which the delayed threshold is reached; the app does not simulate the account's 24-hour grace-period history, liquidation ordering, conversion fees, or operational actions by Bybit.

## Tier units

Bybit's Crypto Loans help text defines each tier as a portion of the asset's USD value. The public API reference describes `minValue`/`maxValue` generically as quantity, which is ambiguous. The live Crypto Loans API returns USD-scale XAUT bounds (for example 0–200,000 at 90%), matching Bybit's USD-tier examples and announcements. The app applies these bounds to USD value and does not use UTA tier data.

## Project layout

```text
index.html
styles.css
src/
  app.js          interface, one portfolio state, market refresh, local persistence
  math.js         collateral tiers, LTV, and numerical threshold solving
  market.js       public Bybit tickers/collateral API requests and validation
  products.js     Flexible Rate Loan profile, thresholds, and API URLs
  storage.js      validated local current-portfolio storage
  i18n.js         Russian, English, Ukrainian, and Polish dictionaries
tests/            Node and Playwright regression tests
scripts/api_check.mjs
scripts/build.mjs
.github/workflows/pages.yml
SOURCES.md        official rule and API references
```

## Run locally

Use Node.js 20 or newer. Serve the project over HTTP so ES modules and public API requests work:

```sh
python3 -m http.server 8000
```

Open `http://localhost:8000`. If Bybit blocks the region, CORS, or network request, the page reports missing data and cannot calculate until valid data returns. There is no manual price or coefficient mode.

Run the unit and Chromium/WebKit regression suites with:

```sh
npm ci
npx playwright install chromium webkit
npm test
```

Check live public API responses with:

```sh
node scripts/api_check.mjs
```

## GitHub Pages

The workflow runs unit and browser tests before building a `dist/` artifact containing only the static web application. Once the source has been reviewed and publication is authorized:

1. Push the approved source to a GitHub repository named `bybit-ltv-calculator`.
2. In repository settings, choose **Pages → Build and deployment → GitHub Actions**.
3. Run the `Deploy static site to GitHub Pages` workflow or push to `main`.
4. Confirm the deployment and open the HTTPS URL in a signed-out browser.

This local review does not create a commit, push, repository, or public deployment.
