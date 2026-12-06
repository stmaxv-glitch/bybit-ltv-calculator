# Bybit LTV Monitor

[Open the published calculator](https://stmaxv-glitch.github.io/bybit-ltv-calculator/)

Bybit LTV Monitor is an independent, static browser calculator for Bybit Crypto Loans Flexible Rate Loan. It displays several separate collateral positions, each with its own LTV reference and inferred USD debt.

## Use the monitor

1. Create a portfolio and enter the current LTV shown in Bybit.
2. Select each collateral asset from Bybit's current approved list and enter its quantity. Prices and Crypto Loans collateral ratios load automatically.
3. Confirm the portfolio. Confirmation records the current USD prices and infers one USD debt amount from the LTV and adjusted collateral value.
4. Review the current LTV, collateral value, debt, and each asset's conditional liquidation price in the **Asset · Now · Liq.** table. Open an asset row for tier details and individual thresholds.

The monitor always shows a portfolio tab row, even when only one portfolio exists. Use the fixed **+** button at the row's right edge to create another portfolio; only the tab list scrolls when there are many. The header has market refresh, a one-click dark/light theme toggle, and a language menu. Editing happens in an isolated draft. **Save name only** changes the label without changing the saved LTV reference. **Confirm financial parameters** records fresh prices and recalculates the fixed USD debt, even when the entered LTV is unchanged. **Cancel** discards the draft. Portfolios are independent positions and do not combine collateral or debt.

The monitor uses a compact three-column table. In the editor, **Cancel**, **Name only**, and **Save** stay together in one action row; full action descriptions remain available to assistive technology. Typography uses a consistent 15, 18, and 32 px scale.

## LTV thresholds

| Flexible Rate Loan threshold | LTV |
| --- | ---: |
| Initial | 80% |
| Margin call | 85% |
| Delayed liquidation | 93% |
| Liquidation | 95% |

The delayed-liquidation threshold has a 24-hour period under Bybit's Crypto Loans rules. Thresholds are fixed in the calculator.

## Joint stress estimate

The main monitor applies the same proportional USD price change to every collateral asset, including stablecoins. It solves the tiered collateral model for each LTV threshold and shows the remaining percentage fall. Below each percentage it also shows the portfolio's gross market value in USD at that threshold, using the solver's unrounded price multiplier. The per-asset liquidation prices use this same joint scenario. These are conditional estimates, not market forecasts.

The inferred USD debt stays fixed during market updates. If one real Bybit Cross Margin position is split across multiple tabs, the tabs do not reproduce that account's combined risk.

The LTV shown in Bybit may include Fixed Rate debt. This monitor cannot separate it; the inferred debt represents the full LTV entered for that portfolio.

Results are hidden when a required API feed, asset price, or collateral ratio is missing or older than 60 seconds. Bybit may use different live valuations, timing, and operational rules.

## Privacy

Portfolio data and display preferences remain in local browser storage. The app has no backend, login, API keys, analytics, ads, or trackers. It makes public, read-only requests to Bybit for market prices and Crypto Loans collateral data. It does not send portfolio values, perform trades, or submit loan operations.

## Official Bybit sources

- [Introduction to Crypto Loans](https://www.bybit.com/en/help-center/article/Introduction-to-Crypto-Loans)
- [Loan-to-Value Ratio and Liquidation (Crypto Loans)](https://www.bybit.com/en/help-center/article/Loan-to-Value-Ratio-and-Liquidation-Crypto-Loans)
- [Get Collateral Coins API](https://bybit-exchange.github.io/docs/v5/new-crypto-loan/collateral-coin)
- [Get Tickers API](https://bybit-exchange.github.io/docs/v5/market/tickers)
- [XAUT collateral-ratio update](https://announcements.bybit-global.com/en/article/xaut--blt78575565aa95be85/)

For formulas, API behavior, local storage, tests, and deployment instructions, see [DEVELOPMENT.md](DEVELOPMENT.md). Source notes and the recorded API tier-unit evidence are in [SOURCES.md](SOURCES.md).
